import { expect, test } from "@playwright/test";
import type { ArtifactJob } from "../../apps/chat/src/api";
import { previewPdf } from "./fixtures/preview-pdf";

test.use({ channel: "chromium" });

const cases = [
  {
    mode: "complete",
    format: "docx",
    tool: "create_document",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  {
    mode: "complete",
    format: "xlsx",
    tool: "create_spreadsheet",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  {
    mode: "complete",
    format: "pptx",
    tool: "create_presentation",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  },
  {
    mode: "cancel",
    format: "docx",
    tool: "create_document",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  {
    mode: "revoked",
    format: "docx",
    tool: "create_document",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  {
    mode: "failed",
    format: "docx",
    tool: "create_document",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  {
    mode: "cancel-recovery",
    format: "docx",
    tool: "create_document",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
] as const;
for (const { mode, format, tool, mime } of cases) {
  test(`官方文件卡片：${format} 后台任务 ${mode} 与历史恢复`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    test.slow();
    const jobId = "85465416-26c4-42c2-8ea7-7cf3f6d2e367";
    const artifactId = "b1395494-fc78-4d41-b797-4dd89c2a3593";
    const run = {
      id: "office-run",
      session_id: "office-session",
      input: `生成一份 ${format.toUpperCase()} 文件`,
      output: "文件任务已受理，请在卡片查看进度。",
      status: "succeeded",
      error_code: null,
      seq: 3,
      created_at: new Date().toISOString(),
      finished_at: new Date().toISOString(),
    };
    let revoked = false;
    let job: ArtifactJob = {
      id: jobId,
      title: "示例生产周报",
      format,
      status: "generating",
      attempt: 1,
      error_code: null,
      artifact: null,
      created_at: new Date(Date.now() - 12000).toISOString(),
      finished_at: null,
    };
    const events = [
      {
        run_id: run.id,
        seq: 1,
        kind: "tool.started",
        created_at: "2026-11-21T00:00:00Z",
        data: {
          tool_call_id: "office-call",
          name: tool,
          display_name: "生成 Word 文档",
          category: "tool",
          args: { title: job.title, instructions: "示例报告" },
        },
      },
      {
        run_id: run.id,
        seq: 2,
        kind: "tool.completed",
        created_at: "2026-11-21T00:00:01Z",
        data: {
          tool_call_id: "office-call",
          name: tool,
          display_name: "生成 Word 文档",
          category: "tool",
          artifact_job: { job_id: jobId, status: "queued" },
          summary: JSON.stringify({ job_id: jobId, status: "queued" }),
          duration_ms: 20,
        },
      },
      {
        run_id: run.id,
        seq: 3,
        kind: "message.completed",
        created_at: "2026-11-21T00:00:02Z",
        data: { part_id: "answer", text: run.output },
      },
      {
        run_id: run.id,
        seq: 4,
        kind: "tool.completed",
        created_at: "2026-11-21T00:00:03Z",
        data: {
          tool_call_id: "different-call-same-file",
          name: tool,
          category: "tool",
          artifact_job: { job_id: jobId, status: "queued" },
          summary: JSON.stringify({ job_id: jobId, status: "queued" }),
        },
      },
    ];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith(`/jobs/${jobId}/cancel`)) {
        if (mode === "cancel-recovery") {
          job = { ...job, status: "cancelling" };
          await route.fulfill({
            status: 503,
            json: { error: { code: "artifact_cancel_unavailable" } },
          });
        } else {
          job = { ...job, status: "cancelled" };
          await route.fulfill({ json: job });
        }
      } else if (path.endsWith(`/jobs/${jobId}`)) {
        await route.fulfill(
          revoked
            ? {
                status: 404,
                json: {
                  error: {
                    code: "artifact_not_found",
                    message: "文件已过期、已删除或当前账号无权访问。",
                    request_id: "req-revoked",
                  },
                },
              }
            : { json: job },
        );
      } else if (path.endsWith(`/${artifactId}/preview`)) {
        await route.fulfill({ contentType: "application/pdf", body: previewPdf() });
      } else if (path.endsWith(`/${artifactId}/download`)) {
        await route.fulfill({
          contentType: mime,
          headers: { "Content-Disposition": `attachment; filename="report.${format}"` },
          body: "PK-ui-test-only",
        });
      } else if (path.endsWith("/auth/session")) {
        await route.fulfill({
          json: {
            authenticated: true,
            username: "office-user",
            user_id: "user",
            tenant_id: "tenant",
          },
        });
      } else if (path.endsWith("/transcript-events")) await route.fulfill({ json: events });
      else if (path.endsWith("/runs")) await route.fulfill({ json: [run] });
      else if (path.endsWith("/office-session"))
        await route.fulfill({
          json: {
            id: run.session_id,
            title: "文件测试",
            messages: [{ id: "user", role: "user", content: run.input, run_id: run.id }],
          },
        });
      else if (path.endsWith("/events"))
        await route.fulfill({ contentType: "text/event-stream", body: ": keepalive\n\n" });
      else await route.fulfill({ json: [] });
    });
    await page.goto(
      `${process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174"}/?session=office-session`,
    );
    const card = page.locator('[data-slot="office-artifact"]');
    const banner = card.locator('[data-slot="office-creating-visual"]');
    await expect(card).toHaveCount(1, { timeout: 15000 });
    await expect(card.locator('[data-slot="artifact-card"]')).toContainText("正在生成内容");
    await expect(card).toContainText("已用时");
    await expect(banner).toHaveCount(1);
    await expect(banner).toHaveAttribute("data-format", format);
    await expect(banner).toHaveAttribute("data-state", "creating");
    await expect(banner.locator("svg").first()).toBeVisible();
    await expect(page.locator('[data-slot="run-activity"]')).toHaveAttribute(
      "data-status",
      "running",
    );
    await expect(page.locator('[data-slot="run-activity"]')).toContainText(
      "回答已结束 · 1 个文件生成中",
    );
    await expect(card.getByRole("progressbar")).toHaveAttribute(
      "aria-valuetext",
      `${format.toUpperCase()} · 正在生成内容`,
    );
    await page.screenshot({
      path: testInfo.outputPath("office-generating.png"),
      animations: "disabled",
      fullPage: true,
    });
    await expect(card.getByRole("link")).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeInViewport({
      ratio: 1,
    });
    if (mode === "cancel" || mode === "cancel-recovery") {
      await card.getByRole("button", { name: "取消生成", exact: true }).click();
      if (mode === "cancel-recovery") {
        await expect(card).toContainText("尚未确认任务停止");
        job = { ...job, status: "cancelled", finished_at: new Date().toISOString() };
      }
      await expect(card).toContainText("已取消");
      await expect(card).not.toContainText("尚未确认任务停止");
      await expect(card.getByRole("link")).toHaveCount(0);
      await expect(page.locator('[data-slot="run-activity"]')).toHaveAttribute(
        "data-status",
        "cancelled",
      );
    } else if (mode === "failed") {
      job = {
        ...job,
        status: "failed",
        error_code: "artifact_timeout",
        finished_at: new Date().toISOString(),
      };
      await expect(card).toContainText("生成失败", { timeout: 6000 });
      await expect(page.locator('[data-slot="run-activity"]')).toHaveAttribute(
        "data-status",
        "error",
      );
      await expect(card.getByRole("link")).toHaveCount(0);
    } else {
      job = { ...job, status: "executing" };
      await expect(card).toContainText("正在制作文件与预览", { timeout: 6000 });
      await expect(card.getByRole("progressbar")).toHaveAttribute(
        "aria-valuetext",
        `${format.toUpperCase()} · 正在制作文件`,
      );
      job = { ...job, status: "validating" };
      await expect(card).toContainText("正在检查并保存文件", { timeout: 6000 });
      await expect(card.getByRole("progressbar")).toHaveAttribute(
        "aria-valuetext",
        `${format.toUpperCase()} · 正在检查保存`,
      );
      job = {
        ...job,
        status: "succeeded",
        finished_at: new Date().toISOString(),
        artifact: {
          id: artifactId,
          filename: `示例生产周报.${format}`,
          mime_type: mime,
          bytes: 40000,
          version: 1,
          download_url: `/api/v1/artifacts/${artifactId}/download`,
          preview_url: `/api/v1/artifacts/${artifactId}/preview`,
          thumbnail_url: `/api/v1/artifacts/${artifactId}/thumbnail`,
        },
      };
      await expect(card.getByRole("link", { name: `下载 示例生产周报.${format}` })).toBeVisible({
        timeout: 6000,
      });
      await expect(card.getByRole("progressbar")).toHaveCount(0);
      await expect(card.getByRole("button", { name: "预览", exact: true })).toBeVisible();
      await expect(banner).toHaveAttribute("data-state", "completed");
      await expect(card.getByRole("link", { name: "下载 PDF 示例生产周报.pdf" })).toBeVisible();
      await expect(page.locator('[data-slot="run-activity"]')).toHaveAttribute(
        "data-status",
        "complete",
      );
      await card.getByRole("button", { name: "预览", exact: true }).click();
      const preview = page.getByRole("dialog", { name: "文档预览", exact: true });
      await expect(preview).toContainText(`示例生产周报.${format}`);
      const reader = preview.locator("embedpdf-viewer");
      await expect(reader.locator("img").first()).toBeVisible({ timeout: 15000 });
      await expect
        .poll(() =>
          reader
            .locator("img")
            .first()
            .evaluate((image) => (image as HTMLImageElement).naturalWidth),
        )
        .toBeGreaterThan(0);
      await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeInViewport({
        ratio: 1,
      });
      await preview.getByRole("button", { name: "关闭资料面板" }).click();
      await expect(preview).toBeHidden();
      await expect(card.getByRole("button", { name: "预览", exact: true })).toBeFocused();
      await page.reload();
      await expect(card).toHaveCount(1, { timeout: 15000 });
      await expect(card).toContainText(`${format.toUpperCase()} · 已生成`);
      if (mode === "revoked") {
        revoked = true;
        await page.reload();
        await expect(card).toContainText("文件已过期、已删除或当前账号无权访问");
        await expect(card.getByRole("link")).toHaveCount(0);
      } else {
        const download = page.waitForEvent("download");
        await card.getByRole("link", { name: `下载 示例生产周报.${format}` }).click();
        expect((await download).suggestedFilename()).toMatch(new RegExp(`\\.${format}$`));
      }
    }
    await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeInViewport({
      ratio: 1,
    });
    expect(errors).toEqual([]);
    await page.screenshot({
      path: testInfo.outputPath(`office-${mode}.png`),
      animations: "disabled",
      fullPage: true,
    });
  });
}
