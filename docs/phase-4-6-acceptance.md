# Phase 4.6 文档换版、重建与清理

2026-11-07。4.5 提交 `3aa2351`。不修改 Chat UI。

管理员通过 `POST /api/v1/admin/knowledge-bases/{kb}/documents/{document}/versions` 上传替代文件，提交 `title`、`file` 和 `expected_version`。服务端锁定文档，拒绝陈旧版本或解析中的重复更新，版本号递增且保留原授权。旧索引立即失效，取消未完成任务并清理旧片段；新版本全部索引成功后才参与检索。解析失败时保留失败新版本，不自动退回旧内容，管理员可重新上传。旧版本原文件和元数据保留到显式删除，来源链接只访问当前有效版本。

现有索引任务入口支持显式重建，生成完成前继续使用同版本已发布索引，成功后原子切换。最终检索权限复核增加 `(document_id,job_id,version)` 检查，避免评分后换版或重建导致返回已失效片段。

`DELETE /api/v1/admin/knowledge-bases/{kb}/documents/{document}` 幂等标记删除、取消任务、移除有效指针和全部向量。解析中明确返回 409，可稍后重试；索引生成中可以删除，旧任务不能重新发布。迁移 0014 增加持久化文件清理标记，后台 worker 清理所有版本原文和提取文本；文件系统暂时故障保留标记，自动重试且重启后继续，不阻断其他文档索引。保留删除元数据和任务历史用于追溯，删除内容不再提供来源访问。

清理路径完全由服务端租户、知识库、文档 ID 构造，检查根目录边界和符号链接，不接受客户端目录。后台使用 Ant Design 官方按钮、上传、确认和状态标签提供换版、重建、删除及待清理状态，资料变化后清除上次管理员检索结果。

验证：

```powershell
Get-Content -Raw scripts/verify-knowledge-lifecycle.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python -
Get-Content -Raw scripts/verify-migrations.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python -
Get-Content -Raw scripts/verify-knowledge.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python -
pwsh -NoProfile -File scripts/verify-control-browser.ps1 -Spec knowledge.spec.ts
```

真实 PostgreSQL 验证换版授权/历史保留、陈旧版本冲突、旧块立即移除、评分后的换版竞争、解析失败无旧内容回退、Embedding 期间删除与取消、清理故障及重启重试。四格式实际上传和完整迁移升级/回退/再升级回归通过。生命周期竞争测试使用确定性向量以稳定触发时序；实际供应商与完整 Agent 回答验证属于 4.7。
