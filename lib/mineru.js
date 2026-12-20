/** Official MinerU APIs used by the e-book pipeline. No token is ever logged or persisted here. */

import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { MineruEbookError } from './errors.js'

export const OFFICIAL_BASE_URL = 'https://mineru.net/api/v4'
export const AGENT_BASE_URL = 'https://mineru.net/api/v1/agent'
export const TOKENLESS_MAX_BYTES = 10 * 1024 * 1024
export const PRECISE_MAX_BYTES = 200 * 1024 * 1024
export const MAX_API_JSON_BYTES = 4 * 1024 * 1024
export const MAX_MARKDOWN_BYTES = 64 * 1024 * 1024

function envInteger(rawValue, fallback, min, max) {
  const raw = rawValue
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value < min || value > max) return fallback
  return Math.floor(value)
}

export function loadMineruSettings(env = process.env) {
  const configured = (suffix) => {
    const current = env?.[`MINERU_EBOOK_${suffix}`]
    if (current !== undefined && current !== '') return current
    // Legacy names from the pre-release MOBI-only plugin.
    return env?.[`MINERU_MOBI_${suffix}`]
  }
  return {
    officialBaseUrl: String(configured('OFFICIAL_BASE_URL') || OFFICIAL_BASE_URL).replace(/\/+$/, ''),
    agentBaseUrl: String(configured('AGENT_BASE_URL') || AGENT_BASE_URL).replace(/\/+$/, ''),
    pollIntervalMs: envInteger(configured('POLL_INTERVAL_MS'), 3_000, 100, 60_000),
    pollTimeoutMs: envInteger(configured('POLL_TIMEOUT_MS'), 30 * 60_000, 1_000, 24 * 60 * 60_000),
    requestTimeoutMs: envInteger(configured('REQUEST_TIMEOUT_MS'), 60_000, 1_000, 600_000),
    uploadTimeoutMs: envInteger(configured('UPLOAD_TIMEOUT_MS'), 15 * 60_000, 1_000, 60 * 60_000),
    downloadTimeoutMs: envInteger(configured('DOWNLOAD_TIMEOUT_MS'), 10 * 60_000, 1_000, 60 * 60_000),
  }
}

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason
  const error = new Error('The MinerU operation was cancelled')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError(signal)
}

function signalWithTimeout(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout])
}

