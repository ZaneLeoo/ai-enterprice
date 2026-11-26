"use client";

import { useId } from "react";
import type { ArtifactJob } from "../../../api";
import { cn } from "../../../lib/utils";

export type OfficeFormat = ArtifactJob["format"];

interface FormatTheme {
  creatingLabel: string;
  completedLabel: string;
  letter: string;
  surfaceClass: string;
  barClass: string;
  iconStroke: string;
  dotColor: string;
  waveColor: string;
  shimmerColor: string;
  detailKind: OfficeFormat;
}

export const OFFICE_FORMAT_THEMES: Record<OfficeFormat, FormatTheme> = {
  docx: {
    creatingLabel: "正在生成 Word 文档",
    completedLabel: "Word 文档已生成",
    letter: "W",
    surfaceClass:
      "bg-gradient-to-r from-[#f4f8ff] via-[#eef5ff] to-[#e7f0ff] dark:from-slate-900/90 dark:via-blue-950/55 dark:to-blue-950/75",
    barClass: "bg-[#185abd] dark:bg-blue-500",
    iconStroke: "#185abd",
    dotColor: "#1d68e8",
    waveColor: "#bfdbfe",
    shimmerColor: "rgba(255, 255, 255, 0.55)",
    detailKind: "docx",
  },
  xlsx: {
    creatingLabel: "正在生成 Excel 表格",
    completedLabel: "Excel 表格已生成",
    letter: "X",
    surfaceClass:
      "bg-gradient-to-r from-[#f2fbf5] via-[#ecf9f1] to-[#e4f6eb] dark:from-slate-900/90 dark:via-emerald-950/50 dark:to-emerald-950/75",
    barClass: "bg-[#16a34a] dark:bg-emerald-500",
    iconStroke: "#16a34a",
    dotColor: "#16a34a",
    waveColor: "#bbf7d0",
    shimmerColor: "rgba(255, 255, 255, 0.55)",
    detailKind: "xlsx",
  },
  pptx: {
    creatingLabel: "正在生成 PowerPoint 演示文稿",
    completedLabel: "PowerPoint 演示文稿已生成",
    letter: "P",
    surfaceClass:
      "bg-gradient-to-r from-[#fff7f3] via-[#fff1ea] to-[#ffe8dc] dark:from-slate-900/90 dark:via-orange-950/50 dark:to-orange-950/75",
    barClass: "bg-[#d9481f] dark:bg-orange-500",
    iconStroke: "#d9481f",
    dotColor: "#d9481f",
    waveColor: "#fed7aa",
    shimmerColor: "rgba(255, 255, 255, 0.52)",
    detailKind: "pptx",
  },
};

/**
 * Compute smooth monotonic progress (0..100) from real backend stage + elapsed time.
 * Keeps both the halftone particle frontier and horizontal progress bar strictly in sync.
 */
export function computeOfficeProgress(
  status: ArtifactJob["status"] | undefined,
  elapsedMs = 0,
): number {
  const sec = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs / 1000) : 0;
  switch (status) {
    case "queued":
      return Math.round(8 + 10 * (1 - Math.exp(-sec / 6)));
    case "generating":
      return Math.round(20 + 36 * (1 - Math.exp(-sec / 16)));
    case "executing":
      return Math.round(58 + 26 * (1 - Math.exp(-sec / 14)));
    case "validating":
      return Math.round(86 + 10 * (1 - Math.exp(-sec / 6)));
    case "succeeded":
      return 100;
    default:
      return 0;
  }
}

