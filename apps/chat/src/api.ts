export type Session = {
  id: string;
  title: string;
  updated_at: string;
  agent_id: string | null;
  status?: "regular" | "archived";
};
export type UiComponentRef = { id: string; version: number };
export type Agent = {
  id: string;
  name: string;
  description: string;
  published_version: number;
  ui_components?: UiComponentRef[];
};
export type UserSession = {
  authenticated: boolean;
  tenant_id?: string | null;
  user_id?: string | null;
  username?: string | null;
  display_name?: string | null;
};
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
    purpose?: "commentary";
    source?: "model_commentary" | "reasoning_summary";
    stage?: "before_tool";
    redacted_tool_errors?: number;
    args?: Record<string, unknown>;
    status?: string;
    error_code?: string;
    name?: string;
    category?: "tool" | "skill";
    display_name?: string;
    skill_path?: string;
    tool_call_id?: string;
    summary?: string;
    duration_ms?: number;
    ui_components?: UiComponentRef[];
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
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const controlErrors: Record<string, string> = {
  agent_unavailable: "此会话的 Agent 已不可用，请联系管理员或另开会话。",
  permission_denied: "当前账号没有执行此操作的权限，请联系管理员分配角色或资源授权。",
  user_auth_required: "请先登录工作助手。",
  invalid_credentials: "账号或密码不正确。",
  model_disabled: "Agent 使用的模型已禁用，请联系管理员。",
  tool_disabled: "Agent 绑定的工具已禁用，请联系管理员。",
  skill_disabled: "Agent 绑定的 Skill 已禁用，请联系管理员。",
  tool_version_unavailable: "工具接口或版本已变化，请联系管理员重新绑定并发布。",
  mcp_server_disabled: "MCP 服务已禁用，请联系管理员。",
  tool_not_read_only: "工具不再满足只读要求，已停止执行，请联系管理员。",
  skill_tools_not_allowed: "Skill 的工具依赖与 Agent 绑定不一致，请联系管理员。",
};

export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return "连接暂时中断，请检查网络后重试。";
  const labels: Record<string, string> = {
    ...controlErrors,
    session_busy: "这个会话仍在运行，请等待完成或先停止。",
    idempotency_conflict: "请求内容与先前发送的不一致，请刷新后重试。",
    model_not_configured: "模型尚未配置，请联系管理员。",
    chat_not_ready: "工作助手尚未就绪，请稍后重试。",
    session_not_found: "会话不存在或你没有访问权限。",
    run_not_found: "运行记录不存在或你没有访问权限。",
  };
  return labels[error.code] ?? "请求未能完成，请稍后重试。";
}
