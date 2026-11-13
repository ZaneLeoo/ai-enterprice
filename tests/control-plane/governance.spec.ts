import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const credentialFile = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialFile)
  throw new Error("Run scripts/verify-control-browser.ps1 -Spec governance.spec.ts");
const credentials = JSON.parse(readFileSync(credentialFile, "utf8")) as {
  username: string;
  password: string;
};
const confirmName = /确\s*定$/;

test("治理后台：工具配置、配额与限流策略、价格目录与追加式审计详情", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await expect(page.getByText("资源管理", { exact: true }).last()).toBeVisible();

  await page.getByRole("tab", { name: "MCP Servers", exact: true }).click();
  await page
    .getByRole("article", { name: "Mock MES", exact: true })
    .getByRole("button", { name: "Mock MES 更多操作", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "刷新工具", exact: true }).click();
  await page.getByRole("button", { name: "确认版本", exact: true }).click();
  await page.getByRole("button", { name: confirmName }).last().click();
  await expect(page.getByText("没有待确认变化", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();

  await page.getByRole("tab", { name: "Tool Registry", exact: true }).click();
  await page.getByLabel("搜索工具", { exact: true }).fill("mes_update_work_order_note");
  await page.getByLabel("搜索工具", { exact: true }).press("Enter");
  const writeRow = page.getByRole("article").filter({ hasText: "mes_update_work_order_note" });
  await expect(writeRow).toBeVisible();
  await expect(page.getByText("开放写入", { exact: true })).toHaveCount(0);
  await writeRow.getByRole("switch").click();
  await expect(writeRow.getByRole("switch")).toBeChecked();

  await page.getByRole("tab", { name: "配额与限流", exact: true }).click();
  await expect(page.getByText("默认工程配额基线", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "配置配额策略", exact: true }).click();
  const quotaDialog = page.getByRole("dialog");
  await quotaDialog.getByLabel("作用域对象 ID").fill("_default");
  await quotaDialog.getByLabel("每日最大 Run 次数").fill("500");
  await quotaDialog.getByRole("button", { name: confirmName }).click();
  await expect(page.getByRole("row").filter({ hasText: "500 / 10000" })).toBeVisible();

  await page.getByRole("tab", { name: "用量与积分", exact: true }).click();
  await expect(page.getByText("多模型 Token 用量与积分总览", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "新增价格版本", exact: true }).click();
  const priceDialog = page.getByRole("dialog");
  await priceDialog.getByLabel("模型 ID").fill("deepseek-governance-test");
  await priceDialog.getByRole("button", { name: confirmName }).click();
  await expect(page.getByRole("row").filter({ hasText: "deepseek-governance-test" })).toContainText(
    "v1",
  );

  await page.getByRole("tab", { name: "审计日志", exact: true }).click();
  await expect(page.getByText("追加式审计与 Trace 追溯", { exact: true })).toBeVisible();
  const auditRow = page.getByRole("row").filter({ hasText: "configuration.changed" }).first();
  await expect(auditRow).toBeVisible();
  await auditRow.getByRole("button", { name: /详\s*情$/ }).click();
  const auditDrawer = page.getByRole("dialog", { name: "审计记录详情" });
  await expect(auditDrawer).toContainText("configuration.changed");
  await expect(auditDrawer.getByLabel("脱敏审计载荷")).toBeVisible();
  expect(errors).toEqual([]);
});
