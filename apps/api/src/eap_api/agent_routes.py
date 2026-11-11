"""Temporary, stateless development endpoint; Session/Run APIs follow in 1.5/1.6."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from eap_api.agent_runtime import AgentReply, AgentRuntime
from eap_api.config import get_settings
from eap_api.mcp_client import mcp_tools
from eap_api.model_config import load_model_settings
from eap_api.schemas import ErrorResponse
from eap_api.tools import builtin_tools

router = APIRouter(prefix="/api/v1/agent", tags=["agent-development"])


class AgentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str = Field(min_length=1, max_length=16000)

    @field_validator("message")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("消息不能为空")
        return value


async def get_runtime(request: Request) -> AgentRuntime:
    runtime: AgentRuntime | None = getattr(request.app.state, "agent_runtime", None)
    if runtime is None:
        model_settings = load_model_settings()
        tools = builtin_tools(model_settings=model_settings)
        if get_settings().mcp_url:
            tools.extend(await mcp_tools(get_settings().mcp_url))
        runtime = AgentRuntime(model_settings, tools=tools)
        request.app.state.agent_runtime = runtime
    return runtime


@router.post(
    "/invoke",
    response_model=AgentReply,
    responses={code: {"model": ErrorResponse} for code in (422, 502, 503, 504)},
)
async def invoke(
    payload: AgentInput, runtime: Annotated[AgentRuntime, Depends(get_runtime)]
) -> AgentReply:
    return await runtime.invoke(payload.message)
