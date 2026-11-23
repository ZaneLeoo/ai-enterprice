"use client";

import {
  forwardRef,
  memo,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  AlertCircleIcon,
  CheckIcon,
  CodeIcon,
  ChevronDownIcon,
  CircleMinusIcon,
  LoaderIcon,
  XCircleIcon,
} from "lucide-react";
import {
  toolApprovalAcceptsText,
  useAuiState,
  useScrollLock,
  useToolCallElapsed,
  type ToolApprovalAnswer,
  type ToolApprovalOption,
  type ToolApprovalQuestion,
  type ToolCallMessagePart,
  type ToolCallMessagePartProps,
  type ToolCallMessagePartStatus,
  type ToolCallMessagePartComponent,
} from "@assistant-ui/react";
import { cn } from "../../../lib/utils";
import {
  CollapsibleRoot as Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./collapsible-root";
import { field, mono } from "./surfaces";
import { KnowledgeToolSourcesList } from "./knowledge-sources";
import { WebSearch, WebSourceLinks } from "./web-search";
import { hostOf } from "../utils/href";
import { Button } from "../../ui/button";
import { Textarea } from "../../ui/textarea";
import type { KnowledgeSource, WebSource } from "../../../api";
import { ResolvedToolIcon, useToolTechDetailsPreference } from "../../../lib/tool-display";
import { formatElapsedZh } from "../utils/task";

const ANIMATION_DURATION = 200;

const pressable = "active:scale-[0.98]";

export type ToolFallbackRootProps = Omit<
  React.ComponentProps<typeof Collapsible>,
  "open" | "onOpenChange"
> & {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
};

function ToolFallbackRoot({
  className,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  defaultOpen = false,
  children,
  ...props
}: ToolFallbackRootProps) {
  const collapsibleRef = useRef<HTMLDivElement>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const lockScroll = useScrollLock(collapsibleRef, ANIMATION_DURATION);

  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const handleOpenChange = useCallback(
    (open: boolean) => {
      lockScroll();
      if (!isControlled) {
        setUncontrolledOpen(open);
      }
      controlledOnOpenChange?.(open);
    },
    [lockScroll, isControlled, controlledOnOpenChange],
  );

  return (
    <Collapsible
      ref={collapsibleRef}
      data-slot="tool-fallback-root"
      open={isOpen}
      onOpenChange={handleOpenChange}
      className={cn("aui-tool-fallback-root group/tool-fallback-root w-full", className)}
      style={
        {
          "--animation-duration": `${ANIMATION_DURATION}ms`,
        } as React.CSSProperties
      }
      {...props}
    >
      {children}
    </Collapsible>
  );
}

type ToolStatus = ToolCallMessagePartStatus["type"];

const statusIconMap: Record<ToolStatus, React.ElementType> = {
  running: LoaderIcon,
  complete: CheckIcon,
  incomplete: XCircleIcon,
  "requires-action": AlertCircleIcon,
};

function parseJsonObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function summarizeToolInline(
  toolName: string,
  args?: ToolCallMessagePart["args"],
  result?: unknown,
  isRunning?: boolean,
  sourcesCount?: number,
): string | null {
  if (toolName === "knowledge_search" && typeof sourcesCount === "number" && sourcesCount > 0) {
    return `检索到 ${sourcesCount} 个片段`;
  }
  if (
    (toolName === "web_search" || toolName === "web_fetch") &&
    typeof sourcesCount === "number" &&
    sourcesCount > 0
  ) {
    return `${sourcesCount} 个网页来源`;
  }
  const parsed = parseJsonObject(result);
  if (parsed) {
    if (typeof parsed.error === "string") return parsed.error;
    if (
      parsed.ui_component === "assistant-ui:generative-ui" &&
      parsed.node &&
      typeof parsed.node === "object" &&
      !Array.isArray(parsed.node)
    ) {
      const node = parsed.node as Record<string, unknown>;
      const nodeType = typeof node._type === "string" ? node._type : null;
      const nodeTitle =
        typeof node.title === "string" && node.title.trim()
          ? node.title.trim()
          : typeof node.text === "string" && node.text.trim()
            ? node.text.trim()
            : null;
      if (nodeType && nodeTitle) return `${nodeType} · ${nodeTitle}`;
      if (nodeType) return nodeType;
    }
    if (typeof parsed.work_order_id === "string") {
      const parts = [parsed.work_order_id];
      if (typeof parsed.status === "string") parts.push(parsed.status);
      if (typeof parsed.progress_percent === "number") parts.push(`${parsed.progress_percent}%`);
      return parts.join(" · ");
    }
  }
  if (typeof result === "string" && result.trim()) {
    const text = result.trim();
    if (toolName === "calculator" && text.length <= 32) return `= ${text}`;
    if (toolName === "get_current_time" && text.length <= 40) return text;
    const progressMatch = /计划\s*\d+\s*件.*已完成\s*\d+\s*件/.exec(text);
    if (progressMatch) return progressMatch[0];
  }
  if (isRunning && args) {
    if (typeof args.work_order_id === "string") return args.work_order_id;
    if (typeof args.expression === "string") return args.expression;
  }
  return null;
}

function ToolFallbackDuration({
  durationMs,
  className,
  ...props
}: React.ComponentProps<"span"> & { durationMs?: number | undefined }) {
  const elapsedMs = useToolCallElapsed();
  const resolved = durationMs ?? elapsedMs;
  if (resolved === undefined) return null;

  return (
    <span
      aria-hidden="true"
      data-slot="tool-fallback-duration"
      className={cn(
        mono,
        "aui-tool-fallback-duration text-muted-foreground text-xs tabular-nums",
        className,
      )}
      {...props}
    >
      {formatElapsedZh(resolved)}
    </span>
  );
}

function ToolFallbackTrigger({
  toolName,
  category,
  displayName: providedDisplayName,
  icon: configuredIcon,
  skillPath,
  args,
  result,
  durationMs,
  sourcesCount,
  status,
  responseDeliveryStatus,
  className,
  ...props
}: React.ComponentProps<typeof CollapsibleTrigger> & {
  toolName: string;
  category?: "tool" | "skill" | undefined;
  displayName?: string | undefined;
  icon?: string | undefined;
  skillPath?: string | undefined;
  args?: ToolCallMessagePart["args"];
  result?: unknown;
  durationMs?: number | undefined;
  sourcesCount?: number | undefined;
  status?: ToolCallMessagePartStatus;
  responseDeliveryStatus?: ToolCallMessagePart["responseDeliveryStatus"];
}) {
  const statusType = status?.type ?? "complete";
  const isRunning = statusType === "running";
  const isError = status?.type === "incomplete" && status.reason === "error";
  const isCancelled = status?.type === "incomplete" && status.reason === "cancelled";
  const isSkill = category === "skill";
  const subject = !skillPath || skillPath === "SKILL.md" ? "技能" : "技能参考资料";
  const skillLabels: Record<ToolStatus, string> = {
    running: `正在读取${subject}`,
    complete: `已读取${subject}`,
    incomplete: `${subject}读取失败`,
    "requires-action": `等待读取${subject}`,
  };
  const toolStatusLabels: Record<ToolStatus, string> = {
    running: "执行中",
    complete: "完成",
    incomplete: "失败",
    "requires-action": "等待工具",
  };
  const baseName = providedDisplayName ?? toolName;
  const displayName =
    isSkill && skillPath && skillPath !== "SKILL.md" ? `${baseName} / ${skillPath}` : baseName;

  const { showTechDetails } = useToolTechDetailsPreference();
  const StatusIcon = statusIconMap[statusType];
  const inlineSummary = isSkill
    ? null
    : summarizeToolInline(toolName, args, result, isRunning, sourcesCount);
  const isSourceCountSummary =
    toolName === "web_search" || toolName === "web_fetch" || toolName === "knowledge_search";
  const label =
    responseDeliveryStatus === "queued"
      ? "待发送"
      : isCancelled
        ? "已停止"
        : isSkill
          ? skillLabels[statusType]
          : toolStatusLabels[statusType];
  const hideCompletedPrefixVisually =
    statusType === "complete" && !isSkill && !isError && !isCancelled && !showTechDetails;

  return (
    <CollapsibleTrigger
      data-slot="tool-fallback-trigger"
      data-tool-status={statusType}
      className={cn(
        "aui-tool-fallback-trigger group/trigger text-muted-foreground hover:text-foreground flex min-h-7 w-full max-w-full origin-left items-center gap-2 rounded-lg py-1 ps-0 pe-2 text-[13px] transition-colors",
        isError && "text-destructive hover:text-destructive",
        className,
      )}
      {...props}
    >
      <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
        {isRunning || statusType !== "complete" ? (
          <StatusIcon
            data-slot="tool-fallback-trigger-icon"
            strokeWidth={1.65}
            className={cn(
              "aui-tool-fallback-trigger-icon size-3.5 shrink-0",
              isError && "text-destructive",
              isCancelled && "text-muted-foreground",
              isRunning && "animate-spin [animation-duration:0.6s]",
            )}
          />
        ) : (
          <ResolvedToolIcon
            toolName={toolName}
            category={category}
            displayName={baseName}
            configuredIcon={configuredIcon}
            className={cn(
              "aui-tool-fallback-trigger-icon size-3.5 shrink-0",
              isError && "text-destructive",
              isCancelled && "text-muted-foreground",
            )}
          />
        )}
      </span>
      <span
        data-slot="tool-fallback-trigger-label"
        className={cn(
          "aui-tool-fallback-trigger-label-wrapper min-w-0 flex-1 text-start leading-snug wrap-anywhere",
          isCancelled && "text-muted-foreground line-through",
          isRunning && "shimmer motion-reduce:animate-none",
        )}
      >
        <span
          className={
            hideCompletedPrefixVisually
              ? "text-[0px] leading-none opacity-0 select-none"
              : undefined
          }
        >
          {label}
          {isSkill ? " · " : "："}
        </span>
        <span className="text-muted-foreground group-hover/trigger:text-foreground font-normal transition-colors">
          {displayName}
        </span>
        {!showTechDetails && isSourceCountSummary && inlineSummary && (
          <span className="text-muted-foreground/80 font-normal"> · {inlineSummary}</span>
        )}
      </span>
      {inlineSummary && (
        <span
          aria-hidden="true"
          data-slot="tool-fallback-summary"
          className={cn(
            showTechDetails || isError
              ? cn(
                  field,
                  mono,
                  "text-muted-foreground max-w-60 shrink-0 truncate rounded-md px-1.5 py-0.5 text-[11.5px]",
                  isError && "border-destructive/20 bg-destructive/10 text-destructive",
                )
              : "sr-only",
          )}
        >
          {inlineSummary}
        </span>
      )}
      <ToolFallbackDuration
        durationMs={durationMs}
        className={showTechDetails ? undefined : "sr-only"}
      />
      <ChevronDownIcon
        data-slot="tool-fallback-trigger-chevron"
        className={cn(
          "aui-tool-fallback-trigger-chevron size-3.5 shrink-0 opacity-60",
          "transition-transform duration-(--animation-duration) ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
          "-rotate-90",
          "group-data-open/trigger:rotate-0",
          "group-data-panel-open/trigger:rotate-0",
          !showTechDetails &&
            !isError &&
            !isSourceCountSummary &&
            "opacity-0 group-hover/trigger:opacity-45",
        )}
      />
    </CollapsibleTrigger>
  );
}

function ToolFallbackContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CollapsibleContent>) {
  return (
    <CollapsibleContent
      data-slot="tool-fallback-content"
      className={cn(
        "aui-tool-fallback-content relative overflow-hidden text-sm outline-none",
        "group/collapsible-content ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:animate-none",
        "data-closed:animate-collapsible-up",
        "data-open:animate-collapsible-down",
        "data-closed:fill-mode-forwards",
        "data-closed:pointer-events-none",
        "[--tw-duration:var(--animation-duration)]",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "flex flex-col gap-2 ps-6 pt-1 pb-2 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:animate-none",
          "group-data-open/collapsible-content:animate-in group-data-open/collapsible-content:fade-in-0 group-data-open/collapsible-content:blur-in-[2px] group-data-open/collapsible-content:slide-in-from-top-1",
          "group-data-closed/collapsible-content:animate-out group-data-closed/collapsible-content:fade-out-0 group-data-closed/collapsible-content:blur-out-[2px] group-data-closed/collapsible-content:slide-out-to-top-1",
          "group-data-closed/collapsible-content:animation-duration-(--animation-duration) group-data-open/collapsible-content:animation-duration-(--animation-duration)",
        )}
      >
        {children}
      </div>
    </CollapsibleContent>
  );
}

