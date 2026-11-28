import { ContractError, isErrorResponse } from "@eap/contracts";
import type {
  ChatMessageView,
  ConfirmActionInput,
  Question,
  RunView,
  SessionView,
  components,
} from "@eap/contracts";

export type {
  ConfirmActionInput,
  ConfirmationDecision,
  ConfirmationDecisionResponse,
  KnowledgeSource,
  PublicAgentView as Agent,
  Question as UserQuestion,
  QuestionAnswerResponse,
  RunEvent,
  TenantChoice,
  UserSession,
  VersionRef as UiComponentRef,
  WebPreviewContent,
  WebSource,
} from "@eap/contracts";

export type StarterPrompt = components["schemas"]["StarterPrompt"];

export type WelcomeSuggestion = {
  title: string;
  label: string;
  prompt: string;
};

export function starterSuggestionsForAgent(
  agent: Pick<components["schemas"]["PublicAgentView"], "starter_prompts"> | undefined,
): WelcomeSuggestion[] {
  return (agent?.starter_prompts ?? []).map((item) => ({
    title: item.title,
    label: item.label ?? "",
    prompt: item.prompt,
  }));
}

// UI projections also represent optimistic records before the server assigns metadata.
export type ChatAttachment = components["schemas"]["ChatAttachmentView"];
export type ContextSummary = components["schemas"]["ContextSummaryView"];
export type UserMemory = components["schemas"]["UserMemoryView"];
export type UserMemoryCategory = UserMemory["category"];
export type UserMemorySource = UserMemory["source"];
export type UserMemorySettings = components["schemas"]["UserMemorySettingsView"];
export type UserMemoryList = components["schemas"]["UserMemoryListView"];
export type UserMemoryCreate = components["schemas"]["UserMemoryCreateInput"];
export type UserMemoryUpdate = components["schemas"]["UserMemoryUpdateInput"];
export type UserMemorySettingsUpdate = components["schemas"]["UserMemorySettingsUpdateInput"];
export type MessageFeedback = components["schemas"]["MessageFeedbackView"];
export type MessageFeedbackInput = components["schemas"]["MessageFeedbackInput"];
export type FeedbackRating = MessageFeedback["rating"];
export type ChatProject = components["schemas"]["ChatProjectView"];
export type ChatProjectCreate = components["schemas"]["ChatProjectCreateInput"];
export type ChatProjectUpdate = components["schemas"]["ChatProjectUpdateInput"];
export type ProjectIcon = NonNullable<ChatProject["icon"]>;
export type ProjectColor = NonNullable<ChatProject["color"]>;
export type ScheduledTask = components["schemas"]["ScheduledTaskView"];
export type ScheduledTaskList = components["schemas"]["ScheduledTaskListView"];
export type ScheduledTaskRun = components["schemas"]["ScheduledTaskRunView"];
export type ScheduledTaskCreate = components["schemas"]["ScheduledTaskCreateInput"];
export type ScheduledTaskUpdate = components["schemas"]["ScheduledTaskUpdateInput"];
export type ScheduleFrequency = ScheduledTask["frequency"];
export type ScheduledTaskStatus = ScheduledTask["status"];
export type ScheduledTaskRunStatus = ScheduledTaskRun["status"];
export type SessionPatch = components["schemas"]["SessionPatch"];
export type Session = Pick<SessionView, "id" | "title" | "updated_at" | "agent_id" | "status"> &
  Partial<
    Pick<SessionView, "project_id" | "pinned_at" | "scheduled_task_id" | "promoted_to_history">
  >;
export type ChatMessage = Pick<ChatMessageView, "id" | "role" | "content" | "status" | "run_id"> &
  Partial<Pick<ChatMessageView, "created_at" | "attachments">>;
export type Run = Pick<
  RunView,
  | "id"
  | "session_id"
  | "input"
  | "output"
  | "status"
  | "error_code"
  | "seq"
  | "created_at"
  | "finished_at"
> &
  Partial<Pick<RunView, "user_message_id" | "execution_ms" | "snapshot">> & {
    optimistic_attachments?: ChatAttachment[] | undefined;
  };

