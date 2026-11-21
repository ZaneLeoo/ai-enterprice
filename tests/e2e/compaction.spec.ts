import { expect, test } from "@playwright/test";

const chatUrl = process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174";
const sessionId = "66666666-6666-4666-8666-666666666666";

function makeTurn(index: number) {
  const runId = `run-00000000-0000-4000-8000-00000000000${index}`;
  const created = `2026-11-21T08:0${index}:00Z`;
  const userText = index === 1 ? "立项代号星海-778，预算385万。" : `第 ${index} 轮业务跟进问题`;
  const assistantText =
    index === 1
      ? "已记录项目代号星海-778，总预算 385 万。"
      : `已完成第 ${index} 轮分析，结论已同步。`;
  return {
    runId,
    messages: [
      {
        id: `msg-u-${index}`,
        role: "user",
        content: userText,
        status: "completed",
        run_id: runId,
        created_at: created,
        attachments: [],
      },
      {
        id: `msg-a-${index}`,
        role: "assistant",
        content: assistantText,
        status: "completed",
        run_id: runId,
        created_at: created,
        attachments: [],
      },
    ],
    run: {
      id: runId,
      session_id: sessionId,
      user_message_id: `msg-u-${index}`,
      input: userText,
      output: assistantText,
      status: "succeeded",
      error_code: null,
      seq: 1,
      execution_ms: 420,
      created_at: created,
      finished_at: created,
      snapshot: { model_id: "m-1" },
    },
  };
}

test.describe("V2-05 长对话滚动上下文压缩", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("手动触发压缩后在精确边界渲染可展开摘要分隔线并完整保留原文", async ({ page }) => {
    const turns = [1, 2, 3, 4].map(makeTurn);
    let compactCalls = 0;
    let currentSummary: Record<string, unknown> | null = null;

    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const method = route.request().method();

      if (path.endsWith("/auth/session")) {
        await route.fulfill({
          json: { authenticated: true, tenant_id: "t1", user_id: "u1", display_name: "测试用户" },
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
              thread_id: "t-comp",
              title: "长对话上下文测试",
              agent_id: "agent-1",
              status: "regular",
              created_at: "2026-11-21T08:00:00Z",
              updated_at: "2026-11-21T08:04:00Z",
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
            thread_id: "t-comp",
            title: "长对话上下文测试",
            agent_id: "agent-1",
            status: "regular",
            created_at: "2026-11-21T08:00:00Z",
            updated_at: "2026-11-21T08:04:00Z",
            messages: turns.flatMap((t) => t.messages),
            context_summary: currentSummary,
          },
        });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}/runs`)) {
        await route.fulfill({ json: turns.map((t) => t.run) });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}/transcript-events`)) {
        await route.fulfill({ json: [] });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}/compact`) && method === "POST") {
        compactCalls += 1;
        currentSummary = {
          summary:
            "**已确认的关键事实与数据**\n- 项目代号：星海-778\n- 预算上限：385 万\n\n**已达成结论与决策**\n- 已完成前两轮初步沟通与方案确认。",
          summarized_until_run_id: turns[1]!.runId,
          summarized_turns: 2,
          source_chars: 1680,
          model_name: "deepseek-flash",
          updated_at: "2026-11-21T08:05:00Z",
        };
        await route.fulfill({ status: 200, json: currentSummary });
        return;
      }
      await route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
    });

    await page.goto(`${chatUrl}/?session=${sessionId}`);

    await expect(page.getByText("立项代号星海-778，预算385万。")).toBeVisible();
    await expect(page.getByText("已完成第 4 轮分析，结论已同步。")).toBeVisible();

    const compactButton = page.getByRole("button", { name: "压缩上下文" });
    await expect(compactButton).toBeVisible();
    await expect(compactButton).toBeEnabled();
    await compactButton.click();

    await expect.poll(() => compactCalls).toBe(1);

    const divider = page.locator('[data-slot="eap_context-summary-divider"]');
    await expect(divider).toBeVisible();
    await expect(divider).toContainText("已压缩上方 2 轮对话上下文");

    // 确认分隔线严格位于第 2 轮回答之后、第 3 轮提问之前，且原文完整保留
    const order = await page.evaluate(() => {
      const text = document.body.innerText;
      return {
        turn1: text.indexOf("立项代号星海-778，预算385万。"),
        turn2Reply: text.indexOf("已完成第 2 轮分析，结论已同步。"),
        divider: text.indexOf("已压缩上方 2 轮对话上下文"),
        turn3Ask: text.indexOf("第 3 轮业务跟进问题"),
      };
    });
    expect(order.turn1).toBeGreaterThan(-1);
    expect(order.turn2Reply).toBeGreaterThan(order.turn1);
    expect(order.divider).toBeGreaterThan(order.turn2Reply);
    expect(order.turn3Ask).toBeGreaterThan(order.divider);

    // 点击展开摘要详情
    await divider.getByRole("button").click();
    await expect(divider).toContainText("早期对话压缩摘要");
    await expect(divider).toContainText("星海-778");
    await expect(divider).toContainText("385 万");
    await expect(divider).toContainText("原始对话记录均完整保留");

    // 已经是最新压缩状态（剩余 2 轮），按钮自动禁用避免重复压缩
    await expect(compactButton).toBeDisabled();

    // 刷新页面后摘要分隔线依然从服务端恢复
    await page.reload();
    await expect(page.locator('[data-slot="eap_context-summary-divider"]')).toBeVisible();
    await expect(page.getByText("立项代号星海-778，预算385万。")).toBeVisible();
  });
});
