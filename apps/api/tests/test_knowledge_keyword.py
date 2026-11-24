"""Unit tests for jieba Chinese segmentation and intact industrial-code lexical search."""

from eap_api.knowledge_keyword import (
    KeywordTerm,
    _quote_tsquery_lexeme,  # pyright: ignore[reportPrivateUsage]
    build_search_tokens,
    build_tsquery,
    keyword_terms,
)


def test_build_search_tokens_segments_chinese_and_preserves_intact_codes() -> None:
    heading = "主轴报警 ERR-409 排查"
    content = (
        "设备型号 SP-FL40U 在执行工单 ACC-2026-11-8842 时出现 AC37-HT 与 F2-A073 告警，"
        "合同金额 186,500.00 元需要立即复核。"
    )
    heading_prose, body_prose, intact_codes = build_search_tokens(content, heading)

    heading_words = heading_prose.split()
    body_words = body_prose.split()
    assert "主轴" in heading_words and "报警" in heading_words
    assert "设备" in body_words and "工单" in body_words and "合同" in body_words

    for expected_code in (
        "err-409",
        "sp-fl40u",
        "acc-2026-11-8842",
        "ac37-ht",
        "f2-a073",
        "186500.00",
        "186500",
    ):
        assert expected_code in intact_codes


def test_keyword_terms_assigns_expected_weights_to_codes_ascii_and_chinese() -> None:
    query = "查询 ERR-409 SP-FL40U ACC-2026-11-8842 AC37-HT F2-A073 186,500.00 sla mes 主轴温升"
    terms = keyword_terms(query)
    by_term = {item["term"]: item for item in terms}

    for code in (
        "err-409",
        "sp-fl40u",
        "acc-2026-11-8842",
        "ac37-ht",
        "f2-a073",
        "186500.00",
        "186500",
    ):
        assert code in by_term
        assert by_term[code]["weight"] == 4.0
        assert by_term[code]["lexeme_query"] == f"'{code}'"

    for ascii_word in ("sla", "mes"):
        assert ascii_word in by_term
        assert by_term[ascii_word]["weight"] == 2.0

    assert "主轴" in by_term
    assert by_term["主轴"]["weight"] == 1.0


def test_build_tsquery_safely_escapes_special_operators_and_quotes() -> None:
    adversarial = "ERR-409 | (SP-FL40U & !test) 'quoted' \\slash"
    terms = keyword_terms(adversarial)
    tsquery = build_tsquery(terms)
    assert tsquery is not None
    parts = tsquery.split(" | ")
    assert parts == ["'err-409'", "'sp-fl40u'", "'test'", "'quoted'", "'slash'"]
    assert not any(ch in tsquery for ch in ("&", "!", "(", ")", "\\"))

    quoted = _quote_tsquery_lexeme(r"a'b\c|&!()")
    assert quoted == r"'a''b\\c|&!()'"
    direct_terms = [
        KeywordTerm(term=r"a'b\c", weight=4.0, lexeme_query=quoted, pattern=None),
        KeywordTerm(term="err-409", weight=4.0, lexeme_query="'err-409'", pattern=None),
        KeywordTerm(term="dup", weight=4.0, lexeme_query="'err-409'", pattern=None),
    ]
    assert build_tsquery(direct_terms) == r"'a''b\\c|&!()' | 'err-409'"
    assert build_tsquery([]) is None
