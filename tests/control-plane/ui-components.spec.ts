import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const credentialFile = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialFile)
  throw new Error("Run scripts/verify-control-browser.ps1 -Spec ui-components.spec.ts");
const credentials = JSON.parse(readFileSync(credentialFile, "utf8")) as {
  username: string;
  password: string;
};

test("Generative UI Registry：官方组件配置与默认 Agent 真实折线图渲染", async ({
  page,
  context,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await page.getByRole("tab", { name: "Generative UI", exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: "Generative UI Vocabulary" })).toContainText(
    "assistant-ui",
  );
  await expect(page.getByRole("row").filter({ hasText: "工单卡片" })).toContainText("eap");
  await expect(page.getByRole("row").filter({ hasText: "Spec Sheet" })).toContainText(
    "assistant-ui",
  );
  await expect(page.getByRole("switch", { name: "启用 工单卡片" })).toBeChecked();
  const workOrderRow = page.getByRole("row").filter({ hasText: "工单卡片" });
  await workOrderRow.getByRole("button", { name: "版本历史" }).click();
  const history = page.getByRole("dialog", { name: /版本历史/ });
  await expect(history).toContainText("eap.work-order-card");
  await expect(history).toContainText("@eap/ui-components");
  await history.getByRole("button", { name: "关闭" }).click();
  await expect(history).not.toBeVisible();
  await page.getByRole("button", { name: "编辑说明" }).first().click();
  const editDialog = page.getByRole("dialog");
  await expect(editDialog).toContainText("组件说明");
  await editDialog.getByRole("button", { name: /取\s*消/ }).click();
  await expect(editDialog).not.toBeVisible();

  const components = await page.request.get("http://127.0.0.1:5173/api/v1/admin/ui-components");
  const workOrder = ((await components.json()) as { id: string; current_version: number }[]).find(
    (component) => component.id === "eap:work-order-card",
  )!;
  const model = await page.request.post("http://127.0.0.1:5173/api/v1/admin/models", {
    data: {
      display_name: "组件绑定合同模型",
      api_key: "offline-component-contract",
      config: { base_url: "https://api.deepseek.com", model_name: "offline-component-contract" },
    },
  });
  expect(model.ok()).toBeTruthy();
  const modelView = (await model.json()) as { id: string };
  const agent = await page.request.post("http://127.0.0.1:5173/api/v1/admin/agents", {
    data: {
      draft: {
        name: "组件绑定助手",
        description: "Phase 5.1 contract",
        model_id: modelView.id,
        ui_components: [{ id: workOrder.id, version: workOrder.current_version }],
      },
    },
  });
  expect(agent.ok()).toBeTruthy();
  const agentView = (await agent.json()) as { id: string };
  const published = await page.request.post(
    `http://127.0.0.1:5173/api/v1/admin/agents/${agentView.id}/publish`,
  );
  expect(published.ok()).toBeTruthy();
  expect(
    ((await published.json()) as { config: { ui_components: unknown[] } }).config.ui_components,
  ).toEqual([{ id: workOrder.id, version: workOrder.current_version }]);

  const userRes = await page.request.post("http://127.0.0.1:5173/api/v1/admin/identity/users", {
    data: {
      username: "browser-present-reader",
      display_name: "图表验收用户",
      password: credentials.password,
    },
  });
  expect(userRes.ok()).toBeTruthy();
  const user = (await userRes.json()) as { id: string };
  const roleRes = await page.request.post("http://127.0.0.1:5173/api/v1/admin/identity/roles", {
    data: {
      name: "图表展示角色",
      permissions: ["chat.use", "tool.use", "ui_component.use"],
      resources: [
        { resource_type: "tool", resource_id: "builtin:present" },
        { resource_type: "ui_component", resource_id: "assistant-ui:generative-ui" },
      ],
    },
  });
  expect(roleRes.ok()).toBeTruthy();
  const role = (await roleRes.json()) as { id: string };
  const bindRes = await page.request.put(
    `http://127.0.0.1:5173/api/v1/admin/identity/users/${user.id}/roles`,
    { data: { role_ids: [role.id] } },
  );
  expect(bindRes.ok()).toBeTruthy();
  const accountRes = await page.request.patch(
    `http://127.0.0.1:5173/api/v1/admin/usage/accounts/demo-enterprise/${user.id}`,
    { data: { balance: "10000.0000", monthly_limit: "10000.0000" } },
  );
  expect(accountRes.ok()).toBeTruthy();

  const chat = await context.newPage();
  chat.on("pageerror", (error) => errors.push(error.message));
  await chat.goto("http://127.0.0.1:5174");
  await chat.getByRole("textbox", { name: "用户名", exact: true }).fill("browser-present-reader");
  await chat.getByLabel("密码", { exact: true }).fill(credentials.password);
  await chat.getByRole("button", { name: "登录", exact: true }).click();

  const input = chat.getByRole("textbox", { name: "发送给工作助手" });
  await expect(input).toBeVisible();
  await input.fill(
    "请调用 present 工具画一个折线图，展示周一 120、周二 180、周三 150 的模拟产量趋势。",
  );
  await input.press("Enter");

  await expect(
    chat.locator('[data-slot="present-generative-ui"] svg[data-aui="chart"]'),
  ).toBeVisible({ timeout: 60000 });
  await expect(chat.getByRole("button", { name: "停止生成" })).toHaveCount(0, { timeout: 60000 });
  await expect(chat.locator('svg[data-aui="chart"]')).toHaveCount(1);

  const activity = chat.getByRole("button", { name: /已完成.*工具调用/ }).first();
  await activity.click();
  await expect(
    chat.locator('[data-slot="run-activity"] [data-slot="tool-fallback-trigger"]'),
  ).toContainText("界面与图表展示");
  await expect(chat.locator('svg[data-aui="chart"]')).toHaveCount(1);

  await chat.reload();
  await expect(
    chat.locator('[data-slot="present-generative-ui"] svg[data-aui="chart"]'),
  ).toHaveCount(1, { timeout: 15000 });
  expect(errors).toEqual([]);
});
