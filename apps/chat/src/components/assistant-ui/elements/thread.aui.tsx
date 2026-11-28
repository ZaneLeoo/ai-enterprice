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
import { isRenderableBusinessDataToolCall } from "./business-data-tool.aui";
import { isRenderableBusinessDetailToolCall } from "./business-detail-tool.aui";
import { isRenderablePresentToolCall } from "./present-schema";
import { isRenderableSandboxToolCall } from "./sandbox-tool.aui";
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
import { ToolFallback } from "./tool-fallback.aui";
import { ToolGroupContent, ToolGroupRoot, ToolGroupTrigger } from "./tool-group.aui";
import { TooltipIconButton } from "./tooltip-icon-button";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { cn } from "../../../lib/utils";
import type { ActivityPresentation } from "../../../transcript";
import {
  ActionBarPrimitive,
  AuiIf,
  type AssistantState,
  type PartState,
  type MessageStatus,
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
  CopyIcon,
  MicIcon,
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
      part.toolName === "confirm_action" ||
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
  /** Optional content rendered below the welcome header when the thread is empty (e.g. Project Overview chat list). */
  EmptyBelow?: ComponentType | undefined;
  /** Keep the composer docked at the bottom even when the thread has 0 messages (used by Project Overview). */
  dockComposerOnEmpty?: boolean | undefined;
  /** Optional override placeholder for the empty-thread composer input. */
  composerPlaceholder?: string | undefined;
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
    EmptyBelow,
    dockComposerOnEmpty = false,
  } = useContext(ThreadComponentsContext);
  const centerEmptyComposer = isEmpty && !dockComposerOnEmpty;

  return (
    <ThreadPrimitive.Root
      className="aui-root aui-thread-root bg-background @container flex h-full flex-col"
      style={{
        ["--thread-max-width" as string]: "47.5rem",
        ["--composer-bg" as string]: "var(--card)",
        ["--composer-radius" as string]: "1.375rem",
        ["--composer-padding" as string]: "10px",
      }}
    >
      <ThreadPrimitive.Viewport
        turnAnchor="top"
        data-slot="aui_thread-viewport"
        className="aui-thread-viewport relative flex flex-1 flex-col overflow-x-auto overflow-y-auto scroll-smooth"
      >
        <div
          className={cn(
            "mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-5 pt-4",
            centerEmptyComposer && "justify-center",
          )}
        >
          <AuiIf condition={isNewChatView}>
            <Welcome />
          </AuiIf>
          {dockComposerOnEmpty && EmptyBelow && (
            <AuiIf condition={isNewChatView}>
              <div className="flex min-h-0 flex-1 flex-col">
                <EmptyBelow />
              </div>
            </AuiIf>
          )}
          <AuiIf condition={isHistoryLoadingView}>
            <ThreadHistorySkeleton />
          </AuiIf>

          <ThreadLoadEarlier />

          <div data-slot="aui_message-group" className="mb-14 flex flex-col gap-y-7 empty:hidden">
            {ThreadTop && <ThreadTop />}
            <ThreadPrimitive.Messages>{() => <ThreadMessage />}</ThreadPrimitive.Messages>
          </div>

          <ThreadPrimitive.ViewportFooter
            className={cn(
              "aui-thread-viewport-footer bg-background relative flex flex-col gap-3 overflow-visible pb-4 md:pb-5",
              !centerEmptyComposer && "sticky bottom-0 mt-auto pt-1.5",
            )}
          >
            {!centerEmptyComposer && (
              <div
                aria-hidden="true"
                className="from-background pointer-events-none absolute inset-x-0 -top-7 h-7 bg-gradient-to-t to-transparent"
              />
            )}
            <ThreadScrollToBottom />
            {ThreadNotice && <ThreadNotice />}
            <ComposerPanel>
              <ThreadFollowupSuggestions />
              <Composer autoFocus={autoFocus} />
              <AuiIf
                condition={(s) =>
                  isNewChatView(s) && s.composer.isEmpty && s.thread.suggestions.length > 0
                }
              >
                <ThreadSuggestions />
              </AuiIf>
            </ComposerPanel>
            {!dockComposerOnEmpty && EmptyBelow && (
              <AuiIf condition={isNewChatView}>
                <EmptyBelow />
              </AuiIf>
            )}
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
        className="aui-thread-scroll-to-bottom border-border/80 bg-background/95 hover:bg-accent dark:bg-card/95 absolute -top-11 z-10 size-8 self-center rounded-full shadow-sm backdrop-blur-xs disabled:invisible"
      >
        <ArrowDownIcon className="size-4" />
      </TooltipIconButton>
    </ThreadPrimitive.ScrollToBottom>
  );
};

const ThreadWelcome: FC = () => {
  return (
    <div className="aui-thread-welcome-root mb-7 flex flex-col items-center gap-2 px-2 text-center">
      <h2 className="aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-[26px] leading-tight font-semibold tracking-[-0.02em] duration-200">
        今天要处理哪件事？
      </h2>
    </div>
  );
};

