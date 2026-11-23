import { expect, test } from "@playwright/test";

const adminUrl = process.env.EAP_ADMIN_TEST_URL ?? "http://127.0.0.1:5173";

function buildFormats(styleLabel: string) {
  return [
    {
      format: "pptx",
      format_label: "PowerPoint 演示文稿 (.pptx)",
      summary: `16:9 宽屏「${styleLabel}」演示母版体系，内置安全留白区、标题栏与页码规范。`,
      page_spec: "16:9 宽屏 (13.333 × 7.5 in) · 安全边距 0.65 in",
      layout_components: [
        "封面页（主题色装饰条 + 主副标题 + 汇报元信息条）",
        "核心 KPI 指标卡行（顶部色条 + 大号数值 + 同比变化标注）",
      ],
      preview_sections: ["封面页", "核心指标概览"],
      helper_functions: [
        "eap_office_kit.pptx_new",
        "eap_office_kit.pptx_add_cover",
        "eap_office_kit.pptx_add_kpi_cards",
      ],
    },
    {
      format: "docx",
      format_label: "Word 文档 (.docx)",
      summary: `A4 标准公文/方案「${styleLabel}」版式，全量绑定中文字体、摘要框与跨页续表头。`,
      page_spec: "A4 纵向 (210 × 297 mm) · 页边距上下 2.2 cm / 左右 2.4 cm",
      layout_components: [
        "文档封面/题头区（主题色分隔线 + 标题副标题 + 编制信息表）",
        "结论摘要 Callout 框（左侧主题色竖条 + 柔和浅底）",
      ],
      preview_sections: ["文档题头与编制信息", "核心结论摘要框"],
      helper_functions: [
        "eap_office_kit.docx_new",
        "eap_office_kit.docx_add_callout",
        "eap_office_kit.docx_add_table",
      ],
    },
    {
      format: "xlsx",
      format_label: "Excel 工作簿 (.xlsx)",
      summary: `面向经营分析与明细报表的「${styleLabel}」表格规范，自动冻结表头、适配中文列宽与横向打印。`,
      page_spec: "横向 A4 自适应单页宽 (fitToWidth=1) · 冻结首行表头",
      layout_components: [
        "顶部主题色标题横幅与汇总说明",
        "品牌深色表头 + 交替斑马纹数据行 + 细灰色网格线",
      ],
      preview_sections: ["报表标题与口径说明", "冻结主题色表头"],
      helper_functions: ["eap_office_kit.get_theme", "eap_office_kit.xlsx_style_sheet"],
    },
  ];
}

const PRESET_STYLES = [
  {
    id: "business_blue",
    name: "商务蓝",
    tagline: "清晰专业的现代企业蓝白视觉，默认推荐",
    description:
      "以 #1952E6 商务蓝为核心识别色，搭配纯净白底与浅蓝灰信息卡片，兼顾对外方案呈现力与内部汇报可读性。",
    suitable_for: ["对外方案", "季度/年度汇报", "项目立项"],
    palette: {
      primary: "#1952E6",
      primary_dark: "#123BB0",
      accent: "#0EA5E9",
      ink: "#0F172A",
      muted: "#475569",
      surface: "#F4F7FE",
      border: "#D7E2FA",
      chart_colors: ["#1952E6", "#0EA5E9", "#10B981", "#F59E0B", "#6366F1"],
    },
    typography: {
      font_family: "Noto Sans CJK SC",
      cover_title_pt: 34,
      heading_pt: 20,
      body_pt: 12,
      caption_pt: 10,
      line_spacing: "1.35x",
    },
    formats: buildFormats("商务蓝"),
  },
  {
    id: "minimal_mono",
    name: "现代极简黑白灰",
    tagline: "克制利落的高对比黑白灰编辑风格",
    description:
      "借鉴顶级咨询与科技团队文档美学，以炭黑标题、精炼灰阶层次和极少量强调色突出数据与核心结论，避免多余装饰。",
    suitable_for: ["产品评审", "技术架构方案", "研发周报"],
    palette: {
      primary: "#18181B",
      primary_dark: "#09090B",
      accent: "#2563EB",
      ink: "#09090B",
      muted: "#52525B",
      surface: "#F4F4F5",
      border: "#E4E4E7",
      chart_colors: ["#18181B", "#52525B", "#2563EB", "#71717A", "#A1A1AA"],
    },
    typography: {
      font_family: "Noto Sans CJK SC",
      cover_title_pt: 34,
      heading_pt: 20,
      body_pt: 12,
      caption_pt: 10,
      line_spacing: "1.4x",
    },
    formats: buildFormats("现代极简黑白灰"),
  },
  {
    id: "executive_report",
    name: "稳重汇报风",
    tagline: "深海军蓝与暖琥珀点缀的管理层汇报风格",
    description:
      "采用沉稳的深海军蓝主调配克制暖琥珀点缀与暖灰卡片底色，强调结论层次、风险提示与财务经营数字的正式感。",
    suitable_for: ["高管/董事会汇报", "制度规范", "审计/合规报告"],
    palette: {
      primary: "#1E3A5F",
      primary_dark: "#132640",
      accent: "#B45309",
      ink: "#1C1917",
      muted: "#57534E",
      surface: "#F5F5F4",
      border: "#D6D3D1",
      chart_colors: ["#1E3A5F", "#B45309", "#0F766E", "#475569", "#9A3412"],
    },
    typography: {
      font_family: "Noto Sans CJK SC",
      cover_title_pt: 32,
      heading_pt: 19,
      body_pt: 12,
      caption_pt: 10,
      line_spacing: "1.4x",
    },
    formats: buildFormats("稳重汇报风"),
  },
];

