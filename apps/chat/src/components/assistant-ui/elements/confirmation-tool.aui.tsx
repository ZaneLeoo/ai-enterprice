"use client";

import {
  createContext,
  useContext,
  useEffect,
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
import { BusinessActionCard } from "./business-action-card";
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

const payloadSchema = z.object({
  action_type: z.enum(["create", "review", "unreview", "update", "delete", "submit"]),
  document_type: z.string().min(1).max(60),
  title: z.string().min(1).max(120),
  summary: z.string().max(500).nullable().optional(),
  reference_id: z.string().max(120).nullable().optional(),
  header_fields: z.array(fieldSchema).min(1).max(16),
  items_title: z.string().max(80).nullable().optional(),
  columns: z.array(columnSchema).max(12).optional(),
  rows: z
    .array(z.record(z.string(), z.union([z.string(), z.number()])))
    .max(50)
    .optional(),
  tables: z.array(tableSchema).max(5).optional(),
  footer_totals: z.array(fieldSchema).max(6).optional(),
  warnings: z.array(z.string().max(300)).max(10).optional(),
  confirm_label: z.string().min(1).max(40).optional(),
  cancel_label: z.string().min(1).max(40).optional(),
});

const confirmationSchema = z.object({
  confirmation_id: z.string().uuid(),
  run_id: z.string().min(1),
  tool_call_id: z.string().min(1),
  status: z.enum(["pending", "confirmed", "cancelled", "inactive"]),
  payload: payloadSchema,
  comment: z.string().max(500).optional(),
});

type ParsedConfirmation = z.infer<typeof confirmationSchema>;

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
  ) => Promise<ConfirmationDecisionResponse>;
};

type Receipt = ConfirmationDecisionResponse & { comment: string };

type ConfirmationController = ConfirmationRuntime & {
  pending: ParsedConfirmation | null;
  hasSettledReceipt: boolean;
  busyId: string | null;
  error: { id: string; message: string } | null;
  receipts: Record<string, Receipt>;
  submit: (
    confirmation: ParsedConfirmation,
    decision: "confirmed" | "cancelled",
    comment?: string,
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

  async function submit(
    confirmation: ParsedConfirmation,
    decision: "confirmed" | "cancelled",
    comment = "",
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
      const response = await runtime.onDecide(id, decision, comment);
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
        submit: (confirmation, decision, comment) => void submit(confirmation, decision, comment),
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
      comment={comment}
      busy={runtime?.busyId === item.confirmation_id}
      disabled={!runtime?.enabled}
      error={runtime?.error?.id === item.confirmation_id ? runtime.error.message : undefined}
      onConfirm={canInteract ? (note) => runtime?.submit(item, "confirmed", note) : undefined}
      onCancel={canInteract ? (note) => runtime?.submit(item, "cancelled", note) : undefined}
    />
  );
};

export const ConfirmActionToolUI = makeAssistantToolUI({
  toolName: "confirm_action",
  render: ConfirmationToolRenderer,
});
