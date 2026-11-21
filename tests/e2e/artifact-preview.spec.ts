import { expect, test, type Page } from "@playwright/test";
import type { GeneratedArtifact } from "../../apps/chat/src/api";
import { previewPdf } from "./fixtures/preview-pdf";
import { parseTranscriptEvents } from "@eap/contracts";

type UrlLog = { created: string[]; revoked: string[] };
const files: GeneratedArtifact[] = [
  {
    id: "2451d34f-c94a-4ec0-9f54-d7ba98eeef37",
    filename: "项目周报.docx",
    mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    bytes: 40000,
    version: 1,
    download_url: "/api/v1/artifacts/2451d34f-c94a-4ec0-9f54-d7ba98eeef37/download",
    preview_url: "/api/v1/artifacts/2451d34f-c94a-4ec0-9f54-d7ba98eeef37/preview",
    thumbnail_url: "/api/v1/artifacts/2451d34f-c94a-4ec0-9f54-d7ba98eeef37/thumbnail",
  },
  {
    id: "c527155e-25df-453e-8b95-c666e40480af",
    filename: "项目汇报.pptx",
    mime_type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    bytes: 60000,
    version: 2,
    download_url: "/api/v1/artifacts/c527155e-25df-453e-8b95-c666e40480af/download",
    preview_url: "/api/v1/artifacts/c527155e-25df-453e-8b95-c666e40480af/preview",
    thumbnail_url: "/api/v1/artifacts/c527155e-25df-453e-8b95-c666e40480af/thumbnail",
  },
];

const sourcePath = "/api/v1/knowledge-bases/kb/sources/job/0";
const urlLog = (page: Page) =>
  page.evaluate(() => (window as unknown as { previewUrls: UrlLog }).previewUrls);

async function setup(page: Page) {
  const state = {
    status: 200,
    malformed: false,
    pending: undefined as Promise<void> | undefined,
    reads: [] as string[],
    errors: [] as string[],
  };
  page.on("pageerror", (error) => state.errors.push(error.message));
  await page.addInitScript(() => {
    const log: UrlLog = { created: [], revoked: [] };
    (window as unknown as { previewUrls: UrlLog }).previewUrls = log;
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      if (blob instanceof Blob && blob.type === "application/pdf") log.created.push(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      if (log.created.includes(url)) log.revoked.push(url);
      revoke(url);
    };
  });
  const run = {
    id: "preview-run",
    session_id: "preview-session",
    input: "生成周报与幻灯片",
    output: "文件已生成。",
    status: "succeeded",
    error_code: null,
    created_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
  };
  const events = parseTranscriptEvents(
    [
      ...files.map((artifact, index) => ({
        run_id: run.id,
        seq: index + 1,
        kind: "tool.completed",
        data: {
          tool_call_id: `call-${index}`,
          name: index === 0 ? "create_document" : "create_presentation",
          category: "tool",
          artifact_job: { job_id: artifact.id, status: "queued" },
        },
      })),
      {
        run_id: run.id,
        seq: 3,
        kind: "tool.completed",
        data: {
          tool_call_id: "source",
          name: "knowledge_search",
          category: "tool",
          sources: [{ citation_id: "KB:doc:v1:c0", url: sourcePath, document_title: "周报规范" }],
        },
      },
      { run_id: run.id, seq: 4, kind: "message.completed", data: { text: run.output } },
    ].map((event) => ({ ...event, created_at: run.created_at })),
  );
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const artifact = files.find((file) => path.includes(file.id));
    if (path.endsWith("/preview") && artifact) {
      state.reads.push(artifact.id);
      const pending = state.pending;
      state.pending = undefined;
      if (pending) await pending;
      await route
        .fulfill(
          state.status !== 200
            ? { status: state.status, json: { error: { code: "artifact_not_found" } } }
            : {
                contentType: "application/pdf",
                body: state.malformed ? Buffer.from("invalid PDF") : previewPdf(),
              },
        )
        .catch(() => {});
    } else if (path.includes("/jobs/") && artifact) {
      await route.fulfill({
        json: {
          id: artifact.id,
          title: artifact.filename,
          format: artifact.filename.endsWith("docx") ? "docx" : "pptx",
          status: "succeeded",
          attempt: 1,
          error_code: null,
          artifact,
        },
      });
    } else if (path === sourcePath)
      await route.fulfill({
        json: {
          document_title: "周报规范",
          original_filename: "规范.md",
          document_version: 1,
          ordinal: 0,
          start_char: 0,
          end_char: 9,
          content: "周报应包含风险。",
        },
      });
    else if (path.endsWith("/auth/session"))
      await route.fulfill({
        json: {
          authenticated: true,
          username: "preview-user",
          tenant_id: "tenant",
          user_id: "user",
        },
      });
    else if (path.endsWith("/auth/logout")) await route.fulfill({ status: 204 });
    else if (path === "/api/v1/sessions")
      await route.fulfill({
        json: [
          { id: run.session_id, title: "预览测试", updated_at: run.created_at, agent_id: null },
          { id: "another-session", title: "其他会话", updated_at: run.created_at, agent_id: null },
        ],
      });
    else if (path.endsWith("/another-session"))
      await route.fulfill({ json: { id: "another-session", messages: [] } });
    else if (path.includes("/another-session/")) await route.fulfill({ json: [] });
    else if (path.endsWith("/transcript-events")) await route.fulfill({ json: events });
    else if (path.endsWith("/runs")) await route.fulfill({ json: [run] });
    else if (path.endsWith(`/${run.session_id}`))
      await route.fulfill({
        json: {
          id: run.session_id,
          messages: [{ id: "user", role: "user", content: run.input, run_id: run.id }],
        },
      });
    else await route.fulfill({ json: [] });
  });
  await page.goto(
    `${process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174"}/?session=${run.session_id}`,
  );
  await expect(page.locator('[data-slot="office-artifact"]')).toHaveCount(2);
  return state;
}

