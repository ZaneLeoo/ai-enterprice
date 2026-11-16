# EAP 工程架构

## 当前交付边界

Phase 1 提供独立桌面聊天，assistant-ui Custom Runtime 对接 FastAPI Run/SSE。
Deep Agents 使用后台发布的 Agent 与模型配置，供应商差异集中在模型适配层，PostgreSQL 保存会话、规范消息、运行、事件和 Checkpoint。
Phase 2 提供管理员后台、模型库、Agent 草稿与发布版本、Skill 文档包和统一 Builtin/MCP 工具注册表。Chat 通过官方 model-selector 选择已发布 Agent，模型、Skill、工具按 Run 固定版本，资源启用状态在实际调度前重查。后续已交付本地组织身份、角色到 Agent 授权、知识库与业务 Generative UI，具体进展见进度文档。

| 目录                   | 职责                                                                 |
| ---------------------- | -------------------------------------------------------------------- |
| apps/admin             | Ant Design 管理后台、模型/Agent/Skill/Tool/MCP 配置与版本操作        |
| apps/chat              | assistant-ui、会话列表、消息、SSE 适配、工具状态、运行记录和错误恢复 |
| apps/api               | FastAPI、Pydantic、配置、错误协议、Alembic 及后端测试                |
| apps/rag               | Docling CPU 文档解析、结构化切片、LightRAG 发布与证据检索            |
| packages/chat-ui       | 预留共享聊天组件和 Runtime Adapter                                   |
| packages/ui-components | 预留受控 Generative UI 和组件 Registry                               |
| packages/embed-sdk     | 预留后续嵌入 SDK，不含实现                                           |
| infra                  | 前端和 API Dockerfile、Nginx 配置                                    |
| scripts                | PowerShell 本地入口、质量执行器、提交检查和 Compose 验证             |
| tests/e2e              | Playwright 基础浏览器验收                                            |
| docs                   | 架构、开发、需求快照和阶段验收                                       |

## 数据与服务

2026-11-12补充：Chat 统一资料面板将文件、网页快照和鉴权知识片段作为独立内容来源，阅读器/资源请求按需创建并在关闭时清理，不增加后台预览服务。新增 `user_questions` 保存受管提问及幂等决定，Run 的 `waiting_input` 属于单活动状态；LangGraph Checkpoint 负责原图暂停恢复及会话任务清单，PostgreSQL 产品事件负责前端回放。详见 [资料面板](workspace-panel.md) 与 [交互工具](interaction-tools.md)。

Compose 基础使用 admin、chat、api、worker、rag、mcp-mock、mcp-knowledge、postgres、redis 九个服务。API 负责 HTTP、Run 创建、SSE 和控制操作，Run Worker 从 PostgreSQL 领取聊天 Run 并执行 Agent。rag 私有服务处理文档与知识索引，结构化任务由 API 的持久知识任务循环调度。可选 artifacts profile 增加私有 Runner，Office 任务容器由 Runner 临时创建/销毁。知识 MCP 独立进程，通过受保护运行凭证和当前 Agent 绑定读取有效资料。默认项目名 eap-dev，测试和生产命名约定分别为 eap-test 和 eap-prod。

PostgreSQL 存储 chat_sessions、chat_messages、chat_runs、chat_run_events；Checkpoint 使用官方 AsyncPostgresSaver 自身的迁移表。
控制平面存储 control_models/model_versions、control_agents/agent_versions、control_skills/skill_versions、control_tools/tool_versions、control_mcp_servers。知识库元数据存储 knowledge_bases、knowledge_documents、knowledge_document_versions。角色通过 identity_role_agents 向人员开放 Agent，工具、Skill、知识库和组件的成员访问范围来自 Agent 发布配置。配置与文档版本不可变，启用状态与生效指针单独维护。Fernet 加密模型 Key 和 MCP Token，密钥由部署配置提供，公开响应及 Run 快照使用资源引用。
产品表通过 Alembic 管理。Redis 当前仅保留基础服务，不承担唯一持久化或运行真相来源。
Run Worker 持有 PostgreSQL advisory lock 防止多个 Worker 重复消费同一数据库，API 不再持有该执行锁。Worker 使用 `chat_runs` 的 `queued` 状态、原子领取和租约字段消费 Run；API 与 Worker 继续共享数据库中的消息、事件和 Checkpoint。
每次 Run 在 Session Thread 前缀下创建独立 Runtime Thread，固定配置快照，从成功消息重建上下文；不会恢复未知工具调用。
输入上限 16000 字符，上下文最多最近 12 轮且总计 24000 字符；完整历史仍保存在产品表，不自动摘要。

