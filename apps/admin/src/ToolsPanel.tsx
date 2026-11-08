import { useState } from "react";
import { Alert, Button, Drawer, Form, Input, Modal, Space, Switch, Table, Tag } from "antd";
import { adminApi } from "./api";
import type { PanelProps, Tool, ToolVersion } from "./catalog";

export function ToolsPanel({ data, loading, busy, action }: PanelProps) {
  const [editing, setEditing] = useState<Tool | null>(null);
  const [history, setHistory] = useState<{ tool: Tool; versions: ToolVersion[] } | null>(null);
  const [form] = Form.useForm<{ display_name: string; notes: string; write_enabled: boolean }>();
  async function update(
    row: Tool,
    values: { display_name?: string; notes?: string; enabled?: boolean; write_enabled?: boolean },
  ) {
    return action(
      `tool-${row.id}`,
      () =>
        adminApi(`/tools/${encodeURIComponent(row.id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            display_name: row.display_name,
            notes: row.notes,
            enabled: row.enabled,
            write_enabled: row.write_enabled ?? false,
            ...values,
          }),
        }),
      "工具配置已保存",
    );
  }
  return (
    <>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        title="写操作工具治理说明"
        description="写操作工具默认禁用写入许可。开启写入许可需工具 Schema 包含服务端幂等键（idempotency_key），且在 Chat 执行前强制经过当前用户确认；用户确认仅代表当次会话指令核实，不替代多级组织业务审批。"
      />
      <Table<Tool>
        rowKey="id"
        loading={loading}
        dataSource={data.tools}
        columns={[
          { title: "名称", dataIndex: "display_name" },
          { title: "调用名称", dataIndex: "name" },
          { title: "来源", render: (_, row) => <Tag>{row.source}</Tag> },
          {
            title: "已确认 / 发现版本",
            render: (_, row) =>
              `${row.current_version ?? "待确认"} / ${row.observed_version ?? "已移除"}`,
          },
          {
            title: "写入许可",
            render: (_, row) =>
              row.write_enabled ? <Tag color="gold">已开放写入</Tag> : <Tag>仅只读</Tag>,
          },
          {
            title: "启用",
            render: (_, row) => (
              <Switch
                checked={row.enabled}
                disabled={!!busy}
                aria-label={`启用 ${row.display_name}`}
                onChange={(enabled) => void update(row, { enabled })}
              />
            ),
          },
          {
            title: "操作",
            render: (_, row) => (
              <Space>
                <Button
                  onClick={() => {
                    form.setFieldsValue({
                      display_name: row.display_name,
                      notes: row.notes,
                      write_enabled: row.write_enabled ?? false,
                    });
                    setEditing(row);
                  }}
                >
                  编辑说明
                </Button>
                <Button
                  disabled={!!busy}
                  onClick={() => void update(row, { write_enabled: !(row.write_enabled ?? false) })}
                >
                  {row.write_enabled ? "关闭写入" : "开放写入"}
                </Button>
                <Button
                  disabled={!!busy}
                  onClick={() =>
                    void action("tool-versions", async () => {
                      const versions = await adminApi<ToolVersion[]>(
                        `/tools/${encodeURIComponent(row.id)}/versions`,
                      );
                      setHistory({ tool: row, versions });
                    })
                  }
                >
                  Schema 历史
                </Button>
              </Space>
            ),
          },
        ]}
      />
      <Modal
        forceRender
        title="工具说明"
        open={!!editing}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={!!busy}
      >
        <Form
          name="tool-editor"
          form={form}
          layout="vertical"
          onFinish={(values) => {
            if (editing)
              void update(editing, values).then((ok) => {
                if (ok) setEditing(null);
              });
          }}
        >
          <Form.Item
            name="display_name"
            label="显示名称"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="notes" label="管理备注">
            <Input.TextArea maxLength={500} />
          </Form.Item>
          <Form.Item
            name="write_enabled"
            label="开放写入许可（写工具需支持服务端 idempotency_key）"
            valuePropName="checked"
          >
            <Switch aria-label="允许写入操作" />
          </Form.Item>
        </Form>
      </Modal>
      <Drawer
        title={`${history?.tool.display_name ?? ""} · Schema 历史`}
        open={!!history}
        onClose={() => setHistory(null)}
        size="large"
      >
        <Table<ToolVersion>
          rowKey="version"
          dataSource={history?.versions}
          pagination={false}
          columns={[
            { title: "版本", dataIndex: "version" },
            { title: "说明", render: (_, row) => row.spec.description },
            {
              title: "只读",
              render: (_, row) => (row.spec.read_only ? "是" : "否（需开启写入许可并经用户确认）"),
            },
          ]}
          expandable={{
            expandedRowRender: (row) => (
              <Input.TextArea
                readOnly
                aria-label={`工具 v${row.version} Schema`}
                autoSize={{ minRows: 8, maxRows: 24 }}
                value={JSON.stringify(row.spec, null, 2)}
              />
            ),
          }}
        />
      </Drawer>
    </>
  );
}
