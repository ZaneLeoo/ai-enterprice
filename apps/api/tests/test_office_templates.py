"""Offline unit and route tests for V2-08 preset office templates and layout kit."""

from __future__ import annotations

import importlib.util
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import docx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import SecretStr

from eap_api.admin_auth import require_admin
from eap_api.config import Settings, get_settings
from eap_api.main import create_app
from eap_api.office_templates import (
    DEFAULT_OFFICE_STYLE,
    OfficeTemplateFormat,
    OfficeTemplateStyleId,
    build_office_template_catalog,
    build_office_template_prompt_guidance,
)
from eap_api.store_dependencies import get_store

TEST_RESOURCE_KEY = Fernet.generate_key().decode("ascii")


def _make_settings() -> Settings:
    return Settings(
        environment="test",
        resource_key=SecretStr(TEST_RESOURCE_KEY),
    )


def _load_office_kit() -> Any:
    kit_path = Path(__file__).resolve().parents[3] / "infra" / "artifacts" / "eap_office_kit.py"
    spec = importlib.util.spec_from_file_location("eap_office_kit", kit_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _FakeCursor:
    def __init__(self, rows: list[dict[str, Any]], rowcount: int = 0) -> None:
        self._rows = rows
        self.rowcount = rowcount

    async def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)


@dataclass
class _FakeOfficeTemplateDB:
    default_style: str | None = None
    updated_at: datetime | None = None

    async def execute(self, sql: str, params: tuple[Any, ...] = ()) -> _FakeCursor:
        norm = " ".join(sql.split())
        if norm.startswith(
            "SELECT default_style, updated_at FROM control_office_settings WHERE id = 'default'"
        ):
            if self.default_style is None:
                return _FakeCursor([])
            return _FakeCursor(
                [{"default_style": self.default_style, "updated_at": self.updated_at}]
            )

        if norm.startswith("INSERT INTO control_office_settings (id, default_style, updated_at)"):
            style_id = str(params[0])
            now = datetime(2026, 11, 23, 3, 30, tzinfo=UTC)
            self.default_style = style_id
            self.updated_at = now
            return _FakeCursor(
                [{"default_style": self.default_style, "updated_at": self.updated_at}],
                rowcount=1,
            )

        raise AssertionError(f"Unexpected SQL: {norm}")

    @asynccontextmanager
    async def transaction(self) -> AsyncGenerator[_FakeOfficeTemplateDB, None]:
        yield self


class _FakePool:
    def __init__(self, db: _FakeOfficeTemplateDB) -> None:
        self.db = db

    @asynccontextmanager
    async def connection(self) -> AsyncGenerator[_FakeOfficeTemplateDB, None]:
        yield self.db


class _FakeStore:
    def __init__(self, db: _FakeOfficeTemplateDB) -> None:
        self.pool = _FakePool(db)


def test_build_office_template_catalog_structure_and_presets() -> None:
    catalog = build_office_template_catalog(DEFAULT_OFFICE_STYLE, None)

    assert catalog.default_style == "business_blue"
    assert catalog.updated_at is None
    assert catalog.custom_upload_supported is False
    assert len(catalog.styles) == 3

    by_id = {style.id: style for style in catalog.styles}
    assert list(by_id.keys()) == ["business_blue", "minimal_mono", "executive_report"]

    blue = by_id["business_blue"]
    assert blue.name == "商务蓝"
    assert "企好" not in blue.name
    assert blue.palette.primary == "#1952E6"
    assert blue.is_default is True

    mono = by_id["minimal_mono"]
    assert mono.name == "现代极简黑白灰"
    assert mono.is_default is False

    exec_report = by_id["executive_report"]
    assert exec_report.name == "稳重汇报风"
    assert exec_report.is_default is False

    for style in catalog.styles:
        assert style.typography.font_family == "Noto Sans CJK SC"
        assert [fmt.format for fmt in style.formats] == ["pptx", "docx", "xlsx"]
        for fmt in style.formats:
            assert fmt.helper_functions


@pytest.mark.parametrize(
    ("style_id", "expected_name", "expected_primary"),
    [
        ("business_blue", "商务蓝", "#1952E6"),
        ("minimal_mono", "现代极简黑白灰", "#18181B"),
        ("executive_report", "稳重汇报风", "#1E3A5F"),
    ],
)
def test_build_office_template_prompt_guidance_injects_style_palette_and_helpers(
    style_id: OfficeTemplateStyleId,
    expected_name: str,
    expected_primary: str,
) -> None:
    expected_helpers: dict[OfficeTemplateFormat, tuple[str, ...]] = {
        "pptx": (
            "pptx_new",
            "pptx_add_cover",
            "pptx_add_section_header",
            "pptx_add_content_slide",
            "pptx_add_kpi_cards",
            "pptx_add_two_columns",
            "pptx_add_table",
            "pptx_apply_chart_theme",
        ),
        "docx": (
            "docx_new",
            "docx_add_cover",
            "docx_add_heading",
            "docx_add_callout",
            "docx_add_kpi_strip",
            "docx_add_table",
        ),
        "xlsx": ("xlsx_style_sheet",),
    }

    catalog = build_office_template_catalog(style_id, None)
    style = next(item for item in catalog.styles if item.id == style_id)

    for fmt, helpers in expected_helpers.items():
        guidance = build_office_template_prompt_guidance(style_id, fmt)
        assert expected_name in guidance
        assert style_id in guidance
        assert expected_primary in guidance
        assert style.palette.accent in guidance
        assert style.palette.ink in guidance
        assert style.palette.surface in guidance
        assert style.palette.border in guidance
        assert "eap_office_kit" in guidance
        assert "Noto Sans CJK SC" in guidance
        for helper in helpers:
            assert helper in guidance


