"""Typed configuration; credentials must never be logged."""

from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_DESKTOP_RELEASE_NOTES = (
    "升级无边框沉浸式标题栏、Windows 系统托盘常驻、Alt+Space 全局一键呼出、"
    "窗口置顶、中文原生右键菜单与任务完成系统通知，同时保留本地文件夹工作区与跨会话记忆能力。"
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="EAP_", extra="ignore")

    environment: Literal["dev", "test", "prod"] = "dev"
    mcp_url: str = ""
    knowledge_mcp_enabled: bool = False
    mcp_allowed_urls: str = ""
    chat_enabled: bool = False
    admin_username: str = "admin"
    admin_password_hash: SecretStr = SecretStr("")
    admin_cookie_secure: bool = False
    identity_tenant_id: str = "demo-enterprise"
    knowledge_storage_dir: str = ".local/knowledge"
    artifact_enabled: bool = False
    artifact_storage_dir: str = ".local/artifacts"
    artifact_runner_url: str = "http://sandbox-runner:8030"
    artifact_runner_token: SecretStr = SecretStr("")
    artifact_sandbox_image: str = "eap/sandbox:dev"
    artifact_timeout_seconds: int = Field(default=600, ge=60, le=1200)
    artifact_retention_days: int = Field(default=7, ge=1, le=365)
    artifact_code_thinking: bool = False
    artifact_code_max_output_tokens: int = Field(default=16384, ge=4096, le=65536)
    artifact_code_max_attempts: int = Field(default=4, ge=1, le=5)
    embedding_base_url: str = "https://api.siliconflow.cn/v1"
    embedding_model: str = "Qwen/Qwen3-Embedding-4B"
    embedding_dimensions: int = Field(default=1024, ge=1024, le=1024)
    embedding_api_key: SecretStr = SecretStr("")
    rerank_base_url: str = "https://api.siliconflow.cn/v1"
    rerank_model: str = "BAAI/bge-reranker-v2-m3"
    rerank_api_key: SecretStr = SecretStr("")
    resource_key: SecretStr = SecretStr("")
    model_allowed_hosts: str = (
        "api.deepseek.com,api.openai.com,dashscope.aliyuncs.com,"
        "api.moonshot.cn,api.siliconflow.cn,open.bigmodel.cn,"
        "ark.cn-beijing.volces.com,generativelanguage.googleapis.com,api.anthropic.com"
    )
    model_catalog_url: str = "https://models.dev/api.json"
    model_catalog_timeout_seconds: float = Field(default=20.0, ge=2.0, le=60.0)
    analytics_usd_to_cny_rate: float = Field(default=7.2, ge=1.0, le=50.0)
    database_url: SecretStr = SecretStr("postgresql+psycopg://eap@127.0.0.1:5432/eap")
    redis_url: SecretStr = SecretStr("redis://redis:6379/0")
    run_worker_concurrency: int = Field(default=1, ge=1, le=8)
    run_worker_poll_seconds: float = Field(default=0.25, ge=0.05, le=5)
    run_worker_lease_seconds: int = Field(default=60, ge=15, le=300)
    schedule_poll_seconds: float = Field(default=15.0, ge=1.0, le=300.0)
    desktop_latest_version: str = "0.3.0"
    desktop_min_version: str = "0.1.0"
    desktop_download_url: str = ""
    desktop_installer_dir: str = ""
    desktop_release_notes: str = DEFAULT_DESKTOP_RELEASE_NOTES


@lru_cache
def get_settings() -> Settings:
    return Settings()
