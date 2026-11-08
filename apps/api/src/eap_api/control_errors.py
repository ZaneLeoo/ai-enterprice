"""Safe control-plane errors; never send upstream or credential details."""

from typing import Any


class ControlError(Exception):
    def __init__(
        self, status: int, code: str, message: str, *, details: dict[str, Any] | None = None
    ) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.message = message
        self.details = details or {}
