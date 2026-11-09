# Phase 4 知识库工作台后端契约

更新：2026-11-09。前端接入由 Gemini 负责，本任务不修改 apps/admin、apps/chat 或前端测试。

## 配置与生效边界

知识库列表、详情、创建和更新均返回 `chunking_config`、`retrieval_config`。创建不传配置则采用下面的默认值；旧客户端 PUT 未传某个配置对象时保留数据库原值，不把已有策略重置为默认值。PUT 仍需提供 `name`。显式提供一个配置对象时，该对象整体替换，内部缺失字段使用默认值。

```json
{
  "name": "设备手册",
  "chunking_config": {
    "mode": "general",
    "separator": "\n\n",
    "max_chunk_chars": 800,
    "chunk_overlap": 100,
    "remove_extra_spaces": true,
    "remove_urls_emails": false
  },
  "retrieval_config": {
    "search_method": "hybrid",
    "top_k": 5,
    "score_threshold_enabled": true,
    "score_threshold": 0.45,
    "reranking_mode": "weighted_score",
    "vector_weight": 0.7,
    "keyword_weight": 0.3,
    "reranking_enable": false,
    "reranking_model": null
  }
}
```

分段大小 100–4000 字符；重叠 0–1000 且小于大小；separator 是最多 100 字符的**字面分隔符**，不是正则，空字符串表示采用换行/句末边界。优先在末四分之一查找边界，无合适边界时按最大字符数切分；相邻块保留指定重叠。预处理可合并横向空白和过多换行、移除 URL/邮箱。

新索引任务在入队时冻结完整配置并保存指纹；后续编辑知识库不会改变正在执行的任务。改变分段规则后需调用现有重建接口，全部块完成后原子切换。新旧任务不会混合展示。失败重试保留原任务配置。`POST .../documents/{doc_id}/index-jobs` 可额外传 `{"chunking_config": {...}}`，仅覆盖这次文档索引；不提供请求体的旧调用仍然有效。已有活动任务时沿用该任务，前端应展示返回任务的实际配置。

预览与索引共用同一切分器。新块 `start_char` / `end_char` 是**预处理后文本**的 Python Unicode 字符偏移，左闭右开；`char_count` 为字符数，不是 Token 数，也不是 UTF-16 长度。旧索引保留其提取文本偏移，分页响应会通过 `offset_basis` 区分。Embedding profile 与分段规则各自记录，改变分段规则不会误判旧向量模型不兼容。

## 分段预览

`POST /api/v1/admin/knowledge-bases/{kb_id}/chunk-preview`，管理员登录，同源 JSON。

```json
{
  "text": "示例文本……",
  "chunking_config": { "max_chunk_chars": 500, "chunk_overlap": 50 },
  "limit": 20
}
```

也可传 `document_id` 代替 `text`，读取此知识库下当前已解析文档。两者必须且只能提供一种；`chunking_config` 未传则使用知识库设置；limit 为 1–100，默认 20。整个预览不写数据库、不调用 Embedding。

```json
{
  "items": [
    {
      "ordinal": 0,
      "start_char": 0,
      "end_char": 4,
      "char_count": 4,
      "content": "示例文本",
      "content_sha256": null
    }
  ],
  "total": 1,
  "total_chunks": 1,
  "job_id": null,
  "document_version": null,
  "chunking_config": {},
  "offset_basis": "preprocessed_text"
}
```

示意中的配置对象实际返回完整规则，偏移数值以真实文本为准。使用 document_id 时返回对应 `document_version`；文档不可用或不属于该库时 404。文本最大长度沿用解析上限，最多 4000 块，清理后空文本返回 422。

## 已发布 Chunk 浏览

`GET /api/v1/admin/knowledge-bases/{kb_id}/documents/{doc_id}/chunks?keyword=设备&offset=0&limit=50`。

keyword 最多 200 字符，大小写不敏感的字面子串（`%` 和 `_` 不作为通配符）；offset ≥ 0，limit 1–100。返回与预览一致的分页结构，items 中包含 `content_sha256`，total/total_chunks 为筛选后数量，job_id 为当前 active 索引，document_version 为当前版本。按 ordinal 稳定排序。

只展示原子发布成功的 active 索引；未索引时返回空 items、total=0，不回退到失败或运行中的半成品。重建期间仍显示原 active 索引，换版则旧索引立即失效。删除或跨库文档返回 404。分页 count 和 items 在文档共享锁内执行，避免发布切换时混页。

## 三路检索与加权分数

`POST /api/v1/admin/knowledge-bases/{kb_id}/search` 的 query 仍必填，以下覆盖项均可选：

```json
{
  "query": "WO-2026-001 的复核要求",
  "search_method": "hybrid",
  "top_k": 10,
  "min_score": 0.3,
  "score_threshold_enabled": true,
  "reranking_mode": "weighted_score",
  "vector_weight": 0.4,
  "keyword_weight": 0.6
}
```

