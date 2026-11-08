import { useState } from "react";
import { Button, Drawer, Form, Input, Modal, Space, Switch, Table, Tag } from "antd";
import { adminApi } from "./api";
import type { PanelProps, UiComponent, UiComponentVersion } from "./catalog";

type ComponentFields = Pick<UiComponent, "display_name" | "description">;

export function UiComponentsPanel({ data, loading, busy, action }: PanelProps) {
  const [editing, setEditing] = useState<UiComponent | null>(null);
  const [history, setHistory] = useState<{
    component: UiComponent;
    versions: UiComponentVersion[];
  } | null>(null);
  const [form] = Form.useForm<ComponentFields>();

  function open(component: UiComponent) {
    form.setFieldsValue({
      display_name: component.display_name,
      description: component.description,
    });
    setEditing(component);
  }

  async function save(values: ComponentFields) {
    if (!editing) return;
    const ok = await action(
      `ui-component-${editing.id}`,
      () =>
        adminApi(`/ui-components/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ ...values, enabled: editing.enabled }),
        }),
      "组件配置已保存",
    );
    if (ok) setEditing(null);
  }

  return (
    <>
      <Table<UiComponent>
        rowKey="id"
        loading={loading}
        dataSource={data.uiComponents}
        columns={[
          { title: "组件", render: (_, row) => `${row.display_name} · ${row.name}` },
          { title: "来源", render: (_, row) => <Tag>{row.source}</Tag> },
          { title: "版本", render: (_, row) => row.current_version ?? "未发布" },
          { title: "说明", dataIndex: "description" },
          {
            title: "启用",
            render: (_, row) => (
              <Switch
                checked={row.enabled}
                disabled={!!busy || row.current_version === null}
                aria-label={`启用 ${row.display_name}`}
                onChange={(enabled) =>
                  void action(`ui-component-${row.id}`, () =>
                    adminApi(`/ui-components/${encodeURIComponent(row.id)}`, {
                      method: "PATCH",
                      body: JSON.stringify({
                        display_name: row.display_name,
                        description: row.description,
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
              <Space>
                <Button onClick={() => open(row)}>编辑说明</Button>
                <Button
                  disabled={!!busy}
                  onClick={() =>
                    void action(`ui-component-versions-${row.id}`, async () => {
                      const versions = await adminApi<UiComponentVersion[]>(
                        `/ui-components/${encodeURIComponent(row.id)}/versions`,
                      );
                      setHistory({ component: row, versions });
                    })
                  }
                >
                  版本历史
                </Button>
              </Space>
            ),
          },
        ]}
      />
      <Modal
        title={`组件说明 · ${editing?.display_name ?? ""}`}
        open={!!editing}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={busy.startsWith("ui-component-")}
        forceRender
      >
        <Form form={form} layout="vertical" onFinish={(values) => void save(values)}>
          <Form.Item name="display_name" label="显示名称" rules={[{ required: true }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="description" label="说明">
            <Input.TextArea maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>
      <Drawer
        title={`${history?.component.display_name ?? ""} · 版本历史`}
        open={!!history}
        onClose={() => setHistory(null)}
        size="large"
      >
        <Table<UiComponentVersion>
          rowKey="version"
          dataSource={history?.versions}
          pagination={false}
          columns={[
            { title: "版本", dataIndex: "version" },
            { title: "Renderer", render: (_, row) => row.manifest.renderer_key },
            { title: "来源包", render: (_, row) => row.manifest.source_package },
            { title: "交互", render: (_, row) => (row.manifest.interactive ? "是" : "否") },
            { title: "指纹", dataIndex: "fingerprint" },
          ]}
          expandable={{
            expandedRowRender: (row) => (
              <Input.TextArea
                readOnly
                aria-label={`组件 v${row.version} manifest`}
                autoSize={{ minRows: 10, maxRows: 28 }}
                value={JSON.stringify(row.manifest, null, 2)}
              />
            ),
          }}
        />
      </Drawer>
    </>
  );
}
