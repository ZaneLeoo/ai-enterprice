"""Preset Office template styles, default setting persistence, and Admin routes (V2-08)."""

from __future__ import annotations

from datetime import datetime
from typing import Literal, cast

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict

from eap_api.admin_auth import ADMIN_PATH, require_admin
from eap_api.control_db import Conn, ControlDB, fetch_one

OfficeTemplateStyleId = Literal["business_blue", "minimal_mono", "executive_report"]
OfficeTemplateFormat = Literal["pptx", "docx", "xlsx"]

DEFAULT_OFFICE_STYLE: OfficeTemplateStyleId = "business_blue"
VALID_OFFICE_STYLE_IDS: frozenset[str] = frozenset(
    {"business_blue", "minimal_mono", "executive_report"}
)


class OfficeTemplatePalette(BaseModel):
    model_config = ConfigDict(extra="forbid")

    primary: str
    primary_dark: str
    accent: str
    ink: str
    muted: str
    surface: str
    border: str
    chart_colors: list[str]


class OfficeTemplateTypography(BaseModel):
    model_config = ConfigDict(extra="forbid")

    font_family: str
    cover_title_pt: int
    heading_pt: int
    body_pt: int
    caption_pt: int
    line_spacing: str


class OfficeTemplateFormatSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    format: OfficeTemplateFormat
    format_label: str
    summary: str
    page_spec: str
    layout_components: list[str]
    preview_sections: list[str]
    helper_functions: list[str]


