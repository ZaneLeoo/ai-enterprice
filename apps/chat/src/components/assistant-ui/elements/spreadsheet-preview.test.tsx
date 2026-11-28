import { renderToStaticMarkup } from "react-dom/server";
import type { AssistantClient } from "@assistant-ui/react";
import { describe, expect, it, vi } from "vitest";
import {
  SpreadsheetPreview,
  XLSX_MIME,
  isSpreadsheetArtifact,
  prefillArtifactEditPrompt,
  type SpreadsheetPreviewData,
} from "./spreadsheet-preview";

const SAMPLE_WORKBOOK: SpreadsheetPreviewData = {
  filename: "季度经营分析.xlsx",
  sheet_count: 2,
  sheets_truncated: false,
  sheets: [
    {
      name: "销售汇总",
      index: 1,
      columns: ["A", "B", "C"],
      total_rows: 3,
      total_cols: 3,
      rows_truncated: false,
      cols_truncated: false,
      rows: [
        {
          row_number: 1,
          cells: [
            { value: "2026 Q4 经营汇总", align: "center", col_span: 3, row_span: 1 },
            { value: "HIDDEN_B1", hidden: true },
            { value: "HIDDEN_C1", hidden: true },
          ],
        },
        {
          row_number: 2,
          cells: [
            { value: "华东区", align: "left", row_span: 2 },
            { value: "12,345.60", align: "right" },
            { value: "25.60%", align: "right", formula: "B2/100" },
          ],
        },
        {
          row_number: 3,
          cells: [
            { value: "HIDDEN_A3", hidden: true },
            { value: "#DIV/0!", align: "center", is_error: true, formula: "B2/0" },
            { value: "2026-12-27", align: "left" },
          ],
        },
      ],
    },
    {
      name: "明细表",
      index: 2,
      columns: ["A", "B"],
      total_rows: 1,
      total_cols: 2,
      rows: [
        {
          row_number: 1,
          cells: [
            { value: "单价", align: "left" },
            { value: "¥88.50", align: "right" },
          ],
        },
      ],
    },
  ],
};

describe("SpreadsheetPreview", () => {
  it("renders multi-sheet tabs, column headers, row numbers, merged spans, formulas, errors and numeric alignment", () => {
    const html = renderToStaticMarkup(<SpreadsheetPreview data={SAMPLE_WORKBOOK} />);

    expect(html).toContain('data-slot="spreadsheet-preview"');
    expect(html).toContain('aria-label="工作表切换"');
    expect(html).toContain("销售汇总");
    expect(html).toContain("3行");
    expect(html).toContain("明细表");
    expect(html).toContain("1行");
    expect(html).toContain("共 2 个工作表 · 3 行 × 3 列");

    // First tab active, second inactive
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-selected="false"');

    // Column letter headers and row numbers
    expect(html).toContain(">A</th>");
    expect(html).toContain(">B</th>");
    expect(html).toContain(">C</th>");
    expect(html).toContain(">1</th>");
    expect(html).toContain(">2</th>");
    expect(html).toContain(">3</th>");

    // Merged cells: colSpan=3, rowSpan=2, and hidden cells omitted
    expect(html).toContain('colSpan="3"');
    expect(html).toContain('rowSpan="2"');
    expect(html).not.toContain("HIDDEN_B1");
    expect(html).not.toContain("HIDDEN_C1");
    expect(html).not.toContain("HIDDEN_A3");

    // Formula indicator & tooltip, right-aligned tabular-nums, error cell styling
    expect(html).toContain('aria-label="包含公式"');
    expect(html).toContain("公式: =B2/100");
    expect(html).toContain("text-right whitespace-nowrap tabular-nums");
    expect(html).toContain("text-destructive");
    expect(html).toContain("#DIV/0!");
  });

  it("renders truncation banner and empty sheet / empty workbook notices", () => {
    const truncatedWorkbook: SpreadsheetPreviewData = {
      ...SAMPLE_WORKBOOK,
      sheets_truncated: true,
      sheets: [
        {
          ...SAMPLE_WORKBOOK.sheets[0]!,
          total_rows: 1200,
          total_cols: 80,
          rows_truncated: true,
          cols_truncated: true,
        },
      ],
    };
    const truncatedHtml = renderToStaticMarkup(<SpreadsheetPreview data={truncatedWorkbook} />);
    expect(truncatedHtml).toContain('data-slot="spreadsheet-truncation-notice"');
    expect(truncatedHtml).toContain("仅展示前 3 行 × 3 列（前 1 个工作表）");

    const emptySheetWorkbook: SpreadsheetPreviewData = {
      filename: "空表.xlsx",
      sheet_count: 1,
      sheets: [{ name: "Sheet1", index: 1, columns: [], total_rows: 0, total_cols: 0, rows: [] }],
    };
    const emptySheetHtml = renderToStaticMarkup(<SpreadsheetPreview data={emptySheetWorkbook} />);
    expect(emptySheetHtml).toContain('data-slot="spreadsheet-sheet-empty"');
    expect(emptySheetHtml).toContain("当前工作表「Sheet1」暂无数据");

    const emptyWorkbook: SpreadsheetPreviewData = {
      filename: "无工作表.xlsx",
      sheet_count: 0,
      sheets: [],
    };
    const emptyWorkbookHtml = renderToStaticMarkup(<SpreadsheetPreview data={emptyWorkbook} />);
    expect(emptyWorkbookHtml).toContain('data-slot="spreadsheet-preview-empty"');
    expect(emptyWorkbookHtml).toContain("该工作簿不包含可展示的工作表。");
  });
});

