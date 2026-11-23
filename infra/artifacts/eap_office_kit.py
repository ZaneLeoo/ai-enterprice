"""Built-in Chinese Office layout kit preinstalled inside the EAP sandbox (V2-08).

Provides 3 curated enterprise styles ("business_blue", "minimal_mono", "executive_report")
and clean, zero-overlap layout helpers for python-pptx, python-docx, and openpyxl.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from contextlib import suppress
from typing import Any

DEFAULT_STYLE = "business_blue"
CJK_FONT = "Noto Sans CJK SC"

THEMES: dict[str, dict[str, Any]] = {
    "business_blue": {
        "id": "business_blue",
        "name": "商务蓝",
        "primary": "1952E6",
        "primary_dark": "123BB0",
        "accent": "0EA5E9",
        "ink": "0F172A",
        "muted": "475569",
        "surface": "F4F7FE",
        "surface_alt": "EBF1FD",
        "border": "D7E2FA",
        "white": "FFFFFF",
        "chart_colors": ["1952E6", "0EA5E9", "10B981", "F59E0B", "6366F1"],
        "font": CJK_FONT,
    },
    "minimal_mono": {
        "id": "minimal_mono",
        "name": "现代极简黑白灰",
        "primary": "18181B",
        "primary_dark": "09090B",
        "accent": "2563EB",
        "ink": "09090B",
        "muted": "52525B",
        "surface": "F4F4F5",
        "surface_alt": "ECECEF",
        "border": "E4E4E7",
        "white": "FFFFFF",
        "chart_colors": ["18181B", "52525B", "2563EB", "71717A", "A1A1AA"],
        "font": CJK_FONT,
    },
    "executive_report": {
        "id": "executive_report",
        "name": "稳重汇报风",
        "primary": "1E3A5F",
        "primary_dark": "132640",
        "accent": "B45309",
        "ink": "1C1917",
        "muted": "57534E",
        "surface": "F5F5F4",
        "surface_alt": "EAE9E6",
        "border": "D6D3D1",
        "white": "FFFFFF",
        "chart_colors": ["1E3A5F", "B45309", "0F766E", "475569", "9A3412"],
        "font": CJK_FONT,
    },
}


def get_theme(style: str = DEFAULT_STYLE) -> dict[str, Any]:
    """Return a copy of the preset theme dict, falling back to business_blue."""
    return dict(THEMES.get(style, THEMES[DEFAULT_STYLE]))


# ---------------------------------------------------------------------------
# PowerPoint (python-pptx) helpers
# ---------------------------------------------------------------------------


def _rgb(hex_code: str) -> Any:
    from pptx.dml.color import RGBColor

    cleaned = hex_code.lstrip("#")
    return RGBColor.from_string(cleaned)


def _set_pptx_run_font(
    run: Any,
    *,
    size_pt: float,
    color_hex: str,
    bold: bool = False,
    font_name: str = CJK_FONT,
) -> None:
    from pptx.oxml.xmlchemy import OxmlElement
    from pptx.util import Pt

    run.font.name = font_name
    run.font.size = Pt(size_pt)
    run.font.bold = bold
    run.font.color.rgb = _rgb(color_hex)
    rpr = run._r.get_or_add_rPr()
    for tag in ("a:ea", "a:cs"):
        existing = rpr.find(
            f"{{{rpr.nsmap['a']}}}{tag.split(':')[1]}"
            if "a" in rpr.nsmap
            else f"{{http://schemas.openxmlformats.org/drawingml/2006/main}}{tag.split(':')[1]}"
        )
        if existing is not None:
            rpr.remove(existing)
        el = OxmlElement(tag)
        el.set("typeface", font_name)
        rpr.append(el)


def _set_slide_bg(slide: Any, hex_code: str) -> None:
    fill = slide.background.fill
    fill.solid()
    fill.fore_color.rgb = _rgb(hex_code)


def pptx_new(style: str = DEFAULT_STYLE) -> tuple[Any, dict[str, Any]]:
    """Create a 16:9 widescreen Presentation with the selected preset theme."""
    from pptx import Presentation
    from pptx.util import Inches

    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    return prs, get_theme(style)


def pptx_add_cover(
    prs: Any,
    title: str,
    subtitle: str = "",
    meta: str = "",
    style: str = DEFAULT_STYLE,
) -> Any:
    """Add an executive cover slide with brand accent bar, title, subtitle, and meta footer."""
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.util import Inches

    theme = get_theme(style)
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    _set_slide_bg(slide, theme["white"])

    # Left vertical brand accent band + subtle top-right panel
    bar = slide.shapes.add_shape(
        MSO_SHAPE.RECTANGLE, Inches(0), Inches(0), Inches(0.28), Inches(7.5)
    )
    bar.fill.solid()
    bar.fill.fore_color.rgb = _rgb(theme["primary"])
    bar.line.fill.background()

    panel = slide.shapes.add_shape(
        MSO_SHAPE.RECTANGLE, Inches(9.2), Inches(0), Inches(4.133), Inches(7.5)
    )
    panel.fill.solid()
    panel.fill.fore_color.rgb = _rgb(theme["surface"])
    panel.line.fill.background()

    accent_line = slide.shapes.add_shape(
        MSO_SHAPE.RECTANGLE, Inches(0.95), Inches(2.05), Inches(1.1), Inches(0.08)
    )
    accent_line.fill.solid()
    accent_line.fill.fore_color.rgb = _rgb(theme["accent"])
    accent_line.line.fill.background()

    title_box = slide.shapes.add_textbox(Inches(0.95), Inches(2.3), Inches(7.8), Inches(2.0))
    tf = title_box.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    run = p.add_run()
    run.text = str(title)
    _set_pptx_run_font(run, size_pt=36, color_hex=theme["ink"], bold=True)

    if subtitle:
        sub_box = slide.shapes.add_textbox(Inches(0.95), Inches(4.35), Inches(7.8), Inches(1.0))
        stf = sub_box.text_frame
        stf.word_wrap = True
        sp = stf.paragraphs[0]
        srun = sp.add_run()
        srun.text = str(subtitle)
        _set_pptx_run_font(srun, size_pt=16, color_hex=theme["muted"])

    if meta:
        rule = slide.shapes.add_shape(
            MSO_SHAPE.RECTANGLE, Inches(0.95), Inches(6.25), Inches(7.6), Inches(0.015)
        )
        rule.fill.solid()
        rule.fill.fore_color.rgb = _rgb(theme["border"])
        rule.line.fill.background()

        meta_box = slide.shapes.add_textbox(Inches(0.95), Inches(6.42), Inches(7.8), Inches(0.5))
        mtf = meta_box.text_frame
        mtf.word_wrap = True
        mp = mtf.paragraphs[0]
        mrun = mp.add_run()
        mrun.text = str(meta)
        _set_pptx_run_font(mrun, size_pt=12, color_hex=theme["muted"])

    return slide


def pptx_add_section_header(
    prs: Any,
    number: str | int,
    title: str,
    subtitle: str = "",
    style: str = DEFAULT_STYLE,
) -> Any:
    """Add a full-bleed tinted section divider slide."""
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.util import Inches

    theme = get_theme(style)
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    _set_slide_bg(slide, theme["primary"])

    badge = slide.shapes.add_shape(
        MSO_SHAPE.ROUNDED_RECTANGLE, Inches(0.95), Inches(2.05), Inches(1.2), Inches(0.55)
    )
    badge.fill.solid()
    badge.fill.fore_color.rgb = _rgb(theme["accent"])
    badge.line.fill.background()
    btf = badge.text_frame
    bp = btf.paragraphs[0]
    brun = bp.add_run()
    brun.text = f"{number:02d}" if isinstance(number, int) else str(number)
    _set_pptx_run_font(brun, size_pt=18, color_hex=theme["white"], bold=True)

    tbox = slide.shapes.add_textbox(Inches(0.95), Inches(2.85), Inches(11.2), Inches(1.4))
    ttf = tbox.text_frame
    ttf.word_wrap = True
    tp = ttf.paragraphs[0]
    trun = tp.add_run()
    trun.text = str(title)
    _set_pptx_run_font(trun, size_pt=32, color_hex=theme["white"], bold=True)

    if subtitle:
        sbox = slide.shapes.add_textbox(Inches(0.95), Inches(4.35), Inches(10.5), Inches(0.9))
        stf = sbox.text_frame
        stf.word_wrap = True
        sp = stf.paragraphs[0]
        srun = sp.add_run()
        srun.text = str(subtitle)
        _set_pptx_run_font(srun, size_pt=15, color_hex=theme["surface_alt"])

    return slide


def pptx_add_header_footer(
    slide: Any,
    title: str,
    subtitle: str = "",
    page_num: int | None = None,
    footer_text: str = "",
    style: str = DEFAULT_STYLE,
) -> None:
    """Apply consistent header bar, accent rule, and subtle footer to a content slide."""
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.enum.text import PP_ALIGN
    from pptx.util import Inches

    theme = get_theme(style)
    _set_slide_bg(slide, theme["white"])

    top_bar = slide.shapes.add_shape(
        MSO_SHAPE.RECTANGLE, Inches(0), Inches(0), Inches(13.333), Inches(0.08)
    )
    top_bar.fill.solid()
    top_bar.fill.fore_color.rgb = _rgb(theme["primary"])
    top_bar.line.fill.background()

    title_box = slide.shapes.add_textbox(Inches(0.65), Inches(0.32), Inches(11.8), Inches(0.55))
    tf = title_box.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    run = p.add_run()
    run.text = str(title)
    _set_pptx_run_font(run, size_pt=22, color_hex=theme["ink"], bold=True)

    rule_top = 0.92
    if subtitle:
        sub_box = slide.shapes.add_textbox(Inches(0.65), Inches(0.84), Inches(11.8), Inches(0.32))
        stf = sub_box.text_frame
        stf.word_wrap = True
        sp = stf.paragraphs[0]
        srun = sp.add_run()
        srun.text = str(subtitle)
        _set_pptx_run_font(srun, size_pt=11, color_hex=theme["muted"])
        rule_top = 1.2

    divider = slide.shapes.add_shape(
        MSO_SHAPE.RECTANGLE, Inches(0.65), Inches(rule_top), Inches(12.03), Inches(0.015)
    )
    divider.fill.solid()
    divider.fill.fore_color.rgb = _rgb(theme["border"])
    divider.line.fill.background()

    if footer_text or page_num is not None:
        f_rule = slide.shapes.add_shape(
            MSO_SHAPE.RECTANGLE, Inches(0.65), Inches(6.98), Inches(12.03), Inches(0.012)
        )
        f_rule.fill.solid()
        f_rule.fill.fore_color.rgb = _rgb(theme["border"])
        f_rule.line.fill.background()

        if footer_text:
            fbox = slide.shapes.add_textbox(Inches(0.65), Inches(7.04), Inches(9.5), Inches(0.32))
            fp = fbox.text_frame.paragraphs[0]
            frun = fp.add_run()
            frun.text = str(footer_text)
            _set_pptx_run_font(frun, size_pt=9, color_hex=theme["muted"])
        if page_num is not None:
            pbox = slide.shapes.add_textbox(Inches(11.4), Inches(7.04), Inches(1.28), Inches(0.32))
            pp = pbox.text_frame.paragraphs[0]
            pp.alignment = PP_ALIGN.RIGHT
            prun = pp.add_run()
            prun.text = str(page_num)
            _set_pptx_run_font(prun, size_pt=9.5, color_hex=theme["muted"], bold=True)


def pptx_add_content_slide(
    prs: Any,
    title: str,
    subtitle: str = "",
    page_num: int | None = None,
    footer_text: str = "",
    style: str = DEFAULT_STYLE,
) -> Any:
    """Create a blank content slide pre-configured with standard header and footer."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    pptx_add_header_footer(
        slide,
        title=title,
        subtitle=subtitle,
        page_num=page_num,
        footer_text=footer_text,
        style=style,
    )
    return slide


