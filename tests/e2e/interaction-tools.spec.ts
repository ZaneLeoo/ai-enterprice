import { parseRunEvent } from "@eap/contracts";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Run, RunEvent, UserQuestion } from "../../apps/chat/src/api";

const chatUrl = process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174";
const questionId = "11111111-1111-4111-8111-111111111111";
const defaultQuestions: UserQuestion[] = [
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
  {
    id: "length",
    header: "报告篇幅",
    question: "报告需要多长？",
    options: [
      { label: "简洁版", description: "两三页概述" },
      { label: "标准版", description: "五页左右" },
    ],
  },
];

async function interactionHarness(page: Page, waiting = true, questions = defaultQuestions) {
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
  const controls = {
    failures: 0,
    release: null as (() => void) | null,
    hold: false,
    receiptOnly: false,
  };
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
  function emit(kind: RunEvent["kind"], data: Record<string, unknown>) {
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
  function finish(status: Run["status"] = "succeeded") {
    run.status = status;
    run.finished_at = "2026-11-12T00:01:00Z";
    emit("run.finished", { status });
  }
  emit("tool.started", {
    tool_call_id: "todos-1",
    name: "write_todos",
    args: {},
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
      if (controls.receiptOnly) {
        await route.fulfill({
          json: { question_id: questionId, run_id: run.id, status: "answered" },
        });
        return;
      }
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
    sendFrame(json: string) {
      for (const client of clients) client.write(`event: run_event\ndata: ${json}\n\n`);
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

  test("破损 SSE 事件给出格式错误并保留已显示内容", async ({ page }) => {
    const harness = await interactionHarness(page);
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      await expect(page.locator('[data-slot="todo-list"]')).toBeVisible();
      await expect.poll(harness.connected).toBe(true);
      harness.sendFrame(
        JSON.stringify({
          run_id: harness.run.id,
          seq: harness.run.seq + 1,
          kind: "tool.completed",
          data: { name: "calculator" },
          created_at: harness.run.created_at,
        }),
      );
      await expect(
        page.getByText("收到的运行数据格式不正确，请刷新重试。", { exact: true }),
      ).toBeVisible();
      await expect(page.locator('[data-slot="todo-list"]')).toBeVisible();
    } finally {
      await harness.close();
    }
  });

  test("破损历史事件通过共享校验报告格式错误", async ({ page }) => {
    const harness = await interactionHarness(page);
    try {
      await page.route("**/transcript-events", (route) =>
        route.fulfill({
          json: [
            {
              run_id: harness.run.id,
              seq: 1,
              kind: "message.delta",
              data: {},
              created_at: harness.run.created_at,
            },
          ],
        }),
      );
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      await expect(
        page.getByText("运行数据格式不正确，请刷新或联系管理员。", { exact: true }),
      ).toBeVisible();
    } finally {
      await harness.close();
    }
  });

  test("底部单卡逐题确认、返回保留草稿、统一提交并恢复输入区", async ({ page }, testInfo) => {
    const harness = await interactionHarness(page);
    harness.controls.hold = true;
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="question-flow"]');
      const receipt = page.locator('[data-slot="elicitation-form"]');
      await expect(card).toBeVisible();
      await expect(card).toHaveCount(1);
      expect(
        await card.evaluate((element) => !!element.closest(".aui-thread-viewport-footer")),
      ).toBe(true);
      await expect(page.getByLabel("发送给工作助手", { exact: true })).toHaveCount(0);
      await expect(
        page.locator('[data-slot="aui_message-group"] [data-slot="question-flow"]'),
      ).toHaveCount(0);
      await expect(receipt.getByRole("button")).toHaveCount(0);
      await expect(page.locator('[data-slot="tool-fallback-approval"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="todo-list"]')).toBeVisible();
      await expect(page.locator('[data-slot="todo-list"] li[data-status="active"]')).toContainText(
        "确认报告要求",
      );
      await page.screenshot({
        path: testInfo.outputPath("question-waiting.png"),
        animations: "disabled",
      });
      const next = card.getByRole("button", { name: "下一题", exact: true });
      await expect(next).toBeDisabled();
      await card.getByRole("radio", { name: "文档 适合详细阅读", exact: true }).click();
      await expect(card.getByRole("status")).toHaveText("问题 1 / 3");
      await expect(next).toBeEnabled();
      expect(harness.submissions).toHaveLength(0);
      await next.click();
      await card.getByRole("radio", { name: "自定义回答", exact: true }).click();
      await card.getByLabel("阅读对象的自定义回答").fill("   ");
      await expect(next).toBeDisabled();
      await card.getByLabel("阅读对象的自定义回答").fill("  外部合作方  ");
      await card.getByRole("button", { name: "上一题", exact: true }).click();
      await expect(
        card.getByRole("radio", { name: "文档 适合详细阅读", exact: true }),
      ).toBeChecked();
      await card.getByRole("button", { name: "查看下一题", exact: true }).click();
      await expect(card.getByLabel("阅读对象的自定义回答")).toHaveValue("  外部合作方  ");
      await next.click();
      const submit = card.getByRole("button", { name: "提交回答", exact: true });
      await expect(submit).toBeDisabled();
      await card.getByRole("radio", { name: "标准版 五页左右", exact: true }).click();
      expect(harness.submissions).toHaveLength(0);
      await submit.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
      await expect.poll(() => harness.submissions.length).toBe(1);
      await expect(card.getByRole("button", { name: "正在提交…" })).toBeDisabled();
      await expect(card.getByRole("button", { name: "取消提问" })).toBeDisabled();
      expect(harness.submissions[0]).toEqual({
        answers: { format: "文档", audience: "外部合作方", length: "标准版" },
        key: expect.stringMatching(/^[\da-f-]{36}$/),
      });
      harness.controls.release!();
      await expect(card).toHaveCount(0);
      await expect(receipt).toHaveAttribute("data-state", "accepted");
      await expect(page.getByLabel("发送给工作助手", { exact: true })).toBeVisible();
      await receipt.getByRole("button", { name: "查看已提交的回答", exact: true }).click();
      await expect(receipt).toContainText("外部合作方");
      await expect(receipt.getByRole("radio")).toHaveCount(0);
      await expect(page.locator('[data-slot="todo-list"]')).toHaveCount(1);
      await expect(page.locator('[data-slot="todo-list"] li[data-status="done"]')).toHaveCount(2);
      await expect(page.getByText("已收到报告要求。", { exact: true })).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath("question-answered.png"),
        animations: "disabled",
      });
      await page.getByRole("button", { name: /已完成.*次工具调用/ }).click();
      await expect(receipt).toHaveCount(1);
      await expect(page.locator('[data-slot="tool-fallback-approval"]')).toHaveCount(0);
      await page.reload();
      await expect(receipt).toHaveAttribute("data-state", "accepted");
      await receipt.getByRole("button", { name: "查看已提交的回答", exact: true }).click();
      await expect(receipt).toContainText("文档");
      await expect(receipt).toContainText("外部合作方");
      await expect(card).toHaveCount(0);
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
      const card = page.locator('[data-slot="question-flow"]');
      await card.getByRole("radio", { name: "文档 适合详细阅读", exact: true }).click();
      await card.getByRole("button", { name: "下一题", exact: true }).click();
      await card.getByRole("radio", { name: "管理层 突出决策信息", exact: true }).click();
      await card.getByRole("button", { name: "下一题", exact: true }).click();
      await card.getByRole("radio", { name: "标准版 五页左右", exact: true }).click();
      await card.getByRole("button", { name: "提交回答", exact: true }).click();
      await expect(card.getByRole("alert")).toHaveText("回答暂未提交，请重试。");
      await expect(card.getByRole("radio", { name: "标准版 五页左右", exact: true })).toBeChecked();
      await card.getByRole("button", { name: "重试提交", exact: true }).click();
      await expect(card).toHaveCount(0);
      await expect(page.locator('[data-slot="elicitation-form"]')).toHaveAttribute(
        "data-state",
        "accepted",
      );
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
      const card = page.locator('[data-slot="question-flow"]');
      await card.getByRole("button", { name: "取消提问", exact: true }).click();
      await expect(card).toHaveCount(0);
      const receipt = page.locator('[data-slot="elicitation-form"]');
      await expect(receipt).toHaveAttribute("data-state", "declined");
      expect(harness.submissions).toEqual([
        { answers: {}, cancelled: true, key: expect.any(String) },
      ]);
      await page.reload();
      await expect(receipt).toContainText("提问已取消");
      await expect(receipt.getByRole("button")).toHaveCount(0);
    } finally {
      await harness.close();
    }
  });

  test("SSE 到达前不重复展示问卡，重复事件保持一个可操作卡片", async ({ page }) => {
    const harness = await interactionHarness(page, false);
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      await expect.poll(harness.connected).toBe(true);
      const card = page.locator('[data-slot="question-flow"]');
      await expect(card).toHaveCount(0);
      await page.getByLabel("发送给工作助手", { exact: true }).fill("原来输入框中的草稿");
      harness.requireQuestion();
      await expect(card).toBeVisible();
      harness.replay(harness.events.find((event) => event.kind === "question.required")!);
      await expect(card).toHaveCount(1);
      await expect(page.locator('[data-slot="run-activity"]')).toContainText("等待你的处理");
      await expect(
        card.getByRole("radio", { name: "文档 适合详细阅读", exact: true }),
      ).toBeEnabled();
      expect(harness.submissions).toHaveLength(0);
      await card.getByRole("button", { name: "取消提问", exact: true }).click();
      await expect(card).toHaveCount(0);
      await expect(page.getByLabel("发送给工作助手", { exact: true })).toHaveValue(
        "原来输入框中的草稿",
      );
    } finally {
      await harness.close();
    }
  });

  test("停止运行使未答问题失效，刷新保留失效回执", async ({ page }) => {
    const harness = await interactionHarness(page);
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="question-flow"]');
      await expect(card).toBeVisible();
      await page.getByRole("button", { name: "停止生成", exact: true }).click();
      await expect(card).toHaveCount(0);
      const receipt = page.locator('[data-slot="elicitation-form"]');
      await expect(receipt).toHaveAttribute("data-state", "inactive");
      await expect(receipt.getByRole("button")).toHaveCount(0);
      await page.reload();
      await expect(receipt).toContainText("提问已失效");
      expect(harness.submissions).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });

  test("会话切换移除旧问题且不自动回答，返回原会话可继续回答", async ({ page }) => {
    const harness = await interactionHarness(page);
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="question-flow"]');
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
      const card = page.locator('[data-slot="question-flow"]');
      await expect(card).toHaveAttribute("data-state", "request");
      await page.clock.fastForward("20:00");
      await expect(card).toHaveAttribute("data-state", "request");
      expect(harness.submissions).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });

  test("单题键盘选择需显式提交，回执先于SSE时恢复输入区且不重复问", async ({ page }) => {
    const harness = await interactionHarness(page, true, defaultQuestions.slice(0, 1));
    harness.controls.receiptOnly = true;
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="question-flow"]');
      await expect(card.getByRole("status")).toHaveText("问题 1 / 1");
      await expect(card.getByRole("button", { name: "上一题", exact: true })).toBeDisabled();
      await expect(card.getByRole("button", { name: "查看下一题", exact: true })).toBeDisabled();
      await card.getByRole("radio", { name: "文档 适合详细阅读", exact: true }).focus();
      // Radix defers roving focus: keep the key down until focus selects the next radio.
      await page.keyboard.down("ArrowDown");
      await expect(
        card.getByRole("radio", { name: "演示文稿 适合会议展示", exact: true }),
      ).toBeChecked();
      await page.keyboard.up("ArrowDown");
      expect(harness.submissions).toHaveLength(0);
      await card.getByRole("button", { name: "提交回答", exact: true }).click();
      await expect(card).toHaveCount(0);
      await expect(page.getByLabel("发送给工作助手", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "发送消息", exact: true })).toHaveCount(0);
      await expect(page.locator('[data-slot="elicitation-form"]')).toHaveAttribute(
        "data-state",
        "accepted",
      );
      expect(harness.submissions).toHaveLength(1);
      expect(harness.submissions[0]!.answers).toEqual({ format: "演示文稿" });
    } finally {
      await harness.close();
    }
  });

  test("未答题不能绕过，刷新恢复提问而不代答，过期后恢复输入区", async ({ page }) => {
    const harness = await interactionHarness(page);
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="question-flow"]');
      await card.getByRole("button", { name: "查看下一题", exact: true }).click();
      await card.getByRole("button", { name: "查看下一题", exact: true }).click();
      await card.getByRole("radio", { name: "标准版 五页左右", exact: true }).click();
      await expect(card.getByRole("button", { name: "提交回答", exact: true })).toBeDisabled();
      await page.reload();
      await expect(card.getByRole("status")).toHaveText("问题 1 / 3");
      await expect(card.getByRole("radio", { checked: true })).toHaveCount(0);
      await expect(page.getByLabel("发送给工作助手", { exact: true })).toHaveCount(0);
      await expect.poll(harness.connected).toBe(true);
      harness.emit("question.cancelled", {
        question_id: questionId,
        run_id: harness.run.id,
        tool_call_id: "ask-1",
        reason: "expired",
      });
      harness.finish("failed");
      await expect(card).toHaveCount(0);
      await expect(page.locator('[data-slot="elicitation-form"]')).toContainText("提问已失效");
      await expect(page.getByLabel("发送给工作助手", { exact: true })).toBeVisible();
      expect(harness.submissions).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });

  test("长问题在卡片内滚动，资料分栏与缩小窗口不遮住导航和提交", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1540, height: 700 });
    const long = [
      {
        ...defaultQuestions[0]!,
        question: "请补充报告的要求。".repeat(60),
        options: Array.from({ length: 5 }, (_, index) => ({
          label: `方案 ${index + 1}`,
          description: "这项安排包含具体的交付内容和说明。".repeat(15),
        })),
      },
    ];
    const harness = await interactionHarness(page, true, long);
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="question-flow"]');
      await expect(card).toBeVisible();
      await page.getByRole("button", { name: "打开资料面板", exact: true }).click();
      await expect(card.getByRole("button", { name: "提交回答", exact: true })).toBeInViewport({
        ratio: 1,
      });
      await card.getByRole("radio", { name: "自定义回答", exact: true }).scrollIntoViewIfNeeded();
      await card.getByRole("radio", { name: "自定义回答", exact: true }).click();
      const custom = card.getByLabel("报告格式的自定义回答");
      await custom.fill("补充一项要求");
      await custom.press("Enter");
      await expect(custom).toHaveValue("补充一项要求\n");
      expect(harness.submissions).toHaveLength(0);
      await page.getByRole("button", { name: "关闭资料面板", exact: true }).click();
      await page.setViewportSize({ width: 390, height: 700 });
      await expect(card.getByRole("button", { name: "提交回答", exact: true })).toBeInViewport({
        ratio: 1,
      });
      await expect(card.getByRole("button", { name: "停止生成", exact: true })).toBeInViewport({
        ratio: 1,
      });
      expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath("question-long-narrow.png"),
        animations: "disabled",
      });
    } finally {
      await harness.close();
    }
  });

  test("提交期间切换会话，迟到回执不覆盖新会话", async ({ page }) => {
    const harness = await interactionHarness(page, true, defaultQuestions.slice(0, 1));
    harness.controls.hold = true;
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="question-flow"]');
      await card.getByRole("radio", { name: "文档 适合详细阅读", exact: true }).click();
      await card.getByRole("button", { name: "提交回答", exact: true }).click();
      await expect.poll(() => harness.submissions.length).toBe(1);
      await page
        .locator('[data-slot="aui_thread-list-item-trigger"]')
        .filter({ hasText: "其他会话" })
        .click();
      await expect(page.getByText("其他会话的记录", { exact: true })).toBeVisible();
      harness.controls.release!();
      await expect.poll(() => harness.run.status).toBe("succeeded");
      await expect(card).toHaveCount(0);
      await expect(page.locator('[data-slot="elicitation-form"]')).toHaveCount(0);
      await expect(page.getByText("其他会话的记录", { exact: true })).toBeVisible();
      await page
        .locator('[data-slot="aui_thread-list-item-trigger"]')
        .filter({ hasText: "报告任务" })
        .click();
      await expect(page.locator('[data-slot="elicitation-form"]')).toHaveAttribute(
        "data-state",
        "accepted",
      );
      await expect(card).toHaveCount(0);
      expect(harness.submissions).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });

  test("回答时登录失效会清除提问和草稿并返回登录界面", async ({ page }) => {
    const harness = await interactionHarness(page, true, defaultQuestions.slice(0, 1));
    try {
      await page.route("**/api/v1/questions/*/answer", async (route) => {
        await route.fulfill({
          status: 401,
          json: { error: { code: "user_auth_required", message: "请先登录工作助手。" } },
        });
      });
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="question-flow"]');
      await card.getByRole("radio", { name: "文档 适合详细阅读", exact: true }).click();
      await card.getByRole("button", { name: "提交回答", exact: true }).click();
      await expect(page.getByLabel("用户名", { exact: true })).toBeVisible();
      await expect(card).toHaveCount(0);
      await expect(page.locator('[data-slot="elicitation-form"]')).toHaveCount(0);
    } finally {
      await harness.close();
    }
  });

  test("数字键快速选择选项并支持 Ctrl+Enter 提交", async ({ page }) => {
    const harness = await interactionHarness(page, true, defaultQuestions.slice(0, 1));
    try {
      await page.goto(`${chatUrl}/?session=${harness.run.session_id}`);
      const card = page.locator('[data-slot="question-flow"]');
      await expect(card).toBeVisible();
      await page.keyboard.press("2");
      await expect(
        card.getByRole("radio", { name: "演示文稿 适合会议展示", exact: true }),
      ).toBeChecked();
      await page.keyboard.press("Control+Enter");
      await expect(card).toHaveCount(0);
      expect(harness.submissions).toHaveLength(1);
      expect(harness.submissions[0]!.answers).toEqual({ format: "演示文稿" });
    } finally {
      await harness.close();
    }
  });
});
