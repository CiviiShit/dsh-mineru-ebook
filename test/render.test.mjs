import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { isDateOnlyHeading, renderMarkdownForEbook, resolveLocalImage } from '../lib/render.js'

const PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

test('renders MinerU HTML tables, keeps local images, and removes active content', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-render-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'images'))
  await writeFile(join(directory, 'images', 'pixel.png'), PIXEL_PNG)

  const markdown = [
    '# 标题',
    '<table><tr><td colspan="2" onclick="steal()">表格单元</td></tr></table>',
    '![local markdown image](images/pixel.png)',
    '<img src="images/pixel.png" alt="local raw image" onerror="steal()">',
    '![remote](https://example.com/private.png)',
    '![traversal](../outside.png)',
    '<img src="file:///C:/Windows/win.ini">',
    '<script>globalThis.compromised = true</script>',
    '<a href="javascript:alert(1)">bad link</a>',
    '<a href="https://example.com/page">normal link</a>',
  ].join('\n\n')

  const result = await renderMarkdownForEbook(markdown, {
    title: 'A <B> & "C"',
    markdownDirectory: directory,
  })

  assert.match(result.html, /<table><tr><td colspan="2">表格单元<\/td><\/tr><\/table>/)
  assert.equal(result.imagesAvailable, 2)
  assert.equal(result.imagesUnavailable, 3)
  assert.deepEqual(result.imagesUsed, ['images/pixel.png'])
  assert.equal(result.html.match(/src="images\/pixel\.png"/g)?.length, 2)
  assert.match(result.html, /\[Image: remote\]/)
  assert.match(result.html, /\[Image: traversal\]/)
  assert.match(result.html, /<a href="https:\/\/example\.com\/page">normal link<\/a>/)
  assert.match(result.html, /<title>A &lt;B&gt; &amp; &quot;C&quot;<\/title>/)
  assert.doesNotMatch(result.html, /<script|onclick|onerror|javascript:|file:\/\/\/|private\.png/i)
})

test('resolveLocalImage rejects escapes, schemes, missing files, and non-raster inputs', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-image-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'images'))
  await writeFile(join(directory, 'images', 'figure one.png'), PIXEL_PNG)
  await writeFile(join(directory, 'images', 'notes.txt'), 'not an image')

  assert.ok(resolveLocalImage('images/figure%20one.png', directory))
  assert.equal(resolveLocalImage('https://example.com/x.png', directory), undefined)
  assert.equal(resolveLocalImage('data:image/png;base64,AAAA', directory), undefined)
  assert.equal(resolveLocalImage('../escape.png', directory), undefined)
  assert.equal(resolveLocalImage('images/%2e%2e/%2e%2e/escape.png', directory), undefined)
  assert.equal(resolveLocalImage('C:\\Windows\\win.ini', directory), undefined)
  assert.equal(resolveLocalImage('/etc/passwd.png', directory), undefined)
  assert.equal(resolveLocalImage('images/missing.png', directory), undefined)
  assert.equal(resolveLocalImage('images/notes.txt', directory), undefined)
})

test('date-only headings stay with body text while standalone years remain headings', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-date-heading-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const markdown = [
    '# 给湘生的信',
    '',
    '# (1915年6月25日)',
    '',
    '湘生足下：正文。',
    '',
    '# 1901',
    '',
    '年份章节标题。',
    '',
    '## (1916年)',
    '',
    '带括号年份也属于日期行。',
    '',
    '# 某篇',
    '',
    '# 1919年7月14日',
    '',
    '紧跟在标题后的不带括号日期同样不作为章节标题。',
    '',
    '# 1920年1月1日',
    '',
    '独立成章的日期标题仍然保留。',
  ].join('\n')

  assert.equal(isDateOnlyHeading('(1916年)'), true)
  assert.equal(isDateOnlyHeading('（一六一五年六月）'), true)
  assert.equal(isDateOnlyHeading('1919年7月14日'), true)
  assert.equal(isDateOnlyHeading('1901'), false)
  assert.equal(isDateOnlyHeading('1919年'), false)
  assert.equal(isDateOnlyHeading('(1919年，长沙)'), false)

  const result = await renderMarkdownForEbook(markdown, { title: '测试', markdownDirectory: directory })
  assert.equal(result.normalizedDateHeadings, 3)
  assert.match(result.html, /<h1>给湘生的信<\/h1>\s*<p>\(1915年6月25日\)<\/p>/)
  assert.match(result.html, /<h1>1901<\/h1>/)
  assert.match(result.html, /<p>\(1916年\)<\/p>/)
  assert.match(result.html, /<p>1919年7月14日<\/p>/)
  assert.match(result.html, /<h1>1920年1月1日<\/h1>/)
  assert.doesNotMatch(result.html, /<h[1-6][^>]*>\(1915年6月25日\)/)
})

test('numeric LaTeX footnotes become superscripts while headings and real math stay safe', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-ebook-footnotes-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const markdown = [
    '# 给湘生的信 $^{[1]}$',
    '',
    '# 五古 $^{[1]}$ ·挽易昌陶 $^{[2]}$',
    '',
    '正文$^{[2]}$，无括号$^{11}$，公式$^{x}$与$x^{2}$。',
    '',
    '`$^{[9]}$`',
    '',
    '```text',
    '$^{[5]}$',
    '```',
    '',
    '| 列 |',
    '| --- |',
    '| 表格$^{[3]}$ |',
    '',
    '<table><tr><td>原始表格$^{[4]}$</td></tr></table>',
  ].join('\n')

  const result = await renderMarkdownForEbook(markdown, { title: '测试', markdownDirectory: directory })
  assert.equal(result.footnoteMarkersSuperscripted, 4)
  assert.equal(result.headingFootnoteMarkersRemoved, 3)
  assert.match(result.html, /<h1>给湘生的信<\/h1>/)
  assert.match(result.html, /<h1>五古 ·挽易昌陶<\/h1>/)
  assert.match(result.html, /正文<sup>\[2\]<\/sup>，无括号<sup>11<\/sup>/)
  assert.match(result.html, /表格<sup>\[3\]<\/sup>/)
  assert.match(result.html, /原始表格<sup>\[4\]<\/sup>/)
  assert.match(result.html, /<code>\$\^\{\[9\]\}\$<\/code>/)
  assert.match(result.html, /<pre><code[^>]*>\$\^\{\[5\]\}\$\n/)
  assert.ok(result.html.includes('公式$^{x}$与$x^{2}$'))
})
