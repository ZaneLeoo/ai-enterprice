"use client";

import { useState } from "react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CircleMinusIcon,
  FileCheck2Icon,
  Loader2Icon,
  XCircleIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "../../ui/button";

export type BusinessActionType = "create" | "review" | "unreview" | "update" | "delete" | "submit";

export type BusinessActionStatus = "pending" | "confirmed" | "cancelled" | "inactive";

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

export type BusinessActionPayload = {
  action_type: BusinessActionType;
  document_type: string;
  title: string;
  summary?: string | null | undefined;
  reference_id?: string | null | undefined;
  header_fields: BusinessDocumentField[];
  items_title?: string | null | undefined;
  columns?: BusinessDocumentColumn[] | undefined;
  rows?: Record<string, string | number>[] | undefined;
  tables?: BusinessDocumentTable[] | undefined;
  footer_totals?: BusinessDocumentField[] | undefined;
  warnings?: string[] | undefined;
  confirm_label?: string | undefined;
  cancel_label?: string | undefined;
};

const ACTION_META: Record<BusinessActionType, { label: string; badgeClass: string }> = {
  create: {
    label: "创建单据",
    badgeClass: "bg-primary-soft text-primary-soft-foreground border-primary/20",
  },
  review: {
    label: "审核单据",
    badgeClass:
      "bg-emerald-500/10 text-emerald-700 border-emerald-500/25 dark:text-emerald-300 dark:bg-emerald-500/15",
  },
  unreview: {
    label: "弃审单据",
    badgeClass:
      "bg-amber-500/10 text-amber-800 border-amber-500/25 dark:text-amber-300 dark:bg-amber-500/15",
  },
  update: {
    label: "变更单据",
    badgeClass: "bg-primary-soft text-primary-soft-foreground border-primary/20",
  },
  delete: {
    label: "删除单据",
    badgeClass: "bg-destructive/10 text-destructive border-destructive/25",
  },
  submit: {
    label: "提交单据",
    badgeClass: "bg-primary-soft text-primary-soft-foreground border-primary/20",
  },
};

function formatCellValue(value: string | number | undefined): string {
  if (value === undefined || value === null) return "—";
  if (typeof value === "number")
    return Number.isFinite(value) ? value.toLocaleString("zh-CN") : "—";
  return value || "—";
}

