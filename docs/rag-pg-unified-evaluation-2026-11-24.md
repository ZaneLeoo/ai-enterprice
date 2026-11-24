# 知识库去 Docling / LightRAG 统一 PostgreSQL 架构全量评估报告

日期：2026-11-24（Asia/Shanghai）。本报告为知识库重构阶段 6 的正式评测与收口文档，记录**移除 `apps/rag`（Docling + LightRAG）并统一至「原生解析 + 按需云端 VLM + PostgreSQL（pgvector HNSW + jieba tsvector GIN）+ Rerank」架构**前后的质量基准、三文档真实 Chat 闭环、性能与镜像/内存资源对比及移除后复验结果。

---

## 1. 背景与架构变更摘要

依据阶段 1 [LightRAG `naive` vs `mix` 对照报告](rag-graph-comparison-2026-11-23.md) 的客观数据（AC37 32 题上 `naive` 与 `mix` 均取得 32/32，但 `mix` 单次检索慢约 5.3–5.6 倍且每题固定多消耗 1 次 LLM 调用，入库耗时达数十至两百秒），负责人拍板彻底移除 Docling 与 LightRAG，并将文档解析与知识库检索统一收敛至 `apps/api` 与 PostgreSQL，不再维护独立重型 `apps/rag` 容器。

| 维度             | 旧架构（Docling + LightRAG）                                            | 新架构（原生直解 + 按需 VLM + PostgreSQL 统一检索）                                                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 服务拓扑         | 8 核心服务（含独立 `rag` 容器，4 GiB 限额）+ 可选 `sandbox-runner`      | **7 核心服务**（彻底删除 `apps/rag`、`infra/rag.Dockerfile` 与 `rag-data`/`rag-models` 卷）+ 可选 `sandbox-runner`                                                                                                                   |
| 核心镜像体积     | `eap/api:dev`（1.32 GB）+ **`eap/rag:dev`（4.95 GB）** = **6.27 GB**    | `eap/api:dev`（**1.32 GB**），**直接缩减 4.95 GB（-78.9%）**                                                                                                                                                                         |
| 关键依赖栈       | PyTorch、Docling、RapidOCR/ONNX、LightRAG、NanoVectorDB、NetworkX       | `pdfplumber==0.11.11`（MIT）、`pypdfium2`、`python-docx`/`openpyxl`/`python-pptx`、`jieba==0.42.1`（MIT），零 PyTorch / OCR / 图数据库 / PG C 扩展                                                                                   |
| 解析隔离方式     | `rag` 独立容器 CPU 子进程                                               | `worker` 内独立子进程隔离（POSIX `RLIMIT_AS=1536 MiB` + `180s` 超时强杀）                                                                                                                                                            |
| 扫描页处理       | 本地 CPU OCR（破坏表格/印章结构）                                       | 逐页文本覆盖率检测 + 按需云端 VLM 严格防幻觉 Markdown 转写（`temperature=0`）；无视觉模型时纯扫描件返回受控 422 引导，混合件保留电子页并告警                                                                                         |
| 检索与排序引擎   | LightRAG 文件存储（无原生余弦分数，无法对非 Rerank 路径做分数阈值过滤） | PostgreSQL 单库双路召回：**pgvector HNSW**（`m=16, ef_construction=64`，事务内 `SET LOCAL hnsw.iterative_scan = relaxed_order`）+ **无扩展 `jieba` + 原子工业编码 `tsvector` GIN** + 默认自动启用 **Rerank 精排** + 严格真实分数阈值 |
| 发布入库所需模型 | 文字分析模型（必填）+ Embedding（必填）+ 视觉模型（可选）               | **取消文字分析模型**；仅需 Embedding（必填）+ 视觉模型（可选）+ Rerank（可选，目录有启用模型时默认自动开启）                                                                                                                         |

---

## 2. 硬门槛 #1：AC37 32 题黄金基准全量验收

### 2.1 实验口径与控制变量

