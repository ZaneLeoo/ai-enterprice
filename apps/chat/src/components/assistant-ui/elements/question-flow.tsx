"use client";

// Adapted from https://r.assistant-ui.com/elements-question-flow.json.
// Keep the official step/option structure; add manual navigation, free text and EAP cancellation.
import { useId, useRef, useState, type ComponentProps } from "react";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Loader2Icon,
  MessageCircleQuestionIcon,
  SquareIcon,
} from "lucide-react";
import { useIsomorphicLayoutEffect } from "../utils/useIsomorphicLayoutEffect";
import { Button } from "../../ui/button";
import { Textarea } from "../../ui/textarea";
import { cn } from "@/lib/utils";
import { OptionList, type OptionListOption } from "./option-list";
import { TooltipIconButton } from "./tooltip-icon-button";

export interface QuestionFlowStep {
  id: string;
  header: string;
  question: string;
  options: readonly OptionListOption[];
}

type Answer = { selection: string; customText: string };
const CUSTOM = "custom";

function answerValue(step: QuestionFlowStep, answer: Answer | undefined) {
  return answer?.selection === CUSTOM
    ? answer.customText.trim()
    : (step.options.find((option) => option.id === answer?.selection)?.label ?? "");
}

export function QuestionFlow({
  steps,
  busy = false,
  disabled = false,
  error,
  onComplete,
  onCancel,
  onStop,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children" | "onSubmit"> & {
  steps: readonly QuestionFlowStep[];
  busy?: boolean;
  disabled?: boolean;
  error?: string;
  onComplete: (answers: Record<string, string>) => void;
  onCancel: () => void;
  onStop: () => void;
}) {
  const [stepIndex, setStepIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const prefix = useId();
  const index = Math.min(stepIndex, Math.max(0, steps.length - 1));
  const step = steps[index];
  const locked = busy || disabled;

  useIsomorphicLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    body.current?.scrollTo({ top: 0 });
  }, [step?.id]);

  if (!step) return null;

  const current = answers[step.id] ?? { selection: "", customText: "" };
  const values = Object.fromEntries(
    steps.map((item) => [item.id, answerValue(item, answers[item.id])]),
  );
  const answered = Object.values(values).filter(Boolean).length;
  const final = index === steps.length - 1;
  const canContinue = !locked && (final ? answered === steps.length : Boolean(values[step.id]));

  return (
    <div
      {...props}
      role="form"
      aria-label="补充信息"
      aria-busy={busy}
      data-slot="question-flow"
      data-state={busy ? "submitting" : "request"}
      className={cn(
        "bg-background flex max-h-[min(65dvh,36rem)] w-full flex-col overflow-hidden rounded-2xl border shadow-xs",
        className,
      )}
    >
      <div className="flex shrink-0 items-center gap-2 border-b px-4 py-3">
        <MessageCircleQuestionIcon aria-hidden="true" className="size-4 shrink-0" />
        <span className="text-sm font-medium">补充信息</span>
        <span role="status" className="text-muted-foreground text-xs tabular-nums">
          问题 {index + 1} / {steps.length}
        </span>
        <div className="ms-auto flex items-center gap-1">
          <TooltipIconButton
            type="button"
            tooltip="上一题"
            aria-label="上一题"
            size="icon-sm"
            className="size-8"
            disabled={locked || index === 0}
            onClick={() => setStepIndex(index - 1)}
          >
            <ChevronLeftIcon />
          </TooltipIconButton>
          <TooltipIconButton
            type="button"
            tooltip="查看下一题"
            aria-label="查看下一题"
            size="icon-sm"
            className="size-8"
            disabled={locked || final}
            onClick={() => setStepIndex(index + 1)}
          >
            <ChevronRightIcon />
          </TooltipIconButton>
          <TooltipIconButton
            type="button"
            tooltip="停止整个运行"
            aria-label="停止生成"
            size="icon-sm"
            className="size-8"
            disabled={locked}
            onClick={onStop}
          >
            <SquareIcon />
          </TooltipIconButton>
        </div>
      </div>
      <div
        ref={body}
        className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-4"
      >
        <h2
          ref={heading}
          id={`${prefix}-question`}
          tabIndex={-1}
          className="text-base font-medium break-words outline-none"
        >
          {step.question}
        </h2>
        <OptionList
          key={step.id}
          aria-labelledby={`${prefix}-question`}
          options={[...step.options, { id: CUSTOM, label: "自定义回答" }]}
          value={current.selection}
          disabled={locked}
          onValueChange={(selection) =>
            setAnswers((previous) => ({ ...previous, [step.id]: { ...current, selection } }))
          }
        />
        {current.selection === CUSTOM && (
          <label className="flex flex-col gap-2 text-xs">
            <span className="text-muted-foreground">{step.header}的自定义回答</span>
            <Textarea
              value={current.customText}
              disabled={locked}
              maxLength={2000}
              rows={2}
              aria-required="true"
              placeholder="补充你的要求…"
              className="max-h-32 resize-none"
              onChange={(event) => {
                const customText = event.currentTarget.value;
                setAnswers((previous) => ({ ...previous, [step.id]: { ...current, customText } }));
              }}
            />
          </label>
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-2 border-t px-4 py-3">
        {error && (
          <p role="alert" className="text-destructive text-xs break-words">
            {error}
          </p>
        )}
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={onCancel}>
            取消提问
          </Button>
          <span className="text-muted-foreground hidden text-xs tabular-nums sm:inline">
            已回答 {answered} / {steps.length}
          </span>
          <Button
            type="button"
            size="sm"
            className="ms-auto"
            disabled={!canContinue}
            onClick={() => {
              if (!canContinue) return;
              if (final) onComplete(values);
              else setStepIndex(index + 1);
            }}
          >
            {busy ? (
              <Loader2Icon aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
            ) : final ? (
              <CheckIcon aria-hidden="true" />
            ) : (
              <ArrowRightIcon aria-hidden="true" />
            )}
            {busy ? "正在提交…" : final ? (error ? "重试提交" : "提交回答") : "下一题"}
          </Button>
        </div>
      </div>
    </div>
  );
}
