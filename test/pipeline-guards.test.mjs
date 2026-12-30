import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildConversionArgs, calibreLanguage } from '../lib/calibre.js'
import { convertDocumentToEbook, DEFAULT_EBOOK_FORMAT, formatResultSummary, LIGHTWEIGHT_SOURCE_EXTENSIONS, SUPPORTED_SOURCE_EXTENSIONS } from '../lib/pipeline.js'

test('precision mode fails fast without a token and writes nothing', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-guard-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pdf = join(directory, 'sample.pdf')
  await writeFile(pdf, '%PDF-1.4\n% test fixture\n')
  await assert.rejects(
    convertDocumentToEbook({ filePath: pdf, mode: 'precision', apiKey: undefined }),
    (error) => error?.code === 'MINERU_TOKEN_REQUIRED',
  )
  assert.deepEqual(await import('node:fs/promises').then((fs) => fs.readdir(directory)), ['sample.pdf'])
})

test('rejects unsupported inputs before any network or filesystem work', async () => {
  await assert.rejects(
    convertDocumentToEbook({ filePath: 'notes.txt', mode: 'lightweight' }),
    (error) => error?.code === 'UNSUPPORTED_FILE',
  )
})

test('does not overwrite existing outputs unless overwrite is true', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-overwrite-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pdf = join(directory, 'book.pdf')
  await writeFile(pdf, '%PDF-1.4\n')
  await writeFile(join(directory, 'book.epub'), 'existing output')
  await assert.rejects(
    convertDocumentToEbook({ filePath: pdf, mode: 'lightweight' }),
    (error) => error?.code === 'OUTPUT_EXISTS',
  )
})

test('EPUB is the default output format', () => {
  assert.equal(DEFAULT_EBOOK_FORMAT, 'epub')
})

test('DOCX is accepted by the precise path and legacy DOC requires a token', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-word-guard-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const docx = join(directory, 'sample.docx')
  const doc = join(directory, 'legacy.doc')
  await writeFile(docx, 'dummy docx fixture')
  await writeFile(doc, 'dummy legacy doc fixture')
  assert.deepEqual([...SUPPORTED_SOURCE_EXTENSIONS].sort(), ['.doc', '.docx', '.pdf'])
  assert.deepEqual([...LIGHTWEIGHT_SOURCE_EXTENSIONS].sort(), ['.docx', '.pdf'])

  await assert.rejects(
    convertDocumentToEbook({ filePath: docx, mode: 'precision', apiKey: undefined }),
    (error) => error?.code === 'MINERU_TOKEN_REQUIRED',
  )
  await assert.rejects(
    convertDocumentToEbook({ filePath: doc, mode: 'auto', apiKey: undefined }),
    (error) => error?.code === 'MINERU_TOKEN_REQUIRED' && /Legacy \.doc/.test(error.message),
  )
  await assert.rejects(
    convertDocumentToEbook({ filePath: doc, mode: 'lightweight' }),
    (error) => error?.code === 'UNSUPPORTED_SOURCE' && /DOCX/.test(error.message),
  )
})

test('rejects page selection for Word inputs before upload', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-word-pages-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const docx = join(directory, 'paged.docx')
  await writeFile(docx, 'dummy docx fixture')
  await assert.rejects(
    convertDocumentToEbook({ filePath: docx, pages: '1-2', mode: 'precision', apiKey: undefined }),
    (error) => error?.code === 'UNSUPPORTED_OPTION' && /only for PDF/.test(error.message),
  )
})

test('summary includes delivered e-book paths in requested order', () => {
  const text = formatResultSummary({
    outputs: [
      { format: 'epub', path: 'D:\\books\\paper.epub', bytes: 4096 },
      { format: 'mobi', path: 'D:\\books\\paper.mobi', bytes: 2048 },
    ],
    markdownPath: 'D:\\books\\paper_mineru\\full.md',
    htmlPath: 'D:\\books\\paper_mineru\\full.html',
    assetsDir: 'D:\\books\\paper_mineru',
    mode: 'precision',
    model: 'vlm',
    pages: 12,
    imagesUsed: 3,
    imagesUnavailable: 0,
    normalizedDateHeadings: 2,
    footnoteMarkersSuperscripted: 221,
    headingFootnoteMarkersRemoved: 52,
    pageAudit: {
      totalSpineItems: 8,
      removedBlankPages: [{ href: 'blank.xhtml' }],
      headingOnlyPages: [],
      blankPages: [],
    },
    warnings: [],
  })
  assert.match(text, /EPUB ready: D:\\books\\paper\.epub \(4\.0 KB\)/)
  assert.match(text, /MOBI ready: D:\\books\\paper\.mobi \(2\.0 KB\)/)
  assert.ok(text.indexOf('EPUB ready') < text.indexOf('MOBI ready'))
  assert.match(text, /HTML: D:\\books\\paper_mineru\\full\.html/)
  assert.match(text, /precise API \(vlm\)/)
  assert.match(text, /Source pages: 12/)
  assert.match(text, /kept 2 date-only heading\(s\)/)
  assert.match(text, /Footnote cleanup: rendered 221 in-text marker\(s\) as real superscripts; removed 52 from headings and navigation\./)
  assert.match(text, /Page audit: 1 truly blank page\(s\) removed; 0 heading-only page\(s\) flagged\./)
})

test('e-book metadata does not assume Chinese or English when the language hint is omitted or family-only', () => {
  assert.equal(calibreLanguage(undefined), 'und')
  assert.equal(calibreLanguage('ch'), 'zh')
  assert.equal(calibreLanguage('chinese_cht'), 'zh_TW')
  assert.equal(calibreLanguage('en'), 'en')
  assert.equal(calibreLanguage('japan'), 'ja')
  assert.equal(calibreLanguage('korean'), 'ko')
  assert.equal(calibreLanguage('latin'), 'und')
  assert.equal(calibreLanguage('cyrillic'), 'und')
})

test('Calibre page breaks are limited to h1 chapter boundaries', () => {
  const args = buildConversionArgs({
    inputHtml: 'C:\\books\\full.html',
    outputPath: 'C:\\books\\book.epub',
    format: 'epub',
    title: 'Book',
    language: 'ch',
  })
  const pageBreaksBefore = args.indexOf('--page-breaks-before')
  assert.notEqual(pageBreaksBefore, -1)
  assert.equal(args[pageBreaksBefore + 1], '//h:h1')
  assert.equal(args[args.indexOf('--chapter') + 1], '//h:h1')
})
