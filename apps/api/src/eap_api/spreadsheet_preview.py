"""Safe, zero-dependency OOXML (.xlsx) structured preview for artifacts, attachments and sandbox files."""

from __future__ import annotations

import datetime as dt
import math
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from eap_api.control_errors import ControlError
from eap_api.document_parsing.errors import DocumentParseError
from eap_api.document_parsing.media import open_safe_ooxml, safe_xml_root

XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MAX_SPREADSHEET_PREVIEW_BYTES = 12 * 1024 * 1024
MAX_PREVIEW_SHEETS = 20
MAX_PREVIEW_ROWS = 500
MAX_PREVIEW_COLS = 50

_XLSX_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
_OFFICE_REL_NS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
_CELL_REF_RE = re.compile(r"^([A-Za-z]+)(\d+)$")
_MERGE_REF_RE = re.compile(r"^([A-Za-z]+)(\d+):([A-Za-z]+)(\d+)$")

_BUILTIN_DATE_FMT_IDS = frozenset(
    {14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57}
)
_BUILTIN_PERCENT_FMT_IDS = frozenset({9, 10})
_BUILTIN_TWO_DEC_FMT_IDS = frozenset({2, 4, 38, 39, 40, 44})
_BUILTIN_INT_COMMA_FMT_IDS = frozenset({3, 37, 41, 42, 43})


