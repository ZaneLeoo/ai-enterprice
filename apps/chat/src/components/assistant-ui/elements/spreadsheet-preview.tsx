"use client";

import { useState } from "react";
import type { AssistantClient } from "@assistant-ui/react";
import { AlertCircleIcon, Table2Icon } from "lucide-react";
import type { GeneratedArtifact } from "../../../api";
import { cn } from "../../../lib/utils";

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export type SpreadsheetCellData = {
  value: string;
  formula?: string | null;
  align?: "left" | "center" | "right";
  row_span?: number;
  col_span?: number;
  hidden?: boolean;
  is_error?: boolean;
};

export type SpreadsheetRowData = {
  row_number: number;
  cells: SpreadsheetCellData[];
};

export type SpreadsheetSheetData = {
  name: string;
  index: number;
  columns: string[];
  total_rows: number;
  total_cols: number;
  rows_truncated?: boolean;
  cols_truncated?: boolean;
  rows: SpreadsheetRowData[];
};

export type SpreadsheetPreviewData = {
  filename: string;
  sheet_count: number;
  sheets_truncated?: boolean;
  sheets: SpreadsheetSheetData[];
};

export function isSpreadsheetArtifact(
  artifact: Pick<GeneratedArtifact, "mime_type" | "filename">,
): boolean {
  return (
    artifact.mime_type === XLSX_MIME || artifact.filename.trim().toLowerCase().endsWith(".xlsx")
  );
}

export function prefillArtifactEditPrompt(
  aui: AssistantClient | null | undefined,
  artifact: Pick<GeneratedArtifact, "filename" | "version">,
): void {
  if (!aui) return;
  try {
    const composer =
      aui.thread?.source != null && typeof aui.thread === "function"
        ? aui.thread().composer()
        : aui.composer();
    const existing = composer.getState().text;
    const prefix = `请基于已生成的《${artifact.filename}》（v${artifact.version}）继续修改：`;
    if (!existing.includes(artifact.filename)) {
      const next = existing.trim() ? `${existing.trim()}\n${prefix}` : prefix;
      composer.setText(next);
    }
    queueMicrotask(() => {
      if (typeof document === "undefined") return;
      const input = document.querySelector<HTMLTextAreaElement>(
        ".aui-composer-input, textarea[aria-label]",
      );
      if (input) {
        input.focus();
        const len = input.value.length;
        input.setSelectionRange(len, len);
      }
    });
  } catch {
    // Ignore when rendered outside an active Thread/Composer context (e.g. unit tests).
  }
}

