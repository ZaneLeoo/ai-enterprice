import { useState } from "react";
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
  Typography,
} from "antd";
import { KeyRound, Plus, RotateCcw, Search } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityRole, PanelProps } from "./catalog";
import { DateText, IdentityCard, TableActions, TenantSelect } from "./IdentityManagement";
import { useIdentityPage } from "./identityPagination";

export function RolesPanel({
  data,
  busy,
  action,
  selectedTenant,
  onTenantChange,
  onConfigureRole,
}: PanelProps) {
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const [keyword, setKeyword] = useState("");
  const [enabled, setEnabled] = useState<boolean>();
  const [editing, setEditing] = useState<IdentityRole | "new" | null>(null);
  const [viewing, setViewing] = useState<IdentityRole | null>(null);
  const [form] = Form.useForm<{ name: string; description: string; enabled: boolean }>();
  const { result, loading, error, reload } = useIdentityPage<IdentityRole>("/identity/roles", {
    tenant_id: selectedTenant,
    keyword,
    enabled,
    page,
    page_size: pageSize,
  });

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
      async () => {
        await adminApi(
          `/identity/roles${current ? `/${current.id}` : ""}?tenant_id=${selectedTenant ?? ""}`,
          {
            method: current ? "PUT" : "POST",
            body: JSON.stringify({
              ...values,
              permissions: current?.permissions ?? [],
              agent_ids: current?.agent_ids ?? [],
            }),
          },
        );
        await reload();
      },
      current ? "角色已更新" : "角色已创建，请继续分配权限",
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
                setPage(1);
              }}
            />
            <Input
              prefix={<Search size={15} />}
              placeholder="角色名称或说明"
              aria-label="搜索角色"
              value={keyword}
              onChange={(event) => {
                setKeyword(event.target.value);
                setPage(1);
              }}
              allowClear
              style={{ width: 240 }}
            />
            <Select
              aria-label="角色状态"
              value={enabled}
              onChange={(value) => {
                setEnabled(value);
                setPage(1);
              }}
              allowClear
              placeholder="全部状态"
              style={{ width: 120 }}
              options={[
                { value: true, label: "已启用" },
                { value: false, label: "已停用" },
              ]}
            />
            <Button
              icon={<RotateCcw size={14} />}
              onClick={() => {
                setKeyword("");
                setEnabled(undefined);
                setPage(1);
              }}
            >
              重置
            </Button>
          </Flex>
          <Button type="primary" icon={<Plus size={16} />} onClick={() => open("new")}>
            新增角色
          </Button>
        </div>
        <div style={{ height: "clamp(340px, calc(100dvh - 360px), 600px)" }}>
          <Table<IdentityRole>
            rowKey="id"
            loading={loading}
            dataSource={result.items}
            scroll={{
              x: 850,
              y: "clamp(240px, calc(100dvh - 415px), 520px)",
            }}
            pagination={false}
            columns={[
              {
                title: "角色名称",
                render: (_, role) => (
                  <Flex vertical gap={3} style={{ minWidth: 0, maxWidth: 280 }}>
                    <Button type="link" className="eap-table-link" onClick={() => setViewing(role)}>
                      {role.name}
                    </Button>
                    <Typography.Text
                      type="secondary"
                      ellipsis={{ tooltip: role.description }}
                      style={{ fontSize: 12 }}
                    >
                      {role.description || "暂无说明"}
                    </Typography.Text>
                  </Flex>
                ),
              },
              {
                title: "关联人员",
                dataIndex: "member_count",
                width: 110,
                render: (count) => `${count} 人`,
              },
              {
                title: "Agent 授权",
                dataIndex: "agent_count",
                width: 120,
                render: (count) => `${count} 个`,
              },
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
                width: 220,
                render: (_, item) => (
                  <TableActions>
                    <Button type="link" size="small" onClick={() => open(item)}>
                      编辑
                    </Button>
                    <Button
                      type="link"
                      size="small"
                      icon={<KeyRound size={13} />}
                      onClick={() => onConfigureRole?.(item.id)}
                    >
                      配置权限
                    </Button>
                    <Popconfirm
                      title={`删除角色“${item.name}”？`}
                      description="仍分配给人员的角色不能删除。"
                      okText="删除"
                      okButtonProps={{ danger: true }}
                      cancelText="取消"
                      onConfirm={() =>
                        void action(
                          `role-delete-${item.id}`,
                          async () => {
                            await adminApi(
                              `/identity/roles/${item.id}?tenant_id=${selectedTenant ?? ""}`,
                              { method: "DELETE" },
                            );
                            await reload();
                          },
                          "角色已删除",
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
        title="角色详情"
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
              { key: "name", label: "角色名称", children: viewing.name },
              { key: "description", label: "说明", children: viewing.description || "暂无" },
              { key: "members", label: "关联人员", children: `${viewing.member_count} 人` },
              { key: "agents", label: "Agent 授权", children: `${viewing.agent_count} 个` },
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
        title={editing === "new" ? "新增角色" : "编辑角色"}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={busy.startsWith("role-")}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={(values) => void save(values)}>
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
            extra="停用后，该角色权限不再对人员生效。"
          >
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
