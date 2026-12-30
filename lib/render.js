/** Markdown-to-HTML preparation for Calibre. Document HTML is parsed with a strict allowlist. */

import { statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import MarkdownIt from 'markdown-it'
import sanitizeHtml from 'sanitize-html'

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff'])

function safeDecode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return undefined
  }
}

function htmlEscape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

const NUMERIC_DATE_PART = '(?:\\d{1,3}|[一二三四五六七八九十]{1,3})'
const DATE_YEAR = '(?:\\d{4}|[〇零○一二三四五六七八九]{4})'
const DATE_BODY = `${DATE_YEAR}年(?:${NUMERIC_DATE_PART}月(?:${NUMERIC_DATE_PART}日)?)?(?:初|中|末|春|夏|秋|冬)?`
const DATE_ONLY_HEADING_PATTERNS = [
  // "(1915年6月25日)" is a date line emitted as a heading, not a chapter title.
  new RegExp(`^\\(${DATE_BODY}\\)$`),
  // An unparenthesized full date is also a date line. A bare year (for example
  // "1901") is intentionally excluded because books use those as section titles.
  new RegExp(`^${DATE_YEAR}年(?:${NUMERIC_DATE_PART}月(?:${NUMERIC_DATE_PART}日)?|初|中|末|春|夏|秋|冬)$`),
]

function dateHeadingForm(value) {
  if (typeof value !== 'string') return undefined
  const normalized = value
    .normalize('NFKC')
    .replace(footnoteMarkerRegex(), '')
    .replace(/\[\d+\]/g, '')
    .replace(/\s+/gu, '')
    .trim()
  if (!normalized) return undefined
  if (!DATE_ONLY_HEADING_PATTERNS.some((pattern) => pattern.test(normalized))) return undefined
  return normalized.startsWith('(') && normalized.endsWith(')') ? 'parenthesized' : 'bare'
}

/**
 * Detect a paragraph-sized calendar date that OCR/VLM sometimes emits as a
 * heading. Parenthesized dates may be year-only; unparenthesized dates must
 * include a month or season so standalone chronological section headings stay
 * headings.
 */
export function isDateOnlyHeading(value) {
  return dateHeadingForm(value) !== undefined
}

function footnoteMarkerRegex() {
  return /\$\^\{\s*(?:\[(\d+)\]|(\d+))\s*\}\$/g
}

function replaceFootnoteMarkers(text, mode, counts) {
  let changed = false
  const output = text.replace(footnoteMarkerRegex(), (_match, bracketed, bare) => {
    changed = true
    if (mode === 'strip') {
      counts.removed += 1
      return ''
    }
    counts.superscripted += 1
    return `<sup>${bracketed === undefined ? bare : `[${bracketed}]`}</sup>`
  })
  return { text: output, changed }
}

function replaceFootnoteMarkersInHtml(html, mode, counts) {
  let changed = false
  const output = html.replace(/(<[^>]*>)|([^<]+)/g, (segment, tag, text) => {
    if (tag !== undefined) return segment
    const replaced = replaceFootnoteMarkers(text, mode, counts)
    if (replaced.changed) changed = true
    return replaced.text
  })
  return { text: output, changed }
}