export function SpreadsheetPreview({ data }: { data: SpreadsheetPreviewData }) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const sheets = data.sheets;
  const clampedIndex = sheets.length ? Math.min(Math.max(0, selectedIndex), sheets.length - 1) : 0;
  const activeSheet = sheets[clampedIndex];

  if (!activeSheet) {
    return (
      <div
        data-slot="spreadsheet-preview-empty"
        className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2 p-6 text-xs"
      >
        <Table2Icon className="size-8 opacity-40" aria-hidden="true" />
        <p>该工作簿不包含可展示的工作表。</p>
      </div>
    );
  }

  const hasTruncation = Boolean(
    data.sheets_truncated || activeSheet.rows_truncated || activeSheet.cols_truncated,
  );

  return (
    <div
      data-slot="spreadsheet-preview"
      aria-label={`表格预览：${data.filename}`}
      className="flex min-h-0 flex-1 flex-col"
    >
      {/* Sheet switcher & stats bar */}
      <div className="border-border/70 bg-muted/25 flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5">
        <div
          role="tablist"
          aria-label="工作表切换"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5"
        >
          {sheets.map((sheet, idx) => {
            const active = idx === clampedIndex;
            return (
              <button
                key={`${sheet.index}-${sheet.name}`}
                type="button"
                role="tab"
                aria-selected={active}
                data-slot="spreadsheet-sheet-tab"
                onClick={() => setSelectedIndex(idx)}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors",
                  active
                    ? "border-border bg-background text-foreground font-medium shadow-2xs"
                    : "text-muted-foreground hover:bg-background/60 hover:text-foreground border-transparent",
                )}
              >
                <span className="max-w-36 truncate" title={sheet.name}>
                  {sheet.name}
                </span>
                <span className="text-muted-foreground text-[10.5px] tabular-nums">
                  {sheet.total_rows}行
                </span>
              </button>
            );
          })}
        </div>
        <span className="text-muted-foreground hidden shrink-0 text-[11px] tabular-nums sm:inline">
          共 {data.sheet_count} 个工作表 · {activeSheet.total_rows} 行 × {activeSheet.total_cols} 列
        </span>
      </div>

      {hasTruncation && (
        <div
          data-slot="spreadsheet-truncation-notice"
          className="border-border/60 bg-amber-500/8 text-foreground/85 flex shrink-0 items-center gap-1.5 border-b px-3 py-1.5 text-xs"
        >
          <AlertCircleIcon
            className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
            aria-hidden="true"
          />
          <span>
            为保证浏览流畅，当前仅展示前{" "}
            {activeSheet.rows_truncated ? `${activeSheet.rows.length} 行` : "全部行"}
            {activeSheet.cols_truncated ? ` × ${activeSheet.columns.length} 列` : ""}
            {data.sheets_truncated ? `（前 ${sheets.length} 个工作表）` : ""}
            ，完整数据请点击右上角「下载原文件」。
          </span>
        </div>
      )}

      {activeSheet.rows.length === 0 || activeSheet.columns.length === 0 ? (
        <div
          data-slot="spreadsheet-sheet-empty"
          className="text-muted-foreground flex flex-1 items-center justify-center p-8 text-xs"
        >
          当前工作表「{activeSheet.name}」暂无数据
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-max min-w-full border-separate border-spacing-0 text-xs">
            <thead>
              <tr>
                <th
                  scope="col"
                  className="border-border/70 bg-muted text-muted-foreground sticky top-0 left-0 z-30 w-10 min-w-10 border-r border-b px-2 py-1.5 text-center font-mono text-[11px] font-medium select-none"
                >
                  #
                </th>
                {activeSheet.columns.map((col) => (
                  <th
                    key={col}
                    scope="col"
                    className="border-border/70 bg-muted/95 text-muted-foreground sticky top-0 z-20 min-w-22 border-r border-b px-2.5 py-1.5 text-center font-mono text-[11px] font-medium backdrop-blur-xs select-none"
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {activeSheet.rows.map((row, rowIdx) => (
                <tr
                  key={row.row_number}
                  className={cn(
                    rowIdx === 0
                      ? "bg-muted/35 font-medium"
                      : "hover:bg-muted/25 bg-background transition-colors",
                  )}
                >
                  <th
                    scope="row"
                    className="border-border/65 bg-muted/80 text-muted-foreground sticky left-0 z-10 border-r border-b px-2 py-1.5 text-right font-mono text-[11px] font-normal tabular-nums select-none"
                  >
                    {row.row_number}
                  </th>
                  {row.cells.map((cell, colIdx) => {
                    if (cell.hidden) return null;
                    const rowSpan = cell.row_span && cell.row_span > 1 ? cell.row_span : undefined;
                    const colSpan = cell.col_span && cell.col_span > 1 ? cell.col_span : undefined;
                    const hasFormula = Boolean(cell.formula);
                    const tooltip = hasFormula
                      ? `${cell.value || "（公式）"}\n公式: =${cell.formula}`
                      : cell.value || undefined;
                    return (
                      <td
                        key={`${row.row_number}-${colIdx}`}
                        rowSpan={rowSpan}
                        colSpan={colSpan}
                        title={tooltip}
                        className={cn(
                          "border-border/60 relative max-w-80 border-r border-b px-2.5 py-1.5 align-middle leading-5",
                          cell.align === "right"
                            ? "text-right whitespace-nowrap tabular-nums"
                            : cell.align === "center"
                              ? "text-center whitespace-nowrap"
                              : cell.value.length <= 28
                                ? "text-left whitespace-nowrap"
                                : "min-w-44 text-left wrap-break-word whitespace-pre-wrap",
                          cell.is_error &&
                            "bg-destructive/10 text-destructive font-mono font-medium",
                        )}
                      >
                        {hasFormula && !cell.is_error && (
                          <span
                            aria-label="包含公式"
                            className="border-t-emerald-600/75 dark:border-t-emerald-400/80 pointer-events-none absolute top-0 left-0 size-0 border-t-[5px] border-r-[5px] border-r-transparent"
                          />
                        )}
                        {cell.value}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
