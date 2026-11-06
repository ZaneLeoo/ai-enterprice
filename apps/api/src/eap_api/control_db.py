"""Shared DB boundary for local control-plane resources."""

from typing import Annotated

from fastapi import Depends

from eap_api.data_access import Conn, fetch_all, fetch_one
from eap_api.session_routes import get_store
from eap_api.store import ChatStore

ControlDB = Annotated[ChatStore, Depends(get_store)]

__all__ = ["Conn", "ControlDB", "fetch_all", "fetch_one"]
