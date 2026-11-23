import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { readToolTechDetailsPreference } from "../../../lib/tool-display";
import { formatKnowledgeTabTitle } from "./workspace-context";

vi.mock("./collapsible-root", () => ({
  CollapsibleRoot: ({
    children,
    className,
    ...props
  }: {
    children?: ReactNode;
    className?: string;
    [key: string]: unknown;
  }) => (
    <div
      data-slot={typeof props["data-slot"] === "string" ? props["data-slot"] : "collapsible"}
      className={className}
    >
      {children}
    </div>
  ),
  CollapsibleTrigger: ({
    children,
    ...props
  }: {
    children?: ReactNode;
    [key: string]: unknown;
  }) => (
    <button type="button" data-slot="collapsible-trigger" {...props}>
      {children}
    </button>
  ),
  CollapsibleContent: ({
    children,
    ...props
  }: {
    children?: ReactNode;
    [key: string]: unknown;
  }) => (
    <div data-slot="collapsible-content" data-state="open" {...props}>
      {children}
    </div>
  ),
}));

import { ToolFallback } from "./tool-fallback.aui";

describe("ToolFallback 与知识来源标签标题", () => {
  it("当工具失败且未开启技术详情时，展开后仍可见失败原因文本", () => {
    expect(readToolTechDetailsPreference()).toBe(false);

    const html = renderToStaticMarkup(
      <ToolFallback
        type="tool-call"
        toolCallId="tc-1"
        toolName="knowledge_search"
        args={{ query: "CNC 报警" }}
        argsText='{"query":"CNC 报警"}'
        result={JSON.stringify({ error: "知识检索服务连接超时" })}
        isError={true}
        status={{ type: "complete" }}
        addResult={() => {}}
        resume={() => {}}
        respondToApproval={async () => {}}
      />,
    );

    expect(html).toContain('data-slot="tool-fallback-error"');
    expect(html).toContain("失败原因");
    expect(html).toContain("知识检索服务连接超时");
    expect(html).toContain('data-slot="tool-technical-details"');
    expect(html).toContain("opacity-0");
  });

  it("formatKnowledgeTabTitle 按 1-based 编号格式化并保持幂等", () => {
    const formatted = formatKnowledgeTabTitle("QH-CNC-850运维手册", 7);
    expect(formatted).toBe("QH-CNC-850运维手册 · #8");
    expect(formatKnowledgeTabTitle(formatted, 7)).toBe("QH-CNC-850运维手册 · #8");
    expect(formatKnowledgeTabTitle("QH-CNC-850运维手册")).toBe("QH-CNC-850运维手册");
  });
});
