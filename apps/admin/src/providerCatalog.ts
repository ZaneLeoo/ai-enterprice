import anthropicModels from "model-bank/anthropic";
import deepseekModels from "model-bank/deepseek";
import googleModels from "model-bank/google";
import moonshotModels from "model-bank/moonshot";
import openaiModels from "model-bank/openai";
import qwenModels from "model-bank/qwen";
import siliconcloudModels from "model-bank/siliconcloud";
import volcengineModels from "model-bank/volcengine";
import zhipuModels from "model-bank/zhipu";
import type { ModelConfig, ModelPurpose } from "./catalog";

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
    description: "Anthropic 官方模型服务接口",
    accentBg: "linear-gradient(135deg, #fff6ed 0%, #fffcf8 100%)",
    accentBorder: "#fed7aa",
  },
];

export function resolveProviderGroupKey(baseUrl?: string): VendorKey {
  if (!baseUrl) return "custom";
  try {
    const host = new URL(baseUrl).hostname;
    if (host === "volces.com" || host.endsWith(".volces.com")) return "doubao";
    return BUILTIN_PROVIDERS.find((provider) => provider.host === host)?.key ?? "custom";
  } catch {
    return "custom";
  }
}

type RawBankModel = {
  id: string;
  type?: string;
  contextWindowTokens?: number;
  maxDimension?: number;
  abilities?: {
    vision?: boolean;
    reasoning?: boolean;
    functionCall?: boolean;
  };
};

const BANK_CATALOGS: Partial<Record<VendorKey, RawBankModel[]>> = {
  deepseek: deepseekModels,
  qwen: qwenModels,
  kimi: moonshotModels,
  siliconflow: siliconcloudModels,
  openai: openaiModels,
  gemini: googleModels,
  zhipu: zhipuModels,
  anthropic: anthropicModels,
  doubao: volcengineModels,
};

const BANK_MODELS_BY_ID = new Map<string, RawBankModel | null>();
for (const catalog of Object.values(BANK_CATALOGS)) {
  for (const model of catalog) {
    const id = model.id.toLowerCase();
    BANK_MODELS_BY_ID.set(id, BANK_MODELS_BY_ID.has(id) ? null : model);
  }
}

function findBankModel(modelId: string, baseUrl?: string): RawBankModel | null | undefined {
  const id = modelId
    .trim()
    .toLowerCase()
    .replace(/^models\//, "");
  const provider = resolveProviderGroupKey(baseUrl);
  const providerMatch = BANK_CATALOGS[provider]?.find((model) => model.id.toLowerCase() === id);
  return providerMatch ?? BANK_MODELS_BY_ID.get(id);
}

export const MODEL_PURPOSE_LABELS: Record<ModelPurpose, string> = {
  inference: "模型推理",
  embedding: "Embedding",
  rerank: "Rerank",
};

const BANK_PURPOSES: Readonly<Partial<Record<string, ModelPurpose>>> = {
  chat: "inference",
  embedding: "embedding",
  rerank: "rerank",
};

export type ResolvedModelSpecs = {
  purpose: ModelPurpose | null;
  contextTokens: number | null;
  contextLabel: string | null;
  vision: boolean | null;
  maxEmbeddingDimension: number | null;
  reasoning: boolean | null;
  toolCall: boolean;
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

export function resolveModelSpecs(
  modelId: string,
  config?: Partial<ModelConfig>,
  upstream?: {
    purpose?: ModelPurpose | null;
    context_length?: number | null;
    vision?: boolean | null;
  },
): ResolvedModelSpecs {
  const bank = findBankModel(modelId, config?.base_url);
  const purpose = config?.purpose ?? upstream?.purpose ?? BANK_PURPOSES[bank?.type ?? ""] ?? null;
  const contextTokens =
    config?.context_window ?? upstream?.context_length ?? bank?.contextWindowTokens ?? null;
  return {
    purpose,
    contextTokens,
    contextLabel: formatContextSize(contextTokens),
    vision: config?.vision ?? upstream?.vision ?? bank?.abilities?.vision ?? null,
    maxEmbeddingDimension: purpose === "embedding" ? (bank?.maxDimension ?? null) : null,
    reasoning: purpose === "inference" ? (bank?.abilities?.reasoning ?? null) : null,
    toolCall: purpose === "inference" && bank?.abilities?.functionCall === true,
  };
}
