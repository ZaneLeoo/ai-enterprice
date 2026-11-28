import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { UiComponentsPanel } from "./UiComponentsPanel";
import type { Catalog, UiComponent } from "./catalog";

function makeComponent(
  id: string,
  name: string,
  displayName: string,
  source: UiComponent["source"],
  version: number,
): UiComponent {
  return {
    id,
    name,
    display_name: displayName,
    source,
    description: `${displayName}描述`,
    enabled: true,
    current_version: version,
  };
}

function makeCatalog(uiComponents: UiComponent[]): Catalog {
  return {
    models: [],
    agents: [],
    skills: [],
    tools: [],
    mcp: [],
    knowledge: [],
    uiComponents,
    users: [],
    roles: [],
    departments: [],
    organization: null,
    tenants: [],
    organizations: [],
  };
}

const FOUR_COMPONENTS: UiComponent[] = [
  makeComponent(
    "assistant-ui:generative-ui",
    "generative_ui",
    "Generative UI Vocabulary",
    "assistant-ui",
    4,
  ),
  makeComponent("eap:business-action-card", "business_action_card", "业务单据确认卡片", "eap", 3),
  makeComponent("eap:business-data-card", "business_data_card", "业务数据列表卡片", "eap", 2),
  makeComponent("eap:business-detail-card", "business_detail_card", "业务单据详情卡片", "eap", 1),
];

describe("UiComponentsPanel", () => {
  it("renders all four governed UI components including business-detail-card", () => {
    const html = renderToStaticMarkup(
      <UiComponentsPanel
        data={makeCatalog(FOUR_COMPONENTS)}
        loading={false}
        busy=""
        action={vi.fn(async () => true)}
        read={vi.fn(async () => true)}
      />,
    );

    expect(html).toContain("全部组件 (4)");
    expect(html).toContain("业务 · 平台自研 EAP (3)");
    expect(html).toContain("业务单据确认卡片");
    expect(html).toContain("业务数据列表卡片");
    expect(html).toContain("业务单据详情卡片");
  });

  it("renders business-detail-card live preview with progress rail and related docs", () => {
    const detailOnly = [FOUR_COMPONENTS[3]!];
    const html = renderToStaticMarkup(
      <UiComponentsPanel
        data={makeCatalog(detailOnly)}
        loading={false}
        busy=""
        action={vi.fn(async () => true)}
        read={vi.fn(async () => true)}
      />,
    );

    expect(html).toContain("present_business_detail（业务单据详情卡片）");
    expect(html).toContain("上下游执行进度");
    expect(html).toContain("订单审核");
    expect(html).toContain("采购到货");
    expect(html).toContain("关联上下游单据");
    expect(html).toContain("#SH20261126001");
  });

  it("renders business-action-card preview with single/batch mode switcher", () => {
    const actionOnly = [FOUR_COMPONENTS[1]!];
    const html = renderToStaticMarkup(
      <UiComponentsPanel
        data={makeCatalog(actionOnly)}
        loading={false}
        busy=""
        action={vi.fn(async () => true)}
        read={vi.fn(async () => true)}
      />,
    );

    expect(html).toContain("confirm_action（单笔/批量业务单据确认）");
    expect(html).toContain("单笔单据");
    expect(html).toContain("批量多单");
  });
});
