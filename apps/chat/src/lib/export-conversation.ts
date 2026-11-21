import type { ChatMessage, ContextSummary, Run } from "@/api";

export type ConversationExportPayload = {
  title: string;
  messages: readonly ChatMessage[];
  runs: readonly Run[];
  contextSummary?: ContextSummary | null | undefined;
  exportedAt?: Date | undefined;
};

export function sanitizeExportFilename(title: string, extension: "md" | "pdf"): string {
  const cleaned = title
    .trim()
    .replace(/[\\/:*?"<>|\r\n]+/g, "_")
    .replace(/\s+/g, " ")
    .slice(0, 60)
    .trim();
  return `${cleaned || "企好AI对话记录"}.${extension}`;
}

function formatTimestamp(date: Date): string {
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function buildConversationMarkdown(payload: ConversationExportPayload): string {
  const title = payload.title.trim() || "企好AI 对话记录";
  const exportedAt = payload.exportedAt ?? new Date();
  const lines: string[] = [`# ${title}`, "", `> 导出时间：${formatTimestamp(exportedAt)}`, ""];

  if (payload.contextSummary?.summary) {
    lines.push(
      `## 早期对话压缩摘要（前 ${payload.contextSummary.summarized_turns} 轮）`,
      "",
      payload.contextSummary.summary.trim(),
      "",
      "---",
      "",
    );
  }

  const emittedRunIds = new Set<string>();
  const runById = new Map(payload.runs.map((run) => [run.id, run]));

  for (const message of payload.messages) {
    if (message.role === "user") {
      lines.push("## 用户", "");
      if (message.attachments?.length) {
        lines.push(`> 附件：${message.attachments.map((att) => att.filename).join("、")}`, "");
      }
      lines.push(message.content.trim(), "");
    } else {
      if (message.run_id) emittedRunIds.add(message.run_id);
      const content =
        message.content.trim() ||
        (message.run_id ? runById.get(message.run_id)?.output.trim() : "") ||
        "";
      if (!content) continue;
      lines.push("## 企好AI", "", content, "");
    }
  }

  for (const run of payload.runs) {
    if (emittedRunIds.has(run.id) || !run.output.trim()) continue;
    lines.push("## 企好AI", "", run.output.trim(), "");
  }

  return (
    lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInlineMarkdown(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

/** Safe, self-contained HTML renderer for print-to-PDF export (escapes all raw HTML first). */
export function buildConversationPrintHtml(payload: ConversationExportPayload): string {
  const title = payload.title.trim() || "企好AI 对话记录";
  const exportedAt = payload.exportedAt ?? new Date();
  const blocks: string[] = [];

  if (payload.contextSummary?.summary) {
    blocks.push(
      `<section class="summary-card">
        <div class="meta">早期对话压缩摘要 · 覆盖前 ${payload.contextSummary.summarized_turns} 轮</div>
        <div class="body">${markdownToSafeHtml(payload.contextSummary.summary)}</div>
      </section>`,
    );
  }

  const emittedRunIds = new Set<string>();
  const runById = new Map(payload.runs.map((run) => [run.id, run]));

  for (const message of payload.messages) {
    if (message.role === "user") {
      const attHtml = message.attachments?.length
        ? `<div class="attachments">附件：${message.attachments.map((att) => escapeHtml(att.filename)).join("、")}</div>`
        : "";
      blocks.push(
        `<article class="turn turn-user">
          <div class="role">用户</div>
          ${attHtml}
          <div class="body">${markdownToSafeHtml(message.content)}</div>
        </article>`,
      );
    } else {
      if (message.run_id) emittedRunIds.add(message.run_id);
      const content =
        message.content.trim() ||
        (message.run_id ? runById.get(message.run_id)?.output.trim() : "") ||
        "";
      if (!content) continue;
      blocks.push(
        `<article class="turn turn-assistant">
          <div class="role">企好AI</div>
          <div class="body">${markdownToSafeHtml(content)}</div>
        </article>`,
      );
    }
  }

  for (const run of payload.runs) {
    if (emittedRunIds.has(run.id) || !run.output.trim()) continue;
    blocks.push(
      `<article class="turn turn-assistant">
        <div class="role">企好AI</div>
        <div class="body">${markdownToSafeHtml(run.output)}</div>
      </article>`,
    );
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: A4; margin: 16mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      color: #111827;
      font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif;
      font-size: 13px;
      line-height: 1.65;
    }
    header {
      border-bottom: 1px solid #e5e7eb;
      padding-bottom: 10px;
      margin-bottom: 16px;
    }
    header h1 { font-size: 18px; margin: 0 0 4px; }
    header .meta { font-size: 11px; color: #6b7280; }
    .summary-card {
      background: #f9fafb;
      border: 1px solid #e5e7eb;
      border-radius: 8px;
      padding: 10px 14px;
      margin-bottom: 16px;
    }
    .summary-card .meta { font-size: 11px; color: #4b5563; font-weight: 600; margin-bottom: 6px; }
    .turn {
      margin-bottom: 14px;
      padding: 10px 14px;
      border-radius: 8px;
      page-break-inside: avoid;
    }
    .turn-user { background: #f3f4f6; }
    .turn-assistant { border: 1px solid #e5e7eb; background: #ffffff; }
    .role { font-size: 11px; font-weight: 600; color: #4b5563; margin-bottom: 4px; }
    .attachments { font-size: 11px; color: #6b7280; margin-bottom: 6px; }
    .body p { margin: 0 0 8px; }
    .body p:last-child { margin-bottom: 0; }
    .body ul, .body ol { margin: 4px 0 8px; padding-left: 20px; }
    .body pre {
      background: #f3f4f6;
      padding: 8px 10px;
      border-radius: 6px;
      overflow-x: auto;
      font-family: ui-monospace, Consolas, monospace;
      font-size: 12px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .body code {
      background: #f3f4f6;
      padding: 1px 4px;
      border-radius: 4px;
      font-family: ui-monospace, Consolas, monospace;
      font-size: 12px;
    }
    .body pre code { background: transparent; padding: 0; }
    .body table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 12px; }
    .body th, .body td { border: 1px solid #d1d5db; padding: 5px 8px; text-align: left; }
    .body th { background: #f9fafb; font-weight: 600; }
  </style>
</head>
<body>
  <header>
    <h1>${escapeHtml(title)}</h1>
    <div class="meta">企好AI 对话导出 · ${escapeHtml(formatTimestamp(exportedAt))}</div>
  </header>
  ${blocks.join("\n")}
</body>
</html>`;
}

function markdownToSafeHtml(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let inList: "ul" | "ol" | null = null;
  let tableRows: string[][] = [];

  const flushList = () => {
    if (inList) {
      out.push(`</${inList}>`);
      inList = null;
    }
  };
  const flushTable = () => {
    if (!tableRows.length) return;
    const [head, ...rest] = tableRows;
    const bodyRows = rest.filter((row) => !row.every((cell) => /^:?-{2,}:?$/.test(cell.trim())));
    const ths = (head ?? [])
      .map((cell) => `<th>${renderInlineMarkdown(escapeHtml(cell.trim()))}</th>`)
      .join("");
    const trs = bodyRows
      .map(
        (row) =>
          `<tr>${row.map((cell) => `<td>${renderInlineMarkdown(escapeHtml(cell.trim()))}</td>`).join("")}</tr>`,
      )
      .join("");
    out.push(`<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
    tableRows = [];
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      flushList();
      flushTable();
      if (inCode) {
        out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) {
      flushList();
      flushTable();
      continue;
    }
    if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 2) {
      flushList();
      tableRows.push(trimmed.slice(1, -1).split("|"));
      continue;
    }
    flushTable();
    const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (inList !== "ul") {
        flushList();
        inList = "ul";
        out.push("<ul>");
      }
      out.push(`<li>${renderInlineMarkdown(escapeHtml(ulMatch[1]!))}</li>`);
      continue;
    }
    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      if (inList !== "ol") {
        flushList();
        inList = "ol";
        out.push("<ol>");
      }
      out.push(`<li>${renderInlineMarkdown(escapeHtml(olMatch[1]!))}</li>`);
      continue;
    }
    flushList();
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1]!.length + 1);
      out.push(`<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2]!))}</h${level}>`);
      continue;
    }
    out.push(`<p>${renderInlineMarkdown(escapeHtml(line))}</p>`);
  }

  if (inCode) out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  flushList();
  flushTable();
  return out.join("\n");
}

export function downloadConversationMarkdown(payload: ConversationExportPayload): void {
  const markdown = buildConversationMarkdown(payload);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = sanitizeExportFilename(payload.title, "md");
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportConversationPdf(payload: ConversationExportPayload): void {
  const html = buildConversationPrintHtml(payload);
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.setAttribute("aria-hidden", "true");
  document.body.appendChild(iframe);

  const frameDoc = iframe.contentDocument;
  const frameWin = iframe.contentWindow;
  if (!frameDoc || !frameWin) {
    iframe.remove();
    return;
  }
  frameDoc.open();
  frameDoc.write(html);
  frameDoc.close();

  const cleanup = () => {
    window.setTimeout(() => iframe.remove(), 500);
  };
  frameWin.addEventListener("afterprint", cleanup, { once: true });
  window.setTimeout(() => {
    frameWin.focus();
    frameWin.print();
    window.setTimeout(() => iframe.remove(), 60_000);
  }, 150);
}
