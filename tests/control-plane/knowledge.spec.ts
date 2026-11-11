import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const credentialFile = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialFile)
  throw new Error("Run scripts/verify-control-browser.ps1 -Spec knowledge.spec.ts");
const credentials = JSON.parse(readFileSync(credentialFile, "utf8")) as {
  username: string;
  password: string;
};
const confirmName = /确\s*定$/;

async function option(page: Page, label: string, text: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.locator(".ant-select-dropdown:visible").getByText(text, { exact: true }).click();
  await page.keyboard.press("Escape");
}

test("知识库管理：上传索引、权限、检索来源和 Agent 绑定", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await page.getByRole("tab", { name: "知识库", exact: true }).click();
  await page.getByRole("button", { name: "新建知识库", exact: true }).click();
  let modal = page.getByRole("dialog");
  await modal.getByLabel("知识库名称", { exact: true }).fill("浏览器 MES 规范");
  await modal.getByRole("button", { name: confirmName }).click();
  await expect(page.getByRole("button", { name: "上传文档", exact: true })).toBeVisible();
  const bases = await page.request.get("http://127.0.0.1:5173/api/v1/admin/knowledge-bases");
  const base = ((await bases.json()) as { id: string; name: string }[]).find(
    (row) => row.name === "浏览器 MES 规范",
  )!;
  const roleResponse = await page.request.post(
    "http://127.0.0.1:5173/api/v1/admin/identity/roles",
    { data: { name: "浏览器资料读者", permissions: ["chat.use"] } },
  );
  expect(roleResponse.ok()).toBeTruthy();
  const role = (await roleResponse.json()) as { id: string };
  await page.getByRole("button", { name: "知识库角色授权", exact: true }).click();
  await option(page, "知识库授权角色", "浏览器资料读者");
  await page.getByRole("dialog").getByRole("button", { name: confirmName }).click();
  const grants = await page.request.get(
    `http://127.0.0.1:5173/api/v1/admin/knowledge-bases/${base.id}/roles`,
  );
  expect(((await grants.json()) as { role_ids: string[] }).role_ids).toEqual([role.id]);

  await page.getByRole("button", { name: "上传文档", exact: true }).click();
  modal = page.getByRole("dialog");
  await modal.getByLabel("文档标题", { exact: true }).fill("MES 报工复核规范");
  await modal.locator('input[type="file"]').setInputFiles({
    name: "mes-reporting.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# MES 报工复核\n报工数量差异超过五件时，提交班组长复核后才能结算。"),
  });
  await modal.getByRole("button", { name: confirmName }).click();
  const row = page.getByRole("row").filter({ hasText: "MES 报工复核规范" });
  await expect(row).toContainText("已索引", { timeout: 60000 });
  await row.getByRole("button", { name: "文档授权", exact: true }).click();
  modal = page.getByRole("dialog");
  await modal.getByLabel("授权角色", { exact: true }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByText("浏览器资料读者", { exact: true })
    .click();
  await page.keyboard.press("Escape");
  await modal.getByRole("button", { name: confirmName }).click();
  await page.getByLabel("问题", { exact: true }).fill("报工数量差异超过五件，谁负责复核？");
  await page.getByRole("button", { name: /^检\s*索$/ }).click();
  const results = page
    .locator(".ant-card")
    .filter({ has: page.getByText("检索测试（管理员视角）", { exact: true }) })
    .last();
  await expect(results).toContainText("班组长", { timeout: 45000 });
  await expect(results).toContainText("MES 报工复核规范 · v1");
  await row.getByRole("button", { name: "索引记录", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Qwen/Qwen3-Embedding-4B");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.screenshot({
    path: testInfo.outputPath("knowledge-admin.png"),
    fullPage: true,
    animations: "disabled",
  });

  await row.getByRole("button", { name: "更新文档", exact: true }).click();
  modal = page.getByRole("dialog");
  await modal.locator('input[type="file"]').setInputFiles({
    name: "mes-reporting-v2.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# MES 报工复核\n报工数量差异超过五件时，由质量主管复核。"),
  });
  await modal.getByRole("button", { name: confirmName }).click();
  await expect(row).toContainText("v2");
  await expect(row).toContainText("已索引", { timeout: 60000 });
  await row.getByRole("button", { name: "重建索引", exact: true }).click();
  await expect(row).toContainText("已索引", { timeout: 60000 });
  await row.getByRole("button", { name: "删除文档", exact: true }).click();
  await page.getByRole("button", { name: confirmName }).last().click();
  await expect(row).toContainText("已删除");
  await expect(row.getByRole("button", { name: "更新文档", exact: true })).toBeDisabled();

  const modelResponse = await page.request.post("http://127.0.0.1:5173/api/v1/admin/models", {
    data: {
      display_name: "知识绑定合同模型",
      api_key: "offline-contract",
      config: { base_url: "https://api.deepseek.com", model_name: "offline-contract" },
    },
  });
  expect(modelResponse.ok()).toBeTruthy();
  await page.getByRole("button", { name: /刷\s*新$/ }).click();
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await page.getByRole("button", { name: "新建 Agent", exact: true }).click();
  modal = page.getByRole("dialog");
  await modal.getByLabel("名称", { exact: true }).fill("浏览器知识助手");
  await option(page, "模型", "知识绑定合同模型");
  await option(page, "工具与版本", "知识检索 · v1");
  await option(page, "知识库", "浏览器 MES 规范");
  await modal.getByRole("button", { name: "保存草稿", exact: true }).click();
  const agents = await page.request.get("http://127.0.0.1:5173/api/v1/admin/agents");
  const agent = (
    (await agents.json()) as { draft: { name: string; knowledge_bases: string[] } }[]
  ).find((item) => item.draft.name === "浏览器知识助手")!;
  expect(agent.draft.knowledge_bases).toEqual([base.id]);
  expect(errors).toEqual([]);
});

