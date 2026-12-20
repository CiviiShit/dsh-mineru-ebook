import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { renderMarkdownForEbook, resolveLocalImage } from '../lib/render.js'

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
