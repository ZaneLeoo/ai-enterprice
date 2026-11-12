import { useState } from "react";
import {
  Button,
  Card,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { Eye, KeyRound, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityUser, PanelProps } from "./catalog";

type UserFields = {
  username: string;
  display_name: string;
  password?: string;
  department_id?: string;
  role_ids: string[];
  enabled: boolean;
};

export function UsersPanel({ data, loading, busy, action }: PanelProps) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<IdentityUser | "new" | null>(null);
  const [viewing, setViewing] = useState<IdentityUser | null>(null);
  const [resetting, setResetting] = useState<IdentityUser | null>(null);
  const [form] = Form.useForm<UserFields>();
  const [passwordForm] = Form.useForm<{ password: string }>();
  const roleMap = new Map(data.roles.map((role) => [role.id, role]));
  const filtered = data.users.filter((user) =>
    [user.username, user.display_name, user.department_name ?? ""].some((value) =>
      value.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );

  function open(user: IdentityUser | "new") {
    form.setFieldsValue(
      user === "new"
        ? { username: "", display_name: "", password: "", role_ids: [], enabled: true }
        : {
            username: user.username,
            display_name: user.display_name,
            ...(user.department_id ? { department_id: user.department_id } : {}),
            role_ids: user.role_ids ?? [],
            enabled: user.enabled,
          },
    );
    setEditing(user);
  }

  async function save(values: UserFields) {
    const id = editing === "new" ? null : editing?.id;
    const ok = await action(
      `user-${id ?? "create"}`,
      async () => {
        let userId = id;
        if (!id) {
          const created = await adminApi<IdentityUser>("/identity/users", {
            method: "POST",
            body: JSON.stringify({
              username: values.username.trim(),
              display_name: values.display_name.trim(),
              password: values.password,
              department_id: values.department_id ?? null,
            }),
          });
          userId = created.id;
        } else {
          await adminApi(`/identity/users/${id}`, {
            method: "PATCH",
            body: JSON.stringify({
              display_name: values.display_name.trim(),
              department_id: values.department_id ?? null,
            }),
          });
          await adminApi(`/identity/users/${id}/access`, {
            method: "PATCH",
            body: JSON.stringify({ enabled: values.enabled }),
          });
        }
        await adminApi(`/identity/users/${userId}/roles`, {
          method: "PUT",
          body: JSON.stringify({ role_ids: values.role_ids ?? [] }),
        });
      },
      id ? "人员已更新" : "人员已创建",
    );
    if (ok) setEditing(null);
  }

  const roleTags = (user: IdentityUser) =>
    user.role_ids?.length ? (
      <Space wrap size={[4, 4]}>
        {user.role_ids.map((id) => (
          <Tag key={id}>{roleMap.get(id)?.name ?? id}</Tag>
        ))}
      </Space>
    ) : (
      <Typography.Text type="secondary">未分配</Typography.Text>
    );

  return (
    <>
      <Card>
        <Flex justify="space-between" wrap gap={12} style={{ marginBottom: 18 }}>
          <Input
            prefix={<Search size={15} />}
            placeholder="搜索姓名、账号或部门"
            aria-label="搜索人员"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            allowClear
            style={{ maxWidth: 360 }}
          />
          <Button type="primary" icon={<Plus size={16} />} onClick={() => open("new")}>
            新增人员
          </Button>
        </Flex>
        <Table<IdentityUser>
          rowKey="id"
          loading={loading}
          dataSource={filtered}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            {
              title: "人员",
              render: (_, user) => (
                <Space orientation="vertical" size={2}>
                  <Typography.Text strong>{user.display_name}</Typography.Text>
                  <Typography.Text type="secondary">{user.username}</Typography.Text>
                </Space>
              ),
            },
            { title: "部门", dataIndex: "department_name", render: (name) => name || "未分配" },
            { title: "角色", render: (_, user) => roleTags(user) },
            {
              title: "状态",
              dataIndex: "enabled",
              width: 100,
              render: (enabled) => (
                <Tag color={enabled ? "success" : "default"}>{enabled ? "启用" : "停用"}</Tag>
              ),
            },
            {
              title: "操作",
              width: 180,
              render: (_, user) => (
                <Space size={2}>
                  <Button
                    type="text"
                    icon={<Eye size={15} />}
                    aria-label={`查看人员 ${user.display_name}`}
                    onClick={() => setViewing(user)}
                  />
                  <Button
                    type="text"
                    icon={<Pencil size={15} />}
                    aria-label={`编辑人员 ${user.display_name}`}
                    onClick={() => open(user)}
                  />
                  <Button
                    type="text"
                    icon={<KeyRound size={15} />}
                    aria-label={`重置密码 ${user.display_name}`}
                    onClick={() => {
                      passwordForm.resetFields();
                      setResetting(user);
                    }}
                  />
                  <Popconfirm
                    title={`删除人员“${user.display_name}”？`}
                    description="已有会话或业务记录的人员只能停用。"
                    okText="删除"
                    okButtonProps={{ danger: true }}
                    cancelText="取消"
                    onConfirm={() =>
                      void action(
                        `user-delete-${user.id}`,
                        () => adminApi(`/identity/users/${user.id}`, { method: "DELETE" }),
                        "人员已删除",
                      )
                    }
                  >
                    <Button
                      type="text"
                      danger
                      icon={<Trash2 size={15} />}
                      aria-label={`删除人员 ${user.display_name}`}
                    />
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>
      <Drawer title="人员详情" open={viewing !== null} onClose={() => setViewing(null)}>
        {viewing && (
          <Flex vertical gap={20}>
            <Descriptions
              column={1}
              bordered
              size="small"
              items={[
                { key: "name", label: "姓名", children: viewing.display_name },
                { key: "username", label: "登录账号", children: viewing.username },
                {
                  key: "department",
                  label: "所属部门",
                  children: viewing.department_name || "未分配",
                },
                { key: "status", label: "账号状态", children: viewing.enabled ? "启用" : "停用" },
              ]}
            />
            <div>
              <Typography.Text strong>已分配角色</Typography.Text>
              <div style={{ marginTop: 10 }}>{roleTags(viewing)}</div>
            </div>
          </Flex>
        )}
      </Drawer>
      <Drawer
        title={editing === "new" ? "新增人员" : "编辑人员"}
        open={editing !== null}
        onClose={() => setEditing(null)}
        destroyOnHidden
        footer={
          <Flex justify="end" gap={8}>
            <Button onClick={() => setEditing(null)}>取消</Button>
            <Button type="primary" loading={busy.startsWith("user-")} onClick={() => form.submit()}>
              保存
            </Button>
          </Flex>
        }
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) => void save(values)}
          requiredMark={false}
        >
          <Form.Item
            name="display_name"
            label="姓名"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item
            name="username"
            label="登录账号"
            rules={[
              {
                required: true,
                pattern: /^[a-z0-9][a-z0-9._-]{0,79}$/,
                message: "请输入有效的小写账号",
              },
            ]}
          >
            <Input maxLength={80} disabled={editing !== "new"} autoComplete="off" />
          </Form.Item>
          {editing === "new" && (
            <Form.Item
              name="password"
              label="初始密码"
              extra="12–512 个字符。"
              rules={[{ required: true, min: 12 }]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
          )}
          <Form.Item name="department_id" label="所属部门">
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              options={data.departments.map((department) => ({
                value: department.id,
                label: `${department.name} (${department.code})`,
              }))}
            />
          </Form.Item>
          <Form.Item name="role_ids" label="角色" extra="角色的具体权限请前往“权限分配”页面维护。">
            <Select
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              options={data.roles.map((role) => ({ value: role.id, label: role.name }))}
            />
          </Form.Item>
          <Form.Item
            name="enabled"
            label="启用账号"
            valuePropName="checked"
            extra="停用后已有登录会话立即失效。"
          >
            <Switch disabled={editing === "new"} />
          </Form.Item>
        </Form>
      </Drawer>
      <Drawer
        title={`重置密码 · ${resetting?.display_name ?? ""}`}
        open={resetting !== null}
        onClose={() => setResetting(null)}
        destroyOnHidden
        footer={
          <Flex justify="end" gap={8}>
            <Button onClick={() => setResetting(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy.startsWith("user-password")}
              onClick={() => passwordForm.submit()}
            >
              确认重置
            </Button>
          </Flex>
        }
      >
        <Form
          form={passwordForm}
          layout="vertical"
          onFinish={(values) =>
            void (async () => {
              if (!resetting) return;
              const ok = await action(
                `user-password-${resetting.id}`,
                () =>
                  adminApi(`/identity/users/${resetting.id}/access`, {
                    method: "PATCH",
                    body: JSON.stringify({ enabled: resetting.enabled, password: values.password }),
                  }),
                "密码已重置，原登录会话已失效",
              );
              if (ok) setResetting(null);
            })()
          }
        >
          <Form.Item
            name="password"
            label="新密码"
            extra="至少 12 个字符。"
            rules={[{ required: true, min: 12 }]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Drawer>
    </>
  );
}
