import { useMemo, useState } from "react";
import {
  Button,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Select,
  Switch,
  Table,
  Tag,
  TreeSelect,
  Typography,
} from "antd";
import { Plus, RotateCcw, Search } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityDepartment, PanelProps } from "./catalog";
import { DateText, IdentityCard, TableActions, TenantSelect } from "./IdentityManagement";
import { useIdentityPage } from "./identityPagination";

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
  const [organizationId, setOrganizationId] = useState<string>();
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const [keyword, setKeyword] = useState("");
  const [enabled, setEnabled] = useState<boolean>();
  const [editing, setEditing] = useState<IdentityDepartment | "new" | null>(null);
  const [viewing, setViewing] = useState<IdentityDepartment | null>(null);
  const [form] = Form.useForm<DepartmentFields>();
  const { result, loading, error, reload } = useIdentityPage<IdentityDepartment>(
    "/identity/departments",
    {
      tenant_id: selectedTenant,
      organization_id: organizationId,
      keyword,
      enabled,
      page,
      page_size: pageSize,
    },
  );
  const departmentMap = useMemo(
    () => new Map(data.departments.map((item) => [item.id, item])),
    [data.departments],
  );
  const treeData = useMemo(() => {
    type TreeNode = { title: string; value: string; children: TreeNode[] };
    const build = (parentId: string | null): TreeNode[] =>
      data.departments
        .filter((item) => (item.parent_id ?? null) === parentId)
        .map((item) => ({
          title: `${item.name} (${item.code})`,
          value: item.id,
          children: build(item.id),
        }));
    return build(null);
  }, [data.departments]);

  function open(item: IdentityDepartment | "new") {
    form.setFieldsValue(
      item === "new"
        ? {
            code: "",
            name: "",
            enabled: true,
            ...(organizationId ? { organization_id: organizationId } : {}),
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
      <IdentityCard error={error}>
        <div className="eap-identity-filterbar">
          <Flex gap={12} wrap align="center">
            <TenantSelect
              tenants={data.tenants}
              value={selectedTenant}
              onChange={(value) => {
                onTenantChange?.(value);
                setOrganizationId(undefined);
                setPage(1);
              }}
            />
            <Select
              aria-label="筛选组织"
              placeholder="全部组织"
              allowClear
              style={{ width: 160 }}
              value={organizationId}
              onChange={(value) => {
                setOrganizationId(value);
                setPage(1);
              }}
              options={data.organizations
                .filter((item) => item.id === selectedTenant || item.id !== selectedTenant)
                .map((item) => ({ value: item.id, label: item.name }))}
            />
            <Input
              prefix={<Search size={15} />}
              placeholder="部门名称或编码"
              aria-label="搜索部门"
              value={keyword}
              onChange={(event) => {
                setKeyword(event.target.value);
                setPage(1);
              }}
              allowClear
              style={{ width: 220 }}
            />
            <Select
              aria-label="部门状态"
              value={enabled}
              onChange={(value) => {
                setEnabled(value);
                setPage(1);
              }}
              allowClear
              placeholder="全部状态"
              style={{ width: 110 }}
              options={[
                { value: true, label: "已启用" },
                { value: false, label: "已停用" },
              ]}
            />
            <Button
              icon={<RotateCcw size={14} />}
              onClick={() => {
                setKeyword("");
                setOrganizationId(undefined);
                setEnabled(undefined);
                setPage(1);
              }}
            >
              重置
            </Button>
          </Flex>
          <Button type="primary" icon={<Plus size={16} />} onClick={() => open("new")}>
            新增部门
          </Button>
        </div>
        <div style={{ height: "clamp(340px, calc(100dvh - 360px), 600px)" }}>
          <Table<IdentityDepartment>
            rowKey="id"
            loading={loading}
            dataSource={result.items}
            scroll={{
              x: 1000,
              y: "clamp(240px, calc(100dvh - 415px), 520px)",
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
                width: 130,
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
        <Flex justify="flex-end" style={{ padding: "12px 20px" }}>
          <Pagination
            current={page}
            pageSize={pageSize}
            total={result.total}
            showSizeChanger={false}
            showTotal={(total) => `共 ${total} 条`}
            onChange={setPage}
          />
        </Flex>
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
        title={editing === "new" ? "新增部门" : "编辑部门"}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={busy.startsWith("department-")}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={(values) => void save(values)}>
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
