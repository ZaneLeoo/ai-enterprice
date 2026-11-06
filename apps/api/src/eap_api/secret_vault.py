"""Encrypt application credentials using a key stored outside the database."""

from cryptography.fernet import Fernet, InvalidToken
from pydantic import SecretStr

from eap_api.config import Settings
from eap_api.control_errors import ControlError


def cipher(settings: Settings) -> Fernet:
    try:
        return Fernet(settings.resource_key.get_secret_value().encode("ascii"))
    except (ValueError, UnicodeError):
        raise ControlError(503, "vault_not_configured", "请先初始化资源加密密钥。") from None


def seal(settings: Settings, value: SecretStr) -> bytes:
    return cipher(settings).encrypt(value.get_secret_value().encode("utf-8"))


def unseal(settings: Settings, ciphertext: bytes) -> SecretStr:
    try:
        return SecretStr(cipher(settings).decrypt(ciphertext).decode("utf-8"))
    except (InvalidToken, UnicodeError):
        raise ControlError(
            503, "credential_unavailable", "凭据无法解密，请检查本地加密密钥。"
        ) from None
