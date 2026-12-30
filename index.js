/** dsh-mineru-ebook: a native DSH tool that turns local PDF and Word documents into EPUB (default) or MOBI e-books through MinerU. */

import { basename } from 'node:path'
import { normalizeError } from './lib/errors.js'
import { convertDocumentToEbook, DEFAULT_EBOOK_FORMAT, EBOOK_FORMAT_CHOICES, formatResultSummary } from './lib/pipeline.js'

export const name = 'dsh-mineru-ebook'
export const inject = ['tools']

const MODE_DESCRIPTION = [
  'Required parsing backend. Do not call this tool until the user has chosen a mode for this file, unless they already chose a mode in this conversation and asked to remember it, or explicitly delegated the decision.',
  'Ask clearly using these limits:',
  'lightweight is free and tokenless; it accepts PDF/DOCX (not legacy DOC) up to 10 MB, with PDFs limited to 20 pages; it returns text-only Markdown without images, and scanned pages that need OCR generally require precision.',
  'precision requires MINERU_API_KEY, supports images, OCR, formulas, tables and page ranges, accepts up to 200 MB, consumes MinerU account parsing quota, and the service currently enforces 200 pages per file, so larger PDFs must be split.',
  'If both modes are feasible, ask "free lightweight or precision?" and explain the trade-off. If only one is feasible, state why the other is unavailable and ask whether to proceed with the available mode.',
  'If the user already chose a mode in this conversation and asked to remember it, reuse that choice without asking again unless it is infeasible for the new file; explain the limitation and ask again instead of silently switching. Pass auto only when the user explicitly says "auto"/"you decide"; auto uses precision when a token exists, otherwise lightweight.',
].join(' ')

const TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    file_path: {
      type: 'string',
      description: 'Path to a local PDF, DOCX, or legacy DOC Word document. Relative paths resolve against the current session working directory. DOCX works with both parsing APIs; legacy DOC requires MINERU_API_KEY and the precise API.',
    },
    format: {
      type: 'string',
      enum: ['epub', 'mobi', 'both'],
      description: 'E-book output format. Default epub: reflowable, modern standard, best for WeChat Read and general readers. mobi: legacy Kindle format. both: build EPUB and MOBI from the same parse.',
    },
    output_dir: {
      type: 'string',
      description: 'Directory for the e-book and <name>_mineru assets. Defaults to the source document directory; relative paths resolve against the session working directory.',
    },
    mode: {
      type: 'string',
      enum: ['auto', 'precision', 'lightweight'],
      description: MODE_DESCRIPTION,
    },
    model: {
      type: 'string',
      enum: ['vlm', 'pipeline'],
      description: 'Precise API model; default vlm. Ignored by the lightweight API.',
    },
    language: {
      type: 'string',
      description: 'MinerU parsing language hint and e-book metadata language. When omitted, parsing defaults to ch while metadata stays undetermined (und). Set en for English PDFs; other examples: japan, korean, latin.',
    },
    ocr: {
      type: 'boolean',
      description: 'Enable OCR, default false.',
    },
    formula: {
      type: 'boolean',
      description: 'Enable formula recognition, default true.',
    },
    table: {
      type: 'boolean',
      description: 'Enable table recognition, default true.',
    },
    pages: {
      type: 'string',
      description: 'Optional 1-based PDF page selection. Precise API accepts comma/range syntax like "1-5,8"; lightweight accepts only "5" or "1-10". Not supported for Word inputs.',
    },
    title: {
      type: 'string',
      description: 'E-book title; defaults to the source filename without its extension.',
    },
    overwrite: {
      type: 'boolean',
      description: 'Replace existing e-book output(s) and the <name>_mineru directory atomically; default false.',
    },
  },
  required: ['file_path', 'mode'],
  additionalProperties: false,
}

function optionalString(args, key) {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`${key} must be a string`)
  return value
}

