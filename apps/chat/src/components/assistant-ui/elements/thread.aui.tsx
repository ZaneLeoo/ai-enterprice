"use client";

import {
  ComposerAddAttachment,
  ComposerAttachments,
  UserMessageAttachments,
} from "./attachment.aui";
import { File, getFileHref } from "./file";
import { ThreadFollowupSuggestions } from "./follow-up-suggestions.aui";
import { Image } from "./image";
import { MarkdownText } from "./markdown-text";
import { MessageSources } from "./knowledge-sources";
import { WebSourceIcon } from "./web-search";
import { webSourceFromPart } from "../../../webSources";
import { hostOf } from "../utils/href";
import { formatElapsedZh } from "../utils/task";
import { isRenderablePresentToolCall } from "./present-schema";
import { isRenderableSandboxToolCall } from "./sandbox-tool.aui";
import { isRenderableWorkOrderToolCall } from "./work-order-schema";
import { officeJobId } from "./office-tool.aui";
import { OfficeJobsProvider } from "../../../OfficeJobsProvider";
import { terminalOfficeJobs, useOfficeJobs } from "../../../officeJobs";
import {
  Reasoning,
  ReasoningContent,
  ReasoningRoot,
  ReasoningText,
  ReasoningTrigger,
} from "./reasoning.aui";
import { RunActivity, type RunActivityEntry, type RunActivityStatus } from "./run-activity";
import { paper } from "./surfaces";
import { ToolFallback } from "./tool-fallback.aui";
import { ToolGroupContent, ToolGroupRoot, ToolGroupTrigger } from "./tool-group.aui";
import { TooltipIconButton } from "./tooltip-icon-button";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { cn } from "../../../lib/utils";
import type { ActivityPresentation } from "../../../transcript";
import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  AuiIf,
  type AssistantState,
  type PartState,
  type MessageStatus,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  groupPartByType,
  MessagePrimitive,
  SuggestionPrimitive,
  ThreadPrimitive,
  type FileMessagePartComponent,
  type ImageMessagePartComponent,
  type TextMessagePartComponent,
  type ToolCallMessagePartComponent,
  useAuiState,
  useScrollLock,
} from "@assistant-ui/react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  AudioLinesIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  MicIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PhoneIcon,
  RefreshCwIcon,
  SquareIcon,
  PlayIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
} from "lucide-react";
import {
  createContext,
  useContext,
  useCallback,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ComponentProps,
  type FC,
  type PropsWithChildren,
} from "react";

const activityPartComponents = {
  Text: MarkdownText,
  Reasoning,
  File: (part: ComponentProps<FileMessagePartComponent>) => <MessageFile {...part} />,
  Image,
  tools: { Fallback: ToolFallback },
};

function activityStatus(status: MessageStatus): RunActivityStatus {
  if (status.type !== "incomplete") return status.type;
  if (status.reason === "cancelled" || status.reason === "error") return status.reason;
  return "incomplete";
}

function activityStatusLabel(status: RunActivityStatus, toolCount: number) {
  const count = toolCount ? ` · ${toolCount} 次工具调用` : "";
  if (status === "running") return "执行中";
  if (status === "requires-action") return "等待你的处理";
  if (status === "complete") return `已完成${count}`;
  if (status === "cancelled") return `已停止${count}`;
  if (status === "error") return `执行失败${count}`;
  return `未完成${count}`;
}

function activityPartId(part: PartState) {
  if (part.type === "tool-call") return `tool-call:${part.toolCallId}`;
  if ((part.type === "text" || part.type === "reasoning") && part.id)
    return `${part.type}:${part.id}`;
  return undefined;
}

function needsAttention(part: PartState) {
  return (
    part.type === "tool-call" &&
    (part.toolName === "ask_user_question" ||
      part.status.type === "requires-action" ||
      (part.approval && !part.approval.isAutomatic) ||
      part.interrupt)
  );
}

export type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;

const DefaultToolGroup: FC<PropsWithChildren<{ group: ThreadGroupPart }>> = ({
  group,
  children,
}) => {
  const [open, setOpen] = useState(false);

  return (
    <ToolGroupRoot
      variant="ghost"
      open={open || group.counts.requiresAction > 0}
      onOpenChange={setOpen}
    >
      <ToolGroupTrigger count={group.indices.length} active={group.status.type === "running"} />
      <ToolGroupContent>{children}</ToolGroupContent>
    </ToolGroupRoot>
  );
};

const shouldShowComposerResume = (s: AssistantState) =>
  !!s.thread.canResume && s.composer.type === "thread" && s.composer.isEmpty;

const reasoningDuration = (timing: ThreadGroupPart["timing"]) =>
  timing?.completedAt === undefined
    ? undefined
    : Math.round((timing.completedAt - timing.startedAt) / 1000);

/**
 * Optional component overrides for the thread. `AssistantMessage` and
 * `Welcome` replace whole sections; the remaining slots override how the
 * assistant message renders tool calls and part groups. Tool UIs registered
 * by name (toolkit `render`, `useAssistantDataUI`) take precedence over
 * `ToolFallback`. When `TaskGroup` is set, tool calls that carry a nested
 * conversation and have no registered UI render through it instead of the
 * tool group; without it they render like any other tool call.
 * `ComposerExtra` renders in the composer's action row beside the attach
 * button. EAP's `ComposerPanel` wraps the complete composer and suggestions
 * inside the official ViewportFooter, allowing a pending question to replace them.
 */
