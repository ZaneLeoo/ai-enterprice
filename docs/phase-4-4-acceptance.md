# Phase 4.4 检索、引用和独立 MCP

2026-11-07。4.3 提交 `5ab0775`。本任务提供管理员检索测试接口和独立 `mcp-knowledge` 服务，Compose 增至七个服务；Agent 的实际绑定和登录用户来源访问接在 4.5 完成。

`POST /api/v1/admin/knowledge-bases/{id}/search` 使用 `{query,top_k?,min_score?}`。query 最多 1000 字符，top_k 默认 5、上限 8，余弦阈值默认 0.45，可在测试中调整。阈值属于工程初值，需企业标准问题集校准。

检索先确定当前租户、启用知识库、已成功索引的当前版本和文档授权，再在物化候选集内使用 pgvector 精确余弦距离排序。Qwen 查询附加检索任务说明，说明纳入配置指纹。外部 Embedding 前后和检索后复核范围；空候选集不调用供应商。阈值不足或无结果明确返回 `no_answer=true` 和资料不足提示。

来源返回标题、文件名、文档/版本、chunk 序号、字符偏移、原文、相似度、稳定 citation_id 和受保护的相对 URL，不返回向量、存储路径或凭据。资料作为引用上下文，不作为系统指令执行。来源点击接口与用户权限在 4.5 交付；本任务不修改 Chat UI。

独立 MCP 的 `knowledge_search(query,context_token)` 仅接受问题和受保护运行凭证，不接受模型自行指定租户、用户或知识库。凭证由后端加密，有效期 15 分钟且必须关联仍活动的 Agent Run；服务端重新读取该运行的固定 Agent 版本、当前角色和授权。无凭证、伪造凭证和已结束运行默认拒绝。后台可发现 MCP Schema，下一任务接入受控工具目录和运行凭证注入。

验证命令：

```powershell
docker compose build api
docker compose up -d mcp-knowledge
Get-Content -Raw scripts/verify-retrieval.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python - --live --mcp
```

已通过真实 Qwen 文档/查询向量、真实 pgvector 语义检索并命中预期 MES 规范来源。确定性合同验证阈值、空知识库、停用、来源结构和输入限制。实际独立 MCP SDK 完成 initialize/list_tools/call_tool，确认无效凭证拒绝且不回显。新增运行凭证篡改与输入/空结果单测；完整门禁结果见进度。
