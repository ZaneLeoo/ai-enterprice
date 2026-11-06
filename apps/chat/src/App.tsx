import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowUp,
  Bot,
  Calculator,
  Clock3,
  MessageSquare,
  Plus,
  Search,
  Square,
  Workflow,
} from "lucide-react";
import { api, errorText, isActive, type Session } from "./api";
import { useConversation } from "./useConversation";
import { MessageFallback, RunHistory, RunOutcome, ToolActivity } from "./RunDetails";

const suggestions = [
  {
    icon: Workflow,
    title: "查看工单进度",
    description: "了解生产状态与完成数量",
    prompt: "查询工单 WO-20261106-001 的进度。",
  },
  {
    icon: Calculator,
    title: "快速计算",
    description: "把计算交给可靠的工具",
    prompt: "请用计算器计算 (125+75)*3/2。",
  },
  {
    icon: Clock3,
    title: "查询当前时间",
    description: "获取上海或 UTC 时间",
    prompt: "请查询当前上海时间。",
  },
];
function MarkdownText() {
  return <MarkdownTextPrimitive smooth={false} remarkPlugins={[remarkGfm]} />;
}
function AssistantMessage() {
  return (
    <MessagePrimitive.Root className="message assistant-message">
      <div className="avatar">
        <Bot size={18} aria-hidden="true" />
      </div>
      <div className="message-body">
        <span className="message-author">工作助手</span>
        <MessagePrimitive.Parts components={{ Text: MarkdownText }} />
      </div>
    </MessagePrimitive.Root>
  );
}
function UserMessage() {
  return (
    <MessagePrimitive.Root className="message user-message">
      <div className="user-bubble">
        <MessagePrimitive.Parts />
      </div>
    </MessagePrimitive.Root>
  );
}

function Conversation({
  sessionId,
  onSelect,
  onChanged,
  creating,
}: {
  sessionId: string | null;
  onSelect: (id: string) => void;
  onChanged: () => void;
  creating: boolean;
}) {
  const chat = useConversation(sessionId, onSelect, onChanged);
  const running = isActive(chat.run);
  const threadMessages = useMemo<ThreadMessageLike[]>(() => {
    const items: ThreadMessageLike[] = chat.messages.map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
    }));
    if (
      chat.run &&
      !chat.messages.some(
        (message) => message.role === "assistant" && message.run_id === chat.run?.id,
      ) &&
      (chat.run.output || running)
    )
      items.push({
        id: `run-${chat.run.id}`,
        role: "assistant",
        content: chat.run.output,
        status: running ? { type: "running" } : { type: "complete", reason: "stop" },
      });
    return items;
  }, [chat.messages, chat.run, running]);
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: threadMessages,
    convertMessage: (message) => message,
    isRunning: running,
    isLoading: chat.loading,
    isSendDisabled: chat.sending || chat.loading,
    isDisabled: creating || chat.loading,
    onNew: async (message: AppendMessage) => {
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      if (text.trim()) await chat.send(text);
    },
    onCancel: chat.cancel,
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="thread">
        <ThreadPrimitive.Viewport
          className="thread-viewport"
          autoScroll={threadMessages.length > 0}
          scrollToBottomOnInitialize={!!sessionId}
        >
          {!threadMessages.length && !chat.loading && (
            <section className="welcome">
              <div className="welcome-symbol">
                <Workflow size={28} aria-hidden="true" />
              </div>
              <p className="eyebrow">YOUR WORK, SIMPLIFIED</p>
              <h2>
                让工作，
                <br />
                从一个问题开始。
              </h2>
              <p className="welcome-description">
                查询工单、核对数字、获取信息。
                <br />
                工作助手会调用工具，为你带来有依据的回答。
              </p>
              <div className="suggestions">
                {suggestions.map(({ icon: Icon, ...item }) => (
                  <button
                    key={item.title}
                    onClick={() => void chat.send(item.prompt)}
                    disabled={chat.sending}
                  >
                    <Icon size={20} aria-hidden="true" />
                    <strong>{item.title}</strong>
                    <span>{item.description}</span>
                  </button>
                ))}
              </div>
              <div className="demo-note">
                <span className="status-dot" />
                工单查询使用模拟 MES 数据，仅供演示
              </div>
            </section>
          )}
          {chat.loading && (
            <p className="loading" role="status">
              正在恢复对话…
            </p>
          )}
          <div className="messages">
            <MessageFallback
              key={sessionId ?? "new"}
              text={threadMessages
                .map((message) => (typeof message.content === "string" ? message.content : ""))
                .join("\n\n")}
            >
              <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage }} />
            </MessageFallback>
            <ToolActivity
              events={chat.events.filter((event) => event.run_id === chat.run?.id)}
              active={running}
            />
            <RunOutcome
              run={chat.run}
              onRetry={() => {
                if (chat.run) void chat.send(chat.run.input, chat.run.id);
              }}
              disabled={chat.sending}
            />
            <RunHistory runs={chat.runs} />
          </div>
        </ThreadPrimitive.Viewport>
        <div className="composer-area">
          {chat.error && (
            <div className="error-banner" role="alert">
              {chat.error}
              {chat.requestId && <small className="trace-id">请求 ID：{chat.requestId}</small>}
              <button onClick={() => void chat.resend()}>重试请求</button>
            </div>
          )}
          {!chat.connected && running && (
            <p className="connection-status" role="status">
              连接中断，正在恢复进度。任务仍在后台运行。
            </p>
          )}
          <ComposerPrimitive.Root className="composer">
            <label htmlFor="message-input" className="sr-only">
              发送给工作助手
            </label>
            <ComposerPrimitive.Input
              id="message-input"
              placeholder="输入你的问题，或继续追问…"
              maxLength={16000}
              rows={2}
            />
            <div className="composer-bottom">
              <span>
                <span className="status-dot" />
                企业工作助手
              </span>
              {running ? (
                <ComposerPrimitive.Cancel className="send-button" aria-label="停止生成">
                  <Square size={17} />
                </ComposerPrimitive.Cancel>
              ) : (
                <ComposerPrimitive.Send className="send-button" aria-label="发送消息">
                  <ArrowUp size={20} />
                </ComposerPrimitive.Send>
              )}
            </div>
          </ComposerPrimitive.Root>
          <p className="composer-hint">
            Enter 发送 · Shift + Enter 换行<span>请核对重要信息，模拟工单不代表实际生产状态</span>
          </p>
        </div>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

