"""Code-published interaction schemas and the governed LangChain planning adapter."""

import json
from collections.abc import Awaitable, Callable
from typing import Annotated, Any, Literal, cast

from langchain.agents.middleware import TodoListMiddleware
from langchain.agents.middleware.todo import PlanningState, Todo
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain.tools import ToolRuntime
from langchain_core.messages import SystemMessage, ToolMessage
from langchain_core.tools import BaseTool, StructuredTool
from langgraph.runtime import Runtime
from langgraph.types import Command
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from eap_api.control_errors import ControlError
from eap_api.redaction import redact

QuestionId = Annotated[str, StringConstraints(strict=True, pattern=r"^[A-Za-z0-9_-]{1,64}$")]
AnswerText = Annotated[
    str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=2000)
]
AskQuestion = Callable[[str, list[dict[str, Any]]], Awaitable[dict[str, Any]]]
INTERACTION_NAMES = frozenset({"ask_user_question", "write_todos"})
TODO_GUIDANCE = (
    "write_todos 用于按需规划复杂任务，全量替换当前会话任务清单。"
    "仅在确有进展时更新任务状态，最多一个 in_progress。"
    "同一模型回合最多调用一次，不得并行替换清单。"
    "同一 Run 在后续模型回合实际进度变化后可再次更新。工具返回后仍须回答用户。"
)
QUESTION_GUIDANCE = (
    "ask_user_question 用于需要用户选择或补充信息时提问，支持单选或自由文本回答。"
    "提问必须单独调用，等待回答期间停止模型和工具调度。"
    "取消只代表用户取消本次提问，不能推断用户已同意任何业务操作。"
)


class InteractionModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class TodoItem(InteractionModel):
    content: str = Field(strict=True, min_length=1, max_length=300)
    status: Literal["pending", "in_progress", "completed"]


class TodoListInput(InteractionModel):
    todos: list[TodoItem] = Field(max_length=30)

    @model_validator(mode="after")
    def one_active_task(self) -> "TodoListInput":
        if sum(item.status == "in_progress" for item in self.todos) > 1:
            raise ValueError("任务清单最多包含一个进行中任务")
        return self


class QuestionOption(InteractionModel):
    label: str = Field(strict=True, min_length=1, max_length=100)
    description: str = Field(strict=True, min_length=1, max_length=300)


class Question(InteractionModel):
    id: QuestionId
    header: str = Field(strict=True, min_length=1, max_length=80)
    question: str = Field(strict=True, min_length=1, max_length=1000)
    options: list[QuestionOption] = Field(min_length=2, max_length=5)

    @model_validator(mode="after")
    def unique_labels(self) -> "Question":
        if len({item.label for item in self.options}) != len(self.options):
            raise ValueError("选项名称不能重复")
        return self


class AskUserQuestionInput(InteractionModel):
    questions: list[Question] = Field(min_length=1, max_length=3)

    @model_validator(mode="after")
    def unique_ids(self) -> "AskUserQuestionInput":
        if len({item.id for item in self.questions}) != len(self.questions):
            raise ValueError("问题 id 不能重复")
        return self


class QuestionAnswer(InteractionModel):
    answers: dict[QuestionId, AnswerText] = Field(max_length=3)
    cancelled: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def cancellation_has_no_answers(self) -> "QuestionAnswer":
        if self.cancelled and self.answers:
            raise ValueError("取消提问时 answers 必须为空对象")
        return self


class QuestionResult(InteractionModel):
    question_id: str
    run_id: str
    status: Literal["answered", "cancelled"]
    answers: dict[QuestionId, AnswerText] = Field(max_length=3)


def interaction_result(name: str, raw: object) -> dict[str, Any]:
    """Validate full rendering data without the generic 20-item receipt truncation."""
    schema = TodoListInput if name == "write_todos" else QuestionResult
    result = schema.model_validate(raw).model_dump(mode="json")
    if name == "write_todos":
        for item in result["todos"]:
            item["content"] = redact(item["content"])
    else:
        result["answers"] = {key: redact(value) for key, value in result["answers"].items()}
    return result


def interaction_tools(ask_question: AskQuestion | None = None) -> list[BaseTool]:
    async def write_todos(
        todos: list[TodoItem], runtime: ToolRuntime[Any, PlanningState[Any]]
    ) -> Command[Any]:
        payload = TodoListInput(todos=todos)
        items: list[Todo] = [
            Todo(content=item.content, status=item.status) for item in payload.todos
        ]
        return Command(
            update={
                "todos": items,
                "messages": [
                    ToolMessage(
                        content=payload.model_dump_json(), tool_call_id=runtime.tool_call_id
                    )
                ],
            }
        )

    async def ask_user_question(questions: list[Question], runtime: ToolRuntime[Any, Any]) -> str:
        payload = AskUserQuestionInput(questions=questions)
        if ask_question is None or runtime.tool_call_id is None:
            raise ControlError(
                409, "question_context_required", "提问工具需要当前运行的持久化上下文。"
            )
        result = await ask_question(
            runtime.tool_call_id, payload.model_dump(mode="json")["questions"]
        )
        return json.dumps(result, ensure_ascii=False)

    return [
        StructuredTool.from_function(
            name="write_todos",
            description=TODO_GUIDANCE,
            coroutine=write_todos,
            # Injected ToolRuntime is supplied outside the public JSON schema.
            # Validate the public arguments in the coroutine after injection.
            args_schema=TodoListInput.model_json_schema(),
            infer_schema=False,
            metadata={"eap_effect": "session_state", "eap_read_only": False},
        ),
        StructuredTool.from_function(
            name="ask_user_question",
            description=QUESTION_GUIDANCE,
            coroutine=ask_user_question,
            args_schema=AskUserQuestionInput.model_json_schema(),
            infer_schema=False,
            metadata={"eap_effect": "user_input", "eap_read_only": False},
        ),
    ]


class GovernedTodoMiddleware(TodoListMiddleware[Any, Any]):
    """Reuse upstream state/prompt hooks with a registry-bound, bounded JSON tool."""

    def __init__(self, todos: list[Todo]) -> None:
        super().__init__(system_prompt=TODO_GUIDANCE)
        # Registry discovery must own the only tool implementation and version.
        self.tools = []
        self.initial_todos = todos

    async def abefore_agent(
        self, state: PlanningState[Any], runtime: Runtime[Any]
    ) -> dict[str, Any]:
        return {"todos": self.initial_todos}

    async def awrap_model_call(
        self,
        request: ModelRequest[Any],
        handler: Callable[[ModelRequest[Any]], Awaitable[ModelResponse[Any]]],
    ) -> ModelResponse[Any]:
        current = TodoListInput.model_validate({"todos": request.state.get("todos", [])})
        message = SystemMessage(
            content=cast(
                list[str | dict[str, Any]],
                [
                    *(request.system_message.content_blocks if request.system_message else []),
                    {"type": "text", "text": "当前会话任务清单\n" + current.model_dump_json()},
                ],
            )
        )
        response = await super().awrap_model_call(request.override(system_message=message), handler)
        # The upstream hook returns the handler's ModelResponse in this version.
        if not isinstance(response, ModelResponse):
            raise TypeError("Unexpected planning middleware model response")
        return response
