import type {
  KnowledgeChunkingConfig,
  KnowledgeIndexingTechnique,
  KnowledgeRetrievalConfig,
  KnowledgeSearchMethod,
  Model,
  ModelPurpose,
} from "./catalog";

export type ChildChunkItem = {
  ordinal: number;
  start_char: number;
  end_char: number;
  char_count: number;
  content: string;
};

export type ChunkItem = {
  ordinal: number;
  start_char: number;
  end_char: number;
  char_count: number;
  content: string;
  content_sha256?: string | null;
  child_chunks?: ChildChunkItem[];
  keywords?: string[];
  asset_urls?: string[];
  pages?: number[];
  kind?: string;
};

export type ChunkPageResponse = {
  items: ChunkItem[];
  total: number;
  total_chunks: number;
  job_id: string | null;
  document_version: number | null;
  chunking_config: KnowledgeChunkingConfig | null;
  offset_basis: "extracted_text" | "preprocessed_text" | "published_chunks";
  indexing_technique?: KnowledgeIndexingTechnique;
  keyword_number?: number;
  chunker?: string | null;
};

export type ChildHitItem = {
  child_ordinal: number;
  content: string;
  score: number;
  vector_score?: number | null;
  keyword_score?: number | null;
  rerank_score?: number | null;
};

export type HitSource = {
  citation_id: string;
  document_id?: string;
  document_title: string;
  original_filename?: string;
  document_version: number;
  ordinal?: number;
  start_char?: number;
  end_char?: number;
  content: string;
  score: number | null;
  ranking?: string;
  vector_score?: number | null;
  keyword_score?: number | null;
  rerank_score?: number | null;
  search_method?: KnowledgeSearchMethod;
  keywords?: string[];
  child_hits?: ChildHitItem[];
  asset_urls?: string[];
  pages?: number[];
  original_url?: string | null;
};

export type RetrievalDiagnostic = {
  knowledge_base_id: string;
  config: KnowledgeRetrievalConfig;
  reranking_applied: boolean;
  threshold_applied?: boolean;
  fallback_reason: string | null;
  indexing_technique?: KnowledgeIndexingTechnique;
};

export const DEFAULT_CHUNKING_CONFIG: KnowledgeChunkingConfig = {
  mode: "general",
  separator: "\n\n",
  max_chunk_chars: 800,
  chunk_overlap: 100,
  remove_extra_spaces: true,
  remove_urls_emails: false,
  parent_mode: "paragraph",
  parent_separator: "\n\n",
  parent_max_chunk_chars: 1024,
  child_separator: "\n",
  child_max_chunk_chars: 400,
};

export const DEFAULT_RETRIEVAL_CONFIG: KnowledgeRetrievalConfig = {
  search_method: "hybrid",
  top_k: 5,
  score_threshold_enabled: true,
  score_threshold: 0.45,
  reranking_mode: "weighted_score",
  vector_weight: 0.7,
  keyword_weight: 0.3,
  reranking_enable: false,
  reranking_model: null,
  reranking_model_id: null,
};

export const SAMPLE_PREVIEW_TEXT = `# MES 生产报工与质量复核规范（示例）

## 1. 报工差异复核规则
产线操作工在班次结束前提交工单（如 WO-2026-001）报工数据时，若实际良品数与计划排产数量差异超过 5 件，系统自动冻结结算并流转至班组长进行一级现场盘点复核。

## 2. 严重不良与质量主管介入
当同一批次不良率超过 3% 或涉及关键工序（焊接/气密测试）异常时，除班组长复核外，须由质量主管在 E-QMS 系统中签发异常处置单后方可放行下一道工序。

## 3. 设备点检与校准记录
每日开班前 15 分钟须完成扭矩扳手与激光测距仪归零校验，校准记录保留至少 180 天备查。如有疑问请联系运维邮箱 support@factory-example.com。`;

export function encodeSeparator(sep: string): string {
  return sep.replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t");
}

export function decodeSeparator(raw: string): string {
  return raw.replace(/\\r/g, "\r").replace(/\\n/g, "\n").replace(/\\t/g, "\t");
}

export function normalizeChunking(cfg?: Partial<KnowledgeChunkingConfig>): KnowledgeChunkingConfig {
  const merged = { ...DEFAULT_CHUNKING_CONFIG, ...cfg };
  const maxChars = Math.min(4000, Math.max(100, Math.round(merged.max_chunk_chars || 800)));
  const overlap = Math.min(
    Math.min(1000, maxChars - 1),
    Math.max(0, Math.round(merged.chunk_overlap ?? 100)),
  );
  const parentMaxChars = Math.min(
    8000,
    Math.max(100, Math.round(merged.parent_max_chunk_chars || 1024)),
  );
  const childMaxChars = Math.min(
    4000,
    Math.max(50, Math.round(merged.child_max_chunk_chars || 400)),
  );
  return {
    ...merged,
    mode: merged.mode === "parent_child" ? "parent_child" : "general",
    max_chunk_chars: maxChars,
    chunk_overlap: overlap,
    parent_mode: merged.parent_mode === "full_doc" ? "full_doc" : "paragraph",
    parent_separator: merged.parent_separator ?? "\n\n",
    parent_max_chunk_chars: parentMaxChars,
    child_separator: merged.child_separator ?? "\n",
    child_max_chunk_chars: childMaxChars,
  };
}

