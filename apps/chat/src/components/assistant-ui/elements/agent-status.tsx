"use client";

import type { ComponentProps, ReactNode } from "react";
import { CheckIcon, PauseIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { mono, paper } from "./surfaces";

export type AgentState = "idle" | "working" | "waiting" | "done" | "failed";

const agentStateLabel: Record<AgentState, string> = {
  idle: "空闲",
  working: "执行中",
  waiting: "等待你的处理",
  done: "已完成",
  failed: "执行失败",
};

export function AgentStatus({
  state,
  label,
  elapsed,
  trailing,
  className,
  ...props
}: Omit<ComponentProps<"span">, "children" | "state" | "label" | "elapsed"> & {
  state: AgentState;
  label: string;
  elapsed?: string | undefined;
  trailing?: ReactNode | undefined;
}) {
  return (
    <span
      data-slot="agent-status"
      className={cn(paper, "inline-flex items-center gap-2 rounded-full py-1 ps-3 pe-2", className)}
      {...props}
    >
      {state === "idle" ? (
        <span aria-hidden className="bg-muted-foreground/40 size-1.5 shrink-0 rounded-full" />
      ) : state === "done" ? (
        <CheckIcon aria-hidden className="size-3 shrink-0 text-emerald-500" />
      ) : state === "failed" ? (
        <XIcon aria-hidden className="text-destructive size-3 shrink-0" />
      ) : (
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full motion-reduce:animate-none",
            state === "working"
              ? "animate-pulse bg-blue-500 dark:bg-blue-400"
              : "border-foreground/35 border",
          )}
        />
      )}
      <span className="sr-only">{agentStateLabel[state]}</span>
      <span
        key={label}
        className="fade-in blur-in-[2px] animate-in max-w-48 truncate text-xs duration-300 motion-reduce:animate-none"
      >
        {label}
      </span>
      {elapsed !== undefined && state !== "done" && state !== "failed" && (
        <span className={cn(mono, "text-muted-foreground tabular-nums")}>{elapsed}</span>
      )}
      {trailing !== undefined && (
        <span
          aria-hidden
          data-slot="agent-status-trailing"
          className="text-muted-foreground flex size-5 items-center justify-center rounded-full"
        >
          {trailing ??
            (state === "done" || state === "failed" ? (
              <RotateCcwIcon className="size-3" />
            ) : (
              <PauseIcon className="size-3" />
            ))}
        </span>
      )}
    </span>
  );
}
