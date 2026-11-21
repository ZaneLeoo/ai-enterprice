import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Col,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Popover,
  Row,
  Select,
  Skeleton,
  Space,
  Switch,
  Tooltip,
  Typography,
} from "antd";
import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  Download,
  ExternalLink,
  Eye,
  HelpCircle,
  Lock,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wrench,
} from "lucide-react";
import { adminApi } from "./api";
import { PanelBoundary } from "./PanelBoundary";
import type {
  CatalogModelSpec,
  Model,
  ModelCatalogStatus,
  ModelCatalogSyncResult,
  ModelConfig,
  ModelPurpose,
  PanelProps,
  SystemDefaultModels,
} from "./catalog";
import {
  readStoredDefaultModels,
  resolveDefaultModelId,
  SYSTEM_DEFAULT_MODELS_EVENT,
  writeStoredDefaultModels,
} from "./knowledgeConfig";
import { SystemModelSettingsModal } from "./ModelSelector";
import { VendorLogo } from "./ProviderLogos";
import {
  BUILTIN_PROVIDERS,
  MODEL_PURPOSE_LABELS,
  type BuiltinProviderMeta,
  type DisplayModelSpecs,
  type VendorKey,
  formatContextSize,
  projectModelSpecs,
  resolveProviderGroupKey,
} from "./providerCatalog";

type ModelFields = {
  display_name: string;
  enabled: boolean;
  config: ModelConfig;
  api_key?: string | undefined;
  source_model_id?: string | undefined;
};

type DiscoveredModelItem = {
  id: string;
  owned_by?: string | null;
  context_length?: number | null;
  vision?: boolean | null;
  purpose?: ModelPurpose | null;
  reasoning?: boolean | null;
  tool_call?: boolean | null;
  max_embedding_dimension?: number | null;
  catalog_matched?: boolean;
};

type DiscoveryResponse = {
  status: "ok";
  latency_ms: number;
  models: DiscoveredModelItem[];
};

function specsFromDiscovered(item: DiscoveredModelItem): DisplayModelSpecs {
  const purpose = item.purpose ?? null;
  const contextTokens = item.context_length ?? null;
  return {
    purpose,
    contextTokens,
    contextLabel: formatContextSize(contextTokens),
    vision: purpose === "embedding" || purpose === "rerank" ? false : (item.vision ?? null),
    maxEmbeddingDimension: purpose === "embedding" ? (item.max_embedding_dimension ?? null) : null,
    reasoning: purpose === "inference" ? (item.reasoning ?? null) : null,
    toolCall: purpose === "inference" && item.tool_call === true,
  };
}

function renderCapabilityBadges(specs: DisplayModelSpecs, showVisionLabel = true) {
  const { purpose } = specs;
  return (
    <>
      <span className="eap-dify-badge">
        {purpose ? MODEL_PURPOSE_LABELS[purpose] : "待配置用途"}
      </span>
      {specs.reasoning && <span className="eap-dify-badge is-reasoning">REASONING</span>}
      {specs.contextLabel && (
        <Tooltip title={`最大上下文窗口：${(specs.contextTokens ?? 0).toLocaleString()} Tokens`}>
          <span className="eap-dify-badge is-context is-feature-icon">{specs.contextLabel}</span>
        </Tooltip>
      )}
      {specs.maxEmbeddingDimension !== null && (
        <Tooltip title="models.dev 记录的最大向量维度，连接测试会校验知识库要求的 1024 维">
          <span className="eap-dify-badge is-context">最大 {specs.maxEmbeddingDimension} 维</span>
        </Tooltip>
      )}
      {specs.vision && (
        <Tooltip title="支持多模态视觉图像输入 (Vision)">
          <span className="eap-dify-badge is-vision is-feature-icon">
            <Eye size={11} />
            {showVisionLabel && <span>VISION</span>}
          </span>
        </Tooltip>
      )}
      {specs.toolCall && (
        <Tooltip title="支持工具调用 (Tool Call / Function Calling)">
          <span className="eap-dify-badge is-feature-icon">
            <Wrench size={10} />
          </span>
        </Tooltip>
      )}
    </>
  );
}

