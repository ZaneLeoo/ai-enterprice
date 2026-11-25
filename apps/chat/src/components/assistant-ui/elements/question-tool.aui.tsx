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
import type { QuestionAnswerResponse, QuestionRequest } from "../../../api";
import { Button } from "../../ui/button";
import { useIsomorphicLayoutEffect } from "../utils/useIsomorphicLayoutEffect";
import { ElicitationForm } from "./question-elicitation";
import { useConfirmationController } from "./confirmation-tool.aui";
import { InteractionDockNotice } from "./interaction-dock";
import { QuestionFlow } from "./question-flow";
import { ToolFallback } from "./tool-fallback.aui";

const questionSchema = z.object({
  question_id: z.string().uuid(),
  run_id: z.string().min(1),
  tool_call_id: z.string().min(1),
  status: z.enum(["pending", "answered", "cancelled", "inactive"]),
  questions: z
    .array(
      z.object({
        id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        header: z.string().min(1).max(80),
        question: z.string().min(1).max(1000),
        options: z
          .array(
            z.object({
              label: z.string().min(1).max(100),
              description: z.string().min(1).max(300),
            }),
          )
          .min(2)
          .max(5)
          .refine(
            (options) => new Set(options.map((option) => option.label)).size === options.length,
          ),
      }),
    )
    .min(1)
    .max(3)
    .refine(
      (questions) => new Set(questions.map((question) => question.id)).size === questions.length,
    ),
  answers: z.record(z.string(), z.string()).optional(),
});

type QuestionRuntime = {
  activeRunId: string | null;
  enabled: boolean;
  waiting: boolean;
  messages: readonly ThreadMessageLike[];
  onStop: () => Promise<void>;
  onReload: () => Promise<void>;
  onAnswer: (
    id: string,
    answers: Record<string, string>,
    cancelled?: boolean,
  ) => Promise<QuestionAnswerResponse>;
};
type Receipt = QuestionAnswerResponse & { answers: Record<string, string> };
type QuestionController = QuestionRuntime & {
  pending: QuestionRequest | null;
  recovering: boolean;
  busyId: string | null;
  error: { id: string; message: string } | null;
  receipts: Record<string, Receipt>;
  submit: (question: QuestionRequest, answers: Record<string, string>, cancelled?: boolean) => void;
};
const QuestionContext = createContext<QuestionController | null>(null);

export function QuestionToolProvider({ children, ...runtime }: PropsWithChildren<QuestionRuntime>) {
  const [receipts, setReceipts] = useState<Record<string, Receipt>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<QuestionController["error"]>(null);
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
          if (part.type !== "tool-call" || part.toolName !== "ask_user_question" || part.isError)
            return [];
          const artifact = part.artifact as { question?: unknown } | undefined;
          const parsed = questionSchema.safeParse(artifact?.question);
          return parsed.success &&
            parsed.data.run_id === runtime.activeRunId &&
            parsed.data.tool_call_id === part.toolCallId &&
            parsed.data.status === "pending"
            ? [parsed.data]
            : [];
        }),
  );
  const pending = candidates.find((question) => !receipts[question.question_id]) ?? null;
  // A successful HTTP receipt can arrive before the matching replay. Do not reopen that form.
  const recovering =
    runtime.waiting && !pending && !candidates.some((question) => receipts[question.question_id]);

  async function submit(
    question: QuestionRequest,
    values: Record<string, string>,
    cancelled = false,
  ) {
    const id = question.question_id;
    if (
      !runtime.enabled ||
      runtime.activeRunId !== question.run_id ||
      pending?.question_id !== id ||
      submissions.current.has(id)
    )
      return;
    submissions.current.add(id);
    setBusyId(id);
    setError(null);
    try {
      const response = await runtime.onAnswer(id, values, cancelled);
      if (mounted.current)
        setReceipts((previous) => ({ ...previous, [id]: { ...response, answers: values } }));
    } catch (failure) {
      if (mounted.current)
        setError({
          id,
          message: failure instanceof Error ? failure.message : "回答提交失败，请重试。",
        });
    } finally {
      submissions.current.delete(id);
      if (mounted.current) setBusyId((current) => (current === id ? null : current));
    }
  }

  return (
    <QuestionContext.Provider
      value={{
        ...runtime,
        pending,
        recovering,
        receipts,
        busyId,
        error,
        submit: (question, values, cancelled) => void submit(question, values, cancelled),
      }}
    >
      {children}
    </QuestionContext.Provider>
  );
}

