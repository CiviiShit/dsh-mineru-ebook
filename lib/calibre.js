/** Locate Calibre and convert the prepared reading document to EPUB or MOBI. */

import { spawn } from 'node:child_process'
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import yauzl from 'yauzl'
import { MineruEbookError } from './errors.js'

const EXECUTABLE = process.platform === 'win32' ? 'ebook-convert.exe' : 'ebook-convert'
const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const EBOOK_FORMATS = Object.freeze(['epub', 'mobi'])

function isFile(candidate) {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

function isDirectory(candidate) {
  try {
    return statSync(candidate).isDirectory()
  } catch {
    return false
  }
}

/**
 * Resolve ebook-convert from an explicit override, the managed portable install,
 * common Calibre install locations, or PATH.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | undefined}
 */
export function findCalibreExecutable(env = process.env) {
  const tried = []
  const add = (candidate) => {
    if (typeof candidate !== 'string' || candidate.length === 0) return undefined
    const normalized = candidate.replace(/^"(.*)"$/, '$1')
    if (!tried.includes(normalized)) tried.push(normalized)
    return isFile(normalized) ? normalized : undefined
  }

  const explicit = (env.MINERU_EBOOK_CALIBRE || env.MINERU_MOBI_CALIBRE || env.CALIBRE_EBOOK_CONVERT || '').trim()
  if (explicit) {
    const resolved = resolve(explicit)
    if (isFile(resolved)) return resolved
    if (isDirectory(resolved)) {
      for (const candidate of [
        join(resolved, EXECUTABLE),
        join(resolved, 'Calibre Portable', EXECUTABLE),
        join(resolved, 'calibre', EXECUTABLE),
      ]) {
        const found = add(candidate)
        if (found) return found
      }
    }
    throw new MineruEbookError('CALIBRE_NOT_FOUND', `MINERU_EBOOK_CALIBRE points to a location that does not contain ${EXECUTABLE}: ${resolved}`)
  }

  const home = homedir()
  const roots = [
    env.DSH_HOME ? join(env.DSH_HOME, 'mineru-ebook') : undefined,
    join(home, '.dsh', 'mineru-ebook'),
    // Legacy location used by the pre-release MOBI-only name.
    env.DSH_HOME ? join(env.DSH_HOME, 'mineru-mobi') : undefined,
    join(home, '.dsh', 'mineru-mobi'),
    PLUGIN_ROOT,
  ].filter(Boolean)
  const portableSuffixes = [
    ['Calibre Portable', EXECUTABLE],
    ['Calibre Portable', 'Calibre', EXECUTABLE],
    ['calibre', EXECUTABLE],
    [EXECUTABLE],
  ]
  for (const root of roots) {
    for (const suffix of portableSuffixes) {
      const found = add(join(root, ...suffix))
      if (found) return found
    }
  }

  const programRoots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs') : undefined].filter(Boolean)
  for (const root of programRoots) {
    for (const suffix of [['Calibre2', EXECUTABLE], ['Calibre', EXECUTABLE], ['calibre', EXECUTABLE]]) {
      const found = add(join(root, ...suffix))
      if (found) return found
    }
  }

  for (const directory of String(env.PATH || env.Path || '').split(delimiter)) {
    if (!directory) continue
    const found = add(join(directory.replace(/^"(.*)"$/, '$1'), EXECUTABLE))
    if (found) return found
  }
  return undefined
}

export function calibreLanguage(mineruLanguage) {
  if (mineruLanguage === undefined || mineruLanguage === null || String(mineruLanguage).trim() === '') return 'und'
  const value = String(mineruLanguage).toLowerCase()
  if (value === 'chinese_cht') return 'zh_TW'
  if (value === 'ch' || value === 'ch_server') return 'zh'
  if (value === 'japan') return 'ja'
  if (value === 'korean') return 'ko'
  if (value === 'en') return 'en'
  if (value === 'arabic') return 'ar'
  if (value === 'ta') return 'ta'
  if (value === 'te') return 'te'
  if (value === 'ka') return 'kn'
  if (value === 'el') return 'el'
  if (value === 'th') return 'th'
  // Family hints such as latin or cyrillic do not identify one e-book language.
  return 'und'
}

function appendBounded(current, chunk, limit) {
  if (current.length >= limit) return current
  return (current + chunk.toString('utf8')).slice(0, limit)
}

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason
  const error = new Error('The e-book conversion was cancelled')
  error.name = 'AbortError'
  return error
}

export function buildConversionArgs({ inputHtml, outputPath, format, title, language }) {
  const args = [
    inputHtml,
    outputPath,
    '--title', title,
    '--language', calibreLanguage(language),
    '--output-profile', format === 'mobi' ? 'kindle_pw3' : 'default',
    '--use-auto-toc',
    '--level1-toc', '//h:h1',
    '--level2-toc', '//h:h2',
    '--level3-toc', '//h:h3',
    '--chapter', '//h:h1',
    // Calibre otherwise inserts a page break before every heading level. Keep
    // subheadings (and OCR'd signatures) with the surrounding body text.
    '--page-breaks-before', '//h:h1',
    '--chapter-mark', 'pagebreak',
    '--max-toc-links', '0',
    '--disable-font-rescaling',
  ]
  if (format === 'mobi') args.push('--mobi-file-type', 'both')
  return args
}

