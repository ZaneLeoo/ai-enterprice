# RAG 框架首轮基础评估

评估日期为 2026-11-16，时区为 Asia/Shanghai。EAP 基线为 `f74990c`。

本次目的是验证成熟框架能否承接文件解析、多模态处理和知识检索，并为 EAP 的上传、预览、入库工作台确定接入边界。当前交付为独立实验和结果记录，应用集成进入下一阶段评估。

第二轮已使用 15 页合成维修手册完成复杂表格、图片、扫描记录与 Linux 资源上限测试。补充结果见 [第二轮评估](rag-complex-manual-evaluation-2026-11-16.md)。

## 评估环境与源码

实验目录为 `C:\Dylan\AI\RAG\framework-evaluation-2026-11-16`。各仓库使用 shallow clone，测试依赖和源码版本记录在实验目录的 `results` 下。

| 项目                         | 本次版本                                   | 源码提交                                            |
| ---------------------------- | ------------------------------------------ | --------------------------------------------------- |
| Docling                      | docling-slim 2.150.1、docling-core 2.107.0 | `440492ac0d0e14952b32dda28fede7495611c899`          |
| LightRAG                     | 1.5.8 开发分支源码                         | `743d50591bbc624d296c27f2bc630564ac10baad`          |
| RAG-Anything                 | 1.4.5 开发分支源码                         | `eb7a670f724e59056b6a08f7016d753226a865ee`          |
| RAG-Anything 使用的 LightRAG | PyPI 1.4.16                                | 独立环境，依赖冻结见 `raganything-requirements.txt` |

机器使用 Windows、Python 3.12.7、16 个逻辑处理器、约 32 GB 内存。本轮解析使用 CPU，Docling 设置为 4 个线程。向量、图谱和文档状态使用实验目录下的 NanoVectorDB、NetworkX 和 JSON 文件。

三个环境分别位于 `.venv-docling`、`.venv-lightrag` 和 `.venv-raganything`。Docling 的布局、表格与 OCR 模型下载至实验目录的 `.cache/huggingface`。

RAG-Anything 当前元数据约束 `lightrag-hku<1.5`，同时声明 MinerU 3.x。此次显式选择 Docling 解析路径，使用 `--no-deps` 安装 RAG-Anything，再单独安装其实际使用的 LightRAG 1.4.16、Docling 和其他依赖。该安装方式没有验证 MinerU，不能计为 RAG-Anything 默认全量安装验收。

## 方案优先级与共同部署要求

以下按距离 EAP 上传、预览、入库和问答目标的完成程度排序。部署建议以 Linux 主机、Docker Compose、CPU 文档解析和外部文本/视觉/Embedding 服务为前提。此次实测环境为 Windows CPU，Linux 容器资源和吞吐量进入下一轮验证。

| 排名 | 方案                         | 部署要求                                                                                                                                 | 当前判断                                                           |
| ---- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1    | RAG-Anything + Docling       | 预计新增 1 个自建 RAG 服务容器，封装 SDK 并在容器内运行 Docling。CPU 可起步，模型缓存、解析资产和索引需要持久化。外部模型通过 API 调用。 | 本轮完整链路验证最充分，需要维护服务封装、依赖版本和任务状态映射。 |
| 2    | 新版 LightRAG + Docling 服务 | 预计新增 LightRAG 服务与 docling-serve 两个容器。Docling 可选 CPU 镜像。分别配置模型缓存、文件资产、索引存储和健康检查。                 | 服务边界清晰，完整服务、解析接口和生产存储需要实测。               |
| 3    | EAP 自建 RAG 接入 Docling    | 预计新增 Docling 解析容器或专用知识 Worker，索引与检索继续使用 EAP 的 PostgreSQL/pgvector。                                              | 基础设施增量较少，多模态切片、资产关联和证据组织需要应用开发。     |

各方案均可按同一 Compose 项目中的独立服务设计，EAP 通过内部网络调用。独立服务可分别限制解析并发、分配资源和升级版本。

使用外部模型 API 时，CPU Docling 解析可以起步。自托管视觉模型、Embedding 或重型解析模型的硬件需求，应按选定模型另行配置。

部署资源补充核对日期为 2026-11-16。前述 8 vCPU、16 GB 低并发预算偏保守，当前实测不足以将其作为起步配置。下一轮以整机 4 vCPU、8 GB 作为待测候选，条件为外部模型 API、单文档串行解析和少量并发检索。正式配置依据 Linux 容器峰值、处理耗时和 EAP 交互延迟确定。批量任务和更高并发另行测量扩容需求。

16:28 的 Docker 即时采样显示，当前 9 个 EAP 容器内存用量合计约 782.4 MiB。该数值为非受控负载下的单次采样，统计范围为 EAP 容器，Docker 虚拟机、宿主系统和独立 Docling 实验进程另计。Docling 首轮解析后的进程 RSS 约为 1.1 至 1.2 GiB。两者来自不同平台和统计方式，整机需求需要通过联合测试确定。采样证据保存于实验目录的 `results/eap-resource-snapshot.json`。

