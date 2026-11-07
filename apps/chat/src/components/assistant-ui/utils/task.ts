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

export function formatElapsed(ms: number) {
  if (ms < 1000) return "<1s";
  const seconds = ms / 1000;
  if (seconds < 10) return `${(Math.floor(seconds * 10) / 10).toFixed(1)}s`;
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
}

export function formatElapsedZh(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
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
