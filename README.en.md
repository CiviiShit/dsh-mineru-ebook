# dsh-mineru-ebook

A native **DeepSeek Harness (DSH)** tool that parses a local **PDF, DOCX, or legacy DOC Word document** with **MinerU** and delivers a real e-book through **Calibre**.

**EPUB is the default** because it is a reflowable, open, modern standard that works across WeChat Read, WPS PDF, Calibre, Apple Books, Kobo, and other readers. Legacy **MOBI** remains available with `format: "mobi"`; `format: "both"` builds both formats from one parse.

[中文说明](./README.md)

MinerU's API itself returns Markdown/JSON (optionally docx/html/latex), not EPUB or MOBI. This plugin adds the final e-book conversion step and exposes it as the DSH background tool `mineru_pdf_to_ebook`.

## Features

- Native DSH background jobs (`mineru-ebook-<id>`), with progress and results visible through `job_output`/`job_list`.
- Explicit parsing-mode confirmation: when the user has not chosen, the assistant explains the free lightweight and precision options and asks before conversion. If only one mode is feasible, it explains why and asks whether to continue. It auto-selects only when the user explicitly says "auto"/"you decide"; a choice the user asks to remember may be reused within the same conversation unless it no longer fits the next file.
- PDF and Word input: DOCX works with both the free lightweight API and the precise API. Legacy `.doc` requires a token and the precise API, or save it as `.docx` first.
- Reflowable EPUB by default, optional MOBI6 + KF8 hybrid, or both from one parse.
- Page-layout cleanup: date-only headings and dates immediately following a title stay with the body, while Calibre page breaks are restricted to `h1` so OCR'd `h2` signatures/subheadings do not become pages. Generated EPUBs are audited spine by spine: genuinely blank, unreferenced pages are removed from the spine, manifest, and ZIP; image-only pages stay; heading-only pages are reported instead of being deleted.
- Footnote cleanup: MinerU's numeric LaTeX footnote markers such as `$^{[1]}$` and `$^{11}$` become real superscripts in body text and are removed from headings/navigation. Genuine formulas, units, non-numeric superscripts, inline code, and fenced code are left unchanged.
- Original Markdown, sanitized HTML, and downloaded images/artifacts kept under `<name>_mineru/`.
- Verified staged outputs: EPUB requires ZIP/`mimetype`/`META-INF/container.xml`/OPF; MOBI requires a recognized `BOOKMOBI` or `TEXtREAd` header. Existing outputs are replaced atomically only with `overwrite: true` and are restored if publishing fails.
- Safe result handling: signed uploads without embedding credentials in URLs, bounded streaming downloads, path-safe ZIP extraction, allowlisted HTML sanitization, and local-only raster images.
- API tokens are only placed in the MinerU Authorization header; they are never logged or written to results.

## Requirements

- DSH `^0.3.0-rc.4` (developed and tested on 0.3.0-rc.4).
- Node.js `^22.19.0 || >=24.0.0` (DSH supplies its runtime).
- Calibre with `ebook-convert` (Windows: Calibre Portable; Linux/macOS: install normally).
- Optional `MINERU_API_KEY` for precise parsing.

Windows received the end-to-end validation. The executable lookup contains POSIX branches, but Linux/macOS were not exercised in this release.

## Install

```powershell
git clone https://github.com/CiviiShit/dsh-mineru-ebook.git
cd dsh-mineru-ebook
npm.cmd ci --ignore-scripts --omit=dev --no-audit --no-fund
```

Add the cloned directory as a local plugin from **Plugins** in DSH and enable it.

