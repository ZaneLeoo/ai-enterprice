# Phase 1 会话与 Run 接口契约

## 共享契约与生成流程（2026-11-16）

`apps/api/src/eap_api/chat_contract.py` 定义 Session、Run、公开 Agent、提问回执和18类持久化事件。HTTP 路由声明明确的 `response_model`，返回现有公开字段并隐藏 Worker 领取与租约字段。所有会话响应根据 `archived_at` 推导 `status`。Run 快照保留版本引用及其他服务端扩展配置。

SSE 使用 `text/event-stream`，帧名为 `run_event`，`id` 为该 Run 单调递增的 `seq`，JSON `data` 为具名 `RunEvent` 联合。OpenAPI 操作的 `x-eap-event-schema` 指向对应 Schema。事件包络包含 `run_id/seq/kind/data/created_at`，`kind` 决定正文、工具、提问、配额、用量与生命周期 payload 的字段。工具事件必填 `tool_call_id` 和 `name`，开始事件同时要求参数对象。

事件在持久化事务中校验，SSE 和历史回放引用同一套定义。实时流继续返回全部事件，`transcript-events` 继续只选择正文、工具和提问事件。历史未分段正文允许省略 `part_id`，历史提问处理回执可按 `question_id` 关联原提问。工具结果、metadata、组件版本和快照按原有用途保留扩展位置，具体内容继续交给工具或组件契约校验。

`packages/contracts/src/generated` 保存从后端导出的 TypeScript API 定义、事件 JSON Schema 和提前编译的运行时校验器。Chat 与 Admin 从 `@eap/contracts` 导入，前端乐观记录与表单状态从生成类型派生。SSE 和历史事件接收入口校验 JSON 结构，格式错误显示可见提示。Chat 与 Admin 复用标准错误结构。

安装依赖后，在仓库根目录执行以下命令。

```powershell
. ./scripts/activate-tools.ps1
pnpm contracts:generate
pnpm contracts:check
```

生成使用固定测试配置，离线导出路由 Schema。`pnpm check` 首先执行生成一致性检查，修改服务端后需重新生成并提交产物。新增事件应在服务端联合中声明，再更新消费者。管理端其他目录、知识详情与 Artifact 进度的 DTO 继续按模块接入共享定义。

## 接口与身份

仅限本地/测试环境。聊天接口使用本地账号登录，服务端从 HttpOnly `eap_user_session` Cookie 解析 `tenant_id`、`user_id` 和当前角色；客户端不能传入身份或审批角色。所有会话/Run 查询和操作均检查归属及当前资源授权，越权会隐藏为 404；缺少登录或 `chat.use` 返回 401/403。当前 `prod` 环境不注册聊天接口。

| 方法与路径（前缀 /api/v1）    | 行为                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------- |
| POST /sessions                | 必填 agent_id，可选 title，创建持久化会话，201                               |
| GET /sessions                 | 列出当前用户最近 200 个会话                                                  |
| GET /sessions/{id}            | 会话信息及规范消息                                                           |
| PATCH /sessions/{id}          | 重命名会话，归属检查后返回更新结果                                           |
| POST /sessions/{id}/archive   | 归档会话；活动 Run 存在时返回 session_busy                                   |
| POST /sessions/{id}/unarchive | 恢复归档会话                                                                 |
| DELETE /sessions/{id}         | 删除会话、消息、Run、事件和对应 Checkpoint                                   |
| POST /sessions/{id}/runs      | 必填 message、Idempotency-Key 请求头，可选 retry_of、web_search_enabled，202 |
| GET /sessions/{id}/runs       | 此会话的运行记录                                                             |
| GET /runs/{id}                | 状态、已产生文本、错误码、事件序号及不含凭据的配置快照                       |
| GET /runs/{id}/events         | SSE 重放/订阅，after 或 Last-Event-ID 为最后消费的整数序号                   |
| POST /runs/{id}/cancel        | 幂等停止请求；终态保持不变                                                   |
| POST /agent/invoke            | 仅未启用数据库聊天时注册的独立开发入口                                       |

创建 Run 的请求示例：

```http
POST /api/v1/sessions/{id}/runs
Content-Type: application/json
Idempotency-Key: 94d9ca5b-0d56-455a-a034-92ae7ed497d8

{"message":"查询工单 WO-20261106-001","retry_of":null,"web_search_enabled":false}
```

