import { expect, test } from "@playwright/test";
import fs from "node:fs";

const chatUrl = process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174";
const adminUrl = process.env.EAP_ADMIN_TEST_URL ?? "http://127.0.0.1:5173";
const sessionId = "77777777-7777-4777-8777-777777777777";

function sseResponse(events: Array<{ event: string; data: unknown }>) {
  return events
    .map(
      (item, index) => `id: ${index + 1}\nevent: ${item.event}\ndata: ${JSON.stringify(item.data)}`,
    )
    .join("\n\n")
    .concat("\n\n");
}

test.describe("V2-07 对话互动体验、导出与后台只读反馈表", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("支持重新生成、编辑并重发、赞踩反馈含原因持久化及全会话导出", async ({ page }) => {
    const runBodies: Array<Record<string, unknown>> = [];
    const feedbackCalls: Array<{ method: string; runId: string; body?: Record<string, unknown> }> =
      [];

    let messages = [
      {
        id: "msg-u-1",
        role: "user",
        content: "请介绍北京",
        status: "completed",
        run_id: "run-1",
        created_at: "2026-11-21T08:00:00Z",
        attachments: [],
      },
      {
        id: "msg-a-1",
        role: "assistant",
        content: "北京是中国的首都，历史文化悠久。",
        status: "completed",
        run_id: "run-1",
        created_at: "2026-11-21T08:00:05Z",
        attachments: [],
      },
      {
        id: "msg-u-2",
        role: "user",
        content: "再介绍上海",
        status: "completed",
        run_id: "run-2",
        created_at: "2026-11-21T08:01:00Z",
        attachments: [],
      },
      {
        id: "msg-a-2",
        role: "assistant",
        content: "旧版上海回答内容。",
        status: "completed",
        run_id: "run-2",
        created_at: "2026-11-21T08:01:05Z",
        attachments: [],
      },
    ];

    let runs = [
      {
        id: "run-1",
        session_id: sessionId,
        user_message_id: "msg-u-1",
        input: "请介绍北京",
        output: "北京是中国的首都，历史文化悠久。",
        status: "succeeded",
        error_code: null,
        seq: 1,
        execution_ms: 210,
        created_at: "2026-11-21T08:00:00Z",
        finished_at: "2026-11-21T08:00:05Z",
        snapshot: { model_id: "m-1" },
      },
      {
        id: "run-2",
        session_id: sessionId,
        user_message_id: "msg-u-2",
        input: "再介绍上海",
        output: "旧版上海回答内容。",
        status: "succeeded",
        error_code: null,
        seq: 1,
        execution_ms: 220,
        created_at: "2026-11-21T08:01:00Z",
        finished_at: "2026-11-21T08:01:05Z",
        snapshot: { model_id: "m-1" },
      },
    ];

    const feedbackByRun: Record<string, Record<string, unknown>> = {};

    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const method = route.request().method();

      if (path.endsWith("/auth/session")) {
        await route.fulfill({
          json: { authenticated: true, tenant_id: "t1", user_id: "u1", display_name: "张明" },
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
              models: [{ id: "m-1", name: "deepseek-flash", vision: true }],
            },
          ],
        });
        return;
      }
      if (path.endsWith("/sessions") && method === "GET") {
        await route.fulfill({
          json: [
            {
              id: sessionId,
              tenant_id: "t1",
              user_id: "u1",
              thread_id: "t-v207",
              title: "城市简介会话",
              agent_id: "agent-1",
              status: "regular",
              created_at: "2026-11-21T08:00:00Z",
              updated_at: "2026-11-21T08:01:05Z",
            },
          ],
        });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}`) && method === "GET") {
        await route.fulfill({
          json: {
            id: sessionId,
            tenant_id: "t1",
            user_id: "u1",
            thread_id: "t-v207",
            title: "城市简介会话",
            agent_id: "agent-1",
            status: "regular",
            created_at: "2026-11-21T08:00:00Z",
            updated_at: "2026-11-21T08:01:05Z",
            messages,
            context_summary: null,
            feedback_by_run: feedbackByRun,
          },
        });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}/runs`) && method === "GET") {
        await route.fulfill({ json: runs });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}/transcript-events`)) {
        await route.fulfill({ json: [] });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}/runs`) && method === "POST") {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        runBodies.push(body);
        if (body.regenerate_run_id === "run-2") {
          const newRun = {
            id: "run-3",
            session_id: sessionId,
            user_message_id: "msg-u-3",
            input: "再介绍上海",
            output: "重新生成的上海回答：国际经济与金融中心。",
            status: "succeeded",
            error_code: null,
            seq: 2,
            execution_ms: 190,
            created_at: "2026-11-21T08:02:00Z",
            finished_at: "2026-11-21T08:02:02Z",
            snapshot: { model_id: "m-1" },
          };
          messages = [
            ...messages.slice(0, 2),
            {
              id: "msg-u-3",
              role: "user",
              content: "再介绍上海",
              status: "completed",
              run_id: "run-3",
              created_at: "2026-11-21T08:02:00Z",
              attachments: [],
            },
            {
              id: "msg-a-3",
              role: "assistant",
              content: "重新生成的上海回答：国际经济与金融中心。",
              status: "completed",
              run_id: "run-3",
              created_at: "2026-11-21T08:02:02Z",
              attachments: [],
            },
          ];
          runs = [runs[0]!, newRun];
          await route.fulfill({ status: 201, json: { ...newRun, status: "running", output: "" } });
          return;
        }
        if (body.edit_message_id === "msg-u-1") {
          const editedInput = String(body.message ?? "");
          const newRun = {
            id: "run-4",
            session_id: sessionId,
            user_message_id: "msg-u-4",
            input: editedInput,
            output: "杭州以西湖风光和数字经济闻名。",
            status: "succeeded",
            error_code: null,
            seq: 2,
            execution_ms: 180,
            created_at: "2026-11-21T08:03:00Z",
            finished_at: "2026-11-21T08:03:02Z",
            snapshot: { model_id: "m-1" },
          };
          messages = [
            {
              id: "msg-u-4",
              role: "user",
              content: editedInput,
              status: "completed",
              run_id: "run-4",
              created_at: "2026-11-21T08:03:00Z",
              attachments: [],
            },
            {
              id: "msg-a-4",
              role: "assistant",
              content: "杭州以西湖风光和数字经济闻名。",
              status: "completed",
              run_id: "run-4",
              created_at: "2026-11-21T08:03:02Z",
              attachments: [],
            },
          ];
          runs = [newRun];
          await route.fulfill({ status: 201, json: { ...newRun, status: "running", output: "" } });
          return;
        }
      }
      if (path.endsWith("/runs/run-3/events")) {
        await route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          body: sseResponse([
            {
              event: "token",
              data: { seq: 1, text: "重新生成的上海回答：国际经济与金融中心。" },
            },
            { event: "run_completed", data: { seq: 2, status: "succeeded" } },
          ]),
        });
        return;
      }
      if (path.endsWith("/runs/run-4/events")) {
        await route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          body: sseResponse([
            { event: "token", data: { seq: 1, text: "杭州以西湖风光和数字经济闻名。" } },
            { event: "run_completed", data: { seq: 2, status: "succeeded" } },
          ]),
        });
        return;
      }
      const feedbackMatch = path.match(/\/runs\/([^/]+)\/feedback$/);
      if (feedbackMatch) {
        const targetRunId = feedbackMatch[1]!;
        if (method === "PUT") {
          const body = route.request().postDataJSON() as Record<string, unknown>;
          feedbackCalls.push({ method, runId: targetRunId, body });
          const view = {
            id: `fb-${targetRunId}`,
            run_id: targetRunId,
            session_id: sessionId,
            rating: body.rating,
            reason: body.reason ?? "",
            comment: body.comment ?? "",
            created_at: "2026-11-21T08:04:00Z",
            updated_at: "2026-11-21T08:04:00Z",
          };
          feedbackByRun[targetRunId] = view;
          await route.fulfill({ status: 200, json: view });
          return;
        }
        if (method === "DELETE") {
          feedbackCalls.push({ method, runId: targetRunId });
          delete feedbackByRun[targetRunId];
          await route.fulfill({ status: 204, body: "" });
          return;
        }
      }

      await route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
    });

    await page.goto(`${chatUrl}/?session=${sessionId}`);
    await expect(page.getByText("旧版上海回答内容。")).toBeVisible();

    // 1. 重新生成最后一条回答
    await page.getByRole("button", { name: "重新生成" }).last().click();
    await expect(page.getByText("重新生成的上海回答：国际经济与金融中心。")).toBeVisible();
    await expect(page.getByText("旧版上海回答内容。")).toHaveCount(0);
    expect(runBodies[0]?.regenerate_run_id).toBe("run-2");

    // 2. 编辑第一条提问并重发 -> 线性回滚后续轮次
    const firstUserMessage = page.locator('[data-slot="aui_user-message-root"]').first();
    await firstUserMessage.hover();
    await firstUserMessage.getByRole("button", { name: "编辑并重发" }).click();
    const editBox = page.getByLabel("编辑历史提问");
    await expect(editBox).toBeVisible();
    await editBox.fill("请介绍杭州");
    await page.getByRole("button", { name: "重新发送" }).click();
    await expect(page.getByText("杭州以西湖风光和数字经济闻名。")).toBeVisible();
    await expect(page.getByText("再介绍上海")).toHaveCount(0);
    expect(runBodies[1]?.edit_message_id).toBe("msg-u-1");
    expect(runBodies[1]?.message).toBe("请介绍杭州");

    // 3. 点踩反馈 + 原因标签 + 补充说明 + 刷新持久化
    const negativeBtn = page.getByRole("button", { name: "需改进" }).last();
    await negativeBtn.click();
    await expect(negativeBtn).toHaveAttribute("data-submitted", "true");
    await expect(page.getByText("已记录「需改进」反馈，可补充具体原因（选填）：")).toBeVisible();
    await page.getByRole("button", { name: "遗漏重点" }).click();
    await page.getByLabel("反馈补充说明").fill("希望补充景点推荐");
    await page.getByRole("button", { name: "提交说明" }).click();
    await expect(page.getByText("已记录「需改进」反馈，可补充具体原因（选填）：")).toHaveCount(0);

    await page.reload();
    await expect(page.getByText("杭州以西湖风光和数字经济闻名。")).toBeVisible();
    await expect(page.getByRole("button", { name: "需改进" }).last()).toHaveAttribute(
      "data-submitted",
      "true",
    );

    // 切换为有帮助，再再次点击取消点赞
    const positiveBtn = page.getByRole("button", { name: "有帮助" }).last();
    await positiveBtn.click();
    await expect(positiveBtn).toHaveAttribute("data-submitted", "true");
    await positiveBtn.click();
    await expect(positiveBtn).not.toHaveAttribute("data-submitted", "true");
    expect(feedbackCalls.map((c) => `${c.method}:${c.runId}:${c.body?.rating ?? ""}`)).toEqual([
      "PUT:run-4:negative",
      "PUT:run-4:negative",
      "PUT:run-4:positive",
      "DELETE:run-4:",
    ]);

    // 4. 整段会话导出菜单（Markdown 下载 + PDF 打印入口）
    await page.getByRole("button", { name: "导出" }).click();
    await expect(page.getByRole("button", { name: "导出为 PDF（打印保存）" })).toBeVisible();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出为 Markdown (.md)" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain("城市简介会话");
    expect(download.suggestedFilename()).toMatch(/\.md$/);
    const savedPath = await download.path();
    expect(savedPath).toBeTruthy();
    const exportedText = fs.readFileSync(savedPath!, "utf-8");
    expect(exportedText).toContain("请介绍杭州");
    expect(exportedText).toContain("杭州以西湖风光和数字经济闻名。");
  });

  test("管理后台回答反馈页只读展示、支持筛选与查看详情抽屉", async ({ page }) => {
    const feedbackItems = [
      {
        id: "fb-1",
        tenant_id: "t-1",
        tenant_name: "企好集团",
        user_id: "u-1",
        username: "zhangming",
        display_name: "张明",
        session_id: "sess-1",
        run_id: "run-1",
        rating: "negative",
        reason: "遗漏重点",
        comment: "希望补充景点推荐",
        agent_id: "agent-1",
        agent_name: "通用Agent",
        model_name: "deepseek-chat",
        prompt_preview: "请介绍杭州",
        reply_preview: "杭州以西湖风光和数字经济闻名。",
        created_at: "2026-11-21T08:04:00Z",
        updated_at: "2026-11-21T08:04:00Z",
      },
      {
        id: "fb-2",
        tenant_id: "t-1",
        tenant_name: "企好集团",
        user_id: "u-2",
        username: "lilei",
        display_name: "李雷",
        session_id: "sess-2",
        run_id: "run-2",
        rating: "positive",
        reason: "",
        comment: "",
        agent_id: "agent-1",
        agent_name: "通用Agent",
        model_name: "deepseek-chat",
        prompt_preview: "总结周报要点",
        reply_preview: "本周已完成核心里程碑验收。",
        created_at: "2026-11-21T08:02:00Z",
        updated_at: "2026-11-21T08:02:00Z",
      },
    ];

    const seenQueries: string[] = [];

    await page.route("**/api/v1/admin/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path.endsWith("/session")) {
        await route.fulfill({ json: { configured: true, username: "admin" } });
        return;
      }
      if (path.endsWith("/identity/organization")) {
        await route.fulfill({ json: { id: "t-1", name: "企好集团", enabled: true } });
        return;
      }
      if (path.endsWith("/identity/tenants")) {
        await route.fulfill({
          json: [{ id: "t-1", code: "default", name: "企好集团", description: "", enabled: true }],
        });
        return;
      }
      if (path.endsWith("/feedback")) {
        seenQueries.push(url.search);
        const rating = url.searchParams.get("rating");
        const filtered = rating
          ? feedbackItems.filter((item) => item.rating === rating)
          : feedbackItems;
        await route.fulfill({
          json: {
            items: filtered,
            total: filtered.length,
            page: 1,
            page_size: 20,
            stats: { total: 2, positive: 1, negative: 1 },
          },
        });
        return;
      }
      await route.fulfill({ json: [] });
    });

    await page.goto(`${adminUrl}/?tab=feedback`);
    await expect(page.getByText("只读质量台账 · 摘要已自动脱敏")).toBeVisible();
    await expect(page.getByRole("button", { name: /全部\s*2/ })).toBeVisible();
    await expect(page.getByText("希望补充景点推荐")).toBeVisible();
    await expect(page.getByText("总结周报要点")).toBeVisible();

    // 快捷筛选：仅看需改进
    await page.getByRole("button", { name: /需改进\s*1/ }).click();
    await expect(page.getByText("总结周报要点")).toHaveCount(0);
    await expect(page.getByText("遗漏重点")).toBeVisible();
    expect(seenQueries.some((q) => q.includes("rating=negative"))).toBe(true);

    // 打开只读详情抽屉
    await page.getByRole("button", { name: "详情" }).first().click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByText("回答反馈详情")).toBeVisible();
    await expect(drawer.getByText("希望补充景点推荐")).toBeVisible();
    await expect(drawer.getByText("run-1")).toBeVisible();
  });
});
