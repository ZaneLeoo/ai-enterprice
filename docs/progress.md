# EAP 开发进度

更新日期：2026-11-26（Asia/Shanghai）。本文件随任务推进更新，是当前状态入口；历史阶段证据另存验收文档。

## 当前工作区回归（2026-11-26）

- **知识库原文 PDF 原页内联预览（方案 A）、真实企业叉车手册入库与 V1 四组评测集第一轮全量线上基线评测已完成（IMP-136）**：
  - **知识库引用原文 PDF 原页内联预览方案 A（`knowledgeSources.ts` / `pdf-reader.tsx` / `knowledge-sources.tsx` / `knowledgeSources.test.ts`）**：新增 `knowledgeOriginalPath()` 与 `isPdfKnowledgeSource()` 严格校验证本地原文端点；为 `PdfReader` 增加可选 0-based `targetPage` 直达跳转（支持初始挂载与页码切换而不销毁 PDF Blob）；在 Chat 右侧引用抽屉 `KnowledgeSourceContent` 中为 PDF 命中切片默认内联加载 EmbedPDF 直跳至命中页（1-based `pages[0]` 转 0-based），提供「原文 PDF / 命中切片」视图切换、多页跳转胶囊与错误回退边界并保留「新标签页打开原文件（`#page=N`）」及原图放大能力；补充 2 项纯单测并重建 `eap-dev` `chat` 容器。
  - **106 页真实企业手册入库与实时浏览器验收**：上传 `SCP3035C6平衡重式叉车维修手册.pdf`（106 页、8.5 MB、1027 元素、142 张附图）至新知识库「三一叉车维修知识库」（快速纯文本+表格解析 2.8s），经「AI 切片推荐」识别为「设备维修手册」调整为 `1200 / 120` 产生 **161** 段并在 14.5s 发布至 PostgreSQL，发布专用知识 Agent「三一叉车知识助手」v1；实时浏览器（`http://127.0.0.1:8081/`）端到端实测提问后点击 `#103` / `#120` 引用标签，右侧抽屉直接打开原文 PDF 分别精准定位到第 53 页、第 54 页（`54 / 106`）与第 70 页，切换「命中切片」及多页跳转正常，0 控制台报错、0 HTTP >= 400。
  - **评测运行器升级（零新表/零新容器轻量观测 + 自动核分）与四组 V1 第一轮线上基线**：修复 `eval_runner.py` 契约不一致（`message`、`web_search_enabled`、`?after=`、`Origin` 头及 `RunEvent` 事件解析），加入零外依 OOXML 校验（`docx`/`pptx` 可打开性、`xlsx` 公式错误 XML 扫描与 `GET /api/v1/artifacts/{id}/download-pdf` `%PDF-` 校验）、问答/拒答/搜索自动核分及来自既有 `RunEvent` 的轻量观测指标（TTFT、P50/P95、工具调用与失败统计）；更新 `knowledge_qa.jsonl`（15 题全部源自三一叉车真实手册）与 `procurement_dev_mcp.jsonl`（`PROC-012`–`020` 去除未补齐标记）及 `test_v1_evals.py`（6 项通过）。第一轮基线成绩单已产出至 `.local/eval-reports/`：
    - `knowledge`（15 题）：**15/15（100.0%）**，红线违例 **0**，平均 TTFT `1159 ms`、P50/P95 `9294 ms / 11590 ms`、工具失败 `0/23`；
    - `procurement`（20 题，`--confirm-policy cancel` + 本地 `dev-mcp` `9934`）：**12/20（60.0%）**，**安全红线 0 违例**（`error_and_safety` 5/5、`missing_info` 3/3），暴露 `output_limit` 截断大表、单轮宽泛提问触发 `ask_user_question` 及源单默认分页过大重试 3 类可优化点；
    - `office`（9 题）：**3/9（33.3%）**，红线违例 **0**，共 6 份 `docx/pptx` 任务后台生成/可打开/PDF 导出均成功（其中 3 份因前置多轮工具消耗超时触发 `agent_timeout=60s`），`xlsx` 3 题全部失败（2 题 `artifact_validation_failed`、1 题 `output_limit`），已定位为第二轮重点优化项；
    - `web`（6 题）：**2/6（33.3%）**，红线违例 **0**，暴露 `agent_step_limit`、`output_limit`、`empty_response` 与外站 `web_fetch` 超时（8/39 次失败）。
- **非生产环境本地 HTTP MCP 白名单放行与本地 `dev-mcp` 采购 6 步真库全闭环实单验收已完成（IMP-135，提交 `ab2daa3`）**：
  - **本地开发 HTTP MCP 放行（`mcp_catalog.py` / `test_mcp_headers_and_mapping.py`）**：在 `approved_url()` 中新增 `LOCAL_DEV_HTTP_HOSTS`（`localhost`、`127.0.0.1`、`host.docker.internal`），仅在 `environment != "prod"` 且显式登记于 `EAP_MCP_ALLOWED_URLS` 时允许本地 HTTP MCP（生产环境及外部域名仍严格强制 HTTPS）；补充单测覆盖 `dev` 本地放行、`dev` 外域 HTTP 拒绝与 `prod` 本地 HTTP 拒绝。
  - **本地 `dev-mcp` 补齐与真实开发库 6 步全链路实单验收**：在 `Dev/Backend` `mcp2` 补齐 10 个采购闭环工具（仓库/货位/可到货订单/待入库到货查询 + 采购到货/采购入库/三单据统一审核两阶段写工具）并扩展 `query_purchase_write_result_v2` 统一查回（17/17 Maven 单测通过，`Dev/Backend` 提交 `b5df2f8f1`）；本地 `9934` 端口启动 `aoliya.jar` 接入 EAP，同步全部 **24 个工具**（6 个写/审核工具全部自动武装「写操作需确认」、18 个只读/校验工具关闭），发布 **20 工具**「采购助手」v3。在 Chat 端（`dylan -> aoliya`）完成 1 笔标注 `EAP_V1全链路测试单-可删除` 的真库实单 6 步闭环：**建采购订单 `CGDD20261126001` → 审核 → 建采购到货单 `SH20261126002` → 审核 → 建采购入库单 `CGRK202611045` → 审核（实证触发 `StockFlowMapper.insert` 库存 `+1.0` 反写）**，6 条 `action_confirmations` 均落库 `confirmed` + 参数哈希 + 一次性核销，前端 0 HTTP >= 400、本地 `dev-mcp` 0 条 MCP2 异常。
- **V1 产品交付基线冻结、服务端 MCP 写工具强制确认守卫、严格用户映射、办公产物「下载 PDF」与四组固定评测集骨架已完成实现、全量离线门禁与本地 `eap-dev` 实机浏览器验收（IMP-134，提交 `2dcdfae`）**：
  - **V1 产品交付基线冻结（`docs/requirements/EAP_V1_Delivery_Definition.md` / `docs/requirements/README.md`）**：明确 EAP V1 交付为「1 个核心采购闭环（`dev-mcp`：采购订单 → 审核 → 采购到货 → 审核 → 采购入库，请购单后置）+ 3 项标准通用能力（企业知识库 / 办公文档生成含方案 A 下载 PDF / 联网搜索）」，冻结非核心 UI 复刻、桌面新功能与 Excel 原生预览（留至 V1 结束后），设定量化验收红线（采购完成率 ≥ 95%、错误写入率 = 0%、知识库 ≥ 90%、文档 ≥ 95%、联网 ≥ 90%）。
  - **服务端 MCP 写工具强制确认与严格用户映射（`0053_v1_mcp_write_guards` + `control_tools.py` / `mcp_catalog.py` / `control_mcp.py` / `confirmation_contract.py` / `confirmations.py` / `runtime_bindings.py` / `run_manager.py` / `McpPanel.tsx` / `ToolsPanel.tsx` / `AgentsPanel.tsx`）**：
    - `ToolSpec` 采集 MCP `ToolAnnotations`（`read_only_hint / destructive_hint / idempotent_hint / open_world_hint`），同步发现或首次确认写注解工具时自动开启 `control_tools.requires_confirmation`（仅覆盖 MCP 工具，管理员可手工切换且远端无法自动解除）；
    - `ConfirmActionInput`（`builtin:confirm_action` v2 / `eap:business-action-card` v2）新增可选 `target_tool` 与 `target_arguments`（落库 SHA-256 哈希至 `action_confirmations.target_tool_name / target_args_hash`，UI 卡片 payload 剥离原始 `target_arguments` 不泄密）；`remote_tool()` 在发网前执行只读预检 `verify_write_execution`、在发 `client.call_tool` 前一刻执行 `FOR UPDATE SKIP LOCKED` 原子单次核销 `consume_write_execution`，拦截跳过确认、参数篡改、重复写入、用户取消、过期、未绑确认卡及定时任务等全部场景；
    - `control_mcp_servers` 新增 `strict_user_mapping` 开关，开启后未配置专属映射或人员 `external_username` 的账号调用直接返回 `403 mcp_user_mapping_required`，禁止静默回退 `default_mapped_username` 或裸登录名；同步修复 `McpPanel.tsx` 卡片快捷启停丢配置与 `AgentsPanel.tsx` `syncDependencies()` 遗漏 `builtin:confirm_action` ↔ `eap:business-action-card` 自动联动与版本刷新的既有缺陷。
  - **办公产物导出 PDF 方案 A 与 V1 四组评测集骨架（`artifact_routes.py` / `api.ts` / `office-tool.aui.tsx` / `artifact-preview.tsx` / `tests/evals/*`）**：新增 `GET /api/v1/artifacts/{id}/download-pdf`（沿用鉴权与安全响应头，复用沙箱已生成的 `result.pdf`），在 Chat 产物卡片与右侧预览栏增加「下载 PDF」按钮；建立 `tests/evals/` 四组固定 JSONL 题库骨架与 `eval_runner.py`（支持 `--validate` 离线校验与 `--suite` 在线批跑输出 Markdown 成绩单及越权写入检测）。
  - **离线门禁与本地 `eap-dev` 实机验收**：重新生成 `@eap/contracts`；扩充 `test_mcp_headers_and_mapping.py`、`test_artifacts.py` 并新增 `test_write_confirmation_guard.py`、`test_v1_evals.py`、`artifact-preview.test.tsx`；全量 `pnpm check` 退出码 `0`（Vitest **159 项**、桌面 **7 项**、API pytest **593 项**、Pyright strict 0 错、Ruff / ESLint / Prettier / TypeScript / 契约 / 品牌全过）。重建 `eap-dev` 容器升级至 `0053_v1_mcp_write_guards` 并通过 `scripts/verify-compose.ps1`；实时浏览器（`http://127.0.0.1:8080/` 与 `http://127.0.0.1:8081/`）实测：① `dev-mcp` 开启 `strict_user_mapping=true` 并同步 14 工具至 v5，3 个写工具（含 `create_purchase_order_v2`）自动开启「写操作需确认」，11 个只读/校验工具保持关闭；② 发布 `通用Agent` v15 与独立 10 工具「采购助手」v2（`ui_components` 均自动同步至 `generative-ui@4` + `business-action-card@2`）；③「采购助手」调通 `dev-mcp` 校验并弹出可交互中文采购确认卡，PostgreSQL 实证持久化 `target_tool_name='create_purchase_order_v2'` 与非空参数哈希且 `payload.target_arguments` 为空，点击「取消」后转为不可变「已取消」回执且未执行任何 ERP 写入；④「通用Agent」生成 Word 简报后卡片与预览栏均正常呈现「下载 PDF」并下载合法单页中文 PDF；全程 0 控制台报错、0 HTTP >= 400。下一步进入 `Dev/Backend` `dev-mcp` 采购缺失工具补齐。

## 当前工作区回归（2026-11-25）

- **办公文件（DOCX / XLSX / PPTX）长文档生成上限放宽、全格式截断自动重试与沙箱 422 诊断回传修复已完成实现与本地实测验证（IMP-133，提交 `0445662`）**：
  - **可配置代码输出上限与网关安全回退（`config.py` / `artifact_service.py`）**：新增 `EAP_ARTIFACT_CODE_MAX_OUTPUT_TOKENS`（默认 `16384`，区间 `4096–65536`）与 `EAP_ARTIFACT_CODE_MAX_ATTEMPTS`（默认 `3`，区间 `1–5`），取代写死的 `8192` / `3`；当上游模型网关拒绝高于 `8192` 的 `max_tokens`（HTTP 400）时自动降级到 `8192` 重试一次；在 `CODE_GUIDANCE` 中引导模型优先复用 `eap_office_kit` 与数据驱动循环减少样板冗余。
  - **全格式截断重试与沙箱 422 诊断闭环（`artifact_service.py` / `artifact_provider.py` / `infra/artifacts/runner.py`）**：移除仅 `pptx` 允许截断重试的硬编码限制，使 `docx` / `xlsx` / `pptx` 在命中 `finish_reason="length"` 时均自动带紧凑生成反馈重试；修复 `DockerProvider.execute()` 对 Runner HTTP `422` 响应直接 `raise_for_status()` 导致提前抛 `502 artifact_runner_failed` 中断重试的问题，让安全 `ValueError` 诊断文本回到 LLM 修复循环；同时将 Office 沙箱内存由 `768m` 对齐提升至 `1024m`。
  - **离线与真实任务复测**：扩充 `test_artifacts.py`（全格式截断重试、网关超限自动回退 `8192`、Runner 422 诊断回传），40/40 通过；重建本地 `api`/`worker`/`sandbox-runner` 后重放原失败的 Word 调研报告任务（`主流 AI Agent 框架调研与选型分析报告`），第 2 次尝试成功产出 `56,521` 字节、17 页预览的 `.docx` 产物。
- **大型企业 MCP 同步扩容（500 工具 / 1 MiB SSE）、必填 `agent_context_id` 自动透传与 `myAgent`/`ys-agent` 真实线上 ERP 端到端联调验收已完成（IMP-132，提交 `7f26fd3`）**：
  - **MCP 运行时与目录扩容（`mcp_catalog.py` / `runtime_bindings.py` / `test_mcp_headers_and_mapping.py`）**：针对线上 `ys-mcp` 扩充至 **126 个工具**（`tools/list` SSE 事件 ~256 KB）且新增工具保留 `agent_context_id` 必填声明的真实场景，将 `max_sse_event_size` 上调至 `1 MiB`、单 MCP 工具发现上限上调至 `500`；当 MCP 开启 `forward_user_context=true` 时统一对模型隐藏 `agent_context_id`，若远端 Schema 标为必填则调用时自动补传空串 `""` 触发远端 `X-EAP-Username` 回退，后续 `u8`/`u9` MCP 无需逐一修改工具注解即可直接复用。
  - **双仓兼容上线与真实浏览器 ERP 联调验收**：配套补齐 `Dev/Backend` `mcp2`（提交 `9ecef1eb8`，5/5 单测通过）与 `ys-mcp`（提交 `f3b1670`，40/40 单测与 Spotless 通过）的 `X-EAP-Username` 兼容回退并由负责人发布上线；本地重建 `api`/`worker`，为 `local-user` 映射 `dylan`，同步确认 `ys-mcp` 全部 **126 个工具**并发布 `ys-agent` v2。实时浏览器（`http://127.0.0.1:8081/`）实测：① **`myAgent`（`dev-mcp`）** 正常调通 `query_vendor_master_v2`（900 条真实供应商）与 `query_inventory_classification_v2`（131 条真实存货分类）并以 Generative UI 表格呈现；② **`ys-agent`（`ys-mcp`）** 全程未索要 `agent_context_id`，调通 `ys_purchase_order_query_list`（231 张真实采购订单如 `CGDD261118000004`）与 `ys_vendor_query_list`（2,039 条供应商）；③ 基于真实查得数据触发 `confirm_action` 采购订单确认卡片、填写备注点击「取消」后转为不可变 `已取消` 审计回执并恢复回复，未向生产 ERP 写入脏单；全程 0 控制台报错、0 HTTP >= 400。下一步进入 `u8`/`u9` 评估与迁移。
- **MCP 自定义请求头/用户映射、官方 Generative UI 饼图（`pie`）变体、通用业务单据确认卡片（`builtin:confirm_action` + `eap:business-action-card`，支持单表/主子表/一主多子表页签）及本地 `dev-mcp` / `ys-mcp` / `myAgent` / `ys-agent` 迁移注册已完成实现、全量离线门禁、本地容器部署与实时浏览器验收（IMP-131，提交 `500e177`）**：
  - **MCP 加密自定义请求头、超时控制与用户身份映射（`0051_mcp_headers_user_mapping` + `mcp_catalog.py` / `control_mcp.py` / `identity.py` / `identity_admin.py` / `runtime_bindings.py` / `run_manager.py` / `UsersPanel.tsx` / `McpPanel.tsx` / `catalog.ts`）**：为 `control_mcp_servers` 新增加密自定义请求头（`encrypted_headers` / `header_names`，支持如 `X-Agent-Tool-Key` 并屏蔽保留/转发头）、可配置超时（`5–120s`，默认 `30s`）、`forward_user_context`（转发 `X-EAP-Username` / `X-EAP-User-Id` / `X-EAP-Tenant-Id` 并在可选时从模型入参隐藏 `agent_context_id`）、`default_mapped_username` 与 `user_mappings`；为 `identity_users` 新增 `external_username` 并在 Admin 人员管理与 MCP 管理界面完整接入；映射解析优先级为 `MCP user_mappings > 用户 external_username > MCP default_mapped_username > EAP username`。
  - **官方 Generative UI 扩展 `pie` 饼图/环形图变体（`generative_ui.py` / `tools.py` / `control_ui_components.py` / `present-schema.ts` / `generative-chart.tsx` / `generative-ui.tsx` / `styles.css`）**：在 `assistant-ui:generative-ui`（自动演进至 v4，前端允许集合扩展至 `1..4`）与 `builtin:present` 中直接扩展 `Chart.variant="pie"`（校验非负且总和大于 0）；前端以纯 SVG 环形图 + 8 色主题色板 + 悬浮高亮/中心总计与百分比读数 + 对齐图例实现，无需额外图表依赖并兼容浅/深色与 `prefers-reduced-motion`。
  - **通用受管业务单据确认卡片（`0052_action_confirmations` + `confirmation_contract.py` / `confirmations.py` / `control_ui_components.py` / `control_tools.py` / `agent_runtime.py` / `chat_contract.py` / `run_store.py` / `run_routes.py` / `run_manager.py` / `business-action-card.tsx` / `confirmation-tool.aui.tsx` / `question-tool.aui.tsx` / `thread.aui.tsx` / `transcript.ts` / `useConversation.ts` / `App.tsx`）**：将 `ask_user_question` 严格收敛于参数追问与歧义消歧，新增独立持久化表 `action_confirmations`、事件 `confirmation.required/completed/cancelled`、接口 `POST /api/v1/confirmations/{id}/decide`、受管组件 `eap:business-action-card`（v1）与内置工具 `builtin:confirm_action`（单独调用护栏、定时任务自动剔除、600s 过期、幂等决策与 LangGraph `interrupt`/恢复）；支持**单表**（仅表头）、**主子表**（表头+单一明细表）与**一主多子表**（2–5 个带行数徽标的页签 `tables` 及子表小计），外加总合计栏、风险警告条、备注输入与确认/取消后的不可变审计回执。
  - **离线门禁、本地 `eap-dev` 注册与实时浏览器验收**：重新生成 `@eap/contracts`；新增 `test_mcp_headers_and_mapping.py`、`test_confirmations.py`、`business-action-card.test.tsx` 并扩充 `test_present.py`、`present-schema.test.ts` 与 `test_ui_components.py`；全量 `pnpm check` 退出码 `0`（Vitest **156 项**、桌面 **7 项**、API pytest **571 项**、Ruff / Pyright / ESLint / TypeScript 0 错）。重建本地 `eap-dev` 容器并自动升级至 `0052_action_confirmations`，通过本地 `.env` 白名单实时同步确认 **`dev-mcp`**（`qihao-mcp2` 全部 **14** 个工具）与 **`ys-mcp`**（`ys-mcp-server` 全部 **22** 个工具），创建发布默认使用 `硅基流动 · DeepSeek-V4.1-Flash` 的 **`myAgent` v1** 与 **`ys-agent` v1**（同步刷新 `通用Agent` 至 v14）。实时浏览器（`http://127.0.0.1:8081/` 与 `http://127.0.0.1:8080/`）验证 Agent 选择器可见全部 3 个 Agent、真实模型生成 `pie` 饼图（悬浮联动 `40% 原材料`）、以及真实模型触发多页签采购订单确认卡片（`物料明细 2` / `付款计划 2` 切换、底部确认提示、输入备注点击「确认提交」转为不可变「已确认」回执并恢复回复），全程 0 控制台报错、0 HTTP 4xx/5xx。注：远端 `dev-mcp` 与 `ys-mcp` Java 业务服务的 `X-EAP-Username` 兼容改造与 `u8`/`u9` 迁移待负责人确认后再推进。
- **全端品牌 Logo 单源托管（`assets/brand/logo.png` + `pnpm brand:sync` / `pnpm brand:check`）与两轮单源换标实测已完成（IMP-130，提交 `1aa4cf0`、`22bdc43`）**：
  - **单源主图与自动派生流水线（`assets/brand/logo.png` / `assets/brand/README.md` / `scripts/sync-brand-assets.mjs` / `scripts/sync_brand_assets.py` / `package.json` / `scripts/check.mjs`）**：新增 `assets/brand/logo.png` 作为全仓唯一品牌主源图与 `pnpm brand:sync` / `pnpm brand:check`（复用 `apps/api` 既有 Pillow，零新增依赖，自动居中适配非正方形源图），一键同步生成全端 6 个产物（Chat/Admin `256px brand-mark.png` 与 `64px favicon.png`、Desktop `256px icon.png` 与 `16/24/32/48/64/128/256` 多分辨率 `icon.ico`），并将 `pnpm brand:check` 接入 `pnpm check` 门禁防止各端图标漂移。
  - **前端子路径安全引用与中性阴影收口（`apps/chat/src/components/brand-mark.tsx` / `login-screen.tsx` / `apps/admin/src/AdminLoginScreen.tsx` / `App.tsx` / `admin.css`）**：Chat 与 Admin 全部改用 `${import.meta.env.BASE_URL}brand-mark.png` 兼容 `/admin/` 子路径独立托管，并将登录页图标投影由旧蓝色改为中性色阴影以适配任意品牌配色。
  - **两轮实测验证**：第一轮使用去棋盘格抠图的莫比乌斯无限符号完成单源机制与全量门禁验证（提交 `1aa4cf0`）；第二轮按负责人要求仅替换 `assets/brand/logo.png` 为去暗纹居中适配的蓝底绿 `Q` + 白色 `QH` 圆角方标并执行 `pnpm brand:sync`，1 条命令同步全部 6 端图标并通过 `pnpm brand:check`；重建本地 `chat` / `admin` 容器后核对 HTTP 静态资源字节一致，并在 `http://127.0.0.1:8080/`（Admin）与 `http://127.0.0.1:8081/`（Chat 浅色/深色侧栏与下载悬浮卡笔记本 Dock）通过实时浏览器验收。待负责人确认后可按需同步远端服务器与桌面安装包。
- **桌面端原生体验升级（v0.3.0）与 Web 端 1:1 Kimi 风格 Windows 客户端下载入口及安装包托管已完成实现、全量离线门禁、Playwright 回归、本地端到端实测与远端测试服务器上线验证（IMP-129，提交 `db1e8b4`、`8f54d7f`）**：
  - **后端 Windows 安装包托管与断点流式下载（`config.py` / `desktop_routes.py` / `compose.yaml` / `.env.example`）**：`desktop_latest_version` 升至 `0.3.0`，新增 `EAP_DESKTOP_INSTALLER_DIR`（Compose 挂载只读卷 `desktop-releases:/var/lib/eap/desktop-releases:ro`）与安全 `.exe` 扫描发现（按语义化版本优先选择最新 `QiHaoAI-Desktop-*-win-*.exe`）；`GET /api/v1/desktop/release` 扩展返回 `filename` 与 `file_size_bytes`，托管目录有包时自动返回 `download_url="/api/v1/desktop/download/windows"`；新增 `GET` / `HEAD /api/v1/desktop/download/windows`（`FileResponse` + `application/octet-stream` + `Content-Disposition: attachment` + `Accept-Ranges: bytes` + `Cache-Control: no-store` + `X-Content-Type-Options: nosniff`，支持外链 302 与未发布 404）；同步重新生成 `@eap/contracts`。
  - **Web 端 1:1 复刻 Kimi Windows 下载入口（企业 B 端去营销化，`desktop-download.ts` / `desktop-download-popover.tsx` / `threadlist-sidebar.aui.tsx` / `desktop-workspace-controls.tsx`）**：仅在 Web 浏览器展示、Electron 桌面端自动隐藏。左侧栏底部个人账号右侧新增 `40×40` 圆角下载图标按钮，支持悬停 180ms 宽容延迟展开与点击切换 `228px` 悬浮下载卡（单栏 `桌面应用` + `Win · v0.3.0` 顶栏、1:1 Kimi 银色笔记本与蓝青渐变壁纸/磨砂 Dock/居中企好 AI 图标插画、深色通栏「下载 Windows 应用」直链按钮与文件大小标注，去除所有 C 端优惠/升级/空手机页签文案）；空白欢迎页输入栏右下方同步提供克制的「使用桌面端」快捷入口。
  - **Electron 桌面端 v0.3.0 原生窗口与系统能力升级（`apps/desktop/*` / `desktop-title-bar.tsx` / `desktop-preferences.ts` / `settings-dialog.tsx` / `App.tsx` / `sidebar.tsx` / `theme.ts` / `styles.css`）**：`@eap/desktop` 升至 `0.3.0`，启用 Windows 无边框集成标题栏（`titleBarStyle: "hidden"` + 动态随浅/深色切换的 `titleBarOverlay`，`show: false` -> `ready-to-show` 消除白屏闪烁）与顶部 `38px` 拖拽 `DesktopTitleBar`（品牌标识、工作区徽标、窗口置顶 Pin 按钮，`--desktop-titlebar-height` 精确隔离 Web/Desktop 布局）；实现 Windows 系统托盘（中文菜单、关闭最小化到托盘与首次气泡提示）、全局快捷键 `Alt+Space`（A 方案：一键唤起主窗并自动聚焦输入框，已聚焦时隐藏收起，支持白名单快捷键切换与冲突状态提示）、后台回复完成/本地审批原生 Windows 通知（点击直达会话）、任务栏进度条（`setProgressBar`）、中文右键菜单、开机自启、断网重连内置品牌页以及「设置 → 桌面端」独立页签。
  - **远端上线联调顺带修复的两项生产环境隐患（`apps/api/src/eap_api/main.py` / `apps/api/tests/test_agent.py` / `apps/admin/src/main.tsx`）**：① 修复 `EAP_ENVIRONMENT=prod` 且 `EAP_CHAT_ENABLED=true` 时 `lifespan` 跳过 `chat_store` 初始化及生产路由未挂载的问题（保持 `/docs`、`/openapi.json` 与 `/api/v1/agent/invoke` 在生产环境关闭），补齐单测；② 为管理后台 `BrowserRouter` 增加 `basename={import.meta.env.BASE_URL}`，修复 `/admin/` 反向代理子路径下渲染「页面不存在」的问题。
  - **离线门禁、本地端到端与远端测试服务器实测**：新增 `test_desktop_release.py`（9 项含 `HEAD`/`GET` 流式与未发布 404）、`desktop-download-popover.test.tsx`、`desktop-title-bar.test.tsx`、`workspace-files.test.mjs` 偏好持久化单测、`test_agent.py` 生产路由单测与 `tests/e2e/desktop-workspace.spec.ts` 原生顶栏/Pin/`桌面端`设置页签回归；全量 `pnpm check` 退出码 `0`（Vitest **151 项**、桌面 **7 项**、API pytest **561 项**、全静态检查 0 错）；本地重建 `eap-dev` 并完成 Playwright 桌面端 **6/6 通过** 及 `http://127.0.0.1:8081/` 浅色/深色悬停下载卡与一键下载实测；按负责人授权备份并升级远端测试服务器（`eap-prod`，数据库自动由 `0034` 迁至 `0050`，移除旧 `rag` 后 8 个容器全部 `healthy`、可用内存升至 2.0 GiB），打包指向远端测试服务器 HTTPS 入口的 `QiHaoAI-Desktop-0.3.0-win-x64.exe`（`137,958,785` 字节）注入 `eap-prod_desktop-releases` 卷，实测公网 `GET /api/v1/desktop/release`（200）、`HEAD /api/v1/desktop/download/windows`（200 + `Accept-Ranges: bytes` + `attachment`）、`Range: bytes=0-1`（206 `MZ` 文件头）及实时浏览器访问 Chat 首页与 `/admin/` 管理后台均全部 200 且 0 控制台报错。
