# Chat UI 组件来源

聊天使用 [assistant-ui 官方安装页](https://www.assistant-ui.com/docs/installation)提供的注册表方案：保留 EAP 的 FastAPI、PostgreSQL 与 SSE，使用官方 React `Thread`、`ThreadList` 和依赖组件。没有用官方新项目模板替换整个应用。

- `apps/chat/src/components/assistant-ui` 和其中组件使用的两个 hook 来自 [assistant-ui 官方注册表](https://r.assistant-ui.com/thread.json)及[会话列表条目](https://r.assistant-ui.com/thread-list.json)，保留 MIT 许可证。包括官方输入框、滚动、消息操作、Markdown、Reasoning、Tool Fallback 和 Tool Group。
- `apps/chat/src/components/ui` 来自 [shadcn/ui new-york-v4 注册表](https://ui.shadcn.com/r/styles/new-york-v4/button.json)，保留 MIT 许可证。
- 修改限定于本地 import、中文常用文案、输入长度与能力开关、安全 Markdown、工具及 Skill 读取名称与执行状态映射和仓库格式检查。保留官方组件的结构、交互和灰阶主题。登录、附件、语音、模型切换等需要额外能力的页面功能按产品阶段接入；现阶段未启用的操作不显示。
- EAP 的 `useConversation.ts`、`transcript.ts` 将服务端状态、推理、正文、工具参数和结果映射成 assistant-ui 消息。后续自定义工单 Generative UI 通过官方工具组件扩展入口接入。

assistant-ui 文档中的 Runtime 指前端 UI 与 AI 后端之间的适配层，不等同于 DeepAgents 这类服务端 Agent Runtime。EAP 使用官方 useExternalStoreRuntime，由 EAP 自己提供 Session、Run、SSE、消息状态和会话列表数据，这对应官方对自定义后端和外部状态的推荐路径。官方 ThreadListSidebar 现已接入，Thread List 的重命名、归档、恢复和删除通过 External Store adapter 调用 EAP 会话 API。

Phase 2 的 Agent 选择使用官方 [`elements/model-selector`](https://www.assistant-ui.com/elements/model-selector)，通过 `Thread` 的 `ComposerExtra` 槽放在输入框操作栏。使用 props 形式传入 Agent 目录，不将 Agent ID 注册为模型名称。相关 Popover/Command 来自官方 shadcn 注册表，保持默认颜色与交互。

Chat 组件选型先查 `@/components/assistant-ui/elements` 官方目录；无对应能力时再查官方 shadcn/Radix 组件。当前已接入官方 ThreadListSidebar、ThreadList、Thread、Reasoning、Tool Group、Tool Fallback 和 Model Selector。管理后台统一使用 Ant Design 默认组件。新建对话先进入空白输入状态，选择 Agent 并发送首条消息时才建立 Session；恢复既有 Session 时显示其绑定的 Agent，切换 Agent 通过新建对话完成。

DeepSeek 默认启用 thinking；可在 API 服务配置 `EAP_MODEL_THINKING=false`。只展示供应商显式返回的推理，且保存在同一会话访问范围的事件中。旧会话仍按原有正文和工具事件恢复，不补造历史推理。