def pptx_add_kpi_cards(
    slide: Any,
    items: Sequence[dict[str, Any]],
    *,
    left: float = 0.65,
    top: float = 1.45,
    width: float = 12.03,
    height: float = 1.38,
    gap: float = 0.22,
    style: str = DEFAULT_STYLE,
) -> list[Any]:
    """Render evenly distributed KPI metric cards with top brand accent strips."""
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.util import Inches

    if not items:
        return []
    theme = get_theme(style)
    count = len(items)
    card_w = (width - gap * (count - 1)) / count
    created: list[Any] = []
    for idx, item in enumerate(items):
        x = left + idx * (card_w + gap)
        card = slide.shapes.add_shape(
            MSO_SHAPE.ROUNDED_RECTANGLE, Inches(x), Inches(top), Inches(card_w), Inches(height)
        )
        card.fill.solid()
        card.fill.fore_color.rgb = _rgb(theme["surface"])
        card.line.color.rgb = _rgb(theme["border"])
        created.append(card)

        stripe = slide.shapes.add_shape(
            MSO_SHAPE.RECTANGLE,
            Inches(x + 0.14),
            Inches(top + 0.08),
            Inches(min(0.6, card_w - 0.28)),
            Inches(0.055),
        )
        stripe.fill.solid()
        stripe.fill.fore_color.rgb = _rgb(theme["chart_colors"][idx % len(theme["chart_colors"])])
        stripe.line.fill.background()

        box = slide.shapes.add_textbox(
            Inches(x + 0.16), Inches(top + 0.2), Inches(card_w - 0.32), Inches(height - 0.28)
        )
        tf = box.text_frame
        tf.word_wrap = True
        p_label = tf.paragraphs[0]
        r_label = p_label.add_run()
        r_label.text = str(item.get("label", ""))
        _set_pptx_run_font(r_label, size_pt=10.5, color_hex=theme["muted"])

        p_val = tf.add_paragraph()
        r_val = p_val.add_run()
        r_val.text = str(item.get("value", ""))
        _set_pptx_run_font(r_val, size_pt=22, color_hex=theme["ink"], bold=True)

        delta = item.get("delta") or item.get("note") or ""
        if delta:
            p_delta = tf.add_paragraph()
            r_delta = p_delta.add_run()
            r_delta.text = str(delta)
            _set_pptx_run_font(r_delta, size_pt=9.5, color_hex=theme["primary"])
    return created


