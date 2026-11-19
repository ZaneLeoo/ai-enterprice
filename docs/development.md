# 本地开发指南

## 工具版本

| 工具       | 版本约束                      | 说明                                                                            |
| ---------- | ----------------------------- | ------------------------------------------------------------------------------- |
| Node.js    | 24.22.2，主版本限定 24        | `.node-version`；官方 Windows x64 压缩包可解压到 `.tools/node-v24.22.2-win-x64` |
| pnpm       | 10.34.9                       | package.json 的 packageManager 固定                                             |
| Python     | 3.12                          | 本机验证版本 3.12.7，Docker 使用镜像固定的 3.12 补丁版本                        |
| uv         | 0.13.7                        | Python 依赖由 apps/api/uv.lock 锁定                                             |
| PowerShell | 7                             | 使用 pwsh；初始化脚本依赖现代 .NET API                                          |
| Docker     | 支持 Compose v2 和 Linux 容器 | 本机验证 Docker 29.7.2                                                          |

可以使用系统安装的兼容工具，或把工具放在忽略的 `.tools` 目录。`activate-tools.ps1` 只将已存在的工具路径加入当前终端，不修改系统全局配置，也不会自动安装工具。

新机器先从 Node.js 官方发行版安装上述 Node，然后安装 pnpm。Python 3.12 已安装时，可用独立虚拟环境安装 uv：

```powershell
npm install --global pnpm@10.34.9
python -m venv .tools/bootstrap
.tools/bootstrap/Scripts/python.exe -m pip install uv==0.13.7
. ./scripts/activate-tools.ps1
pnpm install --frozen-lockfile
uv sync --project apps/api --locked
pnpm exec playwright install chromium
```

这里的 python 命令必须指向 Python 3.12。已有其他 Node 主版本时，可使用官方便携包，不必覆盖原来的全局 Node。安装依赖会通过 prepare 安装 Lefthook；Git 提交必须在上述工具可用的终端内执行。

## 三个本地开发进程

分别打开三个 PowerShell 终端，在仓库根目录激活工具后运行：

```powershell
pnpm --filter admin dev
```

```powershell
pnpm --filter chat dev
```

```powershell
uv run --project apps/api uvicorn eap_api.main:create_app --factory --host 127.0.0.1 --port 8000 --no-access-log
```

前端端口分别为 5173/5174。若 Docker API 已占用 8000，可把本地 API 改为 8001，或停止 Docker API。Phase 0 健康接口仅表示 API 进程存活，启动它不要求本地数据库连接。

## 检查入口

前后端共享契约的服务端来源和消费方式见 [Run 契约](run-api.md)。修改 Pydantic 响应模型或事件定义后，运行 `pnpm contracts:generate` 更新 `packages/contracts/src/generated` 并一起提交。生成在安装依赖后离线执行，使用固定测试配置导出 Schema。`pnpm contracts:check` 校验生成文件与服务端是否一致，已纳入统一门禁。

```powershell
pnpm check
pwsh -NoProfile -File scripts/ci-check.ps1
pwsh -NoProfile -File scripts/ci-check.ps1 -IncludeE2E -IncludeDocker
```

- `pnpm check`：ESLint、Prettier、TypeScript（包含测试配置）、Vitest、Ruff、Pyright、pytest。
- 默认 `ci-check.ps1`：上述检查加前端生产构建。
- `-IncludeE2E`：Playwright 启动自己的开发服务器，检查渲染、路由、键盘和基本窄屏溢出。运行前停止手工启动的 5173/5174 进程；测试结束自行关闭服务器。
- `-IncludeDocker`：要求已有 healthy 的六服务容器，检查命名、绑定地址、持久卷、HTTP、API 到数据库连接和 Redis。
- `ci-check.sh`：具备 pnpm/uv 的 Bash 环境可用的薄入口；Windows 主入口为 PowerShell。

脚本名中的 CI 指统一自动检查入口，不代表已经配置远程流水线。完整移动端业务适配不是 V1 交付要求。