export type ThreadComponents = {
  AssistantMessage?: ComponentType | undefined;
  Welcome?: ComponentType | undefined;
  ToolFallback?: ToolCallMessagePartComponent | undefined;
  ToolGroup?: ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>> | undefined;
  ReasoningGroup?: ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>> | undefined;
  TaskGroup?: ComponentType<{ group: ThreadGroupPart }> | undefined;
  ComposerExtra?: ComponentType | undefined;
  ComposerEnd?: ComponentType | undefined;
  ComposerBelow?: ComponentType | undefined;
  ComposerPanel?: ComponentType<PropsWithChildren> | undefined;
  /** Run-level notice rendered inside the viewport footer, above the composer. */
  ThreadNotice?: ComponentType | undefined;
  /** Optional content rendered inline after a specific assistant message (e.g. context compaction boundary). */
  MessageAfter?: ComponentType<{ messageId: string; role: string }> | undefined;
  /** Optional content rendered at the top of the message group (e.g. fallback context summary banner). */
  ThreadTop?: ComponentType | undefined;
};

const messageGroupBy = groupPartByType({
  reasoning: ["group-chainOfThought", "group-reasoning"],
  "tool-call": ["group-chainOfThought", "group-tool"],
  "standalone-tool-call": [],
});

type ThreadGroupKey = "group-chainOfThought" | "group-reasoning" | "group-tool" | "group-task";

const TASK_GROUP_PATH: readonly ThreadGroupKey[] = ["group-chainOfThought", "group-task"];

const taskAwareGroupBy = (
  part: Parameters<typeof messageGroupBy>[0],
  context?: Parameters<typeof messageGroupBy>[1],
): readonly ThreadGroupKey[] => {
  const path = messageGroupBy(part, context);
  return part.type === "tool-call" &&
    part.messages !== undefined &&
    path.length > 0 &&
    !context?.toolUIs?.[part.toolName]?.length
    ? TASK_GROUP_PATH
    : path;
};

export type ThreadProps = {
  components?: ThreadComponents | undefined;
  autoFocus?: boolean | undefined;
};

const EMPTY_COMPONENTS: ThreadComponents = {};

const ThreadComponentsContext = createContext<ThreadComponents>(EMPTY_COMPONENTS);

// Startup exposes a loading placeholder thread; treat it as a new chat so
// the composer mounts centered. Loads after startup keep the docked layout.
const isNewChatView = (s: AssistantState) =>
  s.thread.messages.length === 0 && (!s.thread.isLoading || s.threads.isLoading);

// A switched thread that is still fetching its history: skeleton, not welcome.
const isHistoryLoadingView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  s.thread.isLoading &&
  !s.thread.isDisabled &&
  !s.threads.isLoading;

const ThreadHistorySkeleton: FC = () => (
  <div
    data-slot="aui_thread-history-skeleton"
    role="status"
    className="animate-in fade-in fill-mode-both flex flex-col gap-y-6 [animation-delay:150ms] [animation-duration:200ms]"
  >
    <span className="sr-only">正在恢复对话…</span>
    <Skeleton className="ml-auto h-9 w-2/5 rounded-xl motion-reduce:animate-none" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-11/12 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-4/5 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-3/5 motion-reduce:animate-none" />
    </div>
    <Skeleton className="ml-auto h-9 w-1/3 rounded-xl motion-reduce:animate-none" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-10/12 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-2/3 motion-reduce:animate-none" />
    </div>
  </div>
);

export const Thread: FC<ThreadProps> = ({ components = EMPTY_COMPONENTS, autoFocus = true }) => {
  const isEmpty = useAuiState(isNewChatView);

  return (
    <ThreadComponentsContext.Provider value={components}>
      <ThreadRoot isEmpty={isEmpty} autoFocus={autoFocus} />
    </ThreadComponentsContext.Provider>
  );
};

