import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const credentialFile = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialFile)
  throw new Error("Run scripts/verify-control-browser.ps1 -Spec chunk-preview.spec.ts");
const credentials = JSON.parse(readFileSync(credentialFile, "utf8")) as {
  username: string;
  password: string;
};
const previewPath = "/api/v1/admin/knowledge-bases/chunk-preview/file";
type PageResult = {
  total_chunks: number;
  chunker: string;
  items: { content: string; start_char: number; end_char: number; keywords: string[] }[];
};

async function startWizard(page: Page) {
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await page.getByRole("tab", { name: "知识库", exact: true }).click();
  await page.getByRole("button", { name: "创建知识库（向导）", exact: true }).click();
}

test("真实 Markdown 预览、修改分段规则与发布索引保持 41 段一致", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await startWizard(page);
  const document = process.env.EAP_CHUNK_REGRESSION_DOCUMENT;
  const content = document
    ? readFileSync(document)
    : Buffer.from(
        "# 维修手册\n\n使用说明。\n\n" +
          Array.from(
            { length: 40 },
            (_, i) =>
              `## KB-${String(i + 1).padStart(3, "0")}\n\n症状：设备无法启动。\n处理：检查供电。`,
          ).join("\n\n"),
      );
  await page.locator('input[type="file"]').setInputFiles({
    name: "repair-handbook.md",
    mimeType: "text/markdown",
    buffer: content,
  });
  await page.getByLabel("文档标题", { exact: true }).fill("分段回归维修手册");
  const initialResponse = page.waitForResponse((r) => r.url().endsWith(previewPath) && r.ok());
  await page.getByRole("button", { name: /下一步/ }).click();
  const initial = (await (await initialResponse).json()) as PageResult;
  expect(initial.total_chunks).toBe(41);
  expect(initial.chunker).toContain(":v4:");
  expect(initial.items[1]?.content).toContain("KB-001");
  expect(initial.items[1]?.content).not.toContain("KB-002");
  await expect(page.getByText("41 预估块", { exact: true })).toBeVisible();

  await page.getByLabel("分段标识符", { exact: true }).fill("\\n\\n");
  const changedResponse = page.waitForResponse((r) => r.url().endsWith(previewPath) && r.ok());
  await page.getByLabel("分段最大长度", { exact: true }).fill("1024");
  await page.getByLabel("分段重叠长度", { exact: true }).fill("50");
  expect(((await (await changedResponse).json()) as PageResult).total_chunks).toBe(41);
  await expect(page.getByText("41 预估块", { exact: true })).toBeVisible();
  const economicResponse = page.waitForResponse((r) => r.url().endsWith(previewPath) && r.ok());
  await page.getByText("经济", { exact: true }).click();
  const preview = (await (await economicResponse).json()) as PageResult;
  await expect(page.getByRole("button", { name: "保存并处理", exact: true })).toBeEnabled();
  await page.screenshot({
    path: testInfo.outputPath("markdown-41-chunks.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "保存并处理", exact: true }).click();
  await expect(page.getByText("🎉 知识库已创建", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /前往文档/ }).click();
  const row = page.getByRole("row").filter({ hasText: "分段回归维修手册" });
  await expect(row).toContainText("已索引", { timeout: 60_000 });
  await expect(row).toContainText("41 分段");
  const publishedResponse = page.waitForResponse((r) => r.url().includes("/chunks?") && r.ok());
  await row.getByRole("button", { name: "查看切片", exact: true }).click();
  const published = (await (await publishedResponse).json()) as PageResult;
  expect(published.total_chunks).toBe(41);
  expect(published.chunker).toBe(preview.chunker);
  expect(published.items.slice(0, preview.items.length).map((c) => c.content)).toEqual(
    preview.items.map((c) => c.content),
  );
  await expect(page.getByText("41 分段", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("切换文件丢弃旧预览；实际解析错误禁止提交且可恢复", async ({ page }) => {
  await startWizard(page);
  let releaseOld: () => void = () => undefined;
  const blocked = new Promise<void>((resolve) => {
    releaseOld = resolve;
  });
  let requested: () => void = () => undefined;
  const oldStarted = new Promise<void>((resolve) => {
    requested = resolve;
  });
  let first = true;
  await page.route(`**${previewPath}`, async (route) => {
    if (!first) return route.continue();
    first = false;
    const response = await route.fetch();
    requested();
    await blocked;
    await route.fulfill({ response }).catch(() => undefined);
  });
  async function choose(name: string, buffer: Buffer) {
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name, mimeType: "text/markdown", buffer });
    await page.getByRole("button", { name: /下一步/ }).click();
  }
  await choose("old.md", Buffer.from("# 旧文件\n\n过期内容"));
  await oldStarted;
  await page.getByRole("button", { name: /上一步/ }).click();
  await choose("current.md", Buffer.from("# 新文件\n\n当前文件的独有内容"));
  await expect(page.getByText("当前文件的独有内容", { exact: false })).toBeVisible();
  releaseOld();
  await expect(page.getByText("过期内容", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: /上一步/ }).click();
  await choose("broken.md", Buffer.from([0xff]));
  await expect(page.getByRole("alert")).toContainText("UTF-8");
  await expect(page.getByRole("button", { name: "保存并处理", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: /上一步/ }).click();
  await choose("recovered.md", Buffer.from("# 恢复文件\n\n恢复后的真实内容"));
  await expect(page.getByText("恢复后的真实内容", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "保存并处理", exact: true })).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
});
