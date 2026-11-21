import { expect, it } from "vitest";

import {
  buildConversationMarkdown,
  buildConversationPrintHtml,
  sanitizeExportFilename,
} from "./export-conversation";

it("安全清洗导出文件名并补齐扩展名", () => {
  expect(sanitizeExportFilename('Q4/营收:复盘?"汇总"', "md")).toBe("Q4_营收_复盘_汇总_.md");
  expect(sanitizeExportFilename("   ", "pdf")).toBe("企好AI对话记录.pdf");
});

it("构建包含摘要、附件和对话正文的完整 Markdown 与安全打印 HTML", () => {
  const payload = {
    title: "华东区复盘",
    exportedAt: new Date("2026-11-21T14:00:00+08:00"),
    contextSummary: {
      summary: "**关键事实**\n- 目标 420 万",
      summarized_until_run_id: "r1",
      summarized_turns: 2,
      source_chars: 500,
      model_name: "deepseek",
      updated_at: "2026-11-21T13:50:00Z",
    },
    messages: [
      {
        id: "m1",
        role: "user" as const,
        content: "请分析附件数据 <script>alert(1)</script>",
        status: "complete",
        run_id: "r1",
        attachments: [
          {
            id: "a1",
            filename: "sales.csv",
            extension: "csv",
            mime_type: "text/csv",
            bytes: 120,
            kind: "data" as const,
            extracted_chars: 100,
            truncated: false,
            download_url: "/api/v1/attachments/a1/download",
          },
        ],
      },
      {
        id: "m2",
        role: "assistant" as const,
        content: "| 区域 | 营收 |\n| --- | --- |\n| 华东 | **420万** |",
        status: "complete",
        run_id: "r1",
      },
    ],
    runs: [],
  };

  const md = buildConversationMarkdown(payload);
  expect(md).toContain("# 华东区复盘");
  expect(md).toContain("早期对话压缩摘要（前 2 轮）");
  expect(md).toContain("附件：sales.csv");
  expect(md).toContain("| 华东 | **420万** |");

  const html = buildConversationPrintHtml(payload);
  expect(html).not.toContain("<script>alert(1)</script>");
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain("<table>");
  expect(html).toContain("<strong>420万</strong>");
});