const ThreadRoot: FC<{ isEmpty: boolean; autoFocus: boolean }> = ({ isEmpty, autoFocus }) => {
  const {
    Welcome = ThreadWelcome,
    ComposerPanel = DefaultComposerPanel,
    ThreadNotice,
    ThreadTop,
  } = useContext(ThreadComponentsContext);

  return (
    <ThreadPrimitive.Root
      className="aui-root aui-thread-root bg-background @container flex h-full flex-col"
      style={{
        ["--thread-max-width" as string]: "48rem",
        ["--composer-bg" as string]: "color-mix(in oklab, var(--color-muted) 30%, transparent)",
        ["--composer-radius" as string]: "1rem",
        ["--composer-padding" as string]: "8px",
      }}
    >
      <ThreadPrimitive.Viewport
        turnAnchor="top"
        data-slot="aui_thread-viewport"
        className="relative flex flex-1 flex-col overflow-x-auto overflow-y-auto scroll-smooth"
      >
        <div
          className={cn(
            "mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-4 pt-4",
            isEmpty && "justify-center",
          )}
        >
          <AuiIf condition={isNewChatView}>
            <Welcome />
          </AuiIf>
          <AuiIf condition={isHistoryLoadingView}>
            <ThreadHistorySkeleton />
          </AuiIf>

          <ThreadLoadEarlier />

          <div data-slot="aui_message-group" className="mb-14 flex flex-col gap-y-6 empty:hidden">
            {ThreadTop && <ThreadTop />}
            <ThreadPrimitive.Messages>{() => <ThreadMessage />}</ThreadPrimitive.Messages>
          </div>

          <ThreadPrimitive.ViewportFooter
            className={cn(
              "aui-thread-viewport-footer bg-background flex flex-col gap-4 overflow-visible pb-4 md:pb-6",
              !isEmpty && "sticky bottom-0 mt-auto rounded-t-(--composer-radius)",
            )}
          >
            <ThreadScrollToBottom />
            {ThreadNotice && <ThreadNotice />}
            <ComposerPanel>
              <ThreadFollowupSuggestions />
              <Composer autoFocus={autoFocus} />
              <AuiIf condition={(s) => isNewChatView(s) && s.composer.isEmpty}>
                <ThreadSuggestions />
              </AuiIf>
            </ComposerPanel>
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
};

const DefaultComposerPanel: FC<PropsWithChildren> = ({ children }) => <>{children}</>;

const ThreadMessage: FC = () => {
  const { AssistantMessage: AssistantMessageComponent = AssistantMessage, MessageAfter } =
    useContext(ThreadComponentsContext);
  const messageId = useAuiState((s) => s.message.id);
  const role = useAuiState((s) => s.message.role);
  const isEditing = useAuiState((s) => s.message.composer.isEditing);
  const isSpoken = useAuiState((s) => s.message.metadata.modality === "voice");

  if (isEditing) return <EditComposer />;
  if (isSpoken) return <SpokenMessage />;
  if (role === "user") return <UserMessage />;
  if (!MessageAfter) return <AssistantMessageComponent />;
  return (
    <>
      <AssistantMessageComponent />
      <MessageAfter messageId={messageId} role={role} />
    </>
  );
};

type VoiceRunPosition = "single" | "start" | "middle" | "end";

const useVoiceRunPosition = (): VoiceRunPosition =>
  useAuiState((s) => {
    const before = s.thread.messages[s.message.index - 1]?.metadata.modality === "voice";
    const after = s.thread.messages[s.message.index + 1]?.metadata.modality === "voice";
    if (before) return after ? "middle" : "end";
    return after ? "start" : "single";
  });

const SpokenText: TextMessagePartComponent = ({ text }) => (
  <p className="aui-spoken-message-text m-0">{text}</p>
);

const SpokenMessage: FC = () => {
  const role = useAuiState((s) => s.message.role);
  const position = useVoiceRunPosition();
  const isSpeaking = useAuiState(
    (s) => s.message.role === "assistant" && s.message.status?.type === "running",
  );
  const opensExchange = position === "start" || position === "single";

  return (
    <MessagePrimitive.Root
      data-slot="aui_spoken-message-root"
      data-role={role}
      data-voice-run={position}
      className={cn(
        "aui-spoken-message bg-muted/40 mx-2 px-3 py-1.5 [contain-intrinsic-size:auto_48px] [content-visibility:auto]",
        position === "single" && "rounded-xl py-2",
        position === "start" && "rounded-t-xl pt-2",
        position === "middle" && "-mt-6",
        position === "end" && "-mt-6 rounded-b-xl pb-2",
      )}
    >
      {opensExchange && (
        <div
          data-slot="aui_spoken-exchange-header"
          className="text-muted-foreground mb-1.5 flex items-center gap-1.5 text-xs"
        >
          <PhoneIcon className="size-3" aria-hidden />
          <span>Voice conversation</span>
        </div>
      )}
      <div
        data-slot="aui_spoken-message-content"
        className="text-foreground flex items-start gap-2 text-sm leading-relaxed"
      >
        <span className="text-muted-foreground mt-1 shrink-0" aria-hidden>
          {role === "user" ? (
            <MicIcon className="size-3.5" />
          ) : (
            <AudioLinesIcon className="size-3.5" />
          )}
        </span>
        <span className="sr-only">{role === "user" ? "You said" : "Assistant said"}</span>
        <div className="min-w-0 flex-1 wrap-break-word">
          <MessagePrimitive.Parts components={{ Text: SpokenText }} />
          {isSpeaking && (
            <span
              data-slot="aui_spoken-message-indicator"
              role="status"
              className="text-muted-foreground ms-1 animate-pulse font-sans"
              aria-label="Assistant is speaking"
            >
              ●
            </span>
          )}
        </div>
        <SpokenActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

const SpokenActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="always"
      className="aui-spoken-action-bar text-muted-foreground flex shrink-0 gap-1"
    >
      <ActionBarPrimitive.Copy asChild>
        <TooltipIconButton tooltip="复制" className="size-6">
          <AuiIf condition={(s) => s.message.isCopied}>
            <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
          </AuiIf>
          <AuiIf condition={(s) => !s.message.isCopied}>
            <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
          </AuiIf>
        </TooltipIconButton>
      </ActionBarPrimitive.Copy>
    </ActionBarPrimitive.Root>
  );
};

const FOCUSABLE_SELECTOR =
  "a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1']):not([disabled])";

const nextFocusable = (start: Element) => {
  for (let element = start.nextElementSibling; element; element = element.nextElementSibling) {
    const target = element.matches(FOCUSABLE_SELECTOR)
      ? element
      : element.querySelector(FOCUSABLE_SELECTOR);
    if (target instanceof HTMLElement) return target;
  }
  return null;
};

const ThreadLoadEarlier: FC = () => {
  const visible = useAuiState((s) => s.thread.hasEarlier || s.thread.isLoadingEarlier);
  const loading = useAuiState((s) => s.thread.isLoadingEarlier);
  const slotRef = useRef<HTMLDivElement>(null);
  const focusedRef = useRef<Element | null>(null);

  // The last page removes the button; a keyboard user on it continues from the
  // next control in tab order rather than from the document body.
  useLayoutEffect(() => {
    const focused = focusedRef.current;
    const slot = slotRef.current;
    if (visible || !focused || focused.isConnected || !slot) return;
    focusedRef.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    nextFocusable(slot)?.focus();
  }, [visible]);

  return (
    <div
      ref={slotRef}
      className="contents"
      onFocus={(event) => {
        focusedRef.current = event.target;
      }}
    >
      <span role="status" className="sr-only">
        {loading ? "Loading earlier messages" : ""}
      </span>
      {visible && (
        <ThreadPrimitive.LoadEarlier asChild>
          <Button
            variant="ghost"
            size="sm"
            data-slot="aui_thread-load-earlier"
            className="aui-thread-load-earlier text-muted-foreground mb-6 self-center rounded-full"
          >
            <span className={cn(loading && "shimmer motion-reduce:animate-none")}>
              {loading ? "Loading earlier messages" : "Load earlier messages"}
            </span>
          </Button>
        </ThreadPrimitive.LoadEarlier>
      )}
    </div>
  );
};

const ThreadScrollToBottom: FC = () => {
  return (
    <ThreadPrimitive.ScrollToBottom asChild>
      <TooltipIconButton
        tooltip="滚动到最新消息"
        variant="outline"
        className="aui-thread-scroll-to-bottom dark:border-border dark:bg-background dark:hover:bg-accent absolute -top-12 z-10 self-center rounded-full p-4 disabled:invisible"
      >
        <ArrowDownIcon />
      </TooltipIconButton>
    </ThreadPrimitive.ScrollToBottom>
  );
};

const ThreadWelcome: FC = () => {
  return (
    <div className="aui-thread-welcome-root mb-6 flex flex-col gap-1.5 px-2">
      <h2 className="aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-2xl font-semibold tracking-tight duration-200">
        今天要处理哪件事？
      </h2>
      <p className="text-muted-foreground fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-sm duration-300">
        描述你手上的业务问题，或从下面的常用任务开始。
      </p>
    </div>
  );
};

const ThreadSuggestions: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestions grid w-full grid-cols-1 gap-2 sm:grid-cols-3">
      <ThreadPrimitive.Suggestions>{() => <ThreadSuggestionItem />}</ThreadPrimitive.Suggestions>
    </div>
  );
};

