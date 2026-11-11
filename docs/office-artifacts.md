# 内置办公文件生成与 Docker 任务沙箱

2026-11-11，Phase 4/5 后续补充，IMP-046。负责人确认采用「模型代码 + 内置格式 Skill + Sandbox」。这是受管理的会话文件能力，不是开放通用终端或执行上传 Skill 脚本。

## 使用与授权

后台「工具」新增三个由代码注册的工具：

| 工具                          | 显示名称               | 输出            |
| ----------------------------- | ---------------------- | --------------- |
| `builtin:create_document`     | 生成 Word 文档         | DOCX + PDF 预览 |
| `builtin:create_spreadsheet`  | 生成 Excel 表格        | XLSX + PDF 预览 |
| `builtin:create_presentation` | 生成 PowerPoint 幻灯片 | PPTX + PDF 预览 |

它们的 `effect="artifact_create"`，属于会话资源创建，`read_only=false`；不借用业务系统写操作的用户确认，也不因此允许 MES/MCP 写操作。后台直接复用现有工具启停、角色授权和 Agent 版本绑定。既有角色和已发布 Agent 不会被自动扩大权限。

使用时在角色中授权相应工具，自定义 Agent 绑定工具并发布；用户还需 `chat.use`、Agent 使用权限及相应资源授权。默认 Agent 通过现有授权目录选择可用内置工具。示例：

- 「生成一份中文 Word 周报，计划500件、完成320件，标注示例数据。」
- 「生成 Excel：一月10、二月20、三月30，合计使用真实 SUM 公式。」
- 「生成两页16:9生产周报PPT，包含原生可编辑柱状图，标注示例数据。」
- 「修改刚才的 Word，增加风险章节。」——传入同一会话已授权文件的 `source_artifact_id`，创建 v2，旧版文件保持不变。

Anthropic 的三个 `SKILL.md` 是工具的内部格式参考，固定在代码和镜像中；**不登记到 `control_skills`，不出现在后台 Skill 管理或 Agent 的 Skill 绑定中**。上游 commit 为 `2c5958ecac7cee2b583967a2c4981d0f4a75c579`，原文、Apache-2.0许可证和哈希清单位于 `apps/api/src/eap_api/resources/office_skills`。没有安装上游可执行脚本；本平台环境约束优先于参考文档里的安装、网络和脚本说明。

## 本地启动

在仓库根目录的 PowerShell 执行：

```powershell
. ./scripts/activate-tools.ps1
pwsh -NoProfile -File scripts/init-artifacts.ps1
docker compose build chat admin
docker compose up -d --no-deps chat admin
pwsh -NoProfile -File scripts/verify-compose.ps1
```

初始化脚本在忽略的 `.env` 生成专用 Runner Token、启用文件任务、构建任务镜像/Runner/API，并重建本地 API 和 Runner。不会打印凭据，也不会修改用户授权。首次镜像构建需下载 LibreOffice、中文字体及锁定依赖，耗时长于普通 API 构建。

Chat 为 `http://127.0.0.1:8081`，后台为 `http://127.0.0.1:8080`。开启后是八个常驻服务：原七服务加私有 Runner。`office-sandbox` 是构建目标，不是常驻 Compose 服务；Runner 为每次执行尝试创建和销毁一个任务容器。

| 服务端配置                     | 默认值/用途                                                   |
| ------------------------------ | ------------------------------------------------------------- |
| `EAP_ARTIFACT_ENABLED`         | `false`；初始化脚本设为 `true`                                |
| `EAP_ARTIFACT_RUNNER_TOKEN`    | 专用随机 Token，仅 API 和受信任 Runner 持有                   |
| `EAP_ARTIFACT_TIMEOUT_SECONDS` | 600 秒，任务总预算                                            |
| `EAP_ARTIFACT_RETENTION_DAYS`  | 7 天，本地试用默认值，可配置1–365天                           |
| `EAP_ARTIFACT_CODE_THINKING`   | `false`；独立代码生成调用，不修改 Chat Agent 的 thinking 设置 |
| `EAP_ARTIFACT_STORAGE_DIR`     | Compose 为 `/var/lib/eap/artifacts`，独立持久卷               |

API/Runner 单实例工作，不支持多 Runner 共同调度。Runner 启动时解析任务镜像的固定 digest，更新任务镜像后需重建 Runner；不要在任务运行期间手工替换镜像或切换多个服务实例。

## 执行边界与生命周期

