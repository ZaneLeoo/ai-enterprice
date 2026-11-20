# Phase 2 控制平面接口

当前仅限本地/测试环境。前缀 `/api/v1/admin`，除 session/login 外需要后台登录 Cookie；非只读请求检查 Origin。前端通过自己的同源代理访问，Chat 代理不开放管理路径。具体字段和验证上限见运行中 API 的 `/openapi.json`。

后台使用一个本机初始化的管理员，不代表企业用户/角色权限系统。Cookie 为 HttpOnly、SameSite=Strict，8 小时到期；服务重启后登录失效。无默认密码。

| 方法与路径                                               | 用途                                      |
| -------------------------------------------------------- | ----------------------------------------- |
| GET /session                                             | 是否已初始化、当前管理员名                |
| POST /login                                              | `username`、`password`，成功设置 Cookie   |
| POST /logout                                             | 撤销会话并清 Cookie，204                  |
| GET/POST /models                                         | 模型列表、新建                            |
| GET/PUT/DELETE /models/{id}                              | 查看、保存、删除未引用模型                |
| POST /models/import-local                                | 将本机模型配置加密登记到模型库            |
| POST /models/{id}/test                                   | 用已存凭据测试真实模型连接                |
| GET/POST /agents                                         | Agent 列表、新建草稿                      |
| GET/PUT/DELETE /agents/{id}                              | 查看、保存草稿/状态、删除从未发布的 Agent |
| PATCH /agents/{id}/metadata                              | 原子更新草稿名称和简介                    |
| POST /agents/{id}/publish                                | 新增不可变发布版本                        |
| GET /agents/{id}/versions                                | 发布历史，含绑定模型修订                  |
| POST /agents/{id}/activate/{version}                     | 切换生效版本，保留草稿与历史              |
| GET/POST /skills                                         | Skill 列表、上传 ZIP                      |
| GET/PATCH /skills/{id}                                   | 查看、设置 `enabled`                      |
| GET/POST /skills/{id}/versions                           | 历史、上传新版本                          |
| GET /skills/{id}/versions/{version}                      | 指定版本文档及工具引用                    |
| GET /tools                                               | 统一工具列表，来源仅 builtin/mcp          |
| GET/PATCH /tools/{id}                                    | 查看、更新显示名称/备注/启用状态          |
| GET /tools/{id}/versions                                 | Schema 与实现契约历史                     |
| GET/POST /mcp-servers                                    | MCP 列表、注册连接                        |
| GET/PUT /mcp-servers/{id}                                | 查看、更新连接和状态                      |
| POST /mcp-servers/{id}/test                              | 只检查连接和发现，不变更目录              |
| POST /mcp-servers/{id}/sync                              | 发现工具、记录待确认版本与移除            |
| GET /mcp-servers/{id}/changes                            | 已确认/发现 Schema 及受影响绑定           |
| POST /mcp-servers/{id}/tools/{tool_id}/confirm/{version} | 确认仍被远端发现的版本                    |

模型写入使用 `display_name`、`enabled`、`config`、可选 `api_key`。config 包含 base_url、provider、model_name、thinking、timeout_seconds、probe_max_tokens、temperature。新建必须提供 Key；编辑留空保留。连接地址/供应商变更需重新输入 Key。响应只有 `has_key`，不返回 Key 或密文。配置或 Key 改动产生独立修订，已发布 Agent 继续引用原修订。

Agent 写入使用 `enabled`、`draft`。draft 包括 name、description、prompt、model_id、limits、tools、skills；两类绑定均为 `{ "id": "...", "version": 1 }` 数组。limits 包含模型调用次数、图步数、总超时和输出上限。保存草稿不影响发布版本。发布/回退都校验资源有效性、工具名称冲突及 Skill 工具依赖；Skill 的工具引用必须包含在 Agent 显式绑定范围内。

Agent 卡片的编辑信息调用 `PATCH /agents/{id}/metadata`，仅接受 `name` 和 `description`，通过 JSONB 合并原子更新这两个草稿字段。工具、Skill、知识库、模型及提示词等绑定由编排工作台保存。名称与简介随下一次发布进入运行快照。

## 管理列表分页

Agent、工具、MCP、Skill 和知识库列表接受 `page`、`page_size`、`keyword`、`enabled`。提供 `page` 时，查询在 PostgreSQL 中进行筛选、总数统计和 LIMIT/OFFSET 分页，返回 `items`、`total`、`page`、`page_size`。页码从 1 开始，最大 1,000,000，页大小默认 9、上限 100。请求页超出结果范围时返回最后一页，空结果返回第 1 页。省略 `page` 时返回数组，供 Agent 编排的资源选择器加载目录。

额外筛选包括 Agent 的 `status=published|draft`、工具的 `source=builtin|mcp`，以及知识库的 `indexing_technique=high_quality|economical`。关键字最多 200 字符，根据名称、说明或资源标识查询。MCP 响应仅含 `has_token`，分页查询同样经过公开响应模型过滤。

Admin 资源卡片默认每页 20 条，提供 20、50、100 条页大小，显式向接口传入 `page_size`。搜索、筛选和切换页大小从第 1 页开始。当前页面与资源列表条件保存在 URL，支持刷新和浏览器前进后退。身份列表分页和批量删除见 [身份与权限模型](identity-and-permissions.md)。

Skill 上传为 multipart：`file` ZIP、`tools` JSON 数组。仅接受 SKILL.md 与 UTF-8 参考资料，拒绝脚本、链接、目录越界和超限包；文本保存到数据库，不解压到宿主目录。新版本保持相同 name。旧版本文档保留，运行时通过官方 SkillsMiddleware 按需读取，只开放该 Run 绑定版本的具体路径。

工具更新必须包含 `display_name`、`enabled`，可附 `notes`。Builtin 从代码登记，MCP 工具经发现和 Schema 版本确认后启用并绑定到 Agent。工具直接按该 Agent 的配置执行，接口字段包含来源、名称、说明、启停和版本。参数、连接和运行事件遵循 Run 契约。

MCP 连接使用 `display_name`、`url`、`enabled`、可选 `token` 和 `clear_token`。响应只返回 `has_token`。外部地址必须在部署的精确 HTTPS 端点白名单内，传输使用官方 SDK Streamable HTTP；内置 Mock MES 是固定 HTTP 例外。地址/凭据变更增加连接版本，原工具绑定失效，需要刷新、确认、重绑和发布。失败的同步保留原状态；并发同步或陈旧确认返回冲突。

工具变化里的 bindings 区分 agent-draft、agent 发布版本、skill 版本；current 标示当前草稿/生效发布/最新 Skill。远端移除或 Schema 漂移会阻断旧绑定，保留旧记录不代表远端仍兼容。每次远端调用在同一 MCP 会话内核对 Schema，并在调用前再次检查启停状态。

错误统一为 `{ "error": { "code": "...", "message": "..." } }`，附 `X-Request-ID`。401 需要重新登录；403 为同源限制；404 为未知资源；409 为资源引用、禁用、版本冲突或过期确认；422 为字段/包/白名单不满足要求；502 为受控连接错误。原始上游异常、Key、Bearer Token 不返回前端。

新建聊天必须选择本租户内已启用且已发布的 Agent，其模型使用模型库中的加密配置与锁定修订。角色只维护组织资料和人员分组，不保存 Agent 授权关系。绑定工具、Skill、知识库和 UI 组件的运行范围由 Agent 发布版本提供。公开目录与运行约定见 [Run 接口契约](run-api.md)。
