import { expect, test } from "@playwright/test";

const chatUrl = process.env.EAP_CHAT_TEST_URL ?? "http://127.0.0.1:5174";

test.describe("V2-06 左下角账户菜单、统一设置弹窗、个人记忆与桌面 AGENTS.md", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("Web 端可通过账户菜单打开左右分栏设置弹窗并完整管理个人记忆", async ({ page }) => {
    let settings = {
      enabled: true,
      auto_extract: true,
      updated_at: "2026-11-21T10:00:00Z",
    };
    let items = [
      {
        id: "mem-1",
        content: "汇报偏好三点式结论先行",
        category: "preference",
        source: "auto",
        source_session_id: null,
        created_at: "2026-11-21T09:00:00Z",
        updated_at: "2026-11-21T09:00:00Z",
      },
    ];
    let counter = 2;

    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const method = route.request().method();

      if (path.endsWith("/auth/session")) {
        await route.fulfill({
          json: {
            authenticated: true,
            tenant_id: "t1",
            user_id: "u1",
            username: "dylan",
            display_name: "林志豪",
          },
        });
        return;
      }
      if (path.endsWith("/agents")) {
        await route.fulfill({
          json: [
            {
              id: "agent-1",
              name: "通用Agent",
              description: "默认助手",
              published_version: 1,
              ui_components: [],
              web_search_available: false,
              local_workspace_available: false,
              models: [{ id: "m-1", name: "deepseek", vision: true }],
            },
          ],
        });
        return;
      }
      if (path.endsWith("/sessions")) {
        await route.fulfill({ json: [] });
        return;
      }
      if (path.endsWith("/memories") && method === "GET") {
        await route.fulfill({ json: { settings, items, max_items: 100 } });
        return;
      }
      if (path.endsWith("/memories/settings") && method === "PATCH") {
        const body = route.request().postDataJSON() as Record<string, boolean>;
        settings = {
          ...settings,
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          ...(body.auto_extract !== undefined ? { auto_extract: body.auto_extract } : {}),
          updated_at: "2026-11-21T10:05:00Z",
        };
        await route.fulfill({ json: settings });
        return;
      }
      if (path.endsWith("/memories") && method === "POST") {
        const body = route.request().postDataJSON() as { content: string; category: string };
        const created = {
          id: `mem-${counter++}`,
          content: body.content,
          category: body.category,
          source: "manual",
          source_session_id: null,
          created_at: "2026-11-21T10:06:00Z",
          updated_at: "2026-11-21T10:06:00Z",
        };
        items = [created, ...items];
        await route.fulfill({ status: 201, json: created });
        return;
      }
      if (path.includes("/memories/mem-") && method === "PATCH") {
        const id = path.split("/").pop()!;
        const body = route.request().postDataJSON() as { content?: string; category?: string };
        items = items.map((item) =>
          item.id === id
            ? {
                ...item,
                ...(body.content !== undefined ? { content: body.content } : {}),
                ...(body.category !== undefined ? { category: body.category } : {}),
              }
            : item,
        );
        const updated = items.find((item) => item.id === id)!;
        await route.fulfill({ json: updated });
        return;
      }
      if (path.includes("/memories/mem-") && method === "DELETE") {
        const id = path.split("/").pop()!;
        items = items.filter((item) => item.id !== id);
        await route.fulfill({ status: 204 });
        return;
      }
      if (path.endsWith("/memories") && method === "DELETE") {
        items = [];
        await route.fulfill({ status: 204 });
        return;
      }
      await route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
    });

    await page.goto(chatUrl);

    // 点击左下角账户菜单按钮
    await page.getByRole("button", { name: "账户菜单" }).click();
    const accountMenu = page.locator('[data-slot="eap_account-menu"]');
    await expect(accountMenu).toBeVisible();
    await expect(accountMenu).toContainText("林志豪");
    await expect(accountMenu).toContainText("@dylan");

    // 点击「设置」进入通用页签
    await accountMenu.getByRole("button", { name: "设置" }).click();
    const dialog = page.locator('[data-slot="eap_settings-dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("tab", { name: "通用" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByRole("tab", { name: "项目规范" })).toHaveCount(0);
    await expect(dialog).toContainText("外观主题");

    // 验证外观主题切换与刷新持久化
    const html = page.locator("html");
    const lightOption = dialog.locator('[data-slot="theme-option-light"]');
    const darkOption = dialog.locator('[data-slot="theme-option-dark"]');
    await expect(lightOption).toHaveAttribute("aria-checked", "true");
    await expect(html).not.toHaveClass(/\bdark\b/);

    await darkOption.click();
    await expect(darkOption).toHaveAttribute("aria-checked", "true");
    await expect(dialog).toContainText("当前：深色");
    await expect(html).toHaveClass(/\bdark\b/);
    await expect(html).toHaveAttribute("data-theme", "dark");
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem("eap.chat.theme")))
      .toBe("dark");

    // 刷新页面后应保持深色主题
    await page.reload();
    await expect(html).toHaveClass(/\bdark\b/);
    await expect(html).toHaveAttribute("data-theme", "dark");

    // 重新打开账户菜单 -> 设置，切回浅色主题
    await page.getByRole("button", { name: "账户菜单" }).click();
    await expect(accountMenu).toBeVisible();
    await accountMenu.getByRole("button", { name: "设置" }).click();
    await expect(dialog).toBeVisible();
    await expect(darkOption).toHaveAttribute("aria-checked", "true");
    await lightOption.click();
    await expect(lightOption).toHaveAttribute("aria-checked", "true");
    await expect(dialog).toContainText("当前：浅色");
    await expect(html).not.toHaveClass(/\bdark\b/);
    await expect(html).toHaveAttribute("data-theme", "light");

    // 切换到「个人记忆」页签
    await dialog.getByRole("tab", { name: /个人记忆/ }).click();
    await expect(dialog).toContainText("汇报偏好三点式结论先行");
    await expect(dialog).toContainText("自动提炼");

    // 切换静默自动提炼开关
    const autoSwitch = dialog.getByRole("switch", { name: "对话后自动提炼" });
    await expect(autoSwitch).toBeChecked();
    await autoSwitch.click();
    await expect(autoSwitch).not.toBeChecked();

    // 手动新增一条记忆
    await dialog.getByRole("textbox", { name: "新增个人记忆内容" }).fill("负责华东区供应链分析");
    await dialog.getByLabel("记忆分类").selectOption("role");
    await dialog.getByRole("button", { name: "添加" }).click();
    await expect(dialog).toContainText("负责华东区供应链分析");
    await expect(dialog).toContainText("已保存 2 / 100 条");

    // 编辑第一条记忆
    await dialog
      .locator('[data-slot="eap_memory-item"]')
      .first()
      .getByRole("button", { name: "编辑记忆" })
      .click();
    const editor = dialog.getByRole("textbox", { name: "编辑记忆内容" });
    await editor.fill("长期负责华东与华南供应链运营分析");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toContainText("长期负责华东与华南供应链运营分析");

    // 删除单条记忆
    await dialog
      .locator('[data-slot="eap_memory-item"]')
      .last()
      .getByRole("button", { name: "删除记忆" })
      .click();
    await expect(dialog).toContainText("已保存 1 / 100 条");

    // 二次确认清空全部
    await dialog.getByRole("button", { name: "清空全部" }).click();
    await dialog.getByRole("button", { name: "确认清空" }).click();
    await expect(dialog).toContainText("还没有保存个人记忆");
  });

  test("桌面端本地工作区只读加载 AGENTS.md 并在底栏与设置弹窗可见", async ({ page }) => {
    await page.addInitScript(() => {
      const rules = {
        filename: "AGENTS.md",
        content: "# 研发规范\n- 所有文档统一使用简体中文输出。\n- 代码提交前必须通过 pnpm check。",
        bytes: 96,
        truncated: false,
      };
      (window as unknown as Record<string, unknown>).eapDesktop = {
        isDesktop: true,
        platform: "win32",
        capabilities: {
          saveArtifact: true,
          pptxRead: true,
          undoChange: true,
          watchDir: true,
          dropPath: true,
          projectRules: true,
          updateCheck: true,
        },
        getAppInfo: async () => ({ name: "企好AI", version: "0.1.0" }),
        openExternalUrl: async () => ({ ok: true }),
        selectDirectory: async () => ({ path: "C:\\Projects\\Demo", name: "Demo" }),
        recentDirectories: async () => [{ path: "C:\\Projects\\Demo", name: "Demo", exists: true }],
        activateDirectory: async (p: string) => ({ path: p, name: "Demo" }),
        lease: async () => ({
          workspaceId: "11111111-1111-4111-8111-111111111111",
          root: "C:\\Projects\\Demo",
          name: "Demo",
          mode: "guarded",
          projectRules: rules,
        }),
        updateMode: async (_sid: string, mode: string) => ({ ok: true, mode }),
        release: async () => {},
        clear: async () => {},
        respondApproval: async () => ({ resolved: true }),
        onApprovalRequest: () => () => {},
        onApprovalDismissed: () => () => {},
        listDir: async () => [],
        readPreview: async () => ({
          kind: "markdown",
          relativePath: "AGENTS.md",
          size: 96,
          mtimeMs: Date.now(),
          ext: ".md",
          content: rules.content,
        }),
        readProjectRules: async () => rules,
        revealInFolder: async () => ({ ok: true }),
        openPath: async () => ({ ok: true }),
      };
    });

    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path.endsWith("/auth/session")) {
        await route.fulfill({
          json: {
            authenticated: true,
            tenant_id: "t1",
            user_id: "u1",
            username: "dylan",
            display_name: "林志豪",
          },
        });
        return;
      }
      if (path.endsWith("/agents")) {
        await route.fulfill({
          json: [
            {
              id: "agent-1",
              name: "通用Agent",
              description: "默认助手",
              published_version: 1,
              ui_components: [],
              web_search_available: false,
              local_workspace_available: true,
              models: [{ id: "m-1", name: "deepseek", vision: true }],
            },
          ],
        });
        return;
      }
      if (path.endsWith("/sessions")) {
        await route.fulfill({ json: [] });
        return;
      }
      if (path.endsWith("/memories")) {
        await route.fulfill({
          json: {
            settings: { enabled: true, auto_extract: true, updated_at: "2026-11-21T10:00:00Z" },
            items: [],
            max_items: 100,
          },
        });
        return;
      }
      if (path.endsWith("/desktop/release")) {
        await route.fulfill({
          json: {
            latest_version: "0.2.0",
            min_version: "0.1.0",
            download_url: "https://intranet.example/QiHaoAI-Desktop-0.2.0-win-x64.exe",
            release_notes: "新增深色模式与项目文件夹",
            platform: "win32",
          },
        });
        return;
      }
      await route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
    });

    await page.goto(chatUrl);

    // 启动后顶部出现版本更新横幅，可点击忽略隐藏
    const updateBanner = page.locator('[data-slot="eap_desktop-update-banner"]');
    await expect(updateBanner).toBeVisible();
    await expect(updateBanner).toContainText("v0.2.0");
    await expect(updateBanner).toContainText("v0.1.0");
    await updateBanner.getByRole("button", { name: "忽略版本更新提示" }).click();
    await expect(updateBanner).toBeHidden();

    // 切换到「本地电脑」并自动选中 Demo 目录
    await page.getByRole("button", { name: "选择运行环境" }).click();
    await page.getByRole("button", { name: /本地电脑/ }).click();
    await expect(page.locator('[data-slot="desktop-project-rules-badge"]')).toContainText(
      "AGENTS.md",
    );

    // 打开设置弹窗 -> 切换到「桌面端」页签可见桌面客户端版本信息与更新操作
    await page.getByRole("button", { name: "账户菜单" }).click();
    await page
      .locator('[data-slot="eap_account-menu"]')
      .getByRole("button", { name: "设置" })
      .click();
    const dialog = page.locator('[data-slot="eap_settings-dialog"]');
    const desktopTab = dialog.getByRole("tab", { name: "桌面端" });
    await expect(desktopTab).toBeVisible();
    await desktopTab.click();
    const versionSection = dialog.locator('[data-slot="eap_desktop-version-section"]');
    await expect(versionSection).toBeVisible();
    await expect(versionSection).toContainText("当前版本：v0.1.0");
    await expect(versionSection).toContainText("服务端最新：v0.2.0");
    await expect(versionSection.getByRole("button", { name: "下载新版安装包" })).toBeVisible();
    await expect(versionSection.getByRole("button", { name: "检查更新" })).toBeVisible();

    // 「项目规范」页签可见且展示只读 AGENTS.md 内容
    const rulesTab = dialog.getByRole("tab", { name: "项目规范" });
    await expect(rulesTab).toBeVisible();
    await rulesTab.click();
    await expect(dialog).toContainText("Demo / AGENTS.md");
    await expect(dialog).toContainText("所有文档统一使用简体中文输出");
  });
});
