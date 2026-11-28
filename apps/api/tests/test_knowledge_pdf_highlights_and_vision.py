"""Unit tests for PDF normalized citation bounding boxes and on-demand KB vision."""

from __future__ import annotations

import asyncio
import io
import json
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest
from PIL import Image, ImageDraw
from pypdf import PdfReader, PdfWriter

from eap_api.agent_runtime import AllowedToolsMiddleware
from eap_api.control_errors import ControlError
from eap_api.document_parsing import PDF_MEDIA_TYPE, PdfNativeParser
from eap_api.document_parsing.pdf_native import (
    _normalize_pdf_bbox,  # pyright: ignore[reportPrivateUsage]
)
from eap_api.knowledge_config import ChunkingConfig
from eap_api.knowledge_storage import KnowledgeStorage
from eap_api.knowledge_structure import (
    merge_element_positions,
    parse_stored_positions,
    split_document,
)
from eap_api.knowledge_vision_context import collect_knowledge_vision_images
from eap_api.knowledge_workflow import KnowledgeParsedDocument, KnowledgeParsedElement
from eap_api.store import ChatStore, Identity
from eap_api.tools import calculator


def _build_raw_pdf(pages: list[bytes]) -> bytes:
    page_ids = [4 + idx * 2 for idx in range(len(pages))]
    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects: list[bytes] = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>".encode("ascii"),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for idx, stream in enumerate(pages):
        page_id = 4 + idx * 2
        content_id = page_id + 1
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>".encode("ascii")
        )
        objects.append(
            f"<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"\nendstream"
        )

    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj_id, obj in enumerate(objects, start=1):
        offsets.append(len(pdf))
        pdf.extend(f"{obj_id} 0 obj\n".encode("ascii"))
        pdf.extend(obj)
        pdf.extend(b"\nendobj\n")
    xref_pos = len(pdf)
    pdf.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    pdf.extend(b"0000000000 65535 f \n")
    for offset in offsets[1:]:
        pdf.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    pdf.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(pdf)


def _make_png_bytes(width: int = 96, height: int = 96) -> bytes:
    img = Image.new("RGB", (width, height), (245, 245, 245))
    draw = ImageDraw.Draw(img)
    draw.rectangle((12, 12, width - 12, height - 12), fill=(20, 80, 180))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_electronic_pdf_with_text_and_image(png_bytes: bytes) -> bytes:
    text_stream = (
        b"BT /F1 18 Tf 72 720 Td (Maintenance Manual Chapter One) Tj ET\n"
        b"BT /F1 11 Tf 72 680 Td "
        b"(Electronic PDF paragraph for verifying normalized bounding boxes.) Tj ET"
    )
    text_pdf_bytes = _build_raw_pdf([text_stream])

    img_buf = io.BytesIO()
    with Image.open(io.BytesIO(png_bytes)) as img:
        resized = img.resize((120, 120))  # pyright: ignore[reportUnknownMemberType]
        resized.save(img_buf, format="PDF", resolution=72.0)

    text_reader = PdfReader(io.BytesIO(text_pdf_bytes))
    img_reader = PdfReader(io.BytesIO(img_buf.getvalue()))
    writer = PdfWriter()
    page = writer.add_page(text_reader.pages[0])
    page.merge_page(img_reader.pages[0])

    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def _pdf_table_stream(rows: list[list[str]], *, top_y: float = 700.0) -> bytes:
    col_x = [72.0, 220.0, 420.0]
    row_h = 28.0
    parts: list[str] = ["0.8 w"]
    for r_idx, row in enumerate(rows):
        y_top = top_y - r_idx * row_h
        y_bot = y_top - row_h
        for c_idx in range(2):
            x0, x1 = col_x[c_idx], col_x[c_idx + 1]
            parts.append(f"{x0:.1f} {y_bot:.1f} {x1 - x0:.1f} {row_h:.1f} re S")
            label = row[c_idx]
            if label:
                parts.append(f"BT /F1 10 Tf {x0 + 6:.1f} {y_bot + 9:.1f} Td ({label}) Tj ET")
    return "\n".join(parts).encode("ascii")


