# DeepSeek 应用 API 与 Chat Demo 评审

评审日期为 2026-11-14（Asia/Shanghai），关联 IMP-064，EAP 基线为 `8b11333`。目的是评估新增应用 API 的开发收益、模型耦合，以及官方聊天示例对 EAP Chat 的借鉴价值。

已将上游仓库拉取到 `C:/Dylan/AI/deepseek-chat-demo`，源码版本为 `5d5dd754ebc1948e977ddb880a9eb5aa25f37b4c`，提交时间为 2026-11-13 22:33:04 +08:00，包版本为 0.1.1。官方将它定位为静态 API 演示客户端，使用 MIT 许可证。以下判断来自官方文档和源码对比，端到端性能与新增 API 的业务质量仍待实测。

建议采用独立能力 API 和前端局部改进，EAP 继续以 Deep Agents 执行 Agent，以模型适配层提供回答模型，以统一事件协议驱动 Chat。

**应用 API 的接入价值**

| 能力           | 官方提供方式                                                                                | 对 EAP 的判断                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 网页搜索与读取 | 独立 `POST /v1/tools/search` 与 `/v1/tools/fetch`，返回结构化结果或 Markdown                | 已接入，继续作为通用 `web_search` / `web_fetch` 工具，回答模型可以独立选择                     |
| OCR            | 独立 `POST /v1/tools/ocr`，返回逐页文本、结束原因及坐标标记                                 | 优先候选，补足扫描 PDF、图片和部分 Office 格式的解析缺口，规范化结果后用于本地索引或模型上下文 |
| 深度思考搜索   | 在 `deepseek-flash` 请求中声明 `deepseek_web_search` 并开启思考，由服务端完成多步搜索与阅读 | 作为显式可选的托管研究能力评估，适配供应商内容块和实际费用，主体运行继续由 EAP 调度            |
| Files 文件输入 | 上传解析后获得 `file_id`，由 DeepSeek 对话请求引用                                          | 适合供应商专属的文档对话路径，通用知识库优先采用能够取得解析文本的方案                         |
| ASR / TTS      | 独立语音识别与合成接口                                                                      | 有语音需求时接入平台媒体服务，文字或音频经过统一接口流转，可与回答模型分别配置                 |
| 自动会话标题   | 请求扩展 `title.enabled`，由回答模型顺带生成标题                                            | 可作为模型适配层的可选能力，统一回退逻辑，并计入响应结束时延评估                               |

独立 Search、Fetch 和 OCR 都可以由 Deep Agents 中的普通工具调用，工具选择与回答模型分开。新的深度思考搜索包含 DeepSeek 服务端的推理调度，官方当前要求使用 `deepseek-flash`。即使请求发到 Chat Completions 接口，`deepseek_web_search`、`server_tool_use`、联网结果和签名仍然属于供应商扩展，需要适配。

如后续需要让 Qwen 等回答模型使用托管研究，可把它包装成通用 `research` 工具，内部显式调用 DeepSeek，再返回统一文本、来源与用量。这样主回答模型可替换，研究实现仍依赖 DeepSeek 的推理和搜索服务，实际使用的模型及费用需要可追溯。

文件路径必须区分。OCR 返回的 `pages[].text` 可由 EAP 保存和再处理，其中坐标标记、逐页截断和 HTTP 200 内的错误对象都需要规范化。Files API 则通过 `file_id` 把解析内容拼入 DeepSeek 对话，官方明确原文件和解析结果均不支持下载。直接以该路径承载知识库，会使本地切片、重建和跨供应商使用依赖原文件再次解析。原件、页码、解析版本和索引归属应由 EAP 保存，OCR 只承担解析服务职责。

这些服务能减少搜索引擎、网页抽取、OCR 和语音引擎的研发及维护工作。EAP 仍需完成文件生命周期、租户边界、Agent 配置、索引、来源、错误处理和费用记录。解析到文本也需要后续切片、Embedding 与检索才能形成企业知识库。

**EAP 现状**

| 位置                                                  | 当前实现                                                                         | 后续接入点                                                      |
| ----------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `apps/api/src/eap_api/web_search.py`                  | `DeepSeekWebClient` 封装官方 Search/Fetch，外部工具 Schema 为通用名称            | 新供应商放在客户端适配边界，复用统一来源和结果结构              |
| `apps/api/src/eap_api/web_config.py`                  | 优先使用独立 `EAP_WEB_API_KEY`，其次复用已解析的官方 DeepSeek 凭据或官方部署凭据 | 搜索凭据与回答模型分别配置，供应商选择可在有实际第二实现时扩展  |
| `apps/api/src/eap_api/knowledge_parser.py`            | PDF、DOCX、TXT、Markdown 文本提取，扫描件无文本时报错                            | 增加独立 OCR 解析实现，扩展格式时同步校验、预览、上传和索引入口 |
| `apps/api/src/eap_api/model_adapter.py`               | DeepSeek 与 OpenAI 兼容模型统一到 LangChain 模型接口                             | 模型专属内容块和可选能力在此类边界转换后进入平台事件            |
| `apps/chat/src/App.tsx`                               | `useExternalStoreRuntime` 接收 EAP 消息，只接通文本发送及现有会话与取消能力      | 附件、语音、消息编辑和重新生成需要相应平台接口及 adapter        |
| `apps/chat/src/useConversation.ts` 与 `transcript.ts` | SSE 事件逐条进入状态，每次依赖变化重新构造会话消息与工具视图                     | 评估文本增量按帧批量提交和已完成消息复用                        |