function ToolFallbackArgs({
  argsText,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  argsText?: string;
}) {
  if (!argsText) return null;

  return (
    <div
      data-slot="tool-fallback-args"
      className={cn("aui-tool-fallback-args", className)}
      {...props}
    >
      <pre className="aui-tool-fallback-args-value bg-muted/50 text-foreground/90 rounded-md p-2.5 text-xs break-words whitespace-pre-wrap">
        {argsText}
      </pre>
    </div>
  );
}

const formatUnknownValue = (value: unknown, space?: number): string => {
  if (typeof value === "string") return value;

  try {
    if (value instanceof Error) return String(value);

    const json = JSON.stringify(value, null, space);
    if (json !== undefined) return json;
  } catch {}

  try {
    return String(value);
  } catch {
    return "[Unserializable value]";
  }
};

function ToolFallbackResult({
  result,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  result?: unknown;
}) {
  if (result === undefined) return null;

  return (
    <div
      data-slot="tool-fallback-result"
      className={cn("aui-tool-fallback-result", className)}
      {...props}
    >
      <p className="aui-tool-fallback-result-header text-muted-foreground text-xs font-medium">
        结果
      </p>
      <pre className="aui-tool-fallback-result-content bg-muted/50 text-foreground/90 mt-1 rounded-md p-2.5 text-xs break-words whitespace-pre-wrap">
        {formatUnknownValue(result, 2)}
      </pre>
    </div>
  );
}