def pptx_add_two_columns(
    slide: Any,
    left_title: str,
    left_bullets: Sequence[str],
    right_title: str,
    right_bullets: Sequence[str],
    *,
    top: float = 1.45,
    height: float = 5.15,
    style: str = DEFAULT_STYLE,
) -> None:
    """Render two structured side-by-side cards with bullet items."""
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.util import Inches, Pt

    theme = get_theme(style)
    col_w = 5.86
    positions = [(0.65, left_title, left_bullets), (6.82, right_title, right_bullets)]
    for x, heading, bullets in positions:
        card = slide.shapes.add_shape(
            MSO_SHAPE.ROUNDED_RECTANGLE, Inches(x), Inches(top), Inches(col_w), Inches(height)
        )
        card.fill.solid()
        card.fill.fore_color.rgb = _rgb(theme["surface"])
        card.line.color.rgb = _rgb(theme["border"])

        box = slide.shapes.add_textbox(
            Inches(x + 0.24), Inches(top + 0.2), Inches(col_w - 0.48), Inches(height - 0.36)
        )
        tf = box.text_frame
        tf.word_wrap = True
        hp = tf.paragraphs[0]
        hp.space_after = Pt(10)
        hrun = hp.add_run()
        hrun.text = str(heading)
        _set_pptx_run_font(hrun, size_pt=15, color_hex=theme["primary"], bold=True)

        for bullet in bullets:
            bp = tf.add_paragraph()
            bp.space_after = Pt(7)
            brun = bp.add_run()
            brun.text = f"•  {bullet}"
            _set_pptx_run_font(brun, size_pt=12, color_hex=theme["ink"])


