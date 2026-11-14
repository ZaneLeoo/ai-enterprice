import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import type { Agent } from "../../apps/chat/src/api";

const TEST_USER = {
  username: "local-user",
  display_name: "本地工作助手用户",
  password: "local-user-password-123",
};

async function loginIfRequired(page: Page) {
  const probe = await page.request.post("http://127.0.0.1:5174/api/v1/auth/login", {
    data: {
      tenant_code: "demo-enterprise",
      username: TEST_USER.username,
      password: TEST_USER.password,
    },
  });
  if (!probe.ok()) {
    try {
      execFileSync(
        "docker",
        ["compose", "exec", "-T", "api", "/app/.venv/bin/python", "-m", "eap_api.user_bootstrap"],
        {
          input: JSON.stringify(TEST_USER),
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
    } catch {
      // Another parallel worker may have just created the user.
    }
  } else {
    await page.request.post("http://127.0.0.1:5174/api/v1/auth/logout");
  }
  await page.goto("http://127.0.0.1:5174");
  const loginHeading = page.getByRole("heading", { name: "登录工作助手" });
  await expect(loginHeading).toBeVisible();
  await page.getByRole("textbox", { name: "用户名" }).fill(TEST_USER.username);
  await page.getByLabel("密码").fill(TEST_USER.password);
  const tenant = page.getByRole("textbox", { name: "租户编码" });
  if (!(await tenant.inputValue())) await tenant.fill("demo-enterprise");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  const input = page.getByRole("textbox", { name: "发送给工作助手" });
  await expect(input).toBeVisible();
}

test("真实工单查询、流式完成、刷新和追问", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "完整业务移动适配后置");
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await loginIfRequired(page);
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
  await expect(page).not.toHaveURL(/session=/);
  await expect(page.getByText("正在恢复对话…")).toHaveCount(0);
  const catalog = await page.request.get("http://127.0.0.1:5174/api/v1/agents");
  expect(catalog.ok()).toBeTruthy();
  const workOrderAgent = ((await catalog.json()) as Agent[]).find((agent) =>
    agent.ui_components?.some((component) => component.id === "eap:work-order-card"),
  );
  expect(workOrderAgent, "验收账号需要可用的工单卡片 Agent").toBeDefined();
  const selector = page.getByRole("combobox", { name: "选择 Agent", exact: true });
  await expect(selector).toBeEnabled();
  await selector.click();
  await page.getByRole("option").filter({ hasText: workOrderAgent!.name }).click();
  await expect(selector).toContainText(workOrderAgent!.name);
  const input = page.getByRole("textbox", { name: "发送给工作助手" });
  await expect(input).toBeEnabled();
  await input.fill("请查询工单 WO-20261106-001 的进度。");
  await input.press("Enter");
  await expect(page.locator('[data-slot="aui_assistant-message-root"]')).toContainText("64", {
    timeout: 60000,
  });
  await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0, { timeout: 60000 });
  await expect(page.locator('[data-slot="aui_assistant-message-root"]')).toHaveCount(1);
  const card = page.locator('[data-slot="work-order-generative-ui"]');
  await expect(card).toHaveCount(1);
  await expect(card).toBeVisible();
  await expect(card).toContainText("精密轴承 A型");
  const activity = page.getByRole("button", { name: /已完成.*工具调用/ }).first();
  await activity.click();
  const tool = page.getByRole("button", { name: /完成.*(工单查询|查询模拟工单)/ });
  await expect(tool).toBeVisible();
  await expect(page.locator('[data-slot="tool-fallback-summary"]').first()).toContainText(
    "WO-20261106-001",
  );
  await tool.click();
  await expect(page.locator('[data-activity-kind="tool"] [data-slot="spec-sheet"]')).toHaveCount(0);
  await expect(card).toHaveCount(1);
  await page.getByRole("button", { name: "技术详情", exact: true }).click();
  await expect(page.locator('[data-slot="tool-fallback-result"]')).toContainText("64");
  // Even with thinking enabled, the provider may omit reasoning for a turn.
  // Compare UI with durable events; deterministic SSE/browser fixtures cover
  // extraction and rendering whenever reasoning actually arrives.
  const sessionId = new URL(page.url()).searchParams.get("session")!;
  const transcript = await page.request.get(
    `http://127.0.0.1:5174/api/v1/sessions/${sessionId}/transcript-events`,
  );
  const events = (await transcript.json()) as {
    kind: string;
    data: { text?: string; purpose?: string };
  }[];
  const hasCommentary = events.some(
    (event) =>
      Boolean(event.data.text) &&
      event.kind === "message.segment.completed" &&
      event.data.purpose === "commentary",
  );
  if (hasCommentary) {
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
  await expect(card).toHaveCount(1);
  await expect(card).toBeVisible();
  await page
    .getByRole("button", { name: /已完成.*工具调用/ })
    .first()
    .click();
  await expect(tool).toBeVisible();
  if (hasCommentary)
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
  await loginIfRequired(page);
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
  await expect(page.getByText(/运行记录 ·/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "重试本次问题" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeEnabled();
});
