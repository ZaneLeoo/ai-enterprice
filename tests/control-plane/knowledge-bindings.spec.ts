import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const credentialFile = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialFile)
  throw new Error("Run scripts/verify-control-browser.ps1 -Spec knowledge-bindings.spec.ts");
const credentials = JSON.parse(readFileSync(credentialFile, "utf8")) as {
  username: string;
  password: string;
};
const api = "http://127.0.0.1:5173/api/v1/admin";
const knowledgeTool = "mcp:knowledge:knowledge_search";

test("知识库自动关联工具；受限未授权提示与授权保存即时更新", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await expect(page.getByRole("tab", { name: "知识库", exact: true })).toBeVisible();

  const kbResponse = await page.request.post(`${api}/knowledge-bases`, {
    data: { name: "知识库自动关联回归", indexing_technique: "economical" },
  });
  expect(kbResponse.status()).toBe(201);
  const kb = (await kbResponse.json()) as { id: string; name: string };
  const documentResponse = await page.request.post(`${api}/knowledge-bases/${kb.id}/documents`, {
    multipart: {
      title: "受限维修文档",
      file: {
        name: "repair.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("# 电脑开不了机\n\n按电源无反应时先检查供电。"),
      },
    },
  });
  expect(documentResponse.status()).toBe(201);
  const doc = (await documentResponse.json()) as { id: string };
  const roleResponse = await page.request.post(`${api}/identity/roles`, {
    data: { name: "维修资料读者", permissions: ["chat.use"] },
  });
  expect(roleResponse.status()).toBe(201);
  const modelResponse = await page.request.post(`${api}/models`, {
    data: {
      display_name: "自动关联合同模型",
      api_key: "offline-contract",
      config: { base_url: "https://api.deepseek.com", model_name: "offline-contract" },
    },
  });
  expect(modelResponse.status()).toBe(201);
  await page.reload();
  await page.getByRole("tab", { name: "知识库", exact: true }).click();
  await page.getByText(kb.name, { exact: true }).click();
  const row = page.getByRole("row").filter({ hasText: "受限维修文档" });
  await expect(row).toContainText("已索引", { timeout: 60_000 });
  await expect(row).toContainText("受限 · 未授权");
  await expect(page.getByText("有受限文档尚未授权，Chat 无法检索这些文档")).toBeVisible();
  await row.getByRole("button", { name: "文档授权", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("尚未授权任何用户或角色")).toBeVisible();
  await dialog.getByLabel("授权角色", { exact: true }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByText("维修资料读者", { exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(dialog.getByText("尚未授权任何用户或角色")).toHaveCount(0);
  await dialog.getByRole("button", { name: /^确\s*定$/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).not.toContainText("未授权");
  await expect(page.getByText("有受限文档尚未授权，Chat 无法检索这些文档")).toHaveCount(0);
  const document = await page.request.get(`${api}/knowledge-bases/${kb.id}/documents/${doc.id}`);
  expect(((await document.json()) as { role_grant_count: number }).role_grant_count).toBe(1);

  await page.getByRole("button", { name: "返回工作台主页" }).click();
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await page.getByRole("button", { name: "新建 Agent", exact: true }).click();
  await page.getByLabel("名称", { exact: true }).fill("知识库自动关联助手");
  await page.getByRole("combobox", { name: "模型", exact: true }).click();
  await page.getByRole("option").filter({ hasText: "自动关联合同模型" }).click();
  await page.getByRole("combobox", { name: "知识库", exact: true }).click();
  await page.getByRole("option").filter({ hasText: kb.name }).click();
  await page.getByRole("combobox", { name: "知识库", exact: true }).click();
  await expect(page.getByText("知识检索工具自动关联", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "移除 知识检索", exact: true })).toBeVisible();
  // Removing a required execution dependency keeps the auto-linked resource.
  await page.getByRole("button", { name: "移除 知识检索", exact: true }).click();
  await expect(page.getByRole("button", { name: "移除 知识检索", exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("knowledge-auto-binding.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "保存并发布", exact: true }).click();
  await expect(page.getByRole("button", { name: "新建 Agent", exact: true })).toBeVisible();
  const agents = (await (await page.request.get(`${api}/agents`)).json()) as {
    id: string;
    draft: { name: string; tools: { id: string; version: number }[]; knowledge_bases: string[] };
    published_version: number | null;
  }[];
  const saved = agents.find((agent) => agent.draft.name === "知识库自动关联助手");
  expect(saved?.published_version).toBe(1);
  expect(saved?.draft.knowledge_bases).toEqual([kb.id]);
  expect(saved?.draft.tools).toEqual([{ id: knowledgeTool, version: 1 }]);
  // An older draft can contain a KB but omit the tool (the reported case).
  expect(saved).toBeDefined();
  const olderDraft = await page.request.put(`${api}/agents/${saved!.id}`, {
    data: { draft: { ...saved!.draft, tools: [] } },
  });
  expect(olderDraft.ok()).toBeTruthy();
  await page.reload();
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await page
    .getByRole("row")
    .filter({ hasText: "知识库自动关联助手" })
    .getByRole("button", { name: "编排工作台", exact: true })
    .click();
  await expect(page.getByRole("button", { name: "移除 知识检索", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(page.getByRole("button", { name: "新建 Agent", exact: true })).toBeVisible();
  const repaired = await page.request.get(`${api}/agents/${saved!.id}`);
  expect(
    ((await repaired.json()) as { draft: { tools: { id: string; version: number }[] } }).draft
      .tools,
  ).toEqual([{ id: knowledgeTool, version: 1 }]);
  expect(errors).toEqual([]);
});
