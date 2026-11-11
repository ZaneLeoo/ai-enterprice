import anthropicModels from "model-bank/anthropic";
import deepseekModels from "model-bank/deepseek";
import googleModels from "model-bank/google";
import moonshotModels from "model-bank/moonshot";
import openaiModels from "model-bank/openai";
import qwenModels from "model-bank/qwen";
import siliconcloudModels from "model-bank/siliconcloud";
import volcengineModels from "model-bank/volcengine";
import zhipuModels from "model-bank/zhipu";

export type VendorKey =
  | "deepseek"
  | "qwen"
  | "kimi"
  | "siliconflow"
  | "openai"
  | "gemini"
  | "zhipu"
  | "anthropic"
  | "doubao"
  | "custom";

export type BuiltinProviderMeta = {
  key: VendorKey;
  name: string;
  enName: string;
  host: string;
  defaultBaseUrl: string;
  defaultProviderProtocol: "deepseek" | "openai-compatible" | "auto";
  keyHelpUrl?: string;
  capabilities: string[];
  description: string;
  accentBg: string;
  accentBorder: string;
};

export const BUILTIN_PROVIDERS: BuiltinProviderMeta[] = [
  {
    key: "deepseek",
    name: "深度求索",
    enName: "DeepSeek",
    host: "api.deepseek.com",
    defaultBaseUrl: "https://api.deepseek.com",
    defaultProviderProtocol: "deepseek",
    keyHelpUrl: "https://platform.deepseek.com/api_keys",
    capabilities: ["LLM", "CHAT", "REASONING"],
    description: "DeepSeek 官方推理与对话大模型开放平台",
    accentBg: "linear-gradient(135deg, #eff4ff 0%, #f8faff 100%)",
    accentBorder: "#d1e0ff",
  },
  {
    key: "qwen",
    name: "通义千问",
    enName: "Qwen · 阿里云百炼",
    host: "dashscope.aliyuncs.com",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultProviderProtocol: "openai-compatible",
    keyHelpUrl: "https://bailian.console.aliyun.com/?apiKey=1",
    capabilities: ["LLM", "CHAT", "REASONING", "CODING"],
    description: "阿里云百炼 DashScope OpenAI 兼容接口",
    accentBg: "linear-gradient(135deg, #f3f0ff 0%, #faf9ff 100%)",
    accentBorder: "#ddd6fe",
  },
  {
    key: "kimi",
    name: "Kimi 月之暗面",
    enName: "Moonshot AI",
    host: "api.moonshot.cn",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    defaultProviderProtocol: "openai-compatible",
    keyHelpUrl: "https://platform.moonshot.cn/console/api-keys",
    capabilities: ["LLM", "CHAT", "REASONING", "LONG CONTEXT"],
    description: "Moonshot AI 月之暗面官方开放平台",
    accentBg: "linear-gradient(135deg, #eff8ff 0%, #f8fcff 100%)",
    accentBorder: "#b2ddff",
  },
  {
    key: "siliconflow",
    name: "硅基流动",
    enName: "SiliconFlow",
    host: "api.siliconflow.cn",
    defaultBaseUrl: "https://api.siliconflow.cn/v1",
    defaultProviderProtocol: "openai-compatible",
    keyHelpUrl: "https://cloud.siliconflow.cn/account/ak",
    capabilities: ["LLM", "CHAT", "REASONING", "GATEWAY"],
    description: "SiliconCloud 集合式高速推理平台",
    accentBg: "linear-gradient(135deg, #f5f3ff 0%, #fcfaff 100%)",
    accentBorder: "#d8b4fe",
  },
  {
    key: "openai",
    name: "OpenAI",
    enName: "OpenAI Official",
    host: "api.openai.com",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultProviderProtocol: "openai-compatible",
    keyHelpUrl: "https://platform.openai.com/api-keys",
    capabilities: ["LLM", "CHAT", "REASONING"],
    description: "OpenAI 官方模型服务接口",
    accentBg: "linear-gradient(135deg, #ecfdf3 0%, #f8fefb 100%)",
    accentBorder: "#abefc6",
  },
  {
    key: "gemini",
    name: "Google Gemini",
    enName: "Google AI Studio",
    host: "generativelanguage.googleapis.com",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultProviderProtocol: "openai-compatible",
    keyHelpUrl: "https://aistudio.google.com/app/apikey",
    capabilities: ["LLM", "CHAT", "REASONING", "1M CONTEXT"],
    description: "Google Gemini OpenAI 兼容协议端点",
    accentBg: "linear-gradient(135deg, #eff4ff 0%, #fdf4ff 100%)",
    accentBorder: "#c7d7fe",
  },
  {
    key: "zhipu",
    name: "智谱清言",
    enName: "Zhipu AI · BigModel",
    host: "open.bigmodel.cn",
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultProviderProtocol: "openai-compatible",
    keyHelpUrl: "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys",
    capabilities: ["LLM", "CHAT", "REASONING"],
    description: "智谱 AI BigModel 开放平台",
    accentBg: "linear-gradient(135deg, #eef4ff 0%, #f8faff 100%)",
    accentBorder: "#c7d7fe",
  },
  {
    key: "anthropic",
    name: "Anthropic",
    enName: "Claude AI",
    host: "api.anthropic.com",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultProviderProtocol: "openai-compatible",
    keyHelpUrl: "https://console.anthropic.com/settings/keys",
    capabilities: ["LLM", "CHAT", "REASONING", "CODING"],
    description: "Anthropic 官方模型服务接口",
    accentBg: "linear-gradient(135deg, #fff6ed 0%, #fffcf8 100%)",
    accentBorder: "#fed7aa",
  },
];