class OfficeTemplateStyleView(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: OfficeTemplateStyleId
    name: str
    tagline: str
    description: str
    suitable_for: list[str]
    palette: OfficeTemplatePalette
    typography: OfficeTemplateTypography
    formats: list[OfficeTemplateFormatSpec]
    is_default: bool = False


class OfficeTemplateCatalogResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    default_style: OfficeTemplateStyleId
    updated_at: str | None = None
    custom_upload_supported: bool = False
    styles: list[OfficeTemplateStyleView]


class OfficeTemplateDefaultUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    default_style: OfficeTemplateStyleId


def _format_specs(style_label: str) -> list[OfficeTemplateFormatSpec]:
    return [
        OfficeTemplateFormatSpec(
            format="pptx",
            format_label="PowerPoint 演示文稿 (.pptx)",
            summary=f"16:9 宽屏「{style_label}」演示母版体系，内置安全留白区、标题栏与页码规范。",
            page_spec="16:9 宽屏 (13.333 × 7.5 in) · 安全边距 0.65 in",
            layout_components=[
                "封面页（主题色装饰条 + 主副标题 + 汇报元信息条）",
                "章节过渡页（全幅浅色底 + 编号徽标 + 章节主副标题）",
                "核心 KPI 指标卡行（顶部色条 + 大号数值 + 同比变化标注）",
                "双栏对比 / 图文并排结构（防重叠安全坐标）",
                "主题配色原生图表与斑马纹表格（统一表头与页脚页码）",
            ],
            preview_sections=["封面页", "核心指标概览", "双栏要点 / 趋势图表", "明细表与行动项"],
            helper_functions=[
                "eap_office_kit.pptx_new",
                "eap_office_kit.pptx_add_cover",
                "eap_office_kit.pptx_add_section_header",
                "eap_office_kit.pptx_add_header_footer",
                "eap_office_kit.pptx_add_kpi_cards",
                "eap_office_kit.pptx_add_two_columns",
                "eap_office_kit.pptx_add_table",
                "eap_office_kit.pptx_apply_chart_theme",
            ],
        ),
        OfficeTemplateFormatSpec(
            format="docx",
            format_label="Word 文档 (.docx)",
            summary=f"A4 标准公文/方案「{style_label}」版式，全量绑定中文字体、摘要框与跨页续表头。",
            page_spec="A4 纵向 (210 × 297 mm) · 页边距上下 2.2 cm / 左右 2.4 cm",
            layout_components=[
                "文档封面/题头区（主题色分隔线 + 标题副标题 + 编制信息表）",
                "三级标题视觉层级（H1 底部色线 + 段前段后留白）",
                "结论摘要 Callout 框（左侧主题色竖条 + 柔和浅底）",
                "横向关键指标条（KPI 摘要行）",
                "企业级斑马纹表格（重复表头 tblHeader + 禁止行跨页断行 cantSplit）",
                "自动页眉与居中页码页脚",
            ],
            preview_sections=[
                "文档题头与编制信息",
                "核心结论摘要框",
                "章节正文与指标条",
                "跨页规范数据表",
            ],
            helper_functions=[
                "eap_office_kit.docx_new",
                "eap_office_kit.docx_add_cover",
                "eap_office_kit.docx_add_heading",
                "eap_office_kit.docx_add_callout",
                "eap_office_kit.docx_add_kpi_strip",
                "eap_office_kit.docx_add_table",
            ],
        ),
        OfficeTemplateFormatSpec(
            format="xlsx",
            format_label="Excel 工作簿 (.xlsx)",
            summary=f"面向经营分析与明细报表的「{style_label}」表格规范，自动冻结表头、适配中文列宽与横向打印。",
            page_spec="横向 A4 自适应单页宽 (fitToWidth=1) · 冻结首行表头",
            layout_components=[
                "顶部主题色标题横幅与汇总说明",
                "品牌深色表头 + 交替斑马纹数据行 + 细灰色网格线",
                "中英文双字节感知自动列宽计算（防 ### 截断）",
                "真实 Excel 公式与数字/百分比/货币格式化",
                "横向页面设置与打印区域自适应",
            ],
            preview_sections=["报表标题与口径说明", "冻结主题色表头", "斑马纹公式明细表"],
            helper_functions=[
                "eap_office_kit.get_theme",
                "eap_office_kit.xlsx_style_sheet",
            ],
        ),
    ]


_PRESET_STYLES: tuple[OfficeTemplateStyleView, ...] = (
    OfficeTemplateStyleView(
        id="business_blue",
        name="商务蓝",
        tagline="清晰专业的现代企业蓝白视觉，默认推荐",
        description="以 #1952E6 商务蓝为核心识别色，搭配纯净白底与浅蓝灰信息卡片，兼顾对外方案呈现力与内部汇报可读性。",
        suitable_for=["对外方案", "季度/年度汇报", "项目立项", "经营分析"],
        palette=OfficeTemplatePalette(
            primary="#1952E6",
            primary_dark="#123BB0",
            accent="#0EA5E9",
            ink="#0F172A",
            muted="#475569",
            surface="#F4F7FE",
            border="#D7E2FA",
            chart_colors=["#1952E6", "#0EA5E9", "#10B981", "#F59E0B", "#6366F1"],
        ),
        typography=OfficeTemplateTypography(
            font_family="Noto Sans CJK SC",
            cover_title_pt=34,
            heading_pt=20,
            body_pt=12,
            caption_pt=10,
            line_spacing="1.35x",
        ),
        formats=_format_specs("商务蓝"),
        is_default=True,
    ),
    OfficeTemplateStyleView(
        id="minimal_mono",
        name="现代极简黑白灰",
        tagline="克制利落的高对比黑白灰编辑风格",
        description="借鉴顶级咨询与科技团队文档美学，以炭黑标题、精炼灰阶层次和极少量强调色突出数据与核心结论，避免多余装饰。",
        suitable_for=["产品评审", "技术架构方案", "研发周报", "复盘纪要"],
        palette=OfficeTemplatePalette(
            primary="#18181B",
            primary_dark="#09090B",
            accent="#2563EB",
            ink="#09090B",
            muted="#52525B",
            surface="#F4F4F5",
            border="#E4E4E7",
            chart_colors=["#18181B", "#52525B", "#2563EB", "#71717A", "#A1A1AA"],
        ),
        typography=OfficeTemplateTypography(
            font_family="Noto Sans CJK SC",
            cover_title_pt=34,
            heading_pt=20,
            body_pt=12,
            caption_pt=10,
            line_spacing="1.4x",
        ),
        formats=_format_specs("现代极简黑白灰"),
        is_default=False,
    ),
    OfficeTemplateStyleView(
        id="executive_report",
        name="稳重汇报风",
        tagline="深海军蓝与暖琥珀点缀的管理层汇报风格",
        description="采用沉稳的深海军蓝主调配克制暖琥珀点缀与暖灰卡片底色，强调结论层次、风险提示与财务经营数字的正式感。",
        suitable_for=["高管/董事会汇报", "制度规范", "审计/合规报告", "年度经营总结"],
        palette=OfficeTemplatePalette(
            primary="#1E3A5F",
            primary_dark="#132640",
            accent="#B45309",
            ink="#1C1917",
            muted="#57534E",
            surface="#F5F5F4",
            border="#D6D3D1",
            chart_colors=["#1E3A5F", "#B45309", "#0F766E", "#475569", "#9A3412"],
        ),
        typography=OfficeTemplateTypography(
            font_family="Noto Sans CJK SC",
            cover_title_pt=32,
            heading_pt=19,
            body_pt=12,
            caption_pt=10,
            line_spacing="1.4x",
        ),
        formats=_format_specs("稳重汇报风"),
        is_default=False,
    ),
)

_PRESET_STYLE_MAP: dict[OfficeTemplateStyleId, OfficeTemplateStyleView] = {
    style.id: style for style in _PRESET_STYLES
}


def get_preset_style(style_id: str | None) -> OfficeTemplateStyleView:
    if style_id in VALID_OFFICE_STYLE_IDS:
        return _PRESET_STYLE_MAP[cast(OfficeTemplateStyleId, style_id)]
    return _PRESET_STYLE_MAP[DEFAULT_OFFICE_STYLE]


async def get_default_office_style(conn: Conn) -> tuple[OfficeTemplateStyleId, datetime | None]:
    row = await fetch_one(
        conn,
        "SELECT default_style, updated_at FROM control_office_settings WHERE id = 'default'",
    )
    if row is None:
        return DEFAULT_OFFICE_STYLE, None
    raw = str(row.get("default_style") or "")
    style_id: OfficeTemplateStyleId = (
        cast(OfficeTemplateStyleId, raw) if raw in VALID_OFFICE_STYLE_IDS else DEFAULT_OFFICE_STYLE
    )
    updated_at = row.get("updated_at")
    return style_id, updated_at if isinstance(updated_at, datetime) else None


async def set_default_office_style(
    conn: Conn, style_id: OfficeTemplateStyleId
) -> tuple[OfficeTemplateStyleId, datetime]:
    row = await fetch_one(
        conn,
        "INSERT INTO control_office_settings (id, default_style, updated_at) "
        "VALUES ('default', %s, now()) "
        "ON CONFLICT (id) DO UPDATE SET default_style = EXCLUDED.default_style, updated_at = now() "
        "RETURNING default_style, updated_at",
        (style_id,),
    )
    assert row is not None
    updated_at = row["updated_at"]
    assert isinstance(updated_at, datetime)
    return cast(OfficeTemplateStyleId, row["default_style"]), updated_at


def build_office_template_catalog(
    default_style: OfficeTemplateStyleId, updated_at: datetime | None
) -> OfficeTemplateCatalogResponse:
    return OfficeTemplateCatalogResponse(
        default_style=default_style,
        updated_at=updated_at.isoformat() if updated_at is not None else None,
        custom_upload_supported=False,
        styles=[
            style.model_copy(update={"is_default": style.id == default_style})
            for style in _PRESET_STYLES
        ],
    )


def build_office_template_prompt_guidance(
    default_style: OfficeTemplateStyleId, fmt: OfficeTemplateFormat
) -> str:
    style = get_preset_style(default_style)
    p = style.palette
    header = (
        f'当前工作空间默认办公模板风格：「{style.name}」（style_id="{style.id}"）。'
        f"主色 {p.primary}、深主色 {p.primary_dark}、强调色 {p.accent}、正文墨色 {p.ink}、"
        f"辅助灰 {p.muted}、卡片底色 {p.surface}、边框 {p.border}、"
        f"图表序列色 {','.join(p.chart_colors)}；字体统一使用 {style.typography.font_family}。\n"
        "若用户在 instructions 中明确指定了另一种内置风格（商务蓝=business_blue、"
        "现代极简黑白灰=minimal_mono、稳重汇报风=executive_report）或自定义配色，以用户要求为准；"
        f'否则默认采用 style="{style.id}"。\n'
    )
    if fmt == "pptx":
        return (
            header
            + "沙箱已预装 Python 版式助手模块 `eap_office_kit`（可直接 `import eap_office_kit as kit`），"
            "强烈优先使用它来保证封面、KPI 指标卡、双栏、斑马纹表格与图表统一对齐且零重叠：\n"
            f'- `prs, theme = kit.pptx_new(style="{style.id}")`\n'
            f"- `kit.pptx_add_cover(prs, title, subtitle='', meta='', style=\"{style.id}\")`\n"
            f"- `kit.pptx_add_section_header(prs, number, title, subtitle='', style=\"{style.id}\")`\n"
            f"- `slide = kit.pptx_add_content_slide(prs, title, subtitle='', page_num=2, footer_text='', style=\"{style.id}\")`\n"
            f"- `kit.pptx_add_kpi_cards(slide, [{{'label': ..., 'value': ..., 'delta': ...}}], top=1.45, height=1.35, style=\"{style.id}\")`\n"
            f'- `kit.pptx_add_two_columns(slide, left_title, left_bullets, right_title, right_bullets, top=1.45, height=5.1, style="{style.id}")`\n'
            f'- `kit.pptx_add_table(slide, headers, rows, left=0.65, top=1.55, width=12.0, height=4.8, style="{style.id}")`\n'
            f'- `kit.pptx_apply_chart_theme(chart, style="{style.id}")`（原生 python-pptx 图表套用统一配色与字体）\n'
            "若使用 Node/PptxGenJS，请严格沿用上述完全一致的十六进制色板与 Noto Sans CJK SC 字体。"
        )
    if fmt == "docx":
        return (
            header
            + "沙箱已预装 Python 版式助手模块 `eap_office_kit`（可直接 `import eap_office_kit as kit`），"
            "强烈优先使用它快速生成专业中文字体、封面、摘要框、KPI 条与跨页续表头表格：\n"
            f"- `doc, theme = kit.docx_new(style=\"{style.id}\", header_text='', footer_text='')`\n"
            f"- `kit.docx_add_cover(doc, title, subtitle='', meta_rows=[('编制部门', ...)], style=\"{style.id}\")`\n"
            f'- `kit.docx_add_heading(doc, text, level=1, style="{style.id}")`\n'
            f'- `kit.docx_add_callout(doc, title, body, style="{style.id}")`\n'
            f"- `kit.docx_add_kpi_strip(doc, [{{'label': ..., 'value': ..., 'note': ...}}], style=\"{style.id}\")`\n"
            f'- `kit.docx_add_table(doc, headers, rows, style="{style.id}")`\n'
            "保存至 `/work/output/result.docx`。"
        )
    return (
        header
        + "沙箱已预装 Python 版式助手模块 `eap_office_kit`（可直接 `import eap_office_kit as kit`），"
        "写入工作表标题/表头/真实公式数据后调用：\n"
        f'- `kit.xlsx_style_sheet(ws, header_row=1, style="{style.id}", title=None, freeze_panes=True, landscape=True)`\n'
        "即可一键套用主题表头、斑马纹、细网格、中文字体、自动中文列宽与横向自适应打印，保存至 `/work/output/result.xlsx`。"
    )


admin_router = APIRouter(
    prefix=ADMIN_PATH,
    dependencies=[Depends(require_admin)],
    tags=["admin-office-templates"],
)


@admin_router.get("/office-templates", response_model=OfficeTemplateCatalogResponse)
async def get_admin_office_templates(store: ControlDB) -> OfficeTemplateCatalogResponse:
    async with store.pool.connection() as conn:
        default_style, updated_at = await get_default_office_style(conn)
    return build_office_template_catalog(default_style, updated_at)


@admin_router.put("/office-templates/default", response_model=OfficeTemplateCatalogResponse)
async def update_admin_office_template_default(
    payload: OfficeTemplateDefaultUpdate,
    store: ControlDB,
) -> OfficeTemplateCatalogResponse:
    async with store.pool.connection() as conn, conn.transaction():
        default_style, updated_at = await set_default_office_style(conn, payload.default_style)
    return build_office_template_catalog(default_style, updated_at)
