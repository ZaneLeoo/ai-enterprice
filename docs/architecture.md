# EAP 工程架构

## 当前交付边界

Phase 1 提供独立桌面聊天，assistant-ui Custom Runtime 对接 FastAPI Run/SSE。
Deep Agents 使用后台发布的 Agent 与模型配置，供应商差异集中在模型适配层，PostgreSQL 保存会话、规范消息、运行、事件和 Checkpoint。
Phase 2 提供管理员后台、模型库、Agent 草稿与发布版本、Skill 文档包和统一 Builtin/MCP 工具注册表。Chat 通过官方 model-selector 选择已发布 Agent，模型、Skill、工具按 Run 固定版本，资源启用状态在实际调度前重查。后续已交付本地组织身份、角色分组、知识库与业务 Generative UI，具体进展见进度文档。

| 目录                   | 职责                                                                     |
| ---------------------- | ------------------------------------------------------------------------ |
| apps/admin             | Ant Design 管理后台、模型/Agent/Skill/Tool/MCP 配置与版本操作            |
| apps/chat              | assistant-ui、会话列表、消息、SSE 适配、工具状态、运行记录和错误恢复     |
| apps/api               | FastAPI、Pydantic、配置、错误协议、文档解析/知识检索、Alembic 及后端测试 |
| packages/chat-ui       | 预留共享聊天组件和 Runtime Adapter                                       |
| packages/ui-components | 预留受控 Generative UI 和组件 Registry                                   |
| packages/embed-sdk     | 预留后续嵌入 SDK，不含实现                                               |
| infra                  | 前端和 API Dockerfile、Nginx 配置                                        |
| scripts                | PowerShell 本地入口、质量执行器、提交检查和 Compose 验证                 |
| tests/e2e              | Playwright 基础浏览器验收                                                |
| docs                   | 架构、开发、需求快照和阶段验收                                           |

## 数据与服务

2026-11-12补充：Chat 统一资料面板将文件、网页快照和鉴权知识片段作为独立内容来源，阅读器/资源请求按需创建并在关闭时清理，不增加后台预览服务。新增 `user_questions` 保存受管提问及幂等决定，Run 的 `waiting_input` 属于单活动状态；LangGraph Checkpoint 负责原图暂停恢复及会话任务清单，PostgreSQL 产品事件负责前端回放。详见 [资料面板](workspace-panel.md) 与 [交互工具](interaction-tools.md)。

Compose 基础使用 admin、chat、api、worker、mcp-knowledge、postgres、redis 七个核心服务（可选 `demo` profile 提供 `mcp-mock`，可选 `sandbox`/`artifacts` profile 增加私有 `sandbox-runner`，Office 任务容器由 Runner 临时创建/销毁）。API 负责 HTTP、Run 创建、SSE 和控制操作，Worker 同时承担聊天 Run 消费、定时任务轮询及持久知识解析/发布任务（文档解析在子进程隔离执行）。知识 MCP 独立进程（严格只读根目录），通过受保护运行凭证和当前 Agent 绑定直接读取 PostgreSQL 统一知识索引。默认项目名 eap-dev，测试和生产命名约定分别为 eap-test 和 eap-prod。

PostgreSQL 存储 chat_sessions、chat_messages、chat_runs、chat_run_events；Checkpoint 使用官方 AsyncPostgresSaver 自身的迁移表。
控制平面存储 control_models/model_versions、control_agents/agent_versions、control_skills/skill_versions、control_tools/tool_versions、control_mcp_servers。知识库元数据存储 knowledge_bases、knowledge_documents、knowledge_document_versions。权限边界收敛为「角色 → Agent」（`identity_role_agents`）：已登录且启用的用户可使用其启用中角色所分配的本租户已启用且已发布 Agent（多角色取并集），工具、Skill、知识库和组件由 Agent 发布配置决定。配置与文档版本不可变，启用状态与生效指针单独维护。Fernet 加密模型 Key 和 MCP Token，密钥由部署配置提供，公开响应及 Run 快照使用资源引用。
产品表通过 Alembic 管理。Redis 当前仅保留基础服务，不承担唯一持久化或运行真相来源。
Run Worker 持有 PostgreSQL advisory lock 防止多个 Worker 重复消费同一数据库，API 不再持有该执行锁。Worker 使用 `chat_runs` 的 `queued` 状态、原子领取和租约字段消费 Run；API 与 Worker 继续共享数据库中的消息、事件和 Checkpoint。
每次 Run 在 Session Thread 前缀下创建独立 Runtime Thread，固定配置快照，从成功消息重建上下文；不会恢复未知工具调用。
输入上限 16000 字符，上下文最多最近 12 轮且总计 24000 字符；完整历史仍保存在产品表，不自动摘要。

PostgreSQL/Redis 使用命名卷，容器重建保留数据。基础镜像固定 SHA256 摘要，业务镜像为 eap/admin、eap/chat、eap/api，开发 tag 为 dev。后续正式发布使用明确版本或 Commit SHA。

## API 契约

2026-11-11 办公文件补充：`artifact_service.py` 保存持久任务并通过模型适配生成代码；`ExecutionProvider` 隔离执行，`DockerProvider` 对接私有 Runner。只有 Runner 拥有 Docker socket；无网络任务容器只处理当前任务的源文件副本，平台验证后保存到独立 artifact-data 卷。`artifact_jobs` 和 `artifacts` 分别管理任务与不可变文件版本，固定的活动任务数、排队数和存储大小保护继续保留。对外仍是受管理的内置文件工具，不改变普通 Deep Agents 的 StateBackend 或开放通用 execute。接口、取消、重启和边界见 [办公文件](office-artifacts.md)。

