"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import { ArrowUpRightIcon, FileTextIcon } from "lucide-react";
import { cn } from "../../../lib/utils";
import { ShimmerLabel } from "./surfaces";

export function ArtifactCard({
  title,
  meta,
  generating = false,
  words = 0,
  icon,
  actions,
  banner,
  thumbnailUrl,
  onPreview,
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
  banner?: ReactNode | undefined;
  thumbnailUrl?: string | undefined;
  onPreview?: (() => void) | undefined;
}) {
  const [failedThumbUrl, setFailedThumbUrl] = useState<string | null>(null);
  const showThumbnail = Boolean(thumbnailUrl) && thumbnailUrl !== failedThumbUrl && !generating;

  return (
    <div
      data-slot="artifact-card"
      className={cn(
        "border-border/85 bg-card hover:border-border dark:bg-card/90 group flex w-full max-w-md flex-col gap-3 rounded-[16px] border p-3.5 shadow-[0_1px_4px_rgba(15,23,42,0.03)] transition-colors dark:shadow-none",
        className,
      )}
      {...props}
    >
      {showThumbnail ? (
        <button
          type="button"
          onClick={onPreview}
          tabIndex={-1}
          aria-hidden="true"
          className="border-border/60 bg-muted/35 relative h-32 w-full overflow-hidden rounded-xl border text-left transition-opacity hover:opacity-95"
        >
          <img
            src={thumbnailUrl}
            alt=""
            loading="lazy"
            onError={() => {
              if (thumbnailUrl) setFailedThumbUrl(thumbnailUrl);
            }}
            className="h-full w-full object-cover object-top"
          />
        </button>
      ) : (
        (banner ?? null)
      )}
      <div className="flex min-w-0 items-center gap-3">
        {icon ?? (
          <span className="bg-foreground/[0.05] text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-xl">
            <FileTextIcon className="size-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[13.5px] leading-5 font-medium" title={title}>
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