export function resolveProviderGroupKey(baseUrl?: string): VendorKey {
  const lowerUrl = (baseUrl ?? "").toLowerCase();
  for (const p of BUILTIN_PROVIDERS) {
    if (lowerUrl.includes(p.host)) return p.key;
  }
  if (lowerUrl.includes("volces.com") || lowerUrl.includes("doubao")) return "doubao";
  return "custom";
}

export function resolveModelBrandKey(
  modelName?: string,
  displayName?: string,
  baseUrl?: string,
): VendorKey {
  const text = `${modelName ?? ""} ${displayName ?? ""}`.toLowerCase();
  if (text.includes("deepseek")) return "deepseek";
  if (text.includes("qwen") || text.includes("qwq") || text.includes("通义")) return "qwen";
  if (text.includes("kimi") || text.includes("moonshot") || text.includes("月之暗面"))
    return "kimi";
  if (text.includes("glm") || text.includes("zhipu") || text.includes("智谱")) return "zhipu";
  if (text.includes("gemini")) return "gemini";
  if (text.includes("claude") || text.includes("anthropic")) return "anthropic";
  if (
    text.includes("gpt-") ||
    text.includes("o1-") ||
    text.includes("o3-") ||
    text.includes("openai")
  )
    return "openai";
  if (text.includes("doubao") || text.includes("豆包")) return "doubao";
  return resolveProviderGroupKey(baseUrl);
}

type RawBankModel = {
  id: string;
  displayName?: string;
  type?: string;
  contextWindowTokens?: number;
  abilities?: {
    vision?: boolean;
    reasoning?: boolean;
    functionCall?: boolean;
    video?: boolean;
    audio?: boolean;
    files?: boolean;
  };
};

const ALL_BANK_CATALOGS: RawBankModel[][] = [
  deepseekModels as RawBankModel[],
  qwenModels as RawBankModel[],
  moonshotModels as RawBankModel[],
  siliconcloudModels as RawBankModel[],
  openaiModels as RawBankModel[],
  googleModels as RawBankModel[],
  zhipuModels as RawBankModel[],
  anthropicModels as RawBankModel[],
  volcengineModels as RawBankModel[],
];

const BANK_MODEL_MAP = new Map<string, RawBankModel>();
for (const catalog of ALL_BANK_CATALOGS) {
  if (!Array.isArray(catalog)) continue;
  for (const item of catalog) {
    if (!item?.id) continue;
    const lower = item.id.toLowerCase();
    if (!BANK_MODEL_MAP.has(lower)) {
      BANK_MODEL_MAP.set(lower, item);
    }
    if (lower.includes("/")) {
      const shortId = lower.split("/").pop()!;
      if (!BANK_MODEL_MAP.has(shortId)) {
        BANK_MODEL_MAP.set(shortId, item);
      }
    }
  }
}

