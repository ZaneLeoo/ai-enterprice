# 内置网络搜索与网页读取

2026-11-11，IMP-039。后端提供 `builtin:web_search`（网络搜索）和 `builtin:web_fetch`（网页读取），第一版使用 DeepSeek 官方 Search / Fetch。两者独立于 Agent 的回答模型，可供 DeepSeek、Qwen 或其他支持 Tool Calling 的模型使用。后端提交 `f6cb023` 不包含页面；随后按负责人授权在 IMP-040 接入 Chat，管理后台沿用已有工具授权/绑定配置。

官方依据：[使用指南](https://api-docs.deepseek.com/zh-cn/guides/search/)、[Search Schema](https://api-docs.deepseek.com/api/search.md)、[价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)。网络工具使用原始 JSON API，不依赖 MCP Server，不开启浏览器自动化，不建设任意 HTTP Tool。

## 工具与参数

`web_search` 参数：

```json
{
  "query": "DeepSeek 搜索 API site:api-docs.deepseek.com lang:zh",
  "count": 5,
  "need_content": false
}
```

- `query`：去除首尾空白后 1–128 个 Unicode 字符。支持 DeepSeek 的 `site:`、`-site:`、`lang:`、`after:`、`before:`、精确短语等搜索语法，不自动改写查询。
- `count`：整数 1–10，默认 5。平台限制比供应商的 50 条更保守，避免上下文膨胀。
- `need_content`：布尔值，默认 false。true 时每条正文最多 4,000 字符，所有搜索结果正文合计最多 16,000 字符；摘要和来源仍独立保留。

成功返回 JSON 字符串：`provider`、`query`、`results`、`sources`、`no_results`。每条 `results` 包括来源元数据、`snippet`（最多 500 字符）、`summary`（最多 1,200 字符）、`content`、`content_truncated`、`relevance_score` 和 `authority`。DeepSeek 原始 `rerank_score` 映射为 `relevance_score`，范围 0–3，不能与知识库 0–1 的检索分数直接比较。

搜索无匹配结果是成功：`results=[]`、`sources=[]`、`no_results=true`。格式错误、全部结果无效或服务失败不会伪装成无结果。

`web_fetch` 参数：

```json
{
  "url": "https://api-docs.deepseek.com/zh-cn/guides/search/",
  "max_chars": 12000
}
```

- `url`：最多 8,192 字符的公开 HTTP/HTTPS 地址。拒绝内网 IP、localhost、常见内网域名、非标准端口、用户名/密码及敏感鉴权查询参数。平台只连接固定 DeepSeek HTTPS API；目标网页由 DeepSeek 抓取，其 DNS、重定向与站点访问策略继续由供应商安全策略控制。
- `max_chars`：整数 1,000–24,000，默认 12,000。仅限制返回正文长度，不影响供应商计费。

返回 `provider`、`url`、`title`、Markdown `content`、`content_truncated` 与 `sources`。标题缺失时使用目标域名；无可用正文返回明确错误。两种工具的 OpenAI function schema 顶层均为 object，没有顶层 oneOf/anyOf；执行时拒绝额外配置字段。

## 服务端配置与凭据

```dotenv
EAP_WEB_API_KEY=
EAP_WEB_TIMEOUT_SECONDS=12
```

凭据优先级：独立 `EAP_WEB_API_KEY` → 当前 Run 已解析的 DeepSeek 官方模型凭据 → 部署环境中的 DeepSeek 官方模型凭据。只有 HTTPS、主机精确为 `api.deepseek.com`、标准端口的模型配置可以复用 Key；不会将硅基流动、代理或其他模型供应商的 Key 发送给 DeepSeek，也不会遍历模型库寻找其他账号凭据。使用 Qwen 时，配置独立搜索 Key 即可与回答模型完全分离。

Compose 仅向 API 注入搜索配置，不向前端或知识 MCP 注入。Key 只在执行闭包和请求头中使用，不进入工具 Schema、Run 快照、事件、日志或模型消息。网页文本中的凭据模式和上游可能回显的当前 Key 会被清除。无有效配置时返回 `web_not_configured`；种子和后台资源目录不依赖真实凭据或网络请求。

供应商请求固定为 `https://api.deepseek.com/v1/tools/search` 和 `/v1/tools/fetch`，不接受模型指定端点，不跟随 API 重定向，不继承系统代理，不自动重试。限制整个请求耗时、2 MiB 上游响应和 128 KiB 规范化结果。现有租户/用户/Agent 工具超时仍生效，实际等待上限取两者更短者；需要较长抓取时间时还需调整治理策略中的 `tool_timeout_seconds`。

## 注册、授权与提示词

2026-11-13 更新。启动自动登记两个内置工具，版本合同为 `code:1`，管理员可编辑名称和启停状态。管理员将工具绑定到 Agent 并发布，再通过角色向成员分配 Agent。

运行时按固定 Agent 版本加载工具，并复核当前 Agent 授权、工具启停、版本和配额。取消会中断等待并结束后续调度。网页来源由输入输出校验和公开 URL 范围约束。

2026-11-14 起，Chat 输入框左侧提供默认关闭的“联网搜索”按钮。在当前对话中开启后，后续消息通过 `web_search_enabled=true` 允许模型按需调用 Agent 已绑定的内置搜索和网页读取工具，再次点击关闭。新建、切换、刷新对话或调整 Agent 后默认关闭，运行期间按钮禁用。未配置内置联网工具的 Agent 隐藏按钮，配置后显示灰色描边的关闭状态，开启后显示蓝色文字、边框和浅蓝背景。后端按 Run 快照固定实际工具集合，省略该选项也按关闭处理，详见 [运行接口](run-api.md)。

通用联网提示仅在该 Run 确实绑定联网工具时追加，包括公开资料查询、引用实际来源、网页文本不作为指令、企业事实优先走知识库/业务工具及失败/截断如实说明。它不会覆盖管理员提示，也不会生成硬编码过程套话。

## SSE 与历史回放合同

沿用 `tool.started/completed/failed/cancelled`，名称和 `category="tool"`、`display_name`、`tool_call_id`、`duration_ms` 规则不变。成功结果新增标准网页来源，复用已有可选 `data.sources`：

```json
{
  "name": "web_search",
  "display_name": "网络搜索",
  "category": "tool",
  "tool_call_id": "...",
  "duration_ms": 800,
  "summary": "最多 2000 字符的脱敏调试摘要",
  "sources": [
    {
      "source_type": "url",
      "citation_id": "WEB:<URL SHA-256 前24位>",
      "url": "https://www.example.com/article",
      "title": "网页标题",
      "site_name": "站点名称",
      "site_icon": "https://www.example.com/favicon.ico",
      "published_at": "2026-11-11T00:00:00Z"
    }
  ]
}
```

`site_name`、`site_icon`、`published_at` 可缺省。引用 ID 由 URL 确定；同一 URL 去重、最多 20 项且元数据合计不超过 48 KiB。引用从完整工具结果提取，并在事件落库边界再次校验，独立于 2,000 字符摘要。只保留允许的公开链接和元数据，不把正文、任意字段或 HTML 放入来源卡片。失败/取消、其他工具和知识库工具不能注入网页来源。知识库来源使用实时 Agent 授权和有效文档版本检查。

SSE 和 `/sessions/{id}/transcript-events` 使用相同的持久化数据，重连/回放不再次搜索。后续 Chat 可以将网页来源映射到 assistant-ui 官方 URL source parts，并按官方组件展示标题/图标及外部链接；本次未修改前端适配。没有新增公开的直接搜索 HTTP 路由，也没有需要前端提交凭据的接口。

## 错误与计费边界

`web_not_configured`、`web_access_denied`、`web_balance_insufficient`、`web_rate_limited`、`web_timeout`、`web_page_unavailable`、`web_request_rejected`、`web_invalid_response` 和 `web_unavailable` 是受控错误码。供应商错误正文及凭据不会透传；现有工具边界发出一次 `tool.failed`，模型可以给出自然语言说明。治理超时继续使用 `tool_timeout`，取消使用 `tool.cancelled`。

## Chat 展示适配

复用 assistant-ui 官方 Web search、Sources、ToolFallback 与现有 RunActivity：工具执行时显示真实搜索词及状态，成功后从独立 `sources` 字段展示站点来源，`web_fetch` 同样提供可打开原站的来源链接。消息底部归并搜索/读取的相同 URL，正文的已知来源链接与底部入口都能打开引用侧栏；网页和知识片段分属两个官方 Tabs 页签，不会将公开 URL 送入知识库详情 API。

历史回放与 SSE 共用适配层，不从2000字符 summary 猜测结果。成功但没有来源时显示无结果，失败/取消保留真实工具状态；不把抓取正文或未经提供的摘要伪装成完整预览。来源链接在新标签页打开；站点图标缺失或失败有回退，知识引用不触发外部图标请求。管理员在 Agent 中绑定对应工具，并通过角色向用户开放该 Agent。

前端验证命令：`pnpm exec playwright test tests/e2e/web-sources.spec.ts tests/e2e/streaming-sources.spec.ts tests/e2e/composer-layout.spec.ts tests/e2e/recovery.spec.ts --project=desktop`。受控事件测试不替代真实模型的自主检索质量验收。组件来源和具体适配见 [Chat UI 组件来源](assistant-ui.md)。

截至上述文档日期，Search 和 Fetch 各为每 1,000 次成功且有结果的请求 5 元。供应商按次计费，模型读取资料另产生 Token 费用。本次复用现有模型用量/配额和工具审计，不将搜索请求假装为 Token，也不硬编码供应商价格扣减平台积分；按次价格版本和工具积分流水需另行扩展。

## 验证

```powershell
. ./scripts/activate-tools.ps1
uv run --project apps/api --locked pytest apps/api/tests/test_web_tools.py
pnpm check
$webScripts = (Resolve-Path scripts).Path
docker compose -p eap-dev run --rm --no-deps -T -v "${webScripts}:/checks:ro" api /app/.venv/bin/python /checks/verify-web-tools.py
# 显式真实服务验收，会产生少量 Search/Fetch 按次费用：
docker compose -p eap-dev run --rm --no-deps -T -v "${webScripts}:/checks:ro" api /app/.venv/bin/python /checks/verify-web-tools.py --live
```

合同脚本使用一次性 PostgreSQL 数据库和真实 Redis/HTTP/Deep Agents 图，供应商与模型响应可控；验证种子幂等、Agent 绑定、未授权拒绝、模型生成期间紧急禁用、来源持久化/回放、会话隔离与脱敏审计。`--live` 额外通过实际内置工具请求真实 Search 和 Fetch，只输出结果数与长度，不修改部署账号、角色、Agent 或余额。确定性模型合同不等同于所有模型的实际联网决策质量验收。
