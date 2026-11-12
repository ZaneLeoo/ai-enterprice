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
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { Eye, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityDepartment, PanelProps } from "./catalog";

type DepartmentFields = { code: string; name: string; parent_id?: string; enabled: boolean };

export function DepartmentsPanel({ data, loading, busy, action }: PanelProps) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<IdentityDepartment | "new" | null>(null);
  const [viewing, setViewing] = useState<IdentityDepartment | null>(null);
  const [form] = Form.useForm<DepartmentFields>();
  const departmentMap = useMemo(
    () => new Map(data.departments.map((item) => [item.id, item])),
    [data.departments],
  );
  const filtered = data.departments.filter((item) =>
    [item.name, item.code].some((value) =>
      value.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );

  function open(item: IdentityDepartment | "new") {
    form.setFieldsValue(
      item === "new"
        ? { code: "", name: "", enabled: true }
        : {
            code: item.code,
            name: item.name,
            enabled: item.enabled,
            ...(item.parent_id ? { parent_id: item.parent_id } : {}),
          },
    );
    setEditing(item);
  }

  async function save(values: DepartmentFields) {
    const id = editing === "new" ? null : editing?.id;
    const ok = await action(
      `department-${id ?? "create"}`,
      () =>
        adminApi(`/identity/departments${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify({ ...values, parent_id: values.parent_id ?? null }),
        }),
      id ? "部门已更新" : "部门已创建",
    );
    if (ok) setEditing(null);
  }

  return (
    <>
      <Card>
        <Flex justify="space-between" wrap gap={12} style={{ marginBottom: 18 }}>
          <Input
            prefix={<Search size={15} />}
            placeholder="搜索部门名称或编码"
            aria-label="搜索部门"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            allowClear
            style={{ maxWidth: 360 }}
          />
          <Button type="primary" icon={<Plus size={16} />} onClick={() => open("new")}>
            新增部门
          </Button>
        </Flex>
        <Table<IdentityDepartment>
          rowKey="id"
          loading={loading}
          dataSource={filtered}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            {
              title: "部门名称",
              dataIndex: "name",
              render: (name, item) => (
                <Button type="link" style={{ padding: 0 }} onClick={() => setViewing(item)}>
                  {name}
                </Button>
              ),
            },
            {
              title: "部门编码",
              dataIndex: "code",
              render: (code) => <Typography.Text code>{code}</Typography.Text>,
            },
            {
              title: "上级部门",
              dataIndex: "parent_id",
              render: (id) => (id ? departmentMap.get(id)?.name : "根部门"),
            },
            { title: "人员数", dataIndex: "member_count", width: 100 },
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
              render: (_, item) => (
                <Space size={2}>
                  <Button
                    type="text"
                    icon={<Eye size={15} />}
                    aria-label={`查看部门 ${item.name}`}
                    onClick={() => setViewing(item)}
                  />
                  <Button
                    type="text"
                    icon={<Pencil size={15} />}
                    aria-label={`编辑部门 ${item.name}`}
                    onClick={() => open(item)}
                  />
                  <Popconfirm
                    title={`删除部门“${item.name}”？`}
                    description="有下级部门或人员时不能删除。"
                    okText="删除"
                    okButtonProps={{ danger: true }}
                    cancelText="取消"
                    onConfirm={() =>
                      void action(
                        `department-delete-${item.id}`,
                        () => adminApi(`/identity/departments/${item.id}`, { method: "DELETE" }),
                        "部门已删除",
                      )
                    }
                  >
                    <Button
                      type="text"
                      danger
                      icon={<Trash2 size={15} />}
                      aria-label={`删除部门 ${item.name}`}
                    />
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>
      <Drawer title="部门详情" open={viewing !== null} onClose={() => setViewing(null)}>
        {viewing && (
          <Descriptions
            column={1}
            bordered
            size="small"
            items={[
              { key: "name", label: "部门名称", children: viewing.name },
              { key: "code", label: "部门编码", children: viewing.code },
              {
                key: "parent",
                label: "上级部门",
                children: viewing.parent_id ? departmentMap.get(viewing.parent_id)?.name : "根部门",
              },
              { key: "members", label: "直属人员", children: `${viewing.member_count} 人` },
              { key: "status", label: "状态", children: viewing.enabled ? "启用" : "停用" },
            ]}
          />
        )}
      </Drawer>
      <Drawer
        title={editing === "new" ? "新增部门" : "编辑部门"}
        open={editing !== null}
        onClose={() => setEditing(null)}
        destroyOnHidden
        footer={
          <Flex justify="end" gap={8}>
            <Button onClick={() => setEditing(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy.startsWith("department-")}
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
          <Form.Item name="name" label="部门名称" rules={[{ required: true, whitespace: true }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item
            name="code"
            label="部门编码"
            rules={[
              {
                required: true,
                pattern: /^[a-z0-9][a-z0-9._-]{0,79}$/,
                message: "请输入有效的小写编码",
              },
            ]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item name="parent_id" label="上级部门" extra="不选择即为根部门。">
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              options={data.departments
                .filter((item) => item.id !== (editing !== "new" ? editing?.id : null))
                .map((item) => ({ value: item.id, label: `${item.name} (${item.code})` }))}
            />
          </Form.Item>
          <Form.Item name="enabled" label="启用状态" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Drawer>
    </>
  );
}
