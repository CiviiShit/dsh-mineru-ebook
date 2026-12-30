# MinerU PDF / Word 转电子书

这个插件把 MinerU 的文档解析和 Calibre 的电子书转换接成 DSH 的原生后台工具 `mineru_pdf_to_ebook`。在聊天中直接说“把某个 PDF 或 Word 文档转成电子书”即可。

默认输出 **可重排的 EPUB**，更适合微信读书、WPS PDF 和通用阅读器。需要旧式 Kindle 文件时可用 `format: "mobi"`；`format: "both"` 会从同一次解析同时生成 `.epub` 和 `.mobi`。

## 用法

例如：“把 `D:\books\论文.pdf` 转成电子书，输出到 `D:\books\ebooks`，标题用‘论文标题’，语言设为 en。”也可以说：“把 `D:\books\课程报告.docx` 转成 EPUB，标题用‘课程报告’。”

支持 `.pdf`、`.docx` 和旧版 `.doc`：

- `.docx` 同时支持免费的轻量 API 与精准 API；没有 Token 时可直接体验。
- 旧版 `.doc` 只能走精准 API，需要 `MINERU_API_KEY`；没有 Token 时可先把文档另存为 `.docx`。
- `pages` 页码范围只支持 PDF；Word 文档传 `pages` 会在上传前被拒绝。

工具立即返回原生 DSH 任务 ID，解析、下载、转换、发布在后台完成。完成结果会列出电子书、Markdown、HTML 和资源目录的绝对路径。

输出包括：

- `<文件名>.epub`：默认，可重排的 EPUB 容器（当前 Calibre 默认生成兼容性较广的 EPUB 2.0 包）。
- 可选 `<文件名>.mobi`：旧式 Kindle 格式（MOBI6 + KF8 混合）。
- `<文件名>_mineru\full.md`：MinerU 返回的 Markdown。
- `<文件名>_mineru\full.html`：经白名单清理后交给 Calibre 的阅读文档。
- `<文件名>_mineru\images\` 与 JSON 结果（仅精准 API）。

目标文件或资源目录已存在时默认拒绝覆盖；只有传 `overwrite: true` 才原子替换，失败时会回滚旧输出。

## 分页与空白页清理

生成电子书时会自动处理两类“看起来像空白页”的问题：

- MinerU 有时会把日期行识别成标题，例如 `# (1915年6月25日)`。这类日期标题（以及紧跟在标题后的完整日期）会在渲染前改成普通正文，避免标题和正文被拆到两页；独立用作章节标题的年份或完整日期保持不变。
- Calibre 的分页规则被明确限制为只对 `h1` 分页，`h2` 落款、签名和小标题不再单独成页。

EPUB 生成后还会逐个检查 spine 页面。没有任何可见文字、图片、表格、水平线等可见内容的页面视为真正空白页；如果它没有被目录、EPUB 导航或封面/guide 引用，会从 spine、manifest 和 ZIP 中删除。纯图片页、封面页和仅含标题的章节页不会被删除；只有标题的页面和仍被引用的空白页会在结果中给出警告，便于人工复核。任务结果会列出删除数量、仅标题页数量以及日期标题规范化数量。

MOBI 格式不执行逐页审计，但仍使用相同的日期标题规范化和仅 `h1` 分页规则。

## 脚注标记

MinerU 常把脚注编号输出成 `$^{[1]}$` 或 `$^{11}$` 这样的数字 LaTeX 上标。插件会在渲染时把正文中的这类数字标记转成真正的 `<sup>` 上标；如果它们出现在标题中，则会被移除，避免标题和目录出现 `$^{[1]}$`。这个规则只匹配数字脚注，不会改动 `$x^{2}$`、`$^{x}$`、百分比或其他公式，也不会改动行内代码和代码块中的文本。真正的公式排版仍需要额外的数学渲染器。

## 两种解析模式

- **自动（默认）**：配置了 `MINERU_API_KEY` 时使用精准官方 v4 API；没有 Token 时自动改用免费的 Agent 轻量 API。
- **精准 API**：支持 PDF/Word 等格式，提供图片、公式、表格、OCR、页码范围、`vlm`（默认）或 `pipeline` 模型；官方文档当前限制为 200 MB、PDF 最多 600 页。
- **轻量 API**：无需 Token，按 IP 限频；官方文档当前列出的输入为 PDF、DOCX 等，限制 10 MB、PDF 最多 20 页，只返回 Markdown，不含图片。可通过 `mode: "lightweight"` 强制使用。

本地 PDF 或 Word 文档会被完整上传到 MinerU 的第三方云服务解析，包括免费轻量模式；这不是离线解析器。敏感文档请先确认组织政策。

## Token 配置

在 Windows 用户环境中设置 `MINERU_API_KEY` 后完全退出并重新启动 DSH，例如在 PowerShell 运行 `setx MINERU_API_KEY "你的Token"`。Token 仅随请求发送到 MinerU，不会写入输出文件或任务结果。

## 语言与元数据

`language` 同时用作 MinerU 解析提示和电子书元数据语言。省略时解析默认按 `ch`（中英混合）处理，电子书元数据保持 `und`（未指定），避免把英文书误标成中文。纯英文 PDF 请显式传 `language: "en"`；`japan`、`korean` 会映射到 `ja`、`ko`。像 `latin` 这种语系提示只用于解析，元数据仍为 `und`。

## 转换器

生成电子书依赖 Calibre 的 `ebook-convert`。推荐把 Calibre Portable 安装到 `%USERPROFILE%\.dsh\mineru-ebook`；插件会自动探测该位置、`PATH` 和常见安装目录。也可以用 `MINERU_EBOOK_CALIBRE` 指定 `ebook-convert.exe` 或其所在目录。

## 限制与听书

- EPUB 与 MOBI 都是可重排文字格式；EPUB 更现代、通用。朗读能否使用取决于阅读器、账号和版本，不由扩展名决定。微信读书导入 EPUB/MOBI 后的 AI 朗读可能需要其付费会员，请先用一本小书在本人账号验证。
- 轻量模式只有文本；Word 经轻量解析也不保留图片，需要图片时请用精准模式。10 MB 上限在上传前检查；PDF 的 20 页上限由 MinerU 判断，超限时会提示缩短范围、拆分或配置 Token。
- 公式保留为 MinerU 返回的 LaTeX 源文本，不额外排版为数学公式；复杂表格/公式在不同阅读器上可能布局不同。
- 扫描版 PDF 若没有可提取文字，需要精准 API 的 OCR 才能获得可朗读的文本层。
- 当前版本在 Windows 上完成端到端实测；Linux/macOS 的路径探测分支尚未实际验收。
