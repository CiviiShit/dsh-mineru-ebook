# Changelog

## 0.4.0 — 2026-12-30

- Parsing mode is now an explicit user decision in the DSH tool; `mode` is required and is no longer silently defaulted to `auto`.
  - If both free lightweight and precision parsing are feasible, the assistant explains the trade-off and asks which to use.
  - If only one mode is feasible, it explains why the other is unavailable and asks whether to proceed.
  - `auto` is only used when the user explicitly delegates the choice.
  - A mode the user chooses and asks to remember may be reused within the same conversation; it is not persisted across conversations.
- Updated tool guidance, README files, detail documents, and locale descriptions with the decision protocol.
- Corrected the documented precise-API page limit to the current observed service enforcement of 200 pages per file, with a note that the official page previously stated 600.
- Updated validation notes for the real precise-API run and added unit coverage that `mode` is required and the conditional-prompt guidance is present.

## 0.3.1 — 2026-12-30

- Normalized MinerU's numeric LaTeX superscript footnotes in rendered books.
  - In body text, `$^{[1]}$` becomes a real `<sup>[1]</sup>` and `$^{11}$` becomes `<sup>11</sup>`.
  - Footnote markers are removed from headings, so chapter titles and generated navigation no longer contain raw LaTeX.
  - Only numeric superscript forms are changed. Genuine formulas, units, non-numeric superscripts, inline code, and fenced code remain untouched.
- Added body/heading footnote cleanup counts to the conversion result.
- Added regression coverage for superscript rendering, heading/TOC cleanup, real formulas, tables, inline code, and fenced code.

## 0.3.0 — 2026-12-30

- Added a generated-EPUB page audit. It reads every spine document and:
  - removes genuinely blank, unreferenced pages from the spine, manifest, and ZIP;
  - keeps image-only pages, covers, and blank pages referenced by the TOC, EPUB navigation, or guide;
  - reports heading-only pages instead of deleting them and losing titles;
  - prints audit counts in the conversion result and adds actionable warnings for pages that need review.
- Prevented pseudo-blank title pages:
  - date-only headings such as `# (1915年6月25日)` and dates immediately following a title are normalized to body text before rendering;
  - Calibre page breaks are now limited to `h1` with `--page-breaks-before //h:h1`, so OCR'd `h2` signatures and subheadings no longer start pages by themselves.
- Added unit coverage for real ZIP/OPF/spine cleanup, TOC-linked blank pages, heading-only/image-only pages, and date-heading normalization.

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
