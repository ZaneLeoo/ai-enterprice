"use client";

import {
  makeAssistantToolUI,
  useAui,
  useAuiState,
  type ToolCallMessagePartComponent,
} from "@assistant-ui/react";
import { z } from "zod";
import { BusinessDataCard, type BusinessDataPayload } from "./business-data-card";
import { ToolFallback } from "./tool-fallback.aui";

export const BUSINESS_DATA_COMPONENT_ID = "eap:business-data-card";

const MAX_ABS_VALUE = 1e15;

const dataMetricSchema = z.object({
  label: z.string().trim().min(1).max(40),
  value: z.string().trim().min(1).max(80),
  emphasis: z.boolean().optional(),
});

const dataColumnSchema = z.object({
  key: z.string().regex(/^[A-Za-z0-9_.-]{1,48}$/),
  label: z.string().trim().min(1).max(60),
  align: z.enum(["start", "end"]).optional(),
  priority: z.enum(["primary", "secondary"]).optional(),
  combine_under: z.string().trim().nullable().optional(),
});

const dataRowSelectionSchema = z.object({
  id_column: z.string().regex(/^[A-Za-z0-9_.-]{1,48}$/),
  action_label: z.string().trim().min(1).max(30),
  prompt_template: z.string().max(300).nullable().optional(),
  max_select: z.number().int().min(1).max(20).optional(),
});

export const businessDataPayloadSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    subtitle: z.string().max(200).nullable().optional(),
    entity_badge: z.string().max(40).nullable().optional(),
    summary_metrics: z.array(dataMetricSchema).max(6).optional(),
    columns: z.array(dataColumnSchema).min(1).max(16),
    rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))).max(100),
    drilldown_column: z.string().trim().nullable().optional(),
    drilldown_prompt: z.string().max(240).nullable().optional(),
    row_selection: dataRowSelectionSchema.nullable().optional(),
    scope_note: z.string().max(500).nullable().optional(),
    empty_message: z.string().max(200).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const keys = data.columns.map((col) => col.key);
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({ code: "custom", message: "Duplicate column keys", path: ["columns"] });
      return;
    }
    const colsByKey = new Map(data.columns.map((col) => [col.key, col]));
    const hasPrimaryStandalone = data.columns.some(
      (col) => (col.priority ?? "primary") === "primary" && !col.combine_under,
    );
    if (!hasPrimaryStandalone) {
      ctx.addIssue({
        code: "custom",
        message: "At least one standalone primary column is required",
        path: ["columns"],
      });
    }
    for (const col of data.columns) {
      if (!col.combine_under) continue;
      if (col.combine_under === col.key) {
        ctx.addIssue({
          code: "custom",
          message: "combine_under cannot target self",
          path: ["columns"],
        });
        continue;
      }
      const target = colsByKey.get(col.combine_under);
      if (!target || (target.priority ?? "primary") !== "primary" || target.combine_under) {
        ctx.addIssue({
          code: "custom",
          message: "combine_under must target a standalone primary column",
          path: ["columns"],
        });
      }
    }
    const allowedKeys = new Set(keys);
    for (const row of data.rows) {
      for (const [key, cell] of Object.entries(row)) {
        if (!allowedKeys.has(key)) {
          ctx.addIssue({ code: "custom", message: `Unknown column key: ${key}`, path: ["rows"] });
          return;
        }
        if (typeof cell === "number") {
          if (!Number.isFinite(cell) || Math.abs(cell) > MAX_ABS_VALUE) {
            ctx.addIssue({ code: "custom", message: "Invalid numeric cell value", path: ["rows"] });
            return;
          }
        } else if (cell.length > 300) {
          ctx.addIssue({ code: "custom", message: "Cell text exceeds 300 chars", path: ["rows"] });
          return;
        }
      }
    }
  });

export type BusinessDataResultData = {
  ui_component: typeof BUSINESS_DATA_COMPONENT_ID;
  data: BusinessDataPayload;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasBusinessDataComponent(artifact: unknown): boolean {
  if (!isPlainObject(artifact)) return false;
  const refs = artifact.uiComponents;
  return (
    Array.isArray(refs) &&
    refs.some(
      (ref) =>
        isPlainObject(ref) &&
        ref.id === BUSINESS_DATA_COMPONENT_ID &&
        typeof ref.version === "number" &&
        Number.isInteger(ref.version) &&
        ref.version >= 1,
    )
  );
}

export function parseBusinessDataResult(value: unknown): BusinessDataResultData | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.error === "string") return null;
  if (value.ui_component !== BUSINESS_DATA_COMPONENT_ID) return null;
  const parsed = businessDataPayloadSchema.safeParse(value.data);
  if (!parsed.success) return null;
  return {
    ui_component: BUSINESS_DATA_COMPONENT_ID,
    data: parsed.data,
  };
}

export function isRenderableBusinessDataToolCall(part: {
  type: string;
  toolName?: string | undefined;
  status?: { type: string } | undefined;
  isError?: boolean | undefined;
  artifact?: unknown;
  result?: unknown;
}): boolean {
  return (
    part.type === "tool-call" &&
    part.toolName === "present_business_data" &&
    part.status?.type === "complete" &&
    !part.isError &&
    hasBusinessDataComponent(part.artifact) &&
    parseBusinessDataResult(part.result) !== null
  );
}

const BusinessDataToolRenderer: ToolCallMessagePartComponent<Record<string, unknown>, unknown> = (
  part,
) => {
  const aui = useAui();
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const statusReady = part.status?.type === "complete" && !part.isError;
  const parsed = statusReady ? parseBusinessDataResult(part.result) : null;
  if (!parsed || !hasBusinessDataComponent(part.artifact)) {
    return <ToolFallback {...part} />;
  }
  const handlePrompt = (prompt: string) => {
    if (isRunning || !prompt.trim()) return;
    if (aui.thread?.source != null) {
      aui.thread().append(prompt.trim());
    }
  };
  return <BusinessDataCard payload={parsed.data} disabled={isRunning} onPrompt={handlePrompt} />;
};

export const BusinessDataToolUI = makeAssistantToolUI<Record<string, unknown>, unknown>({
  toolName: "present_business_data",
  render: BusinessDataToolRenderer,
});
