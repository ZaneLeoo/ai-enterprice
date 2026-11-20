"use client";

import type { ComponentProps, ReactNode } from "react";
import { Loader2Icon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Shared floating dock surface inside the composer slot.
 * Reused by structured questions (`ask_user_question`) and desktop local workspace approvals.
 */
export function InteractionDock({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      {...props}
      className={cn(
        "bg-popover text-popover-foreground border-foreground/12 flex max-h-[min(68dvh,38rem)] w-full flex-col overflow-hidden rounded-2xl border shadow-sm outline-none",
        className,
      )}
    />
  );
}

export function InteractionDockHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      {...props}
      className={cn("flex shrink-0 items-start justify-between gap-3 px-4 pt-3.5 pb-2", className)}
    />
  );
}

export function InteractionDockBody({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      {...props}
      className={cn(
        "aui-quiet-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-3 pb-2.5",
        className,
      )}
    />
  );
}

export function InteractionDockFooter({
  error,
  hint,
  actions,
  className,
}: {
  error?: string | undefined;
  hint?: ReactNode | undefined;
  actions: ReactNode;
  className?: string | undefined;
}) {
  return (
    <div
      className={cn(
        "border-border/60 bg-muted/25 flex shrink-0 flex-col gap-2 border-t px-4 py-2.5",
        className,
      )}
    >
      {error && (
        <p role="alert" className="text-destructive text-xs break-words">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-muted-foreground flex min-w-0 items-center gap-2 text-xs">{hint}</div>
        <div className="ms-auto flex shrink-0 items-center gap-2">{actions}</div>
      </div>
    </div>
  );
}

export function InteractionDockNotice({
  label,
  actions,
  className,
}: {
  label: string;
  actions?: ReactNode | undefined;
  className?: string | undefined;
}) {
  return (
    <div
      className={cn(
        "bg-popover text-popover-foreground border-foreground/12 flex items-center gap-3 rounded-2xl border px-4 py-3 shadow-sm",
        className,
      )}
    >
      <Loader2Icon
        aria-hidden="true"
        className="text-primary size-4 shrink-0 animate-spin motion-reduce:animate-none"
      />
      <span role="status" className="text-sm font-medium">
        {label}
      </span>
      {actions && <div className="ms-auto flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}
