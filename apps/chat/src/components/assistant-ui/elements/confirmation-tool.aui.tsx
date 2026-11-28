"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import {
  makeAssistantToolUI,
  type ThreadMessageLike,
  type ToolCallMessagePartComponent,
} from "@assistant-ui/react";
import { z } from "zod";
import type { ConfirmationDecisionResponse, ConfirmationRequest } from "../../../api";
import {
  BusinessActionCard,
  type BusinessActionExecution,
  type BusinessActionItemExecution,
} from "./business-action-card";
import { ToolFallback } from "./tool-fallback.aui";

const fieldSchema = z.object({
  label: z.string().min(1).max(60),
  value: z.string().min(1).max(300),
  emphasis: z.boolean().optional(),
});

const columnSchema = z.object({
  key: z.string().regex(/^[A-Za-z0-9_.-]{1,48}$/),
  label: z.string().min(1).max(60),
  align: z.enum(["start", "end"]).optional(),
});

const tableSchema = z.object({
  title: z.string().min(1).max(80),
  columns: z.array(columnSchema).min(1).max(12),
  rows: z
    .array(z.record(z.string(), z.union([z.string(), z.number()])))
    .max(50)
    .optional(),
  totals: z.array(fieldSchema).max(6).optional(),
});

const batchItemSchema = z.object({
  reference_id: z.string().max(120).nullable().optional(),
  title: z.string().min(1).max(120),
  summary: z.string().max(240).nullable().optional(),
  fields: z.array(fieldSchema).max(6).optional(),
  target_tool: z.string().max(64).nullable().optional(),
});

const payloadSchema = z.object({
  action_type: z.enum(["create", "review", "unreview", "update", "delete", "submit"]),
  document_type: z.string().min(1).max(60),
  title: z.string().min(1).max(120),
  summary: z.string().max(500).nullable().optional(),
  reference_id: z.string().max(120).nullable().optional(),
  header_fields: z.array(fieldSchema).max(16).optional(),
  items_title: z.string().max(80).nullable().optional(),
  columns: z.array(columnSchema).max(12).optional(),
  rows: z
    .array(z.record(z.string(), z.union([z.string(), z.number()])))
    .max(50)
    .optional(),
  tables: z.array(tableSchema).max(5).optional(),
  batch_items: z.array(batchItemSchema).max(20).optional(),
  footer_totals: z.array(fieldSchema).max(6).optional(),
  warnings: z.array(z.string().max(300)).max(10).optional(),
  confirm_label: z.string().min(1).max(40).optional(),
  cancel_label: z.string().min(1).max(40).optional(),
  target_tool: z.string().max(64).nullable().optional(),
});

const confirmationSchema = z.object({
  confirmation_id: z.string().uuid(),
  run_id: z.string().min(1),
  tool_call_id: z.string().min(1),
  status: z.enum(["pending", "confirmed", "cancelled", "inactive"]),
  payload: payloadSchema,
  comment: z.string().max(500).optional(),
  selected_indices: z.array(z.number().int().min(0)).max(20).optional(),
});

type ParsedConfirmation = z.infer<typeof confirmationSchema>;

const NON_EXECUTION_HELPER_TOOLS = new Set([
  "confirm_action",
  "ask_user_question",
  "present",
  "present_business_data",
  "present_business_detail",
  "write_todos",
]);

function extractConciseOutcome(result: unknown, isFailure: boolean): string | undefined {
  if (result === undefined || result === null) return undefined;
  let parsedObj: Record<string, unknown> | null = null;
  let rawText = "";
  if (typeof result === "string") {
    rawText = result.trim();
    if (rawText.startsWith("{") && rawText.endsWith("}")) {
      try {
        const parsed = JSON.parse(rawText) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          parsedObj = parsed as Record<string, unknown>;
        }
      } catch {
        // Keep rawText fallback.
      }
    }
  } else if (typeof result === "object" && !Array.isArray(result)) {
    parsedObj = result as Record<string, unknown>;
  }

  if (parsedObj) {
    const candidateKeys = isFailure
      ? ["message", "error_message", "error", "detail", "reason"]
      : ["billNo", "bill_no", "orderNo", "order_no", "code", "documentNo", "message", "summary"];
    for (const key of candidateKeys) {
      const val = parsedObj[key];
      if (typeof val === "string" && val.trim()) {
        const clean = val.trim().replace(/\s+/g, " ");
        return clean.length > 90 ? `${clean.slice(0, 90)}…` : clean;
      }
    }
    const nested = parsedObj.data;
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      return extractConciseOutcome(nested, isFailure);
    }
    return undefined;
  }

  if (!rawText || rawText.startsWith("{") || rawText.startsWith("[")) return undefined;
  const clean = rawText.replace(/\s+/g, " ");
  return clean.length > 90 ? `${clean.slice(0, 90)}…` : clean;
}

