import { useState } from "react";
import { Button, Form, Input, Modal, Switch, Table, Tag } from "antd";
import { adminApi } from "./api";
import type { PanelProps, UiComponent } from "./catalog";

type ComponentFields = Pick<UiComponent, "display_name" | "description">;

export function UiComponentsPanel({ data, loading, busy, action }: PanelProps) {
  const [editing, setEditing] = useState<UiComponent | null>(null);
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
            render: (_, row) => <Button onClick={() => open(row)}>编辑说明</Button>,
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
    </>
  );
}