class SpreadsheetCellView(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: str = ""
    formula: str | None = None
    align: Literal["left", "center", "right"] = "left"
    row_span: int = Field(default=1, ge=1)
    col_span: int = Field(default=1, ge=1)
    hidden: bool = False
    is_error: bool = False


class SpreadsheetRowView(BaseModel):
    model_config = ConfigDict(extra="forbid")

    row_number: int = Field(ge=1)
    cells: list[SpreadsheetCellView]


class SpreadsheetSheetView(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    index: int = Field(ge=1)
    columns: list[str]
    total_rows: int = Field(ge=0)
    total_cols: int = Field(ge=0)
    rows_truncated: bool = False
    cols_truncated: bool = False
    rows: list[SpreadsheetRowView]


class SpreadsheetPreviewView(BaseModel):
    model_config = ConfigDict(extra="forbid")

    filename: str
    sheet_count: int = Field(ge=0)
    sheets_truncated: bool = False
    sheets: list[SpreadsheetSheetView]


def _col_letters_to_index(letters: str) -> int:
    col = 0
    for ch in letters:
        col = col * 26 + (ord(ch.upper()) - ord("A") + 1)
    return max(0, col - 1)


def _index_to_col_letters(idx: int) -> str:
    n = idx + 1
    chars: list[str] = []
    while n > 0:
        n, rem = divmod(n - 1, 26)
        chars.append(chr(ord("A") + rem))
    return "".join(reversed(chars))


def _parse_cell_ref(ref: str) -> tuple[int, int] | None:
    match = _CELL_REF_RE.match(ref.strip())
    if not match:
        return None
    col_idx = _col_letters_to_index(match.group(1))
    row_idx = max(0, int(match.group(2)) - 1)
    return row_idx, col_idx


class _StyleFormat:
    __slots__ = ("currency_prefix", "decimals", "kind")

    def __init__(
        self,
        kind: Literal["general", "date", "datetime", "percent", "number"] = "general",
        decimals: int | None = None,
        currency_prefix: str = "",
    ) -> None:
        self.kind = kind
        self.decimals = decimals
        self.currency_prefix = currency_prefix


def _classify_num_fmt(fmt_id: int, code: str | None) -> _StyleFormat:
    if fmt_id in _BUILTIN_DATE_FMT_IDS:
        return _StyleFormat("datetime" if fmt_id in {22, 45, 46, 47} else "date")
    if fmt_id in _BUILTIN_PERCENT_FMT_IDS:
        return _StyleFormat("percent", decimals=0 if fmt_id == 9 else 2)
    if fmt_id in _BUILTIN_TWO_DEC_FMT_IDS:
        return _StyleFormat("number", decimals=2)
    if fmt_id in _BUILTIN_INT_COMMA_FMT_IDS:
        return _StyleFormat("number", decimals=0)
    if not code:
        return _StyleFormat("general")

    primary = code.split(";")[0]
    cleaned = re.sub(r'"[^"]*"|\[[^\]]*\]|\\.', "", primary).strip()
    lower = cleaned.lower()
    if "%" in cleaned:
        m = re.search(r"\.(0+)", cleaned)
        return _StyleFormat("percent", decimals=len(m.group(1)) if m else 1)
    if any(tok in lower for tok in ("yy", "mm", "dd", "hh")) and not any(
        tok in cleaned for tok in ("#", "0")
    ):
        has_time = "h" in lower or "s" in lower
        return _StyleFormat("datetime" if has_time else "date")
    prefix = ""
    if "¥" in primary or "￥" in primary:
        prefix = "¥"
    elif "$" in primary and "[$$" not in primary:
        prefix = "$"
    if "#" in cleaned or "0" in cleaned:
        m = re.search(r"\.([0#]+)", cleaned)
        decimals = len(m.group(1).replace("#", "")) if m else 0
        if m and decimals == 0:
            decimals = len(m.group(1))
        return _StyleFormat("number", decimals=min(6, decimals), currency_prefix=prefix)
    return _StyleFormat("general")


def _parse_style_formats(xml_bytes: bytes) -> list[_StyleFormat]:
    root = safe_xml_root(xml_bytes)
    custom_fmts: dict[int, str] = {}
    for nf in root.findall(f".//{_XLSX_NS}numFmts/{_XLSX_NS}numFmt"):
        raw_id = nf.get("numFmtId", "")
        fmt_code = nf.get("formatCode", "")
        if raw_id.isdigit():
            custom_fmts[int(raw_id)] = fmt_code

    xfs: list[_StyleFormat] = []
    for xf in root.findall(f".//{_XLSX_NS}cellXfs/{_XLSX_NS}xf"):
        raw_id = xf.get("numFmtId", "0")
        fmt_id = int(raw_id) if raw_id.isdigit() else 0
        xfs.append(_classify_num_fmt(fmt_id, custom_fmts.get(fmt_id)))
    return xfs


def _excel_serial_to_iso(serial: float, include_time: bool) -> str | None:
    if not math.isfinite(serial) or serial < 1 or serial > 2958465:
        return None
    days = math.floor(serial)
    # Account for Excel's 1900 leap-year bug (serial 60 = 1900-02-29).
    if days >= 60:
        days -= 1
    base = dt.date(1899, 12, 31) + dt.timedelta(days=days)
    if not include_time:
        return base.isoformat()
    frac = max(0.0, serial - math.floor(serial))
    total_seconds = round(frac * 86400) % 86400
    hours, rem = divmod(total_seconds, 3600)
    minutes, seconds = divmod(rem, 60)
    if hours == 0 and minutes == 0 and seconds == 0:
        return base.isoformat()
    return f"{base.isoformat()} {hours:02d}:{minutes:02d}" + (f":{seconds:02d}" if seconds else "")


def _format_numeric_value(raw_text: str, style: _StyleFormat | None) -> str:
    try:
        num = float(raw_text)
    except ValueError:
        return raw_text
    if not math.isfinite(num):
        return raw_text

    if style is not None:
        if style.kind in {"date", "datetime"}:
            iso = _excel_serial_to_iso(num, include_time=style.kind == "datetime")
            if iso is not None:
                return iso
        elif style.kind == "percent":
            dec = 2 if style.decimals is None else style.decimals
            return f"{num * 100:.{dec}f}%"
        elif style.kind == "number" and style.decimals is not None:
            formatted = f"{num:,.{style.decimals}f}"
            return f"{style.currency_prefix}{formatted}" if style.currency_prefix else formatted

    if num.is_integer() and abs(num) < 1e15:
        return str(int(num))
    # Trim floating-point representation noise such as 12.500000000000002.
    compact = f"{num:.6f}".rstrip("0").rstrip(".")
    return compact or "0"


def build_spreadsheet_preview(data: bytes, filename: str) -> SpreadsheetPreviewView:
    """Parse an XLSX byte payload into bounded, XSS-safe plain-text sheet grids."""
    if not data:
        raise ControlError(422, "spreadsheet_preview_invalid", "工作簿内容为空。")
    if len(data) > MAX_SPREADSHEET_PREVIEW_BYTES:
        raise ControlError(
            413,
            "spreadsheet_preview_too_large",
            "工作簿超过 12 MB 在线预览上限，请下载原文件查看。",
        )

    try:
        with open_safe_ooxml(data, "xl/workbook.xml") as archive:
            names = set(archive.namelist())
            shared_strings: list[str] = []
            if "xl/sharedStrings.xml" in names:
                ss_root = safe_xml_root(archive.read("xl/sharedStrings.xml"))
                for si in ss_root.findall(f"{_XLSX_NS}si"):
                    shared_strings.append("".join(t.text or "" for t in si.iter(f"{_XLSX_NS}t")))

            style_formats: list[_StyleFormat] = []
            if "xl/styles.xml" in names:
                style_formats = _parse_style_formats(archive.read("xl/styles.xml"))

            rel_targets: dict[str, str] = {}
            if "xl/_rels/workbook.xml.rels" in names:
                rels_root = safe_xml_root(archive.read("xl/_rels/workbook.xml.rels"))
                for rel in rels_root:
                    if rel.get("TargetMode", "").lower() == "external":
                        continue
                    rid = rel.get("Id")
                    target = rel.get("Target")
                    if rid and target:
                        normalized = target.lstrip("/")
                        if not normalized.startswith("xl/"):
                            normalized = "xl/" + normalized
                        rel_targets[rid] = normalized

            wb_root = safe_xml_root(archive.read("xl/workbook.xml"))
            sheet_entries: list[tuple[str, str]] = []
            for idx, sheet_el in enumerate(wb_root.findall(f".//{_XLSX_NS}sheet"), start=1):
                if sheet_el.get("state") in {"hidden", "veryHidden"}:
                    continue
                title = (sheet_el.get("name") or f"Sheet{idx}").strip() or f"Sheet{idx}"
                rid = sheet_el.get(f"{_OFFICE_REL_NS}id")
                target = rel_targets.get(rid or "", f"xl/worksheets/sheet{idx}.xml")
                if target in names:
                    sheet_entries.append((title, target))

            # Fallback if all sheets were marked hidden.
            if not sheet_entries:
                for idx, sheet_el in enumerate(wb_root.findall(f".//{_XLSX_NS}sheet"), start=1):
                    title = (sheet_el.get("name") or f"Sheet{idx}").strip() or f"Sheet{idx}"
                    rid = sheet_el.get(f"{_OFFICE_REL_NS}id")
                    target = rel_targets.get(rid or "", f"xl/worksheets/sheet{idx}.xml")
                    if target in names:
                        sheet_entries.append((title, target))

            total_sheet_count = len(sheet_entries)
            sheets_truncated = total_sheet_count > MAX_PREVIEW_SHEETS
            selected_entries = sheet_entries[:MAX_PREVIEW_SHEETS]

            sheets: list[SpreadsheetSheetView] = []
            for sheet_idx, (sheet_name, target) in enumerate(selected_entries, start=1):
                sheet_root = safe_xml_root(archive.read(target))
                cell_map: dict[tuple[int, int], SpreadsheetCellView] = {}
                max_row_seen = -1
                max_col_seen = -1

                for row_pos, row_el in enumerate(
                    sheet_root.findall(f".//{_XLSX_NS}sheetData/{_XLSX_NS}row")
                ):
                    raw_r = row_el.get("r", "")
                    row_idx = int(raw_r) - 1 if raw_r.isdigit() and int(raw_r) >= 1 else row_pos
                    seq_col = 0
                    for cell_el in row_el.findall(f"{_XLSX_NS}c"):
                        ref = cell_el.get("r", "")
                        parsed_pos = _parse_cell_ref(ref) if ref else None
                        c_row = parsed_pos[0] if parsed_pos is not None else row_idx
                        c_col = parsed_pos[1] if parsed_pos is not None else seq_col
                        seq_col = c_col + 1

                        ctype = cell_el.get("t", "")
                        s_attr = cell_el.get("s", "")
                        style = (
                            style_formats[int(s_attr)]
                            if s_attr.isdigit() and int(s_attr) < len(style_formats)
                            else None
                        )
                        formula_el = cell_el.find(f"{_XLSX_NS}f")
                        formula_text = (
                            (formula_el.text or "").strip() if formula_el is not None else None
                        ) or None

                        val = ""
                        align: Literal["left", "center", "right"] = "left"
                        is_error = False

                        if ctype == "s":
                            idx_text = cell_el.findtext(f"{_XLSX_NS}v", "")
                            if idx_text.isdigit() and int(idx_text) < len(shared_strings):
                                val = shared_strings[int(idx_text)]
                        elif ctype == "inlineStr":
                            val = "".join(t.text or "" for t in cell_el.iter(f"{_XLSX_NS}t"))
                        elif ctype == "str":
                            val = cell_el.findtext(f"{_XLSX_NS}v", "")
                        elif ctype == "b":
                            raw_b = cell_el.findtext(f"{_XLSX_NS}v", "")
                            val = "TRUE" if raw_b == "1" else ("FALSE" if raw_b == "0" else "")
                            align = "center"
                        elif ctype == "e":
                            val = cell_el.findtext(f"{_XLSX_NS}v", "") or "#ERROR!"
                            align = "center"
                            is_error = True
                        else:
                            raw_v = (cell_el.findtext(f"{_XLSX_NS}v", "") or "").strip()
                            if raw_v:
                                val = _format_numeric_value(raw_v, style)
                                align = (
                                    "left"
                                    if style is not None and style.kind in {"date", "datetime"}
                                    else "right"
                                )

                        cleaned_val = val.replace("\r\n", "\n").replace("\r", "\n").strip()
                        if not cleaned_val and formula_text is None:
                            continue

                        max_row_seen = max(max_row_seen, c_row)
                        max_col_seen = max(max_col_seen, c_col)
                        if c_row < MAX_PREVIEW_ROWS and c_col < MAX_PREVIEW_COLS:
                            cell_map[(c_row, c_col)] = SpreadsheetCellView(
                                value=cleaned_val,
                                formula=formula_text,
                                align=align,
                                is_error=is_error,
                            )

                merges: list[tuple[int, int, int, int]] = []
                for mc in sheet_root.findall(f".//{_XLSX_NS}mergeCells/{_XLSX_NS}mergeCell"):
                    mref = mc.get("ref", "").strip()
                    mm = _MERGE_REF_RE.match(mref)
                    if not mm:
                        continue
                    c1 = _col_letters_to_index(mm.group(1))
                    r1 = max(0, int(mm.group(2)) - 1)
                    c2 = _col_letters_to_index(mm.group(3))
                    r2 = max(0, int(mm.group(4)) - 1)
                    if r2 < r1:
                        r1, r2 = r2, r1
                    if c2 < c1:
                        c1, c2 = c2, c1
                    # Only expand sheet bounds for merges that contain or touch populated content.
                    if any(
                        (r, c) in cell_map
                        for r in range(r1, min(r2 + 1, MAX_PREVIEW_ROWS))
                        for c in range(c1, min(c2 + 1, MAX_PREVIEW_COLS))
                    ):
                        max_row_seen = max(max_row_seen, r2)
                        max_col_seen = max(max_col_seen, c2)
                        merges.append((r1, c1, r2, c2))

                total_rows = max_row_seen + 1 if max_row_seen >= 0 else 0
                total_cols = max_col_seen + 1 if max_col_seen >= 0 else 0
                rows_truncated = total_rows > MAX_PREVIEW_ROWS
                cols_truncated = total_cols > MAX_PREVIEW_COLS
                display_rows = min(total_rows, MAX_PREVIEW_ROWS)
                display_cols = min(total_cols, MAX_PREVIEW_COLS)

                if display_rows == 0 or display_cols == 0:
                    sheets.append(
                        SpreadsheetSheetView(
                            name=sheet_name,
                            index=sheet_idx,
                            columns=[],
                            total_rows=0,
                            total_cols=0,
                            rows=[],
                        )
                    )
                    continue

                grid: list[list[SpreadsheetCellView]] = [
                    [cell_map.get((r, c), SpreadsheetCellView()) for c in range(display_cols)]
                    for r in range(display_rows)
                ]

                for r1, c1, r2, c2 in merges:
                    if r1 >= display_rows or c1 >= display_cols:
                        continue
                    clamped_r2 = min(r2, display_rows - 1)
                    clamped_c2 = min(c2, display_cols - 1)
                    r_span = clamped_r2 - r1 + 1
                    c_span = clamped_c2 - c1 + 1
                    if r_span <= 1 and c_span <= 1:
                        continue
                    anchor = grid[r1][c1]
                    grid[r1][c1] = anchor.model_copy(
                        update={"row_span": r_span, "col_span": c_span, "hidden": False}
                    )
                    for mr in range(r1, clamped_r2 + 1):
                        for mc_idx in range(c1, clamped_c2 + 1):
                            if mr == r1 and mc_idx == c1:
                                continue
                            grid[mr][mc_idx] = grid[mr][mc_idx].model_copy(
                                update={"hidden": True, "row_span": 1, "col_span": 1}
                            )

                columns = [_index_to_col_letters(c) for c in range(display_cols)]
                row_views = [
                    SpreadsheetRowView(row_number=r + 1, cells=grid[r]) for r in range(display_rows)
                ]
                sheets.append(
                    SpreadsheetSheetView(
                        name=sheet_name,
                        index=sheet_idx,
                        columns=columns,
                        total_rows=total_rows,
                        total_cols=total_cols,
                        rows_truncated=rows_truncated,
                        cols_truncated=cols_truncated,
                        rows=row_views,
                    )
                )

            return SpreadsheetPreviewView(
                filename=filename,
                sheet_count=total_sheet_count,
                sheets_truncated=sheets_truncated,
                sheets=sheets,
            )
    except DocumentParseError as error:
        if error.code == "attachment_encrypted":
            raise ControlError(
                422,
                "spreadsheet_encrypted",
                "暂不支持在线预览加密工作簿，请下载原文件查看。",
            ) from None
        raise ControlError(
            422,
            "spreadsheet_preview_invalid",
            "工作簿结构异常或已损坏，请下载原文件查看。",
        ) from None
    except ControlError:
        raise
    except Exception:  # noqa: BLE001 -- convert unexpected XML/archive errors into safe 422.
        raise ControlError(
            422,
            "spreadsheet_preview_invalid",
            "工作簿结构异常或无法解析，请下载原文件查看。",
        ) from None


__all__ = [
    "MAX_PREVIEW_COLS",
    "MAX_PREVIEW_ROWS",
    "MAX_PREVIEW_SHEETS",
    "MAX_SPREADSHEET_PREVIEW_BYTES",
    "XLSX_MEDIA_TYPE",
    "SpreadsheetCellView",
    "SpreadsheetPreviewView",
    "SpreadsheetRowView",
    "SpreadsheetSheetView",
    "build_spreadsheet_preview",
]
