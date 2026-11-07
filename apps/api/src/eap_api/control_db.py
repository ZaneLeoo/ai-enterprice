"""Shared DB boundary for local control-plane resources."""

from typing import Annotated

from fastapi import Depends

from eap_api.data_access import Conn, fetch_all, fetch_one
from eap_api.store import ChatStore
from eap_api.store_dependencies import get_store

ControlDB = Annotated[ChatStore, Depends(get_store)]

__all__ = ["Conn", "ControlDB", "fetch_all", "fetch_one"]
