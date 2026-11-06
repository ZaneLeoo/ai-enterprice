import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { Thread } from "./components/assistant-ui/elements/thread.aui";
import { ThreadList } from "./components/assistant-ui/elements/thread-list.aui";
import { Button } from "./components/ui/button";
import { api, errorText, isActive, type Agent, type Session } from "./api";
import { toThreadMessages } from "./transcript";
import { useConversation } from "./useConversation";
import { MessageFallback, RunHistory, RunOutcome } from "./RunDetails";
import {
  ModelSelectorContent,
  ModelSelectorRoot,
  ModelSelectorTrigger,
} from "@/components/assistant-ui/elements/model-selector";

const suggestions = [
  { title: "查看工单进度", description: "· 模拟 MES", prompt: "查询工单 WO-20261106-001 的进度。" },
  { title: "快速计算", description: "· 计算器", prompt: "请用计算器计算 (125+75)*3/2。" },
  { title: "查询当前时间", description: "· 上海时间", prompt: "请查询当前上海时间。" },
];

const AgentSelection = createContext<{
  agents: Agent[];
  value: string | null;
  disabled: boolean;
  onChange: (value: string | null) => void;
}>({ agents: [], value: null, disabled: false, onChange: () => {} });

function AgentSelector() {
  const { agents, value, disabled, onChange } = useContext(AgentSelection);
  return (
    <ModelSelectorRoot
      models={[
        { id: "default", name: "默认 Agent", description: "部署配置" },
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
      value={value ?? "default"}
      onValueChange={(value) => onChange(value === "default" ? null : value)}
    >
      <ModelSelectorTrigger aria-label="选择 Agent" size="sm" variant="ghost" disabled={disabled} />
      <ModelSelectorContent searchable />
    </ModelSelectorRoot>
  );
}

function Workspace({
  sessionId,
  select,
  refresh,
  sessions,
  create,
  sidebarError,
  agents,
  selectedAgent,
  setSelectedAgent,
}: {
  sessionId: string | null;
  select: (id: string) => void;
  refresh: () => void;
  sessions: Session[];
  create: () => Promise<void>;
  sidebarError: string;
  agents: Agent[];
  selectedAgent: string | null;
  setSelectedAgent: (id: string | null) => void;
}) {
  const chat = useConversation(sessionId, select, refresh, selectedAgent);
  const running = isActive(chat.run);
  const messages = useMemo(
    () => toThreadMessages(chat.messages, chat.runs, chat.run, chat.events),
    [chat.messages, chat.runs, chat.run, chat.events],
  );
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    suggestions: messages.length === 0 ? suggestions : [],
    adapters: {
      threadList: {
        threadId: sessionId ?? undefined,
        threads: sessions.map((session) => ({
          status: "regular",
          id: session.id,
          title: session.title,
          custom: { readOnly: true },
        })),
        onSwitchToNewThread: create,
        onSwitchToThread: select,
      },
    },
    convertMessage: (message) => message,
    isRunning: running,
    isLoading: chat.loading,
    isSendDisabled: chat.loading || chat.sending,
    onNew: async (message) => {
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      if (text.trim()) await chat.send(text);
    },
    onCancel: chat.cancel,
  });
  return (
    <AgentSelection.Provider
      value={{
        agents,
        value: sessionId
          ? (chat.sessionAgent ?? sessions.find((s) => s.id === sessionId)?.agent_id ?? null)
          : selectedAgent,
        disabled: !!sessionId || chat.sending,
        onChange: setSelectedAgent,
      }}
    >
      <AssistantRuntimeProvider runtime={runtime}>
        <div className="grid h-dvh grid-cols-[minmax(0,1fr)] overflow-hidden md:grid-cols-[16rem_minmax(0,1fr)]">
          <aside className="bg-sidebar text-sidebar-foreground hidden min-h-0 flex-col gap-3 border-r p-3 md:flex">
            <a href="/" className="rounded-md px-2 py-2 text-sm font-semibold">
              EAP 企业工作台
            </a>
            <nav className="aui-sidebar-scrollbar min-h-0 overflow-y-auto" aria-label="会话列表">
              <ThreadList />
            </nav>
            {sidebarError && (
              <p role="alert" className="text-destructive px-2 text-sm">
                {sidebarError}
              </p>
            )}
          </aside>
          <main className="flex min-h-0 min-w-0 flex-col">
            <header className="flex h-14 shrink-0 items-center justify-between border-b px-5">
              <h1 className="text-sm font-semibold">工作助手</h1>
            </header>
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
                <Thread autoFocus={false} components={{ ComposerExtra: AgentSelector }} />
              </MessageFallback>
            </div>
            {(chat.error || (!chat.connected && running) || chat.runs.length > 0) && (
              <div className="mx-auto max-h-[25dvh] w-full max-w-[44rem] shrink-0 overflow-auto px-4 pb-2 text-sm">
                {chat.error && (
                  <div role="alert" className="text-destructive flex flex-wrap items-center gap-2">
                    {chat.error}
                    {chat.requestId && <small>请求 ID：{chat.requestId}</small>}
                    <Button variant="outline" size="sm" onClick={() => void chat.resend()}>
                      重试请求
                    </Button>
                  </div>
                )}
                {!chat.connected && running && (
                  <p role="status">连接中断，正在恢复进度。任务仍在后台运行。</p>
                )}
                <RunOutcome
                  run={chat.run}
                  onRetry={() => {
                    if (chat.run) void chat.send(chat.run.input, chat.run.id);
                  }}
                  disabled={chat.sending}
                />
                <RunHistory runs={chat.runs} />
              </div>
            )}
          </main>
        </div>
      </AssistantRuntimeProvider>
    </AgentSelection.Provider>
  );
}

export function App() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("session"),
  );
  const [error, setError] = useState("");
  const [newThread, setNewThread] = useState(0);
  const refresh = useCallback(() => {
    void api<Session[]>("/sessions")
      .then((items) => {
        setSessions(items);
        setError("");
      })
      .catch((failure: unknown) => setError(errorText(failure)));
    void api<Agent[]>("/agents")
      .then(setAgents)
      .catch((failure: unknown) => setError(errorText(failure)));
  }, []);
  const select = useCallback((id: string) => {
    setSelected(id);
    window.history.replaceState(null, "", `?session=${encodeURIComponent(id)}`);
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  async function create() {
    setSelected(null);
    setNewThread((value) => value + 1);
    window.history.replaceState(null, "", window.location.pathname);
  }
  return (
    <Workspace
      key={selected ?? `new-${newThread}`}
      sessionId={selected}
      select={select}
      refresh={refresh}
      sessions={sessions}
      agents={agents}
      selectedAgent={selectedAgent}
      setSelectedAgent={setSelectedAgent}
      create={create}
      sidebarError={error}
    />
  );
}