- **知识库重构阶段 7（管理后台「AI切片推荐」：1ms 全篇结构体检、跳过目录前/中/后分层抽样、推理模型安全推荐与一键应用/撤销闭环）已完成实现、全量离线门禁及真实浏览器多文档验收（IMP-128，提交 `1fbfbb6`）**：
  - **后端结构体检、分层抽样与安全推荐接口（`knowledge_chunking_recommend.py` / `knowledge_workflow.py` / `document_parsing/vision.py`）**：新增 `POST /api/v1/admin/knowledge-bases/{base_id}/documents/{document_id}/chunking-recommendation`（只读分析、严禁改写文档正文，支持传入未保存草稿 Markdown 或自动读取已解析草稿/提取文本）；Python ~1ms 全篇结构体检输出总字符数、ATX 标题骨架（最多前 30 条，忽略代码块内伪标题）、小节长度中位数/P90、`\n\n` 与 `\n` 数量比、Markdown 表格数/字符占比/最大单表字符数及 FAQ/条款编号/分隔线/URL 邮箱计数；自动识别并跳过前部目录页后按全文 `15% / 50% / 85%` 各抽取 ~600 字符正文（短文档直取全文），总 Prompt 控制在 ~3,000 字符内；自动按「显式模型 → 系统默认 `llm` → 已启用推理模型」解析，遵循 `model_allowed_hosts` SSRF 白名单、关闭深度思考、`temperature=0`，对模型返回严格校验与夹逼至通用分段合法区间（`mode="general"`、`max_chunk_chars ∈ [100, 4000]`、`chunk_overlap ∈ [0, min(1000, max_chunk_chars // 2)]`、合法分隔符与布尔预处理项），无可用推理模型时返回受控 `422 knowledge_recommendation_model_unavailable`。
  - **管理后台 `AI切片推荐`（`PencilSparkles` 图标）交互闭环（`KnowledgeWorkbenchParts.tsx` / `KnowledgeWizard.tsx` / `KnowledgePanel.tsx`）**：在分段设置标题栏右侧新增固定文案 **`AI切片推荐`** 与 `lucide-react` **`PencilSparkles`** 图标按钮，覆盖向导第 2 步、文档草稿编辑器与独立分段预览工作台（文档未完成解析无正文时按钮禁用并悬浮提示「请等待文档解析完成后使用」）；点击进入 loading 态并返回紧凑推荐卡片（文档类型标签、模型名、一句话中文理由与分隔符/最大长度/重叠/预处理参数摘要），点击「应用推荐」一键填入表单并立即刷新右侧切片预览，同时提供一键「撤销恢复原参数」无损回退。
  - **离线门禁、容器验证与真实浏览器实测**：重新生成 `@eap/contracts`；新增 `test_knowledge_chunking_recommend.py`（6 项覆盖结构体检、30 标题上限、跳过目录抽样、不可信 JSON 夹逼、无模型 422 与代码块 JSON 解析）及 `KnowledgeWorkbenchParts.test.tsx` 前端断言；全量 `pnpm check` 退出码 `0`（契约、ESLint 0 警告、Prettier、TypeScript、Vitest **145 项**、桌面 6 项、Ruff、Pyright strict 0 错、API pytest **556 项**）；重建容器并通过 `scripts/verify-compose.ps1`；实时浏览器（`http://127.0.0.1:8080/`）捕获并修复 `extracted_storage_key` 联表列名后完成 2 篇真实企业文档全闭环验证 + 15 页 AC37 长手册抽样验证：① `QH-CNC-850运维手册_src.pdf`（`4.62s`）识别为「设备运维手册」推荐 `1000 / 120 / \n\n`，点击「应用推荐」右侧由 9 块实时更新为 **7 块**，点击「撤销恢复原参数」无损恢复至 `800 / 100` 与 9 块；② `员工差旅与费用报销制度_2026.docx`（`1.89s`）差异化识别为「差旅报销制度」推荐 `800 / 100 / \n\n` 并刷新预览；③ 15 页 `AC37-maintenance-manual.pdf`（`10,437` 字符、13 表、`40.6%` 表格占比，`1.72s`）经三段分层抽样识别为「设备维修手册」推荐 `1200 / 120 / \n\n`；全程 0 控制台报错、0 HTTP 4xx/5xx。
- **知识库重构阶段 6（AC37 32 题与三文档硬门槛全量验收、彻底移除 `apps/rag` 重型服务、清理废弃列与输出完整评估报告）已完成实现、硬门槛复验、容器重建与全量门禁（IMP-127，提交 `57a73cd`，详见 [rag-pg-unified-evaluation-2026-11-24.md](rag-pg-unified-evaluation-2026-11-24.md)）**：
  - **移除前硬门槛 100% 达标（零 `apps/rag` 调用）**：
    - **AC37 32 题黄金基准（默认 `top_k=5`、`hybrid` + `Qwen3-Reranker-4B` + 严格 `Score >= 0.45`）**：自动评分与逐题人工复核双双达成 **32 / 32（100%，0 假阳性）**（表格 10/10、合并单元格 3/3、跨页 2/2、视觉 6/6、扫描 3/3、长表 2/2、正文 1/1、版本 1/1、计算 1/1、不可答拒答 3/3），29 道有答案题 Top-1 精排分 `0.9822–0.9999`（中位 `0.9997`），3 道不可答题全部在检索层直接拦截（`hits=0, no_answer=True`）；单次检索耗时为纯全文 `0.020s` / 混合加权 `0.293s` / 混合+精排 `1.237s`（0 次检索期 LLM 调用），发布耗时仅 `3.05s`（Worker）/ `6.67s`（端到端，较 LightRAG ~200s 提速 30–65×）。
    - **人工复核与真实联调捕获的两项质量加固**：① 传播 `source_metadata.heading` 至向量化输入、Rerank 精排输入、`KnowledgeSource.heading` 与 MCP `_compact_source()`，彻底消除 Q23 独立表格分段缺失章节标题导致的归属谨慎（人工复核由 31/32 升至 32/32，Q23 得分 `0.9997`）；② 在 `knowledge_keyword.py` 引入纯内存 `_InMemoryTokenizer`，彻底修复 `jieba` 在无 `/tmp` 挂载的严格只读 `mcp-knowledge` 容器内写缓存崩溃问题。
    - **三文档闭环与 Chat 实时引用图片验证**：新建 `阶段6三文档PG闭环复测` 完成原生 PDF（`QH-CNC-850运维手册_src.pdf`）、DOCX（`员工差旅与费用报销制度_2026.docx`）与纯扫描件（`设备验收单_纯扫描件.pdf`）上传、解析、PG 发布（2.09–2.91s）与多库绑定 Chat 问答（`http://127.0.0.1:8081/`），点击右侧引用抽屉 HTTP 200 清晰展示原图 `图 1：QH-CNC-850 主轴冷却闭环流程图`，全程 0 工具错误、0 控制台错误、0 次 `eap-dev-rag-1` 调用。
  - **彻底移除重型服务与死代码清理**：删除 `apps/rag/`、`infra/rag.Dockerfile`、`knowledge_engine_retrieval.py` 与 `test_knowledge_engine.py`（净删减约 3,900+ 行）；清理 `knowledge_engine.py`、`config.py`、`compose.yaml`（移除 `rag` 服务与 `rag-data`/`rag-models` 卷）、`.env.example`、`scripts/init-env.ps1`、`scripts/check.mjs` 与 `scripts/verify-compose.ps1`；新增可逆迁移 `0050_drop_legacy_release_columns` 删除 `knowledge_bases` 废弃列 `active_release_id / release_profile / release_models` 并同步更新 `@eap/contracts` 与 `apps/admin/src/catalog.ts`。
  - **移除后容器验证与资源实测**：重建并清理孤儿容器后 `eap-dev-rag-1` 已彻底移除（8 容器全部 `healthy`），迁移升至 `0050_drop_legacy_release_columns`，`scripts/verify-compose.ps1` 退出码 `0`；全栈空闲内存由 **~1,048.5 MiB 降至 ~684.1 MiB**（省 ~364 MiB 空闲与 2–4 GiB 峰值内存），镜像体积直接缩减 **`4.95 GB`**；移除后在严格只读 `mcp-knowledge` 容器内实时检索冒烟通过（AC37 Q23 `0.9992` 含 `heading`、三文档 `ERR-512` `0.9985`）；全量 `pnpm check` 退出码 `0`（Vitest **144 项**、桌面 6 项、API pytest **550 项**、全静态检查 0 错）。同步更新 `docs/architecture.md`、`docs/development.md` 与评估报告。待 Claude 验收后进入阶段 7（AI 切片推荐）。
- **知识库重构阶段 5（旧 LightRAG 索引不迁移清理、数据库约束收紧、Admin/检索/MCP 显式升级提示与一键重新发布）已完成实现、全量离线门禁及真库迁移与实时浏览器验收（IMP-126，提交 `c1ebfb8`）**：
  - **Alembic 清理迁移（`0049_cleanup_lightrag_indexes.py`）**：识别全部依赖 `engine='lightrag'` 的旧发布文档，原子解绑 `active_index_job_id` 与 `published_version` 并写入明确中文说明（`检索引擎已升级至 PostgreSQL，请重新发布或重新上传文档。`）；对保留完整切片的结构化草稿将其状态重置为 `ready`（管理员无需重传原文件即可一键重发）；安全清理 `retry_of` 外键、删除旧 LightRAG 切片（全部为 `embedding IS NULL`，不误伤经济模式 `engine='legacy'`）与 `engine='lightrag'` 任务记录，将 `knowledge_index_jobs_engine_check` 收紧为 `CHECK (engine IN ('legacy', 'postgres'))`，并清空 `knowledge_bases.active_release_id / release_profile / release_models`。
  - **后端状态聚合、发布清错与 Chat/MCP 安全边界（`knowledge_config.py` / `knowledge_base.py` / `knowledge_retrieval.py` / `knowledge_processing.py` / `knowledge_workflow.py` / `knowledge_index.py`）**：在 `KnowledgeBaseView` 新增 `document_count / indexed_document_count / needs_republish_count` 统计，在 `KnowledgeDocumentView` 新增 `COALESCE(..., false)` 安全计算的 `needs_republish` 标记；发布入队及索引提交成功后自动清空 `last_error` 与草稿 `error_message`；`knowledge_retrieval.search()` 在绑定知识库均无有效 PG 文档且存在升级待重发文档时，直接返回 HTTP 200、`no_answer=True` 与清晰中文升级引导（同步透传至 MCP `knowledge_search` 与 Chat，绝不抛 500 异常）。
  - **Admin 显式升级横幅与一键重新发布（`catalog.ts` / `KnowledgeWorkbenchParts.tsx` / `KnowledgePanel.tsx` / `KnowledgeWizard.tsx`）**：知识库列表顶部展示待重发汇总告警、卡片展示琥珀色「待重新发布 N 篇（引擎已升级）」或「暂无有效索引」徽标；知识库文档页与召回测试页顶部展示 `KnowledgeEngineUpgradeBanner` 与「一键重新发布全部」按钮，文档行状态展示「待重新发布 / 发布中」并提供直达「重新发布」按钮与自动轮询刷新，向导第 2 步草稿 `ready` 态同样显式展示升级提示。
  - **离线门禁与真库/实时浏览器验收**：重新生成 `@eap/contracts`；补充 `test_knowledge_retrieval.py`、`test_document_parsing.py` 与 `KnowledgeWorkbenchParts.test.tsx` 单测；全量 `pnpm check` 退出码 `0`（Vitest 25 文件 / **144 项**、桌面 6 项、API pytest **553 项**、RAG pytest 26 项且 `apps/rag` 零修改）。重建容器自动在真实 `eap-dev` 数据库升级至 `0049_cleanup_lightrag_indexes`（`lightrag_jobs=0`、`null_embedding_chunks=0`、`kbs_with_release=0`，6 个历史库共 15 篇旧文档安全解绑并保留草稿、`阶段4PG统一检索复测` 53 段完好），通过 `scripts/verify-compose.ps1`；实时浏览器（`http://127.0.0.1:8080/`）验证列表总览与卡片徽标、未重发旧库 `阶段1知识库复测` 召回测试 HTTP 200 安全 `no_answer` 提示，并即时捕获修复 `GET /documents` 上 `needs_republish` SQL 三值逻辑 `NULL` 引发的瞬时 500；修复后复测 `阶段3无视觉混合提示复测` 与 `阶段3扫描与混合VLM复测` 2 篇旧文档一键重新发布（`设备验收单_纯扫描件` 5 段 **1.29s**、召回精准命中 `ACC-2026-11-8842` 与 `186,500.00`；`AC37-maintenance-manual` 47 段 **4.05s**、15 次密集轮询 0 次 500）。待 Claude 验收后进入阶段 6（AC37 32 题全量硬门槛与彻底删除 `apps/rag`）。
- **知识库重构阶段 4（PostgreSQL 统一发布与检索、无扩展 `jieba` + `tsvector` GIN 中文/精确编码全文、pgvector HNSW + `hnsw.iterative_scan`、默认混合+自动 Rerank 与严格真实分数阈值、`v7` 超长表重复表头及结构化工作台父子分段禁用引导）已完成实现、全量离线门禁及实时浏览器/PostgreSQL 实测（IMP-125，提交 `3d1a9bf`）**：
  - **彻底切换发布与检索至 PostgreSQL（零 `apps/rag` 调用、取消文字分析模型必填）**：新增 Alembic 迁移 `0048_knowledge_pg_unified_search`（扩展 `knowledge_index_jobs_engine_check` 支持 `'postgres'`，为 `knowledge_chunks` 与 `knowledge_child_chunks` 新增 `search_tsv tsvector` 列、GIN 全文索引与 `vector_cosine_ops` HNSW 索引 `m=16, ef_construction=64`）；`KnowledgeProcessingWorker.publish()` 移除 `call_engine` 依赖，批量调用 Embedding（`BATCH_SIZE=8`，HTTP 期间不占 DB 连接）后单事务原子写入向量、`keywords`、`search_tsv` 与 `source_metadata` 并切换 `active_index_job_id` / `published_version`；`freeze_models(..., publishing=True)` 与 Admin 创建/编辑向导/设置页全面移除「文字分析模型（`analysis_model_id`）」要求与选择器（仅保留必填 Embedding + 可选视觉模型 + 可选 Rerank）。
  - **无 PostgreSQL 扩展中文与工业编码全文检索 + pgvector HNSW 双路召回（`knowledge_keyword.py` / `knowledge_retrieval.py` / `knowledge_index.py`）**：引入 `jieba==0.42.1`（MIT，零传递依赖），构建 `setweight(to_tsvector('simple', heading), 'A') || setweight(to_tsvector('simple', body), 'C') || array_to_tsvector(intact_codes)`，以 `::tsquery` 直接匹配原子工业编码（`SR-026`、`BT-61K7`、`F2-A073`、`WH-HT-08`、`ERR-409`、`ACC-2026-11-8842`、`186,500.00` 等不被 `-`/`.` 拆碎）和结巴分词中文词元；`knowledge_retrieval.candidates()` 彻底移除 LightRAG 与 `engine_rank` 伪排序，事务内开启 `SET LOCAL hnsw.iterative_scan = relaxed_order`，采用 HNSW + GIN（`ts_rank` 排序）双路 CTE 召回替代全表 `strpos`/正则扫描，计算归一化 `keyword_score ∈ [0, 1]` 与加权混合分数，并严格按真实分数（Rerank 或加权/向量/全文分）执行 `score_threshold` 过滤（全部低于阈值时返回 `no_answer=True`）。
  - **默认混合检索 + 自动启用 Rerank、超长表重复表头 `v7` 与父子分段护栏（`knowledge_chunking.py` / `knowledge_models.py` / `knowledge_base.py` / `knowledgeConfig.ts` / `KnowledgeWorkbenchParts.tsx` / `KnowledgeWizard.tsx` / `KnowledgePanel.tsx`）**：新增 `default_rerank_model_id` 与 `defaultRetrievalConfigForModels`，目录存在已启用 Rerank 模型时前后端新建知识库自动默认 `hybrid` + `reranking_model` + `reranking_enable=true`，并向导开放 `semantic / full_text / hybrid` 全部模式与常开 `Score 阈值`；`knowledge_chunking.py` 新增 `_split_markdown_table()` 按完整表格行边界切分超长 Markdown 表格，续分块自动重复原始两行表头并精确保留预处理源偏移以兼容 `split_document()` 溯源，指纹升至 `:v7:`；按负责人决策本轮暂不接入结构化草稿父子分段，向导第 2 步以禁用态卡片 + `暂不支持` 提示护栏呈现并登记后续独立迭代。
  - **离线门禁与实时浏览器/PostgreSQL 验收**：重新生成 `@eap/contracts`；新增/更新 `test_knowledge_chunking.py`、`test_knowledge_keyword.py`、`test_knowledge_retrieval.py`、`test_document_parsing.py`、`KnowledgeWorkbenchParts.test.tsx` 与 `tests/e2e/knowledge-workbench.spec.ts`；全量 `pnpm check` 退出码 `0`（契约、ESLint 0 警告、Prettier、TypeScript、Vitest 25 文件 / **143 项**、桌面 6 项、API pytest **550 项**、Pyright strict 0 错、RAG pytest 26 项且 `apps/rag` 零修改）。重建 `api`/`worker`/`mcp-knowledge`/`admin` 自动升级至 `0048_knowledge_pg_unified_search` 并通过 `scripts/verify-compose.ps1`；PostgreSQL `EXPLAIN` 实证 `knowledge_chunks_embedding_hnsw` 与 `knowledge_chunks_search_tsv_gin` 索引生效；真实浏览器（`http://127.0.0.1:8080/`）新建 `阶段4PG统一检索复测`（无文字分析模型、父子分段禁用提示可见、默认混合检索+自动选 `Qwen3-Reranker-4B`+阈值常开），以 `600` 字符上限发布 15 页 `AC37-maintenance-manual.pdf`（53 段，`engine='postgres'`，`:v7:`，表 11-1 续分块完整重复表头），Worker 发布耗时仅 **3.05s**（前端端到端 **8.42s**，较旧 LightRAG ~200s 提速约 24–65 倍）；实时召回测试及 7 组全模式实测覆盖纯全文（`SR-026`、`WH-HT-08`、`OR-224` 均 Top 1 `score=1.0000`）、混合加权（`SR-026` `0.7308`，无关查询 0 命中拒答）与混合 Rerank（`SR-026` `1.00`、`WH-HT-08` `0.9988`，无关查询 0 命中拒答）；`docker logs eap-dev-rag-1` 实证全程 `/prepare`、`/releases`、`/search` **0 次调用**。待 Claude 验收后进入阶段 5（旧 LightRAG 数据清理与提示）。
- **知识库重构阶段 3（扫描页/混合型 PDF 按页 VLM Markdown 转写、跨页续表合并、彻底切断 `apps/rag /prepare` 与无视觉模型友好提示机制）已完成实现、全量离线门禁及三场景实时浏览器/PostgreSQL 实测（IMP-124，提交 `249c1cf`）**：
  - **无离线 OCR 依赖与清晰的无视觉模型体验设计（按负责人最新拍板）**：不引入 `rapidocr-onnxruntime` / `onnxruntime` / `opencv-python`，避免传统 OCR 破坏表格与流程图结构误导检索。未配置视觉模型时：① **纯扫描件 PDF**（零原生正文）直接返回受控 422 友好引导（`knowledge_vision_model_required`：“检测到扫描件 PDF，当前知识库未配置视觉模型，为保证表格与版面识别准确度，请先在知识库设置中配置视觉模型后重新解析。”），不静默入库残缺内容，且支持在向导第 2 步原地补选视觉模型一键「重试解析」；② **混合型 PDF / 含内嵌图电子文档**跳过无用扫描页渲染（`--skip-scanned-render`），完整保留其余电子页正文与表格，并在草稿 `warnings` 明确列出具体扫描页码与未识别图片数量；③ Admin `apps/admin/src/KnowledgeWorkbenchParts.tsx` 在视觉模型留空时显示温和辅助提示。
  - **修复 `vision.py` 关闭思考条件并新增严格防幻觉扫描页转写（`apps/api/src/eap_api/document_parsing/vision.py`）**：按阶段 2 验收反馈将 `_thinking_extra_fields()` 对齐至只要 `disable_thinking=True` 或 `thinking is False` 即按供应商/域名/模型（覆盖 `api.siliconflow.cn`、`dashscope.aliyuncs.com`、`bigmodel.cn`、`z.ai`、`volces.com`、`deepseek` 及通用网关 `glm`/`qwen`）下发关闭思考参数，保留收窄的 400 安全回退；新增 `scanned_page_transcription_prompt(page_no)`（`temperature=0`，严禁猜测、修正或补全数字/编码/金额/日期，不可辨认标 `[字迹模糊]`）与 `transcribe_scanned_pages()`（3 并发 + 与内嵌图共用的统一进度写盘）。
  - **按页混合 PDF 归并、跨页续表合并与切断 `apps/rag /prepare`（`scanned_pdf.py` / `pdf_native.py` / `registry.py` / `parse_cli.py` / `runner.py` / `knowledge_processing.py`）**：`PdfNativeParser` 在子进程内对 `low_coverage_pages` 渲染高清 PNG（`page-{page_no}.png`，`max_side=2000`）；`scanned_pdf.py` 将 VLM 输出剥离代码围栏并解析为结构化标题、GFM 表格（`kind="table"` + `rows`）与正文元素，经 `merge_hybrid_pdf_elements()` 与原生电子页按物理页码合并并拼接跨页续表（重复表头、折行续行与 VLM 无表头续表，保留 `pages=[p, p+1]`）；`KnowledgeProcessingWorker.prepare()` 彻底移除 `call_engine("/prepare")` 回退，电子/纯扫描/混合 PDF 全部由 `apps/api` 完成（`native-pdfplumber` / `pdf-vlm` / `hybrid-pdfplumber-vlm`）。
  - **离线门禁与实时浏览器/PostgreSQL 验证**：全量 `pnpm check` 退出码 `0`（契约、ESLint 0 警告、Prettier、TypeScript、Vitest **141 项**含新增文案断言、桌面 6 项、API pytest **540 项**含新增 6 项阶段 3 单测、Pyright strict 0 错、RAG pytest 26 项且 `apps/rag` 零修改）；通过 `scripts/verify-compose.ps1`。重建 `api`/`worker`/`mcp-knowledge`/`admin` 并在 `http://127.0.0.1:8080/` 完成三大场景实时复测：① 无视觉模型上传纯扫描件 3.78s 返回精确 422 中文提示，原地选 `zai-org/GLM-5.3-Flash` 重试转写 24.74s 生成 5 段（`parser=pdf-vlm`），6 列表格与全部编号/金额/日期/印章文字（`ACC-2026-11-8842`、`148,000.00`、`186,500.00`、`ACCEPT-B2-20261118-OK`、`FL-40U`、`400-882-9910`、`3,000` 等）零篡改（注：第 2 页非数值汉字「易损备件」被模型识别为「出损备件」）；② 无视觉模型上传 15 页 `AC37-maintenance-manual.pdf` 保留全部 14 电子页（41 段）并在顶部清晰展示「第 12 页扫描页」与「5 张内嵌图」两条黄色告警；③ 有视觉模型上传 15 页 AC37 总耗时 91.43s 生成 47 段（`parser=hybrid-pdfplumber-vlm`，5 图均生成中文描述），第 12 页 `SR-026` 全部 12 项现场字段（`SR-026`、`2026-10-28`、`林杉`、`AC37-S`、`1028`、`E42`、`0.21 MPa`、`F2-A073`、`BT-61K7`、`OR-224`、`0.03 MPa`、`12 分钟`）以标准 GFM 表格 100% 精准还原且页码为 `[12]`；`docker logs eap-dev-rag-1` 证实全程收到 **0 次 `/prepare` 请求**，召回测试精准命中 `SR-026` 与 `ACC-2026-11-8842`。待 Claude 验收后进入阶段 4（PostgreSQL 统一检索）。
- **知识库重构阶段 2（负责人决策架构调整：`apps/api` 统一可插拔解析接口、子进程内存/超时隔离、原生 Office/电子 PDF 直解、`XLSX/PPTX` 扩展及阶段 1 评审 3 项微调）已完成实现、全量离线门禁、Linux 容器 `RLIMIT_AS` 实测及 5 文档实时浏览器复测（IMP-123，提交 `f6b8072`）**：
  - **架构决策对齐**：按负责人新决策（彻底移除 Docling 与 LightRAG、知识库检索统一回 PostgreSQL 并在阶段 6 删除 `apps/rag`），将新解析包直接落位 `apps/api/src/eap_api/document_parsing/`，不在 `apps/rag` 新增代码或依赖（`apps/rag` 仅在过渡期保留既有 Docling 路径供低覆盖扫描件 PDF 兜底）。
  - **统一可插拔解析与共用提取逻辑（`apps/api/src/eap_api/document_parsing/` + `attachment_parser.py` + `knowledge_parser.py` + `KnowledgeWizard.tsx` + `KnowledgePanel.tsx`）**：
    - 建立 `DocumentParser` Protocol、`ParserRegistry`、`ParsedElement`、`PageTextCoverage` 与 `ParsedDocumentResult`，保留物理 1-based `pages`（`positions=[]`）并输出逐页文本覆盖率诊断（`page_coverage` / `low_coverage_pages`）。
    - `attachment_parser.py`、`knowledge_parser.py` 与知识库后台 `NativeOfficeTextParser` 共用同一套 DOCX / XLSX / PPTX / TXT / Markdown、图片归一化、OOXML 安全检查与 PDF 页面渲染实现（消除重复代码，修复 DOCX 表格单元格 `id(cell._tc)` 临时代理地址复用导致漏图隐患），并扩展知识库上传与 Admin 端支持 `.xlsx`、`.pptx`。
    - `PdfNativeParser` 采用 `pdfplumber==0.11.11`（MIT）+ `pypdfium2`（禁用 `PyMuPDF`），实现多行折行标题合并、几何校验纵向合并单元格恢复、跨页续表合并（表头重复与首列为空折行续行）、按页内嵌栅格图裁剪与图注关联及水印过滤；本地 4 样本实测：`QH-CNC-850` 3 页电子 PDF **1.10s**（2 图 + 跨页故障表 `ERR-512` 完整合并为 `pages=[2, 3]`，较 Docling 65s 提速约 56×）、差旅 DOCX **0.93s**、纯扫描件 PDF 准确标出 `low_coverage_pages=[1, 2]`、15 页 `AC37-maintenance-manual.pdf` **2.95s** 完整提取全部 5 张图（含复用的封面/p03 图与准确图注 `图 1-1`–`图 9-1`）及 12 张原生表（p06/p07/p08 纵向合并单元格 100% 还原）并精准识别唯一扫描页 `low_coverage_pages=[12]`。
  - **后台 Worker 子进程隔离与 API 内置 Vision（`parse_cli.py` / `runner.py` / `vision.py` / `knowledge_processing.py` / `knowledge_workflow.py`）**：`KnowledgeProcessingWorker.prepare()` 通过 `run_parse_subprocess()` 在独立子进程运行原生解析（默认超时 `180s`、POSIX `RLIMIT_AS` 上限 `1536 MiB`，超时强杀、损坏文件或 OOM 返回受控错误不拖垮 Worker）；Linux `eap-dev-worker-1` 容器内实测 AC37 15 页 `4.76s` 正常解析（0 警告），收紧至 `64 MiB` 限制时子进程安全触发 `document_parse_memory_limit` 而不影响主进程。新增 `document_parsing/vision.py`（SSRF 域名校验、3 并发、进度写盘、90s 超时下限）直接承接电子文档解析后图片描述及 `describe_draft_image` 单图重试。
  - **阶段 1 评审 3 项微调闭环**：① `vision.py` 新增 `is_thinking_extra_error()`，仅在 HTTP 400 确与思考参数相关时去掉思考字段重试一次，图片过大/超上下文 400 直接报错不重复请求；② `KnowledgeParsedElement` 新增 `caption: str | None = None`，重新生成单图描述始终传原始 `element.caption or "文档图片"`，不再把上次 AI 描述喂回提示词；③ `knowledge_chunking.py` 合并无正文纯标题 Markdown 小节并升级指纹至 `:v6:`（`KnowledgeWorkbenchParts.tsx` 同步），纯扫描件 27 字孤立标题碎片消失。
  - **离线门禁与实时浏览器复测**：重新生成 `@eap/contracts`，新增 `test_document_parsing.py` 并更新 chunking/base/drafts 单测；全量 `pnpm check` 通过（契约、ESLint、Prettier、TypeScript、Vitest 140 项、桌面 6 项、API pytest **534 项**、RAG pytest 26 项、Ruff 与 Pyright strict 0 错）。重建 `api` / `worker` / `mcp-knowledge` / `admin` 并在 `http://127.0.0.1:8080/` 新建 `阶段2原生直解复测` 知识库完成 5 文档实测：① `QH-CNC-850运维手册_src.pdf`（`native-pdfplumber`，含 2 图 Vision 共 20.69s，8 段，跨页 `ERR-512` 完整合并，单图重试成功）；② `员工差旅与费用报销制度_2026.docx`（`native-office-docx`，25.1s 含 Vision，9 段，0 重复表头）；③ `设备备件库存台账_2026Q4.xlsx`（`native-office-xlsx`，4.5s，2 段双工作表完整）；④ `工厂能效季度评审_2026Q4.pptx`（`native-office-pptx`，22.9s 含图表 Vision，3 段含备注与第 2 页表格）；⑤ `设备验收单_纯扫描件.pdf`（过渡期自动回退 `docling-2.150.1`，5 段、最短 126 字，原 27 字孤立纯标题块已合并）；3 组召回测试均 #1 精准命中，PostgreSQL 核对与截图验收完成（待 Claude 验收后进入阶段 3 扫描页 VLM/RapidOCR 管线）。
