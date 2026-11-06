import { expect, test } from "@playwright/test";

test("模型失败显示原因并显式创建新运行重试", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  let created = 0;
  const run = {
    id: "failed-run",
    session_id: "error-session",
    input: "测试失败",
    output: "",
    status: "failed",
    error_code: "model_unavailable",
    seq: 1,
    created_at: "2026-11-06T00:00:00Z",
    finished_at: "2026-11-06T00:00:01Z",
  };
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST") {
      const payload = route.request().postDataJSON() as { retry_of: string };
      expect(payload.retry_of).toBe("failed-run");
      created++;
      await route.fulfill({ status: 202, json: { ...run, id: "retry-run", status: "cancelled" } });
    } else if (url.pathname.endsWith("/events")) {
      const id = created ? "retry-run" : "failed-run";
      await route.fulfill({
        contentType: "text/event-stream",
        body: `id: 1\nevent: run_event\ndata: ${JSON.stringify({ run_id: id, seq: 1, kind: "run.finished", data: { status: created ? "cancelled" : "failed" } })}\n\n`,
      });
    } else if (url.pathname.endsWith("/runs")) {
      await route.fulfill({
        json: created ? [run, { ...run, id: "retry-run", status: "cancelled" }] : [run],
      });
    } else if (url.pathname.endsWith("/error-session")) {
      await route.fulfill({
        json: {
          id: "error-session",
          title: "错误恢复测试",
          messages: [
            {
              id: "user",
              role: "user",
              content: "测试失败",
              status: "complete",
              run_id: "failed-run",
            },
          ],
        },
      });
    } else await route.fulfill({ json: [] });
  });
  await page.goto("http://127.0.0.1:5174/?session=error-session");
  await expect(page.getByText("模型服务暂时不可用，请稍后重试。")).toBeVisible();
  await page.getByRole("button", { name: "重试本次问题" }).click();
  await expect(page.getByText("运行记录 · 2 次")).toBeVisible();
  expect(created).toBe(1);
});

test("代码块和不受信任 HTML 安全展示", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  await page.route("**/api/v1/**", async (route) => {
    if (route.request().url().endsWith("/render-session"))
      await route.fulfill({
        json: {
          id: "render-session",
          messages: [
            {
              id: "text",
              role: "assistant",
              run_id: null,
              status: "complete",
              content:
                "```python\nprint('hello')\n```\n\n| 工单 | 进度 |\n| --- | --- |\n| WO-001 | 64% |\n\n<script>window.injected = true</script>\n\n[unsafe](javascript:alert(1))",
            },
          ],
        },
      });
    else await route.fulfill({ json: [] });
  });
  await page.goto("http://127.0.0.1:5174/?session=render-session");
  await expect(page.locator(".message-body pre")).toContainText("print('hello')");
  await expect(page.locator(".message-body table")).toContainText("64%");
  expect(await page.evaluate(() => Object.hasOwn(window, "injected"))).toBe(false);
  await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
});
