import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { ConfigProvider, Typography } from "antd";
import zhCN from "antd/locale/zh_CN";
import "./styles.css";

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

const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");

createRoot(root).render(
  <StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: "#0369a1",
          colorTextSecondary: "#475569",
          fontSize: 16,
          fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        },
      }}
    >
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </ConfigProvider>
  </StrictMode>,
);