function FormatDocumentIcon({ theme }: { theme: FormatTheme }) {
  if (theme.detailKind === "docx") {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 60 60"
        aria-hidden="true"
        className="size-12 shrink-0"
      >
        <path
          d="M21 6h18l11 11v33a4.5 4.5 0 0 1-4.5 4.5h-24.5a4.5 4.5 0 0 1-4.5-4.5V10.5A4.5 4.5 0 0 1 21 6Z"
          className="fill-white/95 dark:fill-slate-900/85"
          stroke={theme.iconStroke}
          strokeWidth="2.1"
          strokeLinejoin="round"
        />
        <path d="M39 6v11h11Z" fill={theme.iconStroke} />
        <g stroke={theme.iconStroke} strokeWidth="2.2" strokeLinecap="round" opacity="0.32">
          <path d="M33 26h10M33 34h10M24 42h19M24 48h13" />
        </g>
        <rect x="7" y="19" width="22" height="22" rx="4.5" fill={theme.iconStroke} />
        <text
          x="18"
          y="35.2"
          fontFamily="Inter, Arial, sans-serif"
          fontSize="14.5"
          fontWeight="700"
          fill="white"
          textAnchor="middle"
        >
          W
        </text>
      </svg>
    );
  }

  if (theme.detailKind === "pptx") {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 60 60"
        aria-hidden="true"
        className="size-12 shrink-0"
      >
        <path
          d="M21 6h18l11 11v33a4.5 4.5 0 0 1-4.5 4.5h-24.5a4.5 4.5 0 0 1-4.5-4.5V10.5A4.5 4.5 0 0 1 21 6Z"
          className="fill-white/95 dark:fill-slate-900/85"
          stroke={theme.iconStroke}
          strokeWidth="2.1"
          strokeLinejoin="round"
        />
        <path d="M39 6v11h11Z" fill={theme.iconStroke} />
        <circle cx="38.5" cy="29.5" r="6.5" fill={theme.iconStroke} fillOpacity="0.42" />
        <path d="M38.5 29.5V23A6.5 6.5 0 0 1 45 29.5Z" fill={theme.iconStroke} fillOpacity="0.88" />
        <g stroke={theme.iconStroke} strokeWidth="2.1" strokeLinecap="round" opacity="0.36">
          <path d="M24 42h19M24 48h13" />
        </g>
        <rect x="7" y="19" width="22" height="22" rx="4.5" fill={theme.iconStroke} />
        <text
          x="18"
          y="35.2"
          fontFamily="Inter, Arial, sans-serif"
          fontSize="14.5"
          fontWeight="700"
          fill="white"
          textAnchor="middle"
        >
          P
        </text>
      </svg>
    );
  }

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 60 60"
      aria-hidden="true"
      className="size-12 shrink-0"
    >
      <path
        d="M17 7h19l11 11v31a4.5 4.5 0 0 1-4.5 4.5H17a4.5 4.5 0 0 1-4.5-4.5V11.5A4.5 4.5 0 0 1 17 7Z"
        className="fill-white/95 dark:fill-slate-900/85"
        stroke={theme.iconStroke}
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <path d="M36 7v11h11Z" fill={theme.iconStroke} />
      <text
        x="25.5"
        y="30.5"
        fontFamily="Inter, Arial, sans-serif"
        fontSize="16.5"
        fontWeight="700"
        fill={theme.iconStroke}
        textAnchor="middle"
      >
        X
      </text>
      <g stroke={theme.iconStroke} strokeWidth="2" strokeLinecap="round" opacity="0.65">
        <path d="M19 39h21M19 45.5h21M26 39v6.5M34 39v6.5" />
      </g>
    </svg>
  );
}

const PROGRESS_RIBBON_MASK =
  "linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.22) 26%, rgba(0,0,0,0.78) 72%, rgba(0,0,0,0.98) 90%, rgba(0,0,0,0.45) 97%, transparent 100%)";

const COMPLETED_GRAIN_MASK =
  "linear-gradient(90deg, transparent 0%, transparent 55%, rgba(0,0,0,0.24) 88%, rgba(0,0,0,0.08) 100%)";

/**
 * Full-width sleek visual banner for Word / Excel / PowerPoint jobs (`h-[68px]`).
 * - `creating`: GPU-composited seamless halftone particle stream synced smoothly to `progress` (0..100).
 * - `completed`: calm silk wave + soft faded halftone grain.
 * - `failed`: quiet static tinted surface with document icon.
 */
