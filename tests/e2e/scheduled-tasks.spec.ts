import { expect, test, type Route } from "@playwright/test";

const chatUrl = process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174";
const scratchDir =
  "C:/Users/dylan/.gemini/antigravity/brain/f30576f3-1c36-4266-bfb3-94de193e0abe/scratch";

type MockScheduledTask = {
  id: string;
  name: string;
  prompt: string;
  agent_id: string;
  agent_name: string | null;
  model_id: string | null;
  model_name: string | null;
  web_search_enabled: boolean;
  frequency: "daily" | "weekdays" | "weekly" | "monthly" | "once";
  day_of_week: number | null;
  day_of_month: number | null;
  once_date: string | null;
  run_time: string;
  timezone: string;
  expires_on: string | null;
  status: "active" | "paused" | "completed" | "expired";
  next_run_at: string | null;
  last_run_at: string | null;
  last_run_status:
    | "queued"
    | "running"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "interrupted"
    | "skipped_busy"
    | null;
  last_error_code: string | null;
  consecutive_failures: number;
  auto_paused_reason: string | null;
  has_unread: boolean;
  run_count: number;
  created_at: string;
  updated_at: string;
};

type MockScheduledTaskRun = {
  id: string;
  task_id: string;
  trigger_kind: "scheduled" | "manual";
  scheduled_for: string;
  session_id: string | null;
  run_id: string | null;
  status:
    "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted" | "skipped_busy";
  error_code: string | null;
  error_message: string | null;
  output_preview: string;
  started_at: string;
  finished_at: string | null;
  created_at: string;
};

