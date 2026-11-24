"""Versioned knowledge settings shared by administration, indexing and MCP."""

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

SearchMethod = Literal["semantic", "full_text", "hybrid", "inverted_index"]
RerankingMode = Literal["weighted_score", "reranking_model"]
IndexingTechnique = Literal["high_quality", "economical"]

ENGINE_UPGRADE_NOTICE = "检索引擎已升级至 PostgreSQL，请重新发布或重新上传文档。"


class ChunkingConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    mode: Literal["general", "parent_child"] = "general"
    separator: str = Field(default="\n\n", max_length=100)
    max_chunk_chars: int = Field(default=800, ge=100, le=4000)
    chunk_overlap: int = Field(default=100, ge=0, le=1000)
    remove_extra_spaces: bool = True
    remove_urls_emails: bool = False
    parent_mode: Literal["paragraph", "full_doc"] = "paragraph"
    parent_separator: str = Field(default="\n\n", max_length=100)
    parent_max_chunk_chars: int = Field(default=1024, ge=100, le=8000)
    child_separator: str = Field(default="\n", max_length=100)
    child_max_chunk_chars: int = Field(default=400, ge=50, le=4000)

    @model_validator(mode="after")
    def valid_overlap(self) -> Self:
        if any(
            "\x00" in value
            for value in (self.separator, self.parent_separator, self.child_separator)
        ):
            raise ValueError("分隔符不能包含 NUL 字符")
        if self.chunk_overlap >= self.max_chunk_chars:
            raise ValueError("chunk_overlap 必须小于 max_chunk_chars")
        return self


class RetrievalConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    search_method: SearchMethod = "hybrid"
    top_k: int = Field(default=5, ge=1, le=20)
    score_threshold_enabled: bool = True
    score_threshold: float = Field(default=0.45, ge=0, le=1)
    reranking_mode: RerankingMode = "weighted_score"
    vector_weight: float = Field(default=0.7, ge=0, le=1)
    keyword_weight: float = Field(default=0.3, ge=0, le=1)
    reranking_enable: bool = False
    reranking_model: str | None = Field(default=None, min_length=1, max_length=200)
    reranking_model_id: str | None = Field(
        default=None, min_length=1, max_length=128, pattern=r"^[^\x00]+$"
    )

    @model_validator(mode="after")
    def valid_weights(self) -> Self:
        if self.reranking_model and "\x00" in self.reranking_model:
            raise ValueError("模型标识不能包含 NUL 字符")
        if self.vector_weight + self.keyword_weight <= 0:
            raise ValueError("语义与关键词权重之和必须大于零")
        return self