PostgreSQL/Redis 使用命名卷，容器重建保留数据。基础镜像固定 SHA256 摘要，业务镜像为 eap/admin、eap/chat、eap/api，开发 tag 为 dev。后续正式发布使用明确版本或 Commit SHA。

## API 契约

2026-11-11 办公文件补充：`artifact_service.py` 保存持久任务并通过模型适配/QuotaRuntime生成代码；`ExecutionProvider`隔离执行，`DockerProvider`对接私有Runner。只有Runner拥有Docker socket；无网络任务容器只处理授权源文件副本，平台验证后保存到独立artifact-data卷。`artifact_jobs`和`artifacts`分别管理任务与不可变文件版本，`governance_model_calls.artifact_job_id`关联独立计量。对外仍是受管理的内置文件工具，不改变普通Deep Agents的StateBackend或开放通用execute。接口、取消/重启和边界见 [办公文件](office-artifacts.md)。

公开接口前缀为 `/api/v1`。`GET /api/v1/health` 返回：

```json
{ "status": "ok", "service": "eap-api", "version": "0.1.0" }
```

该响应只表示进程存活。数据库和 Redis 由各自容器健康检查及验证脚本检查；未来 readiness 必须单独定义，不能宣称当前接口已验证全部依赖。

错误统一返回：

```json
{ "error": { "code": "not_found", "message": "请求的资源不存在" } }
```

错误返回 X-Request-ID 供定位；日志记录结构化事件、请求 ID、方法、状态码和耗时，不记录查询串、请求正文、完整异常消息或凭据。Run 的结构化工具事件单独持久化，不等同于 Phase 3 完整审计系统。接口见 [Run 契约](run-api.md)。

Pydantic 定义规范响应，FastAPI 自动生成 `/openapi.json`。测试验证健康接口和错误 Schema。生产环境配置会关闭开发文档入口；这一开关不是身份认证。

## 安全与未来扩展边界

- 当前限本地/测试环境。管理后台使用独立管理员登录，Chat 使用本地账号和角色到 Agent 授权，运行和 MCP 边界复核当前身份。企业身份接入和完整生产治理范围见进度文档。
- API、Nginx 以非 root 身份运行，根文件系统只读并移除 Linux capabilities；知识文件写入专用持久化卷，其他临时文件使用受控临时目录。
- 内置工具包括计算器、时间查询、Mock MES 工单查询、知识检索、网页访问、受管提问与办公文件生成，随 Agent 绑定加载。
- 可注册部署白名单内的外部 MCP。工具随 Agent 发布版本加载，调用验证连接、Schema、租户身份和资源开关，并记录审计。Skill 包含说明和参考资料，使用 StateBackend 按需读取绑定文档。
- 工具统一由服务端调用，模型和 MCP 密钥由服务端管理。
- V1 优先桌面浏览器。完整移动端、嵌入 SDK 和 Electron 后续评估；保留包边界以减少未来迁移。

## 依赖兼容记录

当前锁定 React 19.3.1、Vite 8.3.6、Ant Design 6.7.0、TypeScript 6.0.3、ESLint 10.14.0。TypeScript 版本依据 typescript-eslint 声明的支持范围选择，并通过实际类型检查和构建验证。

后端依赖精确版本见 pyproject.toml/uv.lock。当前 Starlette TestClient 使用 httpx2；模型连接检查使用 httpx 0.28.1，二者包名不同，可以共存。后续升级需重新运行完整检查，不以主版本名称推断兼容性。

## 模型配置边界

