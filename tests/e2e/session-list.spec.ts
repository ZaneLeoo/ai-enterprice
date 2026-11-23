import { expect, test } from "@playwright/test";

test("官方 Sidebar 会话菜单连接重命名、归档和删除", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  let sessions = [
    {
      id: "session-1",
      title: "第一会话",
      status: "regular",
      updated_at: "2026-11-06T00:00:00Z",
      agent_id: null,
    },
    {
      id: "session-2",
      title: "已归档会话",
      status: "archived",
      updated_at: "2026-11-05T00:00:00Z",
      agent_id: null,
    },
  ];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const sessionMatch = url.pathname.match(/\/sessions\/([^/]+)(?:\/(archive|unarchive))?$/);
    if (url.pathname.endsWith("/auth/session")) {
      await route.fulfill({
        json: {
          authenticated: true,
          tenant_id: "t1",
          user_id: "u1",
          username: "dylan",
          display_name: "林志豪",
        },
      });
    } else if (url.pathname.endsWith("/sessions") && request.method() === "GET") {
      await route.fulfill({ json: sessions });
    } else if (url.pathname.endsWith("/agents")) {
      await route.fulfill({ json: [] });
    } else if (sessionMatch && request.method() === "PATCH") {
      const payload = request.postDataJSON() as { title: string };
      sessions = sessions.map((session) =>
        session.id === sessionMatch[1] ? { ...session, title: payload.title } : session,
      );
      await route.fulfill({ json: sessions.find((session) => session.id === sessionMatch[1]) });
    } else if (sessionMatch && request.method() === "POST") {
      const archived = sessionMatch[2] === "archive";
      sessions = sessions.map((session) =>
        session.id === sessionMatch[1]
          ? { ...session, status: archived ? "archived" : "regular" }
          : session,
      );
      await route.fulfill({ json: sessions.find((session) => session.id === sessionMatch[1]) });
    } else if (sessionMatch && request.method() === "DELETE") {
      sessions = sessions.filter((session) => session.id !== sessionMatch[1]);
      await route.fulfill({ status: 204, body: "" });
    } else if (sessionMatch) {
      await route.fulfill({
        json: {
          ...sessions.find((session) => session.id === sessionMatch[1]),
          messages: [],
        },
      });
    } else {
      await route.fulfill({ json: [] });
    }
  });

  await page.goto("http://127.0.0.1:5174");
  const regular = page.locator('[data-slot="aui_thread-list-item"]').filter({
    hasText: "第一会话",
  });
  await expect(regular).toBeVisible();
  await regular.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: "重命名" }).click();
  await page.getByRole("textbox", { name: "重命名会话" }).fill("销售助手");
  await page.getByRole("textbox", { name: "重命名会话" }).press("Enter");
  await expect(page.getByText("销售助手", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("销售助手", { exact: true })).toBeVisible();

  await page
    .locator('[data-slot="aui_thread-list-item"]')
    .filter({ hasText: "销售助手" })
    .locator('[data-slot="aui_thread-list-item-more"]')
    .click({ force: true });
  await page.getByRole("menuitem", { name: "归档" }).click();
  await expect(page.getByText("已归档", { exact: true })).toBeVisible();
  await expect(
    page.locator('[data-slot="aui_thread-list-item"]').filter({ hasText: "销售助手" }),
  ).toBeVisible();

  const archived = page.locator('[data-slot="aui_thread-list-item"]').filter({
    hasText: "销售助手",
  });
  await archived.locator('[data-slot="aui_thread-list-item-more"]').click({ force: true });
  await page.getByRole("menuitem", { name: "取消归档" }).click();
  await expect(page.getByText("销售助手", { exact: true })).toBeVisible();

  await page
    .locator('[data-slot="aui_thread-list-item"]')
    .filter({ hasText: "销售助手" })
    .locator('[data-slot="aui_thread-list-item-more"]')
    .click({ force: true });
  await page.getByRole("menuitem", { name: "删除" }).click();
  await expect(page.getByText("销售助手", { exact: true })).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("official-thread-list-sidebar.png"),
    fullPage: true,
    animations: "disabled",
  });
});
