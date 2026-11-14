import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const credentialFile = process.env.EAP_CONTROL_CREDENTIALS;
if (!credentialFile) throw new Error("Run scripts/verify-control-browser.ps1 for an isolated API.");
const credentials = JSON.parse(readFileSync(credentialFile, "utf8")) as {
  username: string;
  password: string;
};
const api = "http://127.0.0.1:5173/api/v1/admin";

async function login(page: Page) {
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await expect(page.getByRole("tab", { name: "租户", exact: true })).toBeVisible();
}

test("身份列表查询、跨页选择、分页尺寸和三种桌面高度", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  for (let index = 0; index < 3; index++) {
    const response = await page.request.post(`${api}/identity/tenants`, {
      data: { code: `scroll-tenant-${index}`, name: `滚动验收租户 ${index}` },
    });
    expect(response.status()).toBe(201);
  }
  for (const tab of ["租户", "组织", "部门", "人员", "角色"]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await expect(page.locator(".eap-page-header")).toContainText(`${tab}管理`);
    await expect(page.locator(".eap-page-body .ant-spin-spinning")).toHaveCount(0);
    const body = page.locator(".eap-table-viewport .ant-table-body");
    await expect(body).toBeVisible();
    await expect
      .poll(() => body.evaluate((element) => getComputedStyle(element).overflowY))
      .toBe("auto");
    for (const zoom of [1, 1.25]) {
      await page.evaluate((value) => (document.documentElement.style.zoom = String(value)), zoom);
      const metrics = await body.evaluate((element) => ({
        height: element.clientHeight,
        content: element.scrollHeight,
        gutter: (element as HTMLElement).offsetWidth - element.clientWidth,
      }));
      expect(metrics.content).toBeLessThanOrEqual(metrics.height);
      expect(metrics.gutter).toBe(0);
      await page.screenshot({
        path: testInfo.outputPath(`small-${tab}-${zoom}.png`),
        animations: "disabled",
      });
    }
    await page.evaluate(() => (document.documentElement.style.zoom = ""));
  }
  await page.getByRole("tab", { name: "人员", exact: true }).click();
  await expect(page.getByRole("columnheader", { name: "登录账号", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "角色", exact: true }).click();
  await expect(page.getByRole("columnheader", { name: "角色说明", exact: true })).toBeVisible();
  for (let index = 0; index < 23; index++) {
    const response = await page.request.post(`${api}/identity/roles`, {
      data: { name: `列表验收角色 ${String(index).padStart(2, "0")}`, enabled: index % 2 === 0 },
    });
    expect(response.status()).toBe(201);
  }
  await page.getByRole("tab", { name: "角色", exact: true }).click();
  await page.getByLabel("搜索角色", { exact: true }).fill("列表验收角色");
  await page.getByRole("button", { name: "查询", exact: true }).click();
  const rows = page.locator(".eap-table-viewport .ant-table-body tr.ant-table-row");
  await expect(rows).toHaveCount(10);
  await expect(page.locator(".eap-table-toolbar")).toContainText("共 23 条");
  await rows.first().getByRole("checkbox").check();
  await page.locator('.eap-table-pager [title="2"]').click();
  await expect(rows.first()).toContainText("列表验收角色 10");
  await rows.first().getByRole("checkbox").check();
  await expect(page.locator(".eap-table-toolbar")).toContainText("已选 2 项");
  await page.getByRole("button", { name: "批量删除", exact: true }).click();
  await page
    .getByRole("tooltip")
    .getByRole("button", { name: /^删\s*除$/ })
    .click();
  await expect(page.locator(".eap-table-toolbar")).toContainText("共 21 条");
  await expect(page.locator(".eap-table-toolbar")).toContainText("已选 0 项");
  await page.getByRole("combobox", { name: "角色状态", exact: true }).click();
  await page.locator(".ant-select-dropdown:visible").getByText("已启用", { exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "查询", exact: true }).click();
  await expect(page.locator(".eap-table-toolbar")).toContainText("共 10 条");
  await page.getByRole("button", { name: "重置", exact: true }).click();
  await expect(page.locator(".eap-table-toolbar")).toContainText("共 21 条");
  await page.locator(".eap-table-pager .ant-select").click();
  await page.locator(".ant-select-dropdown:visible").getByText("20 条/页", { exact: true }).click();
  await expect(rows).toHaveCount(20);
  await expect
    .poll(() =>
      page
        .locator(".eap-table-viewport .ant-table-body")
        .evaluate((element) => element.scrollHeight > element.clientHeight),
    )
    .toBe(true);
  await expect(page.locator('.eap-table-pager [title="1"]')).toHaveClass(
    /ant-pagination-item-active/,
  );

  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(page.locator(".eap-table-pager")).toBeInViewport();
    await expect
      .poll(async () => (await page.locator(".eap-table-pager").boundingBox())!.y)
      .toBeGreaterThan(viewport.height - 80);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollHeight > window.innerHeight + 2,
    );
    expect(overflow).toBe(false);
    await page.screenshot({
      path: testInfo.outputPath(`roles-${viewport.width}.png`),
      animations: "disabled",
    });
  }
  for (const tab of ["租户", "组织", "部门", "人员", "权限分配"]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await expect(page.locator(".eap-query-card")).toBeVisible();
    await expect(page.locator(".eap-table-pager").first()).toBeInViewport();
    await expect(page.getByRole("button", { name: "查询", exact: true })).toBeVisible();
    await expect(page.locator(".eap-page-body .ant-spin-spinning")).toHaveCount(0);
    if (tab === "权限分配") {
      const filters = page.locator(".eap-role-query");
      await expect(filters.getByLabel("搜索角色", { exact: true })).toBeVisible();
      await expect(filters.getByRole("radio")).toHaveCount(3);
      await expect(filters.getByLabel("创建时间范围")).toHaveCount(0);
      await filters.getByRole("radio", { name: "停用", exact: true }).check();
      await filters.getByRole("button", { name: "查询", exact: true }).click();
      await expect(page.locator(".eap-table-viewport .ant-table-row")).toHaveCount(10);
      await expect(page.locator(".eap-table-viewport .ant-table-row").first()).toContainText(
        "停用",
      );
      await filters.getByRole("button", { name: "重置", exact: true }).click();
      await expect(filters.getByRole("radio", { name: "全部", exact: true })).toBeChecked();
      for (const width of [1366, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        const topPositions = await filters
          .locator(":scope > .ant-form-item")
          .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
        expect(Math.max(...topPositions) - Math.min(...topPositions)).toBeLessThan(2);
      }
    }
    await page.screenshot({ path: testInfo.outputPath(`${tab}.png`), animations: "disabled" });
  }
  expect(errors).toEqual([]);
});

