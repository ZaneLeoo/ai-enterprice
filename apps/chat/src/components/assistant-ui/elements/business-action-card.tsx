"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronsRightIcon,
  CircleMinusIcon,
  FileCheck2Icon,
  FilePenLineIcon,
  FilePlus2Icon,
  Loader2Icon,
  RotateCcwIcon,
  SendIcon,
  Trash2Icon,
  XCircleIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "../../ui/button";

export type BusinessActionType = "create" | "review" | "unreview" | "update" | "delete" | "submit";

export type BusinessActionStatus = "pending" | "confirmed" | "cancelled" | "inactive";

export type BusinessActionItemExecution = {
  phase: "running" | "succeeded" | "failed";
  toolLabel?: string | undefined;
  detail?: string | undefined;
  durationMs?: number | undefined;
};

export type BusinessActionExecution = {
  phase: "running" | "succeeded" | "failed";
  toolLabel?: string | undefined;
  detail?: string | undefined;
  durationMs?: number | undefined;
  batchItems?: Record<number, BusinessActionItemExecution> | undefined;
};

export type BusinessDocumentField = {
  label: string;
  value: string;
  emphasis?: boolean | undefined;
};

export type BusinessDocumentColumn = {
  key: string;
  label: string;
  align?: "start" | "end" | undefined;
};

export type BusinessDocumentTable = {
  title: string;
  columns: BusinessDocumentColumn[];
  rows?: Record<string, string | number>[] | undefined;
  totals?: BusinessDocumentField[] | undefined;
};

export type BusinessBatchConfirmItem = {
  reference_id?: string | null | undefined;
  title: string;
  summary?: string | null | undefined;
  fields?: BusinessDocumentField[] | undefined;
  target_tool?: string | null | undefined;
};

export type BusinessActionPayload = {
  action_type: BusinessActionType;
  document_type: string;
  title: string;
  summary?: string | null | undefined;
  reference_id?: string | null | undefined;
  header_fields?: BusinessDocumentField[] | undefined;
  items_title?: string | null | undefined;
  columns?: BusinessDocumentColumn[] | undefined;
  rows?: Record<string, string | number>[] | undefined;
  tables?: BusinessDocumentTable[] | undefined;
  batch_items?: BusinessBatchConfirmItem[] | undefined;
  footer_totals?: BusinessDocumentField[] | undefined;
  warnings?: string[] | undefined;
  confirm_label?: string | undefined;
  cancel_label?: string | undefined;
  target_tool?: string | null | undefined;
};

type ActionMeta = {
  label: string;
  runningLabel: string;
  successBadge: string;
  successReceipt: string;
  icon: LucideIcon;
  badgeClass: string;
  iconBoxClass: string;
};

const ACTION_META: Record<BusinessActionType, ActionMeta> = {
  create: {
    label: "创建单据",
    runningLabel: "正在创建单据…",
    successBadge: "创建成功",
    successReceipt: "单据已创建并写入系统",
    icon: FilePlus2Icon,
    badgeClass: "bg-primary-soft text-primary-soft-foreground border-primary/20",
    iconBoxClass: "bg-primary-soft text-primary-soft-foreground border-primary/15",
  },
  review: {
    label: "审核单据",
    runningLabel: "正在审核单据…",
    successBadge: "审核成功",
    successReceipt: "单据已审核生效",
    icon: FileCheck2Icon,
    badgeClass:
      "bg-emerald-500/10 text-emerald-700 border-emerald-500/25 dark:text-emerald-300 dark:bg-emerald-500/15",
    iconBoxClass:
      "bg-emerald-500/10 text-emerald-700 border-emerald-500/20 dark:text-emerald-300 dark:bg-emerald-500/15",
  },
  unreview: {
    label: "弃审单据",
    runningLabel: "正在弃审单据…",
    successBadge: "弃审成功",
    successReceipt: "单据已弃审退回",
    icon: RotateCcwIcon,
    badgeClass:
      "bg-amber-500/12 text-amber-800 border-amber-500/25 dark:text-amber-300 dark:bg-amber-500/15",
    iconBoxClass:
      "bg-amber-500/12 text-amber-800 border-amber-500/20 dark:text-amber-300 dark:bg-amber-500/15",
  },
  update: {
    label: "变更单据",
    runningLabel: "正在保存单据变更…",
    successBadge: "变更成功",
    successReceipt: "单据变更已生效",
    icon: FilePenLineIcon,
    badgeClass: "bg-primary-soft text-primary-soft-foreground border-primary/20",
    iconBoxClass: "bg-primary-soft text-primary-soft-foreground border-primary/15",
  },
  delete: {
    label: "删除单据",
    runningLabel: "正在删除单据…",
    successBadge: "已删除",
    successReceipt: "单据已执行删除",
    icon: Trash2Icon,
    badgeClass: "bg-destructive/10 text-destructive border-destructive/25",
    iconBoxClass: "bg-destructive/10 text-destructive border-destructive/20",
  },
  submit: {
    label: "提交单据",
    runningLabel: "正在提交单据…",
    successBadge: "提交成功",
    successReceipt: "单据已提交生效",
    icon: SendIcon,
    badgeClass: "bg-primary-soft text-primary-soft-foreground border-primary/20",
    iconBoxClass: "bg-primary-soft text-primary-soft-foreground border-primary/15",
  },
};

