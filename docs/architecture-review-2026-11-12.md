# EAP 架构与代码规范审查

审查日期：2026-11-12（Asia/Shanghai）
审查目的：在继续扩展企业 Agent 治理能力前，记录当前前后端代码规范、模块边界、运行架构和缺失能力，区分现有交付、架构风险和后续候选工作。

本次审查基于当前 `feat/phase-3-governance` 工作区、现有架构说明、阶段验收文档、运行代码和测试目录完成。审查没有修改业务代码，也没有把建议标记为已交付功能。当前基线提交为 `82c4e6c`。

## 现有文档基线

现有文档已经覆盖开发入口、架构说明、控制平面接口、Run 契约、模型适配、知识库、MCP、办公文件、交互工具、工作区和多个阶段验收记录。`progress.md` 适合作为状态入口，`improvements.md` 适合记录发现与补充，阶段验收文档保存具体证据。本文件补充跨模块的结构审查，不替代这些契约文档。

## 2026-11-16 共享 API 与 Run/SSE 契约核对与实施

核对基线为 `5d312c4`，关联 IMP-075。负责人暂缓模型目录与能力声明，转而检查共享 API、Run 和 SSE 契约。本节记录源码与本地运行接口的核对结果，以及首批实施建议。

核对时发现的缺口集中在以下边界。

| 边界                     | 核对结果                                                                                                                                       | 实施方向                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Run 与 Session HTTP 响应 | 路由主要返回 `dict[str, Any]`。本地 OpenAPI 中，创建/查询 Run 为允许任意字段的 object，回放为任意 object 数组                                  | 以现行响应和历史数据为基线定义明确的响应模型，导出字段、状态及可空语义    |
| SSE 事件                 | 后端事件入口使用字符串与字典。当前 SSE 路由的 OpenAPI 200 响应为 `application/json` 与空 schema，实际通过 `StreamingResponse` 发送 `run_event` | 明确 `text/event-stream` 文档，并独立导出事件信封及各类 payload 的 Schema |
| Chat 事件消费            | `RunEvent.kind` 和 Run 状态是字符串，事件 data 汇总大量可选字段，入口通过 `JSON.parse(...) as RunEvent` 断言                                   | 从同源定义生成以 kind 区分的事件联合，在网络入口校验未知 JSON             |
| 已有管理与认证接口       | `AgentView`、`ModelView`、`PageView`、`UserSession` 等已有 Pydantic 定义，前端仍手写对应类型                                                   | 将现有响应模型纳入生成流程，按模块替换线上传输类型                        |

首批建议覆盖错误响应、版本引用、公开 Agent、Session、Run、提问回答，以及正文、工具、来源、配额和运行状态事件。SSE 实时消息与 `transcript-events` 回放应引用同一套事件定义，生成依据覆盖当前实际发送与持久化的数据。工具结果和组件数据按已有版本化契约保留明确的扩展位置。

后端 Pydantic 作为契约来源，HTTP 经 OpenAPI、事件经 JSON Schema 导出，再生成到 `@eap/contracts` 供 Chat 和 Admin 使用。类型检查之外，SSE 入口还需要运行时校验。生成与一致性检查应可离线执行，并加入 `pnpm check`，使后端修改字段后能够发现未同步的生成文件或前端使用点。

共享范围按线上传输对象划定。管理端 Agent 视图和 Chat 公开 Agent 视图对应不同接口，应分别命名。前端 `Catalog` 聚合、表单状态和从消息推导出的提问 `inactive` 状态属于界面模型。现有 Run/seq、幂等、重连、事件回放和历史快照语义作为实施验收依据。

核对记录已提交为 `1f5dd6b`，随后经负责人授权进入 IMP-076 实施。新增 `chat_contract.py`，为 Session、Run、公开 Agent、回答回执定义响应模型，使用具名 `RunEvent` 联合声明18类持久化事件。SSE 文档声明 `text/event-stream`，通过 `x-eap-event-schema` 指向相同事件定义，历史回放采用同一联合。写入事件前验证 payload，异常随现有事务回滚。

新增 `@eap/contracts`，从服务端 OpenAPI 生成全部已声明接口的 TypeScript 定义，并从事件与错误 JSON Schema 生成浏览器可直接执行的 Ajv 校验器。Chat 核心 DTO、状态和事件改为引用共享类型，Admin 先接入版本引用、Agent/模型配置与标准错误。前端乐观 Run、表单默认值、Catalog 聚合和提问 `inactive` 等界面状态继续使用从生成类型派生的视图。

