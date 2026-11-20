import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const credentialFile = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialFile)
  throw new Error("Run scripts/verify-control-browser.ps1 -Spec governance.spec.ts");
const credentials = JSON.parse(readFileSync(credentialFile, "utf8")) as {
  username: string;
  password: string;
};

test("后台移除权限分配、用量积分、限额限流和审计入口", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await expect(page.getByText("资源管理", { exact: true }).last()).toBeVisible();

  const navigation = page.getByRole("tablist", { name: "控制台导航" });
  await expect(navigation).toBeVisible();
  for (const name of ["权限分配", "用量与积分", "配额与限流", "限额与限流", "审计日志"]) {
    await expect(navigation.getByText(name, { exact: true })).toHaveCount(0);
  }

  for (const path of [
    "/api/v1/admin/audit",
    "/api/v1/admin/quotas",
    "/api/v1/admin/usage/summary",
    "/api/v1/admin/usage/records",
  ]) {
    expect((await page.request.get(`http://127.0.0.1:5173${path}`)).status(), path).toBe(404);
  }
  expect((await page.request.get("http://127.0.0.1:5174/api/v1/usage/me")).status()).toBe(404);
  expect(errors).toEqual([]);
});