const card = (page: Page, index: number) =>
  page.locator('[data-slot="office-artifact"]').nth(index);
const preview = (page: Page) => page.getByRole("dialog", { name: "文档预览", exact: true });

async function expectReader(page: Page) {
  const reader = preview(page).locator("embedpdf-viewer");
  await expect(reader.locator("img").first()).toBeVisible({ timeout: 20000 });
  await expect
    .poll(() =>
      reader
        .locator("img")
        .first()
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect
    .poll(() =>
      reader.evaluate((element) => {
        try {
          return (
            element as unknown as { viewer: { get(name: string): { getPageCount(): number } } }
          ).viewer
            .get("stage")
            .getPageCount();
        } catch {
          return 0;
        }
      }),
    )
    .toBe(2);
  return reader;
}

test("统一资料面板支持文件列表、集成阅读器、引用、放大和阅读位置恢复", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  // This lifecycle check starts and disposes several real WASM readers.
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const state = await setup(page);
  await page.getByRole("button", { name: "打开资料面板" }).click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByRole("tab", { name: "文件 2", exact: true })).toBeVisible();
  await expect(panel.locator('[data-slot="workspace-file-list"]')).toContainText("项目周报.docx");
  await panel.getByRole("button", { name: /项目周报.docx/ }).click();
  const reader = await expectReader(page);
  await expect(
    preview(page).getByRole("link", { name: "下载原文件 项目周报.docx" }),
  ).toHaveAttribute("href", /\/download$/);
  const separator = preview(page).getByRole("separator", { name: "调整资料面板宽度" });
  await separator.focus();
  await page.keyboard.press("End");
  await expect(separator).toHaveAttribute("aria-valuenow", "864");
  await page.keyboard.press("ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", "848");
  await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeInViewport({ ratio: 1 });
  expect(page.frames().some((frame) => frame.url().startsWith("chrome-extension://"))).toBe(false);
  // Navigation uses the real embedded renderer, independent of browser PDF support.
  await reader.getByRole("button", { name: "下一页", exact: true }).click();
  await expect
    .poll(() =>
      reader.evaluate((element) =>
        (
          element as unknown as { viewer: { get(name: string): { getCurrentPageIndex(): number } } }
        ).viewer
          .get("stage")
          .getCurrentPageIndex(),
      ),
    )
    .toBe(1);
  await page.screenshot({
    path: testInfo.outputPath("integrated-reader.png"),
    animations: "disabled",
  });
  await panel.getByRole("button", { name: "展开资料面板" }).click();
  await expect(panel.getByRole("button", { name: "还原资料面板" })).toBeVisible();
  await panel.getByRole("button", { name: "还原资料面板" }).click();
  await panel.getByRole("tab", { name: "引用 1", exact: true }).click();
  await panel.getByRole("button", { name: /周报规范/ }).click();
  await expect(panel).toContainText("周报应包含风险。");
  await expect
    .poll(() => urlLog(page))
    .toEqual({ created: [expect.any(String)], revoked: [expect.any(String)] });
  await panel.getByRole("tab", { name: "文件 2", exact: true }).click();
  await panel.getByRole("button", { name: /项目周报.docx/ }).click();
  const reopened = await expectReader(page);
  await expect
    .poll(() =>
      reopened.evaluate((element) =>
        (
          element as unknown as { viewer: { get(name: string): { getCurrentPageIndex(): number } } }
        ).viewer
          .get("stage")
          .getCurrentPageIndex(),
      ),
    )
    .toBe(1);
  expect(state.reads.length).toBe(2);
  await panel.getByRole("button", { name: "返回文件列表" }).click();
  await expect(panel.locator('[data-slot="workspace-file-list"]')).toContainText("项目汇报.pptx");
  await panel.getByRole("button", { name: "关闭资料面板" }).click();
  await expect(panel).toBeHidden();
  await card(page, 1).getByRole("button", { name: "预览", exact: true }).click();
  await expectReader(page);
  await panel.getByRole("button", { name: "关闭资料面板" }).focus();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(card(page, 1).getByRole("button", { name: "预览", exact: true })).toBeFocused();
  await card(page, 1).getByRole("button", { name: "预览", exact: true }).click();
  await expectReader(page);
  await page.getByRole("button", { name: "其他会话", exact: true }).click();
  await expect(page).toHaveURL(/session=another-session/);
  await expect(panel).toBeHidden();
  await expect
    .poll(async () => {
      const log = await urlLog(page);
      return log.revoked.length === log.created.length;
    })
    .toBe(true);
  expect(state.errors).toEqual([]);
});