function firstBytes(path, length) {
  const header = Buffer.alloc(length)
  const descriptor = openSync(path, 'r')
  try {
    readSync(descriptor, header, 0, length, 0)
  } finally {
    closeSync(descriptor)
  }
  return header
}

async function verifyMobi(path) {
  let info
  let header
  try {
    info = statSync(path)
    if (!info.isFile() || info.size < 256) throw new Error('output is too small')
    header = firstBytes(path, 256)
  } catch (error) {
    throw new MineruEbookError('CALIBRE_FAILED', 'Calibre reported success but produced no readable MOBI file', { cause: error })
  }
  if (!header.includes(Buffer.from('BOOKMOBI')) && !header.includes(Buffer.from('TEXtREAd'))) {
    throw new MineruEbookError('CALIBRE_FAILED', 'Calibre produced a file that does not have a recognized MOBI/PalmDOC header')
  }
}

async function verifyEpub(path) {
  let info
  try {
    info = statSync(path)
  } catch (error) {
    throw new MineruEbookError('CALIBRE_FAILED', 'Calibre reported success but produced no readable EPUB file', { cause: error })
  }
  if (!info.isFile() || info.size < 256) {
    throw new MineruEbookError('CALIBRE_FAILED', 'Calibre produced an EPUB that is too small to be valid')
  }
  const header = firstBytes(path, 4)
  if (!header.equals(Buffer.from([0x50, 0x4B, 0x03, 0x04]))) {
    throw new MineruEbookError('CALIBRE_FAILED', 'Calibre produced an EPUB without a ZIP signature')
  }
  await new Promise((resolveVerify, rejectVerify) => {
    yauzl.open(path, { lazyEntries: false, autoClose: true }, (error, zip) => {
      if (error) {
        rejectVerify(new MineruEbookError('CALIBRE_FAILED', 'Calibre produced an unreadable EPUB container', { cause: error }))
        return
      }
      const names = []
      zip.on('error', (zipError) => rejectVerify(new MineruEbookError('CALIBRE_FAILED', 'Calibre produced an invalid EPUB container', { cause: zipError })))
      zip.on('entry', (entry) => names.push(entry.fileName))
      zip.on('end', () => {
        if (!names.includes('mimetype') || !names.includes('META-INF/container.xml') || !names.some((name) => name.toLowerCase().endsWith('.opf'))) {
          rejectVerify(new MineruEbookError('CALIBRE_FAILED', 'Calibre produced an EPUB missing its required package files'))
          return
        }
        resolveVerify()
      })
    })
  })
}

export async function verifyEbook(path, format) {
  if (format === 'mobi') await verifyMobi(path)
  else if (format === 'epub') await verifyEpub(path)
  else throw new MineruEbookError('INVALID_REQUEST', `Unsupported e-book format: ${format}`)
}

/**
 * Run Calibre's ebook-convert for one target format and verify the produced container.
 * @param {{ executable: string, inputHtml: string, outputPath: string, format: 'epub' | 'mobi', title: string, language?: string, signal?: AbortSignal, timeoutMs?: number }} options
 */
export async function convertHtmlToEbook({ executable, inputHtml, outputPath, format, title, language, signal, timeoutMs = 15 * 60_000 }) {
  if (signal?.aborted) throw abortError(signal)
  if (!EBOOK_FORMATS.includes(format)) throw new MineruEbookError('INVALID_REQUEST', `Unsupported e-book format: ${format}`)
  if (!executable || !isFile(executable)) {
    throw new MineruEbookError('CALIBRE_NOT_FOUND', 'Calibre ebook-convert was not found. Install Calibre Portable or set MINERU_EBOOK_CALIBRE to ebook-convert.exe.')
  }

  const args = buildConversionArgs({ inputHtml, outputPath, format, title, language })
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combined = signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal])
  const child = spawn(executable, args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    signal: combined,
    env: { ...process.env },
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => {
    stdout = appendBounded(stdout, chunk, 256 * 1024)
  })
  child.stderr.on('data', (chunk) => {
    stderr = appendBounded(stderr, chunk, 256 * 1024)
  })

  try {
    await new Promise((resolveRun, rejectRun) => {
      child.once('error', rejectRun)
      child.once('close', (code, exitSignal) => {
        if (code === 0) resolveRun()
        else rejectRun(new MineruEbookError('CALIBRE_FAILED', `Calibre could not create the ${format.toUpperCase()} (exit ${code ?? exitSignal ?? 'unknown'}). ${tailDiagnostic(stderr, stdout)}`))
      })
    })
  } catch (error) {
    if (signal?.aborted) throw abortError(signal)
    if (timeoutSignal.aborted) {
      throw new MineruEbookError('CALIBRE_TIMEOUT', `Calibre did not finish the ${format.toUpperCase()} conversion in time`)
    }
    if (error instanceof MineruEbookError) throw error
    if (error?.name === 'AbortError') throw abortError(signal)
    throw new MineruEbookError('CALIBRE_FAILED', `Calibre could not be started: ${error?.message || 'unknown error'}`, { cause: error })
  }
  if (signal?.aborted) throw abortError(signal)
  await verifyEbook(outputPath, format)
}

function tailDiagnostic(stderr, stdout) {
  const text = (stderr.trim() || stdout.trim()).split(/\r?\n/).filter(Boolean).slice(-6).join(' | ')
  return text ? text.slice(-1_200) : 'No Calibre diagnostic output was produced.'
}
