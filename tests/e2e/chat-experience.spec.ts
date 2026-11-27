import { expect, test } from "@playwright/test";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

test("长回答保留阅读位置，重连去重，停止与刷新保留最后正文", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  const run = {
    id: "experience-run",
    session_id: "experience-session",
    user_message_id: "user",
    input: "详细说明生产流程",
    output: "",
    status: "running",
    error_code: null,
    seq: 0,
    created_at: new Date().toISOString(),
    finished_at: null as string | null,
  };
  type StreamEvent = {
    run_id: string;
    seq: number;
    kind: string;
    data: object;
    created_at: string;
  };
  const events: StreamEvent[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let client: ServerResponse | undefined;
  let connections = 0;
  let cancelRequests = 0;
  const server = createServer((_request, response) => {
    client = response;
    connections++;
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Access-Control-Allow-Origin": "http://127.0.0.1:5174",
      "Access-Control-Allow-Credentials": "true",
    });
    response.write("retry: 200\n\n");
    // Deliberately replay all events to exercise overlap with HTTP snapshots.
    for (const event of events) write(event);
  });
  function write(event: StreamEvent) {
    client!.write(`id: ${event.seq}\nevent: run_event\ndata: ${JSON.stringify(event)}\n\n`);
  }
  function emit(kind: string, data: { text?: string; part_id?: string; status?: string }) {
    const item = {
      run_id: run.id,
      seq: ++run.seq,
      kind,
      data,
      created_at: new Date().toISOString(),
    };
    if (kind === "message.delta") run.output += data.text ?? "";
    events.push(item);
    write(item);
  }
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/session")
      await route.fulfill({
        json: { authenticated: true, user_id: "tester", tenant_id: "tenant" },
      });
    else if (path === "/api/v1/sessions")
      await route.fulfill({
        json: [
          { id: run.session_id, title: "流式体验", agent_id: "agent" },
          { id: "empty-experience", title: "空白体验", agent_id: "agent" },
        ],
      });
    else if (path === "/api/v1/agents")
      await route.fulfill({ json: [{ id: "agent", name: "助手", published_version: 1 }] });
    else if (path.endsWith("/cancel")) {
      cancelRequests++;
      emit("message.delta", { part_id: "answer", text: "\n\n停止前的最后一段。" });
      run.status = "cancelled";
      run.finished_at = new Date().toISOString();
      emit("run.finished", { status: "cancelled" });
      await route.fulfill({ json: run });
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
          agent_id: "agent",
          messages: [{ id: "user", role: "user", content: run.input, run_id: run.id }],
        },
      });
    else if (path === "/api/v1/sessions/empty-experience")
      await route.fulfill({ json: { id: "empty-experience", agent_id: "agent", messages: [] } });
    else await route.fulfill({ json: [] });
  });
  try {
    await page.goto(`http://127.0.0.1:5174/?session=${run.session_id}`);
    await expect.poll(() => connections).toBeGreaterThan(0);
    for (let index = 1; index <= 160; index++)
      emit("message.delta", {
        part_id: "answer",
        text: `第 ${index} 项流程，核对计划、物料、设备和完成数量。\n\n`,
      });
    const answer = page.locator('[data-slot="aui_assistant-message-content"]');
    const last = answer.getByText("第 160 项流程", { exact: false });
    const viewport = page.locator('[data-slot="aui_thread-viewport"]');
    const composer = page.getByRole("textbox", { name: "发送给工作助手" });
    await expect(last).toHaveCount(1);
    await expect(composer).toBeInViewport({ ratio: 1 });
    await viewport.evaluate((element) =>
      element.scrollTo({ top: element.scrollHeight, behavior: "instant" }),
    );
    await expect(last).toBeInViewport();
    await viewport.hover({ position: { x: 100, y: 150 } });
    await page.mouse.wheel(0, -1000);
    const jump = page.getByRole("button", { name: "滚动到最新消息" });
    await expect(jump).toBeVisible();
    await expect
      .poll(() =>
        viewport.evaluate(
          (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeGreaterThan(300);
    // Let wheel scrolling settle before taking the reading position.
    await page.waitForTimeout(200);
    const position = await viewport.evaluate((element) => element.scrollTop);
    for (let index = 161; index <= 320; index++)
      emit("message.delta", {
        part_id: "answer",
        text: `第 ${index} 项流程，核对计划、物料、设备和完成数量。\n\n`,
      });
    await expect(answer.getByText("第 320 项流程", { exact: false })).toHaveCount(1);
    await expect
      .poll(async () =>
        Math.abs((await viewport.evaluate((element) => element.scrollTop)) - position),
      )
      .toBeLessThan(5);
    await jump.click();
    await expect(answer.getByText("第 320 项流程", { exact: false })).toBeInViewport();
    const beforeReconnect = connections;
    emit("message.delta", { part_id: "answer", text: "断线前的尾字。" });
    client!.end();
    await expect.poll(() => connections).toBeGreaterThan(beforeReconnect);
    await expect(answer.getByText("断线前的尾字。", { exact: true })).toHaveCount(1);
    emit("message.delta", { part_id: "answer", text: "\n\n重连后的正文。" });
    await expect(answer.getByText("重连后的正文。", { exact: true })).toHaveCount(1);
    await page.getByRole("button", { name: "停止生成", exact: true }).click();
    await expect(page.getByRole("button", { name: "停止生成", exact: true })).toHaveCount(0);
    await expect(answer.getByText("停止前的最后一段。", { exact: true })).toHaveCount(1);
    expect(cancelRequests).toBe(1);
    await page.reload();
    await expect(answer.getByText("停止前的最后一段。", { exact: true })).toBeVisible();
    await expect(answer.getByText("第 1 项流程", { exact: false })).toHaveCount(1);
    await expect(answer.getByText("第 320 项流程", { exact: false })).toHaveCount(1);
    await expect(composer).toBeInViewport({ ratio: 1 });
    await page.screenshot({
      path: testInfo.outputPath("streaming-experience.png"),
      animations: "disabled",
    });
    await page.getByRole("button", { name: "空白体验", exact: true }).click();
    await expect(page).toHaveURL(/session=empty-experience/);
    await expect(page.locator('[data-slot="aui_assistant-message-content"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("终态先被轮询读到时仍补齐工具和答案，停止订阅", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const run = {
    id: "poll-finished",
    session_id: "poll-session",
    input: "计算",
    output: "",
    status: "running",
    seq: 0,
    error_code: null,
    created_at: new Date().toISOString(),
    finished_at: null as string | null,
  };
  let completed = false;
  let transcriptReads = 0;
  const events = [
    {
      run_id: run.id,
      seq: 1,
      kind: "tool.completed",
      data: { name: "calculator", tool_call_id: "calc", display_name: "计算器", summary: "42" },
      created_at: run.created_at,
    },
    {
      run_id: run.id,
      seq: 2,
      kind: "message.completed",
      data: { part_id: "answer", text: "结果为 42。" },
      created_at: run.created_at,
    },
    {
      run_id: run.id,
      seq: 3,
      kind: "run.finished",
      data: { status: "succeeded" },
      created_at: run.created_at,
    },
  ];
  const clients = new Set<ServerResponse>();
  const server = createServer((_request, response) => {
    clients.add(response);
    response.on("close", () => clients.delete(response));
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Access-Control-Allow-Origin": "http://127.0.0.1:5174",
      "Access-Control-Allow-Credentials": "true",
    });
    response.write(": connected\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/session")
      await route.fulfill({
        json: { authenticated: true, user_id: "tester", tenant_id: "tenant" },
      });
    else if (path.endsWith("/events"))
      await route.fulfill({
        status: 307,
        headers: { Location: `http://127.0.0.1:${port}/events` },
      });
    else if (path.endsWith("/transcript-events")) {
      transcriptReads++;
      await route.fulfill({ json: completed ? events : [] });
    } else if (path.endsWith("/runs")) await route.fulfill({ json: [run] });
    else if (path.endsWith("/poll-session"))
      await route.fulfill({ json: { id: run.session_id, agent_id: "agent", messages: [] } });
    else await route.fulfill({ json: [] });
  });
  try {
    await page.goto(`http://127.0.0.1:5174/?session=${run.session_id}`);
    await expect.poll(() => clients.size).toBeGreaterThan(0);
    completed = true;
    Object.assign(run, {
      status: "succeeded",
      output: "结果为 42。",
      seq: 3,
      finished_at: new Date().toISOString(),
    });
    await expect(page.getByText("结果为 42。", { exact: true })).toBeVisible({ timeout: 8000 });
    await expect(page.getByRole("button", { name: /已完成.*1 次工具调用/ })).toBeVisible();
    await expect.poll(() => clients.size).toBe(0);
    expect(transcriptReads).toBeGreaterThan(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