function extractToolErrorText(
  status: ToolCallMessagePartStatus | undefined,
  result: unknown,
): string {
  if (status?.type === "incomplete" && status.error !== undefined && status.error !== null) {
    const text = formatUnknownValue(status.error).trim();
    if (text) return text;
  }
  const parsed = parseJsonObject(result);
  if (parsed) {
    if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
    if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
  }
  if (typeof result === "string" && result.trim()) {
    return result.trim();
  }
  return "工具执行失败，请稍后重试。";
}

function ToolFallbackError({
  status,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  status?: ToolCallMessagePartStatus;
}) {
  if (status?.type !== "incomplete") return null;

  const error = status.error;
  const errorText = error === undefined || error === null ? null : formatUnknownValue(error);

  if (!errorText) return null;

  const isCancelled = status.reason === "cancelled";
  const headerText = isCancelled ? "已停止原因" : "失败原因";

  return (
    <div
      data-slot="tool-fallback-error"
      role="alert"
      className={cn(
        "aui-tool-fallback-error border-destructive/20 bg-destructive/5 rounded-md border px-3 py-2 text-xs",
        className,
      )}
      {...props}
    >
      <p className="aui-tool-fallback-error-header text-destructive font-medium">{headerText}</p>
      <p className="aui-tool-fallback-error-reason text-destructive/90 mt-0.5 break-words whitespace-pre-line">
        {errorText}
      </p>
    </div>
  );
}

/** Secondary disclosure composed from the existing official tool detail elements. */
function ToolFallbackDetails({
  argsText,
  result,
}: {
  argsText?: string | undefined;
  result?: unknown;
}) {
  const { showTechDetails } = useToolTechDetailsPreference();
  const [detailsOpen, setDetailsOpen] = useState(false);
  if (!argsText && result === undefined) return null;
  const hideDetailsVisually = !showTechDetails && !detailsOpen;
  return (
    <Collapsible
      data-slot="tool-technical-details"
      open={detailsOpen}
      onOpenChange={setDetailsOpen}
      className={cn("space-y-2", hideDetailsVisually && "h-px overflow-hidden opacity-0")}
    >
      <CollapsibleTrigger
        className={cn(
          "group/technical text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex items-center gap-1.5 rounded py-1 text-xs outline-none focus-visible:ring-2",
          hideDetailsVisually && "h-px w-full overflow-hidden py-0",
        )}
      >
        <CodeIcon aria-hidden="true" className="size-3" />
        技术详情
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3 transition-transform group-data-[state=open]/technical:rotate-180 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2">
        {argsText && <ToolFallbackArgs argsText={argsText} />}
        <ToolFallbackResult result={result} />
      </CollapsibleContent>
    </Collapsible>
  );
}

const APPROVED_RESULT = "Approved by user";
const DENIED_RESULT = "User denied tool execution";

const APPROVAL_OPTION_DEFAULT_LABELS: Record<string, string> = {
  "allow-once": "确认执行",
  "allow-always": "始终允许",
  "reject-once": "拒绝",
  "reject-always": "始终拒绝",
};

const isKnownKind = (kind: string) => Object.hasOwn(APPROVAL_OPTION_DEFAULT_LABELS, kind);

const isAllowKind = (kind: string) => kind === "allow-once" || kind === "allow-always";

const approvalOptionLabel = (option: ToolApprovalOption) =>
  option.label ??
  (isKnownKind(option.kind) ? APPROVAL_OPTION_DEFAULT_LABELS[option.kind] : undefined) ??
  option.id;

