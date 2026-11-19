import { expect, test } from "@playwright/test";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { parseRunEvent, type RunEvent } from "@eap/contracts";

test("正文在结束前逐步显示，官方引用图标可查看原文并在撤权后拒绝", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const run = {
    id: "stream-source-run",
    session_id: "stream-source-session",
    input: "电脑开不了机怎么办",
    output: "",
    status: "running",
    error_code: null,
    seq: 0,
    created_at: "2026-11-11T00:00:00Z",
    finished_at: null as string | null,
  };
  const source = {
    citation_id: "KB:doc:v2:c0",
    url: "/api/v1/knowledge-bases/kb/sources/job/0",
    document_title: "电脑维修文档",
    document_version: 2,
    ordinal: 0,
  };
  const fullContent =
    "KB-001 电脑无法开机\n" +
    "检查电源线与插座，记录指示灯状态。\n".repeat(150) +
    "原文末尾：拔除外设后重试。";
  const events: RunEvent[] = [];
  let client: ServerResponse | undefined;
  let access: "allowed" | "revoked" | "expired" = "allowed";
  let sourceReads = 0;
  let leakedFavicon = false;
  let sourceMode: "text" | "table" | "image" = "text";
  const imagePath = "/api/v1/knowledge-bases/kb/documents/doc/versions/2/assets/image-1";
  page.on("request", (request) => {
    if (request.url().includes("duckduckgo.com")) leakedFavicon = true;
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const server = createServer((_request, response) => {
    client = response;
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Access-Control-Allow-Origin": "http://127.0.0.1:5174",
      "Access-Control-Allow-Credentials": "true",
    });
    response.write(": connected\n\n");
    for (const event of events)
      response.write(`id: ${event.seq}\nevent: run_event\ndata: ${JSON.stringify(event)}\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  function emit(kind: RunEvent["kind"], data: object) {
    const event = parseRunEvent(
      JSON.stringify({ run_id: run.id, seq: ++run.seq, kind, data, created_at: run.created_at }),
    );
    events.push(event);
    client!.write(`id: ${event.seq}\nevent: run_event\ndata: ${JSON.stringify(event)}\n\n`);
  }
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/session") {
      await route.fulfill({
        json: { authenticated: true, user_id: "tester", tenant_id: "tenant" },
      });
    } else if (path === source.url) {
      sourceReads++;
      await route.fulfill(
        access === "allowed"
          ? {
              json: {
                document_id: "doc",
                document_title: source.document_title,
                original_filename: "电脑维修文档.md",
                document_version: 2,
                ordinal: 0,
                start_char: 0,
                end_char: fullContent.length,
                content:
                  sourceMode === "image"
                    ? "![压力 &#91;A&#93;&#10;沿气路 → 排水阀](image-1)"
                    : sourceMode === "table"
                      ? "| 部件 | 周期 |\n| --- | --- |\n| 排水阀 | 每周 |"
                      : fullContent,
                kind: sourceMode,
                ...(sourceMode === "image" ? { asset_urls: [imagePath], pages: [3] } : {}),
              },
            }
          : {
              status: access === "revoked" ? 404 : 401,
              json: {
                error: {
                  code: access === "revoked" ? "knowledge_source_not_found" : "user_auth_required",
                  message: access === "revoked" ? "来源不可访问或已失效。" : "请先登录工作助手。",
                },
              },
            },
      );
    } else if (path === imagePath) {
      await route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY9kAAAAASUVORK5CYII=",
          "base64",
        ),
      });
    } else if (path.endsWith("/events"))
      await route.fulfill({
        status: 307,
        headers: { Location: `http://127.0.0.1:${port}/events` },
      });
    else if (path.endsWith("/transcript-events")) await route.fulfill({ json: events });
    else if (path.endsWith("/runs")) await route.fulfill({ json: [run] });
    else if (path.endsWith(`/${run.session_id}`))
      await route.fulfill({
        json: {
          id: run.session_id,
          title: "引用详情与流式验证",
          messages: [{ id: "user", role: "user", content: run.input, run_id: run.id }],
        },
      });
    else await route.fulfill({ json: [] });
  });
  try {
    await page.goto(`http://127.0.0.1:5174/?session=${run.session_id}`);
    await expect.poll(() => !!client).toBe(true);
    emit("message.segment.completed", {
      part_id: "model:process",
      text: "核对开机时的供电与指示灯。",
      purpose: "commentary",
      source: "reasoning_summary",
      stage: "before_tool",
    });
    emit("tool.started", {
      tool_call_id: "kb-search",
      category: "tool",
      name: "knowledge_search",
      display_name: "知识检索",
      args: { query: run.input },
    });
    emit("tool.completed", {
      tool_call_id: "kb-search",
      category: "tool",
      name: "knowledge_search",
      display_name: "知识检索",
      duration_ms: 25,
      summary: "检索到电脑维修文档",
      sources: [source, source],
    });
    emit("message.delta", { part_id: "model", text: "先检查电源线" });
    const answer = page.locator('[data-slot="aui_assistant-message-content"]');
    await expect(answer.getByText("先检查电源线", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
    emit("message.delta", { part_id: "model", text: "与插座是否通电。" });
    await expect(answer.getByText("先检查电源线与插座是否通电。", { exact: true })).toBeVisible();
    const incorrectSourceUrl = `https://knowledge${source.url}`;
    const externalUrl = "https://knowledge/api/v1/knowledge-bases/other/sources/job/0";
    const references =
      `\n\n参考：[电脑维修文档](${source.url})\n\n[示意图图片](${imagePath})` +
      `\n\n[查看实物图片](${incorrectSourceUrl})\n\n[外部链接](${externalUrl})`;
    const finalText = `先检查电源线与插座是否通电。${references}`;
    emit("message.delta", { part_id: "model", text: references });
    emit("message.completed", { part_id: "model", text: finalText });
    run.status = "succeeded";
    run.output = finalText;
    run.finished_at = "2026-11-11T00:00:05Z";
    emit("run.finished", { status: "succeeded" });
    const sources = page.locator('[data-slot="knowledge-sources"]');
    await expect(sources.getByRole("link")).toHaveCount(1);
    await expect(sources.locator("svg")).toHaveCount(1);
    await sources.getByRole("link", { name: "查看引用：电脑维修文档 · v2" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("电脑维修文档.md · 版本 2 · 分段 1");
    await expect(dialog.locator('[data-slot="knowledge-source-content"]')).toHaveText(fullContent);
    expect(sourceReads).toBe(1);
    await page.screenshot({
      path: ".local/citation-fix/source-detail.png",
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    // Inline Markdown references use the same official element and detail API.
    await answer.getByRole("link", { name: "查看引用：电脑维修文档", exact: true }).click();
    await expect(dialog).toContainText("原文末尾：拔除外设后重试。");
    expect(sourceReads).toBe(2);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    access = "revoked";
    await sources.getByRole("link").click();
    await expect(dialog.getByRole("alert")).toContainText("此引用已失效，或当前账号没有查看权限。");
    await expect(dialog.locator('[data-slot="knowledge-source-content"]')).toHaveCount(0);
    expect(sourceReads).toBe(3);
    access = "expired";
    await dialog.getByRole("button", { name: "重试" }).click();
    await expect(dialog.getByRole("alert")).toContainText("请先登录工作助手。");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    access = "allowed";
    await page.reload();
    await expect(sources.getByRole("link")).toBeVisible();
    await sources.getByRole("link").click();
    await expect(dialog).toContainText("原文末尾：拔除外设后重试。");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    sourceMode = "table";
    await sources.getByRole("link").click();
    const table = dialog.getByRole("table");
    await expect(table.getByRole("columnheader", { name: "周期" })).toBeVisible();
    await expect(table.getByRole("cell", { name: "每周" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    sourceMode = "image";
    const restoredLink = answer.getByRole("link", { name: "查看引用：查看实物图片" });
    await expect(restoredLink).toHaveAttribute("href", source.url);
    await expect(answer.getByRole("link", { name: "外部链接" })).toHaveAttribute(
      "href",
      externalUrl,
    );
    const chatUrl = page.url();
    await restoredLink.click();
    expect(page.url()).toBe(chatUrl);
    await expect(dialog.locator('[data-slot="knowledge-source-content"]')).toHaveText(
      "压力 [A]\n沿气路 → 排水阀",
    );
    const sourceImage = dialog.getByRole("img", { name: /来源图片/ });
    await expect
      .poll(() => sourceImage.evaluate((node) => (node as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    const sidebarImageTrigger = dialog.getByRole("button", { name: /来源图片/ });
    await sidebarImageTrigger.click();
    const sidebarImagePreview = page.getByRole("dialog", { name: /来源图片/ });
    await expect(sidebarImagePreview.getByRole("img")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sidebarImagePreview).toBeHidden();
    await expect(sidebarImageTrigger).toBeFocused();
    const imageTrigger = answer.getByRole("button", { name: "示意图图片", exact: true });
    const imagePreview = page.getByRole("dialog", { name: "示意图图片", exact: true });
    for (const closeWith of ["button", "escape", "background"]) {
      await imageTrigger.click();
      await expect(imagePreview).toBeVisible();
      await expect
        .poll(() =>
          imagePreview.getByRole("img").evaluate((node) => (node as HTMLImageElement).naturalWidth),
        )
        .toBeGreaterThan(0);
      if (closeWith === "button")
        await imagePreview.getByRole("button", { name: "关闭图片预览" }).click();
      else if (closeWith === "escape") await page.keyboard.press("Escape");
      else await page.locator('[data-slot="dialog-overlay"]').click({ position: { x: 5, y: 5 } });
      await expect(imagePreview).toBeHidden();
      await expect(imageTrigger).toBeFocused();
      await expect(dialog).toContainText("压力 [A]");
      expect(page.url()).toBe(chatUrl);
    }
    expect(leakedFavicon).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
