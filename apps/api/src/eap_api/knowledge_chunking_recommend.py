"""AI-assisted general chunking parameter recommendation with 1ms structural diagnostics.

Analyzes full-document Markdown metrics locally, skips cover/TOC regions to sample
front/middle/end segments (keeping prompt compact), calls an enabled inference model
with thinking disabled and SSRF checks, and strictly validates/clamps the returned
general chunking parameters without ever mutating document content.
"""

from __future__ import annotations

import json
import logging
import math
import re
from typing import Any, cast

import httpx
from pydantic import BaseModel, ConfigDict, Field

from eap_api.config import Settings
from eap_api.control_db import Conn, fetch_all, fetch_one
from eap_api.control_errors import ControlError
from eap_api.control_models import ModelConfig, read_system_default_models
from eap_api.document_parsing.scanned_pdf import strip_markdown_fences
from eap_api.document_parsing.vision import (
    extract_choice_text,
    is_thinking_extra_error,
    thinking_extra_fields,
    validate_provider_url,
)
from eap_api.knowledge_config import ChunkingConfig
from eap_api.secret_vault import unseal

logger = logging.getLogger("eap.knowledge.chunking_recommend")

MAX_HEADINGS_IN_DIAGNOSTICS = 30
DEFAULT_SEGMENT_CHARS = 600
SHORT_DOCUMENT_THRESHOLD = 2100
RECOMMENDATION_MAX_TOKENS = 512

_ATX_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_FENCE_RE = re.compile(r"^\s*(?:```|~~~)")
_TABLE_SEP_RE = re.compile(r"^\s*\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)+(?:\s*\|)?\s*$")
_HR_RE = re.compile(r"^\s*(?:-{3,}|={3,}|\*{3,}|_{3,})\s*$")
_FAQ_MARKER_RE = re.compile(
    r"(?:^|\n)\s*(?:Q\s*[:：]|A\s*[:：]|问\s*[:：]|答\s*[:：]|问题\s*\d*\s*[:：])",
    re.IGNORECASE,
)
_ARTICLE_CLAUSE_RE = re.compile(
    r"(?:^|\n)\s*(?:#{1,6}\s*)?第[一二三四五六七八九十百千0-9]+[条章节款]"
)
_URL_OR_EMAIL_RE = re.compile(
    r"https?://[^\s)>\]\"']+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"
)
_TOC_TITLE_RE = re.compile(
    r"^\s*(?:#{1,6}\s*)?(?:目\s*录|contents|table\s+of\s+contents)\s*$", re.IGNORECASE
)
_TOC_LEADER_RE = re.compile(r".*(?:\.{2,}|…{1,}|·{2,}|-{3,}|\s{3,})\s*\d{1,4}\s*$")
_TOC_NUMBERED_PAGE_RE = re.compile(
    r"^\s*(?:\d+(?:\.\d+)*|第[一二三四五六七八九十百千0-9]+[章节])\s+\S+.*\s+\d{1,4}\s*$"
)


class ChunkingHeadingItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    level: int = Field(ge=1, le=6)
    text: str


class ChunkingDocumentMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")
    total_chars: int = Field(ge=0)
    heading_count: int = Field(ge=0)
    headings: list[ChunkingHeadingItem] = Field(default_factory=lambda: list[ChunkingHeadingItem]())
    section_count: int = Field(ge=0)
    section_median_chars: int = Field(ge=0)
    section_p90_chars: int = Field(ge=0)
    double_newline_count: int = Field(ge=0)
    single_newline_count: int = Field(ge=0)
    double_to_single_newline_ratio: float = Field(ge=0)
    table_count: int = Field(ge=0)
    table_char_ratio: float = Field(ge=0, le=1)
    max_table_chars: int = Field(ge=0)
    faq_marker_count: int = Field(ge=0)
    article_clause_count: int = Field(ge=0)
    hr_separator_count: int = Field(ge=0)
    url_or_email_count: int = Field(ge=0)


class ChunkingRecommendationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    markdown: str | None = Field(default=None, max_length=2_000_000)
    model_id: str | None = Field(default=None, min_length=1, max_length=256)