def _make_two_page_bordered_table_pdf() -> bytes:
    page1 = _pdf_table_stream([["Item", "Spec"], ["Pump", "0.4MPa"]], top_y=700.0)
    page2 = _pdf_table_stream([["Item", "Spec"], ["Valve", "220V"]], top_y=700.0)
    return _build_raw_pdf([page1, page2])


def test_normalize_pdf_bbox_clamping_filtering_and_invalid_dimensions() -> None:
    assert _normalize_pdf_bbox(1, 10, 20, 100, 80, 0, 792) is None
    assert _normalize_pdf_bbox(1, 10, 20, 100, 80, 612, -10) is None

    # Narrower than 0.004 width or 0.003 height is dropped.
    assert _normalize_pdf_bbox(1, 100, 100, 101, 200, 1000, 1000) is None
    assert _normalize_pdf_bbox(1, 100, 100, 200, 102, 1000, 1000) is None

    # Out-of-bounds values clamp into [0, 1] and round to 4 decimals.
    clamped = _normalize_pdf_bbox(2, -50.0, -10.0, 1200.0, 850.0, 1000.0, 800.0)
    assert clamped == {"page": 2, "x0": 0.0, "y0": 0.0, "x1": 1.0, "y1": 1.0}

    valid = _normalize_pdf_bbox(1, 72.0, 100.0, 540.0, 200.0, 612.0, 792.0)
    assert valid is not None
    assert valid["page"] == 1
    assert 0.0 <= valid["x0"] < valid["x1"] <= 1.0
    assert 0.0 <= valid["y0"] < valid["y1"] <= 1.0


def test_pdf_native_parser_collects_normalized_positions_for_text_table_and_images(
    tmp_path: Path,
) -> None:
    parser = PdfNativeParser()

    doc_path = tmp_path / "manual.pdf"
    doc_path.write_bytes(_make_electronic_pdf_with_text_and_image(_make_png_bytes()))
    result = parser.parse(doc_path, tmp_path / "assets-1", PDF_MEDIA_TYPE)

    text_elements = [el for el in result.elements if el.kind == "text"]
    image_elements = [el for el in result.elements if el.kind == "image"]
    assert text_elements
    assert image_elements
    for element in [*text_elements, *image_elements]:
        assert element.positions
        for pos in element.positions:
            assert pos["page"] == 1
            assert 0.0 <= pos["x0"] < pos["x1"] <= 1.0
            assert 0.0 <= pos["y0"] < pos["y1"] <= 1.0

    table_pdf = tmp_path / "table.pdf"
    table_pdf.write_bytes(_make_two_page_bordered_table_pdf())
    table_result = parser.parse(table_pdf, tmp_path / "assets-2", PDF_MEDIA_TYPE)
    tables = [el for el in table_result.elements if el.kind == "table"]
    assert len(tables) == 1
    assert tables[0].pages == [1, 2]
    assert {pos["page"] for pos in tables[0].positions} == {1, 2}
    for pos in tables[0].positions:
        assert 0.0 <= pos["x0"] < pos["x1"] <= 1.0
        assert 0.0 <= pos["y0"] < pos["y1"] <= 1.0


def test_merge_element_positions_and_split_document() -> None:
    el_top = KnowledgeParsedElement(
        id="e-1",
        kind="text",
        content="第一段：检查主电源电压与空气开关状态。",
        heading="检查步骤",
        pages=[1],
        positions=[{"page": 1, "x0": 0.1, "y0": 0.1, "x1": 0.8, "y1": 0.15}],
    )
    el_near = KnowledgeParsedElement(
        id="e-2",
        kind="text",
        content="第二段：确认急停按钮处于释放位置后再通电。",
        heading="检查步骤",
        pages=[1],
        positions=[{"page": 1, "x0": 0.12, "y0": 0.17, "x1": 0.78, "y1": 0.22}],
    )
    el_far = KnowledgeParsedElement(
        id="e-3",
        kind="text",
        content="第三段：记录空载运行五分钟内的轴承温升数据。",
        heading="检查步骤",
        pages=[1],
        positions=[{"page": 1, "x0": 0.1, "y0": 0.35, "x1": 0.8, "y1": 0.4}],
    )
    el_page2 = KnowledgeParsedElement(
        id="e-4",
        kind="text",
        content="第四段：第二页补充验收记录。",
        heading="检查步骤",
        pages=[2],
        positions=[{"page": 2, "x0": 0.1, "y0": 0.1, "x1": 0.75, "y1": 0.16}],
    )

    merged = merge_element_positions([el_top, el_near, el_far, el_page2])
    assert [(b.page, b.x0, b.y0, b.x1, b.y1) for b in merged] == [
        (1, 0.1, 0.1, 0.8, 0.22),
        (1, 0.1, 0.35, 0.8, 0.4),
        (2, 0.1, 0.1, 0.75, 0.16),
    ]

    document = KnowledgeParsedDocument(elements=[el_top, el_near, el_far, el_page2])
    chunks = split_document(document, ChunkingConfig(max_chunk_chars=2000))
    assert len(chunks) == 1
    assert chunks[0].positions == merged


