# MinerU PDF to E-book

This plugin connects MinerU document parsing with Calibre conversion through the native DSH background tool `mineru_pdf_to_ebook`. Ask in chat, for example: "Convert `D:\books\paper.pdf` to an e-book in `D:\books\ebooks`."

The default output is a **reflowable EPUB**, suitable for WeChat Read, WPS PDF, and general-purpose readers. Use `format: "mobi"` for the legacy Kindle format, or `format: "both"` to build `.epub` and `.mobi` from one parse.

## Outputs

- `<name>.epub` — default, reflowable EPUB container (the validated Calibre 9.21 setup writes an EPUB 2.0 package for broad compatibility).
- `<name>.mobi` — optional hybrid MOBI6 + KF8 file.
- `<name>_mineru\full.md` — original MinerU Markdown.
- `<name>_mineru\full.html` — sanitized reading HTML passed to Calibre.
- `<name>_mineru\images\` and JSON artifacts — precise API only.

Existing outputs are not overwritten unless `overwrite: true` is passed. Outputs are staged and verified before publication; a failed publish restores the previous files.

## Parsing modes

`mode: "auto"` (default) uses MinerU's precise official v4 API when `MINERU_API_KEY` is configured. Without a token, it uses the free tokenless Agent lightweight API. The precise API supports images, OCR, formulas, tables, and page ranges (official documentation currently lists 200 MB and 600 pages). The lightweight API is currently documented as 10 MB / 20 pages and returns Markdown only. Force either backend with `mode: "precision"` or `mode: "lightweight"`.

The local PDF is uploaded in full to MinerU's third-party cloud for parsing, including in the free mode. This is not an offline parser. Do not submit sensitive documents without confirming your organization's policy.

## Token and converter

Set the Windows user environment variable `MINERU_API_KEY` and restart DSH to unlock precise parsing. The token is only sent in MinerU's Authorization header; it is not written to results or logs.

EPUB and MOBI are built by Calibre's `ebook-convert` from the sanitized HTML. Install Calibre Portable under `%USERPROFILE%\.dsh\mineru-ebook` or set `MINERU_EBOOK_CALIBRE` to `ebook-convert.exe` (or its directory). The plugin also searches standard locations and `PATH`.

## Language

`language` is both MinerU's parsing hint and the e-book metadata language. If omitted, parsing defaults to `ch` (Chinese/English mix) while metadata stays `und` rather than mislabelling an English book as Chinese. Set `language: "en"` explicitly for English PDFs; `japan` and `korean` map to `ja` and `ko`. Family hints such as `latin` affect parsing only and keep metadata `und`.

## Listening and limitations

- EPUB and MOBI are both reflowable text formats. EPUB has more modern navigation/accessibility semantics and is the recommended default.
- Read-aloud availability is controlled by the reading app and account, not by the file extension. WeChat Read can import both formats, but AI read-aloud for imported books may require paid membership and varies by app version. Verify with one small book in your own account.
- Lightweight mode is text only; images require precise mode. The 10 MB limit is checked before upload. The 20-page limit is reported by MinerU and produces guidance to narrow `pages`, split the PDF, or configure a token.
- Formulas remain as MinerU's LaTeX source text rather than typeset mathematics. Complex layouts can vary across readers.
- Scanned PDFs without a text layer need OCR from the precise API for useful read-aloud text.
- Windows received end-to-end validation; Linux/macOS path lookup branches were not exercised in this release.