test("资源卡片真实分页、URL 恢复和 Agent 菜单独立操作", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 960 });
  await login(page);
  const modelResponse = await page.request.post(`${api}/models`, {
    data: {
      display_name: "卡片合同模型",
      api_key: "offline-list-contract",
      config: { base_url: "https://api.openai.com/v1", model_name: "list-contract" },
    },
  });
  expect(modelResponse.status()).toBe(201);
  const model = (await modelResponse.json()) as { id: string };
  let lastAgent = "";
  for (let index = 0; index < 21; index++) {
    const response = await page.request.post(`${api}/agents`, {
      data: {
        draft: {
          name: `卡片验收 Agent ${index}`,
          description: "卡片简介和编排配置分别维护",
          model_id: model.id,
          tools: [{ id: "builtin:calculator", version: 1 }],
        },
      },
    });
    expect(response.status()).toBe(201);
    const created = ((await response.json()) as { id: string }).id;
    if (index === 10) lastAgent = created;
  }
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  // 默认每页 20 条：21 个 Agent 拆成两页
  await expect(page.getByRole("article")).toHaveCount(20);
  await expect(page.locator(".eap-dify-create-card")).toHaveCount(0);
  const card = page.getByRole("article", { name: "卡片验收 Agent 10", exact: true });
  await card.getByRole("button", { name: "卡片验收 Agent 10 更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "编辑信息", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "编辑信息", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: /编排工作台/ })).toHaveCount(0);
  await page.getByRole("dialog").getByLabel("简介").fill("已通过菜单更新简介");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^保\s*存$/ })
    .click();
  await expect(card).toContainText("已通过菜单更新简介");
  const saved = (await (await page.request.get(`${api}/agents/${lastAgent}`)).json()) as {
    draft: { tools: { id: string; version: number }[] };
  };
  expect(saved.draft.tools).toEqual([{ id: "builtin:calculator", version: 1 }]);
  await page
    .getByRole("article", { name: "卡片验收 Agent 9", exact: true })
    .getByRole("button", { name: "卡片验收 Agent 9 更多操作", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "编辑信息", exact: true }).click();
  await expect(page.getByRole("dialog").getByLabel("名称", { exact: true })).toHaveValue(
    "卡片验收 Agent 9",
  );
  await expect(page.getByRole("dialog").getByLabel("简介", { exact: true })).toHaveValue(
    "卡片简介和编排配置分别维护",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^取\s*消$/ })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await card.getByRole("button", { name: "打开 卡片验收 Agent 10", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: /编排工作台/ })).toBeVisible();
  await page.getByRole("button", { name: "返回", exact: true }).click();
  // 回归：从详情返回后立刻新建，表单不能残留上一个 Agent 的字段
  await page.getByRole("button", { name: "新建 Agent", exact: true }).click();
  const createStudio = page.getByRole("dialog", { name: "新建 Agent 编排工作台", exact: true });
  await expect(createStudio.getByLabel("名称", { exact: true })).toHaveValue("");
  await expect(createStudio.getByLabel("说明", { exact: true })).toHaveValue("");
  await page.getByRole("button", { name: /^取\s*消$/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.locator('.eap-resource-pager [title="2"]').click();
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page).toHaveURL(/agents.page=2/);
  await page.reload();
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("tab", { name: "Agents", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.goBack();
  await expect(page.getByRole("article")).toHaveCount(20);
  await page.screenshot({ path: testInfo.outputPath("agents.png"), animations: "disabled" });
  for (const size of [50, 100, 20]) {
    await page.locator(".eap-resource-pager .ant-select").click();
    await page
      .locator(".ant-select-dropdown:visible")
      .getByText(`${size} 个/页`, { exact: true })
      .click();
    await expect(page.getByRole("article")).toHaveCount(size === 20 ? 20 : 21);
    await expect(page).toHaveURL(new RegExp(`agents.size=${size}`));
    await expect(page.locator('.eap-resource-pager [title="1"]')).toHaveClass(
      /ant-pagination-item-active/,
    );
    await page.reload();
    await expect(page.getByRole("article")).toHaveCount(size === 20 ? 20 : 21);
  }
  for (const viewport of [
    { width: 1366, height: 768, columns: 3 },
    { width: 1440, height: 900, columns: 3 },
    { width: 1920, height: 1080, columns: 4 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect
      .poll(() =>
        page.getByRole("article").evaluateAll((cards) => {
          const firstTop = cards[0]!.getBoundingClientRect().top;
          return cards.filter((card) => Math.abs(card.getBoundingClientRect().top - firstTop) < 2)
            .length;
        }),
      )
      .toBe(viewport.columns);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`agents-${viewport.width}.png`),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1440, height: 960 });

  const knowledgeResponse = await page.request.post(`${api}/knowledge-bases`, {
    data: {
      name: "资源卡片验收知识库",
      indexing_technique: "economical",
      description: "用于管理员配置与维护知识文档",
    },
  });
  expect(knowledgeResponse.status()).toBe(201);
  const knowledge = (await knowledgeResponse.json()) as { id: string; name: string };
  expect(
    (
      await page.request.post(`${api}/skills`, {
        multipart: {
          file: {
            name: "skill.zip",
            mimeType: "application/zip",
            buffer: readFileSync(join(dirname(credentialFile), "list-skill.zip")),
          },
        },
      })
    ).status(),
  ).toBe(201);

  for (const tab of ["Tool Registry", "MCP Servers", "Skills", "知识库"]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await expect(page.locator(".eap-resource-toolbar")).toBeVisible();
    await expect(page.locator(".eap-resource-pager")).toBeVisible();
    await expect(page.locator(".eap-dify-create-card")).toHaveCount(0);
    await expect(page.locator(".eap-resource-list .ant-spin-spinning")).toHaveCount(0);
    const switches = await page.getByRole("article").getByRole("switch").all();
    for (const status of switches) {
      const bounds = await status.boundingBox();
      expect(bounds?.width).toBeGreaterThanOrEqual(24);
      expect(bounds?.height).toBeGreaterThanOrEqual(24);
    }
    await page.screenshot({
      path: testInfo.outputPath(`${tab.replaceAll(" ", "-")}.png`),
      animations: "disabled",
    });
  }
  const knowledgeCard = page.getByRole("article", { name: knowledge.name, exact: true });
  await expect(knowledgeCard).not.toContainText(knowledge.id);
  await expect(knowledgeCard.getByRole("button", { name: "编辑", exact: true })).toHaveCount(0);
  await expect(knowledgeCard.getByRole("button", { name: "管理文档", exact: true })).toHaveCount(0);
  await knowledgeCard.getByRole("switch").click();
  await expect(knowledgeCard.getByRole("switch")).not.toBeChecked();
  await expect(knowledgeCard).toBeVisible();
  await expect(knowledgeCard.getByRole("switch")).toBeEnabled();
  await knowledgeCard.getByRole("switch").focus();
  await page.keyboard.press("Space");
  await expect(knowledgeCard.getByRole("switch")).toBeChecked();
  await expect(knowledgeCard).toBeVisible();
  await knowledgeCard.click({ position: { x: 12, y: 12 } });
  await expect(page.getByRole("button", { name: "上传文档", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const description = page
    .locator(".eap-dify-setting-row")
    .filter({ hasText: "知识库描述" })
    .getByRole("textbox");
  await description.fill("已通过详情设置更新知识库");
  await page.getByRole("button", { name: /^保\s*存$/ }).click();
  await expect(page.getByRole("button", { name: /^保\s*存$/ })).not.toBeDisabled();
  await page.getByRole("button", { name: "返回知识库列表", exact: true }).click();
  await expect(knowledgeCard).toContainText("已通过详情设置更新知识库");
  for (const key of ["Enter", "Space"]) {
    await knowledgeCard
      .getByRole("button", { name: `打开 ${knowledge.name}`, exact: true })
      .focus();
    await page.keyboard.press(key);
    await expect(page.getByRole("button", { name: "上传文档", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "返回知识库列表", exact: true }).click();
  }
  await page.getByRole("tab", { name: "Tool Registry", exact: true }).click();
  await expect(page.getByRole("article")).toHaveCount(13);
  await page.getByLabel("搜索工具", { exact: true }).fill("calculator");
  await page.getByLabel("搜索工具", { exact: true }).press("Enter");
  await expect(page.getByRole("article")).toHaveCount(1);
  const tool = page.getByRole("article", { name: "计算器", exact: true });
  await tool.getByRole("switch").click();
  await expect(tool.getByRole("switch")).not.toBeChecked();
  await page.reload();
  await expect(tool.getByRole("switch")).not.toBeChecked();
  await tool.getByRole("switch").click();
  await expect(tool.getByRole("switch")).toBeChecked();
  await tool.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByRole("dialog").getByLabel("管理备注").fill("工具卡片保存合同");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /确\s*定$/ })
    .click();
  await tool.getByRole("button", { name: "版本历史", exact: true }).click();
  await expect(page.getByRole("dialog", { name: /版本历史/ })).toBeVisible();
  await page
    .getByRole("dialog", { name: /版本历史/ })
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  expect((await page.request.post(`${api}/agents/${lastAgent}/publish`)).status()).toBe(201);
  await page.reload();
  await page.getByRole("tab", { name: "权限分配", exact: true }).click();
  await expect(page.getByRole("button", { name: /查看成员/ })).toBeEnabled();
  const roleName = await page.locator(".eap-permission-editor-head strong").first().textContent();
  await page.getByRole("checkbox", { name: "分配 卡片验收 Agent 10", exact: true }).check();
  await page.locator('.eap-table-pager [title="2"]').click();
  await expect(page.locator('.eap-table-pager [title="2"]')).toHaveClass(
    /ant-pagination-item-active/,
  );
  await expect(page.locator(".eap-permission-editor-head")).toContainText(roleName!);
  await expect(page.getByRole("button", { name: "保存分配", exact: true })).toBeEnabled();
  await expect(
    page.getByRole("checkbox", { name: "分配 卡片验收 Agent 10", exact: true }),
  ).toBeChecked();
  await page.screenshot({
    path: testInfo.outputPath("permissions-with-agents.png"),
    animations: "disabled",
  });
  expect(errors).toEqual([]);
});

test("分页边界、日期筛选、租户隔离与批量删除事务", async ({ page }) => {
  await login(page);
  const roles: { id: string }[] = [];
  for (const name of ["事务验收甲", "事务验收乙"]) {
    const response = await page.request.post(`${api}/identity/roles`, { data: { name } });
    expect(response.status()).toBe(201);
    roles.push((await response.json()) as { id: string });
  }
  roles.sort((a, b) => a.id.localeCompare(b.id));
  const userResponse = await page.request.post(`${api}/identity/users/managed`, {
    data: {
      username: "batch-contract-member",
      display_name: "批量删除合同人员",
      password: credentials.password,
      role_ids: [roles[1]!.id],
    },
  });
  expect(userResponse.status()).toBe(201);
  const rejected = await page.request.post(`${api}/identity/roles/batch-delete`, {
    data: { ids: roles.map((role) => role.id) },
  });
  expect(rejected.status()).toBe(409);
  for (const role of roles)
    expect((await page.request.get(`${api}/identity/roles/${role.id}`)).status()).toBe(200);
  const crossTenant = await page.request.post(
    `${api}/identity/roles/batch-delete?tenant_id=missing-tenant`,
    { data: { ids: [roles[0]!.id] } },
  );
  expect(crossTenant.status()).toBe(404);
  expect((await page.request.get(`${api}/identity/roles/${roles[0]!.id}`)).status()).toBe(200);
  const tenantResponse = await page.request.post(`${api}/identity/tenants`, {
    data: { code: "list-contract-tenant", name: "分页隔离租户" },
  });
  expect(tenantResponse.status()).toBe(201);
  const tenant = (await tenantResponse.json()) as { id: string };
  const tenantUserResponse = await page.request.post(
    `${api}/identity/users/managed?tenant_id=${tenant.id}`,
    {
      data: {
        username: "batch-contract-member",
        display_name: "其他租户同名账号",
        password: credentials.password,
      },
    },
  );
  expect(tenantUserResponse.status()).toBe(201);
  expect(((await tenantUserResponse.json()) as { tenant_id: string }).tenant_id).toBe(tenant.id);
  const empty = (await (
    await page.request.get(`${api}/identity/users?page=1&created_to=2000-01-01T00:00:00Z`)
  ).json()) as { total: number };
  expect(empty.total).toBe(0);
  const users = (await (
    await page.request.get(
      `${api}/identity/users?page=1&keyword=batch-contract-member&created_from=2000-01-01T00:00:00Z`,
    )
  ).json()) as { total: number; items: { created_at: string }[] };
  expect(users.total).toBe(1);
  expect(users.items[0]!.created_at).toBeTruthy();
  for (const resource of ["tenants", "organizations", "departments", "users", "roles"]) {
    const response = await page.request.get(`${api}/identity/${resource}?page=999&page_size=10`);
    expect(response.status()).toBe(200);
    const result = (await response.json()) as { page: number; total: number; items: unknown[] };
    expect(result.page).toBe(Math.max(1, Math.ceil(result.total / 10)));
    expect(result.items.length).toBeLessThanOrEqual(10);
  }
  for (const path of ["tools", "agents", "skills", "mcp-servers", "knowledge-bases"]) {
    expect((await page.request.get(`${api}/${path}?page=0`)).status()).toBe(422);
    expect((await page.request.get(`${api}/${path}?page=1&page_size=101`)).status()).toBe(422);
    const response = await page.request.get(`${api}/${path}?page=999&page_size=9`);
    expect(response.status()).toBe(200);
    const result = (await response.json()) as { page: number; total: number; items: unknown[] };
    expect(result.page).toBe(Math.max(1, Math.ceil(result.total / 9)));
    expect(result.items.length).toBeLessThanOrEqual(9);
  }
  const organization = (await (await page.request.get(`${api}/identity/organizations`)).json()) as {
    id: string;
  }[];
  const root = await page.request.post(`${api}/identity/departments`, {
    data: { code: "batch-root", name: "批量父部门", organization_id: organization[0]!.id },
  });
  expect(root.status()).toBe(201);
  const rootId = ((await root.json()) as { id: string }).id;
  const child = await page.request.post(`${api}/identity/departments`, {
    data: {
      code: "batch-child",
      name: "批量子部门",
      organization_id: organization[0]!.id,
      parent_id: rootId,
    },
  });
  expect(child.status()).toBe(201);
  const childId = ((await child.json()) as { id: string }).id;
  expect(
    (
      await page.request.post(`${api}/identity/departments/batch-delete`, {
        data: { ids: [rootId, childId] },
      })
    ).status(),
  ).toBe(204);
});
