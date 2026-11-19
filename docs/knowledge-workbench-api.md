# Phase 4 知识库工作台后端契约

更新日期为 2026-11-17。管理端与 MCP 共用下述后端能力。

## 结构化文档工作流

新上传入口采用 Docling 与 LightRAG。管理员依次完成上传、自动解析与切片、原文及解析预览、修改调整、发布入库和访问测试。支持 PDF、DOCX、UTF-8 TXT 与 Markdown，单文件上限 20 MiB。Admin 保留原有三步向导，第二步提供分段预览、解析文档和原文件页签，左右配置与预览区域支持调整宽度。解析文档支持 Markdown 编辑与 GFM 表格实时预览。Admin 的 PDF 原文使用浏览器内嵌预览，DOCX 由浏览器打开或下载，Chat 来源沿用 EmbedPDF 阅读器。

解析器生成文本、表格、图片元素及物理页码、位置和资产关联，并生成可编辑 Markdown。切片复用 EAP 原有 `chunk_text` 与 `ChunkingConfig`，按分隔符、最大长度、重叠、空白清洗和 URL/邮箱清洗配置处理，沿用原有 Markdown 标题预处理。表格以 Markdown 保留行列结构，表格与说明是否同块由分隔符和长度决定。超长表格也遵循同一长度规则。视觉模型为可选图片描述器，文字分析模型用于 LightRAG 图谱索引，Embedding 沿用 1024 维模型契约。各模型从后台模型库选取，密钥仅由服务端解析。

以下路径均位于 `/api/v1/admin/knowledge-bases/{base_id}` 下。

