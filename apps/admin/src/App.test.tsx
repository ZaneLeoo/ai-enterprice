import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("管理后台路由骨架", () => {
  it("首页渲染平台占位内容", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );
    expect(html).toContain("企业 Agent 平台");
    expect(html).toContain("管理后台");
  });

  it("未知路径提供返回首页入口", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/missing"]}>
        <App />
      </MemoryRouter>,
    );
    expect(html).toContain("页面不存在");
    expect(html).toContain('href="/"');
  });
});
