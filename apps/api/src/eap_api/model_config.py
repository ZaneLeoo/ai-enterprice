"""Server-only model settings; no provider, model or credential fallback."""

from pathlib import Path
from typing import Literal

from pydantic import Field, HttpUrl, SecretStr, ValidationError, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ModelPurpose = Literal["inference", "embedding", "rerank"]


class ModelConfigurationError(Exception):
    """Only field names, never input values, may cross the CLI/API boundary."""

    def __init__(self, fields: list[str]) -> None:
        self.fields = sorted(set(fields))
        super().__init__("模型配置缺失或无效：" + ", ".join(self.fields))


class ModelSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="EAP_MODEL_",
        extra="ignore",
        hide_input_in_errors=True,
        frozen=True,
    )

    base_url: HttpUrl
    thinking: bool = True
    temperature: float | None = Field(default=None, ge=0, le=2, allow_inf_nan=False)
    provider: Literal["auto", "openai-compatible", "deepseek"] = "auto"
    name: str = Field(min_length=1, max_length=256)
    api_key: SecretStr = Field(repr=False)
    timeout_seconds: float = Field(default=90, ge=1, le=120, allow_inf_nan=False)
    probe_max_tokens: int = Field(default=128, ge=16, le=4096)
    vision: bool | None = None

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: HttpUrl) -> HttpUrl:
        if value.username or value.password or value.query or value.fragment:
            raise ValueError("Base URL 不能包含认证信息、查询参数或片段")
        return value

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        if not value.strip() or any(ord(char) < 32 for char in value):
            raise ValueError("模型名不能为空或包含控制字符")
        return value.strip()

    @field_validator("api_key")
    @classmethod
    def validate_api_key(cls, value: SecretStr) -> SecretStr:
        key = value.get_secret_value()
        if not key or not key.isascii() or any(char.isspace() or ord(char) < 32 for char in key):
            raise ValueError("API Key 不能为空或包含空白、控制字符")
        return value

    @property
    def resolved_provider(self) -> Literal["openai-compatible", "deepseek"]:
        if self.provider != "auto":
            return self.provider
        return "deepseek" if self.base_url.host == "api.deepseek.com" else "openai-compatible"

    @property
    def completions_url(self) -> str:
        return str(self.base_url).rstrip("/") + "/chat/completions"


def load_model_settings(env_file: Path | None = None) -> ModelSettings:
    """Explicit dotenv only; process environment takes precedence over the file."""
    if env_file is not None and not env_file.is_file():
        raise ModelConfigurationError(["env_file"])
    try:
        # BaseSettings supplies required fields from its sources at runtime;
        # Pyright sees Pydantic's generated, field-only constructor signature.
        return ModelSettings(_env_file=env_file, _env_file_encoding="utf-8")  # pyright: ignore[reportCallIssue]
    except ValidationError as error:
        fields = [
            "EAP_MODEL_" + str(item["loc"][0]).upper()
            for item in error.errors(include_input=False, include_context=False)
        ]
        raise ModelConfigurationError(fields) from None
    except (OSError, UnicodeError):
        raise ModelConfigurationError(["env_file"]) from None
