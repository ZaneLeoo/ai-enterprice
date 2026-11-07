# Phase 5.2 工单 Generative UI 验收记录

2026-11-07。完成固定 `work_order_card` Schema、运行组件授权传播和 assistant-ui renderer 接入，未建设任意代码上传或动态执行。

## 交付

- 默认部署 Agent 和已发布 Agent 都把本次允许的组件版本写入 Run 快照；工具事件携带 `ui_components`，历史回放沿用事件中的版本边界。
- Chat 使用官方 `makeAssistantToolUI` 注册 `mes_get_work_order` renderer。组件通过固定 Schema 和本次 Run 的 `eap:work-order-card` 版本授权后，使用官方 `SpecSheet` 展示工单状态、进度、数量、产线和来源。
- 错误结果、缺少必填字段、进度越界、未授权组件和旧事件都回退到官方 `ToolFallback`，保留原始结果文本，不执行模型或后台提供的代码。

## 验证

```powershell
. ./scripts/activate-tools.ps1
pnpm check
pnpm --filter chat typecheck
pwsh -NoProfile -File scripts/verify-control-browser.ps1
```

另外，前端 Schema 单测覆盖有效工单、错误结果、缺字段和越界进度；后端流式测试覆盖工具事件中的组件版本列表。真实 Mock MES 工单浏览器链路复用既有 E2E，需在提交后用桌面项目复验。

## 边界

本任务只接入一个只读工单卡片。Data Table、Timeline、Job Progress 等首批官方组件完成了 Registry 登记，尚未把它们映射到具体业务工具；Phase 5.3 的示例扩展和历史版本专项回归等待负责人验收后再开始。