- **测试文档**：15 页工业维修手册 `AC37-maintenance-manual.pdf`（含参数表、合并单元格维护表、跨页故障步骤、5 张图片/示意图、第 12 页纯扫描件维修记录 `SR-026`、跨页 30 项备件长表及版本差异说明）。
- **入库配置**：知识库 `阶段4PG统一检索复测`（ID `6f5c1aa9-a46e-4a99-ae51-1ad3a8c92963`），解析器 `hybrid-pdfplumber-vlm`（14 电子页原生直解 + 5 张内嵌图 VLM 描述 + 第 12 页扫描页 VLM 转写，视觉模型 `zai-org/GLM-5.3-Flash`），分段上限 `600` 字符，指纹 `:v7:`（支持超长表按行切分并自动重复两行表头），生成 **53 个分段**并写入 `engine='postgres'`（含标题上下文增强向量、原子工业编码与中文分词 `search_tsv`）。
- **评测题集与评分**：沿用全部 **32 道标准题**（10 类题型）与相同 `ANSWER_INSTRUCTIONS` 和 `grading.py`；回答模型采用 `硅基流动 · DeepSeek-V4.1-Flash`（`temperature=0`，关闭深度思考），检索采用 EAP 默认参数 **`top_k=5`、`search_method="hybrid"`、自动启用 `Qwen3-Reranker-4B`、`Score >= 0.45`**，并对**全部 32 道题逐题完成人工复核**。
- **零旧服务依赖**：全过程监控 `eap-dev-rag-1` 日志，确认 `/prepare`、`/releases`、`/search` **调用次数均为 0**。

### 2.2 核心质量与延迟对照（对齐 EAP 默认 `top_k = 5`）

| 指标                                 | 旧 LightRAG `naive`（`top_k=5`） | 旧 LightRAG `mix`（`top_k=5`） | 新 PG 纯全文（`full_text`） | 新 PG 混合加权（`hybrid` 无精排） |       **新 PG 混合 + Rerank（默认）** |
| ------------------------------------ | -------------------------------: | -----------------------------: | --------------------------: | --------------------------------: | ------------------------------------: |
| 核心答案正确率（自动评分）           |                   32 / 32 (100%) |                 32 / 32 (100%) |                           — |                                 — |                    **32 / 32 (100%)** |
| 核心答案正确率（逐题人工复核）       |                   32 / 32 (100%) |                 32 / 32 (100%) |                           — |                                 — |          **32 / 32 (100%，0 假阳性)** |
| 有答案题来源页至少命中（29 题）      |                   29 / 29 (100%) |                 29 / 29 (100%) |                           — |                                 — |                    **29 / 29 (100%)** |
| 有答案题全部来源页命中（29 题）      |                   29 / 29 (100%) |                28 / 29 (96.6%) |                           — |                                 — |                   **28 / 29 (96.6%)** |
| 不可答题检索层直接拒答（3 题）       |                 依赖回答模型拒答 |               依赖回答模型拒答 |                           — |                                 — | **3 / 3（`hits=0, no_answer=True`）** |
| 检索阶段额外 LLM 调用（32 题）       |                             0 次 |         **32 次（+1.0 / 题）** |                    **0 次** |                          **0 次** |                              **0 次** |
| Rerank 生效 / 降级次数               |                            0 / — |                          0 / — |                       0 / — |                             0 / — |               **32 / 32（0 次降级）** |
| 单次检索平均耗时                     |                          0.228 s |                        1.271 s |                 **0.020 s** |                       **0.293 s** |    **1.237 s**（含远端 Embed+Rerank） |
| 单次检索中位 / P95 / 最大耗时        |          0.144 / 0.626 / 0.756 s |        1.224 / 2.167 / 2.481 s | **0.015 / 0.036 / 0.042 s** |       **0.284 / 0.332 / 0.459 s** |           **1.019 / 2.197 / 3.890 s** |
| AC37 发布入库耗时（Worker / 端到端） |    ~190–200 s（含图谱 LLM 抽取） |                     ~190–200 s |                           — |                                 — |  **3.05 s / 6.67 s（提速约 30–65×）** |