```mermaid
flowchart LR
  Chat[Chat / Deep Agents] --> Tool[内置文件工具与授权]
  Tool --> Job[持久任务 / Artifact Service]
  Job --> Model[已授权模型生成和修正代码]
  Job --> Runner[私有受信任 Runner]
  Runner --> Task[一次性无网络任务容器]
  Task --> Validate[重算 / Office转PDF / 平台二次校验]
  Validate --> Store[不可变产物与授权下载]
  Store --> Card[官方 Artifact card / File]
```

公共工具输入只有 `title`、`instructions` 和可选 `source_artifact_id`，顶层为 object Schema；身份、模型、代码、镜像、执行命令、目录和 Docker 参数不能由模型指定。代码生成子任务沿用父 Run 固定的模型版本/价格快照，使用独立模型调用记录和 Token/积分结算，关联 `artifact_job_id`。父聊天完成不会释放仍在工作的文件调用预留；取消时保存已收到的部分用量并明确标为估算。

`ExecutionProvider` 隔离执行实现，当前 `DockerProvider` 只调用固定执行/取消接口。仅 Runner 挂载 Docker socket；API 和任务容器没有 socket。Runner 不发布宿主端口，仅在内部 `artifact-control` 网络接受专用 Bearer Token。Runner 具有容器管理权限，属于受信任基础设施，应限制其部署和维护权限。

任务容器使用固定镜像和固定编排程序：Python3.12/Node24，预装 `python-docx`、`openpyxl`、`python-pptx`、`docx`、PptxGenJS、LibreOffice、Poppler 和 Noto CJK。Python/Node依赖有锁文件，Python包含完整包哈希；生成时不安装依赖。

- 非 root UID10001、只读根目录、`cap_drop=ALL`、`no-new-privileges`、无网络、无宿主挂载。
- 1CPU、768MB内存、64进程，工作盘100MB、临时盘128MB；代码90秒，转换/传输另有时限，容器本身600秒寿命。
- 仅输入本次授权源文件副本，不挂载整个产物卷、知识库或凭据。外部资料不会被任意代码重新联网获取。
- 每次修正使用新容器；收集前停止残留任务进程，只收集固定的 Office/PDF/PNG 普通文件，拒绝符号链接、未知产物和超大输出。
- API再次检查OOXML格式、ZIP展开量、宏/ActiveX/OLE/外部数据、活动字段/公式、公式缓存和错误、预览页数及大小。PPT增加未旋转顶层文本框的明显碰撞检查；它不能替代完整的视觉检查或检测所有分组/字体溢出。

状态为 `queued → generating → executing → validating → succeeded`，修正会回到 generating，最多3次模型代码调用；失败、取消和重启中断有明确终态。工具完成仅表示排队受理，不提前宣称文件成功。模型空输出/耗尽代码输出预算会明确失败，不重复支付三次同类空请求。

取消先进入 `cancelling`，终止模型流并要求 Runner 销毁整个任务容器；未确认销毁时保存 `cleanup_pending`，后续清理继续重试，不能把任务重新转回生成。存在待清理任务时暂停领取新任务。服务重启将活动任务标为 interrupted，不自动重复模型计费或执行；未结算调用留下明确的估算用量，Runner清理自身命名空间的遗留容器。

任务默认每用户最多3个未结束任务、每日20次，全局最多20个未结束任务；个人持久文件总量200MB，单个Office原文件10MB、PDF12MB、缩略图4MB、预览1–50页。模型预算仍受现有用户/Agent/租户硬限额和积分约束。执行资源/存储不另行扣积分，当前没有拍定沙箱计费价格。

## API、事件与历史回放

三个工具均立即返回 `{"job_id":"UUID","status":"queued"}`。`tool.completed.data.artifact_job` 只保留这两个字段；不会接受模型编造的下载URL。现有 `tool.*` category/display_name/duration_ms 合同继续使用，耗时是入队工具本身的耗时，不冒充完整文件生成耗时。父Run结束后任务独立继续。

| 接口                                      | 语义                                                               |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `GET /api/v1/artifacts/jobs/{id}`         | 当前状态、attempt、受控错误码、完成后的artifact                    |
| `GET /api/v1/artifacts/jobs/{id}/events`  | SSE `job.updated`，等待期间重新鉴权；失效返回 `access.revoked`     |
| `POST /api/v1/artifacts/jobs/{id}/cancel` | 当前用户取消，检查同源；重复请求幂等                               |
| `GET /api/v1/artifacts/{id}`              | 文件名、MIME、大小、sha256、版本、到期时间、校验摘要与同源下载地址 |
| `GET /api/v1/artifacts/{id}/download`     | 授权原文件下载                                                     |
| `GET /api/v1/artifacts/{id}/preview`      | 静态PDF预览                                                        |
| `GET /api/v1/artifacts/{id}/thumbnail`    | 首页PNG                                                            |

