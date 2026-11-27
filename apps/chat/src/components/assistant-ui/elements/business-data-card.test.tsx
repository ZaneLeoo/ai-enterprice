import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BusinessDataCard,
  getDataColumnCellClass,
  splitBusinessDataColumns,
  type BusinessDataPayload,
} from "./business-data-card";
import {
  BUSINESS_DATA_COMPONENT_ID,
  hasBusinessDataComponent,
  isRenderableBusinessDataToolCall,
  parseBusinessDataResult,
} from "./business-data-tool.aui";

const SAMPLE_DATA: BusinessDataPayload = {
  title: "本月采购订单执行台账",
  entity_badge: "采购订单 · 11月",
  subtitle: "共 2 笔主单 · 已筛选有效业务单据",
  summary_metrics: [
    { label: "订单笔数", value: "2 笔", emphasis: false },
    { label: "含税总额", value: "¥38,400.00", emphasis: true },
  ],
  columns: [
    { key: "order_no", label: "单据号", align: "start", priority: "primary" },
    {
      key: "delivery_date",
      label: "交期",
      align: "start",
      priority: "secondary",
      combine_under: "order_no",
    },
    { key: "supplier", label: "供应商", align: "start", priority: "primary" },
    { key: "amount", label: "含税金额", align: "end", priority: "primary" },
    { key: "warehouse", label: "收货仓库", align: "start", priority: "secondary" },
  ],
  rows: [
    {
      order_no: "PO-20261127-001",
      delivery_date: "2026-12-05",
      supplier: "华东精密制造",
      amount: 36000,
      warehouse: "一号主仓",
    },
    {
      order_no: "PO-20261127-002",
      delivery_date: "2026-12-08",
      supplier: "深圳精工轴承",
      amount: 2400.5,
      warehouse: "二号备品仓",
    },
  ],
  scope_note:
    "仅包含 2026-11-01 至 2026-11-27 期间已审核且未作废的采购订单，含税总额按本位币 CNY 折算并保留两位小数，不包含草稿单据与内部调拨单据；若存在分批入库记录则按最新主单汇总口径统计，跨月退货冲减计入实际入账所属月份并保留原始单据追溯凭证编号。",
};

