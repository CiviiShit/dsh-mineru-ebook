# dsh-mineru-ebook

把 **MinerU** 的文档解析能力接成 **DeepSeek Harness（DSH）** 的原生工具：给出一个本地 **PDF、DOCX 或旧版 DOC Word 文档**，它会在后台完成云端解析、下载 Markdown/图片、清理 HTML，再经 **Calibre** 生成真正可导入阅读器的电子书。

**默认输出可重排的 EPUB**，更适合微信读书、通用阅读器和长期保存；仍然可以通过 `format: "mobi"` 输出旧式 Kindle MOBI，或用 `format: "both"` 一次生成两种格式。

[English](./README.en.md)

> MinerU 官方 API 本身输出 Markdown/JSON（可选 docx/html/latex），不直接输出 EPUB 或 MOBI。本插件补上“解析结果 → 电子书”的最后一公里，并注册为 DSH 原生后台工具 `mineru_pdf_to_ebook`。

## 为什么默认 EPUB

- **可重排**：正文随屏幕、字号、行距变化而重新排版，不像 PDF 那样固定页面；W3C 的 EPUB 规范把可重排、导航和可访问性作为核心能力。
- **通用、开放的现代标准**：ZIP + XHTML/CSS 容器，适合微信读书、WPS PDF、Calibre、Apple Books、Kobo、Thorium 等现代阅读器。
- **MOBI 是旧格式**：MOBI 主要属于早期 Kindle 生态；亚马逊已停止接受新的 MOBI 电子书出版，改用 EPUB、DOCX 或 KPF。
- **听书的关键不在扩展名**：朗读读取的是解析后的文字与阅读器能力。EPUB 与 MOBI 都是可重排文字格式，但 EPUB 的结构、导航和无障碍语义更现代。对于微信读书，导入 EPUB 后能否 AI 朗读主要取决于当前 App 版本、账号与会员权限，换扩展名并不能绕过朗读权限。

## 核心特性

- **原生 DSH 后台任务**：工具调用立即返回 `job_id`，解析、下载、转换、发布在后台进行；原生 `job_output`/`job_list` 可读取结果与进度。
- **解析方式先确认再开始**：用户没有指定时，助手先说明并询问使用免费轻量解析还是精准解析；只有一种可行时说明原因并确认是否继续。用户明确说“自动/你决定”时才自动选择；同一会话中已确认的选择可复用，除非新文件不再符合该模式的限制。
- **PDF 与 Word 输入**：DOCX 同时支持免费轻量 API 和精准 API；旧版 `.doc` 需要 Token 走精准 API，或先另存为 `.docx`。
- **EPUB 优先，兼容 MOBI**：`format` 省略时输出 `.epub`；可选 `mobi` 或 `both`。MOBI 由 Calibre 输出 MOBI6 + KF8 混合文件。
- **分页与空白页清理**：日期型标题不会被误当成章节另起一页；只有 `h1` 触发分页，落款、小标题等 `h2` 与正文同页。EPUB 生成后会逐页检查：真正空白且未被目录/导航/封面引用的页面会自动从 spine、manifest 和 ZIP 中删除；纯图片页保留；只有标题没有正文的页面会报警告，不会被误删。
- **脚注标记清理**：MinerU 输出的数字脚注标记如 `$^{[1]}$`、`$^{11}$` 会转成真正的上标，标题和生成的目录中会移除脚注标记；真正的公式、单位、非数字上标、行内代码和代码块不会被改动。
- **保留原始 Markdown 与图片**：交付电子书的同时保留 `<文件名>_mineru/`，含 `full.md`、`full.html`、以及精准 API 返回的图片和 JSON。
- **先验证再发布**：结果先写入私有暂存目录，检查 EPUB 容器（`mimetype`、`META-INF/container.xml`、OPF）或 MOBI 魔数后才原子替换正式文件；失败不会留下半成品。
- **安全处理云端结果**：文档仅通过签名 URL 直接上传；ZIP 解压阻止路径穿越、绝对路径、加密条目与异常压缩比；原始 HTML 经白名单清理，只允许本次解压目录里的本地光栅图片。
- **Token 不落盘**：`MINERU_API_KEY` 只放进请求头，不写入日志、输出或转换结果。

