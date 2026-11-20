import { expect, test } from "@playwright/test";

const chatUrl = process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174";
const sessionId = "22222222-2222-4222-8222-222222222222";
const workspaceId = "33333333-3333-4333-8333-333333333333";

test.describe("桌面端本地工作区控件与审批卡片", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("普通浏览器模式不渲染桌面本地工作区控件", async ({ page }) => {
    await page.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/auth/session")) {
        await route.fulfill({
          json: { authenticated: true, tenant_id: "t1", user_id: "u1", display_name: "测试用户" },
        });
      } else if (path.endsWith("/agents")) {
        await route.fulfill({
          json: [
            {
              id: "agent-1",
              name: "办公助手",
              description: "支持本地工作区",
              published_version: 1,
              ui_components: [],
              web_search_available: false,
              local_workspace_available: true,
              models: [{ id: "m1", name: "DeepSeek" }],
            },
          ],
        });
      } else {
        await route.fulfill({ json: [] });
      }
    });

    await page.goto(chatUrl);
    await expect(page.getByLabel("发送给工作助手")).toBeVisible();
    await expect(page.locator('[data-slot="desktop-workspace-controls"]')).toHaveCount(0);
  });

  test("桌面端左下角切换本地电脑、始终显示目录与默认第二档权限，并完成 Diff 审批", async ({
    page,
  }, testInfo) => {
    const runBodies: Record<string, unknown>[] = [];
    const approvalDecisions: unknown[] = [];

    await page.addInitScript(
      ({ wsId }) => {
        const approvalListeners = new Set<(req: unknown) => void>();
        const dismissListeners = new Set<(payload: unknown) => void>();
        const decisions: unknown[] = [];
        let currentMode = "guarded";

        (window as unknown as Record<string, unknown>).__eapTestTriggerApproval = (
          req: unknown,
        ) => {
          for (const fn of approvalListeners) fn(req);
        };
        (window as unknown as Record<string, unknown>).__eapTestDecisions = decisions;

        (window as unknown as Record<string, unknown>).eapDesktop = {
          isDesktop: true,
          platform: "win32",
          selectDirectory: async () => ({ path: "C:\\Users\\demo\\项目资料", name: "项目资料" }),
          recentDirectories: async () => [
            { path: "C:\\Users\\demo\\项目资料", name: "项目资料", exists: true },
          ],
          activateDirectory: async (dirPath: string) => ({
            path: dirPath,
            name: dirPath.split(/[\\/]/).pop() || dirPath,
          }),
          lease: async (dirPath: string, mode: "ask" | "guarded" | "allow") => {
            currentMode = mode;
            return { workspaceId: wsId, root: dirPath, name: "项目资料", mode };
          },
          updateMode: async (_sid: string, mode: "ask" | "guarded" | "allow") => {
            currentMode = mode;
            return { ok: true, mode };
          },
          release: async () => undefined,
          clear: async () => undefined,
          respondApproval: async (approvalId: string, decision: unknown) => {
            decisions.push({ approvalId, decision, mode: currentMode });
            return { resolved: true };
          },
          onApprovalRequest: (cb: (req: unknown) => void) => {
            approvalListeners.add(cb);
            return () => approvalListeners.delete(cb);
          },
          onApprovalDismissed: (cb: (payload: unknown) => void) => {
            dismissListeners.add(cb);
            return () => dismissListeners.delete(cb);
          },
          listDir: async () => [],
          readPreview: async () => ({
            kind: "code",
            relativePath: "notes.md",
            size: 12,
            mtimeMs: 0,
            ext: ".md",
            content: "hello",
          }),
          revealInFolder: async () => ({ ok: true }),
          openPath: async () => ({ ok: true }),
        };
      },
      { wsId: workspaceId },
    );

    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const method = route.request().method();
      if (path.endsWith("/auth/session")) {
        await route.fulfill({
          json: { authenticated: true, tenant_id: "t1", user_id: "u1", display_name: "测试用户" },
        });
      } else if (path.endsWith("/agents")) {
        await route.fulfill({
          json: [
            {
              id: "agent-1",
              name: "办公助手",
              description: "支持本地工作区",
              published_version: 1,
              ui_components: [],
              web_search_available: false,
              local_workspace_available: true,
              models: [{ id: "m1", name: "DeepSeek" }],
            },
          ],
        });
      } else if (path.endsWith("/sessions") && method === "POST") {
        await route.fulfill({
          status: 201,
          json: {
            id: sessionId,
            tenant_id: "t1",
            user_id: "u1",
            thread_id: "t-1",
            title: "新对话",
            agent_id: "agent-1",
            status: "regular",
            created_at: "2026-11-20T00:00:00Z",
            updated_at: "2026-11-20T00:00:00Z",
          },
        });
      } else if (path.endsWith(`/sessions/${sessionId}/runs`) && method === "POST") {
        runBodies.push(route.request().postDataJSON() as Record<string, unknown>);
        await route.fulfill({
          status: 202,
          json: {
            id: "run-ws-1",
            session_id: sessionId,
            idempotency_key: "k1",
            fingerprint: "f1",
            input: "整理本地笔记",
            user_message_id: "m-u-1",
            retry_of: null,
            runtime_thread_id: "rt-1",
            status: "running",
            output: "",
            error_code: null,
            snapshot: { web_search_enabled: false, model_id: "m1", workspace_id: workspaceId },
            seq: 1,
            execution_ms: 0,
            created_at: "2026-11-20T00:00:00Z",
            finished_at: null,
          },
        });
      } else if (path.endsWith(`/sessions/${sessionId}`)) {
        await route.fulfill({
          json: {
            id: sessionId,
            tenant_id: "t1",
            user_id: "u1",
            thread_id: "t-1",
            title: "整理本地笔记",
            agent_id: "agent-1",
            status: "regular",
            created_at: "2026-11-20T00:00:00Z",
            updated_at: "2026-11-20T00:00:00Z",
            messages: [
              {
                id: "m-u-1",
                session_id: sessionId,
                run_id: "run-ws-1",
                role: "user",
                content: "整理本地笔记",
                status: "complete",
                created_at: "2026-11-20T00:00:00Z",
              },
            ],
          },
        });
      } else if (path.endsWith("/events")) {
        await route.fulfill({
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
          body: ": keepalive\n\n",
        });
      } else {
        await route.fulfill({ json: [] });
      }
    });

    await page.goto(chatUrl);
    const controls = page.locator('[data-slot="desktop-workspace-controls"]');
    await expect(controls).toBeVisible();
    await expect(controls.getByRole("button", { name: "选择运行环境" })).toContainText("云端");

    // 切换至本地电脑，自动打开选目录，并在左下角始终显示目录和默认第二档权限
    await controls.getByRole("button", { name: "选择运行环境" }).click();
    await page.getByRole("button", { name: /本地电脑/ }).click();

    await expect(controls.getByRole("button", { name: "选择运行环境" })).toContainText("本地电脑");
    await expect(controls.getByRole("button", { name: "选择本地工作区文件夹" })).toContainText(
      "项目资料",
    );
    const permTrigger = controls.locator('[data-slot="desktop-permission-trigger"]');
    await expect(permTrigger).toBeVisible();
    await expect(permTrigger).toHaveAttribute("data-mode", "guarded");
    await expect(permTrigger).toContainText("写入确认");

    await page.screenshot({
      path: testInfo.outputPath("desktop-local-controls.png"),
      animations: "disabled",
    });

    // 发送消息应自动携带 workspace_id
    await page.getByLabel("发送给工作助手").fill("整理本地笔记");
    await page.getByRole("button", { name: "发送消息" }).click();
    await expect.poll(() => runBodies.length).toBe(1);
    expect(runBodies[0]?.workspace_id).toBe(workspaceId);

    // 模拟 Electron 推送需要确认的文件编辑 Diff
    await page.evaluate(
      ({ sid }) => {
        const trigger = (window as unknown as { __eapTestTriggerApproval: (req: unknown) => void })
          .__eapTestTriggerApproval;
        trigger({
          approvalId: "appr-edit-1",
          sessionId: sid,
          runId: "run-ws-1",
          taskId: "task-1",
          operation: "edit",
          path: "notes.md",
          exists: true,
          diff: "--- a/notes.md\n+++ b/notes.md\n@@ -1,2 +1,2 @@\n-旧计划\n+新计划",
          mode: "guarded",
        });
      },
      { sid: sessionId },
    );

    const card = page.locator('[data-slot="workspace-approval-card"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText("编辑文件");
    await expect(card).toContainText("notes.md");
    await expect(card).toContainText("-旧计划");
    await expect(card).toContainText("+新计划");
    await page.screenshot({
      path: testInfo.outputPath("desktop-approval-diff.png"),
      animations: "disabled",
    });

    await card.getByRole("button", { name: "允许本次" }).click();
    await expect(card).toHaveCount(0);

    const recorded = await page.evaluate(
      () => (window as unknown as { __eapTestDecisions: unknown[] }).__eapTestDecisions,
    );
    approvalDecisions.push(...recorded);
    expect(approvalDecisions).toEqual([
      { approvalId: "appr-edit-1", decision: { approved: true }, mode: "guarded" },
    ]);
  });
});
