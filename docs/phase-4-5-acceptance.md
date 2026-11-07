# Phase 4.5 Agent 绑定与知识权限

2026-11-07。4.4 提交 `a1b46f0`。在独立 `feat/phase-4-knowledge` worktree 开发，保留原工作区与 Gemini 的并行修改，不修改 `apps/chat`。

Agent 草稿支持绑定知识库，发布时校验当前租户、启用状态及显式知识检索工具绑定，服务端写入租户归属。用户目录与运行时同时要求 `knowledge_base.use`、每个绑定知识库的精确授权及依赖工具授权。知识库内的受限文档再按用户或角色过滤；租户共享文档仍要求知识库授权。

知识 MCP 通过固定内部地址注册，只首次批准已知只读 Schema，后续紧急停用和版本确认规则继续生效。运行凭证由服务端注入，从模型输入 Schema 隐藏，绑定有效期内仍在运行的 Run。来源 URL 每次检查当前身份、知识库、文档 ACL、当前版本及已发布索引，失权或失效统一返回 404。修复 AnyIO ExceptionGroup 包装导致安全业务错误丢失的问题。

后台使用 Ant Design 官方组件提供知识库管理、四种格式上传、解析与索引状态、进度、任务历史、失败重试、知识库角色授权、文档用户/角色授权、管理员检索测试与 Agent 绑定。

验证入口：

```powershell
Get-Content -Raw scripts/verify-knowledge-permissions.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python -
pwsh -NoProfile -File scripts/verify-control-browser.ps1 -Spec knowledge.spec.ts
pnpm check
```

实际 PostgreSQL、Qwen 和独立 MCP 验证用户/角色文档授权、知识库权限与精确授权交集、非法授权事务回退、不同租户相同资源 ID 隔离、Embedding 期间和评分后的撤权、受保护来源、服务端隐藏凭证、运行结束凭证拒绝、角色撤销后目录/Agent/来源立即失效。浏览器验收与完整门禁结果同步记入进度。

管理员检索测试是显式管理视角。业务用户没有绕过 Agent 授权的自由检索入口。真实企业文档和标准答案集仍待提供；工程合同与模拟 MES 样本不能替代业务质量验收。
