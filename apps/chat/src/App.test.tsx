import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { App } from "./App";

it("渲染独立工作助手占位页", () => {
  const html = renderToStaticMarkup(<App />);
  expect(html).toContain("工作助手");
  expect(html).toContain("即将开放");
});
