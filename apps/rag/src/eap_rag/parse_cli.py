"""Run CPU parsing in a child process so model memory is released afterward."""

import json
import os
import sys
from pathlib import Path
from typing import Any

from eap_rag.content import Element, markdown_table

os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("DOCLING_NUM_THREADS", "2")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


def _table_descendant_refs(document: Any, table_cls: type[Any]) -> set[str]:
    """Collect self_refs of items nested beneath any TableItem (directly or via groups)."""
    parent_of: dict[str, str] = {}
    table_refs: set[str] = set()
    for item, _ in document.iterate_items(with_groups=True):
        ref = getattr(item, "self_ref", None)
        if not isinstance(ref, str):
            continue
        if isinstance(item, table_cls):
            table_refs.add(ref)
        parent = getattr(item, "parent", None)
        cref = getattr(parent, "cref", None)
        if isinstance(cref, str):
            parent_of[ref] = cref
    nested: set[str] = set()
    for ref in parent_of:
        if ref in table_refs:
            continue
        cursor: str | None = parent_of.get(ref)
        seen: set[str] = set()
        while cursor and cursor not in seen:
            if cursor in table_refs:
                nested.add(ref)
                break
            seen.add(cursor)
            cursor = parent_of.get(cursor)
    return nested


def parse(source: Path, destination: Path, media_type: str) -> None:
    from docling.datamodel.accelerator_options import AcceleratorDevice, AcceleratorOptions
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import (
        PdfPipelineOptions,
        RapidOcrOptions,
        TableFormerMode,
        TableStructureOptions,
    )
    from docling.document_converter import DocumentConverter, PdfFormatOption
    from docling_core.types.doc.base import ImageRefMode
    from docling_core.types.doc.items.node import DocItem
    from docling_core.types.doc.items.picture.picture import PictureItem
    from docling_core.types.doc.items.table.table import TableItem

    destination.mkdir(parents=True, exist_ok=True)
    elements: list[Element] = []
    assets: list[dict[str, object]] = []
    if media_type in {"text/plain", "text/markdown"}:
        text = source.read_text(encoding="utf-8-sig")
        heading = ""
        for index, paragraph in enumerate(text.replace("\r\n", "\n").split("\n\n")):
            if not paragraph.strip():
                continue
            if paragraph.lstrip().startswith("#"):
                heading = paragraph.splitlines()[0].lstrip("# ").strip()
            elements.append(
                Element(id=f"e-{index}", kind="text", content=paragraph, heading=heading)
            )
        raw = {"format": media_type, "text": text}
        pages = None
    else:
        options = PdfPipelineOptions()
        options.accelerator_options = AcceleratorOptions(
            device=AcceleratorDevice.CPU, num_threads=2
        )
        options.ocr_options = RapidOcrOptions(backend="onnxruntime")
        options.table_structure_options = TableStructureOptions(mode=TableFormerMode.ACCURATE)
        options.generate_picture_images = True
        options.generate_page_images = False
        options.images_scale = 1.5
        options.ocr_batch_size = options.layout_batch_size = options.table_batch_size = 1
        options.queue_max_size = 2
        converter = DocumentConverter(
            format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=options)}
        )
        document = converter.convert(source).document
        document.save_as_json(destination / "docling.json", image_mode=ImageRefMode.PLACEHOLDER)
        raw = json.loads((destination / "docling.json").read_text(encoding="utf-8"))
        heading = ""
        table_descendants = _table_descendant_refs(document, TableItem)
        for index, (item, _) in enumerate(document.iterate_items()):
            if not isinstance(item, DocItem):
                continue
            if getattr(item, "self_ref", None) in table_descendants:
                continue
            label = str(item.label.value)
            item_pages = sorted({prov.page_no for prov in item.prov})
            element = Element(
                id=f"e-{index}",
                kind="text",
                content="",
                pages=item_pages,
                heading=heading,
                positions=[prov.model_dump(mode="json") for prov in item.prov],
                source_ref=item.self_ref,
            )
            if isinstance(item, TableItem):
                rows = [[str(cell.text) for cell in row] for row in item.data.grid]
                element.kind = "table"
                element.rows = rows
                element.content = (
                    markdown_table(rows) if rows else item.export_to_markdown(document)
                )
                element.heading = heading
            elif isinstance(item, PictureItem):
                image = item.get_image(document)
                if image is None:
                    continue
                asset_id = f"image-{index}"
                filename = asset_id + ".png"
                image.save(destination / filename)
                element.kind = "image"
                element.asset_id = asset_id
                element.content = item.caption_text(document) or "文档图片"
                assets.append(
                    {
                        "id": asset_id,
                        "filename": filename,
                        "media_type": "image/png",
                        "pages": item_pages,
                    }
                )
            else:
                element.content = str(getattr(item, "text", ""))
                if label in {"title", "section_header"}:
                    element.content = ("# " if label == "title" else "## ") + element.content
                    heading = element.content
                    element.heading = heading
            if element.content.strip():
                elements.append(element)
        pages = len(document.pages) or None
    if sum(len(element.content) for element in elements) > 2_000_000:
        raise ValueError("文档解析结果超过大小限制。")
    result = {
        "elements": [element.model_dump() for element in elements],
        "assets": assets,
        "page_count": pages,
        "parser": "docling-2.150.1",
    }
    if media_type in {"text/plain", "text/markdown"}:
        result["markdown"] = text
    (destination / "raw.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
    (destination / "parsed.json").write_text(
        json.dumps(result, ensure_ascii=False), encoding="utf-8"
    )


if __name__ == "__main__":
    parse(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