function toItemExecution(
  matchedPart: Extract<
    Exclude<ThreadMessageLike["content"], string>[number],
    { type: "tool-call" }
  >,
): BusinessActionItemExecution {
  const execArtifact = matchedPart.artifact as
    { eapToolEvent?: string; displayName?: string; durationMs?: number } | undefined;
  const eventKind = execArtifact?.eapToolEvent;
  const toolLabel = execArtifact?.displayName;
  if (eventKind === "tool.started" || matchedPart.result === undefined) {
    return { phase: "running", toolLabel };
  }
  if (matchedPart.isError || eventKind === "tool.failed" || eventKind === "tool.cancelled") {
    return {
      phase: "failed",
      toolLabel,
      detail: extractConciseOutcome(matchedPart.result, true),
      durationMs: execArtifact?.durationMs,
    };
  }
  return {
    phase: "succeeded",
    toolLabel,
    detail: extractConciseOutcome(matchedPart.result, false),
    durationMs: execArtifact?.durationMs,
  };
}

/**
 * Derive post-confirmation execution lifecycle (`running` / `succeeded` / `failed`)
 * for confirmed action cards (both single and batch) by pairing each confirmed
 * `confirm_action` part with subsequent write tool calls in the same assistant message.
 */
export function deriveConfirmationExecutions(
  messages: readonly ThreadMessageLike[],
  receipts: Record<
    string,
    { status: "confirmed" | "cancelled"; selected_indices?: number[] | null | undefined }
  >,
  activeRunId: string | null,
  waiting: boolean,
): Record<string, BusinessActionExecution> {
  const result: Record<string, BusinessActionExecution> = {};

  for (const message of messages) {
    if (typeof message.content === "string") continue;
    const parts = message.content;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (!part || part.type !== "tool-call" || part.toolName !== "confirm_action" || part.isError)
        continue;
      const artifact = part.artifact as { confirmation?: unknown } | undefined;
      const parsed = confirmationSchema.safeParse(artifact?.confirmation);
      if (!parsed.success || parsed.data.tool_call_id !== part.toolCallId) continue;

      const item = parsed.data;
      const receipt = receipts[item.confirmation_id];
      const effectiveStatus =
        item.status === "confirmed" || item.status === "cancelled"
          ? item.status
          : (receipt?.status ?? item.status);
      if (effectiveStatus !== "confirmed") continue;

      const batchItems = item.payload.batch_items ?? [];
      if (batchItems.length > 0) {
        const rawSelected =
          item.selected_indices ??
          (Array.isArray(receipt?.selected_indices) ? receipt.selected_indices : undefined);
        const selected = rawSelected
          ? rawSelected.filter((idx) => idx >= 0 && idx < batchItems.length)
          : batchItems.map((_, idx) => idx);
        const expectedTools = new Set<string>();
        for (const idx of selected) {
          const effTool = batchItems[idx]?.target_tool?.trim() || item.payload.target_tool?.trim();
          if (effTool) expectedTools.add(effTool);
        }
        const subsequent: Extract<(typeof parts)[number], { type: "tool-call" }>[] = [];
        for (let j = i + 1; j < parts.length; j += 1) {
          const next = parts[j];
          if (!next || next.type !== "tool-call") continue;
          if (next.toolName === "confirm_action") break;
          if (expectedTools.size > 0) {
            if (expectedTools.has(next.toolName)) subsequent.push(next);
          } else if (!NON_EXECUTION_HELPER_TOOLS.has(next.toolName)) {
            subsequent.push(next);
          }
        }
        const usedCallIds = new Set<string>();
        const batchExecs: Record<number, BusinessActionItemExecution> = {};
        // First pass: match by reference_id present in tool args text if unique.
        for (const idx of selected) {
          const ref = batchItems[idx]?.reference_id?.trim();
          if (!ref) continue;
          const byRef = subsequent.find(
            (call) =>
              (!call.toolCallId || !usedCallIds.has(call.toolCallId)) &&
              (call.argsText ?? "").includes(ref),
          );
          if (byRef) {
            if (byRef.toolCallId) usedCallIds.add(byRef.toolCallId);
            batchExecs[idx] = toItemExecution(byRef);
          }
        }
        // Second pass: assign remaining subsequent calls in selected order.
        const remainingCalls = subsequent.filter(
          (call) => !call.toolCallId || !usedCallIds.has(call.toolCallId),
        );
        let remPtr = 0;
        for (const idx of selected) {
          if (batchExecs[idx]) continue;
          const call = remainingCalls[remPtr];
          if (!call) break;
          remPtr += 1;
          batchExecs[idx] = toItemExecution(call);
        }

        const states = Object.values(batchExecs);
        const anyRunning = states.some((s) => s.phase === "running");
        const anyFailed = states.some((s) => s.phase === "failed");
        const allDone = selected.length > 0 && states.length >= selected.length && !anyRunning;
        const totalDuration = states.reduce((acc, s) => acc + (s.durationMs ?? 0), 0);
        if (anyRunning || (activeRunId === item.run_id && !waiting && !allDone)) {
          result[item.confirmation_id] = {
            phase: "running",
            batchItems: batchExecs,
          };
        } else if (anyFailed) {
          result[item.confirmation_id] = {
            phase: "failed",
            durationMs: totalDuration || undefined,
            batchItems: batchExecs,
          };
        } else if (states.length > 0) {
          result[item.confirmation_id] = {
            phase: "succeeded",
            durationMs: totalDuration || undefined,
            batchItems: batchExecs,
          };
        }
        continue;
      }

      const targetTool = item.payload.target_tool?.trim() || null;
      let matchedPart: Extract<(typeof parts)[number], { type: "tool-call" }> | null = null;
      for (let j = i + 1; j < parts.length; j += 1) {
        const next = parts[j];
        if (!next || next.type !== "tool-call") continue;
        if (next.toolName === "confirm_action") break;
        if (targetTool) {
          if (next.toolName === targetTool) {
            matchedPart = next;
            break;
          }
        } else if (!NON_EXECUTION_HELPER_TOOLS.has(next.toolName)) {
          matchedPart = next;
          break;
        }
      }

      if (matchedPart) {
        result[item.confirmation_id] = toItemExecution(matchedPart);
      } else if (activeRunId === item.run_id && !waiting) {
        result[item.confirmation_id] = { phase: "running" };
      }
    }
  }

  return result;
}

