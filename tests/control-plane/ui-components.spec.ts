import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const credentialFile = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialFile)
  throw new Error("Run scripts/verify-control-browser.ps1 -Spec ui-components.spec.ts");
const credentials = JSON.parse(readFileSync(credentialFile, "utf8")) as {
  username: string;
  password: string;
};

test("Generative UI Registry：官方组件和工单组件可配置", async ({ page }) => {
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await page.getByRole("tab", { name: "Generative UI", exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: "工单卡片" })).toContainText("eap");
  await expect(page.getByRole("row").filter({ hasText: "Spec Sheet" })).toContainText(
    "assistant-ui",
  );
  await expect(page.getByRole("switch", { name: "启用 工单卡片" })).toBeChecked();
  const workOrderRow = page.getByRole("row").filter({ hasText: "工单卡片" });
  await workOrderRow.getByRole("button", { name: "版本历史" }).click();
  const history = page.getByRole("dialog");
  await expect(history).toContainText("eap.work-order-card");
  await expect(history).toContainText("@eap/ui-components");
  await page.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("button", { name: "编辑说明" }).first().click();
  await expect(page.getByRole("dialog")).toContainText("组件说明");
  await page.getByRole("button", { name: /取\s*消/ }).click();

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
});