test.describe("V2-08 办公文档企业模板与后台预置模板查看页", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("展示预置风格卡片、切换格式预览、查看详情抽屉并切换默认风格", async ({ page }) => {
    let defaultStyle = "business_blue";
    let updatedAt: string | null = null;
    const putPayloads: Array<Record<string, unknown>> = [];

    const buildCatalog = () => ({
      default_style: defaultStyle,
      updated_at: updatedAt,
      custom_upload_supported: false,
      styles: PRESET_STYLES.map((style) => ({
        ...style,
        is_default: style.id === defaultStyle,
      })),
    });

    await page.route("**/api/v1/admin/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const method = route.request().method();

      if (path.endsWith("/session")) {
        await route.fulfill({ json: { configured: true, username: "admin" } });
        return;
      }
      if (path.endsWith("/identity/organization")) {
        await route.fulfill({ json: { id: "t-1", name: "默认企业", enabled: true } });
        return;
      }
      if (path.endsWith("/identity/tenants")) {
        await route.fulfill({
          json: [{ id: "t-1", code: "default", name: "默认企业", description: "", enabled: true }],
        });
        return;
      }
      if (path.endsWith("/models/defaults")) {
        await route.fulfill({
          json: { llm: null, vision: null, embedding: null, rerank: null },
        });
        return;
      }
      if (path.endsWith("/office-templates") && method === "GET") {
        await route.fulfill({ json: buildCatalog() });
        return;
      }
      if (path.endsWith("/office-templates/default") && method === "PUT") {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        putPayloads.push(body);
        defaultStyle = String(body.default_style ?? "business_blue");
        updatedAt = "2026-11-23T03:40:00Z";
        await route.fulfill({ json: buildCatalog() });
        return;
      }
      await route.fulfill({ json: [] });
    });

    await page.goto(`${adminUrl}/?tab=office-templates`);

    // 1. 展示 3 张预置模板卡片，商务蓝标注当前默认，不包含上传自定义母版按钮
    const blueCard = page.getByTestId("office-template-card-business_blue");
    const monoCard = page.getByTestId("office-template-card-minimal_mono");
    const execCard = page.getByTestId("office-template-card-executive_report");

    await expect(blueCard).toBeVisible();
    await expect(monoCard).toBeVisible();
    await expect(execCard).toBeVisible();

    await expect(blueCard.getByRole("heading", { name: "商务蓝" })).toBeVisible();
    await expect(monoCard.getByRole("heading", { name: "现代极简黑白灰" })).toBeVisible();
    await expect(execCard.getByRole("heading", { name: "稳重汇报风" })).toBeVisible();

    await expect(blueCard.getByText("当前默认")).toBeVisible();
    await expect(blueCard.getByRole("button", { name: "已是默认风格" })).toBeDisabled();
    await expect(page.getByRole("button", { name: /上传/ })).toHaveCount(0);

    // 2. 切换顶部格式筛选分段控件（PPT 演示 / Word 文档 / Excel 表格）切换对应版式示意图
    await expect(blueCard.getByLabel("商务蓝 PPT 版式示意图")).toBeVisible();

    await page.getByText("Word 文档", { exact: true }).click();
    await expect(blueCard.getByLabel("商务蓝 Word 版式示意图")).toBeVisible();
    await expect(blueCard.getByLabel("商务蓝 PPT 版式示意图")).toHaveCount(0);

    await page.getByText("Excel 表格", { exact: true }).click();
    await expect(blueCard.getByLabel("商务蓝 Excel 版式示意图")).toBeVisible();
    await expect(blueCard.getByLabel("商务蓝 Word 版式示意图")).toHaveCount(0);

    await page.getByText("PPT 演示", { exact: true }).click();
    await expect(blueCard.getByLabel("商务蓝 PPT 版式示意图")).toBeVisible();

    // 3. 点击「查看模板详情」打开 Drawer 展示 Noto Sans CJK SC、色板十六进制码与 eap_office_kit 接口标签
    await blueCard.getByRole("button", { name: "查看模板详情" }).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText("Noto Sans CJK SC")).toBeVisible();
    await expect(drawer.getByText("#1952E6")).toBeVisible();
    await expect(drawer.getByText("#0EA5E9")).toBeVisible();
    await expect(drawer.getByText("eap_office_kit.pptx_new")).toBeVisible();
    await expect(drawer.getByText("eap_office_kit.docx_new")).toBeVisible();
    await expect(drawer.getByText("eap_office_kit.xlsx_style_sheet")).toBeVisible();

    await drawer.getByRole("button", { name: "关闭" }).click();
    await expect(drawer).toBeHidden();

    // 4. 点击「稳重汇报风」的「设为默认风格」触发 PUT 并更新默认状态
    const putPromise = page.waitForRequest(
      (req) =>
        req.url().includes("/api/v1/admin/office-templates/default") && req.method() === "PUT",
    );
    await execCard.getByRole("button", { name: "设为默认风格" }).click();
    const putReq = await putPromise;
    expect(putReq.postDataJSON()).toEqual({ default_style: "executive_report" });
    expect(putPayloads).toEqual([{ default_style: "executive_report" }]);

    await expect(execCard.getByText("当前默认")).toBeVisible();
    await expect(execCard.getByRole("button", { name: "已是默认风格" })).toBeDisabled();
    await expect(blueCard.getByText("当前默认")).toHaveCount(0);
    await expect(blueCard.getByRole("button", { name: "设为默认风格" })).toBeEnabled();
  });
});
