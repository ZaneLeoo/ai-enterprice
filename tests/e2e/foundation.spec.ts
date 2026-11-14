import { expect, test } from "@playwright/test";

for (const target of [
  {
    name: "admin",
    url: "http://127.0.0.1:5173",
    title: "EAP 管理后台",
    heading: "企业 Agent 平台",
  },
  { name: "chat", url: "http://127.0.0.1:5174", title: "EAP 工作助手", heading: "登录 E-AI" },
]) {
  test(`${target.name} 页面可渲染且无横向溢出`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(target.url);
    await expect(page).toHaveTitle(target.title);
    await expect(page.getByRole("heading", { name: target.heading, exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`${target.name}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}

test("未知管理路径支持键盘返回首页", async ({ page }) => {
  await page.goto("http://127.0.0.1:5173/missing");
  await expect(page.getByRole("heading", { name: "页面不存在" })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "返回首页" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "企业 Agent 平台" })).toBeVisible();
});
