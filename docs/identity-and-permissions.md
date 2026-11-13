# Phase 3 身份与权限模型

更新日期为 2026-11-13。对应原 PRD 3.1–3.2 及 IMP-056、IMP-059 的组织、部门、租户登录和 Agent 派生授权补充，说明数据模型、认证入口和运行时授权。

## 3.1 交付边界

迁移 `0010_identity_model` 建立本地账号、角色、权限点、角色授权和登录会话的数据模型。`identity.py` 提供账号创建、密码哈希、角色关系原子替换、角色授权原子更新、身份解析和禁用/重置时撤销登录会话的服务层。

Phase 3.2 已接通服务端本地账号登录、会话解析、资源目录过滤和运行前资源授权。Admin 使用独立的引导管理员登录，Chat 已接入企业账号登录页面。当前交付环境为本地/测试。

## 作用域与关系

| 对象     | 标识与关系                                         | 约束                                           |
| -------- | -------------------------------------------------- | ---------------------------------------------- |
| 企业     | `tenant_id`                                        | 单企业部署保留企业边界；企业禁用后身份解析拒绝 |
| 部门     | `(tenant_id, id)`，可选 `parent_id`                | 企业内编码唯一，多级树，同租户复合父部门外键   |
| 用户     | `(tenant_id, user_id)`                             | 用户名在企业内唯一；服务端生成用户 ID          |
| 角色     | `(tenant_id, role_id)`                             | 企业内角色名称唯一，可禁用                     |
| 用户角色 | `(tenant_id, user_id, role_id)`                    | 两个复合外键阻止跨企业角色关联                 |
| 权限点   | `code`                                             | 代码登记的固定目录，不接受任意新增权限字符串   |
| 角色权限 | `(tenant_id, role_id, permission)`                 | 复合角色外键与权限点外键                       |
| 资源授权 | `(tenant_id, role_id, resource_type, resource_id)` | 精确资源 ID；无隐式通配或管理员业务资源豁免    |
| 登录会话 | `token_hash`、所有者、凭据版本、到期时间           | 3.2 使用 HttpOnly 本地登录；不存原始登录令牌   |

历史权限点包括 `chat.use`、`agent.use`、`skill.use`、`tool.use`、`knowledge_base.use`、`ui_component.use`、`console.manage`、`usage.read` 和 `audit.read`。当前业务成员授权以 `agent.use` 与 Agent 精确授权为入口，旧的 Tool、Skill、知识库和组件权限字段保留用于迁移兼容。

`Principal` 由服务端使用经过认证的 `Identity` 解析，包含当前启用角色、权限点和精确资源授权。多角色授权取并集。显式 Agent 运行先检查成员是否拥有该 Agent，再从本次 Run 固定的 Agent 发布版本派生 Tool、Skill、知识库和 UI 组件，依赖资源的启停、版本、租户和文档 ACL 继续在执行边界复核。无 Agent 的历史部署默认路径仍使用旧的直接资源授权，直到迁移为显式 Agent。

账号创建接受用户名、显示名称、初始密码和可选部门 ID。服务端从受保护管理上下文确定租户并生成用户 ID，角色分配使用独立接口。人员的部门关系由 `(tenant_id, department_id)` 复合外键约束。运行入口计算“已授权 Agent 的固定发布绑定 ∩ 启用资源”，实际 MCP 调用前继续复核租户与业务行级策略。

资源授权使用多态的精确 ID 关系，3.1 的数据库负责类型和租户角色约束；资源是否真实存在、当前发布/启用状态及可使用性由 3.2 的服务端资源校验负责，不能仅凭这张授权表决定执行。

## 账号与迁移

密码采用与既有管理员一致的 PBKDF2-SHA256（600000 轮、独立随机盐），长度限制 12–512 字符。用户视图不返回哈希，新增账号默认没有角色或资源授权。禁用或重置密码提升凭据版本，并删除该用户所有登录会话；角色权限每次身份解析重新查询。

历史会话的 `tenant_id`、`user_id` 保持原值。迁移只为这些所有者建立禁用且无密码的占位账号，不自动把旧数据转给新账号，不赋予角色。历史账号在管理员明确设置密码并启用前不能通过新身份模型认证。聊天与 Run 表保持现有归属检查。

## 3.2 认证与资源授权

用户入口为 `/api/v1/auth/session`、`/api/v1/auth/login` 和 `/api/v1/auth/logout`。登录成功后只在 Cookie 中保存随机令牌，数据库保存 SHA-256 摘要、账号凭据版本和到期时间；每次聊天请求重新读取账号、租户、启用角色、权限点和精确资源授权。禁用账号或提升凭据版本会使既有会话立即失效。

管理员入口为 `/api/v1/admin/identity/users`、`/roles` 及用户角色分配接口，继续受后台管理员 Cookie 保护。新建用户默认没有角色和资源；管理员为角色分配 `chat.use`、`agent.use` 和 Agent 资源 ID。工具、Skill、知识库和组件在 Agent 编排中配置。