存储接入需要单独验证。LightRAG 的 PostgreSQL 图存储使用 Apache AGE，向量存储使用 pgvector。当前 EAP 的 `infra/postgres.Dockerfile` 构建了 pgvector，AGE 扩展尚需部署方案。下一轮应确定数据库扩展或图存储选择，并验证独立数据库/账号、workspace 与 EAP 租户边界的映射。现有本地 JSON 和 NetworkX 实验结果仅作为存储功能基线。

解析模型权重和文档资产纳入镜像/模型缓存与持久化卷管理。离线交付时，权重与 Python 依赖需要预先准备。

## 样本与真实服务

本轮使用四份解析样本。

- 合成两页中文 PDF，包含三行设备参数表、维护要求和一张三节点流程图。预期值包括 EAP-P200 最大压力 0.85 MPa、EAP-P300 维护周期 960 小时，以及网关缓存时间 36 小时。
- 将上述第一页栅格化得到的一页扫描 PDF。pypdf 的文本提取结果为空。
- Docling 仓库提供的两页 `picture_classification.pdf`。
- 工作区已有的电脑维修 Markdown，全文仅作解析检查，检索测试选取 KB-001 和 KB-002 两个条目。

样本 PDF 通过 ReportLab 创建并渲染检查。解析结果导出 JSON、Markdown、图片资产和独立 HTML，HTML 预览也已用 Chromium 截图检查。

真实调用复用 EAP 当前已配置的 DeepSeek、Qwen、Embedding 和视觉模型。配置通过运行中的 EAP 容器只读获取，凭据仅在实验进程内存中使用。实际调用包括 `deepseek-flash`、`Qwen/Qwen3.8-27B`、`Qwen/Qwen3-Embedding-4B` 和 `zai-org/GLM-5.3-Flash`。向量维度为 1024。

结果、日志和依赖快照共 83 个文件的凭据扫描未发现已配置密钥。实验使用独立存储，应用数据库只用于读取既有模型配置。

## Docling CPU 解析结果

| 样本              | 本次耗时  | 结果                                                                 |
| ----------------- | --------- | -------------------------------------------------------------------- |
| 两页中文设备手册  | 30.156 秒 | 含首次模型下载与初始化，识别 1 张表和 1 个流程图区域，保存页码与位置 |
| 一页扫描件        | 3.969 秒  | 识别表格、中文、设备编码和数值                                       |
| 两页上游图片样本  | 2.182 秒  | 提取 2 个图片区域                                                    |
| 电脑维修 Markdown | 0.522 秒  | 结构化解析成功                                                       |

设备手册与扫描件分别通过六项检查，即压力值、维护周期、表格行列、表头、报警代码和来源位置。样本表格保留了型号、MPa、kW 与小时的对应关系。

采样进程 RSS 为 1152.9 至 1211.9 MiB，约为 1.1 至 1.2 GiB。这是解析完成后的采样值，峰值内存与大文件吞吐量仍待测量。上述耗时只适用于本轮文档和本机环境。

读取现有 EAP 容器中的真实 `parse_document` 作解析对照，结果如下。

- 文本 PDF 提取成功，约 0.032 秒，能够提取 0.85 与 960。
- 返回字段为 `text`、`media_type` 和 `page_count`，表格结构和图像资产关联需要新的表示。
- 图中缓存时间没有进入当前文本结果。
- 扫描 PDF 返回 `document_no_text`。

本轮对 EAP 的对照范围为解析。现有检索与新框架的业务质量比较仍需统一评测集。

## LightRAG 1.5.8 SDK 结果

DeepSeek 和 Qwen 分别执行同一套流程，各通过九项检查。

1. 两份文档完成入库，文档状态为 processed。
2. 向量检索召回 EAP-P200 的压力证据。
3. mix 检索召回 EAP-P300 的维护周期证据。
4. mix 检索召回电脑黑屏的排查条目。
5. 返回结构化 references。
6. 返回图谱实体。
7. 同一存储根目录下两个 workspace 隔离。知识库 B 的冲突值 9.99 和专用标记未出现在知识库 A 返回的文档块中。
8. finalize 后重新建立 SDK 实例，原索引可检索。
9. 删除设备文档后，文档状态消失，后续向量检索结果不再包含设备文档。

| 文本模型         | 两份文档首次入库 | 整套检查   | 实际调用量                    |
| ---------------- | ---------------- | ---------- | ----------------------------- |
| deepseek-flash   | 12.795 秒        | 19.057 秒  | 7 次文本模型、26 次 Embedding |
| Qwen/Qwen3.8-27B | 94.990 秒        | 121.937 秒 | 7 次文本模型、23 次 Embedding |

调用量包括知识库 B 的冲突文档、检索、重开和删除检查。两个模型的输出和图谱规模有差异，耗时只作为首轮观察。

查询使用 `aquery_data`，证明可以取得证据后交给 EAP 的 Deep Agents 组织答案。当前结论覆盖 SDK 和本地文件存储。完整 REST 服务、多进程、PostgreSQL 后端、租户身份与 Agent 绑定的联合隔离，需要后续接入验证。