test("慢请求切换、撤权和失效登录可重试，关闭和退出销毁阅读器", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  await page.setViewportSize({ width: 1600, height: 1000 });
  const state = await setup(page);
  let release = () => {};
  state.pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await card(page, 0).getByRole("button", { name: "预览", exact: true }).click();
  await expect(preview(page)).toContainText("正在加载文档预览…");
  await expect.poll(() => state.reads.length).toBe(1);
  await card(page, 1).getByRole("button", { name: "预览", exact: true }).click();
  await expectReader(page);
  release();
  await expect.poll(async () => (await urlLog(page)).created.length).toBe(1);
  await preview(page).getByRole("button", { name: "关闭资料面板" }).click();
  state.status = 404;
  await card(page, 1).getByRole("button", { name: "预览", exact: true }).click();
  await expect(preview(page).getByRole("alert")).toContainText(
    "文件已过期、已删除或当前账号无权查看。",
  );
  await expect(preview(page).locator("embedpdf-viewer")).toHaveCount(0);
  state.status = 401;
  await preview(page).getByRole("button", { name: "重新加载" }).click();
  await expect(preview(page).getByRole("alert")).toContainText(
    "登录已失效，请重新登录后查看文件。",
  );
  state.status = 200;
  state.malformed = true;
  await preview(page).getByRole("button", { name: "重新加载" }).click();
  await expect(preview(page).getByRole("alert")).toContainText("预览文件异常");
  state.malformed = false;
  await preview(page).getByRole("button", { name: "重新加载" }).click();
  await expectReader(page);
  await page.getByRole("button", { name: "账户菜单" }).click();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible();
  await expect(preview(page)).toBeHidden();
  await expect
    .poll(async () => {
      const log = await urlLog(page);
      return log.revoked.length === log.created.length;
    })
    .toBe(true);
  expect(state.errors).toEqual([]);
});

test("较窄窗口复用Sheet，浏览器无内置PDF也能阅读，分类可用键盘切换", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "pdfViewerEnabled", {
      get: () => false,
      configurable: true,
    });
  });
  const state = await setup(page);
  await card(page, 0).getByRole("button", { name: "预览", exact: true }).click();
  await expect(page.locator('[data-slot="sheet-content"]')).toBeVisible();
  await expectReader(page);
  await preview(page).getByRole("tab", { name: "文件 2", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "网页 0", exact: true })).toHaveAttribute(
    "data-state",
    "active",
  );
  await expect(page.getByRole("dialog")).toContainText("当前会话还没有网页来源。");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(card(page, 0).getByRole("button", { name: "预览", exact: true })).toBeFocused();
  expect(state.errors).toEqual([]);
});