const ThreadSuggestionItem: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestion-display fade-in slide-in-from-bottom-2 animate-in fill-mode-both duration-200">
      <SuggestionPrimitive.Trigger send asChild>
        <button
          type="button"
          className={cn(
            paper,
            "aui-thread-welcome-suggestion group hover:bg-foreground/[0.03] hover:border-foreground/20 focus-visible:ring-ring/50 flex w-full flex-col gap-1 rounded-2xl px-3.5 py-3 text-start text-sm transition-all outline-none hover:-translate-y-px focus-visible:ring-1 active:scale-[0.98] motion-reduce:transition-none",
          )}
        >
          <div className="flex w-full items-center justify-between gap-2">
            <SuggestionPrimitive.Title className="aui-thread-welcome-suggestion-text-1 text-foreground truncate font-medium" />
            <span
              aria-hidden
              className="text-muted-foreground/60 group-hover:text-foreground font-mono text-xs transition-colors motion-reduce:transition-none"
            >
              {"→"}
            </span>
          </div>
          <SuggestionPrimitive.Description className="aui-thread-welcome-suggestion-text-2 text-muted-foreground truncate text-xs empty:hidden" />
        </button>
      </SuggestionPrimitive.Trigger>
    </div>
  );
};

const Composer: FC<{ autoFocus: boolean }> = ({ autoFocus }) => {
  const hasConversation = useAuiState((s) => s.thread.messages.length > 0);
  const { ComposerBelow } = useContext(ThreadComponentsContext);

  return (
    <ComposerPrimitive.Root className="aui-composer-root relative flex w-full flex-col">
      <ComposerPrimitive.AttachmentDropzone asChild>
        <div
          data-slot="aui_composer-shell"
          className="border-foreground/12 focus-within:border-foreground/25 focus-within:ring-foreground/[0.04] data-[dragging=true]:border-ring flex w-full cursor-text flex-col gap-2 rounded-(--composer-radius) border bg-(--composer-bg) p-(--composer-padding) shadow-xs transition-[border-color,box-shadow] focus-within:ring-4 data-[dragging=true]:border-dashed data-[dragging=true]:bg-[color-mix(in_oklab,var(--color-accent)_50%,var(--color-background))]"
        >
          <ComposerAttachments />
          <ComposerPrimitive.Input
            placeholder={hasConversation ? "继续追问…" : "输入你的问题…"}
            className="aui-composer-input caret-primary placeholder:text-muted-foreground/60 max-h-48 min-h-10 w-full resize-none bg-transparent px-2.5 py-1 text-base leading-6 outline-none"
            rows={1}
            maxLength={16000}
            autoFocus={autoFocus}
            enterKeyHint="send"
            aria-label="发送给工作助手"
          />
          <ComposerAction />
        </div>
      </ComposerPrimitive.AttachmentDropzone>
      {ComposerBelow && <ComposerBelow />}
    </ComposerPrimitive.Root>
  );
};

