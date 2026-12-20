/** Errors surfaced by the MinerU -> e-book pipeline. */

export class MineruEbookError extends Error {
  /**
   * @param {string} code Stable, model-facing error code.
   * @param {string} message Human-readable explanation without credentials.
   * @param {{ cause?: unknown, retryable?: boolean, apiCode?: unknown, traceId?: unknown, status?: number }} [details]
   */
  constructor(code, message, details = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause })
    this.name = 'MineruEbookError'
    this.code = code
    if (details.retryable !== undefined) this.retryable = details.retryable
    if (details.apiCode !== undefined) this.apiCode = details.apiCode
    if (details.traceId !== undefined) this.traceId = details.traceId
    if (details.status !== undefined) this.status = details.status
  }
}

export function normalizeError(error) {
  if (error instanceof MineruEbookError) return error
  if (error instanceof Error) {
    return new MineruEbookError('MINERU_EBOOK_FAILED', error.message || error.name, { cause: error })
  }
  return new MineruEbookError('MINERU_EBOOK_FAILED', String(error))
}
