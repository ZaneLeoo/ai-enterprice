import { useEffect, useMemo, useState } from "react";
import { Button, Flex, Input, Modal, Popover, Space, Tooltip, Typography, message } from "antd";
import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  HelpCircle,
  Search,
  SlidersHorizontal,
  Wrench,
  XCircle,
} from "lucide-react";
import type { Model } from "./catalog";
import {
  filterModelsByType,
  readStoredDefaultModels,
  resolveDefaultModelId,
  SYSTEM_DEFAULT_MODELS_EVENT,
  type SystemDefaultModelsConfig,
  writeStoredDefaultModels,
} from "./knowledgeConfig";
import { VendorLogo } from "./ProviderLogos";
import {
  BUILTIN_PROVIDERS,
  type VendorKey,
  resolveModelBrandKey,
  resolveModelSpecs,
  resolveProviderGroupKey,
} from "./providerCatalog";

function useSystemDefaultModels(models: Model[]) {
  const [stored, setStored] = useState<SystemDefaultModelsConfig>(() => readStoredDefaultModels());

  useEffect(() => {
    const handler = () => setStored(readStoredDefaultModels());
    window.addEventListener(SYSTEM_DEFAULT_MODELS_EVENT, handler);
    window.addEventListener("storage", handler);
    return () => {
      window.removeEventListener(SYSTEM_DEFAULT_MODELS_EVENT, handler);
      window.removeEventListener("storage", handler);
    };
  }, []);

  const effective = useMemo(
    () => ({
      llm: resolveDefaultModelId(models, "LLM", stored),
      embedding: resolveDefaultModelId(models, "TEXT EMBEDDING", stored),
      rerank: resolveDefaultModelId(models, "RERANK", stored),
    }),
    [models, stored],
  );

  const updateDefaults = (next: SystemDefaultModelsConfig) => {
    writeStoredDefaultModels(next);
    setStored(next);
  };

  return { stored, effective, updateDefaults };
}

function matchProviderKey(m: Model): VendorKey {
  const byHost = resolveProviderGroupKey(m.config.base_url);
  if (byHost !== "custom") return byHost;
  const byBrand = resolveModelBrandKey(m.config.model_name, m.display_name, m.config.base_url);
  if (BUILTIN_PROVIDERS.some((p) => p.key === byBrand)) return byBrand;
  return "custom";
}

function providerDisplayName(key: VendorKey): string {
  const found = BUILTIN_PROVIDERS.find((p) => p.key === key);
  return found ? found.name : "自定义供应商";
}

