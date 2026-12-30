# MinerU PDF / Word to E-book

This plugin connects MinerU document parsing with Calibre conversion through the native DSH background tool `mineru_pdf_to_ebook`. The assistant confirms the parsing mode with the user before conversion. Ask in chat, for example: "Convert `D:\books\paper.pdf` to an e-book in `D:\books\ebooks`." You can also say: "Convert `D:\books\report.docx` to EPUB; title Report."

The default output is a **reflowable EPUB**, suitable for WeChat Read, WPS PDF, and general-purpose readers. Use `format: "mobi"` for the legacy Kindle format, or `format: "both"` to build `.epub` and `.mobi` from one parse.

Inputs: `.pdf`, `.docx`, and legacy `.doc`. DOCX works with both the free lightweight API and the precise API. Legacy `.doc` requires `MINERU_API_KEY` and the precise API; without a token, resave it as `.docx`. `pages` is supported only for PDF and is rejected for Word inputs before upload.

## Outputs

- `<name>.epub` — default, reflowable EPUB container (the validated Calibre 9.21 setup writes an EPUB 2.0 package for broad compatibility).
- `<name>.mobi` — optional hybrid MOBI6 + KF8 file.
- `<name>_mineru\full.md` — original MinerU Markdown.
- `<name>_mineru\full.html` — sanitized reading HTML passed to Calibre.
- `<name>_mineru\images\` and JSON artifacts — precise API only.

Existing outputs are not overwritten unless `overwrite: true` is passed. Outputs are staged and verified before publication; a failed publish restores the previous files.

## Page layout and blank-page cleanup

The converter prevents two common sources of apparent blank pages:

- MinerU sometimes recognizes a date line as a heading, for example `# (1915年6月25日)`. Parenthesized date-only headings, and complete dates immediately following a title, are rendered as normal body text instead of starting a chapter. Standalone years or full dates that are deliberately used as chapter titles remain headings.
- Calibre page breaks are explicitly restricted to `h1`. OCR'd `h2` signatures and subheadings no longer start pages by themselves.

After building an EPUB, the plugin audits every spine document. A page with no visible text, image, table, rule, or other visible content is genuinely blank. Such pages are removed from the spine, manifest, and ZIP when they are not referenced by the TOC, EPUB navigation, or cover/guide. Image-only pages, covers, and heading-only chapter pages are not deleted. Heading-only pages and still-referenced blank pages produce warnings for review. The conversion result reports removed blank pages, heading-only pages, and normalized date headings.

MOBI output is not audited page by page, but it uses the same date-heading normalization and `h1`-only page-break rule.

## Footnote markers

MinerU often emits footnote numbers as numeric LaTeX superscripts such as `$^{[1]}$` or `$^{11}$`. The plugin renders these numeric markers in body text as real `<sup>` superscripts and removes them from headings so chapter titles and generated navigation do not expose raw LaTeX. The rule only matches numeric footnote forms: non-numeric math superscripts, percentages, other formulas, inline code, and fenced code are left unchanged. Typesetting genuine formulas would still require a separate math renderer.

## Parsing modes and confirmation

- **Free lightweight API (`lightweight`)**: no token, IP rate-limited; accepts PDF and DOCX up to 10 MB, with PDFs limited to 20 pages; returns text Markdown only without images. Choose precision when scanned pages need OCR.
- **Precise API (`precision`)**: requires `MINERU_API_KEY`; supports images, OCR, formulas, tables, page ranges, and the `vlm` (default) or `pipeline` models. It accepts up to 200 MB; the service currently enforces 200 pages per file, so larger files must be split. It consumes account parsing quota.
- **`auto`**: used only when the user explicitly says "auto" or delegates the choice. It picks precision when a token is present, otherwise lightweight.

Before calling the conversion tool, the user must confirm a parsing mode. The assistant should check availability and ask clearly:

- Both available: explain the differences and ask free lightweight or precision.
- Only precision available: explain why the free option is unavailable and whether to proceed; mention splitting when the PDF exceeds 200 pages.
- Only the free option available: explain why precision is unavailable and whether to proceed with the free option.
- Neither available: explain the reason and remedy without starting conversion.

A choice the user confirms and asks to remember may be reused within the same conversation; if it no longer fits the new file, explain and ask again. The plugin does not persist preferences across conversations, and the question happens before the conversion tool is called.

The local PDF or Word document is uploaded in full to MinerU's third-party cloud for parsing, including in the free mode. This is not an offline parser. Do not submit sensitive documents without confirming your organization's policy.

## Token and converter

Set the Windows user environment variable `MINERU_API_KEY` and restart DSH to unlock precise parsing. The token is only sent in MinerU's Authorization header; it is not written to results or logs.

EPUB and MOBI are built by Calibre's `ebook-convert` from the sanitized HTML. Install Calibre Portable under `%USERPROFILE%\.dsh\mineru-ebook` or set `MINERU_EBOOK_CALIBRE` to `ebook-convert.exe` (or its directory). The plugin also searches standard locations and `PATH`.

## Language

`language` is both MinerU's parsing hint and the e-book metadata language. If omitted, parsing defaults to `ch` (Chinese/English mix) while metadata stays `und` rather than mislabelling an English book as Chinese. Set `language: "en"` explicitly for English PDFs; `japan` and `korean` map to `ja` and `ko`. Family hints such as `latin` affect parsing only and keep metadata `und`.

## Listening and limitations

- EPUB and MOBI are both reflowable text formats. EPUB has more modern navigation/accessibility semantics and is the recommended default.
- Read-aloud availability is controlled by the reading app and account, not by the file extension. WeChat Read can import both formats, but AI read-aloud for imported books may require paid membership and varies by app version. Verify with one small book in your own account.
- Lightweight mode is text only and does not retain Word images; use precise mode when images matter. The 10 MB limit is checked before upload. For PDFs, the 20-page limit is reported by MinerU and produces guidance to narrow `pages`, split the PDF, or configure a token. Precise mode is also subject to the current 200-page per-file service limit.
- Formulas remain as MinerU's LaTeX source text rather than typeset mathematics. Complex layouts can vary across readers.
- Scanned PDFs without a text layer need OCR from the precise API for useful read-aloud text.
- Windows received end-to-end validation; Linux/macOS path lookup branches were not exercised in this release.
