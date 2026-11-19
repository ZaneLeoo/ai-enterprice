import { expect, test, type Page } from "@playwright/test";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const longAnswer =
  Array.from(
    { length: 50 },
    (_, i) =>
      `### ${i + 1}. 生产管理\n\n生产管理涵盖计划、物料、设备、质量与交付。需要结合现场数据持续改进流程，明确职责，核对工单与实际完成情况。\n\n`,
  ).join("") + "末尾验收标记。";

async function expectComposerInViewport(page: Page) {
  await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      page.evaluate(() => ({
        pageOverflow: document.documentElement.scrollHeight - window.innerHeight,
        pageScroll: window.scrollY,
      })),
    )
    .toEqual({ pageOverflow: 0, pageScroll: 0 });
}

test("长回答流式生成、展开过程和停止时输入区始终可见", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  await page.setViewportSize({ width: 1280, height: 720 });
  const run = {
    id: "layout-run",
    session_id: "layout-session",
    input: "详细介绍生产管理",
    output: "",
    status: "running",
    error_code: null,
    seq: 0,
    created_at: "2026-11-07T00:00:00Z",
    finished_at: null as string | null,
  };
  const events: { run_id: string; seq: number; kind: string; data: object; created_at: string }[] =
    [];
  let client: ServerResponse | undefined;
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
  function emit(kind: string, data: object) {
    const event = { run_id: run.id, seq: ++run.seq, kind, data, created_at: run.created_at };
    events.push(event);
    client!.write(`id: ${event.seq}\nevent: run_event\ndata: ${JSON.stringify(event)}\n\n`);
  }
  await page.route("**/api/v1/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/auth/session")) {
      await route.fulfill({ json: { authenticated: true, user_id: "user", tenant_id: "tenant" } });
    } else if (url.endsWith("/cancel")) {
      run.status = "cancelled";
      run.finished_at = "2026-11-07T00:00:10Z";
      emit("run.finished", { status: "cancelled" });
      await route.fulfill({ json: run });
    } else if (url.endsWith("/events"))
      await route.fulfill({
        status: 307,
        headers: { Location: `http://127.0.0.1:${port}/events` },
      });
    else if (url.endsWith("/transcript-events")) await route.fulfill({ json: events });
    else if (url.endsWith("/runs")) await route.fulfill({ json: [run] });
    else if (url.endsWith(`/${run.session_id}`))
      await route.fulfill({
        json: {
          id: run.session_id,
          title: "长回答布局",
          messages: [{ id: "layout-user", role: "user", content: run.input, run_id: run.id }],
        },
      });
    else await route.fulfill({ json: [] });
  });
  try {
    await page.goto(`http://127.0.0.1:5174/?session=${run.session_id}`);
    await expect.poll(() => !!client).toBe(true);
    emit("message.segment.completed", {
      part_id: "analysis",
      text: "先梳理生产管理各个环节。",
      purpose: "commentary",
      source: "reasoning_summary",
      stage: "before_tool",
    });
    run.output = longAnswer;
    emit("message.delta", { part_id: "answer", text: longAnswer });
    await expect(page.getByText("末尾验收标记。", { exact: true })).toHaveCount(1);
    await expectComposerInViewport(page);
    const viewport = page.locator('[data-slot="aui_thread-viewport"]');
    await viewport.evaluate((el) => el.scrollTo({ top: 0, behavior: "instant" }));
    await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0);
    await viewport.hover({ position: { x: 40, y: 100 } });
    await page.mouse.wheel(0, 1200);
    await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(200);
    await expectComposerInViewport(page);
    await viewport.evaluate((el) => el.scrollTo({ top: 0, behavior: "instant" }));
    await page.getByRole("button", { name: "执行中", exact: true }).click();
    emit("message.segment.completed", {
      part_id: "analysis",
      text: "核对流程与职责。".repeat(500),
      purpose: "commentary",
      source: "reasoning_summary",
      stage: "before_tool",
    });
    await expect(page.locator('[data-activity-kind="commentary"]')).toContainText("核对流程与职责");
    await expectComposerInViewport(page);
    const stop = page.getByRole("button", { name: "停止生成", exact: true });
    await expect(stop).toBeInViewport({ ratio: 1 });
    await stop.click();
    await expect(page.getByRole("button", { name: "重试本次问题" })).toBeVisible();
    await expect(page.getByText(/运行记录 ·/)).toHaveCount(0);
    await expectComposerInViewport(page);
    await page.setViewportSize({ width: 1280, height: 600 });
    await expectComposerInViewport(page);
    await page.reload();
    await expectComposerInViewport(page);
    const input = page.getByRole("textbox", { name: "发送给工作助手" });
    await input.fill("多行草稿\n".repeat(30));
    await expect(input).toBeFocused();
    await expectComposerInViewport(page);
    await page.screenshot({ path: ".local/composer-streaming-layout.png", animations: "disabled" });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("长历史回答滚动和恢复时输入区固定且末尾内容不被遮挡", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/v1/**", async (route) => {
    if (route.request().url().endsWith("/auth/session"))
      await route.fulfill({ json: { authenticated: true, user_id: "user", tenant_id: "tenant" } });
    else if (route.request().url().endsWith("/history-layout"))
      await route.fulfill({
        json: {
          id: "history-layout",
          title: "历史长回答",
          messages: [
            { id: "user", role: "user", content: "介绍生产管理", run_id: null },
            { id: "answer", role: "assistant", content: longAnswer, run_id: null },
          ],
        },
      });
    else await route.fulfill({ json: [] });
  });
  await page.goto("http://127.0.0.1:5174/?session=history-layout");
  await expect(page.getByText("末尾验收标记。", { exact: true })).toHaveCount(1);
  await expectComposerInViewport(page);
  const viewport = page.locator('[data-slot="aui_thread-viewport"]');
  await viewport.evaluate((el) => el.scrollTo({ top: 0, behavior: "instant" }));
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0);
  await viewport.hover({ position: { x: 40, y: 100 } });
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(200);
  await expectComposerInViewport(page);
  await page.getByRole("button", { name: "滚动到最新消息" }).click();
  const marker = page.getByText("末尾验收标记。", { exact: true });
  await expect(marker).toBeInViewport({ ratio: 1 });
  await expect
    .poll(async () => {
      const text = await marker.boundingBox();
      const footer = await page.locator(".aui-thread-viewport-footer").boundingBox();
      return !!text && !!footer && text.y + text.height <= footer.y;
    })
    .toBe(true);
  await expectComposerInViewport(page);
  await expect(page.getByText(/运行记录 ·/)).toHaveCount(0);
  await page.screenshot({ path: ".local/composer-history-layout.png", animations: "disabled" });
});
