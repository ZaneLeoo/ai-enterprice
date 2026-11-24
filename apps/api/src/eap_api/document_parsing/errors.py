"""Structured error type shared across EAP document parsing modules."""

from __future__ import annotations


class DocumentParseError(Exception):
    """Controlled parsing error that maps cleanly to API ControlError."""

    def __init__(self, code: str, message: str, *, status_code: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