function optionalBoolean(args, key, fallback) {
  const value = args[key]
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean`)
  return value
}

function validateToolArgs(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('mineru_pdf_to_ebook arguments must be an object')
  }
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(TOOL_PARAMETERS.properties, key)) {
      throw new Error(`Unsupported argument: ${key}`)
    }
  }
  if (typeof args.file_path !== 'string' || args.file_path.trim().length === 0) {
    throw new Error('file_path is required and must be a non-empty path to a local PDF, DOCX, or DOC document')
  }
  const format = optionalString(args, 'format') ?? DEFAULT_EBOOK_FORMAT
  if (!EBOOK_FORMAT_CHOICES.includes(format)) throw new Error('format must be epub, mobi, or both')
  const mode = optionalString(args, 'mode')
  if (mode === undefined || mode.trim() === '') {
    throw new Error('mode is required. Ask the user to choose free lightweight or precision, explain the limits in the mode parameter, and call again only after they choose (or pass auto only when the user explicitly delegates the choice).')
  }
  if (!['auto', 'precision', 'lightweight'].includes(mode)) {
    throw new Error('mode must be auto, precision, or lightweight')
  }
  const model = optionalString(args, 'model') ?? 'vlm'
  if (!['vlm', 'pipeline'].includes(model)) throw new Error('model must be vlm or pipeline')
  const outputDir = optionalString(args, 'output_dir')
  const language = optionalString(args, 'language')
  const pages = optionalString(args, 'pages')
  const title = optionalString(args, 'title')
  return {
    file_path: args.file_path,
    format,
    output_dir: outputDir && outputDir.trim() ? outputDir : undefined,
    mode,
    model,
    language: language && language.trim() ? language.trim() : 'ch',
    bookLanguage: language && language.trim() ? language.trim() : undefined,
    ocr: optionalBoolean(args, 'ocr', false),
    formula: optionalBoolean(args, 'formula', true),
    table: optionalBoolean(args, 'table', true),
    pages: pages && pages.trim() ? pages.trim() : undefined,
    title,
    overwrite: optionalBoolean(args, 'overwrite', false),
  }
}

async function resolveMineruToken(ctx) {
  const credentials = ctx.get('credentials')
  for (const reference of ['MINERU_API_KEY', 'MINERU_TOKEN']) {
    if (credentials && typeof credentials.resolve === 'function') {
      try {
        const resolved = await credentials.resolve(reference)
        if (typeof resolved?.value === 'string' && resolved.value.trim()) return resolved.value.trim()
      } catch {
        // A missing optional credential store should not block the tokenless API.
      }
    }
    const ambient = process.env[reference]
    if (typeof ambient === 'string' && ambient.trim()) return ambient.trim()
  }
  return undefined
}

/** Plain ToolDefinition: this local bundle deliberately has no DSH-package import to resolve. */
function createTool(ctx) {
  return {
    name: 'mineru_pdf_to_ebook',
    description: 'Parse a local PDF or Word document (DOCX, or legacy DOC with a token) with MinerU and deliver an e-book on disk. The parsing backend must be explicitly chosen by the user, or reused from a choice the user already made in this conversation, as described in the mode parameter; never silently default it. EPUB, a reflowable modern standard recommended for WeChat Read and general readers, is the default; legacy MOBI or both formats can be requested. Generated EPUBs are audited page by page: genuinely blank, unreferenced pages are removed, while image-only and heading-only pages are preserved (heading-only pages are reported). Date-only headings are kept with the body, Calibre page breaks are limited to h1, and numeric LaTeX footnote markers become superscripts in body text or are removed from headings/navigation. Runs as a native DSH background job and reports e-book, Markdown, HTML, and asset paths. The local document is uploaded to MinerU\'s cloud for parsing.',
    parameters: TOOL_PARAMETERS,
    output: {
      schema: {
        type: 'object',
        properties: {
          job_id: { type: 'string' },
          state: { type: 'string', enum: ['running'] },
        },
        required: ['job_id', 'state'],
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Started native DSH job ${value.job_id}. MinerU will parse the document, Calibre will build the requested e-book, and the job result will list the delivered files.`,
      }],
      presentationMeta: (_args, value) => ({ job_id: value.job_id, state: value.state }),
    },
    isConcurrencySafe(args) {
      try {
        validateToolArgs(args)
        return true
      } catch {
        return false
      }
    },
    async execute(rawArgs, exec) {
      const args = validateToolArgs(rawArgs)
      const agent = exec.agent
      if (!agent || !agent.session) {
        throw new Error('mineru_pdf_to_ebook requires an active DSH Agent session with a native background-job controller')
      }
      const jobs = ctx.get('jobs')
      if (!jobs || typeof jobs.start !== 'function') {
        throw new Error('Native DSH background jobs are unavailable; load the jobs registry before using mineru_pdf_to_ebook')
      }
      const controller = new AbortController()
      const cwd = agent.session.header?.cwd || process.cwd()
      const formatLabel = args.format === 'both' ? 'EPUB + MOBI' : args.format.toUpperCase()
      const label = `MinerU document to ${formatLabel}: ${basename(args.file_path)}`
      const jobId = jobs.start({
        kind: 'mineru-ebook',
        label,
        owner: agent.session.id,
        outputLimitBytes: 48_000,
        run(job) {
          const done = (async () => {
            try {
              const apiKey = await resolveMineruToken(ctx)
              const result = await convertDocumentToEbook({
                cwd,
                filePath: args.file_path,
                outputDir: args.output_dir,
                title: args.title,
                format: args.format,
                mode: args.mode,
                model: args.model,
                language: args.language,
                bookLanguage: args.bookLanguage,
                ocr: args.ocr,
                formula: args.formula,
                table: args.table,
                pages: args.pages,
                overwrite: args.overwrite,
                apiKey,
                signal: controller.signal,
                onProgress: (phase) => {
                  try {
                    job.updateProgress(phase)
                  } catch {}
                },
              })
              return { status: 'completed', detail: `${formatLabel} ready`, result: formatResultSummary(result) }
            } catch (error) {
              if (controller.signal.aborted) {
                return { status: 'killed', detail: controller.signal.reason instanceof Error ? controller.signal.reason.message : 'cancelled' }
              }
              const normalized = normalizeError(error)
              return { status: 'failed', detail: normalized.message, result: `[${normalized.code}] ${normalized.message}` }
            }
          })()
          return {
            cancel(reason) {
              if (!controller.signal.aborted) controller.abort(new Error(reason?.trim() || 'MinerU e-book conversion cancelled'))
            },
            done,
          }
        },
      })
      return { job_id: jobId, state: 'running' }
    },
  }
}

export function apply(ctx) {
  let registered = true
  const unregister = ctx.tools.register(createTool(ctx))
  ctx.effect(() => () => {
    if (!registered) return
    registered = false
    unregister()
  }, 'dsh-mineru-ebook tool registration')
}
