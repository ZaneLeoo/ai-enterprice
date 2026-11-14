import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type FC,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  AssistantRuntimeProvider,
  type ExternalStoreThreadListAdapter,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { GlobeIcon, LockKeyholeIcon } from "lucide-react";
import { AgentStatus } from "./components/assistant-ui/elements/agent-status";
import { ConnectionState } from "./components/assistant-ui/elements/connection-state";
import { ErrorState } from "./components/assistant-ui/elements/error-state";
import {
  ReferenceInspectorSidebar,
  ReferenceSidebarHeaderToggle,
  ReferenceSidebarProvider,
} from "./components/assistant-ui/elements/knowledge-sources";
import { PresentToolUI } from "./components/assistant-ui/elements/present-tool.aui";
import { OfficeToolUIs } from "./components/assistant-ui/elements/office-tool.aui";
import {
  QuestionComposer,
  QuestionToolProvider,
  QuestionToolUI,
} from "./components/assistant-ui/elements/question-tool.aui";
import { TodoToolUI } from "./components/assistant-ui/elements/todo-tool.aui";
import { paper } from "./components/assistant-ui/elements/surfaces";
import { Thread } from "./components/assistant-ui/elements/thread.aui";
import { ThreadListSidebar } from "./components/assistant-ui/elements/threadlist-sidebar.aui";
import { WorkOrderCardToolUI } from "./components/assistant-ui/elements/work-order-card.aui";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "./components/ui/sidebar";
import {
  ApiError,
  api,
  errorText,
  isActive,
  type Agent,
  type Session,
  type UserSession,
  type UserUsage,
} from "./api";
import { createThreadMessageConverter } from "./transcript";
import { useConversation } from "./useConversation";
import { MessageFallback, RunOutcome } from "./RunDetails";
import { cn } from "./lib/utils";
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
          className="text-muted-foreground aria-pressed:border-blue-400 aria-pressed:bg-blue-100 aria-pressed:text-blue-700 aria-pressed:hover:bg-blue-200 dark:aria-pressed:border-blue-600 dark:aria-pressed:bg-blue-950 dark:aria-pressed:text-blue-300 dark:aria-pressed:hover:bg-blue-900 rounded-full bg-transparent shadow-none"
          aria-label="联网搜索"
          aria-pressed={webSearchEnabled}
          title={webSearchEnabled ? "联网搜索已开启，点击关闭" : "联网搜索已关闭，点击开启"}
          disabled={webSearchDisabled}
          onClick={() => onWebSearchChange(!webSearchEnabled)}
        >
          <GlobeIcon aria-hidden="true" className="size-4" />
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
      <ModelSelectorTrigger aria-label="选择 Agent" size="sm" variant="ghost" disabled={disabled} />
      <ModelSelectorContent searchable />
    </ModelSelectorRoot>
  );
}

const DEFAULT_TENANT_CODE = import.meta.env.VITE_TENANT_CODE ?? "";