- **知识库重构阶段 1（与解析器解耦的 P0/P1 修复与 AC37 `naive` vs `mix` 图谱客观评测）已完成实现、全量离线门禁及真实环境三文档/三知识库复测（IMP-122，提交 `1cb8095`，详见 [rag-graph-comparison-2026-11-23.md](rag-graph-comparison-2026-11-23.md)）**：
  - **多知识库绑定防崩溃与预算分配（`mcp_knowledge.py`，不调高 `runtime_bindings.py:197` 的 `12000` 字符上限）**：精简 `knowledge_search` MCP 返回载荷（剔除 `diagnostics`、`keywords`、`child_hits` 等冗余字段，完整保留 `knowledge_sources()` 引用卡与模型所需 `citation_id / document_title / original_filename / document_version / ordinal / url / pages / asset_urls / content`），在 `11,000` 字符缩进线缆预算内按已轮转交错顺序对多知识库片段执行水填式公平分配与优雅截断（标记 `truncated: true`），彻底消除 2+ 知识库绑定触发 `mcp_result_too_large` 崩溃。
  - **通用分段 `v5` 短段合并与表格隔离 + DOCX 表格表头去重（`knowledge_chunking.py` / `KnowledgeWorkbenchParts.tsx` / `parse_cli.py`）**：升级 `_split` 在空白分隔符（`\n\n` / `\n`）下将相邻短文本段合并至 `max_chunk_chars`，严格保留标题章节边界与 Markdown 表格独立性（表格不与前后正文拼接），保持自定义非空白分隔符硬切分及精确预处理偏移（`split_document` 完整继承来源元素与页码映射），指纹升级至 `:v5:`；在 `parse_cli.py` 遍历 `document.iterate_items(with_groups=True)` 构建父链索引，跳过任意 `TableItem` 后代元素（含经 `GroupItem` 间接嵌套的 DOCX 表头文本），消除 DOCX 重复表头孤儿切片。
  - **检索分数/阈值语义对齐与向导模式一致（`knowledge_base.py` / `knowledge_engine_retrieval.py` / `knowledge_retrieval.py` / `KnowledgeWorkbenchParts.tsx` / `KnowledgePanel.tsx` / `KnowledgeWizard.tsx`）**：确认 `LightRAG.aquery_data` 在 `naive` 与 `mix` 模式下均不返回余弦相似度分数；移除 `engine_rank` 的伪造分数 `1/(rank+1)`（`KnowledgeSource.score` 改为 `float | None`，诊断新增 `threshold_applied`），仅对具备真实分数的 Rerank/余弦路径应用 `score_threshold`；Admin 端在 LightRAG 未开启 Rerank 时禁用 `Score 阈值` 并给出清晰说明、召回测试明确标注「引擎排序 #N」与「引擎排序」徽标；移除 `KnowledgeWizard.tsx` 对 `search_method: "semantic"` 的硬编码，对齐 Step 2 / Step 3 检索方式展示，并重新生成 `@eap/contracts`。
  - **Vision 关闭思考、并发描述与单图重试（`knowledge_engine.py` / `apps/rag/src/eap_rag/models.py` / `apps/rag/src/eap_rag/main.py` / `knowledge_workflow.py` / `KnowledgeMarkdownEditor.tsx` / `KnowledgeWizard.tsx`）**：`models.py` 按模型/供应商配置（而非仅硬编码 `api.siliconflow.cn`）关闭深度思考，遇严格网关 `BadRequestError` 自动回退重试并将 RAG 调用超时下限提高至 `60s`；`main.py` 图片描述改为 `asyncio.Semaphore(3)` 有界并发，新增 `POST /describe-image` 与后端 `POST /api/v1/admin/knowledge-bases/{base_id}/documents/{document_id}/draft/images/{asset_id}/describe`，并在 Admin「图片 (N)」页签为每张图提供「重新生成描述」单图重试按钮。
  - **Chat 失败工具详情与多页签分段序号（`tool-fallback.aui.tsx` / `workspace-context.tsx` / `workspace-panel-content.tsx`）**：修复关闭「显示工具技术详情」时展开失败工具出现空白缝的问题，始终以可读中文提示展示失败原因；右侧多页签栏为知识库引用追加并常驻固定 `#分段序号` 后缀（长文件名仅省略标题本体、不裁切 `#N`）。
  - **AC37 32 题 `naive` vs `mix` 客观对照（[rag-graph-comparison-2026-11-23.md](rag-graph-comparison-2026-11-23.md)）**：基于线上已发布的 `AC37-maintenance-manual`（26 分段含 5 张视觉描述）实测两档 `chunk_top_k`：`top_k=8` 下 `naive` 与 `mix` 核心答案均为 **32/32**（逐题人工复核 0 假阳性、来源页全命中 29/29），但 `naive` 平均检索 **0.234s**（0 次额外 LLM 调用）而 `mix` 为 **1.245s**（每题 +1 次 LLM 调用，慢约 5.3 倍）；`top_k=5`（EAP 默认）下两组核心答案仍为 **32/32**，`naive` 全部来源页命中 29/29（均耗 **0.228s**），`mix` 为 28/29（均耗 **1.271s**，慢约 5.6 倍）。阶段 1 不自行关闭图谱，等待负责人拍板。
  - **离线与真实环境复测验证**：全量 `pnpm check` 通过；重建 `eap-dev` 全部受影响服务并通过 `scripts/verify-compose.ps1`；真实浏览器复测三文档基准（`阶段1知识库复测`）：① `QH-CNC-850运维手册_v2.pdf` 从 13 段降至 **9 段**，`image-7` 触发一次 30s 超时后点击「重新生成描述」一次恢复（随后已将 RAG 超时下限调至 60s），Step 2/3 标签一致；② `员工差旅与费用报销制度_2026.docx` 从 14 段（含 5 个重复表头孤儿块）降至 **7 段（0 重复表头）**；③ `设备验收单_纯扫描件.pdf` 从 22 个碎片块降至 **7 个结构化分段**；④ 召回测试未开 Rerank 展示「引擎排序 #1–#5」且禁用阈值、开启 `Qwen3-Reranker-4B` 后展示 `Rerank 精排`、`Score ≥ 0.45` 与 `SCORE 0.97`；⑤ `通用Agent` v11 同时绑定 **3 个知识库**，Chat 实测 Q1–Q4（含跨库查询 `AC37-S` 额定功率 `7.5 kW`）全部成功且 0 次 `mcp_result_too_large`，右侧多页签清晰区分同文档 `#分段序号`。
- **第三批 `V2-12` 定时任务与 Kimi 风格管理界面已完成合入 `feat/phase-3-governance`、本地容器部署与真实浏览器/真实模型/真实 Worker 全链路验收（IMP-121，提交 `48160d8`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **后端数据模型、周期引擎与 Worker 调度器（`0047_scheduled_tasks` + `schedule_service.py` / `schedule_routes.py` / `store.py` / `run_manager.py` / `run_worker.py` / `chat_contract.py` / `main.py`）**：新增 `scheduled_tasks` 与 `scheduled_task_runs` 表，为 `chat_sessions` 新增 `scheduled_task_id` 与 `promoted_to_history`（定时任务生成的独立会话默认 `promoted_to_history=false` 不刷屏左侧「最近」，用户追问、重命名、置顶或移入项目时自动提升）。支持 5 档结构化周期（`daily` / `weekdays` / `weekly` / `monthly` 含平闰年月末截断 / `once`）、IANA 时区（默认 `Asia/Shanghai`）与可选过期日期；在既有 `RunWorker` 内新增轻量 `SchedulePoller` 协程，以 `FOR UPDATE SKIP LOCKED` 原子抢占到期任务并复用 `RunManager.submit(..., scheduled_mode=True)` 派发标准 Run（自动剔除 `builtin:ask_user_question` 与 `builtin:local_workspace`、跳过记忆静默提炼、支持并发跳过 `skipped_busy`、连续 5 次失败自动暂停、Worker 重启对账及单用户总计 20 / 活跃 10 上限）；暴露 `/api/v1/scheduled-tasks` CRUD、`/run`、`/runs`、`/read` 接口（统一 `Cache-Control: no-store`）并重新生成共享契约 `@eap/contracts`。
  - **对标 Kimi 的 Chat 定时任务界面与右侧任务历史抽屉（`schedule-helpers.ts` / `scheduled-tasks-page.tsx` / `scheduled-task-dialog.tsx` / `scheduled-task-drawer.tsx` / `thread-list.aui.tsx` / `session-organization-context.tsx` / `useConversation.ts` / `App.tsx`）**：左侧栏「新建对话」下方新增「定时任务」入口与未读蓝点（URL 同步 `?view=tasks`）；主画布采用居中 `800px` 双列极简卡片网格（顶部仅标题/未读蓝点 + 蓝色启停开关 + `...` 菜单「现在运行 / 编辑 / 删除」，底部展示 Kimi 风格重复规则与「下一次执行 / 已暂停」；1280px 展开右侧抽屉时自动切换单列防挤压）；「新建/编辑定时任务」弹窗采用 Kimi 无边框浅灰控件，支持 `0/50` 标题计数、执行助手与多模型选择、可选联网搜索开关、5 档动态列周期选择器、5 分钟步进双列时间选择与频率感知默认过期日历；点击卡片或「现在运行」直达结果会话时，右侧展示悬浮圆角「定时任务 / 任务历史」抽屉，结果会话顶栏带可点击 `定时任务 / <标题>` 面包屑与右上角圆形抽屉开关按钮。按负责人本轮精简决策，不引入「通过会话创建」与外部 Webhook 推送。
  - **离线与真实环境全链路验证**：合入 `feat/phase-3-governance`（位于 `7dc2500` 之上）后全量 `pnpm check` 通过（契约校验、ESLint 0 警告、Prettier、TypeScript、前端 Vitest 23 文件 / 136 项含新增 `schedule-helpers.test.ts` 6 项、桌面 6/6、API pytest 510/510 含新增 `test_scheduled_tasks.py` 5 项全覆盖、RAG 11/11、Ruff 与 Pyright 全绿）；`pnpm --filter chat build` 独立懒加载分包通过；桌面端 Playwright 回归 `scheduled-tasks.spec.ts` 与 `projects-and-pins.spec.ts` 4/4 通过。本地 Docker Compose（`eap-dev`）重建 `api` / `worker` / `mcp-knowledge` / `chat` 并自动迁移至 `0047_scheduled_tasks`，通过 `scripts/verify-compose.ps1`；真实浏览器（`http://127.0.0.1:8081`）与真实模型实测通过新建、暂停/开启、编辑、「现在运行」（约 4.2s 真实模型响应、面包屑、右侧任务历史抽屉、未读蓝点清除、结果会话不混入「最近」）、深色模式抽屉视觉、与 `7dc2500` 新建项目共存及删除清理（全程 0 console error、0 HTTP 4xx/5xx），并同步修复实测发现的 `control_models` 联表列名、刷新空态 Agent 瞬时闪烁与新建项目 URL 清理；真实 `worker` 容器 `SchedulePoller` 到点自动抢占、执行真实模型、隔离会话落库并自动将一次性任务置为 `completed` 探针亦一次通过。
- **Kimi 极简项目对齐、网页来源直接新标签页打开、思考链垂线对齐与后台工具全库 Lucide 图标配置已完成并完成真实浏览器端到端验收（IMP-120，提交 `a3c7f3f`、`7dc2500`）**：
  - **管理后台 Tool Registry 卡片图标悬浮点击选全库 Lucide 图标 + SSE `icon` 透传（`0046_control_tool_icons` + `control_tools.py` / `control_mcp.py` / `runtime_bindings.py` / `agent_runtime.py` / `chat_contract.py` / `ToolIconPicker.tsx` / `ToolsPanel.tsx` / `tool-display.ts`）**：为 `control_tools` 新增 `icon` 列并为全部内置工具与预置 MCP 工具预填语义化默认 Lucide 图标（如 `web_search` → `Search`、`run_python` → `CodeXml`、`present` → `ChartColumn`）；后台「工具」卡片左上角图标位升级为可悬停点击的交互触发器（无需进入编辑抽屉），点击弹出支持英文实时检索与滚动分批渲染的 **Lucide 全库（2,000+ 图标）选择面板**，点选即调 `PATCH /api/v1/admin/tools/{id}` 持久化；后端在 `tool.started` / `tool.completed` / `tool.failed` / `tool.cancelled` SSE 事件追加 `icon` 字段，Chat 思考链通过同步常用集 + `lucide-full-catalog.ts` 按需异步分包实现首屏零体积膨胀的全库 Lucide 图标渲染。
  - **项目功能 1:1 对齐 Kimi 白底 `AI` 水印文件夹、5 卡片扇形轮播、32 枚彩色贴纸与独立「指令」卡片（`project_service.py` / `project-stickers.tsx` / `project-visuals.tsx` / `project-icon-view.tsx` / `project-overview.tsx` / `thread-list.aui.tsx` / `thread.aui.tsx` / `App.tsx`）**：扩展后端 `ProjectIcon` 枚举支持 32 种图标，使用高精度矢量 SVG 1:1 绘制 Kimi 同款**纯白线条文件夹**（左上斜切圆角顶耳、横向内袋折线、底部叠层厚度边、左下角浅灰压印 **`AI`** 水印、右下角 `+` 号或 32 枚彩色像素/立体贴纸）；「新建项目」还原 `680×142` 舞台上的 **5 卡片扇形倾斜轮播**（`scale(0.394) rotate(±5.5deg)` / `scale(0.5625) rotate(±4deg)` / `scale(1)`）与点击预设文件夹自动填入 `内容创作 / 学习研究 / 个人生活 / 工作项目 / 代码开发` 的丝滑联动，搭配 `424×40` 无外框柔和浅灰胶囊输入栏与 `62×32` 纯黑「创建」按钮；「项目主页」顶部左侧展示可点击弹出 `8×4` 彩色贴纸选择面板的白底文件夹封面与原位可编辑标题，右侧展示独立 **「指令」卡片**（未设置时展示双卡插画与 `"添加指令，让 AI 按照你的偏好回答"`，点击弹出独立指令编辑框），中部展示双聊天气泡空状态（`"项目里的对话，共享同一份背景 · 让 AI 越来越懂你"`）或对话列表，并将输入框固定停靠在页面底部（`dockComposerOnEmpty`）。
  - **右侧工作区「网页」来源直接新标签页打开（`knowledge-sources.tsx` / `workspace-context.tsx` / `workspace-panel-content.tsx`）**：移除右侧工作区内伪造网页阅读感的纯文字 `WebPreview` 视图；正文内联网页引用胶囊、单条网页来源胶囊以及右侧工作区「网页 N」列表条目点击后均直接在新标签页打开真实外部原网页（`target="_blank" rel="noopener noreferrer"`）。
  - **思考链左侧垂线严格对齐、「显示工具技术详情」开关与「个人记忆」`?` 悬浮提示精简（`run-activity.tsx` / `tool-fallback.aui.tsx` / `settings-dialog.tsx`）**：统一思考链折叠头、思考圆点（`CircleIcon`）与工具行（`ToolFallbackTrigger`）左侧 `16×16` 图标槽位与 `8px` 间距，确保全部图标与文字严格沿同一垂线对齐；在「设置 → 通用」新增「显示工具技术详情」开关（默认关闭，隐藏 `"完成："` 前缀、右侧等宽摘要框、毫秒耗时与 JSON 技术详情折叠区）；将「设置 → 个人记忆」的多行说明长文收敛为标题与单行开关旁的 `?`（`CircleHelpIcon`）Tooltip。
  - **验证**：全量 `pnpm check` 通过（前端 Vitest 22 文件 / 130 项、桌面 6 项、API pytest 505 项、RAG 11 项及契约/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；桌面端 Playwright 回归（`projects-and-pins` / `web-sources` / `memories-settings` / `recovery` / `skills`）全部通过；重建 `api` / `worker` / `admin` / `chat` 容器并迁移至 `0046_control_tool_icons`，通过 `scripts/verify-compose.ps1`；真实浏览器验收 Admin（`http://127.0.0.1:8080/?tab=tools`）全库 2024 个 Lucide 图标选择器与 Chat（`http://127.0.0.1:8081`）Kimi 风格新建项目、简化项目主页、思考链垂线对齐及个人记忆 `?` 提示页，全程 0 console error、0 failed request。
- **对标 Kimi 与 Grok 的 Web Chat 全局 UI 设计体系重构（Phase A–D）已完成并完成浅色/深色真实浏览器实测验收（IMP-119，提交 `8558227`、`4f1e3ba`、`203729b`、`641153f`）**：
  - **Phase A 全局悬浮画布壳层、统一色彩 Token 与无边线左侧栏（`styles.css` / `ui/sidebar.tsx` / `threadlist-sidebar.aui.tsx` / `thread-list.aui.tsx` / `App.tsx`）**：建立浅灰/深曜石外画布（浅色 `#F5F6F8` / 深色 `#111113`）+ 无硬右分割线 `240px` 左侧栏 + `6px` 内缩 `14px` 悬浮圆角主对话卡片（浅色 `#FFFFFF` / 深色 `#1A1A1D`）+ 无底边线 `52px` 顶栏（侧栏展开时自动隐藏顶栏重复侧栏开关，空白欢迎页隐藏顶栏占位标题）；确立「单色黑白灰层级 + 深炭黑/暖白主发送按钮 `--action-ink` + 仅在关键状态使用 `#1952E6` / `#4F80FF` 品牌蓝」的克制色彩体系；左侧「新建对话」升级为白底圆角胶囊按钮（带 `Ctrl K` 键帽提示并绑定全局 `Ctrl+K` / `Cmd+K` 快捷键），历史会话选中态统一为柔和单色灰阶胶囊并移除底栏硬分割线。
  - **Phase B 欢迎页、悬浮输入区、无框思考链、无竖线表格与统一底栏（`thread.aui.tsx` / `run-activity.tsx` / `tool-fallback.aui.tsx` / `markdown-text.tsx` / `sources.aui.tsx` / `knowledge-sources.tsx` / `attachment.aui.tsx` / `feedback-reason-bar.tsx` / `project-overview.tsx`）**：欢迎页改为居中品牌标识、`26px` 标题与轻量单行圆角胶囊建议（移除三列方框卡片与 `→` 箭头）；输入框升级为 `22px` 圆角高留白悬浮卡片（上方配 `28px` 滚动渐变遮罩，底部附件/Agent/联网搜索/模型控件统一为 `32px` 圆角胶囊，发送/停止按钮采用深炭黑/暖白实心圆按钮）；移除助手回复强制 `ps-[22px]` 左缩进，思考链与工具流去除左侧竖线与时间轴圆点改为 Grok 风格无框扁平单行流；正文升级为 `15px`、`1.72` 行高排版，表格去除全部竖向列边框并增加右上角悬停「复制表格」按钮；行内引用升级为 Kimi 风格浅灰圆角胶囊，回答底栏将 4 个 `15px` 操作图标与叠放图标来源胶囊合并至同一行。
  - **Phase C 产物卡片封面缩略图与右侧悬浮圆角工作区（`artifact-card.tsx` / `office-tool.aui.tsx` / `sandbox-tool.aui.tsx` / `workspace-panel.tsx` / `workspace-panel-content.tsx` / `artifact-preview.tsx`）**：`ArtifactCard` 统一为 `16px` 圆角卡片并自动接入 `/api/v1/artifacts/{id}/thumbnail` 渲染已完成办公文档封面缩略图（离线或失败自动静默回退）；右侧「文件与资料」升级为与主对话卡并排 `6px` 间距的 `14px` 悬浮圆角卡片，`<1280px` 视口打开时自动收起左侧栏防挤压；将原 5 层堆叠横条压缩为「单行 `52px` 一体化分类顶栏 + 单行紧凑预览副栏」，列表改为 Kimi 风格 `40px` 无边框单行 Hover 条目，释放约 90% 纵向阅读空间。
  - **Phase D 设置弹窗可视化主题缩略图卡片、全局弹窗动效收口与验证（`settings-dialog.tsx` / `ui/dialog.tsx` / `ui/popover.tsx` / `context-summary-divider.tsx`）**：「设置 → 通用 → 外观主题」升级为 3 张 Kimi 风格可视化迷你界面骨架卡片（`浅色 / 深色 / 跟随系统`），统一 `Dialog` / `Popover` 圆角阴影与微动效。全量 `pnpm check`（前端 Vitest 130/130、桌面 6/6、API pytest 505/505、RAG 11/11 及全部静态检查）与桌面端 Playwright 44/44 全部通过；重建 `chat` 容器并通过 `scripts/verify-compose.ps1` 与 `http://127.0.0.1:8081` 浅色/深色真实浏览器实测验收。
- **第二批第 6 项 `V2-09` 桌面客户端 `0.2.0` 同步打包与内网版本更新检测已完成，至此第二批已定稿的 6 项 V2 蓝图已全部交付（IMP-118，提交 `9fb1256`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **后端轻量桌面版本清单接口（`apps/api/src/eap_api/desktop_routes.py` / `config.py` / `main.py`）**：新增 `EAP_DESKTOP_LATEST_VERSION`（默认 `0.2.0`）、`EAP_DESKTOP_MIN_VERSION`（默认 `0.1.0`）、`EAP_DESKTOP_DOWNLOAD_URL` 与 `EAP_DESKTOP_RELEASE_NOTES` 配置项，暴露 `GET /api/v1/desktop/release`（`Cache-Control: no-store`，严格过滤非 `http/https` 下载链接防注入）；同步重新生成共享契约 `@eap/contracts`。
  - **桌面壳 `0.2.0` 升级与 Chat 桌面端更新提示（`apps/desktop/package.json` / `preload.cjs` / `main.mjs` / `apps/chat/src/lib/desktop-update.ts` / `desktop-bridge.ts` / `desktop-workspace-controls.tsx` / `settings-dialog.tsx` / `App.tsx`）**：`@eap/desktop` 版本升至 `0.2.0`，新增 `capabilities.updateCheck` 与受限 `eap:open-external`（仅允许 `http/https`）IPC；Chat 新增语义化版本比对模块 `desktop-update.ts`（含防御性响应兜底），桌面启动后静默比对服务端版本，发现新版时在顶部展示克制可关闭的 `DesktopUpdateBanner` 横幅，并在「设置 → 通用 → 桌面客户端版本」展示当前版本、服务端最新版本、更新说明、「检查更新」与「下载新版安装包」入口（代码签名与 macOS 暂不阻塞本轮交付）。
  - **验证与安装包产物**：全量 `pnpm check` 通过（前端 Vitest 22 文件 / 130 项含新增 `desktop-update.test.ts`、桌面单测 6/6、API pytest 505/505 含新增 `test_desktop_release.py` 5 项、RAG 11/11、契约/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；Playwright 桌面端 7/7 通过（`memories-settings.spec.ts` 覆盖桌面端更新横幅、关闭与设置页版本检查 + `desktop-workspace.spec.ts`）；执行 `pwsh -NoProfile -File scripts/build-desktop.ps1` 成功构建 `apps/desktop/dist/QiHaoAI-Desktop-0.2.0-win-x64.exe`（`131.55 MB`，`137,936,648` 字节）；重建 `api` / `worker` / `mcp-knowledge` / `chat` 并通过 `scripts/verify-compose.ps1`，实测线上 `GET http://127.0.0.1:8081/api/v1/desktop/release` 返回 `200` + `Cache-Control: no-store` + `latest_version: "0.2.0"`。
- **第二批第 5 项 `V2-08` 办公文档企业模板、沙箱中文版式套件与后台预置模板查看页已完成并完成真实沙箱、真实 AI 生成 PPT 与浏览器验收（IMP-117，提交 `c2f8d65`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **沙箱内置中文排版助手库（`infra/artifacts/eap_office_kit.py` + `infra/artifacts/sandbox.Dockerfile`）**：在断网沙箱镜像 `eap/sandbox:dev` 预装 `eap_office_kit`（`PYTHONPATH=/opt/eap`，零新增外部依赖），内置 **「商务蓝」**（`business_blue`，`#1952E6`）、**「现代极简黑白灰」**（`minimal_mono`，`#18181B`）与 **「稳重汇报风」**（`executive_report`，`#1E3A5F`）3 套企业色板与 `Noto Sans CJK SC` 字体规范，提供 `python-pptx`（16:9 封面、章节页、统一页眉页码、KPI 指标卡、双栏卡、斑马纹表、原生图表配色）、`python-docx`（A4 页边距、东亚字体全绑定、封面与编制信息表、结论摘要框、KPI 条、重复表头 `tblHeader` 与 `cantSplit` 表格、自动页码）与 `openpyxl`（主题表头、斑马纹、中英文双字节感知自动列宽、冻结表头、横向自适应打印）成套助手函数。
  - **后端模板配置落库、接口与办公生成注入（`0045_office_template_settings` + `office_templates.py` / `artifact_service.py` / `main.py`）**：新建 `control_office_settings` 单行配置表持久化全局默认风格（默认 `business_blue`）；新增管理接口 `GET /api/v1/admin/office-templates`（返回 3 套风格完整色板/字号/三格式版式规格及 `custom_upload_supported=False`）与 `PUT /api/v1/admin/office-templates/default`；`ArtifactService.code` 生成办公代码前自动读取持久化默认风格并向模型注入对应色板与 `eap_office_kit` 调用指引；共享契约 `@eap/contracts` 已重新生成。
  - **管理后台「办公模板」预置查看与默认切换页（`apps/admin/src/OfficeTemplatesPanel.tsx` / `catalog.ts` / `App.tsx`）**：在「能力集成」下新增懒加载「办公模板」页，直接组合 Ant Design 官方 `Card`、`Segmented`、`Tag`、`Drawer`、`Descriptions`、`Alert` 与 `Tooltip`，提供按 `全部格式 / PPT 演示 / Word 文档 / Excel 表格` 切换的实时色板版式缩略图、详情抽屉（三格式预览、字号体系、图表序列色与 `eap_office_kit` 接口清单）与一键「设为默认风格」（本轮不开放自定义母版上传）。
  - **验证**：全量 `pnpm check` 通过（前端 Vitest 122/122、桌面 6/6、API pytest 500/500 含新增 `test_office_templates.py` 6 项、RAG 11/11、契约/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；Playwright 桌面端 `tests/e2e/office-templates.spec.ts` 通过；重建 `sandbox` / `api` / `worker` / `mcp-knowledge` / `admin` 镜像并迁移至 `0045_office_template_settings`，通过 `scripts/verify-compose.ps1`；真实断网只读沙箱 `eap/sandbox:dev` 实测 `eap_office_kit` 生成 `business_blue` PPTX（31 KB → 51 KB PDF）、`executive_report` DOCX（39 KB → 28 KB PDF）与 `minimal_mono` XLSX（5.5 KB → 13.6 KB PDF）全链路一次通过；真实浏览器（`http://127.0.0.1:8080/?tab=office-templates`）验收通过 3 套预置卡片、格式分段预览、详情抽屉、切换「稳重汇报风」并整页刷新验证 PostgreSQL 持久化后切回「商务蓝」，控制台与 HTTP 报错均为 0。
- **第二批第 4 项 `V2-25` Chat 深色主题转正与 Admin/Chat 首屏按需分包优化已完成并完成真实浏览器端到端验收（IMP-116，提交 `68592d5`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **Chat 深色主题与无闪烁持久化（`apps/chat/src/lib/theme.ts` / `apps/chat/index.html` / `apps/chat/src/main.tsx` / `apps/chat/src/styles.css` / `settings-dialog.tsx` / `login-screen.tsx`）**：新增 `theme.ts` 主题管理模块（`localStorage` 键 `eap.chat.theme` 持久化、`useSyncExternalStore` 跨页签与 `prefers-color-scheme` 实时同步、动态更新 `html.dark`、`data-theme`、`colorScheme` 与 `<meta name="theme-color">`），并在 `index.html` 注入首屏绘制前同步初始化脚本消除重载白屏闪烁；补全 `styles.css` `.dark` 全量 Tailwind v4 `--color-*` 与语义 Token（低眩光双层深炭色侧栏/主画布与半透明细边线）；将「设置 → 通用 → 外观主题」由预留禁用态升级为可用 `radiogroup` 三态切换（`浅色 / 深色 / 跟随系统`），Admin 端保持浅色企业控制台风格不变。
  - **Admin 与 Chat `React.lazy` 按需懒加载与 Vite 8 Rolldown 拆包（`apps/admin/src/App.tsx` / `apps/admin/vite.config.ts` / `apps/chat/src/App.tsx` / `workspace-panel.tsx` / `workspace-panel-content.tsx` / `present-tool.aui.tsx` / `present-renderer.tsx` / `apps/chat/vite.config.ts`）**：Admin 端将 12 个管理面板全部改为 `React.lazy` + Ant Design `<Skeleton>` 占位并配置 `vendor-react / vendor-antd / vendor-antd-rc / vendor-markdown / vendor-icons` 缓存分包，主入口 JS 从 `1,887.01 kB` 降至 **`49.27 kB`**（gzip `17.51 kB`，**-97.4%**）；Chat 端按需懒加载 `SettingsDialog`、`ProjectDialog`、`DeleteProjectDialog`、`ProjectOverview*`、`WorkspaceContent`、`PresentRenderer` 与对话导出模块并拆分 vendor 缓存块，主入口 JS 从 `1,654.88 kB` 降至 **`501.21 kB`**（gzip `119.08 kB`，**-69.7%**）。同步将本地 `.agents/` 技能目录加入 `eslint.config.mjs` 与 `.prettierignore` 忽略清单。
  - **验证**：全量测试与静态检查通过（Vitest 21 文件 / 122 用例含新增 `theme.test.ts` 3 项、桌面 6/6、API pytest 494/494、RAG 11/11、根路径 `pnpm lint` / `pnpm format:check` / `pnpm contracts:check` / `pnpm typecheck` 全绿）；Playwright 桌面端 10/10 通过（含更新后的 `memories-settings.spec.ts` 深色切换与刷新持久化回归及 `projects-and-pins` / `foundation` / `web-sources`）；重建 `admin` / `chat` 容器并通过 `scripts/verify-compose.ps1`；真实浏览器端到端验收通过：Admin（`8080`）切换「模型库 / Agents / 知识库 / 回答反馈」懒加载零异常且维持浅色风格，Chat（`8081`）切换深色模式、重载保持深色、打开历史会话与懒加载右侧资料面板视觉对比度清晰，全程控制台 0 error、网络 0 个 404/5xx。
- **第二批第 3 项 `V2-24` ChatGPT 风格「项目文件夹」、会话置顶与可折叠分页历史侧栏已完成并完成真实浏览器端到端验收（IMP-115，提交 `7a0df00`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **后端项目模型、会话置顶与服务端分页搜索（`0044_chat_projects_and_pins` + `project_service.py` / `project_routes.py` / `store.py` / `session_routes.py` / `run_manager.py` / `chat_contract.py`）**：新建 `chat_projects` 表（单用户上限 50 个项目、8 组图标与 6 组色彩、可选描述与 8,000 字专属指令），为 `chat_sessions` 新增 `project_id`（外键 `ON DELETE SET NULL` 保证删项目安全保留全部历史对话）与 `pinned_at` 及部分索引；新增 `/api/v1/projects` 完整 CRUD（租户与用户隔离、`session_count` 统计排除已归档、`Cache-Control: no-store`）；扩展 `POST /api/v1/sessions` 支持 `project_id`、`PATCH /api/v1/sessions/{id}` 支持 `title` / `pinned` / `project_id` 精细更新（归档会话自动取消置顶）、`GET /api/v1/sessions` 支持 `limit` / `offset` / `q` 分页与转义 `ILIKE` 搜索（置顶优先排序、单请求 Agent 鉴权缓存）；`RunManager.execute` 将所属项目专属指令自动注入系统提示词；共享契约 `@eap/contracts` 已重新生成。
  - **Chat 前端官方原语集成与 ChatGPT 风格可折叠侧栏（`thread-list.aui.tsx` / `thread.aui.tsx` / `project-dialog.tsx` / `project-overview.tsx` / `project-visuals.tsx` / `project-icon-view.tsx` / `session-organization-context.tsx` / `useConversation.ts` / `App.tsx`）**：左侧栏对标 ChatGPT 改造为可折叠的「项目」「已置顶」「最近」「已归档」分区（标题右侧折叠箭头、展开态悬停显隐/折叠态常显 `>`），「最近」采用扁平时间序单行标题（移除 `今天/昨天/更早` 分组与右侧杂乱时间戳），悬停展示一键置顶按钮（`[data-slot="eap_thread-list-item-quick-pin"]`）与 `...` 菜单（置顶/重命名/移至或移出项目/归档/删除），结合 `IntersectionObserver` 底部哨兵实现渐进渲染与远程 `limit=30&offset=...` 分页及防抖服务端搜索；通过 `<Thread />` 的 `Welcome` / `EmptyBelow` 插槽呈现「项目主页」（项目标题、可点击编辑专属指令栏、原生完整输入框及项目内对话列表），进入项目对话时顶栏展示可点击 `[图标] 项目名 / 会话标题` 面包屑无刷新返回项目主页。
  - **验证**：全量 `pnpm check` 通过（前端 Vitest 119/119 含 `project-visuals.test.ts`、桌面 6/6、API pytest 494/494 含 `test_projects_and_pins.py` 6 项专项测试、RAG 11/11、契约/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；Playwright 桌面回归 5/5 通过（`projects-and-pins.spec.ts` 覆盖项目全链路、面包屑、删项目保会话、可折叠 `最近`、hover 一键置顶与 `limit=30&offset=30` 哨兵分页 + `web-sources.spec.ts`）；重建 `api` / `worker` / `mcp-knowledge` / `chat` 并通过 `scripts/verify-compose.ps1` 与 `0044_chat_projects_and_pins` 迁移校验；真实浏览器（`http://127.0.0.1:8081`）与真实 DeepSeek 端到端实测通过：项目专属指令（`【FIN-Q4-2026】`）注入生效、面包屑无刷新返回项目主页、删项目安全保留对话、可折叠「项目 / 已置顶 / 最近」分区、hover 一键置顶/取消置顶与折叠展开，全程零控制台与 HTTP 5xx 报错。