function sleep(ms, signal) {
  throwIfAborted(signal)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(finish, ms)
    function finish() {
      cleanup()
      resolve()
    }
    function onAbort() {
      cleanup()
      reject(abortError(signal))
    }
    function cleanup() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function cleanText(value, maxLength = 700) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

function networkDetail(error) {
  const code = error?.cause?.code || error?.code
  if (typeof code === 'string' && code.length > 0 && code.length < 80) return code
  return cleanText(error?.message, 220) || 'network error'
}

function apiMessage(body) {
  if (body === null || typeof body !== 'object') return ''
  return cleanText(body.msg || body.message || body.error || '')
}

function apiHint(code) {
  switch (String(code)) {
    case 'A0202':
    case 'A0211':
      return ' Check MINERU_API_KEY: the precise-API token is missing, invalid, or expired.'
    case '-60005':
    case '-30001':
      return ' The document exceeds the selected MinerU API size limit.'
    case '-60006':
      return ' The PDF exceeds the precise API page limit; narrow the range with pages or split the PDF.'
    case '-30003':
      return ' The PDF exceeds the lightweight API limit of 20 pages; retry with a shorter pages range, split it, or configure MINERU_API_KEY for the precise API.'
    case '-30002':
      return ' MinerU does not accept this file type for the selected API.'
    case '-60018':
      return ' The MinerU account daily quota is exhausted.'
    case '-60009':
    case '-10001':
      return ' MinerU is temporarily busy; retry later.'
    default:
      return ''
  }
}

function apiErrorCode(rawCode) {
  return 'MINERU_' + String(rawCode).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

async function requestJson(label, url, init, { signal, timeoutMs }) {
  let response
  try {
    response = await fetch(url, {
      ...init,
      headers: { accept: 'application/json', ...(init.headers || {}) },
      redirect: 'follow',
      signal: signalWithTimeout(signal, timeoutMs),
    })
  } catch (error) {
    throwIfAborted(signal)
    throw new MineruEbookError('MINERU_NETWORK', `${label} failed: ${networkDetail(error)}`, { cause: error, retryable: true })
  }

  const declared = Number(response.headers.get('content-length') || 0)
  if (Number.isFinite(declared) && declared > MAX_API_JSON_BYTES) {
    await response.body?.cancel().catch(() => {})
    throw new MineruEbookError('MINERU_RESPONSE_TOO_LARGE', `${label} returned an unexpectedly large API response`)
  }

  let text
  try {
    text = await response.text()
  } catch (error) {
    throwIfAborted(signal)
    throw new MineruEbookError('MINERU_NETWORK', `${label} failed while reading the response: ${networkDetail(error)}`, { cause: error, retryable: true })
  }
  if (Buffer.byteLength(text) > MAX_API_JSON_BYTES) {
    throw new MineruEbookError('MINERU_RESPONSE_TOO_LARGE', `${label} returned an unexpectedly large API response`)
  }

  let body
  try {
    body = JSON.parse(text)
  } catch (error) {
    if (!response.ok) {
      const detail = cleanText(text, 400)
      throw new MineruEbookError(`MINERU_HTTP_${response.status}`, `${label} failed (HTTP ${response.status})${detail ? ': ' + detail : ''}`, { status: response.status, retryable: response.status === 429 || response.status >= 500 })
    }
    throw new MineruEbookError('MINERU_INVALID_RESPONSE', `${label} returned a non-JSON response`, { cause: error })
  }

  if (!response.ok) {
    const message = apiMessage(body) || cleanText(text, 400) || response.statusText || 'request failed'
    const code = response.status === 401 || response.status === 403 ? 'MINERU_AUTH_FAILED' : `MINERU_HTTP_${response.status}`
    const hint = response.status === 401 || response.status === 403 ? ' Check MINERU_API_KEY.' : ''
    throw new MineruEbookError(code, `${label} failed (HTTP ${response.status}): ${message}${hint}`, {
      status: response.status,
      retryable: response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500,
    })
  }

  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new MineruEbookError('MINERU_INVALID_RESPONSE', `${label} returned an unexpected JSON shape`)
  }
  if (body.code !== undefined && Number(body.code) !== 0) {
    const rawCode = body.code
    const message = apiMessage(body) || 'MinerU rejected the request'
    throw new MineruEbookError(apiErrorCode(rawCode), `${label} failed (code ${String(rawCode)}): ${message}${apiHint(rawCode)}`, {
      apiCode: rawCode,
      traceId: typeof body.trace_id === 'string' ? body.trace_id : undefined,
      retryable: ['-10001', '-60007', '-60009', '-60010'].includes(String(rawCode)),
    })
  }
  return body
}

function requireHttpsUrl(raw, label) {
  let parsed
  try {
    parsed = new URL(raw)
  } catch (error) {
    throw new MineruEbookError('MINERU_INVALID_RESPONSE', `${label} did not provide a valid URL`, { cause: error })
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new MineruEbookError('MINERU_INVALID_RESPONSE', `${label} did not provide a safe HTTPS URL`)
  }
  return parsed.toString()
}

async function putSignedFile(uploadUrl, filePath, size, { signal, timeoutMs }) {
  const url = requireHttpsUrl(uploadUrl, 'MinerU')
  let bytes
  try {
    bytes = await readFile(filePath, { signal })
  } catch (error) {
    throwIfAborted(signal)
    throw new MineruEbookError('SOURCE_READ_FAILED', 'The local document could not be read for upload', { cause: error })
  }
  if (bytes.length !== size) {
    throw new MineruEbookError('SOURCE_CHANGED', 'The document changed while it was being uploaded; retry with a stable file')
  }

  let response
  try {
    // Deliberately send no Content-Type: the signed upload URL is bound to the raw PUT request.
    response = await fetch(url, {
      method: 'PUT',
      body: bytes,
      signal: signalWithTimeout(signal, timeoutMs),
    })
  } catch (error) {
    throwIfAborted(signal)
    throw new MineruEbookError('MINERU_UPLOAD_FAILED', `Uploading the document to MinerU failed: ${networkDetail(error)}`, { cause: error })
  }

  if (!response.ok) {
    let detail = ''
    try {
      detail = cleanText(await response.text(), 360)
    } catch {}
    throw new MineruEbookError('MINERU_UPLOAD_FAILED', `MinerU rejected the document upload (HTTP ${response.status})${detail ? ': ' + detail : ''}`, { status: response.status })
  }
  await response.arrayBuffer().catch(() => {})
}

function readProgress(item, data) {
  const progress = item?.extract_progress || data?.extract_progress || {}
  const done = Number(progress.extracted_pages)
  const total = Number(progress.total_pages)
  return {
    pagesDone: Number.isFinite(done) && done >= 0 ? done : undefined,
    pagesTotal: Number.isFinite(total) && total >= 0 ? total : undefined,
  }
}

function progressLine(state, pagesDone, pagesTotal, fallback) {
  if (state === 'running' || state === 'converting') {
    if (pagesDone !== undefined && pagesTotal !== undefined && pagesTotal > 0) {
      return `MinerU ${state === 'converting' ? 'converting formats' : 'parsing'}: ${pagesDone}/${pagesTotal} pages`
    }
    return `MinerU ${state === 'converting' ? 'converting formats' : 'parsing'} the document`
  }
  return fallback || `MinerU state: ${state}`
}

async function pollJson(label, url, init, { signal, settings, onProgress, interpret, fallbackProgress }) {
  const deadline = Date.now() + settings.pollTimeoutMs
  let transientFailures = 0
  let lastProgress = ''
  for (;;) {
    throwIfAborted(signal)
    if (Date.now() >= deadline) {
      throw new MineruEbookError('MINERU_PARSE_TIMEOUT', `${label} did not finish within ${Math.round(settings.pollTimeoutMs / 60_000)} minutes; the remote task may still exist, so retry later`)
    }

    let body
    try {
      body = await requestJson(label, url, init, { signal, timeoutMs: settings.requestTimeoutMs })
    } catch (error) {
      if (error instanceof MineruEbookError && error.retryable && transientFailures < 5) {
        transientFailures += 1
        await sleep(settings.pollIntervalMs, signal)
        continue
      }
      throw error
    }
    transientFailures = 0

    const outcome = interpret(body)
    if (outcome.kind === 'done') return outcome
    if (outcome.kind === 'failed') throw outcome.error

    const line = progressLine(outcome.state, outcome.pagesDone, outcome.pagesTotal, fallbackProgress)
    if (line !== lastProgress) {
      lastProgress = line
      onProgress?.(line)
    }
    await sleep(settings.pollIntervalMs, signal)
  }
}

function pagesFromItem(item) {
  const total = Number(item?.extract_progress?.total_pages)
  return Number.isFinite(total) && total > 0 ? total : undefined
}

export async function parseWithPrecision({ filePath, fileName, size, token, options = {}, signal, onProgress, settings = loadMineruSettings() }) {
  throwIfAborted(signal)
  if (typeof token !== 'string' || token.trim() === '') {
    throw new MineruEbookError('MINERU_TOKEN_REQUIRED', 'The precise MinerU API needs MINERU_API_KEY. Configure that credential, or use mode "lightweight" for the free tokenless API (up to 10 MB and 20 pages, Markdown only).')
  }
  if (size > PRECISE_MAX_BYTES) {
    throw new MineruEbookError('FILE_TOO_LARGE', 'The document exceeds the precise MinerU API limit of 200 MB')
  }

  const dataId = 'dshebook' + randomUUID().replaceAll('-', '')
  const file = {
    name: fileName,
    data_id: dataId,
    is_ocr: options.ocr ?? false,
  }
  if (options.pages) file.page_ranges = options.pages
  const payload = {
    files: [file],
    model_version: options.model || 'vlm',
    language: options.language || 'ch',
    enable_formula: options.formula ?? true,
    enable_table: options.table ?? true,
  }

  onProgress?.('requesting a MinerU upload URL')
  const base = settings.officialBaseUrl
  const headers = { authorization: `Bearer ${token.trim()}`, 'content-type': 'application/json' }
  const created = await requestJson('Create MinerU parse task', `${base}/file-urls/batch`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  }, { signal, timeoutMs: settings.requestTimeoutMs })
  const batchId = created.data?.batch_id
  const uploadUrl = created.data?.file_urls?.[0]
  if (typeof batchId !== 'string' || batchId.length === 0 || typeof uploadUrl !== 'string' || uploadUrl.length === 0) {
    throw new MineruEbookError('MINERU_INVALID_RESPONSE', 'MinerU did not return a batch id and upload URL')
  }

  onProgress?.('uploading the document to MinerU')
  await putSignedFile(uploadUrl, filePath, size, { signal, timeoutMs: settings.uploadTimeoutMs })

  const result = await pollJson('Query MinerU parse task', `${base}/extract-results/batch/${encodeURIComponent(batchId)}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token.trim()}` },
  }, {
    signal,
    settings,
    onProgress,
    fallbackProgress: 'waiting for MinerU to scan the uploaded document',
    interpret(body) {
      const data = body.data || {}
      const results = Array.isArray(data.extract_result) ? data.extract_result : []
      const item = results.find((candidate) => candidate?.data_id === dataId) || results[0] || {}
      const state = String(item.state || data.state || 'waiting-file')
      const { pagesDone, pagesTotal } = readProgress(item, data)
      if (state === 'done') {
        if (typeof item.full_zip_url !== 'string' || item.full_zip_url.length === 0) {
          return { kind: 'failed', error: new MineruEbookError('MINERU_INVALID_RESPONSE', 'MinerU marked the task done but returned no result archive URL') }
        }
        return { kind: 'done', archiveUrl: requireHttpsUrl(item.full_zip_url, 'MinerU result'), pages: pagesFromItem(item), model: payload.model_version }
      }
      if (state === 'failed') {
        const message = cleanText(item.err_msg || data.err_msg, 600) || 'the remote task failed without an error message'
        return { kind: 'failed', error: new MineruEbookError('MINERU_PARSE_FAILED', `MinerU could not parse the document: ${message}${apiHint(item.err_code ?? data.err_code)}`) }
      }
      return { kind: 'pending', state, pagesDone, pagesTotal }
    },
  })
  return {
    mode: 'precision',
    provider: 'official-v4',
    model: result.model,
    archiveUrl: result.archiveUrl,
    pages: result.pages,
    batchId,
  }
}

