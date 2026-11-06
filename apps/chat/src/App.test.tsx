import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { App } from "./App";

it("渲染工作助手和只读工具入口", () => {
  const html = renderToStaticMarkup(<App />);
  expect(html).toContain("工作助手");
  expect(html).toContain("查看工单进度");
  expect(html).toContain("新建对话");
});