`pnpm contracts:generate` 更新生成文件，`pnpm contracts:check` 比对服务端定义与已提交产物，后者已进入 `pnpm check`。安装依赖后，生成使用固定测试配置，不启动应用生命周期、数据库、Worker 或模型服务。运行时校验器提前编译，浏览器直接执行生成代码。

当前批次覆盖聊天主链路。知识库详情、Artifact 进度等仍有手写 DTO，管理端其余目录逐模块迁移。动态工具结果、工具 metadata 和 Agent 快照保留明确扩展字段，已有组件和工具专用校验继续约束其内容。未来新增事件需更新服务端联合并重新生成。

完整门禁通过，包含前端 101 项和后端 430 项测试，生产构建与 17 项桌面浏览器回归通过。部署库中的 1239 条事件、5 个 Run 和 3 个会话通过只读校验。隔离数据库验证 HTTP 与 Deep Agents 恢复，以及非法事件的事务回滚和后续序号连续。生成一致性检查通过故障注入验证。详细证据与剩余边界记录在 IMP-076。

## 2026-11-15 主线进度核对

核对基线为 `89061cd`，关联 IMP-074。负责人要求确认架构待办做到哪里，以便接回重构主线。本节结合当前源码、进度记录和提交历史列出完成度，后续章节保留最初审查的问题背景。

目前完成了两块主要工程工作，即 API 与 Run Worker 首轮拆分、本地组织身份与 Agent 单一授权。模型适配修复已在审查前交付，之后另有后台列表和 Chat 体验补充。

| 原审查事项                     | 当前状态     | 已完成的交付与剩余范围                                                                                                                                                                        |
| ------------------------------ | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API 与 Run Worker 边界         | 首轮完成     | `d970fc5`，独立 Worker、PostgreSQL 领取与租约、SSE 和提问恢复。知识索引与 Artifact 编排仍由 API 管理，多 Worker 和可靠重试待后续处理                                                          |
| 本地企业身份与成员授权         | 本地版本完成 | `0857361`、`63ad6c1`、`bef6e9e`、`3d798ca`，租户/组织、部门、人员、角色、按角色分配 Agent，移除下游资源独立授权和工具确认闸门。后续补充了账号反查租户。外部企业身份接入和租户生命周期仍待处理 |
| 模型目录、连接身份与能力声明   | 待重构       | 已有版本化模型、模型适配器和前端能力推断/覆盖。后端仍将连接、凭据和模型配置放在同一条模型版本中，尚无正式连接目录与统一能力契约                                                               |
| 前后端共享 API/Event Contracts | 首轮已实现   | 2026-11-16 接续 IMP-076，服务端 DTO、18 类事件、共享包、运行时校验和生成一致性检查已接通。其余资源 DTO 按模块继续迁移                                                                         |
| 后端路由、应用服务与 SQL 分层  | 待系统拆分   | 运行进程边界已拆出，`RunManager` 仍组合 Agent 解析、配额、工具绑定、Runtime 与产物编排，各资源模块仍包含路由、业务和 SQL                                                                      |
| Admin 大型组件拆分             | 部分完成     | 身份管理六页面、列表卡片、分页和加载状态已改进。知识库、模型和 Agent 页面仍是千行级组件，数据 hooks、表单与展示的系统拆分待继续                                                               |
| 生产生命周期与 Readiness       | 待处理       | `main.py` 仍通过 `environment != "prod"` 控制完整聊天和管理链路，健康接口主要报告存活                                                                                                         |
| 企业身份、完整审计、CI 与观测  | 待完善       | 已有本地身份、追加审计、配额、本地门禁与部分真实模型验收。OIDC/SAML/SCIM、审计变更差异与可靠投递、远程 CI、指标和完整供应商回归矩阵待后续处理                                                 |

建议下一项先处理模型目录、连接身份和能力声明，随后建设共享契约，再逐步处理后端分层与 Admin 大型组件。模型目录的接续目标是让 Agent、知识索引和后台根据明确的用途及能力选择模型，并使连接、凭据、模型条目和版本具有稳定身份。现有名称推断可作为后台提示，运行规则应依赖服务端正式声明。运行继续通过 Deep Agents 和模型适配边界接入。

成员业务授权按已确认的 Agent 粒度推进，工具、Skill、知识库和组件由 Agent 发布配置绑定。旧审查中的独立资源授权及工具调用确认已由 IMP-060 收敛，后续重构应使用这一现行契约。

## 当前实现基线

