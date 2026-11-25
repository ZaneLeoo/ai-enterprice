import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FC,
  type ReactNode,
} from "react";
import {
  AssistantRuntimeProvider,
  type ExternalStoreThreadListAdapter,
  useAui,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import {
  AlarmClockCheckIcon,
  CheckIcon,
  DownloadIcon,
  FileTextIcon,
  GlobeIcon,
  Loader2Icon,
  PrinterIcon,
  SparklesIcon,
} from "lucide-react";
import { AgentStatus } from "./components/assistant-ui/elements/agent-status";
import { ConnectionState } from "./components/assistant-ui/elements/connection-state";
import { ContextSummaryDivider } from "./components/assistant-ui/elements/context-summary-divider";
import { FeedbackReasonBar } from "./components/assistant-ui/elements/feedback-reason-bar";
import {
  DesktopUpdateBanner,
  DesktopWorkspaceControls,
  DesktopWorkspaceProvider,
  useDesktopWorkspace,
} from "./components/assistant-ui/elements/desktop-workspace-controls";
import { ErrorState } from "./components/assistant-ui/elements/error-state";
import {
  ReferenceInspectorSidebar,
  ReferenceSidebarHeaderToggle,
  ReferenceSidebarProvider,
} from "./components/assistant-ui/elements/knowledge-sources";
import { PresentToolUI } from "./components/assistant-ui/elements/present-tool.aui";
import { OfficeToolUIs } from "./components/assistant-ui/elements/office-tool.aui";
import { SandboxToolUI } from "./components/assistant-ui/elements/sandbox-tool.aui";
import {
  ConfirmActionToolUI,
  ConfirmationToolProvider,
} from "./components/assistant-ui/elements/confirmation-tool.aui";
import {
  QuestionComposer,
  QuestionToolProvider,
  QuestionToolUI,
} from "./components/assistant-ui/elements/question-tool.aui";
import { TodoToolUI } from "./components/assistant-ui/elements/todo-tool.aui";
import { Thread } from "./components/assistant-ui/elements/thread.aui";
import { DesktopTitleBar } from "./components/desktop-title-bar";
import { LoginScreen } from "./components/login-screen";
import { ProjectIconView } from "./components/project-icon-view";
import { getProjectColorStyle } from "./components/project-visuals";
import {
  SessionOrganizationProvider,
  type SessionOrganizationValue,
} from "./components/session-organization-context";
import type { SettingsTab } from "./components/settings-dialog";
import { ThreadListSidebar } from "./components/assistant-ui/elements/threadlist-sidebar.aui";
import { WorkOrderCardToolUI } from "./components/assistant-ui/elements/work-order-card.aui";
import { WorkspaceApprovalCard } from "./components/assistant-ui/elements/workspace-approval-card";
import { getDesktopBridge } from "./lib/desktop-bridge";
import { Button } from "./components/ui/button";

const SettingsDialog = lazy(() =>
  import("./components/settings-dialog").then((m) => ({ default: m.SettingsDialog })),
);
const ProjectDialog = lazy(() =>
  import("./components/project-dialog").then((m) => ({ default: m.ProjectDialog })),
);
const DeleteProjectDialog = lazy(() =>
  import("./components/project-dialog").then((m) => ({ default: m.DeleteProjectDialog })),
);
const ProjectCreateView = lazy(() =>
  import("./components/project-overview").then((m) => ({ default: m.ProjectCreateView })),
);
const ProjectOverviewWelcome = lazy(() =>
  import("./components/project-overview").then((m) => ({ default: m.ProjectOverviewWelcome })),
);
const ProjectOverviewSessions = lazy(() =>
  import("./components/project-overview").then((m) => ({ default: m.ProjectOverviewSessions })),
);
const ScheduledTasksPage = lazy(() =>
  import("./components/scheduled-tasks-page").then((m) => ({ default: m.ScheduledTasksPage })),
);
const ScheduledTaskDrawer = lazy(() =>
  import("./components/scheduled-task-drawer").then((m) => ({ default: m.ScheduledTaskDrawer })),
);
const ScheduledTaskDialog = lazy(() =>
  import("./components/scheduled-task-dialog").then((m) => ({ default: m.ScheduledTaskDialog })),
);
const DeleteScheduledTaskDialog = lazy(() =>
  import("./components/scheduled-task-dialog").then((m) => ({
    default: m.DeleteScheduledTaskDialog,
  })),
);
import { Popover, PopoverContent, PopoverTrigger } from "./components/ui/popover";
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "./components/ui/sidebar";
import {
  ApiError,
  api,
  createProject,
  createScheduledTask,
  deleteProject,
  deleteScheduledTask,
  errorText,
  isActive,
  listProjects,
  listScheduledTasks,
  listSessions,
  markScheduledTaskRead,
  patchSession,
  triggerScheduledTask,
  updateProject,
  updateScheduledTask,
  type Agent,
  type ChatAttachment,
  type ChatProject,
  type ChatProjectCreate,
  type ChatProjectUpdate,
  type ContextSummary,
  type MessageFeedback,
  type ScheduledTask,
  type ScheduledTaskCreate,
  type ScheduledTaskRun,
  type ScheduledTaskUpdate,
  type Session,
  type UserSession,
} from "./api";
import { createChatAttachmentAdapter } from "./attachmentAdapter";
import { createThreadMessageConverter } from "./transcript";
import { useConversation } from "./useConversation";
import { MessageFallback, RunOutcome } from "./RunDetails";
import {
  ModelSelectorContent,
  ModelSelectorRoot,
  ModelSelectorTrigger,
} from "@/components/assistant-ui/elements/model-selector";

const suggestions = [
  {
    title: "查看工单进度",
    label: "MES · 工序、负责人与预计完成时间",
    prompt: "查询工单 WO-20261106-001 的进度。",
  },
  {
    title: "快速计算",
    label: "计算器 · 逐步展示运算过程",
    prompt: "请用计算器计算 (125+75)*3/2。",
  },
  {
    title: "查询当前时间",
    label: "时间查询 · 按上海时区返回",
    prompt: "请查询当前上海时间。",
  },
];

/** Run-level notices (request errors, reconnecting, stopped/failed runs) live in
 * the conversation flow above the composer, not in a separate bar below it. */
const RunNoticeContext = createContext<ReactNode>(null);
const ThreadNoticeSlot: FC = () => <>{useContext(RunNoticeContext)}</>;

const ContextSummarySlotContext = createContext<{
  summary: ContextSummary | null;
  matchedInMessages: boolean;
  pendingFeedbackRunId: string | null;
  feedbackByRun: Record<string, MessageFeedback>;
  onSubmitFeedbackDetail: (runId: string, reason: string, comment: string) => Promise<void>;
  onCloseFeedbackDetail: () => void;
}>({
  summary: null,
  matchedInMessages: false,
  pendingFeedbackRunId: null,
  feedbackByRun: {},
  onSubmitFeedbackDetail: async () => {},
  onCloseFeedbackDetail: () => {},
});

const ContextSummaryAfterMessage: FC<{ messageId: string; role: string }> = ({
  messageId,
  role,
}) => {
  const {
    summary,
    pendingFeedbackRunId,
    feedbackByRun,
    onSubmitFeedbackDetail,
    onCloseFeedbackDetail,
  } = useContext(ContextSummarySlotContext);
  if (role !== "assistant" || !messageId.startsWith("run-")) return null;
  const runId = messageId.slice(4);
  const showFeedbackDetail = pendingFeedbackRunId === runId;
  const showSummary = Boolean(
    summary?.summarized_until_run_id && summary.summarized_until_run_id === runId,
  );
  if (!showFeedbackDetail && !showSummary) return null;
  const existing = feedbackByRun[runId];
  return (
    <>
      {showFeedbackDetail && (
        <FeedbackReasonBar
          key={runId}
          initialReason={existing?.reason}
          initialComment={existing?.comment}
          onSubmit={(reason, comment) => onSubmitFeedbackDetail(runId, reason, comment)}
          onClose={onCloseFeedbackDetail}
        />
      )}
      {showSummary && summary && <ContextSummaryDivider summary={summary} />}
    </>
  );
};

const ContextSummaryTopFallback: FC = () => {
  const { summary, matchedInMessages } = useContext(ContextSummarySlotContext);
  if (!summary || matchedInMessages) return null;
  return <ContextSummaryDivider summary={summary} />;
};

const ProjectOverviewSlotContext = createContext<{
  project: ChatProject | null;
  sessions: Session[];
  onSelectSession: (id: string) => void;
  onUpdateProject: (projectId: string, payload: ChatProjectUpdate) => Promise<void>;
  onDeleteProject: (project: ChatProject) => void;
  onTogglePin: (sessionId: string, pinned: boolean) => Promise<void>;
  onRemoveFromProject: (sessionId: string) => Promise<void>;
}>({
  project: null,
  sessions: [],
  onSelectSession: () => {},
  onUpdateProject: async () => {},
  onDeleteProject: () => {},
  onTogglePin: async () => {},
  onRemoveFromProject: async () => {},
});

const ProjectOverviewWelcomeSlot: FC = () => {
  const { project, onUpdateProject, onDeleteProject } = useContext(ProjectOverviewSlotContext);
  if (!project) return null;
  return (
    <Suspense fallback={null}>
      <ProjectOverviewWelcome
        project={project}
        onUpdateProject={(payload) => onUpdateProject(project.id, payload)}
        onDeleteProject={() => onDeleteProject(project)}
      />
    </Suspense>
  );
};

const ProjectOverviewSessionsSlot: FC = () => {
  const { project, sessions, onSelectSession, onTogglePin, onRemoveFromProject } = useContext(
    ProjectOverviewSlotContext,
  );
  if (!project) return null;
  return (
    <Suspense fallback={null}>
      <ProjectOverviewSessions
        project={project}
        sessions={sessions}
        onSelectSession={onSelectSession}
        onTogglePin={onTogglePin}
        onRemoveFromProject={onRemoveFromProject}
      />
    </Suspense>
  );
};

const asThreadMessage = (message: ThreadMessageLike) => message;

const AgentSelection = createContext<{
  agents: Agent[];
  value: string | null;
  disabled: boolean;
  onChange: (value: string | null) => void;
  webSearchEnabled: boolean;
  webSearchDisabled: boolean;
  onWebSearchChange: (enabled: boolean) => void;
}>({
  agents: [],
  value: null,
  disabled: false,
  onChange: () => {},
  webSearchEnabled: false,
  webSearchDisabled: true,
  onWebSearchChange: () => {},
});

const ComposerModel = createContext<{
  models: NonNullable<Agent["models"]>;
  value: string | undefined;
  disabled: boolean;
  onChange: (model: string) => void;
}>({ models: [], value: undefined, disabled: true, onChange: () => {} });

function ComposerModelSelector() {
  const { models, value, disabled, onChange } = useContext(ComposerModel);
  if (models.length < 2 || value === undefined) return null;
  const options = models.map((model) => ({
    id: model.id,
    name: model.name,
    description: model.vision ? "支持图片与文档" : "纯文本推理",
  }));
  return (
    <ModelSelectorRoot models={options} value={value} onValueChange={onChange}>
      <ModelSelectorTrigger
        aria-label="选择推理模型"
        title={models.find((model) => model.id === value)?.name}
        className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground h-8 max-w-[min(36vw,11rem)] rounded-full px-2.5 text-[12.5px]"
        size="sm"
        variant="ghost"
        disabled={disabled}
      />
      <ModelSelectorContent align="end" searchable={models.length > 5} />
    </ModelSelectorRoot>
  );
}

const RunStopContext = createContext<() => void>(() => {});

function HeaderSidebarTrigger() {
  const { open, isMobile } = useSidebar();
  if (!isMobile && open) return null;
  return (
    <SidebarTrigger
      aria-label="展开侧栏"
      title="展开侧栏 (Ctrl+B)"
      className="text-muted-foreground hover:bg-accent hover:text-foreground size-8 shrink-0 rounded-lg"
    />
  );
}

function AttachmentErrorListener({ onNotice }: { onNotice: (message: string) => void }) {
  const aui = useAui();
  useEffect(() => {
    return aui.on("composer.attachmentAddError", (event) => {
      if (event.reason === "not-accepted") {
        onNotice(
          "暂不支持该文件格式，请上传图片（PNG/JPG/WebP/GIF）或文档表格（PDF/DOCX/XLSX/PPTX/CSV/JSON/TXT/MD）。",
        );
      }
    });
  }, [aui, onNotice]);
  return null;
}

function ComposerDockPanel({ children }: { children?: ReactNode }) {
  const ws = useDesktopWorkspace();
  const aui = useAui();
  const stopRun = useContext(RunStopContext);
  const [dragOver, setDragOver] = useState(false);

  if (ws?.pendingApproval) {
    return (
      <WorkspaceApprovalCard
        request={ws.pendingApproval}
        onRespond={ws.respondApproval}
        onStop={stopRun}
      />
    );
  }

  const canDropLocal = Boolean(ws?.isDesktop && ws.mode === "local" && ws.folder);

  function appendMentions(paths: string[]) {
    if (!paths.length) return;
    try {
      const existing = aui.composer().getState().text;
      const mentions = paths.map((item) => `@${item}`).join(" ");
      const next = existing.trim() ? `${existing} ${mentions} ` : `请查看 ${mentions} `;
      aui.composer().setText(next);
    } catch {
      // Ignore when composer is not mounted.
    }
  }

  async function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    if (!canDropLocal || !ws?.folder) return;
    const workspaceRel = event.dataTransfer.getData("application/x-eap-workspace-path").trim();
    const droppedFiles = Array.from(event.dataTransfer.files ?? []);
    if (!workspaceRel && droppedFiles.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);

    if (workspaceRel) {
      appendMentions([workspaceRel]);
      return;
    }

    const bridge = getDesktopBridge();
    if (!bridge?.getDroppedFilePath || !bridge.resolveDroppedPath) return;
    const resolved: string[] = [];
    let rejected = false;
    for (const file of droppedFiles.slice(0, 6)) {
      const rawPath = bridge.getDroppedFilePath(file);
      if (!rawPath) {
        rejected = true;
        continue;
      }
      try {
        const result = await bridge.resolveDroppedPath(ws.folder.path, rawPath);
        if (result.relativePath) resolved.push(result.relativePath);
      } catch {
        rejected = true;
      }
    }
    if (resolved.length) appendMentions(resolved);
    if (rejected) {
      ws.reportNotice("仅支持拖入当前已授权工作区文件夹内的文件。");
    }
  }

  return (
    <div
      data-slot="composer-drop-zone"
      data-drag-over={dragOver ? "true" : undefined}
      onDragOverCapture={(event) => {
        if (!canDropLocal) return;
        const types = Array.from(event.dataTransfer.types ?? []);
        if (types.includes("application/x-eap-workspace-path") || types.includes("Files")) {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "copy";
          if (!dragOver) setDragOver(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDropCapture={(event) => void handleDrop(event)}
      className={
        dragOver ? "ring-primary/40 rounded-2xl ring-2 ring-offset-2 transition-shadow" : ""
      }
    >
      <QuestionComposer>{children}</QuestionComposer>
    </div>
  );
}

function ComposerOptions() {
  const { agents, value, webSearchEnabled, webSearchDisabled, onWebSearchChange } =
    useContext(AgentSelection);
  const available = agents.some((agent) => agent.id === value && agent.web_search_available);
  return (
    <>
      <AgentSelector />
      {available && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground aria-pressed:border-primary/25 aria-pressed:bg-primary-soft aria-pressed:text-primary-soft-foreground aria-pressed:hover:bg-primary-soft-hover h-8 rounded-full border-transparent bg-transparent px-2.5 text-[12.5px] font-normal shadow-none"
          aria-label="联网搜索"
          aria-pressed={webSearchEnabled}
          title={webSearchEnabled ? "联网搜索已开启，点击关闭" : "联网搜索已关闭，点击开启"}
          disabled={webSearchDisabled}
          onClick={() => onWebSearchChange(!webSearchEnabled)}
        >
          <GlobeIcon aria-hidden="true" className="size-3.5" />
          联网搜索
        </Button>
      )}
    </>
  );
}

function AgentSelector() {
  const { agents, value, disabled, onChange } = useContext(AgentSelection);
  return (
    <ModelSelectorRoot
      models={[
        { id: "select-agent", name: "选择 Agent", description: "请选择已授权的 Agent" },
        ...agents.map((agent) => ({
          id: agent.id,
          name: agent.name,
          description: `${agent.description || "已发布配置"} · v${agent.published_version}`,
        })),
        ...(value && !agents.some((agent) => agent.id === value)
          ? [
              {
                id: value,
                name: "此会话 Agent（当前不可用）",
                description: "请联系管理员或另开会话",
              },
            ]
          : []),
      ]}
      value={value ?? "select-agent"}
      onValueChange={(value) => onChange(value === "select-agent" ? null : value)}
    >
      <ModelSelectorTrigger
        aria-label="选择 Agent"
        className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground h-8 rounded-full px-2.5 text-[12.5px]"
        size="sm"
        variant="ghost"
        disabled={disabled}
      />
      <ModelSelectorContent searchable />
    </ModelSelectorRoot>
  );
}

type WorkspaceProps = {
  sessionId: string | null;
  viewingProjectId: string | null;
  creatingProject: boolean;
  viewingScheduledTasks: boolean;
  select: (id: string) => void;
  switchSession: (id: string) => void;
  selectProject: (id: string) => void;
  openCreateProject: () => void;
  openScheduledTasks: () => void;
  refresh: () => void;
  sessions: Session[];
  projects: ChatProject[];
  scheduledTasks: ScheduledTask[];
  scheduledTasksUnreadCount: number;
  scheduledTasksLoading: boolean;
  scheduledTasksError: string;
  taskDrawerTaskId: string | null;
  setTaskDrawerTaskId: (taskId: string | null) => void;
  openScheduledRunSession: (sessionId: string, taskId: string) => void;
  taskToast: string;
  showTaskToast: (message: string) => void;
  hasMoreSessions: boolean;
  loadingMoreSessions: boolean;
  onLoadMoreSessions: () => Promise<void>;
  onSearchSessions: (query: string) => void;
  create: () => Promise<void>;
  onSaveProject: (
    mode: "create" | "edit",
    projectId: string | null,
    payload: ChatProjectCreate | ChatProjectUpdate,
  ) => Promise<void>;
  onConfirmDeleteProject: (projectId: string) => Promise<void>;
  onTogglePinSession: (sessionId: string, pinned: boolean) => Promise<void>;
  onMoveSessionToProject: (sessionId: string, projectId: string | null) => Promise<void>;
  onCreateScheduledTask: (payload: ScheduledTaskCreate) => Promise<ScheduledTask>;
  onUpdateScheduledTask: (taskId: string, payload: ScheduledTaskUpdate) => Promise<ScheduledTask>;
  onDeleteScheduledTask: (taskId: string) => Promise<void>;
  onTriggerScheduledTask: (taskId: string) => Promise<ScheduledTaskRun>;
  onMarkScheduledTaskRead: (taskId: string) => Promise<void>;
  sidebarError: string;
  agents: Agent[];
  selectedAgent: string | null;
  setSelectedAgent: (id: string | null) => void;
  reportError: (error: unknown) => void;
  user: UserSession | null;
  authRequired: boolean;
  onLogout: () => void;
  onAuthRequired: () => void;
};

function Workspace(props: WorkspaceProps) {
  const chat = useConversation(
    props.sessionId,
    props.select,
    props.refresh,
    props.selectedAgent,
    props.onAuthRequired,
    props.authRequired,
  );
  const running = isActive(chat.run);
  const activeAgentId = props.sessionId
    ? (chat.sessionAgent ?? props.sessions.find((s) => s.id === props.sessionId)?.agent_id ?? null)
    : props.selectedAgent;
  const activeAgent = props.agents.find((agent) => agent.id === activeAgentId);
  return (
    <DesktopWorkspaceProvider
      sessionId={props.sessionId}
      localWorkspaceAvailable={Boolean(activeAgent?.local_workspace_available)}
      disabled={chat.loading || chat.sending || running}
    >
      <WorkspaceBody
        {...props}
        chat={chat}
        activeAgentId={activeAgentId}
        activeAgent={activeAgent}
      />
    </DesktopWorkspaceProvider>
  );
}

function WorkspaceBody({
  sessionId,
  viewingProjectId,
  creatingProject,
  viewingScheduledTasks,
  switchSession,
  selectProject,
  openCreateProject,
  openScheduledTasks,
  refresh,
  sessions,
  projects,
  scheduledTasks,
  scheduledTasksUnreadCount,
  scheduledTasksLoading,
  scheduledTasksError,
  taskDrawerTaskId,
  setTaskDrawerTaskId,
  openScheduledRunSession,
  taskToast,
  showTaskToast,
  hasMoreSessions,
  loadingMoreSessions,
  onLoadMoreSessions,
  onSearchSessions,
  create,
  onSaveProject,
  onConfirmDeleteProject,
  onTogglePinSession,
  onMoveSessionToProject,
  onCreateScheduledTask,
  onUpdateScheduledTask,
  onDeleteScheduledTask,
  onTriggerScheduledTask,
  onMarkScheduledTaskRead,
  sidebarError,
  agents,
  setSelectedAgent,
  reportError,
  user,
  onLogout,
  onAuthRequired,
  chat,
  activeAgentId,
  activeAgent,
}: WorkspaceProps & {
  chat: ReturnType<typeof useConversation>;
  activeAgentId: string | null;
  activeAgent: Agent | undefined;
}) {
  const desktopWorkspace = useDesktopWorkspace();
  const running = isActive(chat.run);
  const [webSearchAgent, setWebSearchAgent] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>();
  const [attachmentNotice, setAttachmentNotice] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [exportOpen, setExportOpen] = useState(false);
  const [pendingFeedbackRunId, setPendingFeedbackRunId] = useState<string | null>(null);
  const [projectDialog, setProjectDialog] = useState<{
    open: boolean;
    mode: "create" | "edit";
    project: ChatProject | null;
    focusInstructions: boolean;
  }>({ open: false, mode: "create", project: null, focusInstructions: false });
  const [deletingProject, setDeletingProject] = useState<ChatProject | null>(null);
  const [taskDialog, setTaskDialog] = useState<{
    open: boolean;
    mode: "create" | "edit";
    task: ScheduledTask | null;
  }>({ open: false, mode: "create", task: null });
  const [deletingTask, setDeletingTask] = useState<ScheduledTask | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [taskActionError, setTaskActionError] = useState("");
  const prevRunRef = useRef<{ id: string; status: string } | null>(null);
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    const focusComposer = () => {
      window.requestAnimationFrame(() => {
        const input = document.querySelector<HTMLTextAreaElement>(".aui-composer-input");
        input?.focus();
      });
    };
    const offFocus = bridge.onFocusComposer?.(focusComposer);
    const offNewChat = bridge.onNewChat?.(() => {
      void create();
      focusComposer();
    });
    const offOpenSession = bridge.onOpenSession?.(({ sessionId: targetId }) => {
      if (targetId) switchSession(targetId);
    });
    return () => {
      offFocus?.();
      offNewChat?.();
      offOpenSession?.();
    };
  }, [create, switchSession]);
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.setProgressBar) return;
    void bridge.setProgressBar(running ? 2 : -1).catch(() => undefined);
    return () => {
      void bridge.setProgressBar?.(-1).catch(() => undefined);
    };
  }, [running]);
  useEffect(() => {
    const bridge = getDesktopBridge();
    const currentRun = chat.run;
    const prev = prevRunRef.current;
    if (
      bridge?.notify &&
      currentRun &&
      prev &&
      prev.id === currentRun.id &&
      (prev.status === "queued" || prev.status === "running") &&
      (currentRun.status === "succeeded" ||
        currentRun.status === "failed" ||
        currentRun.status === "waiting_input")
    ) {
      const title =
        currentRun.status === "waiting_input"
          ? "企好AI · 等待你的回答"
          : currentRun.status === "succeeded"
            ? "企好AI · 回复已完成"
            : "企好AI · 任务执行异常";
      const body =
        (sessions.find((item) => item.id === sessionId)?.title ?? chat.sessionTitle ?? "").trim() ||
        "点击查看最新结果";
      void bridge.notify({ title, body, sessionId: sessionId ?? undefined }).catch(() => undefined);
    }
    prevRunRef.current = currentRun ? { id: currentRun.id, status: currentRun.status } : null;
  }, [chat.run, chat.sessionTitle, sessionId, sessions]);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k"
      ) {
        if (
          settingsOpen ||
          projectDialog.open ||
          deletingProject ||
          taskDialog.open ||
          deletingTask ||
          event.defaultPrevented
        ) {
          return;
        }
        event.preventDefault();
        void create();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [create, deletingProject, deletingTask, projectDialog.open, settingsOpen, taskDialog.open]);
  const showRunOutcome = chat.run != null && !running && chat.run.status !== "succeeded";
  const waitingInput = chat.run?.status === "waiting_input";
  const convertMessages = useMemo(() => createThreadMessageConverter(), []);
  const messages = useMemo(
    () => convertMessages(chat.messages, chat.runs, chat.run, chat.events, chat.feedbackByRun),
    [convertMessages, chat.messages, chat.runs, chat.run, chat.events, chat.feedbackByRun],
  );
  const activeAgentName = activeAgent?.name ?? (activeAgentId ? "已绑定 Agent" : "选择 Agent");
  const models = activeAgent?.models ?? [];
  const preferredModel = selectedModel ?? chat.run?.snapshot?.model_id;
  const activeModel = models.find((model) => model.id === preferredModel) ?? models[0];
  const modelId = activeModel?.id;
  const [attachmentAdapter] = useState(() =>
    createChatAttachmentAdapter({
      onNotice: setAttachmentNotice,
    }),
  );
  useEffect(() => {
    attachmentAdapter.setContext({
      sessionId,
      modelName: activeModel?.name ?? "",
      modelVision: Boolean(activeModel?.vision),
    });
  }, [attachmentAdapter, sessionId, activeModel?.name, activeModel?.vision]);
  const activeSession = sessionId ? (sessions.find((s) => s.id === sessionId) ?? null) : null;
  const viewingProject =
    !sessionId && viewingProjectId
      ? (projects.find((item) => item.id === viewingProjectId) ?? null)
      : null;
  const activeSessionProject = activeSession?.project_id
    ? (projects.find((item) => item.id === activeSession.project_id) ?? null)
    : null;
  const activeSessionScheduledTaskId =
    activeSession?.scheduled_task_id ?? chat.sessionScheduledTaskId ?? null;
  const activeSessionTitle = (activeSession?.title ?? chat.sessionTitle ?? "").trim() || "新对话";
  const drawerTask = taskDrawerTaskId
    ? (scheduledTasks.find((item) => item.id === taskDrawerTaskId) ?? null)
    : null;
  async function handleToggleTaskEnabled(task: ScheduledTask, nextEnabled: boolean) {
    if (nextEnabled && (task.status === "expired" || task.status === "completed")) {
      setTaskDialog({ open: true, mode: "edit", task });
      return;
    }
    setBusyTaskId(task.id);
    setTaskActionError("");
    try {
      await onUpdateScheduledTask(task.id, { enabled: nextEnabled });
      showTaskToast(nextEnabled ? "任务已开启" : "任务已关闭");
    } catch (failure) {
      setTaskActionError(failure instanceof Error ? failure.message : errorText(failure));
    } finally {
      setBusyTaskId(null);
    }
  }
  async function handleRunTaskNow(task: ScheduledTask) {
    setBusyTaskId(task.id);
    setTaskActionError("");
    try {
      const created = await onTriggerScheduledTask(task.id);
      if (task.has_unread) {
        void onMarkScheduledTaskRead(task.id);
      }
      if (created.session_id) {
        openScheduledRunSession(created.session_id, task.id);
      } else {
        setTaskDrawerTaskId(task.id);
      }
      showTaskToast("已开始执行");
    } catch (failure) {
      setTaskActionError(errorText(failure));
    } finally {
      setBusyTaskId(null);
    }
  }
  async function handleSaveTaskDialog(payload: ScheduledTaskCreate | ScheduledTaskUpdate) {
    if (taskDialog.mode === "create") {
      await onCreateScheduledTask(payload as ScheduledTaskCreate);
      showTaskToast("已创建定时任务");
    } else if (taskDialog.task) {
      await onUpdateScheduledTask(taskDialog.task.id, payload as ScheduledTaskUpdate);
      showTaskToast("已保存更改");
    }
  }
  async function handleConfirmDeleteTask(taskId: string) {
    await onDeleteScheduledTask(taskId);
    if (taskDrawerTaskId === taskId) {
      setTaskDrawerTaskId(null);
    }
    showTaskToast("已删除");
  }
  function handleSelectTaskCard(task: ScheduledTask) {
    if (task.has_unread) {
      void onMarkScheduledTaskRead(task.id);
    }
    setTaskDrawerTaskId(taskDrawerTaskId === task.id ? null : task.id);
  }
  const headerProject = viewingProject ?? activeSessionProject;
  const headerProjectColor = headerProject ? getProjectColorStyle(headerProject.color) : null;
  const webSearchEnabled =
    webSearchAgent === activeAgentId &&
    agents.some((agent) => agent.id === activeAgentId && agent.web_search_available);
  const threadList: ExternalStoreThreadListAdapter = {
    threadId: sessionId ?? undefined,
    threads: sessions
      .filter((session) => session.status !== "archived")
      .map((session) => ({
        status: "regular" as const,
        id: session.id,
        title: session.title,
        ...(session.updated_at ? { lastMessageAt: new Date(session.updated_at) } : {}),
      })),
    archivedThreads: sessions
      .filter((session) => session.status === "archived")
      .map((session) => ({
        status: "archived" as const,
        id: session.id,
        title: session.title,
        ...(session.updated_at ? { lastMessageAt: new Date(session.updated_at) } : {}),
      })),
    onSwitchToNewThread: create,
    onSwitchToThread: async (id) => {
      const target = sessions.find((session) => session.id === id);
      if (target?.status === "archived") {
        await api("/sessions/" + id + "/unarchive", { method: "POST" });
        await refresh();
      }
      switchSession(id);
    },
    onRename: async (id, title) => {
      try {
        await api("/sessions/" + id, {
          method: "PATCH",
          body: JSON.stringify({ title }),
        });
        await refresh();
      } catch (error) {
        reportError(error);
        throw error;
      }
    },
    onArchive: async (id) => {
      try {
        await api("/sessions/" + id + "/archive", { method: "POST" });
        if (id === sessionId) await create();
        await refresh();
      } catch (error) {
        reportError(error);
        throw error;
      }
    },
    onUnarchive: async (id) => {
      try {
        await api("/sessions/" + id + "/unarchive", { method: "POST" });
        await refresh();
      } catch (error) {
        reportError(error);
        throw error;
      }
    },
    onDelete: async (id) => {
      try {
        await api("/sessions/" + id, { method: "DELETE" });
        if (id === sessionId) await create();
        await refresh();
      } catch (error) {
        reportError(error);
        throw error;
      }
    },
  };
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    suggestions: messages.length === 0 && !viewingProject ? suggestions : [],
    adapters: {
      threadList,
      attachments: attachmentAdapter,
      feedback: {
        submit: ({ message, type }) => {
          if (!message.id.startsWith("run-")) return;
          const targetRunId = message.id.slice(4);
          if (!targetRunId || targetRunId === "optimistic-run") return;
          const existing = chat.feedbackByRun[targetRunId];
          if (existing?.rating === type) {
            if (pendingFeedbackRunId === targetRunId) setPendingFeedbackRunId(null);
            void chat.clearFeedback(targetRunId);
            return;
          }
          if (type === "negative") {
            setPendingFeedbackRunId(targetRunId);
          } else if (pendingFeedbackRunId === targetRunId) {
            setPendingFeedbackRunId(null);
          }
          void chat.submitFeedback(targetRunId, { rating: type });
        },
      },
    },
    convertMessage: asThreadMessage,
    isRunning: running,
    isLoading: chat.loading,
    isSendDisabled: chat.loading || chat.sending || !activeAgentId,
    onNew: async (message) => {
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      const uploadedAttachments: ChatAttachment[] = [];
      for (const att of message.attachments ?? []) {
        const resolved = attachmentAdapter.resolveUploaded(att.id);
        if (resolved) uploadedAttachments.push(resolved);
      }
      if (!text.trim() && uploadedAttachments.length === 0) return;
      setAttachmentNotice("");
      const effectiveText = text.trim()
        ? text
        : uploadedAttachments.every((item) => item.kind === "image")
          ? "请查看图片并说明内容。"
          : "请阅读并分析我上传的附件。";
      await chat.send(
        effectiveText,
        undefined,
        webSearchEnabled,
        modelId,
        desktopWorkspace?.prepareWorkspaceForRun,
        uploadedAttachments.length ? uploadedAttachments : undefined,
        undefined,
        viewingProject?.id ?? null,
      );
    },
    onEdit: async (message) => {
      if (running || chat.sending || !sessionId || !message.sourceId) return;
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim();
      if (!text) return;
      setPendingFeedbackRunId(null);
      setAttachmentNotice("");
      await chat.send(
        text,
        undefined,
        webSearchEnabled,
        modelId,
        desktopWorkspace?.prepareWorkspaceForRun,
        undefined,
        { editMessageId: message.sourceId },
      );
    },
    onReload: async (parentId) => {
      if (running || chat.sending || !sessionId || !parentId) return;
      const targetRun = [...chat.runs].reverse().find((item) => item.user_message_id === parentId);
      if (!targetRun) return;
      setPendingFeedbackRunId(null);
      setAttachmentNotice("");
      await chat.send(
        targetRun.input,
        undefined,
        webSearchEnabled,
        modelId,
        desktopWorkspace?.prepareWorkspaceForRun,
        undefined,
        { regenerateRunId: targetRun.id },
      );
    },
    onCancel: chat.cancel,
  });
  const hasRunNotice =
    Boolean(attachmentNotice) ||
    Boolean(chat.compactionError) ||
    Boolean(chat.error) ||
    Boolean(desktopWorkspace?.notice) ||
    (!chat.connected && running) ||
    showRunOutcome;
  const succeededRuns = useMemo(
    () => chat.runs.filter((item) => item.status === "succeeded"),
    [chat.runs],
  );
  const unsummarizedSucceededCount = useMemo(() => {
    const cursorRunId = chat.contextSummary?.summarized_until_run_id;
    if (!cursorRunId) return succeededRuns.length;
    const idx = succeededRuns.findIndex((item) => item.id === cursorRunId);
    return idx >= 0 ? succeededRuns.length - (idx + 1) : succeededRuns.length;
  }, [succeededRuns, chat.contextSummary?.summarized_until_run_id]);
  const summaryMatchedInMessages = useMemo(() => {
    const cursorRunId = chat.contextSummary?.summarized_until_run_id;
    if (!cursorRunId) return false;
    const targetId = `run-${cursorRunId}`;
    return messages.some((item) => item.role === "assistant" && item.id === targetId);
  }, [messages, chat.contextSummary?.summarized_until_run_id]);
  const showCompactButton = Boolean(sessionId && succeededRuns.length >= 3);
  const compactButtonDisabled =
    running || chat.loading || chat.sending || chat.compacting || unsummarizedSucceededCount <= 2;
  const runNotice = hasRunNotice ? (
    <div
      data-slot="run-notice"
      role="status"
      className="fade-in animate-in mx-auto flex max-h-[40dvh] w-full max-w-[48rem] flex-col gap-1.5 px-4 pb-1 text-sm duration-200 motion-reduce:animate-none"
    >
      {attachmentNotice && (
        <ErrorState
          title="附件提示"
          detail={attachmentNotice}
          retryLabel="知道了"
          onRetry={() => setAttachmentNotice("")}
        />
      )}
      {chat.compactionError && (
        <ErrorState
          title="上下文压缩提示"
          detail={chat.compactionError}
          retryLabel="知道了"
          onRetry={() => chat.clearCompactionError()}
        />
      )}
      {desktopWorkspace?.notice && (
        <ErrorState title="本地工作区提示" detail={desktopWorkspace.notice} />
      )}
      {chat.error && (
        <ErrorState
          title="请求异常"
          detail={
            <span className="flex flex-col gap-1">
              <span>{chat.error}</span>
              {chat.requestId && (
                <details className="group/detail">
                  <summary className="cursor-pointer text-xs select-none">技术详情</summary>
                  <span className="mt-1 flex flex-col gap-0.5 font-mono text-[11px] wrap-anywhere">
                    <span>请求 ID：{chat.requestId}</span>
                  </span>
                </details>
              )}
            </span>
          }
          retryLabel="重试请求"
          onRetry={() => void chat.resend()}
        />
      )}
      {!chat.connected && running && <ConnectionState phase="reconnecting" />}
      <RunOutcome
        run={chat.run}
        onRetry={() => {
          if (chat.run)
            void chat.send(
              chat.run.input,
              chat.run.id,
              webSearchEnabled,
              modelId,
              desktopWorkspace?.prepareWorkspaceForRun,
            );
        }}
        disabled={chat.sending}
      />
    </div>
  ) : null;
  const sessionOrganization = useMemo<SessionOrganizationValue>(
    () => ({
      projects,
      sessions,
      activeSessionId: sessionId,
      viewingProjectId: viewingProject?.id ?? null,
      creatingProject,
      viewingScheduledTasks,
      scheduledTasksUnreadCount,
      hasMoreSessions,
      loadingMoreSessions,
      onLoadMoreSessions,
      onSearchSessions,
      onSelectProject: selectProject,
      onOpenScheduledTasks: openScheduledTasks,
      onSelectSession: (id) => {
        void threadList.onSwitchToThread?.(id);
      },
      onOpenCreateProject: openCreateProject,
      onOpenEditProject: (project, focusInstructions = false) =>
        setProjectDialog({ open: true, mode: "edit", project, focusInstructions }),
      onRenameProject: async (projectId, name) => {
        await onSaveProject("edit", projectId, { name });
      },
      onRequestDeleteProject: (project) => setDeletingProject(project),
      onTogglePinSession,
      onMoveSessionToProject,
      onRenameSession: async (id, title) => {
        await threadList.onRename?.(id, title);
      },
      onArchiveSession: async (id) => {
        await threadList.onArchive?.(id);
      },
      onDeleteSession: async (id) => {
        await threadList.onDelete?.(id);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      projects,
      sessions,
      sessionId,
      viewingProject?.id,
      creatingProject,
      viewingScheduledTasks,
      scheduledTasksUnreadCount,
      hasMoreSessions,
      loadingMoreSessions,
      onLoadMoreSessions,
      onSearchSessions,
      selectProject,
      openCreateProject,
      openScheduledTasks,
      onTogglePinSession,
      onMoveSessionToProject,
    ],
  );
  return (
    <AgentSelection.Provider
      value={{
        agents,
        value: activeAgentId,
        disabled: !!sessionId || chat.sending,
        onChange: (value) => {
          setWebSearchAgent(null);
          setSelectedModel(undefined);
          setSelectedAgent(value);
        },
        webSearchEnabled,
        webSearchDisabled: chat.loading || chat.sending || running,
        onWebSearchChange: (enabled) => setWebSearchAgent(enabled ? activeAgentId : null),
      }}
    >
      <SessionOrganizationProvider value={sessionOrganization}>
        <AssistantRuntimeProvider runtime={runtime}>
          <AttachmentErrorListener onNotice={setAttachmentNotice} />
          <ReferenceSidebarProvider key={`${user?.tenant_id ?? ""}:${user?.user_id ?? ""}`}>
            <WorkOrderCardToolUI />
            <PresentToolUI />
            <OfficeToolUIs />
            <SandboxToolUI />
            <QuestionToolUI />
            <ConfirmActionToolUI />
            <TodoToolUI />
            <div className="flex h-dvh min-h-0 flex-col overflow-hidden">
              <DesktopTitleBar
                subtitle={
                  viewingScheduledTasks
                    ? "定时任务"
                    : viewingProject
                      ? viewingProject.name
                      : sessionId || messages.length > 0
                        ? activeSessionTitle
                        : undefined
                }
                activeFolderName={
                  desktopWorkspace?.mode === "local" ? desktopWorkspace.folder?.name : null
                }
              />
              <SidebarProvider className="min-h-0 flex-1 overflow-hidden">
                <ThreadListSidebar
                  variant="inset"
                  user={user}
                  onLogout={onLogout}
                  onOpenSettings={(nextTab) => {
                    setSettingsTab(nextTab);
                    setSettingsOpen(true);
                  }}
                />
                {settingsOpen && (
                  <Suspense fallback={null}>
                    <SettingsDialog
                      open={settingsOpen}
                      onOpenChange={setSettingsOpen}
                      tab={settingsTab}
                      onTabChange={setSettingsTab}
                      user={user}
                      onLogout={onLogout}
                      onAuthRequired={onAuthRequired}
                    />
                  </Suspense>
                )}
                {projectDialog.open && (
                  <Suspense fallback={null}>
                    <ProjectDialog
                      open={projectDialog.open}
                      mode={projectDialog.mode}
                      project={projectDialog.project}
                      focusInstructions={projectDialog.focusInstructions}
                      onOpenChange={(open) => setProjectDialog((prev) => ({ ...prev, open }))}
                      onSave={(payload) =>
                        onSaveProject(
                          projectDialog.mode,
                          projectDialog.project?.id ?? null,
                          payload,
                        )
                      }
                    />
                  </Suspense>
                )}
                {deletingProject && (
                  <Suspense fallback={null}>
                    <DeleteProjectDialog
                      project={deletingProject}
                      onOpenChange={(open) => {
                        if (!open) setDeletingProject(null);
                      }}
                      onConfirm={onConfirmDeleteProject}
                    />
                  </Suspense>
                )}
                {taskDialog.open && (
                  <Suspense fallback={null}>
                    <ScheduledTaskDialog
                      open={taskDialog.open}
                      mode={taskDialog.mode}
                      task={taskDialog.task}
                      agents={agents}
                      defaultAgentId={activeAgentId}
                      onOpenChange={(open) => setTaskDialog((prev) => ({ ...prev, open }))}
                      onSave={handleSaveTaskDialog}
                    />
                  </Suspense>
                )}
                {deletingTask && (
                  <Suspense fallback={null}>
                    <DeleteScheduledTaskDialog
                      task={deletingTask}
                      onOpenChange={(open) => {
                        if (!open) setDeletingTask(null);
                      }}
                      onConfirm={handleConfirmDeleteTask}
                    />
                  </Suspense>
                )}
                {taskToast && (
                  <div
                    role="status"
                    data-slot="eap_scheduled-task-toast"
                    className="bg-[var(--action-ink)] text-[var(--action-ink-foreground)] fade-in animate-in fixed top-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium shadow-lg duration-150"
                  >
                    <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span>{taskToast}</span>
                  </div>
                )}
                <SidebarInset className="min-h-0 min-w-0 flex-row overflow-hidden">
                  <div className="bg-background md:ring-border flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:rounded-[14px] md:shadow-[0_1px_3px_rgba(15,23,42,0.03)] md:ring-1 dark:md:shadow-none">
                    <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 px-4">
                      <div className="flex min-w-0 items-center gap-2">
                        <HeaderSidebarTrigger />
                        {viewingScheduledTasks ? (
                          <h1 className="sr-only">定时任务</h1>
                        ) : viewingProject && headerProjectColor ? (
                          <div className="flex min-w-0 items-center gap-2">
                            <ProjectIconView
                              icon={viewingProject.icon}
                              className={`size-4 shrink-0 ${headerProjectColor.iconClass}`}
                            />
                            <h1
                              className="min-w-0 max-w-[42ch] truncate text-[13.5px] font-medium"
                              title={viewingProject.name}
                            >
                              {viewingProject.name}
                            </h1>
                          </div>
                        ) : sessionId || messages.length > 0 ? (
                          <div className="flex min-w-0 items-center gap-1.5">
                            {activeSessionProject && headerProjectColor ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => selectProject(activeSessionProject.id)}
                                  title={`返回项目「${activeSessionProject.name}」主页`}
                                  className="hover:bg-accent flex max-w-[14rem] shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition-colors"
                                >
                                  <ProjectIconView
                                    icon={activeSessionProject.icon}
                                    className={`size-3.5 shrink-0 ${headerProjectColor.iconClass}`}
                                  />
                                  <span className="truncate">{activeSessionProject.name}</span>
                                </button>
                                <span
                                  aria-hidden="true"
                                  className="text-muted-foreground/50 text-xs"
                                >
                                  /
                                </span>
                              </>
                            ) : activeSessionScheduledTaskId ? (
                              <>
                                <button
                                  type="button"
                                  data-slot="eap_scheduled-session-breadcrumb"
                                  onClick={openScheduledTasks}
                                  title="返回定时任务"
                                  className="hover:bg-accent text-muted-foreground hover:text-foreground flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition-colors"
                                >
                                  <AlarmClockCheckIcon
                                    aria-hidden="true"
                                    className="size-3.5 shrink-0"
                                  />
                                  <span>定时任务</span>
                                </button>
                                <span
                                  aria-hidden="true"
                                  className="text-muted-foreground/50 text-xs"
                                >
                                  /
                                </span>
                              </>
                            ) : null}
                            <h1
                              className="text-foreground/90 min-w-0 max-w-[42ch] truncate text-[13.5px] font-medium"
                              title={activeSessionTitle}
                            >
                              {activeSessionTitle}
                            </h1>
                          </div>
                        ) : (
                          <h1 className="sr-only">{activeSessionTitle}</h1>
                        )}
                      </div>
                      {!viewingScheduledTasks && (
                        <div className="flex shrink-0 items-center gap-2">
                          {/* 空闲时不再重复“选择 Agent”：Agent 名由输入框里的选择器承担。 */}
                          {(running || waitingInput || chat.run?.status === "failed") && (
                            <AgentStatus
                              state={running ? "working" : waitingInput ? "waiting" : "failed"}
                              label={
                                waitingInput
                                  ? `${activeAgentName} · 等待回答`
                                  : running
                                    ? `${activeAgentName} · 执行中`
                                    : `${activeAgentName} · 执行失败`
                              }
                            />
                          )}
                          {showCompactButton && (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={compactButtonDisabled}
                              aria-label="压缩上下文"
                              title={
                                unsummarizedSucceededCount <= 2
                                  ? "当前已是最新压缩状态，再进行几轮对话后可继续压缩"
                                  : "将较早对话压缩为滚动摘要以节省上下文（原始记录完整保留）"
                              }
                              onClick={() => void chat.compact()}
                            >
                              {chat.compacting ? (
                                <Loader2Icon className="animate-spin" />
                              ) : (
                                <SparklesIcon />
                              )}
                              <span>{chat.compacting ? "压缩中…" : "压缩上下文"}</span>
                            </Button>
                          )}
                          {messages.length > 0 && (
                            <Popover open={exportOpen} onOpenChange={setExportOpen}>
                              <PopoverTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-label="导出对话"
                                  title="导出当前整段对话为 Markdown 或 PDF"
                                >
                                  <DownloadIcon />
                                  <span>导出</span>
                                </Button>
                              </PopoverTrigger>
                              <PopoverContent
                                align="end"
                                sideOffset={6}
                                data-slot="eap_export-menu"
                                className="w-52 rounded-xl p-1.5"
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setExportOpen(false);
                                    void import("./lib/export-conversation").then(
                                      ({ downloadConversationMarkdown }) => {
                                        downloadConversationMarkdown({
                                          title: activeSessionTitle,
                                          messages: chat.messages,
                                          runs: chat.runs,
                                          contextSummary: chat.contextSummary,
                                        });
                                      },
                                    );
                                  }}
                                  className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors"
                                >
                                  <FileTextIcon
                                    aria-hidden="true"
                                    className="text-muted-foreground size-3.5 shrink-0"
                                  />
                                  <span>导出为 Markdown (.md)</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setExportOpen(false);
                                    void import("./lib/export-conversation").then(
                                      ({ exportConversationPdf }) => {
                                        exportConversationPdf({
                                          title: activeSessionTitle,
                                          messages: chat.messages,
                                          runs: chat.runs,
                                          contextSummary: chat.contextSummary,
                                        });
                                      },
                                    );
                                  }}
                                  className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors"
                                >
                                  <PrinterIcon
                                    aria-hidden="true"
                                    className="text-muted-foreground size-3.5 shrink-0"
                                  />
                                  <span>导出为 PDF（打印保存）</span>
                                </button>
                              </PopoverContent>
                            </Popover>
                          )}
                          {activeSessionScheduledTaskId &&
                            scheduledTasks.some((t) => t.id === activeSessionScheduledTaskId) && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                data-slot="eap_scheduled-drawer-toggle"
                                aria-label="展开或收起定时任务详情"
                                aria-pressed={taskDrawerTaskId === activeSessionScheduledTaskId}
                                title="定时任务与任务历史"
                                onClick={() =>
                                  setTaskDrawerTaskId(
                                    taskDrawerTaskId === activeSessionScheduledTaskId
                                      ? null
                                      : activeSessionScheduledTaskId,
                                  )
                                }
                                className={
                                  taskDrawerTaskId === activeSessionScheduledTaskId
                                    ? "bg-accent text-foreground size-8 rounded-full"
                                    : "text-muted-foreground hover:text-foreground size-8 rounded-full"
                                }
                              >
                                <AlarmClockCheckIcon className="size-4" />
                              </Button>
                            )}
                          <ReferenceSidebarHeaderToggle />
                        </div>
                      )}
                    </header>
                    <DesktopUpdateBanner
                      onOpenSettings={() => {
                        setSettingsTab("desktop");
                        setSettingsOpen(true);
                      }}
                    />
                    {sidebarError && !viewingScheduledTasks && (
                      <p role="alert" className="text-destructive px-5 py-2 text-sm">
                        {sidebarError}
                      </p>
                    )}
                    {viewingScheduledTasks ? (
                      <Suspense fallback={null}>
                        <ScheduledTasksPage
                          tasks={scheduledTasks}
                          loading={scheduledTasksLoading}
                          error={taskActionError || scheduledTasksError}
                          canCreate={agents.length > 0}
                          selectedTaskId={taskDrawerTaskId}
                          busyTaskId={busyTaskId}
                          onOpenCreate={() =>
                            setTaskDialog({ open: true, mode: "create", task: null })
                          }
                          onOpenEdit={(task) => setTaskDialog({ open: true, mode: "edit", task })}
                          onRequestDelete={(task) => setDeletingTask(task)}
                          onToggleEnabled={handleToggleTaskEnabled}
                          onRunNow={handleRunTaskNow}
                          onSelectTask={handleSelectTaskCard}
                        />
                      </Suspense>
                    ) : (
                      <div className="min-h-0 flex-1">
                        <MessageFallback
                          text={messages
                            .map((message) =>
                              typeof message.content === "string"
                                ? message.content
                                : message.content
                                    .filter((part) => part.type === "text")
                                    .map((part) => part.text)
                                    .join("\n"),
                            )
                            .join("\n\n")}
                        >
                          <ConfirmationToolProvider
                            activeRunId={chat.run?.id ?? null}
                            messages={messages}
                            waiting={waitingInput}
                            enabled={!chat.loading && running && chat.run?.status !== "cancelling"}
                            onDecide={chat.respondToConfirmation}
                            onStop={chat.cancel}
                          >
                            <QuestionToolProvider
                              activeRunId={chat.run?.id ?? null}
                              messages={messages}
                              waiting={waitingInput}
                              enabled={
                                !chat.loading && running && chat.run?.status !== "cancelling"
                              }
                              onAnswer={chat.respondToQuestion}
                              onStop={chat.cancel}
                              onReload={chat.reload}
                            >
                              <ComposerModel.Provider
                                value={{
                                  models,
                                  value: modelId,
                                  disabled: chat.loading || chat.sending || running,
                                  onChange: (nextModel) => {
                                    setAttachmentNotice("");
                                    setSelectedModel(nextModel);
                                  },
                                }}
                              >
                                <RunStopContext.Provider value={() => void chat.cancel()}>
                                  <RunNoticeContext.Provider value={runNotice}>
                                    <ContextSummarySlotContext.Provider
                                      value={{
                                        summary: chat.contextSummary,
                                        matchedInMessages: summaryMatchedInMessages,
                                        pendingFeedbackRunId,
                                        feedbackByRun: chat.feedbackByRun,
                                        onSubmitFeedbackDetail: async (
                                          targetRunId,
                                          reason,
                                          comment,
                                        ) => {
                                          await chat.submitFeedback(targetRunId, {
                                            rating: "negative",
                                            reason,
                                            comment,
                                          });
                                        },
                                        onCloseFeedbackDetail: () => setPendingFeedbackRunId(null),
                                      }}
                                    >
                                      <ProjectOverviewSlotContext.Provider
                                        value={{
                                          project: viewingProject,
                                          sessions,
                                          onSelectSession: (id) => {
                                            void threadList.onSwitchToThread?.(id);
                                          },
                                          onUpdateProject: async (projectId, payload) => {
                                            await onSaveProject("edit", projectId, payload);
                                          },
                                          onDeleteProject: (project) => setDeletingProject(project),
                                          onTogglePin: onTogglePinSession,
                                          onRemoveFromProject: (id) =>
                                            onMoveSessionToProject(id, null),
                                        }}
                                      >
                                        {creatingProject ? (
                                          <Suspense fallback={null}>
                                            <ProjectCreateView
                                              onCreate={(payload) =>
                                                onSaveProject("create", null, payload)
                                              }
                                              onCancel={() => void create()}
                                            />
                                          </Suspense>
                                        ) : (
                                          <Thread
                                            autoFocus={false}
                                            components={{
                                              Welcome: viewingProject
                                                ? ProjectOverviewWelcomeSlot
                                                : undefined,
                                              EmptyBelow: viewingProject
                                                ? ProjectOverviewSessionsSlot
                                                : undefined,
                                              dockComposerOnEmpty: Boolean(viewingProject),
                                              composerPlaceholder: viewingProject
                                                ? `在“${viewingProject.name}”中开始对话…`
                                                : undefined,
                                              ComposerExtra: ComposerOptions,
                                              ComposerEnd: ComposerModelSelector,
                                              ComposerBelow: DesktopWorkspaceControls,
                                              ComposerPanel: ComposerDockPanel,
                                              ThreadNotice: ThreadNoticeSlot,
                                              MessageAfter: ContextSummaryAfterMessage,
                                              ThreadTop: ContextSummaryTopFallback,
                                            }}
                                          />
                                        )}
                                      </ProjectOverviewSlotContext.Provider>
                                    </ContextSummarySlotContext.Provider>
                                  </RunNoticeContext.Provider>
                                </RunStopContext.Provider>
                              </ComposerModel.Provider>
                            </QuestionToolProvider>
                          </ConfirmationToolProvider>
                        </MessageFallback>
                      </div>
                    )}
                  </div>
                  {drawerTask ? (
                    <Suspense fallback={null}>
                      <ScheduledTaskDrawer
                        task={drawerTask}
                        agents={agents}
                        activeSessionId={sessionId}
                        busy={busyTaskId === drawerTask.id}
                        onClose={() => setTaskDrawerTaskId(null)}
                        onToggleEnabled={handleToggleTaskEnabled}
                        onRunNow={handleRunTaskNow}
                        onEdit={(task) => setTaskDialog({ open: true, mode: "edit", task })}
                        onDelete={(task) => setDeletingTask(task)}
                        onSelectRunSession={(targetSessionId, taskId) => {
                          if (drawerTask.has_unread) void onMarkScheduledTaskRead(taskId);
                          openScheduledRunSession(targetSessionId, taskId);
                        }}
                      />
                    </Suspense>
                  ) : (
                    !viewingScheduledTasks && <ReferenceInspectorSidebar />
                  )}
                </SidebarInset>
              </SidebarProvider>
            </div>
          </ReferenceSidebarProvider>
        </AssistantRuntimeProvider>
      </SessionOrganizationProvider>
    </AgentSelection.Provider>
  );
}

