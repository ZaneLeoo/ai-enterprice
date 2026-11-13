import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const credentialsPath = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialsPath)
  throw new Error("Run scripts/verify-control-browser.ps1 for an isolated API.");
const credentials = JSON.parse(readFileSync(credentialsPath, "utf8")) as {
  username: string;
  password: string;
};
const skillZip = join(dirname(credentialsPath), "skill.zip");
const confirmName = /确\s*定$/;

async function selectOption(page: Page, label: string, text: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.locator(".ant-select-dropdown:visible").getByText(text, { exact: true }).click();
  await page.keyboard.press("Escape");
}

test("后台配置与版本管理 → 官方选择器 → 已发布 Agent 真实运行", async ({
  page,
  context,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await expect(page.getByText("资源管理", { exact: true }).last()).toBeVisible();

  await page.getByRole("button", { name: "新建模型", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("名称", { exact: true }).fill("浏览器临时模型");
  await dialog.getByLabel("API 地址").fill("https://api.deepseek.com");
  await dialog.getByLabel("模型 ID").fill("offline-browser-test");
  await dialog.getByLabel("API Key").fill("offline-browser-secret");
  await dialog.getByRole("button", { name: confirmName }).click();
  let row = page.getByRole("row").filter({ hasText: "浏览器临时模型" });
  await expect(row).toBeVisible();
  await row.getByRole("switch").click();
  await expect(row.getByRole("switch")).not.toBeChecked();
  await row.getByRole("button", { name: /^编\s*辑$/ }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("API Key")).toHaveValue("");
  await dialog.getByLabel("模型 ID").fill("offline-browser-v2");
  await dialog.getByRole("button", { name: confirmName }).click();
  await expect(row).toContainText("offline-browser-v2");
  await row.getByRole("button", { name: /^删\s*除$/ }).click();
  await page.getByRole("button", { name: confirmName }).last().click();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "导入本机模型" }).click();
  row = page.getByRole("row").filter({ hasText: "本机 ·" });
  await expect(row).toBeVisible();
  const modelsResponse = await page.request.get("http://127.0.0.1:5173/api/v1/admin/models");
  const models = (await modelsResponse.json()) as { display_name: string }[];
  const modelName = models.find((m) => m.display_name.startsWith("本机 ·"))!.display_name;
  await row.getByRole("button", { name: "测试连接" }).click();
  await expect(page.getByText("模型连接成功", { exact: true })).toBeVisible({ timeout: 15000 });

  await page.getByRole("tab", { name: "MCP Servers", exact: true }).click();
  await page
    .getByRole("article", { name: "Mock MES", exact: true })
    .getByRole("button", { name: "Mock MES 更多操作", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "刷新工具", exact: true }).click();
  const changesDrawer = page.getByRole("dialog", { name: "Mock MES · 变化与影响" });
  await expect(changesDrawer).toBeVisible();
  const confirmVersionBtn = changesDrawer.getByRole("button", { name: "确认版本", exact: true });
  if (await confirmVersionBtn.isVisible()) {
    await confirmVersionBtn.click();
    await page.getByRole("button", { name: confirmName }).last().click();
  }
  await expect(changesDrawer.getByText("没有待确认变化", { exact: true })).toBeVisible();
  await changesDrawer.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(changesDrawer).not.toBeVisible();
  await page.getByRole("tab", { name: "Tool Registry", exact: true }).click();
  await page.getByLabel("搜索工具", { exact: true }).fill("calculator");
  await page.getByLabel("搜索工具", { exact: true }).press("Enter");
  row = page.getByRole("article", { name: "计算器", exact: true });
  await row.getByRole("switch").click();
  await expect(row.getByRole("switch")).not.toBeChecked();
  await row.getByRole("switch").click();
  await expect(row.getByRole("switch")).toBeChecked();

  await page.getByRole("tab", { name: "Skills", exact: true }).click();
  await page.getByRole("button", { name: "上传 Skill ZIP" }).click();
  dialog = page.getByRole("dialog");
  await dialog.locator('input[type="file"]').setInputFiles(skillZip);
  await selectOption(page, "引用工具与版本", "计算器 · v1");
  await dialog.getByRole("button", { name: confirmName }).click();
  await expect(page.getByRole("article", { name: "browser-skill", exact: true })).toBeVisible();
  await page
    .getByRole("article", { name: "browser-skill", exact: true })
    .getByRole("button", { name: "文档与版本" })
    .click();
  await expect(page.getByRole("textbox", { name: "SKILL.md", exact: true })).toHaveValue(
    /Browser acceptance/,
  );
  await page.getByRole("tab", { name: "references/check.txt", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "references/check.txt", exact: true }),
  ).toHaveValue("browser-reference-verified");
  await page.getByRole("button", { name: "关闭", exact: true }).click();

  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await page.getByRole("button", { name: "新建 Agent", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("名称", { exact: true }).fill("浏览器验收助手");
  await dialog
    .getByLabel("提示词", { exact: true })
    .fill("你是工单助手。按需调用工具，说明 Mock 数据来源。");
  await selectOption(page, "模型", modelName);
  await selectOption(page, "工具与版本", "计算器 · v1");
  await selectOption(page, "工具与版本", "查询模拟工单 · v1");
  await selectOption(page, "Skills 与版本", "browser-skill · v1");
  await dialog.getByRole("button", { name: /保存草稿$/ }).click();
  row = page.getByRole("article", { name: "浏览器验收助手", exact: true });
  await expect(row).toContainText("草稿");
  await row.getByRole("button", { name: "打开 浏览器验收助手", exact: true }).click();
  await page.getByRole("button", { name: "发布更新", exact: true }).click();
  await expect(row.getByText("草稿", { exact: true })).toHaveCount(0);
  await row.getByRole("button", { name: "打开 浏览器验收助手", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("提示词", { exact: true })
    .fill("你是第二版助手，使用工具查询并说明 Mock 来源。");
  await dialog.getByRole("button", { name: /保存草稿$/ }).click();
  await row.getByRole("button", { name: "打开 浏览器验收助手", exact: true }).click();
  await page.getByRole("button", { name: "发布更新", exact: true }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "打开 浏览器验收助手", exact: true }).click();
  await page.getByRole("button", { name: "版本历史", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: /发布历史/ });
  await expect(drawer.getByRole("row")).toHaveCount(3);
  await drawer
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name: "切换至此版本" }) })
    .getByRole("button", { name: "切换至此版本" })
    .click();
  await page.getByRole("button", { name: confirmName }).last().click();
  await expect(drawer.getByText("当前生效", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(drawer).not.toBeVisible();
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(row).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("admin-agents.png"),
    fullPage: true,
    animations: "disabled",
  });

  const agentRows = await page.request.get("http://127.0.0.1:5173/api/v1/admin/agents");
  const selectedAgent = (
    (await agentRows.json()) as {
      id: string;
      draft: { name: string; tools: { id: string }[]; skills: { id: string }[] };
    }[]
  ).find((item) => item.draft.name === "浏览器验收助手")!;
  const userResponse = await page.request.post(
    "http://127.0.0.1:5173/api/v1/admin/identity/users",
    {
      data: {
        username: "browser-chat-reader",
        display_name: "浏览器验收用户",
        password: credentials.password,
      },
    },
  );
  expect(userResponse.ok()).toBeTruthy();
  const user = (await userResponse.json()) as { id: string };
  const roleResponse = await page.request.post(
    "http://127.0.0.1:5173/api/v1/admin/identity/roles",
    {
      data: {
        name: "浏览器运行角色",
        permissions: ["chat.use", "agent.use"],
        agent_ids: [selectedAgent.id],
      },
    },
  );
  expect(roleResponse.ok()).toBeTruthy();
  const role = (await roleResponse.json()) as { id: string };
  expect(
    (
      await page.request.put(`http://127.0.0.1:5173/api/v1/admin/identity/users/${user.id}/roles`, {
        data: { role_ids: [role.id] },
      })
    ).ok(),
  ).toBeTruthy();

  const chat = await context.newPage();
  chat.on("pageerror", (error) => errors.push(error.message));
  await chat.goto("http://127.0.0.1:5174");
  await chat.getByRole("textbox", { name: "用户名", exact: true }).fill("browser-chat-reader");
  await chat.getByLabel("密码", { exact: true }).fill(credentials.password);
  await chat.getByRole("button", { name: "登录", exact: true }).click();
  const selector = chat.getByRole("combobox", { name: "选择 Agent", exact: true });
  await selector.click();
  await chat.getByPlaceholder("Search models...").fill("浏览器验收");
  await chat.getByRole("option", { name: /浏览器验收助手/ }).click();
  await expect(selector).toContainText("浏览器验收助手");
  await expect(chat.locator('[data-slot="model-selector-content"]')).toHaveCount(0);
  await chat.screenshot({
    path: testInfo.outputPath("official-agent-selector.png"),
    fullPage: true,
    animations: "disabled",
  });
  await chat
    .getByRole("textbox", { name: "发送给工作助手" })
    .fill("调用工具查询 WO-20261106-001，回答进度与来源。");
  await chat.getByRole("textbox", { name: "发送给工作助手" }).press("Enter");
  await expect(chat).toHaveURL(/session=/);
  await expect(chat.locator('[data-slot="aui_assistant-message-root"]')).toContainText("64", {
    timeout: 60000,
  });
  await expect(chat.getByRole("button", { name: "停止生成" })).toHaveCount(0, { timeout: 60000 });
  await chat.reload();
  await expect(selector).toContainText("浏览器验收助手");
  await expect(selector).toBeDisabled();
  await chat.getByRole("button", { name: "新建对话", exact: true }).click();
  await expect(chat).not.toHaveURL(/session=/);
  await expect(selector).toBeEnabled();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page.getByRole("button", { name: /^登\s*录$/ })).toBeVisible();
  expect(errors).toEqual([]);
});