2026-11-14 起，`web_search_enabled` 为严格布尔值，默认 false。开启时可使用当前 Agent 已绑定的内置联网工具，关闭时从本轮工具列表移除 `builtin:web_search` 和 `builtin:web_fetch`。选项保存于 `snapshot.web_search_enabled`，实际工具列表保存于 `snapshot.tool_refs`，Worker 与提问恢复使用同一快照。相同幂等键的联网选项必须一致，否则返回 `idempotency_conflict`。Chat 同一请求重发固定原参数，失败运行的重试创建新 Run，并采用按钮的当前联网选择。公开 Agent 目录提供 `web_search_available`，表示该 Agent 是否绑定了内置联网工具。

同一会话、同一键、同一请求重复提交返回同一 Run。相同键不同参数为 409 `idempotency_conflict`。
另一个键试图在活动 Run 期间发起请求为 409 `session_busy`。幂等键与业务写工具幂等是不同机制；工具使用自身业务幂等契约。
客户端发送失败后显式重试请求复用原键；SSE 连接和重新连接从不创建运行。

状态：queued → running → succeeded / failed；取消经过 cancelling → cancelled；服务重启不能安全续跑时为 interrupted。API 创建 Run 后保留 `queued`，独立 Run Worker 原子领取后写入 `running`。Worker 标识和租约只用于内部调度，不属于前端业务状态。
单会话活动状态包括 queued/running/waiting_input/cancelling，由事务锁和部分唯一索引双重约束。
终态只有一次，完成与取消竞争以数据库锁先后决定；已完成结果不会被晚到的取消覆盖。

运行失败、停止或中断后可提交 retry_of。新 Run 使用新幂等键、相同输入；复用原用户消息，保存新的运行记录和 Runtime Thread。
成功运行不提供重新生成/分支。上下文只使用已成功的对话，不自动将未完成工具轨迹作为输入重放。

SSE 示例：

```text
id: 7
event: run_event
data: {"run_id":"...","seq":7,"kind":"tool.completed","data":{"name":"calculator","display_name":"计算器","category":"tool","tool_call_id":"...","summary":"300","ui_components":[]},"created_at":"..."}

```

事件种类包括 run.queued、run.started、message.delta、message.segment.completed、message.completed、tool.started、tool.completed、tool.failed、tool.cancelled、run.cancelling、run.finished。所有 `tool.*` 事件的 `data.category` 为 `tool` 或 `skill`，`data.display_name` 是可展示名称；Skill 读取事件的 `data.skill_path` 是相对 Skill 路径。`tool.completed`、`tool.failed` 和 `tool.cancelled` 的 `data.duration_ms` 为服务端工具边界耗时，单位为毫秒。工具事件的 `data.ui_components` 是该 Run 快照允许的代码发布组件版本列表，前端只能据此选择已注册 renderer；空列表表示使用安全文本回退。每个 `tool_call_id` 在一次 Run 中最多产生一个终态工具事件。
模型用量作为内部 `model.usage` 事件持久化，不进入 `transcript-events` 的聊天回放列表。事件包含 `model_call_id`、`provider`、`model`、`input_tokens`、`cached_input_tokens`、`reasoning_tokens`、`output_tokens` 和 `is_estimated`；后端按价格版本计算积分并写入用量记录。没有匹配价格时 `price_version` 为空，使用技术积分兜底，不把成本伪装成供应商金额。
管理员用量接口提供价格版本、积分账户、明细、总计和按日聚合；金额和积分使用高精度定点数返回。当前积分账户按用户维度建立，Agent ID 保存在明细归属中。
每个 Run 内 seq 单调且唯一；text delta 与累计 output 同事务持久化。重连可重复收到事件，客户端按 Run ID + seq 去重。
每批最多读取 200 条，追赶后继续监听；终态且补齐全部事件后断开。游标非法或超前返回 400。
运行 ID 关联完整 Trace，X-Request-ID 关联一次 HTTP 请求。新旧回放都不把供应商原始 reasoning 作为 `reasoning.delta` 事件发送到用户；凭据不会进入事件。
`GET /sessions/{id}/transcript-events` 返回有归属限制的消息和工具事件，用于恢复历史消息中的过程说明、工具和正文。正文按模型片段 ID 合并，工具按调用 ID 合并；最终文本以 `message.completed` 为准。

