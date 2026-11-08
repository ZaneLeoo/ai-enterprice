# Phase 3.5–3.8 治理闭环与联调设计

2026-11-08。负责人授权连续完成本阶段，Gemini 已评审。基线为治理分支 3.4 `36ab39b`；后端全部提交后由 Gemini 统一接入 Chat 与后台。本文说明目标契约；实现及验收状态以进度文档为准。

## 3.5 审计与 Trace

独立 `audit_records` 追加表无聊天外键，数据库触发器拒绝 UPDATE、DELETE 和 TRUNCATE。服务器/数据库管理员仍有更高权限，这不是抵抗数据库超级用户篡改的外部存证系统。Run 保存稳定 `trace_id`；HTTP 请求使用服务器生成的 `X-Request-ID`，错误体含 `error.trace_id`、`error.request_id`，Run 查询返回自己的 Trace。

运行、工具、用量、确认和权限拒绝写入审计，后台配置变更记录操作路径与状态。工具事件和确认卡片的凭据字段递归脱敏；审计只保留受控结构摘要，业务自由文本仅保留长度，不保存完整 prompt、原始 reasoning 或供应商请求。

`GET /api/v1/admin/audit`：部署租户隔离，支持 `since/until/user_id/run_id/trace_id/agent_id/tool_name/action/status/offset/limit`，返回 `{items,total,offset,limit}`；`GET /api/v1/admin/audit/{id}` 获取详情。页面由 Gemini 用 Ant Design 官方组件接入。

## 3.6 确认与恢复

`waiting_confirmation` 纳入 Run CHECK、单会话唯一活动索引、归档/删除保护及取消条件。写工具须管理员明确开放，并提供幂等执行契约；默认禁用。Mock MES 增加写备注工具作为模拟业务验证。用户确认不替代外部组织审批。

采用 Deep Agents/LangGraph 原生 interrupt + PostgreSQL Checkpoint。待确认操作绑定租户、用户、Run、tool_call_id、工具版本和原始参数 SHA-256；浏览器只能提交 approved/note，不能替换参数。确认后从同一 runtime thread 和 run_id 恢复。确认租约默认 10 分钟，超时、拒绝和取消均不执行写操作。服务重启时未安全恢复的运行按既有策略标记 interrupted 并作废待确认项；不自动重放未知写结果。

用户已批准但尚未核销调度的操作，也可因 Run 取消/终止产生后续 `confirmation.cancelled`（或整轮过期时 `confirmation.expired`）；前端以最新 resolution 为准。工具终态在持久化边界按 Run + tool_call_id 去重，运行终止会为尚未结束的工具补 `tool.cancelled`，不代表撤回远端已发生的修改。SSE 下一批输出前再次检查登录与资源权限，撤权后关闭连接，客户端后续状态查询会得到 401/404 等受控错误。

事件顺序：`tool.started → confirmation.required → run.waiting_confirmation`；通过后 `confirmation.completed → run.resumed → tool.completed → message.* → run.finished`。`transcript-events` 包含全部 `confirmation.*`，保持 seq 单调递增。所有事件带相同 tool_call_id；恢复不得重复发送 tool.started。

`confirmation.required.data` 为 `{confirmation_id,tool_call_id,name,display_name,category:"tool",prompt,args,expires_at}`；args 已脱敏。终态 completed/rejected 带 approved、可选 note；expired/cancelled 带 resolution。映射 assistant-ui 原生 ToolCallMessagePart.approval 与 ToolFallbackApproval。

`POST /api/v1/confirmations/{id}/decision`：当前用户 HttpOnly Cookie，同源检查，必填 Idempotency-Key，body `{approved:boolean,note:string|null}`。相同请求幂等返回旧决定；冲突或重复消费返回明确错误。一次性 capability 只在服务端流转并在最终 MCP 调用边界原子核销，不进入浏览器、模型或审计。执行幂等键由服务端固定。