const SESSION_PAGE_SIZE = 30;

function mergeSessionLists(primary: Session[], secondary: Session[]): Session[] {
  const seen = new Set<string>();
  const merged: Session[] = [];
  for (const item of [...primary, ...secondary]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}

export function App() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [hasMoreSessions, setHasMoreSessions] = useState(false);
  const [loadingMoreSessions, setLoadingMoreSessions] = useState(false);
  const loadedOffsetRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const [projects, setProjects] = useState<ChatProject[]>([]);
  const [scheduledTasks, setScheduledTasks] = useState<ScheduledTask[]>([]);
  const [scheduledTasksUnreadCount, setScheduledTasksUnreadCount] = useState(0);
  const [scheduledTasksLoading, setScheduledTasksLoading] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    return !params.get("session") && !params.get("project") && params.get("view") === "tasks";
  });
  const [scheduledTasksError, setScheduledTasksError] = useState("");
  const [taskDrawerTaskId, setTaskDrawerTaskId] = useState<string | null>(null);
  const [taskToast, setTaskToast] = useState("");
  const taskToastTimerRef = useRef<number | null>(null);
  const showTaskToast = useCallback((message: string) => {
    setTaskToast(message);
    if (taskToastTimerRef.current !== null) {
      window.clearTimeout(taskToastTimerRef.current);
    }
    taskToastTimerRef.current = window.setTimeout(() => {
      setTaskToast("");
      taskToastTimerRef.current = null;
    }, 2400);
  }, []);
  useEffect(
    () => () => {
      if (taskToastTimerRef.current !== null) {
        window.clearTimeout(taskToastTimerRef.current);
      }
    },
    [],
  );
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [user, setUser] = useState<UserSession | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [selected, setSelected] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("session"),
  );
  const [viewingProjectId, setViewingProjectId] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("session")
        ? null
        : new URLSearchParams(window.location.search).get("project"),
  );
  const [creatingProject, setCreatingProject] = useState(false);
  const [viewingScheduledTasks, setViewingScheduledTasks] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    return !params.get("session") && !params.get("project") && params.get("view") === "tasks";
  });
  const [error, setError] = useState("");
  const [workspaceKey, setWorkspaceKey] = useState<string>(() =>
    typeof window === "undefined"
      ? "new-0"
      : (new URLSearchParams(window.location.search).get("session") ?? "new-0"),
  );
  const handleAuthFailure = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.code === "user_auth_required") {
      setAuthRequired(true);
      setUser(null);
      setSessions([]);
      setHasMoreSessions(false);
      loadedOffsetRef.current = 0;
      setProjects([]);
      setScheduledTasks([]);
      setScheduledTasksUnreadCount(0);
      setAgents([]);
      setAgentsLoaded(false);
      setError("");
      return true;
    }
    return false;
  }, []);
  const refreshScheduledTasks = useCallback(
    (showLoading = false) => {
      if (showLoading) setScheduledTasksLoading(true);
      void listScheduledTasks()
        .then((res) => {
          const items = Array.isArray(res?.items) ? res.items : [];
          setScheduledTasks(items);
          setScheduledTasksUnreadCount(
            typeof res?.unread_count === "number" ? res.unread_count : 0,
          );
          setScheduledTasksError("");
        })
        .catch((failure: unknown) => {
          if (handleAuthFailure(failure)) return;
          if (
            failure instanceof ApiError &&
            (failure.code === "not_found" || failure.code === "schedules_unavailable")
          ) {
            setScheduledTasks([]);
            setScheduledTasksUnreadCount(0);
            return;
          }
          setScheduledTasksError(errorText(failure));
        })
        .finally(() => {
          setScheduledTasksLoading(false);
        });
    },
    [handleAuthFailure],
  );
  const loadCatalogAndSessions = useCallback(() => {
    const fetchLimit = Math.max(SESSION_PAGE_SIZE, loadedOffsetRef.current || SESSION_PAGE_SIZE);
    void listSessions({ limit: Math.min(200, fetchLimit), offset: 0 })
      .then((items) => {
        setSessions(items);
        loadedOffsetRef.current = items.length;
        setHasMoreSessions(items.length >= Math.min(200, fetchLimit));
        setError("");
      })
      .catch((failure: unknown) => {
        if (!handleAuthFailure(failure)) setError(errorText(failure));
      });
    void listProjects()
      .then((items) => {
        setProjects(Array.isArray(items) ? items : []);
      })
      .catch((failure: unknown) => {
        if (!handleAuthFailure(failure)) {
          // Projects list degrades gracefully when unavailable in legacy mocks.
          setProjects([]);
        }
      });
    refreshScheduledTasks(false);
    void api<Agent[]>("/agents")
      .then((items) => {
        setAgents(items);
        setSelectedAgent((current) =>
          items.some((agent) => agent.id === current) ? current : (items[0]?.id ?? null),
        );
      })
      .catch((failure: unknown) => {
        if (!handleAuthFailure(failure)) setError(errorText(failure));
      })
      .finally(() => {
        setAgentsLoaded(true);
      });
  }, [handleAuthFailure, refreshScheduledTasks]);
  const handleLoadMoreSessions = useCallback(async () => {
    if (loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMoreSessions(true);
    try {
      const offset = loadedOffsetRef.current;
      const batch = await listSessions({ limit: SESSION_PAGE_SIZE, offset });
      if (batch.length === 0) {
        setHasMoreSessions(false);
        return;
      }
      loadedOffsetRef.current = offset + batch.length;
      setSessions((prev) => mergeSessionLists(prev, batch));
      setHasMoreSessions(batch.length >= SESSION_PAGE_SIZE);
    } catch (failure: unknown) {
      handleAuthFailure(failure);
    } finally {
      loadingMoreRef.current = false;
      setLoadingMoreSessions(false);
    }
  }, [handleAuthFailure]);
  const handleSearchSessions = useCallback(
    (query: string) => {
      const trimmed = query.trim();
      if (!trimmed) return;
      void listSessions({ limit: 50, q: trimmed })
        .then((matches) => {
          if (matches.length === 0) return;
          setSessions((prev) => mergeSessionLists(prev, matches));
        })
        .catch((failure: unknown) => {
          handleAuthFailure(failure);
        });
    },
    [handleAuthFailure],
  );
  const refresh = useCallback(() => {
    void api<UserSession | unknown>("/auth/session")
      .then((session) => {
        if (
          session &&
          typeof session === "object" &&
          !Array.isArray(session) &&
          "authenticated" in session
        ) {
          const typed = session as UserSession;
          if (!typed.authenticated) {
            setAuthRequired(true);
            setUser(null);
            setSessions([]);
            setProjects([]);
            setAgents([]);
            setError("");
            return;
          }
          setUser(typed);
          setAuthRequired(false);
        }
        loadCatalogAndSessions();
      })
      .catch((failure: unknown) => {
        if (!handleAuthFailure(failure)) setError(errorText(failure));
      });
  }, [handleAuthFailure, loadCatalogAndSessions]);
  const select = useCallback((id: string) => {
    setCreatingProject(false);
    setViewingProjectId(null);
    setViewingScheduledTasks(false);
    setTaskDrawerTaskId(null);
    setSelected(id);
    setWorkspaceKey(id);
    window.history.replaceState(null, "", `?session=${encodeURIComponent(id)}`);
  }, []);
  const openScheduledRunSession = useCallback((id: string, taskId: string) => {
    setCreatingProject(false);
    setViewingProjectId(null);
    setViewingScheduledTasks(false);
    setTaskDrawerTaskId(taskId);
    setSelected(id);
    setWorkspaceKey(id);
    window.history.replaceState(null, "", `?session=${encodeURIComponent(id)}`);
  }, []);
  const promoteSession = useCallback((id: string) => {
    setCreatingProject(false);
    setViewingProjectId(null);
    setViewingScheduledTasks(false);
    setSelected(id);
    window.history.replaceState(null, "", `?session=${encodeURIComponent(id)}`);
  }, []);
  const selectProject = useCallback((projectId: string) => {
    setCreatingProject(false);
    setSelected(null);
    setViewingScheduledTasks(false);
    setTaskDrawerTaskId(null);
    setViewingProjectId(projectId);
    setWorkspaceKey(`project-${projectId}-${Date.now()}`);
    window.history.replaceState(null, "", `?project=${encodeURIComponent(projectId)}`);
  }, []);
  const openCreateProject = useCallback(() => {
    setSelected(null);
    setViewingProjectId(null);
    setViewingScheduledTasks(false);
    setTaskDrawerTaskId(null);
    setCreatingProject(true);
    setWorkspaceKey(`project-create-${Date.now()}`);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  const openScheduledTasks = useCallback(() => {
    setSelected(null);
    setViewingProjectId(null);
    setCreatingProject(false);
    setTaskDrawerTaskId(null);
    setViewingScheduledTasks(true);
    window.history.replaceState(null, "", "?view=tasks");
    refreshScheduledTasks(true);
  }, [refreshScheduledTasks]);
  const handleCreateScheduledTask = useCallback(
    async (payload: ScheduledTaskCreate) => {
      try {
        const created = await createScheduledTask(payload);
        setScheduledTasks((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
        refreshScheduledTasks(false);
        return created;
      } catch (failure) {
        if (handleAuthFailure(failure)) throw failure;
        throw new Error(errorText(failure), { cause: failure });
      }
    },
    [handleAuthFailure, refreshScheduledTasks],
  );
  const handleUpdateScheduledTask = useCallback(
    async (taskId: string, payload: ScheduledTaskUpdate) => {
      try {
        const updated = await updateScheduledTask(taskId, payload);
        setScheduledTasks((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        refreshScheduledTasks(false);
        return updated;
      } catch (failure) {
        if (handleAuthFailure(failure)) throw failure;
        throw new Error(errorText(failure), { cause: failure });
      }
    },
    [handleAuthFailure, refreshScheduledTasks],
  );
  const handleDeleteScheduledTask = useCallback(
    async (taskId: string) => {
      try {
        await deleteScheduledTask(taskId);
        setScheduledTasks((prev) => prev.filter((item) => item.id !== taskId));
        refreshScheduledTasks(false);
      } catch (failure) {
        if (!handleAuthFailure(failure)) setScheduledTasksError(errorText(failure));
      }
    },
    [handleAuthFailure, refreshScheduledTasks],
  );
  const handleTriggerScheduledTask = useCallback(
    async (taskId: string) => {
      try {
        const run = await triggerScheduledTask(taskId);
        refreshScheduledTasks(false);
        return run;
      } catch (failure) {
        if (handleAuthFailure(failure)) throw failure;
        throw failure;
      }
    },
    [handleAuthFailure, refreshScheduledTasks],
  );
  const handleMarkScheduledTaskRead = useCallback(
    async (taskId: string) => {
      try {
        const updated = await markScheduledTaskRead(taskId);
        setScheduledTasks((prev) => {
          const next = prev.map((item) => (item.id === updated.id ? updated : item));
          setScheduledTasksUnreadCount(next.filter((item) => item.has_unread).length);
          return next;
        });
      } catch (failure) {
        handleAuthFailure(failure);
      }
    },
    [handleAuthFailure],
  );
  const hasActiveScheduledRun = scheduledTasks.some(
    (item) => item.last_run_status === "queued" || item.last_run_status === "running",
  );
  useEffect(() => {
    if (!user?.authenticated) return;
    const intervalMs = viewingScheduledTasks && hasActiveScheduledRun ? 5_000 : 30_000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      refreshScheduledTasks(false);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [user?.authenticated, viewingScheduledTasks, hasActiveScheduledRun, refreshScheduledTasks]);
  const reportError = useCallback(
    (failure: unknown) => {
      if (!handleAuthFailure(failure)) setError(errorText(failure));
    },
    [handleAuthFailure],
  );
  const handleSaveProject = useCallback(
    async (
      mode: "create" | "edit",
      projectId: string | null,
      payload: ChatProjectCreate | ChatProjectUpdate,
    ) => {
      try {
        if (mode === "create") {
          const created = await createProject(payload as ChatProjectCreate);
          setProjects((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
          selectProject(created.id);
        } else if (projectId) {
          const updated = await updateProject(projectId, payload as ChatProjectUpdate);
          setProjects((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        }
        loadCatalogAndSessions();
      } catch (failure) {
        reportError(failure);
        throw new Error(errorText(failure), { cause: failure });
      }
    },
    [loadCatalogAndSessions, reportError, selectProject],
  );
  const handleConfirmDeleteProject = useCallback(
    async (projectId: string) => {
      try {
        await deleteProject(projectId);
        setProjects((prev) => prev.filter((item) => item.id !== projectId));
        setSessions((prev) =>
          prev.map((item) =>
            item.project_id === projectId ? { ...item, project_id: null } : item,
          ),
        );
        if (viewingProjectId === projectId) {
          setViewingProjectId(null);
          setWorkspaceKey(`new-${Date.now()}`);
          window.history.replaceState(null, "", window.location.pathname);
        }
        loadCatalogAndSessions();
      } catch (failure) {
        reportError(failure);
      }
    },
    [loadCatalogAndSessions, reportError, viewingProjectId],
  );
  const handleTogglePinSession = useCallback(
    async (targetSessionId: string, pinned: boolean) => {
      try {
        const updated = await patchSession(targetSessionId, { pinned });
        setSessions((prev) =>
          prev.map((item) =>
            item.id === targetSessionId
              ? {
                  ...item,
                  pinned_at: updated.pinned_at ?? (pinned ? new Date().toISOString() : null),
                }
              : item,
          ),
        );
        loadCatalogAndSessions();
      } catch (failure) {
        reportError(failure);
      }
    },
    [loadCatalogAndSessions, reportError],
  );
  const handleMoveSessionToProject = useCallback(
    async (targetSessionId: string, targetProjectId: string | null) => {
      try {
        const updated = await patchSession(targetSessionId, { project_id: targetProjectId });
        setSessions((prev) =>
          prev.map((item) =>
            item.id === targetSessionId
              ? { ...item, project_id: updated.project_id ?? targetProjectId }
              : item,
          ),
        );
        loadCatalogAndSessions();
      } catch (failure) {
        reportError(failure);
      }
    },
    [loadCatalogAndSessions, reportError],
  );
  const handleAuthRequired = useCallback(() => {
    setAuthRequired(true);
    setUser(null);
  }, []);
  const handleLoggedIn = useCallback(
    (session: UserSession) => {
      setSelected(null);
      setViewingProjectId(null);
      setViewingScheduledTasks(false);
      setWorkspaceKey(`new-${Date.now()}`);
      window.history.replaceState(null, "", window.location.pathname);
      setUser(session);
      setAuthRequired(false);
      setError("");
      loadCatalogAndSessions();
    },
    [loadCatalogAndSessions],
  );
  useEffect(() => {
    refresh();
  }, [refresh]);
  async function create() {
    setCreatingProject(false);
    setViewingProjectId(null);
    setViewingScheduledTasks(false);
    setTaskDrawerTaskId(null);
    setSelected(null);
    setWorkspaceKey(`new-${Date.now()}`);
    window.history.replaceState(null, "", window.location.pathname);
  }
  async function logout() {
    void getDesktopBridge()
      ?.clear()
      .catch(() => undefined);
    try {
      await api("/auth/logout", { method: "POST" });
    } catch {
      // Even if cookie already expired, return to login screen cleanly.
    }
    setUser(null);
    setAuthRequired(true);
    setSessions([]);
    setProjects([]);
    setScheduledTasks([]);
    setScheduledTasksUnreadCount(0);
    setTaskDrawerTaskId(null);
    setAgents([]);
    setAgentsLoaded(false);
    setSelected(null);
    setViewingProjectId(null);
    setViewingScheduledTasks(false);
    setWorkspaceKey(`new-${Date.now()}`);
    window.history.replaceState(null, "", window.location.pathname);
  }
  if (!user) {
    return (
      <div className="flex h-dvh min-h-0 flex-col overflow-hidden">
        <DesktopTitleBar subtitle="企业登录" />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <LoginScreen onLoggedIn={handleLoggedIn} />
        </div>
      </div>
    );
  }
  return (
    <Workspace
      key={workspaceKey}
      sessionId={selected}
      viewingProjectId={viewingProjectId}
      creatingProject={creatingProject}
      viewingScheduledTasks={viewingScheduledTasks}
      select={promoteSession}
      switchSession={select}
      selectProject={selectProject}
      openCreateProject={openCreateProject}
      openScheduledTasks={openScheduledTasks}
      refresh={refresh}
      sessions={sessions}
      projects={projects}
      scheduledTasks={scheduledTasks}
      scheduledTasksUnreadCount={scheduledTasksUnreadCount}
      scheduledTasksLoading={scheduledTasksLoading || !agentsLoaded}
      scheduledTasksError={scheduledTasksError}
      taskDrawerTaskId={taskDrawerTaskId}
      setTaskDrawerTaskId={setTaskDrawerTaskId}
      openScheduledRunSession={openScheduledRunSession}
      taskToast={taskToast}
      showTaskToast={showTaskToast}
      hasMoreSessions={hasMoreSessions}
      loadingMoreSessions={loadingMoreSessions}
      onLoadMoreSessions={handleLoadMoreSessions}
      onSearchSessions={handleSearchSessions}
      create={create}
      onSaveProject={handleSaveProject}
      onConfirmDeleteProject={handleConfirmDeleteProject}
      onTogglePinSession={handleTogglePinSession}
      onMoveSessionToProject={handleMoveSessionToProject}
      onCreateScheduledTask={handleCreateScheduledTask}
      onUpdateScheduledTask={handleUpdateScheduledTask}
      onDeleteScheduledTask={handleDeleteScheduledTask}
      onTriggerScheduledTask={handleTriggerScheduledTask}
      onMarkScheduledTaskRead={handleMarkScheduledTaskRead}
      sidebarError={error}
      agents={agents}
      selectedAgent={selectedAgent}
      setSelectedAgent={setSelectedAgent}
      reportError={reportError}
      user={user}
      authRequired={authRequired}
      onLogout={() => void logout()}
      onAuthRequired={handleAuthRequired}
    />
  );
}
