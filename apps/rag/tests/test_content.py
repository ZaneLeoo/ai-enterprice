from eap_rag.content import markdown_table


def test_parser_renders_rows_and_escapes_markdown_table_cells() -> None:
    table = markdown_table([["部件", "维修项目"], ["OR-1", "检查 A|B\n密封"]])
    assert table == "| 部件 | 维修项目 |\n| --- | --- |\n| OR-1 | 检查 A\\|B 密封 |"
