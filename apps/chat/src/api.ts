export type Session = {
  id: string;
  title: string;
  updated_at: string;
  agent_id: string | null;
  status?: "regular" | "archived";
};
export type UiComponentRef = { id: string; version: number };
export type KnowledgeSource = {
  citation_id: string;
  url: string;
  document_title: string;
  original_filename?: string;
  document_version?: number;
  ordinal?: number;
};
export type KnowledgeSourceDetail = {
  document_id: string;
  document_title: string;
  original_filename: string;
  document_version: number;
  ordinal: number;
  start_char: number;
  end_char: number;
  content: string;
};
export type WebSource = {
  source_type: "url";
  citation_id: string;
  url: string;
  title: string;
  site_name?: string;
  site_icon?: string;
  published_at?: string;
};
export type WebPreviewContent = {
  url: string;
  title: string;
  content: string;
  truncated: boolean;
  kind: "snippet" | "content";
};
export type UserQuestion = {
  id: string;
  header: string;
  question: string;
  options: { label: string; description: string }[];
};
export type QuestionRequest = {
  question_id: string;
  run_id: string;
  tool_call_id: string;
  questions: UserQuestion[];
  status: "pending" | "answered" | "cancelled" | "inactive";
  answers?: Record<string, string> | undefined;
};
export type QuestionAnswerResponse = {
  question_id: string;
  run_id: string;
  status: "answered" | "cancelled";
};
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
  tenant_code?: string | null;
  user_id?: string | null;
  username?: string | null;
  display_name?: string | null;
};
export type UserUsage = {
  balance: string;
  reserved: string;
  available_balance: string;
  monthly_limit: string;
  consumed: string;
  period_start: string;
  status: "ok" | "low" | "exhausted";
  display_balance: string;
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
  trace_id?: string | null;
  execution_ms?: number;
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
    meta?: Record<string, unknown>;
    status?: string;
    error_code?: string;
    name?: string;
    category?: "tool" | "skill";
    display_name?: string;
    skill_path?: string;
    tool_call_id?: string;
    summary?: string;
    result?: unknown;
    artifact_job?: { job_id: string; status: "queued" };
    duration_ms?: number;
    ui_components?: UiComponentRef[];
    sources?: (KnowledgeSource | WebSource)[];
    web_previews?: WebPreviewContent[];
    question_id?: string;
    run_id?: string;
    questions?: UserQuestion[];
    answers?: Record<string, string>;
    reason?: string;
    confirmation_id?: string;
    prompt?: string;
    expires_at?: string;
    approved?: boolean;
    note?: string | null;
    resolution?: "expired" | "cancelled";
    quota_scope?: string;
    quota_metric?: string;
    retry_after_seconds?: number;
  };
  created_at: string;
};
export type GeneratedArtifact = {
  id: string;
  filename: string;
  mime_type: string;
  bytes: number;
  version: number;
  download_url: string;
  preview_url: string;
  thumbnail_url: string;
};
export type ArtifactJob = {
  id: string;
  title: string;
  format: "docx" | "xlsx" | "pptx";
  status:
    | "queued"
    | "generating"
    | "executing"
    | "validating"
    | "cancelling"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "interrupted";
  attempt: number;
  error_code: string | null;
  artifact: GeneratedArtifact | null;
  created_at?: string;
  updated_at?: string;
  finished_at?: string | null;
};
export const isActive = (run: Run | null) =>
  !!run &&
  ["queued", "running", "waiting_confirmation", "waiting_input", "cancelling"].includes(run.status);

export type ApiErrorDetails = {
  message?: string | undefined;
  traceId?: string | null | undefined;
  quotaScope?: string | undefined;
  quotaMetric?: string | undefined;
  retryAfterSeconds?: number | undefined;
};

export class ApiError extends Error {
  readonly traceId: string | null;
  readonly quotaScope?: string | undefined;
  readonly quotaMetric?: string | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly serverMessage?: string | undefined;