function rewriteInlineFootnotes(inline, stripFromHeading, counts) {
  if (!inline?.children) return
  const removedBefore = counts.removed
  const next = []
  for (const child of inline.children) {
    if (child.type === 'text') {
      if (stripFromHeading) {
        const replaced = replaceFootnoteMarkers(child.content, 'strip', counts)
        if (!replaced.changed) {
          next.push(child)
          continue
        }
        const content = replaced.text.replace(/[ \t\u00A0]{2,}/g, ' ')
        if (content) next.push({ ...child, content })
        continue
      }
      let cursor = 0
      let found = false
      for (const match of child.content.matchAll(footnoteMarkerRegex())) {
        found = true
        if (match.index > cursor) next.push({ ...child, content: child.content.slice(cursor, match.index) })
        counts.superscripted += 1
        next.push({
          ...child,
          type: 'html_inline',
          content: `<sup>${match[1] === undefined ? match[2] : `[${match[1]}]`}</sup>`,
        })
        cursor = match.index + match[0].length
      }
      if (!found) {
        next.push(child)
        continue
      }
      if (cursor < child.content.length) next.push({ ...child, content: child.content.slice(cursor) })
      continue
    }
    if (child.type === 'html_inline') {
      const replaced = replaceFootnoteMarkersInHtml(child.content, stripFromHeading ? 'strip' : 'superscript', counts)
      next.push(replaced.changed ? { ...child, content: replaced.text } : child)
      continue
    }
    next.push(child)
  }
  inline.children = next

  // Removing a footnote from a heading commonly leaves a trailing space (and
  // sometimes a double space around the removed marker). Keep the visible
  // heading and generated TOC label clean without trimming between emphasis
  // spans.
  if (stripFromHeading && counts.removed > removedBefore) {
    for (let index = inline.children.length - 1; index >= 0; index -= 1) {
      const child = inline.children[index]
      if (child.type !== 'text') break
      child.content = child.content.replace(/[ \t\u00A0]+$/u, '')
      if (child.content) break
      inline.children.splice(index, 1)
    }
  }
}

/**
 * Resolve an image reference to a real file inside the extracted MinerU result.
 * External URLs, traversal attempts, and missing files are deliberately rejected.
 */
export function resolveLocalImage(reference, markdownDirectory) {
  if (typeof reference !== 'string') return undefined
  let raw = reference.trim()
  if (raw.length === 0 || raw.length > 2_048) return undefined
  if (raw.startsWith('<') && raw.endsWith('>')) raw = raw.slice(1, -1)
  raw = raw.split('#', 1)[0].split('?', 1)[0]
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw) || raw.startsWith('//') || raw.startsWith('/') || raw.startsWith('\\')) return undefined
  const decoded = safeDecode(raw.replaceAll('\\', '/'))
  if (!decoded || decoded.includes('\0')) return undefined
  const normalized = decoded.replaceAll('\\', '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return undefined
  const segments = normalized.split('/').filter((part) => part !== '' && part !== '.')
  if (segments.length === 0 || segments.some((part) => part === '..')) return undefined
  const extension = (segments.at(-1).match(/\.[^.]+$/) || [''])[0].toLowerCase()
  if (!ALLOWED_IMAGE_EXTENSIONS.has(extension)) return undefined

  const root = resolve(markdownDirectory)
  const candidate = resolve(root, ...segments)
  const offset = relative(root, candidate)
  if (!offset || offset.startsWith('..') || isAbsolute(offset)) return undefined
  try {
    if (!statSync(candidate).isFile()) return undefined
  } catch {
    return undefined
  }
  return {
    absolutePath: candidate,
    relativePath: offset.split(sep).join('/'),
    href: offset.split(sep).map(encodeURIComponent).join('/'),
  }
}

const ALLOWED_TAGS = [
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'col', 'colgroup',
  'dd', 'del', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre',
  'q', 's', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'tr', 'u', 'ul',
]

const ALLOWED_ATTRIBUTES = {
  '*': ['align', 'class', 'dir', 'lang', 'title'],
  a: ['href', 'name', 'id'],
  img: ['src', 'alt', 'width', 'height'],
  ol: ['start', 'type', 'reversed'],
  li: ['value'],
  col: ['span', 'width'],
  colgroup: ['span', 'width'],
  table: ['border', 'cellpadding', 'cellspacing', 'width', 'summary'],
  th: ['colspan', 'rowspan', 'scope', 'valign', 'width', 'height', 'abbr'],
  td: ['colspan', 'rowspan', 'valign', 'width', 'height'],
}

const BASE_CSS = `
body { line-height: 1.55; margin: 0 3%; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; page-break-after: avoid; }
h1 { margin-top: 1.1em; margin-bottom: 0.65em; }
h2 { margin-top: 1em; margin-bottom: 0.55em; }
p { margin: 0.55em 0; }
img { max-width: 100%; height: auto; }
table { border-collapse: collapse; width: 100%; margin: 0.8em 0; font-size: 0.9em; }
th, td { border: 1px solid #888888; padding: 4px 5px; vertical-align: top; text-align: left; }
th { font-weight: bold; background-color: #eeeeee; }
pre { white-space: pre-wrap; word-wrap: break-word; font-family: monospace; font-size: 0.85em; margin: 0.8em 0; }
code { font-family: monospace; }
blockquote { margin: 0.7em 0; padding-left: 0.9em; border-left: 3px solid #aaaaaa; }
`.trim()