type ConfirmationRuntime = {
  activeRunId: string | null;
  enabled: boolean;
  waiting: boolean;
  messages: readonly ThreadMessageLike[];
  onStop: () => Promise<void>;
  onDecide: (
    id: string,
    decision: "confirmed" | "cancelled",
    comment?: string,
    selectedIndices?: number[],
  ) => Promise<ConfirmationDecisionResponse>;
};

type Receipt = ConfirmationDecisionResponse & { comment: string };

type ConfirmationController = ConfirmationRuntime & {
  pending: ParsedConfirmation | null;
  hasSettledReceipt: boolean;
  busyId: string | null;
  error: { id: string; message: string } | null;
  receipts: Record<string, Receipt>;
  executions: Record<string, BusinessActionExecution>;
  submit: (
    confirmation: ParsedConfirmation,
    decision: "confirmed" | "cancelled",
    comment?: string,
    selectedIndices?: number[],
  ) => void;
};

const ConfirmationContext = createContext<ConfirmationController | null>(null);

export function useConfirmationController(): ConfirmationController | null {
  return useContext(ConfirmationContext);
}

export function ConfirmationToolProvider({
  children,
  ...runtime
}: PropsWithChildren<ConfirmationRuntime>) {
  const [receipts, setReceipts] = useState<Record<string, Receipt>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<ConfirmationController["error"]>(null);
  const submissions = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const candidates = runtime.messages.flatMap((message) =>
    typeof message.content === "string"
      ? []
      : message.content.flatMap((part) => {
          if (part.type !== "tool-call" || part.toolName !== "confirm_action" || part.isError)
            return [];
          const artifact = part.artifact as { confirmation?: unknown } | undefined;
          const parsed = confirmationSchema.safeParse(artifact?.confirmation);
          return parsed.success &&
            parsed.data.run_id === runtime.activeRunId &&
            parsed.data.tool_call_id === part.toolCallId &&
            parsed.data.status === "pending"
            ? [parsed.data]
            : [];
        }),
  );
  const pending = candidates.find((item) => !receipts[item.confirmation_id]) ?? null;
  const hasSettledReceipt = candidates.some((item) => Boolean(receipts[item.confirmation_id]));
  const executions = useMemo(
    () =>
      deriveConfirmationExecutions(
        runtime.messages,
        receipts,
        runtime.activeRunId,
        runtime.waiting,
      ),
    [runtime.messages, receipts, runtime.activeRunId, runtime.waiting],
  );

  async function submit(
    confirmation: ParsedConfirmation,
    decision: "confirmed" | "cancelled",
    comment = "",
    selectedIndices?: number[],
  ) {
    const id = confirmation.confirmation_id;
    if (
      !runtime.enabled ||
      runtime.activeRunId !== confirmation.run_id ||
      pending?.confirmation_id !== id ||
      submissions.current.has(id)
    )
      return;
    submissions.current.add(id);
    setBusyId(id);
    setError(null);
    try {
      const response = await runtime.onDecide(id, decision, comment, selectedIndices);
      if (mounted.current)
        setReceipts((previous) => ({ ...previous, [id]: { ...response, comment } }));
    } catch (failure) {
      if (mounted.current)
        setError({
          id,
          message: failure instanceof Error ? failure.message : "单据确认提交失败，请重试。",
        });
    } finally {
      submissions.current.delete(id);
      if (mounted.current) setBusyId((current) => (current === id ? null : current));
    }
  }

  return (
    <ConfirmationContext.Provider
      value={{
        ...runtime,
        pending,
        hasSettledReceipt,
        busyId,
        error,
        receipts,
        executions,
        submit: (confirmation, decision, comment, selectedIndices) =>
          void submit(confirmation, decision, comment, selectedIndices),
      }}
    >
      {children}
    </ConfirmationContext.Provider>
  );
}