def pptx_add_table(
    slide: Any,
    headers: Sequence[Any],
    rows: Sequence[Sequence[Any]],
    *,
    left: float = 0.65,
    top: float = 1.5,
    width: float = 12.03,
    height: float = 4.9,
    style: str = DEFAULT_STYLE,
) -> Any:
    """Render a branded table with themed header fill and subtle alternating rows."""
    from pptx.enum.text import MSO_ANCHOR
    from pptx.util import Inches

    theme = get_theme(style)
    col_count = max(1, len(headers))
    row_count = 1 + len(rows)
    shape = slide.shapes.add_table(
        row_count, col_count, Inches(left), Inches(top), Inches(width), Inches(height)
    )
    table = shape.table

    for col_idx, header in enumerate(headers):
        cell = table.cell(0, col_idx)
        cell.fill.solid()
        cell.fill.fore_color.rgb = _rgb(theme["primary"])
        cell.vertical_anchor = MSO_ANCHOR.MIDDLE
        p = cell.text_frame.paragraphs[0]
        run = p.add_run()
        run.text = str(header)
        _set_pptx_run_font(run, size_pt=11, color_hex=theme["white"], bold=True)

    for row_idx, row in enumerate(rows):
        bg = theme["surface"] if row_idx % 2 == 1 else theme["white"]
        for col_idx in range(col_count):
            cell = table.cell(row_idx + 1, col_idx)
            cell.fill.solid()
            cell.fill.fore_color.rgb = _rgb(bg)
            cell.vertical_anchor = MSO_ANCHOR.MIDDLE
            p = cell.text_frame.paragraphs[0]
            run = p.add_run()
            run.text = str(row[col_idx]) if col_idx < len(row) else ""
            _set_pptx_run_font(run, size_pt=10.5, color_hex=theme["ink"])
    return shape


