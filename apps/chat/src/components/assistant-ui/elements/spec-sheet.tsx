"use client";

import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { mono, paper } from "./surfaces";
import { take } from "../utils/range";

export interface SpecRow {
  label: string;
  value: string;
  emphasis?: boolean;
}

export function SpecSheet({
  title,
  subtitle,
  badge,
  progressPercent,
  rows,
  visibleCount,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children" | "title" | "subtitle" | "rows" | "visibleCount"> & {
  title: string;
  subtitle?: string | undefined;
  badge?: ReactNode | undefined;
  progressPercent?: number | undefined;
  rows: readonly SpecRow[];
  visibleCount: number;
}) {
  return (
    <div
      data-slot="spec-sheet"
      className={cn(paper, "flex w-full max-w-md flex-col gap-3 rounded-2xl p-4", className)}
      {...props}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-[13.5px] font-medium">{title}</span>
          {subtitle && <span className="text-muted-foreground truncate text-xs">{subtitle}</span>}
        </div>
        {badge}
      </div>

      {typeof progressPercent === "number" && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">完成进度</span>
            <span className={cn(mono, "text-foreground font-medium tabular-nums")}>
              {progressPercent}%
            </span>
          </div>
          <div className="bg-foreground/[0.06] h-1.5 w-full overflow-hidden rounded-full">
            <div
              className="bg-foreground/80 h-full rounded-full transition-[width] duration-300 ease-out"
              style={{ width: `${Math.min(100, Math.max(0, progressPercent))}%` }}
            />
          </div>
        </div>
      )}

      <div className="flex flex-col">
        {take(rows, visibleCount).map((row) => (
          <div
            key={row.label}
            className="border-foreground/[0.06] fade-in animate-in fill-mode-both flex items-baseline gap-3 border-t py-1.5 duration-300 first:border-t-0 first:pt-0"
          >
            <span className={cn(mono, "text-muted-foreground w-24 shrink-0")}>{row.label}</span>
            <span
              className={cn(
                "min-w-0 flex-1 text-end text-[13px] tabular-nums",
                row.emphasis ? "text-foreground/95 font-medium" : "text-foreground/70",
              )}
            >
              {row.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
