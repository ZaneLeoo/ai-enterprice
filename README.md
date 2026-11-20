# 企业 Agent 平台 EAP

企业内部 Agent 平台。已实现桌面聊天、Deep Agents、流式运行与恢复、后台资源版本管理、本地组织身份、知识检索和 Generative UI 工程。登录用户可以使用本租户内已启用且已发布的 Agent，Agent 的模型、工具、Skill 和知识库由发布版本固定。最新状态见 [开发进度](docs/progress.md)。

## 快速查看

在 Windows PowerShell 7 中进入仓库，确保 Docker Desktop 已运行并使用 Linux 容器：

```powershell
pwsh -NoProfile -File scripts/init-env.ps1
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 120
pwsh -NoProfile -File scripts/verify-compose.ps1
```

首次构建需要访问 Docker、npm 和 Python 包镜像源。只查看容器内页面不需要在宿主机安装 Node/Python。

| 入口          | 本地地址                            |
| ------------- | ----------------------------------- |
| 管理后台      | http://127.0.0.1:8080               |
| 工作助手      | http://127.0.0.1:8081               |
| API 健康接口  | http://127.0.0.1:8000/api/v1/health |
| 开发 API 文档 | http://127.0.0.1:8000/docs          |

端口仅绑定 loopback，PostgreSQL 和 Redis 不向宿主机发布端口。停止服务使用 `docker compose stop`，再次启动使用 `docker compose up -d`；命名卷保留数据。

首次使用先在本地 `.env` 配置模型，详见开发指南。打开工作助手后可以查询 `WO-20261106-001`，再追问“还剩多少件”；
也可以要求计算 `(125+75)*3/2`。工单来自独立 Mock MES 服务，模型是真实调用。首次使用执行 `scripts/init-admin.ps1` 和 `scripts/init-user.ps1` 初始化本地账号；Chat 需登录后访问授权资源。仅用于本地/测试。

## 开发与检查

本机已有项目独立工具时，先激活当前终端的工具路径：

```powershell
. ./scripts/activate-tools.ps1
node --version
pnpm --version
uv --version
pnpm install --frozen-lockfile
uv sync --project apps/api --locked
pnpm exec playwright install chromium
pwsh -NoProfile -File scripts/ci-check.ps1 -IncludeE2E -IncludeDocker
```

新的开发环境请先按 [开发指南](docs/development.md) 安装固定版本工具。普通提交前 `pnpm check` 包含静态检查、格式、类型和单元测试；完整阶段验收另含构建、浏览器和 Docker 检查。浏览器测试需要 5173/5174 端口空闲。

## 项目资料

- [开发进度](docs/progress.md)：持续更新的阶段、任务状态、验证结果和阻塞项。
- [改进记录](docs/improvements.md)：开发与验收中额外发现的问题、发现阶段、补充实现和验证结果。
- [开发指南](docs/development.md)：安装、启动、检查与常见问题。
- [架构说明](docs/architecture.md)：目录职责、API 与安全边界。
- [桌面端与本地工作区方案](docs/desktop-workspace-design.md)涵盖 Windows 打包、共用 EAP Chat、后台 Agent 和模型配置、工作区文件工具与三档权限。
- [架构与代码规范审查](docs/architecture-review-2026-11-12.md)：2026-11-12 的模块边界、生产运行、模型目录和缺失能力审查。
- [Phase 0 验收记录](docs/phase-0-acceptance.md)：测试证据、提交清单与已知限制。
- [Phase 1 验收记录](docs/phase-1-acceptance.md)：真实链路、重启恢复、检查命令与演示步骤。
- [Phase 2 验收记录](docs/phase-2-acceptance.md)：后台配置、版本绑定、官方选择器和真实运行验收。
- [Phase 3 历史验收记录](docs/phase-3-acceptance.md)：已退役治理能力的历史证据和当前替代说明。
- [Phase 3 治理退役说明](docs/phase-3-governance-design.md)：权限分配、用量积分、限额限流和独立审计的退役范围。
- [Phase 4 验收记录](docs/phase-4-acceptance.md)：知识库工程交付、真实外部服务验证及待补充的企业评测。
- [Run 接口契约](docs/run-api.md)：会话、幂等、SSE、取消和重试。
- [聊天组件来源](docs/assistant-ui.md)：官方 Chat Starter、默认主题和 EAP 接入边界。
- [官方 Generative UI / present](docs/generative-ui-present.md)：模型图表词表、工具与组件授权、完整结果和前端接入契约。
- [内置办公文件](docs/office-artifacts.md)：模型代码、内置格式Skill、Docker任务沙箱、授权下载、官方文件卡片及验收命令。
- [办公文件生成调研](docs/artifact-generation-design.md)：路线B的选择依据、沙箱取舍和后续候选。
- [控制平面接口](docs/control-plane-api.md)：后台登录、资源配置、发布、版本绑定和 MCP 变化确认。
- [需求快照](docs/requirements/README.md)：原 PRD、已确认补充与后续扩展。
- [提交检查](docs/git-review-checklist.md)：任务级独立中文提交与审阅流程。

模型接入配置与检查方法见 [开发指南：模型连通性检查](docs/development.md#模型连通性检查phase-1-任务-11)。

V1 优先桌面浏览器，完整移动端适配后置到 V2/V3。远程 CI 和自动部署暂不建设。Phase 4 真实企业文档及标准问题集仍待提供；Phase 6 部署收尾尚未开始。
