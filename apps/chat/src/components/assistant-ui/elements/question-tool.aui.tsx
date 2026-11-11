"use client";

import { createContext, useContext, useRef, useState, type PropsWithChildren } from "react";
import { makeAssistantToolUI, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { z } from "zod";
import type { QuestionAnswerResponse, QuestionRequest } from "../../../api";
import { ElicitationForm } from "./question-elicitation";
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
  onAnswer: (
    id: string,
    answers: Record<string, string>,
    cancelled?: boolean,
  ) => Promise<QuestionAnswerResponse>;
};
const QuestionContext = createContext<QuestionRuntime | null>(null);

export function QuestionToolProvider({ children, ...runtime }: PropsWithChildren<QuestionRuntime>) {
  return <QuestionContext.Provider value={runtime}>{children}</QuestionContext.Provider>;
}

function QuestionCard({
  question,
  runtime,
}: {
  question: QuestionRequest;
  runtime: QuestionRuntime | null;
}) {
  const [draft, setDraft] = useState<Record<string, { value: string; custom: boolean }>>({});
  const [receipt, setReceipt] = useState<
    (QuestionAnswerResponse & { answers: Record<string, string> }) | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submissionPending = useRef(false);
  const serverSettled = question.status === "answered" || question.status === "cancelled";
  const status = serverSettled ? question.status : (receipt?.status ?? question.status);
  const enabled =
    runtime?.enabled && runtime.activeRunId === question.run_id && status === "pending";
  const answers = serverSettled ? question.answers : receipt?.answers;

  async function submit(cancelled = false) {
    if (!enabled || !runtime || submissionPending.current) return;
    const values = cancelled
      ? {}
      : Object.fromEntries(
          question.questions.map((item) => [item.id, draft[item.id]?.value?.trim() ?? ""]),
        );
    if (!cancelled && Object.values(values).some((value) => !value || value.length > 2000)) {
      setError("请为每个问题选择一个选项或填写自定义回答。");
      return;
    }
    submissionPending.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await runtime.onAnswer(question.question_id, values, cancelled);
      setReceipt({ ...response, answers: values });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "回答提交失败，请重试。");
    } finally {
      submissionPending.current = false;
      setBusy(false);
    }
  }

  return (
    <ElicitationForm
      data-question-id={question.question_id}
      state={
        status === "answered"
          ? "accepted"
          : status === "cancelled"
            ? "declined"
            : enabled
              ? "request"
              : "inactive"
      }
      fields={question.questions.map((item) => {
        const recorded = answers && Object.hasOwn(answers, item.id) ? answers[item.id] : undefined;
        const value = recorded ?? draft[item.id]?.value ?? "";
        return {
          name: item.id,
          label: item.header,
          description: item.question,
          value,
          options: item.options,
          customSelected: answers
            ? !item.options.some((option) => option.label === value)
            : (draft[item.id]?.custom ?? false),
        };
      })}
      busy={busy}
      error={error}
      onFieldChange={(id, value, custom) => {
        setDraft((previous) => ({ ...previous, [id]: { value, custom } }));
        setError("");
      }}
      onAccept={() => void submit()}
      onDecline={() => void submit(true)}
    />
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
  return (
    <QuestionCard
      key={parsed.data.question_id}
      question={parsed.data}
      runtime={part.isError ? null : runtime}
    />
  );
};

export const QuestionToolUI = makeAssistantToolUI({
  toolName: "ask_user_question",
  render: QuestionToolRenderer,
});
