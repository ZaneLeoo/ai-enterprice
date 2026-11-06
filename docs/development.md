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

```powershell
pnpm check
pwsh -NoProfile -File scripts/ci-check.ps1
pwsh -NoProfile -File scripts/ci-check.ps1 -IncludeE2E -IncludeDocker
```

- `pnpm check`：ESLint、Prettier、TypeScript（包含测试配置）、Vitest、Ruff、Pyright、pytest。
- 默认 `ci-check.ps1`：上述检查加前端生产构建。
- `-IncludeE2E`：Playwright 启动自己的开发服务器，检查渲染、路由、键盘和基本窄屏溢出。运行前停止手工启动的 5173/5174 进程；测试结束自行关闭服务器。
- `-IncludeDocker`：要求已有 healthy 的五服务容器，检查命名、绑定地址、持久卷、HTTP、API 到数据库连接和 Redis。
- `ci-check.sh`：具备 pnpm/uv 的 Bash 环境可用的薄入口；Windows 主入口为 PowerShell。

脚本名中的 CI 指统一自动检查入口，不代表已经配置远程流水线。完整移动端业务适配不是 V1 交付要求。

## 配置及迁移

`init-env.ps1` 只在 `.env` 不存在时创建文件并生成随机数据库密码。现有文件不被覆盖。`.env.example` 可提交，真实 `.env` 被 Git 和 Docker 构建上下文排除。

Compose 从根 `.env` 读取配置并向 API 注入 `EAP_DATABASE_URL`。本地直接启动 API 时不自动读取根 `.env`；需要连接真实数据库时，显式配置当前终端的环境变量，不在日志或命令示例中粘贴真实凭据。

```powershell
docker compose config --quiet
docker compose exec -T api /app/.venv/bin/alembic upgrade head
```

Phase 0 没有业务迁移。运行 Alembic 可能建立其自身的版本记录表，这不是业务表。后续每个有数据库变更的任务提供 upgrade/downgrade 和验证记录。

避免在共享日志中打印完整 `docker compose config` 或完整容器环境，它们包含解析后的密码。`verify-compose.ps1` 在内存读取配置，只输出非敏感验证结果。

数据库密码在已有卷创建后更改 `.env` 不会自动变更数据库内部密码；应通过受控数据库密码变更流程同步，不能靠删除数据卷解决。

## 常见问题

- Node 版本不符：先激活项目工具或安装 Node 24，不能跳过 engine-strict。
- 找不到 uv：检查 `.tools/bootstrap/Scripts` 或系统 uv 路径是否在当前 PATH。
- 首次下载失败：检查网络并重新执行锁文件安装，不删除锁文件换版本。
- 提交失败：阅读钩子输出，修复对应错误后重新提交，不使用跳过钩子的方式。
- 管理后台构建有大包提示：当前包含 Ant Design，单个 JS 产物约 505 KB（gzip 约 167 KB）。这是体积提示，不是构建失败；后续按业务路由评估拆包。

## 本地 Git 流程

当前分支为 feat/phase-0-foundation，main 仅含空白基线。每个任务独立提交；任务间可连续推进，跨 Phase 需负责人验收。未设置 origin，不虚构远程地址；远程 CI、自动部署、合并和发布 Tag 不属于当前自动执行范围。
