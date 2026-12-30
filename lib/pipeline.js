/** End-to-end local PDF/Word -> MinerU -> Markdown/assets -> reflowable EPUB or legacy MOBI. */

import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { convertHtmlToEbook, findCalibreExecutable, verifyEbook } from './calibre.js'
import { auditAndCleanEpub } from './epub.js'
import { MineruEbookError } from './errors.js'
import { downloadResultFile, loadMineruSettings, MAX_MARKDOWN_BYTES, parseWithAgent, parseWithPrecision, PRECISE_MAX_BYTES, TOKENLESS_MAX_BYTES } from './mineru.js'
import { renderMarkdownForEbook } from './render.js'
import { extractZipSafely } from './zip.js'

const MAX_ARCHIVE_DOWNLOAD_BYTES = 1536 * 1024 * 1024
const MAX_MARKDOWN_READ_BYTES = 64 * 1024 * 1024
export const DEFAULT_EBOOK_FORMAT = 'epub'
export const EBOOK_FORMAT_CHOICES = Object.freeze(['epub', 'mobi', 'both'])
export const SUPPORTED_SOURCE_EXTENSIONS = Object.freeze(['.pdf', '.docx', '.doc'])
export const LIGHTWEIGHT_SOURCE_EXTENSIONS = Object.freeze(['.pdf', '.docx'])

async function pathExists(candidate) {
  try {
    await access(candidate)
    return true
  } catch {
    return false
  }
}

function asFriendlyFsError(error, message, code) {
  if (error instanceof MineruEbookError) return error
  return new MineruEbookError(code, `${message}: ${error?.message || 'filesystem error'}`, { cause: error })
}

async function chooseMode(requestedMode, apiKey, size, sourceExtension) {
  if (requestedMode === 'precision') {
    if (!apiKey) {
      throw new MineruEbookError('MINERU_TOKEN_REQUIRED', 'Precise MinerU parsing requires an API token. Set MINERU_API_KEY and retry, or use mode "lightweight" for the free tokenless API.')
    }
    return 'precision'
  }
  if (requestedMode === 'lightweight') {
    if (!LIGHTWEIGHT_SOURCE_EXTENSIONS.includes(sourceExtension)) {
      throw new MineruEbookError('UNSUPPORTED_SOURCE', 'The free lightweight MinerU API accepts PDF and DOCX, not legacy .doc. Set MINERU_API_KEY to use the precise API or save the document as .docx.')
    }
    return 'lightweight'
  }
  const automatic = apiKey ? 'precision' : 'lightweight'
  if (automatic === 'lightweight' && !LIGHTWEIGHT_SOURCE_EXTENSIONS.includes(sourceExtension)) {
    throw new MineruEbookError('MINERU_TOKEN_REQUIRED', 'Legacy .doc input requires the precise MinerU API because the free lightweight API accepts only PDF and DOCX. Set MINERU_API_KEY, or save the document as .docx and retry.')
  }
  if (automatic === 'lightweight' && size > TOKENLESS_MAX_BYTES) {
    throw new MineruEbookError('MINERU_TOKEN_REQUIRED', 'The document is larger than the free lightweight API limit of 10 MB. Set MINERU_API_KEY to use the precise MinerU API (up to 200 MB).')
  }
  return automatic
}

function formatsFor(requestedFormat) {
  if (requestedFormat === undefined || requestedFormat === null || requestedFormat === '') return ['epub']
  if (!EBOOK_FORMAT_CHOICES.includes(requestedFormat)) {
    throw new MineruEbookError('INVALID_REQUEST', 'format must be epub, mobi, or both')
  }
  return requestedFormat === 'both' ? ['epub', 'mobi'] : [requestedFormat]
}

