# Phase 0 工程基础验收记录

日期：2026-11-06（Asia/Shanghai）

阶段范围为 0.1–0.10 工程骨架。本文记录本地技术验证；阶段业务验收和合并仍由负责人确认。

## 已交付

- 单 Git Monorepo，main 空白基线和 feat/phase-0-foundation 开发分支。
- 固定 Node 24、pnpm、Python 3.12、uv 基线和锁文件；宿主全局 Node 未替换。
- React/Vite/TypeScript 管理后台及聊天占位页，Ant Design 管理基础路由。
- FastAPI 健康接口、Pydantic/OpenAPI、结构化请求日志和脱敏错误响应。
- Alembic 迁移骨架，无业务数据库表。
- ESLint/Prettier/TypeScript、Ruff/Pyright/pytest、Vitest、Playwright 和本地 PowerShell 检查入口。
- Commitlint/Lefthook 中文提交及分支、暂存区、质量门禁。
- admin/chat/api/postgres/redis 五服务 Compose、持久化卷、健康检查、固定镜像摘要。
- README、AGENTS、开发/架构说明、需求快照及任务提交记录。

## 验证记录

| 检查             | 命令或方式                                                                    | 已观察结果                                       |
| ---------------- | ----------------------------------------------------------------------------- | ------------------------------------------------ |
| 可重复依赖安装   | pnpm install --frozen-lockfile；uv sync --project apps/api --locked           | 成功                                             |
| 前端规范和类型   | pnpm lint；pnpm format:check；pnpm typecheck                                  | 通过                                             |
| 前端单元测试     | pnpm test                                                                     | 2 个文件、3 项测试通过                           |
| 后端规范和类型   | uv run ruff check .；uv run ruff format --check .；uv run pyright（apps/api） | 通过，类型检查 0 错误、0 警告                    |
| 后端测试         | uv run pytest（apps/api）                                                     | 5 项通过                                         |
| 前端生产构建     | pnpm build                                                                    | 两个应用均成功；管理应用存在体积提示             |
| 浏览器           | pnpm test:e2e                                                                 | 6 项通过，含桌面和 375px 窄屏、未知路径键盘返回  |
| 提交格式         | 合法中文与非法纯英文样例                                                      | 中文通过，纯英文被拒绝；真实提交执行完整钩子     |
| Compose 配置     | docker compose config --quiet                                                 | 通过，未打印含密码的解析配置                     |
| Docker 构建启动  | docker compose up -d --build --wait --wait-timeout 120                        | 五服务 healthy                                   |
| 部署验证         | pwsh -NoProfile -File scripts/verify-compose.ps1                              | 命名、loopback、卷、HTTP、数据库连接、Redis 通过 |
| 迁移入口         | docker compose exec -T api /app/.venv/bin/alembic upgrade head                | 空业务迁移成功                                   |
| 本地敏感配置排除 | git check-ignore .env .tools/env.ps1                                          | 两者均被忽略                                     |

浏览器测试保存截图到忽略的 test-results 目录，代表性桌面和窄屏截图已人工查看。该项仅验证基础渲染，不代表完成移动端业务适配。

完整复现入口：

```powershell
pwsh -NoProfile -File scripts/ci-check.ps1 -IncludeE2E -IncludeDocker
```

执行前启动 Docker Compose 并释放 5173/5174 端口。日志和截图为本地产物，不包含在提交中。

## 提交记录

| 任务       | Commit             | 内容                                           |
| ---------- | ------------------ | ---------------------------------------------- |
| 主分支基线 | d08a504            | 空白主分支，不包含实现                         |
| 0.1        | 39a9ed5            | 本地仓库、忽略规则、最小 AGENTS                |
| 0.2        | 3ad33f1            | Monorepo 与版本声明                            |
| 0.3        | c4390af            | 管理后台骨架                                   |
| 0.4        | 5c8c77e            | 聊天前端骨架                                   |
| 0.5        | 1545b9d            | FastAPI、健康接口与迁移骨架                    |
| 0.6        | 28a845a            | 规范、类型与兼容依赖                           |
| 0.7        | 9bc8773            | 中文提交与 Git 质量门禁                        |
| 0.8        | c85ccbb            | 五服务 Docker 环境                             |
| 0.9        | a29136a            | 本地检查入口及浏览器测试                       |
| 0.10       | 包含本文的文档提交 | 用下方命令查询实际 Hash，避免文件内自引用 Hash |

```powershell
git log -1 --format="%h %s" -- docs/phase-0-acceptance.md
git log --oneline --reverse main..HEAD
git status --short
```

## 演示步骤

1. 打开 http://127.0.0.1:8080，查看管理后台占位页。
2. 打开 http://127.0.0.1:8080/missing，按 Tab、Enter 返回首页。
3. 打开 http://127.0.0.1:8081，查看工作助手占位页。
4. 请求 http://127.0.0.1:8000/api/v1/health，验证规范健康响应。
5. 查看 docker compose ps，确认五个服务健康。
6. 运行完整复现入口，检查测试与静态检查结果。

## 限制与阶段边界

- 当前页面是占位页，无真实聊天、Agent、MCP、知识库、登录和权限业务；不能作为可公开部署的平台使用。
- 健康接口只代表 API 进程存活，数据库连接另行验证。
- 管理应用 JS 约 505 KB，gzip 约 167 KB；Vite 默认体积提示仍存在，后续随业务路由评估拆包。
- 远程仓库未配置，远程 CI 与自动部署按已确认需求后置，不作为本地阶段阻塞。
- V1 以桌面浏览器为主；完整移动端适配后置到 V2/V3，基础窄屏测试保留。
- 未合并 main、未打 Tag、未推送远程、未进入 Phase 1。
- 首次开发和容器构建需要网络；后续模型测试配置和真实业务接口尚未提供，本阶段不需要。
