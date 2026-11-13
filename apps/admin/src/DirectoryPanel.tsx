import { useState } from "react";
import {
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { Plus } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityDirectory, PanelProps } from "./catalog";
import {
  DateText,
  IdentityCard,
  IdentitySearch,
  IdentityBulkDelete,
  TableActions,
  TenantSelect,
} from "./IdentityManagement";
import { useAdminPage, useIdentityFilters } from "./pagination";

type DirectoryFields = Pick<IdentityDirectory, "code" | "name" | "description" | "enabled">;

export function DirectoryPanel({
  data,
  busy,
  action,
  selectedTenant,
  onTenantChange,
  resource,
  title,
}: PanelProps & { resource: "tenants" | "organizations"; title: string }) {
  const table = useIdentityFilters();
  const [editing, setEditing] = useState<IdentityDirectory | "new" | null>(null);
  const [viewing, setViewing] = useState<IdentityDirectory | null>(null);
  const [form] = Form.useForm<DirectoryFields>();
  const isTenant = resource === "tenants";
  const { result, loading, error, reload } = useAdminPage<IdentityDirectory>(
    `/identity/${resource}`,
    { tenant_id: selectedTenant, ...table.query, page: table.page, page_size: table.pageSize },
    data,
  );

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
      async () => {
        await adminApi(
          `/identity/${resource}${id ? `/${id}` : ""}${isTenant ? "" : `?tenant_id=${selectedTenant ?? ""}`}`,
          { method: id ? "PUT" : "POST", body: JSON.stringify(values) },
        );
        await reload();
      },
      id ? `${title}已更新` : `${title}已创建`,
    );
    if (ok) setEditing(null);
  }

  async function remove(item: IdentityDirectory) {
    const ok = await action(
      `${resource}-delete-${item.id}`,
      async () => {
        await adminApi(
          `/identity/${resource}/${item.id}${isTenant ? "" : `?tenant_id=${selectedTenant ?? ""}`}`,
          { method: "DELETE" },
        );
        await reload();
      },
      `${title}已删除`,
    );
    if (ok && viewing?.id === item.id) setViewing(null);
  }

  return (
    <>
      <IdentityCard
        error={error}
        filters={
          <IdentitySearch table={table} label={title} placeholder={`${title}名称或编码`}>
            {!isTenant && (
              <Form.Item label="租户">
                <TenantSelect
                  tenants={data.tenants}
                  value={selectedTenant ?? data.organization?.id}
                  onChange={(value) => onTenantChange?.(value)}
                />
              </Form.Item>
            )}
          </IdentitySearch>
        }
      >
        <div className="eap-table-toolbar">
          <Space size="middle" wrap>
            <Typography.Text strong>共 {result.total} 条</Typography.Text>
            <Typography.Text type="secondary">已选 {table.selectedKeys.length} 项</Typography.Text>
            <IdentityBulkDelete
              resource={resource}
              tenant={selectedTenant}
              table={table}
              busy={busy}
              action={action}
              onDeleted={reload}
            />
          </Space>
          <Button type="primary" icon={<Plus size={16} />} onClick={() => open("new")}>
            新增{title}
          </Button>
        </div>
        <div className="eap-table-viewport">
          <Table<IdentityDirectory>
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
              x: 950,
              y: "var(--eap-table-body-height, 400px)",
            }}
            pagination={false}
            columns={[
              {
                title: `${title}名称`,
                dataIndex: "name",
                render: (name, item) => (
                  <Button type="link" className="eap-table-link" onClick={() => setViewing(item)}>
                    {name}
                  </Button>
                ),
              },
              {
                title: "编码",
                dataIndex: "code",
                render: (code) => <Typography.Text code>{code}</Typography.Text>,
              },
              { title: "人员数", dataIndex: "member_count", width: 100 },
              { title: "部门数", dataIndex: "department_count", width: 100 },
              ...(isTenant
                ? [{ title: "组织数", dataIndex: "organization_count" as const, width: 100 }]
                : []),
              {
                title: "状态",
                dataIndex: "enabled",
                width: 100,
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
                      title={`删除${title}“${item.name}”？`}
                      description="有关联业务数据时不能删除，建议优先停用。"
                      okText="删除"
                      okButtonProps={{ danger: true }}
                      cancelText="取消"
                      onConfirm={() => void remove(item)}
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
      <Drawer
        title={`${title}详情`}
        open={viewing !== null}
        onClose={() => setViewing(null)}
        extra={
          <Button
            onClick={() => {
              if (viewing) open(viewing);
              setViewing(null);
            }}
          >
            编辑
          </Button>
        }
      >
        {viewing && (
          <Descriptions
            column={1}
            bordered
            items={[
              { key: "name", label: "名称", children: viewing.name },
              { key: "code", label: "编码", children: viewing.code },
              { key: "description", label: "说明", children: viewing.description || "暂无" },
              { key: "members", label: "人员数", children: viewing.member_count },
              { key: "departments", label: "部门数", children: viewing.department_count },
              { key: "status", label: "状态", children: viewing.enabled ? "启用" : "停用" },
              {
                key: "created",
                label: "创建时间",
                children: <DateText value={viewing.created_at ?? null} />,
              },
            ]}
          />
        )}
      </Drawer>
      <Modal
        forceRender
        title={editing === "new" ? `新增${title}` : `编辑${title}`}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={busy.startsWith(`${resource}-`)}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form
          name="directory-editor"
          form={form}
          layout="vertical"
          onFinish={(values) => void save(values)}
        >
          <Form.Item
            name="name"
            label={`${title}名称`}
            rules={[{ required: true, whitespace: true }]}
          >
            <Input maxLength={100} placeholder={`请输入${title}名称`} />
          </Form.Item>
          <Form.Item
            name="code"
            label={`${title}编码`}
            extra="用于唯一识别，使用小写字母、数字、点、下划线或连字符。"
            rules={[
              {
                required: true,
                pattern: /^[a-z0-9][a-z0-9._-]{0,79}$/,
                message: "请输入有效的小写编码",
              },
            ]}
          >
            <Input maxLength={80} placeholder="例如：enterprise-hq" />
          </Form.Item>
          <Form.Item name="description" label="说明">
            <Input.TextArea rows={3} maxLength={500} showCount />
          </Form.Item>
          <Form.Item name="enabled" label="启用状态" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
