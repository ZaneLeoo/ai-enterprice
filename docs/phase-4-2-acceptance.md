# Phase 4.2 文档上传和内容解析

更新于 2026-11-07。实现、容器和真实数据库技术验收已完成。

## 接口

全部接口位于管理员保护范围，需要 `eap_admin_session`，写请求遵守同源检查。

| 方法 | 路径                                                            | 行为                                   |
| ---- | --------------------------------------------------------------- | -------------------------------------- |
| POST | `/api/v1/admin/knowledge-bases/{kb_id}/documents`               | multipart 上传并同步解析，成功返回 201 |
| GET  | `/api/v1/admin/knowledge-bases/{kb_id}/documents`               | 查询文档及当前版本的解析状态           |
| GET  | `/api/v1/admin/knowledge-bases/{kb_id}/documents/{document_id}` | 查询文档详情及安全错误信息             |

上传字段为 `file`、去除首尾空白后 1–100 字的 `title` 和可选 `access_level`。访问级别支持 `restricted` 与 `tenant`，默认 `restricted`。文件名限制为 1–255 字符，存储路径由服务端生成。

支持文本型 PDF、DOCX、UTF-8 TXT 和 Markdown，单文件上限 20 MiB。浏览器未声明类型或使用 `application/octet-stream` 时，按允许的扩展名确认格式，明确声明的其他媒体类型须与扩展名匹配。解析器还会检查实际内容。

管理后台 Nginx 请求体上限设为 21 MiB，为 20 MiB 文件保留 multipart 字段开销，文件实际大小由 API 校验。

## 状态与存储

成功时文档和版本同时进入 `ready`，当前含义为文本提取完成。响应包含 SHA-256、字节数、版本号、存储键、提取字符数及 PDF 页数。切片、向量索引和可检索状态由 4.3 继续实现。

校验通过后建立 `processing` 记录并保存原文件，然后进行解析。解析失败或存储不可用时，文档与版本同时进入 `failed`，通过 `last_error` 查看安全错误。空文件、大小超限或扩展名不合法在建立文档记录前拒绝。文档与版本的创建和状态变更均使用事务。

服务启动取得单 worker 锁后，将上次意外中断的 `processing` 文档与版本一起标为 `failed`，提示重新上传。保留已写入的原文件和元数据供管理员排查。

宿主开发默认目录为 `.local/knowledge`，可通过 `EAP_KNOWLEDGE_STORAGE_DIR` 配置。Compose 将 `knowledge-data` 卷挂载到 `/var/lib/eap/knowledge`，容器 UID 10001 具有写权限。原文件和 UTF-8 提取文本按企业、知识库、文档和版本分目录存储。提取文本最多 200 万字符，DOCX 解压后最多 64 MiB。这些限制为本次工程初值。

DOCX 保持正文段落和表格的先后顺序。解析在线程中执行，文件写入采用临时文件加原子替换。空白或无文本 PDF 明确提示扫描件 OCR 后置，加密 PDF 和损坏文件返回受控错误。复杂版面、图片文字、页眉页脚等内容的完整还原需后续评估。

## 验证

```powershell
. ./scripts/activate-tools.ps1
pnpm check
docker compose up -d --build api
docker compose up -d --build admin
Get-Content -Raw scripts/verify-knowledge.py | docker compose exec -T api /app/.venv/bin/python - --proxy
Get-Content -Raw scripts/verify-migrations.py | docker compose exec -T api /app/.venv/bin/python -
pwsh -NoProfile -File scripts/verify-compose.ps1
```

`verify-knowledge.py` 在 API 容器内建立独立临时数据库和文件目录，通过正常登录与上传接口验证四种文件、存储内容、元数据、失败状态、数据库事务回退和应用重启。故障注入只发生在该临时环境，结束时清理测试数据库与文件。

可选 `--proxy` 使用实际管理后台 Nginx 发送 20 MiB 文件，检查请求到达 API 的管理员认证边界，同时检查 Chat 代理的管理员路径隔离。

`pnpm check` 通过前端 3 项、后端 107 项测试及全部静态检查，其中知识库单元测试 9 项。隔离 PostgreSQL 合同脚本通过四种实际格式解析、源文件与提取文本校验、未登录拒绝、非法输入、失败留档、存储故障和数据库事务回退。应用重新启动后元数据与文件保留，模拟中断的解析记录恢复为一致的失败状态。

独立迁移库完成全库升级、回退和再升级。实际 `knowledge-data` 卷以容器 UID 10001 成功写入，API 容器重建后仍可读取。实际管理后台 Nginx 接收 20 MiB multipart 并返回 API 的认证拒绝及 Request ID，验证大小限制和代理转发，Chat 管理路径返回 404。

API 与后台生产镜像构建通过并更新本地环境，六服务健康、8080/8081/8000 HTTP、PostgreSQL 和 Redis 检查通过。后台保留既有包体警告。此次交付为接口和部署能力，后台知识库操作页面随后续任务接入。尚待 Embedding 服务配置和负责人提供的企业文档评测集，真实业务检索质量由 4.7 验收。
