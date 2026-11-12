# Chat UI 组件来源

2026-11-12 工单展示分层修正（IMP-054）：工单结果卡片与 `present` 图表采用相同的展示分层。`RunActivity` 折叠区内用官方 `ToolFallback` 保留查询状态、单行摘要、耗时及可展开技术详情；完成且通过当前组件快照和数据校验后，由官方 `makeAssistantToolUI` / `SpecSheet` 在折叠区外展示一次完整工单卡片。卡片不再套工具折叠容器，收起过程或刷新历史也可直接查看；未授权、失败或无效结果继续回退工具详情。工单仍是业务工具结果映射，不要求模型额外调用 `present`，不增加后端事件或模型调用。

2026-11-12 统一资料面板与交互工具（IMP-050）：按负责人选中的「轻量预览面板」组合官方 `CanvasSplitDocument`、`WebPreview`、File、Sources，以及 shadcn/Radix Tabs、Dialog、Sheet 和 Button。Canvas/Web Preview 源码固定于 assistant-ui commit `ec601b37f6b664bf138334a5b2bb6e82f2732c25` 的 `packages/ui/src/components/react/assistant-ui/elements/`，保留 MIT；仅适配本地导入、中文和不提供无效刷新按钮。新增提问和清单元素分别取自官方 [Elicitation form](https://r.assistant-ui.com/elements-elicitation-form.json) 与 [Todo list](https://r.assistant-ui.com/elements-todo-list.json)，保留官方灰阶结构，适配单选/自由回答、服务端提交状态和任务状态映射。运行注册仍使用官方 `makeAssistantToolUI`，有待用户处理的提问独立显示，不藏在执行过程折叠区。

PDF 使用独立开源阅读器 `@embedpdf/viewer-react@3.1.0`（Apache-2.0），不是 assistant-ui 原生文件解析器。WASM/Worker 本地打包并按需加载，许可证原文随 Chat 的 `public/licenses/embedpdf-APACHE-2.0.txt` 分发；替换下文 IMP-048 的浏览器原生 PDF 外观，不增加外部在线文件服务。`workspace-context.tsx` / `workspace-panel.tsx` 管理 EAP 资料清单、鉴权内容连接与视图生命周期，`question-tool.aui.tsx` / `todo-tool.aui.tsx` 管理平台工具数据适配。完整说明见 [资料面板](workspace-panel.md) 与 [交互工具](interaction-tools.md)。

2026-11-11 文档侧栏（IMP-048）：生成文件卡片的「预览」接入既有共享右侧面板，复用官方File/Icon/Download、ErrorState、shadcn Button和既有Radix Dialog/Sheet分栏组合；`artifact-preview.tsx`只负责平台文件请求、状态与生命周期适配。文件内容使用浏览器原生PDF查看器，提供分页和缩放，不将其称为assistant-ui原生Office编辑器。每次打开重新鉴权，关闭/切换回收Blob地址；文档与引用共用一个面板，桌面聊天保留至少480px，窄屏沿用Sheet。没有新增UI框架、品牌配色或外部文件查看服务。

2026-11-11 文件反馈修复（IMP-047）：新增官方 [Job progress](https://www.assistant-ui.com/elements/job-progress)，源于与Artifact card相同的固定commit `ec601b37f6b664bf138334a5b2bb6e82f2732c25`、`packages/ui/src/components/react/assistant-ui/elements/job-progress.tsx`（MIT）。适配本地导入、中文、灰阶进度和按阶段计数的无障碍语义；四阶段来自真实任务状态，未估算阶段内百分比/ETA。Artifact card扩展icon/actions/children组合槽、两行标题和宽度，去除不可点击卡片的悬浮跳动；File补充Office/PDF的Lucide类型选择与可选类型标签。仍使用官方卡片/文件/进度组件和shadcn按钮，不引入另一套卡片UI或品牌资源。共享订阅和Run Activity的文件状态属于EAP数据适配，不改主聊天Run异步协议。

2026-11-11 办公文件（IMP-046）：新增官方 [Artifact card](https://www.assistant-ui.com/elements/artifact-card)，源码固定于 assistant-ui commit `ec601b37f6b664bf138334a5b2bb6e82f2732c25` 的 `packages/ui/src/components/react/assistant-ui/elements/artifact-card.tsx`（MIT）。注册表当时返回404，因此直接核对并取官方仓库源码；本地只适配现有cn/按钮导入、中文文案和真实阶段meta，不显示虚构字数。`office-tool.aui.tsx` 是平台数据适配，复用 `makeAssistantToolUI`、ArtifactCard、既有官方复合File与shadcn Button；生成完成后才显示同源授权下载/PDF链接，支持取消、有限重连、历史恢复与撤权错误。内层过程保留ToolFallback轻量节点，正文卡片只出现一次。详情见 [办公文件实现](office-artifacts.md)。

Phase 5 补充官方 `@assistant-ui/generative-ui@0.0.9` 的 present 词表链路：后端输出受控节点树，Chat 由 Gemini 使用官方 `elements/generative-ui.tsx`、`styledGenerativeUILibrary` 和 `renderGenerativeUI` 接入。完整参数、`tool.completed.data.result`、授权与回放契约见 [present 联调说明](generative-ui-present.md)。本后端提交不代表 Chat 渲染已接入。

聊天使用 [assistant-ui 官方安装页](https://www.assistant-ui.com/docs/installation)提供的注册表方案：保留 EAP 的 FastAPI、PostgreSQL 与 SSE，使用官方 React `Thread`、`ThreadList` 和依赖组件。没有用官方新项目模板替换整个应用。

- `apps/chat/src/components/assistant-ui` 和其中组件使用的两个 hook 来自 [assistant-ui 官方注册表](https://r.assistant-ui.com/thread.json)及[会话列表条目](https://r.assistant-ui.com/thread-list.json)，保留 MIT 许可证。包括官方输入框、滚动、消息操作、Markdown、Reasoning、Tool Fallback 和 Tool Group。
- `apps/chat/src/components/ui` 来自 [shadcn/ui new-york-v4 注册表](https://ui.shadcn.com/r/styles/new-york-v4/button.json)，保留 MIT 许可证。
- 修改限定于本地 import、中文常用文案、输入长度与能力开关、安全 Markdown、工具及 Skill 读取名称与执行状态映射和仓库格式检查。保留官方组件的结构、交互和灰阶主题。登录、附件、语音、模型切换等需要额外能力的页面功能按产品阶段接入；现阶段未启用的操作不显示。
- EAP 的 `useConversation.ts`、`transcript.ts` 将服务端状态、推理、正文、工具参数和结果映射成 assistant-ui 消息。后续自定义工单 Generative UI 通过官方工具组件扩展入口接入。

assistant-ui 文档中的 Runtime 指前端 UI 与 AI 后端之间的适配层，不等同于 DeepAgents 这类服务端 Agent Runtime。EAP 使用官方 useExternalStoreRuntime，由 EAP 自己提供 Session、Run、SSE、消息状态和会话列表数据，这对应官方对自定义后端和外部状态的推荐路径。官方 ThreadListSidebar 现已接入，Thread List 的重命名、归档、恢复和删除通过 External Store adapter 调用 EAP 会话 API。

Phase 2 的 Agent 选择使用官方 [`elements/model-selector`](https://www.assistant-ui.com/elements/model-selector)，通过 `Thread` 的 `ComposerExtra` 槽放在输入框操作栏。使用 props 形式传入 Agent 目录，不将 Agent ID 注册为模型名称。相关 Popover/Command 来自官方 shadcn 注册表，保持默认颜色与交互。

Chat 组件选型先查 `@/components/assistant-ui/elements` 官方目录；无对应能力时再查官方 shadcn/Radix 组件。当前已接入官方 ThreadListSidebar、ThreadList、Thread、Run Activity、Reasoning、Tool Group、Tool Fallback、Model Selector、Spec Sheet、Agent Status、Connection State 和 Error State（以及配套 `utils/range`、`utils/task`）。管理后台统一使用 Ant Design 默认组件。新建对话先进入空白输入状态，选择 Agent 并发送首条消息时才建立 Session；恢复既有 Session 时显示其绑定的 Agent，切换 Agent 通过新建对话完成。未登录时展示工作助手登录卡片，侧边栏底部展示当前账号与退出操作。

EAP 在 SidebarProvider 组合入口设置 `h-dvh min-h-0 overflow-hidden`，使外层工作台限制在一屏高度；消息在官方 Thread Viewport 内滚动，输入区沿用官方 sticky ViewportFooter。SidebarProvider 默认的最小高度不能单独保证长回答时输入区可见。该布局约束和长回答回归见 [IMP-010](improvements.md#imp-010-长回答与滚动时保持输入区可见)。

[`RunActivity`](https://www.assistant-ui.com/elements/run-activity) 是 props 驱动的官方展示元素，不负责执行工具或推断答案。EAP 按[官方 external-store 示例](https://github.com/assistant-ui/assistant-ui/blob/main/apps/docs/components/demo/elements/run-activity.tsx)在外部状态适配层给每个运行 part 做显式分类：供应商推理和已确认的执行说明为 `commentary`，工具调用为 `tool`，最终回答为 `answer`，失败、取消、确认和中断等需处理的内容放入 `attention`。未分类文本暂为 `pending` 并实时显示；服务端通过 `message.segment.completed` 确认工具前说明，通过 `message.completed` 确认最终回答，不根据位置猜测。

Phase 5.2 的 `work_order_card` 使用 assistant-ui 官方 `makeAssistantToolUI` 注册入口。后端在 Run 快照中固定 Agent 允许的组件版本，并将 `ui_components` 随工具事件传给 Chat；renderer 同时校验组件版本授权和固定工单 Schema。通过校验时使用官方 `SpecSheet` 展示工单，未授权、失败、旧事件或字段不完整时回到官方 `ToolFallback` 的安全文本结果，不按工具名称无条件渲染业务卡片。

一次运行的过程按 SSE 顺序进入同一折叠区，最终回答单独显示；需要处理的工具详细内容保留在折叠区外，过程内保留其顺序提示。不能只依赖 `GroupedParts` 的相邻分组表达跨工具的连续过程。运行中通过 `useTaskElapsed` 展示实时秒表，展开后按时间轴区分推理草稿与执行说明；工具折叠头部展示单行结果摘要与 `duration_ms` 耗时，MES 工单结构化结果使用官方 `SpecSheet` 渲染并保留原始 JSON 明细。后续知识库使用真实 tool/data 片段和注册渲染器接入，不按工具名称里的 search 等词推断来源。元素保留官方结构与主题，仅将新版折叠状态样式适配为本仓库已有的 Radix `data-state` 和动画；使用官方 `useScrollLock` 处理展开滚动。

DeepSeek 默认启用 thinking；可在 API 服务配置 `EAP_MODEL_THINKING=false`。过程层只提取模型工具前说明或 thinking 首句，缺失时让工具卡片自描述，不生成套话。正文即时流式发送，过程摘要使用独立 `:process` ID；已显示的自然语言不再事后移入折叠区。工具错误 JSON 在流式输出前局部过滤，不整轮缓存正文。`reasoning.delta` 已从回放契约移除。工具事件通过 `category`、`display_name` 和 Skill 读取时的 `skill_path` 提供语义。完整字段见 [过程适配层联调说明](process-adapter.md)。

2026-11-11 引用接入：新增官方注册表 [`sources.aui.tsx`](https://r.assistant-ui.com/sources.json) 和其 shadcn Badge 依赖，沿用已安装 assistant-ui 的 `source` part / `MessagePrimitive.PartByIndex` API，无须升级框架。Sources 保留官方默认样式；仅将官方 favicon 回调去掉无必要的手动 memo 以兼容当前 React lint。知识库来源使用官方 `Sources.Root` / `Sources.Title` 组合文件图标，避免向外部 favicon 服务发送内部来源信息。

`knowledge-sources.tsx` 是 EAP 的数据与权限适配：正文里的本地知识链接和消息底部的去重来源都打开现有官方 shadcn Dialog，显示原文件名、版本、分段/字符位置及完整原文片段。内容按文本展示；每次打开重新请求当前权限，关闭时取消请求并清空正文，404/401原位提示。普通 Markdown 链接保持原行为。历史消息即使没有新增 sources 元数据，已有的知识 Markdown 链接也可以打开详情。

2026-11-11 侧栏复核与联网适配（IMP-040）接续上述入口：采用 Gemini 的右侧引用面板布局，在桌面宽度足够时使用官方 Radix 非模态 Dialog 分栏，空间不足时使用已有 shadcn Sheet；类型切换使用 Radix Tabs，按钮、标签、来源链接使用现有官方组件。面板只称「知识片段」，不把片段列表命名为「全文定位」；同一回答中的多文档来源保持各自标题及分段编号。面板调整支持 Pointer Capture、方向键和 Home/End，并为聊天正文保留至少480px；关闭/换源取消原文请求，再次打开以 no-store 重查权限。退出与重新登录重建工作区，移除旧引用和正文状态。

新增官方 [Web search](https://www.assistant-ui.com/elements/web-search) 元素，源码来自 [assistant-ui/packages/ui](https://github.com/assistant-ui/assistant-ui/blob/main/packages/ui/src/components/react/assistant-ui/elements/web-search.tsx)，沿用仓库 MIT 许可证、查询胶囊/状态行/结果列表结构和灰阶样式。EAP 适配限定为中文文案、将官方 Sources 组合到结果行提供可点击链接与真实站点图标，以及按 URL 生成稳定列表 key（同域名可以有多条结果）。不增加新的搜索执行器，不升级 Runtime，也不迁移 Clone 模板。

`webSources.ts` 验证 `source_type="url"`、WEB 引用 ID、HTTP(S) 链接与可选图标，丢弃不属于展示合同的字段。`transcript.ts` 只从成功 `web_search` / `web_fetch` 事件的独立 `data.sources` 产生官方 source parts，网页元数据保存在 `providerMetadata.eap`，工具活动内的结构化来源存入 artifact；不解析可能已截断的调试 summary。搜索/读取重复 URL 归并并保留已有图标，知识来源继续使用受保护的本地详情端点。

消息底部与正文中的已知网页引用打开「网页来源」页签，列表直接链接原站并展示站点名称、图标和供应商提供的日期；工具过程中的 Web search 使用真实 args.query、生命周期及结果数，失败/取消沿用 ToolFallback 状态，不误报为无结果。不假造逐条搜索流、网页摘要或已读全文。图标只使用服务端提供且校验通过的地址，禁用第三方 favicon 查询并设置 no-referrer；图标缺失/加载失败使用官方字母回退。引用列表可与知识片段同时存在，刷新历史复用相同适配路径。

左侧沿用官方 ThreadListSidebar/ThreadList，补齐 `updated_at → lastMessageAt`，使已有今天/昨天/更早分组生效；只有归档会话时同样保留官方搜索框。

2026-11-11 图表草稿整理（IMP-042）：`generative-chart.tsx` 是已有的本地 Chart renderer 扩展，沿用官方 `defaultGenerativeUILibrary.Chart.properties` 与 `[data-aui]` 结构，增加坐标刻度、网格、图表色板和动画重播；其余 present 组件与 Schema/授权入口保持官方词表链路。该扩展与少量样式适配明确记录，不将当前 Chat 称为未经修改的官方 Clone 模板。

2026-11-11 工具过程收敛（IMP-043）：官方元素的产品组合由 EAP 控制。Run Activity 收起时只显示真实当前动作，展开后保留完整步骤；Sources 元数据提供去重来源数和真实图标。ToolFallback 恢复默认收起，Web Search 的结果区域移除固定最小留白；参数和原始结果组合进现有 Radix Collapsible 的「技术详情」，工单 renderer 复用相同入口。操作确认的参数/按钮直接展示，失败计数、取消与缺少终态不掩盖。过程文案仍来自模型摘要或真实工具名/查询，不用固定套话替代模型行为；后端 SSE 合同保持不变。

2026-11-12 底部提问模式（IMP-051）：以官方 [Question flow](https://r.assistant-ui.com/elements-question-flow.json) / [Option list](https://r.assistant-ui.com/elements-option-list.json) 的结构为基础，增加显式下一题、左右浏览、受控单选和自定义文本。两组件均保留来源注释；它们是 EAP 的本地适配，非原样安装的官方组件。单选使用已安装 Radix RadioGroup，按钮/文本框/提示复用现有官方 shadcn 和 TooltipIconButton，沿用主题 Token，无新 UI 依赖或独立 CSS。

Thread 增加本地 `ComposerPanel` 插槽，在官方测量高度的 ViewportFooter 内切换提问与正常 Composer/建议。`ComposerExtra` 不承担完整输入区替换。提问状态来自规范化消息，交互和提交回执由会话级 Provider 与底部 QuestionFlow 管理；消息区的 Elicitation form 只保留简洁状态及可展开的只读历史回答。权限、问题端点与暂停/恢复协议沿用现有后端。具体状态与草稿边界见 [交互工具](interaction-tools.md#chat-底部提问模式)。