const ThreadSuggestions: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestions flex w-full flex-wrap items-center justify-center gap-2 pt-1.5">
      <ThreadPrimitive.Suggestions>{() => <ThreadSuggestionItem />}</ThreadPrimitive.Suggestions>
    </div>
  );
};

const ThreadSuggestionItem: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestion-display fade-in slide-in-from-bottom-1 animate-in fill-mode-both duration-200">
      <SuggestionPrimitive.Trigger send asChild>
        <button
          type="button"
          className="aui-thread-welcome-suggestion border-border/80 bg-foreground/[0.025] text-foreground/85 hover:border-border hover:bg-foreground/[0.055] hover:text-foreground focus-visible:ring-ring/50 dark:bg-foreground/[0.04] dark:hover:bg-foreground/[0.08] inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] transition-[background-color,border-color,color,transform] duration-150 outline-none focus-visible:ring-2 active:scale-[0.97] motion-reduce:transition-none"
        >
          <SuggestionPrimitive.Title className="aui-thread-welcome-suggestion-text-1 font-medium" />
          <SuggestionPrimitive.Description className="aui-thread-welcome-suggestion-text-2 sr-only" />
        </button>
      </SuggestionPrimitive.Trigger>
    </div>
  );
};

const Composer: FC<{ autoFocus: boolean }> = ({ autoFocus }) => {
  const hasConversation = useAuiState((s) => s.thread.messages.length > 0);
  const { ComposerBelow, composerPlaceholder } = useContext(ThreadComponentsContext);

  return (
    <ComposerPrimitive.Root className="aui-composer-root relative flex w-full flex-col">
      <ComposerPrimitive.AttachmentDropzone asChild>
        <div
          data-slot="aui_composer-shell"
          className="border-border/90 bg-card focus-within:border-foreground/20 data-[dragging=true]:border-primary data-[dragging=true]:bg-primary-soft/40 flex w-full cursor-text flex-col gap-2 rounded-(--composer-radius) border p-3 shadow-[0_2px_14px_-4px_rgba(15,23,42,0.06)] transition-[border-color,box-shadow] duration-200 focus-within:shadow-[0_4px_24px_-6px_rgba(15,23,42,0.1)] data-[dragging=true]:border-dashed dark:bg-[#232327] dark:shadow-[0_4px_20px_-4px_rgba(0,0,0,0.45)] dark:focus-within:border-white/20"
        >
          <ComposerAttachments />
          <ComposerPrimitive.Input
            placeholder={hasConversation ? "继续追问…" : (composerPlaceholder ?? "输入你的问题…")}
            className="aui-composer-input caret-primary placeholder:text-muted-foreground/65 max-h-48 min-h-11 w-full resize-none bg-transparent px-2 pt-0.5 pb-1 text-[15px] leading-6 outline-none"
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
              variant="ghost"
              size="icon"
              className="aui-composer-send bg-action-ink text-action-ink-foreground hover:bg-action-ink/90 hover:text-action-ink-foreground disabled:bg-foreground/[0.08] disabled:text-muted-foreground/45 size-8 rounded-full transition-[opacity,background-color,transform] duration-150 active:scale-[0.94] disabled:opacity-100 motion-reduce:transition-none"
              aria-label="发送消息"
            >
              <ArrowUpIcon className="aui-composer-send-icon size-4 stroke-[2.2]" />
            </TooltipIconButton>
          </ComposerPrimitive.Send>
        </AuiIf>
        <AuiIf condition={shouldShowComposerResume}>
          <ComposerPrimitive.Resume asChild>
            <TooltipIconButton
              tooltip="Resume generating"
              side="bottom"
              type="button"
              variant="ghost"
              size="icon"
              className="aui-composer-resume bg-action-ink text-action-ink-foreground hover:bg-action-ink/90 hover:text-action-ink-foreground size-8 rounded-full transition-[opacity,background-color,transform] duration-150 active:scale-[0.94] motion-reduce:transition-none"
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
              variant="ghost"
              size="icon"
              className="aui-composer-cancel bg-action-ink text-action-ink-foreground hover:bg-action-ink/90 hover:text-action-ink-foreground size-8 rounded-full transition-[opacity,background-color,transform] duration-150 active:scale-[0.94] motion-reduce:transition-none"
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
      const isPresentTool =
        part.type === "tool-call" &&
        (part.toolName === "present" ||
          part.toolName === "present_business_data" ||
          part.toolName === "present_business_detail");
      const isTodoTool = part.type === "tool-call" && part.toolName === "write_todos";
      const isSandboxTool = part.type === "tool-call" && part.toolName === "run_python";
      const jobId = officeJobId(part);
      const isOfficeTool = jobId != null;
      const firstJobCard = jobId != null && !shownJobs.has(jobId);
      if (jobId) shownJobs.add(jobId);
      const canRenderPresent =
        !attention &&
        (isRenderablePresentToolCall(part) ||
          isRenderableBusinessDataToolCall(part) ||
          isRenderableBusinessDetailToolCall(part) ||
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
                  isPresentTool || isOfficeTool || isTodoTool || isSandboxTool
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
        <div className="flex min-w-0 flex-col gap-3">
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
  const ACTION_BAR_PT = "pt-2.5";
  // Keep the action bar inside the contained root's paint box, then cancel its reserved space in flow.
  const ACTION_BAR_HEIGHT = `min-h-8 ${ACTION_BAR_PT}`;

  return (
    <MessagePrimitive.Root
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      className="fade-in slide-in-from-bottom-1 animate-in relative -mb-8 pb-8 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <div
        data-slot="aui_assistant-message-content"
        className="text-foreground leading-relaxed wrap-break-word"
      >
        <ActivityAssistantParts
          ToolFallbackComponent={ToolFallbackComponent}
          ToolGroup={ToolGroup}
          ReasoningGroup={ReasoningGroup}
          TaskGroupComponent={TaskGroupComponent}
        />
        <MessageError />
      </div>

      <div
        data-slot="aui_assistant-message-footer"
        className={cn("flex flex-wrap items-center gap-2", ACTION_BAR_HEIGHT)}
      >
        <AssistantActionBar />
        <MessageSources />
      </div>
    </MessagePrimitive.Root>
  );
};

const AssistantActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-assistant-action-bar-root text-muted-foreground/75 animate-in fade-in -ms-1 flex items-center gap-0.5 duration-200"
    >
      <ActionBarPrimitive.Copy asChild>
        <TooltipIconButton
          tooltip="复制"
          className="text-muted-foreground/75 hover:bg-foreground/[0.06] hover:text-foreground size-7 rounded-lg"
        >
          <AuiIf condition={(s) => s.message.isCopied}>
            <CheckIcon
              strokeWidth={1.75}
              className="animate-in zoom-in-50 fade-in size-[15px] duration-200 ease-out"
            />
          </AuiIf>
          <AuiIf condition={(s) => !s.message.isCopied}>
            <CopyIcon
              strokeWidth={1.75}
              className="animate-in zoom-in-75 fade-in size-[15px] duration-150"
            />
          </AuiIf>
        </TooltipIconButton>
      </ActionBarPrimitive.Copy>
      <AuiIf condition={(s) => s.thread.capabilities.feedback}>
        <ActionBarPrimitive.FeedbackPositive asChild>
          <TooltipIconButton
            tooltip="有帮助"
            className="text-muted-foreground/75 hover:bg-foreground/[0.06] hover:text-foreground data-[submitted=true]:bg-primary-soft data-[submitted=true]:text-primary size-7 rounded-lg"
          >
            <ThumbsUpIcon strokeWidth={1.75} className="size-[15px]" />
          </TooltipIconButton>
        </ActionBarPrimitive.FeedbackPositive>
        <ActionBarPrimitive.FeedbackNegative asChild>
          <TooltipIconButton
            tooltip="需改进"
            className="text-muted-foreground/75 hover:bg-foreground/[0.06] hover:text-foreground data-[submitted=true]:bg-destructive/10 data-[submitted=true]:text-destructive size-7 rounded-lg"
          >
            <ThumbsDownIcon strokeWidth={1.75} className="size-[15px]" />
          </TooltipIconButton>
        </ActionBarPrimitive.FeedbackNegative>
      </AuiIf>
      <AuiIf condition={(s) => s.thread.capabilities.reload}>
        <ActionBarPrimitive.Reload asChild>
          <TooltipIconButton
            tooltip="重新生成"
            className="text-muted-foreground/75 hover:bg-foreground/[0.06] hover:text-foreground size-7 rounded-lg"
          >
            <RefreshCwIcon strokeWidth={1.75} className="size-[15px]" />
          </TooltipIconButton>
        </ActionBarPrimitive.Reload>
      </AuiIf>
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
      className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto] [&:where(>*)]:col-start-2"
      data-role="user"
    >
      <UserMessageAttachments />

      <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0">
        <div className="aui-user-message-content peer bg-muted text-foreground rounded-[18px] px-4 py-2.5 text-[15px] leading-[1.65] wrap-break-word empty:hidden">
          <MessagePrimitive.Parts components={{ File: UserFilePart, Image: UserImagePart }} />
        </div>
        <div className="aui-user-action-bar-wrapper absolute start-0 top-1/2 -translate-x-full -translate-y-1/2 pe-2 peer-empty:hidden rtl:translate-x-full">
          <UserActionBar />
        </div>
      </div>
    </MessagePrimitive.Root>
  );
};

const UserActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="always"
      className="aui-user-action-bar-root flex flex-col items-end"
    >
      <ActionBarPrimitive.Edit asChild>
        <TooltipIconButton
          tooltip="编辑并重发"
          className="aui-user-action-edit text-muted-foreground/65 hover:text-foreground size-6 rounded-md"
        >
          <PencilIcon strokeWidth={1.65} className="size-3.5" />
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
          aria-label="编辑历史提问"
          autoFocus
        />
        <div className="aui-edit-composer-footer mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
          <ComposerPrimitive.Cancel asChild>
            <Button variant="ghost" size="sm" className="h-8 px-3">
              取消
            </Button>
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send asChild>
            <Button size="sm" className="h-8 px-3">
              重新发送
            </Button>
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};