Install [Calibre Portable](https://calibre-ebook.com/download_portable) and place it at `%USERPROFILE%\.dsh\mineru-ebook`, or point `MINERU_EBOOK_CALIBRE` at `ebook-convert.exe` (or its directory). The plugin also searches its portable layout, common install locations, and `PATH`.

Optional precise API token:

```powershell
setx MINERU_API_KEY "your_MinerU_token"
```

Restart DSH completely after setting it. The plugin also checks a DSH credential reference with the same name first.

## Use

Ask in chat, for example:

> Convert `D:\books\paper.pdf` to an e-book in `D:\books\ebooks`; title "Paper", language en.

> Convert `D:\books\report.docx` to EPUB; title "Report".

EPUB is produced when no format is specified. Say "output MOBI" or "both EPUB and MOBI" to select another format. The tool parameter is `format: "epub" | "mobi" | "both"`.

### Parameters

| Parameter | Default | Meaning |
| --- | --- | --- |
| `file_path` | required | Local `.pdf`, `.docx`, or legacy `.doc`; relative paths use the session working directory |
| `format` | `epub` | `epub`, legacy `mobi`, or `both` from one MinerU parse |
| `output_dir` | Source directory | Directory for the e-book and `<name>_mineru/` assets |
| `mode` | **required** (after user confirmation) | `auto`, `precision`, or `lightweight`; see the selection rules below |
| `model` | `vlm` | `vlm` or `pipeline` for precise parsing only |
| `language` | parse `ch`, metadata `und` | Parsing hint and e-book metadata language; set `en` explicitly for English PDFs |
| `ocr` | `false` | OCR switch (precise API) |
| `formula` / `table` | `true` | Formula/table recognition switches |
| `pages` | unset | PDF only; precise: `1-5,8`; lightweight: `5` or `1-10` |
| `title` | Source stem | E-book title |
| `overwrite` | `false` | Atomically replace existing outputs and asset directory |

If `language` is omitted, parsing uses `ch` (Chinese/English mix) while metadata stays `und`, avoiding mislabelling English books as Chinese. Family hints such as `latin` affect parsing only and keep metadata undetermined.

### Parsing-mode selection rules

The plugin never silently defaults to precision. Before conversion, the assistant checks what is feasible from file size/type, PDF page count, and token availability:

- **Both modes feasible**: explain the trade-off and ask "free lightweight or precision?"
- **Only precision feasible**: a token is available and the file exceeds a free limit (more than 10 MB, a PDF over 20 pages, or legacy `.doc`). Explain why the free option is unavailable and ask whether to continue with precision; if the PDF exceeds the current 200-page per-file service limit, also explain that it must be split.
- **Only lightweight feasible**: no token is available, but the file meets the free limits. Explain why precision is unavailable and ask whether to continue with the free option.
- **Neither feasible**: explain the reason and remedy without starting a conversion.
- Pass `auto` only when the user explicitly says "auto"/"you decide". A mode the user chose and asked to remember may be reused within the same conversation; if it is infeasible for a new file, explain and ask again instead of switching silently.

"Remember" means reuse in the same conversation; the plugin does not persist a cross-session preference. The actual question and confirmation happen in the assistant before the conversion tool is called.

### Output

```text
<output_dir>/
├─ <name>.epub                  # default; .mobi for format=mobi; both files for format=both
└─ <name>_mineru/
   ├─ full.md                   # MinerU Markdown
   ├─ full.html                 # sanitized Calibre input
   ├─ images/                   # precise API only
   └─ layout.json / *.json      # precise API artifacts
```

The Calibre version used for validation emits a reflowable EPUB 2.0 package by default for broad compatibility. `mobi` is a hybrid MOBI6 + KF8 file. Existing outputs are never overwritten unless `overwrite: true`.

EPUB page auditing only removes truly blank pages that are not referenced by the TOC, EPUB navigation, or the cover/guide. Referenced blank pages are kept with a warning so navigation and covers remain valid. MOBI is not audited page by page, but it still benefits from date-heading normalization and the `h1`-only page-break rule.

## MinerU modes and data flow

| | Precise API | Tokenless Agent lightweight API |
| --- | --- | --- |
| Auth | `MINERU_API_KEY` required | None; IP rate-limited |
| Flow | `POST /api/v4/file-urls/batch` → signed `PUT` → poll batch results | `POST /api/v1/agent/parse/file` → signed `PUT` → poll `/api/v1/agent/parse/{task_id}` |
| Result | ZIP with `full.md`, JSON, images | Markdown CDN URL only |
| Input types | PDF, DOCX, legacy DOC (per official docs) | PDF and DOCX; legacy DOC unsupported |
| Current limits | 200 MB; the service currently enforces 200 pages per file (observed 2026-12; an official page previously stated 600 pages, so trust the service response); tables/formulas/OCR/page ranges available | 10 MB; up to 20 PDF pages; text only, no images |

`auto` is used only when the user explicitly says "auto"/"you decide": it uses precise parsing when a token is present, otherwise the lightweight API. DOCX can use the lightweight API without a token when the user selects it. Legacy `.doc` is not in the lightweight API's documented formats; it needs precision with a token, or saving as `.docx` first. Files over 10 MB without a token cannot use the free path. Page-limit errors from MinerU advise configuring a token, narrowing `pages`, or splitting the PDF. `pages` is rejected for Word inputs before upload. Limits may change; see the [official MinerU API documentation](https://mineru.net/apiManage/docs).

**Privacy:** the local PDF or Word document is uploaded in full to MinerU's third-party cloud service for parsing, including when the free lightweight mode is chosen. This is not an offline parser. Do not submit confidential documents without checking your organization's policy.

## Intended listening workflows

For WeChat Read, WPS PDF, or general readers, choose EPUB unless an old device requires MOBI. Both formats contain reflowable text, but EPUB has modern navigation/accessibility semantics and is not a legacy Kindle-only format. Amazon stopped accepting MOBI for new e-book publication and recommends EPUB, DOCX, or KPF; see [Amazon KDP's MOBI FAQ](https://kdp.amazon.com/en_US/help/topic/GULSQMHU5MNH4EZM).

Read-aloud support is controlled by the reading app and account, not by changing `.mobi` to `.epub`. In particular, WeChat Read can import both formats, but AI read-aloud for imported books may require its paid membership and varies by app version. Test one small book in your own account before relying on it.

## Verified scope and limitations

Validated locally on Windows (initial validation 2026-12-20; precise API, page cleanup, and footnote cleanup updated 2026-12-30):

- A real tokenless run parsed MinerU's official sample PDF (336,919 bytes), downloaded Markdown, converted it through Calibre, and delivered a ~95 KB reflowable EPUB. Calibre recognized its title and English metadata; converting the EPUB back to text succeeded (~46k characters, with an abstract and table content readable).
- A Chinese DOCX fixture generated with python-docx (37,760 bytes; headings, bullet list, and a three-column table) was uploaded and parsed through the real tokenless lightweight API, producing a ~72 KB EPUB. Calibre read it back successfully (785 characters); the heading, table header, and closing paragraph were present.
- A `format: "both"` run delivered valid `.epub` and `.mobi` files from one parse; metadata was readable for both, and the MOBI had `BOOKMOBI` plus a KF8 boundary.
- A real `MINERU_API_KEY` precise run handled a 535-page scanned Chinese PDF as three parts of at most 200 pages, then merged the results and converted them through Calibre; 75 images were preserved and the resulting EPUB passed the page audit.
- Unit tests cover default EPUB selection, summary ordering, readable failures, overwrite protection, raw HTML sanitization, image-path restrictions, and archive safety/size limits.
- Unit tests also cover date-heading normalization, the `h1`-only page-break arguments, EPUB spine auditing, genuinely blank page removal, TOC-linked blank pages, image-only pages, and reporting heading-only pages without deleting them.
- Unit tests verify that `mode` is required and that the conditional-prompt, same-conversation reuse, and explicit-auto guidance remain in the tool definition.

Limitations and unverified scope:

- The plugin does not persist a parsing preference across conversations. A choice the user confirms may be reused within the same conversation, but a new conversation or DSH session must confirm again.
- Import into the actual WeChat Read client and its TTS membership behavior are outside this plugin; generated files follow standard EPUB/MOBI containers but reader-specific rendering may vary.
- Lightweight output is text only; Word documents parsed by the lightweight API do not retain images. Formulas stay as MinerU's LaTeX source rather than typeset math; complex layouts can differ across readers. Scanned PDFs without a text layer need OCR from the precise API.

## Prior art in the DSH ecosystem

As of 2026-12-20, searches of the public DSH plugin indexes, npm, and GitHub found no public DSH plugin with the same end-to-end scope: parsing a local PDF or Word document through MinerU and directly delivering an importable EPUB/MOBI e-book.

Adjacent projects serve different jobs:

- [Yurzi/dsh-pdf-mineru](https://github.com/Yurzi/dsh-pdf-mineru) — mature MinerU-backed PDF reading/evidence tools for agents, not e-book file export.
- [Lee-Hilex/dsh-mineru](https://github.com/Lee-Hilex/dsh-mineru) — multi-format document parsing to structured Markdown, not EPUB/MOBI output.
- `dsh-reading` / `dsh-read` — readers for existing books, not PDF-to-e-book converters.

This is a search conclusion, not a guarantee that no similar project exists anywhere. Issues pointing to earlier related work are welcome.

## Development

```powershell
npm.cmd ci --ignore-scripts --audit=false --fund=false
npm.cmd test
```

The Host bundle is plain ESM with no build step. `index.js` registers the native tool and job; `lib/mineru.js`, `lib/zip.js`, `lib/render.js`, `lib/calibre.js`, `lib/epub.js`, and `lib/pipeline.js` implement the bounded conversion pipeline.

Environment variables:

- `MINERU_API_KEY` — precise API token (optional).
- `MINERU_EBOOK_CALIBRE` — `ebook-convert.exe` or its directory; legacy `MINERU_MOBI_CALIBRE` and `CALIBRE_EBOOK_CONVERT` are accepted.
- `MINERU_EBOOK_POLL_INTERVAL_MS` (3000), `MINERU_EBOOK_POLL_TIMEOUT_MS` (1800000), `MINERU_EBOOK_REQUEST_TIMEOUT_MS` (60000), `MINERU_EBOOK_UPLOAD_TIMEOUT_MS` (900000), `MINERU_EBOOK_DOWNLOAD_TIMEOUT_MS` (600000).
- Legacy `MINERU_MOBI_*` names are still read as fallbacks.

## License

[MIT](./LICENSE) © 2026 dsh-mineru-ebook contributors.

This project is not affiliated with MinerU, Calibre, Tencent, or WeChat Read. Those names identify compatible formats/services and third-party dependencies only.