async function publishResult({ outputDir, staging, extracted, markdownPath, htmlPath, stagedOutputs, overwrite }) {
  const assetsDir = join(outputDir, `${staging.stem}_mineru`)
  const backupAssets = join(staging.path, 'previous-assets')
  const backups = stagedOutputs.map((_output, index) => join(staging.path, `previous-output-${index}`))
  let backedUpAssets = false
  const backedUpOutputs = []
  let movedAssets = false
  const movedOutputs = []
  try {
    if (overwrite) {
      if (await pathExists(assetsDir)) {
        await rename(assetsDir, backupAssets)
        backedUpAssets = true
      }
      for (let index = 0; index < stagedOutputs.length; index += 1) {
        if (await pathExists(stagedOutputs[index].path)) {
          await rename(stagedOutputs[index].path, backups[index])
          backedUpOutputs.push(index)
        }
      }
    }
    await rename(extracted, assetsDir)
    movedAssets = true
    for (let index = 0; index < stagedOutputs.length; index += 1) {
      await rename(stagedOutputs[index].stagedPath, stagedOutputs[index].path)
      movedOutputs.push(index)
    }
  } catch (error) {
    for (const index of movedOutputs.reverse()) await rm(stagedOutputs[index].path, { force: true }).catch(() => {})
    if (movedAssets) await rm(assetsDir, { recursive: true, force: true }).catch(() => {})
    for (const index of backedUpOutputs.reverse()) await rename(backups[index], stagedOutputs[index].path).catch(() => {})
    if (backedUpAssets) await rename(backupAssets, assetsDir).catch(() => {})
    throw new MineruEbookError('PUBLISH_FAILED', `Could not publish the generated e-book and Markdown assets: ${error?.message || 'filesystem error'}`, { cause: error })
  }
  return {
    assetsDir,
    markdownPath: join(assetsDir, relative(extracted, markdownPath)),
    htmlPath: join(assetsDir, relative(extracted, htmlPath)),
    outputs: stagedOutputs.map(({ format, path, bytes }) => ({ format, path, bytes })),
    primaryPath: stagedOutputs[0].path,
  }
}

/**
 * Run the full conversion. Every output is staged first; only a complete,
 * verified EPUB/MOBI and its Markdown assets are moved to the requested directory.
 */
