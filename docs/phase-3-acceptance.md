# Phase 3 治理后端验收与 Gemini 交接

> 本文为历史验收记录。当前实现见 [治理能力退役说明](phase-3-governance-design.md)。已退役专项脚本请在对应历史提交中运行。

2026-11-08。负责人授权连续补齐 3.5–3.8，Gemini 已评审设计。3.1–3.4 的历史证据保留在各任务验收文档。当前完成治理后端及安全合同；新增确认、审计和配额页面由 Gemini 统一接入，页面完成后再由负责人进行阶段产品验收。

## 交付及提交

| 任务 | 提交                | 交付                                                   |
| ---- | ------------------- | ------------------------------------------------------ |
| 3.4  | `36ab39b`           | 四类 Token、版本化价格、积分账户及流水                 |
| 3.5  | `ac0ab21`           | 独立追加审计、递归脱敏、Trace 和管理查询               |
| 3.6  | `5d5bdda`           | 原生 interrupt/Checkpoint、同 Run 恢复、一次性执行凭证 |
| 3.7  | `a7a27bd`           | 多作用域配额、Token 预留与结算、Redis 窗口、工具超时   |
| 3.8  | 按下方 Git 命令查询 | 综合 HTTP/数据库安全验收及边界修复                     |

写工具默认关闭，只有管理员明确开放且远端支持幂等执行才可绑定。确认由当前用户发起，不等同于业务主管审批。服务端保存原参数摘要，浏览器不能提交替换参数或执行凭证。已调度写入结果未知时保留事实并阻止 Run 盲重试。

审计独立于聊天记录，数据库触发器拒绝修改、删除和清空；用户删除聊天保留审计和用量。Token/次数使用持久化计数与预留控制本地调度，积分采用轻量启动预留和逐步结算。确认等待不计入累计执行超时。

## 验证方式与结果

```powershell
. ./scripts/activate-tools.ps1
pwsh -NoProfile -File scripts/ci-check.ps1 -IncludeE2E -IncludeDocker

docker compose run --rm --no-deps `
  -v 'C:/Dylan/AI/EAP/scripts:/checks:ro' `
  -v 'C:/Dylan/AI/EAP/apps/api/src:/source:ro' `
  -v 'C:/Dylan/AI/EAP/apps/api/migrations:/app/migrations:ro' `
  -e PYTHONPATH=/source api /app/.venv/bin/python /checks/verify-governance.py

# 同样的挂载参数下分别运行：
# /checks/verify-governance-api.py
# /checks/verify-migrations.py
git log -1 --format="%h %s" -- docs/phase-3-acceptance.md
```

完整本地质量入口通过：前端 5 项、后端 147 项，Ruff、Pyright、格式和类型检查通过；两个前端生产构建通过。Playwright 18 项通过（15 项桌面业务/交互、3 项基本窄屏检查），按既定范围跳过 12 项完整移动业务用例。真实 DeepSeek 工单查询、追问和停止沿用既有浏览器用例；未修改 `apps/chat`、`apps/admin` 或 `tests/e2e`。构建保留既有包体提示，不将其视为专项性能验收。

七个 Compose 服务、HTTP、PostgreSQL 和 Redis PONG 检查通过。专项脚本只在自动创建并删除的临时数据库中写入模拟业务数据；使用真实 PostgreSQL、Redis 和 MCP 协议，模型流采用确定性 HTTP stub。此类证据不能替代真实企业写操作或供应商账单验收。

| 范围       | 专项验收                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 审计/Trace | UPDATE、DELETE、TRUNCATE 拒绝；凭据脱敏和自由业务文本摘要；删除聊天后仍可按 Run/Trace 查询；空分页保留总数                            |
| 身份与权限 | 未登录拒绝；跨用户 Session/Run/SSE/确认访问拒绝；跨租户记录、账户、配额与汇总隔离；等待中撤权后零写入                                 |
| 确认与恢复 | 同一 Run 原生暂停/恢复；等待中另开 Run、删除和归档拒绝；两个并发相同决定只产生一次写入；冲突键/变更决定拒绝                           |
| 执行安全   | 未确认直接写入拒绝；一次性凭证不能复用或用于不同参数/工具；跨源决定、替换参数、缺幂等键拒绝                                           |
| 取消/过期  | 拒绝、等待中取消、已确认但未核销时取消、过期和启动恢复不新增写入；工具终态持久化去重，未完成工具在 Run 终止时关闭                     |
| 流式/回放  | Last-Event-ID 只补取同 Run 且递增的事件；恢复不重复工具开始或模型计量；SSE 下一批输出前重新验证权限                                   |
| 配额/计量  | 并发争抢剩余 Run 配额只放行一个；用户/Agent/租户策略分别拦截；Redis 原子窗口和异常拒绝；Token 输出上限收缩；取消与部分 Usage 估算结算 |
| 迁移/留存  | 旧用量回填、删聊天不删除消费记录；存在历史孤立用量时回退/再升级成功；全库升级→回退→再升级                                             |

## 本轮修复的边界

过期扫描与用户决定共用 Run 行锁复核，过时的扫描结果不会直接终止已处理的操作；数据库临时故障后后台扫描继续重试，日志不输出连接信息。已批准但尚未调度的操作在取消时也会作废。工具终态在数据库中去重，终止后的回放不会永久停留在“执行中”。SSE 发送每批新数据前检查当前身份和资源授权，撤权后关闭连接，后续查询返回明确的认证/权限错误。

管理员配额计数中的积分、用户积分和价格/成本均保留定点精度。缓存与完整推理计入用量；已公开的过程摘要不影响底层推理 Token 计费。

## Gemini 接入清单

精确字段和默认值见 [治理接口设计](phase-3-governance-design.md) 与 [Run 契约](run-api.md)。

1. Chat：`waiting_confirmation` 属于活动 Run。接入官方 ToolFallbackApproval/ToolCallMessagePart.approval，使用服务端 `confirmation_id` 提交 `{approved,note}` 和稳定幂等键；不自行重开 Run、不提交工具参数。消费全部 `confirmation.*`、`run.waiting_confirmation` 和 `run.resumed`。取消/过期也可能发生在用户已确认但尚未执行之后，按后续 resolution 更新卡片。
2. Chat：使用 `/api/v1/usage/me` 在账号区显示精简积分状态，处理 `quota_exceeded/rate_limited`；错误体含 `trace_id/request_id` 以及适用的配额字段，避免只显示通用网络错误。
3. 后台：用 Ant Design 官方组件接入审计分页/过滤/详情、配额策略及用量/价格/账户界面；写工具须显式设置 `write_enabled=true`，不能把普通启用开关当作写入许可。
4. 验收：增加确认/拒绝/取消/过期/刷新、积分不足、审计查询和配额配置的浏览器检查。后端提交包含可复现脚本，页面测试和页面提交由 Gemini 维护。

## 保留的产品与外部边界

真实企业写工具、文档评测集和业务验收仍需负责人提供；本轮写入仅针对 Mock MES。V1 不包含多级组织审批、支付或复杂套餐，也未实现按数据类型自动保留期清理，具体保留天数尚未确认。数据库超级用户仍可移除触发器，当前审计不等同于外部不可篡改存证。供应商未公开 tokenizer、隐藏开销或未遵守输出上限时，本地 Token 预算不能保证与最终账单绝对一致，记录真实消耗后拒绝后续调度。

Phase 6 仍未开始；没有推送、合并 main、创建发布 Tag 或生产部署。