function findBankModel(modelId: string): RawBankModel | undefined {
  const clean = modelId
    .trim()
    .toLowerCase()
    .replace(/^models\//, "");
  if (!clean) return undefined;
  const direct = BANK_MODEL_MAP.get(clean);
  if (direct) return direct;

  const withoutVendor = clean.includes("/") ? clean.split("/").pop()! : clean;
  const byShort = BANK_MODEL_MAP.get(withoutVendor);
  if (byShort) return byShort;

  // Strip date suffixes like -20250514 or -0902 or :free
  const stripped = withoutVendor
    .replace(/:[a-z0-9_-]+$/i, "")
    .replace(/-(?:20\d{6}|\d{4}-\d{2}-\d{2}|\d{4})$/, "");
  return BANK_MODEL_MAP.get(stripped);
}

export type ModelTypeLabel = "LLM" | "TEXT EMBEDDING" | "RERANK" | "SPEECH2TEXT" | "TTS" | "IMAGE";

export type ResolvedModelSpecs = {
  displayName?: string | undefined;
  modelType: ModelTypeLabel;
  contextTokens: number | null;
  contextLabel: string | null;
  vision: boolean;
  reasoning: boolean;
  toolCall: boolean;
  video: boolean;
  audio: boolean;
  source: "override" | "upstream" | "model-bank" | "inferred";
};

/**
 * Format token counts in Dify badge style (`128K`, `200K`, `256K`, `1M`, `2M`).
 */
export function formatContextSize(tokens?: number | null): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const millions =
      tokens >= 1_000_000 && tokens <= 1_150_000 ? 1 : Math.round((tokens / 1_000_000) * 10) / 10;
    return `${millions}M`;
  }
  // Binary K (e.g. 131072 -> 128K, 65536 -> 64K, 32768 -> 32K, 262144 -> 256K)
  if (tokens % 1024 === 0) {
    return `${Math.round(tokens / 1024)}K`;
  }
  return `${Math.round(tokens / 1000)}K`;
}

function inferFallbackSpecs(modelId: string): Omit<ResolvedModelSpecs, "contextLabel" | "source"> {
  const lower = modelId.trim().toLowerCase();

  if (/embed|bge-(?!rerank)|text-embedding|jina-embeddings/.test(lower)) {
    return {
      modelType: "TEXT EMBEDDING",
      contextTokens: /bge-m3|v3|large/.test(lower) ? 8192 : 8192,
      vision: /vl|clip|multimodal/.test(lower),
      reasoning: false,
      toolCall: false,
      video: false,
      audio: false,
    };
  }
  if (/rerank|bge-reranker/.test(lower)) {
    return {
      modelType: "RERANK",
      contextTokens: 8192,
      vision: false,
      reasoning: false,
      toolCall: false,
      video: false,
      audio: false,
    };
  }
  if (/whisper|sensevoice|paraformer|asr|stt/.test(lower)) {
    return {
      modelType: "SPEECH2TEXT",
      contextTokens: null,
      vision: false,
      reasoning: false,
      toolCall: false,
      video: false,
      audio: true,
    };
  }
  if (/tts|cosyvoice|fish-speech/.test(lower)) {
    return {
      modelType: "TTS",
      contextTokens: null,
      vision: false,
      reasoning: false,
      toolCall: false,
      video: false,
      audio: true,
    };
  }
  if (/flux|stable-diffusion|sdxl|dall-e|imagen|wanx|kolors|cogview/.test(lower)) {
    return {
      modelType: "IMAGE",
      contextTokens: null,
      vision: false,
      reasoning: false,
      toolCall: false,
      video: false,
      audio: false,
    };
  }

  // Context token heuristics for classic / brand-new LLMs not explicitly matched
  let contextTokens: number | null = 131072; // 128K modern baseline
  const explicitSize = lower.match(/(?:^|[-_])(\d+)(k|m)(?:$|[-_])/i);
  if (explicitSize) {
    const num = Number(explicitSize[1]);
    const unit = explicitSize[2]!.toLowerCase();
    contextTokens = unit === "m" ? num * 1_000_000 : num * 1024;
  } else if (lower.includes("gemini")) {
    contextTokens = 1_048_576;
  } else if (lower.includes("claude")) {
    contextTokens = 200_000;
  } else if (lower.includes("kimi-k2") || lower.includes("doubao")) {
    contextTokens = 262_144;
  } else if (
    lower === "deepseek-chat" ||
    lower === "deepseek-reasoner" ||
    lower.includes("deepseek-v3") ||
    lower.includes("deepseek-r1")
  ) {
    contextTokens = 131_072;
  } else if (
    lower.includes("qwen-max") ||
    lower.includes("glm-4-air") ||
    lower.includes("glm-4-plus")
  ) {
    contextTokens = 131_072;
  } else if (lower.includes("qwen-long")) {
    contextTokens = 1_000_000;
  }

  const vision =
    /(?:^|[-_/])(vl|vision|omni|qvq|pixtral|llava)(?:$|[-_/0-9])/.test(lower) ||
    /gpt-4o|gpt-4\.1|gpt-5|gpt-6|gemini-|claude-3|claude-4|claude-sonnet|claude-opus|claude-haiku|kimi-latest|kimi-k2\.5|kimi-k2\.6|kimi-k3|glm-4v|glm-4\.5v/.test(
      lower,
    );

  const reasoning =
    /reasoner|deepseek-r1|deepseek-v4|qwq|qvq|thinking|o1|o3|o4|glm-z1|glm-4\.5|glm-5|kimi-thinking|kimi-k2|kimi-k3|gemini-2\.5|gemini-3|claude-3-7|claude-4|claude-5/.test(
      lower,
    );

  return {
    modelType: "LLM",
    contextTokens,
    vision,
    reasoning,
    toolCall: !/deepseek-r1-distill/.test(lower),
    video: /omni|gemini-|qwen.*vl|kimi-k2|kimi-k3/.test(lower),
    audio: /omni|audio|gemini-/.test(lower),
  };
}

