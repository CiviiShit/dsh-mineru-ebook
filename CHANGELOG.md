# Changelog

## 0.2.0 — 2026-12-20

- Added Word document input.
  - `.docx` works with both the free MinerU Agent lightweight API and the precise official v4 API.
  - Legacy `.doc` is supported through the precise API and requires `MINERU_API_KEY`; the tokenless path gives actionable guidance to configure a token or resave as `.docx`.
  - `pages` is explicitly PDF-only and is rejected for Word inputs before upload.
- Generalized document-facing names, progress messages, errors, README, plugin metadata, and tests from PDF-only to PDF/Word.
- Verified a real Chinese DOCX through the tokenless MinerU API to EPUB, including headings, bullets, and a table, then read the result back with Calibre.
- Default output remains reflowable EPUB; optional `format: "mobi"` and `format: "both"` are unchanged.

## 0.1.0 — 2026-12-20

- First public release.
- Native DSH tool `mineru_pdf_to_ebook` with native background jobs.
- Reflowable EPUB output by default; legacy MOBI6 + KF8 and both formats from one parse are optional.
- MinerU official precise v4 API when `MINERU_API_KEY` is configured, with automatic fallback to the free tokenless lightweight API.
- Keeps Markdown, sanitized HTML, and downloaded images/artifacts under `<name>_mineru/`.
- Staged publishing, overwrite rollback, archive path safety, HTML sanitization, and local-image restrictions.
- Windows end-to-end validation and 11 passing unit tests.
