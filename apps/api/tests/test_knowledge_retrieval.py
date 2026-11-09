import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr, ValidationError

from eap_api.config import Settings
from eap_api.control_errors import ControlError
from eap_api.knowledge_context import runtime_ticket, ticket_run
from eap_api.knowledge_retrieval import SearchInput, search_result


def test_runtime_ticket_is_scoped_and_rejects_tampering() -> None:
    settings = Settings(resource_key=SecretStr(Fernet.generate_key().decode()))
    ticket = runtime_ticket(settings, "run-id")
    assert "run-id" not in ticket
    assert ticket_run(settings, ticket) == "run-id"
    with pytest.raises(ControlError, match="knowledge_context_denied"):
        ticket_run(settings, ticket[:-5] + "wrong")
    with pytest.raises(ControlError, match="knowledge_context_denied"):
        ticket_run(settings, "x" * 2049)


def test_empty_retrieval_explicitly_reports_insufficient_sources() -> None:
    result = search_result([])
    assert result.no_answer and not result.sources and "资料不足" in result.message
    for query in ("", " ", "x" * 1001):
        with pytest.raises(ValidationError):
            SearchInput(query=query)
    with pytest.raises(ValidationError):
        SearchInput(query="工单", top_k=21)
    with pytest.raises(ValidationError):
        SearchInput(query="工单", min_score=1.1)
