"use client";

// assistant-ui official Web search element (MIT). See docs/assistant-ui.md.
import type { ComponentProps } from "react";
import { SearchIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { field, mono, ShimmerLabel } from "./surfaces";
import { take } from "../utils/range";
import { hostOf } from "../utils/href";
import { Sources } from "./sources.aui";
import type { WebSource } from "@/api";

export interface WebSearchResult {
  title: string;
  domain: string;
  source: WebSource;
}

export function WebSourceIcon({ source }: { source: WebSource }) {
  const icon = source.site_icon;
  return <Sources.Icon url={source.url} faviconUrl={() => icon} />;
}

/** Source links use server-provided icons, never a third-party favicon lookup. */
export function WebSourceLinks({ sources }: { sources: readonly WebSource[] }) {
  return (
    <div data-slot="web-source-links" className="flex min-w-0 flex-col gap-2">
      {sources.map((source) => (
        <Sources.Root key={source.url} href={source.url} className="justify-start gap-2 px-3 py-2">
          <WebSourceIcon source={source} />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <Sources.Title className="max-w-none">{source.title}</Sources.Title>
            <span className="text-muted-foreground truncate text-xs">
              {source.site_name || hostOf(source.url)}
              {source.published_at ? ` · ${source.published_at}` : ""}
            </span>
          </span>
          <span className="sr-only">在新标签页打开</span>
        </Sources.Root>
      ))}
    </div>
  );
}

export function WebSearch({
  query,
  results,
  visibleResults,
  searching,
  cycle,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children" | "results"> & {
  query: string;
  results: readonly WebSearchResult[];
  visibleResults: number;
  searching: boolean;
  cycle: number;
}) {
  return (
    <div
      data-slot="web-search"
      className={cn("flex w-full max-w-sm flex-col gap-2.5", className)}
      {...props}
    >
      <span
        className={cn(
          field,
          "text-foreground/70 inline-flex w-fit items-center gap-1.5 rounded-full px-3.5 py-2 text-xs wrap-anywhere",
        )}
      >
        <SearchIcon className="text-muted-foreground size-3 shrink-0" aria-hidden="true" />
        {query}
      </span>
      <div role="status" className="text-muted-foreground text-xs">
        {searching ? (
          <ShimmerLabel className="relative inline-block leading-none">正在搜索网页…</ShimmerLabel>
        ) : (
          <span className="fade-in animate-in duration-300 motion-reduce:animate-none">
            {results.length === 0 ? "未找到网页来源" : `找到 ${results.length} 个网页来源`}
          </span>
        )}
      </div>
      <div className="flex min-h-[5.75rem] flex-col">
        {take(results, visibleResults).map((result) => (
          <Sources.Root
            key={`${cycle}-${result.source.url}`}
            href={result.source.url}
            variant="ghost"
            className="fade-in slide-in-from-bottom-1 animate-in fill-mode-both hover:bg-foreground/[0.03] -mx-2.5 flex min-w-0 items-center justify-start gap-2.5 rounded-xl px-2.5 py-1.5 transition-colors duration-300 motion-reduce:animate-none motion-reduce:transition-none"
          >
            <WebSourceIcon source={result.source} />
            <Sources.Title className="text-foreground/90 min-w-0 max-w-none flex-1 text-[13.5px]">
              {result.title}
            </Sources.Title>
            <span className={cn(mono, "text-muted-foreground max-w-[35%] truncate")}>
              {result.domain}
            </span>
            <span className="sr-only">在新标签页打开</span>
          </Sources.Root>
        ))}
      </div>
    </div>
  );
}
