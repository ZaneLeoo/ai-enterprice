import type { ModelCapabilities, ModelConfig, ModelPurpose } from "./catalog";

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
    keyHelpUrl: "https://platform.openai.com/api_keys",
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

export const MODEL_PURPOSE_LABELS: Record<ModelPurpose, string> = {
  inference: "模型推理",
  embedding: "Embedding",
  rerank: "Rerank",
};

export type DisplayModelSpecs = {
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
  if (tokens % 1024 === 0) {
    return `${Math.round(tokens / 1024)}K`;
  }
  return `${Math.round(tokens / 1000)}K`;
}

/**
 * Pure display projection from backend-authoritative model config & models.dev capabilities.
 * Performs zero client-side model name guessing.
 */
export function projectModelSpecs(
  config?: Partial<ModelConfig>,
  capabilities?: Partial<ModelCapabilities> | null,
): DisplayModelSpecs {
  const purpose = config?.purpose ?? capabilities?.purpose ?? null;
  const contextTokens = config?.context_window ?? capabilities?.context_window ?? null;
  const vision =
    purpose === "embedding" || purpose === "rerank"
      ? false
      : (config?.vision ?? capabilities?.vision ?? null);
  return {
    purpose,
    contextTokens,
    contextLabel: formatContextSize(contextTokens),
    vision,
    maxEmbeddingDimension:
      purpose === "embedding" ? (capabilities?.max_embedding_dimension ?? null) : null,
    reasoning:
      purpose === "inference" ? (capabilities?.reasoning ?? config?.thinking ?? null) : null,
    toolCall: purpose === "inference" && capabilities?.tool_call === true,
  };
}
