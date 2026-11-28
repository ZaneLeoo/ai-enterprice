"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronsRightIcon,
  FileTextIcon,
  Link2Icon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "../../ui/button";

export type BusinessDetailField = {
  label: string;
  value: string;
  emphasis?: boolean | undefined;
};

export type BusinessDetailProgressStep = {
  label: string;
  status: "completed" | "active" | "pending" | "blocked";
  detail?: string | null | undefined;
};

export type BusinessDetailColumn = {
  key: string;
  label: string;
  align?: "start" | "end" | undefined;
};

export type BusinessDetailTable = {
  title: string;
  columns: BusinessDetailColumn[];
  rows?: Record<string, string | number>[] | undefined;
  totals?: BusinessDetailField[] | undefined;
};

export type BusinessDetailRelatedDoc = {
  relation: string;
  doc_type: string;
  reference_id: string;
  status?: string | null | undefined;
  summary?: string | null | undefined;
  prompt?: string | null | undefined;
};

export type BusinessDetailQuickAction = {
  label: string;
  prompt: string;
  tone?: "primary" | "default" | undefined;
};

export type BusinessDetailPayload = {
  document_type: string;
  title: string;
  reference_id: string;
  status_label?: string | null | undefined;
  status_tone?: "neutral" | "info" | "success" | "warning" | "danger" | undefined;
  subtitle?: string | null | undefined;
  progress_steps?: BusinessDetailProgressStep[] | undefined;
  header_fields: BusinessDetailField[];
  items_title?: string | null | undefined;
  columns?: BusinessDetailColumn[] | undefined;
  rows?: Record<string, string | number>[] | undefined;
  tables?: BusinessDetailTable[] | undefined;
  footer_totals?: BusinessDetailField[] | undefined;
  related_docs?: BusinessDetailRelatedDoc[] | undefined;
  quick_actions?: BusinessDetailQuickAction[] | undefined;
  notes?: string[] | undefined;
};

const COMPACT_CELL_VISUAL_WIDTH = 22;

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

export function getDetailColumnCellClass(
  col: BusinessDetailColumn,
  rows: readonly Record<string, string | number>[],
): string {
  if (col.align === "end") {
    return "text-right whitespace-nowrap";
  }
  let maxCellWidth = 0;
  for (const row of rows) {
    const w = visualWidth(formatCellValue(row[col.key]));
    if (w > maxCellWidth) maxCellWidth = w;
  }
  if (maxCellWidth <= COMPACT_CELL_VISUAL_WIDTH) {
    return "whitespace-nowrap";
  }
  return "min-w-[11rem] max-w-[18rem] whitespace-normal break-words";
}

function getHeaderGridClass(fields: readonly BusinessDetailField[]): string {
  if (fields.length <= 1) return "grid-cols-1";
  if (fields.length === 2) return "grid-cols-2";
  if (fields.length === 4) {
    const allCompact = fields.every(
      (field) => visualWidth(field.label) <= 12 && visualWidth(field.value) <= 16,
    );
    if (allCompact) return "grid-cols-2 sm:grid-cols-4";
  }
  return "grid-cols-2 sm:grid-cols-3";
}

function splitTotals(totals: readonly BusinessDetailField[]): {
  secondary: BusinessDetailField[];
  primary: BusinessDetailField[];
} {
  if (totals.length === 0) return { secondary: [], primary: [] };
  const emphasized = totals.filter((item) => item.emphasis);
  if (emphasized.length > 0) {
    return {
      secondary: totals.filter((item) => !item.emphasis),
      primary: emphasized,
    };
  }
  return {
    secondary: totals.slice(0, -1),
    primary: totals.slice(-1),
  };
}

function statusBadgeToneClass(tone: BusinessDetailPayload["status_tone"]): string {
  switch (tone) {
    case "success":
      return "bg-emerald-500/12 text-emerald-700 border-emerald-500/25 dark:bg-emerald-500/18 dark:text-emerald-300";
    case "info":
      return "bg-primary-soft text-primary-soft-foreground border-primary/20";
    case "warning":
      return "bg-amber-500/14 text-amber-900 border-amber-500/25 dark:bg-amber-500/20 dark:text-amber-200";
    case "danger":
      return "bg-destructive/12 text-destructive border-destructive/25 dark:bg-destructive/20";
    default:
      return "bg-muted text-foreground/80 border-border/80";
  }
}

export function buildRelatedDocPrompt(doc: BusinessDetailRelatedDoc): string {
  if (doc.prompt?.trim()) return doc.prompt.trim();
  return `请查询${doc.doc_type} ${doc.reference_id} 的完整详情与上下游执行进度`;
}