export function App() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selected, setSelected] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("session"),
  );
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const refresh = useCallback(() => {
    void api<Session[]>("/sessions")
      .then(setSessions)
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
    if (creating) return;
    setCreating(true);
    try {
      const session = await api<Session>("/sessions", { method: "POST", body: "{}" });
      select(session.id);
      refresh();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setCreating(false);
    }
  }
  return (
    <div className="workspace">
      <aside className="sidebar">
        <a className="brand" href="/">
          <span className="brand-mark">
            <Workflow size={22} />
          </span>
          <span>
            EAP <small>企业智能工作台</small>
          </span>
        </a>
        <button className="new-chat" onClick={() => void create()} disabled={creating}>
          <Plus size={18} />
          新建对话
        </button>
        <label className="session-search">
          <Search size={15} aria-hidden="true" />
          <input
            aria-label="搜索会话"
            placeholder="搜索对话"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <p className="nav-label">最近对话</p>
        <nav className="session-list" aria-label="会话列表">
          {sessions
            .filter((session) => session.title.includes(query))
            .map((session) => (
              <button
                key={session.id}
                className={selected === session.id ? "session selected" : "session"}
                onClick={() => select(session.id)}
                aria-current={selected === session.id ? "page" : undefined}
              >
                <MessageSquare size={16} />
                <span>{session.title}</span>
              </button>
            ))}
          {!sessions.length && <p className="empty-sessions">对话将自动保存在这里</p>}
        </nav>
        {error && (
          <p className="sidebar-error" role="alert">
            {error}
          </p>
        )}
        <div className="sidebar-footer">
          <div className="profile-avatar">D</div>
          <div>
            <strong>演示用户</strong>
            <span>企业演示工作区</span>
          </div>
          <span className="local-label">本地</span>
        </div>
      </aside>
      <main className="main-workspace">
        <header className="topbar">
          <div>
            <h1>工作助手</h1>
            <span>随时提问，持续协作</span>
          </div>
          <span className="workspace-badge">
            <span className="status-dot" />
            只读工具已启用
          </span>
        </header>
        <Conversation
          key={selected ?? "new"}
          sessionId={selected}
          onSelect={select}
          onChanged={refresh}
          creating={creating}
        />
      </main>
    </div>
  );
}
