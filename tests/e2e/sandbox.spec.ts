import { expect, test, type Page } from "@playwright/test";
import { parseTranscriptEvents } from "@eap/contracts";

// Minimal valid 1x1 blue PNG for deterministic browser rendering without network calls.
const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const SAMPLE_CSV = Buffer.from(
  "部门,营收(万元),占比(%)\n研发,180.5,33.06\n销售,240.0,43.96\n运营,125.5,22.99\n",
  "utf-8",
);

const chartId = "11111111-1111-4111-8111-111111111111";
const csvId = "22222222-2222-4222-8222-222222222222";

async function setupSandboxSession(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const run = {
    id: "sandbox-run-1",
    session_id: "sandbox-session-1",
    input: "统计各部门营收并画柱状图，同时导出 CSV",
    output: "已完成各部门营收统计，总计 546.0 万元，详见下方图表与数据文件。",
    status: "succeeded",
    error_code: null,
    created_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
  };

  const receipt = {
    title: "各部门营收统计与绘图",
    ok: true,
    exit_code: 0,
    stdout: "TOTAL: 546.0",
    stderr: "",
    stdout_truncated: false,
    stderr_truncated: false,
    timed_out: false,
    duration_ms: 480,
    files: [
      {
        id: chartId,
        filename: "sales_trend.png",
        extension: "png",
        mime_type: "image/png",
        bytes: SAMPLE_PNG.length,
        kind: "image",
        download_url: `/api/v1/sandbox/files/${chartId}/download`,
        content_url: `/api/v1/sandbox/files/${chartId}/content`,
      },
      {
        id: csvId,
        filename: "summary.csv",
        extension: "csv",
        mime_type: "text/csv",
        bytes: SAMPLE_CSV.length,
        kind: "data",
        download_url: `/api/v1/sandbox/files/${csvId}/download`,
        content_url: `/api/v1/sandbox/files/${csvId}/content`,
      },
    ],
  };

  const events = parseTranscriptEvents(
    [
      {
        run_id: run.id,
        seq: 1,
        kind: "tool.started",
        data: {
          tool_call_id: "call-sb-1",
          name: "run_python",
          category: "tool",
          display_name: "Python 数据分析沙箱",
          args: { title: "各部门营收统计与绘图", code: "print('TOTAL: 546.0')" },
        },
      },
      {
        run_id: run.id,
        seq: 2,
        kind: "tool.completed",
        data: {
          tool_call_id: "call-sb-1",
          name: "run_python",
          category: "tool",
          display_name: "Python 数据分析沙箱",
          duration_ms: 480,
          summary: JSON.stringify(receipt),
          sandbox_execution: receipt,
        },
      },
      {
        run_id: run.id,
        seq: 3,
        kind: "message.completed",
        data: { text: run.output, part_id: "answer" },
      },
      { run_id: run.id, seq: 4, kind: "run.finished", data: { status: "succeeded" } },
    ].map((event) => ({ ...event, created_at: "2026-11-21T00:00:00Z" })),
  );

  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/session") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          authenticated: true,
          tenant_id: "demo-enterprise",
          user_id: "u1",
          username: "dylan",
          display_name: "Dylan",
          roles: ["研发"],
          permissions: [],
        }),
      });
    }
    if (path === "/api/v1/agents") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            id: "agent-1",
            name: "通用Agent",
            description: "数据分析助手",
            published_version: 1,
            ui_components: [],
            web_search_available: false,
            local_workspace_available: false,
            models: [{ id: "m1", name: "deepseek" }],
          },
        ]),
      });
    }
    if (path === "/api/v1/sessions") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            id: run.session_id,
            tenant_id: "demo-enterprise",
            user_id: "u1",
            thread_id: "thread-1",
            title: "各部门营收统计",
            agent_id: "agent-1",
            created_at: run.created_at,
            updated_at: run.finished_at,
            archived_at: null,
            status: "regular",
          },
        ]),
      });
    }
    if (path === `/api/v1/sessions/${run.session_id}`) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: run.session_id,
          tenant_id: "demo-enterprise",
          user_id: "u1",
          thread_id: "thread-1",
          title: "各部门营收统计",
          agent_id: "agent-1",
          created_at: run.created_at,
          updated_at: run.finished_at,
          archived_at: null,
          status: "regular",
          messages: [
            {
              id: "m-user",
              session_id: run.session_id,
              run_id: run.id,
              role: "user",
              content: run.input,
              status: "completed",
              created_at: run.created_at,
            },
            {
              id: "m-assistant",
              session_id: run.session_id,
              run_id: run.id,
              role: "assistant",
              content: run.output,
              status: "completed",
              created_at: run.finished_at,
            },
          ],
        }),
      });
    }
    if (path === `/api/v1/sessions/${run.session_id}/runs`) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([run]),
      });
    }
    if (path === `/api/v1/sessions/${run.session_id}/transcript-events`) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(events),
      });
    }
    if (path === `/api/v1/sandbox/files/${chartId}/content`) {
      return route.fulfill({
        status: 200,
        contentType: "image/png",
        headers: { "Cache-Control": "no-store" },
        body: SAMPLE_PNG,
      });
    }
    if (path === `/api/v1/sandbox/files/${csvId}/content`) {
      return route.fulfill({
        status: 200,
        contentType: "text/csv; charset=utf-8",
        headers: { "Cache-Control": "no-store" },
        body: SAMPLE_CSV,
      });
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });

  return { errors };
}

test("Python 沙箱产出图表与数据文件可在正文展示并在右侧面板预览", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "桌面业务视图测试");
  const { errors } = await setupSandboxSession(page);

  await page.goto("http://127.0.0.1:5174/");
  await page.getByRole("button", { name: "各部门营收统计", exact: true }).click();

  await expect(page.locator('[data-slot="sandbox-image-card"]')).toBeVisible();
  await expect(page.locator('[data-slot="sandbox-file-card"]')).toBeVisible();
  await expect(page.getByText("sales_trend.png")).toBeVisible();
  await expect(page.getByText("summary.csv")).toBeVisible();

  // 点击 CSV 文件卡片上的「预览」，验证右侧资料面板直接展示 CSV 文本内容
  await page
    .locator('[data-slot="sandbox-file-card"]')
    .getByRole("button", { name: "预览" })
    .click();
  await expect(page.locator('[data-slot="artifact-preview"]')).toBeVisible();
  await expect(page.locator('[data-slot="artifact-preview"]')).toContainText("研发,180.5,33.06");

  // 返回文件列表并验证两项沙箱产出均已登记
  await page.getByRole("button", { name: "返回文件列表" }).click();
  await expect(page.locator('[data-slot="workspace-file-list"]')).toContainText("sales_trend.png");
  await expect(page.locator('[data-slot="workspace-file-list"]')).toContainText("summary.csv");

  // 点击侧栏图片条目，验证图片预览加载正常
  await page
    .locator('[data-slot="workspace-file-list"]')
    .getByRole("button", { name: /sales_trend\.png/ })
    .click();
  await expect(page.locator('[data-slot="artifact-preview"] img')).toBeVisible();

  expect(errors).toEqual([]);
});
