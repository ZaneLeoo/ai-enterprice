"use client";

import type { ReactNode } from "react";
import {
  AlertCircleIcon,
  BrainIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  Loader2Icon,
  MessageSquareTextIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";
import { cn } from "../../../lib/utils";
import {
  CollapsibleRoot as Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./collapsible-root";
import { formatElapsedZh, useTaskElapsed } from "../utils/task";
import { field, mono, ShimmerLabel } from "./surfaces";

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
  children,
  className,
}: RunActivityProps) {
  const liveElapsedMs = useTaskElapsed(timing, status === "running");
  const latestActivity =
    status === "running"
      ? [...entries].reverse().find((entry: RunActivityEntry) => entry.label.trim())?.label
      : undefined;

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

  const statusIcon =
    status === "running" ? (
      <Loader2Icon
        aria-hidden="true"
        className="size-3.5 shrink-0 animate-spin text-blue-500 motion-reduce:animate-none dark:text-blue-400"
      />
    ) : status === "complete" ? (
      <CheckCircle2Icon aria-hidden="true" className="size-3.5 shrink-0 text-emerald-500" />
    ) : status === "error" ? (
      <XCircleIcon aria-hidden="true" className="text-destructive size-3.5 shrink-0" />
    ) : status === "requires-action" ? (
      <AlertCircleIcon aria-hidden="true" className="size-3.5 shrink-0 text-amber-500" />
    ) : null;

  return (
    <div
      data-slot="run-activity"
      data-status={status}
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      {entries.length > 0 ? (
        <Collapsible open={open} onOpenChange={onOpenChange}>
          <CollapsibleTrigger
            aria-busy={status === "running"}
            className={cn(
              field,
              "group/trigger text-muted-foreground hover:text-foreground hover:bg-foreground/[0.07] focus-visible:ring-ring/50 inline-flex max-w-full items-center gap-2 rounded-full px-3 py-1.5 text-[13px] transition-colors outline-none focus-visible:ring-[3px]",
            )}
          >
            {statusIcon}
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 transition-transform duration-200 group-data-[state=open]/trigger:rotate-90 motion-reduce:transition-none"
            />
            {summary}
          </CollapsibleTrigger>
          <CollapsibleContent className="peer overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
            <ol className="border-border/80 ms-3 mt-1.5 flex min-w-0 flex-col gap-2.5 border-s ps-4 pt-1.5 pb-1 text-sm wrap-anywhere">
              {entries.map((entry) => (
                <li
                  key={entry.id}
                  data-activity-kind={entry.kind}
                  data-activity-subkind={entry.subkind ?? entry.kind}
                  className="relative min-w-0"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "bg-background ring-border absolute -start-[21px] top-2 flex size-2.5 items-center justify-center rounded-full ring-2",
                      entry.kind === "tool" && entry.isError
                        ? "bg-destructive"
                        : entry.kind === "tool"
                          ? "bg-foreground/70"
                          : entry.subkind === "reasoning"
                            ? "bg-muted-foreground/45"
                            : "bg-blue-500/70",
                    )}
                  />
                  {entry.subkind === "reasoning" ? (
                    <div className="bg-foreground/[0.025] border-border/50 rounded-xl border px-3 py-2">
                      <div
                        aria-hidden="true"
                        className="text-muted-foreground mb-1 flex items-center gap-1.5 text-xs"
                      >
                        <BrainIcon className="size-3 shrink-0" />
                        <span className={mono}>{entry.label}</span>
                      </div>
                      <div className="text-muted-foreground text-[13px] leading-relaxed">
                        {entry.content}
                      </div>
                    </div>
                  ) : entry.subkind === "commentary" ? (
                    <div className="py-0.5">
                      <div
                        aria-hidden="true"
                        className="text-muted-foreground mb-0.5 flex items-center gap-1.5 text-xs"
                      >
                        <MessageSquareTextIcon className="size-3 shrink-0" />
                        <span className={mono}>{entry.label}</span>
                      </div>
                      <div className="text-foreground/90 text-[13.5px] leading-relaxed">
                        {entry.content}
                      </div>
                    </div>
                  ) : (
                    <div className="min-w-0">
                      <span aria-hidden="true" className="sr-only">
                        <WrenchIcon className="size-3" />
                      </span>
                      {entry.content}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </CollapsibleContent>
          {!open && latestActivity && (
            <p
              aria-hidden="true"
              className="text-muted-foreground ps-3 text-xs wrap-anywhere peer-[:not([hidden])]:hidden"
            >
              {latestActivity}
            </p>
          )}
        </Collapsible>
      ) : (
        <div className="text-muted-foreground flex items-center gap-2 py-1 text-sm">
          {statusIcon}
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