const COMPACT_CELL_VISUAL_WIDTH = 22;
const BEFORE_STATE_PATTERN = /(当前状态|原状态|变更前状态|审核前状态|操作前状态)$/;
const AFTER_STATE_PATTERN = /(后状态|目标状态|新状态|预计状态)$/;

function formatCellValue(value: string | number | undefined): string {
  if (value === undefined || value === null) return "—";
  if (typeof value === "number")
    return Number.isFinite(value) ? value.toLocaleString("zh-CN") : "—";
  return value || "—";
}

/** Approximate visual width in ASCII-equivalent character cells (CJK/fullwidth = 2). */
function visualWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 0xff ? 2 : 1;
  }
  return width;
}

/** Detect opaque machine tokens (e.g., long validation hashes / UUIDs) vs human document codes. */
export function formatReferenceDisplay(rawRef: string): {
  text: string;
  opaque: boolean;
  full: string;
} {
  const ref = rawRef.trim();
  const isOpaque = ref.length > 24 && /^[A-Za-z0-9_-]+$/.test(ref);
  if (!isOpaque) {
    return { text: `#${ref}`, opaque: false, full: ref };
  }
  return {
    text: `#${ref.slice(0, 6)}…${ref.slice(-4)}`,
    opaque: true,
    full: ref,
  };
}

/**
 * Generically detect a before -> after status transition pair from header_fields
 * (e.g., 当前状态: 未审核 + 审核后状态: 已审核) without hardcoding domain schemas.
 */
export function extractStateTransition(
  fields: readonly BusinessDocumentField[],
): { before: string; after: string } | null {
  const before = fields.find((f) => BEFORE_STATE_PATTERN.test(f.label.trim()));
  const after = fields.find((f) => AFTER_STATE_PATTERN.test(f.label.trim()));
  if (!before || !after) return null;
  const beforeVal = before.value.trim();
  const afterVal = after.value.trim();
  if (!beforeVal || !afterVal || beforeVal === afterVal) return null;
  return { before: beforeVal, after: afterVal };
}

/**
 * Derive column wrap behavior purely from column alignment and actual data lengths,
 * with zero assumptions about specific domain field names.
 */
export function getColumnCellClass(
  col: BusinessDocumentColumn,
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
  return "min-w-[12rem] max-w-[20rem] whitespace-normal break-words";
}