正文 `message.delta` 随模型 chunk 即时发送，不能因绑定工具而整轮缓存。过程说明使用独立的 `:process` 片段 ID，由 `message.segment.completed`（`text`、`purpose=commentary`、`source`、`stage=before_tool`）明确归类；`source=model_commentary` 表示尚未输出正文且已有工具信号时提取的中文说明，`source=reasoning_summary` 表示取 thinking 首句摘要。已经流式展示的普通文本保留原位，不在后续 tool call 出现后移入折叠区。没有可展示的说明时让工具卡片自描述，工具返回后不生成整理套话。

`message.completed` 确认最终回答并覆盖该片段全文。工具失败后，增量过滤器只暂存疑似错误 JSON 并静默剥离，普通正文仍流式发送；`data.redacted_tool_errors` 记录清理数量。事件共同持久化、去重和回放。

知识检索成功时，`tool.completed.data.sources` 最多包含20个去重来源：`citation_id`、`url`、`document_title`，以及可选的 `original_filename`、`document_version`、`ordinal`。它们从完整工具返回提取，不依赖2,000字符的调试 `summary`，不复制 Chunk 正文。Chat 映射为官方 `source` parts。点击来源或正文内的知识链接，通过当前登录态访问 `GET /api/v1/knowledge-bases/{kb_id}/sources/{job_id}/{ordinal}`；返回完整授权片段和文件/版本/位置，`Cache-Control: no-store`。撤权、删除或旧索引失效返回404，登录失效返回401，每次重新打开都重新校验。

内置 `web_search` / `web_fetch` 成功时同样提供独立于摘要的 `data.sources`，网页来源为 `source_type="url"`、`citation_id`、公开 `url`、`title` 及可选站点名称/图标/发布时间。落库边界再次校验、去重和限量，失败与取消没有网页来源；原有知识库来源合同不变。成功结果还可提供 `data.web_previews` 纯文本正文/摘要快照，字段为 `url/title/content/kind/truncated`，必须匹配该事件来源，供 Chat 资料面板直接阅读，不额外执行联网调用。完整限制见 [资料面板](workspace-panel.md)，工具参数、配置和来源字段见 [网络搜索工具](web-tools.md)。

## 内置交互工具补充（2026-11-12）

`ask_user_question` 通过持久化 LangGraph interrupt 进入活动状态 `waiting_input`，新增 `question.required`、`question.completed`、`question.cancelled` 和 `run.waiting_input` 事件。问题事件包含 `question_id`、`run_id`、`tool_call_id`，required 携带完整问题，completed 携带答案。`transcript-events` 包含 `question.*`，与工具事件共同恢复表单和已处理状态。回答使用当前用户 Cookie、同源校验及 `Idempotency-Key` 调用 `POST /api/v1/questions/{uuid}/answer`，body 为 `{answers: Record<string,string>, cancelled?: boolean}`；返回 `question_id/run_id/status`。取消提问后原 Run 继续，停止整个 Run 仍走 `/runs/{id}/cancel`。

`write_todos` 的成功 `tool.completed.data.result.todos` 保存完整受校验列表（最多 30 项），不受通用调试摘要截断影响。状态为 `pending/in_progress/completed`，最多一项进行中；新 Run 从当前用户同一会话最新持久化 Checkpoint 读取清单。两者由 Agent 配置加载，执行时检查 Agent 授权、工具启停、版本和配额。详细输入、幂等、过期及重启语义见 [交互工具](interaction-tools.md)。

取消停止后续调度，保留部分文本和已写入的工具结果；API 将取消意图写入数据库，Run Worker 通过状态检查和任务取消停止当前执行。不保证远端模型即时停止计费，不撤销已发生的外部效果。
Run Worker 启动时只将上一次 Worker 遗留的 `running/cancelling` Run 标记为 `interrupted`，保留新的 `queued` Run 等待消费；等待提问回答的 Run 保持等待状态，回答后重新进入队列。当前队列使用 PostgreSQL 表、行锁、原子领取和租约，不引入额外消息中间件。多 Worker、自动重试和生产故障恢复策略仍需后续设计。

错误包括 503 model_not_configured/chat_not_ready，404 session_not_found/run_not_found，409 session_busy/idempotency_conflict/retry_not_allowed，以及积分不足时的 429 `quota_exceeded`。
运行内部失败以 error_code 保存：agent_timeout、agent_step_limit、model_unavailable、runtime_error、empty_response、service_restarted。

Phase 2 增加公开只读目录 `GET /agents`，Phase 3.2 起只返回当前账号拥有 `agent.use` 和 Agent 精确授权，且绑定资源仍启用的已发布 Agent。`POST /sessions` 必须传 `agent_id`，既有 Session 不切换 Agent；新建 Run 使用该 Agent 当时的发布版本，运行快照包含 Agent、模型、Skill 和工具版本引用。下一次 Run 重新解析生效版本。幂等请求重放直接返回原 Run，资源后续禁用或变更不影响查重结果，但新的运行边界和每次工具调用前会重新校验授权。

