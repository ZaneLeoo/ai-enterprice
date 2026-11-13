import { useMemo, useState } from "react";
import {
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  TreeSelect,
  Typography,
} from "antd";
import { Plus } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityDepartment, PanelProps } from "./catalog";
import {
  DateText,
  IdentityCard,
  IdentitySearch,
  IdentityBulkDelete,
  TableActions,
  TenantSelect,
} from "./IdentityManagement";
import { useAdminPage, useIdentityFilters } from "./pagination";

type DepartmentFields = {
  code: string;
  name: string;
  parent_id?: string;
  organization_id?: string;
  enabled: boolean;
};

export function DepartmentsPanel({
  data,
  busy,
  action,
  selectedTenant,
  onTenantChange,
}: PanelProps) {
  const table = useIdentityFilters();
  const [editing, setEditing] = useState<IdentityDepartment | "new" | null>(null);
  const [viewing, setViewing] = useState<IdentityDepartment | null>(null);
  const [form] = Form.useForm<DepartmentFields>();
  const organizationId = Form.useWatch("organization_id", form);
  const { result, loading, error, reload } = useAdminPage<IdentityDepartment>(
    "/identity/departments",
    { tenant_id: selectedTenant, ...table.query, page: table.page, page_size: table.pageSize },
    data,
  );
  const departmentMap = useMemo(
    () => new Map(data.departments.map((item) => [item.id, item])),
    [data.departments],
  );
  const treeData = useMemo(() => {
    type TreeNode = { title: string; value: string; children: TreeNode[] };
    const build = (parentId: string | null): TreeNode[] =>
      data.departments
        .filter(
          (item) =>
            item.organization_id === organizationId && (item.parent_id ?? null) === parentId,
        )
        .map((item) => ({
          title: `${item.name} (${item.code})`,
          value: item.id,
          children: build(item.id),
        }));
    return build(null);
  }, [data.departments, organizationId]);

  function open(item: IdentityDepartment | "new") {
    form.resetFields();
    form.setFieldsValue(
      item === "new"
        ? {
            code: "",
            name: "",
            enabled: true,
            organization_id: table.form.getFieldValue("organization_id"),
          }
        : {
            code: item.code,
            name: item.name,
            enabled: item.enabled,
            ...(item.organization_id ? { organization_id: item.organization_id } : {}),
            ...(item.parent_id ? { parent_id: item.parent_id } : {}),
          },
    );
    setEditing(item);
  }

  async function save(values: DepartmentFields) {
    const id = editing === "new" ? null : editing?.id;
    const ok = await action(
      `department-${id ?? "create"}`,
      async () => {
        await adminApi(
          `/identity/departments${id ? `/${id}` : ""}?tenant_id=${selectedTenant ?? ""}`,
          {
            method: id ? "PUT" : "POST",
            body: JSON.stringify({ ...values, parent_id: values.parent_id ?? null }),
          },
        );
        await reload();
      },
      id ? "部门已更新" : "部门已创建",
    );
    if (ok) setEditing(null);
  }

  return (
    <>
      <IdentityCard
        error={error}
        filters={
          <IdentitySearch table={table} label="部门" placeholder="部门名称或编码">
            <Form.Item label="租户">
              <TenantSelect
                tenants={data.tenants}
                value={selectedTenant ?? data.organization?.id}
                onChange={(value) => onTenantChange?.(value)}
              />
            </Form.Item>
            <Form.Item label="组织" name="organization_id">
              <Select
                aria-label="筛选组织"
                placeholder="全部组织"
                allowClear
                options={data.organizations.map((item) => ({ value: item.id, label: item.name }))}
              />
            </Form.Item>
          </IdentitySearch>
        }
      >
        <div className="eap-table-toolbar">
          <Space size="middle" wrap>
            <Typography.Text strong>共 {result.total} 条</Typography.Text>
            <Typography.Text type="secondary">已选 {table.selectedKeys.length} 项</Typography.Text>
            <IdentityBulkDelete
              resource="departments"
              tenant={selectedTenant}
              table={table}
              busy={busy}
              action={action}
              onDeleted={reload}
            />
          </Space>
          <Button type="primary" icon={<Plus size={16} />} onClick={() => open("new")}>
            新增部门
          </Button>
        </div>
        <div className="eap-table-viewport">
          <Table<IdentityDepartment>
            className="eap-identity-table"
            size="middle"
            bordered
            rowSelection={{
              selectedRowKeys: table.selectedKeys,
              onChange: table.setSelectedKeys,
              preserveSelectedRowKeys: true,
            }}
            rowKey="id"
            loading={loading}
            dataSource={result.items}
            scroll={{
              x: 1000,
              y: "var(--eap-table-body-height, 400px)",
            }}
            pagination={false}
            columns={[
              {
                title: "部门名称",
                dataIndex: "name",
                render: (name, item) => (
                  <Button type="link" className="eap-table-link" onClick={() => setViewing(item)}>
                    {name}
                  </Button>
                ),
              },
              {
                title: "部门编码",
                dataIndex: "code",
                render: (code) => <Typography.Text code>{code}</Typography.Text>,
              },
              { title: "所属组织", dataIndex: "organization_name", render: (name) => name || "—" },
              {
                title: "上级部门",
                dataIndex: "parent_id",
                render: (id) => (id ? departmentMap.get(id)?.name : "根部门"),
              },
              { title: "人员数", dataIndex: "member_count", width: 90 },
              {
                title: "状态",
                dataIndex: "enabled",
                width: 90,
                render: (value) => (
                  <Tag color={value ? "success" : "default"}>{value ? "启用" : "停用"}</Tag>
                ),
              },
              {
                title: "创建时间",
                dataIndex: "created_at",
                width: 168,
                render: (value) => <DateText value={value} />,
              },
              {
                title: "操作",
                fixed: "right",
                width: 160,
                render: (_, item) => (
                  <TableActions>
                    <Button type="link" size="small" onClick={() => open(item)}>
                      编辑
                    </Button>
                    <Popconfirm
                      title={`删除部门“${item.name}”？`}
                      description="有下级部门或人员时不能删除。"
                      okText="删除"
                      okButtonProps={{ danger: true }}
                      cancelText="取消"
                      onConfirm={() =>
                        void action(
                          `department-delete-${item.id}`,
                          async () => {
                            await adminApi(
                              `/identity/departments/${item.id}?tenant_id=${selectedTenant ?? ""}`,
                              { method: "DELETE" },
                            );
                            await reload();
                          },
                          "部门已删除",
                        )
                      }
                    >
                      <Button type="link" danger size="small">
                        删除
                      </Button>
                    </Popconfirm>
                  </TableActions>
                ),
              },
            ]}
          />
        </div>
        <div className="eap-table-pager">
          <Pagination
            current={result.page}
            pageSize={table.pageSize}
            total={result.total}
            showSizeChanger
            pageSizeOptions={[10, 20, 50, 100]}
            showQuickJumper
            showTotal={(total) => `共 ${total} 条`}
            onChange={table.changePage}
          />
        </div>
      </IdentityCard>
      <Drawer title="部门详情" open={viewing !== null} onClose={() => setViewing(null)}>
        {viewing && (
          <Descriptions
            column={1}
            bordered
            items={[
              { key: "name", label: "部门名称", children: viewing.name },
              { key: "code", label: "部门编码", children: viewing.code },
              {
                key: "organization",
                label: "所属组织",
                children: viewing.organization_name || "—",
              },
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
      <Modal
        forceRender
        title={editing === "new" ? "新增部门" : "编辑部门"}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={busy.startsWith("department-")}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form
          name="department-editor"
          form={form}
          layout="vertical"
          onFinish={(values) => void save(values)}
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
          <Form.Item
            name="organization_id"
            label="所属组织"
            rules={[{ required: true, message: "请选择所属组织" }]}
          >
            <Select
              onChange={() => form.setFieldValue("parent_id", undefined)}
              options={data.organizations.map((item) => ({ value: item.id, label: item.name }))}
            />
          </Form.Item>
          <Form.Item
            name="parent_id"
            label="上级部门"
            extra="不选择即为根部门；不能选择自身或下级部门。"
          >
            <TreeSelect
              treeData={treeData}
              allowClear
              showSearch
              treeNodeFilterProp="title"
              treeDefaultExpandAll
            />
          </Form.Item>
          <Form.Item name="enabled" label="启用状态" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
