import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const credentialFile = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialFile) throw new Error("Run scripts/verify-control-browser.ps1 for an isolated API.");
const credentials = JSON.parse(readFileSync(credentialFile, "utf8")) as {
  username: string;
  password: string;
};

async function login(page: import("@playwright/test").Page) {
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await expect(page.getByText("资源管理", { exact: true }).last()).toBeVisible();
}

test("组织、部门树与人员归属 CRUD", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await login(page);
  await page.getByRole("tab", { name: "账号与权限", exact: true }).click();

  await expect(page.getByText(/组织与部门/)).toBeVisible();
  await page.getByRole("button", { name: "编辑组织" }).click();
  const organizationDrawer = page.getByRole("dialog");
  await organizationDrawer.getByLabel("组织名称").fill("浏览器测试组织");
  await page
    .getByRole("button", { name: /保\s*存$/ })
    .last()
    .click();
  await expect(page.getByText(/组织与部门 · 浏览器测试组织/)).toBeVisible();
  await expect(page.getByRole("complementary")).toContainText("浏览器测试组织");

  await page.getByRole("button", { name: "新建根部门", exact: true }).click();
  let drawer = page.getByRole("dialog");
  await drawer.getByLabel("部门编码").fill("e2e-production");
  await drawer.getByLabel("部门名称").fill("E2E 生产部");
  await page
    .getByRole("button", { name: /保\s*存$/ })
    .last()
    .click();
  await expect(page.getByText("E2E 生产部", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "新建下级", exact: true }).click();
  drawer = page.getByRole("dialog");
  await drawer.getByLabel("部门编码").fill("e2e-line-a");
  await drawer.getByLabel("部门名称").fill("E2E 一车间");
  await page
    .getByRole("button", { name: /保\s*存$/ })
    .last()
    .click();
  await expect(page.getByText("E2E 一车间", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "新建账号", exact: true }).click();
  drawer = page.getByRole("dialog");
  await drawer.getByLabel(/登录账号/).fill("e2e-operator");
  await drawer.getByLabel("显示姓名").fill("E2E 操作员");
  await drawer.getByLabel(/初始登录密码/).fill("e2e-operator-password");
  await drawer.getByRole("combobox", { name: "所属部门" }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByText("E2E 一车间 (e2e-line-a)", { exact: true })
    .click();
  await page
    .getByRole("button", { name: /确\s*定$/ })
    .last()
    .click();

  const userRow = page.getByRole("row").filter({ hasText: "E2E 操作员" });
  await expect(userRow).toContainText("E2E 一车间");
  await userRow.getByRole("button", { name: "编辑人员", exact: true }).click();
  drawer = page.getByRole("dialog");
  await drawer.getByLabel("显示姓名").fill("E2E 计划员");
  await page
    .getByRole("button", { name: /保\s*存$/ })
    .last()
    .click();
  await expect(page.getByRole("row").filter({ hasText: "E2E 计划员" })).toContainText("E2E 一车间");
  const api = "http://127.0.0.1:5173/api/v1/admin/identity";
  const departmentsResponse = await page.request.get(`${api}/departments`);
  expect(departmentsResponse.ok()).toBe(true);
  const departments = (await departmentsResponse.json()) as {
    id: string;
    code: string;
    name: string;
    parent_id: string | null;
    enabled: boolean;
  }[];
  const root = departments.find((department) => department.code === "e2e-production")!;
  const child = departments.find((department) => department.code === "e2e-line-a")!;
  const duplicate = await page.request.post(`${api}/departments`, {
    data: { code: root.code, name: "重复部门" },
  });
  expect(duplicate.status()).toBe(409);
  const cycle = await page.request.put(`${api}/departments/${root.id}`, {
    data: { code: root.code, name: root.name, parent_id: child.id, enabled: true },
  });
  expect(cycle.status()).toBe(422);
  expect((await page.request.delete(`${api}/departments/${child.id}`)).status()).toBe(409);

  await page.getByRole("button", { name: `编辑部门 ${child.name}`, exact: true }).click();
  drawer = page.getByRole("dialog");
  await drawer.getByRole("switch", { name: "启用" }).click();
  await page
    .getByRole("button", { name: /保\s*存$/ })
    .last()
    .click();
  await expect(page.getByRole("tree").getByText("已停用", { exact: true })).toBeVisible();

  await page
    .getByRole("row")
    .filter({ hasText: "E2E 计划员" })
    .getByRole("button", { name: "编辑人员", exact: true })
    .click();
  drawer = page.getByRole("dialog");
  await drawer.getByRole("combobox", { name: "所属部门" }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByText("E2E 生产部 (e2e-production)", { exact: true })
    .click();
  await page
    .getByRole("button", { name: /保\s*存$/ })
    .last()
    .click();
  await expect(page.getByRole("row").filter({ hasText: "E2E 计划员" })).toContainText("E2E 生产部");

  await page.getByRole("button", { name: `删除部门 ${child.name}`, exact: true }).click();
  await page.getByRole("button", { name: /^删\s*除$/ }).click();
  await expect(page.getByRole("tree").getByText(child.name, { exact: true })).toHaveCount(0);

  await page.screenshot({ path: "test-results/identity-organization.png", fullPage: true });
  await page.goto("http://127.0.0.1:5174");
  await page.getByLabel("租户编码", { exact: true }).fill("missing-enterprise");
  await page.getByLabel("用户名", { exact: true }).fill("e2e-operator");
  await page.getByLabel("密码", { exact: true }).fill("e2e-operator-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("账号或密码不正确");
  await page.getByLabel("租户编码", { exact: true }).fill("demo-enterprise");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByLabel("租户编码", { exact: true })).toHaveCount(0);
  const session = await page.request.get("http://127.0.0.1:5174/api/v1/auth/session");
  expect(await session.json()).toMatchObject({
    authenticated: true,
    tenant_code: "demo-enterprise",
    display_name: "E2E 计划员",
  });
  expect(errors).toEqual([]);
});