const ComposerAction: FC = () => {
  const { ComposerExtra, ComposerEnd } = useContext(ThreadComponentsContext);
  // The stop control only cancels the send while no run it could stop is going.
  const isSending = useAuiState(
    (s) =>
      s.composer.submission !== undefined && !(s.thread.isRunning && s.thread.capabilities.cancel),
  );

  return (
    <div className="aui-composer-action-wrapper relative flex flex-wrap items-center justify-between gap-y-1.5">
      {ComposerExtra ? (
        <div className="aui-composer-action-start flex items-center gap-1.5">
          <AuiIf condition={(s) => s.thread.capabilities.attachments}>
            <ComposerAddAttachment />
          </AuiIf>
          <ComposerExtra />
        </div>
      ) : (
        <AuiIf condition={(s) => s.thread.capabilities.attachments}>
          <ComposerAddAttachment />
        </AuiIf>
      )}
      <div className="ms-auto flex items-center gap-1.5">
        {ComposerEnd && <ComposerEnd />}
        <AuiIf condition={(s) => s.thread.capabilities.dictation}>
          <AuiIf condition={(s) => s.composer.dictation == null}>
            <ComposerPrimitive.Dictate asChild>
              <TooltipIconButton
                tooltip="Voice input"
                side="bottom"
                type="button"
                variant="ghost"
                size="icon"
                className="aui-composer-dictate text-muted-foreground hover:text-foreground size-7 rounded-full"
                aria-label="Start voice input"
              >
                <MicIcon className="aui-composer-dictate-icon size-4" />
              </TooltipIconButton>
            </ComposerPrimitive.Dictate>
          </AuiIf>
          <AuiIf condition={(s) => s.composer.dictation != null}>
            <ComposerPrimitive.StopDictation asChild>
              <TooltipIconButton
                tooltip="Stop dictation"
                side="bottom"
                type="button"
                variant="ghost"
                size="icon"
                className="aui-composer-stop-dictation text-destructive size-7 rounded-full"
                aria-label="Stop voice input"
              >
                <SquareIcon className="aui-composer-stop-dictation-icon size-3.5 animate-pulse fill-current" />
              </TooltipIconButton>
            </ComposerPrimitive.StopDictation>
          </AuiIf>
        </AuiIf>
        <AuiIf
          condition={(s) =>
            (!s.composer.canCancel ||
              (s.thread.voice !== undefined && s.composer.submission === undefined)) &&
            !shouldShowComposerResume(s)
          }
        >
          <ComposerPrimitive.Send asChild>
            <TooltipIconButton
              tooltip="发送消息"
              side="bottom"
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-send size-7 rounded-full"
              aria-label="发送消息"
            >
              <ArrowUpIcon className="aui-composer-send-icon size-4" />
            </TooltipIconButton>
          </ComposerPrimitive.Send>
        </AuiIf>
        <AuiIf condition={shouldShowComposerResume}>
          <ComposerPrimitive.Resume asChild>
            <TooltipIconButton
              tooltip="Resume generating"
              side="bottom"
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-resume size-7 rounded-full"
              aria-label="Resume generating"
            >
              <PlayIcon className="aui-composer-resume-icon size-4" />
            </TooltipIconButton>
          </ComposerPrimitive.Resume>
        </AuiIf>
        <AuiIf
          condition={(s) =>
            s.composer.canCancel &&
            (s.thread.voice === undefined || s.composer.submission !== undefined)
          }
        >
          <ComposerPrimitive.Cancel asChild>
            <Button
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-cancel size-7 rounded-full"
              aria-label={isSending ? "取消发送" : "停止生成"}
            >
              <SquareIcon className="aui-composer-cancel-icon size-3.5 fill-current" />
            </Button>
          </ComposerPrimitive.Cancel>
        </AuiIf>
      </div>
    </div>
  );
};