export async function convertDocumentToEbook({
  cwd,
  filePath: rawFilePath,
  outputDir: rawOutputDir,
  title: rawTitle,
  format: requestedFormat = DEFAULT_EBOOK_FORMAT,
  mode: requestedMode = 'auto',
  model = 'vlm',
  language = 'ch',
  bookLanguage,
  ocr = false,
  formula = true,
  table = true,
  pages,
  overwrite = false,
  apiKey,
  signal,
  onProgress,
  settings = loadMineruSettings(),
}) {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('cancelled')
  if (typeof rawFilePath !== 'string' || rawFilePath.trim() === '') {
    throw new MineruEbookError('INVALID_REQUEST', 'file_path must be a non-empty path to a local PDF, DOCX, or DOC document')
  }
  const formats = formatsFor(requestedFormat)
  const baseCwd = cwd || process.cwd()
  const filePath = isAbsolute(rawFilePath) ? resolve(rawFilePath) : resolve(baseCwd, rawFilePath)
  const sourceExtension = extname(filePath).toLowerCase()
  if (!SUPPORTED_SOURCE_EXTENSIONS.includes(sourceExtension)) {
    throw new MineruEbookError('UNSUPPORTED_FILE', `Only local PDF, DOCX, and legacy DOC files can be converted by this tool: ${filePath}`)
  }
  let sourceInfo
  try {
    sourceInfo = await stat(filePath)
  } catch (error) {
    throw asFriendlyFsError(error, 'The source document cannot be accessed', 'SOURCE_NOT_FOUND')
  }
  if (!sourceInfo.isFile()) throw new MineruEbookError('SOURCE_NOT_FOUND', `The source is not a regular file: ${filePath}`)
  if (sourceInfo.size === 0) throw new MineruEbookError('SOURCE_EMPTY', 'The source document is empty')
  if (sourceInfo.size > PRECISE_MAX_BYTES) {
    throw new MineruEbookError('FILE_TOO_LARGE', 'The document exceeds the MinerU precise-API limit of 200 MB')
  }
  if (pages && sourceExtension !== '.pdf') {
    throw new MineruEbookError('UNSUPPORTED_OPTION', 'pages is supported only for PDF inputs; Word documents do not expose a MinerU page selection')
  }

  const outputDir = rawOutputDir ? (isAbsolute(rawOutputDir) ? resolve(rawOutputDir) : resolve(baseCwd, rawOutputDir)) : dirname(filePath)
  const sourceName = basename(filePath)
  const stem = basename(filePath, extname(filePath))
  const title = cleanTitle(rawTitle) || stem.slice(0, 300)
  const finalOutputs = formats.map((candidateFormat) => join(outputDir, `${stem}.${candidateFormat}`))
  const finalAssets = join(outputDir, `${stem}_mineru`)
  if (!overwrite) {
    for (const finalOutput of finalOutputs) {
      if (await pathExists(finalOutput)) {
        throw new MineruEbookError('OUTPUT_EXISTS', `Output already exists: ${finalOutput}. Pass overwrite: true or choose another output_dir.`)
      }
    }
    if (await pathExists(finalAssets)) {
      throw new MineruEbookError('OUTPUT_EXISTS', `Markdown asset directory already exists: ${finalAssets}. Pass overwrite: true or choose another output_dir.`)
    }
  }

  try {
    await mkdir(outputDir, { recursive: true })
  } catch (error) {
    throw asFriendlyFsError(error, 'The output directory cannot be created', 'OUTPUT_UNWRITABLE')
  }
  const mode = await chooseMode(requestedMode, apiKey, sourceInfo.size, sourceExtension)
  const stagingPath = join(outputDir, `.mineru-ebook-${randomUUID()}`)
  try {
    await mkdir(stagingPath, { recursive: false })
  } catch (error) {
    throw asFriendlyFsError(error, 'A private staging directory cannot be created in the output directory', 'OUTPUT_UNWRITABLE')
  }

  const staging = { path: stagingPath, stem }
  let extracted
  let markdownPath
  let markdownDirectory
  let parsed
  try {
    onProgress?.(mode === 'precision' ? 'starting MinerU precise parsing' : 'starting MinerU lightweight parsing')
    const parseLanguage = language || 'ch'
    const options = { model, language: parseLanguage, ocr, formula, table, ...(pages ? { pages } : {}) }
    if (mode === 'precision') {
      parsed = await parseWithPrecision({
        filePath,
        fileName: sourceName,
        size: sourceInfo.size,
        token: apiKey,
        options,
        signal,
        onProgress,
        settings,
      })
      const archivePath = join(stagingPath, 'mineru-result.zip')
      onProgress?.('downloading the MinerU result archive')
      await downloadResultFile(parsed.archiveUrl, archivePath, MAX_ARCHIVE_DOWNLOAD_BYTES, { signal, timeoutMs: settings.downloadTimeoutMs })
      onProgress?.('extracting the MinerU result archive')
      extracted = join(stagingPath, 'extracted')
      const archive = await extractZipSafely(archivePath, extracted, { signal })
      const candidates = archive.files.filter((name) => basename(name).toLowerCase() === 'full.md')
      if (candidates.length === 0) {
        throw new MineruEbookError('RESULT_MISSING_MARKDOWN', 'The MinerU result archive contains no full.md')
      }
      candidates.sort((a, b) => a.length - b.length)
      markdownPath = join(extracted, ...candidates[0].split('/'))
      markdownDirectory = dirname(markdownPath)
    } else {
      parsed = await parseWithAgent({
        filePath,
        fileName: sourceName,
        size: sourceInfo.size,
        options,
        signal,
        onProgress,
        settings,
      })
      extracted = join(stagingPath, 'extracted')
      await mkdir(extracted, { recursive: true })
      markdownPath = join(extracted, 'full.md')
      onProgress?.('downloading the MinerU Markdown result')
      await downloadResultFile(parsed.markdownUrl, markdownPath, MAX_MARKDOWN_BYTES, { signal, timeoutMs: settings.downloadTimeoutMs })
      markdownDirectory = extracted
    }
    signal?.throwIfAborted()

    const markdownInfo = await stat(markdownPath)
    if (markdownInfo.size > MAX_MARKDOWN_READ_BYTES) {
      throw new MineruEbookError('RESULT_TOO_LARGE', 'The parsed Markdown exceeds the local conversion limit of 64 MB')
    }
    let markdown = await readFile(markdownPath, 'utf8')
    if (markdown.charCodeAt(0) === 0xFEFF) markdown = markdown.slice(1)
    if (markdown.trim().length === 0) throw new MineruEbookError('EMPTY_PARSE_RESULT', 'MinerU returned an empty Markdown document')

    onProgress?.('preparing the e-book document')
    const rendered = await renderMarkdownForEbook(markdown, { title, markdownDirectory })
    const htmlPath = join(markdownDirectory, 'full.html')
    await writeFile(htmlPath, rendered.html, { encoding: 'utf8', flag: 'wx' })

    const executable = findCalibreExecutable(process.env)
    if (!executable) {
      throw new MineruEbookError('CALIBRE_NOT_FOUND', 'Calibre ebook-convert was not found. Install Calibre Portable under ~/.dsh/mineru-ebook or set MINERU_EBOOK_CALIBRE to ebook-convert.exe.')
    }
    const stagedOutputs = []
    let pageAudit
    for (const ebookFormat of formats) {
      const stagedPath = join(stagingPath, `book.${ebookFormat}`)
      onProgress?.(`converting the parsed document to ${ebookFormat.toUpperCase()} with Calibre`)
      await convertHtmlToEbook({
        executable,
        inputHtml: htmlPath,
        outputPath: stagedPath,
        format: ebookFormat,
        title,
        language: bookLanguage,
        signal,
      })
      if (ebookFormat === 'epub') {
        onProgress?.('auditing EPUB pages for blank or heading-only content')
        pageAudit = await auditAndCleanEpub(stagedPath, { signal })
        if (pageAudit.modified) await verifyEbook(stagedPath, 'epub')
      }
      signal?.throwIfAborted()
      const info = await stat(stagedPath)
      stagedOutputs.push({ format: ebookFormat, stagedPath, path: join(outputDir, `${stem}.${ebookFormat}`), bytes: info.size })
    }
    const warningList = []
    if (mode === 'lightweight') {
      warningList.push('Lightweight mode returns Markdown only; images are not included. Set MINERU_API_KEY for the precise API with images.')
    }
    if (rendered.imagesUnavailable > 0) {
      warningList.push(`${rendered.imagesUnavailable} image reference(s) were not embedded because the image was absent, remote, or unsupported.`)
    }
    if (pageAudit?.headingOnlyPages?.length > 0) {
      const examples = pageAudit.headingOnlyPages
        .slice(0, 3)
        .map((page) => page.headings.join(' / '))
        .filter(Boolean)
        .join('; ')
      warningList.push(`${pageAudit.headingOnlyPages.length} EPUB page(s) contain headings but no body text or images. They were kept to avoid losing titles${examples ? `; review: ${examples}` : ''}.`)
    }
    if (pageAudit?.blankPages?.length > 0) {
      warningList.push(`${pageAudit.blankPages.length} truly blank EPUB page(s) were kept because they are referenced by the table of contents, navigation, or guide.`)
    }
    const markdownFinalInfo = await stat(markdownPath)
    const htmlInfo = await stat(htmlPath)
    onProgress?.('publishing e-book and Markdown assets')
    const published = await publishResult({
      outputDir,
      staging,
      extracted,
      markdownPath,
      htmlPath,
      stagedOutputs,
      overwrite,
    })
    return {
      ...published,
      format: requestedFormat,
      title,
      mode,
      provider: parsed.provider,
      model: parsed.model,
      language: parseLanguage,
      sourcePath: filePath,
      sourceExtension,
      sourceBytes: sourceInfo.size,
      pages: parsed.pages,
      markdownBytes: markdownFinalInfo.size,
      htmlBytes: htmlInfo.size,
      imagesAvailable: rendered.imagesAvailable,
      imagesUnavailable: rendered.imagesUnavailable,
      imagesUsed: rendered.imagesUsed.length,
      normalizedDateHeadings: rendered.normalizedDateHeadings,
      footnoteMarkersSuperscripted: rendered.footnoteMarkersSuperscripted,
      headingFootnoteMarkersRemoved: rendered.headingFootnoteMarkersRemoved,
      pageAudit,
      warnings: warningList,
    }
  } finally {
    await rm(stagingPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(() => {})
  }
}

function cleanTitle(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)
}