def pptx_apply_chart_theme(chart: Any, style: str = DEFAULT_STYLE) -> None:
    """Apply consistent palette colors and CJK font to a native python-pptx chart."""
    from pptx.util import Pt

    theme = get_theme(style)
    palette = theme["chart_colors"]
    for idx, series in enumerate(getattr(chart, "series", [])):
        color = _rgb(palette[idx % len(palette)])
        with suppress(AttributeError, TypeError, ValueError, NotImplementedError):
            series.format.fill.solid()
            series.format.fill.fore_color.rgb = color
        with suppress(AttributeError, TypeError, ValueError, NotImplementedError):
            series.format.line.color.rgb = color
    if getattr(chart, "has_legend", False) and chart.legend is not None:
        chart.legend.font.name = CJK_FONT
        chart.legend.font.size = Pt(10)
    for axis_name in ("category_axis", "value_axis"):
        axis = getattr(chart, axis_name, None)
        if axis is None:
            continue
        with suppress(AttributeError, TypeError, ValueError, NotImplementedError):
            axis.tick_labels.font.name = CJK_FONT
            axis.tick_labels.font.size = Pt(9.5)


# ---------------------------------------------------------------------------
# Word (python-docx) helpers
# ---------------------------------------------------------------------------


def _docx_rgb(hex_code: str) -> Any:
    from docx.shared import RGBColor

    cleaned = hex_code.lstrip("#")
    return RGBColor.from_string(cleaned)


def _docx_set_run_font(
    run: Any,
    *,
    size_pt: float,
    color_hex: str,
    bold: bool = False,
    font_name: str = CJK_FONT,
) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Pt

    run.font.name = font_name
    run.font.size = Pt(size_pt)
    run.bold = bold
    run.font.color.rgb = _docx_rgb(color_hex)
    rpr = run._r.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    rfonts.set(qn("w:ascii"), font_name)
    rfonts.set(qn("w:hAnsi"), font_name)
    rfonts.set(qn("w:eastAsia"), font_name)
    rfonts.set(qn("w:cs"), font_name)


def _docx_shade_cell(cell: Any, hex_code: str) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_code.lstrip("#"))
    tc_pr.append(shd)


def _docx_cell_margins(
    cell: Any, *, top: int = 90, bottom: int = 90, left: int = 130, right: int = 130
) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = OxmlElement("w:tcMar")
    for side, val in (("top", top), ("bottom", bottom), ("left", left), ("right", right)):
        node = OxmlElement(f"w:{side}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        tc_mar.append(node)
    tc_pr.append(tc_mar)


def _docx_set_table_borders(table: Any, border_hex: str) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tbl_pr = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "bottom", "insideH"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), "4")
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), border_hex.lstrip("#"))
        borders.append(el)
    for edge in ("left", "right", "insideV"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "none")
        borders.append(el)
    tbl_pr.append(borders)


def _docx_add_page_number(paragraph: Any, color_hex: str) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    run = paragraph.add_run()
    _docx_set_run_font(run, size_pt=9, color_hex=color_hex)
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = " PAGE "
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run._r.append(fld_begin)
    run._r.append(instr)
    run._r.append(fld_end)


