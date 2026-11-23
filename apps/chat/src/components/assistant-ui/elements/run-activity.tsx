"use client";

import type { ReactNode } from "react";
import {
  AlertCircleIcon,
  ChevronRightIcon,
  CircleIcon,
  Loader2Icon,
  XCircleIcon,
} from "lucide-react";
import { cn } from "../../../lib/utils";
import {
  CollapsibleRoot as Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./collapsible-root";
import { formatElapsedZh, useTaskElapsed } from "../utils/task";
import { ShimmerLabel } from "./surfaces";

export type RunActivityStatus =
  "running" | "requires-action" | "complete" | "cancelled" | "incomplete" | "error";

export type RunActivityEntry = {
  id: string;
  kind: "commentary" | "tool";
  subkind?: "reasoning" | "commentary" | "tool" | undefined;
  isError?: boolean | undefined;
  label: string;
  content: ReactNode;
};

export type RunActivityProps = {
  status: RunActivityStatus;
  statusLabel: string;
  durationLabel?: ReactNode;
  timing?: { startedAt: number; completedAt?: number } | undefined;
  entries: readonly RunActivityEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  attention?: ReactNode;
  livePreview?: ReactNode;
  summaryDetail?: ReactNode;
  children?: ReactNode;
  className?: string;
};

/** Official assistant-ui Run activity element: one disclosure for a complete run. */
export function RunActivity({
  status,
  statusLabel,
  durationLabel,
  timing,
  entries,
  open,
  onOpenChange,
  attention,
  livePreview,
  summaryDetail,
  children,
  className,
}: RunActivityProps) {
  const liveElapsedMs = useTaskElapsed(timing, status === "running");
  const renderTimelineEntries = (prefix: string) => (
    <ol className="border-border/50 mt-1 mb-1 flex min-w-0 flex-col gap-0.5 border-b pb-2 text-[13px] wrap-anywhere">
      {entries.map((entry) => (
        <li
          key={`${prefix}:${entry.id}`}
          data-activity-kind={entry.kind}
          data-activity-subkind={entry.subkind ?? entry.kind}
          className="min-w-0"
        >
          {entry.kind === "commentary" ? (
            <div className="text-muted-foreground flex min-h-7 items-start gap-2 py-1 pe-2 ps-0 text-[13px] leading-[1.65]">
              <span
                aria-hidden="true"
                className="mt-[3px] flex size-4 shrink-0 items-center justify-center"
              >
                <CircleIcon className="text-muted-foreground/55 size-1.5 fill-current" />
              </span>
              <div className="min-w-0 flex-1 [&_.aui-md-p]:my-0 [&_.aui-md-p]:text-[13px] [&_.aui-md-p]:leading-[1.65]">
                {entry.content}
              </div>
            </div>
          ) : (
            <div className="min-w-0">{entry.content}</div>
          )}
        </li>
      ))}
    </ol>
  );

  const summary = (
    <ShimmerLabel active={status === "running"} className="text-start font-medium tabular-nums">
      {statusLabel}
      {durationLabel != null && <> {durationLabel}</>}
      {status === "running" && durationLabel == null && liveElapsedMs !== undefined && (
        <span aria-hidden="true" className="text-muted-foreground font-normal">
          {" "}
          · {formatElapsedZh(liveElapsedMs)}
        </span>
      )}
    </ShimmerLabel>
  );

  const leadingIcon =
    status === "running" ? (
      <Loader2Icon
        aria-hidden="true"
        className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
      />
    ) : status === "error" ? (
      <XCircleIcon aria-hidden="true" className="text-destructive size-3.5 shrink-0" />
    ) : status === "requires-action" ? (
      <AlertCircleIcon aria-hidden="true" className="size-3.5 shrink-0 text-amber-500" />
    ) : (
      <ChevronRightIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 opacity-75 transition-transform duration-200 group-data-[state=open]/trigger:rotate-90 motion-reduce:transition-none"
      />
    );

  return (
    <div
      data-slot="run-activity"
      data-status={status}
      className={cn("flex min-w-0 flex-col gap-2.5", className)}
    >
      {entries.length > 0 ? (
        <Collapsible open={open} onOpenChange={onOpenChange}>
          <CollapsibleTrigger
            aria-busy={status === "running"}
            className={cn(
              "group/trigger text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg py-1 ps-0 pe-2 text-[13px] transition-colors outline-none focus-visible:ring-2",
            )}
          >
            <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
              {leadingIcon}
            </span>
            {summary}
            {summaryDetail}
            {(status === "running" || status === "error" || status === "requires-action") && (
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 opacity-70 transition-transform duration-200 group-data-[state=open]/trigger:rotate-90 motion-reduce:transition-none"
              />
            )}
          </CollapsibleTrigger>
          <CollapsibleContent className="peer overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
            {renderTimelineEntries("expanded")}
          </CollapsibleContent>
          {!open && status === "running" && livePreview != null && (
            <div
              aria-live="polite"
              aria-atomic="true"
              data-slot="run-activity-live-preview"
              className="text-muted-foreground/85 max-w-full truncate py-0.5 ps-6 text-[13px] peer-[:not([hidden])]:hidden [&_.aui-md-p]:my-0 [&_.aui-md-p]:text-[13px]"
            >
              {livePreview}
            </div>
          )}
        </Collapsible>
      ) : (
        <div
          className={cn(
            "text-muted-foreground inline-flex max-w-full items-center gap-2 self-start py-1 ps-0 text-[13px]",
          )}
        >
          <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
            {leadingIcon}
          </span>
          {summary}
        </div>
      )}
      <span role="status" aria-atomic="true" className="sr-only">
        {statusLabel}
        {status !== "running" && durationLabel != null && <> {durationLabel}</>}
      </span>
      {attention}
      {children}
    </div>
  );
}
