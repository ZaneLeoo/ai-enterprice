import { useMemo, useState } from "react";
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
import type { IdentityDirectory, PanelProps } from "./catalog";

type DirectoryFields = Pick<IdentityDirectory, "code" | "name" | "description" | "enabled">;

export function DirectoryPanel({
  data,
  loading,
  busy,
  action,
  resource,
  title,
}: PanelProps & { resource: "tenants" | "organizations"; title: string }) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<IdentityDirectory | "new" | null>(null);
  const [viewing, setViewing] = useState<IdentityDirectory | null>(null);
  const [form] = Form.useForm<DirectoryFields>();
  const items = resource === "tenants" ? data.tenants : data.organizations;
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return items.filter((item) =>
      [item.name, item.code, item.description].some((value) =>
        value.toLowerCase().includes(keyword),
      ),
    );
  }, [items, query]);

  function open(item: IdentityDirectory | "new") {
    form.setFieldsValue(
      item === "new"
        ? { code: "", name: "", description: "", enabled: true }
        : {
            code: item.code,
            name: item.name,
            description: item.description,
            enabled: item.enabled,
          },
    );
    setEditing(item);
  }

  async function save(values: DirectoryFields) {
    const id = editing === "new" ? null : editing?.id;
    const ok = await action(
      `${resource}-${id ?? "create"}`,
      () =>
        adminApi(`/identity/${resource}${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify(values),
        }),
      id ? `${title}已更新` : `${title}已创建`,
    );
    if (ok) setEditing(null);
  }

  async function remove(item: IdentityDirectory) {
    const ok = await action(
      `${resource}-delete-${item.id}`,
      () => adminApi(`/identity/${resource}/${item.id}`, { method: "DELETE" }),
      `${title}已删除`,
    );
    if (ok && viewing?.id === item.id) setViewing(null);
  }

  const actions = (item: IdentityDirectory) => (
    <Space size={2}>
      <Button
        type="text"
        icon={<Eye size={15} />}
        aria-label={`查看${title} ${item.name}`}
        onClick={() => setViewing(item)}
      />
      <Button
        type="text"
        icon={<Pencil size={15} />}
        aria-label={`编辑${title} ${item.name}`}
        onClick={() => open(item)}
      />
      <Popconfirm
        title={`删除${title}“${item.name}”？`}
        description={
          resource === "tenants"
            ? "仅没有关联业务数据的租户可以删除。"
            : "请先移除组织内的人员与部门。"
        }
        okText="删除"
        okButtonProps={{ danger: true }}
        cancelText="取消"
        onConfirm={() => void remove(item)}
      >
        <Button
          type="text"
          danger
          icon={<Trash2 size={15} />}
          aria-label={`删除${title} ${item.name}`}
        />
      </Popconfirm>
    </Space>
  );

  return (
    <>
      <Card>
        <Flex justify="space-between" wrap gap={12} style={{ marginBottom: 18 }}>
          <Input
            prefix={<Search size={15} />}
            placeholder={`搜索${title}名称、编码或说明`}
            aria-label={`搜索${title}`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            allowClear
            style={{ maxWidth: 360 }}
          />
          <Button type="primary" icon={<Plus size={16} />} onClick={() => open("new")}>
            新增{title}
          </Button>
        </Flex>
        <Table<IdentityDirectory>
          rowKey="id"
          loading={loading}
          dataSource={filtered}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            {
              title: `${title}名称`,
              render: (_, item) => (
                <Space orientation="vertical" size={2}>
                  <Typography.Text strong>{item.name}</Typography.Text>
                  <Typography.Text type="secondary">
                    {item.description || "暂无说明"}
                  </Typography.Text>
                </Space>
              ),
            },
            {
              title: "编码",
              dataIndex: "code",
              render: (code) => <Typography.Text code>{code}</Typography.Text>,
            },
            { title: "人员", dataIndex: "member_count", width: 90 },
            { title: "部门", dataIndex: "department_count", width: 90 },
            { title: "角色", dataIndex: "role_count", width: 90 },
            {
              title: "状态",
              dataIndex: "enabled",
              width: 90,
              render: (enabled) => (
                <Tag color={enabled ? "success" : "default"}>{enabled ? "启用" : "停用"}</Tag>
              ),
            },
            { title: "操作", width: 140, render: (_, item) => actions(item) },
          ]}
        />
      </Card>
      <Drawer title={`${title}详情`} open={viewing !== null} onClose={() => setViewing(null)}>
        {viewing && (
          <Descriptions
            column={1}
            bordered
            size="small"
            items={[
              { key: "name", label: "名称", children: viewing.name },
              { key: "code", label: "编码", children: viewing.code },
              { key: "description", label: "说明", children: viewing.description || "暂无" },
              { key: "members", label: "人员数", children: viewing.member_count },
              { key: "departments", label: "部门数", children: viewing.department_count },
              { key: "roles", label: "角色数", children: viewing.role_count },
              { key: "status", label: "状态", children: viewing.enabled ? "启用" : "停用" },
            ]}
          />
        )}
      </Drawer>
      <Drawer
        title={editing === "new" ? `新增${title}` : `编辑${title}`}
        open={editing !== null}
        onClose={() => setEditing(null)}
        destroyOnHidden
        footer={
          <Flex justify="end" gap={8}>
            <Button onClick={() => setEditing(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy.startsWith(`${resource}-`)}
              onClick={() => form.submit()}
            >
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
            name="name"
            label={`${title}名称`}
            rules={[{ required: true, whitespace: true }]}
          >
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item
            name="code"
            label={`${title}编码`}
            extra="创建后用于登录与数据归属，不建议频繁修改。"
            rules={[
              {
                required: true,
                pattern: /^[a-z0-9][a-z0-9._-]{0,79}$/,
                message: "使用小写字母、数字、点、下划线或连字符",
              },
            ]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item name="description" label="说明">
            <Input.TextArea rows={4} maxLength={500} showCount />
          </Form.Item>
          <Form.Item
            name="enabled"
            label="启用状态"
            valuePropName="checked"
            extra="停用后该范围内人员无法登录。"
          >
            <Switch />
          </Form.Item>
        </Form>
      </Drawer>
    </>
  );
}
