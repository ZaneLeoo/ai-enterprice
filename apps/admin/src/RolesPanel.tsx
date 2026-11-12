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
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { Eye, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityRole, PanelProps } from "./catalog";

export function RolesPanel({ data, loading, busy, action }: PanelProps) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<IdentityRole | "new" | null>(null);
  const [viewing, setViewing] = useState<IdentityRole | null>(null);
  const [form] = Form.useForm<{ name: string; description: string; enabled: boolean }>();
  const filtered = data.roles.filter((role) =>
    [role.name, role.description].some((value) =>
      value.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  const memberCount = (role: IdentityRole) =>
    data.users.filter((user) => user.role_ids?.includes(role.id)).length;

  function open(role: IdentityRole | "new") {
    form.setFieldsValue(
      role === "new"
        ? { name: "", description: "", enabled: true }
        : { name: role.name, description: role.description, enabled: role.enabled },
    );
    setEditing(role);
  }

  async function save(values: { name: string; description: string; enabled: boolean }) {
    const current = editing === "new" ? null : editing;
    const ok = await action(
      `role-${current?.id ?? "create"}`,
      () =>
        adminApi(`/identity/roles${current ? `/${current.id}` : ""}`, {
          method: current ? "PUT" : "POST",
          body: JSON.stringify({
            ...values,
            permissions: current?.permissions ?? [],
            resources: current?.resources ?? [],
          }),
        }),
      current ? "角色已更新" : "角色已创建，请继续分配权限",
    );
    if (ok) setEditing(null);
  }

  return (
    <>
      <Card>
        <Flex justify="space-between" wrap gap={12} style={{ marginBottom: 18 }}>
          <Input
            prefix={<Search size={15} />}
            placeholder="搜索角色名称或说明"
            aria-label="搜索角色"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            allowClear
            style={{ maxWidth: 360 }}
          />
          <Button type="primary" icon={<Plus size={16} />} onClick={() => open("new")}>
            新增角色
          </Button>
        </Flex>
        <Table<IdentityRole>
          rowKey="id"
          loading={loading}
          dataSource={filtered}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            {
              title: "角色",
              render: (_, role) => (
                <Space orientation="vertical" size={2}>
                  <Typography.Text strong>{role.name}</Typography.Text>
                  <Typography.Text type="secondary">
                    {role.description || "暂无说明"}
                  </Typography.Text>
                </Space>
              ),
            },
            {
              title: "Agent",
              render: (_, role) =>
                `${role.resources.filter((grant) => grant.resource_type === "agent").length} 个`,
            },
            { title: "关联人员", render: (_, role) => `${memberCount(role)} 人` },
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
              width: 140,
              render: (_, role) => (
                <Space size={2}>
                  <Button
                    type="text"
                    icon={<Eye size={15} />}
                    aria-label={`查看角色 ${role.name}`}
                    onClick={() => setViewing(role)}
                  />
                  <Button
                    type="text"
                    icon={<Pencil size={15} />}
                    aria-label={`编辑角色 ${role.name}`}
                    onClick={() => open(role)}
                  />
                  <Popconfirm
                    title={`删除角色“${role.name}”？`}
                    description="仍分配给人员的角色不能删除。"
                    okText="删除"
                    okButtonProps={{ danger: true }}
                    cancelText="取消"
                    onConfirm={() =>
                      void action(
                        `role-delete-${role.id}`,
                        () => adminApi(`/identity/roles/${role.id}`, { method: "DELETE" }),
                        "角色已删除",
                      )
                    }
                  >
                    <Button
                      type="text"
                      danger
                      icon={<Trash2 size={15} />}
                      aria-label={`删除角色 ${role.name}`}
                    />
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>
      <Drawer title="角色详情" open={viewing !== null} onClose={() => setViewing(null)}>
        {viewing && (
          <Descriptions
            column={1}
            bordered
            size="small"
            items={[
              { key: "name", label: "角色名称", children: viewing.name },
              { key: "description", label: "说明", children: viewing.description || "暂无" },
              { key: "members", label: "关联人员", children: `${memberCount(viewing)} 人` },
              {
                key: "permissions",
                label: "Agent",
                children: `${viewing.resources.filter((grant) => grant.resource_type === "agent").length} 个`,
              },
              { key: "status", label: "状态", children: viewing.enabled ? "启用" : "停用" },
            ]}
          />
        )}
      </Drawer>
      <Drawer
        title={editing === "new" ? "新增角色" : "编辑角色"}
        open={editing !== null}
        onClose={() => setEditing(null)}
        destroyOnHidden
        footer={
          <Flex justify="end" gap={8}>
            <Button onClick={() => setEditing(null)}>取消</Button>
            <Button type="primary" loading={busy.startsWith("role-")} onClick={() => form.submit()}>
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
          <Form.Item name="name" label="角色名称" rules={[{ required: true, whitespace: true }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="description" label="角色说明">
            <Input.TextArea rows={4} maxLength={500} showCount />
          </Form.Item>
          <Form.Item
            name="enabled"
            label="启用角色"
            valuePropName="checked"
            extra="停用后，该角色的权限不再对人员生效。"
          >
            <Switch />
          </Form.Item>
        </Form>
      </Drawer>
    </>
  );
}