const MessageError: FC = () => {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 rounded-md border p-3 text-sm dark:text-red-200">
        <ErrorPrimitive.Message className="aui-message-error-message line-clamp-2" />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

const ActivityAssistantParts: FC<{
  ToolFallbackComponent: ToolCallMessagePartComponent;
  ToolGroup?: ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>> | undefined;
  ReasoningGroup?: ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>> | undefined;
  TaskGroupComponent?: ComponentType<{ group: ThreadGroupPart }> | undefined;
}> = ({ ToolFallbackComponent, ToolGroup, ReasoningGroup, TaskGroupComponent }) => {
  const presentation = useAuiState(
    (s) => s.message.metadata.custom.activityPresentation as ActivityPresentation | undefined,
  );

  const groupBy = TaskGroupComponent ? taskAwareGroupBy : messageGroupBy;

  if (!presentation) {
    return (
      <MessagePrimitive.GroupedParts groupBy={groupBy}>
        {({ part, children }) => {
          switch (part.type) {
            case "group-chainOfThought":
              return <div data-slot="aui_chain-of-thought">{children}</div>;
            case "group-task":
              return TaskGroupComponent ? <TaskGroupComponent group={part} /> : null;
            case "group-tool":
              return ToolGroup ? (
                <ToolGroup group={part}>{children}</ToolGroup>
              ) : (
                <DefaultToolGroup group={part}>{children}</DefaultToolGroup>
              );
            case "group-reasoning": {
              if (ReasoningGroup) return <ReasoningGroup group={part}>{children}</ReasoningGroup>;
              const running = part.status.type === "running";
              return (
                <ReasoningRoot streaming={running}>
                  <ReasoningTrigger active={running} duration={reasoningDuration(part.timing)} />
                  <ReasoningContent aria-busy={running}>
                    <ReasoningText>{children}</ReasoningText>
                  </ReasoningContent>
                </ReasoningRoot>
              );
            }
            case "text":
              return <MarkdownText />;
            case "reasoning":
              return <Reasoning {...part} />;
            case "tool-call":
              return part.toolUI ?? <ToolFallbackComponent {...part} />;
            case "data":
              return part.dataRendererUI;
            case "file":
              return (
                <div data-slot="aui_assistant-message-file" className="py-1">
                  <MessageFile {...part} />
                </div>
              );
            case "image":
              return (
                <div data-slot="aui_assistant-message-image" className="py-1">
                  <Image {...part} />
                </div>
              );
            case "indicator":
              return (
                <span
                  data-slot="aui_assistant-message-indicator"
                  className="animate-pulse font-sans"
                  aria-label="正在生成"
                >
                  {"●"}
                </span>
              );
            default:
              return null;
          }
        }}
      </MessagePrimitive.GroupedParts>
    );
  }

  return (
    <ActivityAssistantPartsContent
      presentation={presentation}
      ToolFallbackComponent={ToolFallbackComponent}
    />
  );
};

const ActivityAssistantPartsContent: FC<{
  presentation: ActivityPresentation;
  ToolFallbackComponent: ToolCallMessagePartComponent;
}> = (props) => {
  const messageParts = useAuiState((s) => s.message.parts);
  const jobIds = messageParts.flatMap((part) => officeJobId(part) ?? []);
  return (
    <OfficeJobsProvider jobIds={jobIds}>
      <ActivityAssistantPartsView {...props} />
    </OfficeJobsProvider>
  );
};

const ActivityAssistantPartsView: FC<{
  presentation: ActivityPresentation;
  ToolFallbackComponent: ToolCallMessagePartComponent;
}> = ({ presentation, ToolFallbackComponent }) => {
  const messageParts = useAuiState((s) => s.message.parts);
  const messageStatus = useAuiState((s) => s.message.status);
  const officeJobs = useOfficeJobs()!;
  const [open, setOpen] = useState(false);
  const activityRef = useRef<HTMLDivElement>(null);
  const lockScroll = useScrollLock(activityRef, 200);
  const onOpenChange = useCallback(
    (next: boolean) => {
      lockScroll();
      setOpen(next);
    },
    [lockScroll],
  );

  const parts = useMemo(() => {
    const shownJobs = new Set<string>();
    const latestTodoIndex = messageParts.reduce(
      (latest, part, index) =>
        part.type === "tool-call" &&
        part.toolName === "write_todos" &&
        !part.isError &&
        part.result !== undefined
          ? index
          : latest,
      -1,
    );
    return messageParts.flatMap((part, index) => {
      if (part.type === "source") return [];
      const id = activityPartId(part) ?? `unclassified:${index}`;
      const entry = activityPartId(part) ? presentation.entries[activityPartId(part)!] : undefined;
      const attention = !entry || entry.kind === "attention" || needsAttention(part);
      const isPresentTool = part.type === "tool-call" && part.toolName === "present";
      const isWorkOrderTool = part.type === "tool-call" && part.toolName === "mes_get_work_order";
      const isTodoTool = part.type === "tool-call" && part.toolName === "write_todos";
      const isSandboxTool = part.type === "tool-call" && part.toolName === "run_python";
      const jobId = officeJobId(part);
      const isOfficeTool = jobId != null;
      const firstJobCard = jobId != null && !shownJobs.has(jobId);
      if (jobId) shownJobs.add(jobId);
      const canRenderPresent =
        !attention &&
        (isRenderablePresentToolCall(part) ||
          isRenderableWorkOrderToolCall(part) ||
          isRenderableSandboxToolCall(part) ||
          firstJobCard ||
          (isTodoTool && index === latestTodoIndex));
      const toolDisplayName =
        part.type === "tool-call"
          ? ((part.artifact as { displayName?: string } | undefined)?.displayName ?? part.toolName)
          : undefined;
      const query =
        part.type === "tool-call" &&
        (part.toolName === "web_search" || part.toolName === "knowledge_search") &&
        typeof part.args.query === "string"
          ? part.args.query
          : undefined;
      return [
        {
          id,
          kind: entry?.kind ?? "attention",
          subkind: entry?.subkind,
          isError: part.type === "tool-call" && Boolean(part.isError),
          label: entry?.label ?? "其他执行信息",
          attention,
          active: part.type === "tool-call" && part.status.type === "running",
          preview: toolDisplayName
            ? `${toolDisplayName}${query ? ` · ${query}` : ""}`
            : part.type === "text"
              ? part.text
              : entry?.label,
          content: (
            <MessagePrimitive.PartByIndex
              key={id}
              index={index}
              components={{
                ...activityPartComponents,
                tools:
                  isPresentTool || isWorkOrderTool || isOfficeTool || isTodoTool || isSandboxTool
                    ? { Override: ToolFallbackComponent }
                    : { Fallback: ToolFallbackComponent },
              }}
            />
          ),
          presentContent: canRenderPresent ? (
            <MessagePrimitive.PartByIndex
              key={`present:${id}`}
              index={index}
              components={{
                ...activityPartComponents,
                tools: { Fallback: ToolFallbackComponent },
              }}
            />
          ) : null,
        },
      ];
    });
  }, [ToolFallbackComponent, messageParts, presentation.entries]);

  const mainStatus = activityStatus(messageStatus ?? { type: "complete", reason: "unknown" });
  let status = mainStatus;
  const entries: RunActivityEntry[] = parts.flatMap((part) =>
    part.kind === "commentary" || part.kind === "tool"
      ? [
          {
            id: part.id,
            kind: part.kind,
            subkind: part.subkind,
            isError: part.isError,
            label: part.label,
            content: part.attention ? <p>{part.label} · 详情见下方</p> : part.content,
          },
        ]
      : [],
  );
  const toolCount = parts.filter((part) => part.kind === "tool").length;
  const jobIds = [...new Set(messageParts.flatMap((part) => officeJobId(part) ?? []))];
  const jobRecords = jobIds.map((id) => officeJobs.records[id]);
  const pendingJobs = jobRecords.filter(
    (record) =>
      !record || (!record.error && record.job && !terminalOfficeJobs.has(record.job.status)),
  ).length;
  const unknownJobs = jobRecords.filter((record) => record?.error).length;
  const failedJobs = jobRecords.filter(
    (record) => record?.job && ["failed", "interrupted"].includes(record.job.status),
  ).length;
  const cancelledJobs = jobRecords.filter((record) => record?.job?.status === "cancelled").length;
  let statusLabel = activityStatusLabel(status, toolCount);
  if (status === "complete" && jobIds.length) {
    if (pendingJobs) {
      status = "running";
      statusLabel = `回答已结束 · ${pendingJobs} 个文件生成中`;
    } else if (unknownJobs) {
      status = "incomplete";
      statusLabel = "文件状态待确认";
    } else if (failedJobs) {
      status = "error";
      statusLabel = `文件生成结束 · ${failedJobs} 个失败`;
    } else if (cancelledJobs === jobIds.length) {
      status = "cancelled";
      statusLabel = "文件生成已取消";
    }
  }
  const hasAnswerText = parts.some(
    (part) =>
      (part.kind === "answer" || part.kind === "pending" || part.presentContent != null) &&
      !part.attention,
  );
  const latestFirst = [...parts].reverse();
  const activeStep = latestFirst.find((part) => part.active && !part.attention);
  const latestStep = latestFirst.find((part) => part.kind === "commentary" && !part.attention);
  const livePreview = activeStep?.preview ?? (!hasAnswerText ? latestStep?.preview : undefined);
  const sources = messageParts.flatMap((part) =>
    part.type === "source" ? (webSourceFromPart(part) ?? []) : [],
  );
  const sites = [...new Map(sources.map((source) => [hostOf(source.url), source])).values()];
  const failedToolCount = messageParts.filter(
    (part) =>
      part.type === "tool-call" &&
      part.isError &&
      (part.artifact as { eapToolEvent?: string } | undefined)?.eapToolEvent !== "tool.cancelled",
  ).length;

  const latestJobEnd = Math.max(
    0,
    ...jobRecords.map((record) =>
      record?.job?.finished_at ? Date.parse(record.job.finished_at) || 0 : 0,
    ),
  );
  const timing =
    presentation.timing && jobIds.length && mainStatus === "complete"
      ? {
          startedAt: presentation.timing.startedAt,
          ...(pendingJobs ||
          unknownJobs ||
          !Math.max(presentation.timing.completedAt ?? 0, latestJobEnd)
            ? {}
            : {
                completedAt: Math.max(presentation.timing.completedAt ?? 0, latestJobEnd),
              }),
        }
      : presentation.timing;
  const duration =
    timing?.completedAt === undefined
      ? undefined
      : `· ${formatElapsedZh(timing.completedAt - timing.startedAt)}`;

  return (
    <div ref={activityRef}>
      <RunActivity
        status={status}
        statusLabel={statusLabel}
        durationLabel={duration}
        timing={timing}
        entries={entries}
        open={open}
        onOpenChange={onOpenChange}
        livePreview={livePreview}
        summaryDetail={
          <>
            {sources.length > 0 && (
              <span data-slot="run-activity-sources" className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="inline-flex items-center gap-0.5">
                  {sites.slice(0, 3).map((source) => (
                    <WebSourceIcon key={source.url} source={source} />
                  ))}
                </span>
                <span>{sources.length} 个网页来源</span>
              </span>
            )}
            {failedToolCount > 0 && (
              <span data-slot="run-activity-failures" className="text-destructive">
                {failedToolCount} 次工具失败
              </span>
            )}
          </>
        }
        attention={parts
          .filter((part) => part.attention)
          .map((part) => (
            <div key={part.id} role="group" aria-label={part.label}>
              {part.content}
            </div>
          ))}
      >
        <div className="flex min-w-0 flex-col gap-3 ps-[22px]">
          {parts
            .filter(
              (part) =>
                (part.kind === "answer" ||
                  part.kind === "pending" ||
                  part.presentContent != null) &&
                !part.attention,
            )
            .map((part) => part.presentContent ?? part.content)}
        </div>
      </RunActivity>
    </div>
  );
};

const AssistantMessage: FC = () => {
  const {
    ToolFallback: ToolFallbackComponent = ToolFallback,
    ToolGroup,
    ReasoningGroup,
    TaskGroup: TaskGroupComponent,
  } = useContext(ThreadComponentsContext);
  const ACTION_BAR_PT = "pt-1.5";
  // Keep the action bar inside the contained root's paint box, then cancel its reserved space in flow.
  const ACTION_BAR_HEIGHT = `min-h-7.5 ${ACTION_BAR_PT}`;

  return (
    <MessagePrimitive.Root
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      className="fade-in slide-in-from-bottom-1 animate-in relative -mb-7.5 pb-7.5 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <div
        data-slot="aui_assistant-message-content"
        className="text-foreground pe-2 leading-relaxed wrap-break-word"
      >
        <ActivityAssistantParts
          ToolFallbackComponent={ToolFallbackComponent}
          ToolGroup={ToolGroup}
          ReasoningGroup={ReasoningGroup}
          TaskGroupComponent={TaskGroupComponent}
        />
        <div className="ps-[22px]">
          <MessageError />
          <MessageSources />
        </div>
      </div>

      <div
        data-slot="aui_assistant-message-footer"
        className={cn("ms-2 flex items-center", ACTION_BAR_HEIGHT)}
      >
        <BranchPicker />
        <AssistantActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

const AssistantActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-1 flex gap-1 duration-200"
    >
      <ActionBarPrimitive.Copy asChild>
        <TooltipIconButton tooltip="复制">
          <AuiIf condition={(s) => s.message.isCopied}>
            <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
          </AuiIf>
          <AuiIf condition={(s) => !s.message.isCopied}>
            <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
          </AuiIf>
        </TooltipIconButton>
      </ActionBarPrimitive.Copy>
      <AuiIf condition={(s) => s.thread.capabilities.feedback}>
        <ActionBarPrimitive.FeedbackPositive asChild>
          <TooltipIconButton
            tooltip="Helpful"
            className="data-[submitted=true]:bg-accent data-[submitted=true]:text-accent-foreground"
          >
            <ThumbsUpIcon />
          </TooltipIconButton>
        </ActionBarPrimitive.FeedbackPositive>
        <ActionBarPrimitive.FeedbackNegative asChild>
          <TooltipIconButton
            tooltip="Not helpful"
            className="data-[submitted=true]:bg-accent data-[submitted=true]:text-accent-foreground"
          >
            <ThumbsDownIcon />
          </TooltipIconButton>
        </ActionBarPrimitive.FeedbackNegative>
      </AuiIf>
      <AuiIf condition={(s) => s.thread.capabilities.reload}>
        <ActionBarPrimitive.Reload asChild>
          <TooltipIconButton tooltip="重新生成">
            <RefreshCwIcon />
          </TooltipIconButton>
        </ActionBarPrimitive.Reload>
      </AuiIf>
      <ActionBarMorePrimitive.Root>
        <ActionBarMorePrimitive.Trigger asChild>
          <TooltipIconButton tooltip="更多" className="data-[state=open]:bg-accent">
            <MoreHorizontalIcon />
          </TooltipIconButton>
        </ActionBarMorePrimitive.Trigger>
        <ActionBarMorePrimitive.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="aui-action-bar-more-content bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-xl border p-1.5"
        >
          <ActionBarPrimitive.ExportMarkdown asChild>
            <ActionBarMorePrimitive.Item className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none">
              <DownloadIcon className="size-4" />
              导出为 Markdown
            </ActionBarMorePrimitive.Item>
          </ActionBarPrimitive.ExportMarkdown>
        </ActionBarMorePrimitive.Content>
      </ActionBarMorePrimitive.Root>
    </ActionBarPrimitive.Root>
  );
};

const MessageFile: FileMessagePartComponent = (part) => {
  const image = part.mimeType.toLowerCase().startsWith("image/")
    ? getFileHref(part.data, part.mimeType, part.sourceType)
    : null;
  if (!image) return <File {...part} />;
  return (
    <Image
      type="image"
      image={image}
      status={part.status}
      {...(part.filename !== undefined && { filename: part.filename })}
    />
  );
};

const UserFilePart: FileMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-file" className="py-1">
    <MessageFile {...part} />
  </div>
);

