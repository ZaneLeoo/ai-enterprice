import { expect, test } from "@playwright/test";
import { parseTranscriptEvents } from "@eap/contracts";

const chatUrl = process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174";
const sessionId = "77777777-7777-4777-8777-777777777777";
const pngAttachmentId = "88888888-8888-4888-8888-888888888888";
const csvAttachmentId = "99999999-9999-4999-8999-999999999999";

// 1x1 valid PNG
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test.describe("V2-01 Chat 临时附件上传与截图粘贴", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("纯文本模型直接拦截图片，切换视觉模型后可粘贴截图与上传文档并预览", async ({
    page,
  }, testInfo) => {
    const runBodies: Record<string, unknown>[] = [];
    const uploadedMessages: Record<string, unknown>[] = [];
    const runs: Record<string, unknown>[] = [];
    const events: unknown[] = [];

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
              description: "多模型助手",
              published_version: 1,
              ui_components: [],
              web_search_available: false,
              local_workspace_available: false,
              models: [
                { id: "m-text", name: "deepseek", vision: false },
                { id: "m-vision", name: "Qwen3-VL", vision: true },
              ],
            },
          ],
        });
        return;
      }
      if (path.endsWith("/attachments") && method === "POST") {
        const body = route.request().postDataBuffer()?.toString("utf8") ?? "";
        if (body.includes("scan.pdf")) {
          await route.fulfill({
            status: 422,
            json: {
              error: {
                code: "attachment_scanned_pdf",
                message:
                  "该 PDF 为纯扫描件（未检测到可提取文字），当前版本暂不支持 OCR 识别，请上传文字版 PDF 或截图后切换视觉模型提问。",
                request_id: "req-scan-1",
              },
            },
          });
          return;
        }
        if (body.includes("sales.csv")) {
          await route.fulfill({
            status: 201,
            json: {
              id: csvAttachmentId,
              filename: "sales.csv",
              extension: "csv",
              mime_type: "text/csv",
              bytes: 34,
              kind: "data",
              extracted_chars: 30,
              truncated: false,
              page_count: null,
              width: null,
              height: null,
              download_url: `/api/v1/attachments/${csvAttachmentId}/download`,
              content_url: `/api/v1/attachments/${csvAttachmentId}/content`,
            },
          });
          return;
        }
        await route.fulfill({
          status: 201,
          json: {
            id: pngAttachmentId,
            filename: "shot.png",
            extension: "png",
            mime_type: "image/png",
            bytes: TINY_PNG.length,
            kind: "image",
            extracted_chars: 0,
            truncated: false,
            page_count: null,
            width: 1,
            height: 1,
            download_url: `/api/v1/attachments/${pngAttachmentId}/download`,
            content_url: `/api/v1/attachments/${pngAttachmentId}/content`,
          },
        });
        return;
      }
      if (path.endsWith(`/attachments/${pngAttachmentId}/content`)) {
        await route.fulfill({ status: 200, contentType: "image/png", body: TINY_PNG });
        return;
      }
      if (path.endsWith(`/attachments/${csvAttachmentId}/content`)) {
        await route.fulfill({
          status: 200,
          contentType: "text/csv; charset=utf-8",
          body: "区域,营收\n华东,420\n华南,360\n",
        });
        return;
      }
      if (path.endsWith("/sessions") && method === "POST") {
        await route.fulfill({
          status: 201,
          json: {
            id: sessionId,
            tenant_id: "t1",
            user_id: "u1",
            thread_id: "t-att",
            title: "新对话",
            agent_id: "agent-1",
            status: "regular",
            created_at: "2026-11-21T00:00:00Z",
            updated_at: "2026-11-21T00:00:00Z",
          },
        });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}/runs`) && method === "POST") {
        const payload = route.request().postDataJSON() as Record<string, unknown>;
        runBodies.push(payload);
        const now = "2026-11-21T00:01:00Z";
        const run = {
          id: "run-att-1",
          session_id: sessionId,
          idempotency_key: "k-att-1",
          fingerprint: "f-att-1",
          input: String(payload.message ?? ""),
          user_message_id: "msg-u-1",
          retry_of: null,
          runtime_thread_id: "rt-att-1",
          status: "succeeded",
          output: "已收到截图和 sales.csv：华东 420、华南 360。",
          error_code: null,
          snapshot: {
            web_search_enabled: false,
            model_id: payload.model_id ?? "m-vision",
            attachment_ids: payload.attachment_ids ?? [],
          },
          seq: 1,
          execution_ms: 300,
          created_at: now,
          finished_at: now,
        };
        runs.push(run);
        uploadedMessages.push(
          {
            id: "msg-u-1",
            session_id: sessionId,
            run_id: run.id,
            role: "user",
            content: run.input,
            status: "complete",
            created_at: now,
            attachments: [
              {
                id: pngAttachmentId,
                filename: "shot.png",
                extension: "png",
                mime_type: "image/png",
                bytes: TINY_PNG.length,
                kind: "image",
                extracted_chars: 0,
                truncated: false,
                page_count: null,
                width: 1,
                height: 1,
                download_url: `/api/v1/attachments/${pngAttachmentId}/download`,
                content_url: `/api/v1/attachments/${pngAttachmentId}/content`,
              },
              {
                id: csvAttachmentId,
                filename: "sales.csv",
                extension: "csv",
                mime_type: "text/csv",
                bytes: 34,
                kind: "data",
                extracted_chars: 30,
                truncated: false,
                page_count: null,
                width: null,
                height: null,
                download_url: `/api/v1/attachments/${csvAttachmentId}/download`,
                content_url: `/api/v1/attachments/${csvAttachmentId}/content`,
              },
            ],
          },
          {
            id: "msg-a-1",
            session_id: sessionId,
            run_id: run.id,
            role: "assistant",
            content: run.output,
            status: "complete",
            created_at: "2026-11-21T00:01:02Z",
          },
        );
        events.push(
          ...parseTranscriptEvents([
            {
              run_id: run.id,
              seq: 1,
              kind: "message.completed",
              created_at: "2026-11-21T00:01:02Z",
              data: { text: run.output },
            },
          ]),
        );
        await route.fulfill({ status: 202, json: run });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}`)) {
        await route.fulfill({
          json: {
            id: sessionId,
            tenant_id: "t1",
            user_id: "u1",
            thread_id: "t-att",
            title: "分析附件",
            agent_id: "agent-1",
            status: "regular",
            created_at: "2026-11-21T00:00:00Z",
            updated_at: "2026-11-21T00:01:02Z",
            messages: uploadedMessages,
          },
        });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}/runs`)) {
        await route.fulfill({ json: runs });
        return;
      }
      if (path.endsWith(`/sessions/${sessionId}/transcript-events`)) {
        await route.fulfill({ json: events });
        return;
      }
      await route.fulfill({ json: [] });
    });

    await page.goto(chatUrl);
    await expect(page.getByRole("button", { name: "添加附件" })).toBeVisible();

    // 1. 纯文本模型（deepseek）下直接传图应立即拦截并提示，不自动切模
    const [chooser1] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "添加附件" }).click(),
    ]);
    await chooser1.setFiles({
      name: "shot.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await expect(page.locator('[data-slot="run-notice"]')).toContainText("不支持图片输入");
    await expect(page.getByRole("combobox", { name: "选择推理模型" })).toContainText("deepseek");

    // 2. 上传纯扫描件 PDF 应显示明确中文提示（不含 OCR）
    const [chooserScan] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "添加附件" }).click(),
    ]);
    await chooserScan.setFiles({
      name: "scan.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n%%EOF"),
    });
    await expect(page.locator('[data-slot="run-notice"]')).toContainText("纯扫描件");
    await page.getByRole("button", { name: "移除 scan.pdf" }).click();

    // 3. 切换至视觉模型 Qwen3-VL 后，上传图片 + CSV 文档并发送
    await page.getByRole("combobox", { name: "选择推理模型" }).click();
    await page.getByRole("option", { name: /Qwen3-VL/ }).click();

    const [chooserImg] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "添加附件" }).click(),
    ]);
    await chooserImg.setFiles({
      name: "shot.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    const [chooserCsv] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "添加附件" }).click(),
    ]);
    await chooserCsv.setFiles({
      name: "sales.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("区域,营收\n华东,420\n华南,360\n", "utf-8"),
    });
    await expect(page.locator(".aui-composer-attachments")).toContainText("sales.csv");

    await page.getByLabel("发送给工作助手").fill("帮我核对这张截图和表格");
    await page.getByRole("button", { name: "发送消息" }).click();

    await expect.poll(() => runBodies.length).toBe(1);
    expect(runBodies[0]?.attachment_ids).toEqual([pngAttachmentId, csvAttachmentId]);
    await expect(page.getByText("已收到截图和 sales.csv：华东 420、华南 360。")).toBeVisible();

    // 4. 点击已发送用户消息中的 sales.csv 卡片，可在右侧栏预览原始 CSV 内容
    await page.getByRole("button", { name: "预览 sales.csv" }).click();
    const preview = page.locator('[data-slot="artifact-preview"]');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("华东,420");

    await page.screenshot({
      path: testInfo.outputPath("v2-01-attachments-preview.png"),
      animations: "disabled",
    });
  });
});
