import { expect, test } from "@playwright/test";

const chatUrl = process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174";

type MockProject = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  icon: string;
  color: string;
  session_count: number;
  created_at: string;
  updated_at: string;
};

type MockSession = {
  id: string;
  tenant_id: string;
  user_id: string;
  thread_id: string;
  title: string;
  agent_id: string;
  project_id: string | null;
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

type MockRun = {
  id: string;
  session_id: string;
  idempotency_key: string;
  fingerprint: string;
  input: string;
  user_message_id: string;
  retry_of: null;
  runtime_thread_id: string;
  status: "succeeded";
  output: string;
  error_code: null;
  snapshot: { web_search_enabled: boolean; model_id: string; attachment_ids: string[] };
  seq: number;
  execution_ms: number;
  created_at: string;
  finished_at: string;
};

test.describe("V2-24 项目文件夹与会话置顶", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("创建带专属指令的项目、项目主页发消息、置顶、移出项目与删除项目保留历史对话", async ({
    page,
  }) => {
    let projects: MockProject[] = [];
    let sessions: MockSession[] = [];
    const messagesBySession = new Map<string, MockMessage[]>();
    const runsBySession = new Map<string, MockRun[]>();
    const eventsBySession = new Map<string, unknown[]>();
    let projectCounter = 1;
    let sessionCounter = 1;
    let runCounter = 1;

    await page.route("**/api/v1/**", async (route) => {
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
              web_search_available: false,
              local_workspace_available: false,
              models: [{ id: "m-1", name: "deepseek", vision: true }],
            },
          ],
        });
        return;
      }
      if (path.endsWith("/memories")) {
        await route.fulfill({
          json: {
            settings: { enabled: true, auto_extract: true, updated_at: "2026-11-22T09:00:00Z" },
            items: [],
            max_items: 100,
          },
        });
        return;
      }

      // Projects CRUD
      if (path.endsWith("/projects") && method === "GET") {
        const enriched = projects.map((proj) => ({
          ...proj,
          session_count: sessions.filter((s) => s.status !== "archived" && s.project_id === proj.id)
            .length,
        }));
        await route.fulfill({ json: enriched });
        return;
      }
      if (path.endsWith("/projects") && method === "POST") {
        const body = request.postDataJSON() as {
          name: string;
          description?: string;
          instructions?: string;
          icon?: string;
          color?: string;
        };
        const now = "2026-11-22T10:00:00Z";
        const created: MockProject = {
          id: `proj-${projectCounter++}`,
          name: body.name,
          description: body.description ?? "",
          instructions: body.instructions ?? "",
          icon: body.icon ?? "folder",
          color: body.color ?? "blue",
          session_count: 0,
          created_at: now,
          updated_at: now,
        };
        projects = [created, ...projects];
        await route.fulfill({ status: 201, json: created });
        return;
      }
      const projectMatch = path.match(/\/projects\/([^/]+)$/);
      if (projectMatch && method === "PATCH") {
        const projectId = projectMatch[1]!;
        const body = request.postDataJSON() as {
          name?: string;
          instructions?: string;
          icon?: string;
          color?: string;
        };
        projects = projects.map((p) =>
          p.id === projectId
            ? {
                ...p,
                ...(body.name !== undefined ? { name: body.name } : {}),
                ...(body.instructions !== undefined ? { instructions: body.instructions } : {}),
                ...(body.icon !== undefined ? { icon: body.icon } : {}),
                ...(body.color !== undefined ? { color: body.color } : {}),
              }
            : p,
        );
        await route.fulfill({ json: projects.find((p) => p.id === projectId) });
        return;
      }
      if (projectMatch && method === "DELETE") {
        const projectId = projectMatch[1]!;
        projects = projects.filter((p) => p.id !== projectId);
        sessions = sessions.map((s) =>
          s.project_id === projectId ? { ...s, project_id: null } : s,
        );
        await route.fulfill({ status: 204, body: "" });
        return;
      }

      // Sessions CRUD & Runs
      if (path.endsWith("/sessions") && method === "GET") {
        await route.fulfill({ json: sessions });
        return;
      }
      if (path.endsWith("/sessions") && method === "POST") {
        const body = request.postDataJSON() as {
          title?: string;
          agent_id?: string;
          project_id?: string | null;
        };
        const now = "2026-11-22T10:05:00Z";
        const sid = `sess-${sessionCounter++}`;
        const created: MockSession = {
          id: sid,
          tenant_id: "t1",
          user_id: "u1",
          thread_id: `thread-${sid}`,
          title: body.title ?? "华东渠道毛利复盘",
          agent_id: body.agent_id ?? "agent-1",
          project_id: body.project_id ?? null,
          pinned_at: null,
          status: "regular",
          archived_at: null,
          created_at: now,
          updated_at: now,
        };
        sessions = [created, ...sessions];
        messagesBySession.set(sid, []);
        runsBySession.set(sid, []);
        eventsBySession.set(sid, []);
        await route.fulfill({ status: 201, json: created });
        return;
      }

      const runsMatch = path.match(/\/sessions\/([^/]+)\/runs$/);
      if (runsMatch && method === "POST") {
        const sid = runsMatch[1]!;
        const body = request.postDataJSON() as { message: string; model_id?: string };
        const rid = `run-${runCounter++}`;
        const now = "2026-11-22T10:05:05Z";
        const reply = "已完成华东渠道 Q4 毛利汇总分析，核心指标均符合预期。";
        const userMsgId = `msg-u-${rid}`;
        const assistantMsgId = `msg-a-${rid}`;
        const run: MockRun = {
          id: rid,
          session_id: sid,
          idempotency_key: `key-${rid}`,
          fingerprint: `fp-${rid}`,
          input: body.message,
          user_message_id: userMsgId,
          retry_of: null,
          runtime_thread_id: `rt-${sid}`,
          status: "succeeded",
          output: reply,
          error_code: null,
          snapshot: {
            web_search_enabled: false,
            model_id: body.model_id ?? "m-1",
            attachment_ids: [],
          },
          seq: 2,
          execution_ms: 180,
          created_at: now,
          finished_at: now,
        };
        const existingMsgs = messagesBySession.get(sid) ?? [];
        messagesBySession.set(sid, [
          ...existingMsgs,
          {
            id: userMsgId,
            session_id: sid,
            run_id: rid,
            role: "user",
            content: body.message,
            status: "completed",
            created_at: now,
            attachments: [],
          },
          {
            id: assistantMsgId,
            session_id: sid,
            run_id: rid,
            role: "assistant",
            content: reply,
            status: "completed",
            created_at: now,
            attachments: [],
          },
        ]);
        runsBySession.set(sid, [...(runsBySession.get(sid) ?? []), run]);
        eventsBySession.set(sid, [
          ...(eventsBySession.get(sid) ?? []),
          {
            run_id: rid,
            seq: 1,
            kind: "message.completed",
            data: { text: reply, part_id: "answer" },
            created_at: now,
          },
          {
            run_id: rid,
            seq: 2,
            kind: "run.finished",
            data: { status: "succeeded" },
            created_at: now,
          },
        ]);
        await route.fulfill({ status: 201, json: run });
        return;
      }
      if (runsMatch && method === "GET") {
        const sid = runsMatch[1]!;
        await route.fulfill({ json: runsBySession.get(sid) ?? [] });
        return;
      }

      const eventsMatch = path.match(/\/sessions\/([^/]+)\/transcript-events$/);
      if (eventsMatch && method === "GET") {
        const sid = eventsMatch[1]!;
        await route.fulfill({ json: eventsBySession.get(sid) ?? [] });
        return;
      }

      const sessionMatch = path.match(/\/sessions\/([^/]+)$/);
      if (sessionMatch && method === "GET") {
        const sid = sessionMatch[1]!;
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
      if (sessionMatch && method === "PATCH") {
        const sid = sessionMatch[1]!;
        const body = request.postDataJSON() as {
          title?: string;
          pinned?: boolean;
          project_id?: string | null;
        };
        sessions = sessions.map((s) => {
          if (s.id !== sid) return s;
          return {
            ...s,
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.pinned === true
              ? { pinned_at: s.pinned_at ?? "2026-11-22T10:06:00Z" }
              : body.pinned === false
                ? { pinned_at: null }
                : {}),
            ...("project_id" in body ? { project_id: body.project_id ?? null } : {}),
          };
        });
        const updated = sessions.find((s) => s.id === sid);
        await route.fulfill({ json: updated });
        return;
      }

      await route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
    });

    await page.goto(chatUrl);

    // 1. 左侧栏点击「新建项目」进入 Kimi 风格新建项目视图（5 文件夹扇形轮播 + 点击预设自动填词 + 无框浅灰输入胶囊）
    await page.locator('[data-slot="eap_projects-empty-create"]').click();
    const createView = page.locator('[data-slot="eap_project-create-view"]');
    await expect(createView).toBeVisible();
    await expect(createView).toContainText("新建项目");
    await expect(createView).toContainText("同一件事，都在这里聊");

    await createView.getByRole("radio", { name: "代码开发" }).click();
    await expect(createView.getByLabel("项目名称")).toHaveValue("代码开发");
    await createView.getByLabel("项目名称").fill("华东供应链专项");
    await createView.getByRole("button", { name: "创建项目" }).click();
    await expect(createView).toBeHidden();

    // 2. 右侧打开 Kimi 风格「项目主页」展示白底文件夹封面、独立「指令」卡片与底部固定输入框
    const overviewHeader = page.locator('[data-slot="eap_project-overview-header"]');
    await expect(overviewHeader).toContainText("华东供应链专项");

    const instructionsBar = page.locator('[data-slot="eap_project-instructions-bar"]');
    await expect(instructionsBar).toContainText("指令");
    await expect(instructionsBar).toContainText("添加指令，让 AI 按照你的偏好回答");
    await instructionsBar.click();

    const instructionsDialog = page.locator('[data-slot="eap_project-instructions-dialog"]');
    await expect(instructionsDialog).toBeVisible();
    await instructionsDialog
      .getByLabel("项目专属指令")
      .fill("结论先行，所有金额统一以万元保留两位小数。");
    await instructionsDialog.getByRole("button", { name: "保存" }).click();
    await expect(instructionsDialog).toBeHidden();
    await expect(instructionsBar).toContainText("结论先行，所有金额统一以万元保留两位小数。");

    const composer = page.getByRole("textbox", { name: "发送给工作助手" });
    await expect(composer).toHaveAttribute("placeholder", "在“华东供应链专项”中开始对话…");
    await expect(page.locator('[data-slot="eap_project-overview-sessions"]')).toContainText(
      "项目里的对话，共享同一份背景",
    );
    await expect(page.locator('[data-slot="eap_project-overview-sessions"]')).toContainText(
      "让 AI 越来越懂你",
    );

    // 3. 直接在项目主页发送消息创建项目内对话，顶栏出现项目面包屑
    await composer.fill("请汇总 Q4 华东渠道毛利趋势");
    await composer.press("Enter");

    await expect(
      page.getByText("已完成华东渠道 Q4 毛利汇总分析，核心指标均符合预期。"),
    ).toBeVisible();
    const header = page.locator("header");
    await expect(header.getByRole("button", { name: "华东供应链专项" })).toBeVisible();
    await expect(header).toContainText("华东渠道毛利复盘");

    // 3b. 点击顶部项目面包屑，不刷新页面即可即时切回项目主页并看到「项目内对话（1）」
    await header.getByRole("button", { name: "华东供应链专项" }).click();
    await expect(page.locator('[data-slot="eap_project-overview-header"]')).toContainText(
      "华东供应链专项",
    );
    const overviewSessions = page.locator('[data-slot="eap_project-overview-sessions"]');
    await expect(overviewSessions).toContainText("项目内对话（1）");
    await expect(overviewSessions).toContainText("华东渠道毛利复盘");

    // 4. 在项目主页对话列表悬停执行「置顶」，左侧栏出现「已置顶」分组
    await overviewSessions.getByRole("button", { name: "置顶 华东渠道毛利复盘" }).click({
      force: true,
    });

    const pinnedSection = page.locator('[data-slot="eap_pinned-section"]');
    await expect(pinnedSection).toBeVisible();
    await expect(pinnedSection).toContainText("已置顶");
    await expect(pinnedSection).toContainText("华东渠道毛利复盘");

    // 再从项目主页对话列表点回该会话，确认无缝切换
    await overviewSessions.getByRole("button", { name: "华东渠道毛利复盘", exact: true }).click();
    await expect(header.getByRole("button", { name: "华东供应链专项" })).toBeVisible();

    const projectFolder = page
      .locator('[data-slot="eap_project-folder"]')
      .filter({ hasText: "华东供应链专项" });
    await expect(projectFolder).toBeVisible();

    // 5. 在「已置顶」会话 `...` 菜单执行「移出项目」，验证面包屑与项目归属清除
    const pinnedRow = pinnedSection
      .locator('[data-slot="eap_organized-session-item"]')
      .filter({ hasText: "华东渠道毛利复盘" });
    await pinnedRow.hover();
    await pinnedRow.getByRole("button", { name: "更多操作" }).click({ force: true });
    await page.getByRole("button", { name: "移出项目" }).click();

    await expect(header.getByRole("button", { name: "华东供应链专项" })).toHaveCount(0);

    // 将会话重新移回项目并取消置顶，再测试删除项目时保留历史对话
    await pinnedRow.hover();
    await pinnedRow.getByRole("button", { name: "更多操作" }).click({ force: true });
    await page.getByRole("button", { name: "移至项目" }).click();
    await page.getByRole("button", { name: "华东供应链专项" }).last().click();

    await pinnedRow.hover();
    await pinnedRow.getByRole("button", { name: "更多操作" }).click({ force: true });
    await page.getByRole("button", { name: "取消置顶", exact: true }).click();
    await expect(pinnedSection).toHaveCount(0);

    // 6. 删除项目（确认保留历史对话）
    await projectFolder.hover();
    await projectFolder
      .getByRole("button", { name: "项目 华东供应链专项 更多操作" })
      .click({ force: true });
    await page.getByRole("button", { name: "删除项目" }).click();

    const deleteDialog = page.locator('[data-slot="eap_delete-project-dialog"]');
    await expect(deleteDialog).toBeVisible();
    await expect(deleteDialog).toContainText("历史对话会自动保留");
    await deleteDialog.getByRole("button", { name: "确认删除项目" }).click();
    await expect(deleteDialog).toBeHidden();

    await expect(page.locator('[data-slot="eap_project-folder"]')).toHaveCount(0);
    await expect(
      page
        .locator('[data-slot="aui_thread-list-items"] [data-slot="aui_thread-list-item"]')
        .filter({ hasText: "华东渠道毛利复盘" }),
    ).toBeVisible();
  });

  test("可折叠「最近」分组、悬停一键置顶与分页懒加载触发", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    let sessions: MockSession[] = Array.from({ length: 35 }, (_, idx) => {
      const num = String(idx + 1).padStart(2, "0");
      const ts = new Date(Date.UTC(2026, 10, 22, 12, 0, 0) - idx * 60_000).toISOString();
      return {
        id: `sess-${num}`,
        tenant_id: "t1",
        user_id: "u1",
        thread_id: `thread-sess-${num}`,
        title: `历史对话 ${num}`,
        agent_id: "agent-1",
        project_id: null,
        pinned_at: null,
        status: "regular",
        archived_at: null,
        created_at: ts,
        updated_at: ts,
      };
    });
    const sessionRequests: Array<{
      limit: string | null;
      offset: string | null;
      q: string | null;
    }> = [];

    await page.route("**/api/v1/**", async (route) => {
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
              web_search_available: false,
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
      if (path.endsWith("/memories")) {
        await route.fulfill({
          json: {
            settings: { enabled: true, auto_extract: true, updated_at: "2026-11-22T09:00:00Z" },
            items: [],
            max_items: 100,
          },
        });
        return;
      }

      if (path.endsWith("/sessions") && method === "GET") {
        const limitParam = url.searchParams.get("limit");
        const offsetParam = url.searchParams.get("offset");
        const qParam = url.searchParams.get("q");
        sessionRequests.push({ limit: limitParam, offset: offsetParam, q: qParam });

        const limit = limitParam ? Number(limitParam) : 200;
        const offset = offsetParam ? Number(offsetParam) : 0;
        const q = (qParam ?? "").trim().toLowerCase();
        const filtered = sessions
          .filter((s) => !q || s.title.toLowerCase().includes(q))
          .sort((a, b) => {
            if (a.pinned_at && !b.pinned_at) return -1;
            if (!a.pinned_at && b.pinned_at) return 1;
            return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
          });
        await route.fulfill({ json: filtered.slice(offset, offset + limit) });
        return;
      }

      const sessionMatch = path.match(/\/sessions\/([^/]+)$/);
      if (sessionMatch && method === "PATCH") {
        const sid = sessionMatch[1]!;
        const body = request.postDataJSON() as { pinned?: boolean; title?: string };
        sessions = sessions.map((s) => {
          if (s.id !== sid) return s;
          return {
            ...s,
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.pinned === true
              ? { pinned_at: s.pinned_at ?? "2026-11-22T12:30:00Z" }
              : body.pinned === false
                ? { pinned_at: null }
                : {}),
          };
        });
        await route.fulfill({ json: sessions.find((s) => s.id === sid) });
        return;
      }

      await route.fulfill({ json: [] });
    });

    await page.goto(chatUrl);

    const recentSection = page.locator('[data-slot="eap_recent-section"]');
    await expect(recentSection).toBeVisible();
    const recentToggle = recentSection.getByRole("button", { name: "最近", exact: true });
    await expect(recentToggle).toBeVisible();
    await expect(recentToggle).toHaveAttribute("aria-expanded", "true");

    const firstRecentItem = recentSection
      .locator('[data-slot="aui_thread-list-item"]')
      .filter({ hasText: "历史对话 01" });
    await expect(firstRecentItem).toBeVisible();
    await expect(
      recentSection
        .locator('[data-slot="aui_thread-list-item"]')
        .filter({ hasText: "历史对话 35" }),
    ).toHaveCount(0);

    // 1. 点击「最近」标题可折叠隐藏普通会话、再次点击展开恢复
    await recentToggle.click();
    await expect(recentToggle).toHaveAttribute("aria-expanded", "false");
    await expect(recentSection.locator('[data-slot="aui_thread-list-item"]')).toHaveCount(0);

    await recentToggle.click();
    await expect(recentToggle).toHaveAttribute("aria-expanded", "true");
    await expect(firstRecentItem).toBeVisible();

    // 2. 悬停普通会话出现行尾一键置顶按钮，点击一步置顶至「已置顶」分组
    await firstRecentItem.hover();
    const quickPinBtn = firstRecentItem.locator('[data-slot="eap_thread-list-item-quick-pin"]');
    await expect(quickPinBtn).toBeVisible();
    await quickPinBtn.click();

    const pinnedSection = page.locator('[data-slot="eap_pinned-section"]');
    await expect(pinnedSection).toBeVisible();
    await expect(pinnedSection).toContainText("历史对话 01");
    await expect(
      recentSection
        .locator('[data-slot="aui_thread-list-item"]')
        .filter({ hasText: "历史对话 01" }),
    ).toHaveCount(0);

    // 3. 滚动至底部哨兵触发分页懒加载（offset=30），加载第二页历史对话
    const sentinel = recentSection.locator('[data-slot="eap_thread-list-sentinel"]');
    await expect(sentinel).toBeAttached();
    await sentinel.scrollIntoViewIfNeeded();

    await expect
      .poll(() => sessionRequests.some((req) => req.offset === "30" && req.limit === "30"))
      .toBe(true);
    await expect(
      recentSection
        .locator('[data-slot="aui_thread-list-item"]')
        .filter({ hasText: "历史对话 35" }),
    ).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
