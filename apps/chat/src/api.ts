export type Session = { id: string; title: string; updated_at: string; agent_id: string | null };
export type Agent = { id: string; name: string; description: string; published_version: number };
export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: string;
  run_id: string | null;
  created_at?: string;
};
export type Run = {
  id: string;
  session_id: string;
  user_message_id?: string;
  input: string;
  output: string;
  status: string;
  error_code: string | null;
  seq: number;
  created_at: string;
  finished_at: string | null;
};
export type RunEvent = {
  run_id: string;
  seq: number;
  kind: string;
  data: {
    text?: string;
    part_id?: string;
    args?: Record<string, unknown>;
    status?: string;
    error_code?: string;
    name?: string;
    tool_call_id?: string;
    summary?: string;
  };
  created_at: string;
};
export const isActive = (run: Run | null) =>
  !!run && ["queued", "running", "cancelling"].includes(run.status);

export class ApiError extends Error {
  constructor(
    public code: string,
    public requestId: string | null,
  ) {
    super(code);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
    throw new ApiError(body?.error?.code ?? "request_failed", response.headers.get("X-Request-ID"));
  }
  return response.json() as Promise<T>;
}

export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return "连接暂时中断，请检查网络后重试。";
  const labels: Record<string, string> = {
    session_busy: "这个会话仍在运行，请等待完成或先停止。",
    idempotency_conflict: "请求内容与先前发送的不一致，请刷新后重试。",
    model_not_configured: "模型尚未配置，请联系管理员。",
    chat_not_ready: "工作助手尚未就绪，请稍后重试。",
    session_not_found: "会话不存在或你没有访问权限。",
    run_not_found: "运行记录不存在或你没有访问权限。",
  };
  return labels[error.code] ?? "请求未能完成，请稍后重试。";
}
