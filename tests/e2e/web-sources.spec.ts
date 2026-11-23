import { expect, test, type Page } from "@playwright/test";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { parseRunEvent, parseTranscriptEvents, type RunEvent } from "@eap/contracts";

const web = {
  source_type: "url",
  citation_id: "WEB:0123456789abcdef01234567",
  url: "https://docs.example.com/start",
  title: "官方使用指南",
  site_name: "产品文档",
  site_icon: "https://docs.example.com/icon.svg",
  published_at: "2026-11-11",
};
const secondWeb = {
  ...web,
  citation_id: "WEB:1123456789abcdef01234567",
  url: "https://docs.example.com/help",
  title: "官方故障排查",
};
const kb = {
  citation_id: "KB:doc:v1:c0",
  url: "/api/v1/knowledge-bases/kb/sources/job/0",
  document_title: "维修手册",
  document_version: 1,
  ordinal: 0,
};
const otherKb = {
  ...kb,
  citation_id: "KB:other:v1:c0",
  url: "/api/v1/knowledge-bases/kb/sources/other/0",
  document_title: "资产手册",
};

async function expectComposerVisible(page: Page) {
  await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
}

test("网页搜索实时状态、图标、混合来源侧栏和历史回放一致，收窄时不挤压输入框", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  await page.setViewportSize({ width: 1440, height: 900 });
  const run = {
    id: "web-run",
    session_id: "web-session",
    input: "联网查找并对照维修手册",
    output: "",
    status: "running",
    error_code: null,
    seq: 0,
    created_at: new Date().toISOString(),
    finished_at: null as string | null,
  };
  const events: RunEvent[] = [];
  let client: ServerResponse | undefined;
  let detailReads = 0;
  let iconReads = 0;
  const unexpectedRequests: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.url().includes("duckduckgo.com") || request.url().includes("/api/v1docs"))
      unexpectedRequests.push(request.url());
  });
  await page.route(web.site_icon, async (route) => {
    iconReads++;
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="7" fill="black"/></svg>',
    });
  });
  const server = createServer((_request, response) => {
    client = response;
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Access-Control-Allow-Origin": "http://127.0.0.1:5174",
      "Access-Control-Allow-Credentials": "true",
    });
    response.write(": connected\n\n");
    for (const event of events)
      response.write(`id: ${event.seq}\nevent: run_event\ndata: ${JSON.stringify(event)}\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  function emit(kind: RunEvent["kind"], data: object) {
    const event = parseRunEvent(
      JSON.stringify({
        run_id: run.id,
        seq: ++run.seq,
        kind,
        data,
        created_at: run.created_at,
      }),
    );
    events.push(event);
    client!.write(`id: ${event.seq}\nevent: run_event\ndata: ${JSON.stringify(event)}\n\n`);
  }
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/session")
      await route.fulfill({
        json: { authenticated: true, user_id: "tester", tenant_id: "tenant" },
      });
    else if (path === "/api/v1/sessions")
      await route.fulfill({
        json: [
          { id: run.session_id, title: "联网与知识", agent_id: null },
          { id: "empty", title: "无来源会话", agent_id: null },
        ],
      });
    else if (path === kb.url || path === otherKb.url) {
      detailReads++;
      await route.fulfill({
        json: {
          document_id: path === kb.url ? "doc" : "other",
          document_title: path === kb.url ? kb.document_title : otherKb.document_title,
          original_filename: "手册.md",
          document_version: 1,
          ordinal: 0,
          start_char: 0,
          end_char: 4000,
          content:
            path === kb.url ? "维修原文：检查电源。\n".repeat(160) : "资产原文：联系管理员。",
        },
      });
    } else if (path.endsWith("/events"))
      await route.fulfill({
        status: 307,
        headers: { Location: `http://127.0.0.1:${port}/events` },
      });
    else if (path === `/api/v1/sessions/${run.session_id}/transcript-events`)
      await route.fulfill({ json: events });
    else if (path === `/api/v1/sessions/${run.session_id}/runs`)
      await route.fulfill({ json: [run] });
    else if (path === `/api/v1/sessions/${run.session_id}`)
      await route.fulfill({
        json: {
          id: run.session_id,
          title: "联网与知识",
          messages: [{ id: "user", role: "user", content: run.input, run_id: run.id }],
        },
      });
    else if (path === "/api/v1/sessions/empty")
      await route.fulfill({ json: { id: "empty", title: "无来源会话", messages: [] } });
    else await route.fulfill({ json: [] });
  });
  try {
    await page.goto(`http://127.0.0.1:5174/?session=${run.session_id}`);
    await expect.poll(() => !!client).toBe(true);
    emit("tool.started", {
      tool_call_id: "search",
      category: "tool",
      name: "web_search",
      display_name: "公开资料查找",
      args: { query: "电脑无法开机 官方文档" },
    });
    const activity = page.locator('[data-slot="run-activity"]');
    const preview = activity.locator('[data-slot="run-activity-live-preview"]');
    await expect(preview).toContainText("电脑无法开机 官方文档");
    await expect(activity.locator('[data-slot="tool-fallback-root"]')).toBeHidden();
    await expect(activity.locator('[data-slot="tool-fallback-args"]')).toHaveCount(0);
    emit("tool.started", {
      tool_call_id: "parallel-search",
      category: "tool",
      name: "web_search",
      display_name: "公开资料查找",
      args: { query: "电脑供电 故障排查" },
    });
    await expect(preview).toContainText("电脑供电 故障排查");
    await expect(preview.locator("ol")).toHaveCount(0);
    await expectComposerVisible(page);
    await page.screenshot({ path: ".local/tool-ui/running.png", animations: "disabled" });
    emit("tool.completed", {
      tool_call_id: "parallel-search",
      category: "tool",
      name: "web_search",
      display_name: "公开资料查找",
      sources: [web],
      duration_ms: 110,
      summary: "同一来源的补充查询",
    });
    // The first query remains active while the later parallel query has finished.
    await expect(preview).toContainText("电脑无法开机 官方文档");
    await activity
      .getByRole("button", { name: /^执行中/ })
      .first()
      .click();
    await activity.getByRole("button", { name: /执行中：公开资料查找/ }).click();
    await expect(activity.locator('[data-slot="web-search"]')).toContainText("正在搜索网页…");
    await expect(activity.locator('[data-slot="web-search"]')).toContainText(
      "电脑无法开机 官方文档",
    );
    emit("tool.completed", {
      tool_call_id: "search",
      category: "tool",
      name: "web_search",
      display_name: "公开资料查找",
      duration_ms: 250,
      summary: '{"results":[truncated',
      sources: [web, secondWeb],
    });
    await expect(activity.locator('[data-slot="web-search"]')).toContainText("找到 2 个网页来源");
    await expect(
      activity.locator('[data-slot="web-search"] [data-slot="source-icon"]'),
    ).toHaveCount(2);
    await expect(activity.getByText("250 毫秒", { exact: true })).toBeVisible();
    await expect(activity.locator('[data-slot="tool-fallback-args"]')).toHaveCount(0);
    await expect(activity.locator('[data-slot="tool-fallback-result"]')).toHaveCount(0);
    const technical = activity.getByRole("button", { name: "技术详情", exact: true });
    await technical.focus();
    await technical.press("Enter");
    await expect(activity.locator('[data-slot="tool-fallback-args"]')).toContainText(
      "电脑无法开机 官方文档",
    );
    await expect(activity.locator('[data-slot="tool-fallback-result"]')).toContainText("truncated");
    await technical.press("Enter");
    await expect(activity.locator('[data-slot="tool-fallback-result"]')).toBeHidden();
    emit("tool.completed", {
      tool_call_id: "fetch",
      category: "tool",
      name: "web_fetch",
      display_name: "网页读取",
      duration_ms: 20,
      sources: [
        { source_type: "url", citation_id: web.citation_id, url: web.url, title: web.title },
      ],
      summary: "网页正文已读取",
      web_previews: [
        {
          url: web.url,
          title: web.title,
          content: "已读取的网页正文：先检查电源连接。",
          truncated: true,
          kind: "content",
        },
      ],
    });
    emit("tool.completed", {
      tool_call_id: "knowledge",
      category: "tool",
      name: "knowledge_search",
      display_name: "知识检索",
      sources: [kb, otherKb],
      summary: "2个片段",
    });
    emit("message.delta", { part_id: "model", text: "先检查电源" });
    await expect(page.getByText("先检查电源", { exact: true })).toBeVisible();
    const finalText = `先检查电源，参阅[使用指南](${web.url})及[维修手册](${kb.url})。`;
    emit("message.delta", {
      part_id: "model",
      text: `，参阅[使用指南](${web.url})及[维修手册](${kb.url})。`,
    });
    emit("message.completed", { part_id: "model", text: finalText });
    run.status = "succeeded";
    run.output = finalText;
    run.finished_at = new Date(Date.parse(run.created_at) + 2000).toISOString();
    emit("run.finished", { status: "succeeded" });
    const disclosure = activity.getByRole("button", { name: /已完成.*4 次工具调用/ });
    await expect(disclosure).toContainText("2 个网页来源");
    await expect(page.locator(".aui-md").getByRole("link", { name: /维修手册/ })).toBeVisible();
    await expect(activity.locator('[data-slot="run-activity-live-preview"]')).toBeHidden();
    await page.screenshot({ path: ".local/tool-ui/expanded.png", animations: "disabled" });
    await disclosure.click();
    await expect(activity.locator('[data-slot="tool-fallback-root"]')).toBeHidden();
    await page.screenshot({ path: ".local/tool-ui/collapsed.png", animations: "disabled" });
    const webBadge = page.locator('[data-slot="web-sources"]').getByRole("link");
    await expect(webBadge).toHaveCount(1);
    await expect(webBadge).toContainText("2");
    await webBadge.click();
    let dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("tab", { name: "网页 2" })).toHaveAttribute(
      "data-state",
      "active",
    );
    await expect(dialog.getByRole("article", { name: "网页资料内容" })).toContainText(
      "已读取的网页正文：先检查电源连接。",
    );
    await expect(dialog).toContainText("工具已读取的正文");
    await expect(dialog).toContainText("内容已截取");
    await expect(dialog.getByRole("button", { name: "在新标签页打开网页" })).toBeVisible();
    expect(detailReads).toBe(0);
    await dialog.getByRole("tab", { name: "引用 2" }).click();
    await dialog.getByRole("button", { name: /维修手册/ }).click();
    await expect(dialog.locator('[data-slot="knowledge-source-content"]')).toContainText(
      "维修原文：检查电源。",
    );
    await expect(dialog.getByRole("button", { name: /资产手册/ })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "全文定位" })).toHaveCount(0);
    await dialog.getByRole("button", { name: /资产手册/ }).click();
    await expect(dialog.locator('[data-slot="knowledge-source-content"]')).toHaveText(
      "资产原文：联系管理员。",
    );
    const separator = page.getByRole("separator", { name: "调整资料面板宽度" });
    await separator.focus();
    const before = Number(await separator.getAttribute("aria-valuenow"));
    await separator.press("ArrowLeft");
    await expect(separator).toHaveAttribute("aria-valuenow", String(before + 16));
    await separator.press("End");
    await expectComposerVisible(page);
    const viewport = await page.locator('[data-slot="aui_thread-viewport"]').boundingBox();
    expect(viewport!.width).toBeGreaterThanOrEqual(480);
    await dialog.getByRole("tab", { name: "网页 2" }).click();
    await page.screenshot({ path: ".local/web-ui/wide-sources.png", animations: "disabled" });
    await page.setViewportSize({ width: 1024, height: 768 });
    dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("separator", { name: "调整资料面板宽度" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: /官方使用指南/ })).toBeVisible();
    await page.screenshot({ path: ".local/web-ui/narrow-sources.png", animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expectComposerVisible(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await expect(webBadge).toContainText("2");
    await expect(page.locator('[data-slot="run-activity-sources"]')).toContainText("2 个网页来源");
    await expect(page.locator('[data-slot="tool-fallback-args"]')).toHaveCount(0);
    await page.locator(".aui-md").getByRole("link", { name: "查看网页来源：官方使用指南" }).click();
    await expect(page.getByRole("dialog").getByRole("tab", { name: "网页 2" })).toHaveAttribute(
      "data-state",
      "active",
    );
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "无来源会话", exact: true }).click();
    await expect(page).toHaveURL(/session=empty/);
    await expect(page.getByRole("button", { name: "打开资料面板" })).toBeVisible();
    await expect(page.locator('[data-slot="web-sources"]')).toHaveCount(0);
    expect(iconReads).toBeGreaterThan(0);
    expect(unexpectedRequests).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("无结果、失败和取消分别展示，不从错误或摘要伪造网页来源", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const run = {
    id: "web-outcomes",
    session_id: "outcomes",
    input: "验证结果",
    output: "查询已结束。",
    status: "succeeded",
    error_code: null,
    seq: 5,
    created_at: "2026-11-11T00:00:00Z",
    finished_at: "2026-11-11T00:00:01Z",
  };
  const events = parseTranscriptEvents(
    [
      {
        kind: "tool.completed",
        data: {
          tool_call_id: "empty",
          name: "web_search",
          display_name: "空搜索",
          args: { query: "没有匹配项" },
          summary: '{"results":[],"sources":[],"no_results":true}',
          sources: [],
        },
      },
      {
        kind: "tool.failed",
        data: {
          tool_call_id: "failed",
          name: "web_search",
          display_name: "失败搜索",
          args: { query: "失败" },
          summary: '{"error":"web_timeout"}',
          sources: [web],
        },
      },
      {
        kind: "tool.cancelled",
        data: {
          tool_call_id: "cancelled",
          name: "web_search",
          display_name: "取消搜索",
          args: { query: "已停止" },
          sources: [web],
        },
      },
      {
        kind: "tool.started",
        data: {
          tool_call_id: "interrupted",
          name: "web_search",
          display_name: "中断搜索",
          args: { query: "未完成" },
        },
      },
      { kind: "message.completed", data: { part_id: "model", text: run.output } },
    ].map((event, index) => ({
      ...event,
      run_id: run.id,
      seq: index + 1,
      created_at: run.created_at,
    })),
  );
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/session"))
      await route.fulfill({
        json: { authenticated: true, user_id: "tester", tenant_id: "tenant" },
      });
    else if (path.endsWith("/transcript-events")) await route.fulfill({ json: events });
    else if (path.endsWith("/runs")) await route.fulfill({ json: [run] });
    else if (path.endsWith("/outcomes"))
      await route.fulfill({ json: { id: "outcomes", title: "结果", messages: [] } });
    else await route.fulfill({ json: [] });
  });
  await page.goto("http://127.0.0.1:5174/?session=outcomes");
  const activity = page.locator('[data-slot="run-activity"]');
  await expect(activity.locator('[data-slot="run-activity-failures"]')).toHaveText("1 次工具失败");
  await activity.getByRole("button", { name: /已完成.*4 次工具调用/ }).click();
  await activity.getByRole("button", { name: /完成：空搜索/ }).click();
  await expect(activity.locator('[data-slot="web-search"]')).toContainText("未找到网页来源");
  await activity.getByRole("button", { name: /失败：失败搜索/ }).click();
  await expect(activity).toContainText("web_timeout");
  await activity.getByRole("button", { name: /已停止：取消搜索/ }).click();
  await activity.getByRole("button", { name: /中断搜索/ }).click();
  await expect(activity.locator('[data-slot="web-search"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="web-sources"]')).toHaveCount(0);
  await expectComposerVisible(page);
});

