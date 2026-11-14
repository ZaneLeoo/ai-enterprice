import { Alert, Button, Card, Checkbox, ConfigProvider, Form, Input, Spin, Typography } from "antd";
import { Bot, Cpu, Database, KeyRound, LockKeyhole, ShieldCheck, UserRound } from "lucide-react";

import { clearSavedAdminLogin, readSavedAdminLogin, saveAdminLogin } from "./savedLogin";

const { Paragraph, Text, Title } = Typography;

export type AdminLoginFields = { username: string; password: string; remember?: boolean };

const capabilities = [
  { icon: Cpu, title: "模型与供应商", detail: "接入、版本与连通性探测" },
  { icon: Bot, title: "Agent 目录", detail: "发布范围、工具与提示词版本" },
  { icon: Database, title: "知识库", detail: "分块策略、绑定关系与检索参数" },
  { icon: ShieldCheck, title: "权限与审计", detail: "角色、配额与追加式审计记录" },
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
    // 登录页单独收紧主色，与控制台侧栏的品牌蓝保持一致。
    <ConfigProvider theme={{ token: { colorPrimary: "#155eef", borderRadius: 8 } }}>
      <div className="eap-login">
        <aside className="eap-login-brand">
          <div className="eap-login-lockup">
            <img src="/brand-mark.png" alt="" aria-hidden="true" className="eap-login-mark" />
            <span className="eap-login-wordmark">E-AI</span>
            <span className="eap-login-separator" aria-hidden="true" />
            <span className="eap-login-suffix">管理控制台</span>
          </div>

          <div className="eap-login-pitch">
            <Title level={1} className="eap-login-title">
              企业 Agent 平台
            </Title>
            <Paragraph className="eap-login-lead">
              统一管理模型接入、Agent 发布、知识库与权限治理。
            </Paragraph>
            <ul className="eap-login-list">
              {capabilities.map(({ icon: Icon, title, detail }) => (
                <li key={title} className="eap-login-item">
                  <span className="eap-login-item-icon">
                    <Icon size={15} strokeWidth={2} />
                  </span>
                  <span className="eap-login-item-text">
                    <strong>{title}</strong>
                    <span>{detail}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <p className="eap-login-foot">企业内部部署 · 仅限管理员访问 · 操作全程留痕</p>
        </aside>

        <main className="eap-login-main">
          <Card className="eap-login-card" variant="borderless">
            <div className="eap-login-lockup eap-login-mobile-lockup">
              <img src="/brand-mark.png" alt="" aria-hidden="true" className="eap-login-mark" />
              <span className="eap-login-wordmark">E-AI</span>
              <span className="eap-login-separator" aria-hidden="true" />
              <span className="eap-login-suffix">管理控制台</span>
            </div>
            <div className="eap-login-head">
              <Title level={2} className="eap-login-card-title">
                登录管理后台
              </Title>
              <Text type="secondary" className="eap-login-card-subtitle">
                仅限企业管理员使用。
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
                      prefix={<UserRound size={15} color="#667085" />}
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
                      prefix={<KeyRound size={15} color="#667085" />}
                    />
                  </Form.Item>
                  <div className="eap-login-remember">
                    <Form.Item name="remember" valuePropName="checked" noStyle>
                      <Checkbox>记住密码</Checkbox>
                    </Form.Item>
                    <span className="eap-login-forgot">忘记密码请联系部署运维</span>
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
          </Card>
        </main>
      </div>
    </ConfigProvider>
  );
}
