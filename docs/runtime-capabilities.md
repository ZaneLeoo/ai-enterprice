# Phase 1 Runtime 能力核查

2026-11-19 补充。已核查当前 `deepagents==0.7.34` 中的 `FilesystemBackend` 和 `LocalShellBackend`，文件工具访问运行进程所在的文件系统。桌面方案建议在现有 Run Worker 执行 Agent，通过拟新增的任务通道调用 Electron 主进程里的本机文件工具。后端沿用 Agent 发布、版本解析和模型配置。[桌面端与本地工作区方案](desktop-workspace-design.md)

2026-11-20 更新。角色维护人员分组。新建聊天必须指定本租户的已发布 Agent，模型修订和工具版本固定在 Run 快照。工具与 Skill 来自 Agent 发布配置。当前边界见 [身份与 Agent 使用模型](identity-and-permissions.md) 和 [Run API](run-api.md)。以下阶段记录保留当时的核查结论。

2026-11-12补充（IMP-050）：新增受注册表和精确资源授权管理的 `ask_user_question` 与 `write_todos`。提问由产品表 `user_questions` 保存决定，LangGraph interrupt 真正暂停原运行，回答后在同一 Checkpoint Thread 恢复；取消、过期、重启和重复提交有独立控制。任务清单复用 LangChain TodoListMiddleware 的状态/提示能力，工具实现与版本仍由 EAP 注册表唯一提供，后续 Run 从同会话持久化状态加载。两者是受管交互/会话状态效果，不开放任意业务写操作。详见 [交互工具](interaction-tools.md)，下文阶段历史不作为当前未实现判断。

2026-11-11补充：负责人已授权内置Office文件生成，新增三个文件工具在内部调用独立Docker执行Provider，模型代码只在一次性无网络任务容器中运行。普通Harness的execute/宿主文件/子Agent仍禁用；上传Skill脚本仍不执行。内部Office Skill随工具和镜像发布，不进入control_skills。完整边界与验证见 [办公文件](office-artifacts.md)，下文保留原阶段核查记录。

Phase 2 更新：已接入 Deep Agents 官方 SkillsMiddleware，说明与参考资料从已绑定版本装入 StateBackend，按需读取。平台仅允许 `read_file` 访问这些精确路径，不挂载宿主文件系统，不开放目录枚举、写入或脚本执行。Harness Profile 的排除集合会在进程内累加合并，因此保持固定基础集合；每个 Run 的工具与路径范围由独立执行白名单控制。下文保留 Phase 1 核查历史。

已发布 Agent 的模型/Skill/Tool 版本在新建 Run 的事务中固定；每次模型与工具调度边界重查资源状态。登记 MCP 在同一协议连接内先核对远端 Schema，再次检查开关后调用，接口漂移会拒绝执行。旧的无状态开发入口在启用数据库聊天时关闭。当前固定演示身份不代表 Phase 3 企业授权已完成。

核查日期：2026-11-06。锁定 `deepagents==0.7.34`、`langchain-deepseek==1.1.1`，其余精确依赖见 `apps/api/uv.lock`。
依据是该版本已安装源码和通过真实 graph 执行的回归测试；升级后必须重新核查，不以旧测试推断新版本安全边界。

## 当前入口

`agent_runtime.py` 调用 `create_deep_agent`，模型/工具循环由 Deep Agents 和 LangGraph 执行。
DeepSeek 使用 `ChatDeepSeek` 保留供应商消息协议，通用兼容服务使用 `ChatOpenAI`；模型 ID 和凭据只从服务端配置获取。
初始默认限制是每次最多 6 次模型调用、64 个图执行步、60 秒总等待、单次模型输出 2048 token。
模型网络超时沿用 `EAP_MODEL_TIMEOUT_SECONDS`；HTTP 不自动重试或跳转。

图步数不是模型调用次数，两者分别限制。模型调用次数统计不含供应商内部推理步骤。
超时取消当前 Python 异步调用和后续调度，不保证远端模型服务即时停止计费。
宿主环境即使存在 LangSmith 配置，也通过 `tracing_context(enabled=False)` 禁止本入口自动导出企业提示词和回复。

## 能力清单与处理

| 默认/可选能力                                                          | 当前处理                                                                        | 原因与验证                                                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| general-purpose 子 Agent、`task`                                       | Harness Profile 显式 `enabled=False`，不提供自定义子 Agent，`task` 也在排除列表 | 仅传入 `subagents=[]` 不会关闭自动生成的默认子 Agent                                                                        |
| `ls`、`read_file`、`write_file`、`edit_file`、`delete`、`glob`、`grep` | 不向模型开放，执行入口白名单拒绝                                                | FilesystemMiddleware 必须保留 `read_file` 支撑项，不能直接传空列表；配置仅保留该支撑项后，再由 profile 和平台白名单禁止调用 |
| `execute`                                                              | 不开放；无执行 Backend                                                          | 使用 `StateBackend`，未连接 FilesystemBackend、Sandbox 或宿主路径                                                           |
| 自动摘要/文件溢出                                                      | 暂时关闭 SummarizationMiddleware                                                | 会话使用最近最多 12 轮、24000 字符的成功对话作为上下文；避免隐藏模型调用、文件写入及计数偏差，完整历史仍保存                |
| Skills、Memory                                                         | 本任务未配置                                                                    | 后续受控读取 Skill 说明和参考资料需单独授权；不等于任意宿主文件读取                                                         |
| 异步子 Agent、远端 Agent 部署                                          | 未配置                                                                          | 当前单 Agent                                                                                                                |
| provider 扩展 middleware 与未来新增工具                                | 平台白名单默认拒绝未知工具                                                      | 模型请求过滤与工具执行检查同时生效；不能只依赖 prompt 或隐藏 Schema                                                         |
| 业务工具                                                               | 仅时间、计算器及 Mock MES 工单查询                                              | 仅由服务器注册明确允许的只读工具；请求体不允许指定工具或覆盖系统提示词                                                      |

Harness Profile 属于该版本的公开 beta API，注册是进程级别。当前单模型策略由代码固定，不能从 HTTP 请求修改。
后续多模型/多 Agent 配置需避免把租户策略写入全局 profile，并保持每个运行独立的工具白名单。

## 已执行验证

- 真实 DeepSeek 简单文本调用通过；真实 Deep Agents 调用返回中文回复，模型调用 1 次。
- 离线 HTTP 响应驱动真实 graph，验证模型收到的工具列表为空。
- 模型伪造 `read_file` 调用时没有触达 Backend，收到受控工具拒绝结果。
- 连续工具调用触发模型次数/图步数限制，返回失败状态，不伪装正常回复。
- 1 秒总超时取消进行中的模型请求；认证错误无重试、无原始错误回显。
- 独立 API 请求之间不继承聊天历史；生产环境不注册临时调试入口。

Session/Run/SSE 验收见 [Phase 1 验收记录](phase-1-acceptance.md)。V2 扩展候选见 `requirements/EAP_V2_Extension_Plan.md`。
