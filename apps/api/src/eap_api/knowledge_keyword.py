"""Plugin-free lexical terms: Chinese bigrams and boundary-safe ASCII identifiers."""

import re
from typing import TypedDict


class KeywordTerm(TypedDict):
    term: str
    weight: float
    pattern: str | None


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