  constructor(
    public code: string,
    public requestId: string | null,
    details?: ApiErrorDetails,
  ) {
    super(code);
    this.traceId = details?.traceId ?? null;
    this.quotaScope = details?.quotaScope;
    this.quotaMetric = details?.quotaMetric;
    this.retryAfterSeconds = details?.retryAfterSeconds;
    this.serverMessage = details?.message;
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: {
        code?: string;
        message?: string;
        request_id?: string;
        trace_id?: string;
        quota_scope?: string;
        quota_metric?: string;
        retry_after_seconds?: number;
      };
    } | null;
    const retryHeader = Number(response.headers.get("Retry-After"));
    const retryAfterSeconds =
      typeof body?.error?.retry_after_seconds === "number"
        ? body.error.retry_after_seconds
        : Number.isFinite(retryHeader) && retryHeader > 0
          ? retryHeader
          : undefined;
    throw new ApiError(
      body?.error?.code ?? "request_failed",
      body?.error?.request_id ?? response.headers.get("X-Request-ID"),
      {
        message: body?.error?.message,
        traceId: body?.error?.trace_id ?? null,
        quotaScope: body?.error?.quota_scope,
        quotaMetric: body?.error?.quota_metric,
        retryAfterSeconds,
      },
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

const quotaScopeLabels: Record<string, string> = {
  tenant: "企业租户",
  user: "当前账号",
  agent: "当前 Agent",
};

const quotaMetricLabels: Record<string, string> = {
  credits: "可用积分",
  runs_per_day: "每日运行次数",
  model_calls_per_day: "每日模型调用次数",
  tokens_per_day: "每日 Token 额度",
  credits_per_day: "每日积分额度",
  concurrent_runs: "并发运行数",
};

export function formatQuotaError(scope?: string, metric?: string): string {
  const scopeLabel = scope ? (quotaScopeLabels[scope] ?? scope) : "";
  const metricLabel = metric ? (quotaMetricLabels[metric] ?? metric) : "";
  if (scopeLabel || metricLabel) {
    return `${scopeLabel}${metricLabel || "用量"}已达到上限，请联系管理员或等待额度重置。`;
  }
  return "当前用量或积分已达到上限，请联系管理员或等待额度重置。";
}

export const controlErrors: Record<string, string> = {
  agent_unavailable: "此会话的 Agent 已不可用，请联系管理员或另开会话。",
  permission_denied: "当前账号没有执行此操作的权限，请联系管理员分配角色或资源授权。",
  resource_forbidden: "当前账号没有使用该资源的权限，请联系管理员授权。",
  user_auth_required: "请先登录工作助手。",
  invalid_credentials: "账号或密码不正确。",
  model_disabled: "Agent 使用的模型已禁用，请联系管理员。",
  tool_disabled: "Agent 绑定的工具已禁用，请联系管理员。",
  skill_disabled: "Agent 绑定的 Skill 已禁用，请联系管理员。",
  tool_version_unavailable: "工具接口或版本已变化，请联系管理员重新绑定并发布。",
  mcp_server_disabled: "MCP 服务已禁用，请联系管理员。",
  tool_not_read_only: "工具不再满足只读要求，已停止执行，请联系管理员。",
  tool_write_disabled: "该写操作工具未获管理员开放写入许可，请联系管理员。",
  tool_write_contract_required: "写操作工具缺少幂等执行契约或未开启写入许可，请联系管理员。",
  skill_tools_not_allowed: "Skill 的工具依赖与 Agent 绑定不一致，请联系管理员。",
  write_confirmation_required: "写操作缺少匹配的用户确认，已停止执行。",
  write_result_requires_review:
    "前次运行已发起写操作，为避免重复提交，请先核实业务结果后再发送新消息。",
  confirmation_not_found: "未找到对应的确认请求，或当前账号无权访问。",
  confirmation_expired: "确认请求已超时失效，未执行写入操作，请重新发起。",
  confirmation_already_resolved: "此次确认请求已处理或运行已结束，请勿重复提交。",
  confirmation_rejected: "已拒绝此次写入操作，未执行写入。",
  confirmation_cancelled: "当前运行已停止，待确认操作已取消。",
  confirmation_parameters_changed: "操作参数或工具版本已变化，已停止执行，请重新发起。",
  question_not_found: "未找到此提问，或当前账号没有访问权限。",
  question_already_resolved: "此提问已处理或运行已结束，请刷新查看结果。",
  question_cancelled: "此次提问已取消。",
  question_expired: "此次提问已失效，请重新发起请求。",
  question_parameters_changed: "问题内容已改变，请重新发起请求。",
  invalid_question_answers: "请为每个问题选择一个选项或填写自定义回答。",
  tool_timeout: "工具执行超时；若涉及写操作，请先核实业务结果后再决定是否重试。",
  quota_exceeded: "当前用量或积分已达到上限，请联系管理员或等待额度重置。",
  rate_limited: "请求过于频繁，请稍后重试。",
  rate_limit_unavailable: "限流服务暂时不可用，为保障安全已暂停新请求，请稍后重试。",
};

export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return "连接暂时中断，请检查网络后重试。";
  if (error.code === "quota_exceeded") {
    return formatQuotaError(error.quotaScope, error.quotaMetric);
  }
  if (error.code === "rate_limited" && error.retryAfterSeconds) {
    return `请求过于频繁，请在 ${error.retryAfterSeconds} 秒后重试。`;
  }
  const labels: Record<string, string> = {
    ...controlErrors,
    session_busy: "这个会话仍有运行或文件生成任务，请等待完成或先停止。",
    idempotency_conflict: "请求内容与先前发送的不一致，请刷新后重试。",
    model_not_configured: "模型尚未配置，请联系管理员。",
    chat_not_ready: "工作助手尚未就绪，请稍后重试。",
    session_not_found: "会话不存在或你没有访问权限。",
    run_not_found: "运行记录不存在或你没有访问权限。",
  };
  return labels[error.code] ?? error.serverMessage ?? "请求未能完成，请稍后重试。";
}