## 3.7 配额与限流

积分沿用 3.4 的轻量启动额度和每步结算；Token/次数硬限额独立执行。租户、用户、Agent 策略取交集。Run 创建、模型及工具调度边界重新核查，数据库锁和持久化预留处理并发竞争。Token 预留按输入预算和输出上限计算，实际用量/取消估算及时结算；供应商未公开 tokenizer 时不能承诺与供应商最终账单完全相同。

Redis 提供原子窗口请求限流，异常时拒绝受保护调度，避免失效时无限放行。工具超时明确 `tool_timeout`，已经发往远端的写调用可能结果未知，不能盲目重试。单 Run 仍保留模型次数、图步数、总执行超时上限；等待确认不持续占用模型执行超时。

`GET /api/v1/usage/me` 只返回当前用户的高精度余额、可用额、周期、额度、`ok|low|exhausted` 和格式化值。治理错误 `quota_exceeded` 可附 `quota_scope/quota_metric`；`rate_limited` 附 `retry_after_seconds` 和 Retry-After；其他包括 `tool_timeout`、`confirmation_expired`、`confirmation_already_resolved`。

已实现的配额管理：`GET /api/v1/admin/quotas` 返回 `{defaults,items,counters}`；`PUT /api/v1/admin/quotas/{scope}/{scope_id}` 完整设置策略，scope 为 `tenant|user|agent`，默认 Agent 使用 `_default`。用户必须属于部署租户，Agent 必须存在。策略字段为 `runs_per_day`、`model_calls_per_day`、`tokens_per_day`、可空 `credits_per_day`、`concurrent_runs`、`requests_per_minute` 和 `tool_timeout_seconds`。未配置使用默认值，三层策略各自限制对应范围的合计。每日统计使用数据库 UTC 日期；积分月周期同样使用数据库日期。暂停确认仍占活动并发名额。

工程初值依次为每日 1000 Run、10000 模型调用、10000000 Token、无限制每日积分、10 个活动 Run、每分钟 60 次新 Run 请求、工具 15 秒超时。此为可修改初值，尚未根据企业试点校准。幂等重放不新增 Run、不重计额度；Redis 60 秒窗口只作用于新 Run 请求。Redis 不可用返回 503 `rate_limit_unavailable`。

Token 准入使用完整输入及工具 Schema 的 UTF-8 字节数加消息封装余量作为保守预算，并预留当步输出额度；结算采用供应商真实 Token，缺失部分以字符估算并标记 `is_estimated`。缓存输入和完整推理均计入 Token 总额。该机制控制本地调度与保留量；供应商 tokenizer、隐藏开销或未遵守输出上限可能导致最终实耗超出预算，记录真实消耗并拒绝后续调度，不丢弃账目。积分只轻量预留，已准入的一步可使余额变负，下一步模型/工具和下一次 Run 被拒。已经发出的远端写操作仍须核查结果。

`/usage/me` 返回 `balance/reserved/available_balance/monthly_limit/consumed` 为四位定点字符串，`period_start` 为日期字符串，`display_balance` 为两位显示字符串。`status` 在可用积分不足 0.0100 时为 `exhausted`；低于 `max(1,monthly_limit*10%)` 时为 `low`。删除聊天保留原始用量、积分流水与每日计数。价格目录版本固定在 Run 快照，不因中途配置变化重新定价。

## 3.8 验收与交付

覆盖租户/用户/资源越权、Schema/参数篡改、未确认执行、确认重复与并发、一次性凭证复用、取消/过期、刷新回放、审计脱敏、删聊天保留审计、配额竞争、超时和限流。使用隔离 PostgreSQL、真实 MCP 协议与模拟 MES，区分离线模型、真实供应商与真实企业业务证据。

每个任务独立提交并执行完整 pnpm check，最终补数据库迁移往返、Compose 健康与专项合同验证；不改 Chat 或前端 E2E，不自动推送、合并或部署生产。