const UserImagePart: ImageMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-image" className="py-1">
    <Image {...part} />
  </div>
);

const UserMessage: FC = () => {
  return (
    <MessagePrimitive.Root
      data-slot="aui_user-message-root"
      className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 px-2 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto] [&:where(>*)]:col-start-2"
      data-role="user"
    >
      <UserMessageAttachments />

      <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0">
        <div className="aui-user-message-content peer bg-muted text-foreground rounded-(--composer-radius) px-4 py-2 wrap-break-word empty:hidden">
          <MessagePrimitive.Parts components={{ File: UserFilePart, Image: UserImagePart }} />
        </div>
        <div className="aui-user-action-bar-wrapper absolute start-0 top-1/2 -translate-x-full -translate-y-1/2 pe-2 peer-empty:hidden rtl:translate-x-full">
          <UserActionBar />
        </div>
      </div>

      <BranchPicker
        data-slot="aui_user-branch-picker"
        className="col-span-full col-start-1 -me-1 justify-end"
      />
    </MessagePrimitive.Root>
  );
};

const UserActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-user-action-bar-root flex flex-col items-end"
    >
      <ActionBarPrimitive.Edit asChild>
        <TooltipIconButton tooltip="Edit" className="aui-user-action-edit">
          <PencilIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Edit>
    </ActionBarPrimitive.Root>
  );
};