def docx_new(
    style: str = DEFAULT_STYLE,
    *,
    header_text: str = "",
    footer_text: str = "",
) -> tuple[Any, dict[str, Any]]:
    """Create an A4 Word document with East-Asian CJK typography and clean header/footer."""
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Cm, Pt

    theme = get_theme(style)
    doc = Document()
    section = doc.sections[0]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.2)
    section.bottom_margin = Cm(2.2)
    section.left_margin = Cm(2.4)
    section.right_margin = Cm(2.4)

    normal = doc.styles["Normal"]
    normal.font.name = CJK_FONT
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = _docx_rgb(theme["ink"])
    rpr = normal.element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    for attr in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        rfonts.set(qn(attr), CJK_FONT)
    normal.paragraph_format.line_spacing = 1.35
    normal.paragraph_format.space_after = Pt(6)

    if header_text:
        hp = section.header.paragraphs[0]
        hp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        hrun = hp.add_run(str(header_text))
        _docx_set_run_font(hrun, size_pt=9, color_hex=theme["muted"])

    fp = section.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    if footer_text:
        frun = fp.add_run(f"{footer_text}  ·  第 ")
        _docx_set_run_font(frun, size_pt=9, color_hex=theme["muted"])
        _docx_add_page_number(fp, theme["muted"])
        tail = fp.add_run(" 页")
        _docx_set_run_font(tail, size_pt=9, color_hex=theme["muted"])
    else:
        lead = fp.add_run("第 ")
        _docx_set_run_font(lead, size_pt=9, color_hex=theme["muted"])
        _docx_add_page_number(fp, theme["muted"])
        tail = fp.add_run(" 页")
        _docx_set_run_font(tail, size_pt=9, color_hex=theme["muted"])

    return doc, theme


def docx_add_cover(
    doc: Any,
    title: str,
    subtitle: str = "",
    meta_rows: Sequence[tuple[str, str]] | None = None,
    *,
    page_break: bool = False,
    style: str = DEFAULT_STYLE,
) -> None:
    """Add an executive document header/cover block with brand rule and optional metadata grid."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Pt

    theme = get_theme(style)
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(6)
    p_pr = p._p.get_or_add_pPr()
    p_bdr = OxmlElement("w:pBdr")
    top_bdr = OxmlElement("w:top")
    top_bdr.set(qn("w:val"), "single")
    top_bdr.set(qn("w:sz"), "24")
    top_bdr.set(qn("w:space"), "8")
    top_bdr.set(qn("w:color"), theme["primary"])
    p_bdr.append(top_bdr)
    p_pr.append(p_bdr)

    trun = p.add_run(str(title))
    _docx_set_run_font(trun, size_pt=22, color_hex=theme["ink"], bold=True)

    if subtitle:
        sp = doc.add_paragraph()
        sp.paragraph_format.space_after = Pt(10)
        srun = sp.add_run(str(subtitle))
        _docx_set_run_font(srun, size_pt=12, color_hex=theme["muted"])

    if meta_rows:
        table = doc.add_table(rows=len(meta_rows), cols=2)
        _docx_set_table_borders(table, theme["border"])
        for idx, (label, value) in enumerate(meta_rows):
            c0, c1 = table.rows[idx].cells
            _docx_shade_cell(c0, theme["surface"])
            _docx_cell_margins(c0, top=70, bottom=70, left=120, right=120)
            _docx_cell_margins(c1, top=70, bottom=70, left=120, right=120)
            r0 = c0.paragraphs[0].add_run(str(label))
            _docx_set_run_font(r0, size_pt=9.5, color_hex=theme["muted"], bold=True)
            r1 = c1.paragraphs[0].add_run(str(value))
            _docx_set_run_font(r1, size_pt=9.5, color_hex=theme["ink"])
        spacer = doc.add_paragraph()
        spacer.paragraph_format.space_after = Pt(4)

    if page_break:
        doc.add_page_break()


def docx_add_heading(
    doc: Any,
    text: str,
    level: int = 1,
    style: str = DEFAULT_STYLE,
) -> Any:
    """Add a themed Word heading (level 1–3) with CJK font and bottom rule on level 1."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Pt

    theme = get_theme(style)
    p = doc.add_paragraph()
    sizes = {1: 15.5, 2: 13.0, 3: 11.5}
    size_pt = sizes.get(level, 11.0)
    color = theme["primary"] if level <= 2 else theme["ink"]
    p.paragraph_format.space_before = Pt(14 if level == 1 else 10)
    p.paragraph_format.space_after = Pt(6)
    p.paragraph_format.keep_with_next = True
    run = p.add_run(str(text))
    _docx_set_run_font(run, size_pt=size_pt, color_hex=color, bold=True)

    if level == 1:
        p_pr = p._p.get_or_add_pPr()
        p_bdr = OxmlElement("w:pBdr")
        bottom = OxmlElement("w:bottom")
        bottom.set(qn("w:val"), "single")
        bottom.set(qn("w:sz"), "8")
        bottom.set(qn("w:space"), "4")
        bottom.set(qn("w:color"), theme["border"])
        p_bdr.append(bottom)
        p_pr.append(p_bdr)
    return p