type MockSession = {
  id: string;
  tenant_id: string;
  user_id: string;
  thread_id: string;
  title: string;
  agent_id: string;
  project_id: string | null;
  scheduled_task_id: string | null;
  promoted_to_history: boolean;
  pinned_at: string | null;
  status: "regular" | "archived";
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

type MockMessage = {
  id: string;
  session_id: string;
  run_id: string;
  role: "user" | "assistant";
  content: string;
  status: "completed";
  created_at: string;
  attachments: unknown[];
};

function createScheduleApiState() {
  let tasks: MockScheduledTask[] = [];
  const runsByTask = new Map<string, MockScheduledTaskRun[]>();
  const sessions: MockSession[] = [];
  const messagesBySession = new Map<string, MockMessage[]>();
  const chatRunsBySession = new Map<string, unknown[]>();
  const eventsBySession = new Map<string, unknown[]>();

  let taskCounter = 1;
  let taskRunCounter = 1;
  let sessionCounter = 1;
  let chatRunCounter = 1;

  function seedTaskWithHistory(input: {
    name: string;
    prompt: string;
    frequency: MockScheduledTask["frequency"];
    run_time: string;
    status: MockScheduledTask["status"];
    has_unread: boolean;
    replyText?: string;
  }): MockScheduledTask {
    const tid = `task-${taskCounter++}`;
    const now = "2026-11-23T08:30:00Z";
    const runs: MockScheduledTaskRun[] = [];
    if (input.replyText) {
      const sid = `sess-sched-${sessionCounter++}`;
      const crid = `crun-${chatRunCounter++}`;
      const trid = `trun-${taskRunCounter++}`;
      const sessionTitle = `${input.name} · 11-23 16:30`;
      sessions.push({
        id: sid,
        tenant_id: "t1",
        user_id: "u1",
        thread_id: `thread-${sid}`,
        title: sessionTitle,
        agent_id: "agent-1",
        project_id: null,
        scheduled_task_id: tid,
        promoted_to_history: false,
        pinned_at: null,
        status: "regular",
        archived_at: null,
        created_at: now,
        updated_at: now,
      });
      messagesBySession.set(sid, [
        {
          id: `msg-u-${crid}`,
          session_id: sid,
          run_id: crid,
          role: "user",
          content: input.prompt,
          status: "completed",
          created_at: now,
          attachments: [],
        },
        {
          id: `msg-a-${crid}`,
          session_id: sid,
          run_id: crid,
          role: "assistant",
          content: input.replyText,
          status: "completed",
          created_at: now,
          attachments: [],
        },
      ]);
      chatRunsBySession.set(sid, [
        {
          id: crid,
          session_id: sid,
          idempotency_key: `sched:${trid}`,
          fingerprint: `fp-${crid}`,
          input: input.prompt,
          user_message_id: `msg-u-${crid}`,
          retry_of: null,
          runtime_thread_id: `rt-${sid}`,
          status: "succeeded",
          output: input.replyText,
          error_code: null,
          snapshot: { web_search_enabled: false, model_id: "m-1", attachment_ids: [] },
          seq: 2,
          execution_ms: 190,
          created_at: now,
          finished_at: now,
        },
      ]);
      eventsBySession.set(sid, [
        {
          run_id: crid,
          seq: 1,
          kind: "message.completed",
          data: { text: input.replyText, part_id: "answer" },
          created_at: now,
        },
        {
          run_id: crid,
          seq: 2,
          kind: "run.finished",
          data: { status: "succeeded" },
          created_at: now,
        },
      ]);
      runs.push({
        id: trid,
        task_id: tid,
        trigger_kind: "scheduled",
        scheduled_for: now,
        session_id: sid,
        run_id: crid,
        status: "succeeded",
        error_code: null,
        error_message: null,
        output_preview: input.replyText,
        started_at: now,
        finished_at: now,
        created_at: now,
      });
    }
    const created: MockScheduledTask = {
      id: tid,
      name: input.name,
      prompt: input.prompt,
      agent_id: "agent-1",
      agent_name: "通用Agent",
      model_id: "m-1",
      model_name: "deepseek",
      web_search_enabled: false,
      frequency: input.frequency,
      day_of_week: input.frequency === "weekly" ? 1 : null,
      day_of_month: input.frequency === "monthly" ? 1 : null,
      once_date: null,
      run_time: input.run_time,
      timezone: "Asia/Shanghai",
      expires_on: input.frequency === "once" ? null : "2026-12-31",
      status: input.status,
      next_run_at: input.status === "active" ? "2026-11-24T01:00:00Z" : null,
      last_run_at: runs.length > 0 ? now : null,
      last_run_status: runs.length > 0 ? "succeeded" : null,
      last_error_code: null,
      consecutive_failures: 0,
      auto_paused_reason: null,
      has_unread: input.has_unread,
      run_count: runs.length,
      created_at: now,
      updated_at: now,
    };
    tasks = [...tasks, created];
    runsByTask.set(tid, runs);
    return created;
  }

  async function handleRoute(route: Route) {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (path.endsWith("/auth/session")) {
      await route.fulfill({
        json: {
          authenticated: true,
          tenant_id: "t1",
          user_id: "u1",
          username: "dylan",
          display_name: "林志豪",
        },
      });
      return;
    }
    if (path.endsWith("/agents")) {
      await route.fulfill({
        json: [
          {
            id: "agent-1",
            name: "通用Agent",
            description: "默认助手",
            published_version: 1,
            ui_components: [],
            web_search_available: true,
            local_workspace_available: false,
            models: [{ id: "m-1", name: "deepseek", vision: true }],
          },
        ],
      });
      return;
    }
    if (path.endsWith("/projects") && method === "GET") {
      await route.fulfill({ json: [] });
      return;
    }
    if (path.endsWith("/desktop/release") && method === "GET") {
      await route.fulfill({
        json: {
          latest_version: "0.3.0",
          min_version: "0.1.0",
          download_url: null,
          release_notes: "",
          platform: "win32",
        },
      });
      return;
    }
    if (path.endsWith("/memories")) {
      await route.fulfill({
        json: {
          settings: { enabled: true, auto_extract: true, updated_at: "2026-11-23T08:00:00Z" },
          items: [],
          max_items: 100,
        },
      });
      return;
    }

    if (path.endsWith("/scheduled-tasks") && method === "GET") {
      await route.fulfill({
        json: {
          items: tasks,
          unread_count: tasks.filter((t) => t.has_unread).length,
          active_count: tasks.filter((t) => t.status === "active").length,
          max_tasks: 20,
          max_active: 10,
        },
      });
      return;
    }
    if (path.endsWith("/scheduled-tasks") && method === "POST") {
      const body = request.postDataJSON() as {
        name: string;
        prompt: string;
        agent_id: string;
        model_id?: string | null;
        web_search_enabled?: boolean;
        frequency: MockScheduledTask["frequency"];
        day_of_week?: number | null;
        day_of_month?: number | null;
        once_date?: string | null;
        run_time: string;
        timezone?: string;
        expires_on?: string | null;
      };
      const now = "2026-11-23T08:30:00Z";
      const created: MockScheduledTask = {
        id: `task-${taskCounter++}`,
        name: body.name,
        prompt: body.prompt,
        agent_id: body.agent_id,
        agent_name: "通用Agent",
        model_id: body.model_id ?? "m-1",
        model_name: "deepseek",
        web_search_enabled: Boolean(body.web_search_enabled),
        frequency: body.frequency,
        day_of_week: body.day_of_week ?? null,
        day_of_month: body.day_of_month ?? null,
        once_date: body.once_date ?? null,
        run_time: body.run_time,
        timezone: body.timezone ?? "Asia/Shanghai",
        expires_on: body.expires_on ?? null,
        status: "active",
        next_run_at: "2026-11-24T01:00:00Z",
        last_run_at: null,
        last_run_status: null,
        last_error_code: null,
        consecutive_failures: 0,
        auto_paused_reason: null,
        has_unread: false,
        run_count: 0,
        created_at: now,
        updated_at: now,
      };
      tasks = [created, ...tasks];
      runsByTask.set(created.id, []);
      await route.fulfill({ status: 201, json: created });
      return;
    }

    const taskRunTriggerMatch = path.match(/\/scheduled-tasks\/([^/]+)\/run$/);
    if (taskRunTriggerMatch && method === "POST") {
      const taskId = taskRunTriggerMatch[1]!;
      const task = tasks.find((t) => t.id === taskId);
      if (!task) {
        await route.fulfill({ status: 404, json: { error: { code: "scheduled_task_not_found" } } });
        return;
      }
      const now = "2026-11-23T08:35:00Z";
      const sid = `sess-sched-${sessionCounter++}`;
      const crid = `crun-${chatRunCounter++}`;
      const trid = `trun-${taskRunCounter++}`;
      const sessionTitle = `${task.name} · 11-23 16:35`;
      const replyText = "已完成今日华东渠道销售简报汇总，环比增长 12.4%。";

      sessions.push({
        id: sid,
        tenant_id: "t1",
        user_id: "u1",
        thread_id: `thread-${sid}`,
        title: sessionTitle,
        agent_id: task.agent_id,
        project_id: null,
        scheduled_task_id: task.id,
        promoted_to_history: false,
        pinned_at: null,
        status: "regular",
        archived_at: null,
        created_at: now,
        updated_at: now,
      });
      messagesBySession.set(sid, [
        {
          id: `msg-u-${crid}`,
          session_id: sid,
          run_id: crid,
          role: "user",
          content: task.prompt,
          status: "completed",
          created_at: now,
          attachments: [],
        },
        {
          id: `msg-a-${crid}`,
          session_id: sid,
          run_id: crid,
          role: "assistant",
          content: replyText,
          status: "completed",
          created_at: now,
          attachments: [],
        },
      ]);
      chatRunsBySession.set(sid, [
        {
          id: crid,
          session_id: sid,
          idempotency_key: `sched:${trid}`,
          fingerprint: `fp-${crid}`,
          input: task.prompt,
          user_message_id: `msg-u-${crid}`,
          retry_of: null,
          runtime_thread_id: `rt-${sid}`,
          status: "succeeded",
          output: replyText,
          error_code: null,
          snapshot: { web_search_enabled: false, model_id: "m-1", attachment_ids: [] },
          seq: 2,
          execution_ms: 210,
          created_at: now,
          finished_at: now,
        },
      ]);
      eventsBySession.set(sid, [
        {
          run_id: crid,
          seq: 1,
          kind: "message.completed",
          data: { text: replyText, part_id: "answer" },
          created_at: now,
        },
        {
          run_id: crid,
          seq: 2,
          kind: "run.finished",
          data: { status: "succeeded" },
          created_at: now,
        },
      ]);

      const createdRun: MockScheduledTaskRun = {
        id: trid,
        task_id: task.id,
        trigger_kind: "manual",
        scheduled_for: now,
        session_id: sid,
        run_id: crid,
        status: "succeeded",
        error_code: null,
        error_message: null,
        output_preview: replyText,
        started_at: now,
        finished_at: now,
        created_at: now,
      };
      runsByTask.set(task.id, [createdRun, ...(runsByTask.get(task.id) ?? [])]);
      tasks = tasks.map((t) =>
        t.id === task.id
          ? {
              ...t,
              last_run_at: now,
              last_run_status: "succeeded",
              has_unread: true,
              run_count: t.run_count + 1,
              updated_at: now,
            }
          : t,
      );
      await route.fulfill({ status: 202, json: createdRun });
      return;
    }

    const taskRunsListMatch = path.match(/\/scheduled-tasks\/([^/]+)\/runs$/);
    if (taskRunsListMatch && method === "GET") {
      const taskId = taskRunsListMatch[1]!;
      await route.fulfill({ json: runsByTask.get(taskId) ?? [] });
      return;
    }

    const taskReadMatch = path.match(/\/scheduled-tasks\/([^/]+)\/read$/);
    if (taskReadMatch && method === "POST") {
      const taskId = taskReadMatch[1]!;
      tasks = tasks.map((t) => (t.id === taskId ? { ...t, has_unread: false } : t));
      await route.fulfill({ json: tasks.find((t) => t.id === taskId) });
      return;
    }

    const taskItemMatch = path.match(/\/scheduled-tasks\/([^/]+)$/);
    if (taskItemMatch && method === "PATCH") {
      const taskId = taskItemMatch[1]!;
      const body = request.postDataJSON() as {
        name?: string;
        prompt?: string;
        enabled?: boolean;
        frequency?: MockScheduledTask["frequency"];
        run_time?: string;
      };
      tasks = tasks.map((t) => {
        if (t.id !== taskId) return t;
        const nextStatus =
          body.enabled === false ? "paused" : body.enabled === true ? "active" : t.status;
        return {
          ...t,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.prompt !== undefined ? { prompt: body.prompt } : {}),
          ...(body.frequency !== undefined ? { frequency: body.frequency } : {}),
          ...(body.run_time !== undefined ? { run_time: body.run_time } : {}),
          status: nextStatus,
          next_run_at: nextStatus === "active" ? "2026-11-24T01:00:00Z" : null,
          updated_at: "2026-11-23T08:40:00Z",
        };
      });
      await route.fulfill({ json: tasks.find((t) => t.id === taskId) });
      return;
    }
    if (taskItemMatch && method === "DELETE") {
      const taskId = taskItemMatch[1]!;
      tasks = tasks.filter((t) => t.id !== taskId);
      runsByTask.delete(taskId);
      await route.fulfill({ status: 204, body: "" });
      return;
    }

    if (path.endsWith("/sessions") && method === "GET") {
      await route.fulfill({ json: sessions.filter((s) => s.promoted_to_history) });
      return;
    }
    const sessionRunsMatch = path.match(/\/sessions\/([^/]+)\/runs$/);
    if (sessionRunsMatch && method === "GET") {
      await route.fulfill({ json: chatRunsBySession.get(sessionRunsMatch[1]!) ?? [] });
      return;
    }
    const sessionEventsMatch = path.match(/\/sessions\/([^/]+)\/transcript-events$/);
    if (sessionEventsMatch && method === "GET") {
      await route.fulfill({ json: eventsBySession.get(sessionEventsMatch[1]!) ?? [] });
      return;
    }
    const sessionGetMatch = path.match(/\/sessions\/([^/]+)$/);
    if (sessionGetMatch && method === "GET") {
      const sid = sessionGetMatch[1]!;
      const target = sessions.find((s) => s.id === sid);
      if (!target) {
        await route.fulfill({ status: 404, json: { error: { code: "session_not_found" } } });
        return;
      }
      await route.fulfill({
        json: {
          ...target,
          messages: messagesBySession.get(sid) ?? [],
          context_summary: null,
          feedback_by_run: {},
        },
      });
      return;
    }

    await route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
  }

  return { seedTaskWithHistory, handleRoute };
}