## 配置及迁移

`init-env.ps1` 只在 `.env` 不存在时创建文件并生成随机数据库密码。现有文件不被覆盖。`.env.example` 可提交，真实 `.env` 被 Git 和 Docker 构建上下文排除。

Compose 从根 `.env` 读取配置并向 API 注入 `EAP_DATABASE_URL`。本地直接启动 API 时不自动读取根 `.env`；需要连接真实数据库时，显式配置当前终端的环境变量，不在日志或命令示例中粘贴真实凭据。

```powershell
docker compose config --quiet
docker compose exec -T api /app/.venv/bin/alembic upgrade head
```

Phase 1 包含 `0001_sessions` 和 `0002_runs` 两个产品迁移。Compose API 启动时先执行 Alembic upgrade head，再初始化官方 PostgreSQL Checkpoint 表。迁移回退只在隔离的临时数据库验证，不能对已有聊天数据直接 downgrade。

避免在共享日志中打印完整 `docker compose config` 或完整容器环境，它们包含解析后的密码。`verify-compose.ps1` 在内存读取配置，只输出非敏感验证结果。

数据库密码在已有卷创建后更改 `.env` 不会自动变更数据库内部密码；应通过受控数据库密码变更流程同步，不能靠删除数据卷解决。

## 模型连通性检查（Phase 1 任务 1.1）

接入采用 OpenAI 兼容的 Chat Completions 协议，支持 DeepSeek 供应商参数。它不预设供应商、模型或地址；
其他协议需要增加对应适配。当前命令只验证一次文本请求；完整工具调用、流式和 Deep Agents 验证见 Phase 1 验收记录。

在仓库根目录已有的、被 Git 忽略的 `.env` 中添加以下字段，具体值由你选择的模型服务提供：

| 字段                       | 配置说明                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| EAP_MODEL_BASE_URL         | 服务的 API 根地址，通常以 `/v1` 结尾，不要包含 `/chat/completions`、认证信息、查询参数或片段   |
| EAP_MODEL_NAME             | 服务端提供的精确模型 ID，无默认模型                                                            |
| EAP_MODEL_API_KEY          | 本地填写的测试密钥，无默认密钥；不要放进前端环境变量或提交 Git                                 |
| EAP_MODEL_TIMEOUT_SECONDS  | 可选，默认 30，范围 1–120 秒；HTTP 各网络阶段的等待超时                                        |
| EAP_MODEL_PROBE_MAX_TOKENS | 可选，默认 128，范围 16–4096；DeepSeek 映射为 `max_tokens`，其余映射为 `max_completion_tokens` |

现有 `.env` 不会被初始化脚本覆盖，因此需要自行补入这些字段。可以对照根目录 `.env.example`。
先检查配置，再执行实际请求：

```powershell
. ./scripts/activate-tools.ps1
uv run --locked --project apps/api python -m eap_api.model_check --env-file .env --config-only
uv run --locked --project apps/api python -m eap_api.model_check --env-file .env
```

`--config-only` 成功返回 `{"status":"configured","connected":false}`，不发送请求。
真实检查发送一条固定的 `Reply with OK.`，可能消耗少量模型额度；返回任意非空 assistant 文本才算连通成功，
输出仅含 `status: ok` 和 `latency_ms`，不打印模型回复、请求头或密钥。运行过程中不自动重试，也不跟随重定向。
退出码：0 成功、2 配置缺失或无效、3 连接或模型响应失败。

检查结果会区分认证失败、权限不足、地址/模型不存在、限流或额度不足、服务故障、超时和无效响应。
`EAP_MODEL_PROVIDER` 默认为 `auto`，仅官方主机 `api.deepseek.com` 自动选用 DeepSeek 参数；代理可显式设置为 `deepseek`，其余使用 `openai-compatible`。不会自动更换模型。
部分推理模型可能需要提高 `EAP_MODEL_PROBE_MAX_TOKENS` 才能产生文本。

