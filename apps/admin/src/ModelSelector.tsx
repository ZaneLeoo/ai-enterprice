import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Flex,
  Input,
  Modal,
  Popover,
  Space,
  Tag,
  Tooltip,
  Typography,
  message,
  type InputRef,
} from "antd";
import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  HelpCircle,
  Search,
  SlidersHorizontal,
  Square,
  SquareCheck,
  Wrench,
  XCircle,
} from "lucide-react";
import { adminApi, describeError } from "./api";
import type { Model, ModelPurpose, SystemDefaultModels } from "./catalog";
import {
  filterModelsByPurpose,
  readStoredDefaultModels,
  resolveDefaultModelId,
  SYSTEM_DEFAULT_MODELS_EVENT,
  type SystemDefaultModelsConfig,
  writeStoredDefaultModels,
} from "./knowledgeConfig";
import { VendorLogo } from "./ProviderLogos";
import {
  BUILTIN_PROVIDERS,
  MODEL_PURPOSE_LABELS,
  type VendorKey,
  projectModelSpecs,
  resolveProviderGroupKey,
} from "./providerCatalog";

function useSystemDefaultModels(models: Model[], syncFromServer = false) {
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

  useEffect(() => {
    if (!syncFromServer) return;
    let active = true;
    void adminApi<SystemDefaultModels>("/models/defaults")
      .then((remote) => {
        if (!active) return;
        const next: SystemDefaultModelsConfig = {
          llm: remote.llm ?? null,
          vision: remote.vision ?? null,
          embedding: remote.embedding ?? null,
          rerank: remote.rerank ?? null,
        };
        writeStoredDefaultModels(next);
        setStored(next);
      })
      .catch(() => {
        // Keep last cached defaults when offline or unauthenticated.
      });
    return () => {
      active = false;
    };
  }, [syncFromServer]);

  const effective = useMemo(
    () => ({
      llm: resolveDefaultModelId(models, "inference", stored, false),
      vision: resolveDefaultModelId(models, "inference", stored, true),
      embedding: resolveDefaultModelId(models, "embedding", stored, false),
      rerank: resolveDefaultModelId(models, "rerank", stored, false),
    }),
    [models, stored],
  );

  const saveDefaults = async (next: SystemDefaultModelsConfig) => {
    const saved = await adminApi<SystemDefaultModels>("/models/defaults", {
      method: "PUT",
      body: JSON.stringify({
        llm: next.llm ?? null,
        vision: next.vision ?? null,
        embedding: next.embedding ?? null,
        rerank: next.rerank ?? null,
      }),
    });
    const normalized: SystemDefaultModelsConfig = {
      llm: saved.llm ?? null,
      vision: saved.vision ?? null,
      embedding: saved.embedding ?? null,
      rerank: saved.rerank ?? null,
    };
    writeStoredDefaultModels(normalized);
    setStored(normalized);
    return normalized;
  };

  return { stored, effective, saveDefaults };
}

function providerDisplayName(key: VendorKey): string {
  const found = BUILTIN_PROVIDERS.find((p) => p.key === key);
  return found ? found.name : "自定义供应商";
}

type ModelSelectorProps = {
  id?: string;
  models: Model[];
  purpose: ModelPurpose;
  requireVision?: boolean;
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
} & (
  | {
      multiple?: false;
      value?: string | null | undefined;
      onChange?: (modelId: string | null) => void;
    }
  | {
      multiple: true;
      value?: string[] | undefined;
      onChange?: (modelIds: string[]) => void;
      excludedId?: string | undefined;
      maxCount: number;
    }
);