当前已实现回答模型与搜索能力的分离，搜索供应商仍固定为 DeepSeek。换回答模型时，使用独立搜索凭据即可继续调用这些工具。后续供应商接入沿用稳定的工具参数、结果、错误和事件结构，Agent 的能力在搭建中绑定，人员业务授权继续以 Agent 为粒度。

**Chat Demo 的适配成本**

示例采用 React 18、Zustand 与 Rspack，浏览器直接请求 DeepSeek 的 Anthropic 兼容 Messages/Files 接口。API Key 保存在 localStorage，会话与附件保存在 IndexedDB。`src/services/chat/store.ts` 固定默认模型和助手身份，并声明供应商联网工具。EAP 使用 React 19、Vite、assistant-ui，以及服务端 Session/Run、Worker 与持久化事件。

整体采用示例界面需要重新接通以下链路。

1. 用 EAP 登录态与服务端凭据管理接通示例的浏览器直连调用。
2. 将本地会话与消息树对接服务端 Session/Run、刷新恢复、停止和幂等请求。
3. 将供应商内容块转换为 EAP 统一消息、工具、来源和用量事件。
4. 接入 Agent 选择、发布版本，以及工单、图表、提问和办公产物组件。
5. 将附件上传、解析、下载和媒体流对接租户范围内的平台接口。

因此，整套替换涉及聊天状态和数据协议迁移，短期工作量较大。局部组件、交互和渲染策略的适配范围更容易控制。复制 MIT 源码时需保留版权和许可，第三方依赖分别遵循对应许可证。界面图标继续使用 EAP 现有图标库。

**可借鉴的实现**

| 候选                        | 上游代码                                                                           | EAP 价值与边界                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 流式更新按动画帧合并        | `src/services/chat/store.ts` 的 `streamReply`                                      | 合并同帧正文增量，并在完成、失败和停止时提交最终状态。需保证提问、工具终态和撤权等控制事件及时处理                  |
| Markdown 渲染节流           | `src/components/markdown/useThrottleMarkdownRender.ts`                             | 按上次渲染耗时调整更新间隔。EAP 已使用 `MarkdownTextPrimitive` 的 `defer`，应先测量再决定是否增加节流，避免叠加等待 |
| 保持来源数组稳定            | `src/components/messages/useReplyView.ts`                                          | 文本增量保持未变来源的对象引用，减少引用与 Markdown 重算                                                            |
| 会话摘要与正文分开更新      | `src/services/chat/store.ts` 的 `updateSession`                                    | 普通文字增量复用侧栏摘要。EAP 可优先复用已完成消息，降低全会话转换开销                                              |
| 流式 Mermaid 的有效结果保留 | `src/components/markdown/MermaidDiagram.tsx` 与 `src/services/markdown/mermaid.ts` | 新片段不完整时继续显示上一张有效图，结束时显示最终结果或错误，可作为现有 Markdown 的扩展                            |
| 按需加载                    | `src/services/markdown/highlight.ts`、`katex.ts`、`mermaid.ts`                     | 根据代码语言或内容加载高亮、公式及图表依赖，控制首屏体积                                                            |
| 附件草稿与上传状态          | `src/services/attachments.ts` 与 `src/components/chatInput`                        | 借鉴拖拽、粘贴、上传并发、取消和单文件重试，使用 EAP 的附件标识及解析服务                                           |
| 阅读位置保持                | `src/components/messages/MessageList.tsx`                                          | 用户上翻后停止自动追底，版本切换保持锚点。与现有 assistant-ui 滚动行为逐项对比后补足                                |

源码能说明这些优化的实现方式。流畅度验收应使用相同的模型、固定 SSE 回放、相同长回答及工具序列，分别记录首字时间、正文更新间隔、渲染耗时和滚动位置，控制网络与模型推理的差异。

候选实施顺序为 Chat 流式渲染测量与优化、独立 OCR 及统一附件解析、Mermaid/公式和附件交互补充，语音与托管研究按业务需求安排。每项分别验收，真实模型和真实文档的效果单独记录。

**来源**

- [官方 Chat Demo 仓库](https://github.com/deepseek-ai/chat-demo)，本地核对固定版本 `5d5dd754ebc1948e977ddb880a9eb5aa25f37b4c`。
- [构建 Chatbot](https://api-docs.deepseek.com/zh-cn/guides/build_a_chatbot/)。
- [独立网页搜索与抓取](https://api-docs.deepseek.com/zh-cn/guides/search/)。
- [模型内联网工具与深度思考搜索](https://api-docs.deepseek.com/zh-cn/guides/web_tools/)。
- [独立 OCR](https://api-docs.deepseek.com/zh-cn/guides/ocr/)。
- [文件解析](https://api-docs.deepseek.com/zh-cn/guides/document_parsing/)与 [Files API](https://api-docs.deepseek.com/zh-cn/guides/files_api/)。
- [语音识别](https://api-docs.deepseek.com/zh-cn/guides/asr/)与[语音合成](https://api-docs.deepseek.com/zh-cn/guides/tts/)。
- [自动会话标题](https://api-docs.deepseek.com/zh-cn/guides/conversation_title/)。
