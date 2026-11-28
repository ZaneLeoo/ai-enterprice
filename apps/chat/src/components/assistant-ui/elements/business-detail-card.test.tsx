import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  BusinessDetailCard,
  buildRelatedDocPrompt,
  type BusinessDetailPayload,
} from "./business-detail-card";
import {
  BUSINESS_DETAIL_COMPONENT_ID,
  hasBusinessDetailComponent,
  isRenderableBusinessDetailToolCall,
  parseBusinessDetailResult,
} from "./business-detail-tool.aui";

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

  return { findAll, textContent, click };
}

const SAMPLE_DETAIL: BusinessDetailPayload = {
  document_type: "采购订单",
  title: "原材料月度采购订单详情",
  reference_id: "PO-20261128-001",
  status_label: "执行中",
  status_tone: "info",
  subtitle: "华东区原料采购 · 一号主仓",
  progress_steps: [
    { label: "采购申请", status: "completed", detail: "11-24 · 已审批" },
    { label: "采购订单", status: "completed", detail: "11-25 · 已下达" },
    { label: "采购收货", status: "active", detail: "已收 60%" },
    { label: "采购入库", status: "pending", detail: "待质检" },
  ],
  header_fields: [
    { label: "供应商", value: "深圳华强电子有限公司", emphasis: true },
    { label: "采购员", value: "张明" },
    { label: "单据日期", value: "2026-11-25" },
  ],
  tables: [
    {
      title: "物料明细",
      columns: [
        { key: "code", label: "物料编码", align: "start" },
        { key: "name", label: "物料名称", align: "start" },
        { key: "qty", label: "数量", align: "end" },
      ],
      rows: [
        { code: "MAT-001", name: "工业传感器", qty: 100 },
        { code: "MAT-002", name: "屏蔽线缆", qty: 50 },
      ],
      totals: [{ label: "明细小计", value: "2 项", emphasis: true }],
    },
    {
      title: "收货记录",
      columns: [
        { key: "receipt_no", label: "收货单号", align: "start" },
        { key: "received_qty", label: "已收数量", align: "end" },
      ],
      rows: [{ receipt_no: "GR-20261126-01", received_qty: 90 }],
    },
  ],
  footer_totals: [
    { label: "未税总额", value: "¥4,800.88" },
    { label: "含税总额", value: "¥5,425.00", emphasis: true },
  ],
  related_docs: [
    {
      relation: "上游申请",
      doc_type: "采购申请单",
      reference_id: "PR-20261124-008",
      status: "已转单",
      summary: "研发备料申请",
    },
    {
      relation: "下游收货",
      doc_type: "采购到货单",
      reference_id: "GR-20261126-01",
      status: "待入库",
      prompt: "查看采购到货单 GR-20261126-01 质检记录",
    },
  ],
  quick_actions: [
    { label: "查到货进度", prompt: "查询 PO-20261128-001 的全部到货记录", tone: "primary" },
    { label: "导出核对单", prompt: "导出 PO-20261128-001 对账单", tone: "default" },
  ],
  notes: ["按合同约定分两批交付。"],
};