export async function parseWithAgent({ filePath, fileName, size, options = {}, signal, onProgress, settings = loadMineruSettings() }) {
  throwIfAborted(signal)
  if (size > TOKENLESS_MAX_BYTES) {
    throw new MineruEbookError('FILE_TOO_LARGE', 'The document exceeds the free lightweight MinerU API limit of 10 MB. Configure MINERU_API_KEY to use the precise API (up to 200 MB).')
  }
  if (options.pages && !/^\d+(?:-\d+)?$/.test(options.pages)) {
    throw new MineruEbookError('INVALID_REQUEST', 'The lightweight MinerU API accepts pages only as a single page ("5") or one range ("1-10"), not a comma-separated list')
  }
  const payload = {
    file_name: fileName,
    language: options.language || 'ch',
    is_ocr: options.ocr ?? false,
    enable_formula: options.formula ?? true,
    enable_table: options.table ?? true,
  }
  if (options.pages) payload.page_range = options.pages

  onProgress?.('requesting a MinerU lightweight upload URL')
  const base = settings.agentBaseUrl
  const created = await requestJson('Create MinerU lightweight parse task', `${base}/parse/file`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }, { signal, timeoutMs: settings.requestTimeoutMs })
  const taskId = created.data?.task_id
  const uploadUrl = created.data?.file_url
  if (typeof taskId !== 'string' || taskId.length === 0 || typeof uploadUrl !== 'string' || uploadUrl.length === 0) {
    throw new MineruEbookError('MINERU_INVALID_RESPONSE', 'MinerU did not return a lightweight task id and upload URL')
  }

  onProgress?.('uploading the document to MinerU (lightweight)')
  await putSignedFile(uploadUrl, filePath, size, { signal, timeoutMs: settings.uploadTimeoutMs })

  const result = await pollJson('Query MinerU lightweight task', `${base}/parse/${encodeURIComponent(taskId)}`, {
    method: 'GET',
  }, {
    signal,
    settings,
    onProgress,
    fallbackProgress: 'waiting for MinerU to scan the uploaded document',
    interpret(body) {
      const data = body.data || {}
      const state = String(data.state || 'waiting-file')
      const { pagesDone, pagesTotal } = readProgress(data, data)
      if (state === 'done') {
        if (typeof data.markdown_url !== 'string' || data.markdown_url.length === 0) {
          return { kind: 'failed', error: new MineruEbookError('MINERU_INVALID_RESPONSE', 'MinerU marked the lightweight task done but returned no Markdown URL') }
        }
        return { kind: 'done', markdownUrl: requireHttpsUrl(data.markdown_url, 'MinerU Markdown result'), pages: pagesTotal }
      }
      if (state === 'failed') {
        const message = cleanText(data.err_msg, 600) || 'the remote task failed without an error message'
        return { kind: 'failed', error: new MineruEbookError('MINERU_PARSE_FAILED', `MinerU could not parse the document: ${message}${apiHint(data.err_code)}`) }
      }
      return { kind: 'pending', state, pagesDone, pagesTotal }
    },
  })
  return {
    mode: 'lightweight',
    provider: 'agent-lightweight',
    model: 'pipeline-lite',
    markdownUrl: result.markdownUrl,
    pages: result.pages,
    taskId,
  }
}

