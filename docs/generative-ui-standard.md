# 企好AI（EAP）自研 Generative UI 业务卡片设计标准与交付规范

日期：2026-11-27｜状态：正式生效｜适用范围：`apps/api`、`apps/chat`、`apps/admin`

本文档确立企好AI（EAP）的 **Business Card Design System**。后续所有自研 `eap:*` 业务卡片的设计、编码、测试与管理后台接入均须严格遵守本规范。

---

## 一、定位分工：官方 `present` vs 自研 `eap:*` 业务卡片

| 载体                                               | 职责定位                                | 边界与纪律                                                                                                                                   |
| -------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **官方 `present`（`assistant-ui:generative-ui`）** | 自由数据可视化与非标展示                | 折线/柱状/面积/饼图、时间线、步骤条、多 Tab 自由看板等；**沿用官方默认实现与默认主题样式，不再反复微调其原子样式**                           |
| **自研 `eap:*` 业务卡片**                          | 高频、跨业务通用、强结构化阅读/交互契约 | **必须跨业务领域通用**（采购、销售、仓储、制造、财务、维保均可复用）；**严禁为单一具体单据写死专用卡片**（如已退役的 `eap:work-order-card`） |

### 两张主力通用业务卡片

1. **`eap:business-action-card`（Action Card · 绑定 `builtin:confirm_action`）**
   - **目标**：安全执行与可审计回执（创建 / 审核 / 弃审 / 变更 / 删除 / 提交）。
   - **四态生命周期**：`待确认（pending）` → `执行中（running）` → `执行成功（succeeded）` / `执行失败（failed）`（外加 `已取消（cancelled）`、`已失效（inactive）`）。
   - **结构**：语义动作图标 + 标题 + 人类可读单号铭牌 + 状态流转胶囊 + 生命周期状态徽标 → 精简表头网格 → 自适应明细表（主子表/一主多子表页签）→ **虚线分隔财务汇总锚点** → 内嵌风险提示 → 交互操作栏或不可变执行回执栏。
2. **`eap:business-data-card`（Data Card · 绑定 `builtin:present_business_data`）**
   - **目标**：对话窗口内 3 秒看懂业务查询列表与核心汇总，并按需展开完整对账表。
   - **结构**：纯业务主标题与查询对象（`entity_badge` + `subtitle`）分离 + 右上角视图切换按钮 → **核心 KPI 汇总前置** → **精简主视图（仅展示 `priority="primary"` 的 3–4 个核心列，零横向滚动；支持副列合并在主列下方作为次行）↔ 一键切换「展开完整 N 列」自适应横向滚动对账表** → 底部统计口径说明（超长自动支持展开/收起）。

---

## 二、统一视觉风格标准（A 骨架 + B 凭证细节）

确定采用 **「极简精致白（风格 A）为骨架 + 精密工业凭证（风格 B）点睛细节」**：

### 1. 视觉令牌（Tokens）

- **容器轮廓**：单层清晰边框 `border-foreground/[0.12] dark:border-white/[0.12]`（待确认态 `border-primary/35`，高危删除态 `border-destructive/40`），统一圆角 `rounded-2xl`（`16px`），**禁止嵌套双层外框、禁止单侧装饰粗色条、禁止无偏移宽糊阴影**。
- **分区底色与边框**：
  - 顶栏与汇总带：`bg-muted/45`（待确认态顶栏 `bg-primary/[0.035]`，删除态 `bg-destructive/[0.045]`）；
  - 正文与明细区：`bg-card`；
  - Action Card 汇总区顶边使用 **细虚线 `border-dashed border-foreground/[0.15]`** 强化财务/业务凭证辨识度。
- **边距基线**：统一使用 `px-5`（`20px`）水平对齐轨，保证标题、表头、表首列、汇总区与底部说明完全对齐同一竖线。
- **字号与对比度**：
  - 最小字号 **`12px`（`text-xs`）**；字段标签与表头 `text-foreground/65`–`text-foreground/68`，正文与数值 `text-foreground/90`–`text-foreground`，亮暗双模式对比度均 **≥ 4.5:1**；
  - 卡片标题 `15px`–`15.5px` 半粗体（`tracking-[-0.015em]`），核心汇总金额/指标 `17px`–`19px` 半粗体（`tracking-[-0.02em]`）。
