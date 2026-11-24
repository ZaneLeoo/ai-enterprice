"""Plugin-free Chinese + intact-code lexical tokenization for PostgreSQL tsvector GIN search.

Uses ``jieba`` (MIT) for Chinese word segmentation while preserving exact alphanumeric/code tokens
(e.g. ``ERR-409``, ``SP-FL40U``, ``ACC-2026-11-8842``, ``AC37-HT``, ``F2-A073``) as atomic lexemes
in PostgreSQL ``tsvector`` without requiring any database extension.
"""

from __future__ import annotations

import logging
import math
import re
import warnings
from collections import Counter
from typing import Any, TypedDict

with warnings.catch_warnings():
    warnings.filterwarnings("ignore", category=SyntaxWarning)
    import jieba  # pyright: ignore[reportMissingTypeStubs]

_jieba: Any = jieba
_jieba.setLogLevel(logging.WARNING)


class _InMemoryTokenizer(_jieba.Tokenizer):  # type: ignore[misc]
    """Build jieba's prefix dictionary strictly in memory (safe for read-only containers)."""

    def initialize(self, dictionary: str | None = None) -> None:
        if dictionary:
            self.dictionary = dictionary
            self.initialized = False
        with self.lock:
            if self.initialized:
                return
            self.FREQ, self.total = self.gen_pfdict(self.get_dict_file())
            self.initialized = True


_TOKENIZER: Any = _InMemoryTokenizer()


class KeywordTerm(TypedDict):
    term: str
    weight: float
    lexeme_query: str
    pattern: str | None


STOP_TERMS = frozenset(
    {
        "的",
        "了",
        "和",
        "是",
        "在",
        "与",
        "及",
        "或",
        "由",
        "请",
        "查询",
        "什么",
        "如何",
        "进行",
        "可以",
        "需要",
        "以及",
        "一个",
        "相关",
        "怎么",
        "多少",
        "哪些",
        "是否",
        "这个",
        "那个",
        "我们",
        "你们",
        "他们",
        "the",
        "and",
        "or",
        "is",
        "to",
        "of",
        "a",
        "an",
        "in",
        "for",
        "on",
        "with",
    }
)

_CODE_OR_CJK_RE = re.compile(
    r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|[a-z0-9]+(?:[-_./][a-z0-9]+)*|[\u3400-\u9fff]+"
)
_COMMA_NUMBER_RE = re.compile(r"^\d{1,3}(?:,\d{3})+(?:\.\d+)?$")


def _quote_tsquery_lexeme(token: str) -> str:
    escaped = token.replace("\\", "\\\\").replace("'", "''")
    return f"'{escaped}'"


def _jieba_cut_search(segment: str) -> list[str]:
    cut_fn: Any = _TOKENIZER.cut_for_search
    return [str(tok).strip() for tok in cut_fn(segment) if str(tok).strip()]


def _extract_prose_and_codes(text: str) -> tuple[list[str], list[str]]:
    """Split text into Chinese prose tokens (via jieba) and intact ASCII/code tokens."""
    prose: list[str] = []
    codes: list[str] = []
    for match in _CODE_OR_CJK_RE.finditer(text.casefold()):
        word = match.group()
        if _COMMA_NUMBER_RE.match(word):
            normalized_num = word.replace(",", "")
            codes.append(normalized_num)
            if "." in normalized_num:
                integer_part = normalized_num.split(".", 1)[0]
                if integer_part:
                    codes.append(integer_part)
            continue
        if word.isascii():
            if word in STOP_TERMS:
                continue
            codes.append(word)
            continue
        # Chinese run: use jieba search-mode segmentation so compound words and sub-words match.
        cut_tokens = [tok for tok in _jieba_cut_search(word) if tok not in STOP_TERMS]
        if cut_tokens:
            prose.extend(cut_tokens)
        elif word not in STOP_TERMS:
            prose.append(word)
    return prose, codes


