import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");

createRoot(root).render(
  <StrictMode>
    <main className="shell">
      <div className="brand">EAP</div>
      <h1>工作助手</h1>
      <p>即将开放</p>
    </main>
  </StrictMode>,
);
