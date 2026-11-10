"""Plugin-free lexical terms: Chinese bigrams and boundary-safe ASCII identifiers."""

import math
import re
from collections import Counter
from typing import TypedDict


class KeywordTerm(TypedDict):
    term: str
    weight: float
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
        "the",
        "and",
        "or",
        "is",
        "to",
        "of",
        "a",
        "an",
    }
)


def _tokens(text: str) -> list[str]:
    result: list[str] = []
    for match in re.finditer(r"[a-z0-9]+(?:[-_./][a-z0-9]+)*|[\u3400-\u9fff]+", text.casefold()):
        word = match.group()
        if word.isascii() or len(word) <= 2:
            result.append(word)
        else:
            result.extend(word[index : index + 2] for index in range(len(word) - 1))
    return [term for term in result if term not in STOP_TERMS]


def extract_keywords(texts: list[str], limit: int = 10) -> list[list[str]]:
    """Document-local TF/IDF; whole identifiers outrank prose. No external model I/O."""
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
    terms: dict[str, KeywordTerm] = {}
    # Codes are kept whole (including -, _, . and /); substrings cannot match a longer code.
    for match in re.finditer(r"[a-z0-9]+(?:[-_./][a-z0-9]+)*|[\u3400-\u9fff]+", query.casefold()):
        word = match.group()
        if word.isascii():
            terms[word] = KeywordTerm(
                term=word,
                weight=4.0,
                pattern=r"(^|[^a-z0-9_./-])" + re.escape(word) + r"($|[^a-z0-9_./-])",
            )
        elif len(word) <= 2:
            terms[word] = KeywordTerm(term=word, weight=1.0, pattern=None)
        else:
            # Bigrams tolerate Chinese prose without requiring a language-specific PG plugin.
            for index in range(len(word) - 1):
                term = word[index : index + 2]
                terms[term] = KeywordTerm(term=term, weight=1.0, pattern=None)
        if len(terms) >= 64:
            break
    return list(terms.values())[:64]