export function DifyModelSelector({
  models,
  modelType,
  value,
  onChange,
  placeholder = "设置默认模型",
  allowClear = false,
  clearLabel,
  showModelMeta = true,
  useSystemDefaultWhenEmpty = false,
  fallbackEnvLabel,
  size = "middle",
  disabled = false,
  ariaLabel,
  onOpenSystemModelSettings,
}: {
  models: Model[];
  modelType: "LLM" | "TEXT EMBEDDING" | "RERANK";
  value?: string | null | undefined;
  onChange?: (modelId: string | null) => void;
  placeholder?: string;
  allowClear?: boolean;
  clearLabel?: string;
  showModelMeta?: boolean;
  useSystemDefaultWhenEmpty?: boolean;
  fallbackEnvLabel?: string;
  size?: "small" | "middle";
  disabled?: boolean;
  ariaLabel?: string;
  onOpenSystemModelSettings?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const { effective } = useSystemDefaultModels(models);

  const candidates = useMemo(() => filterModelsByType(models, modelType), [models, modelType]);
  const defaultIdForType =
    modelType === "TEXT EMBEDDING"
      ? effective.embedding
      : modelType === "RERANK"
        ? effective.rerank
        : effective.llm;

  const resolvedValue = value ?? (useSystemDefaultWhenEmpty ? defaultIdForType : null);

  const selectedModel = useMemo(
    () => (resolvedValue ? (models.find((m) => m.id === resolvedValue) ?? null) : null),
    [models, resolvedValue],
  );

  const filteredCandidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((m) => {
      const pKey = matchProviderKey(m);
      const pName = providerDisplayName(pKey).toLowerCase();
      return (
        m.config.model_name.toLowerCase().includes(q) ||
        m.display_name.toLowerCase().includes(q) ||
        pName.includes(q)
      );
    });
  }, [candidates, search]);

  const groupedProviders = useMemo(() => {
    const map = new Map<VendorKey, Model[]>();
    for (const m of filteredCandidates) {
      const key = matchProviderKey(m);
      const list = map.get(key) ?? [];
      list.push(m);
      map.set(key, list);
    }
    return Array.from(map.entries()).map(([vendorKey, items]) => ({
      vendorKey,
      providerName: providerDisplayName(vendorKey),
      credentialName: items[0]?.config.credential_name?.trim() || "API KEY 1",
      items,
    }));
  }, [filteredCandidates]);

  const selectedBrand: VendorKey | null = selectedModel
    ? resolveModelBrandKey(
        selectedModel.config.model_name,
        selectedModel.display_name,
        selectedModel.config.base_url,
      )
    : fallbackEnvLabel
      ? "qwen"
      : null;

  const selectedSpecs = selectedModel
    ? resolveModelSpecs(selectedModel.config.model_name, {
        thinking: selectedModel.config.thinking,
        vision: selectedModel.config.vision,
        context_window: selectedModel.config.context_window,
      })
    : null;

  const renderHoverPreviewCard = (m: Model, brand: VendorKey) => {
    const specs = resolveModelSpecs(m.config.model_name, {
      thinking: m.config.thinking,
      vision: m.config.vision,
      context_window: m.config.context_window,
    });
    const hasCapabilities = specs.vision || specs.toolCall || specs.reasoning;
    return (
      <div style={{ width: 210, padding: "2px 0" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 6 }}>
          <VendorLogo
            vendor={brand}
            size={18}
            style={{ width: 24, height: 24, borderRadius: 6, flexShrink: 0 }}
          />
          <div
            style={{
              fontSize: 13.5,
              fontWeight: 600,
              color: "#101828",
              wordBreak: "break-word",
              lineHeight: 1.35,
            }}
          >
            {m.config.model_name}
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 8 }}>
          <span className="eap-dify-badge" style={{ fontSize: 10, padding: "0 4px" }}>
            {specs.modelType}
          </span>
          {specs.modelType === "LLM" && (
            <span
              className={`eap-dify-badge ${specs.reasoning ? "is-reasoning" : ""}`}
              style={{ fontSize: 10, padding: "0 4px" }}
            >
              {specs.reasoning ? "REASONING" : "CHAT"}
            </span>
          )}
          {specs.contextLabel && (
            <span className="eap-dify-badge is-context" style={{ fontSize: 10, padding: "0 4px" }}>
              {specs.contextLabel}
            </span>
          )}
        </div>

        {hasCapabilities && (
          <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid #f2f4f7" }}>
            <div
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                color: "#98a2b3",
                marginBottom: 5,
                letterSpacing: "0.02em",
              }}
            >
              模型能力
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
              {specs.reasoning && (
                <span className="eap-dify-badge is-reasoning" style={{ fontSize: 10, gap: 3 }}>
                  <Brain size={10} /> 深度思考
                </span>
              )}
              {specs.vision && (
                <span className="eap-dify-badge is-vision" style={{ fontSize: 10, gap: 3 }}>
                  <Eye size={10} /> 视觉理解
                </span>
              )}
              {specs.toolCall && (
                <span className="eap-dify-badge" style={{ fontSize: 10, gap: 3 }}>
                  <Wrench size={10} /> 工具调用
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  const popupContent = (
    <div className="eap-dify-model-popup" onClick={(e) => e.stopPropagation()}>
      <div style={{ padding: "8px 8px 6px", borderBottom: "1px solid #f2f4f7" }}>
        <Input
          size="small"
          prefix={<Search size={13} color="#667085" />}
          placeholder="搜索模型"
          allowClear
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ borderRadius: 7 }}
        />
      </div>

      <div style={{ maxHeight: 320, overflowY: "auto", overflowX: "hidden", padding: "4px 0" }}>
        {groupedProviders.length === 0 ? (
          <div style={{ padding: "20px 16px", textAlign: "center" }}>
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12.5, display: "block", marginBottom: 4 }}
            >
              {candidates.length === 0
                ? `模型库中暂无已启用的 ${modelType === "LLM" ? "语言推理" : modelType === "TEXT EMBEDDING" ? "Embedding 向量" : "Rerank 重排"} 模型`
                : "未找到匹配的模型"}
            </Typography.Text>
            {candidates.length === 0 && (
              <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                请前往「模型库 → 发现模型」勾选添加对应类型的模型。
              </Typography.Text>
            )}
          </div>
        ) : (
          groupedProviders.map((group) => {
            const isCollapsed = Boolean(collapsedGroups[group.vendorKey]);
            return (
              <div key={group.vendorKey} style={{ marginBottom: 4 }}>
                <div
                  className="eap-dify-model-group-header"
                  onClick={() =>
                    setCollapsedGroups((prev) => ({
                      ...prev,
                      [group.vendorKey]: !prev[group.vendorKey],
                    }))
                  }
                >
                  <Space size={4} align="center">
                    <span>{group.providerName}</span>
                    {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  </Space>
                  <Space size={5} align="center">
                    <span className="eap-status-dot is-green" />
                    <span style={{ fontSize: 11.5, color: "#475467" }}>{group.credentialName}</span>
                  </Space>
                </div>

                {!isCollapsed &&
                  group.items.map((item) => {
                    const brand = resolveModelBrandKey(
                      item.config.model_name,
                      item.display_name,
                      item.config.base_url,
                    );
                    const isSelected = resolvedValue === item.id;
                    const isDefault = defaultIdForType === item.id;
                    const hasCustomAlias = Boolean(
                      item.display_name && item.display_name !== item.config.model_name,
                    );
                    return (
                      <Popover
                        key={item.id}
                        placement="rightTop"
                        trigger="hover"
                        mouseEnterDelay={0.15}
                        arrow={false}
                        content={renderHoverPreviewCard(item, brand)}
                      >
                        <div
                          role="option"
                          aria-selected={isSelected}
                          className={`eap-dify-model-option ${isSelected ? "is-selected" : ""}`}
                          onClick={() => {
                            onChange?.(item.id);
                            setOpen(false);
                            setSearch("");
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 8,
                              minWidth: 0,
                              flex: 1,
                              overflow: "hidden",
                            }}
                          >
                            <VendorLogo
                              vendor={brand}
                              size={16}
                              style={{ width: 20, height: 20, borderRadius: 5, flexShrink: 0 }}
                            />
                            <span
                              style={{
                                fontSize: 13,
                                fontWeight: isSelected ? 600 : 500,
                                color: "#101828",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                              title={item.config.model_name}
                            >
                              {item.config.model_name}
                            </span>
                            {hasCustomAlias && (
                              <span
                                style={{
                                  position: "absolute",
                                  inset: 0,
                                  opacity: 0,
                                  zIndex: 2,
                                }}
                              >
                                {item.display_name}
                              </span>
                            )}
                          </div>

                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                              flexShrink: 0,
                            }}
                          >
                            {isDefault && showModelMeta && (
                              <span
                                className="eap-meta-pill"
                                style={{
                                  fontSize: 10,
                                  padding: "0 5px",
                                  lineHeight: "18px",
                                  whiteSpace: "nowrap",
                                  flexShrink: 0,
                                  background: "#eff4ff",
                                  color: "#155eef",
                                  borderColor: "#b2ccff",
                                }}
                              >
                                默认
                              </span>
                            )}
                            {isSelected && <Check size={15} color="#155eef" strokeWidth={2.5} />}
                          </div>
                        </div>
                      </Popover>
                    );
                  })}
              </div>
            );
          })
        )}
      </div>

      {onOpenSystemModelSettings && (
        <div
          style={{
            borderTop: "1px solid #f2f4f7",
            padding: "4px 6px",
            background: "#fcfcfd",
          }}
        >
          <Button
            type="text"
            size="small"
            block
            icon={<SlidersHorizontal size={13} />}
            style={{
              justifyContent: "flex-start",
              color: "#475467",
              fontSize: 12,
              height: 30,
            }}
            onClick={() => {
              setOpen(false);
              onOpenSystemModelSettings();
            }}
          >
            默认模型设置
          </Button>
        </div>
      )}
    </div>
  );

  const showClearButton = Boolean(allowClear && selectedModel && !disabled);

  return (
    <Popover
      open={disabled ? false : open}
      onOpenChange={(next) => {
        if (disabled) return;
        setOpen(next);
        if (!next) setSearch("");
      }}
      trigger="click"
      placement="bottomLeft"
      arrow={false}
      overlayClassName="ant-select-dropdown eap-dify-model-popup-overlay"
      content={popupContent}
    >
      <div
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        tabIndex={disabled ? -1 : 0}
        className={`eap-dify-model-trigger ${size === "small" ? "is-small" : ""} ${open ? "is-open" : ""} ${disabled ? "is-disabled" : ""}`}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((prev) => !prev);
          } else if (e.key === "Escape" && open) {
            setOpen(false);
          }
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            minWidth: 0,
            flex: 1,
            overflow: "hidden",
          }}
        >
          {selectedBrand ? (
            <VendorLogo
              vendor={selectedBrand}
              size={16}
              style={{ width: 20, height: 20, borderRadius: 5, flexShrink: 0 }}
            />
          ) : (
            <span
              style={{
                width: 20,
                height: 20,
                borderRadius: 5,
                border: "1px solid #e4e7ec",
                background: "#ffffff",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#98a2b3",
                flexShrink: 0,
              }}
            >
              <Brain size={12} />
            </span>
          )}

          {selectedModel ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                minWidth: 0,
                flex: 1,
                overflow: "hidden",
              }}
            >
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: "#101828",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {selectedModel.config.model_name}
              </span>
              {showModelMeta && selectedSpecs && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    flexShrink: 0,
                  }}
                >
                  {selectedSpecs.modelType === "LLM" && (
                    <span
                      className={`eap-dify-badge ${selectedSpecs.reasoning ? "is-reasoning" : ""}`}
                      style={{ fontSize: 10, padding: "0 4px", whiteSpace: "nowrap" }}
                    >
                      {selectedSpecs.reasoning ? "REASONING" : "CHAT"}
                    </span>
                  )}
                  {selectedSpecs.contextLabel && (
                    <span
                      className="eap-dify-badge is-context"
                      style={{ fontSize: 10, padding: "0 4px", whiteSpace: "nowrap" }}
                    >
                      {selectedSpecs.contextLabel}
                    </span>
                  )}
                </div>
              )}
            </div>
          ) : fallbackEnvLabel ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                minWidth: 0,
                flex: 1,
                overflow: "hidden",
              }}
            >
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: "#344054",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {fallbackEnvLabel}
              </span>
              <span
                className="eap-meta-pill"
                style={{ fontSize: 10, padding: "0 4px", whiteSpace: "nowrap", flexShrink: 0 }}
              >
                系统默认
              </span>
            </div>
          ) : (
            <span
              style={{
                fontSize: 13,
                color: "#667085",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {placeholder}
            </span>
          )}
        </div>

        <Space size={4} align="center" style={{ flexShrink: 0 }}>
          {showClearButton && (
            <button
              type="button"
              aria-label={clearLabel ?? "清空模型"}
              className="eap-dify-model-clear-btn"
              onClick={(e) => {
                e.stopPropagation();
                onChange?.(null);
              }}
            >
              <XCircle size={14} />
            </button>
          )}
          <ChevronDown size={14} color="#667085" />
        </Space>
      </div>
    </Popover>
  );
}

