import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Flex,
  Form,
  Input,
  Layout,
  Menu,
  Modal,
  Result,
  Select,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  Upload,
  message,
} from "antd";
import type { UploadFile } from "antd";
import { Route, Routes } from "react-router-dom";
import { adminApi, describeError } from "./api";

type AdminSession = { configured: boolean; username: string | null };
type LoginFields = { username: string; password: string };
type Model = {
  id: string;
  display_name: string;
  enabled: boolean;
  current_version: number;
  has_key: boolean;
};
type Agent = {
  id: string;
  draft: { name: string; description: string; prompt: string; model_id: string };
  enabled: boolean;
  published_version: number | null;
};
type Skill = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  current_version: number;
};
type Tool = {
  id: string;
  name: string;
  display_name: string;
  source: string;
  enabled: boolean;
  current_version: number | null;
  observed_version: number | null;
};
type McpServer = {
  id: string;
  display_name: string;
  url: string;
  enabled: boolean;
  has_token: boolean;
};
type Catalog = {
  models: Model[];
  agents: Agent[];
  skills: Skill[];
  tools: Tool[];
  mcp: McpServer[];
};

function NotFound() {
  return (
    <Result
      status="404"
      title={<Typography.Title level={1}>页面不存在</Typography.Title>}
      extra={<Button href="/">返回首页</Button>}
    />
  );
}

