import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { extractZipSafely } from '../lib/zip.js'

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Minimal store/deflate ZIP builder for tests only. */
function makeZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const data = Buffer.from(entry.data)
    const deflate = entry.deflate === true
    const compressed = deflate ? deflateRawSync(data) : data
    const method = deflate ? 8 : 0
    const checksum = crc32(data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    localParts.push(local, name, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, name)
    offset += local.length + name.length + compressed.length
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, ...centralParts, end])
}

test('extracts stored and deflated result files within bounds', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-zip-ok-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const archive = join(directory, 'result.zip')
  await writeFile(archive, makeZip([
    { name: 'full.md', data: '# Hello\n\n你好', deflate: true },
    { name: 'images/pixel.png', data: Buffer.from([137, 80, 78, 71]) },
  ]))
  const output = join(directory, 'extracted')
  const result = await extractZipSafely(archive, output)
  assert.deepEqual(result.files.sort(), ['full.md', 'images/pixel.png'])
  assert.equal(await readFile(join(output, 'full.md'), 'utf8'), '# Hello\n\n你好')
  assert.deepEqual([...await readFile(join(output, 'images', 'pixel.png'))], [137, 80, 78, 71])
})

test('rejects parent-directory and absolute archive entries without writing outside the destination', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-zip-bad-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const [index, name] of ['../escaped.txt', '..\\escaped.txt', '/absolute.txt'].entries()) {
    const archive = join(directory, `bad-${index}.zip`)
    const output = join(directory, `extract-${index}`)
    await writeFile(archive, makeZip([{ name, data: 'must not escape' }]))
    await assert.rejects(extractZipSafely(archive, output), (error) => error?.code === 'UNSAFE_ARCHIVE')
  }
  const directoryEntries = await readdir(directory)
  assert.equal(directoryEntries.includes('escaped.txt'), false)
})

test('enforces aggregate output limits', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-zip-limit-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const archive = join(directory, 'result.zip')
  await writeFile(archive, makeZip([{ name: 'large.txt', data: Buffer.alloc(2_000, 65), deflate: true }]))
  await assert.rejects(
    extractZipSafely(archive, join(directory, 'extracted'), { limits: { maxEntries: 10, maxEntryBytes: 1_000, maxTotalBytes: 1_500, maxCompressionRatio: 500 } }),
    (error) => error?.code === 'RESULT_ARCHIVE_TOO_LARGE',
  )
})
