"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  Columns3Icon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "../../ui/button";

export type BusinessDataMetric = {
  label: string;
  value: string;
  emphasis?: boolean | undefined;
};

export type BusinessDataColumn = {
  key: string;
  label: string;
  align?: "start" | "end" | undefined;
  priority?: "primary" | "secondary" | undefined;
  combine_under?: string | null | undefined;
};

export type BusinessDataRowSelection = {
  id_column: string;
  action_label: string;
  prompt_template?: string | null | undefined;
  max_select?: number | undefined;
};

export type BusinessDataPayload = {
  title: string;
  subtitle?: string | null | undefined;
  entity_badge?: string | null | undefined;
  summary_metrics?: BusinessDataMetric[] | undefined;
  columns: BusinessDataColumn[];
  rows: Record<string, string | number>[];
  drilldown_column?: string | null | undefined;
  drilldown_prompt?: string | null | undefined;
  row_selection?: BusinessDataRowSelection | null | undefined;
  scope_note?: string | null | undefined;
  empty_message?: string | null | undefined;
};

const COMPACT_CELL_VISUAL_WIDTH = 22;
const SCOPE_COLLAPSE_THRESHOLD = 120;
const ZH_COLLATOR = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const NUMERIC_STRING_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

function formatCellValue(value: string | number | undefined): string {
  if (value === undefined || value === null) return "—";
  if (typeof value === "number")
    return Number.isFinite(value) ? value.toLocaleString("zh-CN") : "—";
  return value || "—";
}

function visualWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 0xff ? 2 : 1;
  }
  return width;
}

function parseSortableNumber(value: string | number | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value
    .trim()
    .replace(/^[¥$€£]/, "")
    .replace(/[,%]/g, "")
    .trim();
  if (!cleaned || !NUMERIC_STRING_PATTERN.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function splitBusinessDataColumns(columns: readonly BusinessDataColumn[]): {
  primaryStandalone: BusinessDataColumn[];
  combinedByParent: Map<string, BusinessDataColumn[]>;
  canToggle: boolean;
} {
  const primaryStandalone = columns.filter(
    (col) => (col.priority ?? "primary") === "primary" && !col.combine_under,
  );
  const primaryKeys = new Set(primaryStandalone.map((col) => col.key));
  const combinedByParent = new Map<string, BusinessDataColumn[]>();
  for (const col of columns) {
    if (col.combine_under && primaryKeys.has(col.combine_under)) {
      const list = combinedByParent.get(col.combine_under) ?? [];
      list.push(col);
      combinedByParent.set(col.combine_under, list);
    }
  }
  const canToggle = primaryStandalone.length > 0 && primaryStandalone.length < columns.length;
  return { primaryStandalone, combinedByParent, canToggle };
}

/**
 * Derive cell wrap behavior purely from column alignment and actual data widths,
 * without hardcoding any domain field names.
 */
export function getDataColumnCellClass(
  col: BusinessDataColumn,
  rows: readonly Record<string, string | number>[],
  subColumns: readonly BusinessDataColumn[] = [],
): string {
  if (col.align === "end") {
    return "text-right whitespace-nowrap";
  }
  let maxCellWidth = 0;
  for (const row of rows) {
    const primaryWidth = visualWidth(formatCellValue(row[col.key]));
    if (primaryWidth > maxCellWidth) maxCellWidth = primaryWidth;
    if (subColumns.length > 0) {
      const subParts = subColumns
        .map((sub) => {
          const raw = row[sub.key];
          if (raw === undefined || raw === null || String(raw).trim() === "") return "";
          return `${sub.label}：${formatCellValue(raw)}`;
        })
        .filter(Boolean);
      if (subParts.length > 0) {
        const subWidth = visualWidth(subParts.join(" · "));
        if (subWidth > maxCellWidth) maxCellWidth = subWidth;
      }
    }
  }
  if (maxCellWidth <= COMPACT_CELL_VISUAL_WIDTH) {
    return "whitespace-nowrap";
  }
  return "min-w-[11rem] max-w-[18rem] whitespace-normal break-words";
}

function getMetricGridClass(count: number): string {
  if (count <= 1) return "grid-cols-1";
  if (count === 2) return "grid-cols-2";
  if (count === 4) return "grid-cols-2 sm:grid-cols-4";
  return "grid-cols-2 sm:grid-cols-3";
}

function sortRows(
  rows: readonly Record<string, string | number>[],
  sortKey: string,
  direction: "asc" | "desc",
): Record<string, string | number>[] {
  const factor = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const rawA = a[sortKey];
    const rawB = b[sortKey];
    const emptyA = rawA === undefined || rawA === null || String(rawA).trim() === "";
    const emptyB = rawB === undefined || rawB === null || String(rawB).trim() === "";
    if (emptyA && emptyB) return 0;
    if (emptyA) return 1;
    if (emptyB) return -1;
    const numA = parseSortableNumber(rawA);
    const numB = parseSortableNumber(rawB);
    if (numA !== null && numB !== null && numA !== numB) {
      return (numA - numB) * factor;
    }
    return ZH_COLLATOR.compare(String(rawA), String(rawB)) * factor;
  });
}

