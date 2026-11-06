# EAP 工程架构

## 当前交付边界

Phase 1 提供独立桌面聊天，assistant-ui Custom Runtime 对接 FastAPI Run/SSE。
Deep Agents 使用用户配置的 DeepSeek 模型，调用安全内置工具及独立 Mock MES MCP，PostgreSQL 保存会话、规范消息、运行、事件和 Checkpoint。
后台仍是 Phase 0 骨架；权限、知识库和 Generative UI 后续实现。

| 目录                   | 职责                                                                 |
| ---------------------- | -------------------------------------------------------------------- |
| apps/admin             | Vite、React、TypeScript、Ant Design 管理后台，基础路由与未知路径回退 |
| apps/chat              | assistant-ui、会话列表、消息、SSE 适配、工具状态、运行记录和错误恢复 |
| apps/api               | FastAPI、Pydantic、配置、错误协议、Alembic 及后端测试                |
| packages/chat-ui       | 预留共享聊天组件和 Runtime Adapter                                   |
| packages/ui-components | 预留受控 Generative UI 和组件 Registry                               |
| packages/embed-sdk     | 预留后续嵌入 SDK，不含实现                                           |
| infra                  | 前端和 API Dockerfile、Nginx 配置                                    |
| scripts                | PowerShell 本地入口、质量执行器、提交检查和 Compose 验证             |
| tests/e2e              | Playwright 基础浏览器验收                                            |
| docs                   | 架构、开发、需求快照和阶段验收                                       |

## 数据与服务

Compose 使用 admin、chat、api、mcp-mock、postgres、redis 六个服务。默认项目名 eap-dev；测试和生产命名约定分别为 eap-test 和 eap-prod，不能把名称切换等同于已达到生产就绪。

PostgreSQL 存储 chat_sessions、chat_messages、chat_runs、chat_run_events；Checkpoint 使用官方 AsyncPostgresSaver 自身的迁移表。
产品表通过 Alembic 管理。Redis 当前仅保留基础服务，不承担唯一持久化或运行真相来源。
API 是单 worker，持有 PostgreSQL advisory lock 防止第二个运行管理器接管同一数据库。
每次 Run 在 Session Thread 前缀下创建独立 Runtime Thread，固定配置快照，从成功消息重建上下文；不会恢复未知工具调用。
输入上限 16000 字符，上下文最多最近 12 轮且总计 24000 字符；完整历史仍保存在产品表，不自动摘要。

PostgreSQL/Redis 使用命名卷，容器重建保留数据。基础镜像固定 SHA256 摘要，业务镜像为 eap/admin、eap/chat、eap/api，开发 tag 为 dev。后续正式发布使用明确版本或 Commit SHA。

## API 契约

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

- Phase 0–2 限本地/测试环境。当前没有登录和业务授权，不公开暴露 API。
- API、Nginx 以非 root 身份运行，根文件系统只读并移除 Linux capabilities；写入限制于临时目录。
- 当前工具只有计算器、时间查询和只读 Mock MES 工单查询。任意代码执行与真实业务写操作不在本阶段范围。
- 未来工具统一服务端调用，前端不持有模型或 MCP 密钥；写操作确认不替代业务系统审批。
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