/**
 * A request that declares how it wants to be presented is asking a question,
 * not gating an action, so a refusal is not one of the answers it accepts
 * unless the request declares itself dismissible.
 */
const isQuestion = (approval: ToolCallMessagePart["approval"]) =>
  approval?.display === "select" ||
  approval?.display === "text" ||
  approval?.display === "questions";

const questionAcceptsText = (question: ToolApprovalQuestion) =>
  !question.options?.length || question.allowFreeform === true;

const answerLabels = (question: ToolApprovalQuestion, answer: ToolApprovalAnswer | undefined) => [
  ...(answer?.optionIds ?? []).map(
    (id) => question.options?.find((option) => option.id === id)?.label ?? id,
  ),
  ...(answer?.text?.trim() ? [answer.text] : []),
];

const isSettled = (approval: ToolCallMessagePart["approval"]) =>
  approval != null && (approval.approved !== undefined || approval.resolution !== undefined);

type ApprovalReceipt = {
  outcome: "allowed" | "refused" | "closed";
  label: string;
  option?: string | undefined;
};

/**
 * A settled request reads as a past-tense record of what happened to it, so
 * scrolling back never shows a live control for a decision already made.
 */
const approvalReceipt = (
  approval: NonNullable<ToolCallMessagePart["approval"]>,
): ApprovalReceipt => {
  if (approval.resolution !== undefined)
    return {
      outcome: "closed",
      label: approval.resolution === "cancelled" ? "确认已取消" : "确认已过期",
    };

  const chosen =
    approval.optionId === undefined
      ? undefined
      : approval.options?.find((option) => option.id === approval.optionId);
  const option =
    chosen !== undefined
      ? approvalOptionLabel(chosen)
      : approval.optionId === undefined
        ? undefined
        : approval.optionId;
  const answered = isQuestion(approval) || (chosen !== undefined && !isKnownKind(chosen.kind));
  const automatic = approval.isAutomatic ? "（自动）" : "";

  if (approval.approved)
    return {
      outcome: "allowed",
      label: `${answered ? "已回答" : "已确认执行"}${automatic}`,
      option,
    };
  return {
    outcome: "refused",
    label: `${answered ? "已忽略" : "已拒绝执行"}${automatic}`,
    option,
  };
};

const receiptIcons = {
  allowed: CheckIcon,
  refused: XCircleIcon,
  closed: CircleMinusIcon,
} satisfies Record<ApprovalReceipt["outcome"], React.ElementType>;

function ToolFallbackApprovalReceipt({
  approval,
  className,
  focusReceiptRef,
  receiptRef,
  ...props
}: React.ComponentPropsWithoutRef<"div"> & {
  approval: NonNullable<ToolCallMessagePart["approval"]>;
  focusReceiptRef: React.MutableRefObject<string | null | undefined>;
  receiptRef: React.MutableRefObject<HTMLDivElement | null>;
}) {
  useLayoutEffect(() => {
    const shouldFocus = focusReceiptRef.current === approval.id;
    focusReceiptRef.current = null;
    if (shouldFocus) receiptRef.current?.focus({ preventScroll: true });
  }, [approval.id, focusReceiptRef, receiptRef]);

  const receipt = approvalReceipt(approval);
  const Icon = receiptIcons[receipt.outcome];
  const notes = [
    ...new Set(
      [approval.text, approval.reason].filter(
        (value): value is string => typeof value === "string" && value !== "",
      ),
    ),
  ];

  return (
    <div
      ref={receiptRef}
      data-slot="tool-fallback-approval-receipt"
      data-outcome={receipt.outcome}
      tabIndex={-1}
      className={cn("aui-tool-fallback-approval-receipt flex flex-col gap-1.5 pt-1", className)}
      {...props}
    >
      {approval.prompt ? (
        <p className="aui-tool-fallback-approval-prompt text-muted-foreground whitespace-pre-line">
          {approval.prompt}
        </p>
      ) : null}
      <p className="aui-tool-fallback-approval-receipt-label flex items-center gap-1.5">
        <Icon aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
        <span className="font-medium">{receipt.label}</span>
        {receipt.option !== undefined ? (
          <span className="text-muted-foreground">· {receipt.option}</span>
        ) : null}
      </p>
      {approval.answers &&
        approval.questions?.map((question) => {
          const labels = answerLabels(
            question,
            approval.answers && Object.hasOwn(approval.answers, question.id)
              ? approval.answers[question.id]
              : undefined,
          );
          if (labels.length === 0) return null;
          return (
            <p
              key={question.id}
              className="aui-tool-fallback-approval-receipt-answer whitespace-pre-line"
            >
              <span className="text-muted-foreground">{question.header ?? question.prompt}</span> ·{" "}
              {labels.join(", ")}
            </p>
          );
        })}
      {notes.map((text) => (
        <p
          key={text}
          className="aui-tool-fallback-approval-receipt-note text-muted-foreground whitespace-pre-line"
        >
          {text}
        </p>
      ))}
    </div>
  );
}