const SINGLE_PLACEHOLDER_RE = /\{[A-Za-z0-9_.-]+\}/g;

export function buildDrilldownPrompt(value: string, template?: string | null): string {
  const cleaned = value.trim();
  const tmpl = template?.trim();
  if (tmpl) {
    if (tmpl.includes("{value}")) return tmpl.replaceAll("{value}", cleaned);
    if (SINGLE_PLACEHOLDER_RE.test(tmpl)) return tmpl.replace(SINGLE_PLACEHOLDER_RE, cleaned);
    return `${tmpl} ${cleaned}`;
  }
  return `请查询单据 ${cleaned} 的完整详情与上下游执行进度`;
}

export function buildBatchSelectionPrompt(
  values: readonly string[],
  selection: BusinessDataRowSelection,
): string {
  const joined = values.join("、");
  const tmpl = selection.prompt_template?.trim();
  if (tmpl) {
    if (tmpl.includes("{values}")) return tmpl.replaceAll("{values}", joined);
    if (SINGLE_PLACEHOLDER_RE.test(tmpl)) return tmpl.replace(SINGLE_PLACEHOLDER_RE, joined);
    return `${tmpl} ${joined}`;
  }
  return `请对以下已选单据发起${selection.action_label}确认：${joined}`;
}

export function BusinessDataCard({
  payload,
  disabled = false,
  onPrompt,
}: {
  payload: BusinessDataPayload;
  disabled?: boolean | undefined;
  onPrompt?: ((prompt: string) => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const [scopeExpanded, setScopeExpanded] = useState(false);
  const [sortState, setSortState] = useState<{ key: string; direction: "asc" | "desc" } | null>(
    null,
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [scrollCue, setScrollCue] = useState({ left: false, right: false });
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  const { primaryStandalone, combinedByParent, canToggle } = useMemo(
    () => splitBusinessDataColumns(payload.columns),
    [payload.columns],
  );
  const isCompact = canToggle && !expanded;
  const visibleColumns = isCompact ? primaryStandalone : payload.columns;

  const sortedRows = useMemo(() => {
    if (!sortState) return payload.rows;
    if (!payload.columns.some((col) => col.key === sortState.key)) return payload.rows;
    return sortRows(payload.rows, sortState.key, sortState.direction);
  }, [payload.columns, payload.rows, sortState]);

  const columnClasses = useMemo(
    () =>
      visibleColumns.map((col) =>
        getDataColumnCellClass(
          col,
          sortedRows,
          isCompact ? (combinedByParent.get(col.key) ?? []) : [],
        ),
      ),
    [visibleColumns, sortedRows, isCompact, combinedByParent],
  );

  const updateScrollCue = useCallback(() => {
    const el = tableScrollRef.current;
    if (!el) {
      setScrollCue({ left: false, right: false });
      return;
    }
    const maxScrollLeft = el.scrollWidth - el.clientWidth;
    if (maxScrollLeft <= 4) {
      setScrollCue((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const nextLeft = el.scrollLeft > 4;
    const nextRight = el.scrollLeft < maxScrollLeft - 4;
    setScrollCue((prev) =>
      prev.left === nextLeft && prev.right === nextRight
        ? prev
        : { left: nextLeft, right: nextRight },
    );
  }, []);

  useEffect(() => {
    updateScrollCue();
    const el = tableScrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => updateScrollCue());
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleColumns, sortedRows, updateScrollCue]);

  const handleToggleSort = (key: string) => {
    setSortState((prev) => {
      if (!prev || prev.key !== key) return { key, direction: "asc" };
      if (prev.direction === "asc") return { key, direction: "desc" };
      return null;
    });
  };

  const summaryMetrics = payload.summary_metrics ?? [];
  const rawScopeNote = payload.scope_note?.trim() || null;
  const scopeNote = rawScopeNote
    ? rawScopeNote.replace(/^(?:统计)?口径[：:]\s*/, "") || null
    : null;
  const isLongScope = Boolean(scopeNote && scopeNote.length > SCOPE_COLLAPSE_THRESHOLD);
  const isHorizontallyOverflowing = scrollCue.left || scrollCue.right;
  const canInvokePrompt = Boolean(onPrompt) && !disabled;
  const drilldownCol = payload.drilldown_column?.trim() || null;
  const rowSelection = payload.row_selection ?? null;
  const maxSelect = rowSelection?.max_select ?? 20;

  const selectableRowIds = useMemo(() => {
    if (!rowSelection) return [];
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const row of sortedRows) {
      const raw = row[rowSelection.id_column];
      const text = raw === undefined || raw === null ? "" : String(raw).trim();
      if (text && !seen.has(text)) {
        seen.add(text);
        ids.push(text);
      }
    }
    return ids;
  }, [rowSelection, sortedRows]);

  const effectiveSelected = useMemo(() => {
    const valid = new Set(selectableRowIds);
    return selectedIds.filter((id) => valid.has(id)).slice(0, maxSelect);
  }, [selectedIds, selectableRowIds, maxSelect]);

  const selectedSet = useMemo(() => new Set(effectiveSelected), [effectiveSelected]);
  const allCapCount = Math.min(selectableRowIds.length, maxSelect);
  const allSelected = allCapCount > 0 && effectiveSelected.length === allCapCount;

  const toggleSelectRow = (id: string) => {
    if (!id) return;
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= maxSelect) return prev;
      return [...prev, id];
    });
  };

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(selectableRowIds.slice(0, maxSelect));
    }
  };

  return (
    <section
      data-slot="business-data-card"
      data-view={isCompact ? "compact" : "full"}
      aria-label={payload.title}
      className="bg-card text-card-foreground my-2.5 w-full overflow-hidden rounded-2xl border border-foreground/[0.12] dark:border-white/[0.12]"
    >
      {/* Top Header Band — Style A Skeleton + Style B Entity Badge */}
      <div className="border-border/80 bg-muted/50 dark:bg-muted/35 border-b px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-foreground text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-balance">
              {payload.title}
            </h3>
            {(payload.entity_badge || payload.subtitle) && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                {payload.entity_badge && (
                  <span
                    data-slot="business-data-entity"
                    className="bg-background/90 border-border/85 text-foreground/85 rounded-md border px-1.5 py-0.5 font-mono text-xs leading-none tabular-nums"
                  >
                    {payload.entity_badge}
                  </span>
                )}
                {payload.subtitle && (
                  <span className="text-foreground/70 text-xs">{payload.subtitle}</span>
                )}
              </div>
            )}
          </div>

          {canToggle && (
            <button
              type="button"
              data-slot="business-data-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded((prev) => !prev)}
              className="border-border/85 bg-background/90 text-foreground/80 hover:bg-muted hover:text-foreground focus-visible:ring-ring/50 inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 motion-reduce:transition-none"
            >
              <Columns3Icon aria-hidden="true" className="size-3.5" />
              <span>{expanded ? "收起精简视图" : `展开完整 ${payload.columns.length} 列`}</span>
            </button>
          )}
        </div>
      </div>

      {/* Leading KPI Summary Strip */}
      {summaryMetrics.length > 0 && (
        <div
          data-slot="business-data-metrics"
          className="border-border/75 bg-card border-b px-5 py-3.5"
        >
          <dl className={cn("grid gap-x-5 gap-y-3", getMetricGridClass(summaryMetrics.length))}>
            {summaryMetrics.map((metric, index) => (
              <div key={`${metric.label}-${index}`} className="min-w-0">
                <dt className="text-foreground/65 truncate text-xs">{metric.label}</dt>
                <dd
                  className={cn(
                    "mt-0.5 leading-snug tracking-[-0.02em] tabular-nums",
                    metric.emphasis
                      ? "text-foreground text-[18px] font-semibold"
                      : "text-foreground/92 text-[17px] font-semibold",
                  )}
                >
                  {metric.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {/* Dual-View Table */}
      {isHorizontallyOverflowing && (
        <div className="border-border/60 bg-muted/20 text-foreground/65 flex items-center justify-end border-b px-5 py-1.5 text-xs tabular-nums">
          <span>左右滑动查看全部 {visibleColumns.length} 列 »</span>
        </div>
      )}

      <div className="relative">
        <div
          ref={tableScrollRef}
          onScroll={updateScrollCue}
          className="aui-quiet-scroll overflow-x-auto"
        >
          <table className="w-full min-w-max border-collapse text-left">
            <thead>
              <tr className="border-border/70 bg-muted/45 border-b">
                {rowSelection && selectableRowIds.length > 0 && (
                  <th scope="col" className="w-10 py-2.5 ps-5 pe-1 text-center">
                    <input
                      type="checkbox"
                      aria-label="全选当前列表单据"
                      checked={allSelected}
                      disabled={disabled}
                      onChange={toggleSelectAll}
                      className="accent-primary size-3.5 cursor-pointer rounded align-middle disabled:opacity-50"
                    />
                  </th>
                )}
                {visibleColumns.map((col) => {
                  const isSorted = sortState?.key === col.key;
                  const SortIcon = !isSorted
                    ? ArrowUpDownIcon
                    : sortState.direction === "asc"
                      ? ArrowUpIcon
                      : ArrowDownIcon;
                  return (
                    <th
                      key={col.key}
                      scope="col"
                      aria-sort={
                        isSorted
                          ? sortState.direction === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                      className={cn(
                        "text-foreground/68 px-3.5 py-2.5 text-xs font-medium whitespace-nowrap first:ps-5 last:pe-5",
                        col.align === "end" && "text-right",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleSort(col.key)}
                        className={cn(
                          "hover:text-foreground focus-visible:ring-ring/50 inline-flex items-center gap-1 rounded-sm outline-none focus-visible:ring-2",
                          col.align === "end" && "ms-auto flex-row-reverse",
                        )}
                      >
                        <span>{col.label}</span>
                        <SortIcon
                          aria-hidden="true"
                          className={cn("size-3", isSorted ? "text-primary" : "opacity-55")}
                        />
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-border/55 divide-y text-[13px]">
              {sortedRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={Math.max(
                      1,
                      visibleColumns.length + (rowSelection && selectableRowIds.length > 0 ? 1 : 0),
                    )}
                    data-slot="business-data-empty"
                    className="text-foreground/65 px-5 py-7 text-center text-xs"
                  >
                    {payload.empty_message?.trim() || "暂无符合条件的记录"}
                  </td>
                </tr>
              ) : (
                sortedRows.map((row, rowIndex) => {
                  const rowSelId = rowSelection
                    ? String(row[rowSelection.id_column] ?? "").trim()
                    : "";
                  const isRowSelected = Boolean(rowSelId && selectedSet.has(rowSelId));
                  const rowCheckDisabled =
                    disabled ||
                    !rowSelId ||
                    (!isRowSelected && effectiveSelected.length >= maxSelect);
                  return (
                    <tr
                      key={rowIndex}
                      className={cn(
                        "hover:bg-muted/35 transition-colors motion-reduce:transition-none",
                        isRowSelected ? "bg-primary/[0.045]" : "even:bg-muted/[0.16]",
                      )}
                    >
                      {rowSelection && selectableRowIds.length > 0 && (
                        <td className="w-10 py-3 ps-5 pe-1 text-center align-top">
                          <input
                            type="checkbox"
                            data-slot="business-data-row-checkbox"
                            aria-label={`勾选 ${rowSelId || `第 ${rowIndex + 1} 行`}`}
                            checked={isRowSelected}
                            disabled={rowCheckDisabled}
                            onChange={() => toggleSelectRow(rowSelId)}
                            className="accent-primary mt-0.5 size-3.5 cursor-pointer rounded disabled:opacity-45"
                          />
                        </td>
                      )}
                      {visibleColumns.map((col, colIndex) => {
                        const subColumns = isCompact ? (combinedByParent.get(col.key) ?? []) : [];
                        const subItems = subColumns
                          .map((sub) => {
                            const raw = row[sub.key];
                            if (raw === undefined || raw === null || String(raw).trim() === "") {
                              return null;
                            }
                            return {
                              key: sub.key,
                              label: sub.label,
                              text: formatCellValue(raw),
                            };
                          })
                          .filter((item): item is NonNullable<typeof item> => item !== null);
                        const rawVal = row[col.key];
                        const displayVal = formatCellValue(rawVal);
                        const isDrilldown =
                          drilldownCol === col.key &&
                          rawVal !== undefined &&
                          rawVal !== null &&
                          String(rawVal).trim() !== "" &&
                          Boolean(onPrompt);
                        return (
                          <td
                            key={col.key}
                            className={cn(
                              "text-foreground/92 px-3.5 py-3 align-top leading-snug tabular-nums first:ps-5 last:pe-5",
                              columnClasses[colIndex],
                            )}
                          >
                            {isDrilldown ? (
                              <button
                                type="button"
                                data-slot="business-data-drilldown"
                                disabled={!canInvokePrompt}
                                onClick={() =>
                                  onPrompt?.(
                                    buildDrilldownPrompt(
                                      String(rawVal).trim(),
                                      payload.drilldown_prompt,
                                    ),
                                  )
                                }
                                className="text-primary hover:text-primary/80 focus-visible:ring-ring/50 group inline-flex items-center gap-0.5 rounded-sm font-mono font-medium underline-offset-4 hover:underline outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-55"
                              >
                                <span>{displayVal}</span>
                                <ChevronRightIcon
                                  aria-hidden="true"
                                  className="size-3.5 opacity-60 transition-transform group-hover:translate-x-0.5"
                                />
                              </button>
                            ) : (
                              <div>{displayVal}</div>
                            )}
                            {subItems.length > 0 && (
                              <div
                                data-slot="business-data-subline"
                                className="text-foreground/65 mt-0.5 text-xs leading-snug"
                              >
                                {subItems.map((item, idx) => (
                                  <span key={item.key}>
                                    {idx > 0 ? " · " : ""}
                                    {item.label}：{item.text}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {scrollCue.left && (
          <div
            aria-hidden="true"
            className="from-card via-card/70 pointer-events-none absolute inset-y-0 left-0 w-7 bg-gradient-to-r to-transparent"
          />
        )}
        {scrollCue.right && (
          <div
            aria-hidden="true"
            className="from-card via-card/70 pointer-events-none absolute inset-y-0 right-0 w-9 bg-gradient-to-l to-transparent"
          />
        )}
      </div>

      {/* Batch Selection Action Strip */}
      {rowSelection && effectiveSelected.length > 0 && (
        <div
          data-slot="business-data-batch-bar"
          className="border-primary/20 bg-primary/[0.045] flex flex-wrap items-center justify-between gap-2.5 border-t px-5 py-2.5 text-xs"
        >
          <span className="text-foreground/85 font-medium tabular-nums">
            已勾选 {effectiveSelected.length} 条记录
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => setSelectedIds([])}
              className="h-7 px-2 text-xs"
            >
              清空
            </Button>
            <Button
              type="button"
              size="sm"
              data-slot="business-data-batch-submit"
              disabled={!canInvokePrompt}
              onClick={() => {
                onPrompt?.(buildBatchSelectionPrompt(effectiveSelected, rowSelection));
                setSelectedIds([]);
              }}
              className="h-7 px-3 text-xs"
            >
              {rowSelection.action_label}（{effectiveSelected.length}）
            </Button>
          </div>
        </div>
      )}

      {/* Bottom Statistical Scope Note */}
      {scopeNote && (
        <div
          data-slot="business-data-scope"
          className="bg-muted/35 border-border/75 text-foreground/72 border-t px-5 py-3 text-xs leading-relaxed"
        >
          <p className={cn(isLongScope && !scopeExpanded && "line-clamp-2")}>
            <strong className="text-foreground/85 font-semibold">统计口径：</strong>
            {scopeNote}
          </p>
          {isLongScope && (
            <button
              type="button"
              data-slot="business-data-scope-toggle"
              aria-expanded={scopeExpanded}
              onClick={() => setScopeExpanded((prev) => !prev)}
              className="text-primary hover:text-primary/80 focus-visible:ring-ring/50 mt-1 inline-flex items-center text-xs font-medium outline-none focus-visible:ring-2"
            >
              {scopeExpanded ? "收起" : "展开口径"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
