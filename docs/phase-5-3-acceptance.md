# Phase 5.3 Generative UI 目录与版本历史验收记录

2026-11-08。完成首批代表性 Generative UI 组件目录和后台版本历史查看，沿用代码发布与受控 manifest 边界，未开放任意代码上传或执行。

## 交付

- 后台 `Generative UI` 页面展示首批 `Spec Sheet`、`Data Table`、`Timeline`、`Job Progress` 和 EAP `工单卡片`。
- 每个组件可查看不可变版本历史、renderer key、来源包、交互标志、指纹和完整 manifest/Schema；后台仍只修改显示名称、说明和启停状态。
- 控制后台浏览器验收覆盖代表性组件目录、工单组件版本历史、组件启停、Agent 组件绑定和发布契约。

## 验证

```powershell
. ./scripts/activate-tools.ps1
pnpm check
pwsh -NoProfile -File scripts/verify-control-browser.ps1 -Spec ui-components.spec.ts
```

## 边界

本任务完成 Registry 的可追溯管理和代表性目录验收。Data Table、Timeline、Job Progress 当前完成代码发布和 manifest 管理，尚未绑定具体业务工具；后续若需要业务展示，再按固定 Schema 增加对应 renderer 和真实数据来源验证。
