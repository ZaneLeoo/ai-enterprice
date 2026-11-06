# 企业 Agent 平台 EAP

企业内部 Agent 平台。Phase 0 工程基础已完成，Phase 1 已接入 DeepSeek 与受限 Deep Agents Runtime，可通过开发 API 获得真实回复。聊天前端、会话持久化、业务工具和知识库尚未接入。最新状态见 [开发进度](docs/progress.md)。

## 快速查看

在 Windows PowerShell 7 中进入仓库，确保 Docker Desktop 已运行并使用 Linux 容器：

```powershell
pwsh -NoProfile -File scripts/init-env.ps1
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 120
pwsh -NoProfile -File scripts/verify-compose.ps1
```

首次构建需要访问 Docker、npm 和 Python 包镜像源。只查看容器内页面不需要在宿主机安装 Node/Python。

| 入口           | 本地地址                            |
| -------------- | ----------------------------------- |
| 管理后台       | http://127.0.0.1:8080               |
| 工作助手占位页 | http://127.0.0.1:8081               |
| API 健康接口   | http://127.0.0.1:8000/api/v1/health |
| 开发 API 文档  | http://127.0.0.1:8000/docs          |

端口仅绑定 loopback，PostgreSQL 和 Redis 不向宿主机发布端口。停止服务使用 `docker compose stop`，再次启动使用 `docker compose up -d`；命名卷保留数据。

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
- [开发指南](docs/development.md)：安装、启动、检查与常见问题。
- [架构说明](docs/architecture.md)：目录职责、API 与安全边界。
- [Phase 0 验收记录](docs/phase-0-acceptance.md)：测试证据、提交清单与已知限制。
- [需求快照](docs/requirements/README.md)：原 PRD、已确认补充与后续扩展。
- [提交检查](docs/git-review-checklist.md)：任务级独立中文提交与审阅流程。

模型接入配置与检查方法见 [开发指南：模型连通性检查](docs/development.md#模型连通性检查phase-1-任务-11)。

V1 优先桌面浏览器，完整移动端适配后置到 V2/V3。远程 CI 和自动部署暂不建设。Phase 1 完成后须经负责人验收，再进入 Phase 2。
