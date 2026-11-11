import { expect, test, type Page } from "@playwright/test";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Run, RunEvent, UserQuestion } from "../../apps/chat/src/api";

const chatUrl = process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174";
const questionId = "11111111-1111-4111-8111-111111111111";
const questions: UserQuestion[] = [
  {
    id: "format",
    header: "报告格式",
    question: "需要哪种报告格式？",
    options: [
      { label: "文档", description: "适合详细阅读" },
      { label: "演示文稿", description: "适合会议展示" },
    ],
  },
  {
    id: "audience",
    header: "阅读对象",
    question: "报告主要面向谁？",
    options: [
      { label: "项目组", description: "展示执行细节" },
      { label: "管理层", description: "突出决策信息" },
    ],
  },
];

async function interactionHarness(page: Page, waiting = true) {
  const run: Run = {
    id: "interaction-run",
    session_id: "interaction-session",
    user_message_id: "interaction-user",
    input: "整理本月报告",
    output: "",
    status: waiting ? "waiting_input" : "running",
    error_code: null,
    seq: 0,
    created_at: "2026-11-12T00:00:00Z",
    finished_at: null,
  };
  const events: RunEvent[] = [];
  const clients = new Set<ServerResponse>();
  const submissions: {
    answers: Record<string, string>;
    cancelled?: boolean;
    key: string | undefined;
  }[] = [];
  const controls = { failures: 0, release: null as (() => void) | null, hold: false };
  const server = createServer((_request, response) => {
    clients.add(response);
    response.on("close", () => clients.delete(response));
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Access-Control-Allow-Origin": new URL(chatUrl).origin,
      "Access-Control-Allow-Credentials": "true",
    });
    response.write(": connected\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  function emit(kind: string, data: RunEvent["data"]) {
    const event: RunEvent = {
      run_id: run.id,
      seq: ++run.seq,
      kind,
      data,
      created_at: run.created_at,
    };
    events.push(event);
    for (const client of clients)
      client.write(`id: ${event.seq}\nevent: run_event\ndata: ${JSON.stringify(event)}\n\n`);
    return event;
  }
  function requireQuestion() {
    run.status = "waiting_input";
    emit("question.required", {
      question_id: questionId,
      run_id: run.id,
      tool_call_id: "ask-1",
      questions,
    });
    emit("run.waiting_input", { status: "waiting_input" });
  }
  function finish(status = "succeeded") {
    run.status = status;
    run.finished_at = "2026-11-12T00:01:00Z";
    emit("run.finished", { status });
  }
  emit("tool.started", {
    tool_call_id: "todos-1",
    name: "write_todos",
    display_name: "更新任务清单",
    meta: { effect: "state_update" },
  });
  emit("tool.completed", {
    tool_call_id: "todos-1",
    name: "write_todos",
    result: {
      todos: [
        { content: "确认报告要求", status: "in_progress" },
        { content: "整理材料", status: "pending" },
      ],
    },
  });
  emit("tool.started", {
    tool_call_id: "ask-1",
    name: "ask_user_question",
    display_name: "询问用户",
    args: { questions },
    meta: { effect: "user_input" },
  });
  if (waiting) requireQuestion();

  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/session")) {
      await route.fulfill({
        json: {
          authenticated: true,
          tenant_id: "tenant-1",
          user_id: "user-1",
          display_name: "测试用户",
        },
      });
    } else if (path.endsWith(`/questions/${questionId}/answer`)) {
      const body = route.request().postDataJSON() as {
        answers: Record<string, string>;
        cancelled?: boolean;
      };
      submissions.push({ ...body, key: route.request().headers()["idempotency-key"] });
      if (controls.failures > 0) {
        controls.failures -= 1;
        await route.fulfill({
          status: 503,
          json: { error: { code: "request_failed", message: "回答暂未提交，请重试。" } },
        });
        return;
      }
      if (controls.hold)
        await new Promise<void>((resolve) => {
          controls.release = resolve;
        });
      emit(body.cancelled ? "question.cancelled" : "question.completed", {
        question_id: questionId,
        run_id: run.id,
        ...(body.cancelled ? {} : { answers: body.answers }),
      });
      run.status = "running";
      emit("run.resumed", { status: "running" });
      emit("tool.started", {
        tool_call_id: "ask-1",
        name: "ask_user_question",
        args: { questions },
      });
      emit("tool.completed", {
        tool_call_id: "ask-1",
        name: "ask_user_question",
        result: { cancelled: Boolean(body.cancelled), answers: body.answers },
      });
      emit("tool.completed", {
        tool_call_id: "todos-2",
        name: "write_todos",
        result: {
          todos: [
            { content: "确认报告要求", status: "completed" },
            { content: "整理材料", status: "completed" },
          ],
        },
      });
      run.output = body.cancelled ? "已取消提问。" : "已收到报告要求。";
      emit("message.completed", { part_id: "answer", text: run.output });
      finish();
      await route.fulfill({
        json: {
          question_id: questionId,
          run_id: run.id,
          status: body.cancelled ? "cancelled" : "answered",
        },
      });
    } else if (path.endsWith(`/runs/${run.id}/cancel`)) {
      finish("cancelled");
      await route.fulfill({ status: 202, json: run });
    } else if (path.endsWith("/events")) {
      await route.fulfill({
        status: 307,
        headers: { Location: `http://127.0.0.1:${port}/events` },
      });
    } else if (path.endsWith("/transcript-events")) {
      await route.fulfill({ json: path.includes(run.session_id) ? events : [] });
    } else if (path.endsWith("/runs")) {
      await route.fulfill({ json: path.includes(run.session_id) ? [run] : [] });
    } else if (path.endsWith(`/${run.session_id}`)) {
      await route.fulfill({
        json: {
          id: run.session_id,
          title: "报告任务",
          agent_id: null,
          messages: [
            {
              id: run.user_message_id,
              role: "user",
              content: run.input,
              run_id: run.id,
              created_at: run.created_at,
            },
          ],
        },
      });
    } else if (path.endsWith("/other-session")) {
      await route.fulfill({
        json: {
          id: "other-session",
          title: "其他会话",
          agent_id: null,
          messages: [
            { id: "other-answer", role: "assistant", content: "其他会话的记录", run_id: null },
          ],
        },
      });
    } else if (path.endsWith("/sessions")) {
      await route.fulfill({
        json: [
          { id: run.session_id, title: "报告任务", agent_id: null },
          { id: "other-session", title: "其他会话", agent_id: null },
        ],
      });
    } else await route.fulfill({ json: [] });
  });
  return {
    run,
    events,
    emit,
    requireQuestion,
    finish,
    submissions,
    controls,
    connected: () => clients.size > 0,
    replay(event: RunEvent) {
      for (const client of clients)
        client.write(`id: ${event.seq}\nevent: run_event\ndata: ${JSON.stringify(event)}\n\n`);
    },
    async close() {
      controls.release?.();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test.describe("结构化提问与任务清单", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("多题单选与自定义回答真实提交、禁重复点击并恢复只读回执", async ({ page }, testInfo) => {
    const harness = await interactionHarness(page);
    harness.controls.hold = true;
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="elicitation-form"]');
      await expect(card).toBeVisible();
      await expect(card).toHaveCount(1);
      await expect(page.locator('[data-slot="tool-fallback-approval"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="todo-list"]')).toBeVisible();
      await expect(page.locator('[data-slot="todo-list"] li[data-status="active"]')).toContainText(
        "确认报告要求",
      );
      await page.screenshot({
        path: testInfo.outputPath("question-waiting.png"),
        animations: "disabled",
      });
      const submit = card.getByRole("button", { name: "提交回答", exact: true });
      await expect(submit).toBeDisabled();
      await card.getByRole("button", { name: "文档 适合详细阅读", exact: true }).click();
      await expect(submit).toBeDisabled();
      await card
        .getByRole("group", { name: "报告主要面向谁？" })
        .getByRole("button", { name: "自定义回答" })
        .click();
      await card.getByLabel("阅读对象的自定义回答").fill("   ");
      await expect(submit).toBeDisabled();
      await card.getByLabel("阅读对象的自定义回答").fill("  外部合作方  ");
      await submit.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
      await expect.poll(() => harness.submissions.length).toBe(1);
      await expect(card.getByRole("button", { name: "正在提交…" })).toBeDisabled();
      await expect(card.getByRole("button", { name: "取消提问" })).toBeDisabled();
      expect(harness.submissions[0]).toEqual({
        answers: { format: "文档", audience: "外部合作方" },
        key: expect.stringMatching(/^[\da-f-]{36}$/),
      });
      harness.controls.release!();
      await expect(card).toHaveAttribute("data-state", "accepted");
      await expect(card).toContainText("外部合作方");
      await expect(card.getByRole("button")).toHaveCount(0);
      await expect(page.locator('[data-slot="todo-list"]')).toHaveCount(1);
      await expect(page.locator('[data-slot="todo-list"] li[data-status="done"]')).toHaveCount(2);
      await expect(page.getByText("已收到报告要求。", { exact: true })).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath("question-answered.png"),
        animations: "disabled",
      });
      await page.getByRole("button", { name: /已完成.*次工具调用/ }).click();
      await expect(card).toHaveCount(1);
      await expect(page.locator('[data-slot="tool-fallback-approval"]')).toHaveCount(0);
      await page.reload();
      await expect(card).toHaveAttribute("data-state", "accepted");
      await expect(card).toContainText("文档");
      await expect(card).toContainText("外部合作方");
      await expect(card.getByRole("button")).toHaveCount(0);
      expect(harness.submissions).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });

  test("提交失败保留选择，显式重试复用相同幂等键", async ({ page }) => {
    const harness = await interactionHarness(page);
    harness.controls.failures = 1;
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="elicitation-form"]');
      await card.getByRole("button", { name: "文档 适合详细阅读", exact: true }).click();
      await card.getByRole("button", { name: "管理层 突出决策信息", exact: true }).click();
      await card.getByRole("button", { name: "提交回答", exact: true }).click();
      await expect(card.getByRole("alert")).toHaveText("回答暂未提交，请重试。");
      await expect(
        card.getByRole("button", { name: "文档 适合详细阅读", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await card.getByRole("button", { name: "重试提交", exact: true }).click();
      await expect(card).toHaveAttribute("data-state", "accepted");
      expect(harness.submissions).toHaveLength(2);
      expect(harness.submissions[1]).toEqual(harness.submissions[0]);
      expect(harness.submissions[1]!.key).toMatch(/^[\da-f-]{36}$/);
    } finally {
      await harness.close();
    }
  });

  test("取消通过专用接口发送空回答并恢复取消回执", async ({ page }) => {
    const harness = await interactionHarness(page);
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="elicitation-form"]');
      await card.getByRole("button", { name: "取消提问", exact: true }).click();
      await expect(card).toHaveAttribute("data-state", "declined");
      expect(harness.submissions).toEqual([
        { answers: {}, cancelled: true, key: expect.any(String) },
      ]);
      await page.reload();
      await expect(card).toContainText("提问已取消");
      await expect(card.getByRole("button")).toHaveCount(0);
    } finally {
      await harness.close();
    }
  });

  test("SSE 到达前不重复展示问卡，重复事件保持一个可操作卡片", async ({ page }) => {
    const harness = await interactionHarness(page, false);
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      await expect.poll(harness.connected).toBe(true);
      const card = page.locator('[data-slot="elicitation-form"]');
      await expect(card).toHaveCount(0);
      harness.requireQuestion();
      await expect(card).toBeVisible();
      harness.replay(harness.events.find((event) => event.kind === "question.required")!);
      await expect(card).toHaveCount(1);
      await expect(page.locator('[data-slot="run-activity"]')).toContainText("等待你的处理");
      await expect(
        card.getByRole("button", { name: "文档 适合详细阅读", exact: true }),
      ).toBeEnabled();
      expect(harness.submissions).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });

  test("停止运行使未答问题失效，刷新保留失效回执", async ({ page }) => {
    const harness = await interactionHarness(page);
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="elicitation-form"]');
      await expect(card).toBeVisible();
      await page.getByRole("button", { name: "停止生成", exact: true }).click();
      await expect(card).toHaveAttribute("data-state", "inactive");
      await expect(card.getByRole("button")).toHaveCount(0);
      await page.reload();
      await expect(card).toContainText("提问已失效");
      expect(harness.submissions).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });

  test("会话切换移除旧问题且不自动回答，返回原会话可继续回答", async ({ page }) => {
    const harness = await interactionHarness(page);
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="elicitation-form"]');
      await expect(card).toBeVisible();
      await page
        .locator('[data-slot="aui_thread-list-item-trigger"]')
        .filter({ hasText: "其他会话" })
        .click();
      await expect(page.getByText("其他会话的记录", { exact: true })).toBeVisible();
      await expect(card).toHaveCount(0);
      expect(harness.submissions).toHaveLength(0);
      await page
        .locator('[data-slot="aui_thread-list-item-trigger"]')
        .filter({ hasText: "报告任务" })
        .click();
      await expect(card).toHaveAttribute("data-state", "request");
      expect(harness.submissions).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });

  test("等待期间只补取状态和回放，不因经过时间自动回答", async ({ page }) => {
    const harness = await interactionHarness(page);
    try {
      await page.clock.install();
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="elicitation-form"]');
      await expect(card).toHaveAttribute("data-state", "request");
      await page.clock.fastForward("20:00");
      await expect(card).toHaveAttribute("data-state", "request");
      expect(harness.submissions).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });
});