## 环境要求

| 项目 | 要求 |
| --- | --- |
| DSH | `^0.3.0-rc.4`（在 DSH 0.3.0-rc.4 上开发与实测） |
| Node.js | `^22.19.0 || >=24.0.0`（当前使用 DSH 自带运行时） |
| Calibre | 需要 `ebook-convert` 来生成 EPUB/MOBI；Windows 可安装 Calibre Portable，Linux/macOS 通常装进 `PATH` 即可 |
| MinerU Token | 可选；没有 Token 时走免费轻量 API（仅 Markdown；PDF ≤20 页，DOCX 不支持旧版 `.doc`） |
| 操作系统 | 在 Windows 上完成端到端实测；路径与可执行文件探测包含跨平台分支，但 Linux/macOS 尚未实际验收 |

## 安装

```powershell
git clone https://github.com/CiviiShit/dsh-mineru-ebook.git
cd dsh-mineru-ebook
npm.cmd ci --ignore-scripts --omit=dev --no-audit --no-fund
```

1. 在 DSH 的 **Plugins / 插件** 页选择添加本地插件，指向克隆下来的 `dsh-mineru-ebook` 目录并启用。
2. 安装 Calibre：
   - 从 [Calibre Portable 官方下载页](https://calibre-ebook.com/download_portable) 获取 Windows 便携版；
   - 推荐解压到 `%USERPROFILE%\.dsh\mineru-ebook`，转换器路径为 `%USERPROFILE%\.dsh\mineru-ebook\Calibre Portable\Calibre\ebook-convert.exe`；
   - 也可以安装任意版本后设置 `MINERU_EBOOK_CALIBRE` 指向 `ebook-convert.exe`（或包含它的目录）；插件也会搜索 `PATH` 和常见安装位置。
3. （可选，解锁图片/OCR/大文件）配置 MinerU Token：

   ```powershell
   setx MINERU_API_KEY "你的_MinerU_Token"
   ```

   完全退出并重新启动 DSH 让新环境变量生效。插件也会先尝试 DSH 凭据服务中同名引用，但 `setx` 是最直接的配置方式。

## 使用

安装后直接在聊天里说：

> 把 `D:\books\我的论文.pdf` 转成电子书，输出到 `D:\books\ebooks`，标题用“我的论文”，语言设为 en。

> 把 `D:\books\课程报告.docx` 转成 EPUB，标题用“课程报告”。

不指定格式时默认生成 **EPUB**。需要旧式 Kindle 文件时明确说“输出 MOBI”或“同时输出 EPUB 和 MOBI”。工具参数 `format` 可选 `epub`（默认）、`mobi`、`both`。

### 工具参数

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `file_path` | string | 必填 | 本地 `.pdf`、`.docx` 或旧版 `.doc`；相对路径相对于当前会话工作目录 |
| `format` | `epub` / `mobi` / `both` | `epub` | 电子书输出格式；`both` 共用一次解析生成两种文件 |
| `output_dir` | string | 源文档所在目录 | 电子书与 `<文件名>_mineru` 的输出目录 |
| `mode` | `auto` / `precision` / `lightweight` | **必填**（由用户确认后传入） | 选择 MinerU 解析接口；规则见下文 |
| `model` | `vlm` / `pipeline` | `vlm` | 仅精准 API 使用 |
| `language` | string | 解析 `ch`，元数据 `und` | MinerU 解析提示，同时作为电子书元数据语言；英文文档请显式设 `en` |
| `ocr` | boolean | `false` | 是否启用 OCR（精准 API） |
| `formula` | boolean | `true` | 是否启用公式识别 |
| `table` | boolean | `true` | 是否启用表格识别 |
| `pages` | string | 未指定 | 仅 PDF；精准 API：`1-5,8`；轻量 API：`5` 或 `1-10` |
| `title` | string | 源文件名（去扩展名） | 电子书标题 |
| `overwrite` | boolean | `false` | 是否原子替换已有电子书输出及 `<文件名>_mineru` 目录 |

`language` 省略时，MinerU 解析按 `ch`（中英混合）处理，但 Calibre 元数据为 `und`（未指定），不会把英文文档误标成中文。`latin` 等语系提示只影响解析，元数据保持 `und`。

### 解析方式的选择规则

插件不会在用户未确认时默认使用精准解析。调用转换前，助手先根据文件大小、类型、页数、Token 是否可用等判断：

- **两种方式都可用**：说明差异后询问“免费轻量解析还是精准解析？”
- **只有精准解析可用**：有 Token，且文件属于免费版不支持的场景，例如 PDF 超过 20 页、文件超过 10 MB、旧版 `.doc`。说明免费版为什么不可用，并询问是否继续精准解析；若超过当前单文件 200 页，还要说明需要分段。
- **只有免费轻量解析可用**：没有 Token，但文件满足免费版大小、类型和页数限制。说明精准解析为什么不可用，并询问是否继续免费版。
- **两种都不可用**：说明原因和解决方式，不启动转换。
- 用户明确说“自动/你决定”时才传 `auto`。同一会话里用户已经确认并希望记住的选择可复用；若新文件不满足该模式限制，重新解释并询问，不悄悄切换。

“记住”指同一对话内复用；插件不保存跨会话偏好。实际的询问和确认在助手调用转换工具之前完成。

### 输出内容

```text
<输出目录>/
├─ 文件名.epub                 # 默认；format=mobi 时为 .mobi，both 时两者都有
└─ 文件名_mineru/
   ├─ full.md                  # MinerU 原始 Markdown
   ├─ full.html                # 清理后的阅读文档（交给 Calibre）
   ├─ images/                  # 仅精准 API：下载的图片
   └─ layout.json / *.json     # 仅精准 API：MinerU 原始结构结果
```

- EPUB 是可重排容器；当前 Calibre 9.21 默认生成 EPUB 2.0 的 OPF，以兼容性优先。正文、标题、图片和表格都在 EPUB 内。
- `format=mobi` 生成同时包含 MOBI6 与 KF8 的混合 `.mobi`。
- `format=both` 复用同一份解析结果和 HTML，连续生成 `.epub` 与 `.mobi`，任务结果会按 EPUB、MOBI 顺序列出两个路径。
- EPUB 逐页审计只会自动删除未被目录、EPUB 导航或封面/guide 引用的真正空白页；被引用的空白页会保留并给出警告，避免破坏目录或封面。MOBI 不执行逐页审计，但同样受益于日期标题规范化和仅 `h1` 分页规则。
- 目标文件或 `<文件名>_mineru` 已存在时默认拒绝覆盖；只有传 `overwrite: true` 才会替换，并在失败时回滚旧文件。

## MinerU 解析模式

| | 精准解析 API（`precision`） | Agent 轻量解析 API（`lightweight`） |
| --- | --- | --- |
| 鉴权 | 需要 `MINERU_API_KEY` | 无需 Token，按 IP 限频 |
| 官方接口 | `POST /api/v4/file-urls/batch` → 签名 URL `PUT` → 轮询批量结果 | `POST /api/v1/agent/parse/file` → 签名 URL `PUT` → 轮询 `/api/v1/agent/parse/{task_id}` |
| 输出 | 结果 ZIP：`full.md`、JSON、图片 | 仅 Markdown CDN 链接 |
| 支持输入 | PDF、DOCX、旧版 DOC（以官方页面为准） | PDF、DOCX；不支持旧版 DOC |
| 当前限制 | 200 MB；当前服务端单文件 200 页（2026-12 实测；官方页面曾写 600 页，以服务端实际结果为准）；表格/公式/OCR/页码可选 | 10 MB；PDF 最多 20 页；仅文本，不含图片 |
| 模型 | `vlm`（默认）或 `pipeline` | 固定轻量 pipeline |

`auto` 只在用户明确说“自动/你决定”时使用：**找到 Token 就用精准 API，没有 Token 就用免费轻量 API**。

- `.docx` 没有 Token 时可以直接选择免费轻量 API；旧版 `.doc` 不在轻量 API 的官方支持列表中，需要选择精准并配置 Token，或先另存为 `.docx`。
- 轻量 API 的 10 MB 上限会在上传前直接检查；超过 10 MB 会提示配置 Token。
- 20 页上限由 MinerU 服务端判断；超限错误会提示缩短页码范围、拆分或配置 Token 改用精准 API，不会悄悄截断。
- `pages` 只适用于 PDF；Word 输入传 `pages` 会在上传前被拒绝。
- 精准与轻量路径的接口参考：[MinerU API 说明](https://mineru.net/apiManage/docs) · [MinerU 文档站](https://mineru.net/doc/docs/index.html?theme=light&v=1.0)。上游限额与条款可能调整，以官方页面为准。

## 隐私与安全边界

- **本地 PDF 或 Word 文档会被完整上传到 MinerU 的第三方云服务解析。** 即使用户选择免费轻量模式也会上传到 MinerU，并非本地离线解析。敏感文件请先确认组织政策或改用自托管方案。
- Token 仅随 MinerU 授权请求头发送；本插件不保存或打印 Token。
- 下载的结果 ZIP 在新建的私有临时目录内解压：拒绝绝对路径、`..` 穿越、加密条目、异常压缩比和超限总大小。
- Markdown 中原始 HTML 表格会被保留；脚本、事件处理器、危险 URL、嵌入内容与外部图片会被清除，图片仅允许来自解压目录的本地光栅图。
- 这是应用层写入与校验，不是操作系统级沙箱；输出目录需要当前 DSH 进程有写权限。

## 已验证范围与限制

本地端到端验证（2026-12-20 初版；精准 API、分页清理与脚注清理于 2026-12-30 更新，Windows）：

- 无 Token 的轻量 API 路径对 MinerU 官方示例 PDF（336,919 字节）完成上传、解析、下载、Calibre 转换与发布，默认生成约 95 KB 的可重排 EPUB；Calibre `ebook-meta` 可识别标题与英文语言元数据，`ebook-convert` 将 EPUB 反向转回文本成功（约 4.6 万字符，摘要和表格可读）。
- 用 python-docx 生成的中文 Word 文档（`.docx`，37,760 字节，含标题、项目符号和三列表格）在无 Token 的轻量 API 下完成真实上传解析，生成约 72 KB 的 EPUB；Calibre 回读成功（785 字符），标题、表格表头和结尾段落均可读。
- 同一解析以 `format: "both"` 同时生成有效 EPUB 与 MOBI；MOBI 带 `BOOKMOBI` 头与 KF8 边界，两种文件均通过元数据读取。
- 使用真实 `MINERU_API_KEY` 的精准 API 对一份 535 页中文扫描 PDF 按 3 个不超过 200 页的分段完成上传、解析、下载、合并和 Calibre 转换；保留 75 张图片，生成的 EPUB 通过逐页审计。
- 单元测试覆盖默认 EPUB、格式顺序、无 Token 时精准模式的可读报错、原文件保护、HTML 清理、图片路径约束、ZIP 安全与压缩包限额。
- 单元测试还覆盖日期标题规范化、仅 `h1` 分页参数、EPUB spine 页面审计、真正空白页删除，以及目录引用空白页、纯图片页和仅标题页的安全处理。
- 单元测试验证解析方式 `mode` 必填，并检查条件询问、会话内复用和自动模式授权说明是否保留在工具定义中。
- **不保存跨会话解析偏好**：用户在同一对话里确认的解析方式可由助手复用；新对话或新 DSH 会话不会自动沿用，仍需先确认。
- **未在微信读书客户端内自动化验证**：本插件只负责生成标准电子书文件，不控制微信读书的导入结果、AI 朗读权限或会员策略。
- **格式限制**：轻量模式只有文本；Word 的轻量解析不保留图片。公式保留为 MinerU 返回的 LaTeX 源文本，不做数学排版；复杂版面/表格在不同阅读器上可能有布局差异。若扫描版 PDF 没有可提取文字，需要精准 API 的 OCR。

## 与现有 DSH 插件的关系

截至 2026-12-20，在 DSH 插件市场索引、npm 和 GitHub 检索中，**没有找到与本项目相同定位的公开插件**：即“在 DSH 内通过 MinerU 解析本地 PDF/Word，并直接交付可导入阅读器的 EPUB/MOBI 文件”。

已有的相邻项目值得关注，但职责不同：

- [Yurzi/dsh-pdf-mineru](https://github.com/Yurzi/dsh-pdf-mineru)：成熟的 DSH PDF 阅读工具，聚焦把 MinerU 解析结果分块交给 Agent 阅读/核对证据，不交付电子书文件。
- [Lee-Hilex/dsh-mineru](https://github.com/Lee-Hilex/dsh-mineru)：多格式文档解析为 Markdown，支持轻量/精准双 API，不做 EPUB/MOBI 输出。
- [Mu-scorpio/dsh-mineru](https://github.com/Mu-scorpio/dsh-mineru)、[HuanLinOTO/dsh-plugin-mineru](https://github.com/HuanLinOTO/dsh-plugin-mineru) 等也主要提供 MinerU 文档解析/工具集成。
- `dsh-reading`、`dsh-read` 等是电子书阅读器，不是 PDF → 电子书的转换器。

“未检索到相同定位”是检索结论，不是“全网唯一”的绝对保证；如你知道更早的同类项目，欢迎提交 issue 补充。

## 开发与测试

```powershell
npm.cmd ci --ignore-scripts --audit=false --fund=false
npm.cmd test
```

代码结构：

| 路径 | 作用 |
| --- | --- |
| `index.js` | DSH 原生工具定义、参数校验、原生 Job 封装 |
| `lib/mineru.js` | MinerU 精准/轻量接口、签名上传、轮询、结果下载（PDF 与 Word 共用） |
| `lib/zip.js` | 有界且路径安全的 ZIP 解压 |
| `lib/render.js` | Markdown → 安全 HTML；保留表格、限制图片与活动内容 |
| `lib/calibre.js` | 查找 `ebook-convert`、按格式构造参数、验证 EPUB/MOBI 产物 |
| `lib/epub.js` | 生成后逐页审计 EPUB；删除安全空白页并报告仅标题页 |
| `lib/pipeline.js` | 完整流水线、暂存、原子发布与回滚 |

欢迎通过 GitHub Issues 报告兼容性问题或提交 Pull Request。提交前请运行 `npm test`。

## 环境变量

| 变量 | 默认 | 用途 |
| --- | --- | --- |
| `MINERU_API_KEY` | 未设置 | MinerU 精准 API Token；未设置时精准解析不可用，只有用户明确选择 `auto` 才会回退免费轻量 API |
| `MINERU_EBOOK_CALIBRE` | 自动探测 | `ebook-convert.exe` 或其所在目录；也兼容旧的 `MINERU_MOBI_CALIBRE`、`CALIBRE_EBOOK_CONVERT` |
| `MINERU_EBOOK_POLL_INTERVAL_MS` | `3000` | 轮询 MinerU 任务状态的间隔（毫秒） |
| `MINERU_EBOOK_POLL_TIMEOUT_MS` | `1800000` | 等待解析完成的超时（毫秒） |
| `MINERU_EBOOK_REQUEST_TIMEOUT_MS` | `60000` | 单次 MinerU API 请求超时（毫秒） |
| `MINERU_EBOOK_UPLOAD_TIMEOUT_MS` | `900000` | 上传源文档的超时（毫秒） |
| `MINERU_EBOOK_DOWNLOAD_TIMEOUT_MS` | `600000` | 下载解析结果的超时（毫秒） |

旧版 `MINERU_MOBI_*` 名称仍会作为后备读取，便于从预发布版本迁移。

## 许可证

[MIT](./LICENSE) © 2026 dsh-mineru-ebook contributors。

本项目不隶属于 MinerU、Calibre 或腾讯/微信读书；相关名称仅用于说明兼容性与数据格式。Calibre 是独立安装的第三方工具，MinerU 是独立的第三方解析服务。