export function normalizeRetrieval(
  cfg?: Partial<KnowledgeRetrievalConfig>,
  indexingTechnique?: KnowledgeIndexingTechnique,
): KnowledgeRetrievalConfig {
  const merged = { ...DEFAULT_RETRIEVAL_CONFIG, ...cfg };
  const rerankingMode = merged.reranking_mode || "weighted_score";
  const isEconomical =
    indexingTechnique === "economical" ||
    (indexingTechnique === undefined && merged.search_method === "inverted_index");
  const searchMethod: KnowledgeSearchMethod = isEconomical
    ? "inverted_index"
    : merged.search_method === "inverted_index"
      ? "hybrid"
      : merged.search_method || "hybrid";
  return {
    ...merged,
    search_method: searchMethod,
    score_threshold_enabled: isEconomical ? false : Boolean(merged.score_threshold_enabled),
    reranking_mode: rerankingMode,
    reranking_enable:
      searchMethod === "hybrid"
        ? rerankingMode === "reranking_model"
        : Boolean(merged.reranking_enable),
    reranking_model: merged.reranking_model ?? null,
    reranking_model_id: merged.reranking_model_id ?? null,
  };
}

export const SEARCH_METHOD_META: Record<
  KnowledgeSearchMethod,
  { title: string; badge: string; desc: string }
> = {
  semantic: {
    title: "向量检索",
    badge: "Vector",
    desc: "通过生成查询嵌入并匹配与其向量表示最相似的文本分段",
  },
  full_text: {
    title: "全文检索",
    badge: "Full-Text",
    desc: "索引文档中的所有词汇与编码，返回包含匹配词组的文本片段",
  },
  hybrid: {
    title: "混合检索",
    badge: "推荐",
    desc: "同时执行全文检索和向量检索，并应用权重设置或重排序模型筛选最佳结果",
  },
  inverted_index: {
    title: "倒排索引",
    badge: "经济",
    desc: "按关键词术语组织倒排索引，不消耗任何模型 Token，快速匹配高频词与编码",
  },
};

export const FALLBACK_REASON_TEXT: Record<string, string> = {
  rerank_not_configured: "未配置 Rerank 模型密钥，本次检索已自动降级为基础加权排序。",
  rerank_model_unavailable: "请求的 Rerank 模型与服务端部署模型不匹配，本次检索已降级为基础排序。",
  rerank_unavailable: "远端 Rerank 服务连接超时或暂不可用，本次检索已自动降级为基础排序。",
  rerank_invalid_response: "远端 Rerank 返回结果校验未通过，本次检索已安全降级为基础排序。",
};

export type SystemModelSlot = "llm" | "vision" | "embedding" | "rerank";

export type SystemDefaultModelsConfig = {
  llm?: string | null;
  vision?: string | null;
  embedding?: string | null;
  rerank?: string | null;
};

export const SYSTEM_DEFAULT_MODELS_STORAGE_KEY = "eap.system.default.models.v2";
export const SYSTEM_DEFAULT_MODELS_EVENT = "eap:default-models-changed";

export function readStoredDefaultModels(): SystemDefaultModelsConfig {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SYSTEM_DEFAULT_MODELS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SystemDefaultModelsConfig;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function writeStoredDefaultModels(next: SystemDefaultModelsConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SYSTEM_DEFAULT_MODELS_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(SYSTEM_DEFAULT_MODELS_EVENT, { detail: next }));
  } catch {
    // ignore storage errors
  }
}

/**
 * Strictly filter models using backend-persisted capability fields (`purpose` and `vision`).
 * Performs zero client-side model-name heuristics.
 */
export function filterModelsByPurpose(
  models: Model[],
  purpose: ModelPurpose,
  requireVision = false,
): Model[] {
  return models.filter((model) => {
    if (!model.enabled) return false;
    if (model.config.purpose !== purpose) return false;
    if (requireVision && model.config.vision !== true) return false;
    return true;
  });
}

export function resolveDefaultModelId(
  models: Model[],
  purpose: ModelPurpose,
  stored: SystemDefaultModelsConfig = readStoredDefaultModels(),
  requireVision = false,
): string | null {
  const candidates = filterModelsByPurpose(models, purpose, requireVision);
  const slot: SystemModelSlot =
    purpose === "inference" ? (requireVision ? "vision" : "llm") : purpose;
  if (slot in stored) {
    const configuredId = stored[slot];
    if (configuredId === null) return null;
    if (configuredId && candidates.some((m) => m.id === configuredId)) {
      return configuredId;
    }
  }
  return candidates[0]?.id ?? null;
}

export function defaultRetrievalConfigForModels(models: Model[]): KnowledgeRetrievalConfig {
  const rerankModelId = resolveDefaultModelId(models, "rerank");
  if (rerankModelId) {
    return {
      ...DEFAULT_RETRIEVAL_CONFIG,
      search_method: "hybrid",
      reranking_mode: "reranking_model",
      reranking_enable: true,
      reranking_model_id: rerankModelId,
    };
  }
  return {
    ...DEFAULT_RETRIEVAL_CONFIG,
    search_method: "hybrid",
    reranking_mode: "weighted_score",
    reranking_enable: false,
    reranking_model_id: null,
  };
}