function Resources() {
  const [data, setData] = useState<Catalog>({
    models: [],
    agents: [],
    skills: [],
    tools: [],
    mcp: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [agentOpen, setAgentOpen] = useState(false);
  const [messageApi, contextHolder] = message.useMessage();
  const [form] = Form.useForm();

  async function load() {
    setLoading(true);
    try {
      const [models, agents, skills, tools, mcp] = await Promise.all([
        adminApi<Model[]>("/models"),
        adminApi<Agent[]>("/agents"),
        adminApi<Skill[]>("/skills"),
        adminApi<Tool[]>("/tools"),
        adminApi<McpServer[]>("/mcp-servers"),
      ]);
      setData({ models, agents, skills, tools, mcp });
      setError("");
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    // Loading the protected catalog after login synchronizes with the API.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, []);

  async function createAgent(values: {
    name: string;
    description?: string;
    prompt: string;
    model_id: string;
  }) {
    try {
      const agent = await adminApi<Agent>("/agents", {
        method: "POST",
        body: JSON.stringify({
          draft: {
            ...values,
            description: values.description ?? "",
            limits: {},
            tools: [],
            skills: [],
          },
        }),
      });
      await adminApi("/agents/" + agent.id + "/publish", { method: "POST" });
      setAgentOpen(false);
      form.resetFields();
      await load();
      messageApi.success("Agent 已创建并发布");
    } catch (failure) {
      messageApi.error(describeError(failure));
    }
  }
  async function importModel() {
    try {
      await adminApi("/models/import-local", { method: "POST" });
      await load();
      messageApi.success("已导入本机模型");
    } catch (failure) {
      messageApi.error(describeError(failure));
    }
  }
  async function setEnabled(path: string, enabled: boolean) {
    try {
      await adminApi(path, { method: "PATCH", body: JSON.stringify({ enabled }) });
      await load();
    } catch (failure) {
      messageApi.error(describeError(failure));
    }
  }
  async function uploadSkill(file: UploadFile) {
    const raw = file.originFileObj;
    if (!raw) return;
    const body = new FormData();
    body.append("file", raw);
    try {
      await adminApi("/skills", { method: "POST", body });
      await load();
      messageApi.success("Skill 已登记");
    } catch (failure) {
      messageApi.error(describeError(failure));
    }
  }

  const items = [
    {
      key: "models",
      label: "模型库",
      children: (
        <Flex vertical gap="middle">
          <Button onClick={() => void importModel()}>导入本机模型</Button>
          <Table
            rowKey="id"
            loading={loading}
            dataSource={data.models}
            columns={[
              { title: "名称", dataIndex: "display_name" },
              { title: "版本", dataIndex: "current_version" },
              {
                title: "密钥",
                render: (_: unknown, row: Model) =>
                  row.has_key ? <Tag color="success">已配置</Tag> : <Tag>未配置</Tag>,
              },
              {
                title: "状态",
                render: (_: unknown, row: Model) => <Switch checked={row.enabled} disabled />,
              },
            ]}
          />
        </Flex>
      ),
    },
    {
      key: "agents",
      label: "Agents",
      children: (
        <Flex vertical gap="middle">
          <Button type="primary" onClick={() => setAgentOpen(true)}>
            新建 Agent
          </Button>
          <Table
            rowKey="id"
            loading={loading}
            dataSource={data.agents}
            columns={[
              { title: "名称", render: (_: unknown, row: Agent) => row.draft.name },
              { title: "模型", render: (_: unknown, row: Agent) => row.draft.model_id },
              {
                title: "已发布版本",
                render: (_: unknown, row: Agent) => row.published_version ?? "草稿",
              },
              {
                title: "状态",
                render: (_: unknown, row: Agent) => (
                  <Switch
                    checked={row.enabled}
                    onChange={(checked) =>
                      void adminApi("/agents/" + row.id, {
                        method: "PUT",
                        body: JSON.stringify({ draft: row.draft, enabled: checked }),
                      }).then(load)
                    }
                  />
                ),
              },
            ]}
          />
        </Flex>
      ),
    },
    {
      key: "skills",
      label: "Skills",
      children: (
        <Flex vertical gap="middle">
          <Upload
            accept=".zip"
            maxCount={1}
            beforeUpload={() => false}
            onChange={(info) => {
              if (info.file.status !== "removed") void uploadSkill(info.file);
            }}
          >
            <Button>上传 Skill ZIP</Button>
          </Upload>
          <Table
            rowKey="id"
            loading={loading}
            dataSource={data.skills}
            columns={[
              { title: "名称", dataIndex: "name" },
              { title: "说明", dataIndex: "description" },
              { title: "版本", dataIndex: "current_version" },
              {
                title: "状态",
                render: (_: unknown, row: Skill) => (
                  <Switch
                    checked={row.enabled}
                    onChange={(enabled) => void setEnabled("/skills/" + row.id, enabled)}
                  />
                ),
              },
            ]}
          />
        </Flex>
      ),
    },
    {
      key: "tools",
      label: "Tool Registry",
      children: (
        <Table
          rowKey="id"
          loading={loading}
          dataSource={data.tools}
          columns={[
            { title: "名称", dataIndex: "display_name" },
            { title: "来源", render: (_: unknown, row: Tool) => <Tag>{row.source}</Tag> },
            {
              title: "Schema",
              render: (_: unknown, row: Tool) =>
                (row.current_version ?? "待确认") + " / " + (row.observed_version ?? "无发现"),
            },
            {
              title: "启用",
              render: (_: unknown, row: Tool) => (
                <Switch
                  checked={row.enabled}
                  onChange={(enabled) => void setEnabled("/tools/" + row.id, enabled)}
                />
              ),
            },
          ]}
        />
      ),
    },
    {
      key: "mcp",
      label: "MCP Servers",
      children: (
        <Table
          rowKey="id"
          loading={loading}
          dataSource={data.mcp}
          columns={[
            { title: "名称", dataIndex: "display_name" },
            { title: "地址", dataIndex: "url" },
            {
              title: "凭据",
              render: (_: unknown, row: McpServer) => (row.has_token ? "已配置" : "无"),
            },
            {
              title: "操作",
              render: (_: unknown, row: McpServer) => (
                <Button
                  onClick={() =>
                    void adminApi("/mcp-servers/" + row.id + "/sync", { method: "POST" })
                      .then(load)
                      .catch((failure: unknown) => messageApi.error(describeError(failure)))
                  }
                >
                  刷新工具
                </Button>
              ),
            },
          ]}
        />
      ),
    },
  ];
  return (
    <>
      {contextHolder}
      <Card title="资源管理" extra={<Button onClick={() => void load()}>刷新</Button>}>
        {error && <Alert type="error" showIcon title={error} />}
        <Tabs items={items} />
        <Modal
          title="新建 Agent"
          open={agentOpen}
          onCancel={() => setAgentOpen(false)}
          footer={null}
        >
          <Form form={form} layout="vertical" onFinish={(values) => void createAgent(values)}>
            <Form.Item label="名称" name="name" rules={[{ required: true }]}>
              <Input />
            </Form.Item>
            <Form.Item label="说明" name="description">
              <Input />
            </Form.Item>
            <Form.Item label="提示词" name="prompt" rules={[{ required: true }]}>
              <Input.TextArea rows={5} />
            </Form.Item>
            <Form.Item label="模型" name="model_id" rules={[{ required: true }]}>
              <Select
                options={data.models
                  .filter((model) => model.enabled)
                  .map((model) => ({ label: model.display_name, value: model.id }))}
              />
            </Form.Item>
            <Button type="primary" htmlType="submit">
              创建并发布
            </Button>
          </Form>
        </Modal>
      </Card>
    </>
  );
}

function Console() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void adminApi<AdminSession>("/session")
      .then(setSession)
      .catch((failure: unknown) => setError(describeError(failure)));
  }, []);
  async function login(values: LoginFields) {
    setPending(true);
    setError("");
    try {
      setSession(
        await adminApi<AdminSession>("/login", { method: "POST", body: JSON.stringify(values) }),
      );
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setPending(false);
    }
  }
  async function logout() {
    await adminApi("/logout", { method: "POST" });
    setSession((old) => old && { ...old, username: null });
  }
  return (
    <Layout style={{ minHeight: "100dvh" }}>
      {session?.username && (
        <Layout.Sider theme="light" breakpoint="md" collapsedWidth={0}>
          <Menu
            mode="inline"
            selectedKeys={["resources"]}
            items={[{ key: "resources", label: "资源管理" }]}
          />
        </Layout.Sider>
      )}
      <Layout>
        <Layout.Header style={{ background: "white", paddingInline: 24 }}>
          <Flex align="center" justify="space-between">
            <Typography.Title level={1} style={{ fontSize: 18, margin: 0 }}>
              企业 Agent 平台
            </Typography.Title>
            {session?.username && <Button onClick={() => void logout()}>退出登录</Button>}
          </Flex>
        </Layout.Header>
        <Layout.Content style={{ padding: 24 }}>
          {error && <Alert title={error} type="error" showIcon style={{ marginBottom: 16 }} />}
          {session?.username ? (
            <Resources />
          ) : (
            <Flex justify="center">
              <Card title="管理后台" style={{ width: "100%", maxWidth: 416 }}>
                {session?.configured === false ? (
                  <Alert
                    title="尚未初始化管理员"
                    description="请在本机执行 scripts/init-admin.ps1，并重新创建 API 容器。"
                    showIcon
                    type="info"
                  />
                ) : (
                  <Spin spinning={!session && !error}>
                    <Form<LoginFields>
                      layout="vertical"
                      onFinish={(values) => void login(values)}
                      initialValues={{ username: "admin" }}
                      requiredMark={false}
                    >
                      <Form.Item label="管理员账号" name="username" rules={[{ required: true }]}>
                        <Input autoComplete="username" />
                      </Form.Item>
                      <Form.Item label="密码" name="password" rules={[{ required: true }]}>
                        <Input.Password autoComplete="current-password" />
                      </Form.Item>
                      <Button type="primary" htmlType="submit" loading={pending} block>
                        登录
                      </Button>
                    </Form>
                  </Spin>
                )}
              </Card>
            </Flex>
          )}
        </Layout.Content>
      </Layout>
    </Layout>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Console />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