export async function downloadResultFile(url, destination, maxBytes, { signal, timeoutMs }) {
  const safeUrl = requireHttpsUrl(url, 'MinerU result')
  let response
  try {
    response = await fetch(safeUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: signalWithTimeout(signal, timeoutMs),
    })
  } catch (error) {
    throwIfAborted(signal)
    throw new MineruEbookError('MINERU_DOWNLOAD_FAILED', `Downloading the MinerU result failed: ${networkDetail(error)}`, { cause: error })
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new MineruEbookError('MINERU_DOWNLOAD_FAILED', `Downloading the MinerU result failed (HTTP ${response.status})`, { status: response.status })
  }
  const declared = Number(response.headers.get('content-length') || 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new MineruEbookError('MINERU_RESULT_TOO_LARGE', 'The MinerU result exceeds the bounded download size')
  }
  if (!response.body) {
    throw new MineruEbookError('MINERU_DOWNLOAD_FAILED', 'MinerU returned an empty download response')
  }

  await mkdir(dirname(destination), { recursive: true })
  let bytes = 0
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length
      if (bytes > maxBytes) {
        callback(new MineruEbookError('MINERU_RESULT_TOO_LARGE', 'The MinerU result exceeds the bounded download size'))
        return
      }
      callback(null, chunk)
    },
  })
  try {
    await pipeline(Readable.fromWeb(response.body), counter, createWriteStream(destination, { flags: 'wx' }), { signal })
  } catch (error) {
    throwIfAborted(signal)
    if (error instanceof MineruEbookError) throw error
    throw new MineruEbookError('MINERU_DOWNLOAD_FAILED', `Saving the MinerU result failed: ${networkDetail(error)}`, { cause: error })
  }
  return bytes
}
