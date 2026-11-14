"use client";

import { useState } from "react";
import type { ToolCallMessagePart, ToolCallMessagePartStatus } from "@assistant-ui/react";
import { useIsomorphicLayoutEffect } from "./useIsomorphicLayoutEffect";

export type TaskViewState = "working" | "waiting" | "done" | "failed" | "cancelled";

export type TaskTiming = NonNullable<ToolCallMessagePart["timing"]>;

export function taskStateOf(status: ToolCallMessagePartStatus, isError?: boolean): TaskViewState {
  if (status.type === "running") return "working";
  if (status.type === "requires-action") return "waiting";
  if (status.type === "incomplete") {
    return status.reason === "cancelled" ? "cancelled" : "failed";
  }
  if (isError) return "failed";
  return "done";
}

/** One duration format for every surface: sub-second, seconds, then minutes. */
export function formatElapsedZh(ms: number) {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (safe < 1000) return `${Math.max(1, Math.round(safe))} 毫秒`;
  const seconds = safe / 1000;
  if (seconds < 10) return `${(Math.floor(seconds * 10) / 10).toFixed(1)} 秒`;
  const rounded = Math.round(seconds);
  if (rounded < 60) return `${rounded} 秒`;
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return rem ? `${mins} 分 ${rem} 秒` : `${mins} 分钟`;
}

export function useTaskElapsed(
  timing: { startedAt: number; completedAt?: number } | undefined,
  running: boolean,
) {
  const ticking = timing !== undefined && timing.completedAt === undefined && running;
  const [now, setNow] = useState<number | undefined>(undefined);

  useIsomorphicLayoutEffect(() => {
    if (!ticking) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ticking]);

  if (timing === undefined) return undefined;
  if (timing.completedAt !== undefined) {
    return Math.max(0, timing.completedAt - timing.startedAt);
  }
  if (!ticking || now === undefined) return undefined;
  return Math.max(0, now - timing.startedAt);
}
