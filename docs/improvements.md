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

## IMP-014 Chat 运行时间轴、工单结构化卡片与登录会话接入

发现与补充日期为 2026-11-07，属于 Phase 3.2 Chat 端接入与对话交互体验优化。

此前 Chat 端尚未接入 Phase 3.2 本地账号登录流，且 `RunActivity` 与 `ToolFallback` 在多步推理和工具调用时缺少实时计时、推理草稿与正式执行说明的视觉层级区分，折叠状态下也无法直观看到工单关键进度或单次工具耗时。

严格沿用 assistant-ui 官方注册表黑白灰组件体系，补入 `elements/spec-sheet`、`elements/agent-status`、`elements/connection-state`、`elements/error-state` 及 `utils/range`、`utils/task`：`RunActivity` 增加胶囊触发器、`useTaskElapsed` 实时计时、时间轴节点以及推理草稿（次级弱化卡片）与执行说明的层级区分；`ToolFallback` 在折叠触发行展示单行结果摘要（如工单号、状态、进度百分比或计算结果）与服务端 `duration_ms` 耗时，展开后对 MES 工单 JSON 使用官方 `SpecSheet` 展示状态徽章与进度条并保留原始 JSON；`App`、`useConversation` 与 `ThreadListSidebar` 接入 `/api/v1/auth/session`、`/login`、`/logout`，补齐未登录卡片、侧边栏账号展示与退出、顶栏 `AgentStatus`、三列欢迎建议卡及底部连接/错误状态提示。

`pnpm check` 全量静态检查与单测通过，桌面端 Playwright 15 项 E2E 测试（含 UI 登录、真实 DeepSeek 工单查询、`tool-fallback-summary` 与 `spec-sheet` 断言、追问、停止与刷新恢复）全部通过；Chat 生产镜像重建并完成本地 8081 验证。
