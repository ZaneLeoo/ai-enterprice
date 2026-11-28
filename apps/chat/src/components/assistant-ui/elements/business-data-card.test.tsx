import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  BusinessDataCard,
  buildBatchSelectionPrompt,
  buildDrilldownPrompt,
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

type HostNode = {
  kind: "host";
  type: string;
  props: Record<string, unknown>;
  children: TreeNode[];
};

type TreeNode = HostNode | string;

function renderInteractive<P extends Record<string, unknown>>(
  Component: React.ComponentType<P>,
  props: P,
) {
  const hookStore = new Map<string, unknown[]>();
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

  function renderComponent<T extends Record<string, unknown>>(
    fn: (p: T) => React.ReactNode,
    p: T,
    path: string,
  ): React.ReactNode {
    let states = hookStore.get(path);
    if (!states) {
      states = [];
      hookStore.set(path, states);
    }
    let idx = 0;
    const prevH = internals.H;
    internals.H = {
      useState: <S,>(init: S | (() => S)) => {
        const slot = idx++;
        if (slot >= states.length) {
          states[slot] = typeof init === "function" ? (init as () => S)() : init;
        }
        const setState = (next: S | ((prev: S) => S)) => {
          const prevVal = states[slot] as S;
          states[slot] = typeof next === "function" ? (next as (prev: S) => S)(prevVal) : next;
        };
        return [states[slot] as S, setState];
      },
      useRef: <TVal,>(init: TVal) => {
        const slot = idx++;
        if (slot >= states.length) states[slot] = { current: init };
        return states[slot] as { current: TVal };
      },
      useMemo: <TVal,>(factory: () => TVal, deps?: unknown[]) => {
        const slot = idx++;
        const cached = states[slot] as { value: TVal; deps?: unknown[] | undefined } | undefined;
        const same =
          cached &&
          deps &&
          cached.deps &&
          deps.length === cached.deps.length &&
          deps.every((d, i) => Object.is(d, cached.deps![i]));
        if (same) return cached.value;
        const value = factory();
        states[slot] = { value, deps };
        return value;
      },
      useCallback: <TVal,>(fnVal: TVal, deps?: unknown[]) => {
        const slot = idx++;
        const cached = states[slot] as { value: TVal; deps?: unknown[] | undefined } | undefined;
        const same =
          cached &&
          deps &&
          cached.deps &&
          deps.length === cached.deps.length &&
          deps.every((d, i) => Object.is(d, cached.deps![i]));
        if (same) return cached.value;
        states[slot] = { value: fnVal, deps };
        return fnVal;
      },
      useEffect: () => {},
      useLayoutEffect: () => {},
      useId: () => `:test-${path}-${idx++}:`,
      useContext: (ctx: { _currentValue: unknown }) => ctx._currentValue,
    };
    try {
      return fn(p);
    } finally {
      internals.H = prevH;
    }
  }

  function expand(node: React.ReactNode, path: string): TreeNode[] {
    if (node === null || node === undefined || typeof node === "boolean") return [];
    if (typeof node === "string" || typeof node === "number") return [String(node)];
    if (Array.isArray(node)) {
      return node.flatMap((child, i) => expand(child, `${path}.${i}`));
    }
    if (!React.isValidElement(node)) return [];
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (el.type === React.Fragment) {
      return expand(el.props.children as React.ReactNode, path);
    }
    if (typeof el.type === "function") {
      const rendered = renderComponent(
        el.type as (p: Record<string, unknown>) => React.ReactNode,
        el.props,
        path,
      );
      return expand(rendered, path);
    }
    if (typeof el.type === "object" && el.type !== null && "render" in el.type) {
      const renderFn = (
        el.type as { render: (p: Record<string, unknown>, r: null) => React.ReactNode }
      ).render;
      const rendered = renderComponent((p) => renderFn(p, null), el.props, path);
      return expand(rendered, path);
    }
    if (typeof el.type === "string") {
      const children = expand(el.props.children as React.ReactNode, path);
      return [{ kind: "host", type: el.type, props: el.props, children }];
    }
    return [];
  }

  let roots: TreeNode[] = expand(React.createElement(Component, props), "root");
  const rerender = () => {
    roots = expand(React.createElement(Component, props), "root");
  };

  function findAll(predicate: (node: HostNode) => boolean): HostNode[] {
    const out: HostNode[] = [];
    const visit = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (typeof n === "string") continue;
        if (predicate(n)) out.push(n);
        visit(n.children);
      }
    };
    visit(roots);
    return out;
  }

  function textContent(nodes: TreeNode[] = roots): string {
    return nodes.map((n) => (typeof n === "string" ? n : textContent(n.children))).join("");
  }

  function click(node: HostNode) {
    if (node.props.disabled) return;
    const handler = node.props.onClick as (() => void) | undefined;
    handler?.();
    rerender();
  }

  function toggleCheckbox(node: HostNode) {
    if (node.props.disabled) return;
    const handler = node.props.onChange as
      ((event: { target: { checked: boolean } }) => void) | undefined;
    handler?.({ target: { checked: !node.props.checked } });
    rerender();
  }

  return { findAll, textContent, click, toggleCheckbox };
}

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

  it("triggers onPrompt when clicking drilldown cells and supports row_selection batch action", () => {
    const onPrompt = vi.fn();
    const interactivePayload: BusinessDataPayload = {
      ...SAMPLE_DATA,
      drilldown_column: "order_no",
      drilldown_prompt: "查询订单 {value} 的明细与入库进度",
      row_selection: {
        id_column: "order_no",
        action_label: "批量审核",
        prompt_template: "请批量审核采购订单：{values}",
        max_select: 20,
      },
    };

    const tree = renderInteractive(BusinessDataCard, {
      payload: interactivePayload,
      onPrompt,
    });

    // 1. Clicking drilldown cell fires formatted prompt.
    const drilldowns = tree.findAll(
      (n) => n.type === "button" && n.props["data-slot"] === "business-data-drilldown",
    );
    expect(drilldowns).toHaveLength(2);
    tree.click(drilldowns[0]!);
    expect(onPrompt).toHaveBeenNthCalledWith(
      1,
      buildDrilldownPrompt("PO-20261127-001", interactivePayload.drilldown_prompt),
    );
    expect(onPrompt).toHaveBeenNthCalledWith(1, "查询订单 PO-20261127-001 的明细与入库进度");

    // 2. Checking 2 rows shows batch bar and submitting fires batch prompt then clears selection.
    expect(tree.findAll((n) => n.props["data-slot"] === "business-data-batch-bar")).toHaveLength(0);

    const checkboxes = tree.findAll(
      (n) => n.type === "input" && n.props["data-slot"] === "business-data-row-checkbox",
    );
    expect(checkboxes).toHaveLength(2);
    tree.toggleCheckbox(checkboxes[0]!);
    tree.toggleCheckbox(
      tree.findAll(
        (n) => n.type === "input" && n.props["data-slot"] === "business-data-row-checkbox",
      )[1]!,
    );

    const batchBar = tree.findAll((n) => n.props["data-slot"] === "business-data-batch-bar")[0]!;
    expect(tree.textContent(batchBar.children)).toContain("已勾选 2 条记录");

    const submitBtn = tree.findAll(
      (n) => n.type === "button" && n.props["data-slot"] === "business-data-batch-submit",
    )[0]!;
    expect(tree.textContent(submitBtn.children)).toContain("批量审核（2）");

    tree.click(submitBtn);
    expect(onPrompt).toHaveBeenNthCalledWith(
      2,
      buildBatchSelectionPrompt(
        ["PO-20261127-001", "PO-20261127-002"],
        interactivePayload.row_selection!,
      ),
    );
    expect(onPrompt).toHaveBeenNthCalledWith(
      2,
      "请批量审核采购订单：PO-20261127-001、PO-20261127-002",
    );

    // Selection is cleared after submitting.
    expect(tree.findAll((n) => n.props["data-slot"] === "business-data-batch-bar")).toHaveLength(0);
    const checkboxesAfter = tree.findAll(
      (n) => n.type === "input" && n.props["data-slot"] === "business-data-row-checkbox",
    );
    expect(checkboxesAfter.every((cb) => cb.props.checked === false)).toBe(true);
  });

  it("normalizes custom single placeholders like {order_code} and {ids} in prompt builders", () => {
    expect(buildDrilldownPrompt("CGDD-001", "查看单据 {order_code} 完整详情")).toBe(
      "查看单据 CGDD-001 完整详情",
    );
    expect(
      buildBatchSelectionPrompt(["CGDD-001", "CGDD-002"], {
        id_column: "order_code",
        action_label: "批量审核",
        prompt_template: "请审核 {ids}",
      }),
    ).toBe("请审核 CGDD-001、CGDD-002");
  });
});