function getHeaderGridClass(fields: readonly BusinessDocumentField[]): string {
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

function splitTotals(totals: readonly BusinessDocumentField[]): {
  secondary: BusinessDocumentField[];
  primary: BusinessDocumentField[];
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

function formatDurationSeconds(ms: number | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function BusinessActionCard({
  confirmationId,
  payload,
  status,
  execution,
  comment,
  selectedIndices,
  busy = false,
  disabled = false,
  error,
  onConfirm,
  onCancel,
}: {
  confirmationId: string;
  payload: BusinessActionPayload;
  status: BusinessActionStatus;
  execution?: BusinessActionExecution | undefined;
  comment?: string | undefined;
  selectedIndices?: number[] | undefined;
  busy?: boolean | undefined;
  disabled?: boolean | undefined;
  error?: string | undefined;
  onConfirm?: ((comment: string, selectedIndices?: number[]) => void) | undefined;
  onCancel?: ((comment: string) => void) | undefined;
}) {
  const batchItems = payload.batch_items ?? [];
  const isBatchMode = batchItems.length > 0;
  const [draftComment, setDraftComment] = useState("");
  const [pendingAction, setPendingAction] = useState<"confirmed" | "cancelled" | null>(null);
  const [activeTabIndex, setActiveTabIndex] = useState(0);
  const [scrollCue, setScrollCue] = useState({ left: false, right: false });
  const [draftSelected, setDraftSelected] = useState<number[]>(() =>
    batchItems.map((_, idx) => idx),
  );
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  const actionMeta = ACTION_META[payload.action_type] ?? ACTION_META.create;
  const ActionIcon = actionMeta.icon;
  const headerFields = payload.header_fields ?? [];
  const legacyColumns = payload.columns ?? [];
  const legacyRows = payload.rows ?? [];
  const detailTables: BusinessDocumentTable[] =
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
  const footerTotals = payload.footer_totals ?? [];
  const { secondary: secondaryFooterTotals, primary: primaryFooterTotals } =
    splitTotals(footerTotals);
  const warnings = payload.warnings ?? [];
  const interactive = status === "pending" && Boolean(onConfirm) && Boolean(onCancel);
  const isDestructive = payload.action_type === "delete";
  const confirmLabel = payload.confirm_label?.trim() || "确认提交";
  const cancelLabel = payload.cancel_label?.trim() || "取消";
  const refDisplay = payload.reference_id ? formatReferenceDisplay(payload.reference_id) : null;
  const stateTransition = extractStateTransition(headerFields);
  const execPhase = status === "confirmed" ? execution?.phase : undefined;
  const lifecycleState = execPhase ?? status;
  const durationLabel = formatDurationSeconds(execution?.durationMs);

  const effectiveSelectedIndices = isBatchMode
    ? interactive
      ? draftSelected.filter((idx) => idx >= 0 && idx < batchItems.length)
      : selectedIndices !== undefined
        ? selectedIndices.filter((idx) => idx >= 0 && idx < batchItems.length)
        : batchItems.map((_, idx) => idx)
    : [];
  const selectedSet = new Set(effectiveSelectedIndices);
  const allBatchSelected = isBatchMode && effectiveSelectedIndices.length === batchItems.length;

  const toggleBatchIndex = (idx: number) => {
    setDraftSelected((prev) =>
      prev.includes(idx)
        ? prev.filter((item) => item !== idx)
        : [...prev, idx].sort((a, b) => a - b),
    );
  };

  const toggleBatchAll = () => {
    setDraftSelected(allBatchSelected ? [] : batchItems.map((_, idx) => idx));
  };

  const batchSummaryCounts = (() => {
    if (!isBatchMode || status !== "confirmed") return null;
    const itemMap = execution?.batchItems ?? {};
    let succeeded = 0;
    let failed = 0;
    let running = 0;
    for (const idx of effectiveSelectedIndices) {
      const state = itemMap[idx];
      if (state?.phase === "succeeded") succeeded += 1;
      else if (state?.phase === "failed") failed += 1;
      else if (state?.phase === "running") running += 1;
    }
    const skipped = batchItems.length - effectiveSelectedIndices.length;
    return {
      totalSelected: effectiveSelectedIndices.length,
      succeeded,
      failed,
      running,
      skipped,
    };
  })();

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

  const handleConfirm = () => {
    if (!interactive || busy || disabled) return;
    if (isBatchMode && effectiveSelectedIndices.length === 0) return;
    setPendingAction("confirmed");
    onConfirm?.(draftComment.trim(), isBatchMode ? effectiveSelectedIndices : undefined);
  };

  const handleCancel = () => {
    if (!interactive || busy || disabled) return;
    setPendingAction("cancelled");
    onCancel?.(draftComment.trim());
  };

  const activeRows = activeTable?.rows ?? [];
  const activeColumnClasses = activeTable
    ? activeTable.columns.map((col) => getColumnCellClass(col, activeRows))
    : [];
  const isHorizontallyOverflowing = scrollCue.left || scrollCue.right;

  return (
    <section
      data-slot="business-action-card"
      data-confirmation-id={confirmationId}
      data-status={status}
      data-lifecycle={lifecycleState}
      aria-label={`${payload.document_type}：${payload.title}`}
      className={cn(
        "bg-card text-card-foreground my-2.5 w-full overflow-hidden rounded-2xl border transition-colors motion-reduce:transition-none",
        lifecycleState === "pending"
          ? isDestructive
            ? "border-destructive/40"
            : "border-primary/35 dark:border-primary/40"
          : lifecycleState === "running"
            ? "border-primary/40"
            : lifecycleState === "failed"
              ? "border-destructive/35"
              : "border-foreground/[0.12] dark:border-white/[0.12]",
      )}
    >
      {/* Header Band — Style A Skeleton + Style B Voucher Identity */}
      <div
        className={cn(
          "border-border/80 border-b px-5 py-4",
          lifecycleState === "pending"
            ? isDestructive
              ? "bg-destructive/[0.045] dark:bg-destructive/[0.08]"
              : "bg-primary/[0.035] dark:bg-primary/[0.07]"
            : lifecycleState === "running"
              ? "bg-primary/[0.04] dark:bg-primary/[0.08]"
              : lifecycleState === "failed"
                ? "bg-destructive/[0.04] dark:bg-destructive/[0.08]"
                : "bg-muted/50 dark:bg-muted/35",
        )}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span
              aria-hidden="true"
              className={cn(
                "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border",
                actionMeta.iconBoxClass,
              )}
            >
              <ActionIcon className="size-4" />
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-foreground text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-balance">
                  {payload.title}
                </h3>
                {refDisplay && !refDisplay.opaque && (
                  <span
                    title={refDisplay.full}
                    data-slot="business-action-ref"
                    className="bg-background/90 border-border/85 text-foreground/85 rounded-md border px-1.5 py-0.5 font-mono text-xs leading-none tabular-nums"
                  >
                    {refDisplay.text}
                  </span>
                )}
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span
                  className={cn(
                    "inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] leading-none font-medium",
                    actionMeta.badgeClass,
                  )}
                >
                  {actionMeta.label}
                </span>
                <span className="text-foreground/80 font-medium">{payload.document_type}</span>
                {stateTransition && (
                  <span
                    data-slot="business-action-transition"
                    className="inline-flex items-center gap-1.5 ps-1 text-xs"
                  >
                    <span className="bg-background/85 border-border/80 text-foreground/70 rounded border px-1.5 py-0.5 text-[11px] leading-none font-medium">
                      {stateTransition.before}
                    </span>
                    <ArrowRightIcon aria-hidden="true" className="text-foreground/45 size-3" />
                    <span
                      className={cn(
                        "rounded border px-1.5 py-0.5 text-[11px] leading-none font-semibold",
                        execPhase === "succeeded"
                          ? "border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                          : "border-primary/20 bg-primary-soft text-primary-soft-foreground",
                      )}
                    >
                      {stateTransition.after}
                    </span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <span
            data-slot="business-action-status"
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs leading-none font-medium",
              lifecycleState === "pending" &&
                "bg-amber-500/14 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200",
              lifecycleState === "running" && "bg-primary-soft text-primary-soft-foreground",
              (lifecycleState === "confirmed" || lifecycleState === "succeeded") &&
                "bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300",
              lifecycleState === "failed" &&
                "bg-destructive/12 text-destructive dark:bg-destructive/20",
              (lifecycleState === "cancelled" || lifecycleState === "inactive") &&
                "bg-muted text-muted-foreground",
            )}
          >
            {lifecycleState === "pending" && (
              <>
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-amber-500 motion-safe:animate-pulse"
                />
                待确认
              </>
            )}
            {lifecycleState === "running" && (
              <>
                <Loader2Icon
                  aria-hidden="true"
                  className="size-3.5 animate-spin motion-reduce:animate-none"
                />
                执行中
              </>
            )}
            {lifecycleState === "succeeded" && (
              <>
                <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
                {actionMeta.successBadge}
              </>
            )}
            {lifecycleState === "confirmed" && (
              <>
                <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
                已确认
              </>
            )}
            {lifecycleState === "failed" && (
              <>
                <XCircleIcon aria-hidden="true" className="size-3.5" />
                执行失败
              </>
            )}
            {lifecycleState === "cancelled" && (
              <>
                <XCircleIcon aria-hidden="true" className="size-3.5" />
                已取消
              </>
            )}
            {lifecycleState === "inactive" && (
              <>
                <CircleMinusIcon aria-hidden="true" className="size-3.5" />
                已失效
              </>
            )}
          </span>
        </div>

        {payload.summary && (
          <p className="text-foreground/78 mt-2.5 text-[13px] leading-relaxed">{payload.summary}</p>
        )}
      </div>

      {/* Header Fields (单据表头) */}
      {headerFields.length > 0 && (
        <div className="px-5 py-3.5">
          <div className="text-foreground/65 mb-2 text-xs font-medium">
            {isBatchMode ? "批量汇总信息" : "单据表头"}
          </div>
          <dl className={cn("grid gap-x-5 gap-y-2.5", getHeaderGridClass(headerFields))}>
            {headerFields.map((field, index) => (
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
      )}

      {/* Batch Confirmation Checklist (多单据合并确认清单) */}
      {isBatchMode && (
        <div
          data-slot="business-action-batch"
          className={cn(headerFields.length > 0 && "border-border/75 border-t")}
        >
          <div className="border-border/60 bg-muted/25 flex flex-wrap items-center justify-between gap-2 border-b px-5 py-2.5 text-xs">
            <div className="flex items-center gap-2">
              {interactive && (
                <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium">
                  <input
                    type="checkbox"
                    aria-label="全选待确认单据"
                    checked={allBatchSelected}
                    disabled={busy || disabled}
                    onChange={toggleBatchAll}
                    className="accent-primary size-3.5 rounded"
                  />
                  <span className="text-foreground/80">全选</span>
                </label>
              )}
              {!interactive && <span className="text-foreground/75 font-medium">批量操作清单</span>}
            </div>
            <span className="text-foreground/65 tabular-nums">
              {interactive
                ? `已勾选 ${effectiveSelectedIndices.length} / ${batchItems.length} 条`
                : status === "confirmed"
                  ? `已确认 ${effectiveSelectedIndices.length} / ${batchItems.length} 条`
                  : `共 ${batchItems.length} 条单据`}
            </span>
          </div>

          <ul className="divide-border/55 divide-y">
            {batchItems.map((batchItem, idx) => {
              const checked = selectedSet.has(idx);
              const itemExec = status === "confirmed" ? execution?.batchItems?.[idx] : undefined;
              const itemRef = batchItem.reference_id
                ? formatReferenceDisplay(batchItem.reference_id)
                : null;
              const itemDuration = formatDurationSeconds(itemExec?.durationMs);
              const deselectedAfterConfirm = status === "confirmed" && !checked;
              return (
                <li
                  key={`${batchItem.reference_id ?? batchItem.title}-${idx}`}
                  data-slot="business-action-batch-item"
                  data-selected={checked ? "true" : "false"}
                  data-item-phase={itemExec?.phase ?? (deselectedAfterConfirm ? "skipped" : "idle")}
                  className={cn(
                    "flex items-start gap-3 px-5 py-3 transition-colors motion-reduce:transition-none",
                    deselectedAfterConfirm
                      ? "bg-muted/20 opacity-55"
                      : checked && interactive
                        ? "bg-card hover:bg-muted/25"
                        : "bg-card",
                  )}
                >
                  {interactive && (
                    <input
                      type="checkbox"
                      aria-label={`勾选 ${batchItem.reference_id ?? batchItem.title}`}
                      checked={checked}
                      disabled={busy || disabled}
                      onChange={() => toggleBatchIndex(idx)}
                      className="accent-primary mt-1 size-3.5 shrink-0 cursor-pointer rounded"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {itemRef && !itemRef.opaque && (
                          <span className="bg-muted/65 border-border/80 text-foreground/90 rounded border px-1.5 py-0.5 font-mono text-xs leading-none font-medium tabular-nums">
                            {itemRef.text}
                          </span>
                        )}
                        <span
                          className={cn(
                            "text-[13px] font-medium",
                            deselectedAfterConfirm
                              ? "text-foreground/60 line-through"
                              : "text-foreground/92",
                          )}
                        >
                          {batchItem.title}
                        </span>
                      </div>

                      {deselectedAfterConfirm ? (
                        <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-[11px] leading-none">
                          已跳过
                        </span>
                      ) : itemExec?.phase === "running" ? (
                        <span className="bg-primary-soft text-primary-soft-foreground inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-none font-medium">
                          <Loader2Icon
                            aria-hidden="true"
                            className="size-3 animate-spin motion-reduce:animate-none"
                          />
                          执行中
                        </span>
                      ) : itemExec?.phase === "succeeded" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] leading-none font-medium text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300">
                          <CheckCircle2Icon aria-hidden="true" className="size-3" />
                          成功{itemDuration ? ` · ${itemDuration}` : ""}
                        </span>
                      ) : itemExec?.phase === "failed" ? (
                        <span className="bg-destructive/12 text-destructive inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-none font-medium">
                          <XCircleIcon aria-hidden="true" className="size-3" />
                          失败
                        </span>
                      ) : null}
                    </div>

                    {batchItem.summary && (
                      <p className="text-foreground/70 mt-1 text-xs leading-relaxed">
                        {batchItem.summary}
                      </p>
                    )}

                    {batchItem.fields && batchItem.fields.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                        {batchItem.fields.map((field, fIdx) => (
                          <span key={`${field.label}-${fIdx}`} className="tabular-nums">
                            <span className="text-foreground/60">{field.label}：</span>
                            <span
                              className={cn(
                                field.emphasis
                                  ? "text-foreground font-semibold"
                                  : "text-foreground/85",
                              )}
                            >
                              {field.value}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}

                    {itemExec?.detail && (
                      <div
                        className={cn(
                          "mt-1 text-[11.5px]",
                          itemExec.phase === "failed"
                            ? "text-destructive"
                            : "text-emerald-700 dark:text-emerald-300",
                        )}
                      >
                        {itemExec.detail}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Line-Items Table(s) — 单表自动隐藏，主子表平铺，一主多子表自动切换页签 */}
      {activeTable && (
        <div className="border-border/75 border-t">
          {hasMultipleTables ? (
            <div
              role="tablist"
              aria-label="单据子表页签"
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

      {/* Footer Totals (Style B 细虚线凭证汇总锚点) */}
      {footerTotals.length > 0 && (
        <div
          data-slot="business-action-totals"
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
                  <span
                    data-slot="business-action-hero-total"
                    className="text-foreground text-[19px] leading-none font-semibold tracking-[-0.02em] tabular-nums"
                  >
                    {item.value}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Warnings Strip (内嵌圆角提醒块) */}
      {warnings.length > 0 && (
        <div className="border-border/60 border-t px-5 py-3">
          <div
            role="note"
            className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-400/25 dark:bg-amber-500/[0.1] dark:text-amber-200"
          >
            <div className="flex items-start gap-2">
              <AlertTriangleIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
              <ul className="space-y-1">
                {warnings.map((warning, index) => (
                  <li key={index} className="leading-relaxed">
                    {warning}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Interactive Footer or Lifecycle Audit Receipt */}
      {interactive ? (
        <div className="border-border/80 bg-muted/30 flex flex-col gap-2.5 border-t px-5 py-3.5">
          {error && (
            <p role="alert" className="text-destructive text-xs break-words">
              {error}
            </p>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              type="text"
              value={draftComment}
              onChange={(event) => setDraftComment(event.target.value)}
              maxLength={500}
              disabled={busy || disabled}
              aria-label="确认备注"
              placeholder="补充备注或修改意见（可选）"
              className="border-input bg-background placeholder:text-muted-foreground/70 focus-visible:ring-ring/50 h-9 min-w-0 flex-1 rounded-lg border px-3 text-xs outline-none focus-visible:ring-2 disabled:opacity-60"
            />
            <div className="flex shrink-0 items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || disabled}
                onClick={handleCancel}
              >
                {busy && pendingAction === "cancelled" && (
                  <Loader2Icon
                    aria-hidden="true"
                    className="size-3.5 animate-spin motion-reduce:animate-none"
                  />
                )}
                {cancelLabel}
              </Button>
              <Button
                type="button"
                variant={isDestructive ? "destructive" : "default"}
                size="sm"
                disabled={
                  busy || disabled || (isBatchMode && effectiveSelectedIndices.length === 0)
                }
                onClick={handleConfirm}
              >
                {busy && pendingAction === "confirmed" ? (
                  <Loader2Icon
                    aria-hidden="true"
                    className="size-3.5 animate-spin motion-reduce:animate-none"
                  />
                ) : isDestructive ? (
                  <Trash2Icon aria-hidden="true" className="size-3.5" />
                ) : (
                  <CheckIcon aria-hidden="true" className="size-3.5" />
                )}
                {isBatchMode
                  ? `${confirmLabel}（${effectiveSelectedIndices.length}/${batchItems.length}）`
                  : confirmLabel}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div
          data-slot="business-action-receipt"
          className={cn(
            "flex flex-wrap items-center justify-between gap-2 border-t px-5 py-2.5 text-xs",
            lifecycleState === "running"
              ? "border-primary/20 bg-primary/[0.06] text-primary-soft-foreground"
              : lifecycleState === "failed"
                ? "border-destructive/20 bg-destructive/[0.06] text-destructive"
                : lifecycleState === "confirmed" || lifecycleState === "succeeded"
                  ? "border-emerald-500/15 bg-emerald-500/[0.06] text-emerald-800 dark:border-emerald-400/20 dark:bg-emerald-500/[0.1] dark:text-emerald-200"
                  : "border-border/75 bg-muted/30 text-muted-foreground",
          )}
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {lifecycleState === "running" ? (
              <>
                <Loader2Icon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                />
                <span className="font-medium">
                  {batchSummaryCounts
                    ? `正在批量执行（已完成 ${batchSummaryCounts.succeeded + batchSummaryCounts.failed}/${batchSummaryCounts.totalSelected} 条）…`
                    : execution?.toolLabel
                      ? `正在执行 ${execution.toolLabel}…`
                      : actionMeta.runningLabel}
                </span>
              </>
            ) : lifecycleState === "succeeded" ? (
              <>
                <CheckCircle2Icon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                />
                <span className="font-medium">
                  {batchSummaryCounts
                    ? `批量执行完成：${batchSummaryCounts.succeeded}/${batchSummaryCounts.totalSelected} 条成功${batchSummaryCounts.skipped > 0 ? ` · ${batchSummaryCounts.skipped} 条已跳过` : ""}`
                    : actionMeta.successReceipt}
                </span>
                {!batchSummaryCounts && execution?.detail && (
                  <span className="truncate opacity-85">· {execution.detail}</span>
                )}
              </>
            ) : lifecycleState === "failed" ? (
              <>
                <XCircleIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="font-medium">
                  {batchSummaryCounts
                    ? `批量执行存在异常：${batchSummaryCounts.succeeded} 成功 / ${batchSummaryCounts.failed} 失败`
                    : execution?.detail
                      ? `执行未成功：${execution.detail}`
                      : "业务操作执行失败，请查看下方说明"}
                </span>
              </>
            ) : lifecycleState === "confirmed" ? (
              <>
                <CheckCircle2Icon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                />
                <span className="font-medium">
                  {batchSummaryCounts
                    ? `已确认 ${batchSummaryCounts.totalSelected}/${batchItems.length} 条单据并继续执行`
                    : "已确认并继续执行"}
                </span>
              </>
            ) : lifecycleState === "cancelled" ? (
              <>
                <XCircleIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span>已取消本次业务操作</span>
              </>
            ) : lifecycleState === "pending" ? (
              <span>等待确认…</span>
            ) : (
              <>
                <CircleMinusIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span>确认卡片已失效，请重新发起</span>
              </>
            )}
          </span>
          <span className="flex shrink-0 items-center gap-3">
            {durationLabel && lifecycleState === "succeeded" && (
              <span className="font-mono text-[11px] tabular-nums opacity-75">{durationLabel}</span>
            )}
            {comment && <span className="text-foreground/75 truncate">备注：{comment}</span>}
          </span>
        </div>
      )}
    </section>
  );
}
