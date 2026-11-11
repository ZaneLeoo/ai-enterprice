import { expect, test, type Page } from "@playwright/test";
import type { GeneratedArtifact } from "../../apps/chat/src/api";
import { previewPdf } from "./fixtures/preview-pdf";

// The headless shell omits PDF support; full Chromium exercises its real viewer.
test.use({ channel: "chromium" });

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
      log.created.push(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      log.revoked.push(url);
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
  const events = [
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
  ];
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

test("文档侧栏与引用互切、键盘调整、关闭回收并保留聊天输入区", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  await page.setViewportSize({ width: 1600, height: 1000 });
  const state = await setup(page);
  await card(page, 0).getByRole("button", { name: "预览", exact: true }).click();
  await expect(preview(page).getByTitle("文档预览：项目周报.docx")).toHaveAttribute(
    "src",
    /^blob:/,
  );
  await expect(
    preview(page).getByRole("link", { name: "下载原文件 项目周报.docx" }),
  ).toHaveAttribute("href", /\/download$/);
  const separator = preview(page).getByRole("separator", { name: "调整文档预览宽度" });
  await separator.focus();
  await page.keyboard.press("End");
  await expect(separator).toHaveAttribute("aria-valuenow", "864");
  await page.keyboard.press("ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", "848");
  await expect(page.getByRole("textbox", { name: "发送给工作助手" })).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() => page.frames().some((frame) => frame.url().startsWith("chrome-extension://")))
    .toBe(true);
  const pdfViewer = page.frames().find((frame) => frame.url().startsWith("chrome-extension://"))!;
  const pageNumber = pdfViewer.locator("viewer-page-selector input");
  await expect(pageNumber).toHaveValue("1");
  await expect(pdfViewer.locator("viewer-page-selector")).toContainText("2");
  await page.screenshot({
    path: testInfo.outputPath("document-sidebar.png"),
    animations: "disabled",
  });
  await pageNumber.fill("2");
  await pageNumber.press("Enter");
  await expect(pageNumber).toHaveValue("2");
  await page.screenshot({
    path: testInfo.outputPath("document-page-two.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "打开引用面板" }).click();
  await expect(preview(page)).toBeHidden();
  await expect(page.getByRole("dialog", { name: "引用详情", exact: true })).toContainText(
    "周报应包含风险。",
  );
  await expect
    .poll(() => urlLog(page))
    .toEqual({ created: [expect.any(String)], revoked: [expect.any(String)] });
  await card(page, 1).getByRole("button", { name: "预览", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(preview(page).getByTitle("文档预览：项目汇报.pptx")).toHaveAttribute(
    "src",
    /^blob:/,
  );
  await preview(page).getByRole("button", { name: "关闭文档预览" }).focus();
  await page.keyboard.press("Escape");
  await expect(preview(page)).toBeHidden();
  await expect(card(page, 1).getByRole("button", { name: "预览", exact: true })).toBeFocused();
  await card(page, 1).getByRole("button", { name: "预览", exact: true }).click();
  await expect.poll(() => state.reads.length).toBe(3);
  await expect(preview(page).locator("iframe")).toBeVisible();
  await page.getByRole("button", { name: "其他会话", exact: true }).click();
  await expect(page).toHaveURL(/session=another-session/);
  await expect(preview(page)).toBeHidden();
  await expect
    .poll(async () => {
      const log = await urlLog(page);
      return log.revoked.length === log.created.length;
    })
    .toBe(true);
  expect(page.context().pages()).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

test("慢预览切换不会回写旧文件，过期、登录失效和无效PDF可重试，退出清空预览", async ({
  page,
}, testInfo) => {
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
  await expect(preview(page).getByTitle("文档预览：项目汇报.pptx")).toHaveAttribute(
    "src",
    /^blob:/,
  );
  release();
  await expect.poll(async () => (await urlLog(page)).created.length).toBe(1);
  await preview(page).getByRole("button", { name: "关闭文档预览" }).click();
  state.status = 404;
  await card(page, 1).getByRole("button", { name: "预览", exact: true }).click();
  await expect(preview(page).getByRole("alert")).toContainText(
    "文件已过期、已删除或当前账号无权查看。",
  );
  await expect(preview(page).locator("iframe")).toHaveCount(0);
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
  await expect(preview(page).locator("iframe")).toBeVisible();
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

test("窄屏沿用官方Sheet，不支持内嵌PDF时提供下载入口", async ({ page }, testInfo) => {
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
  await expect(page.locator('[data-slot="sheet-content"]')).toContainText(
    "当前浏览器不支持内嵌 PDF",
  );
  await expect(preview(page).getByRole("link", { name: "下载 PDF 预览" })).toHaveAttribute(
    "href",
    /^blob:/,
  );
  await preview(page).getByRole("button", { name: "关闭文档预览" }).click();
  await expect(preview(page)).toBeHidden();
  await expect(card(page, 0).getByRole("button", { name: "预览", exact: true })).toBeFocused();
  expect(state.errors).toEqual([]);
});
