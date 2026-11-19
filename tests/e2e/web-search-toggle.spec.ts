import { expect, test, type Page } from "@playwright/test";
import type { ChatMessage, Run, Session } from "../../apps/chat/src/api";

async function mockChat(page: Page, models?: { id: string; name: string }[]) {
  const sessions: Session[] = [];
  const runs: Run[] = [];
  const requests: {
    key: string;
    body: {
      message: string;
      retry_of: string | null;
      web_search_enabled: boolean;
      model_id?: string;
    };
  }[] = [];
  const replay = new Map<string, Run>();
  const control = { abortNext: false, failRuns: false };
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/auth/session"))
      return route.fulfill({ json: { authenticated: true, user_id: "user", tenant_id: "tenant" } });
    if (path.endsWith("/agents"))
      return route.fulfill({
        json: [
          { id: "web", name: "联网助手", published_version: 1, web_search_available: true, models },
          { id: "ordinary", name: "普通助手", published_version: 1, web_search_available: false },
        ],
      });
    if (path === "/api/v1/sessions") {
      if (request.method() === "POST") {
        const session = {
          id: `session-${sessions.length}`,
          agent_id: (request.postDataJSON() as { agent_id: string }).agent_id,
          title: `对话 ${sessions.length + 1}`,
          updated_at: new Date().toISOString(),
        };
        sessions.push(session);
        return route.fulfill({ status: 201, json: session });
      }
      return route.fulfill({ json: sessions });
    }
    const sessionId = path.split("/")[4];
    if (path.endsWith("/runs")) {
      if (request.method() === "POST") {
        const body = request.postDataJSON() as (typeof requests)[number]["body"];
        const key = request.headers()["idempotency-key"]!;
        requests.push({ body, key });
        let run = replay.get(key);
        if (!run) {
          run = {
            id: `run-${runs.length}`,
            session_id: sessionId!,
            user_message_id: body.retry_of
              ? runs.find((item) => item.id === body.retry_of)!.user_message_id
              : `user-${runs.length}`,
            input: body.message,
            output: control.failRuns ? "部分回答" : `已完成 ${body.message}`,
            status: control.failRuns ? "failed" : "succeeded",
            error_code: control.failRuns ? "model_unavailable" : null,
            seq: 1,
            snapshot: {
              web_search_enabled: body.web_search_enabled,
              ...(body.model_id ? { model_id: body.model_id } : {}),
            },
            created_at: new Date().toISOString(),
            finished_at: new Date().toISOString(),
          };
          runs.push(run);
          replay.set(key, run);
        }
        if (control.abortNext) {
          control.abortNext = false;
          return route.abort("failed");
        }
        return route.fulfill({ status: 202, json: run });
      }
      return route.fulfill({ json: runs.filter((run) => run.session_id === sessionId) });
    }
    if (path.endsWith("/transcript-events")) return route.fulfill({ json: [] });
    if (sessionId) {
      const sessionRuns = runs.filter((run) => run.session_id === sessionId);
      const messages = new Map<string, Pick<ChatMessage, "id" | "role" | "content" | "run_id">>();
      for (const run of sessionRuns) {
        if (!messages.has(run.user_message_id!))
          messages.set(run.user_message_id!, {
            id: run.user_message_id!,
            role: "user",
            content: run.input,
            run_id: run.id,
          });
        messages.set(`answer-${run.id}`, {
          id: `answer-${run.id}`,
          role: "assistant",
          content: run.output,
          run_id: run.id,
        });
      }
      return route.fulfill({
        json: {
          ...sessions.find((session) => session.id === sessionId),
          messages: [...messages.values()],
        },
      });
    }
    return route.fulfill({ json: [] });
  });
  return { sessions, runs, requests, control };
}

test("同一对话可在发送前切换推理模型，刷新后恢复最近使用的模型", async ({ page }) => {
  const { sessions, requests } = await mockChat(page, [
    { id: "first", name: "默认推理模型" },
    { id: "second", name: "另一个推理模型" },
  ]);
  await page.goto("http://127.0.0.1:5174");
  const model = page.getByRole("combobox", { name: "选择推理模型" });
  const input = page.getByRole("textbox", { name: "发送给工作助手" });
  await expect(model).toHaveText("默认推理模型");
  await input.fill("第一轮");
  await input.press("Enter");
  await expect(page.getByText("已完成 第一轮", { exact: true })).toBeVisible();
  const sessionUrl = page.url();
  await model.click();
  await page.getByRole("option", { name: "另一个推理模型" }).click();
  await input.fill("继续追问");
  await input.press("Enter");
  await expect(page.getByText("已完成 继续追问", { exact: true })).toBeVisible();
  expect(requests.map(({ body }) => body.model_id)).toEqual(["first", "second"]);
  expect(sessions).toHaveLength(1);
  expect(page.url()).toBe(sessionUrl);
  await page.reload();
  await expect(model).toHaveText("另一个推理模型");
  await expect(page.getByText("已完成 第一轮", { exact: true })).toBeVisible();
});