function SystemModelSettingsInner({ onClose, models }: { onClose: () => void; models: Model[] }) {
  const { effective, updateDefaults } = useSystemDefaultModels(models);
  const [draftLlm, setDraftLlm] = useState<string | null>(effective.llm);
  const [draftEmbedding, setDraftEmbedding] = useState<string | null>(effective.embedding);
  const [draftRerank, setDraftRerank] = useState<string | null>(effective.rerank);

  const handleSave = () => {
    updateDefaults({
      llm: draftLlm,
      embedding: draftEmbedding,
      rerank: draftRerank,
    });
    void message.success("默认模型设置已保存");
    onClose();
  };

  return (
    <>
      <Flex vertical gap={16} style={{ paddingTop: 8 }}>
        <div>
          <Space size={4} align="center" style={{ marginBottom: 6 }}>
            <Typography.Text strong style={{ fontSize: 13, color: "#344054" }}>
              系统推理模型
            </Typography.Text>
            <Tooltip title="设置新建 Agent、会话标题生成与系统推理默认使用的语言模型。">
              <span className="eap-help-icon">
                <HelpCircle size={13} />
              </span>
            </Tooltip>
          </Space>
          <DifyModelSelector
            ariaLabel="系统推理模型"
            models={models}
            modelType="LLM"
            value={draftLlm}
            onChange={setDraftLlm}
            allowClear
            clearLabel="清空 系统推理模型"
            showModelMeta={false}
            placeholder="设置默认系统推理模型"
          />
        </div>

        <div>
          <Space size={4} align="center" style={{ marginBottom: 6 }}>
            <Typography.Text strong style={{ fontSize: 13, color: "#344054" }}>
              Embedding 模型
            </Typography.Text>
            <Tooltip title="设置知识库高质量文档分段向量化与语义检索默认使用的嵌入模型。">
              <span className="eap-help-icon">
                <HelpCircle size={13} />
              </span>
            </Tooltip>
          </Space>
          <DifyModelSelector
            ariaLabel="默认 Embedding 模型"
            models={models}
            modelType="TEXT EMBEDDING"
            value={draftEmbedding}
            onChange={setDraftEmbedding}
            allowClear
            clearLabel="清空 Embedding 模型"
            showModelMeta={false}
            placeholder="设置默认 Embedding 模型"
          />
        </div>

        <div>
          <Space size={4} align="center" style={{ marginBottom: 6 }}>
            <Typography.Text strong style={{ fontSize: 13, color: "#344054" }}>
              Rerank 模型
            </Typography.Text>
            <Tooltip title="设置知识库混合检索、向量检索与全文检索结果重排序默认使用的精排模型。">
              <span className="eap-help-icon">
                <HelpCircle size={13} />
              </span>
            </Tooltip>
          </Space>
          <DifyModelSelector
            ariaLabel="默认 Rerank 模型"
            models={models}
            modelType="RERANK"
            value={draftRerank}
            onChange={setDraftRerank}
            allowClear
            clearLabel="清空 Rerank 模型"
            showModelMeta={false}
            placeholder="设置默认 Rerank 模型"
          />
        </div>
      </Flex>
      <Flex justify="flex-end" gap={8} style={{ marginTop: 22 }}>
        <Button onClick={onClose}>取消</Button>
        <Button type="primary" onClick={handleSave}>
          保存
        </Button>
      </Flex>
    </>
  );
}

export function SystemModelSettingsModal({
  open,
  onClose,
  models,
}: {
  open: boolean;
  onClose: () => void;
  models: Model[];
}) {
  return (
    <Modal
      title={
        <div>
          <div style={{ fontSize: 16, fontWeight: 600, color: "#101828" }}>默认模型设置</div>
          <div style={{ fontSize: 12.5, fontWeight: 400, color: "#667085", marginTop: 2 }}>
            当未配置特定模型时，设置整个工作空间默认使用的模型。
          </div>
        </div>
      }
      open={open}
      onCancel={onClose}
      width={480}
      footer={null}
      destroyOnHidden
    >
      {open && <SystemModelSettingsInner onClose={onClose} models={models} />}
    </Modal>
  );
}