function ChatLoginCard({ onLoggedIn }: { onLoggedIn: (session: UserSession) => void }) {
  const [tenantCode, setTenantCode] = useState(DEFAULT_TENANT_CODE);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [loginError, setLoginError] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!username.trim() || !password || submitting) return;
    setSubmitting(true);
    setLoginError("");
    try {
      const session = await api<UserSession>("/auth/login", {
        method: "POST",
        body: JSON.stringify({
          tenant_code: tenantCode.trim(),
          username: username.trim(),
          password,
        }),
      });
      setPassword("");
      onLoggedIn(session);
    } catch (failure) {
      setLoginError(errorText(failure));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex flex-1 items-center justify-center px-4 py-8">
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className={cn(paper, "flex w-full max-w-sm flex-col gap-4 rounded-3xl p-6 shadow-xs")}
      >
        <div className="flex items-center gap-3">
          <span className="bg-foreground/[0.06] text-foreground flex size-10 shrink-0 items-center justify-center rounded-2xl">
            <LockKeyholeIcon className="size-4" />
          </span>
          <div className="flex flex-col gap-0.5">
            <h2 className="text-base font-semibold tracking-tight">登录工作助手</h2>
            <p className="text-muted-foreground text-xs">使用企业账号访问已授权的 Agent</p>
          </div>
        </div>
        {loginError && (
          <p role="alert" className="text-destructive text-xs">
            {loginError}
          </p>
        )}
        <div className="flex flex-col gap-2.5">
          <label className="flex flex-col gap-1 text-xs font-medium">
            <span>租户编码</span>
            <Input
              name="tenant_code"
              autoComplete="organization"
              value={tenantCode}
              onChange={(event) => setTenantCode(event.target.value)}
              placeholder="如 demo-enterprise"
              aria-label="租户编码"
              required
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            <span>用户名</span>
            <Input
              name="username"
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="请输入用户名"
              aria-label="用户名"
              required
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            <span>密码</span>
            <Input
              type="password"
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="请输入密码"
              aria-label="密码"
              required
            />
          </label>
        </div>
        <Button
          type="submit"
          disabled={submitting || !tenantCode.trim() || !username.trim() || !password}
          className="mt-1 w-full rounded-full"
        >
          {submitting ? "正在登录…" : "登录"}
        </Button>
      </form>
    </div>
  );
}