test.describe("V2-12 定时任务", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("Kimi 空态、创建弹窗频率切换、开关 Toast、现在运行直达结果对话与右侧抽屉、点击卡片清除未读及编辑删除", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    const state = createScheduleApiState();
    await page.route("**/api/v1/**", state.handleRoute);

    await page.goto(chatUrl);

    // 1. 左侧栏「定时任务」入口初始无未读蓝点，点击进入 ?view=tasks 空态页
    const sidebarEntry = page.locator('[data-slot="eap_sidebar-scheduled-tasks-nav"]');
    await expect(sidebarEntry).toBeVisible();
    await expect(sidebarEntry).toContainText("定时任务");
    await expect(page.locator('[data-slot="eap_sidebar-scheduled-tasks-unread"]')).toHaveCount(0);

    await sidebarEntry.click();
    await expect(page).toHaveURL(/\?view=tasks$/);
    const tasksPage = page.locator('[data-slot="eap_scheduled-tasks-page"]');
    await expect(tasksPage).toBeVisible();
    await expect(page.locator('[data-slot="eap_scheduled-tasks-empty"]')).toContainText(
      "创建定时任务",
    );
    await expect(page.locator('[data-slot="eap_empty-create-task-link"]')).toBeVisible();

    // 2. 点击「创建」打开「新建定时任务」弹窗，校验 0/50 计数与频率切换
    await page.locator('[data-slot="eap_create-scheduled-task-btn"]').click();
    const dialog = page.locator('[data-slot="eap_scheduled-task-dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("新建定时任务");
    await expect(dialog).toContainText("0/50");

    await dialog.locator("#eap-schedule-name").fill("华东销售晨报");
    await expect(dialog).toContainText("6/50");
    await dialog.locator("#eap-schedule-prompt").fill("汇总昨日华东渠道销售与库存异常。");

    const freqTrigger = dialog.getByRole("button", { name: "选择执行频率" });
    await expect(dialog.getByText("过期时间", { exact: true })).toBeVisible();

    await freqTrigger.click();
    await page.getByRole("option", { name: /工作日/ }).click();
    await expect(dialog.getByText("过期时间", { exact: true })).toBeVisible();

    await freqTrigger.click();
    await page.getByRole("option", { name: "每周" }).click();
    await expect(dialog.getByRole("button", { name: "选择星期" })).toBeVisible();
    await expect(dialog.getByText("过期时间", { exact: true })).toBeVisible();

    await freqTrigger.click();
    await page.getByRole("option", { name: "每月" }).click();
    await expect(dialog.getByRole("button", { name: "选择每月日期" })).toBeVisible();
    await expect(dialog.getByText("过期时间", { exact: true })).toBeVisible();

    await freqTrigger.click();
    await page.getByRole("option", { name: "不重复" }).click();
    await expect(dialog.getByRole("button", { name: "选择执行日期" })).toBeVisible();
    await expect(dialog.getByText("过期时间", { exact: true })).toHaveCount(0);

    await freqTrigger.click();
    await page.getByRole("option", { name: "每天" }).click();
    await expect(dialog.getByText("过期时间", { exact: true })).toBeVisible();

    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toBeHidden();

    const toast = page.locator('[data-slot="eap_scheduled-task-toast"]');
    await expect(toast).toContainText("已创建定时任务");

    // 3. 验证 Kimi 卡片布局（无「运行中」徽章，底部展示 Kimi 重复文案与下次执行时间）与开关 Toast
    const card = page.locator('[data-slot="eap_scheduled-task-card"]').first();
    await expect(card).toBeVisible();
    await expect(card).toContainText("华东销售晨报");
    await expect(card).toContainText(/每天的 \d{2}:\d{2} 重复/);
    await expect(card).toContainText("下一次执行:");
    await expect(card).not.toContainText("运行中");

    await card.getByRole("switch", { name: "暂停 华东销售晨报" }).click();
    await expect(card).toContainText("已暂停");
    await expect(toast).toContainText("任务已关闭");

    await card.getByRole("switch", { name: "启用 华东销售晨报" }).click();
    await expect(card).toContainText("下一次执行:");
    await expect(toast).toContainText("任务已开启");

    // 4. 通过「···」菜单点击「现在运行」，直接进入结果会话且右侧「定时任务 / 任务历史」抽屉展开
    await card.getByRole("button", { name: "华东销售晨报 更多操作" }).click();
    await page.getByRole("button", { name: "现在运行" }).click();

    await expect(page).toHaveURL(/\?session=sess-sched-1$/);
    await expect(
      page
        .locator('[data-slot="aui_assistant-message-content"]')
        .getByText("已完成今日华东渠道销售简报汇总，环比增长 12.4%。"),
    ).toBeVisible();

    const drawer = page.locator('[data-slot="eap_scheduled-task-drawer"]');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText("定时任务");
    await expect(drawer).toContainText("任务历史");
    await expect(drawer.locator('[data-slot="eap_scheduled-task-run-row"]')).toContainText(
      /2026\/11\/23 \d{2}:\d{2}/,
    );

    // 验证右上角圆形抽屉开关按钮可收起与展开抽屉
    const drawerToggle = page.locator('[data-slot="eap_scheduled-drawer-toggle"]');
    await expect(drawerToggle).toBeVisible();
    await expect(drawerToggle).toHaveAttribute("aria-pressed", "true");
    await drawerToggle.click();
    await expect(drawer).toBeHidden();
    await expect(drawerToggle).toHaveAttribute("aria-pressed", "false");
    await drawerToggle.click();
    await expect(drawer).toBeVisible();

    // 5. 点击左上角「定时任务 / <标题>」面包屑返回 ?view=tasks，验证未读蓝点及点击卡片打开抽屉清除未读
    const header = page.locator("header");
    const breadcrumb = header.locator('[data-slot="eap_scheduled-session-breadcrumb"]');
    await expect(breadcrumb).toContainText("定时任务");
    await expect(header).toContainText("华东销售晨报 · 11-23 16:35");

    await breadcrumb.click();
    await expect(page).toHaveURL(/\?view=tasks$/);
    await expect(tasksPage).toBeVisible();

    const sidebarUnread = page.locator('[data-slot="eap_sidebar-scheduled-tasks-unread"]');
    const cardUnread = card.locator('[data-slot="eap_task-unread-dot"]');
    await expect(sidebarUnread).toBeVisible();
    await expect(cardUnread).toBeVisible();

    await card.click();
    await expect(drawer).toBeVisible();
    await expect(sidebarUnread).toHaveCount(0);
    await expect(cardUnread).toHaveCount(0);

    // 6. 通过「···」菜单点击「编辑」更新名称并保存
    await card.getByRole("button", { name: "华东销售晨报 更多操作" }).click();
    await page.getByRole("button", { name: "编辑" }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("编辑定时任务");
    await dialog.locator("#eap-schedule-name").fill("华东销售晨报 V2");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toBeHidden();
    await expect(toast).toContainText("已保存更改");
    await expect(card).toContainText("华东销售晨报 V2");

    // 7. 通过「···」菜单点击「删除」，确认弹窗标题「删除「...」」与确认按钮「删除」
    await card.getByRole("button", { name: "华东销售晨报 V2 更多操作" }).click();
    await page.getByRole("button", { name: "删除" }).click();

    const deleteDialog = page.locator('[data-slot="eap_delete-scheduled-task-dialog"]');
    await expect(deleteDialog).toBeVisible();
    await expect(deleteDialog).toContainText("删除「华东销售晨报 V2」");
    await deleteDialog.getByRole("button", { name: "删除", exact: true }).click();
    await expect(deleteDialog).toBeHidden();
    await expect(toast).toContainText("已删除");

    await expect(page.locator('[data-slot="eap_scheduled-task-card"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="eap_scheduled-tasks-empty"]')).toBeVisible();
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test("Light/Dark 双列卡片、新建弹窗与结果对话抽屉无横向溢出且保留视觉截图", async ({ page }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    const state = createScheduleApiState();
    state.seedTaskWithHistory({
      name: "华东供应链日报",
      prompt: "每天早上自动汇总华东各仓发货履约率、异常缺货 SKU 与调拨建议。",
      frequency: "daily",
      run_time: "09:00",
      status: "active",
      has_unread: true,
      replyText: "昨日华东五仓平均履约率 98.6%，杭州仓 2 个 SKU 建议今日补货。",
    });
    state.seedTaskWithHistory({
      name: "管理层周度经营简报",
      prompt: "每周一汇总毛利率、应收账款账龄与重点大客户交付进度。",
      frequency: "weekly",
      run_time: "08:30",
      status: "paused",
      has_unread: false,
      replyText: "上周整体毛利率环比提升 0.8 个百分点，核心项目按期交付。",
    });

    await page.route("**/api/v1/**", state.handleRoute);

    async function assertNoHorizontalOverflow() {
      const overflow = await page.evaluate(() => {
        const doc = document.documentElement;
        const pageEl = document.querySelector('[data-slot="eap_scheduled-tasks-page"]');
        return {
          docOverflow: doc.scrollWidth > doc.clientWidth,
          pageOverflow: pageEl ? pageEl.scrollWidth > pageEl.clientWidth : false,
        };
      });
      expect(overflow).toEqual({ docOverflow: false, pageOverflow: false });
    }

    await page.goto(`${chatUrl}/?view=tasks`);
    const cards = page.locator('[data-slot="eap_scheduled-task-card"]');
    await expect(cards).toHaveCount(2);

    // 验证 2 列网格并列布局（第 1 张卡片与第 2 张卡片同一水平高度、第 2 张在右侧）
    const box0 = await cards.nth(0).boundingBox();
    const box1 = await cards.nth(1).boundingBox();
    expect(box0).not.toBeNull();
    expect(box1).not.toBeNull();
    expect(box1!.x).toBeGreaterThan(box0!.x);

    // Light 0: 纯双列 Kimi 卡片网格（无右侧抽屉）
    await assertNoHorizontalOverflow();
    await page.screenshot({
      path: `${scratchDir}/v2-12-light-grid.png`,
      animations: "disabled",
    });

    // Light 1: 点击第一张卡片打开右侧「定时任务 / 任务历史」抽屉
    await cards.nth(0).click();
    const drawer = page.locator('[data-slot="eap_scheduled-task-drawer"]');
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('[data-slot="eap_scheduled-task-run-row"]')).toBeVisible();
    await page.waitForTimeout(250);
    await assertNoHorizontalOverflow();
    await page.screenshot({
      path: `${scratchDir}/v2-12-light-populated-drawer.png`,
      animations: "disabled",
    });

    // Light 2: 打开「新建定时任务」弹窗截图
    await page.locator('[data-slot="eap_create-scheduled-task-btn"]').click();
    const dialog = page.locator('[data-slot="eap_scheduled-task-dialog"]');
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({
      path: `${scratchDir}/v2-12-light-create-modal.png`,
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();

    // Light 3: 从右侧抽屉点击历史记录进入结果对话 + 抽屉保持打开
    await drawer.locator('[data-slot="eap_scheduled-task-run-row"]').first().click();
    await expect(page).toHaveURL(/\?session=sess-sched-1$/);
    await expect(page.locator(".aui-md-p").getByText("昨日华东五仓平均履约率 98.6%")).toBeVisible();
    await expect(drawer).toBeVisible();
    await page.waitForTimeout(250);
    await assertNoHorizontalOverflow();
    await page.screenshot({
      path: `${scratchDir}/v2-12-light-chat-drawer.png`,
      animations: "disabled",
    });

    // Dark 4: 切回 ?view=tasks，开启 Dark 模式与抽屉并校验零溢出
    await page.locator('[data-slot="eap_scheduled-session-breadcrumb"]').click();
    await expect(page).toHaveURL(/\?view=tasks$/);
    await cards.nth(0).click();
    await expect(drawer).toBeVisible();
    await page.evaluate(() => {
      const root = document.documentElement;
      root.classList.add("dark");
      root.dataset.theme = "dark";
      root.style.colorScheme = "dark";
    });
    await page.waitForTimeout(250);
    await assertNoHorizontalOverflow();
    await page.screenshot({
      path: `${scratchDir}/v2-12-dark-populated-drawer.png`,
      animations: "disabled",
    });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