> **说明**：新架构在 PostgreSQL 侧的本地检索（HNSW + `search_tsv` GIN）仅耗时 **15–20 ms**；默认混合 + 精排模式的 `1.02–1.24 s` 耗时几乎全部来自远端 SiliconFlow `Qwen3-Embedding-4B` 与 `Qwen3-Reranker-4B` API 往返（与旧 `mix` 相当，但完全省去检索期 LLM 费用并获得可解释的真实相关性分数）。

### 2.3 分题型正确率与分数区分度

| 题型                                 |   题数 |  自动评分   | 逐题人工复核 | 备注                                                                        |
| ------------------------------------ | -----: | :---------: | :----------: | --------------------------------------------------------------------------- |
| 普通参数/扭矩/校准/端子表（`table`） |     10 |   10 / 10   | **10 / 10**  | 精准命中表格行与数值                                                        |
| 合并单元格表（`merged_table`）       |      3 |    3 / 3    |  **3 / 3**   | `pdfplumber` 几何纵向合并恢复完整                                           |
| 跨页维修步骤（`cross_page`）         |      2 |    2 / 2    |  **2 / 2**   | 跨页续表/步骤完整串联                                                       |
| 产品照片/气路图/分解图（`visual`）   |      6 |    6 / 6    |  **6 / 6**   | 全部 5 张原图与 VLM 描述准确命中                                            |
| 纯扫描件维修记录（`scan`）           |      3 |    3 / 3    |  **3 / 3**   | Q22/Q23/Q24 均精准命中第 12 页 `SR-026`（Top-1 分数 `0.9991–0.9997`）       |
| 跨页长备件表（`long_table`）         |      2 |    2 / 2    |  **2 / 2**   | `:v7:` 超长表按行切分并自动重复两行表头                                     |
| 正文固件版本（`text`）               |      1 |    1 / 1    |  **1 / 1**   | Q27 命中 `[1, 15]`，准确回答 `R3.2` 与旧版 `R2.8`                           |
| 新旧版本差异（`version`）            |      1 |    1 / 1    |  **1 / 1**   | 版本变更点完整准确                                                          |
| 采购数量总价计算（`calculation`）    |      1 |    1 / 1    |  **1 / 1**   | 数值提取与总价核算无误                                                      |
| 资料未提供拒答（`unanswerable`）     |      3 |    3 / 3    |  **3 / 3**   | Q30/Q31/Q32 全部在检索层被 `Score >= 0.45` 拦截（`hits=0, no_answer=True`） |
| **合计**                             | **32** | **32 / 32** | **32 / 32**  | **29 道有答案题 Top-1 精排分 `min=0.9822 / median=0.9997 / max=0.9999`**    |

### 2.4 逐题人工复核捕获并顺手修复的两项工程质量问题

1. **独立表格分段缺失章节标题导致 Q23 假阳性（已修复并复测闭环）**：
   - 首轮 32 题跑分中自动评分虽判 Q23 通过（回答出现 `0.21 MPa` 与 `0.03 MPa`），但人工逐题核查发现第 12 页扫描表独立切片（`ordinal=39`）正文内不含所属小节标题 `10 维修记录 SR-026（扫描附件）`，导致回答模型谨慎声明「未明确标注单号 SR-026」。
   - **修复**：在 `knowledge_processing.py` 向量化输入与 `knowledge_retrieval.py` Rerank 精排输入中自动前置 `source_metadata.heading`（内容已包含标题时不重复），并在 `KnowledgeSource.heading` 与 `mcp_knowledge._compact_source()` 同步透传标题。重跑全部 32 题后，Q23 精排升至 **`0.9997`** 并明确归属 `SR-026`，人工复核由 31/32 提升至 **32/32（0 假阳性）**。
2. **只读容器 `eap-dev-mcp-knowledge-1` 下 `jieba` 写 `/tmp` 缓存崩溃（已修复并加固单测）**：
   - 实时 Chat 浏览器联调发现 `mcp-knowledge` 容器开启 `read_only: true` 且无 `/tmp` 挂载时，标准 `jieba.initialize()` 调用 `tempfile.gettempdir()` 抛出 `FileNotFoundError`。
   - **修复**：在 `knowledge_keyword.py` 引入 `_InMemoryTokenizer(_jieba.Tokenizer)`，纯内存构建前缀词典、零磁盘读写，在不放宽容器只读安全基线的前提下彻底消除崩溃，并补齐单测（monkeypatch `tempfile.gettempdir` 抛 `FileNotFoundError` 验证通过）。

