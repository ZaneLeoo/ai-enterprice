# DSH 侧栏与内置工具参考评审

日期：2026-11-12。发现与补充阶段：Phase 4/5 后续办公文件试用（IMP-049）。状态：源码评审和交互设计稿完成，待负责人选择后实施；本记录不表示相关能力已接入。

2026-11-12 后续：负责人已确认推荐顺序并选择「轻量预览面板」，实施记录为 IMP-050。统一文件/网页/引用面板、集成 PDF 阅读器及首批提问/任务清单工具见 [资料面板](workspace-panel.md)、[交互工具](interaction-tools.md) 和 [当前进度](progress.md)。下文保留当时评审范围与验证，不把后续候选工具都列为已实现。

负责人要求先提供统一侧栏设计，并指定本地 `C:/Dylan/AI/deepseek-harness` 作为参考。评审版本为 `0.2.2-rc.2`，commit `e8f7b93a34`。只读检查源码、文档和现有测试，没有安装或运行 DSH，也没有改动 EAP Chat/API、部署配置或已有资源授权。

## 侧栏中适合借鉴的设计

- **统一工作区与内容渲染分离**：DSH 的 `ui-sidebar-right` 管理打开、定位、关闭、布局和会话归属；`ui-sidebar-documentpreview` 单独登记各种文件阅读器；网页、终端和文件树是其他内容提供方。
- **稳定的资源身份**：打开同一资源默认定位已有页签；文件名相同但地址或会话不同的资源保持独立。EAP 应以 Session、Artifact ID 和版本，或来源资源 ID 识别内容，不能以文件名或原始下载 URL 作为唯一身份。
- **保留查看状态**：每个会话维护自己的打开资料、选中项和阅读位置；布局恢复不自动取得文件权限。EAP 如增加浏览器持久状态，应按租户、用户、会话分区，只保存资源标识和视图参数，读取内容仍重新鉴权。
- **工具栏分层**：页签栏只负责内容导航、放大还原、关闭；翻页、缩放、下载等属于阅读器。切换布局不应丢失当前查看位置。
- **按需加载和生命周期清理**：PDF、Excel 解析器不进入首屏主包；关闭或替换资料时取消过期请求，终止解析 Worker，释放 Blob 和渲染资源。

DSH 的通用 docking engine 不依赖 Cordis 的运行逻辑，但其产品侧栏、预览器及服务接入大量使用 Cordis slots、资源和 Remote API；不能作为 assistant-ui 组件直接替换 EAP。首版继续优先组合 assistant-ui 官方 Canvas/Web Preview/File 等可用元素、shadcn/Radix 页签和分栏，以及独立文件阅读器。暂不增加拖放浮窗、双面板拆分和布局撤销历史。

## 各类预览的真实实现与取舍

| 内容                   | DSH 的实现                                                        | EAP 建议                                                                               |
| ---------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| PDF                    | PDF.js、可选择文本层、懒加载页面、独立 Worker                     | 用集成阅读器替换浏览器原生 PDF 外观；PDF.js 封装和 EmbedPDF 均可评估，设计稿不冻结引擎 |
| Word / PPT             | LibreOffice Kit 转 PDF，再使用 PDF 阅读器                         | 复用已有沙箱生成的 PDF，不在 API 进程增加原生 Office 解析引擎                          |
| Excel / CSV            | FortuneSheet 只读网格；ExcelJS / SheetJS / PapaParse；解析 Worker | 可作为后续专用表格阅读器。首版已有 PDF 预览和 XLSX 原件下载继续可用                    |
| Markdown / 文本 / 图片 | 各自独立 renderer，文本分页，图片独立 Blob                        | 按实际附件需求逐项接入，保留只读和资源大小限制                                         |
| 网页                   | Web 端 iframe，桌面端 Electron webview                            | Web 端保留原网页入口；来源正文可用阅读视图。网页禁止嵌入时不承诺可强行显示             |
| Computer Use           | 与浏览器预览、侧栏分别实现                                        | 按负责人决定暂缓，本次不接入                                                           |

DSH 的表格查看器显示已保存的公式结果，不重新计算，也不显示图表、绘图和部分高级格式；它不是完整 Office 在线编辑器。网页侧栏本身也不提供模型浏览器自动化。

## 工具借鉴清单