const ConfirmationToolRenderer: ToolCallMessagePartComponent<Record<string, unknown>, unknown> = (
  part,
) => {
  const runtime = useContext(ConfirmationContext);
  const artifact = part.artifact as { confirmation?: ConfirmationRequest | unknown } | undefined;
  const parsed = confirmationSchema.safeParse(artifact?.confirmation);
  if (!parsed.success) {
    if (!artifact?.confirmation && part.result === undefined && !part.isError) return null;
    return <ToolFallback {...part} status={{ type: "incomplete", reason: "error" }} />;
  }
  if (parsed.data.tool_call_id !== part.toolCallId)
    return <ToolFallback {...part} status={{ type: "incomplete", reason: "error" }} />;
  const item = parsed.data;
  const receipt = runtime?.receipts[item.confirmation_id];
  const serverSettled = item.status === "confirmed" || item.status === "cancelled";
  const status = serverSettled ? item.status : (receipt?.status ?? item.status);
  const comment = serverSettled ? item.comment : (receipt?.comment ?? item.comment);
  const resolvedSelectedIndices =
    item.selected_indices ??
    (Array.isArray(receipt?.selected_indices) ? receipt.selected_indices : undefined);
  const canInteract =
    Boolean(runtime) &&
    status === "pending" &&
    !part.isError &&
    runtime?.pending?.confirmation_id === item.confirmation_id;

  return (
    <BusinessActionCard
      confirmationId={item.confirmation_id}
      payload={item.payload}
      status={status === "pending" && part.isError ? "inactive" : status}
      execution={runtime?.executions[item.confirmation_id]}
      comment={comment}
      selectedIndices={resolvedSelectedIndices}
      busy={runtime?.busyId === item.confirmation_id}
      disabled={!runtime?.enabled}
      error={runtime?.error?.id === item.confirmation_id ? runtime.error.message : undefined}
      onConfirm={
        canInteract
          ? (note, selected) => runtime?.submit(item, "confirmed", note, selected)
          : undefined
      }
      onCancel={canInteract ? (note) => runtime?.submit(item, "cancelled", note) : undefined}
    />
  );
};

export const ConfirmActionToolUI = makeAssistantToolUI({
  toolName: "confirm_action",
  render: ConfirmationToolRenderer,
});
