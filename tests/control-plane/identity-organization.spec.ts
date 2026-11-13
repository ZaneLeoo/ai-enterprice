import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const credentialFile = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialFile) throw new Error("Run scripts/verify-control-browser.ps1 for an isolated API.");
const credentials = JSON.parse(readFileSync(credentialFile, "utf8")) as {
  username: string;
  password: string;
};

async function saveDrawer(page: import("@playwright/test").Page) {
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /保\s*存$/ })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("六个独立身份管理页面与权限分配 CRUD", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await expect(page.getByText("资源管理", { exact: true }).last()).toBeVisible();

  await page.getByRole("tab", { name: "租户", exact: true }).click();
  await page.getByRole("button", { name: "新增租户", exact: true }).click();
  let drawer = page.getByRole("dialog");
  await drawer.getByLabel("租户名称").fill("E2E 临时租户");
  await drawer.getByLabel("租户编码").fill("e2e-tenant");
  await saveDrawer(page);
  await page.getByRole("button", { name: "E2E 临时租户", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("e2e-tenant");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page
    .getByRole("row")
    .filter({ hasText: "E2E 临时租户" })
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await page.getByRole("dialog").getByLabel("租户名称").fill("E2E 已编辑租户");
  await saveDrawer(page);
  await expect(page.getByRole("row").filter({ hasText: "E2E 已编辑租户" })).toBeVisible();

  await page.getByRole("tab", { name: "组织", exact: true }).click();
  await expect(page.locator(".eap-page-header")).toContainText("组织管理");
  await expect(page.locator(".eap-page-body .ant-spin-spinning")).toHaveCount(0);
  await page
    .getByRole("row")
    .filter({ hasText: "本地企业" })
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await page.getByRole("dialog").getByLabel("组织名称").fill("浏览器测试组织");
  await saveDrawer(page);
  await expect(page.getByRole("row").filter({ hasText: "浏览器测试组织" })).toBeVisible();

  await page.getByRole("tab", { name: "部门", exact: true }).click();
  await page.getByRole("button", { name: "新增部门", exact: true }).click();
  await page.getByRole("dialog").getByLabel("部门名称").fill("E2E 生产部");
  await page.getByRole("dialog").getByLabel("部门编码").fill("e2e-production");
  await page.getByRole("dialog").getByRole("combobox", { name: "所属组织" }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByText("浏览器测试组织", { exact: true })
    .click();
  await saveDrawer(page);
  await page.getByRole("button", { name: "新增部门", exact: true }).click();
  drawer = page.getByRole("dialog");
  await drawer.getByLabel("部门名称").fill("E2E 一车间");
  await drawer.getByLabel("部门编码").fill("e2e-line-a");
  await drawer.getByRole("combobox", { name: "所属组织" }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByText("浏览器测试组织", { exact: true })
    .click();
  await drawer.getByRole("combobox", { name: "上级部门" }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByText("E2E 生产部 (e2e-production)", { exact: true })
    .click();
  await saveDrawer(page);

  await page.getByRole("tab", { name: "角色", exact: true }).click();
  await page.getByRole("button", { name: "新增角色", exact: true }).click();
  await page.getByRole("dialog").getByLabel("角色名称").fill("E2E 操作员");
  await page.getByRole("dialog").getByLabel("角色说明").fill("独立权限分配测试角色");
  await saveDrawer(page);
  const roleRow = page.getByRole("row").filter({ hasText: "E2E 操作员" });
  await expect(roleRow.getByRole("cell").nth(1)).toHaveText("E2E 操作员");
  await expect(roleRow.getByRole("cell").nth(2)).toHaveText("独立权限分配测试角色");
  await page.getByRole("button", { name: "E2E 操作员", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("独立权限分配测试角色");
  await page.getByRole("button", { name: "关闭", exact: true }).click();

  await page.getByRole("tab", { name: "人员", exact: true }).click();
  await page.getByRole("button", { name: "新增人员", exact: true }).click();
  drawer = page.getByRole("dialog");
  await drawer.getByLabel("姓名", { exact: true }).fill("E2E 计划员");
  await drawer.getByLabel("登录账号").fill("e2e-operator");
  await drawer.getByLabel("初始密码").fill("e2e-operator-password");
  await drawer.getByRole("combobox", { name: "所属部门" }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByText("E2E 一车间 (e2e-line-a)", { exact: true })
    .click();
  await drawer.getByRole("combobox", { name: "角色", exact: true }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByText("E2E 操作员", { exact: true })
    .click();
  await page.keyboard.press("Escape");
  await saveDrawer(page);
  const userRow = page.getByRole("row").filter({ hasText: "E2E 计划员" });
  await expect(userRow.getByRole("cell").nth(1)).not.toContainText("e2e-operator");
  await expect(userRow.getByRole("cell").nth(2)).toHaveText("e2e-operator");
  await expect(userRow).toContainText("E2E 一车间");
  await expect(userRow).toContainText("E2E 操作员");
  await userRow.getByRole("button", { name: "E2E 计划员", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("e2e-operator");
  await page.getByRole("button", { name: "关闭", exact: true }).click();

  const adminApi = "http://127.0.0.1:5173/api/v1/admin";
  const modelResponse = await page.request.post(`${adminApi}/models`, {
    data: {
      display_name: "E2E 授权合同模型",
      api_key: "offline-permission-contract",
      config: { base_url: "https://api.openai.com/v1", model_name: "contract" },
    },
  });
  expect(modelResponse.status()).toBe(201);
  const model = (await modelResponse.json()) as { id: string };
  const agentResponse = await page.request.post(`${adminApi}/agents`, {
    data: {
      draft: {
        name: "E2E 工单助手",
        model_id: model.id,
        tools: [{ id: "builtin:calculator", version: 1 }],
      },
    },
  });
  expect(agentResponse.status()).toBe(201);
  const agent = (await agentResponse.json()) as { id: string };
  expect((await page.request.post(`${adminApi}/agents/${agent.id}/publish`)).status()).toBe(201);
  await page.reload();
  await page.getByRole("tab", { name: "权限分配", exact: true }).click();
  await expect(page.getByText("本地企业 (demo-enterprise)", { exact: true })).toBeVisible();
  await expect(page.getByText("按角色分配 Agent 使用权限", { exact: true })).toBeVisible();
  await expect(page.getByLabel("搜索角色", { exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /启用权限/ })).toHaveCount(0);
  await page.getByLabel("搜索角色", { exact: true }).fill("E2E 操作员");
  await page.getByRole("button", { name: "查询", exact: true }).click();
  await expect(page.getByRole("row").getByText("E2E 操作员", { exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "E2E 操作员", exact: true }).check();
  await page.getByRole("checkbox", { name: "分配 E2E 工单助手", exact: true }).check();
  await page.getByRole("button", { name: "保存分配", exact: true }).click();
  await expect(page.getByRole("button", { name: "保存分配", exact: true })).toBeDisabled();
  const api = "http://127.0.0.1:5173/api/v1/admin/identity";
  const roles = (await (await page.request.get(`${api}/roles`)).json()) as {
    id: string;
    name: string;
    permissions: string[];
    agent_ids: string[];
  }[];
  const role = roles.find((item) => item.name === "E2E 操作员")!;
  expect(role.permissions).toEqual(["agent.use", "chat.use"]);
  expect(role.agent_ids).toEqual([agent.id]);
  expect(role).not.toHaveProperty("resources");
  expect((await page.request.get(`${api}/roles/${role.id}`)).ok()).toBe(true);
  const departments = (await (await page.request.get(`${api}/departments`)).json()) as {
    id: string;
    code: string;
    name: string;
    parent_id: string | null;
  }[];
  const root = departments.find((item) => item.code === "e2e-production")!;
  const child = departments.find((item) => item.code === "e2e-line-a")!;
  expect((await page.request.delete(`${api}/departments/${root.id}`)).status()).toBe(409);
  expect((await page.request.delete(`${api}/departments/${child.id}`)).status()).toBe(409);
  expect((await page.request.delete(`${api}/roles/${role.id}`)).status()).toBe(409);

  await page.screenshot({ path: "test-results/identity-permissions.png", fullPage: true });
  await page.goto("http://127.0.0.1:5174");
  await page.getByLabel("租户编码", { exact: true }).fill("missing-enterprise");
  await page.getByLabel("用户名", { exact: true }).fill("e2e-operator");
  await page.getByLabel("密码", { exact: true }).fill("e2e-operator-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("账号或密码不正确");
  await page.getByLabel("租户编码", { exact: true }).fill("demo-enterprise");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByLabel("租户编码", { exact: true })).toHaveCount(0);

  await page.goto("http://127.0.0.1:5173");
  await page.getByRole("tab", { name: "人员", exact: true }).click();
  await page
    .getByRole("row")
    .filter({ hasText: "E2E 计划员" })
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await page
    .getByRole("tooltip")
    .getByRole("button", { name: /^删\s*除$/ })
    .click();
  await page.getByRole("tab", { name: "角色", exact: true }).click();
  await page
    .getByRole("row")
    .filter({ hasText: "E2E 操作员" })
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await page
    .getByRole("tooltip")
    .getByRole("button", { name: /^删\s*除$/ })
    .click();
  await page.getByRole("tab", { name: "部门", exact: true }).click();
  for (const name of ["E2E 一车间", "E2E 生产部"]) {
    await page
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name, exact: true }) })
      .getByRole("button", { name: "删除", exact: true })
      .click();
    await page
      .getByRole("tooltip")
      .getByRole("button", { name: /^删\s*除$/ })
      .click();
  }
  await page.getByRole("tab", { name: "租户", exact: true }).click();
  await page
    .getByRole("row")
    .filter({ hasText: "E2E 已编辑租户" })
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await page
    .getByRole("tooltip")
    .getByRole("button", { name: /^删\s*除$/ })
    .click();
  await expect(page.getByText("E2E 已编辑租户", { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});
