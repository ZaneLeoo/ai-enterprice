"use client";

import type { ComponentProps, ReactNode } from "react";
import { ArrowUpRightIcon, FileTextIcon } from "lucide-react";
import { cn } from "../../../lib/utils";
import { paper, ShimmerLabel } from "./surfaces";

export function ArtifactCard({
  title,
  meta,
  generating = false,
  words = 0,
  icon,
  actions,
  children,
  className,
  ...props
}: Omit<ComponentProps<"div">, "title" | "meta" | "generating" | "words"> & {
  title: string;
  meta: string;
  generating?: boolean;
  words?: number;
  icon?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      data-slot="artifact-card"
      className={cn(
        paper,
        "group flex w-full max-w-md flex-col gap-3 rounded-[20px] p-3.5",
        className,
      )}

      {...props}
    >
      <div className="flex min-w-0 items-center gap-3">
        {icon ?? (
          <span className="bg-foreground/[0.05] text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-xl">
            <FileTextIcon className="size-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-sm leading-5 font-medium" title={title}>
            {title}
          </p>
          {generating ? (
            <p className="text-muted-foreground flex items-center gap-1 text-xs leading-5">
              <ShimmerLabel className="relative inline-block leading-none">{meta}</ShimmerLabel>
              {words > 0 && <span className="tabular-nums">· {words} 字</span>}
            </p>
          ) : (
            <p
              className={cn(
                "fade-in blur-in-[2px] animate-in text-muted-foreground text-xs leading-5 duration-300 motion-reduce:animate-none",
              )}
            >
              {meta}
            </p>
          )}
        </div>
        {actions ?? (props.onClick && <ArrowUpRightIcon className="text-foreground/35 size-3.5" />)}
      </div>
      {children}
    </div>
  );
}