- **数字与表格规范**：
  - 所有金额、数量、单号、比率强制 `tabular-nums` 等宽数字，数值列右对齐；
  - 所有表头 `<th>` 强制 `whitespace-nowrap` 单行不折行；
  - 单元格宽度严格**按实际数据视觉宽度驱动**（CJK=2、ASCII=1，≤22 视觉宽或右对齐 `whitespace-nowrap`，超长文本给 `min-w-[11rem] max-w-[18rem]` 平滑折行），严禁硬编码具体业务字段名；宽表自动提供横向滚动 + 左右边缘渐隐遮罩与滑动提示。
- **低饱和语义配色**：
  - 企好蓝（`--primary` `#1952e6` / 暗色 `#4f80ff`）：主确认按钮、执行中状态、活跃交互焦点；
  - 翠绿（`emerald`）：执行成功 / 审核通过回执；
  - 琥珀橙（`amber`）：待确认状态、风险/校验提醒（内嵌圆角提示块）；
  - 警示红（`destructive`）：执行失败、高危删除操作。
- **技术噪声屏蔽**：超过 24 位的无空格随机校验串/UUID/Redis Token 不在业务顶栏展示，仅保留人类可读的单据号或主体编号。

### 2. 安全与回退底线

- 后端 Pydantic 严格校验（`extra="forbid"`、有限数值、行列上限）与敏感字段脱敏；
- 前端 Zod 二次校验 + 授权组件版本校验，异常时自动 fail-closed 降级为 `ToolFallback`，不白屏报错；
- 交互型卡片进入终态后转为无操作按钮的不可变审计回执，刷新页面状态一致。

---

## 三、新增自研 Generative UI 卡片强制 6 步交付清单

> **硬规矩**：每新增或实质升级一个 `eap:*` 自研业务卡片，必须一次性完成以下全部 6 项，**严禁只改 Chat 不更新 Admin Generative UI 展示**。

1. **后端契约与组件注册**：
   - 在 `apps/api/src/eap_api/` 新增或更新 `*_contract.py`（严格 Schema、脱敏与工具指引）；
   - 在 `tools.py`、`control_tools.py` 与 `control_ui_components.py`（`COMPONENT_SEEDS`，ID 遵循 `eap:<kebab-name>`、`renderer_key="eap.<kebab-name>"`、`source="eap"`）完成工具与 UI 组件双注册；在 `agent_runtime.py` 接入运行时指引注入与结构化结果回传。
2. **Chat 端组件实现与挂载**：
   - 在 `apps/chat/src/components/assistant-ui/elements/` 实现严格遵守本文视觉标准的纯组件与 `makeAssistantToolUI` 适配层；
   - 在 `App.tsx`、`thread.aui.tsx`（使卡片渲染于折叠过程块之外）与 `tool-display.ts` 完成挂载。
3. **Admin「Agent 配置」依赖联动同步**：
   - 在 `apps/admin/src/AgentsPanel.tsx` 补齐该工具的 `✨ Generative UI` 徽标、说明文案以及 `syncDependencies()` 中工具与 `eap:*` 组件版本的自动联动勾选/解绑。
4. **Admin「Generative UI 管理」实时预览与 JSON 同步（强制）**：
   - 在 `apps/admin/src/UiComponentsPanel.tsx` 同步补齐：
     - 该组件的**关联工具标注**；
     - **与 Chat 视觉一致的实时渲染预览画布**（含关键交互试演，如生命周期状态切换或精简/完整列切换）；
     - **「查看模型调用 JSON」示例载荷**（与后端最新 Schema 100% 一致）。
5. **自动化测试与设计门禁**：
   - 后端 pytest（Schema 边界、脱敏、注册表与工具执行）；
   - 前端 Vitest（核心状态、边界空态、响应式与零业务字段硬编码逻辑）；
   - 运行全量 `pnpm check` 退出码 `0`（前端/后端 lint、format、typecheck、单测、契约与品牌检查全过）。
6. **双端实机浏览器验收与文档同步**：
   - 重建本地 `eap-dev` 后在浏览器同时验收 **Chat 真实对话渲染** 与 **Admin Generative UI 预览画布**（0 JS 报错、0 HTTP 4xx/5xx）；
   - 同步更新 `docs/progress.md` 与 `docs/improvements.md`。
