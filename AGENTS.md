# EAP 开发约定

## 需求依据

阅读 docs/requirements 中的 EAP_PRD_v1.6_Development_Plan.docx 和
EAP_PRD_v1.7_Decision_Supplement.md。后者的明确调整优先。V2 规划不是当前实现范围。

## 当前范围

Phase 1 已获负责人验收；Phase 2 控制平面（2.1–2.9）已获确认并完成本地交付。
Phase 3.1–3.8 后端及安全合同已完成，按与 Gemini 评审一致的契约交付；治理Chat和后台页面已由Gemini接入，产品阶段验收仍待负责人确认。Phase 4.1–4.7 和 Phase 5.1–5.3 工程完成，真实企业文档与业务评测集尚待提供，不自动进入 Phase 6。
负责人后续授权的补充任务允许必要的Chat/Admin功能对接及浏览器测试，继续优先复用官方组件；当前办公文件按「模型代码 + 内置格式Skill + Docker任务沙箱」实施，内部Skill随内置工具发布，不进入后台Skill管理。文件排版质量暂不作为本轮重点，不自动扩大到通用execute或Phase6。
沿用固定 Monorepo、React/TypeScript/Vite/Ant Design、Python 3.12/uv/FastAPI、PostgreSQL/Redis 技术栈。

## 执行与提交

- 按当前阶段编号顺序工作，一个任务一个逻辑提交；当前阶段内可以连续推进。
- Phase 4 独立 worktree 保留；Phase 3.5 起在 C:/Dylan/AI/EAP 的 feat/phase-3-governance 上续接 3.4 `36ab39b`，保持 Gemini 已提交改动，不直接向 main 添加实现。
- 提交前执行当前已建立且适用的检查，检查 git status、git diff 和敏感文件。
- 提交使用英文 type/scope 和简体中文描述，例如 chore(repo): 初始化仓库。
- 不跳过失败检查，不虚构测试结果或远程地址，不写入密钥。
- 阶段完成后报告交付、命令、结果、提交 Hash 和限制，等待负责人验收再进入下一阶段。
- 未授权不推送、合并 main、创建发布 Tag 或部署到生产环境。

## 本地环境

使用 PowerShell 作为本地检查入口。远程 CI 与自动部署后置，不阻塞 Phase 0 本地验收。
Node.js 固定 24 LTS，Python 固定 3.12；不得为了现有环境静默更换技术基线。
Docker Compose 项目名为 eap-dev/eap-test/eap-prod，不使用 container_name。

## 质量入口与结构

- 本地工具可通过 `. ./scripts/activate-tools.ps1` 加入当前 PowerShell 的 PATH。
- 提交门禁 `pnpm check` 覆盖前端 lint/format/typecheck/Vitest 和后端 Ruff/Pyright/pytest。
- 阶段验收使用 `pwsh -NoProfile -File scripts/ci-check.ps1 -IncludeE2E -IncludeDocker`，先启动 Compose，释放 5173/5174 端口。
- API 使用 /api/v1 前缀，配置和 Schema 独立，数据库迁移统一 Alembic。
- 前端 strict，组件 PascalCase；后端类型标注完整，模块 snake_case。依赖通过 pnpm/uv 锁文件维护。
- 不打印完整 Compose 解析配置、凭据或敏感请求内容。`.env`、`.tools`、`.local` 不入库。
- V1 桌面浏览器优先；不提前建设完整移动端交互，低成本响应式检查可以保留。
- Chat 优先直接使用 assistant-ui 官方 Chat Starter/组件注册表及其默认黑白灰主题。已有标准组件不重复实现；EAP 自定义集中于数据适配、中文文案和确有业务需要的界面（例如通用业务卡片）。
- 自研 Generative UI 业务卡片（`eap:*`）必须严格遵守 `docs/generative-ui-standard.md`（A 骨架 + B 凭证细节、跨业务通用、零字段名硬编码、不反复微调官方 `present` 原子样式），且每新增或实质升级一个自研卡片都必须同步补齐 Admin `UiComponentsPanel` 的实时渲染预览、示例 JSON 及 `AgentsPanel` 工具依赖联动。
- Chat 组件先查 `@/components/assistant-ui/elements` 官方目录；例如 Agent 选择复用官方 `model-selector`。目录无对应能力时再使用官方 shadcn/Radix 组件。
- 管理后台直接组合 Ant Design 官方组件和默认样式；不重复开发通用布局、表单、表格、弹窗等组件。
- 目录职责见 docs/architecture.md，复现命令见 docs/development.md。

## 进度维护

- docs/progress.md 是持续维护的进度入口，README 保留链接。
- 开发和验收中额外发现的改进持续追加到 docs/improvements.md，记录发现阶段、补充阶段、问题、修改、验证和提交，并与进度同步。
- 每个任务提交同步更新其状态、交付、测试结果、阻塞和下一步；开始或解除阻塞时及时更新。
- 区分代码实现、离线测试、真实外部服务验收；缺少真实模型凭据时不得将 Mock 成功标记为真实接入通过。
- 当前任务的提交 Hash 可通过文档记录的 git 查询命令获取，下次任务更新时补入已生成的 Hash，避免在文件中自引用提交 Hash。