| 能力                                    | 已核查的 DSH 行为                                                   | EAP 现状与建议                                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `ask_user_question`                     | 结构化问题、选项、自由补充、取消；另有可选超时等待                  | 优先候选。复用 LangGraph 暂停/恢复基础，但与现有写工具确认区分；超时不能视为用户同意                                                   |
| `todo_write`                            | 会话归属、完整列表替换、pending / in_progress / completed、事件回放 | 优先候选。评估复用现有 LangChain TodoListMiddleware，再接工具治理和 assistant-ui Todo/Plan 展示；模型计划状态不能冒充 Worker 实测进度  |
| `office_render`                         | 按页或工作表区域返回图片给模型，执行前验证当前模型支持图片输入      | 适合以后做文件视觉检查；当前生成任务已有程序/文件校验与首张缩略图，但尚无通用模型读页闭环。需先打通授权文件输入与模型图片协议          |
| `office_convert`                        | 创建格式转换结果，源文件不变                                        | 可把现有沙箱转换能力扩展为受管工具，输入 Artifact ID，输出新产物；不向模型返回宿主路径                                                 |
| `office_recalculate`                    | 工作簿公式重算                                                      | EAP 已在 XLSX 生成沙箱自动执行 LibreOffice 重算，不必只为同名能力再造入口；有独立上传文件重算需求时再开放工具                          |
| 文件交付 `present`                      | 声明现有文件路径，成功后记录 deliverables/presented                 | EAP 已有不可变产物、版本和授权下载；保留现有服务。DSH 的 present 与 EAP 的 Generative UI present 含义不同，不复用此工具名              |
| `web_search` / `web_fetch`              | 供应商接口与工具契约分离、真实来源元数据、可批量查询                | EAP 已具备搜索/读取和来源卡片。可借鉴独立 Provider、能力就绪检查及批量查询；不需要整体替换                                             |
| 大输出按需读取（spill）                 | 限制上下文内输出，保存完整结果，返回可继续读取的定位符              | 适合后续长网页/MCP结果。应先持久化完整授权结果再裁剪，并提供受控分页/搜索接口；仅把内容截断不能称为可恢复读取                          |
| `compaction-basic`                      | 按模型上下文阈值摘要旧历史、保留近期内容、超限恢复                  | 后续运行能力。当前 EAP 明确排除了 SummarizationMiddleware，Run 历史限制为12轮/24000字符；需要计量、摘要持久化和引用/权限回归后单独实施 |
| goal / schedule / subagent / 通用 shell | 持久目标、定时唤醒、多 Agent、任意开发工作流                        | 作为后续独立需求评估，不因参考 DSH 自动开放；当前通用代码执行与 Computer Use 范围保持既定约束                                          |

DSH 的 Office Skill 按需加载后才声明 Office 工具，值得借鉴“目录说明与完整格式知识分离”的思路。EAP 当前的办公格式 Skill 随内置工具发布且只进入文件生成子任务，符合负责人要求；不需要迁入后台 Skill 管理或为普通问答常驻完整说明。

## 本轮设计与验证

提供两个可交互方案：

- **页签式工作区**：文档、网页、引用保持独立查看入口，适合反复对照资料。
- **轻量预览面板**：文件/网页/引用分类入口，列表进入单项预览，适合资料较少的会话。

设计稿使用示例资料，演示文件预览、页码/缩略图、引用上下文、放大还原和关闭重开。它不是已安装官方组件的生产页面，也不执行真实下载、网页请求或模型消息。正式实施继续使用官方现有组件，EAP 只补资源适配与权限/状态连接。

对设计稿执行独立 Chromium 检查：两方案切换内容、分页、引用上下文、缩略图、放大/还原、关闭/重开、文件列表返回均通过；1024、736、390、320 宽度未发现按钮横向越界，页面无脚本异常，并人工检查截图。该检查只验证设计稿交互和排版，不是 EAP 新功能 E2E 或 DSH 运行验收。

仓库完整 `pnpm check` 通过：前端 Vitest 25 项、后端 pytest 343 项，以及 ESLint、Prettier、TypeScript、Ruff、Pyright 检查均通过；`git diff --check` 通过。本轮只提交本评审与进度文档。

## 源码入口

路径相对本地 DSH 仓库：

- `packages/client/ui-sidebar-right/src/client/tab-registry.ts`、`service.ts`、`persistence.ts`：资源注册、去重导航与布局状态。
- `packages/client/ui-sidebar-documentpreview/src/client/document/registry.ts`：文件阅读器登记。
- `packages/client/ui-sidebar-documentpreview/src/client/pdf/`、`excel/`：PDF.js、表格解析和清理。
- `packages/document/tool-office/src/index.ts`：Office 工具、Skill 激活、视觉模型能力检查。
- `packages/deliverables/tool-present/src/index.ts`：文件交付声明。
- `packages/interaction/tool-ask-user/src/index.ts`、`packages/todo/tool-todo/src/index.ts`：提问与待办。
- `packages/web/tool-web/`、`packages/spill/spill-policy/`、`packages/compaction/compaction-basic/`：网页、可恢复大输出和上下文压缩。

根许可证为 MIT，copyright 2026 DeepSeek；未来如复制实质源码需保留相应声明，PDF/表格等依赖继续遵循各自许可。本轮仅参考结构并制作 EAP 交互方案，没有移植 DSH 源码。