describe("BusinessDataCard", () => {
  it("renders leading KPI metrics, compact primary columns with combined sublines, and expand toggle", () => {
    const html = renderToStaticMarkup(<BusinessDataCard payload={SAMPLE_DATA} />);

    expect(html).toContain('data-slot="business-data-card"');
    expect(html).toContain('data-view="compact"');
    expect(html).toContain("本月采购订单执行台账");
    expect(html).toContain('data-slot="business-data-entity"');
    expect(html).toContain("采购订单 · 11月");

    // Leading KPI summary strip appears before table
    const metricsPos = html.indexOf('data-slot="business-data-metrics"');
    const tablePos = html.indexOf("<table");
    expect(metricsPos).toBeGreaterThan(-1);
    expect(tablePos).toBeGreaterThan(metricsPos);
    expect(html).toContain("¥38,400.00");

    // Compact view shows primary columns and merges combine_under values into subline
    expect(html).toContain("单据号");
    expect(html).toContain("供应商");
    expect(html).toContain("含税金额");
    expect(html).toContain('data-slot="business-data-subline"');
    expect(html).toContain("交期：2026-12-05");
    expect(html).not.toContain("收货仓库");
    expect(html).not.toContain("一号主仓");

    // Expand toggle shows total columns count
    expect(html).toContain('data-slot="business-data-toggle"');
    expect(html).toContain("展开完整 5 列");

    // Long scope note (> 120 chars) collapses with clamp and toggle button
    expect(html).toContain('data-slot="business-data-scope"');
    expect(html).toContain("统计口径：");
    expect(html).toContain("line-clamp-2");
    expect(html).toContain('data-slot="business-data-scope-toggle"');
    expect(html).toContain("展开口径");
  });

  it("renders full view without toggle when all columns are standalone primary and handles empty state", () => {
    const flatPayload: BusinessDataPayload = {
      title: "设备点检异常记录",
      columns: [
        { key: "code", label: "设备编号", align: "start", priority: "primary" },
        { key: "note", label: "异常说明", align: "start", priority: "primary" },
        { key: "count", label: "次数", align: "end", priority: "primary" },
      ],
      rows: [],
      empty_message: "当前班次未发现点检异常",
      scope_note: "统计本日白班巡检记录。",
    };

    const html = renderToStaticMarkup(<BusinessDataCard payload={flatPayload} />);
    expect(html).toContain('data-view="full"');
    expect(html).not.toContain('data-slot="business-data-toggle"');
    expect(html).toContain('data-slot="business-data-empty"');
    expect(html).toContain("当前班次未发现点检异常");
    expect(html).not.toContain('data-slot="business-data-scope-toggle"');

    const defaultEmptyHtml = renderToStaticMarkup(
      <BusinessDataCard payload={{ ...flatPayload, empty_message: null }} />,
    );
    expect(defaultEmptyHtml).toContain("暂无符合条件的记录");
  });

  it("derives column wrap classes strictly from data widths and splits columns cleanly", () => {
    expect(
      getDataColumnCellClass({ key: "code", label: "编码", align: "start" }, [{ code: "MAT-001" }]),
    ).toBe("whitespace-nowrap");

    expect(
      getDataColumnCellClass({ key: "qty", label: "数量", align: "end" }, [{ qty: 1200 }]),
    ).toBe("text-right whitespace-nowrap");

    expect(
      getDataColumnCellClass({ key: "remark", label: "备注", align: "start" }, [
        { remark: "这是一段超过二十二个视觉宽度的通用业务备注说明文本" },
      ]),
    ).toContain("min-w-[11rem]");

    const split = splitBusinessDataColumns(SAMPLE_DATA.columns);
    expect(split.canToggle).toBe(true);
    expect(split.primaryStandalone.map((c) => c.key)).toEqual(["order_no", "supplier", "amount"]);
    expect(split.combinedByParent.get("order_no")?.map((c) => c.key)).toEqual(["delivery_date"]);
  });

  it("validates business data tool result with Zod and enforces uiComponents authorization", () => {
    const artifact = { uiComponents: [{ id: BUSINESS_DATA_COMPONENT_ID, version: 1 }] };
    const result = { ui_component: BUSINESS_DATA_COMPONENT_ID, data: SAMPLE_DATA };

    expect(hasBusinessDataComponent(artifact)).toBe(true);
    expect(hasBusinessDataComponent({ uiComponents: [] })).toBe(false);
    expect(
      hasBusinessDataComponent({ uiComponents: [{ id: BUSINESS_DATA_COMPONENT_ID, version: 0 }] }),
    ).toBe(false);

    expect(parseBusinessDataResult(result)?.data.title).toBe(SAMPLE_DATA.title);
    expect(parseBusinessDataResult({ error: "invalid_business_data" })).toBeNull();
    expect(
      parseBusinessDataResult({
        ui_component: BUSINESS_DATA_COMPONENT_ID,
        data: {
          ...SAMPLE_DATA,
          columns: [{ key: "s1", label: "只有辅助列", priority: "secondary" }],
          rows: [],
        },
      }),
    ).toBeNull();
    expect(
      parseBusinessDataResult({
        ui_component: BUSINESS_DATA_COMPONENT_ID,
        data: {
          ...SAMPLE_DATA,
          rows: [{ unknown_col: "bad" }],
        },
      }),
    ).toBeNull();

    expect(
      isRenderableBusinessDataToolCall({
        type: "tool-call",
        toolName: "present_business_data",
        status: { type: "complete" },
        isError: false,
        artifact,
        result,
      }),
    ).toBe(true);

    expect(
      isRenderableBusinessDataToolCall({
        type: "tool-call",
        toolName: "present_business_data",
        status: { type: "complete" },
        isError: false,
        artifact: { uiComponents: [] },
        result,
      }),
    ).toBe(false);
  });
});