// EAP's full-composer slot, inside the official measured ViewportFooter.
export function QuestionComposer({ children }: PropsWithChildren) {
  const runtime = useContext(QuestionContext);
  const confirmation = useConfirmationController();
  const container = useRef<HTMLDivElement>(null);
  const wasGated = useRef(false);
  const ownedFocus = useRef(false);
  const pending = runtime?.pending;
  const pendingConfirmation = confirmation?.pending;
  const recovering =
    Boolean(runtime?.recovering) && !pendingConfirmation && !confirmation?.hasSettledReceipt;
  const gated = Boolean(pending || pendingConfirmation || recovering);
  useIsomorphicLayoutEffect(() => {
    if (
      wasGated.current &&
      !gated &&
      ownedFocus.current &&
      container.current?.ownerDocument.activeElement === container.current?.ownerDocument.body
    )
      container.current
        ?.querySelector<HTMLTextAreaElement>('[aria-label="发送给工作助手"]')
        ?.focus({ preventScroll: true });
    wasGated.current = gated;
  }, [gated]);

  return (
    <div
      ref={container}
      data-slot="question-composer"
      className="flex flex-col gap-4"
      onFocusCapture={() => {
        ownedFocus.current = true;
      }}
      onBlurCapture={(event) => {
        if (
          event.target.isConnected &&
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          ownedFocus.current = false;
      }}
    >
      {pending && runtime ? (
        <QuestionFlow
          key={pending.question_id}
          data-question-id={pending.question_id}
          steps={pending.questions.map((question) => ({
            ...question,
            options: question.options.map((option, index) => ({
              ...option,
              id: `option-${index}`,
            })),
          }))}
          busy={runtime.busyId === pending.question_id}
          disabled={!runtime.enabled}
          error={runtime.error?.id === pending.question_id ? runtime.error.message : ""}
          onComplete={(answers) => runtime.submit(pending, answers)}
          onCancel={() => runtime.submit(pending, {}, true)}
          onStop={() => void runtime.onStop()}
        />
      ) : pendingConfirmation && confirmation ? (
        <InteractionDockNotice
          label={`请核对上方「${pendingConfirmation.payload.document_type}」确认卡片并选择确认或取消`}
          actions={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void confirmation.onStop()}
            >
              停止生成
            </Button>
          }
        />
      ) : recovering && runtime ? (
        <InteractionDockNotice
          label="正在恢复交互状态…"
          actions={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void runtime.onReload()}
              >
                重试
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => void runtime.onStop()}>
                停止生成
              </Button>
            </>
          }
        />
      ) : (
        children
      )}
    </div>
  );
}

const QuestionToolRenderer: ToolCallMessagePartComponent<Record<string, unknown>, unknown> = (
  part,
) => {
  const runtime = useContext(QuestionContext);
  const artifact = part.artifact as { question?: unknown } | undefined;
  const parsed = questionSchema.safeParse(artifact?.question);
  if (!parsed.success) {
    if (!artifact?.question && part.result === undefined && !part.isError) return null;
    return <ToolFallback {...part} status={{ type: "incomplete", reason: "error" }} />;
  }
  if (parsed.data.tool_call_id !== part.toolCallId)
    return <ToolFallback {...part} status={{ type: "incomplete", reason: "error" }} />;
  const question = parsed.data;
  const receipt = runtime?.receipts[question.question_id];
  const serverSettled = question.status === "answered" || question.status === "cancelled";
  const status = serverSettled ? question.status : (receipt?.status ?? question.status);
  const answers = serverSettled ? question.answers : (receipt?.answers ?? question.answers);
  return (
    <ElicitationForm
      data-question-id={question.question_id}
      state={
        status === "answered"
          ? "accepted"
          : status === "cancelled"
            ? "declined"
            : status === "pending" && !part.isError
              ? "request"
              : "inactive"
      }
      fields={question.questions.map((item) => ({
        name: item.id,
        label: item.header,
        description: item.question,
        value: answers?.[item.id] ?? "",
      }))}
    />
  );
};

export const QuestionToolUI = makeAssistantToolUI({
  toolName: "ask_user_question",
  render: QuestionToolRenderer,
});
