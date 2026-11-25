import { Alert, Button, Checkbox, ConfigProvider, Form, Input, Spin, Typography } from "antd";
import { KeyRound, LockKeyhole, UserRound } from "lucide-react";

import { clearSavedAdminLogin, readSavedAdminLogin, saveAdminLogin } from "./savedLogin";

const { Text, Title } = Typography;

export type AdminLoginFields = { username: string; password: string; remember?: boolean };

/** 未登录时的管理控制台入口（极净留白居中布局）。 */
export function AdminLoginScreen({
  configured,
  loading,
  error,
  pending,
  onLogin,
}: {
  configured: boolean;
  loading: boolean;
  error: string;
  pending: boolean;
  onLogin: (values: AdminLoginFields) => void;
}) {
  const saved = readSavedAdminLogin();
  const initialUsername = saved?.username ?? "admin";
  const initialPassword = saved?.password ?? "";

  return (
    <ConfigProvider theme={{ token: { colorPrimary: "#1952e6", borderRadius: 12 } }}>
      <div className="eap-login">
        <div className="eap-login-sheen" aria-hidden="true" />
        <div className="eap-login-spacer" aria-hidden="true" />

        <main className="eap-login-main">
          <div className="eap-login-card">
            <div className="eap-login-head">
              <img
                src={`${import.meta.env.BASE_URL}brand-mark.png`}
                alt=""
                aria-hidden="true"
                className="eap-login-mark"
              />
              <Title level={1} className="eap-login-card-title">
                企好AI 管理平台
              </Title>
              <Text type="secondary" className="eap-login-card-subtitle">
                输入管理员凭据，登录管理后台
              </Text>
            </div>

            {!configured ? (
              <Alert
                title="尚未初始化管理员"
                description="请在本机执行 scripts/init-admin.ps1，并重新创建 API 容器。"
                showIcon
                type="info"
              />
            ) : (
              <Spin spinning={loading}>
                {error && (
                  <Alert
                    title={error}
                    type="error"
                    showIcon
                    icon={<LockKeyhole size={15} />}
                    className="eap-login-error"
                  />
                )}
                <Form<AdminLoginFields>
                  layout="vertical"
                  onFinish={(values) => {
                    if (values.remember) {
                      saveAdminLogin({ username: values.username, password: values.password });
                    } else {
                      clearSavedAdminLogin();
                    }
                    // 记住密码只留在浏览器里，不随登录请求发送。
                    onLogin({ username: values.username, password: values.password });
                  }}
                  initialValues={{
                    username: initialUsername,
                    password: initialPassword,
                    remember: saved !== null,
                  }}
                  requiredMark={false}
                  className="eap-login-form"
                >
                  <Form.Item
                    label="管理员账号"
                    name="username"
                    rules={[{ required: true, message: "请输入管理员账号" }]}
                  >
                    <Input
                      size="large"
                      autoComplete="username"
                      placeholder="请输入管理员账号"
                      prefix={<UserRound size={15} color="#94a3b8" />}
                    />
                  </Form.Item>
                  <Form.Item
                    label="密码"
                    name="password"
                    rules={[{ required: true, message: "请输入密码" }]}
                  >
                    <Input.Password
                      size="large"
                      autoComplete="current-password"
                      placeholder="请输入密码"
                      prefix={<KeyRound size={15} color="#94a3b8" />}
                    />
                  </Form.Item>
                  <div className="eap-login-remember">
                    <Form.Item name="remember" valuePropName="checked" noStyle>
                      <Checkbox>记住密码</Checkbox>
                    </Form.Item>
                    <span className="eap-login-forgot">忘记密码？联系运维</span>
                  </div>
                  <Button
                    type="primary"
                    htmlType="submit"
                    size="large"
                    loading={pending}
                    block
                    className="eap-login-submit"
                  >
                    登录
                  </Button>
                </Form>
              </Spin>
            )}
          </div>
        </main>

        <footer className="eap-login-foot">企好AI 管理平台 · 仅限管理员访问</footer>
      </div>
    </ConfigProvider>
  );
}