class ChunkingRecommendationView(BaseModel):
    model_config = ConfigDict(extra="forbid")
    document_type: str
    reason: str
    chunking_config: ChunkingConfig
    model_name: str
    metrics: ChunkingDocumentMetrics


def _normalize_newlines(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _quantile_int(values: list[int], q: float) -> int:
    if not values:
        return 0
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, math.ceil(len(ordered) * q) - 1))
    return ordered[index]


def _median_int(values: list[int]) -> int:
    if not values:
        return 0
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2 == 1:
        return ordered[mid]
    return round((ordered[mid - 1] + ordered[mid]) / 2)


def analyze_document_structure(markdown: str) -> ChunkingDocumentMetrics:
    """Compute fast (~1ms) full-document structural diagnostics over Markdown text."""
    normalized = _normalize_newlines(markdown)
    total_chars = len(normalized)
    lines = normalized.split("\n")

    headings: list[ChunkingHeadingItem] = []
    heading_count = 0
    section_lengths: list[int] = []
    current_section_chars = 0

    table_count = 0
    table_total_chars = 0
    max_table_chars = 0
    hr_separator_count = 0

    in_fence = False
    index = 0
    n_lines = len(lines)
    while index < n_lines:
        line = lines[index]
        if _FENCE_RE.match(line):
            in_fence = not in_fence
            current_section_chars += len(line) + 1
            index += 1
            continue

        if not in_fence:
            heading_match = _ATX_HEADING_RE.match(line)
            if heading_match:
                if current_section_chars > 0:
                    section_lengths.append(current_section_chars)
                heading_count += 1
                if len(headings) < MAX_HEADINGS_IN_DIAGNOSTICS:
                    headings.append(
                        ChunkingHeadingItem(
                            level=len(heading_match.group(1)),
                            text=heading_match.group(2).strip()[:120],
                        )
                    )
                current_section_chars = len(line)
                index += 1
                continue

            # Detect GFM Markdown tables (header line with | followed by separator row).
            if (
                "|" in line
                and index + 1 < n_lines
                and _TABLE_SEP_RE.match(lines[index + 1]) is not None
            ):
                table_lines = [line, lines[index + 1]]
                cursor = index + 2
                while cursor < n_lines and "|" in lines[cursor] and lines[cursor].strip():
                    table_lines.append(lines[cursor])
                    cursor += 1
                table_chars = sum(len(item) for item in table_lines) + max(0, len(table_lines) - 1)
                table_count += 1
                table_total_chars += table_chars
                max_table_chars = max(max_table_chars, table_chars)
                current_section_chars += table_chars + 1
                index = cursor
                continue

            if _HR_RE.match(line):
                hr_separator_count += 1

        if line.strip():
            current_section_chars += len(line) + 1
        index += 1

    if current_section_chars > 0:
        section_lengths.append(current_section_chars)

    double_newline_count = len(re.findall(r"\n{2,}", normalized))
    single_newline_count = len(re.findall(r"(?<!\n)\n(?!\n)", normalized))
    ratio = round(double_newline_count / max(single_newline_count, 1), 3)
    table_ratio = round(min(1.0, table_total_chars / max(total_chars, 1)), 3)

    return ChunkingDocumentMetrics(
        total_chars=total_chars,
        heading_count=heading_count,
        headings=headings,
        section_count=len(section_lengths),
        section_median_chars=_median_int(section_lengths),
        section_p90_chars=_quantile_int(section_lengths, 0.9),
        double_newline_count=double_newline_count,
        single_newline_count=single_newline_count,
        double_to_single_newline_ratio=ratio,
        table_count=table_count,
        table_char_ratio=table_ratio,
        max_table_chars=max_table_chars,
        faq_marker_count=len(_FAQ_MARKER_RE.findall(normalized)),
        article_clause_count=len(_ARTICLE_CLAUSE_RE.findall(normalized)),
        hr_separator_count=hr_separator_count,
        url_or_email_count=len(_URL_OR_EMAIL_RE.findall(normalized)),
    )


