import { expect, test } from "@playwright/test";
import type { ArtifactJob } from "../../apps/chat/src/api";

for (const mode of ["complete", "cancel", "revoked"] as const) {
  test(`官方文件卡片：后台任务 ${mode} 与历史恢复`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    const jobId = "85465416-26c4-42c2-8ea7-7cf3f6d2e367";
    const artifactId = "b1395494-fc78-4d41-b797-4dd89c2a3593";
    const run = {
      id: "office-run",
      session_id: "office-session",
      input: "生成一份 Word",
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
      format: "docx",
      status: "executing",
      attempt: 1,
      error_code: null,
      artifact: null,
    };
    const events = [
      {
        run_id: run.id,
        seq: 1,
        kind: "tool.started",
        data: {
          tool_call_id: "office-call",
          name: "create_document",
          display_name: "生成 Word 文档",
          category: "tool",
          args: { title: job.title, instructions: "示例报告" },
        },
      },
      {
        run_id: run.id,
        seq: 2,
        kind: "tool.completed",
        data: {
          tool_call_id: "office-call",
          name: "create_document",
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
        data: { part_id: "answer", text: run.output },
      },
    ];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith(`/jobs/${jobId}/cancel`)) {
        job = { ...job, status: "cancelled" };
        await route.fulfill({ json: job });
      } else if (path.endsWith(`/jobs/${jobId}`)) {
        await route.fulfill(
          revoked
            ? { status: 404, json: { error: { code: "artifact_not_found" } } }
            : { json: job },
        );
      } else if (path.endsWith(`/${artifactId}/download`)) {
        await route.fulfill({
          contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          headers: { "Content-Disposition": 'attachment; filename="report.docx"' },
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
      } else if (path.endsWith("/usage/me")) {
        await route.fulfill({
          json: { available_balance: "100", display_balance: "100.00", status: "ok" },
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
    await page.goto("http://127.0.0.1:5174/?session=office-session");
    const card = page.locator('[data-slot="office-artifact"]');
    await expect(card).toHaveCount(1);
    await expect(card.locator('[data-slot="artifact-card"]')).toContainText("正在生成文件与预览");
    await expect(card.getByRole("link")).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeInViewport({
      ratio: 1,
    });
    if (mode === "cancel") {
      await card.getByRole("button", { name: "取消生成", exact: true }).click();
      await expect(card).toContainText("已取消");
      await expect(card.getByRole("link")).toHaveCount(0);
    } else {
      job = {
        ...job,
        status: "succeeded",
        artifact: {
          id: artifactId,
          filename: "示例生产周报.docx",
          mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          bytes: 40000,
          version: 1,
          download_url: `/api/v1/artifacts/${artifactId}/download`,
          preview_url: `/api/v1/artifacts/${artifactId}/preview`,
          thumbnail_url: `/api/v1/artifacts/${artifactId}/thumbnail`,
        },
      };
      await expect(card.getByRole("link", { name: "下载 示例生产周报.docx" })).toBeVisible({
        timeout: 6000,
      });
      await expect(card.getByRole("link", { name: "预览 PDF" })).toHaveAttribute(
        "href",
        job.artifact!.preview_url,
      );
      await page.reload();
      await expect(card).toHaveCount(1);
      await expect(card).toContainText("DOCX · v1");
      if (mode === "revoked") {
        revoked = true;
        await page.reload();
        await expect(card).toContainText("文件已过期、已删除或当前账号无权访问");
        await expect(card.getByRole("link")).toHaveCount(0);
      } else {
        const download = page.waitForEvent("download");
        await card.getByRole("link", { name: "下载 示例生产周报.docx" }).click();
        expect((await download).suggestedFilename()).toMatch(/\.docx$/);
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
