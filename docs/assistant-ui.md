# Chat UI 组件来源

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

DeepSeek 默认启用 thinking；可在 API 服务配置 `EAP_MODEL_THINKING=false`。后端过程适配层不再把供应商原始 reasoning 直接展示给用户：只提取模型工具前说明或 thinking 首句，缺失时让工具卡片自描述，不生成硬编码套话。工具前文本由后端按回合缓冲，避免从正文跳到 commentary。`reasoning.delta` 已从新旧回放契约移除。工具事件通过 `category`、`display_name` 和 Skill 读取时的 `skill_path` 提供展示语义，Chat 不应再维护工具名称字典或用路径正则猜测 Skill。工具失败详情由工具卡片展示，最终回答由后端静默清除重复错误 JSON。完整字段见 [过程适配层联调说明](process-adapter.md)。