只显式读取 `--env-file` 指定的文件；当前进程环境变量优先于文件（包括空值），文件内容不会写回进程环境。
模型配置按需加载，缺失配置不会阻止健康接口启动。此任务不新增公开的模型配置或探测接口。

Compose 仅向 API 注入这些变量，前端不接收模型凭据。配置后重建或重新创建本地 API，再在容器内检查：

```powershell
docker compose up -d --build --wait api
docker compose exec -T api /app/.venv/bin/python -m eap_api.model_check
```

DeepSeek 参数依据：[DeepSeek 官方文档](https://api-docs.deepseek.com/api/create-chat-completion/)。

协议依据：[OpenAI 官方 Chat Completions 文档](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)。
离线测试使用 HTTP Mock 验证协议与错误处理，不能作为真实模型接入通过的证据。

## Deep Agents 开发入口（任务 1.2）

`POST /api/v1/agent/invoke` 接收 `{"message":"你好"}`，返回 `reply` 和 `model_calls`。
这是开发/测试用的独立调用，每次无历史，不持久化，不提供 SSE；后续 Session/Run 接口在 1.5/1.6 接入。
`EAP_ENVIRONMENT=prod` 或 `EAP_CHAT_ENABLED=true` 时不注册此入口，避免绕过控制平面。完整聊天使用 Session/Run API；独立调试入口只供未启用数据库聊天的本地测试使用。完整业务授权在 Phase 3。

配置好根 `.env` 后，通过 Compose 注入凭据并启动 API：

```powershell
docker compose up -d --build --wait api
$credential = Get-Credential -UserName 'local-user' -Message '输入本地 Chat 账号'
$loginBody = @{ username = $credential.UserName; password = $credential.GetNetworkCredential().Password } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/v1/auth/login -ContentType 'application/json' -Body $loginBody -SessionVariable chatLogin | Out-Null
$session = Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/v1/sessions -WebSession $chatLogin -ContentType 'application/json' -Body '{}'
$body = @{ message = '请用一句话介绍企业工作助手。' } | ConvertTo-Json
$run = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/v1/sessions/$($session.id)/runs" -WebSession $chatLogin -Headers @{ 'Idempotency-Key' = [guid]::NewGuid().ToString() } -ContentType 'application/json; charset=utf-8' -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
Invoke-RestMethod "http://127.0.0.1:8000/api/v1/runs/$($run.id)" -WebSession $chatLogin
```

本地直接启动时可显式加 `--env-file .env`：

```powershell
uv run --locked --project apps/api uvicorn eap_api.main:create_app --factory --env-file .env --host 127.0.0.1 --port 8001 --no-access-log
```

服务端运行限制：`EAP_AGENT_MAX_MODEL_CALLS=6`、`EAP_AGENT_MAX_GRAPH_STEPS=64`、
`EAP_AGENT_TIMEOUT_SECONDS=60`、`EAP_AGENT_MAX_OUTPUT_TOKENS=2048`。模型 HTTP 超时另外沿用模型配置。
参数由服务端控制，请求体不能覆盖系统提示词、工具、模型、步数或超时。

受控错误：503 `model_not_configured`，502 `model_unavailable` / `empty_response`，
504 `agent_timeout`，422 `agent_step_limit` / `validation_error`；保留 `X-Request-ID`。
已禁用默认子 Agent、文件工具与任意代码执行，详细实现和验证见 [Runtime 能力核查](runtime-capabilities.md)。

## 常见问题

- Node 版本不符：先激活项目工具或安装 Node 24，不能跳过 engine-strict。
- 找不到 uv：检查 `.tools/bootstrap/Scripts` 或系统 uv 路径是否在当前 PATH。
- 首次下载失败：检查网络并重新执行锁文件安装，不删除锁文件换版本。
- 提交失败：阅读钩子输出，修复对应错误后重新提交，不使用跳过钩子的方式。
- 前端构建有大包提示：当前管理主 JS 约 1.21 MB（gzip 386 KB），Chat 约 1.06 MB（gzip 319 KB）。这是体积提示，不是构建失败；后续按业务路由评估拆包，尚未声明完成专项性能优化。

## 本地 Git 流程

Phase 4.4 起使用独立 worktree 分支 feat/phase-4-knowledge，避免覆盖 Gemini 的 Chat 并行修改；实际交付与同步状态见进度。每个任务独立提交；跨 Phase 需负责人验收。未设置 origin，不虚构远程地址；远程 CI、自动部署、合并 main 和发布 Tag 不属于当前自动执行范围。

## Phase 1 完整聊天与验收

Compose 默认启用 `EAP_CHAT_ENABLED=true`，将数据库、MCP 及模型配置注入 API。
聊天执行由独立的 Run Worker 消费，PostgreSQL advisory lock 阻止第二个 Worker 接管同一数据库。API 进程只负责 HTTP、Run 创建、SSE 和控制操作，当前本地默认启动一个 Worker。不要为 API 增加多个 uvicorn workers，Worker 并发数通过 `EAP_RUN_WORKER_CONCURRENCY` 配置。
本机 uvicorn 默认不自动启用数据库聊天，可通过环境变量启用并提供可访问的数据库及 MCP 地址。
优先使用 Compose API 配合 Vite 开发：Chat 的 `/api` 已代理到 8000，Nginx 同源代理到容器 API。

完整验证（后两项会创建验收会话、消费少量模型 token；重启脚本会重启本地 API）：

```powershell
. ./scripts/activate-tools.ps1
docker compose build api chat admin
docker compose up -d --wait --wait-timeout 120
pwsh -NoProfile -File scripts/ci-check.ps1 -IncludeE2E -IncludeDocker
Get-Content -Raw scripts/verify-runs.py | docker compose exec -T api /app/.venv/bin/python -
Get-Content -Raw scripts/verify-migrations.py | docker compose exec -T api /app/.venv/bin/python -
  Get-Content -Raw scripts/verify-identity.py | docker compose exec -T api /app/.venv/bin/python -
uv run --locked --project apps/api python scripts/verify-live-chat.py
pwsh -NoProfile -File scripts/verify-restart.ps1
```

`verify-runs.py` 使用真实 PostgreSQL，验证并发幂等、单活动 Run、归属、事件顺序、取消竞争和重试隔离；模型数据为确定性模拟。
`verify-migrations.py` 创建带唯一前缀的临时数据库，验证升级/回退/再升级并清理该临时库，不更改现有业务库。
`verify-live-chat.py` 提示本地 Chat 用户密码（可通过 `EAP_TEST_USERNAME` / `EAP_TEST_PASSWORD` 注入），登录后使用真实模型和真实 MCP 查询模拟工单，再验证追问、SSE 重连与停止。
`verify-restart.ps1` 创建确定性的完成/未完成运行，重启 API 后检查恢复；若已有真实模型验收记录，也核查其消息未丢失。
浏览器业务测试现在需要本地 API 和有效模型配置；窄屏仅测基本布局，完整移动交互跳过。

当前上下文窗口取最近最多 12 轮成功对话并限制在 24000 字符；超出窗口的历史仍能在页面查看，但不自动发送给模型。
Phase 4 已接入知识文档上传、解析、索引、授权检索、引用、换版和删除，见 [Phase 4 验收记录](phase-4-acceptance.md)。Chat 登录页由 Gemini 维护。聊天附件、聊天分支和真实业务写操作仍待对应阶段，详见[接口契约](run-api.md)和[身份模型](identity-and-permissions.md)。

## Phase 2 后台与配置验收

首次使用后台执行 `pwsh -NoProfile -File scripts/init-admin.ps1`，在本机输入管理员密码；脚本保存 PBKDF2 哈希和资源加密密钥到忽略的 `.env`。随后 `docker compose up -d --force-recreate api` 使其生效。在 8080 登录后台后可导入本机模型或创建模型，再创建草稿、绑定 Skill/工具版本并发布 Agent。8081 聊天页会发现启用的已发布 Agent，无需重新部署 Runtime。

模型主机通过 `EAP_MODEL_ALLOWED_HOSTS` 配置，外部 MCP 的精确 HTTPS 端点通过 `EAP_MCP_ALLOWED_URLS` 配置，多个值用逗号分隔。修改部署白名单需要重建 API 容器。MCP Server 和单个工具分别启用，发现新工具后查看变化、确认 Schema 版本，再启用并绑定 Agent。工具执行使用 Agent 发布配置。

加密资源依赖 `EAP_RESOURCE_KEY`，已有资源时保留该密钥。模型编辑留空保留原 Key；更换地址或供应商时重新提供 Key。后台登录会话仅存内存，API 重启需重新登录。企业用户登录会话保存在 PostgreSQL，账号禁用或凭据版本变化会立即撤销已有 Chat 会话。使用 `scripts/init-user.ps1` 初始化本地预览用户，使用 `scripts/verify-permissions.py` 验证本地用户授权闭环。

控制平面验收使用隔离临时数据库，结束后清理；浏览器脚本使用一次性管理员，不更改本机管理员配置：

```powershell
docker compose build api
docker compose run --rm --no-deps -T -v "${PWD}/scripts:/checks:ro" api /app/.venv/bin/python /checks/verify-control-plane.py --live
pwsh -NoProfile -File scripts/verify-control-browser.ps1
```

浏览器脚本临时占用 18000、5173、5174；需要已配置的真实模型及正常 Mock MCP。它覆盖后台普通操作、版本发布/回退，以及从官方 Agent 选择器发起真实查询。`EAP_API_PROXY` 仅用于 Vite 开发/隔离验收；默认仍为 8000。代理保留浏览器原始 Host，服务端同源检查保持生效。

## Phase 4 Embedding 与索引

2026-11-12新增受管提问、任务清单与统一资料面板，服务启动自动登记两个内置工具，既有角色/Agent授权不自动扩大；管理员可在工具授权与Agent绑定中显式启用。没有额外服务或部署环境变量。数据库验证使用一次性数据库和离线模型响应驱动真实 Deep Agents，不调用供应商，不更改本地账号：

```powershell
docker compose build api
$interactionCheckScripts = (Resolve-Path scripts).Path
docker compose run --rm --no-deps -T -v "${interactionCheckScripts}:/checks:ro" api /app/.venv/bin/python /checks/verify-interaction-tools.py
pnpm exec playwright test tests/e2e/interaction-tools.spec.ts tests/e2e/artifact-preview.spec.ts --project=desktop
```

详细暂停/恢复合同见 [交互工具](interaction-tools.md)，预览阅读器、网页快照及组件来源见 [资料面板](workspace-panel.md)。

2026-11-11 新增办公文件生成：采用模型代码、随内置工具发布的格式Skill和一次性Docker任务容器；完整启动/授权/API/验证见 [内置办公文件](office-artifacts.md)。PowerShell初始化入口为 `pwsh -NoProfile -File scripts/init-artifacts.ps1`，会启用私有Runner和API，不自动扩大既有角色/Agent授权。Chat和后台需按通常流程重新构建；不在后台上传这三个内部Skill，也不启用通用execute。

2026-11-11 新增内置网络搜索/网页读取，按 Agent 绑定加载并复用 Run 事件。可使用 `EAP_WEB_API_KEY` 独立配置，留空时仅复用 DeepSeek 官方模型 Key。2026-11-14 起，输入框左侧的联网按钮默认关闭，通过 Run 选项控制实际工具加载。修改后重建 Chat、API 和 Worker。接口和一次性数据库/真实 Search/Fetch 验证命令见 [网络工具](web-tools.md)，按钮与重试回归运行 `pnpm exec playwright test tests/e2e/web-search-toggle.spec.ts tests/e2e/chat-experience.spec.ts --project=desktop`。

2026-11-09 工作台补充：知识库现在保存分段和检索策略，分段规则变更需重建索引；全文检索不调用外部 Embedding。可选精排使用服务端 `EAP_RERANK_BASE_URL`、`EAP_RERANK_MODEL` 和 `EAP_RERANK_API_KEY`，Compose 同时注入 API 与 mcp-knowledge，未配置时返回明确的基础排序降级原因。完整参数与 Gemini 接入说明见 [知识库工作台接口](knowledge-workbench-api.md)。隔离合同验收：

```powershell
$checkScripts = (Resolve-Path scripts).Path
docker compose run --rm --no-deps -T -v "${checkScripts}:/checks:ro" api /app/.venv/bin/python /checks/verify-knowledge-workbench.py
# 已在本机配置 Embedding 与 Rerank 后，可附加 --live 验证实际供应商。
```

2026-11-10 补充：知识库可选择高质量/经济索引、通用/父子分段，并绑定模型库中的 Embedding 和 Rerank。经济索引无需模型密钥；父子模式只索引子块并返回父块上下文。模型库绑定未设置时仍使用环境变量。绑定的 Embedding 模型需支持固定 1024 维输出；更换模型名/端点或切换索引方式后需重建。专项脚本在一次性数据库验证关键词、父子原子发布、加密模型版本、撤权、换版/删除竞争、同 ID 租户隔离和有数据迁移回退：

```powershell
$modeCheckScripts = (Resolve-Path scripts).Path
docker compose run --rm --no-deps -T -v "${modeCheckScripts}:/checks:ro" api /app/.venv/bin/python /checks/verify-knowledge-modes.py
# 附加 --live 会在一次性模型库复用本机已配置的硅基流动 Embedding Key，
# 实际调用 Qwen3-Embedding-4B 与 Qwen3-Reranker-4B，不修改部署密钥或默认模型。
```

本地 `.env` 配置 `EAP_EMBEDDING_BASE_URL`、`EAP_EMBEDDING_MODEL`、`EAP_EMBEDDING_API_KEY`，当前采用硅基流动 Qwen/Qwen3-Embedding-4B，`EAP_EMBEDDING_DIMENSIONS=1024`。凭据注入 API 和独立知识 MCP。启动服务后，在后台知识库页新建资料库、上传文档，Agent 绑定知识库和知识检索工具后发布。管理员通过角色向人员分配 Agent，成员即可在 Chat 中检索它绑定知识库内的有效文档。

分段 v4 修正：双换行等分隔符先切独立单元，超长单元才二次切分/重叠；Markdown 将标题与正文连接。旧索引需显式重建。创建向导使用真实文件预览 API，不再在浏览器计算或用示例替代 PDF/DOCX。以下脚本使用一次性数据库、不调用外部模型：

```powershell
$previewCheckScripts = (Resolve-Path scripts).Path
docker compose run --rm --no-deps -T -v "${previewCheckScripts}:/checks:ro" api /app/.venv/bin/python /checks/verify-chunk-preview.py
# --document /regression/manual.md 可附加只读挂载的本机文件；不将原文纳入版本控制。
# 当前向导功能与既有界面草稿一起保留在工作区，对应浏览器回归：
pwsh -NoProfile -File scripts/verify-control-browser.ps1 -Spec chunk-preview.spec.ts
# EAP_CHUNK_REGRESSION_DOCUMENT 指定本机电脑维修 Markdown 可复用负责人的41段样本；
# 不设置则使用合成40条样本。测试上传到一次性数据库，结束后清理。
```

配置成功后文档上传会自动入队，后台可查看进度和失败原因、重试、更新文档、重建及删除。模型或地址变化需要重建索引。`init-user.ps1` 为本地开发用户分配当前可用的已发布 Agent。正式人员通过后台角色分配 Agent。

2026-11-11 流式与知识引用回归：Chat 复用官方 Sources / shadcn Dialog，点击来源实时获取完整授权原文；正文按模型chunk输出，过程使用独立ID。以下入口分别验证受控SSE/浏览器、真实PG/MCP来源权限和真实部署模型流式。最后一条使用已配置模型，会消耗少量Token，仅打印增量统计，不修改账号或会话。

```powershell
pnpm exec playwright test tests/e2e/streaming-sources.spec.ts tests/e2e/recovery.spec.ts tests/e2e/composer-layout.spec.ts --project=desktop
$citationScripts = (Resolve-Path scripts).Path
docker compose -p eap-dev run --rm --no-deps -T -v "${citationScripts}:/checks:ro" api /app/.venv/bin/python /checks/verify-knowledge-permissions.py
docker compose -p eap-dev run --rm --no-deps -T -v "${citationScripts}:/checks:ro" api /app/.venv/bin/python /checks/verify-streaming-live.py
```

隔离验收（真实供应商调用会消耗额度，临时数据库结束后自动清理）：

```powershell
Get-Content -Raw scripts/verify-knowledge-lifecycle.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python -
Get-Content -Raw scripts/verify-knowledge-permissions.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python -
New-Item -ItemType Directory -Path .local/phase-4-results -Force | Out-Null
$fixtureDir = (Resolve-Path tests/fixtures/knowledge).Path
$resultDir = (Resolve-Path .local/phase-4-results).Path
Get-Content -Raw scripts/verify-knowledge-live.py | docker compose run --rm --no-deps -T -v "${fixtureDir}:/fixtures:ro" -v "${resultDir}:/results" api /app/.venv/bin/python -
pwsh -NoProfile -File scripts/verify-control-browser.ps1
```

DeepSeek 暂不可用时，真实链路脚本可显式追加 `--siliconflow-chat`，浏览器脚本可加 `-SiliconFlowChat`，仅在一次性测试库中使用 Qwen/Qwen3-30B-A3B-Instruct-2507，不修改 `.env` 或项目默认模型。报告位于忽略的 `.local/phase-4-results/knowledge-live.json`。模拟企业样本的成功不能替代真实企业业务验收；详见阶段验收中的质量范围。

## Docling 与 LightRAG 文档工作流

2026-11-17，Admin 在原有三步向导与分段页面中接入自动解析、Markdown 编辑、实时预览与发布。Docling 负责解析文件，API 使用原有分隔符、长度、重叠和清洗规则切片。右侧提供分段预览、解析文档与原文件页签。专用 `structured-knowledge.spec.ts` 中的旧工作台浏览器步骤仍需随新界面调整，以下历史完整验收命令应在完成调整后再执行。

2026-11-17 新增 `apps/rag` 与 Compose 的 `rag` 服务。API、知识 MCP 通过私有网络访问该服务，服务使用独立的 `EAP_KNOWLEDGE_RAG_TOKEN`。运行初始化脚本会为新旧 `.env` 补齐随机 Token，然后重新创建相关容器。

```powershell
pwsh -NoProfile -File scripts/init-env.ps1
docker compose build api rag admin chat
docker compose up -d
```

API 启动应用数据库迁移，当前最新为 `0033_draft_chunk_size`。rag、API 使用相同 UID 10001 访问 knowledge-data，rag-data 保存 LightRAG release，rag-models 保存 CPU 解析模型缓存。首次 PDF 解析需要下载 Docling/OCR 模型，离线部署需预置缓存。卷需要随业务数据备份，RAG 镜像可重新构建。

RAG 服务设置 2 CPU 和 4 GiB 内存上限，单文档 CPU 子进程解析后退出，图片描述、文字分析和 Embedding 使用后台配置的远程模型。首次交付采用单 API 知识任务循环、单 RAG 服务及本地 JSON/NanoVectorDB/NetworkX 存储。并发处理和高可用部署需另行验证。

后台知识库点击“添加文件”或“导入文档创建”，上传后自动解析并进入原有第二步。在“解析文档”中编辑 Markdown 并实时预览，通过空行和自定义分隔符调整边界，点击“保存并重新分段”或左侧“预览块”应用当前配置。确认“分段预览”后点击“发布入库”，检索测试查询已发布资料，Agent 通过整库绑定使用相同证据。

2026-11-17，表格功能完成负责人验证，提交为 `cb1eee4`。第二步的配置与预览分栏可以拖动调整宽度。旧发布快照中的标题空块在重新分段并发布后更新，来源 ID 映射修复可以直接读取既有 LightRAG 索引。

图片首版在上传前和左侧解析配置中提供图片描述模型，需由管理员选择支持图片输入的模型。自动解析完成后打开“图片”页签查看原图、放大并修订描述。保存并重新分段后在原有预览区核对结果，再发布入库。知识库设置可以修改后续使用的模型，现有文档通过“编辑文档”进入向导，选择“重新解析原文件”按新模型处理。该操作会覆盖当前 Markdown 与分段，页面提供确认提示。未配置视觉模型或单张图片描述失败时保留原图与图注，可手动编辑描述。

`pnpm check` 同时检查 API 与 RAG 的 Ruff、Pyright 和 pytest。真实模型浏览器验收使用一次性数据库，并复用本机模型目录中的加密凭据。先启动以下隔离服务，待 18000 端口就绪再运行测试。

```powershell
$structuredScripts = (Resolve-Path scripts).Path
$structuredResults = Join-Path (Get-Location) '.local/structured-verification'
New-Item -ItemType Directory -Path $structuredResults -Force | Out-Null
docker compose run --rm -d --no-deps --name eap-structured-verification `
  -p '127.0.0.1:18000:8000' -v "${structuredScripts}:/checks:ro" `
  -v "${structuredResults}:/eap-e2e" api `
  /app/.venv/bin/python /checks/structured-knowledge-server.py
$env:EAP_API_PROXY = 'http://127.0.0.1:18000'
$env:EAP_CONTROL_CREDENTIALS = Join-Path $structuredResults 'credentials.json'
$env:EAP_STRUCTURED_CREDENTIALS = $env:EAP_CONTROL_CREDENTIALS
$env:EAP_RAG_MANUAL = 'C:\Dylan\AI\RAG\framework-evaluation-2026-11-16\round-2\samples\AC37-maintenance-manual.pdf'
pnpm exec playwright test --config playwright.control.config.ts tests/control-plane/structured-knowledge.spec.ts
docker stop --timeout 20 eap-structured-verification
```

该专项会调用真实模型并重启本地 rag 服务，应在独立验收环境运行。模型名称和 15 页合成手册属于固定评测夹具，普通应用配置通过后台选取。隔离 API 停止后删除临时数据库与凭据，保留其知识库 ID 清单，用于核对并清理共享卷内的验收目录。

当前三步向导回归使用相同的隔离服务与 `EAP_STRUCTURED_CREDENTIALS`，运行 `pnpm exec playwright test --config playwright.control.config.ts tests/control-plane/knowledge.spec.ts -g '全屏三步向导'`，覆盖 Markdown 编辑、保存重分段、发布、召回详情和再次导入。普通 `verify-control-browser.ps1` 环境使用独立知识目录，缺少共享 RAG 目录，因此该专项按凭据条件跳过，避免将其视为真实解析验收。

图片专项使用同一隔离服务、`EAP_STRUCTURED_CREDENTIALS` 和 `EAP_RAG_MANUAL`，运行 `pnpm exec playwright test --config playwright.control.config.ts tests/control-plane/knowledge-images.spec.ts`。覆盖真实视觉描述、图片预览与放大、描述编辑与 Markdown 同步、分段关联、发布召回、匿名资产访问拒绝，以及未配置视觉模型重新解析后仍读取原发布图片。模型名称和手册路径仅在专项评测夹具中固定。