缺项读取知识库持久化配置；top_k 扩展为 1–20。min_score 是此次请求的 score_threshold 别名，禁用阈值时不生效。配置和覆盖合并后权重之和必须大于零，权重各 0–1；计算前除以权重和进行归一化。

| search_method | 召回与最终基础分数                        | 外部 Embedding                                      |
| ------------- | ----------------------------------------- | --------------------------------------------------- |
| semantic      | pgvector cosine 截取到 [0,1]              | 需要                                                |
| full_text     | 归一化关键词覆盖分                        | 不调用，已有索引也不要求当前 Embedding profile 匹配 |
| hybrid        | 两路各自取 Top-N 并集，再计算归一化权重和 | 需要                                                |

中文使用重叠二元词，ASCII 单词/数字/编码保持完整，`- _ . /` 属于编码内部；查询大小写归一化、去重，最多 64 个词。编码需匹配完整边界，`WO-001` 不会匹配 `WO-0019`。词覆盖权重中 ASCII 完整词为 4，中文二元词为 1，匹配权重和除以总权重得到 keyword_score。这是可解释的插件免费基线，避免 PostgreSQL `simple` 分词器不能切分中文的问题；并未宣称实现中文语言学分词或 BM25。当前在权限过滤后的 active 块上精确计算，没有增加插件与向量近似索引；大规模语料优化需另行压测。

两路候选上限各 `N=max(top_k*3,15)`，合并后按基础分数选前 N 个（最大 60）；选取完成后才执行精排。阈值作用于最终 score，最后截取 top_k。例如 hybrid 权重 0.7/0.3、纯关键词命中而向量零分时 score=0.3，会被默认 0.45 阈值过滤；编码场景可以提高关键词权重或降低/关闭阈值，后台应展示这些配置的实际效果。

来源原字段不变，增加 `vector_score`、`keyword_score`、`rerank_score`（未使用维度为 null），及 `search_method`。citation_id、版本、source URL 的授权和失效规则不变。

## 可选 Rerank

部署 API 与 mcp-knowledge 同时注入以下服务端变量：

```text
EAP_RERANK_BASE_URL=https://api.siliconflow.cn/v1
EAP_RERANK_MODEL=BAAI/bge-reranker-v2-m3
EAP_RERANK_API_KEY=<仅本机填写，不提交>
```

请求 `/rerank` 发送 model/query/documents/top_n/return_documents=false，验证返回 results 的 index 唯一且齐全、relevance_score 为 [0,1] 有限值。HTTPS、禁重定向、网络阶段 30 秒/整体 35 秒超时、响应 1 MiB 上限；最多 60 段、每段 4000 字符。知识库 reranking_model=null 使用部署模型；非空须等于部署模型，客户端不能指定任意外部 URL。

协议依据：[硅基流动创建重排序请求](https://api-docs.siliconflow.cn/docs/api/rerank-post)。其他服务需兼容同一请求和 results/index/relevance_score 格式。

只有 `reranking_enable=true` 且 `reranking_mode="reranking_model"` 才调用精排。召回测试显式选 reranking_mode 且没传 enable 时，会自动设置对应 enable；持久化设置请同时保存两项。Rerank 成功则 score 使用 rerank_score，基础维度分数仍保留。未配置、模型未部署、服务错误、超时或响应不合法均保留基础排序，**明确记录降级原因**。

SearchResult 增加：

```json
{
  "diagnostics": [
    {
      "knowledge_base_id": "kb-id",
      "config": {},
      "reranking_applied": false,
      "fallback_reason": "rerank_not_configured"
    }
  ],
  "merge_strategy": "per_base_rank"
}
```

config 为本次完整生效配置；fallback_reason 没有错误时为 null。其他安全错误码为 `rerank_model_unavailable`、`rerank_unavailable`、`rerank_invalid_response`。前端应呈现“已降级为基础排序”，不能把空 rerank_score 显示为精排成功。

## MCP、权限与迁移

`knowledge_search(query,context_token)` 参数保持不变，依次使用每个授权知识库保存的策略，和管理端共用 search。每库先按自身阈值和 top_k 选取，多库按“库内第 1 名、各库第 2 名……”交错合并，库 ID 稳定打破平局，整体最多 20 段；不直接比较不同模型/检索策略的分数。

检索前固定可见文档**及版本/任务**；Embedding 后重载当前身份、Agent/KB/文档权限；外部 Rerank 前后再复核；返回前最后核对版本。期间新增授权不会扩大初始集合，撤权、删除、重建、换版均剔除旧结果。只会将调用时仍获授权的内容发送至配置好的 Rerank 服务。全文检索也执行相同的权限复核，独立来源 URL 沿用实时权限检查。

迁移 `0020_knowledge_configuration` 为 knowledge_bases 增加两个 JSONB 对象，为 index_jobs 增加可空的配置快照；旧行保留旧偏移与任务信息。downgrade 只删除新增字段。迁移回退仅在隔离数据库验证，不能对已有业务数据直接回退。

验收命令和结果在 docs/progress.md 随交付更新；真实企业文档与标准问题集仍待负责人提供，工程样例检索不能替代业务质量验收。