const EditComposer: FC = () => {
  return (
    <MessagePrimitive.Root
      data-slot="aui_edit-composer-wrapper"
      className="flex flex-col px-2 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <ComposerPrimitive.Root className="aui-edit-composer-root border-foreground/10 focus-within:border-foreground/25 ms-auto flex w-full max-w-[85%] cursor-text flex-col rounded-(--composer-radius) border bg-(--composer-bg) transition-[border-color]">
        <ComposerPrimitive.Input
          className="aui-edit-composer-input text-foreground min-h-14 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none"
          autoFocus
        />
        <div className="aui-edit-composer-footer mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
          <ComposerPrimitive.Cancel asChild>
            <Button variant="ghost" size="sm" className="h-8 px-3">
              Cancel
            </Button>
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send asChild>
            <Button size="sm" className="h-8 px-3">
              Update
            </Button>
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};

const BranchPicker: FC<BranchPickerPrimitive.Root.Props> = ({ className, ...rest }) => {
  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn(
        "aui-branch-picker-root text-muted-foreground -ms-2 me-2 inline-flex items-center text-xs",
        className,
      )}
      {...rest}
    >
      <BranchPickerPrimitive.Previous asChild>
        <TooltipIconButton tooltip="Previous">
          <ChevronLeftIcon />
        </TooltipIconButton>
      </BranchPickerPrimitive.Previous>
      <span className="aui-branch-picker-state font-medium">
        <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
      </span>
      <BranchPickerPrimitive.Next asChild>
        <TooltipIconButton tooltip="Next">
          <ChevronRightIcon />
        </TooltipIconButton>
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
};