export function OfficeDocumentBanner({
  format,
  state,
  progress = 45,
  className,
}: {
  format: OfficeFormat;
  state: "creating" | "completed" | "failed";
  progress?: number | undefined;
  className?: string | undefined;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const theme = OFFICE_FORMAT_THEMES[format];
  const clamped = Math.min(100, Math.max(8, progress));
  const patternId = `office-halftone-${uid}`;
  const donePatternId = `office-done-dots-${uid}`;
  const label = state === "creating" ? theme.creatingLabel : theme.completedLabel;

  return (
    <div
      role="img"
      aria-label={label}
      data-slot="office-creating-visual"
      data-format={format}
      data-state={state}
      data-progress={state === "creating" ? clamped : state === "completed" ? 100 : 0}
      className={cn(
        "relative flex h-[68px] w-full items-center overflow-hidden rounded-xl",
        theme.surfaceClass,
        className,
      )}
    >
      {state === "completed" && (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 600 68"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <path
            d="M0 54 C150 44, 310 16, 600 10 L600 68 L0 68 Z"
            fill={theme.waveColor}
            fillOpacity="0.28"
          />
          <path
            d="M80 68 C260 50, 420 30, 600 28 L600 68 Z"
            fill={theme.waveColor}
            fillOpacity="0.2"
          />
        </svg>
      )}

      {state === "completed" && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            WebkitMaskImage: COMPLETED_GRAIN_MASK,
            maskImage: COMPLETED_GRAIN_MASK,
          }}
        >
          <svg xmlns="http://www.w3.org/2000/svg" className="h-full w-full">
            <defs>
              <pattern id={donePatternId} width="16" height="16" patternUnits="userSpaceOnUse">
                <circle cx="4" cy="4" r="1.2" fill={theme.dotColor} fillOpacity="0.65" />
                <circle cx="12" cy="12" r="1.0" fill={theme.dotColor} fillOpacity="0.5" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill={`url(#${donePatternId})`} />
          </svg>
        </div>
      )}

      <div className="relative z-10 flex h-full w-[76px] shrink-0 items-center justify-center pl-2">
        <FormatDocumentIcon theme={theme} />
      </div>

      {state === "creating" && (
        <div className="relative h-full min-w-0 flex-1 overflow-hidden pr-3">
          <div
            className="relative h-full overflow-hidden transition-[width] duration-1000 ease-linear motion-reduce:transition-none"
            style={{
              width: `${clamped}%`,
              WebkitMaskImage: PROGRESS_RIBBON_MASK,
              maskImage: PROGRESS_RIBBON_MASK,
            }}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
              className="eap-office-particles-layer absolute top-0 left-0 h-full w-[calc(100%+24px)]"
            >
              <defs>
                <pattern id={patternId} width="24" height="24" patternUnits="userSpaceOnUse">
                  <circle cx="4" cy="5" r="1.55" fill={theme.dotColor} fillOpacity="0.88" />
                  <circle cx="13" cy="3" r="1.1" fill={theme.dotColor} fillOpacity="0.58" />
                  <circle cx="20" cy="9" r="1.4" fill={theme.dotColor} fillOpacity="0.78" />
                  <circle cx="8" cy="14" r="1.2" fill={theme.dotColor} fillOpacity="0.66" />
                  <circle cx="16" cy="17" r="1.65" fill={theme.dotColor} fillOpacity="0.92" />
                  <circle cx="3" cy="21" r="1.05" fill={theme.dotColor} fillOpacity="0.52" />
                  <circle cx="22" cy="22" r="1.25" fill={theme.dotColor} fillOpacity="0.72" />
                </pattern>
              </defs>
              <rect width="100%" height="100%" fill={`url(#${patternId})`} />
            </svg>
            <div
              aria-hidden="true"
              className="eap-office-particles-shimmer pointer-events-none absolute inset-y-0 w-24"
              style={{
                background: `linear-gradient(90deg, transparent, ${theme.shimmerColor}, transparent)`,
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** Alias kept for callers referencing the creating-only state. */
export function OfficeCreatingVisual({
  format,
  progress,
  className,
}: {
  format: OfficeFormat;
  progress?: number | undefined;
  className?: string | undefined;
}) {
  return (
    <OfficeDocumentBanner
      format={format}
      state="creating"
      progress={progress ?? 45}
      className={className}
    />
  );
}
