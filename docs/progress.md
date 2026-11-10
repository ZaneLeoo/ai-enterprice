# EAP 开发进度

更新日期：2026-11-10（Asia/Shanghai）。本文件随任务推进更新，是当前状态入口；历史阶段证据另存验收文档。

## 当前状态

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
- 写操作采用简化用户确认，不替代业务系统审批；未经明确开放的写工具默认禁用。
- 本地质量检查保留，远程 CI 和自动部署后置。
- 模型配置仅放在本地环境变量或忽略的 .env 中，不提交密钥，不要求把密钥发送到聊天。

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
- 3.2 验证：`pnpm check` 的前端/后端静态检查与 96 项后端测试通过；API 容器重建、六服务检查通过；未登录目录/聊天/管理员接口均返回 401；`scripts/verify-permissions.py` 在真实 PostgreSQL 上验证登录、角色推导、目录访问、会话所有权和凭据撤销后拒绝。下一步为 3.3。
- 3.2 前端衔接补充：新增 `scripts/init-user.ps1`，本地用户默认获得 `chat.use` 和当前发布/启用资源授权；认证契约已固定为 `/api/v1/auth/session`、`/login`、`/logout`。工具事件新增 `duration_ms`，默认及自定义 Agent 提示词增加简洁中文分析引导；未修改 `apps/chat`，等待 Gemini 接入登录页和账号状态。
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
