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
  Result,
  Spin,
  Tabs,
  Typography,
  message,
} from "antd";
import { Route, Routes } from "react-router-dom";
import { adminApi, AdminApiError, describeError } from "./api";
import { AgentsPanel } from "./AgentsPanel";
import { McpPanel } from "./McpPanel";
import { ModelsPanel } from "./ModelsPanel";
import { SkillsPanel } from "./SkillsPanel";
import { ToolsPanel } from "./ToolsPanel";
import { KnowledgePanel } from "./KnowledgePanel";
import { UiComponentsPanel } from "./UiComponentsPanel";
import { AuditPanel } from "./AuditPanel";
import { QuotasPanel } from "./QuotasPanel";
import { UsagePanel } from "./UsagePanel";
import type {
  Agent,
  Catalog,
  KnowledgeBase,
  McpServer,
  Model,
  PanelProps,
  Skill,
  Tool,
  UiComponent,
} from "./catalog";

type AdminSession = { configured: boolean; username: string | null };
type LoginFields = { username: string; password: string };

function NotFound() {
  return (
    <Result
      status="404"
      title={<Typography.Title level={1}>页面不存在</Typography.Title>}
      extra={<Button href="/">返回首页</Button>}
    />
  );
}

function Resources({ onExpired }: { onExpired: () => void }) {
  const [data, setData] = useState<Catalog>({
    models: [],
    agents: [],
    skills: [],
    tools: [],
    mcp: [],
    knowledge: [],
    uiComponents: [],
  });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [messageApi, contextHolder] = message.useMessage();
  function failure(error: unknown) {
    if (error instanceof AdminApiError && error.status === 401) onExpired();
    return describeError(error);
  }
  async function load() {
    setLoading(true);
    try {
      const [models, agents, skills, tools, mcp, knowledge, uiComponents] = await Promise.all([
        adminApi<Model[]>("/models"),
        adminApi<Agent[]>("/agents"),
        adminApi<Skill[]>("/skills"),
        adminApi<Tool[]>("/tools"),
        adminApi<McpServer[]>("/mcp-servers"),
        adminApi<KnowledgeBase[]>("/knowledge-bases"),
        adminApi<UiComponent[]>("/ui-components"),
      ]);
      setData({ models, agents, skills, tools, mcp, knowledge, uiComponents });
      setError("");
    } catch (error) {
      setError(failure(error));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    // Synchronize the protected catalog only after authentication.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function action(key: string, job: () => Promise<unknown>, success?: string) {
    setBusy(key);
    try {
      await job();
      await load();
      if (success) messageApi.success(success);
      return true;
    } catch (error) {
      messageApi.error(failure(error));
      return false;
    } finally {
      setBusy("");
    }
  }
  const props: PanelProps = { data, loading, busy, action };
  return (
    <>
      {contextHolder}
      <Card
        title="资源管理"
        extra={
          <Button loading={loading} disabled={!!busy} onClick={() => void load()}>
            刷新
          </Button>
        }
      >
        {error && <Alert type="error" showIcon title={error} />}
        <Tabs
          items={[
            { key: "models", label: "模型库", children: <ModelsPanel {...props} /> },
            { key: "agents", label: "Agents", children: <AgentsPanel {...props} /> },
            { key: "skills", label: "Skills", children: <SkillsPanel {...props} /> },
            { key: "tools", label: "Tool Registry", children: <ToolsPanel {...props} /> },
            { key: "mcp", label: "MCP Servers", children: <McpPanel {...props} /> },
            { key: "knowledge", label: "知识库", children: <KnowledgePanel {...props} /> },
            {
              key: "ui-components",
              label: "Generative UI",
              children: <UiComponentsPanel {...props} />,
            },
            {
              key: "audit",
              label: "审计日志",
              children: <AuditPanel onExpired={onExpired} />,
            },
            {
              key: "quotas",
              label: "配额与限流",
              children: <QuotasPanel onExpired={onExpired} agents={data.agents} />,
            },
            {
              key: "usage",
              label: "用量与积分",
              children: <UsagePanel onExpired={onExpired} />,
            },
          ]}
        />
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
  function expired() {
    setSession((old) => old && { ...old, username: null });
    setError("登录已过期，请重新登录。");
  }
  async function logout() {
    try {
      await adminApi("/logout", { method: "POST" });
      setSession((old) => old && { ...old, username: null });
    } catch (failure) {
      setError(describeError(failure));
    }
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
            <Resources onExpired={expired} />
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
