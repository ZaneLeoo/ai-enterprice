import { useMemo, useState } from "react";
import {
  Button,
  Card,
  Drawer,
  Flex,
  Form,
  Input,
  Popconfirm,
  Select,
  Space,
  Spin,
  Switch,
  Tree,
  Typography,
  type TreeDataNode,
} from "antd";
import type { ReactNode } from "react";
import { Edit3, Plus, Trash2 } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityDepartment, PanelProps } from "./catalog";

type DepartmentFields = {
  code: string;
  name: string;
  parent_id?: string;
  enabled: boolean;
};

type DepartmentNode = TreeDataNode & { department: IdentityDepartment; renderTitle: ReactNode };

function makeTree(
  departments: IdentityDepartment[],
  onCreateChild: (department: IdentityDepartment) => void,
  onEdit: (department: IdentityDepartment) => void,
  onDelete: (department: IdentityDepartment) => void,
): DepartmentNode[] {
  const children = new Map<string | null, IdentityDepartment[]>();
  for (const department of departments) {
    const list = children.get(department.parent_id ?? null) ?? [];
    list.push(department);
    children.set(department.parent_id ?? null, list);
  }
  const build = (parentId: string | null): DepartmentNode[] =>
    (children.get(parentId) ?? []).map((department) => ({
      key: department.id,
      department,
      renderTitle: (
        <Flex justify="space-between" align="center" gap={16} style={{ width: "100%" }}>
          <Space size={8}>
            <Typography.Text strong={!department.enabled}>{department.name}</Typography.Text>
            <Typography.Text type="secondary">{department.code}</Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {department.member_count} 人
            </Typography.Text>
            {!department.enabled && <Typography.Text type="warning">已停用</Typography.Text>}
          </Space>
          <Space size={4} onClick={(event) => event.stopPropagation()}>
            <Button type="link" size="small" onClick={() => onCreateChild(department)}>
              新建下级
            </Button>
            <Button
              type="text"
              size="small"
              icon={<Edit3 size={14} />}
              aria-label={`编辑部门 ${department.name}`}
              onClick={() => onEdit(department)}
            />
            <Popconfirm
              title="删除这个部门？"
              description="有下级部门或人员时不能删除。"
              okText="删除"
              cancelText="取消"
              onConfirm={() => onDelete(department)}
            >
              <Button
                type="text"
                danger
                size="small"
                icon={<Trash2 size={14} />}
                aria-label={`删除部门 ${department.name}`}
              />
            </Popconfirm>
          </Space>
        </Flex>
      ),
      title: department.name,
      children: build(department.id),
    }));
  return build(null);
}

export function DepartmentsPanel({ data, loading, busy, action }: PanelProps) {
  const [editing, setEditing] = useState<IdentityDepartment | "new" | null>(null);
  const [editingOrganization, setEditingOrganization] = useState(false);
  const [form] = Form.useForm<DepartmentFields>();
  const [organizationForm] = Form.useForm<{ name: string }>();

  const options = useMemo(
    () =>
      data.departments.map((department) => ({
        value: department.id,
        label: `${department.name} (${department.code})`,
      })),
    [data.departments],
  );

  function openCreate(parent?: IdentityDepartment) {
    form.resetFields();
    form.setFieldsValue({ enabled: true, ...(parent ? { parent_id: parent.id } : {}) });
    setEditing("new");
  }

  function openEdit(department: IdentityDepartment) {
    form.resetFields();
    form.setFieldsValue({
      code: department.code,
      name: department.name,
      enabled: department.enabled,
      ...(department.parent_id ? { parent_id: department.parent_id } : {}),
    });
    setEditing(department);
  }

  async function save(values: DepartmentFields) {
    const id = editing && editing !== "new" ? editing.id : null;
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

  async function remove(department: IdentityDepartment) {
    await action(
      `department-delete-${department.id}`,
      () => adminApi(`/identity/departments/${department.id}`, { method: "DELETE" }),
      "部门已删除",
    );
  }

  async function saveOrganization(values: { name: string }) {
    const ok = await action(
      "organization-update",
      () =>
        adminApi("/identity/organization", {
          method: "PATCH",
          body: JSON.stringify({ name: values.name.trim() }),
        }),
      "组织名称已更新",
    );
    if (ok) setEditingOrganization(false);
  }

  return (
    <Card
      size="small"
      title={
        <Space size={8}>
          <span>{data.organization ? `组织与部门 · ${data.organization.name}` : "组织与部门"}</span>
          {data.organization && (
            <Button
              type="link"
              size="small"
              onClick={() => {
                if (data.organization)
                  organizationForm.setFieldsValue({ name: data.organization.name });
                setEditingOrganization(true);
              }}
            >
              编辑组织
            </Button>
          )}
        </Space>
      }
      extra={
        <Button type="primary" size="small" icon={<Plus size={13} />} onClick={() => openCreate()}>
          新建根部门
        </Button>
      }
    >
      {loading ? (
        <Spin />
      ) : (
        <Tree<DepartmentNode>
          blockNode
          showLine
          treeData={makeTree(data.departments, openCreate, openEdit, remove)}
          defaultExpandAll
          selectable={false}
          titleRender={(node) => node.renderTitle}
        />
      )}
      {!data.departments.length && (
        <Typography.Text type="secondary">还没有部门，可以先创建一个根部门。</Typography.Text>
      )}
      <Drawer
        title="编辑组织信息"
        open={editingOrganization}
        onClose={() => setEditingOrganization(false)}
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setEditingOrganization(false)}>取消</Button>
            <Button
              type="primary"
              loading={busy === "organization-update"}
              onClick={() => organizationForm.submit()}
            >
              保存
            </Button>
          </Flex>
        }
      >
        <Form
          name="identity-organization"
          form={organizationForm}
          layout="vertical"
          onFinish={(values) => void saveOrganization(values)}
        >
          <Form.Item name="name" label="组织名称" rules={[{ required: true, whitespace: true }]}>
            <Input maxLength={100} />
          </Form.Item>
        </Form>
      </Drawer>
      <Drawer
        title={editing === "new" ? "新建部门" : `编辑部门 · ${editing?.name ?? ""}`}
        open={editing !== null}
        onClose={() => setEditing(null)}
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setEditing(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy?.startsWith("department-")}
              onClick={() => form.submit()}
            >
              保存
            </Button>
          </Flex>
        }
      >
        <Form
          name="identity-department"
          form={form}
          layout="vertical"
          onFinish={(values) => void save(values)}
        >
          <Form.Item
            name="code"
            label="部门编码"
            rules={[
              { required: true, pattern: /^[a-z0-9][a-z0-9._-]{0,79}$/, message: "请输入小写编码" },
            ]}
          >
            <Input maxLength={80} placeholder="如 production" />
          </Form.Item>
          <Form.Item name="name" label="部门名称" rules={[{ required: true, whitespace: true }]}>
            <Input maxLength={100} placeholder="如 生产部" />
          </Form.Item>
          <Form.Item name="parent_id" label="上级部门">
            <Select
              allowClear
              options={options.filter(
                (option) => option.value !== (editing && editing !== "new" ? editing.id : null),
              )}
            />
          </Form.Item>
          <Form.Item name="enabled" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Drawer>
    </Card>
  );
}
