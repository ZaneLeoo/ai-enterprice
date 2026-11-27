import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  BusinessActionCard,
  extractStateTransition,
  formatReferenceDisplay,
  getColumnCellClass,
  type BusinessActionPayload,
} from "./business-action-card";
import { deriveConfirmationExecutions } from "./confirmation-tool.aui";
import { GenerativeChart } from "./generative-chart";

const SAMPLE_PO: BusinessActionPayload = {
  action_type: "create",
  document_type: "采购订单",
  title: "确认创建采购订单",
  summary: "请核对供应商及物料明细后确认提交。",
  reference_id: "val-20261125-001",
  header_fields: [
    { label: "供应商", value: "深圳华强电子有限公司", emphasis: true },
    { label: "业务日期", value: "2026-11-25" },
    { label: "币种", value: "CNY" },
  ],
  items_title: "采购明细",
  columns: [
    { key: "code", label: "物料编码", align: "start" },
    { key: "name", label: "物料名称", align: "start" },
    { key: "qty", label: "数量", align: "end" },
    { key: "amount", label: "含税金额", align: "end" },
  ],
  rows: [
    { code: "MAT-01", name: "工业传感器", qty: 100, amount: "4,500.00" },
    { code: "MAT-02", name: "屏蔽线缆", qty: 50, amount: "925.00" },
  ],
  footer_totals: [
    { label: "合计数量", value: "150" },
    { label: "含税总额", value: "¥5,425.00", emphasis: true },
  ],
  warnings: ["物料 MAT-02 当前库存充足，请确认采购数量。"],
  confirm_label: "确认创建采购订单",
  cancel_label: "取消",
};