test("全屏三步向导：父子分段实时预览、子块召回详情弹窗与经济倒排模式", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await page.getByRole("tab", { name: "知识库", exact: true }).click();

  // 1. 进入全屏三步创建向导（验证全局侧栏已收起）
  await page.getByRole("button", { name: "创建知识库（向导）", exact: true }).click();
  await expect(page.getByRole("tablist", { name: "控制台导航" })).toHaveCount(0);

  const sampleMd = [
    "# 第一章 数控设备保养规范（设备编号 EQ-CNC-204）",
    "五轴联动加工中心 EQ-CNC-204 每累计运行 40 小时必须执行一次一级保养。\n一级保养由设备维护员负责清理导轨切屑与检查润滑液位。",
    "# 第二章 仓库月度盘点规则（库区 WMS-A03）",
    "原材料立体库区 WMS-A03 定于每月最后一个工作日启动盲盘。\n盘点发现账实不符时须生成差异单并流转至财务部核准调账。",
  ].join("\n\n");

  await page.locator('input[type="file"]').setInputFiles({
    name: "factory-sop-handbook.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(sampleMd),
  });
  await page.getByLabel("文档标题", { exact: true }).fill("车间设备与盘点SOP");
  await page.getByRole("button", { name: /下一步/ }).click();

  // Step 2: 切换为「父子分段」，验证右侧实时预览渲染 Parent-Chunk 与 C-1 子块
  await page.getByRole("button", { name: /父子分段/ }).click();
  await page.getByLabel("父分段最大长度", { exact: true }).fill("120");
  await page.getByLabel("子分段最大长度", { exact: true }).fill("60");
  await page.getByRole("button", { name: /预览块/ }).click();
  await expect(page.getByText("Parent-Chunk-01")).toBeVisible();
  await expect(page.getByText("Parent-Chunk-02")).toBeVisible();
  await expect(page.getByText("C-1").first()).toBeVisible();
  await expect(page.getByText("C-2").first()).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("knowledge-wizard-step2-parent-child.png"),
    fullPage: true,
    animations: "disabled",
  });

  await page.getByRole("button", { name: "保存并处理", exact: true }).click();
  await expect(page.getByText("🎉 知识库已创建")).toBeVisible();
  await page.getByRole("button", { name: /前往文档/ }).click();

  // 验证进入全屏单知识库工作台（无全局侧边栏，显示「父子」标签）
  await expect(page.getByRole("tablist", { name: "控制台导航" })).toHaveCount(0);
  const docRow = page.getByRole("row").filter({ hasText: "车间设备与盘点SOP" });
  await expect(docRow).toContainText("父子");
  await expect(docRow).toContainText("已索引", { timeout: 60000 });

  // 进入全屏「召回测试」视图，验证命中子段落展示及「打开」段落详情双栏弹窗
  await page.getByRole("button", { name: "召回测试", exact: true }).click();
  await page.getByLabel("问题", { exact: true }).fill("EQ-CNC-204 运行多久执行一级保养？");
  await page.getByRole("button", { name: /^检\s*索$/ }).click();
  await expect(page.getByText(/Parent-Chunk-/).first()).toBeVisible({ timeout: 45000 });
  await expect(page.getByText(/命中 \d+ 个子段落/).first()).toBeVisible();
  await page.getByRole("button", { name: /打开/ }).first().click();
  const detailDialog = page.getByRole("dialog", { name: "段落详情" });
  await expect(detailDialog).toContainText("40 小时");
  await page.screenshot({
    path: testInfo.outputPath("knowledge-parent-child-hit-modal.png"),
    fullPage: true,
    animations: "disabled",
  });
  await detailDialog.locator(".ant-modal-close").click();
  await expect(detailDialog).toBeHidden();

  // 返回知识库列表，再验证「经济模式（倒排索引）」创建与免向量召回
  await page.getByRole("button", { name: "知识库", exact: true }).click();
  await expect(page.getByRole("tablist", { name: "控制台导航" })).toBeVisible();
  await page.getByRole("button", { name: "创建知识库（向导）", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "wms-economical.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(sampleMd),
  });
  await page.getByLabel("文档标题", { exact: true }).fill("经济倒排盘点手册");
  await page.getByRole("button", { name: /下一步/ }).click();
  await page.getByText("经济", { exact: true }).click();
  await expect(page.getByText("倒排索引", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "保存并处理", exact: true }).click();
  await page.getByRole("button", { name: /前往文档/ }).click();
  const econRow = page.getByRole("row").filter({ hasText: "经济倒排盘点手册" });
  await expect(econRow).toContainText("已索引", { timeout: 30000 });
  await page.getByRole("button", { name: "召回测试", exact: true }).click();
  await page.getByLabel("问题", { exact: true }).fill("WMS-A03 账实不符谁核准调账？");
  await page.getByRole("button", { name: /^检\s*索$/ }).click();
  await expect(page.getByText("财务部").first()).toBeVisible({ timeout: 30000 });
  expect(errors).toEqual([]);
});
