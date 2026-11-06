import { expect, test } from "@playwright/test";

test("真实工单查询、流式完成、刷新和追问", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "完整业务移动适配后置");
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:5174");
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
  await expect(page).not.toHaveURL(/session=/);
  await expect(page.getByText("正在恢复对话…")).toHaveCount(0);
  const input = page.getByRole("textbox", { name: "发送给工作助手" });
  await expect(input).toBeEnabled();
  await input.fill("请查询工单 WO-20261106-001 的进度。");
  await input.press("Enter");
  await expect(page.locator('[data-slot="aui_assistant-message-root"]')).toContainText("64", {
    timeout: 60000,
  });
  await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0, { timeout: 60000 });
  await expect(page.locator('[data-slot="aui_assistant-message-root"]')).toHaveCount(1);
  const activity = page.getByRole("button", { name: /已完成.*工具调用/ }).first();
  await activity.click();
  const tool = page.getByRole("button", { name: /完成.*工单查询/ });
  await expect(tool).toBeVisible();
  await tool.click();
  await expect(page.locator('[data-slot="tool-fallback-result"]')).toContainText("64");
  // Even with thinking enabled, the provider may omit reasoning for a turn.
  // Compare UI with durable events; deterministic SSE/browser fixtures cover
  // extraction and rendering whenever reasoning actually arrives.
  const sessionId = new URL(page.url()).searchParams.get("session")!;
  const transcript = await page.request.get(
    `http://127.0.0.1:5174/api/v1/sessions/${sessionId}/transcript-events`,
  );
  const events = (await transcript.json()) as { kind: string; data: { text?: string } }[];
  const hasReasoning = events.some((event) => event.kind === "reasoning.delta" && event.data.text);
  if (hasReasoning) {
    await expect(
      page.locator('[data-slot="run-activity"] [data-activity-kind="commentary"]').first(),
    ).not.toBeEmpty();
  } else
    await expect(
      page.locator('[data-slot="run-activity"] [data-activity-kind="commentary"]'),
    ).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-slot="aui_assistant-message-root"]')).toContainText("64", {
    timeout: 15000,
  });
  await expect(page.locator('[data-slot="aui_user-message-root"]')).toHaveCount(1);
  await page
    .getByRole("button", { name: /已完成.*工具调用/ })
    .first()
    .click();
  await expect(tool).toBeVisible();
  if (hasReasoning)
    await expect(
      page.locator('[data-slot="run-activity"] [data-activity-kind="commentary"]').first(),
    ).not.toBeEmpty();
  await input.fill("那还剩多少件没有完成？");
  await input.press("Enter");
  await expect(page.locator('[data-slot="aui_assistant-message-root"]').last()).toContainText(
    "180",
    { timeout: 60000 },
  );
  await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0, { timeout: 60000 });
  await page.screenshot({
    path: testInfo.outputPath("work-order-conversation.png"),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test("键盘换行和停止生成", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "完整业务移动适配后置");
  await page.goto("http://127.0.0.1:5174");
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
  await expect(page).not.toHaveURL(/session=/);
  await expect(page.getByText("正在恢复对话…")).toHaveCount(0);
  const input = page.getByRole("textbox", { name: "发送给工作助手" });
  await expect(input).toBeEnabled();
  await input.fill("详细介绍生产管理");
  await input.press("Shift+Enter");
  await input.press("End");
  await input.press("Enter");
  const stop = page.getByRole("button", { name: "停止生成" });
  await expect(stop).toBeVisible({ timeout: 10000 });
  await stop.click();
  await expect(stop).toHaveCount(0, { timeout: 10000 });
  await expect(page.getByRole("button", { name: "重试本次问题" })).toBeVisible();
  await page.getByRole("button", { name: "重试本次问题" }).click();
  await expect(stop).toBeVisible({ timeout: 10000 });
  await stop.click();
  await expect(stop).toHaveCount(0, { timeout: 10000 });
  await page.getByText("运行记录 · 2 次", { exact: true }).click();
  await page.getByRole("button", { name: /第 1 次/ }).click();
  await expect(page.locator(".trace-id")).toContainText("运行 ID");
  await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeEnabled();
});
