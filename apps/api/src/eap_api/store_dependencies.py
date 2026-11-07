"""FastAPI dependencies for the shared chat/control-plane store."""

from typing import Annotated

from fastapi import Depends, Request

from eap_api.store import ChatStore, StoreError


def get_store(request: Request) -> ChatStore:
    store: ChatStore | None = getattr(request.app.state, "chat_store", None)
    if store is None:
        raise StoreError("chat_not_ready", 503)
    return store


StoreDep = Annotated[ChatStore, Depends(get_store)]