def docx_add_callout(
    doc: Any,
    title: str,
    body: str,
    style: str = DEFAULT_STYLE,
) -> Any:
    """Add a shaded summary/conclusion callout box with a left accent stripe."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Pt

    theme = get_theme(style)
    table = doc.add_table(rows=1, cols=1)
    cell = table.cell(0, 0)
    _docx_shade_cell(cell, theme["surface"])
    _docx_cell_margins(cell, top=120, bottom=120, left=180, right=160)

    tc_pr = cell._tc.get_or_add_tcPr()
    borders = OxmlElement("w:tcBorders")
    left = OxmlElement("w:left")
    left.set(qn("w:val"), "single")
    left.set(qn("w:sz"), "24")
    left.set(qn("w:space"), "0")
    left.set(qn("w:color"), theme["primary"])
    borders.append(left)
    for edge in ("top", "right", "bottom"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "none")
        borders.append(el)
    tc_pr.append(borders)

    p0 = cell.paragraphs[0]
    p0.paragraph_format.space_after = Pt(4)
    r0 = p0.add_run(str(title))
    _docx_set_run_font(r0, size_pt=11, color_hex=theme["primary"], bold=True)

    p1 = cell.add_paragraph()
    p1.paragraph_format.space_after = Pt(0)
    r1 = p1.add_run(str(body))
    _docx_set_run_font(r1, size_pt=10, color_hex=theme["ink"])

    spacer = doc.add_paragraph()
    spacer.paragraph_format.space_after = Pt(4)
    return table


def docx_add_kpi_strip(
    doc: Any,
    items: Sequence[dict[str, Any]],
    style: str = DEFAULT_STYLE,
) -> Any:
    """Add a horizontal KPI summary strip in Word."""
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Pt

    if not items:
        return None
    theme = get_theme(style)
    table = doc.add_table(rows=1, cols=len(items))
    _docx_set_table_borders(table, theme["border"])
    for idx, item in enumerate(items):
        cell = table.cell(0, idx)
        _docx_shade_cell(cell, theme["surface"])
        _docx_cell_margins(cell, top=110, bottom=110, left=100, right=100)
        p_label = cell.paragraphs[0]
        p_label.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p_label.paragraph_format.space_after = Pt(2)
        rl = p_label.add_run(str(item.get("label", "")))
        _docx_set_run_font(rl, size_pt=9, color_hex=theme["muted"])

        p_val = cell.add_paragraph()
        p_val.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p_val.paragraph_format.space_after = Pt(2)
        rv = p_val.add_run(str(item.get("value", "")))
        _docx_set_run_font(rv, size_pt=15, color_hex=theme["primary"], bold=True)

        note = item.get("note") or item.get("delta") or ""
        if note:
            p_note = cell.add_paragraph()
            p_note.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p_note.paragraph_format.space_after = Pt(0)
            rn = p_note.add_run(str(note))
            _docx_set_run_font(rn, size_pt=8.5, color_hex=theme["muted"])

    spacer = doc.add_paragraph()
    spacer.paragraph_format.space_after = Pt(4)
    return table


def docx_add_table(
    doc: Any,
    headers: Sequence[Any],
    rows: Sequence[Sequence[Any]],
    style: str = DEFAULT_STYLE,
) -> Any:
    """Add a Word table with themed header, zebra rows, tblHeader repeat, and cantSplit."""
    from docx.oxml import OxmlElement
    from docx.shared import Pt

    theme = get_theme(style)
    col_count = max(1, len(headers))
    table = doc.add_table(rows=1 + len(rows), cols=col_count)
    _docx_set_table_borders(table, theme["border"])

    hdr_row = table.rows[0]
    hdr_tr_pr = hdr_row._tr.get_or_add_trPr()
    hdr_tr_pr.append(OxmlElement("w:tblHeader"))
    hdr_tr_pr.append(OxmlElement("w:cantSplit"))
    for idx, heading in enumerate(headers):
        cell = hdr_row.cells[idx]
        _docx_shade_cell(cell, theme["primary"])
        _docx_cell_margins(cell, top=95, bottom=95, left=110, right=110)
        p = cell.paragraphs[0]
        p.paragraph_format.space_after = Pt(0)
        run = p.add_run(str(heading))
        _docx_set_run_font(run, size_pt=10, color_hex=theme["white"], bold=True)

    for r_idx, row in enumerate(rows):
        tbl_row = table.rows[r_idx + 1]
        tbl_row._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
        zebra = r_idx % 2 == 1
        for c_idx in range(col_count):
            cell = tbl_row.cells[c_idx]
            if zebra:
                _docx_shade_cell(cell, theme["surface"])
            _docx_cell_margins(cell, top=80, bottom=80, left=110, right=110)
            p = cell.paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            val = str(row[c_idx]) if c_idx < len(row) else ""
            run = p.add_run(val)
            _docx_set_run_font(run, size_pt=9.5, color_hex=theme["ink"])

    spacer = doc.add_paragraph()
    spacer.paragraph_format.space_after = Pt(4)
    return table


# ---------------------------------------------------------------------------
# Excel (openpyxl) helpers
# ---------------------------------------------------------------------------


def _display_width(text: str) -> float:
    width = 0.0
    for ch in text:
        width += 2.0 if ord(ch) > 0x7F else 1.05
    return width


def xlsx_style_sheet(
    ws: Any,
    *,
    header_row: int = 1,
    style: str = DEFAULT_STYLE,
    title: str | None = None,
    freeze_panes: bool = True,
    landscape: bool = True,
) -> None:
    """Apply branded header fill, zebra rows, CJK font, auto width, freeze panes, and print fit."""
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    theme = get_theme(style)
    max_col = max(1, ws.max_column or 1)
    max_row = max(header_row, ws.max_row or header_row)

    thin = Side(style="thin", color=theme["border"])
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    header_fill = PatternFill(
        start_color=theme["primary"], end_color=theme["primary"], fill_type="solid"
    )
    zebra_fill = PatternFill(
        start_color=theme["surface"], end_color=theme["surface"], fill_type="solid"
    )
    header_font = Font(name=CJK_FONT, size=10.5, bold=True, color=theme["white"])
    body_font = Font(name=CJK_FONT, size=10, color=theme["ink"])

    if title and header_row >= 2:
        ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=max_col)
        title_cell = ws.cell(row=1, column=1, value=str(title))
        title_cell.font = Font(name=CJK_FONT, size=14, bold=True, color=theme["primary"])
        title_cell.alignment = Alignment(horizontal="left", vertical="center")
        ws.row_dimensions[1].height = 28

    ws.row_dimensions[header_row].height = 24
    for col in range(1, max_col + 1):
        cell = ws.cell(row=header_row, column=col)
        cell.fill = header_fill
        cell.font = header_font
        cell.border = border
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

    for r in range(header_row + 1, max_row + 1):
        ws.row_dimensions[r].height = 20
        is_zebra = (r - header_row) % 2 == 0
        for col in range(1, max_col + 1):
            cell = ws.cell(row=r, column=col)
            cell.font = body_font
            cell.border = border
            if is_zebra:
                cell.fill = zebra_fill
            if isinstance(cell.value, (int, float)):
                cell.alignment = Alignment(horizontal="right", vertical="center")
            else:
                cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)

    # Auto-fit column widths accounting for CJK double-width glyphs.
    for col in range(1, max_col + 1):
        col_letter = get_column_letter(col)
        best = 10.0
        for r in range(header_row, max_row + 1):
            val = ws.cell(row=r, column=col).value
            if val is None:
                continue
            text = str(val)
            if text.startswith("="):
                best = max(best, 14.0)
            else:
                lines: Iterable[str] = text.splitlines() or [text]
                best = max(best, *(min(44.0, _display_width(line) + 4.0) for line in lines))
        ws.column_dimensions[col_letter].width = round(min(46.0, max(10.0, best)), 1)

    if freeze_panes:
        ws.freeze_panes = f"A{header_row + 1}"

    ws.views.sheetView[0].showGridLines = True
    if landscape:
        ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