export type KnowledgeSourceDetail = components["schemas"]["KnowledgeSourceDetail"];
export type WorkspaceFileChange = components["schemas"]["WorkspaceFileChange"];
export type SandboxOutputFile = components["schemas"]["SandboxOutputFile"];
export type SandboxExecutionReceipt = components["schemas"]["SandboxExecutionReceipt"];
export type QuestionRequest = {
  question_id: string;
  run_id: string;
  tool_call_id: string;
  questions: Question[];
  status: "pending" | "answered" | "cancelled" | "inactive";
  answers?: Record<string, string> | undefined;
};
export type ConfirmationRequest = {
  confirmation_id: string;
  run_id: string;
  tool_call_id: string;
  payload: ConfirmActionInput;
  status: "pending" | "confirmed" | "cancelled" | "inactive";
  comment?: string | undefined;
  selected_indices?: number[] | undefined;
};
export type GeneratedArtifact = {
  id: string;
  filename: string;
  mime_type: string;
  bytes: number;
  version: number;
  download_url: string;
  pdf_download_url?: string | null;
  preview_url: string;
  thumbnail_url: string;
  source?: "artifact" | "sandbox" | "attachment";
  content_url?: string | null;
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
  !!run && ["queued", "running", "waiting_input", "cancelling"].includes(run.status);

export type ApiErrorDetails = {
  message?: string | undefined;
};

export class ApiError extends Error {
  readonly serverMessage?: string | undefined;

  constructor(
    public code: string,
    public requestId: string | null,
    details?: ApiErrorDetails,
  ) {
    super(code);
    this.serverMessage = details?.message;
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!response.ok) {
    const raw: unknown = await response.json().catch(() => null);
    const body = isErrorResponse(raw) ? raw : null;
    throw new ApiError(
      body?.error?.code ?? "request_failed",
      body?.error?.request_id ?? response.headers.get("X-Request-ID"),
      {
        message: body?.error?.message,
      },
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function uploadAttachment(
  file: File,
  sessionId?: string | null,
  signal?: AbortSignal,
): Promise<ChatAttachment> {
  const form = new FormData();
  form.append("file", file, file.name);
  if (sessionId) form.append("session_id", sessionId);
  const response = await fetch("/api/v1/attachments", {
    method: "POST",
    body: form,
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const raw: unknown = await response.json().catch(() => null);
    const body = isErrorResponse(raw) ? raw : null;
    throw new ApiError(
      body?.error?.code ?? (response.status === 413 ? "attachment_too_large" : "request_failed"),
      body?.error?.request_id ?? response.headers.get("X-Request-ID"),
      { message: body?.error?.message },
    );
  }
  return response.json() as Promise<ChatAttachment>;
}

export async function deleteDraftAttachment(attachmentId: string): Promise<void> {
  await api<void>(`/attachments/${encodeURIComponent(attachmentId)}`, { method: "DELETE" });
}

export async function compactSession(sessionId: string): Promise<ContextSummary> {
  return api<ContextSummary>(`/sessions/${encodeURIComponent(sessionId)}/compact`, {
    method: "POST",
  });
}

export async function listMemories(): Promise<UserMemoryList> {
  return api<UserMemoryList>("/memories");
}

export async function updateMemorySettings(
  patch: UserMemorySettingsUpdate,
): Promise<UserMemorySettings> {
  return api<UserMemorySettings>("/memories/settings", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function createMemory(input: UserMemoryCreate): Promise<UserMemory> {
  return api<UserMemory>("/memories", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function updateMemory(memoryId: string, patch: UserMemoryUpdate): Promise<UserMemory> {
  return api<UserMemory>(`/memories/${encodeURIComponent(memoryId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteMemory(memoryId: string): Promise<void> {
  await api<void>(`/memories/${encodeURIComponent(memoryId)}`, { method: "DELETE" });
}

export async function clearMemories(): Promise<void> {
  await api<void>("/memories", { method: "DELETE" });
}

export async function submitRunFeedback(
  runId: string,
  payload: MessageFeedbackInput,
): Promise<MessageFeedback> {
  return api<MessageFeedback>(`/runs/${encodeURIComponent(runId)}/feedback`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function deleteRunFeedback(runId: string): Promise<void> {
  await api<void>(`/runs/${encodeURIComponent(runId)}/feedback`, { method: "DELETE" });
}

export async function listSessions(params?: {
  limit?: number;
  offset?: number;
  q?: string;
}): Promise<Session[]> {
  const qs = new URLSearchParams();
  if (params?.limit !== undefined) qs.set("limit", String(params.limit));
  if (params?.offset !== undefined && params.offset > 0) qs.set("offset", String(params.offset));
  if (params?.q && params.q.trim()) qs.set("q", params.q.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return api<Session[]>(`/sessions${suffix}`);
}

export async function listProjects(): Promise<ChatProject[]> {
  return api<ChatProject[]>("/projects");
}

export async function createProject(input: ChatProjectCreate): Promise<ChatProject> {
  return api<ChatProject>("/projects", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function updateProject(
  projectId: string,
  patch: ChatProjectUpdate,
): Promise<ChatProject> {
  return api<ChatProject>(`/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteProject(projectId: string): Promise<void> {
  await api<void>(`/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
}

export async function listScheduledTasks(): Promise<ScheduledTaskList> {
  return api<ScheduledTaskList>("/scheduled-tasks");
}

export async function createScheduledTask(input: ScheduledTaskCreate): Promise<ScheduledTask> {
  return api<ScheduledTask>("/scheduled-tasks", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function updateScheduledTask(
  taskId: string,
  patch: ScheduledTaskUpdate,
): Promise<ScheduledTask> {
  return api<ScheduledTask>(`/scheduled-tasks/${encodeURIComponent(taskId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteScheduledTask(taskId: string): Promise<void> {
  await api<void>(`/scheduled-tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
}

export async function triggerScheduledTask(taskId: string): Promise<ScheduledTaskRun> {
  return api<ScheduledTaskRun>(`/scheduled-tasks/${encodeURIComponent(taskId)}/run`, {
    method: "POST",
  });
}

export async function listScheduledTaskRuns(
  taskId: string,
  limit = 50,
): Promise<ScheduledTaskRun[]> {
  return api<ScheduledTaskRun[]>(
    `/scheduled-tasks/${encodeURIComponent(taskId)}/runs?limit=${encodeURIComponent(String(limit))}`,
  );
}

export async function markScheduledTaskRead(taskId: string): Promise<ScheduledTask> {
  return api<ScheduledTask>(`/scheduled-tasks/${encodeURIComponent(taskId)}/read`, {
    method: "POST",
  });
}

export async function patchSession(sessionId: string, patch: SessionPatch): Promise<Session> {
  return api<Session>(`/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export const controlErrors: Record<string, string> = {
  agent_required: "请先选择一个可用的 Agent 并新建对话。",
  tool_gate_removed: "此次运行已因工具配置更新而中断，请重新发送消息。",
  agent_unavailable: "此会话的 Agent 已不可用，请联系管理员或另开会话。",
  permission_denied: "当前账号没有执行此操作的权限。",
  sandbox_unavailable: "Python 数据分析沙箱尚未启用。",
  sandbox_busy: "沙箱正在执行其他任务，请稍后重试。",
  sandbox_input_not_found: "请求的输入文件不存在、已过期或无权访问。",
  sandbox_input_too_large: "沙箱输入文件超出大小限制。",
  resource_forbidden: "当前账号没有使用该资源的权限。",
  user_auth_required: "请先登录工作助手。",
  invalid_credentials: "账号或密码不正确。",
  model_disabled: "所选模型已禁用，请选择可用模型或联系管理员。",
  agent_model_unbound: "所选模型已从 Agent 移除，请选择可用模型。",
  tool_disabled: "Agent 绑定的工具已禁用，请联系管理员。",
  skill_disabled: "Agent 绑定的 Skill 已禁用，请联系管理员。",
  tool_version_unavailable: "工具接口或版本已变化，请联系管理员重新绑定并发布。",
  mcp_server_disabled: "MCP 服务已禁用，请联系管理员。",
  skill_tools_not_allowed: "Skill 的工具依赖与 Agent 绑定不一致，请联系管理员。",
  question_not_found: "未找到此提问，或当前账号没有访问权限。",
  question_already_resolved: "此提问已处理或运行已结束，请刷新查看结果。",
  question_cancelled: "此次提问已取消。",
  question_expired: "此次提问已失效，请重新发起请求。",
  question_parameters_changed: "问题内容已改变，请重新发起请求。",
  invalid_question_answers: "请为每个问题选择一个选项或填写自定义回答。",
  confirmation_not_found: "未找到此单据确认请求，或当前账号没有访问权限。",
  confirmation_already_resolved: "此单据确认已处理或运行已结束，请刷新查看结果。",
  confirmation_cancelled: "此次单据确认已取消。",
  confirmation_expired: "此次单据确认已失效，请重新发起请求。",
  confirmation_parameters_changed: "单据确认内容已改变，请重新发起请求。",
  tool_timeout: "工具执行超时；若涉及写操作，请先核实业务结果后再决定是否重试。",
  workspace_offline: "本地工作区连接已失效，请重新选择本地文件夹后再试。",
  workspace_not_bound: "当前 Agent 未在后台绑定「本地工作区」工具，请切回云端模式或更换 Agent。",
  workspace_timeout: "本地文件操作等待超时，请核对文件后重试。",
  workspace_operation_rejected: "本地文件操作未获允许或执行失败。",
  model_vision_required:
    "当前推理模型不支持图片输入，请在输入框右下角切换支持视觉的模型后再上传图片。",
  attachment_unsupported_type:
    "暂不支持该文件格式，请上传图片（PNG/JPG/WebP/GIF）或文档表格（PDF/DOCX/XLSX/PPTX/CSV/JSON/TXT/MD）。",
  attachment_too_large: "上传文件超出单文件大小上限（图片最大 10 MB，文档表格最大 20 MB）。",
  attachment_empty: "不能上传空文件。",
  attachment_invalid_file: "文件格式异常或已损坏，无法读取。",
  attachment_scanned_pdf:
    "该 PDF 为纯扫描件（未检测到可提取文字），当前版本暂不支持 OCR 识别，请上传文字版 PDF 或截图后切换视觉模型提问。",
  attachment_encrypted_pdf: "暂不支持加密或受密码保护的 PDF，请解除密码后重新上传。",
  attachment_not_found: "部分附件不存在、已过期或无权访问，请重新上传。",
  attachment_already_bound: "附件已绑定至其他消息，请重新上传。",
  attachment_session_mismatch: "附件属于其他会话，请重新上传。",
  attachment_limit_exceeded: "单条消息附件数量超出限制（最多 6 个文件，其中图片最多 4 张）。",
  attachment_storage_quota: "个人会话附件存储已达上限，请删除旧会话后重试。",
  attachments_unavailable: "会话附件服务尚未就绪。",
  compaction_not_needed: "当前对话轮次较少或已是最新压缩状态，暂无需压缩。",
  compaction_failed: "上下文摘要生成失败，请稍后重试。",
  compaction_unavailable: "上下文压缩服务尚未就绪。",
  memory_duplicate: "已存在相同内容的个人记忆。",
  memory_sensitive_content: "为保障安全，个人记忆不允许保存密码、密钥或令牌等敏感凭据。",
  memory_limit_exceeded: "个人记忆数量已达上限（最多 100 条），请先清理旧条目。",
  memory_not_found: "该条个人记忆不存在或无权访问。",
  memories_unavailable: "个人记忆服务尚未就绪。",
  message_not_found: "原消息不存在或已被替换，请刷新后重试。",
  feedback_unavailable: "回答反馈服务尚未就绪。",
  project_not_found: "该项目不存在或无权访问。",
  project_limit_exceeded: "个人项目数量已达上限（最多 50 个），请先清理不再使用的项目。",
  projects_unavailable: "项目文件夹服务尚未就绪。",
  scheduled_task_not_found: "定时任务不存在或无权访问。",
  scheduled_task_limit_exceeded: "个人定时任务数量已达上限（最多 20 个），请先清理旧任务。",
  scheduled_task_active_limit_exceeded:
    "同时启用的定时任务已达上限（最多 10 个），请先暂停部分任务。",
  scheduled_task_busy: "该定时任务正在执行中，请等待当前运行完成。",
  schedules_unavailable: "定时任务服务尚未就绪。",
  schedule_time_in_past: "一次性任务的执行时间必须晚于当前时间。",
  schedule_expired: "过期时间必须晚于下一次执行时间。",
  invalid_timezone: "不支持的时区设置。",
  invalid_run_time: "执行时间格式必须为 HH:MM。",
};

export function errorText(error: unknown): string {
  if (error instanceof ContractError) return "运行数据格式不正确，请刷新或联系管理员。";
  if (!(error instanceof ApiError)) return "连接暂时中断，请检查网络后重试。";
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