资源禁用或版本漂移可在提交时返回 409，也可在运行边界记录失败，如 `agent_unavailable`、`resource_forbidden`、`model_disabled`、`skill_disabled`、`tool_disabled`、`tool_version_unavailable`、`mcp_server_disabled`。前端显示受控错误并保留已有消息和事件。模型来自所选 Agent 发布版本，并固定在当前 Run 的快照中。

Agent 草稿保留 `model_id` 作为默认推理模型，`additional_model_ids` 列出其他可选推理模型。发布会固定所有绑定的配置版本。公开 `GET /agents` 的 `models` 只包含该发布版本里已启用的模型，默认模型排在首位，供 Chat 显示。`POST /sessions/{session_id}/runs` 可传 `model_id`，省略时采用第一个可用模型。显式请求未绑定或已禁用的模型分别返回 409 `agent_model_unbound` 或 `model_disabled`。幂等重发包含原模型选择，提问恢复继续使用原 Run 快照。

Chat 在同一会话内切换模型，从下一轮起生效。每个新 Run 最多读取同一会话最近 12 轮成功问答，沿用 24000 字符上限。工具调用和模型推理的中间状态保存在各自 Run，等待提问的 Run 用原模型恢复。

会话列表返回 status 字段，值为 regular 或 archived。删除会话前服务端拒绝仍有活动 Run 的请求；删除完成的会话会一并清理其 Run 事件和 Runtime Checkpoint。Phase 3 审计与用量记录独立留存。

## 工具执行与提问恢复

2026-11-13 起，工具直接执行 Agent 发布版本中的绑定。工具只读/写入分类、写入许可、用户调用确认和 `confirmation.*` 业务协议已移除。数据库移除确认表和 `waiting_confirmation` 状态，旧确认接口返回 404。

运行检查当前成员的 Agent 使用授权及绑定有效性。新建 Session 和 Run 均要求显式 Agent，旧无 Agent 会话创建 Run 返回 `agent_required`。迁移将旧待确认运行结束为 `interrupted`、`error_code=tool_gate_removed`，并释放预留额度。

工具执行事件按 `tool.started → tool.completed/tool.failed/tool.cancelled` 保存。`ask_user_question` 使用独立 `question.*` 事件和 `waiting_input` 状态，回答后重新排队，Worker 使用同一 Runtime Thread 恢复。Schema 发现后的管理员版本确认通过 MCP 配置接口进行。

## Phase 3.7 配额与超时

`GET /api/v1/usage/me` 返回当前账号积分状态；后台使用 `GET /api/v1/admin/quotas` 与 `PUT /api/v1/admin/quotas/{scope}/{scope_id}` 管理租户/用户/Agent 策略，字段、默认值及统计口径见 [治理设计](phase-3-governance-design.md)。

创建 Run 与每步模型/工具调度检查额度，内部 `model.usage` 即时结算。超限 HTTP 返回 429 `quota_exceeded`，`error.quota_scope` 为作用域，`error.quota_metric` 为 `runs_per_day|model_calls_per_day|tokens_per_day|credits_per_day|concurrent_runs|credits`。运行中超限发 `quota.exceeded` 并结束 Run；事件包含 `error_code/quota_scope/quota_metric`。新 Run 限流返回 429 `rate_limited`、`error.retry_after_seconds` 与 `Retry-After`，Redis 不可用返回 503 `rate_limit_unavailable`。

工具超时只发一次 `tool.failed`，`data.error_code=tool_timeout`；写入结果可能未知。Run 的 `execution_ms` 累加实际执行耗时，等待提问回答不计入总执行超时。取消时已发送输入和已收到推理/输出采用真实或估算计量，删除聊天不返还已消费额度。

## Phase 5 官方 present

成功的内置 `present` 在 `tool.completed.data` 中新增可选结构化 `result: {ui_component: "assistant-ui:generative-ui", node: {...}}`，用于完整、受限、已校验和脱敏的组件树。`args` 与 `summary` 仍是受限调试摘要，不用于图表渲染；失败、取消和未授权结果没有可渲染 result。SSE 与历史回放共用同一事件，其他工具不变。参数、授权、版本与 Gemini 接入见 [present 契约](generative-ui-present.md)。
