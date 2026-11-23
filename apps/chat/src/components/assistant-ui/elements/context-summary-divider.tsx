"use client";

import { useState } from "react";
import { ChevronDownIcon, SparklesIcon } from "lucide-react";

import type { ContextSummary } from "../../../api";
import { cn } from "../../../lib/utils";
import { CollapsibleContent, CollapsibleRoot, CollapsibleTrigger } from "./collapsible-root";
import { GenerativeMarkdown } from "./generative-markdown";

function formatCharCount(chars: number): string {
  if (chars >= 10_000) return `${(chars / 10_000).toFixed(1)} 万字`;
  if (chars >= 1_000) return `${(chars / 1_000).toFixed(1)} 千字`;
  return `${chars} 字`;
}

function formatUpdatedTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export type ContextSummaryDividerProps = {
  summary: ContextSummary;
  defaultOpen?: boolean | undefined;
};

export function ContextSummaryDivider({
  summary,
  defaultOpen = false,
}: ContextSummaryDividerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const updatedTime = formatUpdatedTime(summary.updated_at);
  const metaItems = [
    `覆盖前 ${summary.summarized_turns} 轮`,
    summary.source_chars > 0 ? `原始约 ${formatCharCount(summary.source_chars)}` : "",
    summary.model_name ? `模型 ${summary.model_name}` : "",
    updatedTime ? `更新于 ${updatedTime}` : "",
  ].filter(Boolean);

  return (
    <CollapsibleRoot
      open={open}
      onOpenChange={setOpen}
      data-slot="eap_context-summary-divider"
      data-summarized-turns={summary.summarized_turns}
      className="my-1 flex w-full flex-col gap-2"
    >
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="bg-border/70 h-px flex-1" />
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className={cn(
              "border-border/75 bg-foreground/[0.03] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
              "focus-visible:ring-ring inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-normal transition-colors",
              "focus-visible:ring-2 focus-visible:outline-none",
            )}
          >
            <SparklesIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">已压缩上方 {summary.summarized_turns} 轮对话上下文</span>
            <span className="text-muted-foreground/80 shrink-0">
              · {open ? "收起摘要" : "查看摘要"}
            </span>
            <ChevronDownIcon
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 transition-transform duration-150",
                open && "rotate-180",
              )}
            />
          </button>
        </CollapsibleTrigger>
        <span aria-hidden="true" className="bg-border/70 h-px flex-1" />
      </div>

      <CollapsibleContent className="data-[state=open]:animate-in data-[state=open]:fade-in-0 rounded-xl border border-border/80 bg-muted/25 px-4 py-3 text-sm text-foreground/90">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground/80">早期对话压缩摘要</span>
          <span>{metaItems.join(" · ")}</span>
        </div>
        <div className="[&_[data-aui=markdown]]:space-y-1.5 [&_[data-aui=markdown]_h1]:text-sm [&_[data-aui=markdown]_h1]:font-semibold [&_[data-aui=markdown]_h2]:text-sm [&_[data-aui=markdown]_h2]:font-semibold [&_[data-aui=markdown]_h3]:text-sm [&_[data-aui=markdown]_h3]:font-semibold [&_[data-aui=markdown]_li]:leading-relaxed [&_[data-aui=markdown]_ol]:list-decimal [&_[data-aui=markdown]_ol]:pl-5 [&_[data-aui=markdown]_p]:leading-relaxed [&_[data-aui=markdown]_ul]:list-disc [&_[data-aui=markdown]_ul]:pl-5">
          <GenerativeMarkdown value={summary.summary} />
        </div>
        <p className="mt-2.5 border-t border-border/50 pt-2 text-[11px] text-muted-foreground">
          原始对话记录均完整保留，模型后续结合此摘要与下方最近轮次原文继续作答。
        </p>
      </CollapsibleContent>
    </CollapsibleRoot>
  );
}
