"""Server-only search credentials, independent from the Agent's answer model."""

from pydantic import Field, SecretStr, ValidationError, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from eap_api.control_errors import ControlError
from eap_api.model_config import ModelConfigurationError, ModelSettings, load_model_settings


class WebSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="EAP_WEB_", extra="ignore", hide_input_in_errors=True, frozen=True
    )

    api_key: SecretStr = Field(default=SecretStr(""), repr=False)
    timeout_seconds: float = Field(default=12, ge=1, le=60, allow_inf_nan=False)

    @field_validator("api_key")
    @classmethod
    def validate_key(cls, value: SecretStr) -> SecretStr:
        key = value.get_secret_value()
        if (
            len(key) > 4096
            or not key.isascii()
            or any(char.isspace() or ord(char) < 32 for char in key)
        ):
            raise ValueError("搜索凭据格式无效")
        return value


def official_key(model: ModelSettings | None) -> SecretStr | None:
    """Never reuse a proxy/other provider's key at DeepSeek's official endpoint."""
    if (
        model is not None
        and model.base_url.scheme == "https"
        and model.base_url.host == "api.deepseek.com"
        and model.base_url.port in (None, 443)
    ):
        return model.api_key
    return None


def web_settings(
    model: ModelSettings | None = None, configured: WebSettings | None = None
) -> WebSettings:
    try:
        settings = configured if configured is not None else WebSettings()
    except ValidationError:
        raise ControlError(503, "web_not_configured", "网络搜索配置无效，请联系管理员。") from None
    if settings.api_key.get_secret_value():
        return settings
    key = official_key(model)
    if key is None:
        try:
            key = official_key(load_model_settings())
        except ModelConfigurationError:
            pass
    if key is None:
        raise ControlError(
            503, "web_not_configured", "网络搜索尚未配置 DeepSeek 官方凭据，请联系管理员。"
        )
    return settings.model_copy(update={"api_key": key})