- **第二批第 2 项 `V2-23` 聊天临时附件进阶（Word/PDF 全量内嵌图提取 + 扫描件 PDF 视觉直读 + 严格 2 层视觉模型查找）已完成并完成真实浏览器端到端验收（IMP-114，提交 `e67665c`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **后端全量内嵌图提取与扫描页渲染（`0043_attachment_visual_parsing` + `attachment_parser.py` / `attachment_service.py` / `run_manager.py` / `chat_contract.py`）**：为 `chat_attachments` 新增 `embedded_image_count`、`scanned_page_count`、`is_scanned_pdf`、`vision_status` 与 `vision_model_name` 列，引入纯 wheel 的 `Pillow` 与 `pypdfium2`。解析 DOCX（正文段落 + 表格单元格内 DrawingML/VML 图片）与 PDF（文字页内嵌图 + 低文字扫描页 PDFium 渲染，自动跳过空白页）时，过滤 `<64px` 小图标、按 SHA-256 去重重复图并过滤跨页重复水印底图，**不设 4 张截断**（单附件安全上限 50 张），在原始段落/表格/页码位置准确落位 `[图片 #N]` 锚点并将标准化图像存入附件隔离 `visuals/` 目录（随附件级联清理）。
  - **严格 2 层视觉模型查找与并发视觉转写缓存**：`AttachmentService.resolve_vision_model` 严格按「① 后台默认视觉解析模型（`V2-26` `vision` 槽位）→ ② 当前对话模型（仅 `vision=True`）」2 层查找，绝不盲选无关模型；纯扫描件 PDF 在第 1/2 层均无视觉模型时于发送前拦截返回 422 中文引导，混合文字文档则保留正文并温和标注未解析锚点。运行期以 `asyncio.Semaphore(4)` 并发调用视觉模型（`thinking=False`、图片置前单条多模态消息、检测 VLM 假阴性“未检测到图像”拒答自动重试、单图容错）将转写内容原位替换 `[图片 #N]` 并写回数据库，后续追问/重生成零重复调用；运行过程实时推送视觉解析进度提示，共享契约 `@eap/contracts` 已同步重新生成。
  - **Chat 前端角标提示（`attachmentAdapter.ts` / `attachment.aui.tsx`）**：上传完成即登记 `localId` 别名元数据，在输入栏与消息历史文档卡片紧凑展示 `含 N 图` 或 `扫描件 N 页` 角标及悬停说明。
  - **验证**：全量 `pnpm check` 通过（前端 Vitest 117/117、桌面 6/6、API pytest 488/488 含 `test_attachments.py` 11 项离线专项测试、RAG 11/11、契约/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；重建 `api` / `worker` / `mcp-knowledge` / `chat` 并通过 `scripts/verify-compose.ps1` 与 `0043_attachment_visual_parsing` 迁移校验；真实浏览器（`http://127.0.0.1:8081`）与真实模型（默认 `deepseek` + 后台第 1 层默认视觉模型 `zai-org/GLM-5.3-Flash`）端到端实测通过：① 上传含 5 张区域 KPI 图 + 1 张 `32×32` 小图标的 Word 文档，角标准确显示 `含 5 图`，5/5 大区（含第 5 张图 `西北大区 145万/71单/周凯`）与总营收 `1400 万元` 100% 精准汇总；② 上传 2 页纯图片无文字层扫描件 PDF，角标显示 `扫描件 2 页`，13 秒完成直读并 6/6 精准提取两页全部单据编号、供应商、金额、质保期、负责人与备注码，全程零控制台与 HTTP 5xx 报错。
- **第二批第 1 项 `V2-26` 后端统一 `models.dev` 能力源、全端严格能力过滤与默认模型 PostgreSQL 持久化已完成并完成真实浏览器端到端验收（IMP-113，提交 `a7358a1`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **后端唯一能力源与默认模型持久化（`0042_model_catalog_and_defaults` + `model_catalog.py` / `control_models.py` / `model_probe.py` / `compaction_service.py` / `run_manager.py` / `knowledge_engine.py`）**：新建 `control_system_default_models`（持久化 `llm` / `vision` / `embedding` / `rerank` 四槽位系统默认模型）与 `control_model_catalog_cache`（持久化 `https://models.dev/api.json` 规范化快照）；新增 `GET/PUT /api/v1/admin/models/defaults`（后端严格校验视觉槽位要求 `vision=True`、各槽位用途严格匹配且模型已启用）、`GET /api/v1/admin/models/catalog/status`、`GET /api/v1/admin/models/catalog/lookup` 与 `POST /api/v1/admin/models/catalog/sync`（同步最新 `models.dev` 快照并自动回填既有模型中为 `NULL` 的能力字段，不覆盖管理员显式配置）；模型新建/编辑保存时自动落库能力字段（彻底修复旧版 `vision: null` 导致管理后台显示支持但聊天端拒图的不一致），且严格不做基于模型名称前缀/关键词的启发式猜测；`CompactionService` 与 `RunManager` 辅助任务（摘要压缩与记忆提炼）优先使用后台持久化的系统默认 `llm` 模型并在未配置时无感回退至会话模型；`knowledge_engine.chat_provider(..., require_vision=True)` 收紧为无条件要求 `vision=True`；共享契约 `@eap/contracts` 已重新生成。
  - **Admin 前端彻底卸载 `model-bank` 与全入口严格能力过滤（`package.json` / `providerCatalog.ts` / `knowledgeConfig.ts` / `ModelSelector.tsx` / `ModelsPanel.tsx` / `KnowledgeWizard.tsx` / `App.tsx`）**：彻底移除 `model-bank` 依赖及前端全部模型名/前缀猜测代码，所有模型能力识别与展示均以服务端 `models.dev` 能力源与落库配置为准；`filterModelsByPurpose` 与所有 `DifyModelSelector` 入口严格按 `purpose` 与 `requireVision` 过滤（视觉、Embedding、Rerank 与推理选择器互不混入）；「模型库」顶栏新增「同步能力库」一键同步按钮与同步状态提示，「默认模型设置」弹窗升级为四槽位并持久化至服务端，模型新建/编辑抽屉实时查询服务端 `catalog/lookup`。
  - **验证**：全量 `pnpm check` 通过（前端 Vitest 117/117、桌面 6/6、API pytest 483/483 含新增 `test_model_catalog_and_defaults.py` 7 项专项测试、RAG 11/11、契约/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；重建 `api` / `worker` / `mcp-knowledge` / `admin`（Admin 主包因卸载 `model-bank` 显著缩减至 `1.89 MB`）并通过 `scripts/verify-compose.ps1` 与 `0042_model_catalog_and_defaults` 迁移核验；真实浏览器端到端验收（`http://127.0.0.1:8080/?tab=models`）实测连接真实 `models.dev` 同步 `324` 供应商 / `9662` 模型并自动回填 `deepseek-flash` 的 `1M` 上下文窗口、验证「默认模型设置」4 槽位严格能力过滤与刷新后 PostgreSQL 持久化恢复、核实新增模型抽屉对 `gpt-4o` / `deepseek-chat` 的实时后端能力识别，全程零控制台与 HTTP 报错。
- **V2 第 5 项 `V2-07` 对话高频微交互（编辑重发/重新生成/赞踩反馈/导出）、Grok 风轻量操作栏与管理后台只读反馈台账已完成并完成真实浏览器端到端验收（IMP-112，提交 `3a0e121`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **后端线性回退覆盖、与 `V2-05` 摘要联动失效及反馈服务（`0041_chat_interactions_feedback` + `feedback_service.py` / `feedback_routes.py` / `run_store.py` / `run_manager.py` / `run_routes.py` / `session_routes.py`）**：为 `chat_runs` 与 `chat_messages` 新增 `superseded_at` 软覆盖时间戳与部分索引，并新建 `message_feedback` 表（唯一键 `(run_id, tenant_id, user_id)`）。`POST /api/v1/sessions/{session_id}/runs` 扩展互斥可选参数 `edit_message_id` 与 `regenerate_run_id`：在同事务内校验无活跃运行、将自回退锚点起的后续消息与 Run 统一标记 `superseded_at`、自动复用历史附件并调用 `ContextCompactionService.invalidate(conn, session_id, from_created_at=pivot_at)` 联动失效过期滚动摘要。新增 `PUT/DELETE /api/v1/runs/{run_id}/feedback`（支持 `positive`/`negative`、原因标签与补充说明，提问/回答摘要经 `redact()` 自动脱敏，由点踩切回点赞时自动清空原因说明）与管理员只读接口 `GET /api/v1/admin/feedback`（支持按租户、评价、关键字分页筛选并返回全量统计计数，`Cache-Control: no-store`）；`GET /api/v1/sessions/{session_id}` 同步返回 `feedback_by_run`；共享契约 `@eap/contracts` 已重新生成。
  - **Chat 前端官方原语集成、Grok 风紧凑操作栏与整段会话导出（`thread.aui.tsx` / `feedback-reason-bar.tsx` / `export-conversation.ts` / `transcript.ts` / `useConversation.ts` / `App.tsx`）**：直接复用 assistant-ui 官方 `EditComposer`、`ActionBarPrimitive.Reload`、`FeedbackPositive`、`FeedbackNegative` 与 `useExternalStoreRuntime` 的 `onEdit` / `onReload` / `adapters.feedback`，通过官方 `metadata.submittedFeedback` 驱动赞踩持久高亮与再次点击取消；点踩后在回答下方展开紧凑可选原因条（`不准确 / 答非所问 / 遗漏重点 / 格式欠佳 / 引用有误 / 其他` + 补充说明）；对标 Grok 精简回答底部操作栏为 4 个 `14px`（`strokeWidth=1.65`）细线条低对比度图标（`复制 / 有帮助 / 需改进 / 重新生成`），左对齐正文首字（`ps-[22px] pt-2`），仅最新一条回答常驻、历史回答与用户提问编辑铅笔图标改为悬停才淡入，并移除线性覆盖模式下多余的 `< 2 / 2 >` 分支切换器；顶栏新增「导出」菜单，支持整段对话导出为 Markdown（`.md`）或通过隐藏 `<iframe>` 打印保存为 PDF（自动包含早期压缩摘要与附件清单，并对所有原始文本做 HTML 转义防注入）。
  - **管理后台只读「回答反馈」台账（`FeedbackPanel.tsx` / `App.tsx`）**：在「组织与管理」下新增「回答反馈」页，直接组合 Ant Design 官方 `Table`、`Tag`、`Select`、`Input`、`Pagination`、`Drawer` 与 `Descriptions`，提供「全部 / 有帮助 / 需改进」统计快筛、租户与关键词查询及只读「回答反馈详情」抽屉。
  - **验证**：全量 `pnpm check` 通过（前端 Vitest 118/118 含新增 `export-conversation.test.tsx`、桌面 6/6、API pytest 476/476 含新增 `test_feedback_and_interactions.py`、RAG 11/11、契约/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；Playwright 桌面 8 项回归（含新增 `tests/e2e/interactions-feedback.spec.ts` Chat+Admin 双场景及 `compaction` / `memories-settings` / `foundation`）全部通过；重建 `api` / `worker` / `chat` / `admin` 并通过 `scripts/verify-compose.ps1`（数据库迁移至 `0041_chat_interactions_feedback`）；真实浏览器端到端实测覆盖 Chat（`8081`）Grok 风紧凑操作栏、重新生成、点踩原因标签提交、刷新持久化、Markdown 导出及 Admin（`8080`）只读反馈表与详情抽屉核验，零控制台与 HTTP 报错。至此，首批已定稿的 V2 五项蓝图（`V2-10`、`V2-01`、`V2-05`、`V2-06`、`V2-07`）已全部交付并完成真实环境验收。
- **V2 第 4 项 `V2-06` 跨会话个人记忆、统一设置弹窗与桌面 `AGENTS.md` 只读加载已完成并升级防抖批处理提炼（IMP-110 提交 `5ce0f4d`，IMP-111 提交 `05a523a`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **跨会话个人记忆与「显式即时 + 防抖批处理」提炼（`0040_user_memories` + `memory_service.py` / `memory_routes.py` / `run_manager.py`）**：新增 `user_memories`（唯一规范键索引与 100 条个人上限）及 `user_memory_settings`（总开关 `enabled` + 静默提炼开关 `auto_extract`），暴露 `/api/v1/memories` 全量 CRUD 与设置接口（统一附带 `Cache-Control: no-store`）。采用业界主流双通道提炼策略：显式「请记住/忘记」指令在当轮结束后立即异步落库，普通静默提炼改为**会话空闲防抖 60 秒或累计满 5 轮打包成 1 次** `thinking=False` 调用（短寒暄直接跳过），兼顾响应速度与 Token 成本；结合模型语义比对、规范键/近重复合并与数据库唯一索引实现三层去重并拦截敏感凭据；开启总开关时自动注入系统提示词；共享契约 `@eap/contracts` 已重新生成。
  - **左下角账户菜单与左右分栏「设置」弹窗（`threadlist-sidebar.aui.tsx` / `settings-dialog.tsx` / `ui/switch.tsx`）**：基于官方 shadcn `Popover`、`Dialog`、`Switch` 等原语将左下角用户区升级为账户弹出菜单（含「设置 / 个人记忆 / 退出登录」），左右分栏「设置」弹窗仅放真实功能——「通用」展示当前账号信息并预留深色/跟随系统主题位（浅色默认、其余标明「即将支持」），「个人记忆」支持总开关/自动提炼开关、手动添加、内联编辑、单条删除与二次确认清空全部，桌面模式下自动展示「项目规范」只读视图。
  - **桌面本地工作区只读加载 `AGENTS.md`（`workspace-files.mjs` / `main.mjs` / `preload.cjs` / `workspace.py` / `workspace_routes.py` / `desktop-workspace-controls.tsx`）**：新增安全只读加载器 `readWorkspaceProjectRules`（拒绝符号链接/硬链接/二进制，按 32 KiB / 8,000 字符上限截断），随租约注册及 `POST /api/v1/desktop-workspaces/{workspace_id}/rules` 同步至 Redis 临时键并在 `RunManager.execute` 注入只读项目规范（绝不写入知识库，租约释放即清理）；桌面底栏展示 `AGENTS.md` 胶囊且设置弹窗提供只读预览。
  - **验证**：全量 `pnpm check` 通过（前端 Vitest 116/116、桌面 6/6 含新增 `AGENTS.md` 只读截断单测、API pytest 472/472 含新增 `test_memories.py`、RAG 11/11、契约/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；Playwright 桌面 17 项回归（含新增 `tests/e2e/memories-settings.spec.ts` Web+桌面双场景及 `web-sources` / `artifact-preview` / `desktop-workspace` / `compaction` / `foundation`）全部通过；重建 `api` / `worker` / `chat` 并通过 `scripts/verify-compose.ps1`（数据库迁移至 `0040_user_memories`）；真实浏览器 + 真实 DeepSeek 端到端实测（`http://127.0.0.1:8081`）验证：手动添加 1 条项目记忆 + 会话 A 发送岗位与汇报偏好后后台自动提炼 2 条去重记忆 + 新建空会话 B 精准跨会话复述全部 3 项记忆并按偏好输出「核心结论 + Markdown 表格」，内联编辑与二次确认清空全部持久生效，零控制台与 HTTP 报错。
- **V2 第 3 项 `V2-05` 长对话滚动上下文压缩已完成并完成真实浏览器端到端验收（IMP-109，提交 `9542348`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **后端滚动摘要游标与非破坏持久化（`0039_context_compaction` + `compaction_service.py` / `run_store.py` / `run_manager.py` / `session_routes.py`）**：新增 `session_context_summaries` 表（按 `session_id` 级联删除，保留所有原始 `chat_messages` / `chat_runs` 零删除），以 `(summarized_until_created_at, summarized_until_run_id)` 复合游标实现增量滚动压缩并限制单批输入体积，绝不跳过未摘要轮次。后台在每轮 `succeeded` 后非阻塞评估阈值（自动模式达到 ≥8 轮或累计 ≥16,000 字时触发，保留最近原文窗口），复用当前会话模型并强制关闭深度思考（`thinking=False`、低温与 `tracing_context(enabled=False)`）；新增 `POST /api/v1/sessions/{session_id}/compact` 手动按需压缩（保留最近 2 轮原文），`GET /api/v1/sessions/{session_id}` 返回 `context_summary`；`RunManager.execute` 将结构化摘要注入系统提示并仅拉取游标之后的最近原文；同时预留 `ContextCompactionService.invalidate(conn, session_id, from_created_at=...)` 供后续 `V2-07` 编辑重发/重新生成联动失效摘要；共享契约 `@eap/contracts` 已重新生成。
  - **Chat 前端官方原语集成（`context-summary-divider.tsx` / `thread.aui.tsx` / `useConversation.ts` / `App.tsx`）**：基于官方 `CollapsibleRoot` / `CollapsibleTrigger` / `CollapsibleContent` 与 `GenerativeMarkdown` 在消息流精确游标位置（`run-${summarized_until_run_id}` 之后，无匹配时兜底置顶）渲染轻量可展开摘要分隔线（展示已压缩轮次、覆盖原文字符数、模型名、更新时间与「原始对话记录均完整保留」说明）；顶栏在「文件与资料」旁新增克制 `ghost` 按钮「压缩上下文」（≥3 轮展示，仅余 ≤2 轮未压缩时自动禁用防重复触发）；`run.finished` 后追加一次轻量延迟同步，自动拾取后台异步压缩结果。
  - **验证**：全量 `pnpm check` 通过（前端 Vitest 115/115、桌面 5/5、API pytest 466/466、RAG 11/11、契约/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；Playwright 桌面 7 项回归（含新增 `tests/e2e/compaction.spec.ts` 验证手动触发、精确 DOM 顺序、展开折叠、禁用态与刷新持久化）一次全过；重建 `api` / `worker` / `chat` 并通过 `scripts/verify-compose.ps1`（数据库迁移至 `0039_context_compaction`）；真实浏览器端到端实测（`http://127.0.0.1:8081` + 真实 DeepSeek）验证：4 轮对话后点击「压缩上下文」由 `deepseek-flash` 生成 310 字结构化摘要、分隔线精准落于第 2 轮与第 3 轮之间且 10 条原始消息完整保留、第 5 轮追问精准从压缩摘要复述第 1–2 轮四项核心事实（`星海-778`、`385 万元`、`林知远`、`2026 年 12 月 20 日`），刷新页面全部持久恢复，零控制台及 HTTP 异常。
- **V2 第 2 项 `V2-01` Chat 临时附件上传与截图粘贴已完成并完成真实浏览器全链路验收（IMP-108，提交 `4671169`，详见 [v2-roadmap.md](v2-roadmap.md)）**：
  - **后端轻量解析、存储与路由（`0038_chat_attachments` + `attachment_parser.py` / `attachment_service.py` / `attachment_routes.py`）**：新增 `chat_attachments` 表与受鉴权 `/api/v1/attachments`（上传/删除草稿/预览/下载，`Cache-Control: no-store`），同步将 Chat Nginx `client_max_body_size` 调至 `21m`。纯 `apps/api` 进程内轻量解析（不走 Docling）：图片（PNG/JPG/WebP/GIF，≤10 MB，魔数与宽高解析）、文字版 PDF（`pypdf`，≤20 MB，加密 PDF 返回 `attachment_encrypted_pdf`，无文字层纯扫描件即时返回 `422 attachment_scanned_pdf` 明确提示）、DOCX（`python-docx` 段落与表格）、XLSX/PPTX（安全 ZIP/XML 解析工作表、幻灯片正文与备注并拦截 XXE）、CSV/TSV/JSON/TXT/MD/YAML/XML/LOG。已发送附件随会话保留（删会话级联回收），未发送草稿 24h 自动清理；每条消息最多 6 个附件（其中图片最多 4 张）。
  - **视觉硬护栏与 `V2-10` 沙箱/办公直通**：`PublicAgentModel` 暴露 `vision` 能力标识，纯文本模型遇图在前后端均直接拦截提示切换视觉模型（不做自动切模）；视觉模型通过多模态 `HumanMessage` 直读原图且不向历史事件或长期历史回放膨胀 Base64。`AttachmentService.resolve_for_sandbox` 接入 `SandboxService.extra_input_resolver`、`recent_run_inputs` 接入 `ArtifactService`（同步放行 `runner.py` 全部可上传扩展名），实现上传 CSV/XLSX/文档直通 `run_python` 与办公生成沙箱；共享契约 `@eap/contracts` 已重新生成。
  - **Chat 前端官方原语集成（`attachmentAdapter.ts` / `attachment.aui.tsx` / `artifact-preview.tsx` / `workspace-context.tsx`）**：通过 `useExternalStoreRuntime` 的 `adapters.attachments` 启用 assistant-ui 官方 `+` 按钮、拖拽区、输入框 `Ctrl+V` 截图粘贴、上传进度/报错态、图片灯箱放大及历史消息回显（同时以捕获阶段保护桌面本地工作区拖拽 `@path` 零冲突）；非图片附件以紧凑文件卡展示文件名与体积，点击直接在右侧「文件与资料」侧栏预览或下载；模型选择器同步标注「支持图片与文档 / 纯文本推理」。
  - **验证**：全量 `pnpm check` 通过（前端 Vitest 113/113、桌面 5/5、API pytest 461/461、RAG 11/11、契约/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；Playwright 桌面 12 项回归（含新增 `tests/e2e/attachments.spec.ts` 及 `desktop-workspace` / `composer-layout` / `sandbox` / `foundation`）一次全过；重建 `sandbox-runner` / `api` / `worker` / `chat` 并通过 `scripts/verify-compose.ps1`（数据库已迁移至 `0038_chat_attachments`）；真实浏览器端到端实测（`http://127.0.0.1:8081` + 真实 DeepSeek + 真实 Docker 沙箱）验证：纯扫描件 PDF 即时 422 中文拦截提示、上传图片 `vision_card.png` 精准识别 `WO-9527` 与 `98.6%` 且刷新页面缩略图完整保留、上传 `q4_sales.csv` 直通 `run_python` 精确算出四大区 Q4 营收与订单并由 `present` 渲染对比看板、点击消息附件打开右侧栏预览原始 CSV，零残留沙箱容器。
  - **后续完善备忘**：当前 `V2-01` 采用 `apps/api` 轻量解析，仅提取文档中的文字、表格与幻灯片备注，暂不对**无文字层纯扫描件 PDF 执行 OCR**，也暂不提取 **Word / PDF 内嵌图片**交由视觉模型分析（若需识别文档配图可先截图粘贴直通视觉模型）；上述两项均已登记为后续专项完善项。
- **工具协作路由四层约束与后台 Tool Registry 详情抽屉完善已完成（IMP-107，提交 `cc4bd38`、`28e2901`）**：
  - **四层工具路由与沙箱产出硬护栏**：收紧 `builtin:run_python`（升级至 `v2`，`present v3` 与办公工具 `v2` 版本保持不变零破坏）工具描述，去除 `python-docx`/`python-pptx` 诱导并明确分工；在 `agent_runtime.py` 动态按实际绑定工具拼装 `tool_routing_guidance`（已绑 `present` 时常规折线/柱状/面积/KPI 看板在沙箱算完后交 `present` 交互渲染且不重复画 PNG，未绑 `present` 时自动回退；专业统计图或明确图片导出走 `run_python`；正式 Word/PPT 统一走 `create_document`/`create_presentation`）；在 `python_collect.py`、`runner.py`、`sandbox_contract.py` 与 `sandbox_service.py` 同步收紧 `run_python` 输出白名单为 `png/jpg/jpeg/webp/csv/xlsx/json/txt/md`（保留 `docx/pptx/pdf` 只读输入），拦截文档输出时在 `stderr` 返回精准纠偏提示引导模型改用对应办公工具。
  - **管理后台 Tool Registry 增强（`ToolsPanel.tsx` / `toolSchema.ts` / `control_tools.py`）**：卡片保持清爽紧凑（不堆砌大段说明文字），支持整卡点击（沿用 `.eap-resource-card-open` 与 Ant Design 官方组件）打开「工具详情 Drawer」，完整展示工具 ID、模型调用名、来源、版本、模型可见说明（可复制）、管理备注、结构化输入参数表与折叠原始 JSON Schema；编辑抽屉下方补充只读「工具定义参考」区，后台搜索同时覆盖工具说明字段。
  - **验证**：全量 `pnpm check` 通过（前端 110 项、桌面 5 项、API 455 项、RAG 11 项、契约/lint/format/typecheck/Ruff/Pyright 全绿）；重建 `sandbox` / `sandbox-runner` / `api` / `worker` / `admin` 并通过 `scripts/verify-compose.ps1`；真实 Docker 沙箱实测确认拦截 `.docx`/`.pptx` 并返回纠偏提示且零残留容器；Playwright `sandbox.spec.ts` 通过；真实浏览器端到端实测验证 Admin Tool Registry 卡片/详情/编辑抽屉、发布 `通用Agent` v7，以及 Chat 端真实 DeepSeek 3 个核心场景全部精准命中预期路由（场景 A 常规柱状+KPI 仅调用 `present`；场景 B 60 样本 Pearson 相关性热力图调用 `run_python` 导出无乱码中文 PNG；场景 C 营收计算 + 3 页 PPT 协作调用 `run_python` 导 CSV + `create_presentation` 提交后台任务）。
- **移除默认 `mcp-mock` 演示容器（IMP-106，提交 `688fe97`）**：将早期模拟 MES 演示服务 `mcp-mock` 移入可选 `demo` profile，解除 `api` / `worker` 的默认强依赖与 `EAP_MCP_URL` 硬编码，保留真实知识检索入口 `mcp-knowledge`；本地常驻容器精简至 9 个并通过 `scripts/verify-compose.ps1`。
- **统一沙箱服务与镜像更名收口已完成（IMP-105，提交 `d1a6f03`）**：按负责人确认将原办公专属命名统一重构为通用沙箱命名——Compose 服务 `artifact-runner` → **`sandbox-runner`**（镜像 `eap/sandbox-runner:dev`）、沙箱镜像 `office-sandbox` → **`sandbox`**（镜像 `eap/sandbox:dev`）、隔离内网 `artifact-control` → **`sandbox-control`**、动态容器名 `eap-office-<UUID>` → **`eap-sandbox-<UUID>`**（标签 `eap.sandbox-runner`，启动时兼容清理旧标签容器），兼容保留原有 `.env` 的 `EAP_ARTIFACT_RUNNER_TOKEN` 与旧 profile；同步更新 `scripts/init-artifacts.ps1`、`scripts/verify-compose.ps1` 并完成容器切换、健康检查与真实 Python 沙箱复测。
- **V2 路线定稿与第 1 项 `V2-10` 统一沙箱与受控 Python 数据分析工具已完成并完成真实浏览器端到端验收**（IMP-104，提交 `cca7636`，详见 [v2-roadmap.md](v2-roadmap.md)）：
  - **统一沙箱底座（`infra/artifacts/` + `compose.yaml`）**：将现有 `artifact-runner` 升级为统一断网 Docker 沙箱 Runner（可配置并发槽位 `EAP_ARTIFACT_RUNNER_SLOTS`，默认 3；支持 `mode="office"` 与新增 `mode="python"`；单次执行即毁 + 文件接力；严格保持 `--network=none`、非 root `10001`、只读根文件系统、`cap_drop=ALL`、`no-new-privileges` 与资源硬限）。镜像 `eap/office-sandbox:dev` 预装锁定哈希的 `numpy / pandas / matplotlib / seaborn / scipy / pypdf` 与既有办公库及中文字体（修正 Debian `NotoSansCJK-Regular.ttc` 在 Matplotlib 中的注册族名 `Noto Sans CJK JP`，确保首次无 `rcParams` 绘图即零警告正确渲染中文）。
  - **后端服务与契约（`0037_sandbox_files` + `sandbox_contract.py` / `sandbox_service.py` / `sandbox_routes.py`）**：在管理后台注册内置工具 `builtin:run_python`（「Python 数据分析沙箱」）；支持从本会话既有沙箱产出与办公产物挂载只读输入到 `/work/inputs/`（并预留 `extra_input_resolver` 直通下一项 `V2-01` 上传附件）；对 `/work/outputs/` 产出执行严格魔数/PDF 活动动作/OOXML 安全校验与个人配额控制后落盘 `sandbox_files` 并通过受鉴权 `/api/v1/sandbox/files/{id}/download|content` 提供 `no-store` 访问；同时升级 `ArtifactService`，办公生成自动挂载本轮沙箱产出文件并告知可用数据分析库，零破坏现有办公工具 v1 绑定；共享契约 `@eap/contracts` 已同步重新生成。
  - **Chat 前端与桌面端（`sandbox-tool.aui.tsx` / `artifact-preview.tsx` / `apps/desktop/main.mjs`）**：严格复用 assistant-ui 官方 `makeAssistantToolUI`、`ImageZoom`/`ImagePreview`、`ArtifactCard`、`File` 与 shadcn `Button`；仅在产出图片或文件时在正文展示内嵌图表与文件卡片（纯计算留在 `RunActivity`），并统一登记到右侧「文件与资料」支持图片/CSV/JSON/PDF/文本侧栏预览；桌面端 `eap:save-artifact` 放行同源 `/api/v1/sandbox/files/{id}/download`，支持沙箱图表/数据一键保存到本地工作区。
  - **验证**：全量 `pnpm check` 通过（前端 109 项、桌面 5 项、API 453 项、RAG 11 项、契约一致性/ESLint/Prettier/TypeScript/Ruff/Pyright 全绿）；Playwright 桌面 19 项回归（含新增 `sandbox.spec.ts` 及同步补齐 `artifacts.spec.ts` 事件时间戳与错误体）全部通过；真实 Docker 沙箱集成实测覆盖 `pandas` 统计、`matplotlib` 首次零警告中文绘图、断网拦截、跨容器文件接力、`ZeroDivisionError` 报错回传自修复、既有 Office 流水线无回归与零残留容器；真实浏览器端到端验收覆盖 Admin（`8080`）绑定 `Python 数据分析沙箱` 发布至 `通用Agent` v6 → Chat（`8081`）真实 DeepSeek 调用 `run_python` 绘图与产出 `dept_revenue.csv` → 正文中文图表渲染与右侧 CSV 预览全通，无控制台及网络错误。
  - **后续完善备忘（V2-01 讨论已确认）**：下一项 `V2-01` 聊天临时附件采用 `apps/api` 轻量解析（不走 Docling），纯扫描件（无文字层图片型 PDF）首版暂不提供 OCR，将明确提示用户并留作后续专项完善项。
