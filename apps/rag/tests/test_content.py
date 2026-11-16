import pytest

from eap_rag.content import Element, markdown_table, split_elements


def test_long_table_preserves_rows_headers_and_source() -> None:
    rows = [["部件", "维修项目"]] + [[f"OR-{index}", "检查密封" * 12] for index in range(12)]
    table = Element(
        id="table-1",
        kind="table",
        content=markdown_table(rows),
        rows=rows,
        pages=[7, 8],
        heading="维修续表",
    )
    chunks = split_elements([table], max_chars=200)
    assert len(chunks) > 1
    assert all(chunk.content.startswith("| 部件 | 维修项目 |") for chunk in chunks)
    assert all(chunk.pages == [7, 8] and chunk.element_ids == ["table-1"] for chunk in chunks)
    assert (
        sum(chunk.content.count(f"| OR-{index} |") for chunk in chunks for index in range(12)) == 12
    )


def test_headings_and_images_keep_separate_source_boundaries() -> None:
    elements = [
        Element(id="a", kind="text", content="安装说明", heading="安装"),
        Element(id="b", kind="text", content="维修说明", heading="维修"),
        Element(id="c", kind="image", content="急停按钮在右侧", pages=[3], asset_id="photo"),
    ]
    chunks = split_elements(elements)
    assert len(chunks) == 3
    assert chunks[-1].asset_ids == ["photo"]
    assert chunks[-1].content == "急停按钮在右侧"


def test_empty_or_unbounded_chunk_counts_fail_explicitly() -> None:
    with pytest.raises(ValueError):
        split_elements([])
    with pytest.raises(ValueError):
        split_elements(
            [Element(id=f"e-{index}", kind="image", content="图片") for index in range(4001)]
        )