def _is_toc_line(line: str) -> bool:
    stripped = line.strip()
    if not stripped or "|" in stripped:
        return False
    return bool(_TOC_LEADER_RE.match(stripped) or _TOC_NUMBERED_PAGE_RE.match(stripped))


def _skip_front_toc(text: str) -> str:
    """Skip leading cover/TOC lines when a clear TOC cluster exists in the front portion."""
    lines = text.split("\n")
    if len(lines) < 8:
        return text

    scan_limit = min(len(lines), max(24, int(len(lines) * 0.4)), 140)
    toc_indices = [idx for idx in range(scan_limit) if _is_toc_line(lines[idx])]
    toc_heading_idx = next(
        (idx for idx in range(scan_limit) if _TOC_TITLE_RE.match(lines[idx])),
        None,
    )
    if len(toc_indices) < 3 and not (toc_heading_idx is not None and len(toc_indices) >= 2):
        return text

    last_toc_idx = toc_indices[-1]
    cut_idx = last_toc_idx + 1
    while cut_idx < len(lines) and not lines[cut_idx].strip():
        cut_idx += 1
    if cut_idx >= len(lines):
        return text

    remaining = "\n".join(lines[cut_idx:]).strip()
    # Guardrail: never strip so aggressively that most of the document disappears.
    if len(remaining) < 400 or len(remaining) < int(len(text) * 0.45):
        return text
    return remaining


