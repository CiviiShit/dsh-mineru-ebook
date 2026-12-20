/** Bounded, path-safe extraction of the official MinerU result archive. */

import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'
import { MineruEbookError } from './errors.js'

export const ZIP_LIMITS = Object.freeze({
  maxEntries: 4_000,
  maxEntryBytes: 512 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  maxCompressionRatio: 500,
})

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason
  const error = new Error('The ZIP extraction was cancelled')
  error.name = 'AbortError'
  return error
}

function safeRelativePath(rawName) {
  if (typeof rawName !== 'string' || rawName.length === 0) return undefined
  if (rawName.includes('\0')) throw new MineruEbookError('UNSAFE_ARCHIVE', 'MinerU result archive contains an invalid path')
  const normalized = rawName.replaceAll('\\', '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new MineruEbookError('UNSAFE_ARCHIVE', 'MinerU result archive contains an absolute path')
  }
  const segments = normalized.split('/').filter((part) => part !== '' && part !== '.')
  if (segments.some((part) => part === '..')) {
    throw new MineruEbookError('UNSAFE_ARCHIVE', 'MinerU result archive contains a parent-directory traversal')
  }
  return segments.join('/')
}

/**
 * Extract a ZIP without allowing entries to escape `destination`.
 * @param {string} zipPath
 * @param {string} destination
 * @param {{ signal?: AbortSignal, limits?: typeof ZIP_LIMITS }} [options]
 */
export async function extractZipSafely(zipPath, destination, { signal, limits = ZIP_LIMITS } = {}) {
  if (signal?.aborted) throw abortError(signal)
  await mkdir(destination, { recursive: true })
  const root = resolve(destination)
  const rootPrefix = root.endsWith(sep) ? root : root + sep

  return await new Promise((resolveResult, rejectResult) => {
    let settled = false
    let entryCount = 0
    let totalBytes = 0
    const files = []

    const finish = (error) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      if (error) {
        try {
          zip.close()
        } catch {}
        rejectResult(error)
      } else {
        resolveResult({ files, totalBytes, entryCount })
      }
    }
    const onAbort = () => finish(abortError(signal))

    yauzl.open(zipPath, { lazyEntries: true, autoClose: true, decodeStrings: true, validateEntrySizes: true }, (error, zip) => {
      if (error) {
        finish(new MineruEbookError('INVALID_RESULT_ARCHIVE', 'The MinerU result is not a readable ZIP archive', { cause: error }))
        return
      }
      if (signal?.aborted) {
        finish(abortError(signal))
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      zip.on('error', (zipError) => {
        const unsafeName = typeof zipError?.message === 'string' && /^(?:invalid relative path|absolute path)/.test(zipError.message)
        finish(unsafeName
          ? new MineruEbookError('UNSAFE_ARCHIVE', 'MinerU result archive contains an unsafe path', { cause: zipError })
          : new MineruEbookError('INVALID_RESULT_ARCHIVE', 'The MinerU result ZIP is damaged or unsupported', { cause: zipError }))
      })
      zip.on('end', () => finish())
      zip.on('entry', (entry) => {
        if (settled) return
        ;(async () => {
          if (signal?.aborted) throw abortError(signal)
          entryCount += 1
          if (entryCount > limits.maxEntries) {
            throw new MineruEbookError('RESULT_ARCHIVE_TOO_LARGE', 'The MinerU result ZIP contains too many entries')
          }
          if (typeof entry.isEncrypted === 'function' && entry.isEncrypted()) {
            throw new MineruEbookError('INVALID_RESULT_ARCHIVE', 'Encrypted MinerU result archives are not supported')
          }

          const relative = safeRelativePath(entry.fileName)
          const isDirectory = entry.fileName.endsWith('/') || entry.fileName.endsWith('\\')
          if (!relative) {
            if (isDirectory) {
              zip.readEntry()
              return
            }
            throw new MineruEbookError('UNSAFE_ARCHIVE', 'MinerU result archive contains an invalid entry name')
          }
          const target = resolve(root, relative)
          if (!target.startsWith(rootPrefix)) {
            throw new MineruEbookError('UNSAFE_ARCHIVE', 'MinerU result archive entry escapes the extraction directory')
          }
          if (isDirectory) {
            await mkdir(target, { recursive: true })
            zip.readEntry()
            return
          }

          const expectedBytes = Number(entry.uncompressedSize)
          if (!Number.isFinite(expectedBytes) || expectedBytes < 0 || expectedBytes > limits.maxEntryBytes) {
            throw new MineruEbookError('RESULT_ARCHIVE_TOO_LARGE', 'A MinerU result file exceeds the extraction size limit')
          }
          if (totalBytes + expectedBytes > limits.maxTotalBytes) {
            throw new MineruEbookError('RESULT_ARCHIVE_TOO_LARGE', 'The extracted MinerU result exceeds the total size limit')
          }
          if (expectedBytes > 0) {
            if (entry.compressedSize === 0) {
              throw new MineruEbookError('INVALID_RESULT_ARCHIVE', 'A MinerU result file has an invalid compressed size')
            }
            if (expectedBytes / entry.compressedSize > limits.maxCompressionRatio) {
              throw new MineruEbookError('RESULT_ARCHIVE_TOO_LARGE', 'A MinerU result file has an unsafe compression ratio')
            }
          }

          await mkdir(dirname(target), { recursive: true })
          const stream = await new Promise((resolveStream, rejectStream) => {
            zip.openReadStream(entry, (streamError, readStream) => {
              if (streamError) rejectStream(streamError)
              else resolveStream(readStream)
            })
          })
          let written = 0
          const limiter = new Transform({
            transform(chunk, _encoding, callback) {
              written += chunk.length
              if (written > limits.maxEntryBytes || totalBytes + written > limits.maxTotalBytes) {
                callback(new MineruEbookError('RESULT_ARCHIVE_TOO_LARGE', 'An extracted MinerU result file exceeds the extraction size limit'))
                return
              }
              callback(null, chunk)
            },
          })
          try {
            await pipeline(stream, limiter, createWriteStream(target, { flags: 'wx' }), { signal })
          } catch (pipelineError) {
            if (signal?.aborted) throw abortError(signal)
            if (pipelineError instanceof MineruEbookError) throw pipelineError
            throw new MineruEbookError('INVALID_RESULT_ARCHIVE', `A MinerU result file could not be extracted: ${entry.fileName}`, { cause: pipelineError })
          }
          totalBytes += written
          files.push(relative)
          zip.readEntry()
        })().catch((entryError) => finish(entryError instanceof MineruEbookError ? entryError : new MineruEbookError('INVALID_RESULT_ARCHIVE', 'Failed to extract the MinerU result archive', { cause: entryError })))
      })
      zip.readEntry()
    })
  })
}
