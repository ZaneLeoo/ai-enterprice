import { useState } from "react";
import {
  Button,
  Card,
  Checkbox,
  Col,
  Divider,
  Drawer,
  Flex,
  Form,
  Input,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Tooltip,
  Typography,
} from "antd";
import { HelpCircle, KeyRound, Plus, RefreshCw, Shield, Users } from "lucide-react";
import { adminApi } from "./api";
import { DepartmentsPanel } from "./DepartmentsPanel";
import type {
  IdentityRole,
  IdentityUser,
  PanelProps,
  ResourceGrant,
  ResourceType,
} from "./catalog";

const PERMISSION_OPTIONS = [
  { label: "对话访问 (chat.use)", value: "chat.use" },
  { label: "Agent 调用 (agent.use)", value: "agent.use" },
  { label: "工具调用 (tool.use)", value: "tool.use" },
  { label: "Skill 读取 (skill.use)", value: "skill.use" },
  { label: "知识库检索 (knowledge_base.use)", value: "knowledge_base.use" },
  { label: "Generative UI 渲染 (ui_component.use)", value: "ui_component.use" },
];

type UserCreateFields = {
  username: string;
  display_name: string;
  password: string;
  role_ids: string[];
  department_id?: string;
};
type UserProfileFields = { display_name: string; department_id?: string };

type PasswordResetFields = {
  password: string;
};

type RoleFormFields = {
  name: string;
  description: string;
  enabled: boolean;
  permissions: string[];
  agents: string[];
  tools: string[];
  skills: string[];
  knowledge_bases: string[];
  ui_components: string[];
};

