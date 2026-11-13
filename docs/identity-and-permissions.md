# 身份与 Agent 授权模型

更新日期为 2026-11-13。本轮按负责人要求，将成员业务授权统一到 Agent，并移除工具调用审批与文档 ACL。对应 IMP-060。

## 授权关系

```text
租户 → 组织 → 多级部门 → 人员
                          └─ 角色 → Agent
                                     ├─ 工具
                                     ├─ Skill
                                     ├─ 知识库
                                     └─ UI 组件
```

人员可拥有多个角色，Agent 使用范围取启用角色的并集。部门归属独立于角色分配。管理员在 Agent 编排中选择模型、提示词、工具、Skill、知识库和 UI 组件，再通过角色向人员开放 Agent。

`identity_role_agents(tenant_id, role_id, agent_id)` 保存角色与 Agent 的关系，复合角色外键限制租户范围，Agent 外键保证引用存在。`Principal.agent_ids` 保存当前有效 Agent 集合。成员使用 Agent 需要 `chat.use`、`agent.use` 和精确 Agent ID。其他系统管理权限点按现有接口管理。

角色 API 使用以下结构。`agent_ids` 的保存为事务内整体替换，失败时回滚原关系。

```json
{
  "name": "生产部成员",
  "description": "使用工单助手",
  "enabled": true,
  "permissions": ["chat.use", "agent.use"],
  "agent_ids": ["agent-id"]
}
```

迁移 `0030_agent_only_authorization` 将原有有效 Agent 授权迁入新表，删除多类资源授权表、Tool/Skill/知识库/UI 组件业务权限点、文档用户/角色授权表及文档 `access_level`。旧 `resources` 请求被校验拒绝。Admin 权限页按角色维护 Agent 列表。

## 工具与运行边界

工具配置包括名称、说明、来源、启停状态、输入输出 Schema 和版本。迁移 `0031_remove_tool_gates` 删除 `write_enabled`、工具版本中的 `read_only/effect` 和 `tool_confirmations` 表。运行时直接执行已绑定工具并记录工具事件。Chat 使用执行中、成功、失败和取消状态显示过程。

工具版本清理后重新计算指纹，保持现有内置工具版本和 Agent 引用稳定。内置 Mock MES 的旧确认令牌参数同步清除。MCP 工具的 Schema 发现、版本确认、连接凭据、租户身份注入、参数校验和业务幂等属于连接与执行契约。

新建 Session 必须指定已授权 Agent。每次新 Run 固定当时的发布版本，模型、工具、Skill、知识库和组件均来自该版本。运行开始、模型调度、工具调用以及外部 I/O 后重新检查当前账号、角色和 Agent 授权，同时验证资源启停和版本。模型只能调用本次 Agent 配置加载的工具。

无 Agent 的历史 Session 可由原所有者读取和管理。新增 Run 返回 `agent_required`，Chat 引导选择 Agent 后新建对话。迁移将旧的待工具确认 Run 和无 Agent 的活动 Run 结束为 `interrupted`，释放其聊天预留额度，取消待答提问，保存终态事件与审计。历史已结束消息和追加式审计继续可追溯。

`ask_user_question` 是 Agent 主动收集补充信息的工具，通过 `waiting_input`、持久化 Checkpoint 和回答接口继续执行。提问超时独立处理，Worker 领取回答后的任务时携带恢复标记。

## 知识库与文件

Agent 绑定的知识库，其当前有效、已索引文档可被使用该 Agent 的成员检索。检索范围同时受租户、Agent 固定绑定、知识库启停、文档状态、当前版本和有效索引限制。Embedding、精排和返回前都会重载范围。来源 URL 每次检查当前仍能通过授权 Agent 访问该知识库，并返回 `Cache-Control: no-store`。

后台知识库角色授权和文档用户/角色授权接口已删除。管理员在知识库中维护资料和索引，在 Agent 中选择资料范围，在权限分配页给角色分配 Agent。既有受限文档在升级后遵循这套整库访问语义，管理员应据此核对 Agent 的知识库绑定。

办公文件任务和下载仍验证当前登录、租户、用户所有权、Agent 授权及原 Run 中的绑定。工具或历史文件卡片用于定位业务记录。

## 认证与组织管理

平台本地账号密码采用 PBKDF2-SHA256、独立盐和现有密码长度规则。Chat 通过 `/api/v1/auth/login` 登录，Cookie 保存随机会话令牌，数据库保存摘要、账号凭据版本和有效期。账号停用或重置密码会撤销登录会话。客户端身份由服务端会话解析。

登录支持 `tenant_code`，省略时采用部署租户。租户内用户名唯一，不同租户可有同名人员。当前部署使用共享 PostgreSQL 表中的逻辑隔离，组织和部门通过租户复合外键限制所属范围。

组织、部门、人员、角色和权限分配复用 Admin 身份管理区域。部门可有多级父子关系，有下级或成员时禁止删除。人员调整部门独立于角色，角色仍有成员时禁止删除。Admin 管理接口继续通过独立管理员登录保护。

## 管理列表与批量操作

2026-11-13 按本地 `antd-table-example` 参考项目统一租户、组织、部门、人员、角色表格，以及权限分配页的单选角色表格。查询区与表格区分开，支持关键字、启停状态和创建日期范围。部门可按组织查询，人员可按部门和角色查询。表格使用 Ant Design 的固定操作列、跨页勾选和分页，默认每页 10 条，可选 20、50、100 条。权限分配页翻页查询角色时保留当前角色和待保存的 Agent 分配，切换角色时提示处理未保存修改。

`GET /api/v1/admin/identity/{resource}` 的 `resource` 包括 `tenants`、`organizations`、`departments`、`users`、`roles`。提供 `page` 时返回 `items`、`total`、`page`、`page_size`，支持 `keyword`、`enabled`、`created_from`、`created_to`。日期范围采用包含起点、不包含终点的时间区间。前端按浏览器所在时区将选定日期换算为时间。页大小上限为 100，超过最后一页时回到有效的最后一页。组织、部门、人员和角色继续按 `tenant_id` 隔离。

`POST /api/v1/admin/identity/{resource}/batch-delete` 接受 `{"ids":["id-1","id-2"]}`，每次 1–500 个标识。服务端复用单条删除的关联约束，在一个数据库事务内完成整批操作。任意记录删除失败时整批回滚，同时选中父子部门时按子部门优先删除。人员创建接口 `POST /identity/users/managed` 使用当前选择的 `tenant_id`，允许不同租户创建同名账号。

## 迁移与验证

迁移按 `0029 → 0030 → 0031` 执行。Downgrade 可恢复旧表结构和仍存在的 Agent 分配，删除的工具分类、审批决定、非 Agent 授权及文档 ACL 无法从新结构重建。

`pnpm check` 覆盖前后端静态检查及单元回归。隔离数据库合同覆盖角色分配、实际 MCP 工具直接执行、Agent 撤权、知识检索与来源、所有者与租户隔离、提问恢复、配额和迁移往返。

```powershell
docker compose run --rm --no-deps -v "${PWD}/scripts:/checks:ro" api /app/.venv/bin/python /checks/verify-governance-api.py
docker compose run --rm --no-deps -v "${PWD}/scripts:/checks:ro" api /app/.venv/bin/python /checks/verify-knowledge-permissions.py
docker compose run --rm --no-deps -v "${PWD}/scripts:/checks:ro" api /app/.venv/bin/python /checks/verify-migrations.py
```