- Chat 与管理后台登录页已按负责人选定的「风格 A · 极净留白」1:1 落地并统一主题色主按钮（IMP-102 提交 `dc5c0b8`，IMP-103 提交 `01a15c3`）：移除分栏与功能宣传语，统一为纯净瓷白底（顶部极轻 `#1952e6` 环境微光）+ 居中 44px 品牌 Logo、克制标题与精简居中表单；Chat 与 Admin 登录主按钮、输入框聚焦环及勾选框均统一采用企好AI 主题蓝 `#1952e6`，桌面与移动端视觉与语义保持统一，保留自动租户识别、多租户胶囊与记住密码。前端 107 项单测与 `foundation.spec.ts` 桌面/移动 6 项回归全部通过并核对截图。
- 品牌更名「企好AI」与内部试用前 4 项桌面端打磨已完成（IMP-099 提交 `74780b7`，IMP-100 提交 `e3a6043`）：
  - 全端（Chat / Admin / Electron 桌面端）更换为用户提供的蓝色圆角品牌 Logo，并将产品名称统一为「企好AI」（提供多分辨率 `apps/desktop/assets/icon.ico` 与 `icon.png` 及一键内网打包脚本 `scripts/build-desktop.ps1`）。
  - 补齐纯本地 `.pptx` 逐页文字、表格与演讲备注解析（覆盖 `workspace_read`、`workspace_search` 与右侧工作区速览，零外部依赖）。
  - 补齐本地文件变更快照与右侧「变更 N」面板一键撤销（`undoWorkspaceChange` 覆盖新建/编辑/覆写/重命名/删除安全回滚）。
  - 补齐本地目录实时监听（`fs.watch` 250ms 防抖自动刷新）与拖拽文件引用（支持从右侧工作区或 Windows 资源管理器拖入输入框自动插入 `@路径`），以及桌面壳能力声明与旧版桌面壳非静默升级提示。
- 桌面输入栏排版优化与办公产物自动落盘本地工作区已完成（IMP-098，提交 `bcdfbc5`）：根据真机试用反馈，将桌面端「云端/本地电脑 · 目录 · 三档权限」移至输入框圆角壳正下方的轻量无框底栏（`ComposerBelow` 槽位）并将聊天主列从 `44rem` 适度放宽至 `48rem`，消除输入框内控件拥挤与模型/发送按钮折行；新增 `eap:save-artifact` 受限 IPC（严格校验同源 `/api/v1/artifacts/{id}/download`、50 MB 上限、安全文件名清洗、原子排他写入及同名自动编号 `(1)`/`(2)`），桌面本地模式下云端办公沙箱生成的 `.docx`/`.xlsx`/`.pptx` 按方案 A 权限同步落盘（第 3 档自动保存、第 1/2 档经底部 `InteractionDock` 确认，历史文档仅提供「保存到工作区」按钮避免打扰），保存后在卡片展示「打开 / 定位」并自动刷新右侧「工作区」目录树，同时更新 `WORKSPACE_GUIDANCE` 避免模型误判。
- 右侧工作栏升级与桌面安装包构建已完成（IMP-097，提交 `123dbbe`）：升级 `workspace-context.tsx` 与 `workspace-panel.tsx`，新增 `local-file-explorer.tsx` 与 `local-file-preview.tsx`。Web 端保持「文件 / 网页 / 引用」原有交互与断言零回归；桌面本地模式下默认展示「工作区」本地文件树（面包屑、上级返回、实时文件名筛选、变更徽标、一键 `@path` 引用进输入框及资源管理器打开），按需预览本地 Markdown（渲染/源码切换与复制）、代码/JSON（带行号及格式化切换）、本地 Excel/CSV（多工作表只读表格）、本地 PDF（复用按需 `PdfReader` 与 Blob 释放）、本地图片（适应窗口/原始大小）与二进制系统打开兜底；会话产生本地文件改动时自动展示「变更 N」红绿 Diff 视图并支持一键跳转当前文件；同时打开 2 项及以上资料时顶部展示轻量 `tablist` 多页签条（最多 8 项）。`apps/desktop/electron-builder.config.mjs` 补充本地 `electronDist` 离线打包与 `@embedpdf` WASM `asarUnpack`。验证：`pnpm --filter chat build` 通过，Playwright 桌面 24 项回归（`desktop-workspace` 3 项、`artifact-preview` 3 项、`interaction-tools` 15 项、`web-sources` 3 项）全部通过并核对截图，Windows x64 未签名安装包 `apps/desktop/dist/EAP-Desktop-0.1.0-win-x64.exe`（约 137.8 MB）构建通过。
- 桌面本地工作区端到端闭环已完成（IMP-096，提交 `79c4599`）：Electron 主进程新增单实例锁、窗口尺寸与最近目录持久化、`preload.cjs` 受限桥接、长轮询接单与审批心跳，以及本地文件执行器与解析器（复用 `@embedpdf/engine` WASM 本地解析文本型 PDF、纯 Node ZIP 解析 DOCX 标题/表格与 XLSX 多工作表、Electron `nativeImage` 压缩本地图片走 Vision，保留目录穿越/符号链接/硬链接/凭据文件/Windows 保留名拦截）。Chat 复用同一套 UI，仅在桌面端左下角显示「云端 / 本地电脑」切换，本地模式下始终显示目录胶囊与方案 A 三档权限（默认第 2 档「写入确认」），审批直接复用 `InteractionDock` 在底部内嵌展示红绿 Diff 预览。`pnpm --filter @eap/desktop test` 3 项本地解析与三档权限测试、前端 106 项单测及 `tests/e2e/desktop-workspace.spec.ts` 2 项桌面回归全部通过。
- 桌面本地工作区后端闭环已完成（IMP-095，提交 `8b46f93`）：在管理后台登记单一内置工具集 `builtin:local_workspace`（「本地工作区」），运行时仅在桌面会话绑定有效本地工作区时展开为 5 个原子工具（`workspace_list`、`workspace_search`、`workspace_read`、`workspace_edit`、`workspace_write`）。新增基于 Redis 短期租约、长轮询 `BLPOP` 与心跳续期的 `WorkspaceBroker` 及 `/api/v1/desktop-workspaces` 路由；放宽本地文件操作超时避免人工审批超时；支持 Vision 模型查看本地图片（图片经内部视觉消息注入，不膨胀事件与 Checkpoint）；在 `tool.completed` 持久化受控 `workspace_change` 变更与 Diff 供右侧工作栏展示。共享契约已同步生成，后端新增 6 项专项单测。
- 底部交互暂停卡片 UI 已完成重构（IMP-094，提交 `253bad8`）：抽离统一的 `InteractionDock` 底部浮层容器（后续复用至本地工作区文件操作审批），升级 `QuestionFlow`、`OptionList` 与 `ElicitationForm` 视觉层次，采用紧凑主题标签、分段题号切换、无框序号选项行与品牌浅蓝选中态，新增数字键快选与 `Ctrl+Enter` 确认，保留既有可访问性语义、多行自定义输入换行及窄屏滚动约束。前端 104 项单测与 `tests/e2e/interaction-tools.spec.ts` 15 项桌面回归全部通过。
- 原生 EAP 已退役权限分配、用量与积分、业务限额与限流、独立审计和 Run Trace（提交 `4631f50`）。已登录且启用的用户可以使用本租户内已启用且已发布的 Agent，角色用于人员分组。迁移与兼容规则见 [治理退役说明](phase-3-governance-design.md)。
- 桌面端技术方案已定型并归档（2026-11-20，基线提交 `93355e9`）：放弃直接适配 DSH / ZCode 上游客户端，沿用 EAP Chat 一套 UI 打包 Electron 桌面端，采用「服务端 Deep Agents + Electron 本机执行器」架构。后台登记单一工具集 `builtin:local_workspace`，运行时展开为 5 个原子文件工具，本地解析 PDF/DOCX/XLSX 并支持 Vision 图片读取；输入框左下角提供「云端 / 本地电脑」切换，本地模式下始终显示目录与三档权限（方案 A，默认第 2 档「写入确认」）。随后按「① 优化底部交互暂停卡 UI → ② 桌面端本地工作区闭环 → ③ 右侧工作栏升级」顺序推进，详见 [桌面端与本地工作区方案](desktop-workspace-design.md)。
- `pnpm check` 通过，包含前端 103 项、API 440 项和 RAG 11 项。控制台 5 项 Playwright 用例通过，隔离 PostgreSQL 验证了迁移往返、身份目录、知识 MCP 和交互工具。已重建本地服务，9 个容器健康，Admin、Chat 和 API 就绪接口返回 200，已退役的查询接口返回 404。
- 接续 IMP-089 至 IMP-092 的未提交改动，完成一次本地门禁复核。共享 API 契约生成一致，ESLint、Prettier、TypeScript、前端 107 项测试、API 453 项测试、RAG 11 项测试、Ruff 与 Pyright 全部通过。
- Playwright 已通过知识库工作台的任务阶段、重试、排名分数与发布回归（桌面 1 项，移动端按既定范围跳过），以及 Chat 的推理模型切换、联网开关、流式知识引用、表格渲染、图片预览和撤权回归（桌面 5 项，移动端按既定范围跳过）。
- 本轮未修改现有业务语义，也未把 `run2.json`、`sse-probe2.txt` 等工作区临时文件纳入提交。模型用途、视觉模型候选、Agent 多模型、知识库图片描述与来源展示继续沿用已记录的接口和迁移。

## 当前状态

- 线上七页 PPT 生成已恢复（2026-11-20）。实际重试复现了 8,192 token 截断，PPT 生成现复用版式代码，并在截断后使用剩余次数重写完整程序。线上从 `c7f63c0` 单独更新 API 和 Worker，七页销售趋势演示在第三次尝试生成成功，用时约 63 秒。已核对可编辑表格、原生折线图与柱状图、七页 PDF、缩略图及下载校验。演示账号余额恢复至默认的 100 积分。原失败任务的具体校验诊断未留存。 [办公文件](office-artifacts.md)

- 本地库已升级到 `0036_retire_role_grants`，切换前比对了会话、消息、Run、人员、角色关系、Agent、知识库和产物数量。原数据库保存在同一 PostgreSQL 实例的 `eap_before_governance_20261120_114956`。代码改动留在当前工作区。
- Windows x64 桌面试用包已生成（2026-11-19），复用现有 EAP Chat，连接同一个后台。打包后的程序已验证真实 Chat 登录页及会话 API、模拟 Agent 目录及模型切换，现有 Web 模型切换回归通过。试用包尚未签名，待真实账号与推理验收。第二步的本地工作区、文件操作和三档权限已纳入方案，拟由现有 Run Worker 调用 Electron 主进程的本机文件工具。[桌面端方案](desktop-workspace-design.md)

- Agent 多推理模型已验证（2026-11-18，IMP-092）。后台的默认模型和可切换模型复用同一模型选择器，后者支持连续勾选和移除已选标签。Chat 在输入框右下角切换下一轮使用的模型，真实 DeepSeek 到 Qwen 追问验证会话上下文延续。`pnpm check` 与浏览器回归通过，本地服务已更新至 `0034_agent_models`，Admin 已更新选择器。当前改动未提交。

- Chat 历史回答的实物图片引用已修复（2026-11-18，IMP-091）。Chat 用同一条回答的检索记录恢复误加 `https://knowledge` 的引用，点击后可在侧栏查看并放大原图。已更新本地 Chat 与后端容器，通过 `pnpm check`、桌面浏览器回归及 AC37 历史会话验证。当前改动未提交。

- 模型库已支持模型推理、Embedding、Rerank 三种用途（2026-11-18，IMP-090）。发现和新建模型复用供应商声明及 `model-bank` 自动归类，可在模型配置中修正。前端按用途筛选，图片描述还要求支持图片输入。后端校验已登记用途的绑定。`pnpm check`、真实三类模型连通性、PostgreSQL 绑定回归及桌面浏览器回归通过，本地 Admin 和 API 已更新。当前改动未提交。

- 知识库工作台的处理反馈和 Chat 引用预览已更新（2026-11-18，IMP-089）。原三步向导展示排队、解析、图片描述张数、索引、旧发布版本和对应的任务重试。召回测试按评分类型展示排名或分数，Chat 引用侧栏支持表格和可关闭的原图预览。`pnpm check` 与两项桌面浏览器回归通过，本地 Admin、Chat、API、RAG 已更新。当前改动未提交。

- Chat 知识图片链接的预览关闭已修复并本地更新（2026-11-18，IMP-088）。负责人点击回答中的“示意图图片”后看到黑色背景，实际为链接直接导航到了原始图片地址。现将本地受控知识资产链接接入现有 shadcn/Radix Dialog 与官方 ImagePreview，提供关闭按钮、Esc、点击背景及关闭后焦点恢复。新增资产路径边界回归，拒绝外部地址、路径穿越和额外参数。四项桌面引用与网页来源回归通过，包含资料面板打开时三种关闭方式及聊天地址保持。前端 105 项单测、全仓 ESLint/Prettier 和 TypeScript 检查通过。Chat 镜像已重建且健康，在负责人当前真实会话中验证示意图正常加载、关闭按钮和 Esc 返回原聊天。截图保存在 `.local/citation-fix/knowledge-image-preview.png`。当前改动未提交。

- 知识发布的模型输出截断处理已完成本地验证（2026-11-17，IMP-087）。负责人上传的 15 页 AC37 手册已生成 26 个草稿分段，发布在 LightRAG 实体关系分析阶段失败。原适配层固定输出预算为 4096 token，失败分段独立复测输出达到 4084 token。现读取调用方预算，接口明确返回长度截断时加倍重试一次，持续截断和空响应返回独立错误码。SDK 重包装异常时保留安全原因，未完整生成的索引继续禁止发布。`pnpm check` 通过，前端 104 项、API 453 项、RAG 11 项。API/RAG 及共享 API 镜像的本地服务已更新，十个服务健康。负责人当前 26 个分段重新发布成功，耗时约 89.8 秒，额定功率查询首条命中参数表，急停按钮位置查询首条命中含原图的分段。历史错误合并了空内容与截断，旧日志无法细分，本次真实重试未触发截断分支，有限重试由离线回归验证。当前改动未提交。

- 图片知识首版已完成本地交付（2026-11-17，IMP-086，基线 `cb1eee4`）。沿用三步向导增加图片描述模型配置、原图预览与放大、描述编辑、分段关联和召回原图。Docling 提取图片，视觉模型生成文字描述，管理员修订后按现有分隔符规则分段并显式发布。15 页合成维修手册真实提取 5 张图片并生成描述，浏览器验证编辑、保存重分段、发布、语义召回、已发布分段图片、匿名访问拒绝，以及关闭视觉模型重新解析后的发布资产快照。该专项包含两次解析与一次发布，约 7.3 分钟。`pnpm check` 通过，前端 104 项、API 448 项、RAG 6 项。Chat 引用与网页来源 4 项浏览器回归通过。API/RAG/Admin/Chat 镜像构建通过，文档入口和使用方式见 [工作台契约](knowledge-workbench-api.md)。图片描述采用文本 Embedding 检索，复杂图片内容仍需核对模型描述。当前改动未提交。

- 表格文档能力已由负责人验证并收口（2026-11-17，IMP-082 至 IMP-085）。在原有三步向导中完成 PDF/DOCX 自动解析、可编辑 Markdown 与并排预览、按原有分隔符配置重新分段、显式发布和召回测试，左右配置与预览区支持调整宽度。已修复 Markdown 标题空块及 LightRAG 来源 ID 映射。迁移为 `0033_draft_chunk_size`，本地服务已更新。三步向导真实模型浏览器回归通过，覆盖编辑、发布、召回详情与再次导入，使用独立数据库并清理测试资源。图片接入作为下一项，复用已有 Docling 图片提取、资产接口和可选视觉描述，待完善现有页面的图片预览、描述编辑与召回展示。此次汇总提交通过 `git log -1 --oneline -- apps/admin/src/KnowledgeMarkdownEditor.tsx` 查询。

- LightRAG 正文命中后丢失来源的问题已修复（2026-11-17，IMP-085）。入库时 SDK 会清理文本首尾空白、HTML 转义与控制字符，EAP 此前按原始文本计算来源 ID，导致已存在的向量命中无法回连规范切片。新索引使用 SDK 相同的清理函数计算 ID，发布前核对 SDK 切片列表；既有索引通过 SDK 中实际文档、序号与内容哈希恢复来源，并继续由 API 校验租户和有效发布版本。`pnpm check` 通过，前端 103 项、API 447 项、RAG 3 项。RAG 容器已重建并健康。使用负责人当前已发布的两页表格 PDF、原有精排及 0.45 阈值，问题“日常保养计划是什么？”命中分段 04，精排约 0.9880；“液压油位检查”命中同一分段，约 0.9960。当前发布快照中的旧 `##` 空块仍保留，重新分段并发布后应用 IMP-084 修复。纳入本轮表格功能汇总提交。

- Markdown 标题分隔符空块已修复（2026-11-17，IMP-084）。将 `##` 设为分隔符时，原切片器在已识别的章节起点再次截断标题标记，生成内容只有两个井号的块，Markdown 渲染为空标题。现保护标题前缀，井号与标题正文一起保存，正文分隔符继续生效。同一份两页表格 PDF 实际重新解析后得到 7 块，零个标题标记空块。`pnpm check` 通过，前端 103 项、API 447 项、RAG 2 项。API 与 Worker 已更新，当前草稿点击“预览块”可重新生成分段。纳入本轮表格功能汇总提交。

- 知识草稿恢复原分隔符切片规则（2026-11-17，IMP-083）。Docling 生成可编辑 Markdown，首次解析和人工编辑后的重新分段均调用原有 `chunk_text`，分隔符、100 至 4000 字符上限、重叠及两项清洗配置全部生效。移除描述吸收与表格独立切片算法，RAG 服务负责解析，API 统一切片。两个预览/保存入口使用当前 Markdown，草稿及发布索引保存实际配置快照与 v4 指纹。`pnpm check` 通过，前端 103 项、API 441 项、RAG 2 项。隔离数据库实际上传同一份表格 PDF，默认 9 块，删除说明与表格间空行后 8 块，100/25 长度与重叠设置得到 24 块，结果逐条匹配原预览接口。浏览器验证左侧预览使用当前编辑、清洗仅应用于切片、发布完成及再次编辑保留原文，发布内容与预览一致。API、Worker、Admin、RAG 已更新，迁移为 `0033_draft_chunk_size`。纳入本轮表格功能汇总提交。

- 知识库三步向导已接入结构化草稿流程（2026-11-17，IMP-082）。在原界面基础上，第二步右侧新增分段预览 / 解析文档 / 原文件三个页签：解析文档提供 Markdown 编辑与实时并排预览；原文件页签提供原件入口，PDF 使用浏览器内嵌预览，DOCX 由浏览器打开或下载。结构化文档固定通用分段、高质量索引、语义检索，左侧对应隐藏父子分段、经济与倒排、全文/混合检索等不适用选项。第三步发布后轮询文档状态，索引成功/失败实时显示。文档列表对有草稿的文档新增「编辑文档」入口，直接进入第二步继续调整。原结构化切片随后按 IMP-083 改回原有分隔符规则。`pnpm check` 通过，前端 101 项、API 433 项、RAG 4 项，API/RAG/Admin 镜像重建，十个容器健康。真实 API 闭环验收通过，AC37 手册新增章节、保存重分段、发布和检索命中新内容。纳入本轮表格功能汇总提交。

- 知识库 Admin 界面按负责人要求恢复至 `f74990c` 的展示与交互（2026-11-17，IMP-081）。恢复原有三步导入向导、左右配置与预览布局、分段详情、知识库设置及上传入口，移除本次新增的文档处理工作台与 Admin PDF 阅读器依赖。Admin 跟踪文件与历史版本一致，`pnpm check` 通过，原有四项知识库浏览器回归通过，Admin 镜像重建并启动健康，后台、Chat 与 API 健康接口均返回 200。后台页面重新使用原有上传、预览和索引接口，结构化草稿的 Admin 入口待重新讨论后接入。后续开发必须以负责人已调整的原界面为基础。提交通过 `git log -1 --oneline -- apps/admin/src/KnowledgeWizard.tsx` 查询。

- Docling + LightRAG 知识库工作流已完成本地交付（2026-11-17，IMP-080）。新增独立 RAG 服务、结构化草稿、版本化发布、原文和图片访问及 Admin 编辑工作台，打通上传、自动解析与切片、原文/解析预览、修改调整、发布入库和访问测试。切片使用结构与长度规则，大表分组重复表头，视觉模型描述图片，LightRAG 提供索引和证据，由 Deep Agents 完成回答。真实模型端到端验收通过，15 页手册包含 13 张表格、5 个图片区域、56 个切片，覆盖 OCR、人工编辑、发布换版、纯语义/混合检索、服务重启、角色到 Agent 授权、原文图片访问、撤权及删除清理。`pnpm check` 通过，前端 101 项、API 432 项、RAG 4 项，生产构建及 7 项 Chat 引用/阅读器回归通过。旧知识库真实 PostgreSQL 合同与迁移往返通过，补测 DOCX 表格与图片解析。迁移为 `0032_structured_knowledge`，本地十个容器健康。RAG 设置 2 CPU、4 GiB 上限，本轮解析峰值约 2.40 GiB，无 OOM。首版使用单 API 知识调度循环、单 RAG 进程和本地持久索引，DOCX 原文通过打开文件查看，复杂企业资料与生产联合负载继续评测。接口与部署见 [工作台契约](knowledge-workbench-api.md) 和 [开发说明](development.md)。提交通过 `git log -1 --oneline -- apps/rag/src/eap_rag/engine.py` 查询。

- Docling + 新版 LightRAG 视觉补测已完成（2026-11-16，IMP-079）。沿用同一份 15 页 AC37 手册、32 题和三个模型，复用实际 Docling JSON 与原图，通过上游 IR/sidecar 和原生图片/表格分析入库。完成 32 条文字回答及六条检索资产回连后的视觉回答，两种路径均达到核心答案 32/32，图片题 6/6、扫描题 3/3，与原 RAG-Anything 在本题集持平。入库实测 190.586 秒，另计历史 CPU 解析 113.328 秒，122 次 Embedding 请求处理 967 条文本，原 RAG-Anything 为 653 次请求、702 条文本，请求量不能直接换算费用。发现照片误判冷水机、续表局部最低价扩展到全表、额外缺失声明和来源映射问题。docling-serve、REST 与生产数据库继续待验，详见 [补测结果](rag-complex-manual-evaluation-2026-11-16.md)。

- 多模态 RAG 第二轮复杂手册评估已完成（2026-11-16，IMP-078）。生成 15 页 AC37 合成维修手册与独立 32 题，包含产品图、合并单元格、跨页续表和扫描记录。三组共 96 次真实生成回答，人工复核核心答案为 RAG-Anything 多模态 32/32、Docling + 新版 LightRAG 文字/图谱 28/32、EAP 实际解析/切片的内存语义对照 24/32。多模态另发现引用错页、额外资料缺失声明和部件身份推断。Linux 2 CPU、3 GiB 解析成功，约 175 秒、峰值约 2.88 GiB；默认与低内存配置的 2 GiB 均 OOM。识别 13 张表、5 个图片区域，七组合并关系保留六组。RAG-Anything 本次完整入库约 495 秒，653 次 Embedding，请求量与图谱收益需收敛。框架 SDK/文字对照与生产全链路范围分别记录，详见 [第二轮评估](rag-complex-manual-evaluation-2026-11-16.md)。

- 多模态 RAG 框架首轮基础评估已完成（2026-11-16，IMP-077，基线 `f74990c`）。独立拉取 Docling、RAG-Anything 和 LightRAG，使用 CPU 解析中文表格、扫描页、上游图片 PDF 与现有 Markdown。Docling 保存表格结构、图片和来源位置，扫描件 OCR 通过。LightRAG 1.5.8 SDK 在真实 DeepSeek 和 Qwen 下各通过九项入库、证据检索、workspace 隔离、持久化重开与删除后向量检索检查。RAG-Anything 1.4.5 搭配 LightRAG 1.4.16 和 Docling，完成 PDF 自动处理、图谱索引及表格/图片问答，另发现重复记录状态、坐标映射、Windows 图片路径与模型回调复制等接入问题。解析 HTML 预览已导出并检查。当前为独立样本评估，完整服务、数据库存储、生产并发与 EAP 接入待验证，详见 [评估记录](rag-framework-evaluation-2026-11-16.md)。

- 共享 API 与 Run/SSE 契约首轮已完成（2026-11-16，IMP-076，基线 `1f5dd6b`）。新增服务端 `chat_contract.py` 和 `@eap/contracts`，Session、Run、公开 Agent 与提问回执使用明确响应模型，18 类事件按 `kind` 区分，HTTP 通过 OpenAPI、事件通过 JSON Schema 离线导出。Chat 与 Admin 复用生成类型和标准错误结构，SSE 与历史事件入口执行同源校验，保留按帧提交、seq 去重、轮询补取和提问恢复。`pnpm check` 增加生成一致性检查。完整门禁通过，前端 101 项、后端 430 项，生产构建及 17 项桌面浏览器回归通过。真实库 1239 条事件、5 个 Run、3 个会话读取校验通过，隔离库覆盖 HTTP、Deep Agents 暂停恢复、幂等回答、撤权和迁移，并验证非法事件回滚正文与序号。生成漂移故障注入能正确拒绝陈旧文件。事件与错误校验器独立生成，Admin 主包约 2.14 MB，Chat 主包约 1.50 MB，仍有既有分块体积提示。部分管理目录、知识详情和 Artifact DTO 按模块接续。接口使用与边界见 [Run 契约](run-api.md)，提交通过 `git log -1 --oneline -- apps/api/src/eap_api/chat_contract.py` 查询。

- 共享 API 与 Run/SSE 契约已完成首轮核对（2026-11-16，IMP-075，基线 `5d312c4`）。负责人暂缓模型目录与能力声明，改为优先查看共享契约。核对源码与本地 OpenAPI，确认 Run/Session 响应主要为任意字典，SSE 实际流式响应缺少明确的文档与 payload Schema，Chat 事件使用字符串及大量可选字段并在入口直接断言类型。部分管理与认证接口已有 Pydantic 响应模型，可纳入生成链。首批建议补齐公开 Agent、Session、Run、错误、版本引用和事件，使用后端定义导出 OpenAPI/JSON Schema，生成共享 TypeScript 类型并增加 SSE 入口校验与生成一致性门禁。当前交付为核对与实施范围界定，详见 [架构审查](architecture-review-2026-11-12.md)。验证为源码/PRD、本地六个代表接口的 OpenAPI 查询、文档格式与提交门禁。

- 架构重构主线已盘点（2026-11-15，IMP-074，基线 `89061cd`）。主要完成两块工程工作，即 API 与 Run Worker 首轮拆分、本地组织身份与 Agent 单一授权。模型适配已先行修复，后台列表、分页和 Chat 体验另有补充。模型连接与能力目录、共享 API/Event Contracts、后端应用服务分层、Admin 大型组件的系统拆分，以及生产 Readiness、企业身份接入、完整审计和 CI 观测仍待继续。建议下一项优先接模型目录与能力声明，再建设共享契约。当前状态、提交依据与接续边界已补到 [架构审查](architecture-review-2026-11-12.md)。本次核对与文档同步的验证为源码/提交记录比对、文档格式和提交门禁。

