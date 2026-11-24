import { expect, test } from "@playwright/test";
import { parseTranscriptEvents } from "@eap/contracts";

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
              name: "通用Agent",
              description: "支持本地工作区与联网",
              published_version: 1,
              ui_components: [],
              web_search_available: true,
              local_workspace_available: true,
              models: [
                { id: "m1", name: "deepseek" },
                { id: "m2", name: "qwen" },
              ],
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
          capabilities: {
            saveArtifact: true,
            pptxRead: true,
            undoChange: true,
            watchDir: true,
            dropPath: true,
          },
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
              name: "通用Agent",
              description: "支持本地工作区与联网",
              published_version: 1,
              ui_components: [],
              web_search_available: true,
              local_workspace_available: true,
              models: [
                { id: "m1", name: "deepseek" },
                { id: "m2", name: "qwen" },
              ],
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

    // 确认工作区控件已移至输入框圆角壳正下方，且输入框内底栏保持干净单行不折行
    const shellBox = await page.locator('[data-slot="aui_composer-shell"]').boundingBox();
    const controlsBox = await controls.boundingBox();
    const webSearchBox = await page.getByRole("button", { name: "联网搜索" }).boundingBox();
    const sendBox = await page.getByRole("button", { name: "发送消息" }).boundingBox();
    expect(shellBox).not.toBeNull();
    expect(controlsBox).not.toBeNull();
    expect(webSearchBox).not.toBeNull();
    expect(sendBox).not.toBeNull();
    expect(controlsBox!.y).toBeGreaterThanOrEqual(shellBox!.y + shellBox!.height - 1);
    expect(Math.abs(webSearchBox!.y - sendBox!.y)).toBeLessThan(12);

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

  test("桌面端右侧工作栏支持本地目录浏览、多格式预览、会话变更 Diff 与轻量多页签切换", async ({
    page,
  }, testInfo) => {
    const panelSessionId = "44444444-4444-4444-8444-444444444444";
    const run = {
      id: "run-panel-1",
      session_id: panelSessionId,
      idempotency_key: "k-panel",
      fingerprint: "f-panel",
      input: "更新季度汇报提纲",
      user_message_id: "m-u-panel",
      retry_of: null,
      runtime_thread_id: "rt-panel",
      status: "succeeded",
      output: "已按要求更新 notes.md，你可以直接在右侧工作栏查看目录、表格或变更对比。",
      error_code: null,
      snapshot: { web_search_enabled: false, model_id: "m1", workspace_id: workspaceId },
      seq: 2,
      execution_ms: 420,
      created_at: "2026-11-20T01:00:00Z",
      finished_at: "2026-11-20T01:00:01Z",
    };
    const events = parseTranscriptEvents([
      {
        run_id: run.id,
        seq: 1,
        kind: "tool.completed",
        created_at: run.created_at,
        data: {
          tool_call_id: "tc-edit-notes",
          name: "workspace_edit",
          display_name: "编辑本地文件",
          category: "tool",
          args: { path: "notes.md" },
          summary: "已修改 notes.md",
          workspace_change: {
            path: "notes.md",
            action: "edited",
            bytes: 128,
            diff: "--- a/notes.md\n+++ b/notes.md\n@@ -1,3 +1,3 @@\n # 季度汇报提纲\n-目标：Q3 梳理\n+目标：Q4 交付冲刺",
          },
        },
      },
      {
        run_id: run.id,
        seq: 2,
        kind: "message.completed",
        created_at: run.finished_at,
        data: { text: run.output },
      },
    ]);

    await page.addInitScript(
      ({ wsId, sid }) => {
        window.localStorage.setItem(
          "eap.desktop.session_workspaces.v1",
          JSON.stringify({
            [sid]: {
              mode: "local",
              folderPath: "C:\\Users\\demo\\项目资料",
              folderName: "项目资料",
              permissionMode: "guarded",
            },
          }),
        );
        (window as unknown as Record<string, unknown>).eapDesktop = {
          isDesktop: true,
          platform: "win32",
          capabilities: {
            saveArtifact: true,
            pptxRead: true,
            undoChange: true,
            watchDir: true,
            dropPath: true,
          },
          selectDirectory: async () => ({ path: "C:\\Users\\demo\\项目资料", name: "项目资料" }),
          recentDirectories: async () => [
            { path: "C:\\Users\\demo\\项目资料", name: "项目资料", exists: true },
          ],
          activateDirectory: async (dirPath: string) => ({
            path: dirPath,
            name: dirPath.split(/[\\/]/).pop() || dirPath,
          }),
          lease: async (dirPath: string, mode: "ask" | "guarded" | "allow") => ({
            workspaceId: wsId,
            root: dirPath,
            name: "项目资料",
            mode,
          }),
          updateMode: async (_sid: string, mode: "ask" | "guarded" | "allow") => ({
            ok: true,
            mode,
          }),
          release: async () => undefined,
          clear: async () => undefined,
          respondApproval: async () => ({ resolved: true }),
          onApprovalRequest: () => () => {},
          onApprovalDismissed: () => () => {},
          listUndoEntries: async () => [
            {
              undoId: "undo-notes-1",
              path: "notes.md",
              newPath: null,
              action: "edited",
              createdAt: 1730000000000,
              undone: Boolean((window as unknown as Record<string, unknown>).__eapTestNotesUndone),
            },
          ],
          undoFileChange: async () => {
            (window as unknown as Record<string, unknown>).__eapTestNotesUndone = true;
            return {
              ok: true,
              message: "已将 notes.md 恢复至修改前版本",
            };
          },
          watchDirectory: async () => ({ ok: true }),
          unwatchDirectory: async () => ({ ok: true }),
          onDirChanged: (cb: (payload: { root: string; relativePath: string }) => void) => {
            (window as unknown as Record<string, unknown>).__eapTestEmitDirChange = () => {
              (window as unknown as Record<string, unknown>).__eapTestExternalAdded = true;
              cb({ root: "C:\\Users\\demo\\项目资料", relativePath: "." });
            };
            return () => {};
          },
          listDir: async (_root: string, rel = ".") => {
            if (rel === "docs") {
              return [
                {
                  name: "spec.md",
                  relativePath: "docs/spec.md",
                  type: "file",
                  size: 512,
                  mtimeMs: 1730000000000,
                  ext: ".md",
                },
              ];
            }
            const base = [
              {
                name: "docs",
                relativePath: "docs",
                type: "directory",
                size: 0,
                mtimeMs: 1730000000000,
                ext: "",
              },
              {
                name: "notes.md",
                relativePath: "notes.md",
                type: "file",
                size: 128,
                mtimeMs: 1730000000000,
                ext: ".md",
              },
              {
                name: "sales.xlsx",
                relativePath: "sales.xlsx",
                type: "file",
                size: 8420,
                mtimeMs: 1730000000000,
                ext: ".xlsx",
              },
            ];
            if ((window as unknown as Record<string, unknown>).__eapTestExternalAdded) {
              base.push({
                name: "external.pptx",
                relativePath: "external.pptx",
                type: "file",
                size: 20480,
                mtimeMs: 1730000001000,
                ext: ".pptx",
              });
            }
            return base;
          },
          readPreview: async (_root: string, rel: string) => {
            if (rel === "sales.xlsx") {
              return {
                kind: "spreadsheet",
                relativePath: rel,
                size: 8420,
                mtimeMs: 1730000000000,
                ext: ".xlsx",
                sheets: [
                  {
                    name: "Q1 汇总",
                    totalRows: 3,
                    rows: [
                      ["区域", "营收(万)", "达成率"],
                      ["华东", "420", "105%"],
                      ["华南", "310", "98%"],
                    ],
                  },
                  {
                    name: "Q2 预测",
                    totalRows: 2,
                    rows: [
                      ["区域", "目标(万)"],
                      ["华东", "480"],
                    ],
                  },
                ],
              };
            }
            return {
              kind: "markdown",
              relativePath: rel,
              size: 128,
              mtimeMs: 1730000000000,
              ext: ".md",
              content: "# 季度汇报提纲\n\n目标：Q4 交付冲刺\n\n- 完成桌面端验收\n- 同步客户样例",
            };
          },
          revealInFolder: async () => ({ ok: true }),
          openPath: async () => ({ ok: true }),
        };
      },
      { wsId: workspaceId, sid: panelSessionId },
    );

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
              name: "通用Agent",
              description: "支持本地工作区与联网",
              published_version: 1,
              ui_components: [],
              web_search_available: true,
              local_workspace_available: true,
              models: [
                { id: "m1", name: "deepseek" },
                { id: "m2", name: "qwen" },
              ],
            },
          ],
        });
      } else if (path.endsWith("/sessions")) {
        await route.fulfill({
          json: [
            {
              id: panelSessionId,
              tenant_id: "t1",
              user_id: "u1",
              thread_id: "t-panel",
              title: "季度汇报整理",
              agent_id: "agent-1",
              status: "regular",
              created_at: run.created_at,
              updated_at: run.finished_at,
            },
          ],
        });
      } else if (path.endsWith(`/sessions/${panelSessionId}/runs`)) {
        await route.fulfill({ json: [run] });
      } else if (path.endsWith(`/sessions/${panelSessionId}/transcript-events`)) {
        await route.fulfill({ json: events });
      } else if (path.endsWith(`/sessions/${panelSessionId}`)) {
        await route.fulfill({
          json: {
            id: panelSessionId,
            tenant_id: "t1",
            user_id: "u1",
            thread_id: "t-panel",
            title: "季度汇报整理",
            agent_id: "agent-1",
            status: "regular",
            created_at: run.created_at,
            updated_at: run.finished_at,
            messages: [
              {
                id: "m-u-panel",
                session_id: panelSessionId,
                run_id: run.id,
                role: "user",
                content: run.input,
                status: "complete",
                created_at: run.created_at,
              },
              {
                id: "m-a-panel",
                session_id: panelSessionId,
                run_id: run.id,
                role: "assistant",
                content: run.output,
                status: "complete",
                created_at: run.finished_at,
              },
            ],
          },
        });
      } else {
        await route.fulfill({ json: [] });
      }
    });

    await page.goto(chatUrl);
    await page.getByRole("button", { name: "季度汇报整理", exact: true }).click();
    await expect(page.getByText(run.output)).toBeVisible();

    // 打开右侧「文件与资料」面板，默认进入「工作区」页签
    await page.getByRole("button", { name: /打开资料面板/ }).click();
    const sidebar = page.locator('[data-slot="reference-sidebar"]');
    await expect(sidebar).toBeVisible();
    await expect(sidebar.getByRole("tab", { name: "工作区" })).toHaveAttribute(
      "data-state",
      "active",
    );
    await expect(sidebar.getByRole("tab", { name: "变更 1" })).toBeVisible();

    const explorer = sidebar.locator('[data-slot="local-file-explorer"]');
    await expect(explorer).toBeVisible();
    await expect(explorer.getByText("notes.md")).toBeVisible();
    await expect(explorer.getByText("已编辑")).toBeVisible();
    await expect(explorer.getByText("sales.xlsx")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("desktop-right-panel-explorer.png"),
      animations: "disabled",
    });

    // 进入子目录并返回上一级
    await explorer.getByRole("button", { name: /^docs$/ }).click();
    await expect(explorer.getByText("spec.md")).toBeVisible();
    await explorer.getByRole("button", { name: "返回上一级目录" }).click();
    await expect(explorer.getByText("sales.xlsx")).toBeVisible();

    // 筛选文件名 + @引用到输入框 + 外部目录监听自动刷新 + 拖拽文件引用
    await explorer.getByLabel("筛选本地文件").fill("notes");
    await expect(explorer.getByText("sales.xlsx")).toHaveCount(0);
    await explorer.getByRole("button", { name: "引用 notes.md" }).click();
    await expect(page.getByLabel("发送给工作助手")).toHaveValue(/notes\.md/);
    await explorer.getByLabel("筛选本地文件").fill("");

    await page.evaluate(() => {
      const fn = (window as unknown as { __eapTestEmitDirChange?: () => void })
        .__eapTestEmitDirChange;
      fn?.();
    });
    await expect(explorer.getByText("external.pptx")).toBeVisible();

    await page.locator('[data-slot="composer-drop-zone"]').evaluate((el) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData("application/x-eap-workspace-path", "sales.xlsx");
      el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    });
    await expect(page.getByLabel("发送给工作助手")).toHaveValue(/@sales\.xlsx/);

    // 预览 Markdown（渲染态 + 源码态）
    await explorer.getByRole("button", { name: /^notes\.md/ }).click();
    const preview = sidebar.locator('[data-slot="local-file-preview"]');
    await expect(preview.getByRole("heading", { name: "季度汇报提纲" })).toBeVisible();
    await preview.getByRole("button", { name: "源码" }).click();
    await expect(preview.getByText("# 季度汇报提纲")).toBeVisible();

    // 返回目录并预览 Excel 多工作表，同时触发轻量多页签条
    await preview.getByRole("button", { name: "返回本地目录" }).click();
    await explorer.getByRole("button", { name: /^sales\.xlsx/ }).click();
    await expect(preview.getByText("华东")).toBeVisible();
    await expect(preview.getByText("105%")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("desktop-right-panel-spreadsheet.png"),
      animations: "disabled",
    });
    await preview.getByRole("button", { name: "Q2 预测" }).click();
    await expect(preview.getByText("480")).toBeVisible();

    // 轻量多页签：切回 notes.md，再关闭 sales.xlsx
    const openTabs = sidebar.locator('[data-slot="workspace-open-tabs"]');
    await expect(openTabs).toBeVisible();
    await openTabs.getByRole("tab", { name: "notes.md", exact: true }).click();
    await expect(preview.getByRole("heading", { name: "季度汇报提纲" })).toBeVisible();
    await openTabs.locator('[data-close-tab="sales.xlsx"]').click();
    await expect(openTabs).toHaveCount(0);

    // 切换至「变更 1」查看 Diff 并跳转当前文件
    await sidebar.getByRole("tab", { name: "变更 1" }).click();
    await sidebar.locator('[data-slot="workspace-change-list"]').getByText("notes.md").click();
    const changeDetail = sidebar.locator('[data-slot="workspace-change-detail"]');
    await expect(changeDetail).toBeVisible();
    await expect(changeDetail).toContainText("-目标：Q3 梳理");
    await expect(changeDetail).toContainText("+目标：Q4 交付冲刺");

    // 一键撤销此次修改
    await changeDetail.getByRole("button", { name: "撤销此次修改" }).click();
    await expect(changeDetail).toContainText("已将 notes.md 恢复至修改前版本");
    await expect(changeDetail.locator('[data-slot="workspace-change-undone"]')).toContainText(
      "已撤销",
    );
    await page.screenshot({
      path: testInfo.outputPath("desktop-right-panel-changes.png"),
      animations: "disabled",
    });

    await changeDetail.getByRole("button", { name: "查看当前文件" }).click();
    await expect(sidebar.locator('[data-slot="local-file-preview"]')).toContainText("notes.md");
  });

  test("桌面本地模式下生成的办公文档按权限触发确认落盘、显示已保存状态并自动刷新右侧工作区", async ({
    page,
  }, testInfo) => {
    const officeSessionId = "55555555-5555-4555-8555-555555555555";
    const jobId = "66666666-6666-4666-8666-666666666666";
    const nowIso = new Date().toISOString();
    const artifact = {
      id: jobId,
      filename: "hello-world.pptx",
      mime_type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      bytes: 59494,
      version: 1,
      download_url: `/api/v1/artifacts/${jobId}/download`,
      preview_url: `/api/v1/artifacts/${jobId}/preview`,
      thumbnail_url: `/api/v1/artifacts/${jobId}/thumbnail`,
    };
    const run = {
      id: "run-office-local-1",
      session_id: officeSessionId,
      idempotency_key: "k-office-local",
      fingerprint: "f-office-local",
      input: "顺便帮我生成一个PPT在里面",
      user_message_id: "m-u-office",
      retry_of: null,
      runtime_thread_id: "rt-office",
      status: "succeeded",
      output: "已生成 hello-world.pptx，将在你确认后直接保存到本地工作区。",
      error_code: null,
      snapshot: { web_search_enabled: false, model_id: "m1", workspace_id: workspaceId },
      seq: 2,
      execution_ms: 900,
      created_at: nowIso,
      finished_at: nowIso,
    };
    const events = parseTranscriptEvents([
      {
        run_id: run.id,
        seq: 1,
        kind: "tool.completed",
        created_at: nowIso,
        data: {
          tool_call_id: "tc-pptx-1",
          name: "create_presentation",
          category: "tool",
          artifact_job: { job_id: jobId, status: "queued" },
        },
      },
      {
        run_id: run.id,
        seq: 2,
        kind: "message.completed",
        created_at: nowIso,
        data: { text: run.output },
      },
    ]);

    await page.addInitScript(
      ({ wsId, sid }) => {
        window.localStorage.setItem(
          "eap.desktop.session_workspaces.v1",
          JSON.stringify({
            [sid]: {
              mode: "local",
              folderPath: "C:\\Users\\demo\\local-computer-test",
              folderName: "local-computer-test",
              permissionMode: "guarded",
            },
          }),
        );
        const approvalListeners = new Set<(req: unknown) => void>();
        const pendingResolvers = new Map<
          string,
          (decision: { approved: boolean; switchMode?: string }) => void
        >();
        const filesInDir = [
          {
            name: "hello-world.txt",
            relativePath: "hello-world.txt",
            type: "file",
            size: 12,
            mtimeMs: Date.now(),
            ext: ".txt",
          },
        ];

        (window as unknown as Record<string, unknown>).eapDesktop = {
          isDesktop: true,
          platform: "win32",
          capabilities: {
            saveArtifact: true,
            pptxRead: true,
            undoChange: true,
            watchDir: true,
            dropPath: true,
          },
          selectDirectory: async () => ({
            path: "C:\\Users\\demo\\local-computer-test",
            name: "local-computer-test",
          }),
          recentDirectories: async () => [
            {
              path: "C:\\Users\\demo\\local-computer-test",
              name: "local-computer-test",
              exists: true,
            },
          ],
          activateDirectory: async (dirPath: string) => ({
            path: dirPath,
            name: dirPath.split(/[\\/]/).pop() || dirPath,
          }),
          lease: async (dirPath: string, mode: "ask" | "guarded" | "allow") => ({
            workspaceId: wsId,
            root: dirPath,
            name: "local-computer-test",
            mode,
          }),
          updateMode: async (_sid: string, mode: "ask" | "guarded" | "allow") => ({
            ok: true,
            mode,
          }),
          release: async () => undefined,
          clear: async () => undefined,
          respondApproval: async (
            approvalId: string,
            decision: { approved: boolean; switchMode?: string },
          ) => {
            const resolve = pendingResolvers.get(approvalId);
            pendingResolvers.delete(approvalId);
            resolve?.(decision);
            return { resolved: true };
          },
          onApprovalRequest: (cb: (req: unknown) => void) => {
            approvalListeners.add(cb);
            return () => approvalListeners.delete(cb);
          },
          onApprovalDismissed: () => () => {},
          listDir: async () => [...filesInDir],
          readPreview: async () => ({
            kind: "binary",
            relativePath: "hello-world.pptx",
            size: 59494,
            mtimeMs: Date.now(),
            ext: ".pptx",
            message: "二进制文件",
          }),
          revealInFolder: async () => ({ ok: true }),
          openPath: async () => ({ ok: true }),
          saveArtifactToWorkspace: async (params: {
            filename: string;
            sessionId: string;
            artifactId: string;
            mode: string;
            bytes?: number;
            auto?: boolean;
          }) => {
            if (params.auto && params.mode !== "allow") {
              const decision = await new Promise<{ approved: boolean; switchMode?: string }>(
                (resolve) => {
                  const approvalId = `appr-save-${params.artifactId}`;
                  pendingResolvers.set(approvalId, resolve);
                  for (const fn of approvalListeners) {
                    fn({
                      approvalId,
                      sessionId: params.sessionId,
                      runId: "",
                      taskId: params.artifactId,
                      operation: "save_artifact",
                      path: params.filename,
                      artifactBytes: params.bytes,
                      mode: params.mode,
                    });
                  }
                },
              );
              if (!decision.approved) return { saved: false, declined: true };
            }
            if (!filesInDir.some((item) => item.name === params.filename)) {
              filesInDir.push({
                name: params.filename,
                relativePath: params.filename,
                type: "file",
                size: params.bytes ?? 59494,
                mtimeMs: Date.now(),
                ext: ".pptx",
              });
            }
            return { saved: true, relativePath: params.filename, bytes: params.bytes ?? 59494 };
          },
        };
      },
      { wsId: workspaceId, sid: officeSessionId },
    );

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
              name: "通用Agent",
              description: "支持本地工作区",
              published_version: 1,
              ui_components: [],
              web_search_available: true,
              local_workspace_available: true,
              models: [{ id: "m1", name: "deepseek" }],
            },
          ],
        });
      } else if (path.endsWith("/sessions")) {
        await route.fulfill({
          json: [
            {
              id: officeSessionId,
              tenant_id: "t1",
              user_id: "u1",
              thread_id: "t-office",
              title: "生成本地 PPT",
              agent_id: "agent-1",
              status: "regular",
              created_at: nowIso,
              updated_at: nowIso,
            },
          ],
        });
      } else if (path.endsWith(`/sessions/${officeSessionId}/runs`)) {
        await route.fulfill({ json: [run] });
      } else if (path.endsWith(`/sessions/${officeSessionId}/transcript-events`)) {
        await route.fulfill({ json: events });
      } else if (path.endsWith(`/sessions/${officeSessionId}`)) {
        await route.fulfill({
          json: {
            id: officeSessionId,
            tenant_id: "t1",
            user_id: "u1",
            thread_id: "t-office",
            title: "生成本地 PPT",
            agent_id: "agent-1",
            status: "regular",
            created_at: nowIso,
            updated_at: nowIso,
            messages: [
              {
                id: "m-u-office",
                session_id: officeSessionId,
                run_id: run.id,
                role: "user",
                content: run.input,
                status: "complete",
                created_at: nowIso,
              },
              {
                id: "m-a-office",
                session_id: officeSessionId,
                run_id: run.id,
                role: "assistant",
                content: run.output,
                status: "complete",
                created_at: nowIso,
              },
            ],
          },
        });
      } else if (path.endsWith(`/artifacts/jobs/${jobId}`)) {
        await route.fulfill({
          json: {
            id: jobId,
            title: "hello-world.pptx",
            format: "pptx",
            status: "succeeded",
            attempt: 1,
            error_code: null,
            created_at: nowIso,
            finished_at: nowIso,
            artifact,
          },
        });
      } else {
        await route.fulfill({ json: [] });
      }
    });

    await page.goto(`${chatUrl}/?session=${officeSessionId}`);

    // 第二档「写入确认」自动触发底部保存确认卡片
    const approvalCard = page.locator('[data-slot="workspace-approval-card"]');
    await expect(approvalCard).toBeVisible();
    await expect(approvalCard).toContainText("保存文档到工作区");
    await expect(approvalCard).toContainText("hello-world.pptx");
    await expect(approvalCard.getByRole("button", { name: "停止生成" })).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("desktop-artifact-save-approval.png"),
      animations: "disabled",
    });

    // 允许保存后，卡片切换为已保存到工作区，右侧工作区自动出现 hello-world.pptx
    await approvalCard.getByRole("button", { name: "允许本次" }).click();
    await expect(approvalCard).toHaveCount(0);
    const savedBadge = page.locator('[data-slot="artifact-local-saved"]');
    await expect(savedBadge).toBeVisible();
    await expect(savedBadge).toContainText("已保存到工作区 · hello-world.pptx");

    await page.getByRole("button", { name: /打开资料面板/ }).click();
    const explorer = page.locator('[data-slot="local-file-explorer"]');
    await expect(explorer.getByText("hello-world.pptx")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("desktop-artifact-saved.png"),
      animations: "disabled",
    });
  });

  test("旧版桌面壳缺少新桥接能力时显示重启提示且点击保存到工作区给出明确错误", async ({ page }) => {
    const oldSessionId = "77777777-7777-4777-8777-777777777777";
    const jobId = "88888888-8888-4888-8888-888888888888";
    const oldIso = "2026-11-19T00:00:00Z";
    const run = {
      id: "run-old-shell",
      session_id: oldSessionId,
      idempotency_key: "k-old",
      fingerprint: "f-old",
      input: "生成报告",
      user_message_id: "m-u-old",
      retry_of: null,
      runtime_thread_id: "rt-old",
      status: "succeeded",
      output: "报告已生成。",
      error_code: null,
      snapshot: { web_search_enabled: false, model_id: "m1" },
      seq: 2,
      execution_ms: 500,
      created_at: oldIso,
      finished_at: oldIso,
    };
    const events = parseTranscriptEvents([
      {
        run_id: run.id,
        seq: 1,
        kind: "tool.completed",
        created_at: oldIso,
        data: {
          tool_call_id: "tc-old-1",
          name: "create_presentation",
          category: "tool",
          artifact_job: { job_id: jobId, status: "queued" },
        },
      },
      {
        run_id: run.id,
        seq: 2,
        kind: "message.completed",
        created_at: oldIso,
        data: { text: run.output },
      },
    ]);

    await page.addInitScript(
      ({ sid }) => {
        window.localStorage.setItem(
          "eap.desktop.session_workspaces.v1",
          JSON.stringify({
            [sid]: {
              mode: "local",
              folderPath: "C:\\Users\\demo\\old-shell",
              folderName: "old-shell",
              permissionMode: "guarded",
            },
          }),
        );
        // Intentionally omit `capabilities` and `saveArtifactToWorkspace` to simulate an older shell.
        (window as unknown as Record<string, unknown>).eapDesktop = {
          isDesktop: true,
          platform: "win32",
          selectDirectory: async () => ({ path: "C:\\Users\\demo\\old-shell", name: "old-shell" }),
          recentDirectories: async () => [
            { path: "C:\\Users\\demo\\old-shell", name: "old-shell", exists: true },
          ],
          activateDirectory: async (dirPath: string) => ({ path: dirPath, name: "old-shell" }),
          lease: async () => ({
            workspaceId: "33333333-3333-4333-8333-333333333333",
            root: "C:\\Users\\demo\\old-shell",
            name: "old-shell",
            mode: "guarded",
          }),
          updateMode: async () => ({ ok: true, mode: "guarded" }),
          release: async () => undefined,
          clear: async () => undefined,
          respondApproval: async () => ({ resolved: true }),
          onApprovalRequest: () => () => {},
          onApprovalDismissed: () => () => {},
          listDir: async () => [],
          readPreview: async () => ({
            kind: "code",
            relativePath: "a.txt",
            size: 1,
            mtimeMs: 0,
            ext: ".txt",
            content: "a",
          }),
          revealInFolder: async () => ({ ok: true }),
          openPath: async () => ({ ok: true }),
        };
      },
      { sid: oldSessionId },
    );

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
              name: "通用Agent",
              description: "支持本地工作区",
              published_version: 1,
              ui_components: [],
              web_search_available: false,
              local_workspace_available: true,
              models: [{ id: "m1", name: "deepseek" }],
            },
          ],
        });
      } else if (path.endsWith("/sessions")) {
        await route.fulfill({
          json: [
            {
              id: oldSessionId,
              tenant_id: "t1",
              user_id: "u1",
              thread_id: "t-old",
              title: "旧壳检测",
              agent_id: "agent-1",
              status: "regular",
              created_at: oldIso,
              updated_at: oldIso,
            },
          ],
        });
      } else if (path.endsWith(`/sessions/${oldSessionId}/runs`)) {
        await route.fulfill({ json: [run] });
      } else if (path.endsWith(`/sessions/${oldSessionId}/transcript-events`)) {
        await route.fulfill({ json: events });
      } else if (path.endsWith(`/sessions/${oldSessionId}`)) {
        await route.fulfill({
          json: {
            id: oldSessionId,
            tenant_id: "t1",
            user_id: "u1",
            thread_id: "t-old",
            title: "旧壳检测",
            agent_id: "agent-1",
            status: "regular",
            created_at: oldIso,
            updated_at: oldIso,
            messages: [
              {
                id: "m-u-old",
                session_id: oldSessionId,
                run_id: run.id,
                role: "user",
                content: run.input,
                status: "complete",
                created_at: oldIso,
              },
              {
                id: "m-a-old",
                session_id: oldSessionId,
                run_id: run.id,
                role: "assistant",
                content: run.output,
                status: "complete",
                created_at: oldIso,
              },
            ],
          },
        });
      } else if (path.endsWith(`/artifacts/jobs/${jobId}`)) {
        await route.fulfill({
          json: {
            id: jobId,
            title: "report.pptx",
            format: "pptx",
            status: "succeeded",
            attempt: 1,
            error_code: null,
            created_at: oldIso,
            finished_at: oldIso,
            artifact: {
              id: jobId,
              filename: "report.pptx",
              mime_type:
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
              bytes: 20480,
              version: 1,
              download_url: `/api/v1/artifacts/${jobId}/download`,
              preview_url: `/api/v1/artifacts/${jobId}/preview`,
              thumbnail_url: `/api/v1/artifacts/${jobId}/thumbnail`,
            },
          },
        });
      } else {
        await route.fulfill({ json: [] });
      }
    });

    await page.goto(`${chatUrl}/?session=${oldSessionId}`);
    await expect(page.locator('[data-slot="desktop-shell-outdated"]')).toContainText(
      "请重启新版客户端",
    );
    await page.getByRole("button", { name: "保存到工作区" }).click();
    await expect(page.getByText(/请完全退出并启动新版「企好AI」客户端/)).toBeVisible();
  });

  test("桌面端渲染无边框沉浸标题栏、置顶开关、桌面端设置页并隐藏Web下载入口", async ({ page }) => {
    await page.addInitScript(() => {
      let prefs = {
        closeToTray: true,
        globalShortcutEnabled: true,
        globalShortcut: "Alt+Space",
        notificationsEnabled: true,
        alwaysOnTop: false,
        launchAtLogin: false,
        launchAtLoginSupported: true,
        shortcutRegistered: true,
        allowedShortcuts: [
          "Alt+Space",
          "CommandOrControl+Shift+Space",
          "CommandOrControl+Alt+K",
          "Alt+Q",
        ],
        theme: "light",
      };
      const prefListeners = new Set<(next: typeof prefs) => void>();

      (window as unknown as Record<string, unknown>).eapDesktop = {
        isDesktop: true,
        platform: "win32",
        capabilities: {
          saveArtifact: true,
          pptxRead: true,
          undoChange: true,
          watchDir: true,
          dropPath: true,
          projectRules: true,
          updateCheck: true,
          nativeTitlebar: true,
          tray: true,
          globalShortcut: true,
          nativeNotifications: true,
          alwaysOnTop: true,
          taskbarProgress: true,
        },
        getAppInfo: async () => ({ name: "企好AI", version: "0.3.0" }),
        getPreferences: async () => ({ ...prefs }),
        updatePreferences: async (patch: Partial<typeof prefs>) => {
          prefs = { ...prefs, ...patch };
          for (const fn of prefListeners) fn({ ...prefs });
          return { ...prefs };
        },
        onPreferencesChanged: (cb: (next: typeof prefs) => void) => {
          prefListeners.add(cb);
          return () => prefListeners.delete(cb);
        },
        setThemeOverlay: async () => ({ ok: true }),
        setProgressBar: async () => ({ ok: true }),
        notify: async () => ({ shown: true }),
        onFocusComposer: () => () => {},
        onNewChat: () => () => {},
        onOpenSession: () => () => {},
        selectDirectory: async () => ({ path: "C:\\Users\\demo\\财务报表", name: "财务报表" }),
        recentDirectories: async () => [],
        activateDirectory: async (p: string) => ({ path: p, name: "财务报表" }),
        lease: async () => ({
          workspaceId: "ws-1",
          root: "C:\\Users\\demo\\财务报表",
          name: "财务报表",
          mode: "guarded",
        }),
        updateMode: async (_s: string, mode: string) => ({ ok: true, mode }),
        release: async () => {},
        clear: async () => {},
        respondApproval: async () => ({ resolved: true }),
        onApprovalRequest: () => () => {},
        onApprovalDismissed: () => () => {},
        listDir: async () => ({ relativePath: ".", entries: [], truncated: false }),
        readPreview: async () => ({ kind: "binary", message: "unsupported" }),
        revealInFolder: async () => ({ ok: true }),
        openPath: async () => ({ ok: true }),
      };
    });

    await page.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/auth/session")) {
        await route.fulfill({
          json: {
            authenticated: true,
            tenant_id: "t1",
            user_id: "u1",
            username: "dylan",
            display_name: "林总",
          },
        });
      } else if (path.endsWith("/desktop/release")) {
        await route.fulfill({
          json: {
            latest_version: "0.3.0",
            min_version: "0.1.0",
            download_url: "/api/v1/desktop/download/windows",
            filename: "QiHaoAI-Desktop-0.3.0-win-x64.exe",
            file_size_bytes: 137958219,
            release_notes: "无边框沉浸标题栏与托盘常驻",
            platform: "win32",
          },
        });
      } else if (path.endsWith("/agents")) {
        await route.fulfill({
          json: [
            {
              id: "agent-1",
              name: "通用Agent",
              description: "支持本地工作区与联网",
              published_version: 1,
              ui_components: [],
              web_search_available: true,
              local_workspace_available: true,
              models: [{ id: "m1", name: "deepseek" }],
            },
          ],
        });
      } else {
        await route.fulfill({ json: [] });
      }
    });

    await page.goto(chatUrl);
    await expect(page.locator('[data-slot="eap_desktop-titlebar"]')).toBeVisible();
    await expect(page.locator('[data-slot="eap_sidebar-download-desktop"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="eap_web-use-desktop-btn"]')).toHaveCount(0);

    const pinBtn = page.locator('[data-slot="eap_desktop-pin-toggle"]');
    await expect(pinBtn).toHaveAttribute("aria-pressed", "false");
    await pinBtn.click();
    await expect(pinBtn).toHaveAttribute("aria-pressed", "true");

    await page.locator('[data-slot="eap_account-menu-trigger"]').click();
    await page.getByRole("button", { name: "设置" }).click();
    await page.getByRole("tab", { name: "桌面端" }).click();
    await expect(page.locator('[data-slot="eap_desktop-settings-panel"]')).toBeVisible();
    await expect(page.getByText("关闭窗口时最小化到系统托盘")).toBeVisible();
    await expect(page.getByText("Alt + Space")).toBeVisible();
    await expect(page.getByText("已是最新版本")).toBeVisible();
  });
});