- Deep Agents 仍是 Agent runtime。模型、工具、Skill、知识库、权限、事件和前端通过 EAP 自有边界接入。
- 模型适配已经从 runtime 中抽出。官方 DeepSeek 和 OpenAI-compatible 网关由适配层处理协议字段、推理内容和流式用量。
- 控制平面已经具备模型、Agent、Skill、Tool、MCP、UI Component、知识库、身份、审计和配额的基本版本化结构。
- Chat 使用统一 Run、SSE、事件回放、Checkpoint、工具状态和资料面板。
- 当前质量入口包含前端 TypeScript、ESLint、Prettier、Vitest，以及后端 Ruff、Pyright、pytest。最近一次门禁通过 45 项前端测试和 375 项后端测试。

## 需要优先处理的问题

### P0 生产生命周期没有闭环

`main.py` 用 `environment != "prod"` 同时控制 ChatStore、RunManager、索引 Worker、管理路由、会话路由和 Run 路由。生产环境因此不会启动完整聊天和治理控制平面。这适合当前本地/测试边界，不能作为生产开关设计。

需要把以下开关分开设计：

- 是否启用聊天运行时
- 是否启用管理后台
- 是否启用本地开发身份认证
- 是否暴露 OpenAPI 文档
- 是否启动索引和文件 Worker

证据见 [main.py](../apps/api/src/eap_api/main.py) 中的 lifespan 和 router 注册逻辑。

### P0 Run 执行依赖单个 API 进程

`RunManager` 将运行任务保存在内存字典，并使用 PostgreSQL advisory lock 保证单个进程接管数据库。服务重启时可以把活动 Run 标为 interrupted，但多个 API 实例无法共同消费任务，也没有独立的持久化队列。

本轮已按本地优先决定完成第一步拆分。API 只负责创建 Run、控制操作、查询和 SSE，`worker` Compose 服务从 PostgreSQL 的 `queued` Run 中原子领取任务，复用现有 AgentRuntime 执行并写入事件。新增 `worker_id`、`lease_until`、领取、续租和恢复语义，等待确认或提问的 Run 在回答后重新入队。知识索引和 Artifact 编排暂时仍留在 API 进程，自动重试、多 Worker 和生产故障恢复后置。证据见 [run_worker.py](../apps/api/src/eap_api/run_worker.py) 和 [0026_run_worker_dispatch.py](../apps/api/migrations/versions/0026_run_worker_dispatch.py)。

### P0 企业身份和租户边界仍是本地实现

审查时的身份目录使用本地账号、固定部署租户和本地角色授权。IMP-056 补充复用现有租户作为组织，增加多级部门、人员归属与 Chat 租户编码登录，详见 [身份与权限模型](identity-and-permissions.md)。管理端仍使用部署配置确定组织范围，OIDC/SAML、SCIM、外部组织同步、身份映射和租户生命周期属于后续能力。MCP 兼容代码保留的演示身份需结合真实调用路径继续评估。

需要增加身份 Provider 边界和租户上下文边界，保留当前本地身份作为开发 Provider。证据见 [identity.py](../apps/api/src/eap_api/identity.py)、[config.py](../apps/api/src/eap_api/config.py) 和 [mcp_client.py](../apps/api/src/eap_api/mcp_client.py)。

## 需要在下一轮重构的问题

### P1 模型目录缺少能力和连接身份

`ModelConfig` 主要保存 Base URL、provider、模型名、思考开关和少量元数据。它没有把模型用途、协议、能力、参数模板和连接身份建成正式目录。管理端通过模型名正则和前端 fallback 推断 LLM、Embedding、Reranker、图像模型等类型。

建议拆成三个概念：

1. 模型连接，代表 DeepSeek、硅基流动、OpenRouter 或企业网关及其凭据。
2. 模型条目，代表一个可选模型 ID、版本和显示信息。
3. 能力声明，代表 chat、tools、vision、embedding、rerank、image、streaming 等能力及协议参数。

价格、模型探测、Agent 绑定、知识库绑定和运行快照都应使用稳定的连接/模型版本身份。不要再用模型名称推断用途，也不要用 `(provider, model_name)` 作为跨网关的唯一价格键。证据见 [control_models.py](../apps/api/src/eap_api/control_models.py)、[providerCatalog.ts](../apps/admin/src/providerCatalog.ts) 和 [knowledgeConfig.ts](../apps/admin/src/knowledgeConfig.ts)。

### P1 前后端没有共享契约包

后端由 Pydantic 定义接口，前端在多个 `api.ts`、`catalog.ts` 和事件解析器中手写类型。事件使用大量字符串联合、可选字段和 `Record<string, unknown>`，容易出现后端新增字段后前端静默降级的情况。

`packages/chat-ui`、`packages/ui-components` 和 `packages/embed-sdk` 目前仍是预留包，没有承担共享契约职责。下一轮应建立 `@eap/contracts` 或 OpenAPI 生成客户端，至少统一以下内容：

