"""Validate untrusted sandbox outputs again and persist immutable file versions."""

import asyncio
import io
import re
import shutil
import stat
import zipfile
from pathlib import Path, PurePosixPath
from typing import Any, cast
from uuid import UUID
from xml.etree import ElementTree

from pypdf import PdfReader

from eap_api.artifact_contract import OfficeFormat
from eap_api.control_errors import ControlError

MAX_FILE_BYTES = 10_000_000
MAX_STORAGE_BYTES = 200_000_000
EMU_PER_INCH = 914_400


def validate_slide_layout(tree: ElementTree.Element, filename: str) -> list[str]:
    """Catch significant text-on-text collisions, not backgrounds behind text.

    This is a basic geometry guard for unrotated, top-level text boxes. It is not
    a font renderer or a promise to detect all overflow/group/animation layouts.
    """
    ns = {
        "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
        "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    }
    boxes: list[tuple[str, int, int, int, int]] = []
    collisions: list[str] = []
    for shape in tree.findall("p:cSld/p:spTree/p:sp", ns):
        text = "".join(item.text or "" for item in shape.findall("p:txBody//a:t", ns)).strip()
        transform = shape.find("p:spPr/a:xfrm", ns)
        if not text or transform is None or int(transform.get("rot", "0")) % 21600000:
            continue
        offset, extent = transform.find("a:off", ns), transform.find("a:ext", ns)
        if offset is None or extent is None:
            continue
        x, y = int(offset.get("x", "0")), int(offset.get("y", "0"))
        width, height = int(extent.get("cx", "0")), int(extent.get("cy", "0"))
        if width <= 0 or height <= 0:
            continue
        for other, ox, oy, ow, oh in boxes:
            overlap_x = min(x + width, ox + ow) - max(x, ox)
            overlap_y = min(y + height, oy + oh) - max(y, oy)
            if (
                overlap_x > 0.35 * min(width, ow)
                and overlap_y > 0.35 * min(height, oh)
                and len(collisions) < 6
            ):
                collisions.append(
                    f"{filename}: {other[:24]!r}(x={ox / EMU_PER_INCH:.2f}..{(ox + ow) / EMU_PER_INCH:.2f}, "
                    f"y={oy / EMU_PER_INCH:.2f}..{(oy + oh) / EMU_PER_INCH:.2f}in) overlaps "
                    f"{text[:24]!r}(x={x / EMU_PER_INCH:.2f}..{(x + width) / EMU_PER_INCH:.2f}, "
                    f"y={y / EMU_PER_INCH:.2f}..{(y + height) / EMU_PER_INCH:.2f}in)"
                )
        boxes.append((text, x, y, width, height))
    return collisions


def validate_office(
    data: bytes, extension: OfficeFormat, *, _budget: list[int] | None = None, _depth: int = 0
) -> dict[str, int]:
    if not 0 < len(data) <= MAX_FILE_BYTES:
        raise ValueError("Office file size exceeds its limit")
    if _depth > 1:
        raise ValueError("Nested Office embeddings exceed the allowed depth")
    budget = _budget if _budget is not None else [60_000_000]
    expected = {
        "docx": "word/document.xml",
        "xlsx": "xl/workbook.xml",
        "pptx": "ppt/presentation.xml",
    }
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        names = [item.filename for item in entries]
        budget[0] -= sum(item.file_size for item in entries)
        if (
            not 1 <= len(entries) <= 3000
            or len(set(names)) != len(names)
            or budget[0] < 0
            or "[Content_Types].xml" not in names
            or expected[extension] not in names
        ):
            raise ValueError("Invalid Office package")
        formulas = 0
        slide_overlaps: list[str] = []
        for item in entries:
            path = PurePosixPath(item.filename)
            lower = item.filename.lower()
            if (
                path.is_absolute()
                or ".." in path.parts
                or "\\" in lower
                or stat.S_ISLNK(item.external_attr >> 16)
                or item.flag_bits & 1
                or any(
                    part in lower
                    for part in ("vbaproject", "activex", "externallinks", "oleobject")
                )
                or lower.endswith((".exe", ".dll", ".js", ".vbs", ".html"))
                or (lower.endswith(".bin") and "/printersettings/" not in lower)
                or item.file_size > 15_000_000
            ):
                raise ValueError("Unsafe Office package member")
            if lower.endswith(".xlsx"):
                validate_office(archive.read(item), "xlsx", _budget=budget, _depth=_depth + 1)
            if lower.endswith((".xml", ".rels")):
                xml = archive.read(item)
                if lower == "[content_types].xml" and b"macroenabled" in xml.lower():
                    raise ValueError("Macro-enabled Office packages are not allowed")
                if b"<!DOCTYPE" in xml.upper() or b"<!ENTITY" in xml.upper():
                    raise ValueError("Unsupported XML declaration")
                tree = ElementTree.fromstring(xml)
                if extension == "pptx" and re.fullmatch(r"ppt/slides/slide\d+\.xml", lower):
                    slide_overlaps.extend(validate_slide_layout(tree, item.filename))
                if extension == "docx":
                    word_ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
                    fields = " ".join(
                        element.get(word_ns + "instr", "") + (element.text or "")
                        for element in tree.iter()
                        if element.tag in {word_ns + "fldSimple", word_ns + "instrText"}
                    )
                    if re.search(
                        r"\b(?:DDE|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE|LINK|HYPERLINK)\b",
                        fields,
                        re.IGNORECASE,
                    ):
                        raise ValueError("External or executable Word fields are not allowed")
                if lower.endswith(".rels"):
                    for rel in tree:
                        if rel.get("TargetMode", "").lower() == "external" and not (
                            rel.get("Type", "").endswith("/hyperlink")
                            and rel.get("Target", "").startswith(("https://", "http://"))
                        ):
                            raise ValueError("External Office data dependency is not allowed")
                if extension == "xlsx" and lower.startswith("xl/worksheets/"):
                    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
                    error_cells: list[str] = []
                    missing_cached: list[str] = []
                    for cell in tree.iter(ns + "c"):
                        ref = cell.get("r") or "?"
                        formula_el = cell.find(ns + "f")
                        formula_text = (
                            (formula_el.text or "").strip() if formula_el is not None else ""
                        )
                        cached = cell.find(ns + "v")
                        cached_text = cached.text if cached is not None else None
                        if cell.get("t") == "e":
                            if len(error_cells) < 8:
                                error_cells.append(
                                    f"{item.filename}!{ref} (={formula_text}) -> {cached_text or 'ERROR'}"
                                )
                            continue
                        if formula_el is not None:
                            formulas += 1
                            if re.search(
                                r"(?:\[[^\]]+\][^!]*!|\||\b(?:WEBSERVICE|RTD|CALL|EXEC|REGISTER|DDE|HYPERLINK)\s*\()",
                                formula_text,
                                re.IGNORECASE,
                            ):
                                raise ValueError("External or executable formulas are not allowed")
                            if (
                                cached is None or (cached_text is None and cell.get("t") != "str")
                            ) and len(missing_cached) < 8:
                                missing_cached.append(f"{item.filename}!{ref} (={formula_text})")
                    if error_cells:
                        raise ValueError(
                            "Spreadsheet contains formula errors after recalculation: "
                            + "; ".join(error_cells)
                        )
                    if missing_cached:
                        raise ValueError(
                            "Formula value is missing after recalculation: "
                            + "; ".join(missing_cached)
                        )
        if slide_overlaps:
            raise ValueError(
                "Overlapping text boxes: "
                + "; ".join(slide_overlaps[:10])
                + ". Separate their positions with clear spacing; keep background shapes empty and text editable."
            )
        return {"formula_count": formulas}


def validate_outputs(files: dict[str, bytes], extension: OfficeFormat) -> dict[str, Any]:
    if set(files) != {"result." + extension, "result.pdf", "thumbnail.png"}:
        raise ValueError("Office output or preview is missing")
    checks = validate_office(files["result." + extension], extension)
    pdf, thumbnail = files["result.pdf"], files["thumbnail.png"]
    if not 0 < len(pdf) <= 12_000_000 or not pdf.startswith(b"%PDF-"):
        raise ValueError("Invalid PDF preview")
    reader = PdfReader(io.BytesIO(pdf))
    if reader.is_encrypted or not 1 <= len(reader.pages) <= 50:
        raise ValueError("Preview must contain 1 to 50 pages")
    root = cast(Any, reader.trailer["/Root"])
    names = root.get("/Names", {})
    if hasattr(names, "get_object"):
        names = names.get_object()
    # LibreOffice uses an ordinary destination array to select the opening page.
    # Permit that navigation while rejecting executable document-open actions.
    opening = root.get("/OpenAction")
    if hasattr(opening, "get_object"):
        opening = opening.get_object()
    if (
        opening is not None
        and not isinstance(opening, list)
        and (
            not isinstance(opening, dict)
            or cast(dict[str, Any], opening).get("/S") != "/GoTo"
            or "/Next" in opening
        )
    ):
        raise ValueError("Active PDF previews are not allowed")
    if any(key in root for key in ("/AA", "/AcroForm")) or any(
        key in names for key in ("/JavaScript", "/EmbeddedFiles")
    ):
        raise ValueError("Active PDF previews are not allowed")
    for page in reader.pages:
        if "/AA" in page:
            raise ValueError("Active PDF previews are not allowed")
        for reference in page.get("/Annots", []):
            annotation = reference.get_object()
            action = annotation.get("/A")
            if action:
                action = action.get_object()
                if (
                    action.get("/S") not in {"/GoTo", "/URI"}
                    or "/Next" in action
                    or (
                        action.get("/S") == "/URI"
                        and not str(action.get("/URI", "")).startswith(("https://", "http://"))
                    )
                ):
                    raise ValueError("Active PDF previews are not allowed")
            if "/AA" in annotation or annotation.get("/Subtype") in {
                "/FileAttachment",
                "/RichMedia",
                "/Screen",
                "/Widget",
            }:
                raise ValueError("Active PDF previews are not allowed")
    if not 0 < len(thumbnail) <= 4_000_000 or not thumbnail.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Invalid preview thumbnail")
    return {**checks, "preview_pages": len(reader.pages)}


class ArtifactStorage:
    def __init__(self, root: str) -> None:
        self.root = Path(root).resolve()

    def directory(self, artifact_id: str) -> Path:
        if str(UUID(artifact_id)) != artifact_id:
            raise ValueError("Invalid artifact ID")
        target = self.root / artifact_id
        if target.resolve() != target or self.root not in target.parents:
            raise ValueError("Artifact storage boundary violated")
        return target

    async def write(self, artifact_id: str, files: dict[str, bytes]) -> None:
        directory = self.directory(artifact_id)

        def save() -> None:
            directory.mkdir(parents=True, exist_ok=False)
            for name, data in files.items():
                if PurePosixPath(name).name != name or "\\" in name:
                    raise ValueError("Invalid artifact filename")
                with (directory / name).open("xb") as output:
                    output.write(data)

        await asyncio.to_thread(save)

    def file(self, artifact_id: str, name: str) -> Path:
        directory = self.directory(artifact_id)
        target = directory / name
        if (
            target.parent != directory
            or "\\" in name
            or target.resolve() != target
            or not target.is_file()
            or target.is_symlink()
        ):
            raise ControlError(404, "artifact_not_found", "文件不存在或已清理。")
        return target

    async def remove(self, artifact_id: str) -> None:
        directory = self.directory(artifact_id)
        if directory.exists():
            await asyncio.to_thread(shutil.rmtree, directory)
