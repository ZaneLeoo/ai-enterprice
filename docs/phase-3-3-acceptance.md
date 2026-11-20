# Phase 3.3 MCP 调度与数据访问隔离验收

> 本文为历史验收记录。当前实现见 [治理能力退役说明](phase-3-governance-design.md)。已退役专项脚本请在对应历史提交中运行。

更新：2026-11-07。对应原 PRD 3.3：对 MCP Tool 调用前执行权限、租户、业务行级策略复核；工具列表与组件目录按当前身份过滤。

## 交付

- 远端 MCP Schema 中的 `tenant_id`、`user_id` 字段统一由服务端注入，模型参数不能覆盖当前身份。
- MCP 发现完成后、实际 `call_tool` 前重新检查当前 Tool 授权、Tool 版本、MCP Server 状态和 Scope Policy。
- Mock MES 复核当前租户、用户字段和工单标识；跨租户和非法业务选择器在 MCP 调用前拒绝。
- 新增 `GET /api/v1/tools` 和 `GET /api/v1/skills`，只返回当前身份有权限、绑定依赖完整且资源仍启用的条目；`GET /api/v1/agents` 继续按完整绑定交集过滤。
- Generative UI 组件目录尚未实现，属于 Phase 5；本阶段不伪造组件资源。

## 验证

```powershell
pnpm check
docker compose up -d --build api
pwsh -NoProfile -File scripts/verify-compose.ps1
Get-Content -Raw scripts/verify-permissions.py | docker compose exec -T api /app/.venv/bin/python -
```

后端单元测试覆盖远端 Scope 字段服务端注入、跨租户拒绝、非法工单标识和 Schema/远端变化拒绝；真实 API 合同脚本覆盖身份过滤后的 Agent、Skill、Tool 目录访问。工具调用前的运行时授权仍由 3.2 的当前 Principal 解析链路复用。

## 边界

当前 Mock MES 按租户提供演示数据，用户级业务行权限由 Scope Policy 入口承接；真实 MES/WMS 的工厂、组织和行级规则需要接入具体业务系统，不能由通用 MCP 层臆造。组件目录和业务 UI 资源在 Phase 5 接入。