- 管理资源和版本引用
- Run 和 SSE 事件的判别联合
- 模型能力和错误码
- 资料来源、Artifact、提问和确认状态

### P1 后端路由、业务编排和 SQL 边界过于接近

当前按功能拆分了大量模块，目录已经比单体文件清晰，但很多模块同时负责 FastAPI 路由、Pydantic 输入、SQL、事务和业务规则。`RunManager` 还同时负责 Agent 解析、权限复核、配额、工具绑定、Runtime 创建、恢复和 Artifact 对接。

不建议一次性进行大规模 DDD 改造。可以按高风险链路逐步拆成：

```text
router -> application service -> repository / unit of work -> domain contract
```

建议先处理 Run、模型目录、Agent 发布和知识索引。数据库事务和外部模型/MCP 调用应保持明确的边界，避免持有数据库连接进行外部 I/O。

### P1 Admin 页面需要按功能拆分

当前 `KnowledgePanel.tsx`、`KnowledgeWorkbenchParts.tsx`、`ModelsPanel.tsx` 和 `AgentsPanel.tsx` 已经成为千行级组件。它们同时包含查询、表单、版本绑定、状态机、弹窗和大量展示代码，后续修改容易产生状态互相覆盖和回归。

建议保留 Ant Design 组件体系，按以下方式拆分：

- API hooks 和数据缓存
- 资源版本和授权状态
- 表单 schema 与默认值
- 列表/表格/卡片展示
- 发布、禁用、确认和错误恢复动作

### P1 审计仍是事件投影，不是完整审计域

运行审计已经覆盖 Run、工具、确认、提问、权限和配额事件，配置写操作也会记录请求。但资源变更缺少统一的前后版本、字段差异、操作者原因和发布影响关系。模型调用、登录、身份变更和策略变更也需要明确审计语义。

后续应统一审计事件结构，增加资源版本、动作结果、变更摘要和数据保留策略。对于跨进程任务和外部调用，应考虑 Outbox 或等价的可靠投递方式。证据见 [audit.py](../apps/api/src/eap_api/audit.py)。

## 代码规范方面的共同问题

- 配置默认值、演示租户、模型名、Embedding/Reranker 默认值、上下文上限和前端展示上限分散在多处。应区分部署配置、产品策略和 UI 展示常量。
- 运行时边界使用了必要的异常脱敏，但多个模块仍以宽泛的 `except Exception` 作为最终边界。应保留脱敏行为，同时增加可观测错误类别、耗时和重试原因。
- API 类型没有从后端契约生成，前端需要减少直接类型断言和任意 JSON 解析。
- `/health` 只表示进程存活，没有数据库、Redis、迁移、队列和 Worker 状态的 readiness 接口。证据见 [routes.py](../apps/api/src/eap_api/routes.py)。
- 当前没有远程 CI 工作流。质量检查依赖本地工具环境、提交钩子和人工阶段验收，后续需要把静态检查、迁移、构建、Docker 和最小 E2E 纳入 CI。

## 当前缺失的模块

以下模块目前没有形成正式实现，属于后续架构能力：

- 共享 API/Event Contracts 和生成式 TypeScript 客户端
- Provider、Model Connection、Model Capability Registry
- 多 Worker 生产恢复与可靠重试，当前 PostgreSQL 队列和独立 Run Worker 已由 IMP-055 实现
- OIDC/SAML/SCIM 身份适配和企业租户目录
- 集中的 Policy Decision Service
- Readiness、Metrics、Tracing 和 Provider 级可观测性
- Outbox、可靠审计投递和跨 Worker 事件消费
- 多供应商真实兼容性矩阵和模型回归评测入口
- 预留的 `chat-ui`、`ui-components`、`embed-sdk` 共享包实现

这些能力没有被当前代码假装成已交付功能。办公文件执行 Provider、模型适配层、知识索引 Provider 和现有治理资源版本机制已经存在，可以继续作为后续抽象的基础。

## 建议顺序

1. 修复生产生命周期开关，增加 readiness，并继续明确 API、Run Worker、索引 Worker 和 Artifact Worker 的边界。
2. 建立模型能力目录、连接身份和共享 API/Event Contracts。
3. 拆分 Run 应用服务和 Worker 边界，再处理索引与 Artifact 任务。
4. 拆分 Admin 大型组件，统一前端 hooks、表单 schema 和资源状态。
5. 接入企业身份、租户上下文、集中策略和完整审计。
6. 补充 CI、指标、追踪和多供应商兼容性回归矩阵。

本审查的下一步是架构决策和排期，不自动进入实现阶段。任何实现应继续遵循当前版本化资源、服务端权限复核、密钥不出服务端和模型无关 runtime 的边界。
