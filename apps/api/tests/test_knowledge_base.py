import pytest

from eap_api.control_errors import ControlError
from eap_api.knowledge_base import DocumentMetadata, document_storage_key, validate_document_type


def test_document_storage_key_is_server_owned_and_path_safe() -> None:
    assert (
        document_storage_key("demo-enterprise", "kb-1", "doc-1", 2)
        == "tenants/demo-enterprise/knowledge-bases/kb-1/documents/doc-1/v2/source"
    )
    with pytest.raises(ControlError, match="invalid_storage_scope"):
        document_storage_key("../tenant", "kb-1", "doc-1", 1)


def test_document_metadata_and_supported_types() -> None:
    metadata = DocumentMetadata(
        title="MES 规范",
        original_filename="mes.md",
        media_type="text/markdown",
        size_bytes=12,
        sha256="a" * 64,
    )
    assert metadata.current_version == 1
    assert validate_document_type("application/pdf") == "application/pdf"
    with pytest.raises(ControlError, match="unsupported_document_type"):
        validate_document_type("application/zip")
