# Phase 5.1 受控 Generative UI Registry

2026-11-07。Phase 4 工程交付后开始 Phase 5 主线。Chat 的 assistant-ui 接入由 Gemini 维护，本任务先完成后端和管理后台的组件登记与 Agent 绑定，不上传或执行任意前端代码。

新增迁移 `0015_ui_component_registry`，保存组件身份、来源、说明、启停状态、不可变版本和受控 manifest。manifest 只有 renderer key、数据 Schema、交互标志和来源包名，不接受代码正文；组件实现与渲染器必须随版本发布。

首批登记：`assistant-ui:spec-sheet`、`assistant-ui:data-table`、`assistant-ui:timeline`、`assistant-ui:job-progress` 和 `eap:work-order-card`。

后台新增 `Generative UI` 页，使用 Ant Design 官方 Table、Tag、Switch、Button、Modal 组件管理显示名称、说明和启停状态。组件不能从后台新建或上传；只有代码内置并已产生版本的组件允许启用。

Agent 草稿增加 `ui_components: VersionRef[]`。发布时校验组件版本仍启用；运行目录和运行边界同时要求用户具备 `ui_component.use` 以及对应组件精确授权。`init-user.ps1` 使用的本地角色自动获得当前启用组件授权。

验证：

```powershell
Get-Content -Raw scripts/verify-migrations.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python -
pnpm --filter admin typecheck
pnpm --filter admin build
pnpm check
```

本任务建立 Registry 和安全授权边界，尚未把 MCP 工具返回自动渲染为工单卡片。下一步是 5.2：将 `work_order_card` 的固定 Schema、官方 assistant-ui `makeAssistantToolUI`/数据渲染入口和安全文本回退接入 Chat，并补充真实工单示例回归。