---

## 3. 硬门槛 #2：三文档真实闭环与 Chat 实时引用图片验证

在移除 `apps/rag` 前，新建知识库 `阶段6三文档PG闭环复测`（ID `0f9be271-8085-4829-899f-d80a63dc38d2`，默认混合检索 + 自动启用 `Qwen3-Reranker-4B`），上传并解析发布三份代表性企业文档，并绑定多知识库至 `通用Agent` v12 在真实 Chat 浏览器（`http://127.0.0.1:8081/`）完成端到端问答与右侧引用抽屉原图核验：

| 样本文件                           | 解析器               |        分段 / 图片        | 解析耗时（含 VLM） | PG 发布耗时 |   召回 Top-1 分数 | Chat 问答与引用验证                                                                                                                                                                                |
| ---------------------------------- | -------------------- | :-----------------------: | -----------------: | ----------: | ----------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QH-CNC-850运维手册_src.pdf`       | `native-pdfplumber`  |        9 段 / 2 图        |            33.12 s |  **2.91 s** | **0.9960–0.9996** | 完整回答冷却闭环流程、红线参数及跨页 `ERR-512`（`FL-40U`、`0.55 MPa`）与 `ERR-409`；点击引用 `引用 16` 打开右侧抽屉，HTTP 200 清晰渲染原图 `图 1：QH-CNC-850 主轴冷却闭环流程图`（`571×286.5 px`） |
| `员工差旅与费用报销制度_2026.docx` | `native-office-docx` | 7 段 / 1 图（0 重复表头） |            24.14 s |  **2.09 s** |        **0.9962** | 准确回答一/二/三线住宿限额（`650/850/1,200`、旺季 `+20%`）及三级审批流程图（A/B/C）                                                                                                                |
| `设备验收单_纯扫描件.pdf`          | `pdf-vlm`            |      3 段 / 2 扫描页      |            93.91 s |  **2.11 s** |        **0.9537** | 准确回答单号 `ACC-2026-11-8842`、总价 `186,500.00`（壹拾捌万陆仟伍佰元整）与验收人 `陈建国 (E0842)`                                                                                                |

全程 **0 次工具失败、0 次控制台报错、0 次 HTTP 4xx/5xx、0 次 `apps/rag` 调用**。

---

## 4. 移除 `apps/rag` 前后资源与镜像实测对比

完成硬门槛验收后，执行以下彻底清理并重建 `eap-dev`（`docker compose --profile sandbox up -d --build --remove-orphans --wait`）：

- 删除 `apps/rag/` 全部代码与依赖锁文件（净删减约 3,900+ 行）、`infra/rag.Dockerfile`、`apps/api/src/eap_api/knowledge_engine_retrieval.py`、`apps/api/tests/test_knowledge_engine.py`；
- 清理 `knowledge_engine.py`（移除 `call_engine` 与 `require_analysis` 死分支）、`config.py`（移除 `knowledge_rag_url` / `knowledge_rag_token`）、`compose.yaml`（移除 `rag` 服务、`rag-data` / `rag-models` 卷与注入环境变量）、`.env.example`、`scripts/init-env.ps1`、`scripts/check.mjs`、`scripts/verify-compose.ps1`；
- 新增可逆 Alembic 迁移 `0050_drop_legacy_release_columns` 删除 `knowledge_bases` 废弃列 `active_release_id`、`release_profile`、`release_models`，并同步清理 `KnowledgeBaseView`、`apps/admin/src/catalog.ts` 与 `@eap/contracts`。

### 4.1 实时容器内存占用对比（`docker stats --no-stream`）

| 容器服务                    |        移除前（9 容器，含 `rag`） | 移除后（8 容器，无 `rag`） | 变化说明                                   |
| --------------------------- | --------------------------------: | -------------------------: | ------------------------------------------ |
| **`eap-dev-rag-1`**         | **313.7 MiB**（解析峰值 2–4 GiB） |             **已彻底移除** | **节省 313.7 MiB 空闲 + 2–4 GiB 峰值内存** |
| `eap-dev-api-1`             |                         244.9 MiB |                  179.9 MiB | -65.0 MiB                                  |
| `eap-dev-postgres-1`        |                         164.9 MiB |                  172.4 MiB | +7.5 MiB（承载 HNSW 与 GIN 索引）          |
| `eap-dev-worker-1`          |                         163.2 MiB |                  163.6 MiB | 基本持平（解析子进程用后即销毁）           |
| `eap-dev-mcp-knowledge-1`   |                         106.9 MiB |                  108.8 MiB | 基本持平（内存 `jieba` 词典仅增 ~2 MiB）   |
| `eap-dev-sandbox-runner-1`  |                         16.43 MiB |                  17.09 MiB | 基本持平                                   |
| `eap-dev-chat-1`            |                         13.89 MiB |                  14.78 MiB | 基本持平                                   |
| `eap-dev-admin-1`           |                         13.91 MiB |                  14.25 MiB | 基本持平                                   |
| `eap-dev-redis-1`           |                         10.66 MiB |                  13.32 MiB | 基本持平                                   |
| **整套 EAP 栈空闲内存合计** |                  **~1,048.5 MiB** |             **~684.1 MiB** | **整体下降 ~364.4 MiB（-34.8%）**          |

### 4.2 核心构建镜像体积对比

| 镜像                                                   |      移除前 |             移除后 | 变化          |
| ------------------------------------------------------ | ----------: | -----------------: | ------------- |
| `eap/rag:dev`                                          | **4.95 GB** | **不再构建与分发** | **-4.95 GB**  |
| `eap/api:dev`（复用于 `api`/`worker`/`mcp-knowledge`） |     1.32 GB |            1.32 GB | 无新增体积    |
| `eap/postgres:dev`                                     |      424 MB |             424 MB | 无新增 C 扩展 |
| `eap/chat:dev` + `eap/admin:dev`                       |      217 MB |             217 MB | 无变化        |
| `eap/sandbox-runner:dev` + `eap/sandbox:dev`           |     2.06 GB |            2.06 GB | 无变化        |

### 4.3 移除后闭环复验结果

1. **`scripts/verify-compose.ps1`**：退出码 `0`，确认 7 核心服务 + `sandbox-runner` 共 8 个容器全部 `healthy`，`eap-dev-rag-1` 已不存在，卷仅保留 `postgres-data`、`redis-data`、`knowledge-data`，三端 HTTP 200 与 PG/Redis 连通通过。
2. **数据库与源码零残留核验**：`alembic_version = 0050_drop_legacy_release_columns`；`knowledge_bases` 不再包含 `active_release_id` / `release_profile` / `release_models`；全仓代码搜索（排除 `docs/` 与历史迁移）`apps/rag`、`call_engine`、`EAP_KNOWLEDGE_RAG`、`rag-data` 等旧符号 **0 残留**。
3. **移除 `rag` 后 `mcp-knowledge` 只读容器实时检索冒烟**：AC37 `SR-026` 压差查询返回 Top-1 **`0.9992`** 且透传 `heading="10 维修记录 SR-026（扫描附件）"`；三文档库 `ERR-512` 查询返回 Top-1 **`0.9985`**（`QH-CNC-850运维手册_src`）。
4. **全量质量门禁 `pnpm check`**：退出码 `0`（OpenAPI 契约一致、ESLint 0 警告、Prettier、TypeScript strict、Vitest **144 项**、桌面 **6 项**、Ruff、Pyright strict 0 错、API pytest **550 项**）。

---

## 5. 客观局限与后续计划

- **评测覆盖边界**：AC37 32 题与三文档样本属于单文档事实、表格、视觉与扫描件基准；对于超大规模（百万级切片）吞吐压测或跨数十份文档的多跳实体推理，后续需结合真实企业文档集继续校准阈值与索引参数。
- **下一阶段（阶段 7）**：待本阶段经评审验收后，按计划单独推进管理后台「AI 切片推荐」（结合 `PencilSparkles` 图标与样本分析生成推荐分隔符/长度/重叠/清洗规则）。
