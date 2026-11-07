# Phase 3.2 服务端资源授权验收

更新：2026-11-07。对应原 PRD 3.2：实现 Agent / Skill / Tool / Knowledge Base 服务端授权校验，遵循默认拒绝和可用资源取交集。

## 交付

- `/api/v1/auth/session`、`/login`、`/logout` 使用数据库持久化的 HttpOnly 用户会话；身份解析不接受客户端提交的 `tenant_id`、`user_id`、角色或权限。
- `/api/v1/admin/identity/users`、`/roles` 和角色分配接口受管理员 Cookie 保护，支持账号启停、密码重置、角色权限及精确资源授权。
- `/api/v1/agents` 按当前 Principal 的 `agent.use`、Agent 授权、绑定 Skill/Tool 授权和资源启用状态过滤。
- Session、Run、SSE、取消和历史读取均检查登录、会话归属和绑定 Agent 授权；运行创建时固定已授权版本，启动、模型调度和工具执行边界重新检查当前授权。
- `knowledge_base.use` 已作为固定权限点和资源类型保留，知识库实体、文档和检索属于 Phase 4，未提前实现。

## 验证命令

```powershell
pnpm check
docker compose up -d --build api
pwsh -NoProfile -File scripts/verify-compose.ps1
Get-Content -Raw scripts/verify-permissions.py | docker compose exec -T api /app/.venv/bin/python -
```

本次结果：Ruff、Pyright、前端检查通过；后端 96 项测试通过；六服务健康；未登录 Agent/Session/管理员身份接口返回 401；真实 PostgreSQL 合同脚本验证登录、角色权限推导、会话所有权和凭据撤销。

## 边界

Chat 前端登录页和登录后的界面状态由前端后续接入；本任务交付的是可供前端使用的服务端认证和授权接口。MCP 的租户与业务行级策略复核进入 3.3，知识库资源进入 Phase 4。
