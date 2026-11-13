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
import { KeyRound, Plus, RotateCcw, Search } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityUser, PanelProps } from "./catalog";
import { IdentityCard, TableActions, TenantSelect } from "./IdentityManagement";
import { useIdentityPage } from "./identityPagination";

type UserFields = {
  username: string;
  display_name: string;
  password?: string;
  department_id?: string;
  role_ids: string[];
  enabled: boolean;
};

export function UsersPanel({ data, busy, action, selectedTenant, onTenantChange }: PanelProps) {
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const [keyword, setKeyword] = useState("");
  const [departmentId, setDepartmentId] = useState<string>();
  const [roleId, setRoleId] = useState<string>();
  const [enabled, setEnabled] = useState<boolean>();
  const [editing, setEditing] = useState<IdentityUser | "new" | null>(null);
  const [viewing, setViewing] = useState<IdentityUser | null>(null);
  const [resetting, setResetting] = useState<IdentityUser | null>(null);
  const [form] = Form.useForm<UserFields>();
  const [passwordForm] = Form.useForm<{ password: string }>();
  const { result, loading, error, reload } = useIdentityPage<IdentityUser>("/identity/users", {
    tenant_id: selectedTenant,
    keyword,
    department_id: departmentId,
    role_id: roleId,
    enabled,
    page,
    page_size: pageSize,
  });
  const roleMap = new Map(data.roles.map((role) => [role.id, role]));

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
        await adminApi(
          id
            ? `/identity/users/${id}/managed?tenant_id=${selectedTenant ?? ""}`
            : "/identity/users/managed",
          { method: id ? "PUT" : "POST", body: JSON.stringify(values) },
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
      <IdentityCard error={error}>
        <div className="eap-identity-filterbar">
          <Flex gap={12} wrap align="center">
            <TenantSelect
              tenants={data.tenants}
              value={selectedTenant}
              onChange={(value) => {
                onTenantChange?.(value);
                setPage(1);
              }}
            />
            <Input
              prefix={<Search size={15} />}
              placeholder="姓名或登录账号"
              aria-label="搜索人员"
              value={keyword}
              onChange={(event) => {
                setKeyword(event.target.value);
                setPage(1);
              }}
              allowClear
              style={{ width: 210 }}
            />
            <Select
              aria-label="筛选部门"
              placeholder="全部部门"
              allowClear
              showSearch
              optionFilterProp="label"
              style={{ width: 150 }}
              value={departmentId}
              onChange={(value) => {
                setDepartmentId(value);
                setPage(1);
              }}
              options={data.departments.map((item) => ({ value: item.id, label: item.name }))}
            />
            <Select
              aria-label="筛选角色"
              placeholder="全部角色"
              allowClear
              style={{ width: 140 }}
              value={roleId}
              onChange={(value) => {
                setRoleId(value);
                setPage(1);
              }}
              options={data.roles.map((item) => ({ value: item.id, label: item.name }))}
            />
            <Select
              aria-label="人员状态"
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
                setDepartmentId(undefined);
                setRoleId(undefined);
                setEnabled(undefined);
                setPage(1);
              }}
            >
              重置
            </Button>
          </Flex>
          <Button type="primary" icon={<Plus size={16} />} onClick={() => open("new")}>
            新增人员
          </Button>
        </div>
        <div style={{ height: "clamp(340px, calc(100dvh - 360px), 600px)" }}>
          <Table<IdentityUser>
            rowKey="id"
            loading={loading}
            dataSource={result.items}
            scroll={{
              x: 900,
              y: "clamp(240px, calc(100dvh - 415px), 520px)",
            }}
            pagination={false}
            columns={[
              {
                title: "人员",
                render: (_, user) => (
                  <Space>
                    <Avatar size={34}>{user.display_name.slice(0, 1)}</Avatar>
                    <Flex vertical gap={1} style={{ minWidth: 0, maxWidth: 220 }}>
                      <Button
                        type="link"
                        className="eap-table-link"
                        onClick={() => setViewing(user)}
                      >
                        {user.display_name}
                      </Button>
                      <Typography.Text type="secondary" ellipsis>
                        {user.username}
                      </Typography.Text>
                    </Flex>
                  </Space>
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
        title={editing === "new" ? "新增人员" : "编辑人员"}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={busy.startsWith("user-")}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={(values) => void save(values)}>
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
              options={data.departments.map((item) => ({
                value: item.id,
                label: `${item.name} (${item.code})`,
              }))}
            />
          </Form.Item>
          <Form.Item name="role_ids" label="角色" extra="角色权限可在“权限分配”页面统一维护。">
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
