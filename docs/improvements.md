# 开发与验收改进记录

本文件持续追加开发、试用和验收中发现的补充改进，记录发现阶段、实际补充阶段、解决的问题、验证与提交。原阶段交付记录保留在验收文档中，当前状态见 [开发进度](progress.md)。

新增记录沿用连续编号。实现和验证完成后更新状态与证据；当前提交使用 Git 查询定位，后续追加记录时补记已生成的提交 Hash。历史补录明确注明当时的证据，避免与本次验证混淆。

| 编号    | 发现阶段              | 补充阶段与关联任务             | 改进                                           | 状态             | 提交                 |
| ------- | --------------------- | ------------------------------ | ---------------------------------------------- | ---------------- | -------------------- |
| IMP-001 | Phase 1 验收          | Phase 1 验收反馈，1.7–1.9      | 官方 Chat Starter、默认主题及完整流式消息      | 已完成，历史补录 | `6eef7ad`            |
| IMP-002 | Phase 2 试用          | Phase 2 联调，2.8–2.9          | Agent 选择优先使用官方 elements/model-selector | 已完成，历史补录 | `ba74cf7`、`92b4364` |
| IMP-003 | Phase 2 验收          | Phase 2 验收反馈，2.4、2.8–2.9 | 显示 Skill 与参考资料的实际读取状态            | 已完成           | 本条所在提交         |
| IMP-004 | Phase 2 验收          | Phase 2 验收反馈，2.4、2.8–2.9 | Skill ZIP 上传错误明确到具体字段与目录         | 已完成           | 本条所在提交         |
| IMP-005 | Phase 2 验收改进联调  | Phase 2 验收反馈，2.8–2.9      | 工具停止与失败分别显示                         | 已完成           | 本条所在提交         |
| IMP-006 | Phase 2 验收          | Phase 2 验收反馈，2.8–2.9      | 核对官方元素覆盖、工具区域密度和滚动条样式     | 已完成           | 本条所在提交         |
| IMP-007 | Phase 2 验收          | Phase 2 收尾，2.8–2.9          | 官方 Runtime、Sidebar 与会话生命周期闭环       | 已完成           | 本条所在提交         |
| IMP-008 | Phase 2 验收后试用    | Phase 2 收尾补充，2.8–2.9      | 用官方 Run Activity 合并连续执行过程           | 已完成           | `7521dc3`            |
| IMP-009 | Phase 3 启动复核      | Phase 3，3.1                   | 恢复原 PRD 的八项治理任务编号和验收边界        | 已完成           | `5cbb010`            |
| IMP-010 | Phase 3.1 后聊天试用  | Phase 3 期间补充，关联 2.8–2.9 | 约束聊天页面高度，保持长回答中的输入区可见     | 已完成           | 本条所在提交         |
| IMP-011 | Phase 3.2 实现        | Phase 3，3.2                   | 将固定演示身份替换为服务端认证和资源级默认拒绝 | 已完成           | 本条所在提交         |
| IMP-012 | Gemini 前端接手前联调 | Phase 3.2，Chat 前后端衔接     | 提供本地用户种子、工具耗时和中文分析提示       | 已完成           | 本条所在提交         |
| IMP-013 | Phase 3.3 实现        | Phase 3，3.3                   | MCP 调用前租户/Scope 复核和身份目录过滤        | 已完成           | 本条所在提交         |
| IMP-014 | Phase 3 暂停切入      | Phase 4，4.1                   | 先建立知识库元数据和文档版本边界               | 已完成           | 本条所在提交         |

## IMP-001 官方聊天组件与流式消息

发现与补充日期为 2026-11-06，属于 Phase 1 验收反馈，本次补录历史。

试用时发现聊天布局、配色与 assistant-ui 官方效果差异大，推理、工具调用和最终文本的展示也需要补齐。调整为官方 Thread、ThreadList、Reasoning、Tool Fallback 和 Tool Group，保留官方灰阶主题，服务端事件映射为原生消息片段。

