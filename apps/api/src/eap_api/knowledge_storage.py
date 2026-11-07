"""Controlled filesystem storage for knowledge originals and extracted text."""

import asyncio
import os
import re
import shutil
from pathlib import Path
from uuid import uuid4

from eap_api.config import get_settings
from eap_api.control_errors import ControlError


class KnowledgeStorage:
    def __init__(self, root: str | None = None) -> None:
        self.root = Path(root or get_settings().knowledge_storage_dir)

    def path_for(self, storage_key: str) -> Path:
        root = self.root.resolve()
        target = (root / storage_key).resolve()
        if target != root and root not in target.parents:
            raise ControlError(422, "invalid_storage_scope", "文档存储路径超出受控目录。")
        return target

    async def write(self, storage_key: str, data: bytes) -> None:
        target = self.path_for(storage_key)

        def write_sync() -> None:
            target.parent.mkdir(parents=True, exist_ok=True)
            temporary = target.with_name(f".{target.name}.{uuid4().hex}.tmp")
            try:
                temporary.write_bytes(data)
                os.replace(temporary, target)
            finally:
                temporary.unlink(missing_ok=True)

        try:
            await asyncio.to_thread(write_sync)
        except OSError:
            raise ControlError(
                507, "knowledge_storage_unavailable", "知识库文件存储暂时不可用。"
            ) from None

    async def read_text(self, storage_key: str) -> str:
        target = self.path_for(storage_key)
        try:
            return await asyncio.to_thread(target.read_text, encoding="utf-8")
        except (OSError, UnicodeError):
            raise ControlError(
                503, "knowledge_content_unavailable", "文档解析内容暂时不可用。"
            ) from None

    async def remove_document(self, tenant: str, knowledge_base: str, document: str) -> None:
        """Only a server-derived document subtree may be removed, never the storage root."""
        if any(
            not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", value)
            for value in (tenant, knowledge_base, document)
        ):
            raise ControlError(422, "invalid_storage_scope", "文档存储范围标识无效。")
        key = f"tenants/{tenant}/knowledge-bases/{knowledge_base}/documents/{document}"
        target = self.path_for(key)
        if target != self.root.resolve() / key:
            raise ControlError(422, "invalid_storage_scope", "文档清理路径不能包含符号链接。")

        def remove() -> None:
            if target.exists():
                shutil.rmtree(target)

        try:
            await asyncio.to_thread(remove)
        except OSError:
            raise ControlError(
                503, "knowledge_cleanup_unavailable", "原文件清理暂未完成，将自动重试。"
            ) from None
