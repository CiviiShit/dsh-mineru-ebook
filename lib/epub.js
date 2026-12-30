/** Post-conversion EPUB page audit, safe blank-page pruning, and heading-only page reporting. */

import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { posix } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { parseDocument } from 'htmlparser2'
import yauzl from 'yauzl'
import yazl from 'yazl'
import { MineruEbookError } from './errors.js'

const MAX_XML_ENTRY_BYTES = 64 * 1024 * 1024
const XML_OPTIONS = {
  xmlMode: true,
  decodeEntities: true,
  lowerCaseTags: true,
  lowerCaseAttributeNames: true,
}
const INDEXED_XML_OPTIONS = { ...XML_OPTIONS, withStartIndices: true, withEndIndices: true }

const INVISIBLE_TEXT = /[\s\u00A0\u00AD\u1680\u180E\u2000-\u200D\u202F\u205F\u2060\u3000\uFEFF]+/gu
const SKIP_TAGS = new Set(['head', 'title', 'meta', 'link', 'base', 'script', 'style', 'noscript', 'template'])
// Elements that make a page visibly non-empty even when they contain no text.
const GRAPHIC_TAGS = new Set([
  'img', 'image', 'svg', 'video', 'audio', 'canvas', 'object', 'embed', 'iframe',
  'picture', 'figure', 'table', 'hr',
])

function auditError(message, cause) {
  return new MineruEbookError('EPUB_AUDIT_FAILED', message, { cause })
}

function localName(node) {
  const name = typeof node?.name === 'string' ? node.name : ''
  const colon = name.lastIndexOf(':')
  return (colon === -1 ? name : name.slice(colon + 1)).toLowerCase()
}

function attribute(node, name) {
  const attributes = node?.attribs
  if (!attributes) return undefined
  return attributes[name] ?? attributes[name.toLowerCase()]
}

function elementChildren(node, name) {
  return (node?.children || []).filter((child) => child.type === 'tag' && localName(child) === name)
}

function findFirstElement(node, name) {
  if (!node) return undefined
  if (node.type === 'tag' && localName(node) === name) return node
  for (const child of node.children || []) {
    const found = findFirstElement(child, name)
    if (found) return found
  }
  return undefined
}

function findElements(node, name, results = []) {
  if (!node) return results
  if (node.type === 'tag' && localName(node) === name) results.push(node)
  for (const child of node.children || []) findElements(child, name, results)
  return results
}

function visibleText(value) {
  return String(value).replace(INVISIBLE_TEXT, ' ').trim()
}

function collapsedText(parts) {
  return visibleText(parts.join(' ')).replace(/\s+/gu, ' ')
}

function analyzeXhtml(raw) {
  let document
  try {
    document = parseDocument(raw, XML_OPTIONS)
  } catch (error) {
    throw auditError(`An EPUB page is not readable XML: ${error.message}`, error)
  }
  const body = findFirstElement(document, 'body') || document
  const state = { text: [], textOutsideHeadings: [], headings: [], graphics: 0 }

  const walk = (node, inHeading) => {
    if (node.type === 'text' || node.type === 'cdata') {
      const text = visibleText(node.data)
      if (!text) return
      state.text.push(text)
      if (!inHeading) state.textOutsideHeadings.push(text)
      return
    }
    if (node.type !== 'tag' && node.type !== 'script' && node.type !== 'style') return
    const name = localName(node)
    if (SKIP_TAGS.has(name)) return
    if (GRAPHIC_TAGS.has(name)) {
      state.graphics += 1
      return
    }
    const heading = /^h[1-6]$/.test(name)
    if (heading) {
      const textStart = state.text.length
      for (const child of node.children || []) walk(child, true)
      const headingText = collapsedText(state.text.slice(textStart))
      if (headingText) state.headings.push(headingText)
      return
    }
    for (const child of node.children || []) walk(child, inHeading)
  }
  walk(body, false)

  const text = collapsedText(state.text)
  const textOutsideHeadings = collapsedText(state.textOutsideHeadings)
  return {
    text,
    textOutsideHeadings,
    headings: state.headings,
    graphics: state.graphics,
    blank: text.length === 0 && state.graphics === 0,
    headingOnly: text.length > 0 && textOutsideHeadings.length === 0 && state.headings.length > 0 && state.graphics === 0,
  }
}

