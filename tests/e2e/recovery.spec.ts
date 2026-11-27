import { expect, test } from "@playwright/test";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

test("流式说明、工具、继续分析和答案按顺序展示并恢复", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const run = {
    id: "stream-activity-run",
    session_id: "stream-activity-session",
    input: "计算剩余数量",
    output: "",
    status: "running",
    error_code: null,
    seq: 0,
    created_at: "2026-11-07T00:00:00Z",
    finished_at: null as string | null,
  };
  const events: { run_id: string; seq: number; kind: string; data: object }[] = [];
  let transcriptFetchCount = 0;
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
    if (url.endsWith("/auth/session"))
      await route.fulfill({ json: { authenticated: true, display_name: "操作员" } });
    else if (url.endsWith("/events"))
      await route.fulfill({
        status: 307,
        headers: { Location: `http://127.0.0.1:${port}/events` },
      });
    else if (url.endsWith("/transcript-events")) {
      transcriptFetchCount += 1;
      await route.fulfill({ json: events });
    } else if (url.endsWith("/runs")) await route.fulfill({ json: [run] });
    else if (url.endsWith(`/${run.session_id}`))
      await route.fulfill({
        json: {
          id: run.session_id,
          title: "流式执行过程",
          messages: [{ id: "user", role: "user", content: run.input, run_id: run.id }],
        },
      });
    else await route.fulfill({ json: [] });
  });
  try {
    await page.goto(`http://127.0.0.1:5174/?session=${run.session_id}`);
    const execution = page.locator('[data-slot="run-activity"]');
    await expect(execution).toContainText("执行中");
    await expect.poll(() => !!client).toBe(true);
    emit("message.segment.completed", {
      part_id: "thought-1",
      text: "先核对数量。",
      purpose: "commentary",
      source: "reasoning_summary",
      stage: "before_tool",
    });
    await expect(execution.locator('[data-slot="run-activity-live-preview"]')).toContainText(
      "先核对数量。",
    );
    await execution.getByRole("button", { name: "执行中", exact: true }).click();
    await expect(execution.locator('[data-slot="run-activity-live-preview"]')).toBeHidden();
    emit("message.delta", { part_id: "model-1", text: "我来计算剩余数量。" });
    await expect(page.getByText("我来计算剩余数量。", { exact: true })).toBeVisible();
    emit("message.segment.completed", {
      part_id: "model-1",
      text: "我来计算剩余数量。",
      purpose: "commentary",
      source: "model_commentary",
      stage: "before_tool",
    });
    emit("tool.started", {
      tool_call_id: "calc-1",
      category: "tool",
      name: "calculator",
      display_name: "计算器",
      args: { expression: "500 - 320" },
    });
    emit("tool.completed", {
      tool_call_id: "calc-1",
      category: "tool",
      name: "calculator",
      display_name: "计算器",
      summary: "180",
    });
    emit("message.segment.completed", {
      part_id: "thought-2",
      text: "根据计算结果回答。",
      purpose: "commentary",
      source: "reasoning_summary",
      stage: "before_tool",
    });
    emit("message.delta", { part_id: "model-2", text: "还剩 " });
    await expect(page.getByText("还剩", { exact: true })).toBeVisible();
    emit("message.delta", { part_id: "model-2", text: "180 件。" });
    await expect(page.getByText("还剩 180 件。", { exact: true })).toBeVisible();
    emit("message.completed", { part_id: "model-2", text: "还剩 180 件。" });
    run.status = "succeeded";
    run.output = "还剩 180 件。";
    run.finished_at = "2026-11-07T00:00:04Z";
    emit("run.finished", { status: "succeeded" });
    await expect(execution.getByRole("button", { name: /已完成.*1 次工具调用/ })).toBeVisible();
    const settledFetchCount = transcriptFetchCount;
    await page.waitForTimeout(400);
    expect(transcriptFetchCount).toBe(settledFetchCount);
    const steps = execution.locator("ol > li");
    await expect(steps).toHaveCount(4);
    await expect(steps.nth(0)).toContainText("先核对数量。");
    await expect(steps.nth(1)).toContainText("我来计算剩余数量。");
    await expect(steps.nth(2)).toContainText("计算器");
    await expect(steps.nth(3)).toContainText("根据计算结果回答。");
    const disclosure = execution.getByRole("button", { name: /已完成.*1 次工具调用/ });
    await disclosure.click();
    await expect(page.getByText("我来计算剩余数量。", { exact: true })).toBeHidden();
    await expect(page.getByText("还剩 180 件。", { exact: true })).toBeVisible();
    await expect(disclosure).toBeFocused();
    await disclosure.press("Enter");
    await expect(page.getByText("先核对数量。", { exact: true })).toBeVisible();
    await expect(steps.nth(3)).toBeVisible();
    await page.screenshot({
      path: ".local/run-activity-expanded.png",
      fullPage: true,
      animations: "disabled",
    });
    await page.reload();
    await expect(page.getByText("还剩 180 件。", { exact: true })).toBeVisible();
    await expect(page.getByText("我来计算剩余数量。", { exact: true })).toBeHidden();
    await page.getByRole("button", { name: /已完成.*1 次工具调用/ }).click();
    await expect(page.locator('[data-slot="run-activity"] ol > li')).toHaveCount(4);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("一次运行合并工具前后的连续过程", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const run = {
    id: "activity-run",
    session_id: "activity-session",
    input: "查询并解释库存",
    output: "库存为 320 件。",
    status: "succeeded",
    error_code: null,
    seq: 6,
    created_at: "2026-11-06T00:00:00Z",
    finished_at: "2026-11-06T00:00:03Z",
  };
  const events = [
    {
      run_id: run.id,
      seq: 1,
      kind: "message.segment.completed",
      data: {
        part_id: "thought-1",
        text: "先查询库存，再解释结果。",
        purpose: "commentary",
        source: "reasoning_summary",
        stage: "before_tool",
      },
    },
    {
      run_id: run.id,
      seq: 2,
      kind: "tool.started",
      data: {
        tool_call_id: "inventory-1",
        category: "tool",
        name: "present",
        display_name: "界面与图表展示",
        args: { _type: "Card", title: "精密轴承库存概览" },
      },
    },
    {
      run_id: run.id,
      seq: 3,
      kind: "tool.completed",
      data: {
        tool_call_id: "inventory-1",
        category: "tool",
        name: "present",
        display_name: "界面与图表展示",
        summary: '{"ui_component":"assistant-ui:generative-ui"}',
        result: {
          ui_component: "assistant-ui:generative-ui",
          node: {
            _type: "Card",
            title: "精密轴承库存概览",
            children: [
              {
                _type: "Fact",
                label: "当前库存",
                value: "320 / 500 件（剩余 180 件）",
              },
            ],
          },
        },
        ui_components: [{ id: "assistant-ui:generative-ui", version: 4 }],
      },
    },
    {
      run_id: run.id,
      seq: 4,
      kind: "message.segment.completed",
      data: {
        part_id: "thought-2",
        text: "根据查询结果计算剩余数量。",
        purpose: "commentary",
        source: "reasoning_summary",
        stage: "before_tool",
      },
    },
    {
      run_id: run.id,
      seq: 5,
      kind: "message.completed",
      data: { part_id: "answer", text: "库存为 320 件。" },
    },
  ].map((event) => ({ ...event, created_at: run.created_at }));
  await page.route("**/api/v1/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/auth/session"))
      await route.fulfill({ json: { authenticated: true, display_name: "操作员" } });
    else if (url.endsWith("/transcript-events")) await route.fulfill({ json: events });
    else if (url.endsWith("/runs")) await route.fulfill({ json: [run] });
    else if (url.endsWith("/activity-session"))
      await route.fulfill({
        json: {
          id: run.session_id,
          title: "执行过程测试",
          messages: [{ id: "user", role: "user", content: run.input, run_id: run.id }],
        },
      });
    else await route.fulfill({ json: [] });
  });

  await page.goto("http://127.0.0.1:5174/?session=activity-session");
  await expect(page.getByText("库存为 320 件。", { exact: true })).toBeVisible();
  const activity = page.getByRole("button", { name: /已完成.*1 次工具调用/ });
  await expect(activity).toBeVisible();
  await expect(page.getByRole("button", { name: /推理过程/ })).toHaveCount(0);
  const card = page.locator('[data-slot="present-generative-ui"]');
  await expect(card).toHaveCount(1);
  await expect(card).toBeVisible();
  await expect(card).toContainText("精密轴承库存概览");
  await expect(card).toContainText("320 / 500 件（剩余 180 件）");
  await expect(card.locator('[data-slot="tool-fallback-root"]')).toHaveCount(0);
  await activity.click();
  const execution = page.locator('[data-slot="run-activity"]');
  await expect(execution.locator('[data-activity-kind="commentary"]')).toHaveCount(2);
  await expect(execution.locator('[data-activity-kind="tool"]')).toHaveCount(1);
  await expect(execution).toContainText("先查询库存，再解释结果。");
  await expect(execution).toContainText("根据查询结果计算剩余数量。");
  await execution.getByRole("button", { name: /完成：界面与图表展示/ }).click();
  await expect(
    execution.locator('[data-activity-kind="tool"] [data-slot="present-generative-ui"]'),
  ).toHaveCount(0);
  await expect(card).toHaveCount(1);
  await expect(execution.locator('[data-slot="tool-fallback-args"]')).toHaveCount(0);
  await expect(execution.locator('[data-slot="tool-fallback-result"]')).toHaveCount(0);
  const details = execution.getByRole("button", { name: "技术详情", exact: true });
  await details.click();
  await expect(execution.locator('[data-slot="tool-fallback-args"]')).toContainText(
    "精密轴承库存概览",
  );
  await expect(execution.locator('[data-slot="tool-fallback-result"]')).toContainText("320");
  await activity.click();
  await expect(card).toBeVisible();
  await expect(execution.locator('[data-slot="tool-fallback-result"]')).toBeHidden();
  await page.screenshot({
    path: testInfo.outputPath("present-card-outside-process.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.reload();
  await expect(card).toHaveCount(1);
  await expect(card).toBeVisible();
  await expect(page.getByText("库存为 320 件。", { exact: true })).toBeVisible();
  await expect(execution.locator('[data-slot="tool-fallback-trigger"]')).toBeHidden();
});

test("推理、工具失败和重复事件安全恢复", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const run = {
    id: "tool-error-run",
    session_id: "tool-error-session",
    input: "除零",
    output: "",
    status: "running",
    error_code: null,
    seq: 0,
    created_at: "2026-11-06T00:00:00Z",
    finished_at: null,
  };
  const events = [
    {
      seq: 1,
      kind: "message.segment.completed",
      data: {
        part_id: "thought-1",
        text: "先检查表达式，再调用计算器。",
        purpose: "commentary",
        source: "reasoning_summary",
        stage: "before_tool",
      },
    },
    {
      seq: 2,
      kind: "tool.started",
      data: {
        tool_call_id: "calc-1",
        category: "tool",
        name: "calculator",
        display_name: "计算器",
        args: { expression: "1 / 0" },
      },
    },
    {
      seq: 3,
      kind: "tool.failed",
      data: {
        tool_call_id: "calc-1",
        category: "tool",
        name: "calculator",
        display_name: "计算器",
        summary: "除零或数值无效",
      },
    },
    {
      seq: 4,
      kind: "message.segment.completed",
      data: {
        part_id: "thought-2",
        text: "工具返回失败，继续给出可恢复的说明。",
        purpose: "commentary",
        source: "reasoning_summary",
        stage: "before_tool",
      },
    },
    {
      seq: 3,
      kind: "tool.failed",
      data: {
        tool_call_id: "calc-1",
        category: "tool",
        name: "calculator",
        display_name: "计算器",
        summary: "除零或数值无效",
      },
    },
    { seq: 5, kind: "run.finished", data: { status: "failed", error_code: "runtime_error" } },
  ].map((event) => ({ ...event, run_id: run.id, created_at: run.created_at }));
  let done = false;
  await page.route("**/api/v1/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/auth/session")) {
      await route.fulfill({ json: { authenticated: true, display_name: "操作员" } });
    } else if (url.endsWith("/events")) {
      done = true;
      await route.fulfill({
        contentType: "text/event-stream",
        body: events
          .map(
            (item) =>
              `id: ${item.seq}\nevent: run_event\ndata: ${JSON.stringify({ ...item, run_id: run.id })}\n\n`,
          )
          .join(""),
      });
    } else if (url.endsWith("/runs"))
      await route.fulfill({
        json: [
          { ...run, ...(done ? { status: "failed", seq: 5, error_code: "runtime_error" } : {}) },
        ],
      });
    else if (url.endsWith("/transcript-events")) await route.fulfill({ json: done ? events : [] });
    else if (url.endsWith("/tool-error-session"))
      await route.fulfill({
        json: {
          id: run.session_id,
          messages: [
            { id: "user", role: "user", content: "除零", status: "complete", run_id: run.id },
          ],
        },
      });
    else await route.fulfill({ json: [] });
  });
  await page.goto("http://127.0.0.1:5174/?session=tool-error-session");
  await expect(page.getByRole("button", { name: "重试本次问题" })).toBeVisible();
  await expect(page.locator('[data-slot="tool-fallback-root"]')).toBeHidden();
  const activity = page.getByRole("button", { name: /执行失败/ }).first();
  await activity.click();
  const commentary = page.locator('[data-slot="run-activity"] [data-activity-kind="commentary"]');
  await expect(commentary).toHaveCount(2);
  await expect(commentary.first()).toContainText("先检查表达式，再调用计算器。");
  await expect(commentary.last()).toContainText("工具返回失败，继续给出可恢复的说明。");
  await expect(
    page.locator('[data-slot="run-activity"] [data-slot="tool-fallback-root"]'),
  ).toHaveCount(1);
  await expect(page.locator('[data-slot="tool-fallback-root"]')).toBeVisible();
  await expect(page.locator('[data-slot="tool-fallback-root"]')).toContainText("失败");
  await page.locator('[data-slot="tool-fallback-trigger"]').click();
  await page.getByRole("button", { name: "技术详情", exact: true }).click();
  await expect(page.locator('[data-slot="tool-fallback-result"] pre')).toHaveText("除零或数值无效");
  await expect(page.getByRole("button", { name: "重试本次问题" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: /执行失败/ }).first()).toBeVisible();
});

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
    if (url.pathname.endsWith("/auth/session")) {
      await route.fulfill({ json: { authenticated: true, display_name: "操作员" } });
    } else if (route.request().method() === "POST") {
      const payload = route.request().postDataJSON() as { retry_of: string };
      expect(payload.retry_of).toBe("failed-run");
      created++;
      await route.fulfill({ status: 202, json: { ...run, id: "retry-run", status: "cancelled" } });
    } else if (url.pathname.endsWith("/events")) {
      const id = created ? "retry-run" : "failed-run";
      await route.fulfill({
        contentType: "text/event-stream",
        body: `id: 1\nevent: run_event\ndata: ${JSON.stringify({ run_id: id, seq: 1, kind: "run.finished", data: { status: created ? "cancelled" : "failed" }, created_at: run.created_at })}\n\n`,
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
  await expect(page.getByText("已停止", { exact: true })).toBeVisible();
  await expect(page.getByText(/运行记录 ·/)).toHaveCount(0);
  expect(created).toBe(1);
});

test("代码块和不受信任 HTML 安全展示", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  await page.route("**/api/v1/**", async (route) => {
    if (route.request().url().endsWith("/auth/session"))
      await route.fulfill({ json: { authenticated: true, display_name: "操作员" } });
    else if (route.request().url().endsWith("/render-session"))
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
  await expect(page.locator('[data-slot="aui_assistant-message-content"] pre')).toContainText(
    "print('hello')",
  );
  await expect(page.locator('[data-slot="aui_assistant-message-content"] table')).toContainText(
    "64%",
  );
  expect(await page.evaluate(() => Object.hasOwn(window, "injected"))).toBe(false);
  await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
});

test("工具结果与积分展示支持刷新恢复", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const run = {
    id: "tool-run",
    session_id: "tool-session",
    input: "更新工单备注",
    output: "工单备注已写入完成。",
    status: "succeeded",
    error_code: null,
    seq: 2,
    created_at: "2026-11-13T10:00:00Z",
    finished_at: "2026-11-13T10:00:02Z",
  };
  const events = [
    {
      run_id: run.id,
      seq: 1,
      kind: "tool.completed",
      data: {
        tool_call_id: "tool-call",
        category: "tool",
        name: "mes_update_work_order_note",
        display_name: "更新工单备注",
        args: { note: "质检通过" },
        summary: "已更新",
        duration_ms: 42,
      },
    },
    {
      run_id: run.id,
      seq: 2,
      kind: "message.completed",
      data: { part_id: "answer", text: run.output },
    },
  ].map((event) => ({ ...event, created_at: run.created_at }));
  await page.route("**/api/v1/**", async (route) => {
    const url = route.request().url();
    let json: unknown = [];
    if (url.endsWith("/auth/session")) json = { authenticated: true, display_name: "操作员" };
    else if (url.endsWith("/transcript-events")) json = events;
    else if (url.endsWith("/runs")) json = [run];
    else if (url.endsWith("/tool-session"))
      json = { id: run.session_id, agent_id: "agent", messages: [] };
    await route.fulfill({ json });
  });
  await page.goto(`http://127.0.0.1:5174/?session=${run.session_id}`);
  await expect(page.getByText(run.output, { exact: true })).toBeVisible();
  await expect(page.locator('[data-slot="tool-fallback-approval"]')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(run.output, { exact: true })).toBeVisible();
});

test("present 工具展示官方 Generative UI 图表并在 RunActivity 保留轻量活动节点与刷新恢复", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const run = {
    id: "present-chart-run",
    session_id: "present-chart-session",
    input: "帮我随机画一个折线图",
    output: "以上是模拟折线图示例。",
    status: "succeeded",
    error_code: null,
    seq: 4,
    created_at: "2026-11-08T11:00:00Z",
    finished_at: "2026-11-08T11:00:02Z",
  };
  const presentResult = {
    ui_component: "assistant-ui:generative-ui",
    node: {
      _type: "Card",
      title: "模拟产量趋势（示例数据）",
      children: [
        {
          _type: "Chart",
          variant: "line",
          showAxis: true,
          showLegend: true,
          series: [
            {
              label: "模拟产量",
              color: "emphasis",
              data: [
                { label: "08:00", value: 12 },
                { label: "10:00", value: 25 },
                { label: "12:00", value: 19 },
                { label: "14:00", value: 34 },
              ],
            },
          ],
        },
      ],
    },
  };
  const events = [
    {
      run_id: run.id,
      seq: 1,
      kind: "message.segment.completed",
      data: {
        part_id: "thought-present-1",
        text: "调用界面与图表展示工具生成折线图。",
        purpose: "commentary",
        source: "reasoning_summary",
        stage: "before_tool",
      },
    },
    {
      run_id: run.id,
      seq: 2,
      kind: "tool.started",
      data: {
        tool_call_id: "present-call-1",
        category: "tool",
        name: "present",
        display_name: "界面与图表展示",
        args: { _type: "Card", title: "模拟产量趋势（示例数据）" },
      },
    },
    {
      run_id: run.id,
      seq: 3,
      kind: "tool.completed",
      data: {
        tool_call_id: "present-call-1",
        category: "tool",
        name: "present",
        display_name: "界面与图表展示",
        duration_ms: 18,
        ui_components: [{ id: "assistant-ui:generative-ui", version: 3 }],
        summary: '{"ui_component":"assistant-ui:generative-ui"}',
        result: presentResult,
      },
    },
    {
      run_id: run.id,
      seq: 4,
      kind: "message.completed",
      data: { part_id: "answer", text: "以上是模拟折线图示例。" },
    },
  ].map((event) => ({ ...event, created_at: run.created_at }));
  await page.route("**/api/v1/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/auth/session"))
      await route.fulfill({ json: { authenticated: true, display_name: "操作员" } });
    else if (url.endsWith("/transcript-events")) await route.fulfill({ json: events });
    else if (url.endsWith("/runs")) await route.fulfill({ json: [run] });
    else if (url.endsWith(`/${run.session_id}`))
      await route.fulfill({
        json: {
          id: run.session_id,
          title: "折线图展示测试",
          messages: [{ id: "user-p1", role: "user", content: run.input, run_id: run.id }],
        },
      });
    else await route.fulfill({ json: [] });
  });

  await page.goto(`http://127.0.0.1:5174/?session=${run.session_id}`);
  const chartContainer = page.locator('[data-slot="present-generative-ui"]');
  await expect(chartContainer).toBeVisible({ timeout: 15000 });
  await expect(chartContainer.locator('[data-aui="card-title"]')).toHaveText(
    "模拟产量趋势（示例数据）",
  );
  await expect(
    chartContainer.locator('svg[data-aui="chart"][data-aui-variant="line"]'),
  ).toBeVisible();
  await expect(chartContainer.locator('[data-aui="chart-legend"]')).toContainText("模拟产量");
  await expect(page.getByText("以上是模拟折线图示例。", { exact: true })).toBeVisible();

  const activityTrigger = page.getByRole("button", { name: /已完成.*1 次工具调用/ });
  await activityTrigger.click();
  await expect(
    page.locator('[data-slot="run-activity"] [data-slot="tool-fallback-trigger"]'),
  ).toContainText("界面与图表展示");
  await expect(
    page.locator('[data-slot="run-activity"] [data-slot="tool-fallback-summary"]'),
  ).toContainText("Card · 模拟产量趋势（示例数据）");
  await expect(page.locator('svg[data-aui="chart"]')).toHaveCount(1);

  await page.reload();
  await expect(
    page.locator('[data-slot="present-generative-ui"] svg[data-aui="chart"]'),
  ).toHaveCount(1, { timeout: 15000 });
  await expect(page.getByText("以上是模拟折线图示例。", { exact: true })).toBeVisible();
});
