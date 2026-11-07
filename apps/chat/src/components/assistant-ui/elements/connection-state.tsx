"use client";

import type { ComponentProps } from "react";
import { CheckIcon, CloudOffIcon, Loader2Icon } from "lucide-react";
import { cn } from "@/lib/utils";
import { mono, paper } from "./surfaces";

export type ConnectionPhase = "online" | "dropped" | "reconnecting" | "resumed";

export function ConnectionState({
  phase,
  attempt,
  resumedTokens,
  onRetry,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children" | "phase" | "attempt" | "resumedTokens" | "onRetry"> & {
  phase: ConnectionPhase;
  attempt?: number | undefined;
  resumedTokens?: number | undefined;
  onRetry?: (() => void) | undefined;
}) {
  if (phase === "online") return null;

  return (
    <div
      data-slot="connection-state"
      role="status"
      className={cn(
        paper,
        "fade-in slide-in-from-top-1 animate-in flex w-full items-center gap-2.5 rounded-2xl px-3.5 py-2.5 duration-300",
        className,
      )}
      {...props}
    >
      {phase === "dropped" && (
        <>
          <CloudOffIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="min-w-0 flex-1 text-[13px]">
            连接中断，正在恢复进度。任务仍在后台运行。
          </span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="text-foreground/70 hover:bg-foreground/[0.06] hover:text-foreground/95 shrink-0 rounded-full px-2.5 py-1 text-xs font-medium transition-[background-color,color,scale] duration-150 active:scale-[0.96]"
            >
              重新连接
            </button>
          )}
        </>
      )}

      {phase === "reconnecting" && (
        <>
          <Loader2Icon className="text-muted-foreground size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
          <span className="min-w-0 flex-1 text-[13px]">
            连接中断，正在恢复进度。任务仍在后台运行。
          </span>
          {attempt !== undefined && (
            <span className={cn(mono, "text-muted-foreground shrink-0 tabular-nums")}>
              第 {attempt} 次
            </span>
          )}
        </>
      )}

      {phase === "resumed" && (
        <>
          <CheckIcon className="size-3.5 shrink-0 text-emerald-500" />
          <span className="min-w-0 flex-1 text-[13px]">已恢复实时连接</span>
          {resumedTokens !== undefined && (
            <span className={cn(mono, "text-muted-foreground shrink-0 tabular-nums")}>
              +{resumedTokens}
            </span>
          )}
        </>
      )}
    </div>
  );
}