function normalizeArchivePath(baseDirectory, href) {
  if (typeof href !== 'string' || href.trim() === '') throw auditError('The EPUB contains an empty or invalid resource path')
  const withoutFragment = href.trim().split('#', 1)[0].split('?', 1)[0]
  let decoded
  try {
    decoded = decodeURIComponent(withoutFragment)
  } catch {
    decoded = withoutFragment
  }
  decoded = decoded.replaceAll('\\', '/')
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(decoded) || decoded.startsWith('/')) {
    throw auditError(`The EPUB contains an unsupported absolute resource path: ${href}`)
  }
  const resolved = posix.normalize(posix.join(baseDirectory || '.', decoded))
  if (resolved === '.' || resolved === '..' || resolved.startsWith('../') || resolved.startsWith('/')) {
    throw auditError(`The EPUB contains an unsafe resource path: ${href}`)
  }
  return resolved
}

function entryPath(name) {
  return posix.normalize(String(name).replaceAll('\\', '/')).replace(/^\.\//, '')
}

function archiveDirectory(path) {
  const directory = posix.dirname(path)
  return directory === '.' ? '' : directory
}

async function openSourceZip(path) {
  return await yauzl.openPromise(path, { lazyEntries: true, autoClose: false, validateEntrySizes: true })
}

async function listFileEntries(zip) {
  const entries = []
  for await (const entry of zip.eachEntry()) {
    if (!entry.fileName.endsWith('/')) entries.push(entry)
  }
  return entries
}

async function readZipEntry(zip, entry, limit = MAX_XML_ENTRY_BYTES) {
  if (entry.uncompressedSize > limit) {
    throw auditError(`The EPUB resource is too large to audit: ${entry.fileName}`)
  }
  const chunks = []
  let total = 0
  const stream = await zip.openReadStreamPromise(entry)
  for await (const chunk of stream) {
    total += chunk.length
    if (total > limit) throw auditError(`The EPUB resource is too large to audit: ${entry.fileName}`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function textEntry(zip, byPath, path, label) {
  const entry = byPath.get(path)
  if (!entry) throw auditError(`The EPUB is missing ${label}: ${path}`)
  return readZipEntry(zip, entry).then((buffer) => buffer.toString('utf8').replace(/^\uFEFF/, ''))
}

async function readStructure(zip, entries) {
  const byPath = new Map(entries.map((entry) => [entryPath(entry.fileName), entry]))
  const containerEntry = byPath.get('META-INF/container.xml')
  if (!containerEntry) throw auditError('The EPUB is missing META-INF/container.xml')
  const containerText = await textEntry(zip, byPath, 'META-INF/container.xml', 'the container file')
  const container = parseDocument(containerText, XML_OPTIONS)
  const rootfile = findFirstElement(container, 'rootfile')
  const opfPath = normalizeArchivePath('', attribute(rootfile, 'full-path'))
  const opfText = await textEntry(zip, byPath, opfPath, 'the OPF package')
  const packageDocument = parseDocument(opfText, XML_OPTIONS)
  const manifestNode = findFirstElement(packageDocument, 'manifest')
  const spineNode = findFirstElement(packageDocument, 'spine')
  if (!manifestNode || !spineNode) throw auditError('The EPUB OPF package is missing its manifest or spine')

  const items = elementChildren(manifestNode, 'item').map((node) => {
    const href = attribute(node, 'href')
    return {
      id: attribute(node, 'id'),
      href,
      path: href ? normalizeArchivePath(archiveDirectory(opfPath), href) : undefined,
      mediaType: attribute(node, 'media-type') || '',
      properties: attribute(node, 'properties') || '',
    }
  }).filter((item) => item.id && item.path)
  const itemById = new Map(items.map((item) => [item.id, item]))
  const spine = elementChildren(spineNode, 'itemref').map((node) => attribute(node, 'idref')).filter(Boolean)
  const tocId = attribute(spineNode, 'toc')
  const guideNode = findFirstElement(packageDocument, 'guide')
  const guidePaths = new Set()
  for (const reference of elementChildren(guideNode, 'reference')) {
    const href = attribute(reference, 'href')
    if (href) guidePaths.add(normalizeArchivePath(archiveDirectory(opfPath), href))
  }

  const tocItem = itemById.get(tocId) || items.find((item) => item.mediaType === 'application/x-dtbncx+xml')
  const tocPaths = new Set()
  if (tocItem && byPath.has(tocItem.path)) {
    const tocText = await textEntry(zip, byPath, tocItem.path, 'the NCX table of contents')
    const tocDocument = parseDocument(tocText, XML_OPTIONS)
    for (const content of findElements(tocDocument, 'content')) {
      const src = attribute(content, 'src')
      if (src) tocPaths.add(normalizeArchivePath(archiveDirectory(tocItem.path), src))
    }
  }

  const navPaths = new Set()
  const navItem = items.find((item) => item.properties.split(/\s+/).includes('nav'))
  if (navItem && byPath.has(navItem.path)) {
    const navText = await textEntry(zip, byPath, navItem.path, 'the EPUB navigation document')
    const navDocument = parseDocument(navText, XML_OPTIONS)
    for (const anchor of findElements(navDocument, 'a')) {
      const href = attribute(anchor, 'href')
      if (href) navPaths.add(normalizeArchivePath(archiveDirectory(navItem.path), href))
    }
  }

  return { byPath, opfPath, opfText, packageDocument, spineNode, manifestNode, items, itemById, spine, tocItem, tocPaths, navPaths, guidePaths }
}

function pageReferenceReasons(path, structure) {
  const reasons = []
  if (structure.tocPaths.has(path)) reasons.push('table of contents')
  if (structure.navPaths.has(path)) reasons.push('EPUB navigation')
  if (structure.guidePaths.has(path)) reasons.push('cover/guide')
  return reasons
}

function summarizePage(spineIndex, itemId, item, analysis, structure) {
  return {
    spineIndex,
    idref: itemId,
    href: item?.path,
    headings: analysis.headings.slice(0, 5).map((heading) => heading.slice(0, 200)),
    referencedBy: pageReferenceReasons(item?.path, structure),
  }
}

async function inspectEpub(path) {
  const zip = await openSourceZip(path)
  try {
    const entries = await listFileEntries(zip)
    const structure = await readStructure(zip, entries)
    const blankPages = []
    const headingOnlyPages = []
    for (const [offset, idref] of structure.spine.entries()) {
      const item = structure.itemById.get(idref)
      if (!item) throw auditError(`The EPUB spine references a missing manifest item: ${idref}`)
      const entry = structure.byPath.get(item.path)
      if (!entry) throw auditError(`The EPUB spine references a missing page: ${item.path}`)
      const raw = (await readZipEntry(zip, entry)).toString('utf8').replace(/^\uFEFF/, '')
      const analysis = analyzeXhtml(raw)
      const details = summarizePage(offset + 1, idref, item, analysis, structure)
      if (analysis.blank) blankPages.push(details)
      else if (analysis.headingOnly) headingOnlyPages.push(details)
    }
    return {
      totalSpineItems: structure.spine.length,
      blankPages,
      headingOnlyPages,
    }
  } finally {
    zip.close()
  }
}

function removeSourceRanges(source, ranges) {
  if (ranges.length === 0) return source
  const ordered = [...ranges].sort((left, right) => left.start - right.start)
  const pieces = []
  let cursor = 0
  for (const range of ordered) {
    if (range.start < cursor) continue
    pieces.push(source.slice(cursor, range.start))
    cursor = range.end + 1
  }
  pieces.push(source.slice(cursor))
  return pieces.join('')
}

function pruneOpf(opfText, removedIds) {
  if (removedIds.size === 0) return opfText
  const document = parseDocument(opfText, INDEXED_XML_OPTIONS)
  const manifest = findFirstElement(document, 'manifest')
  const spine = findFirstElement(document, 'spine')
  const ranges = []
  for (const item of elementChildren(manifest, 'item')) {
    if (removedIds.has(attribute(item, 'id'))) ranges.push({ start: item.startIndex, end: item.endIndex })
  }
  for (const itemref of elementChildren(spine, 'itemref')) {
    if (removedIds.has(attribute(itemref, 'idref'))) ranges.push({ start: itemref.startIndex, end: itemref.endIndex })
  }
  return removeSourceRanges(opfText, ranges)
}

async function rewriteWithoutPages(path, removedPages) {
  const removedIds = new Set(removedPages.map((page) => page.idref))
  const removedPaths = new Set(removedPages.map((page) => page.href))
  const sourceZip = await openSourceZip(path)
  const temporaryPath = `${path}.audit-${randomUUID()}`
  try {
    const entries = await listFileEntries(sourceZip)
    const structure = await readStructure(sourceZip, entries)
    const byPath = structure.byPath
    const remainingPaths = new Set(structure.items
      .filter((item) => !removedIds.has(item.id))
      .map((item) => item.path))
    const pathsToDrop = new Set([...removedPaths].filter((candidate) => !remainingPaths.has(candidate)))
    const newOpf = pruneOpf(structure.opfText, removedIds)
    const mimetype = byPath.get('mimetype')
    if (!mimetype) throw auditError('The generated EPUB is missing its mimetype entry')
    const mimetypeData = await readZipEntry(sourceZip, mimetype, 128)

    const zip = new yazl.ZipFile()
    const outputPromise = pipeline(zip.outputStream, createWriteStream(temporaryPath, { flags: 'wx' }))
    zip.addBuffer(mimetypeData, mimetype.fileName, {
      compress: false,
      mtime: mimetype.getLastModDate(),
    })
    for (const entry of entries) {
      const name = entryPath(entry.fileName)
      if (name === 'mimetype' || pathsToDrop.has(name)) continue
      if (name === structure.opfPath) {
        zip.addBuffer(Buffer.from(newOpf, 'utf8'), entry.fileName, {
          compress: true,
          mtime: entry.getLastModDate(),
        })
        continue
      }
      zip.addReadStreamLazy(entry.fileName, {
        compress: true,
        mtime: entry.getLastModDate(),
      }, (callback) => {
        sourceZip.openReadStream(entry, callback)
      })
    }
    zip.end()
    await outputPromise
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {})
    throw error
  } finally {
    sourceZip.close()
  }
  try {
    await rename(temporaryPath, path)
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {})
    throw auditError(`The cleaned EPUB could not replace the staged output: ${error.message}`, error)
  }
}

/**
 * Audit every spine document in a generated EPUB. Truly blank, unreferenced
 * pages are removed from the spine, manifest, and ZIP. Heading-only pages are
 * never deleted because doing so would discard real titles; they are reported
 * so the caller can surface them for review.
 */
export async function auditAndCleanEpub(path, { signal } = {}) {
  try {
    signal?.throwIfAborted()
    const initial = await inspectEpub(path)
    const removable = initial.blankPages.filter((page) => page.referencedBy.length === 0)
    if (removable.length === 0) {
      return {
        ...initial,
        removedBlankPages: [],
        modified: false,
      }
    }
    signal?.throwIfAborted()
    await rewriteWithoutPages(path, removable)
    signal?.throwIfAborted()
    const final = await inspectEpub(path)
    return {
      ...final,
      removedBlankPages: removable,
      modified: true,
    }
  } catch (error) {
    if (error instanceof MineruEbookError) throw error
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : error
    throw auditError(`The generated EPUB could not be audited page by page: ${error?.message || 'unknown error'}`, error)
  }
}
