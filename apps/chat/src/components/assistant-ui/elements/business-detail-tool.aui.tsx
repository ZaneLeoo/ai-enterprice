"use client";

import {
  makeAssistantToolUI,
  useAui,
  useAuiState,
  type ToolCallMessagePartComponent,
} from "@assistant-ui/react";
import { z } from "zod";
import { BusinessDetailCard, type BusinessDetailPayload } from "./business-detail-card";
import { ToolFallback } from "./tool-fallback.aui";

export const BUSINESS_DETAIL_COMPONENT_ID = "eap:business-detail-card";

const MAX_ABS_VALUE = 1e15;

const detailFieldSchema = z.object({
  label: z.string().trim().min(1).max(60),
  value: z.string().trim().min(1).max(300),
  emphasis: z.boolean().optional(),
});

const detailStepSchema = z.object({
  label: z.string().trim().min(1).max(40),
  status: z.enum(["completed", "active", "pending", "blocked"]),
  detail: z.string().max(80).nullable().optional(),
});

const detailColumnSchema = z.object({
  key: z.string().regex(/^[A-Za-z0-9_.-]{1,48}$/),
  label: z.string().trim().min(1).max(60),
  align: z.enum(["start", "end"]).optional(),
});

const detailRowRecordSchema = z.record(z.string(), z.union([z.string(), z.number()]));

const detailTableSchema = z.object({
  title: z.string().trim().min(1).max(80),
  columns: z.array(detailColumnSchema).min(1).max(12),
  rows: z.array(detailRowRecordSchema).max(80).optional(),
  totals: z.array(detailFieldSchema).max(6).optional(),
});

const detailRelatedDocSchema = z.object({
  relation: z.string().trim().min(1).max(30),
  doc_type: z.string().trim().min(1).max(40),
  reference_id: z.string().trim().min(1).max(120),
  status: z.string().max(40).nullable().optional(),
  summary: z.string().max(140).nullable().optional(),
  prompt: z.string().max(240).nullable().optional(),
});

const detailQuickActionSchema = z.object({
  label: z.string().trim().min(1).max(30),
  prompt: z.string().trim().min(1).max(240),
  tone: z.enum(["primary", "default"]).optional(),
});

function validateRowsForColumns(
  columns: { key: string }[],
  rows: Record<string, string | number>[] | undefined,
  ctx: z.RefinementCtx,
  path: (string | number)[],
) {
  const keys = columns.map((c) => c.key);
  if (new Set(keys).size !== keys.length) {
    ctx.addIssue({ code: "custom", message: "Duplicate column keys", path });
    return;
  }
  const allowed = new Set(keys);
  for (const row of rows ?? []) {
    for (const [k, cell] of Object.entries(row)) {
      if (!allowed.has(k)) {
        ctx.addIssue({ code: "custom", message: `Unknown column key: ${k}`, path });
        return;
      }
      if (typeof cell === "number") {
        if (!Number.isFinite(cell) || Math.abs(cell) > MAX_ABS_VALUE) {
          ctx.addIssue({ code: "custom", message: "Invalid numeric cell value", path });
          return;
        }
      } else if (cell.length > 300) {
        ctx.addIssue({ code: "custom", message: "Cell text exceeds 300 chars", path });
        return;
      }
    }
  }
}

export const businessDetailPayloadSchema = z
  .object({
    document_type: z.string().trim().min(1).max(60),
    title: z.string().trim().min(1).max(120),
    reference_id: z.string().trim().min(1).max(120),
    status_label: z.string().max(40).nullable().optional(),
    status_tone: z.enum(["neutral", "info", "success", "warning", "danger"]).optional(),
    subtitle: z.string().max(200).nullable().optional(),
    progress_steps: z.array(detailStepSchema).max(8).optional(),
    header_fields: z.array(detailFieldSchema).min(1).max(20),
    items_title: z.string().max(80).nullable().optional(),
    columns: z.array(detailColumnSchema).max(12).optional(),
    rows: z.array(detailRowRecordSchema).max(80).optional(),
    tables: z.array(detailTableSchema).max(5).optional(),
    footer_totals: z.array(detailFieldSchema).max(6).optional(),
    related_docs: z.array(detailRelatedDocSchema).max(12).optional(),
    quick_actions: z.array(detailQuickActionSchema).max(3).optional(),
    notes: z.array(z.string().trim().min(1).max(300)).max(6).optional(),
  })
  .superRefine((data, ctx) => {
    validateRowsForColumns(data.columns ?? [], data.rows, ctx, ["rows"]);
    for (let idx = 0; idx < (data.tables ?? []).length; idx += 1) {
      const tbl = data.tables![idx]!;
      validateRowsForColumns(tbl.columns, tbl.rows, ctx, ["tables", idx, "rows"]);
    }
  });

export type BusinessDetailResultData = {
  ui_component: typeof BUSINESS_DETAIL_COMPONENT_ID;
  data: BusinessDetailPayload;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasBusinessDetailComponent(artifact: unknown): boolean {
  if (!isPlainObject(artifact)) return false;
  const refs = artifact.uiComponents;
  return (
    Array.isArray(refs) &&
    refs.some(
      (ref) =>
        isPlainObject(ref) &&
        ref.id === BUSINESS_DETAIL_COMPONENT_ID &&
        typeof ref.version === "number" &&
        Number.isInteger(ref.version) &&
        ref.version >= 1,
    )
  );
}

export function parseBusinessDetailResult(value: unknown): BusinessDetailResultData | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.error === "string") return null;
  if (value.ui_component !== BUSINESS_DETAIL_COMPONENT_ID) return null;
  const parsed = businessDetailPayloadSchema.safeParse(value.data);
  if (!parsed.success) return null;
  return {
    ui_component: BUSINESS_DETAIL_COMPONENT_ID,
    data: parsed.data,
  };
}

export function isRenderableBusinessDetailToolCall(part: {
  type: string;
  toolName?: string | undefined;
  status?: { type: string } | undefined;
  isError?: boolean | undefined;
  artifact?: unknown;
  result?: unknown;
}): boolean {
  return (
    part.type === "tool-call" &&
    part.toolName === "present_business_detail" &&
    part.status?.type === "complete" &&
    !part.isError &&
    hasBusinessDetailComponent(part.artifact) &&
    parseBusinessDetailResult(part.result) !== null
  );
}

const BusinessDetailToolRenderer: ToolCallMessagePartComponent<Record<string, unknown>, unknown> = (
  part,
) => {
  const aui = useAui();
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const statusReady = part.status?.type === "complete" && !part.isError;
  const parsed = statusReady ? parseBusinessDetailResult(part.result) : null;
  if (!parsed || !hasBusinessDetailComponent(part.artifact)) {
    return <ToolFallback {...part} />;
  }
  const handlePrompt = (prompt: string) => {
    if (isRunning || !prompt.trim()) return;
    if (aui.thread?.source != null) {
      aui.thread().append(prompt.trim());
    }
  };
  return <BusinessDetailCard payload={parsed.data} disabled={isRunning} onPrompt={handlePrompt} />;
};

export const BusinessDetailToolUI = makeAssistantToolUI<Record<string, unknown>, unknown>({
  toolName: "present_business_detail",
  render: BusinessDetailToolRenderer,
});
