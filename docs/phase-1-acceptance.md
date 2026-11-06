# Phase 1 验收记录

负责人已于 2026-11-06 确认验收，通过 `6eef7ad` 的官方组件补充验收后进入 Phase 2。本文件保留原阶段验证证据。

日期：2026-11-06（Asia/Shanghai）。分支 `feat/phase-1-agent-chat`。1.1–1.9 实现与本地验证完成，等待负责人验收；没有进入 Phase 2。

## 当前可用入口

- 工作助手：http://127.0.0.1:8081
- 管理后台骨架：http://127.0.0.1:8080
- 开发 API 文档：http://127.0.0.1:8000/docs

模型使用负责人在本地 `.env` 配置的 DeepSeek `deepseek-flash`，凭据未提交，也未进入前端产物。
模型响应为真实调用；MES 工单数据为独立服务中的模拟数据，使用真实 MCP Streamable HTTP 协议交互。

## 验证结果

| 验证                | 结果与边界                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| 本地全量入口        | `scripts/ci-check.ps1 -IncludeE2E -IncludeDocker` 通过                                                |
| 前端                | ESLint、Prettier、TypeScript、3 项 Vitest、两个生产构建通过                                           |
| 后端                | Ruff、Pyright、70 项 pytest 通过；测试模型 HTTP 使用确定性模拟，不冒充真实模型                        |
| 浏览器              | 11 项通过，5 项完整移动业务测试按范围跳过；窄屏基础溢出检查保留                                       |
| 真实模型 + 内置工具 | 时间查询与计算器真实调用成功，`(125+75)*3/2=300`，工具事件完整                                        |
| 真实模型 + MCP      | `list_tools` 发现工具，`call_tool` 查询 WO-20261106-001：500 件、已完成 320 件、64%；答案注明模拟数据 |
| 连续追问            | 同会话追问剩余数量，回答 180 件；消息刷新后恢复                                                       |
| 幂等和并发          | 真实 PostgreSQL 并发相同键仅建一个 Run；不同键被单活动 Run 限制；参数变化冲突；其他用户查询拒绝       |
| SSE                 | 实际模型 token 转为持久事件；断开后任务继续；Last-Event-ID 补取；事件序号单调唯一；重复事件 UI 去重   |
| 停止与重试          | 用户停止后保留已产生内容，完成/取消竞争按锁处理；重试创建新 Run/Runtime Thread，不复制用户消息        |
| 服务重启            | 完成结果和真实对话保留；未完成运行中断，部分文本与已完成工具事件保留，不自动重跑                      |
| Checkpoint          | 真实 PostgreSQL Checkpoint 在关闭连接后由 graph.aget_state 重建；与规范聊天消息分开                   |
| 迁移                | 独立临时 PostgreSQL 库完成 upgrade → downgrade → upgrade，清理该临时库，已有数据未删除                |
| 容器                | admin/chat/api/mcp-mock/postgres/redis 六服务 healthy，HTTP、API→PostgreSQL、Redis PONG 通过          |
| 实际 Nginx 页面     | 8081 页面发送计算器请求返回 300，工具完成状态和刷新恢复通过，浏览器无 pageerror                       |
| 安全展示            | 代码块、Markdown 表格、工具错误摘要通过；HTML 不执行、javascript 链接不开放；原始模型错误不回显       |
| 凭据边界            | 已核查实际配置密钥未出现在 Git 跟踪文件和两个前端构建产物，`.env` 被忽略                              |

数据库并发/取消竞争和服务重启边界使用确定性运行状态注入；真实模型路径另由 live 脚本和浏览器验证。
运行记录/工具事件是 Phase 1 Trace，不代表已完成 Phase 3 的合规审计、授权或留存策略。

## 可重复执行的命令

已配置模型、Docker Desktop 正常后，在仓库根目录执行：

```powershell
. ./scripts/activate-tools.ps1
docker compose build api chat admin
docker compose up -d --wait --wait-timeout 120
pwsh -NoProfile -File scripts/ci-check.ps1 -IncludeE2E -IncludeDocker
Get-Content -Raw scripts/verify-runs.py | docker compose exec -T api /app/.venv/bin/python -
Get-Content -Raw scripts/verify-migrations.py | docker compose exec -T api /app/.venv/bin/python -
uv run --locked --project apps/api python scripts/verify-live-chat.py
pwsh -NoProfile -File scripts/verify-restart.ps1
```

浏览器测试和 live 脚本会消费少量测试模型额度并保留验收会话；重启脚本只重启本地 API。
测试输出和截图在忽略的 `test-results/`、`.local/` 中。产品状态和接口说明见 [Run API](run-api.md)。

## 三分钟演示

1. 打开工作助手，点击“新建对话”，发送“查询工单 WO-20261106-001 的进度”。
2. 观察流式回复及“工单查询 · 模拟 MES”工具卡片，展开结果摘要。
3. 追问“那还剩多少件没有完成？”，核对 180 件。
4. 刷新页面，确认历史消息和运行记录保留。
5. 新建对话要求计算 `(125+75)*3/2`，检查计算器结果 300；再请求当前上海时间。
6. 发送较长问题并点击停止，观察“已停止”和“重试本次问题”，展开运行记录查看不同 Run。

## 任务提交

| 任务                            | Commit                           |
| ------------------------------- | -------------------------------- |
| 进度维护与 Phase 1 启动         | adc2ee1                          |
| 1.1 模型配置                    | 9c76f72                          |
| 1.1 DeepSeek 适配和真实连接补验 | 950e8df                          |
| 1.2 Deep Agents                 | 431c7b0                          |
| 1.3 安全工具和事件              | dbd761d                          |
| 1.4 独立 MCP Mock MES           | f987c9c                          |
| 1.5 持久会话和 Checkpoint       | 4c43e2f                          |
| 1.6 Run/SSE/幂等/取消           | 861ecdd                          |
| 1.7 assistant-ui 聊天           | 6a64e13                          |
| 1.8 工具状态、错误、Trace       | 766bc18                          |
| 1.9 闭环验收、演示和文档        | 本文件所在提交，使用下方命令查询 |

```powershell
git log -1 --format="%h %s" -- docs/phase-1-acceptance.md
```

## 当前限制

- 固定演示身份和单企业范围，只限本地/测试；后台资源管理、正式登录和数据权限尚未实现。
- API 为单 worker，PostgreSQL advisory lock 防止多个运行管理器同时启动；不是分布式任务平台。
- 单次最多 6 次模型调用、64 个图步、60 秒总等待；上下文最多最近 12 轮成功对话且合计不超过 24000 字符，完整历史仍保留。
- 中断只能显式创建新运行，不自动从未知工具步骤续跑；真实业务写操作未开放。
- 尚无知识库、附件、聊天分支、Generative UI、嵌入、Electron；完整移动适配按决策后置。
- 前端有非阻断包体提示：管理后台 504.96 KB（gzip 167.19 KB），聊天 770.56 KB（gzip 233.14 KB）。没有宣称完成专项性能优化或并发指标。
- 未推送远程、合并 main、创建发布 Tag 或部署到生产。