def _slice_around_anchor(text: str, anchor: float, window_chars: int) -> str:
    length = len(text)
    if length <= window_chars:
        return text.strip()
    center = int(length * anchor)
    start = max(0, min(length - window_chars, center - window_chars // 2))
    end = min(length, start + window_chars)

    if start > 0:
        nl = text.find("\n", start, min(length, start + 60))
        if nl != -1 and nl + 1 < end - 120:
            start = nl + 1
    if end < length:
        nl = text.rfind("\n", max(start + 120, end - 60), end)
        if nl != -1:
            end = nl
    return text[start:end].strip()


def sample_document_segments(
    markdown: str, *, segment_chars: int = DEFAULT_SEGMENT_CHARS
) -> list[tuple[str, str]]:
    """Sample front (15%), middle (50%), and end (85%) body segments after skipping TOC."""
    normalized = _normalize_newlines(markdown).strip()
    if not normalized:
        return []
    body = _skip_front_toc(normalized)
    if len(body) <= max(SHORT_DOCUMENT_THRESHOLD, segment_chars * 3 + 300):
        return [("全文", body)]
    return [
        ("前段 (约15%)", _slice_around_anchor(body, 0.15, segment_chars)),
        ("中段 (约50%)", _slice_around_anchor(body, 0.50, segment_chars)),
        ("后段 (约85%)", _slice_around_anchor(body, 0.85, segment_chars)),
    ]


def build_recommendation_messages(
    *, title: str, metrics: ChunkingDocumentMetrics, segments: list[tuple[str, str]]
) -> list[dict[str, str]]:
    heading_lines = (
        "\n".join(f"{'#' * item.level} {item.text}" for item in metrics.headings[:25])
        or "（无 Markdown 标题）"
    )
    segment_blocks = "\n\n".join(f"【{label}】\n{snippet}" for label, snippet in segments)
    metrics_summary = (
        f"- 文档标题：{title}\n"
        f"- 总字符数：{metrics.total_chars}\n"
        f"- ATX 标题数：{metrics.heading_count}；小节数：{metrics.section_count}；"
        f"小节长度中位数：{metrics.section_median_chars} 字符，P90：{metrics.section_p90_chars} 字符\n"
        f"- 空行(\\n\\n)数：{metrics.double_newline_count}，单换行(\\n)数：{metrics.single_newline_count}，"
        f"比值：{metrics.double_to_single_newline_ratio}\n"
        f"- Markdown 表格数：{metrics.table_count}，表格字符占比：{metrics.table_char_ratio:.1%}，"
        f"最大单表字符数：{metrics.max_table_chars}\n"
        f"- 特征计数：FAQ问答标记={metrics.faq_marker_count}，条款编号(第X条/章)={metrics.article_clause_count}，"
        f"水平分隔线={metrics.hr_separator_count}，URL/邮箱={metrics.url_or_email_count}"
    )

    system_prompt = (
        "你是企业知识库 RAG 文档切片调优专家。请根据全篇结构诊断指标与抽样正文，"
        "为 EAP 通用分段器（general 模式）推荐最合适的切片参数。\n"
        "EAP 通用分段器规则：\n"
        "1. 自动识别并保护 Markdown 标题层级；独立 Markdown 表格会保持完整，超过分段最大长度的超大表格会自动按行切分并重复表头。\n"
        "2. 分段标识符为 `\\n\\n` 或 `\\n` 时，会按段落切分并在不超过最大长度时自动合并相邻短段；"
        "若设为非空白自定义分隔符（如 `---`、`\\n### `、`。`）则执行严格硬切分。\n"
        "3. 参数合法区间：max_chunk_chars ∈ [100, 4000]，chunk_overlap ∈ [0, min(1000, max_chunk_chars // 2)]，"
        "remove_extra_spaces / remove_urls_emails 为布尔值。\n"
        "4. 调优参考：\n"
        "   - 规章制度/条款类：小节紧凑、按条款检索，通常 500–800 字符、重叠 60–100、分隔符 `\\n\\n`。\n"
        "   - 设备运维手册/技术规范（含参数表、故障步骤、图注）：需保持步骤与中等表格完整，通常 800–1400 字符、重叠 80–150、分隔符 `\\n\\n`。\n"
        "   - 表格台账/验收清单（表格占比高）：优先保证表格语义完整，通常 800–1500 字符、重叠 0–80、分隔符 `\\n\\n`。\n"
        "   - FAQ 问答：每组问答尽量独立成块，通常 300–600 字符、重叠 0–60。\n"
        "   - 仅当 URL/邮箱属于无价值噪声时将 remove_urls_emails 设为 true；若为售后邮箱/服务网址等业务信息则设为 false。\n"
        "严格输出单个合法 JSON 对象，不要输出任何额外解释或代码块以外的文字：\n"
        '{"document_type":"简短文档类型(2-10字)","reason":"一句话中文推荐理由(<=80字)",'
        '"separator":"\\n\\n","max_chunk_chars":800,"chunk_overlap":100,'
        '"remove_extra_spaces":true,"remove_urls_emails":false}'
    )
    user_prompt = (
        f"## 全篇结构诊断\n{metrics_summary}\n\n"
        f"## 标题骨架（最多前25条）\n{heading_lines}\n\n"
        f"## 正文抽样（已尽量跳过封面与目录）\n{segment_blocks}"
    )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]


def _parse_json_object(raw_text: str) -> dict[str, Any]:
    cleaned = strip_markdown_fences(raw_text).strip()
    candidates = [cleaned]
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        candidates.append(cleaned[start : end + 1])
    for candidate in candidates:
        try:
            parsed: Any = json.loads(candidate)
        except ValueError:
            continue
        if isinstance(parsed, dict):
            return cast(dict[str, Any], parsed)
    raise ControlError(502, "knowledge_recommendation_failed", "AI 切片推荐返回格式异常，请重试。")


def _normalize_separator(raw: Any) -> str:
    if not isinstance(raw, str):
        return "\n\n"
    value = raw.replace("\x00", "")
    # Handle models that double-escape "\\n\\n" inside JSON strings.
    if "\\n" in value or "\\t" in value or "\\r" in value:
        value = value.replace("\\r\\n", "\n").replace("\\n", "\n").replace("\\t", "\t")
    if not value or len(value) > 32:
        return "\n\n"
    return value


def _coerce_int(raw: Any, default: int) -> int:
    if isinstance(raw, bool):
        return default
    if isinstance(raw, (int, float)) and math.isfinite(raw):
        return round(raw)
    if isinstance(raw, str):
        match = re.search(r"-?\d+", raw.strip())
        if match:
            return int(match.group(0))
    return default


def _coerce_bool(raw: Any, default: bool) -> bool:
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, str):
        lowered = raw.strip().lower()
        if lowered in {"true", "1", "yes"}:
            return True
        if lowered in {"false", "0", "no"}:
            return False
    return default