当时前端 3 项、后端 71 项、浏览器 11 项通过，真实 DeepSeek 与 Mock MES 的流式、工具、刷新和追问通过。详情见 [Phase 1 反馈记录](progress.md#phase-1-验收反馈改用官方-chat-starter)与[组件来源](assistant-ui.md)。

## IMP-002 官方 Agent 选择器

发现与补充日期为 2026-11-06，属于 Phase 2 联调，本次补录历史。

试用时指出聊天 Agent 选择应优先复用 assistant-ui 官方 elements。改为官方 model-selector，在 Thread 的 ComposerExtra 槽中显示，支持搜索与选择；首条消息创建 Session，恢复会话显示其绑定 Agent，新对话重新选择。

当时隔离控制平面浏览器完整流程与真实已发布 Agent 查询通过。相关提交为 `ba74cf7` 和 `92b4364`，详情见 [Phase 2 验收记录](phase-2-acceptance.md)。

## IMP-003 Skill 读取状态

发现与补充日期为 2026-11-06，属于 Phase 2 验收反馈，关联 Skill 管理和聊天工具展示。

用户上传问候 Skill 后，聊天仅展示通用 read_file 调用，需要展开参数才能确认读取了哪个 Skill。

复用官方 Tool Fallback，根据 read_file 的实际参数识别 `/skills/{name}/SKILL.md` 与 references 文档。执行中显示“正在读取技能”，成功显示“已读取技能 · hey-greeting”，失败显示“技能读取失败”。参考资料显示 Skill 名称和文件路径，展开仍可查看原始参数与结果。刷新从已有事件重建相同展示。

成功状态以实际工具完成事件为依据。回归验证覆盖执行中、成功、失败、参考资料、普通文件调用和刷新恢复，9 项后端测试与 5 项桌面浏览器检查通过。

## IMP-004 Skill 上传错误与格式提示

发现与补充日期为 2026-11-06，属于 Phase 2 验收反馈，关联 Skill ZIP 上传。

用户的 nihao-skill.zip 内目录为 nihao-skill，SKILL.md 声明的 name 为 hey-greeting。原错误合并了名称格式、目录匹配和 description 三种条件，难以判断如何修复。

服务端分别校验名称、顶层目录与描述。目录不匹配时列出实际目录和声明名称，并给出改名方式。上传框补充顶层目录匹配规则、ZIP 与解压后大小限制。此前提供的修正版包通过校验。

新增 9 项回归覆盖具体目录错误、三种非法名称、三种非法描述以及根目录与同名目录的合法包，已通过。上传界面沿用 Admin API 返回的具体错误消息。

## IMP-005 工具停止状态

发现与补充日期为 2026-11-06，在 IMP-003 联调中发现，关联聊天工具状态映射。

工具取消事件带有结束结果，assistant-ui 的消息片段投递状态可能为 complete，同时 isError 为 true，原映射会把停止显示成失败。

使用官方消息片段的 artifact 字段保留实际工具事件类型。Tool Fallback 按该事件映射已停止、失败与成功，既有持久化事件在读取时同样恢复。浏览器回归同时验证已停止和读取失败，已通过。

## IMP-006 官方元素覆盖与聊天滚动体验

发现与补充日期为 2026-11-06，属于 Phase 2 验收反馈，关联聊天布局。

核对官方 Elements 目录后确认，当前已经接入 \`Thread\`、\`ThreadList\`、\`Reasoning\`、\`Tool Group\`、\`Tool Fallback\` 和 \`Model Selector\` 等官方元素。外层 EAP 工作台和品牌头部仍是产品组合，完整的 \`ThreadListSidebar\` 及其会话操作需要配合独立的 Sidebar 壳和后端重命名、归档、删除能力，当前没有把未接通的操作按钮展示给用户。

截图中工具组按内容宽度收缩，技能名称较长时视觉密度偏高。工具组标题和工具项现已拉到消息列宽度，增加最小行高和留白，保留官方折叠交互。消息区和会话区的浏览器滚动条改为浅色细滚动条，避免 Windows 原生深灰滚动条破坏默认灰阶主题。生产构建、Docker 更新和 5 项桌面浏览器回归已通过。

## 提交查询

```powershell
git log --oneline -- docs/improvements.md
git log -G 'IMP-003|IMP-004|IMP-005' --oneline -- docs/improvements.md
```

## IMP-007 官方 Runtime、Sidebar 与会话生命周期

发现与补充日期为 2026-11-06，属于 Phase 2 收尾。

核对 assistant-ui Runtime 文档后确认，Runtime 是 UI 与后端之间的前端适配层。EAP 使用 useExternalStoreRuntime 连接自己的 Session、Run、SSE 和持久化事件，保留 EAP 对治理和运行数据的控制。

官方 ThreadListSidebar、Sidebar primitives 和 Thread List 已接入。后台补充会话重命名、归档、取消归档和删除接口，服务端检查活动 Run，删除时清理聊天消息、Run、事件和对应 Checkpoint。新增 API 契约测试、迁移验证和桌面浏览器菜单回归，解决了之前只读会话列表与官方示例功能不完整的问题。

## IMP-008 连续执行过程的统一展示

发现日期为 2026-11-06，补充完成日期为 2026-11-07，属于 Phase 2 验收后的实际聊天试用，关联 2.8–2.9 的 assistant-ui 消息展示。

截图回放发现，`reasoning → tool-call → reasoning` 会显示为两个“推理过程”和一个独立“工具调用”，用户无法判断它们属于同一次 Run。原因不是 SSE 顺序丢失，而是旧实现使用 `MessagePrimitive.GroupedParts` 的相邻类型分组：工具把前后两个 reasoning 分隔成了三个同级块。

改用 assistant-ui 官方 `RunActivity` 元素及官方 external-store 集成方式。`transcript.ts` 为每个 part 保留稳定 ID，并明确标记 `commentary`、`tool`、`answer`、`attention`；聊天消息渲染成一个 Run Activity 折叠区，按事件原始顺序展示 reasoning、工具、后续 reasoning，最终答案保持在折叠区外。失败、取消、审批或中断等需要用户处理的工具按官方建议保留在 `attention` 区域；知识库检索、文档读取等后续能力将复用同一 tool/data 入口。

补齐服务端 `message.segment.completed`，明确标记工具调用前的说明，避免把任何流式正文都当成最终回答。适配已有 Radix 折叠状态、动画和官方滚动锁；保持失败工具的顺序提示，详细处理区仍在折叠区外。普通回答不额外增加完成状态行。

完整门禁通过：前端 3 项、后端 89 项，桌面浏览器 9 项；新增测试使用逐段真实 HTTP SSE 验证说明、工具、再分析、实时回答、分类、折叠、键盘和刷新回放。真实 DeepSeek + Mock MES、幂等、断线补取、追问 180 件与取消通过。两端生产构建和六服务检查通过；Chat/API 本地容器已更新。展开截图已核对，构建仍有既存包体大小提示。

## IMP-009 治理任务编号与交付范围

发现与补充日期为 2026-11-07，Phase 3 启动复核时发现进度表把原 PRD 3.1–3.8 合并为四行，导致模型、执行授权、用量、审计、确认和配额任务编号错位。

重新读取原 DOCX 的 Phase 3 任务表，恢复八项原编号，并保留 v1.7 对 3.6 简化用户确认的调整。3.1 的模型交付与 3.2–3.3 的认证/授权入口接入分开记录，避免把建表成功写成权限功能已生效。该项为文档核对，不涉及额外产品选择。

## IMP-010 长回答与滚动时保持输入区可见

发现与补充日期为 2026-11-07，Phase 3.1 完成后的聊天试用反馈，关联 Phase 2 的 2.8–2.9 聊天布局集成。

长回答生成中或完成后，整个页面随内容持续变高，出现很长的页面滚动条和空白区域，输入框与停止按钮落到屏幕下方。外层官方 SidebarProvider 默认只有最小一屏高度，没有限制内容增长；官方 Thread 的底部吸附随扩大的容器移动，无法保持在实际窗口内。

在 EAP 的 SidebarProvider 组合入口增加 `h-dvh min-h-0 overflow-hidden`，将工作台约束在当前窗口高度，消息滚动由官方 Thread Viewport 承担。核对官方注册表的 Thread 后，保留其 ViewportFooter、Composer、停止按钮和滚动行为，不新写固定输入框或通用组件。

新增两项桌面浏览器回归：使用受控 HTTP SSE 持续输入长回答、展开长过程、停止、打开运行记录、缩小窗口、刷新和多行草稿；恢复长历史并滚动、回到最新消息，检查末尾正文完整显示在输入区上方。修复前两项测试均复现输入框可见比例为 0，修复后两项通过，并检查页面本身无纵向溢出。截图已核对。

完整 `pnpm check` 通过：前端 3 项、后端 96 项及静态检查；桌面浏览器 15 项通过，包含真实 DeepSeek 工单查询、刷新、追问与停止。Chat 生产镜像构建并更新本地 8081，六服务检查通过。实际 8081 使用既有 2280 字符的历史回答验证消息内部滚动、回到最新消息、缩小窗口、刷新与输入区保持可见，浏览器无脚本错误；未发起额外模型请求。Chat 构建仍有既存包体提示。

## IMP-011 服务端认证与资源级默认拒绝

发现与补充日期为 2026-11-07，属于 Phase 3.2，关联原 PRD 的 Agent / Skill / Tool / Knowledge Base 服务端授权要求。

3.1 虽然已经建立账号、角色、权限点、资源授权和登录会话表，但 Chat 与公开 Agent 目录仍使用固定演示身份，用户无法通过真实账号边界访问资源；仅有 `tool.use` 也可能被误解为可以调用所有工具。

新增本地账号登录、登出和会话查询接口，使用 HttpOnly 随机 Cookie、数据库令牌摘要、凭据版本和到期时间。新增管理员保护的用户、角色、权限和资源授权接口。公开 Agent 目录和 Session/Run 入口按 Agent、Skill、Tool 的精确授权与启用状态计算交集；运行启动、模型调度和每次工具调用前重新解析当前 Principal，账号禁用或凭据版本变化立即撤销访问。知识库权限点只保留为未来 Phase 4 的资源类型。

通过真实 API 和 PostgreSQL 合同脚本验证未登录拒绝、角色推导、目录访问、会话所有权和凭据撤销；Pyright、Ruff、96 项后端测试及 API 容器验证通过。Chat 前端登录页属于独立前端接入，未在本次服务端任务中改动。

## IMP-012 Chat 前后端衔接准备

发现与补充日期为 2026-11-07，属于 Gemini 接手 Chat 前的 Phase 3.2 联调检查。

Phase 3.2 接入认证后，旧的 `demo-user` 已不能直接用于 8081 和真实 Playwright 验收。新增 `scripts/init-user.ps1` 及容器内初始化模块：创建或重置本地用户，赋予 `chat.use` 和当前已发布/启用 Agent、Skill、Tool 的精确授权，方便本地预览和测试用户准备。认证接口契约同步写入 Phase 3.2 验收文档。

工具完成、失败和取消事件补充服务端 `duration_ms`；Deep Agents 默认及自定义 system prompt 追加简洁中文分析提示。耗时字段和提示词均有后端测试覆盖；语言提示只影响模型引导，不保证供应商 reasoning 的输出语言。未修改 `apps/chat` UI 组件。

## IMP-013 MCP 调度与身份目录隔离

发现与补充日期为 2026-11-07，属于 Phase 3.3。

MCP 适配器原先只对 Mock 工具注入固定租户/用户字段，通用远端 Schema 可能允许模型提交同名范围参数；聊天目录也没有独立的 Tool/Skill 当前身份过滤入口。

统一移除远端 Schema 中由服务端管理的 `tenant_id`、`user_id` 输入并注入认证身份；远端发现后和真正 `call_tool` 前复核当前 Tool 授权、版本、MCP Server 状态及 Scope Policy。新增 `/api/v1/tools`、`/api/v1/skills`，与已有 Agent 目录一起过滤无授权、依赖不完整或已禁用资源。Mock MES 校验租户和工单标识，组件目录继续留在 Phase 5。

后端静态检查、Scope/Schema/远端变化测试、真实 API 目录合同和六服务验证通过；未修改 `apps/chat`。

## IMP-014 知识库元数据先行

发现与补充日期为 2026-11-07，属于负责人决定暂停 Phase 3 后切入 Phase 4.1。

新增知识库、文档、文档版本和文档级用户/角色授权元数据，使用服务端生成的租户范围存储键映射原文件。数据库约束覆盖版本、状态、SHA-256、访问级别和路径穿越；管理员可先管理知识库元数据。解析、原文件存储、切片、Embedding 和检索按 4.2–4.7 分步接入，避免把未验证的 RAG 流程一次性混入。

## IMP-015 Chat 运行时间轴、工单结构化卡片与登录会话接入

发现与补充日期为 2026-11-07，属于 Phase 3.2 Chat 端接入与对话交互体验优化。

此前 Chat 端尚未接入 Phase 3.2 本地账号登录流，且 `RunActivity` 与 `ToolFallback` 在多步推理和工具调用时缺少实时计时、推理草稿与正式执行说明的视觉层级区分，折叠状态下也无法直观看到工单关键进度或单次工具耗时。

严格沿用 assistant-ui 官方注册表黑白灰组件体系，补入 `elements/spec-sheet`、`elements/agent-status`、`elements/connection-state`、`elements/error-state` 及 `utils/range`、`utils/task`：`RunActivity` 增加胶囊触发器、`useTaskElapsed` 实时计时、时间轴节点以及推理草稿（次级弱化卡片）与执行说明的层级区分；`ToolFallback` 在折叠触发行展示单行结果摘要（如工单号、状态、进度百分比或计算结果）与服务端 `duration_ms` 耗时，展开后对 MES 工单 JSON 使用官方 `SpecSheet` 展示状态徽章与进度条并保留原始 JSON；`App`、`useConversation` 与 `ThreadListSidebar` 接入 `/api/v1/auth/session`、`/login`、`/logout`，补齐未登录卡片、侧边栏账号展示与退出、顶栏 `AgentStatus`、三列欢迎建议卡及底部连接/错误状态提示。

`pnpm check` 全量静态检查与单测通过，桌面端 Playwright 15 项 E2E 测试（含 UI 登录、真实 DeepSeek 工单查询、`tool-fallback-summary` 与 `spec-sheet` 断言、追问、停止与刷新恢复）全部通过；Chat 生产镜像重建并完成本地 8081 验证。

## IMP-016 文档失败状态与容器持久化

发现与补充均在 2026-11-07 的 Phase 4.2 上传实现复核中。数据库连接采用自动提交，文档和版本的多条写入需要显式事务，防止版本创建失败后留下孤立文档。原实现还缺少供后台查询解析结果与失败原因的入口，容器受控目录需要预先设置 API 用户写入权限。

上传和状态更新均改为事务，补充文档列表、详情和安全错误字段。格式及大小校验通过的原文件先保存，再进行解析，损坏文件也能通过失败记录追溯。API 镜像为 UID 10001 建立可写目录，Compose 使用独立 `knowledge-data` 卷，宿主开发默认使用忽略的 `.local/knowledge`。同时将重复编号的 Chat 改进记录统一为 IMP-015。

管理后台 Nginx 默认 1 MiB 请求体限制会提前拒绝较大文档，现调整为 21 MiB，使 API 的 20 MiB 文件校验可以通过后台正常入口生效。服务重启时同步关闭中断的解析状态，避免文档永久显示处理中。

完整门禁通过前端 3 项和后端 107 项测试。隔离 PostgreSQL 实际验证四种格式、文档/版本状态一致、存储失败、事务回退和应用重启。实际卷由容器 UID 10001 写入，API 容器重建后数据保留。20 MiB 文件请求通过实际后台 Nginx 到达 API 认证边界，六服务验证通过。复现命令和范围见 Phase 4.2 验收记录，提交由本文件最新 Git 记录查询。

## IMP-017 索引原子发布与配置兼容

发现与补充阶段均为 2026-11-07 的 Phase 4.3。分批生成向量可能在失败前写入部分数据，更换模型后也可能把不兼容的文档向量用于同一查询。

索引通过持久化任务和文档 active job 指针原子发布，存储文档版本、切片偏移与 Embedding 配置指纹。部分失败清理、显式重试、重启中断恢复和配置变化拒绝发布均经过真实 PostgreSQL 验证。外部服务等待期间释放数据库连接。原 PostgreSQL Alpine 基线与数据卷保留，以固定源码校验和编译 pgvector，避免更换数据库基础镜像影响原集群。

真实 Qwen 文档向量入库通过；四种上传格式和全库迁移回退/再升级回归通过。完整结果与复现命令见 [Phase 4.3 验收记录](phase-4-3-acceptance.md)。

## IMP-018 知识授权复核与来源保护

发现与补充阶段为 Phase 4.5（2026-11-07）。知识库绑定不能只过滤界面，来源链接也不能成为失权后访问资料的旁路。

Agent 发布校验租户和知识库依赖，目录、运行、MCP 检索及来源接口均复核当前授权。运行凭证由服务端注入，模型无法更换身份或知识库。真实 PostgreSQL 与独立 MCP 验证租户相同 ID 隔离、文档角色/用户授权、处理中撤权和已结束运行拒绝。并修复 MCP AnyIO 异常组吞掉受控业务错误的问题。后台使用 Ant Design 官方组件提供授权与检索验证入口，Chat UI 继续由 Gemini 维护。

## IMP-019 文档变化竞争与持久化清理

发现与补充阶段为 Phase 4.6（2026-11-07）。仅按文档 ID 复核可见性不足以处理评分后换版；文件系统失败也不能让已删除文档留下永远无人重试的原文。

最终检索同时复核文档、索引任务和版本，换版/删除与索引发布使用同一文档行锁。删除立即取消任务和移除片段，持久化清理标记支持存储故障及重启自动重试；限定服务端生成的文档子目录，不接受外部路径。真实 PostgreSQL 竞争、失败恢复和目录边界测试验证；详细范围见 Phase 4.6 验收记录。

## IMP-020 知识验收复现与账号衔接

发现与补充阶段为 Phase 4.7（2026-11-07）。旧控制平面浏览器用例未适应登录与多个 MCP Server，本地账号种子也未包含知识库。新增隔离用户/角色及 Chat 登录，定位具体 MCP 行，种子加入启用知识库授权但保留文档 ACL。Ant Design 按钮定位兼容加载图标，避免名称导致验收不稳定。

建立三篇模拟资料与六题预期集，真实 Agent/知识 MCP/Qwen 验证回答、来源、资料不足和删除/撤权，修正文档中的旧演示身份及“知识库未实现”描述。DeepSeek 故障时显式测试选项可在一次性库用 Qwen，不切换实际部署模型；不把替代供应商结果当作 DeepSeek 成功。检索提示补充不得跳过检索直接声称不足，同时记录提示不等于强制保证，业务质量待企业集验收。

## IMP-021 多模型过程适配与失败回答去重

发现与补充阶段为 Phase 4 验收后的后端联调（2026-11-07）。`AgentRuntime` 直接把 DeepSeek `reasoning_content` 发为 `reasoning.delta`，普通模型没有对应过程事件；工具失败 JSON 还可能被模型复制进最终回答。

新增 `model_adapter.py` 和 `process_adapter.py`（`4d4a74f`）。前者隔离 DeepSeek 请求字段，后者统一模型中文说明/思考首句提取、工具前文本缓冲、无可展示内容时的零伪造策略、工具终态失败去重和最终错误 JSON 静默清理。删除工具名映射和固定过程套话，工具卡片承担动作自描述。标准事件继续使用 `message.segment.completed`，增加 `source`、`stage`；新运行不发送供应商原始 reasoning。默认与自定义 Agent 提示词都追加简洁过程和最终回答去重规则。

Chat 端同步完成接入：移除失败工具的 `attention` 外置分流，将失败工具统一收敛在 `RunActivity` 时间轴内部，并用红色节点、错误图标与淡红错误摘要胶囊明确标出；`transcript.ts` 根据 `source: "model_commentary" | "reasoning_summary"` 区分 `执行说明` 与 `分析请求 / 继续分析` 卡片层级。`pnpm check`（前端 3 项、后端 127 项）、桌面 Playwright 15 项 E2E 及本地 `8081` 容器验证全部通过。

## IMP-022 运行中步骤实时展开与发送零空白反馈

发现与补充阶段为 Phase 4 验收后的交互体验优化（2026-11-07）。执行多步工具调用时，折叠态 `RunActivity` 仅展示单行简略文案而未实时展开完整步骤时间轴；同时新对话首次发送消息时，因 `Workspace` 组件 `key` 随会话 ID 切换重挂载、过程节点到达前 `ActivityAssistantPartsContent` 返回空片段，以及后端等待整轮 `values` 完成才推送首句思考与答案，导致发送后存在约 2 秒空白等待。

前后端协同优化：

- 前端 `App.tsx` 分离 `workspaceKey` 与 `selected`（区分新会话就地升级 `promoteSession` 与侧栏切换 `switchSession`），避免首条消息创建会话时重挂载聊天区；`useConversation.ts` 增加乐观运行占位与排队取消衔接，使用户消息气泡与 `执行中 · 0秒` 胶囊在点击发送瞬间立即呈现且不影响立即点击停止生成；`thread.aui.tsx` 在 `running` 且尚无答案文本时立即渲染 `RunActivity` 胶囊；`run-activity.tsx` 在运行中折叠态下通过 `run-activity-live-preview` 实时流式展示完整时间轴步骤与工具卡片，运行完成后自动平滑收起为单行摘要。
- 后端 `process_adapter.py` 与 `agent_runtime.py` 在 `messages` 流式阶段新增 `maybe_emit_live_reasoning`，一旦首个思考中文句完成即刻发出 `reasoning_summary` 事件，检测到 `tool_calls` / `tool_call_chunks` 信号即刻发出 `before_tool` 事件；无工具 Agent 或已完成工具调用后的最终回答在无工具失败时直接按 Token 流式推送 `message.delta`。

`pnpm check`（前端 3 项、后端 128 项）、桌面端 Playwright 全量 15 项 E2E 测试及 `api` / `chat` 容器重建健康检查全部通过。

## IMP-023 受控 Generative UI Registry

发现与补充阶段为 Phase 5.1（2026-11-07）。Generative UI 需要支持官方组件和 EAP 专有工单卡片，但不能让后台或模型上传、执行任意前端代码；组件启停也必须纳入 Agent 和用户授权。

新增代码发布的组件身份、不可变 manifest 版本、数据 Schema、renderer key 和启停配置。后台只管理说明和启停，Agent 只绑定已登记版本；运行时要求 `ui_component.use` 与精确组件授权。首批登记 assistant-ui Spec Sheet/Data Table/Timeline/Job Progress 和 EAP work_order_card，具体 Chat 渲染接入留在 5.2。

## IMP-024 受控工单 Generative UI renderer

发现与补充阶段为 Phase 5.2（2026-11-07）。仅有组件 Registry 和 Agent 绑定还不能保证 Chat 按权限渲染；同时，旧版 ToolFallback 曾按返回字段自动显示工单卡片，绕过了组件绑定边界。

Run 快照现在保存允许的组件版本，工具事件携带该列表；Chat 使用 assistant-ui 官方 `makeAssistantToolUI` 注册入口，只有授权版本和固定 `work_order_card` Schema 同时满足时才使用官方 `SpecSheet` 展示，其他结果安全回退为 ToolFallback。Schema 不接受错误结果、缺失必填字段或越界进度。

## IMP-025 工具事件显示元数据与历史契约清理

发现与补充阶段为 Phase 5.2 后端联调（2026-11-07）。工具事件此前只有英文工具名，Chat 只能维护名称字典并通过 `read_file` 路径正则猜测 Skill 读取；`transcript-events` 还保留了已废弃的 `reasoning.delta` 回放分支。

后端现在从控制平面工具注册表传递 `display_name`，所有 `tool.*` 事件补充 `category`，Skill 虚拟文档读取补充 `skill_path`；普通工具和 Skill 的事件语义由服务端明确声明。历史回放移除 `reasoning.delta`，并同步更新过程适配、Run 和 assistant-ui 契约文档及后端测试。该提交不修改 Chat 和前端 E2E，Gemini 可直接按新字段接入。

## IMP-027 多模型用量与积分落账

发现与补充阶段为 Phase 3.4（2026-11-08）。流式模型调用、工具循环和用户取消会导致供应商最终 Usage chunk 缺失；不同 Provider 的缓存、推理和输出单价也不能用一个 Token 计数替代。

后端开启 `stream_usage`，将四类 Token 标准化并在缺失或取消时估算。Run 使用最低额度预留，模型调用完成后立即按价格版本或技术兜底积分落账，结束时释放剩余预留；新增高精度价格、账户、预留、用量和流水表，并提供管理查询接口。当前不建设支付和复杂套餐。

## IMP-026 Generative UI 版本历史与目录验收

发现与补充阶段为 Phase 5.3（2026-11-08）。Registry 已有不可变 manifest 版本和后台启停配置，但后台页面只展示当前版本，管理员无法核对历史 renderer key、Schema 和代码包来源。

Generative UI 页面现在展示首批代表性官方组件和 EAP 工单组件，并可展开查看每个版本的 manifest、Schema、来源包和指纹；新增控制后台浏览器验收。后续业务 renderer 仍需按固定 Schema 和真实数据来源单独接入。

Chat 端同步完成接入并修复运行完成后的重复请求风暴：`transcript.ts` 与 `tool-fallback.aui.tsx` 直接消费 `category`、`display_name`、`skill_path`，彻底删除前端工具名称字典、Skill 路径正则与 `reasoning.delta` 兼容分支；同时在 `useConversation.ts` 与 `App.tsx` 中稳定回调引用，仅当 `isActive(run)` 为真时建立 SSE `EventSource` 连接与状态轮询，根除运行进入终态后因 `onAuthRequired` 内联函数重建引发的 `transcript-events` / `runs` / `events` 循环请求。

## IMP-028 独立审计与真实删除回归

发现与补充阶段为 Phase 3.5（2026-11-08）。运行事件随聊天删除，不适合作为独立追溯记录；真实会话删除还存在先删消息导致 Run 外键失败的问题，原有路由 Mock 未覆盖该问题。

新增无聊天外键的 audit_records、数据库追加保护、递归脱敏与受控摘要、稳定 Trace 和管理查询；调整删除顺序。隔离 PostgreSQL 验证 UPDATE/DELETE/TRUNCATE 被拒、敏感字段不入审计、删聊天保留审计；pnpm check 的 136 项后端与 5 项前端通过。提交由 git log 查询，下次补入 Hash。

## IMP-029 确认状态机与真实写操作闭环

发现与补充阶段为 Phase 3.6（2026-11-08），3.5 提交 ac0ab21。Gemini Review 指出 waiting_confirmation 活动约束、回放、取消联动与官方 Approval 契约必须同时闭合。现已使用图 interrupt、数据库一次性凭证与真实模拟 MCP 收据实现，并验证确认前零写入、重复决定零重复执行、取消/拒绝/过期和原生恢复。真实用量落账还定位并修复了 3.4 INSERT 占位符数量问题。页面由 Gemini 后续接入。

## IMP-030 配额并发与取消计量边界

发现与补充阶段为 Phase 3.7（2026-11-08），3.6 提交 `5d5bdda`。仅在 HTTP 创建时检查额度不能阻止多步模型和并发 Run 越过上限；供应商缺少收尾 Usage、返回合法零值或只返回部分用量时也可能漏计。原用量表的聊天级联删除会丢失计量历史，运行超时未区分等待确认和实际执行。

新增多作用域数据库锁、每步 Token 预算和真实结算、Redis 原子窗口与工具超时；缺失用量保留已有真实数字，只估算缺失部分，并计入完整推理及工具参数。聊天删除保留计量、积分和计数，升级时回填旧用量。确认等待不占执行时间。专项脚本验证并发竞争、输出额度收缩、取消结算和删除留存；详细接口及限制见治理设计。前端不在此提交改动。

## IMP-031 确认竞争、事件收尾与流式撤权

发现与补充阶段为 Phase 3.8（2026-11-08），3.7 提交 `a7a27bd`。仅在扫描时查询过期项或 SSE 连接时查询权限会留下并发边界；已批准尚未执行的确认、重复工具终态和启动中断也需要完整收尾，否则回放可能一直显示执行中。审计空分页曾将总数错误返回为零。

过期处理在 Run 行锁内再次检查，后台暂时故障后安全重试；SSE 在每批新内容前复核身份与资源权限。取消同时作废未核销的确认，工具终态在数据库边界去重，结束时关闭孤立工具状态；审计空页保留真实总数。隔离 HTTP/数据库脚本覆盖并发确认、参数与凭证攻击、已确认后取消、撤权、回放、留存与配额。已有真实模型浏览器回归通过；新增页面仍交由 Gemini 接入，详见 Phase 3 验收记录。

## IMP-032 Chat 写操作确认内聚与 Admin 治理控制台接入

发现与补充阶段为 Phase 3.5–3.8 前端接入（2026-11-08，后端提交 `ea37f96`）。写操作确认若脱离 `RunActivity` 过程块单独弹窗或外置卡片，会再次破坏过程时间轴内聚性；同时确认收据在后续 `tool.completed/failed/cancelled` 或取消已批准但未执行的确认时，需保持准确的终态表达。

Chat 端直接复用 assistant-ui 官方 `ToolFallbackApproval` 与 `ToolFallbackApprovalReceipt`，在 `RunActivity` 内部时间轴原位渲染待确认卡片（当 `status === "requires-action"` 时自动保持实时展开），通过 `allowFreeform: true` 开启可选确认备注，并在 `tool.*` 终态与 `confirmation.cancelled/expired` 事件中保留或覆盖收据状态（区分已确认、已拒绝、已取消、已过期）；侧栏底部接入 `/api/v1/usage/me` 积分状态胶囊，运行历史与错误面板展示 `trace_id` 及配额/限流详情。Admin 端使用 Ant Design 官方表格、描述列表、抽屉与弹窗接入工具写入许可、`AuditPanel`、`QuotasPanel` 与 `UsagePanel`，并通过 `recovery.spec.ts`、`governance.spec.ts` 与 `resources.spec.ts` 浏览器端到端验证。

## IMP-033 官方 present 词表与完整图表结果

发现与补充阶段为 Phase 5 闭环（2026-11-08）。此前 Registry 和工单卡片已接入，但默认工具没有通用展示能力，随机折线图请求只能得到 ASCII 或 Markdown；既有工具摘要 2,000 字、脱敏数组 20 项及递归深度限制还会损坏完整图表回放。

核对官方 `@assistant-ui/generative-ui@0.0.9` 的平面节点与词表，新增代码发布组件及只读 `builtin:present`，支持 18 种展示节点、四种 Chart 与组合看板。工具和组件均须启用且精确授权，自定义 Agent 还需版本绑定；默认 Agent 的组件增加每次调度复核。规范节点单独放入 `tool.completed.data.result`，在限深、限节点、限总字节与凭据脱敏后完整持久化，失败／取消不输出可渲染结果。拒绝动作、未知属性与 Markdown 自动图片加载。

隔离真实 PostgreSQL / Redis 和 SDK 工具循环验证默认与自定义 Agent、双重授权、启停、模型输出期间撤权、30 点 SSE 和历史回放、种子保留管理员修改。真实 Qwen 和 DeepSeek 均产出可校验折线图并完成回答；同时修正了大浮点 Schema 上限经过 JSONB 回读的比较不稳定，以及硅基流动对 `1e100` 上限返回 HTTP 500 的兼容问题。相同模型／凭据的无工具请求和 `1e15` Schema 均 200，修正采用 JS 安全整数上限。两版本地草稿按不可变规则保留，新版为 v3；全新库从 v1 登记，renderer 显式支持这三版。

36 项专项测试和 183 项后端测试通过；完整门禁与控制平面结果见进度记录。控制平面整组最初发现共库状态污染和退出动画定位竞争，Gemini 仅修正两个前端用例后报告整组 4 项通过，其测试改动由 Gemini 独立提交；Chat renderer 仍待其接入。本后端提交不修改前端代码或测试。参数、版本与联调细节见 [present 契约](generative-ui-present.md)，提交通过 `git log -1 --oneline -- apps/api/src/eap_api/generative_ui.py` 查询。

Chat 端随后完成官方 `@assistant-ui/generative-ui@0.0.9` renderer 接入：安装官方包与 `zod`、`react-markdown`，在 `styles.css` 引入官方 `generative-ui-style.json` 的 `[data-aui]` 词表样式与图表色板变量，在 `generative-ui.tsx` 注册 18 个只读官方组件（`Markdown` 节点禁用原始 HTML 与外部 `img` 自动加载），并在 `present-schema.ts` 校验 `ui_components` 授权版本（1/2/3）与 `result.node` 树结构；`PresentToolUI` 通过 `makeAssistantToolUI({ toolName: "present" })` 在回答主区域只渲染一次完整图表／组合卡片，而 `RunActivity` 过程块内部使用 `tools: { Override: ToolFallbackComponent }` 仅保留轻量工具记录（如 `完成：界面与图表展示 · Card · 标题 · 耗时`），避免过程块与正文重复渲染。前端 10 项单测、桌面 E2E（含 SSE 流式渲染与刷新回放）及控制平面真实模型折线图浏览器验收全部通过。

## IMP-034 知识库规则可见性、编码召回与精排权限竞争

发现与补充阶段为 Phase 4 进阶（2026-11-09）。硬编码切片与单路余弦检索无法支撑分段调参、Chunk 浏览和工单/物料编码检索；仅在后台临时调整检索参数也不能影响 Agent 实际调用。增加外部 Rerank 后，检索期间撤权或换版还需要更多复核边界。

知识库现在保存分段/检索配置，任务冻结分段规则，预览和索引复用同一实现；已发布 Chunk 可按字面关键词分页查看。新增中文二元词与完整 ASCII/编码匹配、两路候选合并和加权归一化，管理端与独立 MCP 共用策略。可选精排显式返回成功/降级诊断，在发送文档前、返回后及最终输出前复核授权和版本，防止新增外部 I/O 绕过现有边界。

完整门禁前端 10 项、后端 206 项通过；真实 PG 合同覆盖规则快照、预览一致性、完整编码与独立候选合并、精排期间撤权/换版和跨库边界。真实 Qwen Embedding 与 BAAI Rerank 协议及检索调用通过；原知识库浏览器 1 项、迁移、索引、权限/MCP 和生命周期回归通过，本地七服务正常。未修改 Chat/Admin 或前端测试；中文分词质量、权重阈值及性能仍待业务集校准。契约见 [知识库工作台](knowledge-workbench-api.md)，提交用 `git log -1 --oneline -- apps/api/src/eap_api/knowledge_config.py` 查询。

## IMP-035 父子上下文、无模型经济索引与加密模型绑定

发现与补充阶段为 Phase 4 工作台联调（2026-11-10），前序 `0f8b913`。父子分段需要避免用大父块降低向量精度，又必须在命中后提供完整上下文；经济索引需要在无 Embedding 凭据时工作；后台已登记模型应能直接复用，而非重复填写环境密钥。

增加父子预览、租户复合键子块表和只对子块的向量/精排，按最佳子块归并父来源；候选预算先保留各父块最佳子块，防止单个大父块挤占所有候选。经济模式本地提取中文二元词/完整编码关键词并使用 GIN 倒排，强制零外部模型 I/O。模型库绑定复用加密凭据与安全校验，任务固定模型版本并在调用/发布边界复核启停，历史引用有外键保护。

完整门禁前端 10 项、后端 215 项及全部静态检查通过；真实 PostgreSQL 验证同 ID 租户隔离、第二批子向量请求时换版/删除后的全部派生块清理、禁用模型后停止发布、失败重试版本冻结，以及有数据的回退/再升级。回退兼容旧检索枚举、清理未完成通用任务的空向量并保留已发布通用索引。真实 Qwen3 Embedding/Rerank 在环境密钥留空时通过加密模型库完成调用，独立 MCP 同样通过。原工作台、索引、生命周期、权限和迁移回归、本地七服务检查通过；API/MCP 共享模型白名单。新版页面 E2E 由 Gemini 后续执行，不将工程样例当作企业业务质量验收。契约见 [知识库工作台](knowledge-workbench-api.md)，提交用 `git log -1 --oneline -- apps/api/src/eap_api/knowledge_models.py` 查询。

## IMP-036 分隔符优先、Markdown 章节边界与真实文件预览一致性

发现与补充阶段为 Phase 4 负责人 RAG 试用（2026-11-10），前序 `f779817`。电脑维修 Markdown 在 Dify 预览41段、EAP为26段。旧切分器将分隔符当作接近长度上限时的回退位置，导致不同 KB 混段；标题与正文之间也有空行，直接按双换行拆会把标题孤立。向导在浏览器重复切分并对 PDF/DOCX 使用示例文本，使正式索引和预览可能不一致。

切分 v4 先按字面分隔符独立分段，只有超长单元内二次切分才保留重叠；Markdown 先识别围栏外标题、连通标题后的正文，保留标记和代码。不按 KB 编号特判，不静默改写已发布索引。任务/重试冻结旧算法，显式重建采用新版本。独立文本与真实文件预览共用正式解析/索引的同一个切分器，预览无持久化和外部模型请求；返回指纹便于区分旧索引。

按负责人追加授权同步对接当前 Admin 向导：删除浏览器切分器和假示例，防抖并取消旧请求，解析错误原位提示并禁止提交，换文件后可恢复；提示预览范围和旧索引重建。沿用已有页面设计。后端227项测试与完整门禁通过；真实PG四格式预览/索引一致、错误校验、v3与v1无快照重试、显式重建通过。负责人原文件只读回归41段，浏览器两项验证真实文件800/100与1024/50、预览→经济索引→41段浏览以及慢请求换文件/无效编码恢复。父子/经济模式、独立MCP、工作台与索引回归通过。

后端/测试/脚本/文档独立提交，前端功能改动与浏览器用例保留在已有未提交的界面工作中。提交通过 `git log -1 --oneline -- apps/api/tests/test_knowledge_chunking.py` 查询。旧数据需从文档详情显式预览并重建；这次验证针对分段正确性，不替代企业业务召回评测。