def test_parse_stored_positions_handles_legacy_and_malformed_entries() -> None:
    assert parse_stored_positions(None) == []
    assert parse_stored_positions([]) == []
    assert parse_stored_positions("invalid") == []

    mixed = [
        {"page": 0, "x0": 0.1, "y0": 0.1, "x1": 0.5, "y1": 0.5},  # page < 1
        {"page": True, "x0": 0.1, "y0": 0.1, "x1": 0.5, "y1": 0.5},  # bool page
        {"page": 1, "x0": -0.1, "y0": 0.1, "x1": 0.5, "y1": 0.5},  # out of range
        {"page": 1, "x0": 0.6, "y0": 0.1, "x1": 0.4, "y1": 0.5},  # inverted x
        {"page": 1, "x0": 0.1, "y0": 0.5, "x1": 0.4, "y1": 0.5},  # zero height
        "not-a-dict",
        {"page": 2, "x0": 0.123456, "y0": 0.2, "x1": 0.876543, "y1": 0.654321},
    ]
    assert parse_stored_positions(mixed) == [
        {"page": 2, "x0": 0.1235, "y0": 0.2, "x1": 0.8765, "y1": 0.6543},
    ]


def test_allowed_tools_middleware_and_collect_knowledge_vision_images(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    storage = KnowledgeStorage(str(tmp_path))
    asset_key_1 = "tenants/t1/knowledge-bases/kb1/documents/doc1/v1/assets/img-1.png"
    asset_key_2 = "tenants/t1/knowledge-bases/kb1/documents/doc1/v1/assets/img-2.png"
    target_1 = storage.path_for(asset_key_1)
    target_1.parent.mkdir(parents=True, exist_ok=True)
    target_1.write_bytes(_make_png_bytes(120, 80))
    storage.path_for(asset_key_2).write_bytes(_make_png_bytes(100, 100))

    class _FakePool:
        @asynccontextmanager
        async def connection(self) -> AsyncGenerator[object, None]:
            yield object()

    store = cast(ChatStore, SimpleNamespace(pool=_FakePool()))
    identity = Identity(user_id="u1", tenant_id="t1")

    async def fake_resolve_principal(_conn: Any, ident: Identity) -> SimpleNamespace:
        return SimpleNamespace(identity=ident)

    async def fake_authorize_document(
        _conn: Any, _principal: Any, base_id: str, doc_id: str, version: int
    ) -> str:
        if doc_id == "forbidden":
            raise ControlError(404, "knowledge_source_not_found", "无权访问")
        _ = (base_id, version)
        return "t1"

    async def fake_fetch_one(_conn: Any, _sql: str, params: tuple[Any, ...]) -> dict[str, Any]:
        _tenant, _base_id, doc_id, _version = params
        if doc_id == "doc1":
            return {
                "document_assets": [
                    {"id": "img-1", "storage_key": asset_key_1},
                    {"id": "img-2", "storage_key": asset_key_2},
                ]
            }
        return {"document_assets": []}

    import eap_api.knowledge_vision_context as kvc

    monkeypatch.setattr(kvc, "KnowledgeStorage", lambda: KnowledgeStorage(str(tmp_path)))
    monkeypatch.setattr(kvc, "resolve_principal", fake_resolve_principal)
    monkeypatch.setattr(kvc, "authorize_document", fake_authorize_document)
    monkeypatch.setattr(kvc, "fetch_one", fake_fetch_one)

    async def run() -> None:
        seen_urls: set[str] = set()
        assert (
            await collect_knowledge_vision_images(
                store,
                identity,
                json.dumps({"no_answer": True, "sources": [{"asset_urls": []}]}),
                seen_urls=seen_urls,
            )
            == []
        )
        assert (
            await collect_knowledge_vision_images(
                store,
                identity,
                json.dumps({"sources": [{"document_title": "图纸", "asset_urls": []}]}),
                seen_urls=seen_urls,
            )
            == []
        )

        url1 = "/api/v1/knowledge-bases/kb1/documents/doc1/versions/1/assets/img-1"
        url2 = "/api/v1/knowledge-bases/kb1/documents/doc1/versions/1/assets/img-2"
        bad_url = "/api/v1/knowledge-bases/kb1/documents/forbidden/versions/1/assets/img-x"

        # 1) Vision-enabled middleware injects pending_images into next model call.
        pending_images: list[tuple[str, str]] = []

        async def on_sources(summary_json: str) -> None:
            loaded = await collect_knowledge_vision_images(
                store, identity, summary_json, seen_urls=seen_urls, max_images=3
            )
            pending_images.extend(loaded)

        kb_tool = calculator.model_copy(update={"name": "knowledge_search"})
        vision_mw = AllowedToolsMiddleware(
            [kb_tool],
            pending_images=pending_images,
            on_knowledge_sources=on_sources,
        )

        search_payload = {
            "sources": [
                {
                    "citation_id": "KB:doc1:v1:c0",
                    "url": "/api/v1/knowledge-bases/kb1/sources/job1/0",
                    "document_title": "电气原理图",
                    "document_version": 1,
                    "ordinal": 0,
                    "asset_urls": [url1, bad_url],
                }
            ]
        }

        async def tool_handler(_req: ToolCallRequest) -> ToolMessage:
            return ToolMessage(content=json.dumps(search_payload), tool_call_id="kb-1")

        tool_req = ToolCallRequest(
            tool_call={"name": "knowledge_search", "args": {}, "id": "kb-1", "type": "tool_call"},
            tool=kb_tool,
            state={},
            runtime=None,  # type: ignore[arg-type]
        )
        await vision_mw.awrap_tool_call(tool_req, tool_handler)
        assert len(pending_images) == 1
        assert pending_images[0][0] == "电气原理图（附图 img-1）"
        assert pending_images[0][1].startswith("data:image/jpeg;base64,")

        captured_requests: list[ModelRequest[Any]] = []

        async def model_handler(req: ModelRequest[Any]) -> ModelResponse[Any]:
            captured_requests.append(req)
            return ModelResponse(result=[AIMessage(content="已结合附图完成核对。")])

        model_req = ModelRequest(
            model=cast(Any, SimpleNamespace()),
            messages=[HumanMessage(content="主轴接线端子在哪？")],
            tools=[],
        )
        await vision_mw.awrap_model_call(model_req, model_handler)
        assert len(captured_requests) == 1
        injected = captured_requests[0].messages[-1]
        assert isinstance(injected, HumanMessage)
        assert isinstance(injected.content, list)
        assert any(
            isinstance(part, dict)
            and part.get("type") == "image_url"
            and cast(dict[str, Any], part.get("image_url", {}))
            .get("url", "")
            .startswith("data:image/jpeg;base64,")
            for part in injected.content
        )
        assert pending_images == []

        # 2) Duplicate url1 is skipped via seen_urls; only url2 is loaded.
        dedup_loaded = await collect_knowledge_vision_images(
            store,
            identity,
            json.dumps(
                {
                    "sources": [
                        {
                            "document_title": "电气原理图",
                            "asset_urls": [url1, url2],
                        }
                    ]
                }
            ),
            seen_urls=seen_urls,
        )
        assert len(dedup_loaded) == 1
        assert dedup_loaded[0][0] == "电气原理图（附图 img-2）"

        # 3) Text-only model (on_knowledge_sources=None) loads zero images.
        text_only_pending: list[tuple[str, str]] = []
        text_only_mw = AllowedToolsMiddleware(
            [kb_tool],
            pending_images=text_only_pending,
            on_knowledge_sources=None,
        )
        await text_only_mw.awrap_tool_call(tool_req, tool_handler)
        assert text_only_pending == []
        await text_only_mw.awrap_model_call(model_req, model_handler)
        assert len(captured_requests) == 2
        assert captured_requests[1].messages == model_req.messages

    asyncio.run(run())