每个接口重验当前登录、tenant/user所有者、Chat/Agent访问和文件工具授权；他人文件返回404，退出后401。文件响应有 `no-store`、`nosniff`、CSP sandbox，不返回代码、凭据、宿主路径或沙箱路径。历史卡片与消息本身不能作为永久下载凭证。

Chat通过官方 `makeAssistantToolUI` 注册三种工具，复用官方 Artifact card/File；仅做中文文案、真实任务阶段、授权API、取消与轮询适配。轮询1.5秒，网络错误有限重试，卸载取消请求；文件成功保存后才出现下载和PDF入口。过程区保留轻量工具节点，卡片在正文展示一次，刷新从 `transcript-events` 的 job ID 重新取状态。

归档/删除仍有活动文件任务或待清理容器的会话返回 `session_busy`。删除会话级联删除元数据，孤儿字节在后续清理周期回收；到期文件不再可下载。审计独立追加保存，删除会话不清除已发生的审计。默认7天是可改的试用设置，不代表企业最终保留政策已冻结。

## 验证命令与实际边界

```powershell
# 确定性模型 + 真实PG/HTTP/Deep Agents/Docker；一次性数据库
Get-Content -Raw scripts/verify-artifacts.py | docker compose exec -T api /app/.venv/bin/python -
# 真正调用当前模型（主聊天工具调用和代码生成），消耗Token
Get-Content -Raw scripts/verify-artifacts.py | docker compose exec -T api /app/.venv/bin/python - --live
# 只重测一种真实格式
Get-Content -Raw scripts/verify-artifacts.py | docker compose exec -T api /app/.venv/bin/python - --live --format pptx
Get-Content -Raw scripts/verify-migrations.py | docker compose exec -T api /app/.venv/bin/python -
pnpm exec playwright test tests/e2e/artifacts.spec.ts tests/e2e/streaming-sources.spec.ts tests/e2e/composer-layout.spec.ts --project=desktop
pnpm check
```

离线测试验证Schema、效果分类、元数据回放、权限、危险Office输出、公式、不可变存储和撤权中断。隔离集成覆盖真实任务约束、三格式/预览、重复提交、v2修改、取消、Runner清理失败重试、取消模型流时的估算用量、重启、越权/撤权/退出。浏览器测试使用受控事件，覆盖官方卡片、下载、取消、刷新、撤权及固定输入框，不以Mock代替真实模型验收。

真实模型初测发现并修复：代码调用thinking耗尽预算却无代码，默认关闭代码子任务thinking；PPT预览出现数值重叠，补充基础文本框碰撞校验并进入修正流程。另一次PPT请求在主Agent默认2048Token限制内未提交文件任务，专项验收Agent显式使用4096Token/120秒；平台没有静默放宽既有Agent配置，复杂请求可在后台配置适合的Agent预算。

真实DeepSeek最终样例（单样例记录，不是P95；Token仅代码子任务，主聊天另行计量）：

| 格式 | 端到端耗时 | 代码调用/尝试 | 代码Token | 核对                                        |
| ---- | ---------- | ------------- | --------- | ------------------------------------------- |
| DOCX | 24.85秒    | 1/1           | 5630      | 1页、中文内容、Office/PDF/PNG授权获取       |
| XLSX | 20.57秒    | 1/1           | 4393      | 真实SUM公式，缓存值60，1页预览              |
| PPTX | 23.67秒    | 1/1           | 9133      | 2页、原生图表与文本、Office/PDF/PNG授权获取 |

确定性集成另行注入文本框重叠，验证第2次代码调用能够修复并发布，未把Mock程序当作真实模型生成。负责人随后明确本轮优先功能闭环，文件内容与版式质量不继续精修。完整检查结果见 [进度](progress.md) 和 [IMP-046](improvements.md#imp-046-内置办公文件工具与隔离代码生成)。样例为授权合成数据；没有执行真实企业模板、Microsoft Office/WPS/Google Slides全矩阵、P95延迟或并发压测，也没有交付Office在线编辑器、外部共享盘/邮件导出、任意依赖安装、文件上传工作流或通用终端。

Docker任务容器共享宿主内核，当前是单企业本地受控验证，不等同于microVM强隔离。需要更强边界时替换ExecutionProvider和执行基础设施，平台的权限、产物版本、计量和官方卡片不需要绑定某家沙箱SDK。
