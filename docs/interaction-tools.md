# 内置提问与任务清单

工具随后端代码发布，并进入现有工具注册表。标识分别为 `builtin:ask_user_question` 和 `builtin:write_todos`，模型工具名分别为 `ask_user_question` 和 `write_todos`。

`ask_user_question` 发布 `code:user_input:1` 合同，effect 为 `user_input`。`write_todos` 发布 `code:session_state:1` 合同，effect 为 `session_state`。两者的 `read_only` 均为 false。工具的输入和输出 JSON Schema 可从管理 API 的工具版本查询。

服务启动登记工具时保留现有启停、名称和角色授权。默认 Agent 仅发现当前身份已经获得 `tool.use` 能力和对应工具资源授权的工具。已发布 Agent 还须绑定对应版本。运行和恢复均重新检查账号、资源授权、工具紧急开关、配额，沿用现有审计和用量边界。交互效果独立于 `external_write`，业务写工具继续执行原有 confirmation 流程。

## 提问

输入示例

```json
{
  "questions": [
    {
      "id": "format",
      "header": "输出格式",
      "question": "需要哪种格式？",
      "options": [
        { "label": "表格", "description": "便于比较" },
        { "label": "文字", "description": "便于阅读" }
      ]
    }
  ]
}
```

每次包含 1–3 题，每题有 2–5 个选项。仅发布单选 schema，前端可同时提供自由文本输入。

| 字段               | 限制                                                        |
| ------------------ | ----------------------------------------------------------- |
| id                 | 1–64 字符，ASCII 字母、数字、下划线、短横线，同次提问内唯一 |
| header             | 去除首尾空白后 1–80 字符                                    |
| question           | 去除首尾空白后 1–1000 字符                                  |
| option.label       | 去除首尾空白后 1–100 字符，同题内唯一                       |
| option.description | 去除首尾空白后 1–300 字符                                   |
| 回答               | 严格字符串，去除首尾空白后 1–2000 字符                      |

服务端拒绝重复问题 ID、重复选项标签、空白字段和多余参数。提交答案时必须完整覆盖本次问题 ID。选项答案使用 `option.label`，其他非空字符串按自由回答处理。列表、数字、布尔值、未知或缺失问题 ID 返回 422。

提问必须单独占用一次模型工具轮次。模型同一轮返回提问及其他工具，或者返回多个提问调用时，整个工具批次会收到错误结果，可由模型重新组织调用。

服务端为每个 `(run_id, tool_call_id)` 保存唯一提问记录。在原 Checkpoint Thread 内执行 LangGraph interrupt，Run 状态变为 `waiting_input`，事件和状态在同一数据库事务内持久化。等待期间保留单活动 Run 与并发配额占用，暂停模型和工具执行。SSE 仍使用现有 `run_event` 包装和事件游标。

`question.required` 的 data

```json
{
  "question_id": "<uuid>",
  "run_id": "<run uuid>",
  "tool_call_id": "<model tool call id>",
  "questions": []
}
```

`questions` 为完整的、已校验问题列表，结构与工具输入一致。

回答接口为 `POST /api/v1/questions/{uuid}/answer`，使用当前登录 Cookie，并要求 `Idempotency-Key` 请求头。键长 8–128 字符，允许 ASCII 字母、数字、下划线和短横线。

```json
{ "answers": { "format": "表格" }, "cancelled": false }
```

```json
{ "question_id": "<uuid>", "run_id": "<run uuid>", "status": "answered" }
```

取消本次提问时提交 `{"answers":{},"cancelled":true}`，回执 status 为 `cancelled`。服务端以含 `status="cancelled"`、空 answers 的工具结果恢复原模型，用户可以继续沟通。Run 的停止按钮另行调用现有取消接口，终止整个 Run。

`question.completed` 的 data

```json
{
  "question_id": "<uuid>",
  "run_id": "<run uuid>",
  "tool_call_id": "<model tool call id>",
  "answers": { "format": "表格" }
}
```

`question.cancelled` 至少包含 `question_id`、`run_id` 和 `tool_call_id`。Run 停止、重启、超时导致的取消还带 `reason`，值为 `cancelled` 或 `expired`。客户端同时可以通过 question_id 关联原 required 事件。

提问的有效期暂定为 600 秒。过期生成 `question.cancelled`，Run 以 `failed/question_expired` 结束。等待时间独立于模型执行时限。重启沿用既有安全策略，未结束 Run 标为 `interrupted/service_restarted`。两个路径均结束等待，由用户显式发起后续运行。

提问回答、Run 取消和过期处理统一先锁 Run，再处理提问记录。答案的幂等指纹基于校验并去除首尾空白后的内容。同一提问、同一键、相同答案返回原回执，同键不同答案返回 `idempotency_conflict`，已处理提问的新键返回 409。其他所有者或租户访问返回 404。恢复须先等待原中断任务提交 Checkpoint，再原子领取 Run，数据库决定是恢复授权依据，graph resume 值只用于消费中断槽。

### Chat 底部提问模式

Chat 根据当前 Run 的规范化 `artifact.question` 选择未处理提问，在官方 `ThreadPrimitive.ViewportFooter` 内替换整个输入区。`ComposerPanel` 是 EAP 在本地 Thread 模板增加的完整输入区插槽；官方原有的 `ComposerExtra` 继续用于正常输入框里的 Agent 选择。没有新增后端接口、SSE 字段或模型调用。