def sanitize_recommendation(raw: dict[str, Any]) -> tuple[str, str, ChunkingConfig]:
    """Validate and strictly clamp untrusted LLM output to safe general chunking bounds."""
    doc_type = str(raw.get("document_type") or "").strip()[:30] or "通用文档"
    reason = (
        str(raw.get("reason") or "").strip().replace("\n", " ")[:160]
        or "已结合全篇标题层级、表格占比与段落长度分布生成通用分段参数建议。"
    )
    max_chunk_chars = max(100, min(4000, _coerce_int(raw.get("max_chunk_chars"), 800)))
    overlap_cap = min(1000, max_chunk_chars // 2)
    chunk_overlap = max(0, min(overlap_cap, _coerce_int(raw.get("chunk_overlap"), 100)))
    separator = _normalize_separator(raw.get("separator"))
    remove_extra_spaces = _coerce_bool(raw.get("remove_extra_spaces"), True)
    remove_urls_emails = _coerce_bool(raw.get("remove_urls_emails"), False)

    config = ChunkingConfig(
        mode="general",
        separator=separator,
        max_chunk_chars=max_chunk_chars,
        chunk_overlap=chunk_overlap,
        remove_extra_spaces=remove_extra_spaces,
        remove_urls_emails=remove_urls_emails,
    )
    return doc_type, reason, config


async def resolve_recommendation_model(
    conn: Conn, settings: Settings, model_id: str | None = None
) -> tuple[dict[str, Any], str]:
    """Resolve an enabled inference model for AI chunking recommendation."""
    if model_id:
        row = await fetch_one(
            conn,
            "SELECT m.id, m.display_name, m.enabled, v.config, v.encrypted_key "
            "FROM control_models m "
            "JOIN control_model_versions v ON v.model_id=m.id AND v.version=m.current_version "
            "WHERE m.id=%s",
            (model_id,),
        )
        if not row or not row["enabled"]:
            raise ControlError(
                422,
                "knowledge_recommendation_model_unavailable",
                "指定的推理模型不存在或已停用，请在模型管理中检查后重试。",
            )
        cfg = ModelConfig.model_validate(row["config"])
        if cfg.purpose != "inference":
            raise ControlError(
                422,
                "knowledge_recommendation_model_unavailable",
                "AI 切片推荐需要使用对话/推理用途的模型。",
            )
        runtime = cfg.runtime_settings(unseal(settings, row["encrypted_key"]), settings)
        return _provider_payload(runtime), str(row["display_name"] or runtime.name)

    defaults = await read_system_default_models(conn)
    candidate_ids: list[str] = [defaults.llm] if defaults.llm else []

    if candidate_ids:
        row = await fetch_one(
            conn,
            "SELECT m.id, m.display_name, m.enabled, v.config, v.encrypted_key "
            "FROM control_models m "
            "JOIN control_model_versions v ON v.model_id=m.id AND v.version=m.current_version "
            "WHERE m.id=%s AND m.enabled=true",
            (candidate_ids[0],),
        )
        if row:
            cfg = ModelConfig.model_validate(row["config"])
            if cfg.purpose == "inference":
                runtime = cfg.runtime_settings(unseal(settings, row["encrypted_key"]), settings)
                return _provider_payload(runtime), str(row["display_name"] or runtime.name)

    rows = await fetch_all(
        conn,
        "SELECT m.id, m.display_name, m.enabled, v.config, v.encrypted_key "
        "FROM control_models m "
        "JOIN control_model_versions v ON v.model_id=m.id AND v.version=m.current_version "
        "WHERE m.enabled=true ORDER BY m.updated_at DESC, m.display_name ASC",
    )
    for row in rows:
        cfg = ModelConfig.model_validate(row["config"])
        if cfg.purpose != "inference":
            continue
        runtime = cfg.runtime_settings(unseal(settings, row["encrypted_key"]), settings)
        return _provider_payload(runtime), str(row["display_name"] or runtime.name)

    raise ControlError(
        422,
        "knowledge_recommendation_model_unavailable",
        "当前暂无可用的推理模型，请先在模型管理中启用至少一个对话/推理模型。",
    )


def _provider_payload(runtime: Any) -> dict[str, Any]:
    return {
        "base_url": str(runtime.base_url).rstrip("/"),
        "model": runtime.name,
        "api_key": runtime.api_key.get_secret_value(),
        "provider": runtime.resolved_provider,
        "thinking": False,
        "disable_thinking": True,
        "timeout_seconds": runtime.timeout_seconds,
    }


async def _call_recommendation_llm(
    settings: Settings,
    provider_config: dict[str, Any],
    messages: list[dict[str, str]],
) -> str:
    base_url = validate_provider_url(str(provider_config["base_url"]), settings)
    endpoint = f"{base_url}/chat/completions"
    api_key = str(provider_config["api_key"])
    timeout = httpx.Timeout(
        min(max(float(provider_config.get("timeout_seconds") or 30), 20.0), 45.0),
        connect=10.0,
    )
    payload: dict[str, Any] = {
        "model": str(provider_config["model"]),
        "messages": messages,
        "temperature": 0,
        "max_tokens": RECOMMENDATION_MAX_TOKENS,
    }
    extra_fields = thinking_extra_fields(provider_config)
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}

    try:
        async with httpx.AsyncClient(
            timeout=timeout, follow_redirects=False, trust_env=False
        ) as client:
            request_body = {**payload, **extra_fields} if extra_fields else payload
            response = await client.post(endpoint, headers=headers, json=request_body)
            if (
                response.status_code == 400
                and extra_fields
                and is_thinking_extra_error(response.text, extra_fields)
            ):
                logger.warning(
                    "chunking_recommend.thinking_param_rejected_retrying model=%s",
                    payload["model"],
                )
                response = await client.post(endpoint, headers=headers, json=payload)
    except httpx.TimeoutException:
        raise ControlError(
            502, "knowledge_recommendation_failed", "AI 切片推荐请求超时，请稍后重试。"
        ) from None
    except httpx.HTTPError:
        raise ControlError(
            502, "knowledge_recommendation_failed", "AI 切片推荐服务连接失败，请检查推理模型配置。"
        ) from None

    if not response.is_success:
        raise ControlError(
            502,
            "knowledge_recommendation_failed",
            "推理模型返回异常，请检查模型额度与可用性后重试。",
        )

    try:
        body = cast(dict[str, Any], response.json())
    except ValueError:
        raise ControlError(
            502, "knowledge_recommendation_failed", "AI 切片推荐返回非 JSON 响应，请重试。"
        ) from None

    choices = body.get("choices")
    if not isinstance(choices, list) or not choices:
        raise ControlError(502, "knowledge_recommendation_failed", "推理模型返回空结果，请重试。")
    text = extract_choice_text(cast(dict[str, Any], choices[0]))
    if not text:
        raise ControlError(
            502, "knowledge_recommendation_failed", "推理模型未返回推荐内容，请重试。"
        )
    return text


async def recommend_chunking(
    settings: Settings,
    provider_config: dict[str, Any],
    *,
    model_name: str,
    title: str,
    markdown: str,
) -> ChunkingRecommendationView:
    """Run local structural analysis + stratified sampling + LLM recommendation."""
    metrics = analyze_document_structure(markdown)
    segments = sample_document_segments(markdown)
    messages = build_recommendation_messages(title=title, metrics=metrics, segments=segments)
    raw_text = await _call_recommendation_llm(settings, provider_config, messages)
    parsed = _parse_json_object(raw_text)
    document_type, reason, chunking_config = sanitize_recommendation(parsed)
    return ChunkingRecommendationView(
        document_type=document_type,
        reason=reason,
        chunking_config=chunking_config,
        model_name=model_name,
        metrics=metrics,
    )