function ToolFallbackApprovalQuestions({
  questions,
  dismissible,
  locked,
  onSend,
  onDismiss,
}: {
  questions: readonly ToolApprovalQuestion[];
  dismissible: boolean;
  locked: boolean;
  onSend: (answers: Record<string, ToolApprovalAnswer>) => void;
  onDismiss: () => void;
}) {
  const [selected, setSelected] = useState<ReadonlyMap<string, readonly string[]>>(() => new Map());
  const [typed, setTyped] = useState<ReadonlyMap<string, string>>(() => new Map());

  const toggle = (question: ToolApprovalQuestion, optionId: string) =>
    setSelected((current) => {
      const chosen = current.get(question.id) ?? [];
      const next = chosen.includes(optionId)
        ? chosen.filter((id) => id !== optionId)
        : question.multiple
          ? [...chosen, optionId]
          : [optionId];
      return new Map(current).set(question.id, next);
    });

  const answerOf = (question: ToolApprovalQuestion): ToolApprovalAnswer => {
    const optionIds = selected.get(question.id) ?? [];
    const draft = typed.get(question.id);
    const text = draft?.trim() ? draft : undefined;
    return {
      ...(optionIds.length > 0 && { optionIds }),
      ...(text !== undefined && { text }),
    };
  };

  const complete =
    questions.length > 0 &&
    questions.every((question) => {
      const answer = answerOf(question);
      return answer.optionIds !== undefined || answer.text !== undefined;
    });

  const send = () => {
    if (locked || !complete) return;
    onSend(Object.fromEntries(questions.map((question) => [question.id, answerOf(question)])));
  };

  return (
    <>
      {questions.map((question) => {
        const chosen = selected.get(question.id) ?? [];
        const described = question.options?.some((option) => option.description) ?? false;
        return (
          <div
            key={question.id}
            role="group"
            aria-label={question.prompt}
            data-slot="tool-fallback-approval-question"
            className="aui-tool-fallback-approval-question flex flex-col gap-2"
          >
            <p className="aui-tool-fallback-approval-question-prompt text-foreground whitespace-pre-line">
              {question.header ? (
                <span className="text-muted-foreground me-1.5 text-xs font-medium uppercase">
                  {question.header}
                </span>
              ) : null}
              {question.prompt}
            </p>
            {question.options && question.options.length > 0 ? (
              <div
                className={cn(
                  "flex gap-2",
                  described ? "flex-col items-stretch" : "flex-wrap items-center",
                )}
              >
                {question.options.map((option) => {
                  const pressed = chosen.includes(option.id);
                  return (
                    <Button
                      key={option.id}
                      size="sm"
                      variant={pressed ? "default" : "outline"}
                      className={cn(
                        pressable,
                        described &&
                          "h-auto flex-col items-start gap-0.5 py-2 text-start whitespace-normal",
                      )}
                      aria-pressed={pressed}
                      onClick={() => toggle(question, option.id)}
                      disabled={locked}
                    >
                      <span>{option.label}</span>
                      {option.description ? (
                        <span className="text-xs font-normal opacity-80">{option.description}</span>
                      ) : null}
                    </Button>
                  );
                })}
              </div>
            ) : null}
            {questionAcceptsText(question) ? (
              <Textarea
                value={typed.get(question.id) ?? ""}
                onChange={(event) =>
                  setTyped((current) => new Map(current).set(question.id, event.target.value))
                }
                disabled={locked}
                aria-label={question.prompt}
                placeholder={question.options?.length ? "Or type an answer" : "Type your answer"}
              />
            ) : null}
          </div>
        );
      })}
      <div className="flex items-center gap-2">
        <Button size="sm" className={pressable} onClick={send} disabled={locked || !complete}>
          Send
        </Button>
        {dismissible ? (
          <Button
            size="sm"
            variant="outline"
            className={pressable}
            onClick={onDismiss}
            disabled={locked}
          >
            Dismiss
          </Button>
        ) : null}
      </div>
    </>
  );
}

const offersInterruptAction = (
  status: ToolCallMessagePartStatus | undefined,
  approval: ToolCallMessagePart["approval"],
  interrupt: ToolCallMessagePart["interrupt"],
) =>
  status?.type !== "requires-action" ||
  status.reason !== "interrupt" ||
  approval != null ||
  interrupt != null;

type ToolFallbackApprovalProps = React.ComponentPropsWithoutRef<"div"> &
  Partial<
    Pick<ToolCallMessagePartProps, "addResult" | "resume" | "respondToApproval" | "status">
  > & {
    interrupt?: ToolCallMessagePart["interrupt"];
    approval?: ToolCallMessagePart["approval"];
  };

const ToolFallbackApproval = forwardRef<HTMLDivElement, ToolFallbackApprovalProps>(
  function ToolFallbackApproval(props, ref) {
    const carryFocusRef = useRef(false);
    return (
      <ToolFallbackApprovalImpl
        key={props.approval?.id}
        carryFocusRef={carryFocusRef}
        forwardedRef={ref}
        {...props}
      />
    );
  },
);

