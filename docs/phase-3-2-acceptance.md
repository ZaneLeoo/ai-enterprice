# Phase 3.2 服务端资源授权验收

> 本文为历史验收记录。当前实现见 [治理能力退役说明](phase-3-governance-design.md)。已退役专项脚本请在对应历史提交中运行。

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

本地预览用户可以执行：

```powershell
pwsh -NoProfile -File scripts/init-user.ps1 -Username local-user
```

脚本要求 API 容器已启动，会创建或重置本地用户，并把当前已发布/启用的 Agent、Skill、Tool 授权给该用户，同时赋予 `chat.use`、`agent.use`、`skill.use`、`tool.use`。这是本地开发便利脚本，生产环境应通过管理员身份管理接口分配最小权限。

## Chat 认证契约

- 页面启动调用 `GET /api/v1/auth/session`；`authenticated=false` 表示显示登录页，不能继续请求 Agent 或 Session 目录。
- 登录调用 `POST /api/v1/auth/login`，JSON 为 `{ "username": "...", "password": "..." }`。服务端设置 HttpOnly `eap_user_session` Cookie，前端不保存令牌；同源请求使用浏览器默认 Cookie 行为即可。
- 退出调用 `POST /api/v1/auth/logout`，成功状态为 204；401 时前端清理当前用户状态并返回登录页。
- 登录成功后可调用 `GET /api/v1/agents`、`GET/POST /api/v1/sessions`。当前会话用户信息来自 `/auth/session` 的 `username`、`display_name`、`user_id` 和 `tenant_id`。

工具完成、失败和取消事件的 `data` 现在包含 `duration_ms`，单位为毫秒；前端可直接交给官方 Tool Fallback / Run Activity 展示单次工具耗时。该字段来自服务端实际工具边界计时，不代表模型总耗时。

## 边界

Chat 前端登录页和登录后的界面状态由前端后续接入；本任务交付的是可供前端使用的服务端认证和授权接口。默认 Agent 提示词增加了简洁中文分析提示，但供应商 reasoning 的语言仍由模型决定，不能作为协议保证。MCP 的租户与业务行级策略复核进入 3.3，知识库资源进入 Phase 4。