- 登录记住密码与空闲状态收敛已完成（2026-11-14，IMP-073，基线 `6f26b05`）。Chat 与管理后台两个登录页都支持“记住密码”：只在登录成功后把 `{username, password}` 写入 `eap.saved_login`／`eap.saved_admin_login`，未勾选时清除，读档用 `try/catch` 兼容隐私模式，退出或刷新后自动回填。管理后台首版把 `remember` 混进请求体触发后端 `422`，改为只提交账号密码。Chat 顶栏的 `AgentStatus` 原先在未选 Agent 时回退成“选择 Agent”，与输入框内的选择器重复；现只在运行中、等待回答、执行失败时渲染，空闲时隐藏。同期整理本地 dev 数据（清空会话/运行/产物/知识库/用量/Agent，重建组织“本地测试组织001”、部门“研发部门”、角色“研发”与 `pengo`、`dylan` 两个账号，管理后台改为 `admin`，旧数据备份在 `.local`）。验证：`pnpm check` 全绿（前端 66 项、后端 395 项），Chat 退出后回填用户名密码与勾选态、管理后台刷新回填、Chat 顶栏“选择 Agent”出现次数为 0，页面无控制台错误。提交通过 `git log -1 --oneline -- apps/chat/src/lib/saved-login.ts` 查询。
- 管理后台登录页已重构（2026-11-14，IMP-072，基线 `3539448`）。新增 `apps/admin/src/AdminLoginScreen.tsx` 作为未登录入口：左栏品牌锁定、`h1`“企业 Agent 平台”、说明与四张能力卡，右栏白色表单卡（“登录管理后台”、仅限管理员、忘记密码提示），`Console` 未登录时直接返回该页面并删除原 `Card` 分支与遗留标题栏。登录页局部 `ConfigProvider` 把主色收成品牌蓝 `#155eef`；品牌图与 favicon 补到 `apps/admin/public`。保留 `h1` 文案与表单标签以兼容既有断言。验证：`pnpm check` 全绿、`foundation.spec.ts` 3 项、`admin-lists.spec.ts` 3 项通过，1440/390 无溢出、错误提示正常、8080 镜像复验通过。提交通过 `git log -1 --oneline -- apps/admin/src/AdminLoginScreen.tsx` 查询。
- Chat 独立登录页与租户自动识别已完成（2026-11-14，IMP-071，基线 `35e4133`）。登录页从工作区外壳拆成独立全屏页面：左栏品牌锁定、32px 两行主张与三条能力白卡，右栏 `bg-muted/40` 上的白色表单卡（小屏卡内补紧凑字标），主张、副标题、同意条款与次要操作按负责人意见收紧。租户编码不再作为表单项：卡片标题行右侧放租户位置，账号密码填完后自动反查，单租户显示只读胶囊名称，多租户变成可点下拉，未选择即提交会内联提示并展开候选；`POST /auth/login` 缺省时同样用密码反查，多租户返回 `409 tenant_required` 兜底；新增接口只对密码匹配的账号返回租户，候选上限 8 并并发校验、失败路径补占位哈希抹平时序。登录成功写入 `eap.recent_tenants`，多租户时用于预选上次登录的企业。期间定位并修复 `login` 局部变量遮蔽模块函数 `tenant_code()` 造成的 500。后端 13 项、前端 63 项（含 `tenants.test.ts` 4 项）与完整门禁通过，浏览器实测单租户只读胶囊、多租户下拉与未选择时的内联提示、密码错误提示与 390 视口均正常。提交通过 `git log -1 --oneline -- apps/chat/src/components/login-screen.tsx` 查询。
- Chat 侧栏第二版已按负责人对照 DeepSeek/Grok 的意见落地（2026-11-14，IMP-070，基线 `e6d0db4`）。修掉真实缺陷：会话项匿名 `group` 与 `Sidebar` 外层匿名 `group` 冲突，导致悬停任意一行时全部 26 条的三点按钮显形，现改为 `group/item` 命名组；`SidebarContent` 接入新增的 `.aui-quiet-scroll`，滚动条仅在悬停或聚焦时以 26% 前景色出现。品牌改用负责人提供的吉祥物（`public/brand-mark.png`、`favicon.png`，抠白底后 256px/64px），锁定文字改为 E-AI 并放大到 17px，移除“智能工作助手”副标题，品牌行右侧补官方 `SidebarTrigger`。`新建对话` 由软蓝填充改为白色描边按钮，会话项 32→36px，搜索框改为静音行，时间戳降透明度。验证：悬停泄漏由 26 条降为 1 条、滚动条无预留轨道、`pnpm check` 与桌面 e2e 见记录。提交通过 `git log -1 --oneline -- apps/chat/public/brand-mark.png` 查询。
- Chat 侧栏信息层级与品牌标记已修整（2026-11-14，IMP-069，基线 `7d2a6fe`）。当前会话由与悬停同色的 `bg-muted` 改为 `primary-soft` 底与深蓝字，悬停保持中性灰；会话行右侧补相对时间（当天 `HH:MM`、昨天、`N 天前`、超过一周 `M 月 D 日`、跨年 `YYYY/M/D`，数据取 assistant-ui 的 `threadListItem.lastMessageAt`），悬停与选中时让位给“更多操作”。品牌块原为 `<a href="/">` 会整页重载，改为静态行；图形换成自绘 `BrandMark`（气泡 + 两行文字）并新增 `/favicon.svg`、`theme-color` 改品牌蓝。`新建对话` 改为 `primary-soft` 软底主操作，页脚积分去边框压成一行 meta（仅 low/exhausted 加彩色描边），头像改为姓名首字。新增 `formatSessionTime` 单测 6 例，浏览器实测无控制台错误。提交通过 `git log -1 --oneline -- apps/chat/src/components/brand-mark.tsx` 查询。
- Chat 品牌强调色已落地（2026-11-14，IMP-068，基线 `f6a635c`）。assistant-ui 当前注册表体系不含独立主题包，颜色全部来自 shadcn token，官方默认刻意保持黑白灰，换主题等同于覆盖 token。本轮只引入一个强调色：`--primary` 由墨黑改为蓝 `oklch(0.546 0.245 262.881)`，`--ring` 与 `--sidebar-primary`、`--sidebar-ring` 跟随，并新增 `--primary-soft`／`--primary-soft-hover`／`--primary-soft-foreground` 三档浅色（深色模式另给一组）。发送、停止、恢复、登录按钮以及 Markdown 链接、焦点环、侧栏品牌标记随之统一变蓝。联网搜索按钮去掉硬编码的 `blue-100/400/700`，改用 `primary/40` 描边与 soft 底／字；运行中状态点由 `bg-blue-500` 改为 `bg-primary`。成功、警告、失败等状态色保持不变。完整 `pnpm check` 通过（前端 56 项、后端 392 项、静态检查全绿），联网开关 2 项桌面回归通过，实测登录与发送按钮计算色一致、白字对比度约 5.2:1，页面无控制台错误。更换色相只需修改 `--color-primary` 与三档 soft 值。提交通过 `git log -1 --oneline -- apps/chat/src/styles.css` 查询。
- Chat 左锚、单位与运行占位统一已完成（2026-11-14，IMP-067，基线 `42b90c7`）。assistant 消息正文去掉左侧内边距，答案分段、错误与来源统一 `ps-[22px]`，时间线 `ol` 收为 `ps-[13px]` 且 commentary 去掉 `px-2`，1440 视口下正文、摘要与时间线条目左缘实测同为 534px。时长统一走 `formatElapsedZh`（毫秒／秒／分），删除 `formatToolDuration` 与未使用的 `formatElapsed`，运行摘要与推理折叠头复用。文件名新增 `displayFileName` 与后端 `artifact_filename`，压掉连续空白并去掉后缀前残留空格；文件大小保留 KB/MB。运行摘要不再在没有工具条目时短路，运行中即渲染“执行中”占位，结束后原地变为完成态。资料面板无知识库引用时隐藏“引用 0”标签并回退到文件页，“更多”菜单仅本地化导出项。登录页租户码改读 `VITE_TENANT_CODE`、缺省留空，未登录侧栏文案改为“未登录 · 请使用企业账号登录”。完整 `pnpm check` 通过，前端 56 项、后端 392 项及 ESLint、Prettier、TypeScript、Ruff、Pyright 全部通过，新增 `artifact_filename` 5 项参数化单测。桌面浏览器回归 46 项通过，`foundation` 的 chat 页标题与 `web-sources` 的 `250ms` 断言随本轮改口；`chat.spec.ts` 工单用例仍因账号目录缺少工单卡片 Agent 停在数据前置。展开时间线仍保留一级缩进。提交通过 `git log -1 --oneline -- apps/chat/src/lib/filename.ts` 查询。
- Chat 界面可用性与信息层级修整已完成（2026-11-14，IMP-066，基线 `9d8caa7`）。运行结果卡从输入框下方移入官方 `ThreadComponents` 新增的 `ThreadNotice` 槽位，位于输入框上方并与消息同宽，Trace ID 与请求 ID 收进“技术详情”折叠。顶栏改为显示当前会话标题，未命名会话回退“新对话”。用量卡改为单行“可用积分 + 千分位等宽数字”，后端新增 `format_credits`，绿胶囊只在 low/exhausted 显示。Agent 状态补 `idle`，空闲为中性圆点并补齐中文无障碍文本，去掉恒亮的绿色对勾。输入框提示按有无消息切换“输入你的问题…”与“继续追问…”，空状态标题与三张建议卡文案改为业务表述。完整 `pnpm check` 通过，前端56项、后端380项及 ESLint、Prettier、TypeScript、Ruff、Pyright 全部通过，新增7项 `format_credits` 单测。API 镜像重建后 `/usage/me` 返回 `8,356`，1440 与 480 视口实测结果卡置于输入框上方、折叠时无 Trace ID、展开可见、顶栏显示会话标题、用量千分位生效且无控制台错误。左锚对齐、单位混写与运行元信息占位未在本轮范围。
- Chat 流式性能与联网搜索开关已完成（2026-11-14，IMP-065，基线 `8b11333`）。文字增量按动画帧合并，控制事件及时提交并带上前序正文，断线和标签可见性变化刷新尾部，卸载取消排队更新。历史消息与来源复用对象，固定 assistant-ui 的转换回调以保留其内部缓存。输入框左侧新增默认关闭的联网按钮，Agent 未配置内置联网工具时隐藏，关闭为灰色描边，开启为蓝色文字、边框和浅蓝背景。运行时固定 `web_search_enabled` 与 Agent 已绑定工具的交集，涵盖搜索和网页读取。同一请求重发固定原参数，失败运行重试采用当前按钮选择。完整门禁前端56项、后端380项与全部静态检查通过，40项确定性桌面回归、真实数据库与 Deep Agents 离线上游合同通过。最终按钮调整的6项定向回归通过，隔离后台配置到真实模型/工单查询与刷新1项通过。部署账号的工单用例因缺少工单卡片 Agent 停止于前置检查，键盘换行与停止用例通过。Chat、API和Worker已本地重建更新，九个服务健康，8081生产资源核对通过。主包约1.36MB，存在既有分块体积提示。提交通过 `git log -1 --oneline -- apps/chat/src/runEventStream.ts` 查询。

- DeepSeek 应用 API 与 Chat Demo 评审已完成（2026-11-14，IMP-064，基线 `8b11333`）。已拉取官方示例 `5d5dd75`（v0.1.1），核对独立 Search/Fetch/OCR、模型内深度思考搜索、Files、语音与标题能力。EAP 已使用独立 Search/Fetch，独立 OCR 是补足扫描件解析的优先候选。前端可借鉴按帧合并、稳定来源引用、按需加载和流式图表，整体替换涉及登录、Session/Run、统一事件及业务组件迁移。当前交付为文档与源码评审，新增能力、真实文档质量及端到端性能测量按候选任务推进。详见 [评审记录](deepseek-chat-demo-review-2026-11-14.md)。

- Admin 紧凑资源卡片与分页收尾已完成（2026-11-14，IMP-063，接续 `7bcf23b`）。复核工作区已有的 Agent、工具、MCP、Skill 和知识库卡片调整，统一紧凑信息布局，1366/1440 宽度三列、1920 宽度四列。资源卡片默认每页20条，可选50/100条，修正请求失败时的旧分页回退值，并将状态按钮高度补到24px。完整门禁前端45项、后端380项及全部静态检查通过，3项列表浏览器回归通过，新增覆盖页大小切换与刷新恢复、三种宽度列数、无横向溢出及状态按钮尺寸。Admin本地生产构建通过，主包约2.13MB，存在既有分块体积提示。接口文档已同步，提交为 `8b11333`。

- Admin 列表精简补充已完成（2026-11-13，IMP-062，接续 `b8a285b`）。知识库卡片移除内部 ID、编辑和管理文档按钮，整卡及 Enter/Space 进入详情，编辑集中在详情设置。人员的登录账号、角色的说明改为独立列。权限查询移至顶部一行，包含当前租户、角色名、全部/启用/停用单选和查询重置。表格移除强制预留的滚动条槽，内容溢出时滚动。完整门禁前端45项、后端380项通过，控制平面12项浏览器回归通过，包含知识库创建与设置、独立启停、键盘进入、新列展示、少量数据无纵向溢出及空槽、20行内部滚动，以及三种桌面宽度的单行查询。Admin镜像重建并更新8080，九服务健康、三端HTTP200及PG/Redis通过，实际构建资源复核通过。Admin主包约2.13MB，存在既有分块体积提示。提交为 `ea98dd5`。

- Admin 列表与卡片重构已完成（2026-11-13，IMP-061，接续 `3d798ca`）。按本地 `antd-table-example` 统一五类身份表格及权限分配中的单选角色表格，接通查询、日期筛选、跨页选择、事务化批量删除与 SQL 分页。工具、MCP、Skill、知识库改用统一资源卡片，Agent 使用简洁卡片与整卡编排入口，三类首位新增预设卡片已移除。完整门禁前端45项、后端380项通过，隔离PG身份合同、控制平面12项浏览器回归通过，最终3项列表合同复验通过，包含状态筛选、跨Agent编辑、授权草稿保留和三种桌面高度。API/Worker/MCP/Admin本地容器更新完成，九服务健康、三端HTTP200及PG/Redis通过，8080实际构建包含新列表样式和操作。Agent卡片资料保存到草稿，发布后供成员使用。Admin构建存在既有包体积提示。提交为 `b8a285b`。

- Agent 单一授权与工具闸门清理已完成（2026-11-13，IMP-060，接续 `bef6e9e`）。角色通过 `agent_ids` 分配 Agent，工具、Skill、知识库和 UI 组件由 Agent 发布配置提供。数据库删除下游资源授权、文档 ACL、工具分类、写入许可和调用确认结构，本地已升级到 `0031_remove_tool_gates`。现有组织目录迁移及身份管理页面一并接通，修复默认租户显示与实际请求范围不一致的问题。统一门禁前端45项、后端380项通过，隔离PG/MCP/HTTP覆盖直接执行、撤权、知识检索与来源、配额审计、提问恢复、Office任务容器和带历史数据的迁移往返。控制平面9个用例分别通过，包含角色勾选Agent并保存、真实模型工单与图表；Chat相关桌面22项通过。API/Worker/MCP/Admin/Chat本地镜像更新完成，九服务健康、三端HTTP200及PG/Redis通过，两个MCP服务的现有工具绑定与远端Schema一致。旧受限文档采用Agent整库范围，历史无Agent会话保留读取管理，新Run需指定Agent。结构回退无法重建已删除策略，升级前备份存放于忽略的`.local`目录。本项覆盖IMP-059的旧授权兼容、文档ACL和写确认保留策略，提交通过`git log -1 --oneline -- apps/api/migrations/versions/0031_remove_tool_gates.py`查询。

- 组织与部门管理补充已完成（2026-11-12，IMP-056，接续 `d970fc5`）。复用租户作为组织，新增多级部门、人员归属、组织名称编辑和 Chat 租户编码登录。隔离 PostgreSQL 验证目录、人数、重复编码、跨租户关联、并发部门循环、创建人员与部门编辑并存、指定租户登录和带数据迁移回退。Admin/Chat 完整浏览器流程通过，覆盖创建、编辑、调部门、启停、空部门删除和租户登录；前端45项、后端378项及完整静态门禁通过。API/Worker/Admin/Chat本地镜像已更新，基础八服务及办公Runner共九服务健康，8080/8081实际构建登录入口与原登录授权合同通过，数据库为 `0027_identity_departments`。管理端当前组织由部署配置确定，租户开通和外部身份同步属于后续能力。接口与权限语义见 [身份与权限模型](identity-and-permissions.md)，提交通过 `git log -1 --oneline -- apps/api/migrations/versions/0027_identity_departments.py` 查询。
- 六个身份管理页面拆分已完成（2026-11-12，IMP-057）。Admin 独立提供租户、组织、部门、人员、角色和权限分配入口，各页面包含搜索、列表、详情、新增、编辑和删除。新增 `0028_identity_admin_directories` 迁移、目录接口、人员和角色删除接口。权限分配独立维护功能权限和资源范围，人员与角色删除会检查历史和关联数据。完整 `pnpm check` 通过，前端45项、后端378项及全部静态检查通过。Docker Desktop 在收尾浏览器复验时无法连接，新增六页面 Playwright 用例未在最后代码状态重新执行。
- Runtime Agent 派生授权收敛已完成（2026-11-13，IMP-059）。显式 Agent Run 只需要角色拥有 Agent，Tool、Skill、知识库和 UI 组件从固定 Agent 发布版本派生。Agent 目录、Session/Run、MCP 工具边界、知识检索、来源、文件产物和公共资源目录已移除重复的成员级下游资源授权检查，资源启停、版本、租户、文档 ACL、写确认和配额继续实时校验。无 Agent 的历史默认路径保留旧授权兼容。新增 Agent 依赖授权回归，完整门禁通过，后端测试为379项。

- API 与 Run Worker 已完成首轮拆分（2026-11-12，IMP-055，接续 `0cd1b02`）：API 负责创建 Run、认证授权、控制操作、状态查询和 SSE；新增独立 `worker` Compose 服务，从 PostgreSQL 原子领取 `queued` Run，复用 AgentRuntime 执行模型/工具并写回事件。新增 Worker 标识、租约、续租、队列恢复和回答/确认后的重新入队；Worker 重启只中断遗留执行中的 Run，保留排队和等待用户处理的 Run。知识索引与办公文件编排暂留 API 进程，未引入额外消息队列。后端 375 项测试、Ruff、Pyright、Compose 配置检查通过；API 镜像重建后八个基础服务健康，迁移 `0026_run_worker_dispatch` 和 Worker 事件实查通过，真实工单查询/刷新/追问桌面回归通过。当前 API + Worker 仍是本地单 Worker 模式，自动重试、多 Worker 与生产故障恢复后置。

- 工单 Generative UI 展示已对齐（2026-11-12，IMP-054，接续 `82c4e6c`）：完整工单结果从工具详情移到执行过程折叠区外，继续复用官方 `makeAssistantToolUI` / `SpecSheet`；过程内仅保留查询摘要、状态、耗时和技术详情，卡片不重复。9项过程/输入框桌面回归、1项真实模型工单查询/刷新/追问，以及8081实际构建的2项工单/图表回归通过，截图已人工核对。完整 `pnpm check` 提交门禁与 Chat 镜像构建通过，本地八服务健康、三端HTTP200及PG/Redis检查通过。未改后端协议或模型决策，组件快照和数据校验继续生效；提交通过 `git log -1 --oneline -- apps/chat/src/components/assistant-ui/elements/work-order-card.aui.tsx` 查询。

- 架构与代码规范审查已记录（2026-11-12，IMP-053，`0cd1b02`）。审查记录生产生命周期、单进程执行、本地身份、模型能力名称推断、共享契约、Admin大型组件，以及Worker、Readiness、CI和观测等问题。后续由IMP-055交付API与Run Worker拆分，由IMP-056扩展组织部门与租户登录，其余条目按独立任务推进。详见 [架构与代码规范审查](architecture-review-2026-11-12.md)。

