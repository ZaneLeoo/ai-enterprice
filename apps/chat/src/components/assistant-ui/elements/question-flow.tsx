"use client";

// Adapted from https://r.assistant-ui.com/elements-question-flow.json.
// Keep the official step/option structure; add manual navigation, free text, shortcuts and EAP cancellation.
import { useId, useRef, useState, type ComponentProps, type KeyboardEvent } from "react";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CornerDownLeftIcon,
  Loader2Icon,
  SquareIcon,
} from "lucide-react";
import { useIsomorphicLayoutEffect } from "../utils/useIsomorphicLayoutEffect";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Textarea } from "../../ui/textarea";
import { cn } from "@/lib/utils";
import {
  InteractionDock,
  InteractionDockBody,
  InteractionDockFooter,
  InteractionDockHeader,
} from "./interaction-dock";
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
  const customInput = useRef<HTMLTextAreaElement>(null);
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
  const allOptions: OptionListOption[] = [...step.options, { id: CUSTOM, label: "自定义回答" }];
  const values = Object.fromEntries(
    steps.map((item) => [item.id, answerValue(item, answers[item.id])]),
  );
  const answered = Object.values(values).filter(Boolean).length;
  const final = index === steps.length - 1;
  const canContinue = !locked && (final ? answered === steps.length : Boolean(values[step.id]));

  function selectOption(selection: string) {
    if (locked || !step) return;
    setAnswers((previous) => ({ ...previous, [step.id]: { ...current, selection } }));
    if (selection === CUSTOM) {
      requestAnimationFrame(() => customInput.current?.focus({ preventScroll: true }));
    }
  }

  function advanceOrSubmit() {
    if (!canContinue) return;
    if (final) onComplete(values);
    else setStepIndex(index + 1);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (locked || event.nativeEvent.isComposing) return;
    const target = event.target as HTMLElement | null;
    const inTextField = target?.tagName === "TEXTAREA" || target?.tagName === "INPUT";
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      if (canContinue) {
        event.preventDefault();
        advanceOrSubmit();
      }
      return;
    }
    if (inTextField || event.ctrlKey || event.metaKey || event.altKey) return;
    if (/^[1-9]$/.test(event.key)) {
      const picked = allOptions[Number(event.key) - 1];
      if (picked) {
        event.preventDefault();
        selectOption(picked.id);
      }
    }
  }

  return (
    <InteractionDock
      {...props}
      role="form"
      aria-label="补充信息"
      aria-busy={busy}
      data-slot="question-flow"
      data-state={busy ? "submitting" : "request"}
      onKeyDown={handleKeyDown}
      className={cn(className)}
    >
      <InteractionDockHeader>
        <div className="aui-quiet-scroll flex max-h-24 min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1 overflow-y-auto overscroll-contain pr-1">
          <Badge
            variant="outline"
            className="border-primary/20 bg-primary-soft/60 text-primary-soft-foreground max-w-40 shrink-0 truncate rounded-md px-2 py-0.5 text-xs font-medium"
          >
            {step.header}
          </Badge>
          <h2
            ref={heading}
            id={`${prefix}-question`}
            tabIndex={-1}
            className="text-foreground min-w-0 text-[15px] leading-6 font-medium break-words outline-none"
          >
            {step.question}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div className="bg-muted/60 inline-flex items-center gap-0.5 rounded-lg p-0.5">
            <TooltipIconButton
              type="button"
              tooltip="上一题"
              aria-label="上一题"
              size="icon-sm"
              className="size-7 rounded-md"
              disabled={locked || index === 0}
              onClick={() => setStepIndex(index - 1)}
            >
              <ChevronLeftIcon className="size-3.5" />
            </TooltipIconButton>
            <span
              role="status"
              className="text-muted-foreground px-1.5 text-xs font-medium whitespace-nowrap tabular-nums"
            >
              问题 {index + 1} / {steps.length}
            </span>
            <TooltipIconButton
              type="button"
              tooltip="查看下一题"
              aria-label="查看下一题"
              size="icon-sm"
              className="size-7 rounded-md"
              disabled={locked || final}
              onClick={() => setStepIndex(index + 1)}
            >
              <ChevronRightIcon className="size-3.5" />
            </TooltipIconButton>
          </div>
          <TooltipIconButton
            type="button"
            tooltip="停止整个运行"
            aria-label="停止生成"
            size="icon-sm"
            className="text-muted-foreground hover:text-destructive size-7 rounded-lg"
            disabled={locked}
            onClick={onStop}
          >
            <SquareIcon className="size-3.5" />
          </TooltipIconButton>
        </div>
      </InteractionDockHeader>

      <InteractionDockBody ref={body}>
        <OptionList
          key={step.id}
          aria-labelledby={`${prefix}-question`}
          options={allOptions}
          value={current.selection}
          disabled={locked}
          onValueChange={selectOption}
        />
        {current.selection === CUSTOM && (
          <label className="border-primary/25 bg-muted/30 mx-1 mt-0.5 flex flex-col gap-1.5 rounded-xl border p-2.5 text-xs">
            <span className="text-muted-foreground font-medium">{step.header}的自定义回答</span>
            <Textarea
              ref={customInput}
              value={current.customText}
              disabled={locked}
              maxLength={2000}
              rows={2}
              aria-required="true"
              placeholder="补充你的要求…（Enter 换行，Ctrl+Enter 确认）"
              className="max-h-32 min-h-14 resize-none border-0 bg-transparent p-0 text-sm shadow-none focus-visible:ring-0"
              onChange={(event) => {
                const customText = event.currentTarget.value;
                setAnswers((previous) => ({ ...previous, [step.id]: { ...current, customText } }));
              }}
            />
          </label>
        )}
      </InteractionDockBody>

      <InteractionDockFooter
        error={error}
        hint={
          <>
            <span className="hidden items-center gap-1 sm:inline-flex">
              <CornerDownLeftIcon aria-hidden="true" className="size-3" />
              <span>数字键快选 · Ctrl+Enter 确认</span>
            </span>
            {steps.length > 1 && (
              <span className="hidden tabular-nums md:inline">
                · 已回答 {answered} / {steps.length}
              </span>
            )}
          </>
        }
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-lg shadow-none"
              disabled={locked}
              onClick={onCancel}
            >
              取消提问
            </Button>
            <Button
              type="button"
              size="sm"
              className="rounded-lg px-3.5"
              disabled={!canContinue}
              onClick={advanceOrSubmit}
            >
              {busy ? (
                <Loader2Icon
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : final ? (
                <CheckIcon aria-hidden="true" />
              ) : (
                <ArrowRightIcon aria-hidden="true" />
              )}
              {busy ? "正在提交…" : final ? (error ? "重试提交" : "提交回答") : "下一题"}
            </Button>
          </>
        }
      />
    </InteractionDock>
  );
}
