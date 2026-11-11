# 会话资料面板

2026-11-12，IMP-050。负责人选择「轻量预览面板」：聊天右上角的「文件与资料」打开统一右栏，按文件、网页、引用分类；列表进入单项阅读，返回按钮回到当前分类。桌面支持拖动或方向键调整宽度、放大/还原、关闭/重开，聊天分栏保留至少 480px。空间不足时沿用已有 shadcn Sheet，不额外建设移动端工作台。

## 组件与内容

- 面板内容壳采用 assistant-ui 官方 `CanvasSplitDocument`，网页内容壳采用官方 `WebPreview`，文件图标、名称和下载复用官方 File 元素；分类使用 shadcn/Radix Tabs。保留默认灰阶主题，官方来源见 [组件记录](assistant-ui.md)。
- PDF 阅读器采用 Apache-2.0 的 `@embedpdf/viewer-react@3.1.0`。PDFium WASM 和 Worker 随构建本地分发，阅读器按需加载，不使用浏览器原生深色 PDF 页或外部在线 Office 查看服务。
- Word、Excel、PPT 继续展示现有沙箱生成的 PDF 预览，原文件下载保持 DOCX/XLSX/PPTX 格式。阅读器支持翻页、缩略图、搜索、缩放、文本选择；本轮不提供 Office 在线编辑或专用表格网格。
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
pnpm exec playwright test tests/e2e/artifact-preview.spec.ts tests/e2e/web-sources.spec.ts tests/e2e/streaming-sources.spec.ts tests/e2e/composer-layout.spec.ts tests/e2e/interaction-tools.spec.ts --project=desktop
```

浏览器样例使用实际可解析的两页 PDF 和受控 SSE，覆盖显示/翻页/页码缩放恢复、切换资料/会话、异常重试、退出释放、分类键盘操作以及输入框布局。它验证真实前端和阅读器，但不代表新增真实模型生成质量验收。交互工具的数据库、暂停/恢复和并发验证见 [内置提问与任务清单](interaction-tools.md)。