export function BusinessActionCard({
  confirmationId,
  payload,
  status,
  comment,
  busy = false,
  disabled = false,
  error,
  onConfirm,
  onCancel,
}: {
  confirmationId: string;
  payload: BusinessActionPayload;
  status: BusinessActionStatus;
  comment?: string | undefined;
  busy?: boolean | undefined;
  disabled?: boolean | undefined;
  error?: string | undefined;
  onConfirm?: ((comment: string) => void) | undefined;
  onCancel?: ((comment: string) => void) | undefined;
}) {
  const [draftComment, setDraftComment] = useState("");
  const [pendingAction, setPendingAction] = useState<"confirmed" | "cancelled" | null>(null);
  const [activeTabIndex, setActiveTabIndex] = useState(0);
  const actionMeta = ACTION_META[payload.action_type] ?? ACTION_META.create;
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
  const warnings = payload.warnings ?? [];
  const interactive = status === "pending" && Boolean(onConfirm) && Boolean(onCancel);
  const isDestructive = payload.action_type === "delete";
  const confirmLabel = payload.confirm_label?.trim() || "确认提交";
  const cancelLabel = payload.cancel_label?.trim() || "取消";

  const handleConfirm = () => {
    if (!interactive || busy || disabled) return;
    setPendingAction("confirmed");
    onConfirm?.(draftComment.trim());
  };

  const handleCancel = () => {
    if (!interactive || busy || disabled) return;
    setPendingAction("cancelled");
    onCancel?.(draftComment.trim());
  };

  return (
    <section
      data-slot="business-action-card"
      data-confirmation-id={confirmationId}
      data-status={status}
      aria-label={`${payload.document_type}：${payload.title}`}
      className="bg-card text-card-foreground border-border/85 my-2 w-full overflow-hidden rounded-2xl border shadow-[0_1px_4px_rgba(15,23,42,0.04)] dark:shadow-none"
    >
      {/* Header Band */}
      <div className="border-border/70 bg-muted/25 flex flex-col gap-1.5 border-b px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                actionMeta.badgeClass,
              )}
            >
              <FileCheck2Icon aria-hidden="true" className="size-3" />
              {actionMeta.label}
            </span>
            <span className="bg-background/80 border-border/70 text-foreground/85 rounded-full border px-2 py-0.5 text-[11px] font-medium">
              {payload.document_type}
            </span>
            {payload.reference_id && (
              <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
                #{payload.reference_id}
              </span>
            )}
          </div>

          <span
            data-slot="business-action-status"
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
              status === "pending" &&
                "bg-amber-500/12 text-amber-800 dark:bg-amber-500/18 dark:text-amber-300",
              status === "confirmed" &&
                "bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300",
              status === "cancelled" && "bg-muted text-muted-foreground",
              status === "inactive" && "bg-muted text-muted-foreground",
            )}
          >
            {status === "pending" && (
              <>
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-amber-500 motion-safe:animate-pulse"
                />
                待确认
              </>
            )}
            {status === "confirmed" && (
              <>
                <CheckCircle2Icon aria-hidden="true" className="size-3" />
                已确认
              </>
            )}
            {status === "cancelled" && (
              <>
                <XCircleIcon aria-hidden="true" className="size-3" />
                已取消
              </>
            )}
            {status === "inactive" && (
              <>
                <CircleMinusIcon aria-hidden="true" className="size-3" />
                已失效
              </>
            )}
          </span>
        </div>

        <h3 className="text-foreground text-[15px] leading-snug font-semibold tracking-[-0.01em]">
          {payload.title}
        </h3>
        {payload.summary && (
          <p className="text-muted-foreground text-xs leading-relaxed">{payload.summary}</p>
        )}
      </div>

      {/* Header Fields (表头) */}
      <div className="px-4 py-3">
        <div className="text-muted-foreground mb-2 text-[11.5px] font-medium">单据表头</div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
          {payload.header_fields.map((field, index) => (
            <div key={`${field.label}-${index}`} className="min-w-0">
              <dt className="text-muted-foreground truncate text-[11.5px]">{field.label}</dt>
              <dd
                className={cn(
                  "mt-0.5 text-[13px] leading-snug break-words tabular-nums",
                  field.emphasis ? "text-foreground font-semibold" : "text-foreground/90",
                )}
              >
                {field.value}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      {/* Line-Items Table(s) — 单表自动隐藏，主子表平铺，一主多子表自动切换页签 */}
      {activeTable && (
        <div className="border-border/65 border-t">
          {hasMultipleTables ? (
            <div
              role="tablist"
              aria-label="单据子表页签"
              className="border-border/60 bg-muted/20 aui-quiet-scroll flex items-center gap-1 overflow-x-auto border-b px-3 pt-1.5"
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
                      "inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 pt-1.5 pb-2 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none",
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
            <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5">
              <span className="text-muted-foreground text-[11.5px] font-medium">
                {activeTable.title}
              </span>
              <span className="text-muted-foreground text-[11px] tabular-nums">
                共 {activeTable.rows?.length ?? 0} 项
              </span>
            </div>
          )}
          <div
            role={hasMultipleTables ? "tabpanel" : undefined}
            className="aui-quiet-scroll overflow-x-auto"
          >
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-border/60 bg-muted/35 border-y">
                  {activeTable.columns.map((col) => (
                    <th
                      key={col.key}
                      scope="col"
                      className={cn(
                        "text-muted-foreground px-3.5 py-2 text-[11.5px] font-medium whitespace-nowrap first:ps-4 last:pe-4",
                        col.align === "end" && "text-right",
                      )}
                    >
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-border/50 divide-y text-[12.5px]">
                {(activeTable.rows ?? []).length === 0 ? (
                  <tr>
                    <td
                      colSpan={Math.max(1, activeTable.columns.length)}
                      className="text-muted-foreground px-4 py-4 text-center text-xs"
                    >
                      暂无明细记录
                    </td>
                  </tr>
                ) : (
                  (activeTable.rows ?? []).map((row, rowIndex) => (
                    <tr
                      key={rowIndex}
                      className="hover:bg-muted/25 transition-colors motion-reduce:transition-none"
                    >
                      {activeTable.columns.map((col) => (
                        <td
                          key={col.key}
                          className={cn(
                            "text-foreground/90 px-3.5 py-2 align-top tabular-nums first:ps-4 last:pe-4",
                            col.align === "end" && "text-right whitespace-nowrap",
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
          {activeTable.totals && activeTable.totals.length > 0 && (
            <div className="border-border/50 bg-muted/15 flex flex-wrap items-center justify-end gap-x-5 gap-y-1 border-t px-4 py-2">
              {activeTable.totals.map((item, index) => (
                <div key={`${item.label}-${index}`} className="flex items-baseline gap-1.5">
                  <span className="text-muted-foreground text-[11.5px]">{item.label}</span>
                  <span
                    className={cn(
                      "tabular-nums",
                      item.emphasis
                        ? "text-foreground text-[13px] font-semibold"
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

      {/* Footer Totals (合计栏) */}
      {footerTotals.length > 0 && (
        <div className="border-border/65 bg-muted/20 flex flex-wrap items-center justify-end gap-x-6 gap-y-1.5 border-t px-4 py-2.5">
          {footerTotals.map((item, index) => (
            <div key={`${item.label}-${index}`} className="flex items-baseline gap-1.5">
              <span className="text-muted-foreground text-xs">{item.label}</span>
              <span
                className={cn(
                  "tabular-nums",
                  item.emphasis
                    ? "text-foreground text-sm font-semibold"
                    : "text-foreground/90 text-[13px] font-medium",
                )}
              >
                {item.value}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Warnings Strip (校验提醒) */}
      {warnings.length > 0 && (
        <div
          role="note"
          className="border-t border-amber-500/20 bg-amber-500/[0.07] px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200"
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
      )}

      {/* Interactive Footer or Immutable Audit Receipt */}
      {interactive ? (
        <div className="border-border/70 bg-muted/20 flex flex-col gap-2.5 border-t px-4 py-3">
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
              className="border-input bg-background placeholder:text-muted-foreground/70 focus-visible:ring-ring/50 h-8 min-w-0 flex-1 rounded-lg border px-2.5 text-xs outline-none focus-visible:ring-2 disabled:opacity-60"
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
                disabled={busy || disabled}
                onClick={handleConfirm}
              >
                {busy && pendingAction === "confirmed" && (
                  <Loader2Icon
                    aria-hidden="true"
                    className="size-3.5 animate-spin motion-reduce:animate-none"
                  />
                )}
                {confirmLabel}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="border-border/65 bg-muted/15 text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 text-xs">
          <span className="inline-flex items-center gap-1.5">
            {status === "confirmed" ? (
              <>
                <CheckCircle2Icon
                  aria-hidden="true"
                  className="size-3.5 text-emerald-600 dark:text-emerald-400"
                />
                <span className="text-foreground/85 font-medium">已确认并继续执行</span>
              </>
            ) : status === "cancelled" ? (
              <>
                <XCircleIcon aria-hidden="true" className="size-3.5" />
                <span>已取消本次业务操作</span>
              </>
            ) : status === "pending" ? (
              <span>等待确认…</span>
            ) : (
              <>
                <CircleMinusIcon aria-hidden="true" className="size-3.5" />
                <span>确认卡片已失效，请重新发起</span>
              </>
            )}
          </span>
          {comment && <span className="text-foreground/75 truncate">备注：{comment}</span>}
        </div>
      )}
    </section>
  );
}
