import { useState } from "react";
import {
  Alert,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Flex,
} from "antd";
import { adminApi } from "./api";
import { bindingOptions, readRefs, refValue } from "./catalog";
import type { Agent, AgentDraft, AgentVersion, PanelProps } from "./catalog";

type DraftFields = Omit<AgentDraft, "tools" | "skills" | "ui_components"> & {
  tools: string[];
  skills: string[];
  ui_components: string[];
};
export function AgentsPanel({ data, loading, busy, action }: PanelProps) {
  const [editing, setEditing] = useState<Agent | "new" | null>(null);
  const [history, setHistory] = useState<{ agent: Agent; versions: AgentVersion[] } | null>(null);
  const [form] = Form.useForm<DraftFields>();
  function open(agent: Agent | "new") {
    form.resetFields();
    if (agent !== "new")
      form.setFieldsValue({
        ...agent.draft,
        tools: agent.draft.tools.map(refValue),
        skills: agent.draft.skills.map(refValue),
        ui_components: agent.draft.ui_components.map(refValue),
      });
    setEditing(agent);
  }
  async function save(values: DraftFields) {
    const id = editing && editing !== "new" ? editing.id : null;
    const saved = await action(
      "agent-save",
      () =>
        adminApi(`/agents${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify({
            enabled: editing && editing !== "new" ? editing.enabled : true,
            draft: {
              ...values,
              description: values.description ?? "",
              tools: readRefs(values.tools),
              skills: readRefs(values.skills),
              ui_components: readRefs(values.ui_components),
              knowledge_bases: values.knowledge_bases ?? [],
            },
          }),
        }),
      "草稿已保存，发布后供新运行使用",
    );
    if (saved) {
      setEditing(null);
      form.resetFields();
    }
  }
  async function showHistory(agent: Agent) {
    await action("agent-history", async () => {
      const versions = await adminApi<AgentVersion[]>(`/agents/${agent.id}/versions`);
      setHistory({ agent, versions });
    });
  }
  const bound = editing && editing !== "new" ? editing.draft : undefined;
  return (
    <>
      <Flex vertical gap="middle">
        <Button type="primary" onClick={() => open("new")}>
          新建 Agent
        </Button>
        <Table<Agent>
          rowKey="id"
          loading={loading}
          dataSource={data.agents}
          columns={[
            { title: "名称", render: (_, row) => row.draft.name },
            {
              title: "模型",
              render: (_, row) =>
                data.models.find((m) => m.id === row.draft.model_id)?.display_name ??
                row.draft.model_id,
            },
            {
              title: "已发布版本",
              render: (_, row) =>
                row.published_version === null ? "草稿" : `v${row.published_version}`,
            },
            {
              title: "启用",
              render: (_, row) => (
                <Switch
                  checked={row.enabled}
                  disabled={!!busy}
                  aria-label={`启用 ${row.draft.name}`}
                  onChange={(enabled) =>
                    void action(`agent-${row.id}`, () =>
                      adminApi(`/agents/${row.id}`, {
                        method: "PUT",
                        body: JSON.stringify({ draft: row.draft, enabled }),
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
                  <Button onClick={() => open(row)}>编辑草稿</Button>
                  <Popconfirm
                    title="发布当前草稿？"
                    description="正在执行的 Run 保持原版本；下一次 Run 使用发布版本。"
                    onConfirm={() =>
                      action(
                        `agent-publish-${row.id}`,
                        () => adminApi(`/agents/${row.id}/publish`, { method: "POST" }),
                        "Agent 已发布",
                      )
                    }
                  >
                    <Button disabled={!!busy}>发布草稿</Button>
                  </Popconfirm>
                  <Button disabled={!!busy} onClick={() => void showHistory(row)}>
                    版本历史
                  </Button>
                  {row.published_version === null && (
                    <Popconfirm
                      title="删除未发布的 Agent？"
                      onConfirm={() =>
                        action(
                          `agent-delete-${row.id}`,
                          () => adminApi(`/agents/${row.id}`, { method: "DELETE" }),
                          "Agent 已删除",
                        )
                      }
                    >
                      <Button danger disabled={!!busy}>
                        删除
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Flex>
      <Modal
        title={editing === "new" ? "新建 Agent 草稿" : "编辑 Agent 草稿"}
        open={!!editing}
        width={720}
        onCancel={() => {
          setEditing(null);
          form.resetFields();
        }}
        onOk={() => form.submit()}
        okText="保存草稿"
        confirmLoading={busy === "agent-save"}
        forceRender
      >
        <Form<DraftFields>
          name="agent-editor"
          form={form}
          layout="vertical"
          onFinish={(values) => void save(values)}
          initialValues={{
            prompt: "你是企业工作助手，请准确、简洁地用中文回答。",
            tools: [],
            skills: [],
            knowledge_bases: [],
            ui_components: [],
            limits: {
              max_model_calls: 6,
              max_graph_steps: 64,
              timeout_seconds: 60,
              max_output_tokens: 2048,
            },
          }}
        >
          <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item
            name="ui_components"
            label="Generative UI 组件"
            extra="组件实现和 Schema 随代码发布；这里仅选择已登记、启用的版本。"
          >
            <Select
              aria-label="Generative UI 组件"
              mode="multiple"
              showSearch
              optionFilterProp="label"
              options={bindingOptions(
                data.uiComponents
                  .filter((component) => component.enabled && component.current_version !== null)
                  .map((component) => ({
                    id: component.id,
                    label: component.display_name,
                    version: component.current_version!,
                  })),
                bound?.ui_components,
              )}
            />
          </Form.Item>
          <Form.Item name="description" label="说明">
            <Input maxLength={500} />
          </Form.Item>
          <Form.Item name="prompt" label="提示词" rules={[{ required: true, whitespace: true }]}>
            <Input.TextArea rows={5} maxLength={16000} />
          </Form.Item>
          <Form.Item name="model_id" label="模型" rules={[{ required: true }]}>
            <Select
              aria-label="模型"
              showSearch
              optionFilterProp="label"
              options={data.models.map((model) => ({
                value: model.id,
                label: model.display_name,
                disabled: !model.enabled,
              }))}
            />
          </Form.Item>
          <Form.Item
            name="tools"
            label="工具与版本"
            extra="Skill 引用的工具需要在这里显式绑定；工具变化后重新选择版本。"
          >
            <Select
              aria-label="工具与版本"
              mode="multiple"
              showSearch
              optionFilterProp="label"
              options={bindingOptions(
                data.tools
                  .filter(
                    (t) =>
                      t.enabled &&
                      t.current_version !== null &&
                      t.current_version === t.observed_version,
                  )
                  .map((t) => ({ id: t.id, label: t.display_name, version: t.current_version! })),
                bound?.tools,
              )}
            />
          </Form.Item>
          <Form.Item name="skills" label="Skills 与版本">
            <Select
              aria-label="Skills 与版本"
              mode="multiple"
              showSearch
              optionFilterProp="label"
              options={bindingOptions(
                data.skills
                  .filter((s) => s.enabled)
                  .map((s) => ({ id: s.id, label: s.name, version: s.current_version })),
                bound?.skills,
              )}
            />
          </Form.Item>
          <Form.Item
            name="knowledge_bases"
            label="知识库"
            extra="同时绑定知识检索工具；使用者还需要对应知识库授权。"
          >
            <Select
              aria-label="知识库"
              mode="multiple"
              showSearch
              optionFilterProp="label"
              options={data.knowledge.map((base) => ({
                value: base.id,
                label: base.name,
                disabled: !base.enabled,
              }))}
            />
          </Form.Item>
          <Space wrap align="start">
            <Form.Item
              name={["limits", "max_model_calls"]}
              label="模型调用上限"
              rules={[{ required: true }]}
            >
              <InputNumber min={1} max={20} />
            </Form.Item>
            <Form.Item
              name={["limits", "max_graph_steps"]}
              label="图步数上限"
              rules={[{ required: true }]}
            >
              <InputNumber min={4} max={256} />
            </Form.Item>
            <Form.Item
              name={["limits", "timeout_seconds"]}
              label="总超时（秒）"
              rules={[{ required: true }]}
            >
              <InputNumber min={1} max={300} />
            </Form.Item>
            <Form.Item
              name={["limits", "max_output_tokens"]}
              label="输出上限"
              rules={[{ required: true }]}
            >
              <InputNumber min={16} max={8192} />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
      <Drawer
        title={`${history?.agent.draft.name ?? ""} · 发布历史`}
        open={!!history}
        onClose={() => setHistory(null)}
        size="large"
      >
        <Alert
          type="info"
          showIcon
          title="发布版本不可修改；回退只切换生效版本，草稿与历史仍保留。"
        />
        <Table<AgentVersion>
          rowKey="version"
          dataSource={history?.versions}
          pagination={false}
          columns={[
            { title: "版本", dataIndex: "version" },
            { title: "模型修订", dataIndex: "model_version" },
            { title: "发布时间", dataIndex: "created_at" },
            {
              title: "操作",
              render: (_, version) =>
                version.version === history?.agent.published_version ? (
                  "当前生效"
                ) : (
                  <Popconfirm
                    title={`切换到 v${version.version}？`}
                    onConfirm={async () => {
                      if (!history) return;
                      const ok = await action(
                        "agent-activate",
                        () =>
                          adminApi(`/agents/${history.agent.id}/activate/${version.version}`, {
                            method: "POST",
                          }),
                        "已切换生效版本",
                      );
                      if (ok)
                        setHistory({
                          ...history,
                          agent: { ...history.agent, published_version: version.version },
                        });
                    }}
                  >
                    <Button disabled={!!busy}>切换至此版本</Button>
                  </Popconfirm>
                ),
            },
          ]}
          expandable={{
            expandedRowRender: (version) => (
              <Input.TextArea
                aria-label={`v${version.version} 配置`}
                readOnly
                autoSize={{ minRows: 6, maxRows: 20 }}
                value={JSON.stringify(version.config, null, 2)}
              />
            ),
          }}
        />
      </Drawer>
    </>
  );
}
