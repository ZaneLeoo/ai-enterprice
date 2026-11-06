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
  Typography,
} from "antd";
import { Route, Routes } from "react-router-dom";
import { adminApi, describeError } from "./api";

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

function Console() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void adminApi<AdminSession>("/session", { signal: controller.signal })
      .then(setSession)
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(describeError(failure));
      });
    return () => controller.abort();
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
    try {
      await adminApi("/logout", { method: "POST" });
      setSession((previous) => previous && { ...previous, username: null });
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
            selectedKeys={["overview"]}
            items={[{ key: "overview", label: "概览" }]}
          />
        </Layout.Sider>
      )}
      <Layout>
        <Layout.Header style={{ background: "white", paddingInline: 24 }}>
          <Flex align="center" justify="space-between" gap="small">
            <Typography.Title level={1} style={{ fontSize: 18, margin: 0 }}>
              企业 Agent 平台
            </Typography.Title>
            {session?.username && <Button onClick={() => void logout()}>退出登录</Button>}
          </Flex>
        </Layout.Header>
        <Layout.Content style={{ padding: 24 }}>
          {error && <Alert title={error} type="error" showIcon style={{ marginBottom: 16 }} />}
          {session?.username ? (
            <Card title="管理后台">
              <Typography.Text>已登录：{session.username}</Typography.Text>
            </Card>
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
                      <Form.Item
                        label="管理员账号"
                        name="username"
                        rules={[{ required: true, message: "请输入管理员账号" }]}
                      >
                        <Input autoComplete="username" maxLength={80} />
                      </Form.Item>
                      <Form.Item
                        label="密码"
                        name="password"
                        rules={[{ required: true, message: "请输入密码" }]}
                      >
                        <Input.Password autoComplete="current-password" maxLength={512} />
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
