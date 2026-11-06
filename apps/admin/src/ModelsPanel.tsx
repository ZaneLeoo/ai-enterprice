import { useState } from "react";
import {
  Button,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from "antd";
import { adminApi } from "./api";
import type { Model, ModelConfig, PanelProps } from "./catalog";

type ModelFields = {
  display_name: string;
  enabled: boolean;
  config: ModelConfig;
  api_key?: string;
};

export function ModelsPanel({ data, loading, busy, action }: PanelProps) {
  const [editing, setEditing] = useState<Model | "new" | null>(null);
  const [form] = Form.useForm<ModelFields>();
  function open(model: Model | "new") {
    form.resetFields();
    if (model !== "new") form.setFieldsValue(model);
    setEditing(model);
  }
  function close() {
    setEditing(null);
    form.resetFields();
  }
  async function save(values: ModelFields) {
    const id = editing && editing !== "new" ? editing.id : null;
    const saved = await action(
      "model-save",
      () =>
        adminApi(`/models${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify({ ...values, api_key: values.api_key || undefined }),
        }),
      "模型已保存",
    );
    if (saved) close();
  }
  return (
    <>
      <Flex vertical gap="middle">
        <Space>
          <Button type="primary" onClick={() => open("new")}>
            新建模型
          </Button>
          <Button
            loading={busy === "model-import"}
            disabled={!!busy}
            onClick={() =>
              void action(
                "model-import",
                () => adminApi("/models/import-local", { method: "POST" }),
                "已导入本机模型",
              )
            }
          >
            导入本机模型
          </Button>
        </Space>
        <Table<Model>
          rowKey="id"
          loading={loading}
          dataSource={data.models}
          columns={[
            { title: "名称", dataIndex: "display_name" },
            { title: "模型", render: (_, row) => row.config.model_name },
            { title: "版本", dataIndex: "current_version" },
            { title: "密钥", render: (_, row) => <Tag>{row.has_key ? "已配置" : "未配置"}</Tag> },
            {
              title: "启用",
              render: (_, row) => (
                <Switch
                  aria-label={`启用 ${row.display_name}`}
                  checked={row.enabled}
                  disabled={!!busy}
                  onChange={(enabled) =>
                    void action(`model-${row.id}`, () =>
                      adminApi(`/models/${row.id}`, {
                        method: "PUT",
                        body: JSON.stringify({
                          display_name: row.display_name,
                          config: row.config,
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
                    loading={busy === `model-test-${row.id}`}
                    onClick={() =>
                      void action(
                        `model-test-${row.id}`,
                        () => adminApi(`/models/${row.id}/test`, { method: "POST" }),
                        "模型连接成功",
                      )
                    }
                  >
                    测试连接
                  </Button>
                  <Popconfirm
                    title="删除此模型？"
                    description="已被 Agent 引用的模型不能删除。"
                    onConfirm={() =>
                      action(
                        `model-delete-${row.id}`,
                        () => adminApi(`/models/${row.id}`, { method: "DELETE" }),
                        "模型已删除",
                      )
                    }
                  >
                    <Button danger disabled={!!busy}>
                      删除
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Flex>
      <Modal
        title={editing === "new" ? "新建模型" : "编辑模型"}
        open={!!editing}
        onCancel={close}
        onOk={() => form.submit()}
        confirmLoading={busy === "model-save"}
        forceRender
      >
        <Form<ModelFields>
          name="model-editor"
          form={form}
          layout="vertical"
          onFinish={(values) => void save(values)}
          initialValues={{
            enabled: true,
            config: {
              provider: "auto",
              thinking: true,
              timeout_seconds: 30,
              probe_max_tokens: 128,
              temperature: null,
            },
          }}
        >
          <Form.Item
            name="display_name"
            label="名称"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name={["config", "provider"]} label="供应商" rules={[{ required: true }]}>
            <Select
              options={[
                { value: "auto", label: "自动识别" },
                { value: "deepseek", label: "DeepSeek" },
                { value: "openai-compatible", label: "OpenAI 兼容协议" },
              ]}
            />
          </Form.Item>
          <Form.Item
            name={["config", "base_url"]}
            label="API 地址"
            rules={[{ required: true, type: "url" }]}
            extra="使用部署配置允许的 HTTPS 地址；更换地址或供应商时重新输入密钥。"
          >
            <Input placeholder="https://api.deepseek.com" />
          </Form.Item>
          <Form.Item
            name={["config", "model_name"]}
            label="模型 ID"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input maxLength={256} />
          </Form.Item>
          <Form.Item
            name="api_key"
            label="API Key"
            rules={[{ required: editing === "new" }]}
            extra={editing !== "new" ? "留空保留现有密钥。" : undefined}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item name={["config", "thinking"]} label="推理" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name={["config", "temperature"]} label="Temperature">
            <InputNumber min={0} max={2} step={0.1} />
          </Form.Item>
          <Form.Item
            name={["config", "timeout_seconds"]}
            label="请求超时（秒）"
            rules={[{ required: true }]}
          >
            <InputNumber min={1} max={120} />
          </Form.Item>
          <Form.Item
            name={["config", "probe_max_tokens"]}
            label="连接测试输出上限"
            rules={[{ required: true }]}
          >
            <InputNumber min={16} max={4096} />
          </Form.Item>
          <Form.Item name="enabled" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