export function formatResultSummary(result) {
  const lines = []
  for (const output of result.outputs) {
    lines.push(`${output.format.toUpperCase()} ready: ${output.path} (${formatBytes(output.bytes)})`)
  }
  lines.push(
    `Markdown: ${result.markdownPath}`,
    `HTML: ${result.htmlPath}`,
    `Assets directory: ${result.assetsDir}`,
    `Parser: MinerU ${result.mode === 'precision' ? `precise API (${result.model})` : 'lightweight tokenless API'}`,
  )
  if (Number.isFinite(result.pages) && result.pages > 0) lines.push(`Source pages: ${result.pages}`)
  lines.push(`Local images referenced: ${result.imagesUsed}; unavailable image references: ${result.imagesUnavailable}`)
  if (Number.isFinite(result.normalizedDateHeadings) && result.normalizedDateHeadings > 0) {
    lines.push(`Layout cleanup: kept ${result.normalizedDateHeadings} date-only heading(s) with the following text instead of starting a new chapter.`)
  }
  const superscriptedFootnotes = result.footnoteMarkersSuperscripted || 0
  const removedHeadingFootnotes = result.headingFootnoteMarkersRemoved || 0
  if (superscriptedFootnotes > 0 || removedHeadingFootnotes > 0) {
    lines.push(`Footnote cleanup: rendered ${superscriptedFootnotes} in-text marker(s) as real superscripts; removed ${removedHeadingFootnotes} from headings and navigation.`)
  }
  if (result.pageAudit) {
    const removed = result.pageAudit.removedBlankPages?.length || 0
    const headingOnly = result.pageAudit.headingOnlyPages?.length || 0
    const keptBlank = result.pageAudit.blankPages?.length || 0
    let line = `Page audit: ${removed} truly blank page(s) removed; ${headingOnly} heading-only page(s) flagged`
    if (keptBlank > 0) line += `; ${keptBlank} referenced blank page(s) kept`
    lines.push(`${line}.`)
  }
  if (result.warnings.length > 0) lines.push(`Warnings: ${result.warnings.join(' ')}`)
  return lines.join('\n')
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