export function IdentityPanel({ data, loading, busy, action }: PanelProps) {
  const [creatingUser, setCreatingUser] = useState(false);
  const [assigningUser, setAssigningUser] = useState<IdentityUser | null>(null);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [resettingUser, setResettingUser] = useState<IdentityUser | null>(null);
  const [editingUser, setEditingUser] = useState<IdentityUser | null>(null);
  const [editingRole, setEditingRole] = useState<IdentityRole | "new" | null>(null);

  const [userForm] = Form.useForm<UserCreateFields>();
  const [passwordForm] = Form.useForm<PasswordResetFields>();
  const [roleForm] = Form.useForm<RoleFormFields>();
  const [profileForm] = Form.useForm<UserProfileFields>();

  function splitGrants(grants: ResourceGrant[]) {
    const byType: Record<ResourceType, string[]> = {
      agent: [],
      tool: [],
      skill: [],
      knowledge_base: [],
      ui_component: [],
    };
    for (const grant of grants) {
      if (byType[grant.resource_type]) {
        byType[grant.resource_type].push(grant.resource_id);
      }
    }
    return byType;
  }

  function openRoleModal(role: IdentityRole | "new") {
    roleForm.resetFields();
    if (role !== "new") {
      const grouped = splitGrants(role.resources);
      roleForm.setFieldsValue({
        name: role.name,
        description: role.description,
        enabled: role.enabled,
        permissions: role.permissions,
        agents: grouped.agent,
        tools: grouped.tool,
        skills: grouped.skill,
        knowledge_bases: grouped.knowledge_base,
        ui_components: grouped.ui_component,
      });
    } else {
      roleForm.setFieldsValue({
        enabled: true,
        description: "",
        permissions: PERMISSION_OPTIONS.map((item) => item.value),
        agents: data.agents
          .filter((a) => a.enabled && a.published_version !== null)
          .map((a) => a.id),
        tools: data.tools.filter((t) => t.enabled && t.current_version !== null).map((t) => t.id),
        skills: data.skills.filter((s) => s.enabled).map((s) => s.id),
        knowledge_bases: data.knowledge.filter((k) => k.enabled).map((k) => k.id),
        ui_components: data.uiComponents
          .filter((c) => c.enabled && c.current_version !== null)
          .map((c) => c.id),
      });
    }
    setEditingRole(role);
  }

  function fillAllAvailableIntoRoleForm() {
    roleForm.setFieldsValue({
      permissions: PERMISSION_OPTIONS.map((item) => item.value),
      agents: data.agents.filter((a) => a.enabled && a.published_version !== null).map((a) => a.id),
      tools: data.tools.filter((t) => t.enabled && t.current_version !== null).map((t) => t.id),
      skills: data.skills.filter((s) => s.enabled).map((s) => s.id),
      knowledge_bases: data.knowledge.filter((k) => k.enabled).map((k) => k.id),
      ui_components: data.uiComponents
        .filter((c) => c.enabled && c.current_version !== null)
        .map((c) => c.id),
    });
  }

  async function handleSaveRole(values: RoleFormFields) {
    const resources: ResourceGrant[] = [
      ...(values.agents ?? []).map((id) => ({ resource_type: "agent" as const, resource_id: id })),
      ...(values.tools ?? []).map((id) => ({ resource_type: "tool" as const, resource_id: id })),
      ...(values.skills ?? []).map((id) => ({ resource_type: "skill" as const, resource_id: id })),
      ...(values.knowledge_bases ?? []).map((id) => ({
        resource_type: "knowledge_base" as const,
        resource_id: id,
      })),
      ...(values.ui_components ?? []).map((id) => ({
        resource_type: "ui_component" as const,
        resource_id: id,
      })),
    ];
    const id = editingRole && editingRole !== "new" ? editingRole.id : null;
    const ok = await action(
      "identity-role-save",
      () =>
        adminApi(`/identity/roles${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify({
            name: values.name,
            description: values.description ?? "",
            enabled: values.enabled ?? true,
            permissions: values.permissions ?? [],
            resources,
          }),
        }),
      "角色与资源授权已保存",
    );
    if (ok) {
      setEditingRole(null);
      roleForm.resetFields();
    }
  }

  async function syncRoleWithAllResources(role: IdentityRole) {
    const resources: ResourceGrant[] = [
      ...data.agents
        .filter((a) => a.enabled && a.published_version !== null)
        .map((a) => ({ resource_type: "agent" as const, resource_id: a.id })),
      ...data.tools
        .filter((t) => t.enabled && t.current_version !== null)
        .map((t) => ({ resource_type: "tool" as const, resource_id: t.id })),
      ...data.skills
        .filter((s) => s.enabled)
        .map((s) => ({ resource_type: "skill" as const, resource_id: s.id })),
      ...data.knowledge
        .filter((k) => k.enabled)
        .map((k) => ({ resource_type: "knowledge_base" as const, resource_id: k.id })),
      ...data.uiComponents
        .filter((c) => c.enabled && c.current_version !== null)
        .map((c) => ({ resource_type: "ui_component" as const, resource_id: c.id })),
    ];
    await action(
      `role-sync-${role.id}`,
      () =>
        adminApi(`/identity/roles/${role.id}`, {
          method: "PUT",
          body: JSON.stringify({
            name: role.name,
            description: role.description,
            enabled: role.enabled,
            permissions: PERMISSION_OPTIONS.map((item) => item.value),
            resources,
          }),
        }),
      `已将当前全部启用资源同步至角色「${role.name}」`,
    );
  }

  async function handleCreateUser(values: UserCreateFields) {
    const ok = await action(
      "identity-user-create",
      async () => {
        const created = await adminApi<IdentityUser>("/identity/users", {
          method: "POST",
          body: JSON.stringify({
            username: values.username.trim(),
            display_name: values.display_name.trim(),
            password: values.password,
            department_id: values.department_id ?? null,
          }),
        });
        if (values.role_ids?.length) {
          await adminApi(`/identity/users/${created.id}/roles`, {
            method: "PUT",
            body: JSON.stringify({ role_ids: values.role_ids }),
          });
        }
      },
      "账号已创建",
    );
    if (ok) {
      setCreatingUser(false);
      userForm.resetFields();
    }
  }

  async function handleUpdateUser(values: UserProfileFields) {
    if (!editingUser) return;
    const ok = await action(
      `identity-user-update-${editingUser.id}`,
      () =>
        adminApi(`/identity/users/${editingUser.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            display_name: values.display_name.trim(),
            department_id: values.department_id ?? null,
          }),
        }),
      "人员信息已更新",
    );
    if (ok) setEditingUser(null);
  }

  async function handleAssignRoles() {
    if (!assigningUser) return;
    const ok = await action(
      `user-roles-${assigningUser.id}`,
      () =>
        adminApi(`/identity/users/${assigningUser.id}/roles`, {
          method: "PUT",
          body: JSON.stringify({ role_ids: selectedRoleIds }),
        }),
      "用户角色已更新",
    );
    if (ok) setAssigningUser(null);
  }

  async function handleResetPassword(values: PasswordResetFields) {
    if (!resettingUser) return;
    const ok = await action(
      `user-pwd-${resettingUser.id}`,
      () =>
        adminApi(`/identity/users/${resettingUser.id}/access`, {
          method: "PATCH",
          body: JSON.stringify({
            enabled: resettingUser.enabled,
            password: values.password,
          }),
        }),
      "密码已重置，该用户已有登录会话已失效",
    );
    if (ok) {
      setResettingUser(null);
      passwordForm.resetFields();
    }
  }

  const roleMap = new Map(data.roles.map((r) => [r.id, r]));

  return (
    <Flex vertical gap="middle">
      <DepartmentsPanel data={data} loading={loading} busy={busy} action={action} />
      <Card
        size="small"
        title={
          <Space size={6}>
            <span>企业账号目录 ({data.users.length})</span>
            <Tooltip title="双重授权模型：Chat 用户要看到并调用某个 Agent、工具、Skill、知识库或 Generative UI 组件，其所属角色必须同时具备对应的 *.use 功能权限与该资源的显式 ID 授权。">
              <span className="eap-help-icon">
                <HelpCircle size={14} />
              </span>
            </Tooltip>
          </Space>
        }
        extra={
          <Button
            type="primary"
            size="small"
            icon={<Plus size={13} />}
            onClick={() => {
              userForm.resetFields();
              userForm.setFieldsValue({
                role_ids: data.roles.filter((r) => r.enabled).map((r) => r.id),
              });
              setCreatingUser(true);
            }}
          >
            新建账号
          </Button>
        }
      >
        <Table<IdentityUser>
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={data.users}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            {
              title: "账号 / 显示名称",
              render: (_, row) => (
                <Space orientation="vertical" size={0}>
                  <Typography.Text strong>{row.display_name}</Typography.Text>
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: 12 }}
                    copyable={{ text: row.username }}
                  >
                    {row.username}
                  </Typography.Text>
                </Space>
              ),
            },
            {
              title: "部门",
              render: (_, row) =>
                row.department_name ?? <Typography.Text type="secondary">未分配</Typography.Text>,
            },
            {
              title: "已绑定角色",
              render: (_, row) => {
                const ids = row.role_ids ?? [];
                if (!ids.length)
                  return <span className="eap-corner-badge is-warning">未分配角色</span>;
                return (
                  <Space wrap size={[4, 4]}>
                    {ids.map((rid) => {
                      const role = roleMap.get(rid);
                      return (
                        <span key={rid} className="eap-meta-pill">
                          {role ? role.name : rid}
                        </span>
                      );
                    })}
                  </Space>
                );
              },
            },
            {
              title: "状态",
              render: (_, row) => (
                <Switch
                  size="small"
                  checked={row.enabled}
                  disabled={!!busy}
                  aria-label={`启用账号 ${row.username}`}
                  onChange={(enabled) =>
                    void action(
                      `user-toggle-${row.id}`,
                      () =>
                        adminApi(`/identity/users/${row.id}/access`, {
                          method: "PATCH",
                          body: JSON.stringify({ enabled }),
                        }),
                      enabled ? "账号已启用" : "账号已停用并強制下线",
                    )
                  }
                />
              ),
            },
            {
              title: "操作",
              render: (_, row) => (
                <Space wrap>
                  <Button
                    size="small"
                    onClick={() => {
                      profileForm.resetFields();
                      profileForm.setFieldsValue({
                        display_name: row.display_name,
                        ...(row.department_id ? { department_id: row.department_id } : {}),
                      });
                      setEditingUser(row);
                    }}
                  >
                    编辑人员
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      setAssigningUser(row);
                      setSelectedRoleIds(row.role_ids ?? []);
                    }}
                  >
                    分配角色
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      passwordForm.resetFields();
                      setResettingUser(row);
                    }}
                  >
                    重置密码
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Card
        size="small"
        title={`角色与资源授权 (${data.roles.length})`}
        extra={
          <Button
            type="primary"
            size="small"
            icon={<Plus size={13} />}
            onClick={() => openRoleModal("new")}
          >
            新建角色
          </Button>
        }
      >
        <Table<IdentityRole>
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={data.roles}
          pagination={false}
          columns={[
            {
              title: "角色名称",
              render: (_, row) => (
                <Space orientation="vertical" size={0}>
                  <Typography.Text strong>{row.name}</Typography.Text>
                  {row.description && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {row.description}
                    </Typography.Text>
                  )}
                </Space>
              ),
            },
            {
              title: "功能权限点",
              render: (_, row) => (
                <Space wrap size={[4, 4]}>
                  {row.permissions.map((perm) => (
                    <span key={perm} className="eap-meta-pill">
                      {perm}
                    </span>
                  ))}
                </Space>
              ),
            },
            {
              title: "已授权资源范围",
              render: (_, row) => {
                const grouped = splitGrants(row.resources);
                return (
                  <Space wrap size={[6, 6]}>
                    <span className="eap-meta-pill">Agents {grouped.agent.length}</span>
                    <span className="eap-meta-pill">Tools {grouped.tool.length}</span>
                    <span className="eap-meta-pill">Skills {grouped.skill.length}</span>
                    <span className="eap-meta-pill">知识库 {grouped.knowledge_base.length}</span>
                    <span className="eap-meta-pill">UI {grouped.ui_component.length}</span>
                  </Space>
                );
              },
            },
            {
              title: "启用",
              render: (_, row) => (
                <Switch
                  size="small"
                  checked={row.enabled}
                  disabled={!!busy}
                  aria-label={`启用角色 ${row.name}`}
                  onChange={(enabled) =>
                    void action(
                      `role-toggle-${row.id}`,
                      () =>
                        adminApi(`/identity/roles/${row.id}`, {
                          method: "PUT",
                          body: JSON.stringify({
                            name: row.name,
                            description: row.description,
                            enabled,
                            permissions: row.permissions,
                            resources: row.resources,
                          }),
                        }),
                      "角色状态已更新",
                    )
                  }
                />
              ),
            },
            {
              title: "操作",
              render: (_, row) => (
                <Space wrap>
                  <Button size="small" onClick={() => openRoleModal(row)}>
                    编辑权限与资源
                  </Button>
                  <Button
                    size="small"
                    icon={<RefreshCw size={12} />}
                    disabled={!!busy}
                    loading={busy === `role-sync-${row.id}`}
                    onClick={() => void syncRoleWithAllResources(row)}
                  >
                    一键同步全部资源
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Drawer
        title={
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{ width: 28, height: 28, background: "#eff4ff", color: "#155eef" }}
            >
              <Users size={15} />
            </span>
            <span>新建企业账号</span>
          </Space>
        }
        open={creatingUser}
        onClose={() => setCreatingUser(false)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setCreatingUser(false)}>取消</Button>
            <Button
              type="primary"
              loading={busy === "identity-user-create"}
              htmlType="submit"
              form="identity-user-create-form"
            >
              确定
            </Button>
          </Flex>
        }
      >
        <Form<UserCreateFields>
          name="identity-user-create"
          id="identity-user-create-form"
          key={creatingUser ? "create-user" : "closed"}
          form={userForm}
          layout="vertical"
          initialValues={{
            role_ids: data.roles.filter((r) => r.enabled).map((r) => r.id),
          }}
          onFinish={(values) => void handleCreateUser(values)}
        >
          <div className="eap-config-section">
            <Form.Item
              name="username"
              label="登录账号 (小写字母、数字、点、下划线或连字符)"
              rules={[
                {
                  required: true,
                  pattern: /^[a-z0-9][a-z0-9._-]{0,79}$/,
                  message: "请输入合法的账号标识符",
                },
              ]}
            >
              <Input placeholder="如 zhangsan 或 mes-operator" maxLength={80} />
            </Form.Item>
            <Form.Item
              name="display_name"
              label="显示姓名"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input placeholder="如 张三（生产计划员）" maxLength={100} />
            </Form.Item>
            <Form.Item
              name="password"
              label="初始登录密码（至少 12 位）"
              rules={[{ required: true, min: 12, message: "密码长度须为 12–512 个字符" }]}
            >
              <Input.Password autoComplete="new-password" placeholder="至少 12 位字符" />
            </Form.Item>
            <Form.Item name="department_id" label="所属部门">
              <Select
                allowClear
                placeholder="选择部门"
                options={data.departments.map((department) => ({
                  value: department.id,
                  label: `${department.name} (${department.code})`,
                }))}
              />
            </Form.Item>
            <Form.Item name="role_ids" label="初始绑定角色" style={{ marginBottom: 0 }}>
              <Select
                mode="multiple"
                placeholder="选择角色"
                options={data.roles.map((r) => ({
                  value: r.id,
                  label: `${r.name}${r.enabled ? "" : "（已停用）"}`,
                }))}
              />
            </Form.Item>
          </div>
        </Form>
      </Drawer>

      <Drawer
        title={`编辑人员 · ${editingUser?.username ?? ""}`}
        open={!!editingUser}
        onClose={() => setEditingUser(null)}
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setEditingUser(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy?.startsWith("identity-user-update-")}
              onClick={() => profileForm.submit()}
            >
              保存
            </Button>
          </Flex>
        }
      >
        <Form
          name="identity-user-profile"
          form={profileForm}
          layout="vertical"
          onFinish={(values) => void handleUpdateUser(values)}
        >
          <Form.Item
            name="display_name"
            label="显示姓名"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="department_id" label="所属部门">
            <Select
              allowClear
              options={data.departments.map((department) => ({
                value: department.id,
                label: `${department.name} (${department.code})`,
              }))}
            />
          </Form.Item>
        </Form>
      </Drawer>

      <Drawer
        title={`分配角色 · ${assigningUser?.display_name ?? ""} (${assigningUser?.username ?? ""})`}
        open={!!assigningUser}
        onClose={() => setAssigningUser(null)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setAssigningUser(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy.startsWith("user-roles-")}
              onClick={() => void handleAssignRoles()}
            >
              确定
            </Button>
          </Flex>
        }
      >
        <div className="eap-config-section">
          <Select
            aria-label="用户角色列表"
            mode="multiple"
            style={{ width: "100%" }}
            placeholder="选择要授予该用户的角色"
            value={selectedRoleIds}
            onChange={setSelectedRoleIds}
            options={data.roles.map((r) => ({
              value: r.id,
              label: `${r.name}${r.enabled ? "" : "（已停用）"}`,
            }))}
          />
        </div>
      </Drawer>

      <Drawer
        title={
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{ width: 28, height: 28, background: "#fff6ed", color: "#c4320a" }}
            >
              <KeyRound size={15} />
            </span>
            <span>{`重置密码 · ${resettingUser?.display_name ?? ""} (${resettingUser?.username ?? ""})`}</span>
          </Space>
        }
        open={!!resettingUser}
        onClose={() => setResettingUser(null)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setResettingUser(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy.startsWith("user-pwd-")}
              onClick={() => passwordForm.submit()}
            >
              确定
            </Button>
          </Flex>
        }
      >
        <Form<PasswordResetFields>
          key={resettingUser?.id}
          form={passwordForm}
          layout="vertical"
          onFinish={(values) => void handleResetPassword(values)}
        >
          <div className="eap-config-section">
            <Form.Item
              name="password"
              label="新密码（至少 12 位）"
              rules={[{ required: true, min: 12, message: "密码长度须为 12–512 个字符" }]}
              style={{ marginBottom: 0 }}
            >
              <Input.Password autoComplete="new-password" placeholder="输入至少 12 位新密码" />
            </Form.Item>
          </div>
        </Form>
      </Drawer>

      <Drawer
        title={
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{ width: 28, height: 28, background: "#f4f3ff", color: "#5925dc" }}
            >
              <Shield size={15} />
            </span>
            <span>
              {editingRole === "new"
                ? "新建角色与资源授权"
                : `编辑角色 · ${editingRole?.name ?? ""}`}
            </span>
          </Space>
        }
        open={!!editingRole}
        onClose={() => setEditingRole(null)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setEditingRole(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy === "identity-role-save"}
              onClick={() => roleForm.submit()}
            >
              确定
            </Button>
          </Flex>
        }
      >
        <Form<RoleFormFields>
          key={editingRole === "new" ? "new" : editingRole?.id}
          form={roleForm}
          layout="vertical"
          initialValues={
            editingRole && editingRole !== "new"
              ? (() => {
                  const grouped = splitGrants(editingRole.resources);
                  return {
                    name: editingRole.name,
                    description: editingRole.description,
                    enabled: editingRole.enabled,
                    permissions: editingRole.permissions,
                    agents: grouped.agent,
                    tools: grouped.tool,
                    skills: grouped.skill,
                    knowledge_bases: grouped.knowledge_base,
                    ui_components: grouped.ui_component,
                  };
                })()
              : {
                  enabled: true,
                  description: "",
                  permissions: PERMISSION_OPTIONS.map((item) => item.value),
                  agents: data.agents
                    .filter((a) => a.enabled && a.published_version !== null)
                    .map((a) => a.id),
                  tools: data.tools
                    .filter((t) => t.enabled && t.current_version !== null)
                    .map((t) => t.id),
                  skills: data.skills.filter((s) => s.enabled).map((s) => s.id),
                  knowledge_bases: data.knowledge.filter((k) => k.enabled).map((k) => k.id),
                  ui_components: data.uiComponents
                    .filter((c) => c.enabled && c.current_version !== null)
                    .map((c) => c.id),
                }
          }
          onFinish={(values) => void handleSaveRole(values)}
        >
          <div className="eap-config-section">
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item
                  name="name"
                  label="角色名称"
                  rules={[{ required: true, whitespace: true }]}
                  style={{ marginBottom: 0 }}
                >
                  <Input maxLength={100} placeholder="如 生产调度员 / 全权限验收角色" />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="description" label="角色说明" style={{ marginBottom: 0 }}>
                  <Input maxLength={500} placeholder="角色职责备注" />
                </Form.Item>
              </Col>
              <Col span={4}>
                <Form.Item
                  name="enabled"
                  label="启用"
                  valuePropName="checked"
                  style={{ marginBottom: 0 }}
                >
                  <Switch />
                </Form.Item>
              </Col>
            </Row>
          </div>

          <div className="eap-config-section">
            <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
              <Typography.Text strong>功能权限与资源范围</Typography.Text>
              <Button size="small" type="link" onClick={fillAllAvailableIntoRoleForm}>
                一键全选当前所有已启用资源
              </Button>
            </Flex>
            <Form.Item name="permissions" label="功能权限点">
              <Checkbox.Group options={PERMISSION_OPTIONS} />
            </Form.Item>
            <Divider style={{ marginBlock: 10 }} />
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item name="agents" label="授权可用 Agents">
                  <Select
                    mode="multiple"
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    placeholder="选择允许使用的已发布 Agent"
                    options={data.agents.map((a) => ({
                      value: a.id,
                      label: `${a.draft.name} (${a.published_version !== null ? `v${a.published_version}` : "未发布草稿"})`,
                    }))}
                  />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="tools" label="授权可用 Tools">
                  <Select
                    mode="multiple"
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    placeholder="选择允许调用的工具"
                    options={data.tools.map((t) => ({
                      value: t.id,
                      label: `${t.display_name} (${t.name})`,
                    }))}
                  />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="skills" label="授权可用 Skills">
                  <Select
                    mode="multiple"
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    placeholder="选择允许读取的 Skill"
                    options={data.skills.map((s) => ({
                      value: s.id,
                      label: `${s.name} (v${s.current_version})`,
                    }))}
                  />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="knowledge_bases" label="授权可用知识库">
                  <Select
                    mode="multiple"
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    placeholder="选择允许检索的知识库"
                    options={data.knowledge.map((k) => ({
                      value: k.id,
                      label: k.name,
                    }))}
                  />
                </Form.Item>
              </Col>
              <Col span={24}>
                <Form.Item
                  name="ui_components"
                  label="授权可用 Generative UI 组件"
                  style={{ marginBottom: 0 }}
                >
                  <Select
                    mode="multiple"
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    placeholder="选择允许渲染的 Generative UI 组件"
                    options={data.uiComponents.map((c) => ({
                      value: c.id,
                      label: `${c.display_name} (${c.id})`,
                    }))}
                  />
                </Form.Item>
              </Col>
            </Row>
          </div>
        </Form>
      </Drawer>
    </Flex>
  );
}
