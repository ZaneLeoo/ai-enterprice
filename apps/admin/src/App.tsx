import { Typography } from "antd";
import { Route, Routes } from "react-router-dom";

function Home() {
  return (
    <main className="shell">
      <div className="brand">EAP</div>
      <Typography.Title level={1}>企业 Agent 平台</Typography.Title>
      <Typography.Paragraph>管理后台</Typography.Paragraph>
      <Typography.Paragraph type="secondary">
        平台准备中，管理功能将在后续版本开放。
      </Typography.Paragraph>
    </main>
  );
}

function NotFound() {
  return (
    <main className="shell">
      <Typography.Title level={1}>页面不存在</Typography.Title>
      <a href="/">返回首页</a>
    </main>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