describe("BusinessActionCard", () => {
  it("renders structured header fields, line-items table, totals, warnings and interactive confirm/cancel controls when pending", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const html = renderToStaticMarkup(
      <BusinessActionCard
        confirmationId="11111111-1111-4111-8111-111111111111"
        payload={SAMPLE_PO}
        status="pending"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(html).toContain('data-slot="business-action-card"');
    expect(html).toContain('data-status="pending"');
    expect(html).toContain("采购订单");
    expect(html).toContain("深圳华强电子有限公司");
    expect(html).toContain("工业传感器");
    expect(html).toContain("¥5,425.00");
    expect(html).toContain("MAT-02 当前库存充足");
    expect(html).toContain('aria-label="确认备注"');
    expect(html).toContain("确认创建采购订单");
    expect(html).toContain("取消");
  });

  it("renders an immutable audit receipt without interactive buttons when settled", () => {
    const html = renderToStaticMarkup(
      <BusinessActionCard
        confirmationId="11111111-1111-4111-8111-111111111111"
        payload={SAMPLE_PO}
        status="confirmed"
        comment="价格已核对"
      />,
    );

    expect(html).toContain('data-status="confirmed"');
    expect(html).toContain("已确认");
    expect(html).toContain("已确认并继续执行");
    expect(html).toContain("备注：价格已核对");
    expect(html).not.toContain('aria-label="确认备注"');
    expect(html).not.toContain("<button");
  });

  it("supports header-only single table and multi-subtable tabbed documents", () => {
    const singleHtml = renderToStaticMarkup(
      <BusinessActionCard
        confirmationId="22222222-2222-4222-8222-222222222222"
        payload={{
          action_type: "review",
          document_type: "采购入库单",
          title: "确认审核入库单",
          header_fields: [{ label: "单号", value: "PORK20261125034", emphasis: true }],
        }}
        status="pending"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(singleHtml).toContain("审核单据");
    expect(singleHtml).toContain("PORK20261125034");
    expect(singleHtml).not.toContain("<table");

    const multiHtml = renderToStaticMarkup(
      <BusinessActionCard
        confirmationId="33333333-3333-4333-8333-333333333333"
        payload={{
          action_type: "create",
          document_type: "BOM 导入",
          title: "确认导入产品 BOM",
          header_fields: [{ label: "母件编码", value: "FG-900", emphasis: true }],
          tables: [
            {
              title: "子件明细",
              columns: [
                { key: "code", label: "子件编码" },
                { key: "qty", label: "用量", align: "end" },
              ],
              rows: [{ code: "MAT-1", qty: 4 }],
              totals: [{ label: "子件行数", value: "1 行" }],
            },
            {
              title: "工艺路线",
              columns: [{ key: "op", label: "工序" }],
              rows: [{ op: "总装" }, { op: "质检" }],
            },
          ],
        }}
        status="pending"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(multiHtml).toContain('role="tablist"');
    expect(multiHtml).toContain("子件明细");
    expect(multiHtml).toContain("工艺路线");
    expect(multiHtml).toContain("MAT-1");
    expect(multiHtml).toContain("子件行数");
  });

  it("derives column wrap classes generically from data lengths and compacts opaque reference tokens", () => {
    expect(
      getColumnCellClass({ key: "c1", label: "短文本", align: "start" }, [
        { c1: "过硫酸铵引发剂" },
      ]),
    ).toBe("whitespace-nowrap");

    expect(
      getColumnCellClass({ key: "c2", label: "长说明", align: "start" }, [
        { c2: "这是一段超过二十二个视觉宽度的通用业务备注说明文本" },
      ]),
    ).toContain("min-w-[12rem]");

    expect(getColumnCellClass({ key: "c3", label: "数值", align: "end" }, [{ c3: 125 }])).toBe(
      "text-right whitespace-nowrap",
    );

    expect(formatReferenceDisplay("CGDD20261126003")).toEqual({
      text: "#CGDD20261126003",
      opaque: false,
      full: "CGDD20261126003",
    });

    const opaque = formatReferenceDisplay("bcXGGywL4h1YMe_RfSsQ7n0M1w98NsVrAeRSc7LjTpI");
    expect(opaque.opaque).toBe(true);
    expect(opaque.text).toBe("#bcXGGy…jTpI");
    expect(opaque.full).toBe("bcXGGywL4h1YMe_RfSsQ7n0M1w98NsVrAeRSc7LjTpI");

    const html = renderToStaticMarkup(
      <BusinessActionCard
        confirmationId="44444444-4444-4444-8444-444444444444"
        payload={{
          ...SAMPLE_PO,
          reference_id: "bcXGGywL4h1YMe_RfSsQ7n0M1w98NsVrAeRSc7LjTpI",
        }}
        status="confirmed"
      />,
    );
    expect(html).not.toContain('data-slot="business-action-ref"');
    expect(html).not.toContain("#bcXGGy");
    expect(html).toContain('data-slot="business-action-hero-total"');
    expect(html).toContain("min-w-max");

    const humanRefHtml = renderToStaticMarkup(
      <BusinessActionCard
        confirmationId="55555555-5555-4555-8555-555555555555"
        payload={{ ...SAMPLE_PO, reference_id: "CGDD20261126003" }}
        status="confirmed"
      />,
    );
    expect(humanRefHtml).toContain('data-slot="business-action-ref"');
    expect(humanRefHtml).toContain("#CGDD20261126003");
  });

  it("renders 4-state execution lifecycle (running, succeeded, failed) and state transition voucher pill", () => {
    const reviewPayload: BusinessActionPayload = {
      action_type: "review",
      document_type: "采购订单",
      title: "审核采购订单",
      reference_id: "CGDD20261127004",
      header_fields: [
        { label: "供应商", value: "南海精化", emphasis: true },
        { label: "当前状态", value: "未审核" },
        { label: "审核后状态", value: "已审核", emphasis: true },
      ],
      footer_totals: [{ label: "合计含税金额", value: "¥125.00", emphasis: true }],
    };

    expect(extractStateTransition(reviewPayload.header_fields)).toEqual({
      before: "未审核",
      after: "已审核",
    });

    const runningHtml = renderToStaticMarkup(
      <BusinessActionCard
        confirmationId="66666666-6666-4666-8666-666666666666"
        payload={reviewPayload}
        status="confirmed"
        execution={{ phase: "running", toolLabel: "审核采购单据" }}
      />,
    );
    expect(runningHtml).toContain('data-lifecycle="running"');
    expect(runningHtml).toContain("执行中");
    expect(runningHtml).toContain("正在执行 审核采购单据");
    expect(runningHtml).toContain('data-slot="business-action-transition"');
    expect(runningHtml).toContain("border-dashed");

    const succeededHtml = renderToStaticMarkup(
      <BusinessActionCard
        confirmationId="66666666-6666-4666-8666-666666666666"
        payload={reviewPayload}
        status="confirmed"
        execution={{ phase: "succeeded", detail: "CGDD20261127004", durationMs: 1250 }}
      />,
    );
    expect(succeededHtml).toContain('data-lifecycle="succeeded"');
    expect(succeededHtml).toContain("审核成功");
    expect(succeededHtml).toContain("单据已审核生效");
    expect(succeededHtml).toContain("1.3s");

    const failedHtml = renderToStaticMarkup(
      <BusinessActionCard
        confirmationId="66666666-6666-4666-8666-666666666666"
        payload={reviewPayload}
        status="confirmed"
        execution={{ phase: "failed", detail: "单据已关闭，不允许审核" }}
      />,
    );
    expect(failedHtml).toContain('data-lifecycle="failed"');
    expect(failedHtml).toContain("执行失败");
    expect(failedHtml).toContain("单据已关闭，不允许审核");

    const confirmationId = "77777777-7777-4777-8777-777777777777";
    const derived = deriveConfirmationExecutions(
      [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-confirm-1",
              toolName: "confirm_action",
              args: {},
              artifact: {
                confirmation: {
                  confirmation_id: confirmationId,
                  run_id: "run-1",
                  tool_call_id: "call-confirm-1",
                  status: "confirmed",
                  payload: { ...reviewPayload, target_tool: "review_purchase_document_v2" },
                },
              },
            },
            {
              type: "tool-call",
              toolCallId: "call-write-1",
              toolName: "review_purchase_document_v2",
              args: {},
              result: '{"billNo":"CGDD20261127004"}',
              isError: false,
              artifact: {
                eapToolEvent: "tool.completed",
                displayName: "审核采购单据",
                durationMs: 840,
              },
            },
          ],
        },
      ],
      {},
      null,
      false,
    );
    expect(derived[confirmationId]).toEqual({
      phase: "succeeded",
      toolLabel: "审核采购单据",
      detail: "CGDD20261127004",
      durationMs: 840,
    });
  });
});

describe("GenerativeChart pie variant", () => {
  it("renders donut slices, total readout and percentage legend", () => {
    const html = renderToStaticMarkup(
      <GenerativeChart
        variant="pie"
        showLegend
        data={[
          { label: "原材料", value: 750 },
          { label: "包装材料", value: 250 },
        ]}
      />,
    );

    expect(html).toContain('data-aui-variant="pie"');
    expect(html).toContain('aria-label="pie chart with 2 slices"');
    expect(html).toContain("原材料");
    expect(html).toContain("75%");
    expect(html).toContain("25%");
  });
});
