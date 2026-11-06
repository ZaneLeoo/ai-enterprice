import { useState } from "react";
import {
  Alert,
  Button,
  Drawer,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
} from "antd";
import { adminApi } from "./api";
import type { McpServer, PanelProps, ToolChange } from "./catalog";

type ServerFields = {
  display_name: string;
  url: string;
  enabled: boolean;
  token?: string;
  clear_token: boolean;
};
export function McpPanel({ data, loading, busy, action }: PanelProps) {
  const [editing, setEditing] = useState<McpServer | "new" | null>(null);
  const [changes, setChanges] = useState<{ server: McpServer; rows: ToolChange[] } | null>(null);
  const [form] = Form.useForm<ServerFields>();
  function open(server: McpServer | "new") {
    form.resetFields();
    if (server !== "new") form.setFieldsValue({ ...server, clear_token: false });
    setEditing(server);
  }
  function close() {
    setEditing(null);
    form.resetFields();
  }
  async function save(values: ServerFields) {
    const id = editing && editing !== "new" ? editing.id : null;
    if (
      await action(
        "mcp-save",
        () =>
          adminApi(`/mcp-servers${id ? `/${id}` : ""}`, {
            method: id ? "PUT" : "POST",
            body: JSON.stringify({ ...values, token: values.token || undefined }),
          }),
        "连接配置已保存；连接变更后请刷新工具并确认版本",
      )
    )
      close();
  }
  async function showChanges(server: McpServer) {
    await action("mcp-changes", async () => {
      const rows = await adminApi<ToolChange[]>(`/mcp-servers/${server.id}/changes`);
      setChanges({ server, rows });
    });
  }
  const mock = editing !== null && editing !== "new" && editing.id === "mock-mes";
  return (
    <>
      <Flex vertical gap="middle">
        <Button type="primary" onClick={() => open("new")}>
          注册 MCP Server
        </Button>
        <Table<McpServer>
          rowKey="id"
          loading={loading}
          dataSource={data.mcp}
          columns={[
            { title: "名称", dataIndex: "display_name" },
            { title: "地址", dataIndex: "url", ellipsis: true },
            { title: "凭据", render: (_, row) => (row.has_token ? "已配置" : "无") },
            { title: "连接版本", dataIndex: "connection_version" },
            {
              title: "启用",
              render: (_, row) => (
                <Switch
                  checked={row.enabled}
                  disabled={!!busy}
                  aria-label={`启用 ${row.display_name}`}
                  onChange={(enabled) =>
                    void action(`mcp-${row.id}`, () =>
                      adminApi(`/mcp-servers/${row.id}`, {
                        method: "PUT",
                        body: JSON.stringify({
                          display_name: row.display_name,
                          url: row.url,
                          enabled,
                        }),
                      }),
                    )
                  }
                />
              ),
            },
            {
              title: "操作",
              render: (_, row) => (
                <Space wrap>
                  <Button onClick={() => open(row)}>编辑</Button>
                  <Button
                    disabled={!!busy}
                    loading={busy === `mcp-test-${row.id}`}
                    onClick={() =>
                      void action(
                        `mcp-test-${row.id}`,
                        () => adminApi(`/mcp-servers/${row.id}/test`, { method: "POST" }),
                        "MCP 连接与工具发现成功",
                      )
                    }
                  >
                    测试连接
                  </Button>
                  <Button
                    disabled={!!busy}
                    loading={busy === `mcp-sync-${row.id}`}
                    onClick={() =>
                      void action(
                        `mcp-sync-${row.id}`,
                        async () => {
                          await adminApi(`/mcp-servers/${row.id}/sync`, { method: "POST" });
                          const rows = await adminApi<ToolChange[]>(
                            `/mcp-servers/${row.id}/changes`,
                          );
                          setChanges({ server: row, rows });
                        },
                        "工具发现已刷新",
                      )
                    }
                  >
                    刷新工具
                  </Button>
                  <Button disabled={!!busy} onClick={() => void showChanges(row)}>
                    变化与影响
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      </Flex>
      <Modal
        title={editing === "new" ? "注册 MCP Server" : "编辑 MCP Server"}
        open={!!editing}
        onCancel={close}
        onOk={() => form.submit()}
        confirmLoading={busy === "mcp-save"}
        forceRender
      >
        <Form<ServerFields>
          name="mcp-editor"
          form={form}
          layout="vertical"
          initialValues={{ enabled: true, clear_token: false }}
          onFinish={(values) => void save(values)}
        >
          <Form.Item
            name="display_name"
            label="名称"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item
            name="url"
            label="Streamable HTTP 地址"
            rules={[{ required: true, type: "url" }]}
            extra="使用部署白名单中的 HTTPS 端点。"
          >
            <Input disabled={mock} maxLength={512} />
          </Form.Item>
          <Form.Item
            name="token"
            label="Bearer Token"
            extra="留空保留已有凭据；更换地址时重新提供或明确清除。"
          >
            <Input.Password disabled={mock} autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="clear_token" label="清除已有 Token" valuePropName="checked">
            <Switch disabled={mock} />
          </Form.Item>
          <Form.Item name="enabled" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
      <Drawer
        title={`${changes?.server.display_name ?? ""} · 变化与影响`}
        open={!!changes}
        onClose={() => setChanges(null)}
        size="large"
      >
        <Flex vertical gap="middle">
          <Alert
            type="info"
            showIcon
            title="确认后仍需在 Agent / Skill 草稿中绑定新版本并重新发布。旧 Schema 绑定会阻止不兼容调用。"
          />
          <Table<ToolChange>
            rowKey={(row) => row.tool.id}
            dataSource={changes?.rows}
            pagination={false}
            locale={{ emptyText: "没有待确认变化" }}
            columns={[
              { title: "工具", render: (_, row) => row.tool.display_name },
              { title: "已确认", render: (_, row) => row.approved?.version ?? "无" },
              {
                title: "发现",
                render: (_, row) => row.observed?.version ?? <Tag color="error">已移除</Tag>,
              },
              {
                title: "操作",
                render: (_, row) =>
                  row.observed && (
                    <Popconfirm
                      title={`确认工具 v${row.observed.version}？`}
                      description="请先展开查看 Schema 与受影响绑定。"
                      onConfirm={async () => {
                        if (!changes || !row.observed) return;
                        const ok = await action(
                          "mcp-confirm",
                          async () => {
                            await adminApi(
                              `/mcp-servers/${changes.server.id}/tools/${encodeURIComponent(row.tool.id)}/confirm/${row.observed!.version}`,
                              { method: "POST" },
                            );
                            const rows = await adminApi<ToolChange[]>(
                              `/mcp-servers/${changes.server.id}/changes`,
                            );
                            setChanges({ ...changes, rows });
                          },
                          "已确认发现版本；新工具需在 Tool Registry 启用",
                        );
                        return ok;
                      }}
                    >
                      <Button disabled={!!busy}>确认版本</Button>
                    </Popconfirm>
                  ),
              },
            ]}
            expandable={{
              expandedRowRender: (row) => (
                <Tabs
                  items={[
                    {
                      key: "schema",
                      label: "Schema 对比",
                      children: (
                        <Flex vertical gap="small">
                          <Input.TextArea
                            aria-label="已确认 Schema"
                            readOnly
                            autoSize={{ minRows: 5, maxRows: 16 }}
                            value={JSON.stringify(row.approved?.spec ?? null, null, 2)}
                          />
                          <Input.TextArea
                            aria-label="发现 Schema"
                            readOnly
                            autoSize={{ minRows: 5, maxRows: 16 }}
                            value={JSON.stringify(row.observed?.spec ?? null, null, 2)}
                          />
                        </Flex>
                      ),
                    },
                    {
                      key: "bindings",
                      label: `受影响绑定（${row.bindings.length}）`,
                      children: (
                        <Table
                          rowKey={(binding) => `${binding.kind}:${binding.id}:${binding.version}`}
                          dataSource={row.bindings}
                          pagination={false}
                          columns={[
                            { title: "类型", dataIndex: "kind" },
                            { title: "名称", dataIndex: "name" },
                            { title: "版本", dataIndex: "version" },
                            { title: "绑定工具版本", dataIndex: "bound_version" },
                            {
                              title: "当前",
                              render: (_, binding) => (binding.current ? "是" : "历史"),
                            },
                          ]}
                        />
                      ),
                    },
                  ]}
                />
              ),
            }}
          />
        </Flex>
      </Drawer>
    </>
  );
}