test("仅归档会话也能搜索并按日期分组，退出与重新登录清除引用详情", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  let loggedIn = true;
  let switchedUser = false;
  const run = {
    id: "archive-run",
    session_id: "archive",
    input: "查看原文",
    output: "请检查电源。",
    status: "succeeded",
    error_code: null,
    seq: 2,
    created_at: "2026-11-11T00:00:00Z",
    finished_at: "2026-11-11T00:00:01Z",
  };
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/logout") {
      loggedIn = false;
      await route.fulfill({ json: {} });
    } else if (path === "/api/v1/auth/login") {
      loggedIn = true;
      switchedUser = true;
      await route.fulfill({
        json: { authenticated: true, tenant_id: "tenant", user_id: "new", display_name: "新用户" },
      });
    } else if (path === "/api/v1/auth/session")
      await route.fulfill({
        json: {
          authenticated: loggedIn,
          tenant_id: "tenant",
          user_id: switchedUser ? "new" : "old",
          display_name: "测试账号",
        },
      });
    else if (path === "/api/v1/sessions")
      await route.fulfill({
        json: switchedUser
          ? []
          : [
              {
                id: "archive",
                title: "今日归档会话",
                status: "archived",
                updated_at: new Date().toISOString(),
                agent_id: null,
              },
              {
                id: "old",
                title: "以前的归档",
                status: "archived",
                updated_at: "2000-01-01T00:00:00Z",
                agent_id: null,
              },
            ],
      });
    else if (path === kb.url)
      await route.fulfill({
        json: {
          document_id: "doc",
          document_title: "维修手册",
          original_filename: "维修.md",
          document_version: 1,
          ordinal: 0,
          start_char: 0,
          end_char: 10,
          content: "账号原文内容",
        },
      });
    else if (path.endsWith("/transcript-events"))
      await route.fulfill({
        json: [
          {
            run_id: run.id,
            seq: 1,
            created_at: run.created_at,
            kind: "tool.completed",
            data: { tool_call_id: "kb", name: "knowledge_search", sources: [kb] },
          },
          {
            run_id: run.id,
            seq: 2,
            created_at: run.created_at,
            kind: "message.completed",
            data: { part_id: "answer", text: run.output },
          },
        ],
      });
    else if (path.endsWith("/runs")) await route.fulfill({ json: [run] });
    else if (path.endsWith("/archive"))
      await route.fulfill({ json: { id: "archive", title: "今日归档会话", messages: [] } });
    else await route.fulfill({ json: [] });
  });
  await page.goto("http://127.0.0.1:5174/?session=archive");
  const sidebar = page.locator('[data-slot="sidebar"]');
  await expect(sidebar.getByRole("button", { name: "已归档", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "今日归档会话", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "以前的归档", exact: true })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "搜索会话" });
  await search.fill("今日");
  await expect(sidebar.getByRole("button", { name: "今日归档会话", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "以前的归档", exact: true })).toHaveCount(0);
  await search.fill("");
  await expect(sidebar.getByRole("button", { name: "以前的归档", exact: true })).toBeVisible();
  await page.locator('[data-slot="knowledge-sources"]').getByRole("link").click();
  await expect(page.getByRole("dialog")).toContainText("账号原文内容");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "账户菜单" }).click();
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page.getByRole("textbox", { name: "用户名", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("账号原文内容", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "打开资料面板" })).toHaveCount(0);
  await page.getByRole("textbox", { name: "用户名", exact: true }).fill("another-local-test-user");
  await page.getByLabel("密码", { exact: true }).fill("local-test-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeVisible();
  await expect(page.locator('[data-slot="knowledge-sources"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "打开资料面板" })).toBeVisible();
});