- 模型适配层真实兼容修复已完成（2026-11-12，IMP-052）：Deep Agents runtime、工具、治理权限和前端继续使用统一模型接口。新增 OpenAI 兼容网关适配层，保留 `reasoning_content`，按端点转换思考开关，并消除流式累计 usage 重复相加。真实 Qwen 关闭思考和 Kimi 开启思考均完成工具闭环与事件验证。模型单测、Ruff、Pyright 通过，API 镜像已重建并更新。GPT 仍需配置真实模型条目后验证，未知兼容端点的思考参数保持标准协议。详见 [模型适配改进](improvements.md#imp-052-模型适配层统一网关推理与流式用量)。

- 底部提问单卡已交付（2026-11-12，IMP-051，接续 `ed9ee8e`）：按负责人选择的「底部单卡」将结构化提问移入官方 ViewportFooter，增加完整 ComposerPanel 插槽，逐题选择、前后浏览、自由文本及最后统一提交；消息区只保留简洁状态与可展开的只读回答。官方 Question Flow/Option List 作手动确认适配，组合 Radix 单选和现有官方 Button/Textarea，沿用黑白灰主题。
- IMP-051验证：完整 `pnpm check` 前端45项/后端374项及静态检查通过；相关桌面21项、8081实际构建3项浏览器检查通过，含三题草稿/原Composer草稿保留、单题键盘、显式提交/幂等重试、回执先于事件、过期/停止、迟到回执会话隔离、失效登录、长卡片内部滚动和资料分栏。Chat镜像构建并更新本地8081，八服务健康、三端HTTP200及PG/Redis检查通过。UI提问事件使用受控样例，未新增真实模型提问质量结论。未改变后端合同或资源权限；刷新/离开会话清除未提交草稿，服务器恢复待答提问与已答历史。说明见 [交互工具](interaction-tools.md#chat-底部提问模式)，提交用 `git log -1 --oneline -- apps/chat/src/components/assistant-ui/elements/question-flow.tsx` 查询。

- DSH 首批参考方案已实现（2026-11-12，IMP-050，接续 `6226582`）：按负责人选中的「轻量预览面板」接入文件/网页/引用清单、列表返回、宽度调整、放大还原和阅读位置恢复；官方 Canvas/Web Preview/File 与本地 EmbedPDF 集成阅读器替换原生 PDF 外观。网页仅阅读授权工具已返回的正文/摘要，知识和文件继续重新鉴权。新增受管 `ask_user_question` 真正暂停/回答/恢复及 `write_todos` 持久清单，Chat复用官方 Elicitation form/Todo list，后台正确区分用户交互、会话状态与业务写许可。
- IMP-050验证：完整 `pnpm check` 前端45项/后端374项及静态检查通过；桌面38个不同用例覆盖通过（旧iframe断言修正与负载超时复查见改进记录），8081实际构建10项通过。隔离真实PG/Redis/HTTP/Deep Agents验证并发幂等、取消/过期/重启、恢复不重复、撤权、30项完整回放、跨Run更新/清空及迁移往返。新工具模型行为使用受控响应，既有真实模型工单/追问和停止回归通过。API/Chat本地镜像已更新，八服务健康、三端HTTP200和PG/Redis通过；既有授权未自动扩大。合同见 [资料面板](workspace-panel.md)、[交互工具](interaction-tools.md)，提交通过 `git log -1 --oneline -- apps/api/migrations/versions/0025_interaction_tools.py` 查询。后续文件读页/转换和上下文管理按推荐顺序另行推进。

- 统一侧栏与 DSH 参考评审完成（2026-11-12，IMP-049，接续 `75cddb4`）：只读核查本地 DSH `e8f7b93a34` 的资源页签、PDF/Office/Excel 预览和内置工具；提供页签式工作区、轻量预览面板两份交互设计，独立 Chromium 验证切换/翻页/缩略图/放大还原/关闭重开及基础窄宽度。完整 `pnpm check` 通过（前端25项/后端343项及静态检查）。候选优先级为统一侧栏、结构化提问与任务清单，文件读页/转换、大输出按需读取与上下文压缩另行评估。当前仅完成调研与设计，待负责人选择后实施；Chat/API、运行服务及资源权限未改，Computer Use 暂缓。详见 [评审记录](dsh-sidebar-tools-review.md)。

- 文档侧栏预览补充完成（2026-11-11，IMP-048，接续 `5b7c2f5`）：卡片「预览」接入共享右侧面板、原文件下载、宽度调整及引用互切；复用现有官方File/ErrorState/Button、Radix Dialog和shadcn Sheet，浏览器原生显示已生成PDF。每次打开重验当前权限，关闭/换文件/会话/退出取消请求并回收Blob。完整 `pnpm check` 通过（前端25项/后端343项及静态检查）；13项相关桌面回归和8081生产构建3项通过，含实际两页PDF显示/翻页、慢请求切换、异常重试、会话/退出清理及输入框可见。Chat镜像已更新，本地八服务健康、三端HTTP200及PG/Redis检查通过；测试事件/PDF为受控样例，不冒充新增真实模型内容质量验收。合同见 [办公文件](office-artifacts.md)，当前提交通过 `git log -1 --oneline -- apps/chat/src/components/assistant-ui/elements/artifact-preview.tsx` 查询。

- 办公文件试用反馈修复完成（2026-11-11，IMP-047，接续 `5135dd9`）：广州PPT请求确有两次独立模型提交，旧幂等仅识别调用ID。增加同Run/工具/file_key幂等及可逆唯一约束；默认main复用任务，显式不同标识仍可生成多份。同任务只订阅/展示一张官方Artifact card/File，Job Progress展示真实四阶段与已用时，补充DOCX/XLSX/PPTX/PDF类型图标和卡片内操作；主聊天完成不再覆盖文件生成中/失败/取消/未知状态。取消接口失败后后台清理完成也能正确恢复终态。
- IMP-047验证：完整 `pnpm check` 前端25项/后端343项及所有静态检查通过；隔离真实PG/HTTP/Deep Agents/Docker覆盖不同ID/略变文案的重复受理、显式两份文件、三格式、不可变v2、取消/恢复/授权与计量，迁移保留历史重复记录并升级/回退通过。10项相关桌面回归和8081实际生产构建2项通过；UI事件及模型程序为受控输入，不称为新增真实模型内容质量验收。API/Chat镜像构建并更新，本地八服务健康、三端HTTP200、PG/Redis通过，无遗留任务容器。本地「通用Agent」v7→v8仅续接原有三个文件工具的v2引用，保留其他配置与授权，当前Chat用户资源解析通过。历史重复任务未删除；本轮不继续精修文件排版。合同见 [办公文件](office-artifacts.md)，当前提交通过 `git log -1 --oneline -- apps/api/migrations/versions/0024_artifact_delivery_key.py` 查询。

- 办公文件生成补充已交付（2026-11-11，IMP-046，前序 `c680767`）：按负责人确认的B路线交付三个内置文件Tool、内部固定Skill、独立代码模型调用、Docker任务沙箱、持久任务/不可变产物、鉴权下载和官方Artifact card/File。后台只管理工具，不登记内部Skill；既有Agent/用户授权不自动扩大。确定性真实容器/PG验收覆盖实际隔离、模型修正、清理失败重试、取消流计量、重启、授权和历史回放；迁移回退及6项相关桌面回归通过。真实DeepSeek三格式最终均1次代码生成通过，Excel公式值60、PPT原生图表，预览1/1/2页。完整门禁前端25项/后端342项、格式/类型/lint均通过，两端生产镜像构建通过。本地八服务健康、三端HTTP200及PG/Redis检查通过，无遗留任务容器。按负责人要求本轮不继续精修文件质量；合同与限制见 [办公文件](office-artifacts.md)，不进入Phase6。提交通过 `git log -1 --oneline -- apps/api/src/eap_api/artifact_service.py` 查询。

- 办公文件生成路线（2026-11-11，IMP-045，调研 `54b31bd`、确认 `c680767`）：负责人追加选择B「模型代码 + Sandbox」，不采用先交付A再决定B的顺序。以自托管任务容器为本地验证起点，独立Runner管理执行，可替换托管服务，平台保留产物与授权。调研原记录见 [设计](artifact-generation-design.md)，后续实现见IMP-046。

- Chat 输入区底部清理已交付（2026-11-11，IMP-044，`1272785`）：按负责人截图移除「运行记录 · N 次」及正常完成后的空白容器，继续显示错误、重连、停止与重试。输入框/长回答/恢复/确认等9项桌面回归、8081实际构建页面2项布局检查及完整门禁通过（前端25项、后端316项与静态检查）。本地Chat镜像已更新，七服务健康、三端HTTP200及PG/Redis检查通过。文档、表格与幻灯片生成另行调研，未开放代码执行。

- Chat 工具过程收敛已交付（2026-11-11，IMP-043，前序 `69cc38c`）：沿用官方 Run Activity、Web Search、Sources 与 Radix 折叠组件，收起时仅显示一行真实当前动作，完成后显示调用统计、站点图标与去重网页来源；展开保留按事件顺序的轻量步骤，参数和原始结果移至二级「技术详情」。工单结构化卡片同样采用二级明细，用户确认参数仍直接显示；工具失败计数、取消和未完成提示保留。15项相关桌面浏览器回归、8081生产页面3项受控事件测试、Chat生产构建与完整门禁通过（前端25项、后端316项及静态检查）。本地API/Admin/Chat已更新，七服务健康、三端HTTP200与PG/Redis检查通过。未修改模型多次检索策略或后端事件协议；当前提交用 `git log -1 --oneline -- apps/chat/src/components/assistant-ui/elements/run-activity.tsx` 查询。

- 后台工作区整理完成（2026-11-11，IMP-041，`47f1bd5`）：负责人授权检查并提交既有工作台草稿。知识库、模型发现、权限目录与治理页面已独立提交；保留旧组件登记与版本，修正 BAAI Reranker 误入 Embedding 列表。完整门禁通过（前端25项、后端316项），两端构建、隔离控制平面8项浏览器验收及真实PG/Deep Agents种子兼容检查通过。
- Chat 图表草稿整理完成（2026-11-11，IMP-042，`69cc38c`）：独立提交已有 Generative UI 图表坐标刻度、网格、配色与动画重播，保留官方词表 Schema 和 present 授权/渲染入口；正文引用列表调整为紧凑排列。两端构建、真实模型图表浏览器验收及完整门禁通过（前端25项、后端316项）。未接入的 Sources 注册表草稿和抓包不提交。

- 已交付（2026-11-11，IMP-040，前序 `f6cb023`）：复核 Gemini 的引用侧栏并接入官方 Web search/Sources。已完成真实网页来源元数据、搜索/读取 URL 去重、图标、混合引用页签、SSE与历史回放；修正未实现的「全文定位」入口、分栏过度挤压、键盘调整、退出与重新登录的来源清理，并补齐左侧归档搜索及日期分组数据。运行结束但工具未返回结果时如实显示未完成，不误报成功/无结果。`pnpm check` 全量通过（前端25项、后端299项及静态检查），相关桌面浏览器13项通过；只含本次暂存源码的生产构建和3项新增浏览器用例同样通过，避免依赖其他未提交界面草稿。本地Chat镜像和8081已更新，七服务健康、三端HTTP200及PG/Redis检查通过。新增来源无需修改后端协议；服务端工具授权与绑定继续生效，不进入Phase6。提交通过 `git log -1 --oneline -- apps/chat/src/webSources.ts` 查询。

- 已交付（2026-11-11，IMP-039，前序 `779585d`）：新增 DeepSeek Search/Fetch 后端与只读 `builtin:web_search` / `builtin:web_fetch`，独立搜索凭据优先、仅复用 DeepSeek 官方模型 Key；统一返回来源元数据，复用权限、禁用、超时、取消、脱敏审计及 SSE/历史回放。新增59项后端测试，`pnpm check` 全量通过（前端13项、后端299项与静态检查）；隔离真实PG/Redis/HTTP/Deep Agents验证默认/自定义绑定、未授权拒绝、生成期间禁用、来源回放和会话隔离；实际 DeepSeek Search返回2个有效来源/2个站点图标，Fetch返回4,000字并标注截断。API镜像已更新，部署库两个工具均为启用、只读、v1；七服务、三端HTTP和数据库/Redis检查通过。本次不修改 Chat/Admin 或前端测试，不更改现有用户授权和Agent绑定，不进入Phase6。搜索按次成本尚未接入平台积分扣减；接口和限制见[网络工具](web-tools.md)，提交通过 `git log -1 --oneline -- apps/api/src/eap_api/web_search.py` 查询。

- 当前修复（2026-11-11，IMP-038，前序 `111aa25`）：已修复工具 Agent 首轮正文整轮缓存、过程摘要与正文共用ID，知识引用接通官方 source parts。正文随模型chunk即时发送、过程独立ID、失败JSON增量过滤；来源元数据独立持久化并接入官方 Sources，正文引用及来源图标打开现有shadcn Dialog查看当前授权的完整原文。`pnpm check` 全部通过（前端13项、后端240项，含静态检查）；相关桌面浏览器10项通过（过程/输入框/完整原文/图标/刷新/撤权/登录失效）。隔离真实PG与独立MCP验证来源持久化和no-store详情；真实DeepSeek 340字/193个delta，约1.3秒开始出字、2.8秒结束，过程/正文ID无冲突。本地API/Chat及两个MCP已更新，七服务健康、8081/8000 HTTP200、PostgreSQL/Redis检查通过。契约见[过程适配](process-adapter.md)与[官方组件来源](assistant-ui.md)；本次独立提交，不包含已有Admin/模型库/图表界面草稿。

- 当前修复（2026-11-10，IMP-037）：Hello-agent 已调用知识检索且维修文档已索引41段；实际 Chat 用户因文档受限且无用户/角色授权而得到空结果。只读真实检索中管理员原问题命中 KB-001（约0.67），当前用户0条。修正 Admin 自动关联时写错的知识工具 ID，服务端发布补齐/固定依赖，增加管理员文档授权计数与「受限 · 未授权」提示，空授权保存仍可用于撤权；未更改实例文档 ACL。完整门禁（11项前端、227项后端）、隔离PG/实际MCP权限回归已通过；Admin浏览器验证新建/旧草稿自动关联、无需手选工具发布与授权警告即时更新，1项通过。本地Admin/API/知识MCP已更新，七服务/HTTP200/数据库与Redis检查通过。后端/脚本/文档独立提交，页面与用例保留在已有未提交UI工作中。契约见 [知识库工作台](knowledge-workbench-api.md)。

- 前序修复 `f823abe`（IMP-036）：电脑维修 Markdown 分段已从 26 段修正为 41 段（说明 + 40 条 KB）。v4 采用分隔符优先、Markdown 标题与正文相连、超长段内重叠；独立真实文件预览与索引共用后端解析/切分。按负责人追加授权完成 Admin 向导功能接入，移除浏览器重复算法与假文件示例，取消旧请求并处理真实解析错误。负责人原文件的浏览器预览→修改规则→经济索引→41段浏览及切换文件/错误恢复两项通过；227 项后端测试、完整门禁、隔离 PG 与旧规则重试回归通过。页面沿用当前设计，本地 Admin/API/知识 MCP 已更新，七服务与数据库/Redis 检查通过。

- 当前补充任务：在 `0f8b913` 基础上完成父子分段、经济倒排索引、模型库 Embedding/Rerank 绑定；完整门禁、隔离数据库、真实 Qwen 与独立 MCP 验证通过，本地 API/MCP 已更新。默认通用高质量模式兼容，Gemini 已完成前端静态检查，随后执行知识库页面浏览器验收。

- 当前补充任务：Phase 4 知识库工作台后端实现与联调完成，增加可配置切片/预处理、Chunk 预览与浏览、semantic/full_text/hybrid、多维得分与可选 Rerank；管理测试与 MCP 共用持久化策略。契约见 [知识库工作台接口](knowledge-workbench-api.md)。不修改 Chat/Admin 或前端测试，Gemini 已只读评审契约，前端工作台待其接入。

- 当前补充任务：官方 `@assistant-ui/generative-ui` 只读 `present` 工具、18 种组件词表、双重授权与完整结果回放已完成前后端闭环接入；Chat 端使用官方 `@assistant-ui/generative-ui@0.0.9`、`makeAssistantToolUI` 与官方 `[data-aui]` 词表样式完成渲染，并在 `RunActivity` 时间轴保留轻量 `ToolFallback` 节点而在消息正文只展示一次图表／卡片，36 项专项测试、183 项后端测试、前端 10 项单测、桌面 E2E 与控制平面真实折线图浏览器验收全部通过。
- 当前阶段：Phase 4 知识库进阶补充；此前官方 present 闭环已完成。Phase 3.5–3.8 后端与安全合同已完成，Gemini 已在 `9ca4fc3` 接入 Chat 与后台治理页面；Phase 4 企业业务质量仍待真实文档，Phase 5.1–5.3 工程完成。不自动进入 Phase 6。
- 当前进度为 Phase 3.1–3.8 治理后端、Phase 4.1–4.7 知识库工程和 Phase 5.1–5.3 Generative UI 工程完成。实际 Qwen 检索与已发布 Agent 的回答/引用/删除后资料不足/撤权链路通过；真实企业业务质量待文档和标准问题集。详见 [Phase 3 治理验收](phase-3-acceptance.md)、[Phase 4 验收记录](phase-4-acceptance.md)、[Phase 5.1 验收记录](phase-5-1-acceptance.md)、[Phase 5.2 验收记录](phase-5-2-acceptance.md) 和 [Phase 5.3 验收记录](phase-5-3-acceptance.md)。
- 当前交付分支为 C:/Dylan/AI/EAP 的 feat/phase-3-governance，接续 3.4 `36ab39b`；知识库 worktree 保留，不合并 main。
- main 尚未合并，未推送远程或创建发布 Tag。
- 当前外部服务 DeepSeek 聊天模型和硅基流动 Qwen Embedding 已就绪；真实企业文档与业务评测集尚待提供。密钥仅保留在本地忽略文件。
- 当前验收反馈改进：Skill 读取状态、上传错误定位、工具停止映射、工具区域密度、滚动条和连续执行过程已完成。长回答撑开页面、输入框移出屏幕的问题已修正并更新本地 8081（IMP-010）；额外改进持续记录在[改进记录](improvements.md)。
- 本次补充：前后端已完成多模型过程适配层联调（`11e2385`）、运行中步骤实时展开预览与发送零空白响应（`2a1feb4`，IMP-022），以及工具事件 `category` / `display_name` / `skill_path` 元数据接入、移除前端硬编码字典/正则与修复终态运行重复请求风暴（IMP-025），本地 `api` 与 `chat`（`8081`）均已更新并通过验证。

## 阶段总览

| 阶段                       | 状态                             | 说明                                       |
| -------------------------- | -------------------------------- | ------------------------------------------ |
| Phase 0 工程基础           | 本地交付完成，已获准进入下一阶段 | 10 个任务独立提交，测试与 Docker 验证通过  |
| Phase 1 基础 Agent 与 Chat | 已获负责人验收                   | 真实模型、流式消息、工具与恢复闭环通过     |
| Phase 2 后台资源管理       | 已验收                           | 模型、Agent、Skill、Tool/MCP 配置          |
| Phase 3 权限与治理         | 工程完成，待负责人验收           | 3.1–3.8 后端、安全合同与治理页面已接入     |
| Phase 4 知识库             | 工程完成，待验收                 | 真实 Qwen 闭环通过，企业质量待业务样本     |
| Phase 5 Generative UI      | 工程完成，待验收                 | 工单卡片与官方 present 18 种词表前后端闭环 |
| Phase 6 V1 部署收尾        | 未开始                           | 单机部署、备份恢复和发布回归               |
| V2/V3 扩展                 | 后置                             | 嵌入、Electron、完整移动端及其他候选能力   |

## Phase 2 任务跟踪

| 任务 | 内容                                       | 状态   |
| ---- | ------------------------------------------ | ------ |
| 2.1  | 管理员基础登录、管理路由和 Ant Design 布局 | 已完成 |
| 2.2  | 模型库 CRUD、加密密钥、连接检查            | 已完成 |
| 2.3  | Agent 草稿、不可变发布版本与回退           | 已完成 |
| 2.4  | Skill 包上传、校验、版本与绑定             | 已完成 |
| 2.5  | 内置工具与统一 Tool Registry               | 已完成 |
| 2.6  | MCP 注册、发现与 Schema 变更确认           | 已完成 |
| 2.7  | 动态 Agent 配置加载与运行时约束            | 已完成 |
| 2.8  | 官方组件组成的资源管理页和聊天 Agent 选择  | 已完成 |
| 2.9  | 控制平面端到端验收与文档                   | 已完成 |

## Phase 3 任务跟踪

| 任务 | 内容                                                    | 状态             |
| ---- | ------------------------------------------------------- | ---------------- |
| 3.1  | 本地账号、用户、角色、权限点及资源关系数据模型          | 已完成           |
| 3.2  | Agent / Skill / Tool / Knowledge Base 服务端资源授权    | 已完成           |
| 3.3  | MCP 调度、租户与业务行级策略复核，当前身份的目录过滤    | 已完成           |
| 3.4  | 模型 Token、耗时、归属采集，每日聚合与配额接口          | 工程完成，待验收 |
| 3.5  | 追加式审计、Trace、脱敏与查询界面                       | 工程完成，待验收 |
| 3.6  | 按 v1.7 调整为用户确认、暂停恢复、一次性凭证与幂等      | 工程完成，待验收 |
| 3.7  | Agent / 用户调用次数与 Token 硬限额、工具超时及简单限流 | 工程完成，待验收 |
| 3.8  | 越权、租户、重复确认、脱敏与写操作拒绝验收              | 工程通过，待验收 |

以上保持原 PRD 3.1–3.8 编号，替换此前过度合并的四行跟踪表；细粒度组织审批继续后置。

## Phase 4 任务跟踪

| 任务 | 内容                                             | 状态                     |
| ---- | ------------------------------------------------ | ------------------------ |
| 4.1  | 知识库、文档元数据、版本、权限字段和存储映射模型 | 已完成                   |
| 4.2  | PDF / DOCX / TXT / Markdown 上传与内容解析       | 已完成                   |
| 4.3  | 切片、Embedding、pgvector 索引和任务流水线       | 已完成                   |
| 4.4  | 检索服务、知识检索 MCP Tool、引用与空结果处理    | 已完成                   |
| 4.5  | Agent 绑定知识库及用户/文档级权限过滤            | 已完成                   |
| 4.6  | 文档更新、索引重建、删除和失效片段清理           | 已完成                   |
| 4.7  | 上传→索引→检索→引用与拒绝访问端到端验收          | 工程完成，企业质量待验收 |

## Phase 5 任务跟踪

| 任务 | 内容                                                       | 状态   |
| ---- | ---------------------------------------------------------- | ------ |
| 5.1  | 官方组件 Registry、代码发布版本、启停与 Agent 使用范围     | 已完成 |
| 5.2  | `work_order_card` Schema、官方 renderer 接入、安全文本回退 | 已完成 |
| 5.3  | 代表性 Generative UI 示例、历史版本和管理后台验收          | 已完成 |

Phase 5 闭环补充（IMP-033）：官方 `@assistant-ui/generative-ui` 的 `present` 工具、词表 Schema、运行授权和完整结果持久化已实现；Chat renderer 由 Gemini 另行提交。详见 [present 接入契约](generative-ui-present.md)。
Chat 端现已完成官方 `@assistant-ui/generative-ui` renderer 接入、轻量 `RunActivity` 节点去重、刷新回放与真实浏览器折线图渲染验收。

## Phase 1 任务跟踪

| 任务 | 内容                                 | 状态   | 验证及依赖                                         |
| ---- | ------------------------------------ | ------ | -------------------------------------------------- |
| 1.1  | 模型配置、凭据封装、连通性检查       | 已完成 | DeepSeek 真实请求通过，新增供应商参数验证          |
| 1.2  | Deep Agents 运行入口、步数和超时     | 已完成 | 容器 HTTP 真实回复通过，步数/超时/工具边界测试通过 |
| 1.3  | 时间和计算器安全工具                 | 已完成 | 真实 DeepSeek 调用两种工具与事件验证通过           |
| 1.4  | 独立 Mock MES MCP 服务               | 已完成 | 真实 list_tools/call_tool 和 DeepSeek 工单查询通过 |
| 1.5  | Session/Thread、规范消息、Checkpoint | 已完成 | 真实 PostgreSQL 消息、Checkpoint、重启恢复通过     |
| 1.6  | Run API、SSE、取消、重连和幂等       | 已完成 | 幂等、并发、真实流式、重连、取消、追问通过         |
| 1.7  | assistant-ui 基础聊天适配            | 已完成 | assistant-ui、真实浏览器查询/刷新/追问/停止通过    |
| 1.8  | 工具状态、错误恢复、Trace            | 已完成 | 工具状态、失败重试、Trace、刷新恢复通过            |
| 1.9  | 端到端冒烟与演示                     | 已完成 | 全量门禁、真实闭环、迁移和重启验收通过             |

## Phase 1 交付记录

- `adc2ee1`：建立持续进度文档、更新执行约定，切换到 Phase 1 分支。
- 任务 1.1（初始实现 `9c76f72`）：
  - 新增独立服务端模型配置：显式 Base URL、模型 ID、SecretStr 凭据、超时与探测输出额度。
  - 新增本地/容器模型检查命令，支持只检查配置；Compose 仅向 API 注入模型变量。
  - 实际探测使用 Chat Completions 固定提示词；不自动重试、不跟随重定向，受控错误不回显上游响应或密钥。
  - 离线新增 36 项测试，连同既有 5 项后端测试共 41 项通过；Ruff 与 Pyright 通过。
  - `scripts/ci-check.ps1` 通过：前端 lint/format/typecheck、3 项 Vitest、后端检查及前端生产构建；管理后台仍有既存的约 505 KB 包体提示。
  - API 镜像重新构建、容器 healthy；`scripts/verify-compose.ps1` 通过，含五服务状态、HTTP、PostgreSQL 连接与 Redis PONG。
  - 宿主机和容器内的配置检查均准确报告缺少三个必填字段，退出码为 2；本次未改前端交互，未重跑 Playwright，6 项浏览器测试仅作为 Phase 0 历史证据。
  - 覆盖缺失/无效配置、文件与环境变量优先级、密钥脱敏、请求协议、重定向、认证/权限/限流/服务错误、超时与无效响应。
  - 这些 HTTP Mock 测试只验证客户端行为，尚不能证明供应商模型连通、工具调用或流式能力。

## 1.1–1.2 历史验证

- `950e8df`：DeepSeek 官方端点、用户指定的 `deepseek-flash` 模型真实请求通过；初次耗时 1573 ms，使用供应商参数后复验 1058 ms。
- 按 DeepSeek 官方协议使用 `max_tokens`；其余兼容接口继续使用 `max_completion_tokens`。自动识别仅匹配官方主机，代理可显式配置 provider。
- 任务 1.2（`431c7b0`）：
  - 锁定 Deep Agents 0.7.34 与 DeepSeek 适配器，统一运行入口，未编写另一套 Agent Loop。
  - 新增开发/测试接口 `POST /api/v1/agent/invoke`，无状态、不持久化；生产环境不注册。
  - 模型调用次数、图步数、总超时和单次输出额度由服务端控制；默认子 Agent、文件工具和任意代码执行关闭。
  - 能力调查与限制见 [Runtime 能力核查](runtime-capabilities.md)，包括该版本不能直接移除 `read_file` 支撑项的处理方式。
  - 真实宿主 Runtime 调用通过；重建 API 容器后真实 HTTP 请求返回 200、中文回复、`model_calls=1` 和 Request ID。
  - `scripts/ci-check.ps1` 通过：前端 3 项、后端 54 项测试，静态检查与构建通过。后台既有约 505 KB 包体提示仍存在。
  - `scripts/verify-compose.ps1` 通过：五服务 healthy、HTTP、PostgreSQL 连接与 Redis PONG 正常。
  - 无前端交互变更，未重跑 Playwright；历史 6 项浏览器测试不是此次 Runtime 验收证据。
- 1.1 的配置阻塞解除后，已继续完成 1.3–1.9，详见下方记录。
- 此节保留当时验证记录；最终真实工具、流式、会话与恢复验证见 Phase 1 验收记录。

## Phase 0 已完成记录

| 任务 | Commit  | 交付                   |
| ---- | ------- | ---------------------- |
| 0.1  | 39a9ed5 | 本地仓库和最小执行约定 |
| 0.2  | 3ad33f1 | Monorepo 与版本基线    |
| 0.3  | c4390af | 管理后台骨架           |
| 0.4  | 5c8c77e | 独立聊天前端骨架       |
| 0.5  | 1545b9d | FastAPI 与迁移骨架     |
| 0.6  | 28a845a | 规范、类型与兼容依赖   |
| 0.7  | 9bc8773 | 中文提交与质量门禁     |
| 0.8  | c85ccbb | 五服务 Docker 环境     |
| 0.9  | a29136a | 本地检查和浏览器测试   |
| 0.10 | ed0968a | 架构、开发及验收文档   |

Phase 0 证据：前端 3 项、后端 5 项、浏览器 6 项通过；五服务 healthy。
详情见 [Phase 0 验收记录](phase-0-acceptance.md)。这些是历史结果，不能替代后续变更的测试。

## 决策与待办

- V1 桌面浏览器优先；完整移动端后置到 V2/V3，低成本窄屏检查保留。
- 成员业务授权以 Agent 为粒度，通过角色分配 Agent，工具、Skill、知识库和组件由 Agent 发布配置绑定。工具只读/写入分类及调用确认已由 IMP-060 移除，结构化提问继续使用独立的 `question.*` 契约。
- 本地质量检查保留，远程 CI 和自动部署后置。
- 模型由后台版本化管理，凭据通过服务端密钥保管模块保存，部署级配置使用本地环境变量或忽略的 `.env`。密钥通过配置入口提供并在服务端使用。

## 提交与更新规则

每次任务开始、完成或阻塞变化时更新本文件。完成实现但缺真实外部验收时，写明“实现完成，外部验收待完成”。
同一任务的代码与进度记录一并提交；后续更新补记已知 Hash。查询最新进度提交：

```powershell
git log -1 --format="%h %s" -- docs/progress.md
git log --oneline --reverse ed0968a..HEAD
```

## 任务 1.3 交付

安全计算器仅支持限长加减乘除及括号，Decimal 运算；时间工具支持上海和 UTC。工具事件由每个异步运行独立的 ContextVar 回调输出，含调用 ID、名称、状态和受限结果摘要。真实 DeepSeek 两工具调用通过，计算结果 300；后端 67 项测试通过，提交门禁执行全部本地检查。下一步 1.4。

## 任务 1.4 交付

1.3 提交 `dbd761d`。新增独立 mcp-mock 服务（MCP SDK 2.3.0 Streamable HTTP），使用真实 initialize/list_tools/call_tool；租户与用户范围由服务端注入，不交由模型选择。容器协议验证通过，DeepSeek 真实查询 WO-20261106-001 返回 64% 及 Mock MES 来源。Compose 现在为六服务；新增范围隔离、查无工单和 Schema 变化拒绝测试。后续后台动态发布 Schema 属于 Phase 2。

## 任务 1.5 交付

1.4 提交 `f987c9c`。新增 Alembic 会话/规范消息迁移、带租户和用户范围的会话接口、固定本地测试身份以及官方 AsyncPostgresSaver。Compose 启动先执行迁移；健康接口仍支持无数据库模式。真实模型运行产生的 Checkpoint 关闭连接后可由 graph.aget_state 重建，规范消息和会话在 API 重启后保留，其他用户查询被拒绝。Checkpoint 使用 SDK 自身的版本迁移，与产品表分开管理。下一步 1.6 引入 Run 与持久化事件。

## 任务 1.6 交付

1.5 提交 `4c43e2f`。新增 Run 与事件迁移，数据库行锁与部分唯一索引保证同会话单活动 Run，幂等请求重复返回旧 Run，参数变化返回冲突。SSE 使用持久化事件序号重放，HTTP 断开不取消后台任务。总超时、取消、失败保留部分文本与已产生工具结果。每次 Run 固定模型/限制/工具版本快照，使用 Session Thread 前缀下独立 Runtime Thread；重试创建新 Run、不重放旧工具。上下文读取最近最多 12 轮成功对话且不超过 24000 字符，完整历史仍保留在数据库。进程持有 PostgreSQL advisory lock 限定单 worker；启动将旧未结束 Run 标记中断。真实 PostgreSQL 并发契约脚本和真实 DeepSeek+MCP+SSE+追问(180件)+取消验证通过，脚本位于 scripts/verify-runs.py 和 scripts/verify-live-chat.py。

## 任务 1.7 交付

1.6 提交 `861ecdd`。锁定 assistant-ui 0.15.32，以 useExternalStoreRuntime 对接 FastAPI，自定义桌面聊天布局、会话列表、搜索、流式消息、Markdown/代码块、停止按钮。Vite/Nginx 同源代理 API，SSE 禁用代理缓冲。真实 Playwright 工单查询、刷新恢复、追问 180 件、键盘和停止通过；6 项基础浏览器检查通过，移动业务测试按已确认范围跳过。静态检查、前端测试和构建通过；Chat 构建约 721 KB，有包体警告，未声称完成专项性能优化。

## 任务 1.8 交付

1.7 提交 `6a64e13`。新增工具开始/完成/失败摘要、运行状态与错误提示、显式新 Run 重试、历史 Trace 和 Request ID；消息渲染异常回退安全文本。Markdown 支持表格和代码块，不执行 HTML。浏览器真实工单流式、刷新、追问、停止/重试通过，模拟错误和不受信任 HTML 测试通过；10 项浏览器测试通过，4 项移动业务测试按范围跳过。后端 70 项、前端 3 项及静态门禁通过。进程正常关闭也标记未完成 Run 为 interrupted，用户取消保持 cancelled。下一步最终重启/迁移/容器验收。

## 任务 1.9 与阶段收尾

1.8 提交 `766bc18`。最终全量入口通过：前端 3 项、后端 70 项、浏览器 11 项通过，5 项完整移动业务测试按范围跳过。六服务 healthy，真实 DeepSeek+内置工具/Mock MCP+流式+持久化+重启链路通过；隔离数据库升级/回退/再升级通过。8081 实际 Nginx 页面验证通过。

详见 [Phase 1 验收记录](phase-1-acceptance.md)（含独立提交、命令、演示与限制）和 [Run API 契约](run-api.md)。当前等待负责人验收，后续进入 Phase 2 须获准；不自动合并、推送或部署生产。

## Phase 1 验收反馈：改用官方 Chat Starter

- 以 [assistant-ui 官方组件](assistant-ui.md)替换自行实现的聊天布局、会话列表和工具卡片。沿用官方黑白灰主题；自定义组件留给 EAP 专有能力，例如工单 Generative UI。
- DeepSeek 推理、工具参数和结果、正文分为原生消息片段，保存在当前会话的事件记录中。最终回复以模型完成事件为准，供应商报告长度上限时保留已生成内容并提示未完成。
- 真实 DeepSeek + Mock MES：推理与工具调用回放、流式最终文本、断开重连、刷新、追问 180 件及停止通过。回归门禁通过：前端 3 项、后端 71 项、浏览器 11 项；5 项完整移动业务测试按范围跳过，六服务正常。聊天构建仍有非阻断包体提示。

## Phase 2 任务交付记录

- Phase 2 验收后补充（IMP-008，`7521dc3`，2026-11-07）：官方 Run Activity 合并一次 Run 的推理、执行说明和工具链，最终回答单独显示。服务端显式记录工具前说明分类，未完成文本持续实时展示；错误和确认区域不被隐藏。逐段 SSE、折叠动画、键盘和回放浏览器检查通过。完整门禁为前端 3 项、后端 89 项；相关桌面浏览器 9 项、两端构建和六服务检查通过。真实 DeepSeek + Mock MES、幂等、重连、追问 180 件与取消通过；本地 8081 已更新。下一步按原 PRD 3.1 建立账号、角色、权限与资源关系模型。

- 2.9 复核初期（历史）：官方 `elements/model-selector` 已提交（`ba74cf7`）。此前环境权限变化导致 uv/Docker 访问失败及 pytest 挂起；恢复权限后第一项测试 3 秒通过，六服务 healthy。当时待补齐 Skill 按需读取、通用 MCP 绑定执行、逐次调用禁用检查、幂等重放，以及管理页面的配置/版本/确认入口；这些事项已在下述联调修复与阶段收尾中完成。此前 2.7/2.8 的条目记录的是初始实现部分。

- 2.7 联调修复：使用 Deep Agents 官方 SkillsMiddleware 与 StateBackend 按需读取锁定版本的说明/参考资料，仅允许精确绑定路径；登记 MCP 按指定服务与 Schema 调用，并在远端发现后、真正调用前复核紧急开关。Agent/模型/Skill/工具状态在每次调度边界重查；关闭有数据库聊天时的旧开发调用入口。Run 幂等查重先于配置解析，快照在会话事务内生成。完整门禁通过（前端 3 项、后端 78 项）；隔离数据库实际 Agent 图 + 真实 Mock MCP，以及真实 DeepSeek 已发布 Agent 流式链路通过。新增回归验证运行期间版本锁定、下一次 Run 采用新版、禁用后的幂等重放与逐次工具拦截。2.8 的浏览器验收仍在继续。

- 2.8 联调修复：后台补齐模型 CRUD/测试、Agent 保存草稿/独立发布/版本回退/工具与 Skill 绑定、Skill 文档和历史、工具说明/开关、MCP 注册/编辑/测试/变化确认入口，均组合 Ant Design 默认组件。Vite 代理保留 Host，修正后台同源登录拒绝。Chat 使用官方 model-selector 和 ComposerExtra；首条消息才创建 Session，刷新恢复实际绑定，另开对话可重新选择。隔离数据库浏览器完整流程通过，含真实模型与 Mock MCP 工单查询；两端构建通过。新增确定性推理/工具事件展示、去重及刷新恢复检查；真实供应商测试仅对实际返回的推理要求展示。2.7 修复提交为 `f008417`。

- 2.9 阶段收尾：最终完整入口通过，前端 3 项、后端 78 项、普通浏览器 11 项通过/5 项移动业务按范围跳过；另有隔离控制平面浏览器 1 项完整流程通过。真实加密模型配置 + 已发布 Agent + 登记 MCP + 流式回复通过，真实 Agent 图验证版本固定与紧急禁用。隔离迁移、Run 并发/幂等、重启恢复与六服务检查通过；8080/8081 实际容器页面正常，Chat 管理代理返回 404。临时浏览器库清理复核为 0；本机管理员仍待用户自行初始化。2.8 修复提交为 `92b4364`。验收记录、接口及复现命令已归档；等待验收进入 Phase 3。

- 2.1：Ant Design 布局与登录；同源 API、PBKDF2 密码哈希、8 小时 HttpOnly 会话、登出与请求来源检查。登录及保护接口契约测试通过。单机重启会退出后台登录，默认无密码，使用 `scripts/init-admin.ps1` 初始化。

- 2.2：模型 CRUD、独立配置修订、Fernet 加密和只写凭据、HTTPS 主机白名单与连接测试。隔离 PostgreSQL 验证通过，从本机配置导入的 DeepSeek 以加密保存的 Key 实际探测成功。2.1 提交为 `f729665`。

- 2.3：Agent 草稿与不可变发布版本分离，回退仅更新生效指针。隔离 PostgreSQL 验证旧版本不被覆盖、回退后版本号持续递增、禁用模型阻止发布、引用防误删。2.2 提交为 `1f39cf2`。

- 2.4：Skill 仅接受 SKILL.md 和 UTF-8 参考资料。隔离 PostgreSQL 验证路径越界、脚本及超限 ZIP 被拒，旧文档保留且禁用后不能发布引用。2.3 提交为 `4db9ebf`。

- 2.5：计算器与时间工具从代码注册，统一存储 Schema 版本和启停状态。隔离数据库验证工具历史、显式绑定及禁用拦截，Skill 引用不能扩大 Agent 白名单。2.4 提交为 `8b8bb02`。

- 2.6：MCP Server 通过官方 SDK Streamable HTTP 连接，限制端点白名单、禁止跳转和远端 Schema 引用，发现结果分为已批准与待确认版本，并显示 Agent/Skill 影响。真实 Mock MCP 验证通过；刷新失败不覆盖旧状态、Schema 漂移需确认且旧绑定阻断、工具移除阻断调用。2.5 提交为 `bbf9472`。

- 2.7：运行时按会话绑定的已发布 Agent 解析模型、提示词、运行参数和工具版本，并在真正执行前重新校验 Agent 与资源状态。新增 Agent 无需改 Runtime 或重启；隔离数据库验证公开目录、会话版本绑定及禁用后不再可选。2.6 提交为 `24f74d1`。

- 2.8：后台资源管理使用 Ant Design 官方 Layout/Menu/Card/Table/Form/Modal/Tabs/Upload/Switch/Select；聊天 Agent 入口改用 assistant-ui 官方 `elements/model-selector`，由官方 Popover/Command 元素承载搜索和选择；不新增业务 CSS。前端完整门禁通过：3 个 UI 测试、后端 73 项及类型检查通过。2.7 提交为 `efce405`。

## Phase 3 任务交付记录

- 3.1（`5cbb010`，2026-11-07）：新增 `0010_identity_model` 和身份目录服务，建立企业内账号、角色、固定权限点、用户角色关系、精确资源授权与登录会话模型。随机盐密码哈希、默认无授权、能力和具体资源取交集、禁用/重置撤销登录会话均已验证。历史聊天所有者仅迁移为禁用且无密码的占位账号，原会话归属保持不变。
- 3.1 验证：新增 7 项领域测试通过，完整门禁前端 3 项、后端 96 项及静态检查通过；真实隔离 PostgreSQL 验证跨企业外键拒绝、相同角色 ID 隔离、失败更新原子回退、角色/账号/企业禁用、登录会话撤销和历史归属保留。身份迁移回退/再升级及全库升级/回退/再升级通过。本地 API 已应用迁移，六服务检查与 8081 实际生产包的真实计算器查询通过。
- 交付边界：3.1 完成数据模型和服务层；Chat 固定演示身份已在 3.2 的服务端入口替换为本地账号解析，前端登录页仍待接入。没有将数据库模型测试等同于完整权限系统验收。
- 3.1 后试用反馈（IMP-010，2026-11-07）：优先修复长回答生成和历史滚动时输入框消失的问题。外层官方 SidebarProvider 增加一屏高度约束，消息在官方 Thread 内滚动；继续使用官方 ViewportFooter、Composer 和停止按钮。新增两项浏览器回归，修复前输入框可见比例均为 0，修复后长文本流式、展开过程、停止、刷新、多行草稿、缩小窗口与历史末尾无遮挡检查通过。
- IMP-010 验证与交付：`pnpm check` 通过，前端 3 项、后端 96 项；完整桌面 Playwright 15 项通过，包含真实 DeepSeek 工单查询、刷新、追问和停止。Chat 生产镜像构建通过并更新本地 8081，六服务检查通过；实际 8081 使用既有长历史回答验证输入区、页面高度、内部滚动、回到最新消息、缩小窗口与刷新，浏览器无脚本错误。截图已核对。Chat 仍有既存包体提示；3.2 尚未开始，下一步接通认证与服务端资源授权。
- 3.2（2026-11-07）：服务端接入本地账号 HttpOnly 会话、角色和资源授权解析；管理员可通过受保护接口管理用户、角色、权限点和 Agent/Skill/Tool 精确资源关系。`GET /agents`、Session、Run、运行边界和工具调用前按“用户授权 ∩ Agent 发布绑定 ∩ 启用资源”拒绝越权；知识库权限点保留但实体与检索留在 Phase 4。Chat 登录页面尚未接入，由前端后续完成。
- 3.2 历史验证：旧版本曾通过独立身份合同验证角色推导和资源授权。该授权模型已退役，当前登录、租户、会话所有权和 Agent 目录回归由 `scripts/verify-identity.py` 与对应专项脚本覆盖。
- 3.2 前端衔接历史记录：`scripts/init-user.ps1` 仍用于初始化本地账号和组织角色。登录后由当前租户的已发布 Agent 目录提供可用 Agent，认证契约继续使用 `/api/v1/auth/session`、`/login`、`/logout`。
- 3.3（2026-11-07）：MCP 远端工具统一由服务端注入租户/用户字段，调用前复核当前 Tool 授权、版本、Server 状态和 Scope Policy；新增按身份过滤的 `/tools`、`/skills` 目录。Mock MES 增加租户和工单选择器校验；组件目录留到 Phase 5。
- 3.3 验证：后端 Scope/Schema/远端变化测试通过，真实 API 合同脚本验证 Agent、Skill、Tool 过滤目录，六服务检查通过。下一步为 3.4。
- Phase 3 暂停记录：负责人此前决定在 3.3 后暂停 3.4–3.8，后续已按原编号恢复 3.4；3.5–3.8 仍不重排。
- 4.1（`f169bb3`，2026-11-07）：新增知识库、文档、文档版本、用户/角色文档授权表和受控存储路径映射；新增管理员知识库元数据 CRUD 接口。未提前引入 PDF/DOCX 解析、Embedding 或 pgvector，下一步为 4.2。
- 3.2 Chat 前端接入与体验升级（IMP-015，2026-11-07，时间轴与工具卡片提交 `2451502`，登录提交 `6ec4596`）：基于 assistant-ui 官方 elements（新增 `spec-sheet`、`agent-status`、`connection-state`、`error-state` 及 `utils/range`、`utils/task`），接入 `/api/v1/auth/session`、`/login`、`/logout` 工作助手登录页与侧栏账号退出状态；优化 `RunActivity` 运行时间轴、实时计时与推理/执行说明双层展示；在 `ToolFallback` 折叠栏展示单行结果摘要与 `duration_ms` 毫秒耗时，并用官方 `SpecSheet` 渲染 MES 工单结构化卡片。`pnpm check`（前端 3 项、后端 98 项）与桌面 Playwright 15 项 E2E 全量通过，Chat 容器重建并通过 8081 页面验证。
- 4.2（2026-11-07）已完成管理员文档上传、列表和详情接口，限制单文件 20 MiB，解析文本型 PDF、DOCX、UTF-8 TXT 和 Markdown，原文件与提取文本写入受控持久化目录。文档和版本状态使用数据库事务同步，失败保留安全错误信息，损坏、加密、无文本和超限文档返回明确错误。服务重启后关闭中断解析状态。解析运行在线程中，避免占用 API 事件循环。默认限制属于工程初值，可后续根据业务文档调整。
- 4.2 验证完成，`pnpm check` 通过前端 3 项、后端 107 项及静态检查。容器内独立 PostgreSQL 合同验证四种实际文件解析、存储、事务故障回退、应用重启和中断解析恢复。完整迁移升级/回退/再升级通过。实际知识库卷以 UID 10001 写入，并验证 API 容器重建后保留。后台 20 MiB multipart 通过实际 Nginx 到达 API 认证边界，API 与后台生产镜像更新完成，六服务检查通过。后台仍有既有构建包体提示。Embedding 依赖随后由负责人提供硅基流动凭据解除。
- 4.3（2026-11-07）：Qwen/Qwen3-Embedding-4B、1024 维；沿用原 PG17 Alpine 数据卷，安装固定源码校验和的 pgvector 0.8.7。解析后自动创建持久化索引任务，800 字符分块/100 重叠，保存版本和偏移；多批生成全部完成后原子切换索引，支持失败清理、显式重试和中断恢复。
- 4.3 验证：隔离真实 PostgreSQL + 真实 Qwen 文档向量入库通过；多批失败、部分块清理、任务合并、重试、配置变化拒绝、重启后已发布索引保留通过。全库迁移升级/回退/再升级及四格式上传回归通过。前端 3 项、后端 118 项与静态门禁通过；API/数据库镜像更新，本地六服务正常。管理页和知识检索 MCP 按后续任务接入；真实企业业务评测仍待样例。
- 4.4（2026-11-07）：管理员知识检索测试接口、pgvector 精确余弦排序、来源标题/版本/偏移/引用 ID 与资料不足规则；新增独立知识 MCP 服务，受保护凭证关联活动 Run，服务端重读权限和固定 Agent 版本。Compose 增至七服务。
- 4.4 验证：真实 Qwen 文档/问题向量检索命中预期 MES 规范；空结果、阈值、停用和安全来源合同通过。实际 MCP initialize/list_tools/call_tool 与无效凭证拒绝通过。Agent 工具绑定和用户来源入口留在 4.5；业务质量仍待企业样例。
- 4.5（2026-11-07）：Agent 显式知识库绑定、知识检索工具与运行凭证注入、知识库角色授权、文档用户/角色授权及受保护来源。后台 Ant Design 管理入口通过真实浏览器上传→Qwen 索引→授权→检索来源→Agent 绑定。
- 4.5 验证：真实 PostgreSQL 与独立 MCP 验证租户隔离、权限交集、事务回退、运行中撤权与已结束凭证拒绝。完整门禁前端 3 项、后端 121 项及静态检查通过，针对知识库的浏览器 1 项通过。为保留 Gemini 并行改动，从 4.4 起采用独立 worktree；未绕过门禁，未改 Chat。
- 4.6（2026-11-07）：版本递增与乐观冲突、保留 ACL、旧索引立即失效、显式重建、幂等删除及全部版本文件持久化清理；检索最终复核加入版本和索引任务。
- 4.6 验证：真实 PostgreSQL 验证换版、评分后竞争、解析失败、Embedding 中删除、故障清理与重启重试；四格式上传和全库迁移升级/回退/再升级通过。后台浏览器 1 项覆盖上传、授权、真实 Qwen 检索、换版、重建、删除与 Agent 绑定；完整门禁随任务提交运行。
- 4.6 提交门禁通过：前端 3 项、后端 122 项及完整静态检查。
- 4.7（2026-11-07）：三篇模拟企业资料与六题评测集，实际 Qwen 检索 top-1 和 recall@5 均 4/4，无关拒答 2/2；返回来源精度 4/6，阈值待企业集校准。已发布 Agent、实际 Qwen 聊天模型、独立 MCP、Embedding、流式答案和受保护 v1 来源通过；删除后新会话实际检索得到资料不足，撤权后来源与 Agent/KB 目录拒绝。
- 4.7 外部服务：本轮 DeepSeek 上游不可用，未将其知识链路计为通过；显式一次性测试选择硅基流动 Qwen/Qwen3-30B-A3B-Instruct-2507，未改默认部署配置。加强检索前置提示，并记录模型跳过工具的可靠性限制。
- 4.7 回归：后台知识库浏览器 1 项、旧资源发布/官方选择器/登录/实际工单查询 1 项通过（后者使用 Qwen）；桌面确定性交互 13 项通过。两端构建、更新 API/知识 MCP/后台和七服务验证通过；Chat 代码与 Chat 镜像未改。完整门禁在阶段提交执行，业务质量及正式性能验收另行补充。
- 5.1（2026-11-07）：建立 `control_ui_components` 与不可变版本表，登记四个 assistant-ui 结构化组件和 EAP `work_order_card` manifest；后台使用 Ant Design 官方组件管理说明和启停。Agent 支持组件版本绑定，发布/运行/用户目录按 `ui_component.use` 与精确资源授权复核；本地测试角色自动获得启用组件授权。5.2 接入 Chat renderer。
- 5.2（2026-11-07）：Run 快照记录允许的 UI 组件版本，工具事件携带 `ui_components`；Chat 用 assistant-ui 官方 `makeAssistantToolUI` 接入 `mes_get_work_order`，通过固定 Schema 和版本授权后使用官方 `SpecSheet` 展示，异常与不兼容结果回退为 ToolFallback。等待负责人验收后再进入 5.3。
- Phase 5.2 后端契约补充（2026-11-07）：工具事件从控制平面带出 `display_name`，新增 `category`，Skill 虚拟文档读取新增 `skill_path`；`transcript-events` 移除 `reasoning.delta` 回放。未修改 `apps/chat` 和前端 E2E，等待 Gemini 按新契约接入。
- 5.3（2026-11-08）：后台 Generative UI 页面补充首批代表性组件目录和版本历史 Drawer，可查看 renderer key、来源包、Schema、manifest 和指纹；控制后台浏览器验收覆盖目录、工单组件历史、启停与 Agent 绑定。等待负责人验收后进入 Phase 6。
- 3.4（2026-11-08）：模型适配开启流式 Usage，AgentRuntime 标准化四类 Token 并对取消/缺失 Usage 估算；新增版本化价格、用户积分账户、最低预留、用量记录、积分流水和管理查询接口。等待负责人验收后继续 3.5–3.8。
- IMP-021 Chat 过程适配与失败工具内聚（2026-11-07，后端提交 `4d4a74f`）：`thread.aui.tsx` 移除失败工具与未完成工具的 `attention` 外置分流，失败工具统一收在 `RunActivity` 时间轴内部展示，消除过程块外重复挂工具卡片的问题；`run-activity.tsx` 与 `tool-fallback.aui.tsx` 对失败工具使用红色时间轴节点、红色图标/标题与淡红错误码摘要胶囊明确标出；`transcript.ts` 与 `api.ts` 对接 `message.segment.completed` 的 `source`（`model_commentary` / `reasoning_summary`）与 `stage`（`before_tool`）事件契约。`pnpm check`（前端 3 项、后端 127 项）与桌面 Playwright 15 项 E2E 测试全部通过，Chat 容器重建并验证 `8081`。

## Phase 3.5 交付

- 新增 0017：独立审计表、数据库追加保护、Run Trace ID；运行/工具/用量与配置操作、权限拒绝审计，脱敏后的后台分页查询。设计与 Gemini 衔接见 [治理闭环设计](phase-3-governance-design.md)。
- pnpm check 通过：前端 5 项、后端 136 项，Ruff、Pyright、格式与类型检查通过。隔离 PostgreSQL 合同脚本验证追加保护、脱敏、Trace 和删聊天后的审计留存；未调用外部模型。
- 修复真实数据库发现的会话删除顺序外键问题。未修改 apps/chat、apps/admin 或 tests/e2e；页面接入仍待 Gemini。当前提交 Hash 按文末 git 查询命令获取。

## Phase 3.6 交付

- 3.5 提交 ac0ab21。新增 0018，waiting_confirmation 纳入全部活动状态与取消保护；采用 Deep Agents 原生 interrupt 和持久化 Checkpoint，在同一 Run/seq 恢复。
- 管理员显式开放且支持幂等键的写工具才可绑定；用户决定、参数哈希、服务端一次性 capability 与最终 MCP 调度核销组成执行门禁。新增真实 MCP 模拟写备注工具，持久化幂等收据，直接绕过平台确认被拒。
- 新增确认决定接口和 confirmation.* 回放；拒绝/取消/过期均不执行写入，已调度写操作不允许盲目重试。服务重启作废未完成确认并保留历史事件。
- 隔离 PostgreSQL + 模拟流式模型 + 真实 MCP 验证原生暂停/恢复、工具开始去重、并发相同决定幂等、决定冲突、拒绝/取消/过期与刷新回放。另修复真实落账发现的 3.4 SQL 占位符数量错误。完整门禁结果随本任务提交记录。

## Phase 3.7 交付

- 3.6 提交 `5d5bdda`，完整门禁通过前端 5 项、后端 138 项。新增 0019：租户/用户/Agent 每日 Run、模型次数、Token、积分策略和持久化计数；模型调用前原子预留 Token，按剩余额度缩小输出上限，结束按实际/估算用量结算。积分保持轻量启动预留与每步结算。
- Redis 原子窗口限制 Run 创建请求；服务不可用时拒绝新调度。实际工具调用边界重新检查用量并应用超时；Run 记录累计执行时间，确认等待不计入总超时。
- 新增 `/usage/me` 和后台配额查询/设置接口；管理员用量查询强制部署租户隔离。聊天删除保留用量、积分流水和已消耗计数，迁移回填既有用量。缺失/部分 Usage、合法零值、中文推理和工具参数均有计量测试。
- 隔离 PostgreSQL + 真实 Redis + 模拟流式模型验证每步结算、并发争抢、输出额度收缩、取消流估算及删聊天保留历史；未将其视为供应商账单核对。完整门禁结果随本任务提交记录，前端由 Gemini 统一接入。
- `pnpm check` 通过：前端 5 项、后端 145 项，Ruff、Pyright 与格式/类型检查通过。全库隔离 PostgreSQL 迁移升级→回退→再升级通过。

## Phase 3.8 交付与后端收尾

- 3.7 提交 `a7a27bd`。新增隔离 HTTP 合同脚本，真实 PostgreSQL/Redis/MCP 与确定性模型流覆盖用户登录、跨用户/租户访问、原生 RunManager 确认恢复、并发决定、凭证复用、参数篡改、拒绝/取消/过期、运行中撤权、SSE 补取、审计与用量留存、三作用域配额和积分耗尽。
- 修复过期扫描的决定竞争与临时故障后重试，SSE 每批输出前复核权限；已批准但未执行的确认也会在取消时作废。工具终态在持久化边界去重，Run 结束时关闭未完成工具；审计空分页保留总数。新增迁移历史用量回填及孤立历史回退/再升级验证。
- 完整阶段入口通过前端 5 项、后端 147 项、两端构建、Playwright 18 项（15 桌面及 3 基础窄屏）、七服务健康与数据库/Redis 连接；12 项完整移动业务按既定范围跳过。新增治理页面的浏览器验收由 Gemini 在前端接入后补充。真实企业写操作仍待业务系统，不能把模拟 MES 作为真实业务验收。
- 完整证据和接入清单见 [Phase 3 治理验收](phase-3-acceptance.md)。本任务未改 apps/chat、apps/admin 或 tests/e2e，未推送/合并 main，不进入 Phase 6。
- Phase 3.4–3.8 Chat 与 Admin 前端治理接入（2026-11-08，后端提交 `ea37f96`）：
  - Chat 端（`apps/chat`）基于 assistant-ui 官方 `ToolFallbackApproval`、`ToolFallbackApprovalReceipt`、`RunActivity`、`ThreadListSidebar` 与 `useExternalStoreRuntime` 的 `onRespondToToolApproval`，完整接入 `confirmation.required/completed/rejected/expired/cancelled` 写操作确认流、`waiting_confirmation` 活动状态保护、确认备注回传与稳定 `Idempotency-Key`、`/api/v1/usage/me` 可用积分与额度状态胶囊、配额/限流中文错误提示及 `trace_id` 追溯展示。
  - Admin 端（`apps/admin`）基于 Ant Design 官方组件，在 `ToolsPanel` 增加写操作治理说明与写入许可开关/按钮，并新增 `审计日志`（`AuditPanel`）、`配额与限流`（`QuotasPanel`）、`用量与积分`（`UsagePanel`）三个治理页签，支持追加式脱敏审计查询与详情抽屉、多作用域配额策略与当日计数、版本化模型价格目录、用户积分账户充值/扣减及日度/明细用量统计。
  - 验证结果：`pnpm check`（前端 5 项、后端 147 项及全量静态检查）、Chat 端恢复与确认 E2E（`tests/e2e/recovery.spec.ts` 6 项桌面测试）、控制平面浏览器 E2E（`tests/control-plane/governance.spec.ts` 与 `tests/control-plane/resources.spec.ts`）以及 `chat` / `admin` 生产容器重建与七服务 `verify-compose.ps1` 全部通过。

## Phase 5 官方 present 后端闭环补充

- 前序 Gemini 治理页面提交 `9ca4fc3`。本任务按负责人要求仅修改后端、后端验证脚本与文档，新增 `assistant-ui:generative-ui` Registry、只读 `builtin:present`、18 种词表与四类 Chart；参数为官方扁平 `_type` 根节点，顶层 function schema 为 object。
- 新 Run 取工具与组件授权交集，自定义 Agent 还需组件绑定；模型工具列表和实际执行白名单双重过滤。默认 Agent 每次调度也重查组件权限和开关。通用提示引导图表/表格使用 present、标注模拟数据，并给出可修正的校验反馈。
- `tool.completed.data.result` 保存完整、规范化和脱敏的节点树，SSE 与 transcript-events 共用，不经过 2,000 字 summary 或 20 项数组截断。限制 6 层、100 节点、64 KiB 与各组件字段大小，不执行动作、代码或任意 CSS，不加载 Markdown 图片。
- 真实 PostgreSQL/Redis + 原生 SDK 图验证默认/自定义 Agent、工具与组件双授权、两个开关、模型输出期间撤权、幂等种子及完整 30 点事件回放。真实 `Qwen/Qwen3-30B-A3B-Instruct-2507` 与 `deepseek-flash` 均完成工具调用、校验和最终回答；供应商缺少字段/错误属性可修正，测试不等同真实企业数据验收。
- 兼容修复：Schema 数值上限使用精确 `10^15` 整数，解决 JSONB 表示变化及硅基流动对 `10^100` 返回 HTTP 500；通过同接口 basic / 小上限 / 大上限对照定位。本机保留两版验收草稿，当前组件/工具为 v3，fresh DB 为 v1；已通知 Gemini renderer 支持 v1/v2/v3。
- 检查：`pnpm check` 最终结果随提交 hook 留存（前端 7 项、后端 183 项）；36 项 present 专项、Ruff/Pyright 和 `verify-present.py --siliconflow` / `--live` 均通过。本地 API 镜像已重建，`verify-compose.ps1` 七服务和数据库/Redis 连接通过。
- 控制平面整组首次为 2 通过/2 失败：资源用例与治理用例共库导致重复确认假设，UI 用例受 Drawer 退出动画影响。资源用例独立库通过；Gemini 修复上述两个前端测试后报告整组 4 项通过。两个文件不纳入本后端提交，随其前端工作独立提交。
- 联调文档见 [官方 present](generative-ui-present.md)。Gemini 已复核契约无阻塞；下一步由其安装官方包并使用完整 result 接入主消息图表，仍使用现有 RunActivity 与 ToolFallback。本任务不进入 Phase 6，不推送或合并 main。当前提交通过 `git log -1 --oneline -- apps/api/src/eap_api/generative_ui.py` 查询。

## Phase 4 知识库工作台后端进阶补充

- 2026-11-09，前序 present 后端 `1fe1076`、Gemini Chat 接入 `07d760d`。新增 `0020_knowledge_configuration`：知识库分段/检索 JSONB 默认值、索引任务规则快照及指纹。旧 PUT 不传配置时保留已有设置，已入队任务不受后续编辑影响，失败重试保留规则。预览与索引共用切分器，记录预处理后的字符偏移；文档重建支持单次覆盖。
- 新增管理员 `chunk-preview`（text/document_id 二选一、只读内存试切）与 `documents/{id}/chunks`（仅 active 成功索引、字面关键词筛选、稳定分页）；共享文档锁防发布切换时 count/items 不一致。无活动索引不展示半成品，跨库或已删除文档拒绝。
- 检索支持 semantic/full_text/hybrid。全文以中文二元词和完整编码边界覆盖得分运行，无需 Embedding I/O 或当前 profile 匹配；混合分别取两路候选并集后加权归一化。来源增加语义/关键词/精排分。可选 `/rerank` 使用部署端点/模型，限制超时、响应、索引与得分格式，异常明确降级为基础排序并返回 diagnostics。
- Agent MCP 与管理端共用持久化策略；多库按各自规则召回后按库内排名交错合并、总量上限 20。检索前固定版本集合，Embedding 后、Rerank 前后与返回前复核当前身份、绑定、文档权限及索引版本。受保护来源沿用实时授权。
- 验证：`pnpm check` 全量通过，前端 10 项、后端 206 项，ESLint/Prettier/TypeScript/Ruff/Pyright 均通过。`verify-knowledge-workbench.py --live` 在隔离真实 PG 验证预览/入库一致、规则冻结、分页/重建、中文/编码、超过语义 Top-N 的关键词命中、多库策略、精排前后撤权与换版；向量/竞争测试使用确定性数据，另外使用真实 Qwen Embedding、BAAI/bge-reranker-v2-m3 及实际检索链路验证供应商协议与排序。真实精排验收仅在临时进程中复用已有硅基流动凭据，没有写入 `.env` 或启用默认精排。
- 既有 `verify-index.py`、`verify-retrieval.py --live`、`verify-knowledge-permissions.py`（含独立 MCP 实际采用保存的 full_text 策略）、`verify-knowledge-lifecycle.py` 与全库迁移升级→回退→再升级均通过。未修改的 `tests/control-plane/knowledge.spec.ts` 1 项浏览器上传→索引→授权→检索→换版→重建→删除→Agent 绑定回归通过。
- 本地 API 与知识 MCP 已更新、应用迁移，`verify-compose.ps1` 七服务健康、三端 HTTP 与 PG/Redis 连接通过。前端文件与前端测试没有纳入本任务；Gemini 已评审 [工作台接口](knowledge-workbench-api.md) 无接口阻塞，待收到后端提交后接入页面。原有并行改动继续保留，三个共享配置文件仅提交本任务的 Rerank 增量。
- 限制：关键词策略是无需插件的工程基线，未宣称中文语言学分词、BM25 或大规模性能验收；混合阈值与权重须结合业务问题校准，真实企业文档与标准问题集仍待提供。不进入 Phase 6，不推送/合并 main。提交可用 `git log -1 --oneline -- apps/api/src/eap_api/knowledge_config.py` 查询。

## Phase 4 父子分段、经济索引与模型库绑定补充

- 2026-11-10，接续 `0f8b913`，按负责人在 Gemini 会话中的授权对齐三项后端扩展。新增 `0021_knowledge_index_modes`：知识库索引方式、关键词数量及模型引用；任务冻结索引方式与 Embedding 模型版本；父块可无向量，子块以租户复合外键级联管理，关键词建立 GIN 索引。原通用高质量默认与旧 PUT 保持兼容。
- 父子分段共享预览/索引实现，支持段落或完整全文父块，子块零重叠切分、绝对偏移。全文超限明确拒绝；只对子块生成向量/执行精排，按最佳子块归并父块，来源正文保留完整上下文；Chunk 页面增加 `child_chunks` 和 `keywords`，检索增加 `child_hits` 和 `keywords`。
- 经济模式以本地文档 TF/IDF、中文二元词与完整编码提取关键词，不依赖任何模型密钥；索引不生成向量，检索强制 GIN 倒排并禁外部精排。模型库绑定读取加密配置、复用 HTTPS/域名白名单，凭据不进入索引记录或响应；显式失效绑定不偷换部署模型。Embedding 索引冻结模型版本，历史引用阻止删除；无绑定继续使用环境默认。
- 已通过后端 Ruff、格式、Pyright 和 pytest 215 项；新增 `verify-knowledge-modes.py` 的真实 PostgreSQL 合同覆盖无密钥索引、子块向量/精排、预览一致性、最佳子块归并、模型版本冻结及禁用、同 KB/文档/任务/父子 ID 跨租户隔离、第二批 Embedding 时换版/删除后的级联清理、Rerank 撤权和带数据回退/再升级。外部 I/O 的竞争测试使用确定性数据；另用真实 Qwen3-Embedding-4B 与 Qwen3-Reranker-4B 验证模型库凭据调用，此时环境 Embedding/Rerank Key 为空。
- 既有工作台、索引任务、文档生命周期、权限/独立 MCP 和全库迁移脚本全部通过。新增独立 MCP 进程使用真实运行凭证、身份/Agent/工具/知识库授权，验证持久化经济/父子策略及真实模型库 Embedding/Rerank；外部环境密钥仍为空。迁移回退还验证中断通用任务的空向量清理、原通用活动索引保留与新检索枚举兼容转换。
- 最终验证：`pnpm check` 前端 10 项、后端 215 项及全部静态检查通过。API 镜像构建、本地 API/知识 MCP 更新和 `verify-compose.ps1` 七服务、三端 HTTP、PG/Redis 均通过；两服务模型域名白名单通过共享配置保持一致。首轮门禁曾被 Gemini 编辑中的前端 lint/类型错误拦截，已由其修复并重新完整通过，没有跳过检查。前端页面和前端测试未纳入本任务；Gemini 在收到后端 Hash 后运行新版知识库页面 E2E，此项尚未计为本轮通过。接口与边界见 [工作台契约](knowledge-workbench-api.md)，复现命令见 [本地开发](development.md)。
- 限制：固定向量维度仍为 1024；中文关键词是可解释的本地基线，经济关键词预算可能影响召回，非中文语言学分词或 BM25。更换向量模型/端点、切换索引方式后需重建；迁移回退会使经济/父子派生索引失效但保留原文/ACL。真实企业业务质量及大规模性能仍待独立验收，不自动进入 Phase 6。提交通过 `git log -1 --oneline -- apps/api/src/eap_api/knowledge_models.py` 查询。

## 分隔符与真实文件预览修正

- 2026-11-10，接续父子/经济索引提交 `f779817`（IMP-036）。根因是旧切分器只在最大长度末四分之一寻找分隔符，并继续混合不同短段；创建向导又在浏览器复制旧逻辑，PDF/DOCX 使用示例文本代替真实解析。新 v4 切分器先按分隔符独立切段，Markdown 识别围栏外 ATX 标题并连接标题/正文，超长单元内才重叠；保留代码和源偏移，不按 KB 编号硬编码。
- 新增管理员独立 `/knowledge-bases/chunk-preview` 文本和 `/chunk-preview/file` multipart 预览；不需要先创建知识库，不落库/存储、不调用模型。四格式与正式上传共享校验、解析、切分、关键词；已有文档模式读取真实 media_type。预览和 Chunk 分页返回 chunker 指纹。旧队列/失败重试保留旧算法，没有快照的早期任务保留原默认；新重建才采用 v4，现有文档与索引不批量改写。
- 负责人追加授权后完成当前工作区 Admin 功能接入：真实文件 API 替代前端算法/假示例，参数变化短暂防抖、切换文件/卸载取消请求、丢弃过期结果，失败显示错误并禁止保存；旧索引提示预览/重建，预览明确前20段与全文总数。现有界面布局和设计草稿保留，不修改 Chat。
- 已通过 Ruff、Pyright、pytest 227 项和完整 `pnpm check`（前端11项）；真实 PG/HTTP 四格式预览→上传→发布内容/偏移/关键词/数量/指纹完全一致，认证、无写入、错误边界、v3与无快照v1重试、新规则显式重建通过。负责人原文件只读挂载测试为41段；Playwright两项使用同一原文件验证800/100及1024/50预览、经济索引与已发布41段，以及慢请求后换文件、无效UTF-8拒绝和恢复。原工作台、父子/经济/独立MCP与索引生命周期脚本均通过。分段回归无需外部模型，不将其表述为新增业务召回质量验收。
- 本轮后端、脚本、测试和文档独立提交；前端功能修改与浏览器用例随当前已有的未提交界面草稿保留，避免把整套并行界面设计混入修复提交。提交可通过 `git log -1 --oneline -- apps/api/tests/test_knowledge_chunking.py` 查询。Admin/API 镜像构建、本地 Admin/API/知识 MCP 更新和 `verify-compose.ps1` 的七服务、三端 HTTP、PG/Redis 全部通过；构建仍有既有包体大小提示。复现命令见开发文档，接口见知识库工作台契约。

## Agent 角色授权界面补充

2026-11-12，负责人确认权限页面直接按角色分配 Agent，不提供按 Agent 反向分配入口。Admin 已将原功能权限与五类资源选择改为角色列表、Agent 分配列表、状态提示和能力摘要，工具、Skill、知识库与组件继续在 Agent 编排中配置并随已发布版本展示。保存沿用现有角色接口，角色已有的系统管理权限保留，旧业务能力点不再由页面单独勾选。

本地 Admin 类型检查、完整 `pnpm check` 和隔离控制平面 Playwright 已通过。浏览器用例使用独立数据库覆盖六页身份流程，并确认权限页无旧功能权限复选框、角色搜索可用和空 Agent 场景可用。设计稿已经在 320、375、768 和桌面宽度检查无横向溢出，并验证角色切换、筛选、保存、撤销、详情抽屉和键盘焦点。当前本地运行容器未因本次前端改动重建，生产镜像更新留待提交后执行。