`GET /api/v1/agents` 只返回当前账号已授权且完整绑定仍可用的已发布 Agent。创建 Session、创建 Run、读取既有绑定 Agent 的 Session，以及运行启动和工具调度边界都会检查 Agent、Skill、Tool、知识库和组件的启用状态与固定版本。依赖资源的成员授权来自 Agent，文档来源继续按租户、用户和角色文档 ACL 实时过滤。

Phase 3.2 的服务端真实合同验证位于 `scripts/verify-permissions.py`，覆盖登录、角色权限推导、目录访问、Session 所有权和凭据撤销。

## 组织、部门与人员管理

2026-11-12 补充复用 `identity_tenants` 作为第一版的组织和租户边界。迁移 `0027_identity_departments` 增加多级部门表，以及现有人员账号的可空 `department_id`。现有账号升级后显示为未分配部门，已有密码、角色和会话归属继续按原记录解析。

一个人员可归属一个当前部门，部门可以有多级下属。角色直接分配给人员，调整部门独立于角色分配。部门状态用于组织目录管理，成员登录和资源使用按租户、账号、角色及资源授权计算。

Admin 的“账号与权限”区域使用 Ant Design 的 Tree、Table、Form、Drawer 和 Select 管理组织名称、部门树、人员姓名和部门归属。部门编码在组织内唯一。部门移动在事务中锁定租户，验证父部门属于当前组织并拒绝自己或后代作为父部门，覆盖并发互相移动的情况。有下级或人员的部门返回 409，管理员先迁移人员或下级后可以删除空部门。

| 管理接口                                  | 方法         | 用途                                          |
| ----------------------------------------- | ------------ | --------------------------------------------- |
| `/api/v1/admin/identity/organization`     | GET / PATCH  | 查询与修改部署组织名称                        |
| `/api/v1/admin/identity/departments`      | GET / POST   | 查询部门及直接人数，创建根部门或子部门        |
| `/api/v1/admin/identity/departments/{id}` | PUT / DELETE | 编辑、启停、调整父部门、删除空部门            |
| `/api/v1/admin/identity/users`            | GET / POST   | 列出人员和部门信息，创建账号并指定部门        |
| `/api/v1/admin/identity/users/{id}`       | PATCH        | 修改姓名和部门，`department_id=null` 解除归属 |

账号启停、重置密码和角色分配复用现有 `/access` 与 `/roles` 接口。管理端的组织范围由部署配置 `EAP_IDENTITY_TENANT_ID` 确定。多租户的开通、管理端租户切换和外部组织同步属于后续能力。

## 租户编码登录

Chat 登录页增加租户编码，当前本地默认值为 `demo-enterprise`。第一版使用 `identity_tenants.id` 作为租户编码，账号认证在指定租户内查找同名用户。请求形式如下。

```json
{
  "tenant_code": "demo-enterprise",
  "username": "operator",
  "password": "填写该人员的密码"
}
```

现有脚本省略 `tenant_code` 时，服务端沿用 `EAP_IDENTITY_TENANT_ID`。这保留既有登录调用，同时允许新页面显式选择租户。错误租户、停用租户及错误凭据均通过登录失败响应处理。

登录成功后，Cookie 关联服务端持久化的租户和人员身份，后续业务接口从该会话解析租户。`/auth/session` 和登录响应返回 `tenant_id` 与 `tenant_code`，两者在本版取同一租户标识。相同用户名可以分别存在于两个租户，数据使用共享数据库中的逻辑隔离。

## Phase 4 知识权限

知识库绑定由已授权 Agent 的固定发布版本决定。知识检索运行凭证只允许活动 Run 使用该版本绑定的知识库，检索结果仍按租户、用户和角色文档 ACL 过滤；受限文档还要求用户授权或当前角色授权。默认上传为受限。来源 URL 重新检查当前仍可通过已发布 Agent 到达的知识库和文档版本。

后台知识库角色授权可维护 KB 精确授权，文档授权独立维护用户/角色。管理员检索使用管理视角，业务用户通过受保护的运行凭证调用知识 MCP。查询及来源 URL 每次复核当前授权和当前有效文档版本，撤权、换版、删除后来源不可访问。`scripts/verify-knowledge-permissions.py` 验证实际 PostgreSQL 和 MCP 的隔离闭环。

## 验证

`tests/test_identity.py` 验证密码随机盐、匹配、用户视图不含凭据、账号输入拒绝伪造身份/权限、密码限制及资源能力交集。

`scripts/verify-identity.py` 创建和清理带唯一前缀的隔离数据库，验证两个企业使用同名账号/同 ID 角色仍隔离、复合外键拒绝跨企业关联、失败更新原子回退、禁用与撤销、历史归属保留和迁移升级/回退/再升级。组织补充验证部门树、重复编码、越界父部门和人员归属、并发循环拒绝、人员列表和人数、指定租户登录及带数据迁移回退。API 镜像更新后复现。

```powershell
Get-Content -Raw scripts/verify-identity.py | docker compose exec -T api /app/.venv/bin/python -
```

组织管理和 Chat 租户登录的浏览器回归使用隔离数据库，可以通过以下入口复现。

```powershell
. ./scripts/activate-tools.ps1
./scripts/verify-control-browser.ps1 -Spec identity-organization.spec.ts
```