公开接口前缀为 `/api/v1`。`GET /api/v1/health` 返回：

```json
{ "status": "ok", "service": "eap-api", "version": "0.1.0" }
```

该响应只表示进程存活。数据库和 Redis 由各自容器健康检查及验证脚本检查；未来 readiness 必须单独定义，不能宣称当前接口已验证全部依赖。

错误统一返回：

```json
{ "error": { "code": "not_found", "message": "请求的资源不存在" } }
```

错误返回 X-Request-ID 供定位；日志记录结构化事件、请求 ID、方法、状态码和耗时，不记录查询串、请求正文、完整异常消息或凭据。Run 的普通运行事件用于聊天流和历史回放，不构成独立审计系统。接口见 [Run 契约](run-api.md)。

Pydantic 定义规范响应，FastAPI 自动生成 `/openapi.json`。测试验证健康接口和错误 Schema。生产环境配置会关闭开发文档入口；这一开关不是身份认证。

## 安全与未来扩展边界

- 当前限本地/测试环境。管理后台使用独立管理员登录，Chat 使用本地账号和租户范围，运行和 MCP 边界复核当前身份。企业身份接入和生产部署范围见进度文档。
- API、Nginx 以非 root 身份运行，根文件系统只读并移除 Linux capabilities；知识文件写入专用持久化卷，其他临时文件使用受控临时目录。
- 内置工具包括计算器、时间查询、Mock MES 工单查询、知识检索、网页访问、受管提问与办公文件生成，随 Agent 绑定加载。
- 可注册部署白名单内的外部 MCP。工具随 Agent 发布版本加载，调用验证连接、Schema、租户身份和资源开关，并写入普通运行事件。Skill 包含说明和参考资料，使用 StateBackend 按需读取绑定文档。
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

知识库与不可变文档版本按租户建立复合关系，原文及图片资产保存在 `knowledge-data` 卷。2026-11-24 按负责人简化决策，已彻底移除原 `apps/rag`（Docling + LightRAG）独立重型服务，将文档解析、结构化草稿、向量/全文索引与混合检索统一收敛至 `apps/api` 与 PostgreSQL（详见 [PostgreSQL 统一架构评估](rag-pg-unified-evaluation-2026-11-24.md)）：

- **可插拔文档解析与子进程隔离（`document_parsing/`）**：Worker 在独立子进程内（POSIX `RLIMIT_AS=1536 MiB`、超时 `180s` 强杀）执行原生解析——电子 PDF 使用 `pdfplumber` + `pypdfium2`（支持纵向合并单元格恢复、跨页续表合并、内嵌图提取与逐页文本覆盖率诊断），DOCX/XLSX/PPTX/TXT/Markdown 使用共用原生解析器（与聊天附件共用一套实现，禁用 `PyMuPDF` 与本地离线 OCR）。扫描页与内嵌图片按需调用后台配置的云端视觉模型（VLM，防幻觉 `temperature=0` 转写与有界并发描述）；未配置视觉模型时，纯扫描件 PDF 返回明确 422 引导，混合 PDF 保留电子页并给出扫描页告警。
- **结构化草稿与分段发布（`knowledge_workflow.py` / `knowledge_processing.py` / `knowledge_chunking.py`）**：`knowledge_document_drafts` 保存可编辑 Markdown、结构化元素与图片描述，`knowledge_processing_jobs` 驱动异步解析与发布。通用分段器 `:v7:` 保护标题层级、合并纯标题小节、按完整行边界拆分超长 Markdown 表格并自动重复两行表头；发布仅需 Embedding 模型（不再要求文字分析模型），批量生成标题上下文增强的 1024 维向量后，在单事务内原子写入 `knowledge_chunks` 并切换 `active_index_job_id` / `published_version`。结构化工作台当前仅开放通用分段，父子分段留待后续独立迭代。
- **PostgreSQL 统一混合检索与 Rerank（`knowledge_retrieval.py` / `knowledge_keyword.py` / `knowledge_rerank.py`）**：`knowledge_retrieval.py` 共用于管理端与独立只读 `mcp-knowledge` 容器（使用纯内存 `jieba` 分词器，不写磁盘缓存），支持：① **pgvector HNSW** 余弦向量索引（`m=16, ef_construction=64`，事务内启用 `SET LOCAL hnsw.iterative_scan = relaxed_order`）；② **无 PG 扩展中文分词 + 原子工业编码 `tsvector` GIN 全文索引**（保留 `SR-026`、`ERR-512`、`ACC-2026-11-8842` 等编码完整词元）；③ 默认混合检索（目录存在已启用 Rerank 模型时自动启用精排）与严格真实分数阈值过滤（`score_threshold` 过滤后全空返回 `no_answer=True`）。多库检索按轮转交错与 11,000 字符预算公平分配给 MCP 载荷。
- **授权与隔离**：已登录成员可以使用本租户内已启用且已发布的 Agent，并通过 Agent 的知识库与工具绑定访问资料。MCP 运行凭证由 API 注入。查询在供应商 I/O 前后及评分后复核当前 Agent、知识库、文档版本和资源状态。发布新版本后撤下旧片段，删除文档后由持久清理标记驱动索引与所有版本文件清理。真实企业评测集与大规模吞吐压测仍需结合正式业务资料继续校准。