删除检查覆盖文档状态与向量召回。共享实体的图谱重建、并发删除和历史引用解析仍需单独验收。

## RAG-Anything 多模态结果

实际执行原 PDF 到 Docling、文本与表格处理、视觉描述、图谱与向量索引的完整链路。

解析输出含 16 个文本元素、1 个表格和 1 个图片元素。八项基础检查通过，包括文档状态、表格、图片、页码、图片落盘、两次证据召回与重复处理缓存。

首次完整处理约 54.944 秒，含两次检索和重复处理检查的整轮约 57.122 秒。该轮共调用 6 次文本模型、1 次视觉模型和 66 次 Embedding。启用了 `packed` 多模态图谱抽取，文本图谱抽取也在运行。需要按实际请求数和 token 评估成本。

复用持久化索引后，另行执行两次生成回答。

- 表格问题返回 EAP-P200 最大压力为 0.85 MPa，并给出原文件引用，约 3.089 秒。
- 启用视觉增强后，流程图问题正确返回“采集器 A → 网关 B → 分析服务 C”，并给出原文件引用，约 10.381 秒。

缓存时间可从 OCR 文字或图片周围文字中召回。该案例证明混合证据链路可用，图像检索模型的增益仍需独立评测。

## 已发现的接入问题

### 引擎版本需要分开选择

独立 RAG-Anything 使用 LightRAG 1.4.16，本次另测的是新版 LightRAG 1.5.8。两条路线的解析接入、依赖和任务生命周期不同，需要分别制定锁定版本与接入方式。

### 坐标和资产需要 EAP 统一表示

Docling 原始 JSON 保留 provenance 和边界框，但 RAG-Anything 当前转换出的 `content_list` 主要保留 `page_idx`、文本、表格与图片路径。要支持原文区域定位，EAP 应存储解析原始结果，并建立文档版本、元素 ID、页码、位置和资产的映射。

### 重复处理会增加重复文档状态

同一文档重复执行没有新增模型调用，但底层另建了一条 `failed` 状态记录，元数据 `is_duplicate=true`。EAP 需要在入库幂等处理或状态映射时识别此类记录，避免在界面中误显示为新的解析失败。

### Windows 图片路径需要规范化

Docling 导出的 JSON 包含 Windows 绝对图片路径，重新加载后可能被解析为 `c:` URL，直接导出 HTML 时图片无法加载。此次预览仅对本实验生成、且位于结果目录内的图片显式加载并嵌入，已验证显示正常。正式资产引用应使用平台资产 ID 与受控访问地址。

### 模型回调需要避免复制客户端对象

直接将持有 HTTP 客户端的实例绑定方法传入 SDK，会在配置深复制时触发 RLock 序列化错误。此次用普通异步函数闭包包装回调后，两条路线都运行成功。

### 存储与版本发布还需要接入验证

当前 workspace 实验使用本地文件。新版 SDK 在 Windows 上提示配置锚点缺少共享文件锁。Linux 服务部署、数据库后端、多个进程与 EAP 已发布索引版本的切换需要进一步验证。

## 建议的后续顺序

1. 用包含中文扫描件、复杂表格和实际图片的代表文件扩充样本，并维护标准问题与证据位置。
2. 选定 LightRAG 新版原生多模态服务或独立 RAG-Anything 路线，验证完整服务接口、Docling 服务接入和存储部署。
3. 建设 EAP 知识引擎适配层，集中转换任务状态、文档版本、知识库查询范围与证据。
4. 接入上传、自动处理、原文与解析对照预览、确认入库和试问。
5. 针对图片与图表检索失败案例，再评估 Vision Embedding 的实际收益。

首轮结果支持继续验证成熟引擎接入。业务准确率、大规模吞吐量、并发一致性、历史数据迁移和生产部署进入后续验收范围。

## 复现与证据

实验脚本位于 `C:\Dylan\AI\RAG\framework-evaluation-2026-11-16`。

```powershell
Set-Location C:\Dylan\AI\RAG\framework-evaluation-2026-11-16
$env:PYTHONUTF8 = '1'

& .venv-docling\Scripts\python.exe test_docling.py
& .venv-lightrag\Scripts\python.exe probe_providers.py
& .venv-lightrag\Scripts\python.exe test_eap_baseline.py
& .venv-lightrag\Scripts\python.exe test_lightrag.py
& .venv-raganything\Scripts\python.exe test_raganything.py
& .venv-raganything\Scripts\python.exe verify_answers.py
& .venv-docling\Scripts\python.exe summarize.py
```

真实服务测试会使用当前 EAP 配置，执行前应确认模型余额和容器可用。首次运行另需安装脚本所需的各环境依赖。环境完整快照见 `results/*-requirements.txt`，源码 SHA 见 `results/manifest.json`。

主要证据包含以下文件。

- `results/docling-summary.json` 与 `results/eap-baseline.json`。
- `results/lightrag-summary.json`。
- `results/raganything-summary.json` 与 `results/generated-answers.json`。
- `results/docling/equipment-manual/preview.html` 与 `results/preview-screenshot.png`。
- `results/manifest.json`、各框架运行日志及依赖快照。