/**
 * Render extracted Markdown into a self-contained, sanitized reading document.
 * @param {string} markdown
 * @param {{ title: string, markdownDirectory: string }} options
 */
export async function renderMarkdownForEbook(markdown, { title, markdownDirectory }) {
  const md = new MarkdownIt({ html: true, linkify: true, typographer: false, breaks: false })
  const env = {}
  const tokens = md.parse(markdown, env)
  const normalizedDateHeadings = []
  for (let index = 0; index + 2 < tokens.length; index += 1) {
    const open = tokens[index]
    const inline = tokens[index + 1]
    const close = tokens[index + 2]
    if (open.type !== 'heading_open' || inline.type !== 'inline' || close.type !== 'heading_close') continue
    const dateForm = dateHeadingForm(inline.content)
    if (!dateForm) continue
    // A bare date is only treated as a subtitle when it immediately follows a
    // heading. Otherwise a chronology/diary that uses full dates as chapter
    // headings keeps those headings. Parenthesized dates always describe the
    // preceding title and are normalised here.
    const followsHeading = index > 0 && tokens[index - 1].type === 'heading_close'
    if (dateForm === 'bare' && !followsHeading) continue
    // Keep the date with its following body/footnotes. A heading here would
    // create a title-only chapter page before Calibre inserts a page break.
    open.type = 'paragraph_open'
    open.tag = 'p'
    open.attrs = null
    close.type = 'paragraph_close'
    close.tag = 'p'
    close.attrs = null
    normalizedDateHeadings.push(inline.content.trim())
  }
  const footnoteMarkers = { superscripted: 0, removed: 0 }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.type === 'inline') {
      const isHeading = index > 0 && tokens[index - 1].type === 'heading_open'
      rewriteInlineFootnotes(token, isHeading, footnoteMarkers)
    } else if (token.type === 'html_block') {
      const replaced = replaceFootnoteMarkersInHtml(token.content, 'superscript', footnoteMarkers)
      if (replaced.changed) token.content = replaced.text
    }
  }
  const markdownWithHtml = md.renderer.render(tokens, md.options, env)
  let imagesAvailable = 0
  let imagesUnavailable = 0
  const used = new Set()
  const missing = new Set()

  // MinerU's full.md includes HTML tables. Keep safe structural HTML, while
  // rejecting scripts, styles, event handlers, embeds, and remote images.
  const renderedBody = sanitizeHtml(markdownWithHtml, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: ALLOWED_ATTRIBUTES,
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: [] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    parser: { lowerCaseTags: true, lowerCaseAttributeNames: true },
    transformTags: {
      img(tagName, attribs) {
        const source = attribs.src || ''
        const alt = (attribs.alt || attribs.title || '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 300)
        const resolved = resolveLocalImage(source, markdownDirectory)
        if (!resolved) {
          imagesUnavailable += 1
          if (source) missing.add(source)
          return { tagName: 'span', attribs: {}, text: `[Image${alt ? ': ' + alt : ''}]` }
        }
        imagesAvailable += 1
        used.add(resolved.relativePath)
        return { tagName: 'img', attribs: { ...attribs, src: resolved.href, alt } }
      },
    },
  })

  const html = [
    '<!DOCTYPE html>',
    '<html>',
    '<head>',
    '<meta http-equiv="Content-Type" content="text/html; charset=utf-8">',
    `<title>${htmlEscape(title)}</title>`,
    `<style>${BASE_CSS}</style>`,
    '</head>',
    '<body>',
    renderedBody,
    '</body>',
    '</html>',
    '',
  ].join('\n')

  return {
    html,
    imagesAvailable,
    imagesUnavailable,
    imagesUsed: [...used],
    missingImages: [...missing],
    normalizedDateHeadings: normalizedDateHeadings.length,
    normalizedDateHeadingTexts: normalizedDateHeadings,
    footnoteMarkersSuperscripted: footnoteMarkers.superscripted,
    headingFootnoteMarkersRemoved: footnoteMarkers.removed,
  }
}