def test_admin_office_templates_routes_auth_roundtrip_and_validation() -> None:
    settings = _make_settings()
    db = _FakeOfficeTemplateDB()

    unauth_app = create_app(settings)
    unauth_app.dependency_overrides[get_store] = lambda: _FakeStore(db)
    unauth_app.dependency_overrides[get_settings] = lambda: settings

    with TestClient(unauth_app) as unauth_client:
        assert unauth_client.get("/api/v1/admin/office-templates").status_code == 401
        assert (
            unauth_client.put(
                "/api/v1/admin/office-templates/default",
                json={"default_style": "executive_report"},
            ).status_code
            == 401
        )

    app = create_app(settings)
    app.dependency_overrides[get_store] = lambda: _FakeStore(db)
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[require_admin] = lambda: "admin"

    with TestClient(app) as client:
        res_get = client.get("/api/v1/admin/office-templates")
        assert res_get.status_code == 200
        assert res_get.headers.get("cache-control") == "no-store"
        body = res_get.json()
        assert body["default_style"] == "business_blue"
        assert body["custom_upload_supported"] is False
        assert [s["id"] for s in body["styles"]] == [
            "business_blue",
            "minimal_mono",
            "executive_report",
        ]
        assert [s["is_default"] for s in body["styles"]] == [True, False, False]

        res_put = client.put(
            "/api/v1/admin/office-templates/default",
            json={"default_style": "executive_report"},
        )
        assert res_put.status_code == 200
        assert res_put.headers.get("cache-control") == "no-store"
        updated = res_put.json()
        assert updated["default_style"] == "executive_report"
        assert updated["updated_at"] is not None
        assert [s["is_default"] for s in updated["styles"]] == [False, False, True]

        # Confirm persistence on subsequent GET
        res_get_after = client.get("/api/v1/admin/office-templates")
        assert res_get_after.status_code == 200
        persisted = res_get_after.json()
        assert persisted["default_style"] == "executive_report"
        assert [s["is_default"] for s in persisted["styles"]] == [False, False, True]

        # Invalid style id returns 422
        res_invalid = client.put(
            "/api/v1/admin/office-templates/default",
            json={"default_style": "non_existent_style"},
        )
        assert res_invalid.status_code == 422


def test_office_kit_themes_and_docx_generation(tmp_path: Path) -> None:
    kit = _load_office_kit()
    catalog = build_office_template_catalog("business_blue", None)

    assert set(kit.THEMES.keys()) == {"business_blue", "minimal_mono", "executive_report"}
    assert kit.get_theme("unknown_style") == kit.THEMES["business_blue"]

    for style in catalog.styles:
        theme = kit.get_theme(style.id)
        assert theme["id"] == style.id
        assert theme["name"] == style.name
        assert theme["font"] == style.typography.font_family
        assert f"#{theme['primary']}" == style.palette.primary
        assert f"#{theme['primary_dark']}" == style.palette.primary_dark
        assert f"#{theme['accent']}" == style.palette.accent
        assert f"#{theme['ink']}" == style.palette.ink
        assert f"#{theme['muted']}" == style.palette.muted
        assert f"#{theme['surface']}" == style.palette.surface
        assert f"#{theme['border']}" == style.palette.border
        assert [f"#{c}" for c in theme["chart_colors"]] == style.palette.chart_colors

    doc, theme = kit.docx_new(
        style="executive_report",
        header_text="企业经营汇报",
        footer_text="内部审阅",
    )
    assert theme["id"] == "executive_report"

    kit.docx_add_cover(
        doc,
        "2026 年度经营复盘报告",
        subtitle="重点业务板块业绩与下阶段规划",
        meta_rows=[("编制部门", "战略运营部"), ("报告周期", "2026 Q1-Q4")],
        style="executive_report",
    )
    kit.docx_add_heading(doc, "一、核心经营结论", level=1, style="executive_report")
    kit.docx_add_callout(
        doc,
        "管理层摘要",
        "核心产品线收入同比增长 18%，现金流保持健康水平。",
        style="executive_report",
    )
    kit.docx_add_kpi_strip(
        doc,
        [
            {"label": "营业收入", "value": "12.8 亿元", "note": "同比 +18.2%"},
            {"label": "净利润率", "value": "16.4%", "note": "+1.2 pct"},
            {"label": "客户留存", "value": "94.5%", "note": "行业领先"},
        ],
        style="executive_report",
    )
    kit.docx_add_table(
        doc,
        ["业务板块", "营收（亿元）", "同比增速"],
        [["企业服务", "7.4", "+21%"], ["数据分析", "5.4", "+14%"]],
        style="executive_report",
    )

    out_path = tmp_path / "executive_summary.docx"
    doc.save(str(out_path))
    assert out_path.exists()
    assert out_path.stat().st_size > 0

    parsed = docx.Document(str(out_path))
    all_paragraph_text = "\n".join(p.text for p in parsed.paragraphs)
    assert "2026 年度经营复盘报告" in all_paragraph_text
    assert "一、核心经营结论" in all_paragraph_text
    # Cover metadata table + callout table + KPI strip table + data table = 4 tables
    assert len(parsed.tables) == 4
    data_table = parsed.tables[3]
    assert [cell.text for cell in data_table.rows[0].cells] == [
        "业务板块",
        "营收（亿元）",
        "同比增速",
    ]
    assert [cell.text for cell in data_table.rows[1].cells] == ["企业服务", "7.4", "+21%"]