`model_config.py` 按需加载独立的 `EAP_MODEL_*` 服务端配置，以 SecretStr 封装密钥；不配置时健康接口仍可用。
`model_probe.py` 只负责单次 Chat Completions 协议探测，不是生产聊天适配器或 Agent Loop。
`model_check.py` 提供本地/容器检查入口，错误只输出受控错误码和描述，不回显上游响应或原始异常。
Deep Agents 入口复用同一配置来源，已验证真实回复、工具、流式、调用上限、超时和会话运行控制。前端通过 Nginx/Vite 同源代理，SSE 关闭缓冲；浏览器断开不影响后台运行。

能力清单、默认工具禁用机制与限制见 [Runtime 能力核查](runtime-capabilities.md)。

## 知识检索边界

知识库与不可变文档版本按租户建立复合关系，原文及提取文本保存在 `knowledge-data` 卷。高质量索引生成 1024 维 pgvector；经济索引保存本地关键词和 GIN 倒排，不调用外部模型。父子分段只为子块生成向量，父块保留完整上下文，检索按最佳子块分数归并回父块。持久化索引任务冻结分段、索引方式、关键词数量及模型版本，分批写入，全部成功后才切换有效指针。`knowledge_config.py` 定义知识库持久化策略，`knowledge_chunking.py` 为预览和索引提供同一切分器，分段指纹与 Embedding profile 分开记录。新切片偏移对应预处理后文本，旧切片仍对应原提取文本。

`knowledge_retrieval.py` 共用于管理端与独立 MCP，支持精确余弦、中文二元词/完整编码关键词检索、两路候选合并及经济倒排。`knowledge_models.py` 解析模型库的加密 Embedding/Rerank 凭据并复用安全校验，无绑定时保留部署环境默认；`knowledge_rerank.py` 提供可选外部精排。全文检索不调用 Embedding，也不要求当前向量模型与历史索引 profile 一致；需要向量的检索仍检查模型兼容性。多库分别使用自己的设置，再按库内排名交错合并。尚未建设 ANN、中文语言学分词或大规模性能优化；具体接口、诊断和降级行为见 [知识库工作台契约](knowledge-workbench-api.md)。

角色向成员分配已发布 Agent，成员通过 Agent 的知识库与工具绑定访问资料。MCP 运行凭证由 API 注入。查询在供应商 I/O 前后及评分后复核当前 Agent 授权，来源 URL 再检查文档版本、有效索引和授权。发布新版本后撤下旧片段，删除文档后由持久清理标记驱动索引与所有版本文件清理。

2026-11-17 新增结构化上传流程。Docling 在 CPU 子进程解析 PDF/DOCX，完成后释放解析模型内存。统一元素保留文本、表格行列、图片资产、物理页码与位置，切片依文档结构和目标字符数生成，大表按行组重复表头。可选视觉模型生成图片描述。`knowledge_document_drafts` 保存可编辑草稿，`knowledge_processing_jobs` 保存解析及发布任务，原文与图片保存在 knowledge-data。

发布将草稿快照写入独立 LightRAG release，索引构建完成后在 PostgreSQL 事务内同时切换知识库 release、文档发布版本与有效切片。草稿和已发布内容分别保存，编辑及新文件解析期间继续提供已发布资料。SDK 检索返回的块 ID 经 release 来源映射回连 EAP 的有效切片，来源接口读取发布时的图片快照。Deep Agents 使用这些证据生成最终回答。

首版 LightRAG 使用 rag-data 卷上的 JSON、NanoVectorDB 和 NetworkX，单个服务进程管理存储。按 release 隔离工作区和锁，发布副本只复制业务索引，工作区身份由 SDK 初始化。当前部署采用单 API 知识调度循环和单 RAG 服务，扩容及 PostgreSQL/Apache AGE 图存储需要后续专项改造与验收。

当前数据库按权限使用精确检索，尚未做大规模吞吐量基准；阈值 0.45 是工程初值。真实企业评测集、质量阈值和性能目标需要业务资料校准。完整范围见 [Phase 4 验收](phase-4-acceptance.md)。
