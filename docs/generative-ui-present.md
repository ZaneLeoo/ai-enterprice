# 官方 Generative UI / present 接入契约

2026-11-08，Phase 5 闭环补充。后端负责模型工具、Schema、授权与持久化；Chat 的官方组件安装和 renderer 接入由 Gemini 负责。本任务不修改 `apps/chat`、`apps/admin` 或 `tests/e2e`。

## 官方依据与范围

已核对 [Generative UI](https://www.assistant-ui.com/docs/tools/generative-ui)、[rendering API](https://www.assistant-ui.com/docs/api-reference/generative-ui/rendering)，以及 npm `@assistant-ui/generative-ui@0.0.9` 中的 `buildPresentParameters.ts` 与 `vocabulary/definitions`。前端应锁定实际安装版本；升级词表时同步后端 Schema、manifest 和验收。

采用官方 `present` JSON 树格式，工具执行仍由 FastAPI / Deep Agents 负责；前端使用官方 `elements/generative-ui.tsx` 的 `styledGenerativeUILibrary` 与 `renderGenerativeUI`。不引入浏览器执行工具或另一套 Run 循环。

开放 18 个只读展示节点：`Card`、`Row`、`Col`、`Fact`、`Chart`、`Table`、`Timeline`、`Steps`、`Tabs`、`Badge`、`Alert`、`Divider`、`Header`、`Text`、`Caption`、`Markdown`、`ListView`、`ListViewItem`。Tabs 与表格排序只改变本地展示；`interactive=false` 表示没有后端动作。官方其余按钮、表单、图片、地图等未随本次工具开放，后续需要独立来源与动作策略。

## 注册与授权

组件 ID `assistant-ui:generative-ui`，renderer key `assistant-ui.generative-ui`，来源包 `@assistant-ui/generative-ui`。内置工具 ID `builtin:present`，中文名 `界面与图表展示`，只读，contract `code:1`。

API 启动时幂等登记种子；版本变化走既有不可变 manifest / ToolSpec，重启不覆盖管理员改名、说明或启停。不需要数据库迁移。

全新数据库该种子为 v1。本地验收的两版草稿依次修正了数值上限的 JSONB 往返表示、硅基流动对超大 Schema 数值的兼容性，按不可变规则保留历史并发布为 v3；当前本机组件／工具版本为 v3，输出 renderer 和词表协议一致。Gemini 对该 renderer 明确支持 v1/v2/v3，并始终使用快照中的实际版本；不要把 npm 版本、数据库序号混为一谈或自动接受任意未来版本。

- 用户需要 `tool.use` + `builtin:present` 精确授权，以及 `ui_component.use` + `assistant-ui:generative-ui` 精确授权。
- 默认 Agent 自动采用启用且授权的当前工具、组件版本；没有该组件时，从工具快照和模型工具列表同时移除 `present`。
- 自定义 Agent 需绑定 `builtin:present` 工具和该组件版本。只绑定工具不绑定组件时不暴露 `present`；绑定资源失效则沿用 Agent 不可用的拒绝规则。
- 每次模型及工具调度实时检查当前权限和开关，默认 Agent 的组件也复核。流式模型输出期间撤权或禁用，尚未执行的 `present` 被拒绝，不产生可渲染结果。
- 直接构造 `AgentRuntime` 时也必须有组件快照；模型工具表和 middleware 执行白名单都实施过滤。

新种子不会自动扩大既有用户权限。管理员可在角色资源配置中授权上述工具和组件。`scripts/init-user.ps1` 显式初始化会纳入启用资源，但也会更新账号密码；不要为同步资源而静默重置现有用户。

默认及自定义 Agent 都在运行时追加通用提示：画图、表格、指标看板、时间线优先用可用的 `present`；正文简短总结，不重复 ASCII 图；示例须标注模拟数据。既有数据库发布 Agent 自动获得后缀，不需改提示词或重新发布。

## 模型参数与返回

输入直接是根节点，**没有 `node` 或 `props` 包装**：

```json
{
  "_type": "Card",
  "title": "模拟产量趋势（示例数据）",
  "children": [
    {
      "_type": "Chart",
      "variant": "line",
      "showAxis": true,
      "showLegend": true,
      "series": [
        {
          "label": "模拟产量",
          "color": "emphasis",
          "data": [
            { "label": "周一", "value": 120 },
            { "label": "周二", "value": 180 }
          ]
        }
      ]
    }
  ]
}
```

Chart 支持 `line/bar/area/sparkline`。单序列用 `data`，多序列用 `series`（同时提供时官方优先 series）；`showAxis` 显示坐标轴，`showLegend` 显示序列标签，`stacked` 用于柱状／面积图。

OpenAI function `parameters` 顶层为 `type: object`，必填 `_type`，合并各组件可选属性，`children` 通过 `$defs/node` 递归。顶层没有 `oneOf/anyOf/enum/$ref`；服务端执行时再按选定组件校验其专属属性和必填字段。

成功返回 JSON 字符串，解析后为：

```json
{
  "ui_component": "assistant-ui:generative-ui",
  "node": { "_type": "Chart", "variant": "line", "data": [{ "label": "示例", "value": 120 }] }
}
```

失败返回 `{"error":"invalid_ui_node","message":"安全的校验说明"}`，映射为 `tool.failed`，不带成功节点；模型可以据此修正参数。

校验说明会明确列出不支持的属性和当前组件允许的属性；例如 `Chart.title` 会提示把标题移到外层 `Card.title` 或 `Header.text`，避免模型在不知道具体错误字段时反复失败。提示词也明确工具失败不能声称图表已经生成。提示词只引导模型选择展示方式，不把业务成功或实际渲染结果伪造为服务端事实。

## 校验与官方版本差异

- 根为第 1 层，最多 6 层、100 节点、65,536 UTF-8 字节；每图最多 8 序列，每序列 200 点；表格最多 20 列、200 行；`gap/padding` 为 0–8 整数，沿用官方 4px 单位。
- 校验属性、必填字段、枚举、文本长度、有限数值（绝对值最多 `1e15`，兼容供应商 Schema 解析及浏览器数值精度）、表格行宽、Tabs 标签数与面板数、ListView 子类型；拒绝未知类型和属性，包括动作、事件处理器与任意代码。Markdown 不接受会自动加载图片的语法，防止借其绕过未开放的图片来源策略。
- `_key` 可选字符串；children 限节点数组，文本使用 Text 等节点。完整字段见发布 manifest 的 `data_schema`。
- 官方 0.0.9 `Card.background` 是颜色字符串。兼容布尔值输入，但规范化为使用默认 Card 面板、不覆盖主题；字符串只接受六位十六进制颜色，不开放任意 CSS / URL。
- 官方 `series` 使用 `label`，没有 `key`；兼容接收 `series[].key` 后移除。`Col.justify` 同样移除，Col 使用官方 gap/align；Row.justify 正常传递。
- 常见 Bearer、API Key / 明文凭据模式和 JSON 代码块中的凭据字段脱敏。树在总大小限制内保留完整结构与数组；普通工具摘要及独立审计仍采用原有严格限长。

## SSE / transcript-events：给 Gemini

事件名与信封不变。`tool.started` 的 `args` 仍是受限调试数据，可能截断，不能用于渲染最终图表。成功的 `tool.completed.data` 新增可选 **`result` 对象**：

```json
{
  "tool_call_id": "call-id",
  "name": "present",
  "category": "tool",
  "display_name": "界面与图表展示",
  "duration_ms": 12,
  "ui_components": [{ "id": "assistant-ui:generative-ui", "version": 1 }],
  "summary": "受限的工具结果摘要",
  "result": {
    "ui_component": "assistant-ui:generative-ui",
    "node": { "_type": "Text", "value": "示例" }
  }
}
```

`result` 来自成功内置 present 的完整、校验且脱敏的返回；普通工具、失败、取消、未授权结果没有此字段。持久化时再次校验。实时 SSE 与 transcript-events 读取同一事件；不要从 `summary` JSON 猜图表。

Gemini 接入：

1. 安装并锁定官方包和注册表组件，使用 `makeAssistantToolUI({toolName: "present"})`。
2. 将 `data.result` 原样映射为结构化 `part.result`；其他工具维持原来的数据适配。
3. 检查成功状态、允许的组件版本（本次 renderer 支持 v1/v2/v3）、result.ui_component 和节点白名单结构，调用 `renderGenerativeUI(result.node, styledGenerativeUILibrary, {status: "done"})`。
4. 执行中使用官方加载／工具状态；失败、取消、旧事件、缺少结果或版本不支持时回退官方 ToolFallback。不要从未经验证的流式 args 绕过后端边界。
5. 主消息显示图表，RunActivity 保留同一 tool_call_id 的轻量活动节点，避免两处重复完整树；刷新使用同一个 result 重建。

浏览器无需回传客户端工具结果；服务端已经完成工具循环。renderer 异常回退安全文本，不阻断自然语言答案。

## 验证

单测包含词表组合、四种 Chart、非法／可执行节点、大小／深度／节点数限制、两种 Provider 实际 SDK 请求及流式循环、缺组件过滤、实时撤权和完整结果的持久化前处理。

隔离脚本使用真实 PostgreSQL / Redis、RunManager / Deep Agents 与确定性模型，覆盖默认／自定义 Agent、双重授权、启停、运行中撤权、幂等种子、完整 30 点 SSE 与历史回放。`--live` 使用部署聊天模型，`--siliconflow` 使用现有授权凭据调用 Qwen 聊天模型；只影响一次性库和临时账号，结束后删除，不调整业务用户。

```powershell
. ./scripts/activate-tools.ps1
pnpm check
docker compose run --rm --no-deps -v "${PWD}/scripts:/checks:ro" api /app/.venv/bin/python /checks/verify-present.py
docker compose run --rm --no-deps -v "${PWD}/scripts:/checks:ro" api /app/.venv/bin/python /checks/verify-present.py --siliconflow
```

容器命令使用已重建 API 镜像；源码验证额外传 `-e PYTHONPATH=/app/src -v "${PWD}/apps/api/src:/app/src:ro"`。本轮实际结果记在进度文档。后端通过不等同前端渲染或真实企业数据验收。
