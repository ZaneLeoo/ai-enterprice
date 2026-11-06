# 开发与验收改进记录

本文件持续追加开发、试用和验收中发现的补充改进，记录发现阶段、实际补充阶段、解决的问题、验证与提交。原阶段交付记录保留在验收文档中，当前状态见 [开发进度](progress.md)。

新增记录沿用连续编号。实现和验证完成后更新状态与证据；当前提交使用 Git 查询定位，后续追加记录时补记已生成的提交 Hash。历史补录明确注明当时的证据，避免与本次验证混淆。

| 编号    | 发现阶段             | 补充阶段与关联任务             | 改进                                           | 状态             | 提交                 |
| ------- | -------------------- | ------------------------------ | ---------------------------------------------- | ---------------- | -------------------- |
| IMP-001 | Phase 1 验收         | Phase 1 验收反馈，1.7–1.9      | 官方 Chat Starter、默认主题及完整流式消息      | 已完成，历史补录 | `6eef7ad`            |
| IMP-002 | Phase 2 试用         | Phase 2 联调，2.8–2.9          | Agent 选择优先使用官方 elements/model-selector | 已完成，历史补录 | `ba74cf7`、`92b4364` |
| IMP-003 | Phase 2 验收         | Phase 2 验收反馈，2.4、2.8–2.9 | 显示 Skill 与参考资料的实际读取状态            | 已完成           | 本条所在提交         |
| IMP-004 | Phase 2 验收         | Phase 2 验收反馈，2.4、2.8–2.9 | Skill ZIP 上传错误明确到具体字段与目录         | 已完成           | 本条所在提交         |
| IMP-005 | Phase 2 验收改进联调 | Phase 2 验收反馈，2.8–2.9      | 工具停止与失败分别显示                         | 已完成           | 本条所在提交         |
| IMP-006 | Phase 2 验收         | Phase 2 验收反馈，2.8–2.9      | 核对官方元素覆盖、工具区域密度和滚动条样式     | 已完成           | 本条所在提交         |
| IMP-007 | Phase 2 验收         | Phase 2 收尾，2.8–2.9          | 官方 Runtime、Sidebar 与会话生命周期闭环       | 已完成           | 本条所在提交         |
| IMP-008 | Phase 2 验收后试用   | Phase 2 收尾补充，2.8–2.9      | 用官方 Run Activity 合并连续执行过程           | 已完成           | 本条所在提交         |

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
