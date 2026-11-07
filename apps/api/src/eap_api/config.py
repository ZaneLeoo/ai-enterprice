"""Typed configuration; credentials must never be logged."""

from functools import lru_cache
from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="EAP_", extra="ignore")

    environment: Literal["dev", "test", "prod"] = "dev"
    mcp_url: str = ""
    mcp_allowed_urls: str = ""
    chat_enabled: bool = False
    admin_username: str = "admin"
    admin_password_hash: SecretStr = SecretStr("")
    admin_cookie_secure: bool = False
    identity_tenant_id: str = "demo-enterprise"
    knowledge_storage_dir: str = ".local/knowledge"
    resource_key: SecretStr = SecretStr("")
    model_allowed_hosts: str = "api.deepseek.com,api.openai.com"
    database_url: SecretStr = SecretStr("postgresql+psycopg://eap@127.0.0.1:5432/eap")


@lru_cache
def get_settings() -> Settings:
    return Settings()