function Workspace({
  sessionId,
  select,
  switchSession,
  refresh,
  sessions,
  create,
  sidebarError,
  agents,
  selectedAgent,
  setSelectedAgent,
  reportError,
  user,
  usage,
  authRequired,
  onLoggedIn,
  onLogout,
  onAuthRequired,
}: {
  sessionId: string | null;
  select: (id: string) => void;
  switchSession: (id: string) => void;
  refresh: () => void;
  sessions: Session[];
  create: () => Promise<void>;
  sidebarError: string;
  agents: Agent[];
  selectedAgent: string | null;
  setSelectedAgent: (id: string | null) => void;
  reportError: (error: unknown) => void;
  user: UserSession | null;
  usage: UserUsage | null;
  authRequired: boolean;
  onLoggedIn: (session: UserSession) => void;
  onLogout: () => void;
  onAuthRequired: () => void;
}) {
  const chat = useConversation(
    sessionId,
    select,
    refresh,
    selectedAgent,
    onAuthRequired,
    authRequired,
  );
  const running = isActive(chat.run);
  const [webSearchAgent, setWebSearchAgent] = useState<string | null>(null);
  const showRunOutcome = chat.run != null && !running && chat.run.status !== "succeeded";
  const waitingInput = chat.run?.status === "waiting_input";
  const convertMessages = useMemo(() => createThreadMessageConverter(), []);
  const messages = useMemo(
    () => convertMessages(chat.messages, chat.runs, chat.run, chat.events),
    [convertMessages, chat.messages, chat.runs, chat.run, chat.events],
  );
  const activeAgentId = sessionId
    ? (chat.sessionAgent ?? sessions.find((s) => s.id === sessionId)?.agent_id ?? null)
    : selectedAgent;
  const activeAgentName = activeAgentId
    ? (agents.find((a) => a.id === activeAgentId)?.name ?? "已绑定 Agent")
    : "选择 Agent";
  const activeSessionTitle =
    (sessionId ? (sessions.find((s) => s.id === sessionId)?.title ?? "") : "").trim() || "新对话";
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
    suggestions: messages.length === 0 ? suggestions : [],
    adapters: {
      threadList,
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
      if (text.trim()) await chat.send(text, undefined, webSearchEnabled);
    },
    onCancel: chat.cancel,
  });
  const hasRunNotice = Boolean(chat.error) || (!chat.connected && running) || showRunOutcome;
  const runNotice = hasRunNotice ? (
    <div
      data-slot="run-notice"
      role="status"
      className="fade-in animate-in mx-auto flex max-h-[40dvh] w-full max-w-[44rem] flex-col gap-1.5 px-4 pb-1 text-sm duration-200 motion-reduce:animate-none"
    >
      {chat.error && (
        <ErrorState
          title="请求异常"
          detail={
            <span className="flex flex-col gap-1">
              <span>{chat.error}</span>
              {(chat.requestId || chat.traceId) && (
                <details className="group/detail">
                  <summary className="cursor-pointer text-xs select-none">技术详情</summary>
                  <span className="mt-1 flex flex-col gap-0.5 font-mono text-[11px] wrap-anywhere">
                    {chat.requestId && <span>请求 ID：{chat.requestId}</span>}
                    {chat.traceId && <span>Trace ID：{chat.traceId}</span>}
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
        events={chat.events}
        onRetry={() => {
          if (chat.run) void chat.send(chat.run.input, chat.run.id, webSearchEnabled);
        }}
        disabled={chat.sending}
      />
    </div>
  ) : null;
  return (
    <AgentSelection.Provider
      value={{
        agents,
        value: activeAgentId,
        disabled: !!sessionId || chat.sending,
        onChange: (value) => {
          setWebSearchAgent(null);
          setSelectedAgent(value);
        },
        webSearchEnabled,
        webSearchDisabled: chat.loading || chat.sending || running,
        onWebSearchChange: (enabled) => setWebSearchAgent(enabled ? activeAgentId : null),
      }}
    >
      <AssistantRuntimeProvider runtime={runtime}>
        <ReferenceSidebarProvider
          key={authRequired ? "locked" : `${user?.tenant_id ?? ""}:${user?.user_id ?? ""}`}
        >
          <WorkOrderCardToolUI />
          <PresentToolUI />
          <OfficeToolUIs />
          <QuestionToolUI />
          <TodoToolUI />
          <SidebarProvider className="h-dvh min-h-0 overflow-hidden">
            <ThreadListSidebar user={user} usage={usage} onLogout={onLogout} />
            <SidebarInset className="min-h-0 min-w-0 flex-row overflow-hidden">
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b px-5">
                  <div className="flex min-w-0 items-center gap-2">
                    <SidebarTrigger />
                    <h1
                      className="min-w-0 max-w-[42ch] truncate text-sm font-semibold"
                      title={activeSessionTitle}
                    >
                      {activeSessionTitle}
                    </h1>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {!authRequired && (
                      <AgentStatus
                        state={
                          running
                            ? "working"
                            : waitingInput
                              ? "waiting"
                              : chat.run?.status === "failed"
                                ? "failed"
                                : "idle"
                        }
                        label={
                          waitingInput
                            ? `${activeAgentName} · 等待回答`
                            : running
                              ? `${activeAgentName} · 执行中`
                              : activeAgentName
                        }
                      />
                    )}
                    {!authRequired && <ReferenceSidebarHeaderToggle />}
                  </div>
                </header>
                {sidebarError && (
                  <p role="alert" className="text-destructive px-5 py-2 text-sm">
                    {sidebarError}
                  </p>
                )}
                {authRequired ? (
                  <ChatLoginCard onLoggedIn={onLoggedIn} />
                ) : (
                  <>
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
                        <QuestionToolProvider
                          activeRunId={chat.run?.id ?? null}
                          messages={messages}
                          waiting={waitingInput}
                          enabled={
                            !authRequired &&
                            !chat.loading &&
                            running &&
                            chat.run?.status !== "cancelling"
                          }
                          onAnswer={chat.respondToQuestion}
                          onStop={chat.cancel}
                          onReload={chat.reload}
                        >
                          <RunNoticeContext.Provider value={runNotice}>
                            <Thread
                              autoFocus={false}
                              components={{
                                ComposerExtra: ComposerOptions,
                                ComposerPanel: QuestionComposer,
                                ThreadNotice: ThreadNoticeSlot,
                              }}
                            />
                          </RunNoticeContext.Provider>
                        </QuestionToolProvider>
                      </MessageFallback>
                    </div>
                  </>
                )}
              </div>
              {!authRequired && <ReferenceInspectorSidebar />}
            </SidebarInset>
          </SidebarProvider>
        </ReferenceSidebarProvider>
      </AssistantRuntimeProvider>
    </AgentSelection.Provider>
  );
}

export function App() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [user, setUser] = useState<UserSession | null>(null);
  const [usage, setUsage] = useState<UserUsage | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [selected, setSelected] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("session"),
  );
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
      setUsage(null);
      setSessions([]);
      setAgents([]);
      setError("");
      return true;
    }
    return false;
  }, []);
  const loadCatalogAndSessions = useCallback(() => {
    void api<Session[]>("/sessions")
      .then((items) => {
        setSessions(items);
        setError("");
      })
      .catch((failure: unknown) => {
        if (!handleAuthFailure(failure)) setError(errorText(failure));
      });
    void api<Agent[]>("/agents")
      .then((items) => {
        setAgents(items);
        setSelectedAgent((current) =>
          items.some((agent) => agent.id === current) ? current : (items[0]?.id ?? null),
        );
      })
      .catch((failure: unknown) => {
        if (!handleAuthFailure(failure)) setError(errorText(failure));
      });
    void api<UserUsage>("/usage/me")
      .then((item) => {
        if (item && typeof item === "object" && "display_balance" in item) {
          setUsage(item);
        }
      })
      .catch(() => {
        // Non-blocking: older mocks or unauthenticated test harnesses may omit /usage/me.
      });
  }, [handleAuthFailure]);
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
            setUsage(null);
            setSessions([]);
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
    setSelected(id);
    setWorkspaceKey(id);
    window.history.replaceState(null, "", `?session=${encodeURIComponent(id)}`);
  }, []);
  const promoteSession = useCallback((id: string) => {
    setSelected(id);
    window.history.replaceState(null, "", `?session=${encodeURIComponent(id)}`);
  }, []);
  const reportError = useCallback(
    (failure: unknown) => {
      if (!handleAuthFailure(failure)) setError(errorText(failure));
    },
    [handleAuthFailure],
  );
  const handleLoggedIn = useCallback(
    (session: UserSession) => {
      setSelected(null);
      setWorkspaceKey(`new-${Date.now()}`);
      window.history.replaceState(null, "", window.location.pathname);
      setUser(session);
      setAuthRequired(false);
      setError("");
      loadCatalogAndSessions();
    },
    [loadCatalogAndSessions],
  );
  const handleAuthRequired = useCallback(() => {
    setAuthRequired(true);
    setUser(null);
    setUsage(null);
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  async function create() {
    setSelected(null);
    setWorkspaceKey(`new-${Date.now()}`);
    window.history.replaceState(null, "", window.location.pathname);
  }
  async function logout() {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch {
      // Even if cookie already expired, return to login screen cleanly.
    }
    setUser(null);
    setUsage(null);
    setAuthRequired(true);
    setSessions([]);
    setAgents([]);
    setSelected(null);
    setWorkspaceKey(`new-${Date.now()}`);
    window.history.replaceState(null, "", window.location.pathname);
  }
  return (
    <Workspace
      key={workspaceKey}
      sessionId={selected}
      select={promoteSession}
      switchSession={select}
      refresh={refresh}
      sessions={sessions}
      agents={agents}
      selectedAgent={selectedAgent}
      setSelectedAgent={setSelectedAgent}
      create={create}
      sidebarError={error}
      reportError={reportError}
      user={user}
      usage={usage}
      authRequired={authRequired}
      onLoggedIn={handleLoggedIn}
      onLogout={() => void logout()}
      onAuthRequired={handleAuthRequired}
    />
  );
}