function ToolFallbackApprovalImpl({
  className,
  forwardedRef,
  carryFocusRef,
  addResult,
  resume,
  interrupt,
  approval,
  respondToApproval,
  status,
  ...props
}: Omit<ToolFallbackApprovalProps, "ref"> & {
  forwardedRef: React.ForwardedRef<HTMLDivElement>;
  carryFocusRef: React.MutableRefObject<boolean>;
}) {
  const [submitted, setSubmitted] = useState(false);
  const voiceActive = useAuiState((s) => s.thread.voice !== undefined);
  const canAnswer = useAuiState((s) => s.thread.capabilities.answerToolCall);
  const locked = submitted || voiceActive;
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const isRequiresAction = status?.type === "requires-action";
  const [prevRequiresAction, setPrevRequiresAction] = useState(isRequiresAction);
  const [attempt, setAttempt] = useState(0);
  const attemptRef = useRef(attempt);
  useLayoutEffect(() => {
    attemptRef.current = attempt;
  }, [attempt]);
  if (isRequiresAction !== prevRequiresAction) {
    setPrevRequiresAction(isRequiresAction);
    if (isRequiresAction) {
      setSubmitted(false);
      setConfirmingId(null);
      setAnswer("");
      setError(null);
      setAttempt(attempt + 1);
    }
  }
  const pendingGroupRef = useRef<HTMLDivElement | null>(null);
  const receiptRef = useRef<HTMLDivElement | null>(null);
  const focusReceiptRef = useRef<string | null | undefined>(null);
  useLayoutEffect(() => {
    if (carryFocusRef.current) {
      carryFocusRef.current = false;
      pendingGroupRef.current?.focus({ preventScroll: true });
    }
    return () => {
      // The focus target may change to the receipt before cleanup. Read the latest target.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const element = pendingGroupRef.current ?? receiptRef.current;
      carryFocusRef.current = element?.contains(element.ownerDocument.activeElement) ?? false;
    };
  }, [carryFocusRef]);
  useImperativeHandle<HTMLDivElement | null, HTMLDivElement | null>(
    forwardedRef,
    () => pendingGroupRef.current ?? receiptRef.current,
  );
  const setPendingGroup = useCallback(
    (element: HTMLDivElement | null) => {
      const group = pendingGroupRef.current;
      focusReceiptRef.current =
        !element && group?.contains(group.ownerDocument.activeElement) ? approval?.id : null;
      pendingGroupRef.current = element;
    },
    [approval?.id],
  );
  const hidePendingApproval =
    approval != null &&
    !isSettled(approval) &&
    status !== undefined &&
    status.type !== "requires-action" &&
    !(submitted && status.type === "running");
  useLayoutEffect(() => {
    if (hidePendingApproval) focusReceiptRef.current = null;
  }, [hidePendingApproval]);
  const focusPendingGroup = () => {
    const group = pendingGroupRef.current;
    if (group?.contains(group.ownerDocument.activeElement)) {
      group.focus({ preventScroll: true });
    }
  };

  if (approval != null && isSettled(approval))
    return (
      <ToolFallbackApprovalReceipt
        approval={approval}
        receiptRef={receiptRef}
        focusReceiptRef={focusReceiptRef}
        className={className}
        {...props}
      />
    );

  if (hidePendingApproval || !offersInterruptAction(status, approval, interrupt)) return null;

  const promptText = approval?.prompt ? (
    <p className="aui-tool-fallback-approval-prompt text-foreground whitespace-pre-line">
      {approval.prompt}
    </p>
  ) : null;

  if (!canAnswer)
    return (
      promptText && (
        <div
          data-slot="tool-fallback-approval"
          tabIndex={-1}
          className={cn("aui-tool-fallback-approval flex flex-col gap-2 pt-1", className)}
          {...props}
          ref={setPendingGroup}
        >
          {promptText}
        </div>
      )
    );

  // A declared option list is a host constraint: the kit never adds an
  // approval path beyond it, and preserves a refusal path only where the
  // request is an action the user may refuse.
  const declaredOptions = respondToApproval ? approval?.options : undefined;
  const acceptsText =
    approval != null && respondToApproval != null && toolApprovalAcceptsText(approval);

  // A refused response leaves the request open, so the controls come back
  // rather than staying spent on a decision the runtime never recorded.
  const submit = (send: () => Promise<void> | void) => {
    focusPendingGroup();
    setSubmitted(true);
    setConfirmingId(null);
    setError(null);
    void (async () => {
      try {
        await send();
      } catch (sendError) {
        if (attemptRef.current !== attempt) return;
        setSubmitted(false);
        setError(sendError instanceof Error ? sendError.message : String(sendError));
      }
    })();
  };

  const respond = (approved: boolean) => {
    if (locked) return;
    if (approval != null && approval.approved === undefined && respondToApproval) {
      submit(() => respondToApproval({ approved, ...typedNote() }));
    } else if (interrupt) {
      submit(() => resume?.({ approved }));
    } else if (status?.type === "requires-action" && status.reason === "interrupt") {
      return;
    } else {
      submit(() => addResult?.(approved ? APPROVED_RESULT : DENIED_RESULT));
    }
  };

  const respondWithOption = (option: ToolApprovalOption) => {
    if (locked) return;
    // A custom kind has no decision class for the runtime to derive, and
    // responding without one throws; picking a declared option is an answer,
    // so it resolves as approved.
    submit(() =>
      respondToApproval?.(
        isKnownKind(option.kind)
          ? { optionId: option.id, ...typedNote() }
          : { optionId: option.id, approved: true, ...typedNote() },
      ),
    );
  };

  const typedNote = () => (answer.trim() ? { text: answer } : {});

  // The kit does not validate an answer the request never constrained: a host
  // that cannot record an empty one rejects it, which reopens the controls.
  const submitAnswer = () => {
    if (locked) return;
    submit(() => respondToApproval?.({ text: answer }));
  };

  // A dismissal is no answer at all, so a typed draft does not travel with it.
  const dismiss = () => {
    if (locked) return;
    submit(() => respondToApproval?.({ approved: false }));
  };

  const handleOption = (option: ToolApprovalOption) => {
    if (option.confirm) {
      focusPendingGroup();
      setConfirmingId(option.id);
    } else {
      respondWithOption(option);
    }
  };

  const confirming =
    confirmingId != null ? declaredOptions?.find((o) => o.id === confirmingId) : undefined;

  const question = isQuestion(approval);
  const dismissible = question && respondToApproval != null && approval?.dismissible === true;

  const dismissButton = dismissible ? (
    <Button size="sm" variant="outline" className={pressable} onClick={dismiss} disabled={locked}>
      Dismiss
    </Button>
  ) : null;

  const errorText = error ? (
    <p
      role="alert"
      className="aui-tool-fallback-approval-error text-destructive text-xs whitespace-pre-line"
    >
      {error}
    </p>
  ) : null;

  const answerField = acceptsText ? (
    <div className="aui-tool-fallback-approval-answer flex flex-col items-start gap-2">
      <Textarea
        value={answer}
        onChange={(event) => setAnswer(event.target.value)}
        disabled={locked}
        aria-label={question ? (approval?.prompt ?? "回答") : "确认备注"}
        placeholder={question ? "请输入回答" : "补充确认备注（可选）"}
      />
      {question && (
        <div className="flex items-center gap-2">
          <Button size="sm" className={pressable} onClick={submitAnswer} disabled={locked}>
            发送
          </Button>
          {dismissButton}
        </div>
      )}
    </div>
  ) : null;

  if (approval?.display === "questions" && respondToApproval) {
    return (
      <div
        data-slot="tool-fallback-approval"
        tabIndex={-1}
        className={cn("aui-tool-fallback-approval flex flex-col gap-3 pt-1", className)}
        {...props}
        ref={setPendingGroup}
      >
        {promptText}
        <ToolFallbackApprovalQuestions
          questions={approval.questions ?? []}
          dismissible={approval.dismissible === true}
          locked={locked}
          onSend={(answers) => submit(() => respondToApproval({ answers }))}
          onDismiss={dismiss}
        />
        {errorText}
      </div>
    );
  }

  if (confirming) {
    const confirmMeta = typeof confirming.confirm === "object" ? confirming.confirm : undefined;
    const confirmDescription = confirmMeta?.description ?? confirming.description;
    return (
      <div
        data-slot="tool-fallback-approval-confirm"
        tabIndex={-1}
        className={cn("aui-tool-fallback-approval-confirm flex flex-col gap-2 pt-1", className)}
        {...props}
        ref={setPendingGroup}
      >
        <p className="aui-tool-fallback-approval-confirm-title font-semibold">
          {confirmMeta?.title ?? `${approvalOptionLabel(confirming)}?`}
        </p>
        {confirmDescription && (
          <p className="aui-tool-fallback-approval-confirm-description text-muted-foreground whitespace-pre-line">
            {confirmDescription}
          </p>
        )}
        {confirming.grants && confirming.grants.length > 0 && (
          <ul className="aui-tool-fallback-approval-confirm-grants flex flex-col gap-1">
            {confirming.grants.map((grant) => (
              <li key={grant}>
                <code className="aui-tool-fallback-approval-confirm-grant bg-muted rounded px-1.5 py-0.5 text-xs">
                  {grant}
                </code>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            className={pressable}
            onClick={() => respondWithOption(confirming)}
            disabled={locked}
          >
            Confirm
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={pressable}
            onClick={() => {
              focusPendingGroup();
              setConfirmingId(null);
            }}
            disabled={locked}
          >
            Back
          </Button>
        </div>
      </div>
    );
  }

  if (declaredOptions && declaredOptions.length > 0) {
    const allowOptions = declaredOptions.filter((o) => isAllowKind(o.kind));
    const customOptions = declaredOptions.filter((o) => !isKnownKind(o.kind));
    const rejectOptions = declaredOptions.filter(
      (o) => isKnownKind(o.kind) && !isAllowKind(o.kind),
    );
    return (
      <div
        data-slot="tool-fallback-approval"
        tabIndex={-1}
        className={cn("aui-tool-fallback-approval flex flex-col gap-2 pt-1", className)}
        {...props}
        ref={setPendingGroup}
      >
        {promptText}
        <div className="flex flex-wrap items-center gap-2">
          {[...allowOptions, ...customOptions, ...rejectOptions].map((option) => (
            <Button
              key={option.id}
              size="sm"
              variant={option === allowOptions[0] ? "default" : "outline"}
              className={pressable}
              onClick={() => handleOption(option)}
              disabled={locked}
            >
              {approvalOptionLabel(option)}
            </Button>
          ))}
          {rejectOptions.length === 0 && !question && (
            <Button
              size="sm"
              variant="outline"
              className={pressable}
              onClick={() => respond(false)}
              disabled={locked}
            >
              拒绝
            </Button>
          )}
          {!acceptsText && dismissButton}
        </div>
        {answerField}
        {errorText}
      </div>
    );
  }

  // A question carries no decision to fabricate, so it renders only what the
  // request declared, even when that leaves nothing to act on here.
  if (question) {
    return (
      <div
        data-slot="tool-fallback-approval"
        tabIndex={-1}
        className={cn("aui-tool-fallback-approval flex flex-col gap-2 pt-1", className)}
        {...props}
        ref={setPendingGroup}
      >
        {promptText}
        {answerField}
        {!acceptsText && dismissButton && (
          <div className="flex items-center gap-2">{dismissButton}</div>
        )}
        {errorText}
      </div>
    );
  }

  return (
    <div
      data-slot="tool-fallback-approval"
      tabIndex={-1}
      className={cn("aui-tool-fallback-approval flex flex-col gap-2 pt-1", className)}
      {...props}
      ref={setPendingGroup}
    >
      {promptText}
      <div className="flex items-center gap-2">
        <Button size="sm" className={pressable} onClick={() => respond(true)} disabled={locked}>
          确认执行
        </Button>
        <Button
          size="sm"
          variant="outline"
          className={pressable}
          onClick={() => respond(false)}
          disabled={locked}
        >
          拒绝
        </Button>
      </div>
      {answerField}
      {errorText}
    </div>
  );
}

const ToolFallbackImpl: ToolCallMessagePartComponent = ({
  toolName,
  args,
  argsText,
  artifact,
  result,
  status,
  isError,
  responseDeliveryStatus,
  addResult,
  resume,
  interrupt,
  approval,
  respondToApproval,
}) => {
  // The runtime's part status says whether delivery finished. A delivered
  // error still has status "complete"; render the tool's execution outcome.
  const toolEvent = artifact as
    | {
        eapToolEvent?: string;
        durationMs?: number;
        category?: "tool" | "skill";
        displayName?: string;
        icon?: string;
        skillPath?: string;
        sources?: KnowledgeSource[];
        webSources?: WebSource[];
      }
    | undefined;
  const isCancelled =
    toolEvent?.eapToolEvent === "tool.cancelled" ||
    (status?.type === "incomplete" && status.reason === "cancelled");
  const isUnfinished = toolEvent?.eapToolEvent === "tool.started" && status?.type === "complete";
  const visibleResult = isUnfinished ? "运行已结束，未收到工具的完成结果。" : result;
  const errorMessage =
    isError && !isUnfinished && !isCancelled
      ? extractToolErrorText(status, visibleResult)
      : undefined;
  const displayStatus = isCancelled
    ? ({ type: "incomplete", reason: "cancelled" } as const)
    : isError || isUnfinished
      ? ({
          type: "incomplete",
          reason: "error",
          ...(errorMessage ? { error: errorMessage } : {}),
        } as const)
      : status;
  const isRequiresAction = status?.type === "requires-action";
  const isWebTool = toolName === "web_search" || toolName === "web_fetch";
  const shouldRenderApproval =
    approval != null || (isRequiresAction && offersInterruptAction(status, approval, interrupt));

  const [open, setOpen] = useState(isRequiresAction);
  const [prevRequiresAction, setPrevRequiresAction] = useState(isRequiresAction);
  if (isRequiresAction !== prevRequiresAction) {
    setPrevRequiresAction(isRequiresAction);
    if (isRequiresAction) setOpen(true);
  }
  const approvalHadFocusRef = useRef(false);
  const approvalElementRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useLayoutEffect(() => {
    const focusedElement = approvalElementRef.current;
    if (
      !focusedElement ||
      focusedElement.isConnected ||
      isRequiresAction ||
      !approvalHadFocusRef.current
    ) {
      return;
    }

    const shouldFocusTrigger = approval == null || !isSettled(approval);
    approvalHadFocusRef.current = false;
    const { activeElement, body } = focusedElement.ownerDocument;
    if (shouldFocusTrigger && (activeElement == null || activeElement === body)) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [approval, isRequiresAction, status?.type]);

  return (
    <ToolFallbackRoot open={open} onOpenChange={setOpen}>
      <ToolFallbackTrigger
        toolName={toolName}
        category={toolEvent?.category}
        displayName={toolEvent?.displayName}
        icon={toolEvent?.icon}
        skillPath={toolEvent?.skillPath}
        args={args}
        result={visibleResult}
        durationMs={toolEvent?.durationMs}
        sourcesCount={toolEvent?.sources?.length ?? toolEvent?.webSources?.length}
        status={displayStatus}
        responseDeliveryStatus={responseDeliveryStatus}
      />
      <ToolFallbackContent>
        <ToolFallbackError status={displayStatus} />
        {isUnfinished && <p className="text-muted-foreground text-sm">{String(visibleResult)}</p>}
        {isCancelled && <p className="text-muted-foreground text-sm">工具执行已停止。</p>}
        {toolEvent?.sources && toolEvent.sources.length > 0 ? (
          <KnowledgeToolSourcesList sources={toolEvent.sources} />
        ) : (
          toolName === "knowledge_search" &&
          !isError &&
          !isCancelled &&
          !isUnfinished &&
          status?.type === "complete" && (
            <p className="text-muted-foreground text-xs">未检索到相关知识片段。</p>
          )
        )}
        {isWebTool &&
          !isError &&
          !isCancelled &&
          displayStatus?.type !== "incomplete" &&
          (toolName === "web_search" ? (
            <WebSearch
              query={typeof args.query === "string" ? args.query : ""}
              results={(toolEvent?.webSources ?? []).map((source) => ({
                title: source.title,
                domain: hostOf(source.url) ?? source.site_name ?? "",
                source,
              }))}
              visibleResults={toolEvent?.webSources?.length ?? 0}
              searching={status?.type === "running"}
              cycle={0}
            />
          ) : (
            <WebSourceLinks sources={toolEvent?.webSources ?? []} />
          ))}
        {shouldRenderApproval && <ToolFallbackArgs argsText={argsText} />}
        {shouldRenderApproval && (
          <ToolFallbackApproval
            addResult={addResult}
            resume={resume}
            interrupt={interrupt}
            approval={approval}
            respondToApproval={respondToApproval}
            status={status}
            onFocusCapture={(event) => {
              const root = event.currentTarget.closest('[data-slot="tool-fallback-root"]');
              triggerRef.current =
                root?.querySelector<HTMLButtonElement>('[data-slot="tool-fallback-trigger"]') ??
                null;
              approvalElementRef.current = event.currentTarget;
              approvalHadFocusRef.current = true;
            }}
            onBlurCapture={(event) => {
              const relatedTarget = event.relatedTarget;
              const stillFocused = relatedTarget
                ? event.currentTarget.contains(relatedTarget as Node)
                : event.currentTarget.contains(event.currentTarget.ownerDocument.activeElement);
              if (!stillFocused) approvalHadFocusRef.current = false;
            }}
          />
        )}
        <ToolFallbackDetails
          argsText={shouldRenderApproval ? undefined : argsText}
          result={visibleResult}
        />
      </ToolFallbackContent>
    </ToolFallbackRoot>
  );
};

const ToolFallback = memo(ToolFallbackImpl) as unknown as ToolCallMessagePartComponent & {
  Root: typeof ToolFallbackRoot;
  Trigger: typeof ToolFallbackTrigger;
  Content: typeof ToolFallbackContent;
  Args: typeof ToolFallbackArgs;
  Result: typeof ToolFallbackResult;
  Error: typeof ToolFallbackError;
  Approval: typeof ToolFallbackApproval;
  Details: typeof ToolFallbackDetails;
};

ToolFallback.displayName = "ToolFallback";
ToolFallback.Root = ToolFallbackRoot;
ToolFallback.Trigger = ToolFallbackTrigger;
ToolFallback.Content = ToolFallbackContent;
ToolFallback.Args = ToolFallbackArgs;
ToolFallback.Result = ToolFallbackResult;
ToolFallback.Error = ToolFallbackError;
ToolFallback.Approval = ToolFallbackApproval;
ToolFallback.Details = ToolFallbackDetails;

export {
  formatUnknownValue,
  offersInterruptAction,
  ToolFallback,
  ToolFallbackRoot,
  ToolFallbackTrigger,
  ToolFallbackContent,
  ToolFallbackArgs,
  ToolFallbackResult,
  ToolFallbackError,
  ToolFallbackApproval,
};