describe("BusinessDetailCard", () => {
  it("renders progress steps, header fields, multi-tab tables, totals, related docs, quick actions and notes", () => {
    const html = renderToStaticMarkup(
      <BusinessDetailCard payload={SAMPLE_DETAIL} onPrompt={vi.fn()} />,
    );

    expect(html).toContain('data-slot="business-detail-card"');
    expect(html).toContain("原材料月度采购订单详情");
    expect(html).toContain("#PO-20261128-001");
    expect(html).toContain('data-slot="business-detail-status"');
    expect(html).toContain("执行中");
    expect(html).toContain('data-slot="business-detail-progress"');
    expect(html).toContain("采购收货");
    expect(html).toContain("已收 60%");
    expect(html).toContain("深圳华强电子有限公司");
    expect(html).toContain('role="tablist"');
    expect(html).toContain("物料明细");
    expect(html).toContain("收货记录");
    expect(html).toContain("工业传感器");
    expect(html).toContain('data-slot="business-detail-totals"');
    expect(html).toContain("¥5,425.00");
    expect(html).toContain('data-slot="business-detail-related"');
    expect(html).toContain("#PR-20261124-008");
    expect(html).toContain('data-slot="business-detail-actions"');
    expect(html).toContain("查到货进度");
    expect(html).toContain('data-slot="business-detail-notes"');
    expect(html).toContain("按合同约定分两批交付。");
  });

  it("switches table tabs, triggers onPrompt on related doc chips and quick actions, and respects disabled", () => {
    const onPrompt = vi.fn();
    const tree = renderInteractive(BusinessDetailCard, {
      payload: SAMPLE_DETAIL,
      onPrompt,
    });

    const tabs = tree.findAll((n) => n.type === "button" && n.props.role === "tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[0]!.props["aria-selected"]).toBe(true);
    expect(tabs[1]!.props["aria-selected"]).toBe(false);
    expect(tree.textContent()).toContain("MAT-001");
    expect(tree.textContent()).not.toContain("GR-20261126-01 ·");
    const tabpanelBefore = tree.findAll((n) => n.props.role === "tabpanel")[0]!;
    expect(tree.textContent(tabpanelBefore.children)).toContain("MAT-001");
    expect(tree.textContent(tabpanelBefore.children)).not.toContain("GR-20261126-01");

    tree.click(tabs[1]!);
    const tabsAfter = tree.findAll((n) => n.type === "button" && n.props.role === "tab");
    expect(tabsAfter[0]!.props["aria-selected"]).toBe(false);
    expect(tabsAfter[1]!.props["aria-selected"]).toBe(true);
    const tabpanelAfter = tree.findAll((n) => n.props.role === "tabpanel")[0]!;
    expect(tree.textContent(tabpanelAfter.children)).toContain("GR-20261126-01");
    expect(tree.textContent(tabpanelAfter.children)).not.toContain("MAT-001");

    const chips = tree.findAll(
      (n) => n.type === "button" && n.props["data-slot"] === "business-detail-related-chip",
    );
    expect(chips).toHaveLength(2);
    tree.click(chips[0]!);
    expect(onPrompt).toHaveBeenNthCalledWith(
      1,
      buildRelatedDocPrompt(SAMPLE_DETAIL.related_docs![0]!),
    );
    expect(onPrompt).toHaveBeenNthCalledWith(
      1,
      "请查询采购申请单 PR-20261124-008 的完整详情与上下游执行进度",
    );

    tree.click(chips[1]!);
    expect(onPrompt).toHaveBeenNthCalledWith(2, "查看采购到货单 GR-20261126-01 质检记录");

    const actionContainer = tree.findAll(
      (n) => n.props["data-slot"] === "business-detail-actions",
    )[0]!;
    const actionButtons = actionContainer.children.filter(
      (c): c is HostNode => typeof c !== "string" && c.type === "button",
    );
    expect(actionButtons).toHaveLength(2);
    tree.click(actionButtons[0]!);
    expect(onPrompt).toHaveBeenNthCalledWith(3, "查询 PO-20261128-001 的全部到货记录");

    // Disabled mode blocks prompt callbacks.
    const disabledOnPrompt = vi.fn();
    const disabledTree = renderInteractive(BusinessDetailCard, {
      payload: SAMPLE_DETAIL,
      disabled: true,
      onPrompt: disabledOnPrompt,
    });
    const disabledChip = disabledTree.findAll(
      (n) => n.type === "button" && n.props["data-slot"] === "business-detail-related-chip",
    )[0]!;
    expect(disabledChip.props.disabled).toBe(true);
    disabledTree.click(disabledChip);
    expect(disabledOnPrompt).not.toHaveBeenCalled();
  });

  it("enforces strict Zod parsing and uiComponents authorization in business-detail-tool", () => {
    const artifact = { uiComponents: [{ id: BUSINESS_DETAIL_COMPONENT_ID, version: 1 }] };
    const result = { ui_component: BUSINESS_DETAIL_COMPONENT_ID, data: SAMPLE_DETAIL };

    expect(hasBusinessDetailComponent(artifact)).toBe(true);
    expect(hasBusinessDetailComponent({ uiComponents: [] })).toBe(false);
    expect(
      hasBusinessDetailComponent({
        uiComponents: [{ id: BUSINESS_DETAIL_COMPONENT_ID, version: 0 }],
      }),
    ).toBe(false);

    expect(parseBusinessDetailResult(result)?.data.reference_id).toBe("PO-20261128-001");
    expect(parseBusinessDetailResult({ error: "invalid_business_detail" })).toBeNull();
    expect(parseBusinessDetailResult("not-an-object")).toBeNull();
    expect(
      parseBusinessDetailResult({ ui_component: "eap:other", data: SAMPLE_DETAIL }),
    ).toBeNull();

    // Rejects unknown column key in top-level rows or nested table rows
    expect(
      parseBusinessDetailResult({
        ui_component: BUSINESS_DETAIL_COMPONENT_ID,
        data: {
          ...SAMPLE_DETAIL,
          columns: [{ key: "code", label: "编码" }],
          rows: [{ unknown_key: "bad" }],
        },
      }),
    ).toBeNull();

    expect(
      parseBusinessDetailResult({
        ui_component: BUSINESS_DETAIL_COMPONENT_ID,
        data: {
          ...SAMPLE_DETAIL,
          tables: [
            {
              title: "明细",
              columns: [{ key: "code", label: "编码" }],
              rows: [{ wrong: "1" }],
            },
          ],
        },
      }),
    ).toBeNull();

    // Rejects duplicate column keys, empty header_fields, invalid numbers
    expect(
      parseBusinessDetailResult({
        ui_component: BUSINESS_DETAIL_COMPONENT_ID,
        data: {
          ...SAMPLE_DETAIL,
          tables: [
            {
              title: "明细",
              columns: [
                { key: "dup", label: "A" },
                { key: "dup", label: "B" },
              ],
            },
          ],
        },
      }),
    ).toBeNull();

    expect(
      parseBusinessDetailResult({
        ui_component: BUSINESS_DETAIL_COMPONENT_ID,
        data: { ...SAMPLE_DETAIL, header_fields: [] },
      }),
    ).toBeNull();

    expect(
      parseBusinessDetailResult({
        ui_component: BUSINESS_DETAIL_COMPONENT_ID,
        data: {
          ...SAMPLE_DETAIL,
          tables: [
            {
              title: "明细",
              columns: [{ key: "qty", label: "数量" }],
              rows: [{ qty: Number.POSITIVE_INFINITY }],
            },
          ],
        },
      }),
    ).toBeNull();

    expect(
      isRenderableBusinessDetailToolCall({
        type: "tool-call",
        toolName: "present_business_detail",
        status: { type: "complete" },
        isError: false,
        artifact,
        result,
      }),
    ).toBe(true);

    expect(
      isRenderableBusinessDetailToolCall({
        type: "tool-call",
        toolName: "present_business_detail",
        status: { type: "complete" },
        isError: false,
        artifact: { uiComponents: [] },
        result,
      }),
    ).toBe(false);
  });
});