def build_search_tokens(content: str, heading: str = "") -> tuple[str, str, list[str]]:
    """Return ``(heading_prose, body_prose, intact_code_lexemes)`` for PostgreSQL ``search_tsv``.

    - ``heading_prose`` -> ``setweight(to_tsvector('simple', heading_prose), 'A')``
    - ``body_prose``    -> ``setweight(to_tsvector('simple', body_prose), 'C')``
    - ``intact_codes``  -> ``array_to_tsvector(intact_codes)`` (keeps ``-``, ``.``, ``/``, ``_`` atomic)
    """
    heading_prose, heading_codes = _extract_prose_and_codes(heading) if heading else ([], [])
    body_prose, body_codes = _extract_prose_and_codes(content)
    # Deduplicate atomic code lexemes while preserving deterministic order; cap to keep GIN compact.
    intact_codes = list(dict.fromkeys([*heading_codes, *body_codes]))[:512]
    return " ".join(heading_prose), " ".join(body_prose), intact_codes


def _tokens(text: str) -> list[str]:
    prose, codes = _extract_prose_and_codes(text)
    return [*codes, *prose]


def extract_keywords(texts: list[str], limit: int = 10) -> list[list[str]]:
    """Document-local TF/IDF; intact identifiers outrank prose. No external model I/O."""
    counts = [Counter(_tokens(text)) for text in texts]
    frequencies = Counter(term for count in counts for term in count)
    result: list[list[str]] = []
    for count in counts:

        def score(term: str, count: Counter[str] = count) -> float:
            boost = 4 if term.isascii() and any(ch.isdigit() for ch in term) else 1
            return (
                boost
                * (1 + math.log(count[term]))
                * (1 + math.log((1 + len(texts)) / (1 + frequencies[term])))
            )

        result.append(sorted(count, key=lambda term: (-score(term), term))[:limit])
    return result


def keyword_terms(query: str) -> list[KeywordTerm]:
    """Build weighted lexical query terms using jieba + intact alphanumeric/code extraction.

    Weights:
    - Exact alphanumeric/hyphenated code tokens (e.g. ``ERR-409``, ``SP-FL40U``, ``0.21``): ``4.0``
    - Pure ASCII words (e.g. ``sla``, ``mes``, ``mpa``): ``2.0``
    - Chinese terms segmented by ``jieba.cut_for_search``: ``1.0``
    """
    terms: dict[str, KeywordTerm] = {}
    prose, codes = _extract_prose_and_codes(query)

    for code in codes:
        if code in terms:
            continue
        is_code = any(ch.isdigit() for ch in code) or any(sep in code for sep in "-_./")
        terms[code] = KeywordTerm(
            term=code,
            weight=4.0 if is_code else 2.0,
            lexeme_query=_quote_tsquery_lexeme(code),
            pattern=r"(^|[^a-z0-9_./-])" + re.escape(code) + r"($|[^a-z0-9_./-])",
        )
        if len(terms) >= 64:
            return list(terms.values())[:64]

    # Prefer multi-character Chinese words; fall back to single-char terms if query has none.
    multi_prose = [tok for tok in prose if len(tok) >= 2]
    chosen_prose = multi_prose if multi_prose else prose
    for word in chosen_prose:
        if word in terms or word in STOP_TERMS:
            continue
        terms[word] = KeywordTerm(
            term=word,
            weight=1.0,
            lexeme_query=_quote_tsquery_lexeme(word),
            pattern=None,
        )
        if len(terms) >= 64:
            break

    return list(terms.values())[:64]


def build_tsquery(terms: list[KeywordTerm]) -> str | None:
    """Build a safe OR-combined PostgreSQL ``::tsquery`` expression preserving atomic codes."""
    lexemes = [term["lexeme_query"] for term in terms if term.get("lexeme_query")]
    if not lexemes:
        return None
    return " | ".join(dict.fromkeys(lexemes))


__all__ = [
    "STOP_TERMS",
    "KeywordTerm",
    "build_search_tokens",
    "build_tsquery",
    "extract_keywords",
    "keyword_terms",
]
