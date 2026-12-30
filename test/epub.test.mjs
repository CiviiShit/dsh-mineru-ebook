import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import test from 'node:test'
import yazl from 'yazl'
import yauzl from 'yauzl'
import { auditAndCleanEpub } from '../lib/epub.js'

async function writeZip(path, files) {
  const zip = new yazl.ZipFile()
  const output = pipeline(zip.outputStream, createWriteStream(path))
  for (const file of files) {
    zip.addBuffer(Buffer.from(file.data), file.name, { compress: file.name !== 'mimetype' })
  }
  zip.end()
  await output
}

async function readZip(path) {
  const zip = await yauzl.openPromise(path, { autoClose: false })
  const entries = new Map()
  for await (const entry of zip.eachEntry()) {
    if (entry.fileName.endsWith('/')) continue
    const chunks = []
    for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk)
    entries.set(entry.fileName, Buffer.concat(chunks).toString('utf8'))
  }
  zip.close()
  return entries
}

function xhtml(body) {
  return `<?xml version="1.0" encoding="utf-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Test</title></head><body>${body}</body></html>`
}

function makeEpub() {
  const manifest = [
    '<item id="cover-image" href="cover.jpg" media-type="image/jpeg"/>',
    '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>',
    '<item id="blank" href="blank.xhtml" media-type="application/xhtml+xml"/>',
    '<item id="heading" href="heading.xhtml" media-type="application/xhtml+xml"/>',
    '<item id="body" href="body.xhtml" media-type="application/xhtml+xml"/>',
    '<item id="image" href="image.xhtml" media-type="application/xhtml+xml"/>',
    '<item id="linkedblank" href="linkedblank.xhtml" media-type="application/xhtml+xml"/>',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
  ].join('\n    ')
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Audit fixture</dc:title><dc:language>en</dc:language>
    <dc:identifier id="book-id">urn:test:audit</dc:identifier>
  </metadata>
  <manifest>
    ${manifest}
  </manifest>
  <spine toc="ncx">
    <itemref idref="cover"/>
    <itemref idref="blank"/>
    <itemref idref="heading"/>
    <itemref idref="body"/>
    <itemref idref="image"/>
    <itemref idref="linkedblank"/>
  </spine>
  <guide><reference type="cover" href="cover.xhtml" title="Cover"/></guide>
</package>`
  const ncx = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:test:audit"/></head>
  <docTitle><text>Audit fixture</text></docTitle>
  <navMap>
    <navPoint id="n1" playOrder="1"><navLabel><text>One</text></navLabel><content src="heading.xhtml"/></navPoint>
    <navPoint id="n2" playOrder="2"><navLabel><text>Two</text></navLabel><content src="body.xhtml"/></navPoint>
    <navPoint id="n3" playOrder="3"><navLabel><text>Linked blank</text></navLabel><content src="linkedblank.xhtml"/></navPoint>
  </navMap>
</ncx>`
  return [
    { name: 'mimetype', data: 'application/epub+zip' },
    {
      name: 'META-INF/container.xml',
      data: '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/toc.ncx', data: ncx },
    { name: 'OEBPS/cover.jpg', data: 'not-a-real-jpeg-but-present' },
    {
      name: 'OEBPS/cover.xhtml',
      data: xhtml('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><image xlink:href="cover.jpg" width="10" height="10"/></svg>'),
    },
    { name: 'OEBPS/blank.xhtml', data: xhtml('<div class="calibre_pb"></div>') },
    { name: 'OEBPS/heading.xhtml', data: xhtml('<h1>Chapter One</h1>') },
    { name: 'OEBPS/body.xhtml', data: xhtml('<h1>Chapter Two</h1><p>Body text.</p>') },
    { name: 'OEBPS/image.xhtml', data: xhtml('<img src="cover.jpg" alt="figure"/>') },
    { name: 'OEBPS/linkedblank.xhtml', data: xhtml('<p>&#160;</p>') },
  ]
}

test('removes only unreferenced truly blank EPUB pages and reports heading-only pages', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-epub-audit-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'fixture.epub')
  await writeZip(path, makeEpub())

  const report = await auditAndCleanEpub(path)
  assert.equal(report.modified, true)
  assert.equal(report.totalSpineItems, 5)
  assert.deepEqual(report.removedBlankPages.map((page) => page.href), ['OEBPS/blank.xhtml'])
  assert.deepEqual(report.blankPages.map((page) => page.href), ['OEBPS/linkedblank.xhtml'])
  assert.deepEqual(report.blankPages[0].referencedBy, ['table of contents'])
  assert.deepEqual(report.headingOnlyPages.map((page) => page.headings), [['Chapter One']])

  const entries = await readZip(path)
  assert.equal(entries.has('OEBPS/blank.xhtml'), false)
  assert.equal(entries.has('OEBPS/linkedblank.xhtml'), true)
  assert.match(entries.get('OEBPS/content.opf'), /id="heading"/)
  assert.doesNotMatch(entries.get('OEBPS/content.opf'), /id="blank"/)
  assert.doesNotMatch(entries.get('OEBPS/content.opf'), /idref="blank"/)
  assert.match(entries.get('OEBPS/content.opf'), /idref="linkedblank"/)
  assert.match(entries.get('OEBPS/content.opf'), /idref="heading"/)

  const second = await auditAndCleanEpub(path)
  assert.equal(second.modified, false)
  assert.equal(second.removedBlankPages.length, 0)
  assert.deepEqual(second.blankPages.map((page) => page.href), ['OEBPS/linkedblank.xhtml'])
  assert.deepEqual(second.headingOnlyPages.map((page) => page.href), ['OEBPS/heading.xhtml'])
})