export function DifyModelSelector(props: ModelSelectorProps) {
  const {
    id,
    models,
    purpose,
    requireVision = false,
    placeholder = "设置默认模型",
    allowClear = false,
    clearLabel,
    showModelMeta = true,
    useSystemDefaultWhenEmpty = false,
    fallbackEnvLabel,
    size = "middle",
    disabled = false,
    ariaLabel,
    multiple,
    onOpenSystemModelSettings,
  } = props;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const searchRef = useRef<InputRef>(null);
  const listId = useId();
  const triggerId = id ?? `${listId}-trigger`;
  const { effective } = useSystemDefaultModels(models);
  const excludedId = multiple ? props.excludedId : undefined;
  const additionalIds = multiple ? (props.value ?? []) : [];
  const atLimit = multiple && additionalIds.length >= props.maxCount;

  const candidates = useMemo(() => {
    const available = filterModelsByPurpose(models, purpose, requireVision);
    return multiple ? available.filter((model) => model.id !== excludedId) : available;
  }, [models, purpose, requireVision, multiple, excludedId]);
  const purposeLabel = MODEL_PURPOSE_LABELS[purpose];
  const defaultIdForType =
    purpose === "inference"
      ? requireVision
        ? effective.vision
        : effective.llm
      : effective[purpose];

  const resolvedValue = multiple
    ? null
    : (props.value ??
      (useSystemDefaultWhenEmpty && candidates.some((entry) => entry.id === defaultIdForType)
        ? defaultIdForType
        : null));

  function closePopup() {
    setOpen(false);
    setSearch("");
    document.getElementById(triggerId)?.focus();
  }

  const selectedModel = useMemo(
    () => (resolvedValue ? (models.find((m) => m.id === resolvedValue) ?? null) : null),
    [models, resolvedValue],
  );

  const filteredCandidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((m) => {
      const pKey = resolveProviderGroupKey(m.config.base_url);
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
      const key = resolveProviderGroupKey(m.config.base_url);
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
    ? resolveProviderGroupKey(selectedModel.config.base_url)
    : fallbackEnvLabel
      ? "custom"
      : null;

  const selectedSpecs = selectedModel
    ? projectModelSpecs(selectedModel.config, selectedModel.capabilities)
    : null;

  const renderHoverPreviewCard = (m: Model, brand: VendorKey) => {
    const specs = projectModelSpecs(m.config, m.capabilities);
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
            {purposeLabel}
          </span>
          {specs.purpose === "inference" && (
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
    <div
      className="eap-dify-model-popup"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          closePopup();
        }
      }}
    >
      <div style={{ padding: "8px 8px 6px", borderBottom: "1px solid #f2f4f7" }}>
        <Input
          ref={searchRef}
          size="small"
          prefix={<Search size={13} color="#667085" />}
          placeholder="搜索模型"
          aria-label="搜索模型"
          allowClear
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ borderRadius: 7 }}
        />
      </div>

      <div
        id={listId}
        role="listbox"
        aria-label={ariaLabel ?? "模型"}
        aria-multiselectable={multiple || undefined}
        style={{ maxHeight: 320, overflowY: "auto", overflowX: "hidden", padding: "4px 0" }}
      >
        {groupedProviders.length === 0 ? (
          <div style={{ padding: "20px 16px", textAlign: "center" }}>
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12.5, display: "block", marginBottom: 4 }}
            >
              {candidates.length === 0
                ? `模型库中暂无已启用的${requireVision ? "支持图片输入的模型" : ` ${purposeLabel} 模型`}`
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
              <div key={group.vendorKey} role="group" aria-label={group.providerName}>
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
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
                </button>

                {!isCollapsed &&
                  group.items.map((item) => {
                    const brand = resolveProviderGroupKey(item.config.base_url);
                    const isSelected = multiple
                      ? additionalIds.includes(item.id)
                      : resolvedValue === item.id;
                    const isDefault = defaultIdForType === item.id;
                    const optionName = multiple ? item.display_name : item.config.model_name;
                    return (
                      <Popover
                        key={item.id}
                        placement="rightTop"
                        trigger="hover"
                        mouseEnterDelay={0.15}
                        arrow={false}
                        content={renderHoverPreviewCard(item, brand)}
                      >
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          disabled={atLimit && !isSelected}
                          className={`eap-dify-model-option ${isSelected ? "is-selected" : ""}`}
                          onClick={() => {
                            if (multiple) {
                              props.onChange?.(
                                isSelected
                                  ? additionalIds.filter((id) => id !== item.id)
                                  : [...additionalIds, item.id],
                              );
                            } else {
                              props.onChange?.(item.id);
                              closePopup();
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
                              title={optionName}
                            >
                              {optionName}
                            </span>
                            {!multiple && item.display_name !== optionName && (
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
                            {multiple ? (
                              isSelected ? (
                                <SquareCheck size={16} color="#155eef" aria-hidden="true" />
                              ) : (
                                <Square size={16} color="#667085" aria-hidden="true" />
                              )
                            ) : (
                              isSelected && <Check size={15} color="#155eef" strokeWidth={2.5} />
                            )}
                          </div>
                        </button>
                      </Popover>
                    );
                  })}
              </div>
            );
          })
        )}
      </div>

      {multiple && atLimit && (
        <Typography.Text type="secondary" style={{ display: "block", padding: "6px 12px" }}>
          最多选择 {props.maxCount} 个模型
        </Typography.Text>
      )}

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

  const showClearButton = Boolean(!multiple && allowClear && selectedModel && !disabled);

  const trigger = (
    <Popover
      open={disabled ? false : open}
      onOpenChange={(next) => {
        if (disabled) return;
        setOpen(next);
        if (!next) setSearch("");
      }}
      afterOpenChange={(next) => {
        if (next) searchRef.current?.focus();
      }}
      trigger="click"
      placement="bottomLeft"
      arrow={false}
      overlayClassName="ant-select-dropdown eap-dify-model-popup-overlay"
      content={popupContent}
    >
      <div
        id={triggerId}
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open && !disabled}
        aria-controls={open ? listId : undefined}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : 0}
        className={`eap-dify-model-trigger ${size === "small" ? "is-small" : ""} ${open ? "is-open" : ""} ${disabled ? "is-disabled" : ""}`}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
            e.preventDefault();
            setOpen((prev) => !prev);
          } else if (e.key === "Escape" && open) {
            closePopup();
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
                  {selectedSpecs.purpose === "inference" && (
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
              {additionalIds.length ? `已选 ${additionalIds.length} 个模型` : placeholder}
            </span>
          )}
        </div>

        <Space size={4} align="center" style={{ flexShrink: 0 }}>
          {!multiple && showClearButton && (
            <button
              type="button"
              aria-label={clearLabel ?? "清空模型"}
              className="eap-dify-model-clear-btn"
              onClick={(e) => {
                e.stopPropagation();
                props.onChange?.(null);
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

  if (!multiple) return trigger;
  return (
    <Flex vertical gap={8}>
      {trigger}
      {additionalIds.length > 0 && (
        <Flex wrap gap={6} aria-label="已选模型">
          {additionalIds.map((id) => {
            const model = models.find((item) => item.id === id);
            const name = model?.display_name ?? id;
            return (
              <Tag
                key={id}
                icon={
                  model && (
                    <VendorLogo vendor={resolveProviderGroupKey(model.config.base_url)} size={14} />
                  )
                }
                closable={!disabled && { "aria-label": `移除 ${name}` }}
                onClose={() => {
                  props.onChange?.(additionalIds.filter((value) => value !== id));
                  document.getElementById(triggerId)?.focus();
                }}
                style={{ marginInlineEnd: 0, maxWidth: "100%", whiteSpace: "normal" }}
              >
                {name}
              </Tag>
            );
          })}
        </Flex>
      )}
    </Flex>
  );
}

function SystemModelSettingsInner({
  onClose,
  models,
  initial,
}: {
  onClose: () => void;
  models: Model[];
  initial: SystemDefaultModelsConfig;
}) {
  const { saveDefaults } = useSystemDefaultModels(models, false);
  const [draftLlm, setDraftLlm] = useState<string | null>(initial.llm ?? null);
  const [draftVision, setDraftVision] = useState<string | null>(initial.vision ?? null);
  const [draftEmbedding, setDraftEmbedding] = useState<string | null>(initial.embedding ?? null);
  const [draftRerank, setDraftRerank] = useState<string | null>(initial.rerank ?? null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const handleSave = async () => {
    setSaving(true);
    setSaveError("");
    try {
      await saveDefaults({
        llm: draftLlm,
        vision: draftVision,
        embedding: draftEmbedding,
        rerank: draftRerank,
      });
      void message.success("默认模型设置已保存到服务端");
      onClose();
    } catch (failure) {
      setSaveError(describeError(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Flex vertical gap={16} style={{ paddingTop: 8 }}>
        {saveError && <Alert type="error" showIcon message={saveError} />}
        <div>
          <Space size={4} align="center" style={{ marginBottom: 6 }}>
            <Typography.Text strong style={{ fontSize: 13, color: "#344054" }}>
              系统推理与辅助模型
            </Typography.Text>
            <Tooltip title="用于新建 Agent 默认模型，并优先承担后台长对话摘要压缩与个人记忆静默提炼（留空时回退至当前会话模型）。">
              <span className="eap-help-icon">
                <HelpCircle size={13} />
              </span>
            </Tooltip>
          </Space>
          <DifyModelSelector
            ariaLabel="系统推理与辅助模型"
            models={models}
            purpose="inference"
            value={draftLlm}
            onChange={setDraftLlm}
            allowClear
            clearLabel="清空 系统推理与辅助模型"
            showModelMeta={false}
            placeholder="留空则后台任务复用当前会话模型"
          />
        </div>

        <div>
          <Space size={4} align="center" style={{ marginBottom: 6 }}>
            <Typography.Text strong style={{ fontSize: 13, color: "#344054" }}>
              默认视觉解析模型
            </Typography.Text>
            <Tooltip title="严格仅筛选支持图片输入的视觉模型。用于知识库图片描述及聊天上传文档内嵌图片与扫描件的默认视觉解析（留空时回退检查当前对话模型）。">
              <span className="eap-help-icon">
                <HelpCircle size={13} />
              </span>
            </Tooltip>
          </Space>
          <DifyModelSelector
            ariaLabel="默认视觉解析模型"
            models={models}
            purpose="inference"
            requireVision
            value={draftVision}
            onChange={setDraftVision}
            allowClear
            clearLabel="清空 默认视觉解析模型"
            showModelMeta={false}
            placeholder="仅显示支持图片输入的视觉模型"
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
            purpose="embedding"
            value={draftEmbedding}
            onChange={setDraftEmbedding}
            allowClear
            clearLabel="清空 Embedding 模型"
            showModelMeta={false}
            placeholder="仅显示用途为 Embedding 的模型"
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
            purpose="rerank"
            value={draftRerank}
            onChange={setDraftRerank}
            allowClear
            clearLabel="清空 Rerank 模型"
            showModelMeta={false}
            placeholder="仅显示用途为 Rerank 的模型"
          />
        </div>
      </Flex>
      <Flex justify="flex-end" gap={8} style={{ marginTop: 22 }}>
        <Button onClick={onClose} disabled={saving}>
          取消
        </Button>
        <Button type="primary" loading={saving} onClick={() => void handleSave()}>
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
  const [loaded, setLoaded] = useState<{
    revision: number;
    values: SystemDefaultModelsConfig;
  }>(() => ({ revision: 0, values: readStoredDefaultModels() }));

  useEffect(() => {
    if (!open) return;
    let active = true;
    void adminApi<SystemDefaultModels>("/models/defaults")
      .then((remote) => {
        if (!active) return;
        const values: SystemDefaultModelsConfig = {
          llm: remote.llm ?? null,
          vision: remote.vision ?? null,
          embedding: remote.embedding ?? null,
          rerank: remote.rerank ?? null,
        };
        writeStoredDefaultModels(values);
        setLoaded((prev) => ({ revision: prev.revision + 1, values }));
      })
      .catch(() => {
        // Keep cached defaults if request fails.
      });
    return () => {
      active = false;
    };
  }, [open]);

  return (
    <Modal
      title={
        <div>
          <div style={{ fontSize: 16, fontWeight: 600, color: "#101828" }}>默认模型设置</div>
          <div style={{ fontSize: 12.5, fontWeight: 400, color: "#667085", marginTop: 2 }}>
            设置整个工作空间默认使用的模型；后台压缩摘要、个人记忆提炼与默认视觉解析均从此持久化配置读取。
          </div>
        </div>
      }
      open={open}
      onCancel={onClose}
      width={480}
      footer={null}
      destroyOnHidden
    >
      {open && (
        <SystemModelSettingsInner
          key={loaded.revision}
          onClose={onClose}
          models={models}
          initial={loaded.values}
        />
      )}
    </Modal>
  );
}
