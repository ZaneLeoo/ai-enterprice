import { Alert, Button, Checkbox, ConfigProvider, Form, Input, Spin, Typography } from "antd";
import { KeyRound, LockKeyhole, UserRound } from "lucide-react";

import { clearSavedAdminLogin, readSavedAdminLogin, saveAdminLogin } from "./savedLogin";

const { Paragraph, Text, Title } = Typography;

export type AdminLoginFields = { username: string; password: string; remember?: boolean };

const pillars = [
  { index: "01", title: "模型路由", detail: "多供应商接入与能力治理" },
  { index: "02", title: "Agent 编排", detail: "版本发布与工具边界控制" },
  { index: "03", title: "知识与组织", detail: "文档索引与租户目录管理" },
];

/** 未登录时的管理控制台入口：左侧品牌说明，右侧仅管理员账号表单。 */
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
    <ConfigProvider theme={{ token: { colorPrimary: "#1952e6", borderRadius: 10 } }}>
      <div className="eap-login">
        <aside className="eap-login-brand">
          <div className="eap-login-glow" aria-hidden="true" />
          <div className="eap-login-grid" aria-hidden="true" />

          <div className="eap-login-lockup">
            <img src="/brand-mark.png" alt="" aria-hidden="true" className="eap-login-mark" />
            <span className="eap-login-wordmark">企好AI</span>
            <span className="eap-login-pill">管理控制台</span>
          </div>

          <div className="eap-login-pitch">
            <div className="eap-login-eyebrow">
              <span className="eap-login-dot" aria-hidden="true" />
              <span>ADMIN CONSOLE</span>
            </div>
            <Title level={1} className="eap-login-title">
              企好AI 管理平台
            </Title>
            <Paragraph className="eap-login-lead">
              以统一控制平面管理模型接入、Agent 发布与企业知识资产。
            </Paragraph>
            <div className="eap-login-pillars">
              {pillars.map(({ index, title, detail }) => (
                <div key={title} className="eap-login-pillar">
                  <span className="eap-login-pillar-index">{index}</span>
                  <strong>{title}</strong>
                  <span>{detail}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="eap-login-foot">
            <span>企业内网部署</span>
            <span>仅限管理员访问</span>
          </div>
        </aside>

        <main className="eap-login-main">
          <div className="eap-login-card">
            <div className="eap-login-lockup eap-login-mobile-lockup">
              <img
                src="/brand-mark.png"
                alt=""
                aria-hidden="true"
                className="eap-login-mark eap-login-mark-light"
              />
              <Title level={1} className="eap-login-mobile-title">
                企好AI 管理平台
              </Title>
            </div>
            <div className="eap-login-head">
              <Title level={2} className="eap-login-card-title">
                登录管理后台
              </Title>
              <Text type="secondary" className="eap-login-card-subtitle">
                输入管理员凭据，进入控制平面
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
                      prefix={<UserRound size={15} color="#8a94a6" />}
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
                      prefix={<KeyRound size={15} color="#8a94a6" />}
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
            <p className="eap-login-footnote">受控企业管理入口 · 所有配置变更即时生效</p>
          </div>
        </main>
      </div>
    </ConfigProvider>
  );
}
