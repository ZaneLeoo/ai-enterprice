import { useState } from "react";
import {
  Avatar,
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
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { KeyRound, Plus } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityUser, PanelProps } from "./catalog";
import {
  DateText,
  IdentityCard,
  IdentitySearch,
  IdentityBulkDelete,
  TableActions,
  TenantSelect,
} from "./IdentityManagement";
import { useAdminPage, useIdentityFilters } from "./pagination";

type UserFields = {
  username: string;
  display_name: string;
  external_username?: string;
  password?: string;
  department_id?: string;
  role_ids: string[];
  enabled: boolean;
};

export function UsersPanel({ data, busy, action, selectedTenant, onTenantChange }: PanelProps) {
  const table = useIdentityFilters();
  const [editing, setEditing] = useState<IdentityUser | "new" | null>(null);
  const [viewing, setViewing] = useState<IdentityUser | null>(null);
  const [resetting, setResetting] = useState<IdentityUser | null>(null);
  const [form] = Form.useForm<UserFields>();
  const [passwordForm] = Form.useForm<{ password: string }>();
  const { result, loading, error, reload } = useAdminPage<IdentityUser>(
    "/identity/users",
    { tenant_id: selectedTenant, ...table.query, page: table.page, page_size: table.pageSize },
    data,
  );
  const roleMap = new Map(data.roles.map((role) => [role.id, role]));

  function open(user: IdentityUser | "new") {
    form.resetFields();
    form.setFieldsValue(
      user === "new"
        ? {
            username: "",
            display_name: "",
            external_username: "",
            password: "",
            role_ids: [],
            enabled: true,
          }
        : {
            username: user.username,
            display_name: user.display_name,
            external_username: user.external_username ?? "",
            ...(user.department_id ? { department_id: user.department_id } : {}),
            role_ids: user.role_ids ?? [],
            enabled: user.enabled,
          },
    );
    setEditing(user);
  }

  async function save(values: UserFields) {
    const id = editing === "new" ? null : editing?.id;
    const payload = {
      ...values,
      external_username: values.external_username?.trim() || null,
    };
    const ok = await action(
      `user-${id ?? "create"}`,
      async () => {
        await adminApi(
          id
            ? `/identity/users/${id}/managed?tenant_id=${selectedTenant ?? ""}`
            : `/identity/users/managed?tenant_id=${selectedTenant ?? ""}`,
          { method: id ? "PUT" : "POST", body: JSON.stringify(payload) },
        );
        await reload();
      },
      id ? "人员已更新" : "人员已创建",
    );
    if (ok) setEditing(null);
  }

  const roleTags = (user: IdentityUser) =>
    user.role_ids?.length ? (
      <Space wrap size={[4, 4]}>
        {user.role_ids.slice(0, 2).map((id) => (
          <Tag key={id}>{roleMap.get(id)?.name ?? id}</Tag>
        ))}
        {user.role_ids.length > 2 && <Tag>+{user.role_ids.length - 2}</Tag>}
      </Space>
    ) : (
      <Typography.Text type="secondary">未分配</Typography.Text>
    );

  return (
    <>
      <IdentityCard
        error={error}
        filters={
          <IdentitySearch table={table} label="人员" placeholder="姓名或登录账号">
            <Form.Item label="租户">
              <TenantSelect
                tenants={data.tenants}
                value={selectedTenant ?? data.organization?.id}
                onChange={(value) => onTenantChange?.(value)}
              />
            </Form.Item>
            <Form.Item label="部门" name="department_id">
              <Select
                aria-label="筛选部门"
                placeholder="全部部门"
                showSearch
                optionFilterProp="label"
                allowClear
                options={data.departments.map((item) => ({ value: item.id, label: item.name }))}
              />
            </Form.Item>
            <Form.Item label="角色" name="role_id">
              <Select
                aria-label="筛选角色"
                placeholder="全部角色"
                allowClear
                options={data.roles.map((item) => ({ value: item.id, label: item.name }))}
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
              resource="users"
              tenant={selectedTenant}
              table={table}
              busy={busy}
              action={action}
              onDeleted={reload}
            />
          </Space>
          <Button type="primary" icon={<Plus size={16} />} onClick={() => open("new")}>
            新增人员
          </Button>
        </div>
        <div className="eap-table-viewport">
          <Table<IdentityUser>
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
              x: 1150,
              y: "var(--eap-table-body-height, 400px)",
            }}
            pagination={false}
            columns={[
              {
                title: "人员",
                width: 180,
                render: (_, user) => (
                  <Space>
                    <Avatar size={34}>{user.display_name.slice(0, 1)}</Avatar>
                    <Button type="link" className="eap-table-link" onClick={() => setViewing(user)}>
                      {user.display_name}
                    </Button>
                  </Space>
                ),
              },
              { title: "登录账号", dataIndex: "username", width: 150, ellipsis: true },
              {
                title: "映射用户名",
                dataIndex: "external_username",
                width: 150,
                ellipsis: true,
                render: (value: string | null | undefined) =>
                  value ? (
                    <Tag color="blue">{value}</Tag>
                  ) : (
                    <Typography.Text type="secondary">同登录账号</Typography.Text>
                  ),
              },
              { title: "部门", dataIndex: "department_name", render: (name) => name || "未分配" },
              { title: "角色", render: (_, user) => roleTags(user) },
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
                width: 210,
                render: (_, user) => (
                  <TableActions>
                    <Button type="link" size="small" onClick={() => open(user)}>
                      编辑
                    </Button>
                    <Button
                      type="link"
                      size="small"
                      icon={<KeyRound size={13} />}
                      onClick={() => {
                        passwordForm.resetFields();
                        setResetting(user);
                      }}
                    >
                      重置密码
                    </Button>
                    <Popconfirm
                      title={`删除人员“${user.display_name}”？`}
                      description="已有会话或业务记录的人员只能停用。"
                      okText="删除"
                      okButtonProps={{ danger: true }}
                      cancelText="取消"
                      onConfirm={() =>
                        void action(
                          `user-delete-${user.id}`,
                          async () => {
                            await adminApi(
                              `/identity/users/${user.id}?tenant_id=${selectedTenant ?? ""}`,
                              { method: "DELETE" },
                            );
                            await reload();
                          },
                          "人员已删除",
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
      <Drawer
        title="人员详情"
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
          <Flex vertical gap={20}>
            <Descriptions
              column={1}
              bordered
              items={[
                { key: "name", label: "姓名", children: viewing.display_name },
                { key: "username", label: "登录账号", children: viewing.username },
                {
                  key: "external_username",
                  label: "外部映射用户名",
                  children: viewing.external_username || "同登录账号",
                },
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
      <Modal
        forceRender
        title={editing === "new" ? "新增人员" : "编辑人员"}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={busy.startsWith("user-")}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form
          name="user-editor"
          form={form}
          layout="vertical"
          onFinish={(values) => void save(values)}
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
          <Form.Item
            name="external_username"
            label="外部映射用户名"
            extra="调用开启身份透传的 MCP/ERP 服务时作为 X-EAP-Username 传入；留空则默认沿用登录账号。"
            rules={[
              {
                pattern: /^$|^[A-Za-z0-9][A-Za-z0-9._@-]{0,79}$/,
                message: "仅支持字母、数字及 . _ @ -",
              },
            ]}
          >
            <Input
              maxLength={80}
              allowClear
              placeholder="例如：admin 或业务系统登录名（留空同登录账号）"
              autoComplete="off"
            />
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
              options={data.departments.map((item) => ({
                value: item.id,
                label: `${item.name} (${item.code})`,
              }))}
            />
          </Form.Item>
          <Form.Item name="role_ids" label="角色" extra="角色用于组织分类和人员分组。">
            <Select
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              options={data.roles.map((item) => ({ value: item.id, label: item.name }))}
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
      </Modal>
      <Modal
        forceRender
        title={`重置密码 · ${resetting?.display_name ?? ""}`}
        open={resetting !== null}
        onCancel={() => setResetting(null)}
        onOk={() => passwordForm.submit()}
        confirmLoading={busy.startsWith("user-password")}
        okText="确认重置"
        cancelText="取消"
        destroyOnHidden
      >
        <Form
          name="user-password"
          form={passwordForm}
          layout="vertical"
          onFinish={(values) =>
            void (async () => {
              if (!resetting) return;
              const ok = await action(
                `user-password-${resetting.id}`,
                () =>
                  adminApi(
                    `/identity/users/${resetting.id}/access?tenant_id=${selectedTenant ?? ""}`,
                    {
                      method: "PATCH",
                      body: JSON.stringify({
                        enabled: resetting.enabled,
                        password: values.password,
                      }),
                    },
                  ),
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
      </Modal>
    </>
  );
}