describe("isSpreadsheetArtifact & prefillArtifactEditPrompt", () => {
  it("detects xlsx artifacts by mime type or filename extension", () => {
    expect(isSpreadsheetArtifact({ mime_type: XLSX_MIME, filename: "报表" })).toBe(true);
    expect(
      isSpreadsheetArtifact({
        mime_type: "application/octet-stream",
        filename: "  预算汇总.XLSX ",
      }),
    ).toBe(true);
    expect(
      isSpreadsheetArtifact({
        mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        filename: "报告.docx",
      }),
    ).toBe(false);
  });

  it("prefills composer edit prompt without duplicating existing filename", () => {
    let text = "";
    const setText = vi.fn((next: string) => {
      text = next;
    });
    const fakeAui = {
      composer: () => ({
        getState: () => ({ text }),
        setText,
      }),
    } as unknown as AssistantClient;

    prefillArtifactEditPrompt(fakeAui, { filename: "预算表.xlsx", version: 2 });
    expect(text).toBe("请基于已生成的《预算表.xlsx》（v2）继续修改：");

    // Calling again when filename is already present does not duplicate
    prefillArtifactEditPrompt(fakeAui, { filename: "预算表.xlsx", version: 2 });
    expect(setText).toHaveBeenCalledTimes(1);

    // Appends after existing non-empty prompt text
    text = "请重点核对华东区数据";
    prefillArtifactEditPrompt(fakeAui, { filename: "销售汇总.xlsx", version: 1 });
    expect(text).toBe("请重点核对华东区数据\n请基于已生成的《销售汇总.xlsx》（v1）继续修改：");

    // Prefers thread().composer() over message-scoped edit composer when inside a MessagePrimitive
    let threadText = "";
    const editSetText = vi.fn();
    const messageScopedAui = {
      thread: Object.assign(
        () => ({
          composer: () => ({
            getState: () => ({ text: threadText }),
            setText: (next: string) => {
              threadText = next;
            },
          }),
        }),
        { source: "threads" },
      ),
      composer: () => ({
        getState: () => ({ text: "" }),
        setText: editSetText,
      }),
    } as unknown as AssistantClient;
    prefillArtifactEditPrompt(messageScopedAui, { filename: "库存表.xlsx", version: 2 });
    expect(threadText).toBe("请基于已生成的《库存表.xlsx》（v2）继续修改：");
    expect(editSetText).not.toHaveBeenCalled();

    // Null client is a safe no-op
    expect(() => prefillArtifactEditPrompt(null, { filename: "a.xlsx", version: 1 })).not.toThrow();
  });
});