底部固定一张 `QuestionFlow`：顶部「问题 x / n」和左右浏览，当前题显示单选及自定义回答，选中不自动跳题；「下一题」只在当前题有效时可用，最后一题必须全部回答后才能「提交回答」。顶部箭头允许先浏览，不能绕过完整答案校验。自定义回答支持多行和最多 2000 字，Enter 换行。长问题在卡片正文内滚动，导航、取消和提交保持可见。颜色使用现有黑白灰主题 Token。

实现参考官方 [Question flow](https://www.assistant-ui.com/elements/question-flow)、[Option list](https://www.assistant-ui.com/elements/option-list)，针对官方单选立即确认的行为作本地适配，采用受控 Radix RadioGroup、现有官方 Button/Textarea/TooltipIconButton。未把单选伪装成多选。当前题、选项和自定义文本由底部组件保管，不受消息折叠、事件回放或消息渲染卸载影响。前后切题只更新本地草稿，全部答案一次通过现有回答端点提交；失败保留草稿，重试沿用原幂等键，提交中禁止重复操作。

HTTP 回执或服务端完成事件确认回答后恢复正常 Composer，聊天流仅显示简洁等待状态或默认收起的只读回答记录。HTTP 回执先于 SSE/历史补取时也不重新打开同一问题。恢复后的 Run 若仍执行，沿用正常 Composer 的运行/停止规则，不启动第二个 Run。「取消提问」恢复模型且不提供答案；顶部停止按钮终止整个 Run。过期、停止、换会话或登录失效结束当前卡片，迟到回执不会覆盖新会话。

未提交草稿仅存当前会话页面内存；刷新或离开会话后不保留草稿，也不自动代答。重新打开从服务端恢复尚未结束的提问，已提交回答从历史事件恢复。`waiting_input` 已到但问题内容尚在恢复时显示恢复占位、重试与停止入口，不短暂开放普通输入区。

## 任务清单

固定输入和完整工具结果使用相同结构

```json
{
  "todos": [
    { "content": "整理数据", "status": "completed" },
    { "content": "汇总结果", "status": "in_progress" },
    { "content": "检查引用", "status": "pending" }
  ]
}
```

每次全量替换当前清单，最多 30 项，每项 content 去除首尾空白后为 1–300 字符，最多一个 `in_progress`。空数组清除清单。状态仅允许 `pending`、`in_progress`、`completed`。

同一模型回合最多调用一次 `write_todos`。同一 Run 在后续模型回合实际进度变化后可以再次更新清单。

实现复用已安装 LangChain `TodoListMiddleware`、`PlanningState` 和 `Todo`。受控适配器保留上游规划提示注入和同轮并行覆盖拦截，由工具注册表提供唯一实现。适配器补充有界 schema、完整 JSON ToolMessage、会话 Checkpoint 继承和严格的单进行中任务约束。上游默认工具直接注入、返回自然语言结果，并允许多个进行中任务，因此在平台边界替换其默认工具实现。

工具通过 `Command` 更新 Checkpoint 的 todos 通道。新 Run 从同一所有者会话最近的有效 Checkpoint 读取 todos，并纳入模型上下文。每个 Run 继续使用独立 Thread，恢复同一 Run 时沿用原 Thread。历史会话尚无 todo 状态时使用空列表。

`tool.started`、`tool.completed` 和既有失败/取消事件提供回放。`tool.completed.data.result` 保存完整 `{todos:[...]}`，对每项文字单独脱敏，保留全部 30 项。普通 summary 仍受原摘要长度限制。状态来自实际工具调用，不生成定时进度或推测完成事件。

## 网页预览衔接

成功的 web 工具在 Runtime 中从已有工具结果调用 `web_previews(name, summary)`，非空时附加 `web_previews`。RunStore 对该字段调用 `validated_web_previews(raw)` 再校验，并要求预览 URL 属于同事件已校验 sources。失败或其他工具的预览字段会被剔除。提取和回放沿用主线程实现的正文限制与脱敏。

## 验证

在仓库根目录用 PowerShell 进入 API 项目执行后端门禁

```powershell
Set-Location C:/Dylan/AI/EAP/apps/api
& .venv/Scripts/python.exe -m pytest
& .venv/Scripts/ruff.exe check .
& .venv/Scripts/ruff.exe format --check .
& .venv/Scripts/python.exe -m pyright
```

隔离 PostgreSQL/Redis 验收使用一次性 Compose API 容器，挂载当前源文件与迁移，以离线 MockTransport 模型运行真实 HTTP、RunManager 和 Deep Agents 图。脚本生成独立数据库和独立租户，完成后删除测试数据库。

```powershell
Set-Location C:/Dylan/AI/EAP
docker compose run --rm --no-deps -T `
  -e PYTHONPATH=/checks-src `
  -v 'C:/Dylan/AI/EAP/apps/api/src:/checks-src:ro' `
  -v 'C:/Dylan/AI/EAP/apps/api/migrations:/app/migrations:ro' `
  -v 'C:/Dylan/AI/EAP/scripts:/checks:ro' `
  api /app/.venv/bin/python /checks/verify-interaction-tools.py
```

验收覆盖并发重复回答、所有者/租户隔离、非法答案、单活动 Run、配额、取消/回答竞态、超时、重启、紧急禁用、权限撤销、默认与已发布 Agent 绑定、完整 30 项回放、跨 Run 更新和清空，以及迁移升级/降级/再升级。模型行为使用离线模拟响应，产品交互和真实模型提问质量由主线程继续验收。