export function ModelsPanel({ data, loading, busy, action }: PanelProps) {
  const [editing, setEditing] = useState<Model | "new" | null>(null);
  const [presetVendor, setPresetVendor] = useState<VendorKey>("deepseek");
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [defaultModelModalOpen, setDefaultModelModalOpen] = useState(false);
  const [storedDefaults, setStoredDefaults] = useState(() => readStoredDefaultModels());
  const [catalogStatus, setCatalogStatus] = useState<ModelCatalogStatus | null>(null);
  useEffect(() => {
    const handler = () => setStoredDefaults(readStoredDefaultModels());
    window.addEventListener(SYSTEM_DEFAULT_MODELS_EVENT, handler);
    return () => window.removeEventListener(SYSTEM_DEFAULT_MODELS_EVENT, handler);
  }, []);
  useEffect(() => {
    let active = true;
    void adminApi<SystemDefaultModels>("/models/defaults")
      .then((remote) => {
        if (!active) return;
        const next = {
          llm: remote.llm ?? null,
          vision: remote.vision ?? null,
          embedding: remote.embedding ?? null,
          rerank: remote.rerank ?? null,
        };
        writeStoredDefaultModels(next);
        setStoredDefaults(next);
      })
      .catch(() => {
        // Ignore when offline or unauthenticated.
      });
    void adminApi<ModelCatalogStatus>("/models/catalog/status")
      .then((status) => {
        if (active) setCatalogStatus(status);
      })
      .catch(() => {
        // Ignore when offline or unauthenticated.
      });
    return () => {
      active = false;
    };
  }, []);
  const defaultModels = useMemo(
    () => ({
      llm: resolveDefaultModelId(data.models, "inference", storedDefaults, false),
      vision: resolveDefaultModelId(data.models, "inference", storedDefaults, true),
      embedding: resolveDefaultModelId(data.models, "embedding", storedDefaults, false),
      rerank: resolveDefaultModelId(data.models, "rerank", storedDefaults, false),
    }),
    [data.models, storedDefaults],
  );
  const [form] = Form.useForm<ModelFields>();
  const formModelName = Form.useWatch(["config", "model_name"], form);
  const formBaseUrl = Form.useWatch(["config", "base_url"], form);
  const [catalogLookup, setCatalogLookup] = useState<{
    key: string;
    spec: CatalogModelSpec;
  } | null>(null);
  const lookupKey =
    editing && formModelName?.trim() ? `${formBaseUrl ?? ""}|${formModelName.trim()}` : "";
  useEffect(() => {
    if (!lookupKey || !formModelName?.trim()) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ model_name: formModelName.trim() });
      if (formBaseUrl?.trim()) params.set("base_url", formBaseUrl.trim());
      void adminApi<CatalogModelSpec>(`/models/catalog/lookup?${params.toString()}`)
        .then((spec) => {
          if (active) setCatalogLookup({ key: lookupKey, spec });
        })
        .catch(() => {
          // Keep current lookup state if unavailable.
        });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [lookupKey, formModelName, formBaseUrl]);
  const automaticSpecs =
    lookupKey && catalogLookup?.key === lookupKey && catalogLookup.spec.matched
      ? catalogLookup.spec
      : null;
  const automaticPurpose = automaticSpecs?.purpose ?? null;

  // Model Discovery Drawer state
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [discoveryVendor, setDiscoveryVendor] = useState<VendorKey>("deepseek");
  const [discoveryBaseUrl, setDiscoveryBaseUrl] = useState("https://api.deepseek.com");
  const [discoveryProtocol, setDiscoveryProtocol] = useState<
    "auto" | "openai-compatible" | "deepseek"
  >("deepseek");
  const [discoveryApiKey, setDiscoveryApiKey] = useState("");
  const [discoverySourceModelId, setDiscoverySourceModelId] = useState<string | undefined>(
    undefined,
  );
  const [discoveredList, setDiscoveredList] = useState<DiscoveredModelItem[]>([]);
  const [discoveryLatency, setDiscoveryLatency] = useState<number | null>(null);
  const [selectedDiscoveredIds, setSelectedDiscoveredIds] = useState<string[]>([]);
  const [discoverySearch, setDiscoverySearch] = useState("");
  const [discoveryTypeFilter, setDiscoveryTypeFilter] = useState<"ALL" | ModelPurpose>("ALL");
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);

  // Dify-style API Key Authorization Modal state
  const [credModalProvider, setCredModalProvider] = useState<BuiltinProviderMeta | null>(null);
  const [credName, setCredName] = useState("API KEY 1");
  const [credApiKey, setCredApiKey] = useState("");
  const [credBaseUrl, setCredBaseUrl] = useState("");
  const [credError, setCredError] = useState<string | null>(null);
  const [credPopoverOpen, setCredPopoverOpen] = useState<Record<string, boolean>>({});
  const [cachedVendorCreds, setCachedVendorCreds] = useState<
    Record<string, { name: string; apiKey: string; baseUrl: string }>
  >({});

  const groupedModels = useMemo(() => {
    const map: Record<string, Model[]> = {};
    for (const p of BUILTIN_PROVIDERS) {
      map[p.key] = [];
    }
    map.custom = [];
    for (const m of data.models) {
      const key = resolveProviderGroupKey(m.config.base_url);
      if (!map[key]) map[key] = [];
      map[key].push(m);
    }
    return map;
  }, [data.models]);

  const sortedProviders = useMemo(() => {
    return [...BUILTIN_PROVIDERS].sort((a, b) => {
      const aCount = groupedModels[a.key]?.length ?? 0;
      const bCount = groupedModels[b.key]?.length ?? 0;
      if (aCount > 0 && bCount === 0) return -1;
      if (aCount === 0 && bCount > 0) return 1;
      return 0;
    });
  }, [groupedModels]);

  function isCardExpanded(key: string, modelCount: number): boolean {
    if (key in expandedKeys) return expandedKeys[key]!;
    return modelCount > 0;
  }

  function toggleCard(key: string, modelCount: number) {
    const current = isCardExpanded(key, modelCount);
    setExpandedKeys((prev) => ({ ...prev, [key]: !current }));
  }

  function open(model: Model | "new") {
    form.resetFields();
    if (model !== "new") {
      setPresetVendor(resolveProviderGroupKey(model.config.base_url));
    } else {
      setPresetVendor("deepseek");
    }
    setEditing(model);
  }

  function close() {
    setEditing(null);
    form.resetFields();
  }

  function applyVendorInDrawer(provider: BuiltinProviderMeta) {
    setPresetVendor(provider.key);
    const existingForProvider = groupedModels[provider.key] ?? [];
    const reusableSource = existingForProvider.find(
      (m) => m.config.base_url.replace(/\/+$/, "") === provider.defaultBaseUrl.replace(/\/+$/, ""),
    );
    form.setFieldsValue({
      source_model_id: reusableSource?.id,
      config: {
        ...form.getFieldValue("config"),
        provider: provider.defaultProviderProtocol,
        base_url: provider.defaultBaseUrl,
      },
    });
  }

  async function probeModelsFor(
    baseUrl: string,
    protocol: "auto" | "openai-compatible" | "deepseek",
    apiKey: string,
    sourceModelId?: string,
  ) {
    setDiscoveryError(null);
    setDiscovering(true);
    try {
      const res = await adminApi<DiscoveryResponse>("/models/discover", {
        method: "POST",
        body: JSON.stringify({
          base_url: baseUrl,
          provider: protocol,
          api_key: apiKey.trim() || undefined,
          source_model_id: apiKey.trim() ? undefined : sourceModelId,
        }),
      });
      setDiscoveredList(res.models);
      setDiscoveryLatency(res.latency_ms);
      const existingNames = new Set(data.models.map((m) => m.config.model_name));
      const freshIds = res.models
        .filter((item) => Boolean(item.purpose))
        .map((item) => item.id)
        .filter((id) => !existingNames.has(id))
        .slice(0, 3);
      setSelectedDiscoveredIds(freshIds);
    } catch (err) {
      setDiscoveryError(err instanceof Error ? err.message : "探测远端 /models 接口失败");
    } finally {
      setDiscovering(false);
    }
  }

  function openDiscovery(provider: BuiltinProviderMeta) {
    const existingModels = groupedModels[provider.key] ?? [];
    const primaryModel = existingModels[0];
    const cached = cachedVendorCreds[provider.key];
    const targetUrl = primaryModel
      ? primaryModel.config.base_url
      : cached?.baseUrl || provider.defaultBaseUrl;
    const targetProtocol = primaryModel
      ? primaryModel.config.provider
      : provider.defaultProviderProtocol;
    setDiscoveryVendor(provider.key);
    setDiscoveryBaseUrl(targetUrl);
    setDiscoveryProtocol(targetProtocol);
    setDiscoverySourceModelId(primaryModel?.id);
    setDiscoveryApiKey(cached?.apiKey ?? "");
    setDiscoveredList([]);
    setDiscoveryLatency(null);
    setSelectedDiscoveredIds([]);
    setDiscoverySearch("");
    setDiscoveryError(null);
    setDiscoveryOpen(true);
    if (primaryModel?.id) {
      void probeModelsFor(targetUrl, targetProtocol, "", primaryModel.id);
    } else if (cached?.apiKey) {
      void probeModelsFor(targetUrl, targetProtocol, cached.apiKey, undefined);
    }
  }

  function switchDiscoveryVendor(provider: BuiltinProviderMeta) {
    const existingModels = groupedModels[provider.key] ?? [];
    const primaryModel = existingModels[0];
    const cached = cachedVendorCreds[provider.key];
    const targetUrl = primaryModel
      ? primaryModel.config.base_url
      : cached?.baseUrl || provider.defaultBaseUrl;
    const targetProtocol = primaryModel
      ? primaryModel.config.provider
      : provider.defaultProviderProtocol;
    setDiscoveryVendor(provider.key);
    setDiscoveryBaseUrl(targetUrl);
    setDiscoveryProtocol(targetProtocol);
    setDiscoverySourceModelId(primaryModel?.id);
    setDiscoveryApiKey(cached?.apiKey ?? "");
    setDiscoveredList([]);
    setDiscoveryLatency(null);
    setSelectedDiscoveredIds([]);
    setDiscoveryError(null);
    if (primaryModel?.id) {
      void probeModelsFor(targetUrl, targetProtocol, "", primaryModel.id);
    } else if (cached?.apiKey) {
      void probeModelsFor(targetUrl, targetProtocol, cached.apiKey, undefined);
    }
  }

  async function runModelDiscovery() {
    await probeModelsFor(
      discoveryBaseUrl,
      discoveryProtocol,
      discoveryApiKey,
      discoverySourceModelId,
    );
  }

  async function batchRegisterDiscovered() {
    if (selectedDiscoveredIds.length === 0) return;
    const providerMeta = BUILTIN_PROVIDERS.find((p) => p.key === discoveryVendor);
    const prefix = providerMeta ? providerMeta.name : "发现模型";
    const existingForVendor = groupedModels[discoveryVendor] ?? [];
    const credLabel =
      existingForVendor[0]?.config.credential_name ||
      cachedVendorCreds[discoveryVendor]?.name ||
      "API KEY 1";
    const discoveredById = new Map(discoveredList.map((item) => [item.id, item]));
    const saved = await action(
      "model-batch-discover",
      async () => {
        for (const modelId of selectedDiscoveredIds) {
          const shortName = modelId.includes("/") ? modelId.split("/").pop()! : modelId;
          const displayName = `${prefix} · ${shortName}`.slice(0, 100);
          const upstreamItem = discoveredById.get(modelId);
          const purpose = upstreamItem?.purpose ?? null;
          if (!purpose) continue;
          await adminApi("/models", {
            method: "POST",
            body: JSON.stringify({
              display_name: displayName,
              enabled: true,
              api_key: discoveryApiKey.trim() || undefined,
              source_model_id: discoveryApiKey.trim() ? undefined : discoverySourceModelId,
              config: {
                base_url: discoveryBaseUrl,
                provider: discoveryProtocol,
                model_name: modelId,
                purpose,
                thinking: upstreamItem?.reasoning === true,
                credential_name: credLabel,
                vision: upstreamItem?.vision ?? null,
                context_window: upstreamItem?.context_length ?? null,
                timeout_seconds: 30,
                probe_max_tokens: 128,
                temperature: null,
              },
            }),
          });
        }
      },
      `已成功接入 ${selectedDiscoveredIds.length} 个模型`,
    );
    if (saved) {
      setDiscoveryOpen(false);
    }
  }

  async function save(values: ModelFields) {
    const id = editing && editing !== "new" ? editing.id : null;
    const saved = await action(
      "model-save",
      () =>
        adminApi(`/models${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify({
            display_name: values.display_name,
            enabled: values.enabled,
            config: {
              ...values.config,
              purpose: values.config.purpose ?? automaticSpecs?.purpose ?? null,
              vision:
                values.config.vision !== undefined
                  ? values.config.vision
                  : (automaticSpecs?.vision ?? null),
              context_window:
                values.config.context_window ?? automaticSpecs?.context_window ?? null,
            },
            api_key: values.api_key || undefined,
            source_model_id:
              !id && !values.api_key && values.source_model_id ? values.source_model_id : undefined,
          }),
        }),
      "模型已保存",
    );
    if (saved) close();
  }

  function openCredentialModal(provider: BuiltinProviderMeta) {
    const existingModels = groupedModels[provider.key] ?? [];
    const primaryModel = existingModels[0];
    const cached = cachedVendorCreds[provider.key];
    setCredPopoverOpen((prev) => ({ ...prev, [provider.key]: false }));
    setCredModalProvider(provider);
    setCredName(primaryModel?.config.credential_name || cached?.name || "API KEY 1");
    setCredApiKey(cached?.apiKey ?? "");
    setCredBaseUrl(primaryModel?.config.base_url || cached?.baseUrl || provider.defaultBaseUrl);
    setCredError(null);
  }

  async function saveProviderCredential() {
    if (!credModalProvider) return;
    const provider = credModalProvider;
    const existingModels = groupedModels[provider.key] ?? [];
    const primaryModel = existingModels[0];
    const trimmedKey = credApiKey.trim();
    const trimmedUrl = (credBaseUrl.trim() || provider.defaultBaseUrl).replace(/\/+$/, "");
    const trimmedCredName = credName.trim() || "API KEY 1";

    if (!trimmedKey && !primaryModel) {
      setCredError("请输入您的 API Key");
      return;
    }
    setCredError(null);

    if (existingModels.length > 0) {
      const ok = await action(
        `provider-cred-${provider.key}`,
        async () => {
          for (const m of existingModels) {
            await adminApi(`/models/${m.id}`, {
              method: "PUT",
              body: JSON.stringify({
                display_name: m.display_name,
                enabled: m.enabled,
                api_key: trimmedKey || undefined,
                config: {
                  ...m.config,
                  base_url: trimmedUrl,
                  credential_name: trimmedCredName,
                },
              }),
            });
          }
        },
        `${provider.name} API 密钥凭据已保存`,
      );
      if (ok) {
        setCredModalProvider(null);
      }
      return;
    }

    setDiscovering(true);
    try {
      const res = await adminApi<DiscoveryResponse>("/models/discover", {
        method: "POST",
        body: JSON.stringify({
          base_url: trimmedUrl,
          provider: provider.defaultProviderProtocol,
          api_key: trimmedKey,
        }),
      });
      setCachedVendorCreds((prev) => ({
        ...prev,
        [provider.key]: { name: trimmedCredName, apiKey: trimmedKey, baseUrl: trimmedUrl },
      }));
      setCredModalProvider(null);
      setDiscoveryVendor(provider.key);
      setDiscoveryBaseUrl(trimmedUrl);
      setDiscoveryProtocol(provider.defaultProviderProtocol);
      setDiscoveryApiKey(trimmedKey);
      setDiscoverySourceModelId(undefined);
      setDiscoveredList(res.models);
      setDiscoveryLatency(res.latency_ms);
      const existingNames = new Set(data.models.map((m) => m.config.model_name));
      setSelectedDiscoveredIds(
        res.models
          .filter((item) => Boolean(item.purpose))
          .map((item) => item.id)
          .filter((id) => !existingNames.has(id))
          .slice(0, 3),
      );
      setDiscoveryError(null);
      setDiscoveryOpen(true);
    } catch (err) {
      setCredError(err instanceof Error ? err.message : "API 密钥验证或探测失败，请检查密钥与地址");
    } finally {
      setDiscovering(false);
    }
  }

  async function removeProviderCredential(provider: BuiltinProviderMeta) {
    const existingModels = groupedModels[provider.key] ?? [];
    if (!existingModels.length) return;
    setCredPopoverOpen((prev) => ({ ...prev, [provider.key]: false }));
    await action(
      `provider-cred-del-${provider.key}`,
      async () => {
        for (const m of existingModels) {
          await adminApi(`/models/${m.id}`, { method: "DELETE" });
        }
      },
      `已移除 ${provider.name} 凭据与关联模型`,
    );
  }

  const currentDiscoveryMeta =
    BUILTIN_PROVIDERS.find((p) => p.key === discoveryVendor) ?? BUILTIN_PROVIDERS[0]!;
  const existingModelNames = useMemo(
    () => new Set(data.models.map((m) => m.config.model_name)),
    [data.models],
  );
  const filteredDiscovered = useMemo(() => {
    const q = discoverySearch.trim().toLowerCase();
    return discoveredList.filter((item) => {
      if (q && !item.id.toLowerCase().includes(q)) return false;
      if (discoveryTypeFilter !== "ALL") {
        if ((item.purpose ?? null) !== discoveryTypeFilter) return false;
      }
      return true;
    });
  }, [discoveredList, discoverySearch, discoveryTypeFilter]);

  function renderModelRow(m: Model) {
    const brandKey = resolveProviderGroupKey(m.config.base_url);
    const specs = projectModelSpecs(m.config, m.capabilities);
    const isDefaultModel =
      defaultModels.llm === m.id ||
      defaultModels.vision === m.id ||
      defaultModels.embedding === m.id ||
      defaultModels.rerank === m.id;
    return (
      <div key={m.id} role="row" className="eap-dify-model-row">
        <Space size={8} wrap>
          <VendorLogo vendor={brandKey} size={16} style={{ width: 26, height: 26 }} />
          <Typography.Text strong style={{ fontSize: 13.5 }}>
            {m.display_name}
          </Typography.Text>
          <span className="eap-code-pill" style={{ fontSize: 11.5 }}>
            {m.config.model_name}
          </span>
          {isDefaultModel && (
            <span
              className="eap-meta-pill"
              style={{
                background: "#eff4ff",
                color: "#155eef",
                borderColor: "#b2ccff",
              }}
            >
              默认
            </span>
          )}
          <Space size={4} wrap>
            {renderCapabilityBadges(specs)}
          </Space>
          <span className="eap-meta-pill">v{m.current_version}</span>
        </Space>
        <Space size={8} wrap>
          <Button size="small" onClick={() => open(m)}>
            编辑
          </Button>
          <Button
            size="small"
            disabled={!!busy || !specs.purpose}
            loading={busy === `model-test-${m.id}`}
            onClick={() =>
              void action(
                `model-test-${m.id}`,
                () =>
                  adminApi(`/models/${m.id}/test`, {
                    method: "POST",
                    body: JSON.stringify({ purpose: specs.purpose }),
                  }),
                "模型连接成功",
              )
            }
          >
            测试连接
          </Button>
          <Popconfirm
            title="删除此模型？"
            description="已被 Agent 引用的模型不能删除。"
            onConfirm={() =>
              action(
                `model-delete-${m.id}`,
                () => adminApi(`/models/${m.id}`, { method: "DELETE" }),
                "模型已删除",
              )
            }
          >
            <Button size="small" danger disabled={!!busy}>
              删除
            </Button>
          </Popconfirm>
          <Switch
            size="small"
            aria-label={`启用 ${m.display_name}`}
            checked={m.enabled}
            disabled={!!busy}
            onChange={(enabled) =>
              void action(`model-${m.id}`, () =>
                adminApi(`/models/${m.id}`, {
                  method: "PUT",
                  body: JSON.stringify({
                    display_name: m.display_name,
                    config: m.config,
                    enabled,
                  }),
                }),
              )
            }
          />
        </Space>
      </div>
    );
  }

  const customModels = groupedModels.custom ?? [];

  return (
    <>
      <Flex vertical gap="middle">
        <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
          <Space size={8} align="center">
            <Typography.Text strong style={{ fontSize: 14 }}>
              模型供应商 · 已接入模型 ({loading ? "…" : data.models.length})
            </Typography.Text>
            <span className="eap-meta-pill">内置 {BUILTIN_PROVIDERS.length} 家主流厂商</span>
            <Tooltip title="管理模型推理、Embedding 和 Rerank 的端点与密钥。">
              <span className="eap-help-icon">
                <HelpCircle size={14} />
              </span>
            </Tooltip>
          </Space>
          <Space wrap>
            <Tooltip
              title={
                catalogStatus?.synced_at
                  ? `能力源：models.dev（${catalogStatus.provider_count} 供应商 / ${catalogStatus.model_count} 模型，上次同步 ${new Date(catalogStatus.synced_at).toLocaleString("zh-CN")}）`
                  : "从后端实时拉取 models.dev 最新模型能力目录并补齐缺失字段"
              }
            >
              <Button
                icon={<RefreshCw size={14} />}
                loading={busy === "model-catalog-sync"}
                disabled={!!busy}
                onClick={() =>
                  void action(
                    "model-catalog-sync",
                    async () => {
                      const res = await adminApi<ModelCatalogSyncResult>("/models/catalog/sync", {
                        method: "POST",
                      });
                      setCatalogStatus(res.status);
                    },
                    "已同步最新 models.dev 模型能力库",
                  )
                }
              >
                同步能力库
              </Button>
            </Tooltip>
            <Button icon={<Brain size={14} />} onClick={() => setDefaultModelModalOpen(true)}>
              默认模型设置
              {(!defaultModels.llm ||
                !defaultModels.vision ||
                !defaultModels.embedding ||
                !defaultModels.rerank) && (
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: "50%",
                    background: "#f79009",
                    display: "inline-block",
                    marginLeft: 4,
                  }}
                />
              )}
            </Button>
            <Button type="primary" icon={<Plus size={14} />} onClick={() => open("new")}>
              新建模型
            </Button>
            <Button
              icon={<Compass size={14} />}
              onClick={() => openDiscovery(sortedProviders[0] ?? BUILTIN_PROVIDERS[0]!)}
            >
              发现模型
            </Button>
            <Button
              icon={<Download size={14} />}
              loading={busy === "model-import"}
              disabled={!!busy}
              onClick={() =>
                void action(
                  "model-import",
                  () => adminApi("/models/import-local", { method: "POST" }),
                  "已导入本机模型",
                )
              }
            >
              导入本机模型
            </Button>
          </Space>
        </Flex>

        <PanelBoundary
          loading={loading}
          skeleton={
            <Flex vertical gap={12}>
              {[0, 1, 2].map((key) => (
                <div key={key} className="eap-provider-card">
                  <div className="eap-provider-header" style={{ background: "#fcfcfd" }}>
                    <Skeleton active paragraph={{ rows: 1 }} />
                  </div>
                </div>
              ))}
            </Flex>
          }
        >
          <Flex vertical gap={12}>
            {customModels.length > 0 && (
              <div className="eap-provider-card is-configured">
                <div
                  className="eap-provider-header"
                  style={{ background: "linear-gradient(135deg, #f5f8ff 0%, #ffffff 100%)" }}
                >
                  <Space size={14} align="start">
                    <VendorLogo vendor="custom" size={24} />
                    <div>
                      <Space size={8} align="center">
                        <Typography.Text strong style={{ fontSize: 15 }}>
                          自定义 OpenAI 兼容供应商
                        </Typography.Text>
                        <span className="eap-meta-pill">openai-compatible</span>
                      </Space>
                    </div>
                  </Space>
                  <Space size={10}>
                    <span className="eap-corner-badge is-published">
                      <span className="eap-status-dot is-green" />
                      API-KEY · {customModels.length}
                    </span>
                    <Button size="small" icon={<Plus size={13} />} onClick={() => open("new")}>
                      添加模型
                    </Button>
                  </Space>
                </div>
                <div className="eap-provider-models-panel">
                  {customModels.map((m) => renderModelRow(m))}
                </div>
              </div>
            )}

            {sortedProviders.map((provider) => {
              const providerModels = groupedModels[provider.key] ?? [];
              const expanded = isCardExpanded(provider.key, providerModels.length);
              const credentialLabel = providerModels[0]?.config.credential_name || "API KEY 1";

              return (
                <div
                  key={provider.key}
                  className={`eap-provider-card ${providerModels.length > 0 ? "is-configured" : ""}`}
                >
                  <div
                    className="eap-provider-header"
                    style={{
                      background:
                        providerModels.length > 0
                          ? provider.accentBg
                          : "linear-gradient(135deg, #f9fafb 0%, #ffffff 100%)",
                    }}
                  >
                    <Space size={14} align="start">
                      <VendorLogo vendor={provider.key} size={24} />
                      <div>
                        <Space size={8} align="center" wrap>
                          <Typography.Text strong style={{ fontSize: 15 }}>
                            {provider.name}
                          </Typography.Text>
                          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                            {provider.enName}
                          </Typography.Text>
                          <span className="eap-code-pill" style={{ fontSize: 11 }}>
                            {provider.host}
                          </span>
                        </Space>
                        <Typography.Text
                          type="secondary"
                          style={{ display: "block", fontSize: 12, marginTop: 2 }}
                        >
                          {provider.description}
                        </Typography.Text>
                      </div>
                    </Space>

                    {/* Dify-style right-side Credential Box */}
                    <div className="eap-dify-cred-box">
                      <div className="eap-dify-cred-label">
                        <span
                          className={`eap-status-dot ${
                            providerModels.length > 0 ? "is-green" : "is-gray"
                          }`}
                        />
                        <span>{providerModels.length > 0 ? credentialLabel : "需要 API 密钥"}</span>
                      </div>
                      {providerModels.length > 0 ? (
                        <Popover
                          trigger="click"
                          placement="bottomRight"
                          open={!!credPopoverOpen[provider.key]}
                          onOpenChange={(v) =>
                            setCredPopoverOpen((prev) => ({ ...prev, [provider.key]: v }))
                          }
                          content={
                            <div className="eap-dify-cred-popover">
                              <div className="eap-dify-cred-popover-title">API 密钥</div>
                              <div className="eap-dify-cred-item">
                                <Space size={6}>
                                  <Check size={14} color="#155eef" />
                                  <span className="eap-status-dot is-green" />
                                  <Typography.Text style={{ fontSize: 13 }}>
                                    {credentialLabel}
                                  </Typography.Text>
                                </Space>
                                <Space size={4}>
                                  <Tooltip title="编辑 API 密钥凭据">
                                    <Button
                                      type="text"
                                      size="small"
                                      icon={<SlidersHorizontal size={13} />}
                                      onClick={() => openCredentialModal(provider)}
                                    />
                                  </Tooltip>
                                  <Popconfirm
                                    title="删除此供应商凭据？"
                                    description="已被 Agent 引用的模型不能删除。"
                                    onConfirm={() => void removeProviderCredential(provider)}
                                  >
                                    <Button
                                      type="text"
                                      size="small"
                                      danger
                                      icon={<Trash2 size={13} />}
                                    />
                                  </Popconfirm>
                                </Space>
                              </div>
                              <Button block onClick={() => openCredentialModal(provider)}>
                                添加 API 密钥
                              </Button>
                            </div>
                          }
                        >
                          <button type="button" className="eap-dify-cred-btn">
                            <SlidersHorizontal size={13} />
                            <span>配置</span>
                          </button>
                        </Popover>
                      ) : (
                        <button
                          type="button"
                          className="eap-dify-cred-btn"
                          onClick={() => openCredentialModal(provider)}
                        >
                          <SlidersHorizontal size={13} />
                          <span>配置</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Dify-style bottom action bar: N 个模型 (left) + 添加模型 / 发现模型 (right) */}
                  <div className="eap-provider-footer-bar">
                    {providerModels.length > 0 ? (
                      <span
                        className="eap-provider-toggle"
                        style={{ marginTop: 0 }}
                        onClick={() => toggleCard(provider.key, providerModels.length)}
                      >
                        {providerModels.length} 个模型
                        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </span>
                    ) : (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        配置 API 密钥后可从远端发现或添加模型
                      </Typography.Text>
                    )}
                    <Space size={10}>
                      <Button
                        size="small"
                        type="text"
                        icon={<Compass size={13} />}
                        onClick={() => openDiscovery(provider)}
                      >
                        发现模型
                      </Button>
                      <Button
                        size="small"
                        type="text"
                        icon={<Plus size={13} />}
                        onClick={() => {
                          open("new");
                          setTimeout(() => applyVendorInDrawer(provider), 0);
                        }}
                      >
                        添加模型
                      </Button>
                    </Space>
                  </div>

                  {expanded && providerModels.length > 0 && (
                    <div className="eap-provider-models-panel">
                      {providerModels.map((m) => renderModelRow(m))}
                    </div>
                  )}
                </div>
              );
            })}
          </Flex>
        </PanelBoundary>
      </Flex>

      {/* 新建 / 编辑模型 Drawer */}
      <Drawer
        title={
          <Space size={8}>
            <VendorLogo vendor={presetVendor} size={18} style={{ width: 28, height: 28 }} />
            <span>{editing === "new" ? "新建模型" : "编辑模型"}</span>
          </Space>
        }
        open={!!editing}
        onClose={close}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={close}>取消</Button>
            <Button type="primary" loading={busy === "model-save"} onClick={() => form.submit()}>
              确定
            </Button>
          </Flex>
        }
      >
        {editing === "new" && (
          <div className="eap-config-section" style={{ marginBottom: 14 }}>
            <Typography.Text
              strong
              style={{ display: "block", fontSize: 12.5, marginBottom: 8, color: "#344054" }}
            >
              快速选择内置模型供应商
            </Typography.Text>
            <Space size={[8, 8]} wrap>
              {BUILTIN_PROVIDERS.map((p) => (
                <span
                  key={p.key}
                  className={`eap-vendor-pill ${presetVendor === p.key ? "is-active" : ""}`}
                  onClick={() => applyVendorInDrawer(p)}
                >
                  <VendorLogo vendor={p.key} size={14} style={{ width: 22, height: 22 }} />
                  {p.name}
                </span>
              ))}
            </Space>
          </div>
        )}

        <Form<ModelFields>
          key={editing === "new" ? "new" : editing?.id}
          name="model-editor"
          form={form}
          layout="vertical"
          onFinish={(values) => void save(values)}
          initialValues={
            editing && editing !== "new"
              ? editing
              : {
                  enabled: true,
                  config: {
                    provider: "auto",
                    thinking: true,
                    timeout_seconds: 30,
                    probe_max_tokens: 128,
                    temperature: null,
                  },
                }
          }
        >
          <Form.Item name="source_model_id" hidden>
            <Input />
          </Form.Item>
          <div className="eap-config-section">
            <Form.Item
              name="display_name"
              label="名称"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input maxLength={100} placeholder="如 DeepSeek V3 / 通义千问 Plus / Kimi K2" />
            </Form.Item>
            <Form.Item name={["config", "provider"]} label="供应商" rules={[{ required: true }]}>
              <Select
                options={[
                  { value: "auto", label: "自动识别" },
                  { value: "deepseek", label: "DeepSeek" },
                  { value: "openai-compatible", label: "OpenAI 兼容协议" },
                ]}
              />
            </Form.Item>
            <Form.Item
              name={["config", "base_url"]}
              label="API 地址"
              rules={[{ required: true, type: "url" }]}
            >
              <Input placeholder="https://api.deepseek.com" />
            </Form.Item>
            <Form.Item
              name={["config", "model_name"]}
              label="模型 ID"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input maxLength={256} placeholder="如 deepseek-chat / qwen-plus / kimi-k2" />
            </Form.Item>
            <Form.Item
              name={["config", "purpose"]}
              label="用途"
              rules={[
                {
                  validator: async (_, value: ModelPurpose | null | undefined) => {
                    if (!value && !automaticPurpose) throw new Error("请选择模型用途");
                  },
                },
              ]}
            >
              <Select
                allowClear
                placeholder={
                  automaticPurpose
                    ? `自动识别为 ${MODEL_PURPOSE_LABELS[automaticPurpose]}`
                    : "选择模型用途"
                }
                options={Object.entries(MODEL_PURPOSE_LABELS).map(([value, label]) => ({
                  value,
                  label,
                }))}
              />
            </Form.Item>
            <Form.Item
              name="api_key"
              label="API Key"
              rules={[
                {
                  validator: async (_, value: string | undefined) => {
                    if (editing !== "new") return;
                    const sourceId = form.getFieldValue("source_model_id") as string | undefined;
                    if (value?.trim() || sourceId) return;
                    throw new Error("请输入 API Key");
                  },
                },
              ]}
              style={{ marginBottom: 0 }}
            >
              <Input.Password
                autoComplete="new-password"
                placeholder={
                  editing !== "new"
                    ? "留空保留现有密钥"
                    : form.getFieldValue("source_model_id")
                      ? "留空将自动复用该供应商已保存的 API 密钥"
                      : "输入模型供应商 API 密钥"
                }
              />
            </Form.Item>
          </div>

          <div className="eap-config-section">
            <Row gutter={12}>
              <Col span={8}>
                <Form.Item
                  name={["config", "thinking"]}
                  label="推理思考 (Reasoning)"
                  valuePropName="checked"
                >
                  <Switch />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name={["config", "vision"]} label="图片输入">
                  <Select
                    allowClear
                    placeholder={
                      automaticSpecs?.vision === true
                        ? "自动识别为支持"
                        : automaticSpecs?.vision === false
                          ? "自动识别为不支持"
                          : "未声明"
                    }
                    options={[
                      { value: true, label: "支持" },
                      { value: false, label: "不支持" },
                    ]}
                  />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="enabled" label="启用" valuePropName="checked">
                  <Switch />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name={["config", "context_window"]}
                  label="上下文长度 (Tokens，留空按后端 models.dev 自动填充)"
                >
                  <InputNumber
                    min={512}
                    max={20000000}
                    step={1024}
                    placeholder="如 131072 (128K) / 1000000 (1M)"
                    style={{ width: "100%" }}
                  />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name={["config", "temperature"]} label="Temperature">
                  <InputNumber min={0} max={2} step={0.1} style={{ width: "100%" }} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name={["config", "timeout_seconds"]}
                  label="请求超时（秒）"
                  rules={[{ required: true }]}
                  style={{ marginBottom: 0 }}
                >
                  <InputNumber min={1} max={120} style={{ width: "100%" }} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name={["config", "probe_max_tokens"]}
                  label="连接测试输出上限"
                  rules={[{ required: true }]}
                  style={{ marginBottom: 0 }}
                >
                  <InputNumber min={16} max={4096} style={{ width: "100%" }} />
                </Form.Item>
              </Col>
            </Row>
          </div>
        </Form>
      </Drawer>

      {/* 模型发现 Drawer */}
      <Drawer
        title={
          <Space size={8}>
            <VendorLogo vendor={discoveryVendor} size={18} style={{ width: 28, height: 28 }} />
            <span>{currentDiscoveryMeta.name} · 发现远端模型 (/models)</span>
          </Space>
        }
        open={discoveryOpen}
        onClose={() => setDiscoveryOpen(false)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="space-between" align="center">
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              已勾选 {selectedDiscoveredIds.length} 个待接入模型
            </Typography.Text>
            <Space>
              <Button onClick={() => setDiscoveryOpen(false)}>关闭</Button>
              <Button
                type="primary"
                disabled={selectedDiscoveredIds.length === 0 || !!busy}
                loading={busy === "model-batch-discover"}
                onClick={() => void batchRegisterDiscovered()}
              >
                批量接入选中模型 ({selectedDiscoveredIds.length})
              </Button>
            </Space>
          </Flex>
        }
      >
        <Flex vertical gap={14}>
          <div className="eap-config-section" style={{ marginBottom: 0 }}>
            <Typography.Text
              strong
              style={{ display: "block", fontSize: 12.5, marginBottom: 8, color: "#344054" }}
            >
              1. 选择要探测的模型供应商
            </Typography.Text>
            <Space size={[8, 8]} wrap style={{ marginBottom: 12 }}>
              {BUILTIN_PROVIDERS.map((p) => (
                <span
                  key={p.key}
                  className={`eap-vendor-pill ${discoveryVendor === p.key ? "is-active" : ""}`}
                  onClick={() => switchDiscoveryVendor(p)}
                >
                  <VendorLogo vendor={p.key} size={14} style={{ width: 22, height: 22 }} />
                  {p.name}
                </span>
              ))}
            </Space>

            <Flex gap={10} align="flex-end">
              <div style={{ flex: 1 }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  API Base URL
                </Typography.Text>
                <Input
                  style={{ marginTop: 4 }}
                  value={discoveryBaseUrl}
                  onChange={(e) => setDiscoveryBaseUrl(e.target.value)}
                  placeholder={currentDiscoveryMeta.defaultBaseUrl}
                />
              </div>
              {!discoverySourceModelId && (
                <div style={{ flex: 1 }}>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    API Key
                  </Typography.Text>
                  <Input.Password
                    style={{ marginTop: 4 }}
                    value={discoveryApiKey}
                    onChange={(e) => setDiscoveryApiKey(e.target.value)}
                    placeholder={`在此输入您的 ${currentDiscoveryMeta.name} API Key`}
                  />
                </div>
              )}
              <Button
                type="primary"
                icon={<Sparkles size={14} />}
                loading={discovering}
                onClick={() => void runModelDiscovery()}
              >
                探测远端 /models
              </Button>
            </Flex>
          </div>

          {discoveryError && <Alert type="warning" showIcon message={discoveryError} />}

          <div className="eap-config-section" style={{ marginBottom: 0 }}>
            <Flex justify="space-between" align="center" style={{ marginBottom: 10 }}>
              <Space size={8}>
                <Typography.Text strong style={{ fontSize: 13 }}>
                  远端官方接口返回模型 ({discoveredList.length})
                </Typography.Text>
                {discoveryLatency !== null && (
                  <span className="eap-corner-badge is-published">
                    探测成功 · {discoveryLatency} ms
                  </span>
                )}
              </Space>
              {discoveredList.length > 5 && (
                <Space size={6} wrap>
                  {(
                    [
                      { key: "ALL", label: "全部" },
                      { key: "inference", label: MODEL_PURPOSE_LABELS.inference },
                      { key: "embedding", label: MODEL_PURPOSE_LABELS.embedding },
                      { key: "rerank", label: MODEL_PURPOSE_LABELS.rerank },
                    ] as const
                  ).map((tab) => (
                    <span
                      key={tab.key}
                      className="eap-meta-pill"
                      style={
                        discoveryTypeFilter === tab.key
                          ? {
                              cursor: "pointer",
                              background: "#eff4ff",
                              color: "#155eef",
                              borderColor: "#b2ccff",
                            }
                          : { cursor: "pointer" }
                      }
                      onClick={() => setDiscoveryTypeFilter(tab.key)}
                    >
                      {tab.label}
                    </span>
                  ))}
                  <Input
                    size="small"
                    prefix={<Search size={12} />}
                    placeholder="筛选模型 ID..."
                    style={{ width: 170 }}
                    value={discoverySearch}
                    onChange={(e) => setDiscoverySearch(e.target.value)}
                  />
                </Space>
              )}
            </Flex>

            {discoveredList.length === 0 ? (
              <div
                style={{
                  padding: "28px 16px",
                  textAlign: "center",
                  color: "#667085",
                  fontSize: 12.5,
                  background: "#f9fafb",
                  borderRadius: 8,
                  border: "1px dashed #e4e7ec",
                }}
              >
                点击上方「探测远端 /models」，实时调用该供应商官方 GET /models
                接口获取当前账号可用模型列表
              </div>
            ) : (
              filteredDiscovered.map((item) => {
                const alreadyAdded = existingModelNames.has(item.id);
                const checked = selectedDiscoveredIds.includes(item.id);
                const itemSpecs = specsFromDiscovered(item);
                const canRegister = !alreadyAdded && itemSpecs.purpose !== null;
                return (
                  <div
                    key={item.id}
                    className="eap-dify-model-row"
                    style={{ cursor: canRegister ? "pointer" : "default" }}
                    title={itemSpecs.purpose ? undefined : "请通过新建模型手动选择用途"}
                    onClick={() => {
                      if (!canRegister) return;
                      setSelectedDiscoveredIds((prev) =>
                        prev.includes(item.id)
                          ? prev.filter((id) => id !== item.id)
                          : [...prev, item.id],
                      );
                    }}
                  >
                    <Space size={8} wrap>
                      <Checkbox checked={checked} disabled={!canRegister} />
                      <VendorLogo
                        vendor={resolveProviderGroupKey(discoveryBaseUrl)}
                        size={15}
                        style={{ width: 25, height: 25 }}
                      />
                      <Typography.Text strong style={{ fontSize: 13 }}>
                        {item.id}
                      </Typography.Text>
                      <Space size={4} wrap>
                        {renderCapabilityBadges(itemSpecs)}
                      </Space>
                    </Space>
                    <Space size={6}>
                      <span className="eap-meta-pill">
                        {item.owned_by ?? currentDiscoveryMeta.enName}
                      </span>
                      {alreadyAdded ? (
                        <span className="eap-corner-badge is-published">已接入</span>
                      ) : (
                        <span className="eap-meta-pill">可勾选接入</span>
                      )}
                    </Space>
                  </div>
                );
              })
            )}
          </div>
        </Flex>
      </Drawer>

      {/* Dify 风格：API 密钥授权配置 Modal */}
      <Modal
        open={!!credModalProvider}
        onCancel={() => setCredModalProvider(null)}
        footer={null}
        width={520}
        centered
        destroyOnHidden
        title={null}
      >
        {credModalProvider && (
          <div>
            <div style={{ marginBottom: 18 }}>
              <Typography.Title level={4} style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>
                API 密钥授权配置
              </Typography.Title>
              <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                配置凭据后，工作空间中的所有成员都可以在编排应用时使用此供应商模型。
              </Typography.Text>
            </div>

            {credError && (
              <Alert type="warning" showIcon message={credError} style={{ marginBottom: 14 }} />
            )}

            <Flex vertical gap={14}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 500, color: "#344054", marginBottom: 6 }}>
                  凭据名称
                </div>
                <Input
                  className="eap-dify-input"
                  value={credName}
                  onChange={(e) => setCredName(e.target.value)}
                  placeholder="请输入，如 API KEY 1"
                />
              </div>

              <div>
                <div style={{ fontSize: 13, fontWeight: 500, color: "#344054", marginBottom: 6 }}>
                  API Key <span style={{ color: "#f04438" }}>*</span>
                </div>
                <Input.Password
                  className="eap-dify-input"
                  value={credApiKey}
                  onChange={(e) => setCredApiKey(e.target.value)}
                  placeholder={
                    (groupedModels[credModalProvider.key]?.length ?? 0) > 0
                      ? "在此输入新的 API Key（留空则保留当前已加密存储的密钥）"
                      : "在此输入您的 API Key"
                  }
                />
              </div>

              <div>
                <div style={{ fontSize: 13, fontWeight: 500, color: "#344054", marginBottom: 6 }}>
                  API Base URL
                </div>
                <Input
                  className="eap-dify-input"
                  value={credBaseUrl}
                  onChange={(e) => setCredBaseUrl(e.target.value)}
                  placeholder={`Base URL, e.g. ${credModalProvider.defaultBaseUrl}`}
                />
              </div>
            </Flex>

            <Flex justify="space-between" align="center" style={{ marginTop: 22 }}>
              {credModalProvider.keyHelpUrl ? (
                <a
                  href={credModalProvider.keyHelpUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 13,
                    color: "#155eef",
                    fontWeight: 500,
                  }}
                >
                  从{credModalProvider.name}获取 API Key <ExternalLink size={13} />
                </a>
              ) : (
                <span />
              )}
              <Space size={8}>
                <Button onClick={() => setCredModalProvider(null)}>取消</Button>
                <Button
                  type="primary"
                  loading={discovering || busy === `provider-cred-${credModalProvider.key}`}
                  onClick={() => void saveProviderCredential()}
                >
                  保存
                </Button>
              </Space>
            </Flex>

            <div className="eap-dify-encrypted-footer">
              <Lock size={12} />
              <span>您的密钥将使用 AES-GCM 密钥保险箱技术进行加密和存储。</span>
            </div>
          </div>
        )}
      </Modal>

      <SystemModelSettingsModal
        open={defaultModelModalOpen}
        onClose={() => setDefaultModelModalOpen(false)}
        models={data.models}
      />
    </>
  );
}