test("联网默认关闭，按钮位于输入区左侧，按 Agent 配置启用并随消息提交", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const { requests } = await mockChat(page);
  await page.goto("http://127.0.0.1:5174");
  const search = page.getByRole("button", { name: "联网搜索", exact: true });
  const input = page.getByRole("textbox", { name: "发送给工作助手" });
  await expect(search).toBeEnabled();
  await expect(search).toHaveAttribute("aria-pressed", "false");
  const offStyle = await search.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, color: style.color, border: style.borderColor };
  });
  await page.screenshot({
    path: testInfo.outputPath("web-search-off.png"),
    animations: "disabled",
  });
  await input.fill("普通问答");
  await input.press("Enter");
  await expect(page.getByText("已完成 普通问答", { exact: true })).toBeVisible();
  expect(requests[0]!.body.web_search_enabled).toBe(false);
  await search.focus();
  await page.keyboard.press("Space");
  await expect(search).toHaveAttribute("aria-pressed", "true");
  const onStyle = await search.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, color: style.color, border: style.borderColor };
  });
  expect(onStyle.background).not.toBe(offStyle.background);
  expect(onStyle.color).not.toBe(offStyle.color);
  expect(onStyle.border).not.toBe(offStyle.border);
  await input.fill("查询公开资料");
  const searchBox = await search.boundingBox();
  const sendBox = await page.getByRole("button", { name: "发送消息", exact: true }).boundingBox();
  expect(searchBox!.x + searchBox!.width).toBeLessThan(sendBox!.x);
  await page.screenshot({
    path: testInfo.outputPath("web-search-enabled.png"),
    animations: "disabled",
  });
  await input.press("Enter");
  await expect(page.getByText("已完成 查询公开资料", { exact: true })).toBeVisible();
  expect(requests[1]!.body.web_search_enabled).toBe(true);
  await search.click();
  await input.fill("继续普通问答");
  await input.press("Enter");
  await expect(page.getByText("已完成 继续普通问答", { exact: true })).toBeVisible();
  expect(requests[2]!.body.web_search_enabled).toBe(false);
  await search.click();
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
  await expect(search).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("combobox", { name: "选择 Agent" }).click();
  await page.getByRole("option", { name: /普通助手/ }).click();
  await expect(search).toHaveCount(0);
  await page.getByRole("button", { name: "对话 1", exact: true }).click();
  await expect(search).toBeEnabled();
  await expect(search).toHaveAttribute("aria-pressed", "false");
});

test("请求重发固定原幂等参数，失败运行重试使用当前联网选择", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const { requests, control } = await mockChat(page);
  control.abortNext = true;
  await page.goto("http://127.0.0.1:5174");
  const search = page.getByRole("button", { name: "联网搜索", exact: true });
  const input = page.getByRole("textbox", { name: "发送给工作助手" });
  await expect(search).toBeEnabled();
  await input.fill("断线请求");
  await input.press("Enter");
  await expect(page.getByRole("button", { name: "重试请求", exact: true })).toBeVisible();
  await search.click();
  await page.getByRole("button", { name: "重试请求", exact: true }).click();
  await expect(page.getByText("已完成 断线请求", { exact: true })).toBeVisible();
  expect(requests[1]).toEqual(requests[0]);
  control.failRuns = true;
  await input.fill("失败运行");
  await input.press("Enter");
  await expect(page.getByRole("button", { name: "重试本次问题", exact: true })).toBeVisible();
  expect(requests[2]!.body.web_search_enabled).toBe(true);
  await search.click();
  await page.getByRole("button", { name: "重试本次问题", exact: true }).click();
  await expect.poll(() => requests.length).toBe(4);
  expect(requests[3]!.body).toEqual({
    message: "失败运行",
    retry_of: "run-1",
    web_search_enabled: false,
  });
  expect(requests[3]!.key).not.toBe(requests[2]!.key);
});