function mapBankType(type?: string): ModelTypeLabel {
  switch (type) {
    case "embedding":
      return "TEXT EMBEDDING";
    case "rerank":
      return "RERANK";
    case "stt":
      return "SPEECH2TEXT";
    case "tts":
      return "TTS";
    case "image":
      return "IMAGE";
    default:
      return "LLM";
  }
}

export function resolveModelSpecs(
  modelId: string,
  overrides?: {
    thinking?: boolean | null | undefined;
    vision?: boolean | null | undefined;
    context_window?: number | null | undefined;
  },
  upstream?: {
    context_length?: number | null | undefined;
    vision?: boolean | null | undefined;
  },
): ResolvedModelSpecs {
  const bank = findBankModel(modelId);
  const fallback = inferFallbackSpecs(modelId);

  const baseType = bank ? mapBankType(bank.type) : fallback.modelType;
  const baseContext =
    upstream?.context_length ?? bank?.contextWindowTokens ?? fallback.contextTokens;
  const baseVision = upstream?.vision ?? bank?.abilities?.vision ?? fallback.vision;
  const baseReasoning = bank?.abilities?.reasoning ?? fallback.reasoning;
  const baseToolCall =
    baseType === "LLM" ? (bank?.abilities?.functionCall ?? fallback.toolCall) : false;
  const baseVideo = bank?.abilities?.video ?? fallback.video;
  const baseAudio = bank?.abilities?.audio ?? fallback.audio;

  const finalContext =
    overrides?.context_window !== undefined && overrides.context_window !== null
      ? overrides.context_window
      : baseContext;
  const finalVision =
    overrides?.vision !== undefined && overrides.vision !== null ? overrides.vision : baseVision;
  const finalReasoning =
    overrides?.thinking !== undefined && overrides.thinking !== null
      ? overrides.thinking
      : baseReasoning;

  const source: ResolvedModelSpecs["source"] =
    overrides?.context_window != null || overrides?.vision != null
      ? "override"
      : upstream?.context_length != null || upstream?.vision != null
        ? "upstream"
        : bank
          ? "model-bank"
          : "inferred";

  return {
    displayName: bank?.displayName,
    modelType: baseType,
    contextTokens: finalContext,
    contextLabel: formatContextSize(finalContext),
    vision: Boolean(finalVision),
    reasoning: Boolean(finalReasoning),
    toolCall: Boolean(baseToolCall),
    video: Boolean(baseVideo),
    audio: Boolean(baseAudio),
    source,
  };
}
