"""Public chat DTOs and durable events shared by HTTP, SSE and transcript replay."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, TypeAdapter, model_validator

from eap_api.confirmation_contract import ConfirmActionInput
from eap_api.control_tools import VersionRef
from eap_api.feedback_service import MessageFeedbackView
from eap_api.interaction_contract import Question
from eap_api.sandbox_contract import SandboxExecutionReceipt
from eap_api.workspace import WorkspaceFileChange

RunStatus = Literal[
    "queued",
    "running",
    "waiting_input",
    "cancelling",
    "succeeded",
    "failed",
    "cancelled",
    "interrupted",
]
TerminalStatus = Literal["succeeded", "failed", "cancelled", "interrupted"]


class SessionView(BaseModel):
    id: str
    tenant_id: str
    user_id: str
    thread_id: str
    title: str
    agent_id: str | None
    project_id: str | None = None
    scheduled_task_id: str | None = None
    promoted_to_history: bool = True
    pinned_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    archived_at: datetime | None = None
    status: Literal["regular", "archived"] = "regular"

    @model_validator(mode="after")
    def archive_status(self) -> "SessionView":
        self.status = "archived" if self.archived_at is not None else "regular"
        return self


class ChatAttachmentView(BaseModel):
    id: str
    filename: str
    extension: str
    mime_type: str
    bytes: int = Field(ge=1)
    kind: Literal["image", "document", "data", "text"]
    extracted_chars: int = Field(default=0, ge=0)
    truncated: bool = False
    page_count: int | None = None
    width: int | None = None
    height: int | None = None
    embedded_image_count: int = Field(default=0, ge=0)
    scanned_page_count: int = Field(default=0, ge=0)
    is_scanned_pdf: bool = False
    vision_status: Literal["none", "pending", "completed", "skipped", "partial"] = "none"
    download_url: str
    content_url: str | None = None


class ChatMessageView(BaseModel):
    id: str
    session_id: str
    run_id: str | None
    role: Literal["user", "assistant"]
    content: str
    status: str
    created_at: datetime
    attachments: list[ChatAttachmentView] = Field(default_factory=list[ChatAttachmentView])


class ContextSummaryView(BaseModel):
    summary: str
    summarized_until_run_id: str | None = None
    summarized_turns: int = Field(ge=0)
    source_chars: int = Field(ge=0)
    model_name: str = ""
    updated_at: datetime


class SessionDetail(SessionView):
    messages: list[ChatMessageView]
    context_summary: ContextSummaryView | None = None
    feedback_by_run: dict[str, MessageFeedbackView] = Field(
        default_factory=dict[str, MessageFeedbackView]
    )


class RunSnapshot(BaseModel):
    """Versioned Agent configuration remains an extensible server-owned snapshot."""

    model_config = ConfigDict(extra="allow")
    web_search_enabled: bool = False
    model_id: str | None = None
    workspace_id: str | None = None
    attachment_ids: list[str] = Field(default_factory=list[str])


class RunView(BaseModel):
    id: str
    session_id: str
    idempotency_key: str
    fingerprint: str
    input: str
    user_message_id: str
    retry_of: str | None
    runtime_thread_id: str
    status: RunStatus
    output: str
    error_code: str | None
    snapshot: RunSnapshot
    seq: int = Field(ge=0)
    execution_ms: int = Field(ge=0)
    created_at: datetime
    finished_at: datetime | None


class StarterPrompt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=30)]
    label: Annotated[str, StringConstraints(strip_whitespace=True, max_length=60)] = ""
    prompt: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class PublicAgentModel(BaseModel):
    id: str
    name: str
    vision: bool = False


class PublicAgentView(BaseModel):
    id: str
    name: str
    description: str
    published_version: int
    ui_components: list[VersionRef] = Field(default_factory=list[VersionRef])
    starter_prompts: list[StarterPrompt] = Field(default_factory=list[StarterPrompt])
    web_search_available: bool = False
    local_workspace_available: bool = False
    models: list[PublicAgentModel] = Field(default_factory=list[PublicAgentModel])


class QuestionAnswerResponse(BaseModel):
    question_id: str
    run_id: str
    status: Literal["answered", "cancelled"]


class ConfirmationDecisionResponse(BaseModel):
    confirmation_id: str
    run_id: str
    status: Literal["confirmed", "cancelled"]
    selected_indices: list[int] | None = None


class KnowledgeCitation(BaseModel):
    citation_id: str
    url: str
    document_title: str
    original_filename: str | None = None
    document_version: int | None = None
    ordinal: int | None = None


class WebSource(BaseModel):
    source_type: Literal["url"]
    citation_id: str
    url: str
    title: str
    site_name: str | None = None
    site_icon: str | None = None
    published_at: str | None = None


class WebPreviewContent(BaseModel):
    url: str
    title: str
    content: str
    truncated: bool
    kind: Literal["snippet", "content"]


class EventData(BaseModel):
    # Additive metadata and dynamic tool/UI results are explicit extension points.
    model_config = ConfigDict(extra="allow")


class QueuedData(EventData):
    status: Literal["queued"]
    resume: bool = False


class RunningData(EventData):
    status: Literal["running"]
    worker_id: str | None = None


class WaitingData(EventData):
    status: Literal["waiting_input"]


class CancellingData(EventData):
    status: Literal["cancelling"]


class FinishedData(EventData):
    status: TerminalStatus
    error_code: str | None = None


class MessageData(EventData):
    text: str
    # Early persisted text events predate segmented messages.
    part_id: str | None = None
    redacted_tool_errors: int | None = None


class MessageSegmentData(MessageData):
    purpose: Literal["commentary"]
    source: Literal["model_commentary", "reasoning_summary"]
    stage: Literal["before_tool"] = "before_tool"


class ArtifactJobReceipt(BaseModel):
    job_id: str
    status: Literal["queued"]


class ToolData(EventData):
    tool_call_id: str
    name: str
    category: Literal["tool", "skill"] | None = None
    display_name: str | None = None
    icon: str | None = None
    skill_path: str | None = None
    meta: dict[str, Any] | None = None
    args: dict[str, Any] = Field(default_factory=dict)
    duration_ms: int | None = None
    summary: str | None = None
    error_code: str | None = None
    # Tool-specific result schemas and versioned UI components validate contents.
    result: Any = None
    artifact_job: ArtifactJobReceipt | None = None
    ui_components: list[VersionRef] | None = None
    sources: list[KnowledgeCitation | WebSource] | None = None
    web_previews: list[WebPreviewContent] | None = None
    workspace_change: WorkspaceFileChange | None = None
    sandbox_execution: SandboxExecutionReceipt | None = None


class ToolStartedData(ToolData):
    args: dict[str, Any] = Field(...)


class QuestionData(EventData):
    question_id: str


class QuestionResolutionData(QuestionData):
    # Resolution events can find the original tool through question_id on replay.
    run_id: str | None = None
    tool_call_id: str | None = None


class QuestionRequiredData(QuestionData):
    run_id: str
    tool_call_id: str
    questions: list[Question] = Field(min_length=1, max_length=3)


class QuestionCompletedData(QuestionResolutionData):
    answers: dict[str, str]


class QuestionCancelledData(QuestionResolutionData):
    reason: str | None = None


class ConfirmationData(EventData):
    confirmation_id: str


class ConfirmationResolutionData(ConfirmationData):
    run_id: str | None = None
    tool_call_id: str | None = None


class ConfirmationRequiredData(ConfirmationData):
    run_id: str
    tool_call_id: str
    payload: ConfirmActionInput


class ConfirmationCompletedData(ConfirmationResolutionData):
    comment: str | None = None
    selected_indices: list[int] | None = None


class ConfirmationCancelledData(ConfirmationResolutionData):
    reason: str | None = None
    comment: str | None = None


class EventEnvelope[KindT, DataT](BaseModel):
    run_id: str
    seq: int = Field(ge=1, strict=True)
    kind: KindT
    data: DataT
    created_at: datetime


type RunEvent = Annotated[
    EventEnvelope[Literal["run.queued"], QueuedData]
    | EventEnvelope[Literal["run.started", "run.resumed"], RunningData]
    | EventEnvelope[Literal["run.waiting_input"], WaitingData]
    | EventEnvelope[Literal["run.cancelling"], CancellingData]
    | EventEnvelope[Literal["run.finished"], FinishedData]
    | EventEnvelope[Literal["message.delta", "message.completed"], MessageData]
    | EventEnvelope[Literal["message.segment.completed"], MessageSegmentData]
    | EventEnvelope[Literal["tool.started"], ToolStartedData]
    | EventEnvelope[Literal["tool.completed", "tool.failed", "tool.cancelled"], ToolData]
    | EventEnvelope[Literal["question.required"], QuestionRequiredData]
    | EventEnvelope[Literal["question.completed"], QuestionCompletedData]
    | EventEnvelope[Literal["question.cancelled"], QuestionCancelledData]
    | EventEnvelope[Literal["confirmation.required"], ConfirmationRequiredData]
    | EventEnvelope[Literal["confirmation.completed"], ConfirmationCompletedData]
    | EventEnvelope[Literal["confirmation.cancelled"], ConfirmationCancelledData],
    Field(discriminator="kind"),
]
run_event_adapter = TypeAdapter(RunEvent)