| 方法与路径                                                 | 行为                                                                                                                                                                                |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /document-drafts`                                    | multipart 上传 `file`、`title`，自动创建持久解析任务。可传 `document_id` 与 `expected_version` 更新文件。任务冻结知识库当前分段配置，`max_chunk_chars` 可覆盖长度，范围 100 至 4000 |
| `GET /documents/{id}/draft`                                | 返回解析状态、revision、元素、资产及可编辑切片                                                                                                                                      |
| `PUT /documents/{id}/draft`                                | 提交 `expected_revision` 和完整 `chunks`，保存人工调整                                                                                                                              |
| `PUT /documents/{id}/draft/content`                        | 提交 `expected_revision`、`markdown`、`elements`、`max_chunk_chars` 与完整 `chunking_config`，保存原始 Markdown 并按配置重新分段                                                    |
| `POST /documents/{id}/prepare`                             | 提交 `expected_revision` 与 `max_chunk_chars`，重新解析与切片                                                                                                                       |
| `POST /documents/{id}/publish`                             | 提交 `expected_revision`，冻结启用切片和模型版本并排队发布                                                                                                                          |
| `GET /documents/{id}/versions/{version}/original`          | 读取对应版本原文件                                                                                                                                                                  |
| `GET /documents/{id}/versions/{version}/assets/{asset_id}` | 默认读取草稿解析图片，`published=true` 读取当前有效发布任务保存的图片快照                                                                                                           |
| `POST /search`                                             | 复用知识库检索测试与规范来源                                                                                                                                                        |

`KnowledgeDraftView`、`DraftChunk` 和编辑请求由 Pydantic 导出到共享 API 契约。切片可编辑正文、拆分、合并和排除。服务端根据 `element_ids` 重新计算页码、图片和类型，校验标识唯一、至少一个启用切片及文档大小。revision 冲突返回 409，处理中再次提交返回 409。处理失败保留错误状态，可重新解析或重试发布。

草稿 `parsed.markdown` 保留编辑原文，包括空行。`parsed.chunking_config` 保存本次分段配置，重新打开编辑器时读取此快照。Admin 的“预览块”和“保存并重新分段”调用同一保存入口，均使用当前编辑内容和当前配置。发布索引冻结实际切片、配置与 v4 切片器指纹。迁移 `0033_draft_chunk_size` 将草稿长度约束与原有 100 至 4000 字符范围统一。

解析结果先保存为草稿。新文件和人工修改在发布成功后生效，发布前成员仍可使用上一版。发布按知识库增量复制 release 并替换该文档，完成后在数据库事务中切换有效指针。图片路径在发布任务中冻结，重新解析生成独立目录。发布切片的字符偏移以 `published_chunks` 为基准。

LightRAG 来源 ID 使用 SDK 清理后的入库文本计算，覆盖首尾空白、HTML 转义和控制字符处理。发布前核对 SDK 文档已完成，且 `chunks_list` 与该文档来源 ID 集合一致。既有发布若缺少命中的来源 ID，则从实际 SDK 切片记录恢复文档与序号，校验文档属于当前发布清单、序号合法及内容哈希一致，API 再检查租户、有效发布任务和文档版本后读取规范正文。

LightRAG 的混合检索返回引擎排名，来源字段 `ranking="engine_rank"`、`score=1/(rank+1)`。该排名不应用相似度阈值。全文与关键词路径继续读取规范切片，可选外部 Rerank 保留原有行为。Agent 只接收经有效发布版本验证的原始证据，由 Deep Agents 生成最终回答。来源详情增加页码、原文和图片链接，访问时重新检查当前 Agent 绑定。

迁移 `0032_structured_knowledge` 保存草稿、任务、发布版本、release、来源元数据和图片快照。已有文档继续通过原索引路径访问，可更新文件后进入结构化工作流。首版 LightRAG 采用单服务本地持久存储，部署及验收方式见 [开发说明](development.md)。

2026-11-17，负责人已确认表格效果，汇总提交为 `cb1eee4`。表格能力覆盖自动解析、Markdown 修订、按配置分段、发布及带原表正文的检索。复杂合并单元格、跨页表格还原质量继续按业务样本评估。

图片首版沿用同一向导。上传前及左侧解析配置提供文字分析模型和可选图片描述模型，知识库设置可保存同一配置。Docling 提取原图、图注、页码和资产 ID，配置的视觉模型生成描述，原图保存于受控知识卷。未配置视觉模型时保留原图与图注，单张描述失败时给出提示，其余图片继续处理。重新解析按当时模型配置执行，覆盖当前 Markdown 和分段前由页面确认。

右侧“图片”页签支持原图放大及逐图描述编辑，编辑同步到 Markdown 的图片说明。Markdown 图片说明中的换行、方括号、反斜线和 HTML 特殊字符使用字符引用保存，重新打开可还原为描述文字。保存时规范图片语法，正文与空行按原编辑内容保存。图片元素保存完整原图关联，分段仍按原有分隔符、长度和重叠配置执行，每个涉及该图片的分段保留资产 ID。初始 Markdown 在图片前后使用空行，用户可以按章节或其他分隔符与正文组合。

发布后的分段接口 `ChunkView` 增加 `pages`、`kind` 和 `asset_urls`。后台分段详情及召回详情按这些受控地址显示原图，图片 URL 来自服务端资产记录，页面只加载知识库资产接口。后台发布来源使用 `published=true`，从有效索引任务的 `document_assets` 读取快照，草稿重新解析后仍可核对原发布图片。Chat 引用侧栏复用已有原图展示和实时 Agent 访问校验。检索采用图片文字描述与文本 Embedding，回答模型读取描述后回答，直接向回答模型发送原图及视觉向量检索属于后续能力。

## Agent 自动检索依赖与资料范围

2026-11-13 更新。Agent 的 `knowledge_bases` 指定资料范围，发布时自动补齐缺失的 `mcp:knowledge:knowledge_search` 并固定当前已确认版本。Admin 选择、重新打开或保存 Agent 时也自动关联该工具。显式指定的版本保持原值，服务禁用、Schema 待确认或版本漂移会阻止发布。

成员通过角色获得 Agent 后，即可检索该 Agent 绑定知识库内当前有效的已索引文档。工具、知识库和文档的独立成员授权已移除。上传和文档返回结构移除 `access_level`、`user_grant_count`、`role_grant_count`，后台移除知识库角色授权和文档授权入口，对应接口返回 404。

迁移 `0030_agent_only_authorization` 删除旧文档 ACL。既有文档按 Agent 的整库绑定生效。检索运行凭证、租户、有效索引、文档状态与版本实时验证，来源 URL 通过当前授权 Agent 重新检查可访问范围。

回归使用 `scripts/verify-knowledge-permissions.py` 验证只绑知识库发布、固定版本、实际 MCP 检索、Agent 撤权及来源隔离。`tests/control-plane/knowledge-bindings.spec.ts` 验证自动关联和新页面结构。

## 分段边界修正与统一文件预览（v4）

负责人使用电脑维修 Markdown 对比测试，发现旧算法只在接近字符上限时选择分隔符，把不同 KB 混入同一段。新算法先按字面分隔符切成独立单元，短单元不合并；只有单元超长才按上限继续切分，并在其内部保留重叠。分隔符保留在前一单元末尾，使内容和偏移可追溯；纯空白单元不入库。

Markdown 会先识别代码围栏外的 ATX 标题（`#` 至 `######`），以章节为边界，并去除标题后紧接的空行，使标题与正文保持相连；保留标题标记和代码内容。不是按 `KB-xxx` 专门匹配。TXT 不进行 Markdown 标题处理。正文内其他空行仍受所选分隔符控制，一个很长或含多个空白段落的章节仍可能有多段。对负责人本次原始文件，新规则在 800/100、1024/50 两组设置下均为 **41 段（说明 + 40 条 KB）**；字符数不承诺与 Dify 完全一致。

