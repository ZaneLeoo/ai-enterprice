# Phase 4.3 向量索引流水线

2026-11-07，分支 `feat/phase-3-governance`。负责人提供硅基流动凭据，并授权自主选择 Qwen。采用 `Qwen/Qwen3-Embedding-4B`、1024 维；实际双输入探测和文档入库均通过。凭据仅保存在忽略的 `.env`。

选型依据为[硅基流动 Embeddings 文档](https://docs.siliconflow.cn/docs/api/embeddings-post)提供的自定义维度支持。1024 维为 V1 存储契约，兼顾中文检索和向量容量；更换模型/地址/切片或查询提示需重新索引，密钥轮换不改变索引兼容性。不将本次连通性验证等同于企业业务召回质量验收。

沿用原 PostgreSQL 17 Alpine、原 digest 和原卷，编译 pgvector 0.8.7；源码归档固定 SHA-256，最终镜像不携带编译工具。迁移新增索引任务和 `vector(1024)` 分块，文档通过 active job 指针原子开放已完成索引。V1 先采用 pgvector 精确余弦检索，规模增长后的 ANN 性能优化另行验证。

分块上限 800 字符、重叠 100 字符，优先段落/句子边界，最多 4000 块；保存原提取文本的字符偏移、哈希、文档版本和索引模型。每批最多 8 个输入，单次服务超时 45 秒，整文档任务 30 分钟。响应校验数量、次序、维度、数值范围、有限值和非零向量，错误不回显上游内容。

配置凭据后，上传解析成功会在同一事务内入队。后台单进程队列持久化 queued/running/succeeded/failed/cancelled 状态，外部请求期间不占数据库连接。同文档活动任务合并；失败删除该任务部分分块，可显式重试并关联原任务。重启关闭中断任务，排队任务保留。新索引全部完成后才切换指针并清理旧块。

管理员接口使用既有 `/api/v1/admin/knowledge-bases/{kb}/documents/{doc}` 前缀：

- `GET /index-jobs`，最近 100 次任务、进度与安全错误。
- `POST /index-jobs`，创建任务或返回当前活动任务，HTTP 202。
- `POST /index-jobs/{job}/retry`，为失败或取消任务创建新任务，HTTP 202。

验证命令，在仓库根目录执行：

```powershell
. ./scripts/activate-tools.ps1
$env:UV_CACHE_DIR='C:\Dylan\AI\.uv-cache'
pnpm check
docker compose build postgres api
docker compose up -d postgres
Get-Content -Raw scripts/verify-index.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python - --live
Get-Content -Raw scripts/verify-migrations.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python -
Get-Content -Raw scripts/verify-knowledge.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python -
```

真实隔离数据库验证 Qwen 向量入库、分块来源偏移、任务合并、多批失败不开放检索、失败清理与重试、配置不兼容和重启恢复通过。全库升级/回退/再升级和既有四格式上传合同通过。新增 11 项向量与分块单测；门禁结果见进度记录。

4.3 交付任务与存储流水线，知识检索 MCP、用户授权与管理页按 4.4–4.7 接续。真实企业文档、标准答案和无答案集仍待提供。
