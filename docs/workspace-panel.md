# 会话资料面板

2026-11-12，IMP-050；2026-11-20，IMP-097 扩展桌面本地工作区与多格式预览。聊天右上角的「文件与资料」打开统一右栏，Web 端按「文件、网页、引用」分类；桌面端切换至「本地电脑」并绑定目录后，额外展示「工作区」本地文件树，本会话产生本地文件变更时自动展示「变更 N」页签。列表进入单项阅读，返回按钮回到当前分类；同时打开 2 项及以上资料时顶部展示轻量多页签条（最多 8 个，同资源去重），方便对照切换。桌面支持拖动或方向键调整宽度、放大/还原、关闭/重开，聊天分栏保留至少 480px。空间不足时沿用已有 shadcn Sheet，不额外建设移动端工作台。

## 组件与内容

- 面板内容壳采用 assistant-ui 官方 `CanvasSplitDocument`，网页内容壳采用官方 `WebPreview`，文件图标、名称和下载复用官方 File 元素；分类使用 shadcn/Radix Tabs，轻量多页签条使用标准 `tablist`/`tab` 语义。保留默认灰阶与品牌蓝强调主题，官方来源见 [组件记录](assistant-ui.md)。
- PDF 阅读器采用 Apache-2.0 的 `@embedpdf/viewer-react@3.1.0`。PDFium WASM 和 Worker 随构建本地分发，阅读器按需加载，同时支持云端生成的办公文件 PDF 与桌面本地 PDF 预览，不使用浏览器原生深色 PDF 页或外部在线 Office 查看服务。
- Word、Excel、PPT 云端产物继续展示现有沙箱生成的 PDF 预览，原文件下载保持 DOCX/XLSX/PPTX 格式。阅读器支持翻页、缩略图、搜索、缩放、文本选择。
- **桌面本地文件树与多格式预览（IMP-097 / IMP-100）**：桌面端「工作区」页签通过受限 Electron IPC（`listDir` / `readPreview` / `revealInFolder` / `openPath` / `watchDirectory`）直接在本机读取与实时监听授权目录（外部资源管理器增删文件约 250ms 内自动刷新），不上传原始二进制到服务端。支持面包屑与返回上级、实时文件名筛选、变更状态徽标、一键 `@path` 引用与拖拽文件（含从右侧工作区或系统资源管理器拖入输入框）插入 `@path`，以及按需多格式预览：
  - Markdown / 本地 DOCX / 本地 PPTX：DOCX 抽取标题与表格、PPTX 按页抽取文字/表格/演讲备注，均支持 GFM 渲染与带行号源码切换、一键复制。
  - 代码与 JSON：带行号等宽视图，JSON 支持格式化/原文切换。
  - 本地 Excel / CSV（`.xlsx` / `.csv`）：纯本地解析多工作表切换与固定表头只读表格预览。
  - 本地 PDF：基于本地 Base64 转 Blob URL 复用按需加载的 `PdfReader`（组件卸载或切换时即时 `URL.revokeObjectURL`），保留阅读页码与缩放记忆。
  - 本地图片（PNG / JPEG / WebP）：适应窗口 / 原始大小缩放切换。
  - 二进制或其他格式：提供「在资源管理器中显示」「用系统默认软件打开」入口。
- **本会话变更、Diff 与一键撤销（IMP-097 / IMP-100）**：从 `tool.completed` 事件的 `workspace_change` 自动汇总本次对话中 Agent 对本地工作区的新建、编辑、覆写、重命名与删除记录；点击任意记录查看与审批卡片同源的红绿 `DiffViewer`，支持一键跳转「查看当前文件」；Electron 主进程在本地保留操作前快照（不上传服务端），详情页提供「撤销此次修改」一键恢复改前版本并刷新右侧目录树。
- 网页只展示授权工具已经返回的正文或搜索摘要，明确标记内容类别与截断状态。仅有链接的历史记录提示打开原网页。面板不会为打开资料自动调用搜索、读取网页或加载远程 iframe。
- 知识引用继续通过既有鉴权端点读取完整片段，显示原文件、版本和分段位置。它不是文档全文阅读器。

## 资源与生命周期

资料清单来自当前会话真实工具结果和来源，文件按 Artifact ID 去重，网页和知识引用按规范资源地址去重。同一网页优先保留工具实际读取的正文，其次为搜索摘要。文件仍由原来的共享 Office Job 订阅驱动，面板不重复启动任务订阅。

`workspace-context.tsx` 保存当前会话的面板状态与阅读位置。文件页码和缩放、知识片段滚动位置仅在当前登录会话内存中保存；重开同一资料时恢复视图。换会话或退出销毁该工作区，不把正文、登录凭据或 Blob 地址写入 localStorage。

文件每次打开使用当前登录态请求 `/api/v1/artifacts/{id}/preview`，`cache: no-store`，不信任模型返回的下载地址。检查 PDF MIME、文件头及 12MiB 上限后生成本地 Blob；关闭、换文件、分类切换、退出时取消请求、销毁阅读器并释放 Blob/Worker。旧请求完成后不能覆盖新资料。失效、撤权、登录过期和格式异常均有可恢复错误提示，原文件下载仍走服务器授权端点。

网页快照随已经获准的工具结果保存，遵循现有会话读取权限，不代表打开时重新向原站获取内容，也不表示知识库资料的永久授权。快照只按纯文本渲染，无法执行 HTML 或脚本。

## 网页事件补充

成功的 `web_search` / `web_fetch` 事件可在原 `data.sources` 旁提供 `data.web_previews`：

```json
{
  "web_previews": [
    {
      "url": "https://example.com/article",
      "title": "资料标题",
      "content": "工具已经返回的正文或摘要",
      "kind": "content",
      "truncated": false
    }
  ]
}
```

`kind` 为 `content` 或 `snippet`。服务端从完整成功结果提取，再在落库时复核；必须匹配同一事件中有效的公开网页来源。最多 20 项、单项最多 8000 字符、正文合计最多 48KiB，继续执行凭据脱敏；超限明确记录 `truncated`。前端不从 2000 字符的调试摘要还原网页。旧事件没有此字段时保持来源链接可用。

## 验证入口

```powershell
. ./scripts/activate-tools.ps1
pnpm check
pnpm --filter chat build
pnpm exec playwright test tests/e2e/desktop-workspace.spec.ts tests/e2e/artifact-preview.spec.ts tests/e2e/web-sources.spec.ts tests/e2e/streaming-sources.spec.ts tests/e2e/composer-layout.spec.ts tests/e2e/interaction-tools.spec.ts --project=desktop
```

浏览器样例使用实际可解析的两页 PDF、受控 SSE 与模拟桌面桥接，覆盖云端文档预览/翻页/页码缩放恢复、本地文件树浏览/筛选/`@`引用、Markdown 渲染与源码切换、Excel 多工作表预览、会话变更 Diff 跳转、轻量多页签切换、异常重试、退出释放以及分类键盘操作。它验证真实前端和阅读器，但不代表新增真实模型生成质量验收。交互工具的数据库、暂停/恢复和并发验证见 [内置提问与任务清单](interaction-tools.md)，桌面本地工作区架构见 [桌面端与本地工作区方案](desktop-workspace-design.md)。