Markdown 标题前缀受保护。将 `##`、`#` 或 `###` 设为分隔符时，已识别的标题边界直接生效，标题开头的井号跟随标题正文保存。正文中的字面分隔符继续生效。修复前保存的草稿可点击“预览块”重新生成分段。

此行为参考 Dify 的 [Markdown 提取器](https://github.com/langgenius/dify/blob/main/api/core/rag/extractor/markdown_extractor.py) 和 [固定分隔符切分器](https://github.com/langgenius/dify/blob/main/api/core/rag/splitter/fixed_text_splitter.py)，EAP 继续保留自己的内容、偏移与权限契约。

新任务指纹包含 `:v4:`。已排队旧任务、失败重试和已发布索引保留原规则；显式新建重建任务才使用 v4。旧任务没有配置快照时沿用原 800/100、空分隔符、无额外空白预处理规则。预览始终展示新算法，因此旧索引可能与预览不同；Chunk 分页新增 `chunker` 字段标明生效版本，Admin 在旧规则上提示预览并重建。

创建向导已经移除浏览器重复切分器、临时关键词提取与 PDF/DOCX 示例替代。真实文件、现有文档预览和索引均调用同一后端切分器；切换文件或配置时取消旧请求，短暂防抖后重新预览，错误时显示真实解析错误并禁止提交。预览只返回前 N 段，但 `total_chunks` 是全文总数，页面明确提示当前显示范围。

## 2026-11-10 扩展契约

- 知识库顶层新增 `indexing_technique: "high_quality" | "economical"`（默认 high_quality）、`keyword_number`（1–30，默认 10）、`embedding_model_id: string | null`。模型优先传 control_models.id；同名唯一时也接受模型名并归一化 ID。PUT 未传上述字段保留原值，显式 null 清除模型绑定并回到环境变量默认。
- `chunking_config.mode` 支持 parent_child，并增加 `parent_mode`（paragraph/full_doc）、`parent_separator`（默认两个换行）、`parent_max_chunk_chars`（100–8000，默认1024）、`child_separator`（默认一个换行）、`child_max_chunk_chars`（50–4000，默认400）。全文父块超出配置上限明确报错，不截断。父子模式不支持经济索引；父子切片没有重叠，通用模式沿用原重叠规则。
- Preview 和 Chunk 分页的 item 新增 `keywords: string[]`、`child_chunks: {ordinal, start_char, end_char, content, char_count}[]`，通用模式子块为空列表。分页单位为父块；ordinal 均从0开始，子块 ordinal 在父块内编号，偏移是预处理后全文绝对偏移。预览可选覆盖顶层 indexing_technique / keyword_number。
- 检索来源新增 `keywords: string[]` 和 `child_hits: {child_ordinal,content,score,vector_score,keyword_score,rerank_score}[]`。父子模式只对子块进行召回/精排，父块 score 取命中子块最大值，返回 content 是完整父块；通用模式 child_hits=[]。候选子块数量受召回与精排预算限制，不等同于父块所有子块。
- 经济模式无需模型密钥即可自动索引，向量列为 null；文档本地 TF/IDF 关键词（中文二元词和完整编码，非外部模型）通过 PostgreSQL GIN 倒排索引匹配。检索强制 `search_method="inverted_index"` 且关闭外部精排，diagnostics 返回实际索引方式；保存的原检索偏好可保留，回到高质量后使用。高质量亦提取关键词供展示。
- `retrieval_config.reranking_model_id` 可绑定已启用模型库模型；旧 reranking_model 也可匹配模型 ID/唯一模型名。显式 ID 不可用时不会偷换到环境模型；未指定或旧名字未匹配时沿用 EAP_RERANK_*，原降级诊断继续有效。模型地址与凭据沿用模型库安全校验，API 不返回密钥。模型库目前单企业全局目录，没有新增跨租户的模型共享假设。
- 索引任务冻结 embedding_model_id/version 及指纹，凭据轮换不改变向量兼容性；切换模型名/端点后需重建。经济/高质量切换后不使用其他索引方式的旧 active 任务，直到重建完成；修改普通切片参数仍保留原 active 结果直至原子切换。

上述扩展已通过隔离 PostgreSQL 合同验证；真实 Qwen3 Embedding-4B 和 Qwen3 Reranker-4B 的模型库绑定调用也已通过。向量存储仍固定为 1024 维，绑定其他模型时需支持此输出维度。以下接口继续兼容上一轮通用分段调用。

## 配置与生效边界

知识库列表、详情、创建和更新均返回 `chunking_config`、`retrieval_config`。创建不传配置则采用下面的默认值；旧客户端 PUT 未传某个配置对象时保留数据库原值，不把已有策略重置为默认值。PUT 仍需提供 `name`。显式提供一个配置对象时，该对象整体替换，内部缺失字段使用默认值。

```json
{
  "name": "设备手册",
  "indexing_technique": "high_quality",
  "keyword_number": 10,
  "embedding_model_id": null,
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
    "reranking_model": null,
    "reranking_model_id": null
  }
}
```

分段大小 100–4000 字符；重叠 0–1000 且小于大小；separator 是最多 100 字符的**字面分隔符**，不是正则。新规则先按分隔符独立分段，只有超长单元才继续按长度/换行/句末切分并在单元内重叠；不在不同分隔段之间拼接或重叠。空字符串表示直接按长度/换行/句末边界切分，此时所有相邻块按配置重叠。预处理可合并横向空白和过多换行、移除 URL/邮箱。表单中显示的 `\n\n` 在浏览器输入边界解码为两个真实换行后发送；API 不把任意字面反斜杠序列当成转义指令。

父子分段配置示例：

```json
{
  "mode": "parent_child",
  "parent_mode": "paragraph",
  "parent_separator": "\n\n",
  "parent_max_chunk_chars": 1024,
  "child_separator": "\n",
  "child_max_chunk_chars": 400,
  "remove_extra_spaces": true,
  "remove_urls_emails": false
}
```

父子模式按分隔符优先切父块，再在每个父块内切子块，没有重叠；找不到分隔符时按字符上限切分。`full_doc` 保留完整全文作为单个父块，超过 `parent_max_chunk_chars` 返回 `knowledge_parent_too_large`，不静默丢弃尾文。父块最多 4000 个、子块总数最多 4000 个。索引任务的 `chunk_count`、`completed_chunks` 仍按父块计数，只有所有子块向量成功后才发布父索引。

新索引任务在入队时冻结完整配置并保存指纹；后续编辑知识库不会改变正在执行的任务。改变分段规则后需调用现有重建接口，全部块完成后原子切换。新旧任务不会混合展示。失败重试保留原任务配置。`POST .../documents/{doc_id}/index-jobs` 可额外传 `{"chunking_config": {...}}`，仅覆盖这次文档索引；不提供请求体的旧调用仍然有效。已有活动任务时沿用该任务，前端应展示返回任务的实际配置。

预览与索引共用同一切分器。新块 `start_char` / `end_char` 是**预处理后文本**的 Python Unicode 字符偏移，左闭右开；`char_count` 为字符数，不是 Token 数，也不是 UTF-16 长度。旧索引保留其提取文本偏移，分页响应会通过 `offset_basis` 区分。Embedding profile 与分段规则各自记录，改变分段规则不会误判旧向量模型不兼容。

## 分段预览

所有预览均需管理员登录，不写数据库或知识库存储，不调用 Embedding/Rerank。创建向导尚无知识库 ID 时使用下面两个独立接口：

- `POST /api/v1/admin/knowledge-bases/chunk-preview`：JSON，必填 `text`；可选 `media_type: "text/plain" | "text/markdown"`（默认 plain）、`chunking_config`（完整配置，未传取默认）、`indexing_technique`（默认 high_quality）、`keyword_number`（1–30，默认10）、`limit`（1–100，默认20）。
- `POST /api/v1/admin/knowledge-bases/chunk-preview/file`：multipart，必填 `file`；`chunking_config` 是 JSON 字符串（默认 `"{}"`），其余 `indexing_technique`、`keyword_number`、`limit` 与文本接口相同。按真实文件解析 PDF/DOCX/TXT/Markdown，限制沿用上传的20 MiB、扩展名/MIME、UTF-8、解析后字符数和4000段上限。浏览器发送 `FormData`，不要手工设置 multipart Content-Type。非法配置返回422 `knowledge_chunking_config_invalid`，文档错误沿用上传错误码。

文件预览示例：

```typescript
const body = new FormData();
body.set("file", file);
body.set(
  "chunking_config",
  JSON.stringify({ separator: "\n\n", max_chunk_chars: 800, chunk_overlap: 100 }),
);
body.set("limit", "20");
await adminApi("/knowledge-bases/chunk-preview/file", { method: "POST", body, signal });
```

`POST /api/v1/admin/knowledge-bases/{kb_id}/chunk-preview`，管理员登录，同源 JSON。

```json
{
  "text": "示例文本……",
  "chunking_config": { "max_chunk_chars": 500, "chunk_overlap": 50 },
  "limit": 20
}
```

也可传 `document_id` 代替 `text`，读取此知识库下当前已解析文档及其真实 `media_type`；文本模式可传 `media_type`，默认 plain。两者必须且只能提供一种；`chunking_config` 未传则使用知识库设置；limit 为 1–100，默认 20。

```json
{
  "items": [
    {
      "ordinal": 0,
      "start_char": 0,
      "end_char": 4,
      "char_count": 4,
      "content": "示例文本",
      "content_sha256": null,
      "keywords": ["示例", "例文", "文本"],
      "child_chunks": []
    }
  ],
  "total": 1,
  "total_chunks": 1,
  "job_id": null,
  "document_version": null,
  "chunking_config": {},
  "offset_basis": "preprocessed_text",
  "indexing_technique": "high_quality",
  "keyword_number": 10,
  "chunker": "general:800:100:v4:<配置指纹>"
}
```

示意中的配置对象实际返回完整规则，偏移数值以真实文本为准。使用 document_id 时返回对应 `document_version`；文档不可用或不属于该库时 404。文本最大长度沿用解析上限，最多 4000 块，清理后空文本返回 422。

## 已发布 Chunk 浏览

`GET /api/v1/admin/knowledge-bases/{kb_id}/documents/{doc_id}/chunks?keyword=设备&offset=0&limit=50`。

keyword 最多 200 字符，大小写不敏感的字面子串（`%` 和 `_` 不作为通配符）；offset ≥ 0，limit 1–100。返回与预览一致的分页结构，items 中包含 `content_sha256`，total/total_chunks 为筛选后数量，job_id 为当前 active 索引，document_version 为当前版本，`chunker` 为活动任务实际算法指纹（无索引时 null）。按 ordinal 稳定排序。

只展示原子发布成功的 active 索引；未索引时返回空 items、total=0，不回退到失败或运行中的半成品。重建期间仍显示原 active 索引，换版则旧索引立即失效。删除或跨库文档返回 404。分页 count 和 items 在文档共享锁内执行，避免发布切换时混页。响应中的规则、索引方式及关键词数量来自该 active 任务快照，可能与正在编辑的知识库设置不同。父子模式每项包含该父块的全部 `child_chunks`，关键词筛选仍按完整父块正文匹配。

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

| search_method  | 召回与最终基础分数                         | 外部 Embedding                                      |
| -------------- | ------------------------------------------ | --------------------------------------------------- |
| semantic       | pgvector cosine 截取到 [0,1]               | 需要                                                |
| full_text      | 归一化关键词覆盖分                         | 不调用，已有索引也不要求当前 Embedding profile 匹配 |
| hybrid         | 两路各自取 Top-N 并集，再计算归一化权重和  | 需要                                                |
| inverted_index | 仅匹配已保存关键词，按查询词权重覆盖归一化 | 不调用                                              |

中文使用重叠二元词，ASCII 单词/数字/编码保持完整，`- _ . /` 属于编码内部；查询大小写归一化、去重，最多 64 个词。编码需匹配完整边界，`WO-001` 不会匹配 `WO-0019`。词覆盖权重中 ASCII 完整词为 4，中文二元词为 1，匹配权重和除以总权重得到 keyword_score。这是可解释的插件免费基线，避免 PostgreSQL `simple` 分词器不能切分中文的问题；并未宣称实现中文语言学分词或 BM25。当前在权限过滤后的 active 块上精确计算，没有增加插件与向量近似索引；大规模语料优化需另行压测。

经济模式在切片时本地提取最多 `keyword_number` 个关键词，以文档内 TF/IDF、完整含数字编码提升和停用词过滤排序；存入 `keywords` 并建立 PostgreSQL GIN 索引。检索使用关键词数组重叠筛选，计算查询关键词覆盖分，不扫描全文计算向量。它与高质量 `full_text` 的全文词匹配是不同路径；关键词预算可能丢掉低权重词，须按业务样例调参。经济模式无论临时请求指定什么检索/重排方式，均强制倒排且不调用 Embedding/Rerank，`diagnostics.config` 返回真实生效值。

两路各自按父块的最高子块分选 Top-N，`N=max(top_k*3,15)`；合并后保留前 N 个父块，先各取一个最佳子块，再补充其他子块，最多 60 个候选叶块送入精排，避免一个大父块独占预算。通用模式叶块就是自身。阈值作用于归并后的最终 score，最后截取 top_k。例如 hybrid 权重 0.7/0.3、纯关键词命中而向量零分时 score=0.3，会被默认 0.45 阈值过滤；编码场景可以提高关键词权重或降低/关闭阈值，后台应展示这些配置的实际效果。

来源原字段不变，增加 `vector_score`、`keyword_score`、`rerank_score`（未使用维度为 null），及 `search_method`、`keywords`、`child_hits`。父子模式来源正文为完整父块，各维分数跟随最高分子块，精排也只发送子块正文。引用和来源 URL 指向父块，来源接口返回相同完整上下文和关键词。citation_id、版本、source URL 的授权和失效规则不变。

## 可选 Rerank

部署 API 与 mcp-knowledge 同时注入以下服务端变量：

```text
EAP_RERANK_BASE_URL=https://api.siliconflow.cn/v1
EAP_RERANK_MODEL=BAAI/bge-reranker-v2-m3
EAP_RERANK_API_KEY=<仅本机填写，不提交>
```

请求 `/rerank` 发送 model/query/documents/top_n/return_documents=false，验证返回 results 的 index 唯一且齐全、relevance_score 为 [0,1] 有限值。HTTPS、禁重定向、网络阶段 30 秒/整体 35 秒超时、响应 1 MiB 上限；最多 60 段、每段 4000 字符。

`retrieval_config.reranking_model_id` 指定模型库 ID 时，使用该模型当前版本的端点、模型名和加密凭据；调用前后复核启用状态。旧 `reranking_model` 支持模型库 ID/唯一名称，保存时归一化到 ID。无绑定则使用上述环境变量；旧名字在目录无匹配时保留旧部署模型名校验。重名报 `knowledge_model_ambiguous`，显式 ID 不存在或停用报 `rerank_model_unavailable`，不会静默切换环境模型。模型库端点沿用 HTTPS 与域名白名单校验，浏览器不能指定任意 URL；密钥只在服务端解密。Compose 中 API 和独立知识 MCP 共享 `EAP_MODEL_ALLOWED_HOSTS`，自定义模型域名需在部署白名单中明确允许。

协议依据：[硅基流动创建重排序请求](https://api-docs.siliconflow.cn/docs/api/rerank-post)。其他服务需兼容同一请求和 results/index/relevance_score 格式。

只有 `reranking_enable=true` 且 `reranking_mode="reranking_model"` 才调用精排。召回测试显式选 reranking_mode 且没传 enable 时，会自动设置对应 enable；持久化设置请同时保存两项。Rerank 成功则 score 使用 rerank_score，基础维度分数仍保留。未配置、模型未部署、服务错误、超时或响应不合法均保留基础排序，**明确记录降级原因**。

SearchResult 增加：

```json
{
  "diagnostics": [
    {
      "knowledge_base_id": "kb-id",
      "indexing_technique": "high_quality",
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

检索前固定可见文档**及版本/任务**；Embedding 后重载当前身份、Agent 授权、知识库绑定和文档有效版本；外部 Rerank 前后再复核；返回前最后核对版本。期间新增授权不会扩大初始集合，撤权、删除、重建、换版均剔除旧结果。只会将调用时仍获授权的内容发送至配置好的 Rerank 服务。全文检索也执行相同的权限复核，独立来源 URL 沿用实时权限检查。

迁移 `0020_knowledge_configuration` 为 knowledge_bases 增加两个 JSONB 对象，为 index_jobs 增加可空的配置快照；旧行保留旧偏移与任务信息。`0021_knowledge_index_modes` 增加索引方式/模型引用快照、关键词数组与 GIN、租户复合键的子块表，父块向量允许为空。模型引用使用外键保护，已被知识库或历史索引引用的模型可停用而不能删除。

`0021` downgrade 明确使经济/父子派生索引失效、清除其 active 指针和派生块，保留原文、版本、授权与模型；已保存的 `inverted_index` 配置转为旧版可读的 `full_text`。运行中通用高质量任务的未完成空向量也会清理，原已发布通用高质量索引继续保留。随后可重新升级并重建索引。此行为已在有数据的隔离库验证；回退涉及派生数据丢弃，不可直接作为生产数据恢复方案。

验收命令和结果在 docs/progress.md 随交付更新；真实企业文档与标准问题集仍待负责人提供，工程样例检索不能替代业务质量验收。