export function BusinessDetailCard({
  payload,
  disabled = false,
  onPrompt,
}: {
  payload: BusinessDetailPayload;
  disabled?: boolean | undefined;
  onPrompt?: ((prompt: string) => void) | undefined;
}) {
  const [activeTabIndex, setActiveTabIndex] = useState(0);
  const [scrollCue, setScrollCue] = useState({ left: false, right: false });
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  const legacyColumns = payload.columns ?? [];
  const legacyRows = payload.rows ?? [];
  const detailTables: BusinessDetailTable[] =
    payload.tables && payload.tables.length > 0
      ? payload.tables
      : legacyColumns.length > 0 && legacyRows.length > 0
        ? [
            {
              title: payload.items_title?.trim() || "单据明细",
              columns: legacyColumns,
              rows: legacyRows,
            },
          ]
        : [];
  const safeTabIndex = activeTabIndex < detailTables.length ? activeTabIndex : 0;
  const activeTable = detailTables[safeTabIndex];
  const hasMultipleTables = detailTables.length > 1;
  const activeRows = activeTable?.rows ?? [];
  const activeColumnClasses = activeTable
    ? activeTable.columns.map((col) => getDetailColumnCellClass(col, activeRows))
    : [];

  const progressSteps = payload.progress_steps ?? [];
  const footerTotals = payload.footer_totals ?? [];
  const { secondary: secondaryFooterTotals, primary: primaryFooterTotals } =
    splitTotals(footerTotals);
  const relatedDocs = payload.related_docs ?? [];
  const quickActions = payload.quick_actions ?? [];
  const notes = payload.notes ?? [];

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
  }, [activeTable, safeTabIndex, updateScrollCue]);

  const isHorizontallyOverflowing = scrollCue.left || scrollCue.right;
  const canInvokePrompt = Boolean(onPrompt) && !disabled;

  return (
    <section
      data-slot="business-detail-card"
      data-reference-id={payload.reference_id}
      aria-label={`${payload.document_type}详情：${payload.title}`}
      className="bg-card text-card-foreground my-2.5 w-full overflow-hidden rounded-2xl border border-foreground/[0.12] dark:border-white/[0.12]"
    >
      {/* Top Header Band — Style A Skeleton + Style B Voucher Identity */}
      <div className="border-border/80 bg-muted/50 dark:bg-muted/35 border-b px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span
              aria-hidden="true"
              className="bg-primary-soft text-primary-soft-foreground border-primary/15 mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border"
            >
              <FileTextIcon className="size-4" />
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-foreground text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-balance">
                  {payload.title}
                </h3>
                <span
                  data-slot="business-detail-ref"
                  className="bg-background/90 border-border/85 text-foreground/85 rounded-md border px-1.5 py-0.5 font-mono text-xs leading-none tabular-nums"
                >
                  #{payload.reference_id}
                </span>
                {payload.status_label && (
                  <span
                    data-slot="business-detail-status"
                    className={cn(
                      "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] leading-none font-medium",
                      statusBadgeToneClass(payload.status_tone),
                    )}
                  >
                    {payload.status_label}
                  </span>
                )}
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className="bg-background/85 border-border/80 text-foreground/80 rounded-md border px-1.5 py-0.5 text-[11px] leading-none font-medium">
                  {payload.document_type}
                </span>
                {payload.subtitle && (
                  <span className="text-foreground/70 text-xs">{payload.subtitle}</span>
                )}
              </div>
            </div>
          </div>

          {quickActions.length > 0 && (
            <div data-slot="business-detail-actions" className="flex shrink-0 flex-wrap gap-1.5">
              {quickActions.map((action, idx) => (
                <Button
                  key={`${action.label}-${idx}`}
                  type="button"
                  size="sm"
                  variant={action.tone === "primary" ? "default" : "outline"}
                  disabled={!canInvokePrompt}
                  onClick={() => onPrompt?.(action.prompt)}
                  className="h-8 px-2.5 text-xs"
                >
                  {action.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Upstream / Downstream Execution Progress Steps */}
      {progressSteps.length > 0 && (
        <div
          data-slot="business-detail-progress"
          className="border-border/75 bg-card border-b px-5 py-3.5"
        >
          <div className="text-foreground/65 mb-2.5 text-xs font-medium">上下游执行进度</div>
          <ol className="grid grid-cols-2 gap-3 sm:flex sm:items-start sm:gap-0">
            {progressSteps.map((step, index) => {
              const isLast = index === progressSteps.length - 1;
              return (
                <li
                  key={`${step.label}-${index}`}
                  data-step-status={step.status}
                  className="relative flex min-w-0 flex-1 items-start gap-2 sm:flex-col sm:gap-1.5"
                >
                  <div className="flex w-full items-center">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold",
                        step.status === "completed" &&
                          "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
                        step.status === "active" &&
                          "border-primary bg-primary/12 text-primary ring-primary/15 ring-2",
                        step.status === "blocked" &&
                          "border-destructive/50 bg-destructive/12 text-destructive",
                        step.status === "pending" && "border-border bg-muted/50 text-foreground/45",
                      )}
                    >
                      {step.status === "completed" ? (
                        <CheckIcon className="size-3" />
                      ) : step.status === "blocked" ? (
                        <AlertCircleIcon className="size-3" />
                      ) : step.status === "active" ? (
                        <span className="bg-primary size-1.5 rounded-full" />
                      ) : (
                        <span className="text-[10px] tabular-nums">{index + 1}</span>
                      )}
                    </span>
                    {!isLast && (
                      <div
                        aria-hidden="true"
                        className={cn(
                          "mx-2 hidden h-[1.5px] flex-1 sm:block",
                          step.status === "completed"
                            ? "bg-emerald-500/40"
                            : step.status === "blocked"
                              ? "bg-destructive/30"
                              : "bg-border/80",
                        )}
                      />
                    )}
                  </div>
                  <div className="min-w-0 sm:pe-3">
                    <div
                      className={cn(
                        "truncate text-xs font-medium",
                        step.status === "pending"
                          ? "text-foreground/55"
                          : step.status === "blocked"
                            ? "text-destructive"
                            : "text-foreground/92",
                      )}
                    >
                      {step.label}
                    </div>
                    {step.detail && (
                      <div className="text-foreground/65 mt-0.5 text-[11.5px] leading-snug tabular-nums">
                        {step.detail}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {/* Full Header Attributes Grid */}
      <div className="px-5 py-3.5">
        <div className="text-foreground/65 mb-2 text-xs font-medium">单据表头</div>
        <dl className={cn("grid gap-x-5 gap-y-2.5", getHeaderGridClass(payload.header_fields))}>
          {payload.header_fields.map((field, index) => (
            <div key={`${field.label}-${index}`} className="min-w-0">
              <dt className="text-foreground/65 truncate text-xs">{field.label}</dt>
              <dd
                className={cn(
                  "mt-0.5 leading-snug break-words tabular-nums",
                  field.emphasis
                    ? "text-foreground text-[13.5px] font-semibold"
                    : "text-foreground/90 text-[13px]",
                )}
              >
                {field.value}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      {/* Line-Item Tables (Single or Multi-Tab) */}
      {activeTable && (
        <div className="border-border/75 border-t">
          {hasMultipleTables ? (
            <div
              role="tablist"
              aria-label="单据明细页签"
              className="border-border/70 bg-muted/25 aui-quiet-scroll flex items-center gap-1 overflow-x-auto border-b px-4 pt-2"
            >
              {detailTables.map((table, index) => {
                const selected = index === safeTabIndex;
                const rowCount = table.rows?.length ?? 0;
                return (
                  <button
                    key={`${table.title}-${index}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveTabIndex(index)}
                    className={cn(
                      "focus-visible:ring-ring/50 inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 pt-1.5 pb-2 text-xs font-medium transition-colors outline-none focus-visible:ring-2 motion-reduce:transition-none",
                      selected
                        ? "border-primary text-foreground"
                        : "text-muted-foreground hover:text-foreground border-transparent",
                    )}
                  >
                    <span>{table.title}</span>
                    <span
                      className={cn(
                        "rounded-full px-1.5 py-0.5 text-[10.5px] leading-none tabular-nums",
                        selected
                          ? "bg-primary-soft text-primary-soft-foreground"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {rowCount}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-3 pb-2">
              <span className="text-foreground/80 text-xs font-medium">{activeTable.title}</span>
              <div className="text-foreground/65 flex items-center gap-2.5 text-xs tabular-nums">
                {isHorizontallyOverflowing && (
                  <span className="inline-flex items-center gap-0.5 text-xs">
                    <span>左右滑动查看全部 {activeTable.columns.length} 列</span>
                    <ChevronsRightIcon aria-hidden="true" className="size-3.5" />
                  </span>
                )}
                <span>共 {activeRows.length} 项</span>
              </div>
            </div>
          )}

          <div className="relative">
            <div
              ref={tableScrollRef}
              onScroll={updateScrollCue}
              role={hasMultipleTables ? "tabpanel" : undefined}
              className="aui-quiet-scroll overflow-x-auto"
            >
              <table className="w-full min-w-max border-collapse text-left">
                <thead>
                  <tr className="border-border/70 bg-muted/45 border-y">
                    {activeTable.columns.map((col) => (
                      <th
                        key={col.key}
                        scope="col"
                        className={cn(
                          "text-foreground/68 px-3.5 py-2.5 text-xs font-medium whitespace-nowrap first:ps-5 last:pe-5",
                          col.align === "end" && "text-right",
                        )}
                      >
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-border/55 divide-y text-[13px]">
                  {activeRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={Math.max(1, activeTable.columns.length)}
                        className="text-foreground/65 px-5 py-5 text-center text-xs"
                      >
                        暂无明细记录
                      </td>
                    </tr>
                  ) : (
                    activeRows.map((row, rowIndex) => (
                      <tr
                        key={rowIndex}
                        className="even:bg-muted/[0.16] hover:bg-muted/35 transition-colors motion-reduce:transition-none"
                      >
                        {activeTable.columns.map((col, colIndex) => (
                          <td
                            key={col.key}
                            className={cn(
                              "text-foreground/92 px-3.5 py-3 align-top leading-snug tabular-nums first:ps-5 last:pe-5",
                              activeColumnClasses[colIndex],
                            )}
                          >
                            {formatCellValue(row[col.key])}
                          </td>
                        ))}
                      </tr>
                    ))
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

          {activeTable.totals && activeTable.totals.length > 0 && (
            <div className="border-border/60 bg-muted/20 flex flex-wrap items-center justify-end gap-x-5 gap-y-1.5 border-t px-5 py-2.5">
              {activeTable.totals.map((item, index) => (
                <div key={`${item.label}-${index}`} className="flex items-baseline gap-1.5">
                  <span className="text-foreground/65 text-xs">{item.label}</span>
                  <span
                    className={cn(
                      "tabular-nums",
                      item.emphasis
                        ? "text-foreground text-[13.5px] font-semibold"
                        : "text-foreground/85 text-xs font-medium",
                    )}
                  >
                    {item.value}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Style B Dashed Voucher Totals */}
      {footerTotals.length > 0 && (
        <div
          data-slot="business-detail-totals"
          className="border-foreground/[0.15] bg-muted/35 flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-dashed px-5 py-3 dark:border-white/[0.15]"
        >
          {secondaryFooterTotals.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
              {secondaryFooterTotals.map((item, index) => (
                <div key={`${item.label}-${index}`} className="flex items-baseline gap-1.5">
                  <span className="text-foreground/65 text-xs">{item.label}</span>
                  <span className="text-foreground/90 text-[13px] font-medium tabular-nums">
                    {item.value}
                  </span>
                </div>
              ))}
            </div>
          )}

          {primaryFooterTotals.length > 0 && (
            <div className="ms-auto flex flex-wrap items-baseline justify-end gap-x-5 gap-y-1">
              {primaryFooterTotals.map((item, index) => (
                <div key={`${item.label}-${index}`} className="flex items-baseline gap-2">
                  <span className="text-foreground/70 text-xs font-medium">{item.label}</span>
                  <span className="text-foreground text-[19px] leading-none font-semibold tracking-[-0.02em] tabular-nums">
                    {item.value}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Related Upstream / Downstream Document Chips */}
      {relatedDocs.length > 0 && (
        <div
          data-slot="business-detail-related"
          className="border-border/75 bg-card border-t px-5 py-3.5"
        >
          <div className="text-foreground/65 mb-2 flex items-center gap-1.5 text-xs font-medium">
            <Link2Icon aria-hidden="true" className="size-3.5" />
            <span>关联上下游单据（点击继续穿透查看）</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {relatedDocs.map((doc, idx) => (
              <button
                key={`${doc.reference_id}-${idx}`}
                type="button"
                data-slot="business-detail-related-chip"
                disabled={!canInvokePrompt}
                onClick={() => onPrompt?.(buildRelatedDocPrompt(doc))}
                className="border-border/85 bg-muted/25 hover:border-primary/45 hover:bg-primary/[0.04] focus-visible:ring-ring/50 group flex items-center gap-2 rounded-xl border px-3 py-2 text-left transition-colors outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-60 motion-reduce:transition-none"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-foreground/65">{doc.relation}</span>
                    <span className="text-foreground/45">·</span>
                    <span className="text-foreground/85 font-medium">{doc.doc_type}</span>
                    <span className="text-primary font-mono font-medium tabular-nums">
                      #{doc.reference_id}
                    </span>
                    {doc.status && (
                      <span className="bg-background border-border/80 text-foreground/75 rounded border px-1.5 py-0.5 text-[10.5px] leading-none">
                        {doc.status}
                      </span>
                    )}
                  </div>
                  {doc.summary && (
                    <div className="text-foreground/65 mt-0.5 truncate text-[11.5px]">
                      {doc.summary}
                    </div>
                  )}
                </div>
                <ArrowUpRightIcon
                  aria-hidden="true"
                  className="text-foreground/45 group-hover:text-primary size-3.5 shrink-0 transition-colors"
                />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Optional Footer Notes */}
      {notes.length > 0 && (
        <div
          data-slot="business-detail-notes"
          className="bg-muted/35 border-border/75 text-foreground/72 border-t px-5 py-3 text-xs leading-relaxed"
        >
          <ul className="space-y-1">
            {notes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
