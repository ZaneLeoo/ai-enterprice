import {
  Alert,
  Button,
  Checkbox,
  Col,
  Empty,
  Flex,
  Input,
  InputNumber,
  Modal,
  Pagination,
  Radio,
  Row,
  Segmented,
  Select,
  Slider,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Coins,
  ExternalLink,
  Eye,
  FileSearch,
  FileText,
  GitFork,
  Layers,
  PanelRightClose,
  PanelRightOpen,
  PencilSparkles,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Sliders,
  Sparkles,
  Target,
  TextSearch,
  Undo2,
  Zap,
} from "lucide-react";
import type {
  KnowledgeChunkingConfig,
  KnowledgeIndexingTechnique,
  KnowledgeRetrievalConfig,
  KnowledgeSearchMethod,
  Model,
} from "./catalog";
import {
  type ChunkPageResponse,
  decodeSeparator,
  DEFAULT_CHUNKING_CONFIG,
  encodeSeparator,
  FALLBACK_REASON_TEXT,
  type HitSource,
  normalizeChunking,
  normalizeRetrieval,
  type RetrievalDiagnostic,
  SEARCH_METHOD_META,
} from "./knowledgeConfig";
import { DifyModelSelector, SystemModelSettingsModal } from "./ModelSelector";
import { useState } from "react";
import { KnowledgeMarkdown } from "./KnowledgeMarkdownView";
import { imageDescriptionText } from "./knowledgeMarkdown";

export function KnowledgeEngineUpgradeBanner({
  republishCount,
  republishableDraftCount,
  totalDocuments,
  indexedDocuments,
  loading = false,
  disabled = false,
  onRepublishAll,
  compact = false,
}: {
  republishCount: number;
  republishableDraftCount: number;
  totalDocuments: number;
  indexedDocuments: number;
  loading?: boolean;
  disabled?: boolean;
  onRepublishAll?: () => void;
  compact?: boolean;
}) {
  if (republishCount > 0) {
    const description = compact
      ? undefined
      : republishableDraftCount === republishCount
        ? "历史解析草稿与图片描述已完整保留，点击「一键重新发布全部」即可直接生成 PostgreSQL 向量与全文索引，无需重新上传原文件。"
        : republishableDraftCount > 0
          ? `其中 ${republishableDraftCount} 篇保留完整草稿可直接一键重新发布；其余无草稿文档请点击对应行的「更新文档」重新上传解析。`
          : "相关文档缺少结构化草稿，请点击对应行的「更新文档」重新上传并解析后发布。";
    return (
      <Alert
        type="warning"
        showIcon
        title={`检索引擎已升级至 PostgreSQL，当前知识库有 ${republishCount} 篇文档待重新发布或重新上传`}
        description={description}
        action={
          republishableDraftCount > 0 && onRepublishAll ? (
            <Button
              size="small"
              type="primary"
              loading={loading}
              disabled={disabled}
              onClick={onRepublishAll}
            >
              一键重新发布全部
            </Button>
          ) : undefined
        }
      />
    );
  }
  if (totalDocuments > 0 && indexedDocuments === 0) {
    return (
      <Alert
        type="info"
        showIcon
        title="当前知识库尚无有效已发布索引，暂不可用于检索问答"
        description={
          compact
            ? undefined
            : "请点击对应文档的「重新发布 / 编辑文档」完成 PostgreSQL 索引入库，或上传新文档后发布。"
        }
      />
    );
  }
  return null;
}

export function KnowledgeProcessingModels({
  models,
  vision,
  onVisionChange,
}: {
  models: Model[];
  vision: string | null;
  onVisionChange: (value: string | null) => void;
}) {
  return (
    <Flex vertical gap={12}>
      <div>
        <Typography.Text strong>图片描述模型（可选）</Typography.Text>
        <DifyModelSelector
          ariaLabel="图片描述模型"
          purpose="inference"
          requireVision
          models={models}
          value={vision}
          onChange={onVisionChange}
          allowClear
          clearLabel="仅提取原图与图注"
          placeholder="选择支持图片输入的模型"
        />
        <Typography.Text type="secondary" style={{ display: "block", marginTop: 4, fontSize: 12 }}>
          {vision
            ? "用于解析扫描件 PDF 页面与生成内嵌图片描述。"
            : "未配置视觉模型时仅支持提取原生电子文本与表格；若上传扫描件 PDF 或需识别流程图，请配置视觉模型。"}
        </Typography.Text>
      </div>
    </Flex>
  );
}

export function DifyScoreBar({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(1, score));
  return (
    <span className="eap-dify-score-bar" title={`综合相关性得分 ${score.toFixed(4)}`}>
      <span className="eap-dify-score-fill" style={{ width: `${Math.round(clamped * 100)}%` }} />
      <span className="eap-dify-score-text">
        <span style={{ fontSize: 10, opacity: 0.8 }}>SCORE</span>
        <span>{score.toFixed(2)}</span>
      </span>
    </span>
  );
}

function HitRanking({ source }: { source: HitSource }) {
  return <DifyScoreBar score={source.score ?? 0} />;
}

export type ChunkingRecommendationResult = {
  document_type: string;
  reason: string;
  chunking_config: KnowledgeChunkingConfig;
  model_name: string;
};

// eslint-disable-next-line react-refresh/only-export-components
export function formatPreprocessingSummary(config: KnowledgeChunkingConfig): string {
  const parts: string[] = [];
  if (config.remove_extra_spaces) parts.push("清理连续空白");
  if (config.remove_urls_emails) parts.push("删除 URL/邮箱");
  return parts.length > 0 ? parts.join(" · ") : "保留原格式";
}

export function ChunkingFieldsEditor({
  value,
  onChange,
  onPreview,
  onReset,
  loadingPreview = false,
  generalOnly = false,
  headerTitle,
  onRecommend,
  recommendDisabled = false,
  recommendDisabledReason = "请等待文档解析完成后使用",
  recommendLoading = false,
  recommendation = null,
  recommendError = null,
  onApplyRecommendation,
  canUndoRecommendation = false,
  onUndoRecommendation,
}: {
  value: KnowledgeChunkingConfig;
  onChange: (next: KnowledgeChunkingConfig) => void;
  onPreview?: () => void;
  onReset?: () => void;
  loadingPreview?: boolean;
  generalOnly?: boolean;
  headerTitle?: string | undefined;
  onRecommend?: (() => void) | undefined;
  recommendDisabled?: boolean | undefined;
  recommendDisabledReason?: string | undefined;
  recommendLoading?: boolean | undefined;
  recommendation?: ChunkingRecommendationResult | null | undefined;
  recommendError?: string | null | undefined;
  onApplyRecommendation?: (() => void) | undefined;
  canUndoRecommendation?: boolean | undefined;
  onUndoRecommendation?: (() => void) | undefined;
}) {
  const sepText = encodeSeparator(value.separator);
  const parentSepText = encodeSeparator(value.parent_separator ?? "\n\n");
  const childSepText = encodeSeparator(value.child_separator ?? "\n");
  const isParentChild = value.mode === "parent_child";

  return (
    <Flex vertical gap={10}>
      {(headerTitle || onRecommend) && (
        <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
          <Typography.Text strong style={{ fontSize: 14 }}>
            {headerTitle ?? "分段设置"}
          </Typography.Text>
          {onRecommend && (
            <Tooltip title={recommendDisabled ? recommendDisabledReason : undefined}>
              <span style={{ display: "inline-flex" }}>
                <Button
                  size="small"
                  icon={<PencilSparkles size={14} />}
                  loading={recommendLoading}
                  disabled={recommendDisabled}
                  onClick={onRecommend}
                >
                  AI切片推荐
                </Button>
              </span>
            </Tooltip>
          )}
        </Flex>
      )}

      {recommendError && <Alert type="error" showIcon title={recommendError} />}

      {recommendation && (
        <div
          role="region"
          aria-label="AI切片推荐结果"
          style={{
            background: "#f5f8ff",
            border: "1px solid #d1e0ff",
            borderRadius: 10,
            padding: "10px 12px",
          }}
        >
          <Flex vertical gap={8}>
            <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
              <Space size={6} wrap>
                <Tag color="blue" style={{ margin: 0, fontWeight: 600 }}>
                  {recommendation.document_type}
                </Tag>
                <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                  {recommendation.model_name}
                </Typography.Text>
              </Space>
              <Space size={6} wrap>
                {canUndoRecommendation && onUndoRecommendation && (
                  <Button
                    size="small"
                    icon={<Undo2 size={12} />}
                    disabled={loadingPreview}
                    onClick={onUndoRecommendation}
                  >
                    撤销恢复原参数
                  </Button>
                )}
                {onApplyRecommendation && (
                  <Button
                    size="small"
                    type="primary"
                    icon={<Check size={12} />}
                    loading={loadingPreview}
                    onClick={onApplyRecommendation}
                  >
                    应用推荐
                  </Button>
                )}
              </Space>
            </Flex>
            <Typography.Text style={{ fontSize: 12.5, color: "#1d2939", lineHeight: 1.55 }}>
              {recommendation.reason}
            </Typography.Text>
            <Flex wrap="wrap" gap={6}>
              <span className="eap-meta-pill">
                分段标识符：{encodeSeparator(recommendation.chunking_config.separator)}
              </span>
              <span className="eap-meta-pill">
                最大长度：{recommendation.chunking_config.max_chunk_chars} 字符
              </span>
              <span className="eap-meta-pill">
                重叠：{recommendation.chunking_config.chunk_overlap} 字符
              </span>
              <span className="eap-meta-pill">
                预处理：{formatPreprocessingSummary(recommendation.chunking_config)}
              </span>
            </Flex>
          </Flex>
        </div>
      )}

      {/* Accordion Card 1: General Chunking */}
      <div className={`eap-dify-accordion-card ${!isParentChild ? "is-active" : ""}`}>
        <button
          type="button"
          className="eap-dify-accordion-header"
          onClick={() => onChange(normalizeChunking({ ...value, mode: "general" }))}
        >
          <span
            className="eap-agent-avatar"
            style={{
              width: 30,
              height: 30,
              borderRadius: 8,
              background: !isParentChild ? "#eff4ff" : "#f2f4f7",
              color: !isParentChild ? "#155eef" : "#667085",
              flexShrink: 0,
            }}
          >
            <Layers size={15} />
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Typography.Text strong style={{ fontSize: 13.5, display: "block" }}>
              通用
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              通用文本分块模式，检索和召回的块是相同的
            </Typography.Text>
          </div>
          <Radio checked={!isParentChild} />
        </button>

        {!isParentChild && (
          <div className="eap-dify-accordion-body">
            <Flex vertical gap={12}>
              <Flex wrap="wrap" gap={10}>
                <div style={{ flex: "1 1 190px" }}>
                  <Flex justify="space-between" align="center" style={{ marginBottom: 4 }}>
                    <Typography.Text strong style={{ fontSize: 12.5 }}>
                      分段标识符
                    </Typography.Text>
                    <Space size={4}>
                      {[
                        { label: "\\n\\n", val: "\n\n" },
                        { label: "\\n", val: "\n" },
                        { label: "。", val: "。" },
                      ].map((preset) => (
                        <Button
                          key={preset.label}
                          size="small"
                          type={value.separator === preset.val ? "primary" : "default"}
                          ghost={value.separator === preset.val}
                          style={{ height: 20, padding: "0 6px", fontSize: 11 }}
                          onClick={() => onChange({ ...value, separator: preset.val })}
                        >
                          {preset.label}
                        </Button>
                      ))}
                    </Space>
                  </Flex>
                  <Input
                    aria-label="分段标识符"
                    maxLength={100}
                    value={sepText}
                    placeholder="例如 \n\n"
                    onChange={(e) =>
                      onChange({ ...value, separator: decodeSeparator(e.target.value) })
                    }
                  />
                </div>
                <div style={{ flex: "1 1 150px" }}>
                  <Typography.Text
                    strong
                    style={{ fontSize: 12.5, display: "block", marginBottom: 4 }}
                  >
                    分段最大长度
                  </Typography.Text>
                  <InputNumber
                    aria-label="分段最大长度"
                    min={100}
                    max={4000}
                    step={50}
                    suffix="字符"
                    style={{ width: "100%" }}
                    value={value.max_chunk_chars}
                    onChange={(v) => {
                      const maxChars = Math.min(4000, Math.max(100, Number(v ?? 800)));
                      onChange({
                        ...value,
                        max_chunk_chars: maxChars,
                        chunk_overlap: Math.min(value.chunk_overlap, maxChars - 1),
                      });
                    }}
                  />
                </div>
                <div style={{ flex: "1 1 150px" }}>
                  <Typography.Text
                    strong
                    style={{ fontSize: 12.5, display: "block", marginBottom: 4 }}
                  >
                    分段重叠长度
                  </Typography.Text>
                  <InputNumber
                    aria-label="分段重叠长度"
                    min={0}
                    max={Math.min(1000, value.max_chunk_chars - 1)}
                    step={20}
                    suffix="字符"
                    style={{ width: "100%" }}
                    value={value.chunk_overlap}
                    onChange={(v) =>
                      onChange({
                        ...value,
                        chunk_overlap: Math.min(
                          Math.min(1000, value.max_chunk_chars - 1),
                          Math.max(0, Number(v ?? 0)),
                        ),
                      })
                    }
                  />
                </div>
              </Flex>

              <div>
                <Typography.Text
                  type="secondary"
                  style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 6 }}
                >
                  文本预处理规则
                </Typography.Text>
                <Flex vertical gap={4}>
                  <Checkbox
                    checked={value.remove_extra_spaces}
                    onChange={(e) => onChange({ ...value, remove_extra_spaces: e.target.checked })}
                  >
                    <span style={{ fontSize: 12.5 }}>替换掉连续的空格、换行符和制表符</span>
                  </Checkbox>
                  <Checkbox
                    checked={value.remove_urls_emails}
                    onChange={(e) => onChange({ ...value, remove_urls_emails: e.target.checked })}
                  >
                    <span style={{ fontSize: 12.5 }}>删除所有 URL 和电子邮件地址</span>
                  </Checkbox>
                </Flex>
              </div>

              {(onPreview || onReset) && (
                <Space size={8} style={{ paddingTop: 4 }}>
                  {onPreview && (
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      icon={<Eye size={13} />}
                      loading={loadingPreview}
                      onClick={onPreview}
                    >
                      预览块
                    </Button>
                  )}
                  {onReset && (
                    <Button size="small" icon={<RotateCcw size={12} />} onClick={onReset}>
                      重置
                    </Button>
                  )}
                </Space>
              )}
            </Flex>
          </div>
        )}
      </div>

      {/* Accordion Card 2: Parent-Child Chunking */}
      {generalOnly ? (
        <div
          className="eap-dify-accordion-card is-disabled"
          style={{ opacity: 0.6, cursor: "not-allowed" }}
        >
          <button
            type="button"
            disabled
            aria-disabled="true"
            className="eap-dify-accordion-header"
            style={{ cursor: "not-allowed" }}
          >
            <span
              className="eap-agent-avatar"
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                background: "#f2f4f7",
                color: "#98a2b3",
                flexShrink: 0,
              }}
            >
              <GitFork size={15} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Space size={6}>
                <Typography.Text strong style={{ fontSize: 13.5 }}>
                  父子分段
                </Typography.Text>
                <span className="eap-meta-pill">暂不支持</span>
              </Space>
              <Typography.Text type="secondary" style={{ fontSize: 12, display: "block" }}>
                结构化文档工作台当前仅支持通用分段，父子分段留待后续版本支持
              </Typography.Text>
            </div>
            <Radio checked={false} disabled />
          </button>
        </div>
      ) : (
        <div className={`eap-dify-accordion-card ${isParentChild ? "is-active" : ""}`}>
          <button
            type="button"
            className="eap-dify-accordion-header"
            onClick={() => onChange(normalizeChunking({ ...value, mode: "parent_child" }))}
          >
            <span
              className="eap-agent-avatar"
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                background: isParentChild ? "#eff4ff" : "#f2f4f7",
                color: isParentChild ? "#155eef" : "#667085",
                flexShrink: 0,
              }}
            >
              <GitFork size={15} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Typography.Text strong style={{ fontSize: 13.5, display: "block" }}>
                父子分段
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                使用父子模式时，子块用于检索，父块用作上下文
              </Typography.Text>
            </div>
            <Radio checked={isParentChild} />
          </button>

          {isParentChild && (
            <div className="eap-dify-accordion-body">
              <Flex vertical gap={14}>
                <div>
                  <Typography.Text
                    strong
                    style={{ fontSize: 12.5, display: "block", marginBottom: 8 }}
                  >
                    父块用作上下文
                  </Typography.Text>
                  <Flex wrap="wrap" gap={10} style={{ marginBottom: 10 }}>
                    <div
                      className={`eap-dify-subcard ${(value.parent_mode ?? "paragraph") === "paragraph" ? "is-active" : ""}`}
                      onClick={() => onChange({ ...value, parent_mode: "paragraph" })}
                    >
                      <Flex justify="space-between" align="center">
                        <Typography.Text strong style={{ fontSize: 12.5 }}>
                          段落
                        </Typography.Text>
                        <Radio checked={(value.parent_mode ?? "paragraph") === "paragraph"} />
                      </Flex>
                      <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                        此模式根据分隔符和最大块长度将文本拆分为段落，使用拆分文本作为检索的父块
                      </Typography.Text>
                    </div>
                    <div
                      className={`eap-dify-subcard ${value.parent_mode === "full_doc" ? "is-active" : ""}`}
                      onClick={() => onChange({ ...value, parent_mode: "full_doc" })}
                    >
                      <Flex justify="space-between" align="center">
                        <Typography.Text strong style={{ fontSize: 12.5 }}>
                          全文
                        </Typography.Text>
                        <Radio checked={value.parent_mode === "full_doc"} />
                      </Flex>
                      <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                        整个文档作为一个完整父块返回上下文；若超出父块最大长度上限请调高上限或改用段落模式
                      </Typography.Text>
                    </div>
                  </Flex>

                  {(value.parent_mode ?? "paragraph") === "paragraph" && (
                    <Flex wrap="wrap" gap={10}>
                      <div style={{ flex: "1 1 180px" }}>
                        <Typography.Text
                          strong
                          style={{ fontSize: 12, display: "block", marginBottom: 4 }}
                        >
                          父分段标识符
                        </Typography.Text>
                        <Input
                          aria-label="父分段标识符"
                          value={parentSepText}
                          placeholder="\n\n"
                          onChange={(e) =>
                            onChange({
                              ...value,
                              parent_separator: decodeSeparator(e.target.value),
                            })
                          }
                        />
                      </div>
                      <div style={{ flex: "1 1 180px" }}>
                        <Typography.Text
                          strong
                          style={{ fontSize: 12, display: "block", marginBottom: 4 }}
                        >
                          父分段最大长度
                        </Typography.Text>
                        <InputNumber
                          aria-label="父分段最大长度"
                          min={100}
                          max={8000}
                          step={64}
                          suffix="字符"
                          style={{ width: "100%" }}
                          value={value.parent_max_chunk_chars ?? 1024}
                          onChange={(v) =>
                            onChange({
                              ...value,
                              parent_max_chunk_chars: Math.min(
                                8000,
                                Math.max(100, Number(v ?? 1024)),
                              ),
                            })
                          }
                        />
                      </div>
                    </Flex>
                  )}
                </div>

                <div style={{ paddingTop: 10, borderTop: "1px dashed #e4e7ec" }}>
                  <Typography.Text
                    strong
                    style={{ fontSize: 12.5, display: "block", marginBottom: 4 }}
                  >
                    子块用于检索
                  </Typography.Text>
                  <Flex wrap="wrap" gap={10}>
                    <div style={{ flex: "1 1 180px" }}>
                      <Typography.Text
                        strong
                        style={{ fontSize: 12, display: "block", marginBottom: 4 }}
                      >
                        子分段标识符
                      </Typography.Text>
                      <Input
                        aria-label="子分段标识符"
                        value={childSepText}
                        placeholder="\n"
                        onChange={(e) =>
                          onChange({
                            ...value,
                            child_separator: decodeSeparator(e.target.value),
                          })
                        }
                      />
                    </div>
                    <div style={{ flex: "1 1 180px" }}>
                      <Typography.Text
                        strong
                        style={{ fontSize: 12, display: "block", marginBottom: 4 }}
                      >
                        子分段最大长度
                      </Typography.Text>
                      <InputNumber
                        aria-label="子分段最大长度"
                        min={50}
                        max={4000}
                        step={50}
                        suffix="字符"
                        style={{ width: "100%" }}
                        value={value.child_max_chunk_chars ?? 400}
                        onChange={(v) =>
                          onChange({
                            ...value,
                            child_max_chunk_chars: Math.min(4000, Math.max(50, Number(v ?? 400))),
                          })
                        }
                      />
                    </div>
                  </Flex>
                </div>

                <div>
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 6 }}
                  >
                    文本预处理规则
                  </Typography.Text>
                  <Flex vertical gap={4}>
                    <Checkbox
                      checked={value.remove_extra_spaces}
                      onChange={(e) =>
                        onChange({ ...value, remove_extra_spaces: e.target.checked })
                      }
                    >
                      <span style={{ fontSize: 12.5 }}>替换掉连续的空格、换行符和制表符</span>
                    </Checkbox>
                    <Checkbox
                      checked={value.remove_urls_emails}
                      onChange={(e) => onChange({ ...value, remove_urls_emails: e.target.checked })}
                    >
                      <span style={{ fontSize: 12.5 }}>删除所有 URL 和电子邮件地址</span>
                    </Checkbox>
                  </Flex>
                </div>

                {(onPreview || onReset) && (
                  <Space size={8} style={{ paddingTop: 4 }}>
                    {onPreview && (
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        icon={<Eye size={13} />}
                        loading={loadingPreview}
                        onClick={onPreview}
                      >
                        预览块
                      </Button>
                    )}
                    {onReset && (
                      <Button size="small" icon={<RotateCcw size={12} />} onClick={onReset}>
                        重置
                      </Button>
                    )}
                  </Space>
                )}
              </Flex>
            </div>
          )}
        </div>
      )}
    </Flex>
  );
}

export function IndexingTechniqueEditor({
  indexingTechnique,
  onChangeTechnique,
  chunkingMode,
  keywordNumber,
  onChangeKeywordNumber,
  embeddingModelId,
  onChangeEmbeddingModelId,
  models = [],
  highQualityOnly = false,
}: {
  indexingTechnique: KnowledgeIndexingTechnique;
  onChangeTechnique: (next: KnowledgeIndexingTechnique) => void;
  chunkingMode: "general" | "parent_child";
  keywordNumber: number;
  onChangeKeywordNumber: (num: number) => void;
  embeddingModelId?: string | null;
  onChangeEmbeddingModelId?: (id: string | null) => void;
  models?: Model[];
  highQualityOnly?: boolean;
}) {
  const economicalDisabled = chunkingMode === "parent_child";
  const [sysModalOpen, setSysModalOpen] = useState(false);

  return (
    <Flex vertical gap={12}>
      <Flex wrap="wrap" gap={10}>
        <div
          className={`eap-dify-subcard ${indexingTechnique === "high_quality" ? "is-active" : ""}`}
          onClick={() => onChangeTechnique("high_quality")}
        >
          <Flex justify="space-between" align="center" style={{ marginBottom: 4 }}>
            <Space size={6}>
              <Sparkles
                size={14}
                color={indexingTechnique === "high_quality" ? "#155eef" : "#667085"}
              />
              <Typography.Text strong style={{ fontSize: 13 }}>
                高质量
              </Typography.Text>
              <span
                className="eap-meta-pill"
                style={{ background: "#eff4ff", color: "#155eef", borderColor: "#b2ccff" }}
              >
                推荐
              </span>
            </Space>
            <Radio checked={indexingTechnique === "high_quality"} />
          </Flex>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            调用嵌入模型处理文档以实现更精确的检索，可以帮助大语言模型生成高质量的回答。
          </Typography.Text>
        </div>

        {!highQualityOnly && (
          <div
            className={`eap-dify-subcard ${indexingTechnique === "economical" ? "is-active" : ""} ${economicalDisabled ? "is-disabled" : ""}`}
            style={economicalDisabled ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
            onClick={() => {
              if (!economicalDisabled) onChangeTechnique("economical");
            }}
          >
            <Flex justify="space-between" align="center" style={{ marginBottom: 4 }}>
              <Space size={6}>
                <Coins
                  size={14}
                  color={indexingTechnique === "economical" ? "#155eef" : "#667085"}
                />
                <Typography.Text strong style={{ fontSize: 13 }}>
                  经济
                </Typography.Text>
                {economicalDisabled && <span className="eap-meta-pill">不支持父子索引</span>}
              </Space>
              <Radio checked={indexingTechnique === "economical"} disabled={economicalDisabled} />
            </Flex>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              每个数据块使用 {keywordNumber} 个关键词进行倒排索引检索，不会消耗任何 tokens。
            </Typography.Text>
          </div>
        )}
      </Flex>

      {indexingTechnique === "high_quality" ? (
        onChangeEmbeddingModelId && (
          <div>
            <Typography.Text strong style={{ fontSize: 12.5, display: "block", marginBottom: 6 }}>
              Embedding 模型
            </Typography.Text>
            <DifyModelSelector
              ariaLabel="Embedding 模型"
              models={models}
              purpose="embedding"
              value={embeddingModelId}
              onChange={onChangeEmbeddingModelId}
              useSystemDefaultWhenEmpty
              fallbackEnvLabel="Qwen/Qwen3-Embedding-4B"
              placeholder="选择 Embedding 模型"
              onOpenSystemModelSettings={() => setSysModalOpen(true)}
            />
            <SystemModelSettingsModal
              open={sysModalOpen}
              onClose={() => setSysModalOpen(false)}
              models={models}
            />
          </div>
        )
      ) : (
        <div className="eap-dify-weight-box">
          <Flex justify="space-between" align="center" gap={12}>
            <Typography.Text strong style={{ fontSize: 12.5 }}>
              关键词数量（每分块）
            </Typography.Text>
            <Space size={12} style={{ flex: 1, maxWidth: 260, justifyContent: "flex-end" }}>
              <Slider
                min={1}
                max={20}
                style={{ width: 130, margin: 0 }}
                value={keywordNumber}
                onChange={onChangeKeywordNumber}
              />
              <InputNumber
                min={1}
                max={30}
                size="small"
                style={{ width: 68 }}
                value={keywordNumber}
                onChange={(v) => onChangeKeywordNumber(Math.min(30, Math.max(1, Number(v ?? 10))))}
              />
            </Space>
          </Flex>
        </div>
      )}
    </Flex>
  );
}

export function RetrievalStrategyEditor({
  value,
  onChange,
  indexingTechnique = "high_quality",
  models = [],
  semanticOnly = false,
  allowedMethods,
}: {
  value: KnowledgeRetrievalConfig;
  onChange: (next: KnowledgeRetrievalConfig) => void;
  compact?: boolean;
  indexingTechnique?: KnowledgeIndexingTechnique;
  models?: Model[];
  semanticOnly?: boolean;
  allowedMethods?: KnowledgeSearchMethod[];
}) {
  const totalWeight = value.vector_weight + value.keyword_weight;
  const semanticRatio =
    totalWeight > 0 ? Math.round((value.vector_weight / totalWeight) * 100) / 100 : 0.7;
  const [sysModalOpen, setSysModalOpen] = useState(false);

  const renderTopKAndThreshold = () => (
    <Row gutter={[14, 12]} align="middle">
      <Col xs={24} sm={12}>
        <Flex justify="space-between" align="center" style={{ marginBottom: 4 }}>
          <Typography.Text strong style={{ fontSize: 12.5 }}>
            Top K
          </Typography.Text>
          <InputNumber
            aria-label="Top K"
            size="small"
            min={1}
            max={20}
            style={{ width: 68 }}
            value={value.top_k}
            onChange={(v) =>
              onChange({ ...value, top_k: Math.min(20, Math.max(1, Number(v ?? 5))) })
            }
          />
        </Flex>
        <Slider
          min={1}
          max={20}
          value={value.top_k}
          style={{ margin: "4px 0 0" }}
          onChange={(v) => onChange({ ...value, top_k: v })}
        />
      </Col>
      {indexingTechnique !== "economical" && (
        <Col xs={24} sm={12}>
          <Flex justify="space-between" align="center" style={{ marginBottom: 4 }}>
            <Space size={6}>
              <Switch
                size="small"
                checked={value.score_threshold_enabled}
                onChange={(checked) => onChange({ ...value, score_threshold_enabled: checked })}
              />
              <Typography.Text strong style={{ fontSize: 12.5 }}>
                Score 阈值
              </Typography.Text>
            </Space>
            <InputNumber
              aria-label="Score 阈值"
              size="small"
              min={0}
              max={1}
              step={0.05}
              disabled={!value.score_threshold_enabled}
              style={{ width: 72 }}
              value={value.score_threshold}
              onChange={(v) =>
                onChange({
                  ...value,
                  score_threshold: Number(Math.min(1, Math.max(0, Number(v ?? 0.45))).toFixed(2)),
                })
              }
            />
          </Flex>
          <Slider
            min={0}
            max={1}
            step={0.05}
            disabled={!value.score_threshold_enabled}
            value={value.score_threshold}
            style={{ margin: "4px 0 0" }}
            onChange={(v) => onChange({ ...value, score_threshold: Number(v.toFixed(2)) })}
          />
        </Col>
      )}
    </Row>
  );

  const renderRerankModelSelect = () => (
    <div style={{ marginTop: 8 }}>
      <DifyModelSelector
        ariaLabel="Rerank 模型"
        size="small"
        models={models}
        purpose="rerank"
        value={value.reranking_model_id}
        onChange={(val) =>
          onChange({
            ...value,
            reranking_model_id: val,
          })
        }
        useSystemDefaultWhenEmpty
        fallbackEnvLabel="Qwen/Qwen3-Reranker-4B"
        placeholder="选择 Rerank 模型"
        onOpenSystemModelSettings={() => setSysModalOpen(true)}
      />
      <SystemModelSettingsModal
        open={sysModalOpen}
        onClose={() => setSysModalOpen(false)}
        models={models}
      />
    </div>
  );

  if (indexingTechnique === "economical") {
    return (
      <div className="eap-dify-accordion-card is-active">
        <div className="eap-dify-accordion-header" style={{ cursor: "default" }}>
          <span
            className="eap-agent-avatar"
            style={{
              width: 30,
              height: 30,
              borderRadius: 8,
              background: "#eff4ff",
              color: "#155eef",
            }}
          >
            <TextSearch size={15} />
          </span>
          <div style={{ flex: 1 }}>
            <Typography.Text strong style={{ fontSize: 13.5, display: "block" }}>
              倒排索引
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              倒排索引是一种用于高效检索的结构。按术语组织，每个术语指向包含它的文档分块
            </Typography.Text>
          </div>
          <Radio checked />
        </div>
        <div className="eap-dify-accordion-body">{renderTopKAndThreshold()}</div>
      </div>
    );
  }

  const methods: KnowledgeSearchMethod[] =
    allowedMethods ?? (semanticOnly ? ["semantic"] : ["semantic", "full_text", "hybrid"]);

  return (
    <Flex vertical gap={10}>
      {methods.map((method) => {
        const meta = SEARCH_METHOD_META[method];
        const active = value.search_method === method;
        return (
          <div key={method} className={`eap-dify-accordion-card ${active ? "is-active" : ""}`}>
            <button
              type="button"
              className="eap-dify-accordion-header"
              onClick={() =>
                onChange(
                  normalizeRetrieval(
                    {
                      ...value,
                      search_method: method,
                    },
                    "high_quality",
                  ),
                )
              }
            >
              <span
                className="eap-agent-avatar"
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 8,
                  background: active ? "#eff4ff" : "#f2f4f7",
                  color: active ? "#155eef" : "#667085",
                  flexShrink: 0,
                }}
              >
                {method === "hybrid" ? (
                  <Layers size={15} />
                ) : method === "semantic" ? (
                  <Sparkles size={15} />
                ) : (
                  <TextSearch size={15} />
                )}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Space size={6}>
                  <Typography.Text strong style={{ fontSize: 13.5 }}>
                    {meta.title}
                  </Typography.Text>
                  {method === "hybrid" && (
                    <span
                      className="eap-meta-pill"
                      style={{ background: "#eff4ff", color: "#155eef", borderColor: "#b2ccff" }}
                    >
                      推荐
                    </span>
                  )}
                </Space>
                <Typography.Text type="secondary" style={{ fontSize: 12, display: "block" }}>
                  {meta.desc}
                </Typography.Text>
              </div>
              <Radio checked={active} />
            </button>

            {active && (
              <div className="eap-dify-accordion-body">
                <Flex vertical gap={14}>
                  {method === "hybrid" ? (
                    <div>
                      <Flex wrap="wrap" gap={10} style={{ marginBottom: 10 }}>
                        <div
                          className={`eap-dify-subcard ${value.reranking_mode === "weighted_score" ? "is-active" : ""}`}
                          onClick={() =>
                            onChange(
                              normalizeRetrieval(
                                {
                                  ...value,
                                  reranking_mode: "weighted_score",
                                  reranking_enable: false,
                                },
                                "high_quality",
                              ),
                            )
                          }
                        >
                          <Flex justify="space-between" align="center">
                            <Space size={6}>
                              <Sliders size={13} color="#155eef" />
                              <Typography.Text strong style={{ fontSize: 12.5 }}>
                                权重设置
                              </Typography.Text>
                            </Space>
                            <Radio checked={value.reranking_mode === "weighted_score"} />
                          </Flex>
                          <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                            通过调整分配的权重，重新排序策略确定是优先进行语义匹配还是关键词匹配。
                          </Typography.Text>
                        </div>

                        <div
                          className={`eap-dify-subcard ${value.reranking_mode === "reranking_model" ? "is-active" : ""}`}
                          onClick={() =>
                            onChange(
                              normalizeRetrieval(
                                {
                                  ...value,
                                  reranking_mode: "reranking_model",
                                  reranking_enable: true,
                                },
                                "high_quality",
                              ),
                            )
                          }
                        >
                          <Flex justify="space-between" align="center">
                            <Space size={6}>
                              <Zap size={13} color="#6941c6" />
                              <Typography.Text strong style={{ fontSize: 12.5 }}>
                                Rerank 模型
                              </Typography.Text>
                            </Space>
                            <Radio checked={value.reranking_mode === "reranking_model"} />
                          </Flex>
                          <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                            重排序模型将根据候选文档列表与用户问题语义匹配度进行重新排序。
                          </Typography.Text>
                        </div>
                      </Flex>

                      {value.reranking_mode === "weighted_score" ? (
                        <div className="eap-dify-weight-box">
                          <div className="eap-dify-weight-track">
                            <div
                              className="eap-dify-weight-fill-semantic"
                              style={{ width: `${Math.round(semanticRatio * 100)}%` }}
                            />
                          </div>
                          <Slider
                            min={0}
                            max={1}
                            step={0.05}
                            value={semanticRatio}
                            style={{ margin: "6px 0 4px" }}
                            tooltip={{
                              formatter: (v) =>
                                `语义 ${(v ?? 0.7).toFixed(2)} / 关键词 ${(1 - (v ?? 0.7)).toFixed(2)}`,
                            }}
                            onChange={(v) => {
                              const sem = Number(v.toFixed(2));
                              const kw = Number((1 - sem).toFixed(2));
                              onChange({
                                ...value,
                                vector_weight: sem === 0 && kw === 0 ? 0.7 : sem,
                                keyword_weight: sem === 0 && kw === 0 ? 0.3 : kw,
                              });
                            }}
                          />
                          <Flex justify="space-between" align="center">
                            <Typography.Text
                              style={{ fontSize: 12, color: "#155eef", fontWeight: 600 }}
                            >
                              语义 {value.vector_weight.toFixed(1)}
                            </Typography.Text>
                            <Typography.Text
                              style={{ fontSize: 12, color: "#0d9488", fontWeight: 600 }}
                            >
                              {value.keyword_weight.toFixed(1)} 关键词
                            </Typography.Text>
                          </Flex>
                        </div>
                      ) : (
                        renderRerankModelSelect()
                      )}
                    </div>
                  ) : (
                    <div>
                      <Flex align="center" gap={8}>
                        <Switch
                          size="small"
                          checked={Boolean(value.reranking_enable)}
                          onChange={(checked) =>
                            onChange({
                              ...value,
                              reranking_enable: checked,
                              reranking_mode: checked ? "reranking_model" : "weighted_score",
                            })
                          }
                        />
                        <Typography.Text strong style={{ fontSize: 12.5 }}>
                          Rerank 模型
                        </Typography.Text>
                      </Flex>
                      {value.reranking_enable && renderRerankModelSelect()}
                    </div>
                  )}

                  {renderTopKAndThreshold()}
                </Flex>
              </div>
            )}
          </div>
        );
      })}
    </Flex>
  );
}

export function DifyLivePreviewPane({
  preview,
  fileName,
  chunkingMode,
  indexingTechnique,
  loading,
}: {
  preview: ChunkPageResponse | null;
  fileName?: string | undefined;
  chunkingMode: "general" | "parent_child";
  indexingTechnique: KnowledgeIndexingTechnique;
  loading?: boolean | undefined;
}) {
  return (
    <Flex vertical gap={14} style={{ height: "100%" }}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
        <Space size={8}>
          <Typography.Text strong style={{ fontSize: 13.5, color: "#155eef" }}>
            预览
          </Typography.Text>
          {fileName && (
            <Space size={4}>
              <FileText size={14} color="#155eef" />
              <Typography.Text strong style={{ fontSize: 13 }}>
                {fileName}
              </Typography.Text>
            </Space>
          )}
        </Space>
        <span className="eap-kb-chunk-badge">
          {preview ? `${preview.total_chunks} 预估块` : "0 预估块"}
        </span>
      </Flex>

      {preview && preview.items.length < preview.total_chunks && (
        <Typography.Text type="secondary">
          当前显示前 {preview.items.length} 段，共 {preview.total_chunks} 段。
        </Typography.Text>
      )}

      {!preview || preview.items.length === 0 ? (
        <Flex
          vertical
          align="center"
          justify="center"
          gap={10}
          style={{ flex: 1, minHeight: 360, color: "#667085" }}
        >
          <FileSearch size={30} strokeWidth={1.5} color="#98a2b3" />
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {loading ? "正在切分预览块..." : "点击左侧的“预览块”按钮来加载预览"}
          </Typography.Text>
        </Flex>
      ) : (
        <Flex vertical gap={10}>
          {preview.items.map((item) => {
            const isParent =
              chunkingMode === "parent_child" && (item.child_chunks?.length ?? 0) > 0;
            return (
              <div
                key={item.ordinal}
                style={{
                  padding: "12px 14px",
                  borderRadius: 10,
                  background: "#ffffff",
                  border: "1px solid #eaecf0",
                }}
              >
                <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
                  <Space size={6}>
                    <span className="eap-kb-chunk-badge">
                      {chunkingMode === "parent_child"
                        ? `Parent-Chunk-${String(item.ordinal + 1).padStart(2, "0")}`
                        : `Chunk-${String(item.ordinal + 1).padStart(2, "0")}`}
                    </span>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      · {item.char_count} 字符
                    </Typography.Text>
                  </Space>
                  {isParent && (
                    <span className="eap-meta-pill">{item.child_chunks?.length} 子分段</span>
                  )}
                </Flex>

                {isParent ? (
                  <Flex vertical gap={6}>
                    {item.child_chunks!.map((child) => (
                      <div key={child.ordinal} className="eap-dify-child-block">
                        <span className="eap-dify-child-tag">C-{child.ordinal + 1}</span>
                        <span style={{ whiteSpace: "pre-wrap" }}>{child.content}</span>
                      </div>
                    ))}
                  </Flex>
                ) : (
                  <Typography.Paragraph
                    style={{
                      marginBottom: (item.keywords?.length ?? 0) > 0 ? 8 : 0,
                      fontSize: 12.5,
                      whiteSpace: "pre-wrap",
                      lineHeight: 1.6,
                      color: "#1d2939",
                    }}
                  >
                    {item.content}
                  </Typography.Paragraph>
                )}

                {indexingTechnique === "economical" && (item.keywords?.length ?? 0) > 0 && (
                  <Space wrap size={[4, 4]} style={{ marginTop: 6 }}>
                    {item.keywords!.map((kw) => (
                      <span key={kw} className="eap-dify-keyword-tag">
                        # {kw}
                      </span>
                    ))}
                  </Space>
                )}
              </div>
            );
          })}
        </Flex>
      )}
    </Flex>
  );
}

export function DocumentChunkInspectorBody({
  page,
  docMeta,
  keyword,
  offset,
  limit,
  loading,
  onKeywordChange,
  onSearch,
  onPageChange,
  onOpenPreviewRebuild,
}: {
  page: ChunkPageResponse | null;
  docMeta?: {
    title: string;
    original_filename: string;
    current_version: number;
    status: string;
    chunking_config?: KnowledgeChunkingConfig | null | undefined;
    indexing_technique?: KnowledgeIndexingTechnique;
  };
  keyword: string;
  offset: number;
  limit: number;
  loading: boolean;
  onKeywordChange: (val: string) => void;
  onSearch: (kw: string) => void;
  onPageChange: (nextOffset: number) => void;
  onOpenPreviewRebuild: () => void;
}) {
  const [expandedParents, setExpandedParents] = useState<Record<number, boolean>>({});
  const [showMetaSider, setShowMetaSider] = useState(true);
  const activeChunking = normalizeChunking(
    page?.chunking_config ?? docMeta?.chunking_config ?? undefined,
  );
  const isParentChild = activeChunking.mode === "parent_child";
  const technique = page?.indexing_technique ?? docMeta?.indexing_technique ?? "high_quality";

  return (
    <div
      className="eap-dify-doc-detail-split"
      style={!showMetaSider ? { gridTemplateColumns: "1fr" } : undefined}
    >
      <Flex vertical gap={12}>
        {page?.chunker && !page.chunker.includes(":v7:") && (
          <Alert
            type="info"
            showIcon
            title="当前文档仍使用旧版分段规则。预览新规则并重建后，已发布分段才会更新。"
            action={<Button onClick={onOpenPreviewRebuild}>预览并重建</Button>}
          />
        )}
        <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
          <Space size={8}>
            <Typography.Text strong style={{ fontSize: 13.5 }}>
              {page?.total_chunks ?? 0} {isParentChild ? "父分段" : "分段"}
            </Typography.Text>
            {keyword && <span className="eap-meta-pill">筛选匹配 {page?.total ?? 0} 段</span>}
          </Space>
          <Space size={8}>
            <Input
              allowClear
              prefix={<Search size={13} color="#98a2b3" />}
              placeholder="搜索分段内容"
              value={keyword}
              maxLength={200}
              style={{ width: 220 }}
              onChange={(e) => onKeywordChange(e.target.value)}
              onPressEnter={() => onSearch(keyword)}
            />
            <Button size="small" loading={loading} onClick={() => onSearch(keyword)}>
              搜索
            </Button>
            <Button
              size="small"
              icon={showMetaSider ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
              title={showMetaSider ? "收起元数据侧栏" : "展开元数据侧栏"}
              onClick={() => setShowMetaSider((v) => !v)}
            />
          </Space>
        </Flex>

        {!page || page.items.length === 0 ? (
          <div style={{ padding: "36px 0" }}>
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                keyword ? "未找到匹配该关键词的已发布分段" : "当前文档暂无已发布的生效分段"
              }
            />
          </div>
        ) : (
          <div>
            {page.items.map((chunk) => {
              const childList = chunk.child_chunks ?? [];
              const expanded = Boolean(expandedParents[chunk.ordinal]);
              return (
                <div key={chunk.ordinal} className="eap-dify-segment-row">
                  <Flex
                    justify="space-between"
                    align="center"
                    wrap="wrap"
                    gap={8}
                    style={{ marginBottom: 6 }}
                  >
                    <Space size={8}>
                      <span className="eap-kb-chunk-badge">
                        {isParentChild
                          ? `父分段-${String(chunk.ordinal + 1).padStart(2, "0")}`
                          : `分段-${String(chunk.ordinal + 1).padStart(2, "0")}`}
                      </span>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        · {chunk.char_count} 字符
                      </Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                        · [{chunk.start_char}, {chunk.end_char})
                      </Typography.Text>
                    </Space>
                    <Space size={6}>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        已启用
                      </Typography.Text>
                      <span className="eap-status-dot is-green" />
                    </Space>
                  </Flex>

                  {chunk.asset_urls?.length ? (
                    <KnowledgeMarkdown content={chunk.content} assetUrls={chunk.asset_urls} />
                  ) : (
                    <Typography.Paragraph
                      style={{
                        marginBottom:
                          childList.length > 0 || (chunk.keywords?.length ?? 0) > 0 ? 8 : 0,
                        fontSize: 13,
                        whiteSpace: "pre-wrap",
                        lineHeight: 1.65,
                        color: "#1d2939",
                      }}
                    >
                      {chunk.content}
                    </Typography.Paragraph>
                  )}

                  {(chunk.keywords?.length ?? 0) > 0 && (
                    <Space
                      wrap
                      size={[4, 4]}
                      style={{ marginBottom: childList.length > 0 ? 8 : 0 }}
                    >
                      {chunk.keywords!.map((kw) => (
                        <span key={kw} className="eap-dify-keyword-tag">
                          # {kw}
                        </span>
                      ))}
                    </Space>
                  )}

                  {childList.length > 0 && (
                    <div>
                      <Button
                        type="text"
                        size="small"
                        icon={expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        style={{
                          padding: "0 6px",
                          height: 24,
                          fontSize: 12,
                          fontWeight: 600,
                          color: "#344054",
                          background: "#f2f4f7",
                          borderRadius: 6,
                        }}
                        onClick={() =>
                          setExpandedParents((prev) => ({
                            ...prev,
                            [chunk.ordinal]: !prev[chunk.ordinal],
                          }))
                        }
                      >
                        {childList.length} 子分段
                      </Button>
                      {expanded && (
                        <Flex vertical gap={6} style={{ marginTop: 8 }}>
                          {childList.map((child) => (
                            <div key={child.ordinal} className="eap-dify-child-block">
                              <span className="eap-dify-child-tag">C-{child.ordinal + 1}</span>
                              <span style={{ whiteSpace: "pre-wrap" }}>{child.content}</span>
                            </div>
                          ))}
                        </Flex>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {page.total > limit && (
              <Flex justify="flex-end" style={{ marginTop: 12 }}>
                <Pagination
                  size="small"
                  current={Math.floor(offset / limit) + 1}
                  pageSize={limit}
                  total={page.total}
                  showSizeChanger={false}
                  onChange={(p) => onPageChange((p - 1) * limit)}
                />
              </Flex>
            )}
          </div>
        )}
      </Flex>

      {showMetaSider && (
        <div className="eap-dify-doc-meta-sider">
          <Flex vertical gap={16}>
            <div>
              <Typography.Text strong style={{ fontSize: 13, display: "block", marginBottom: 10 }}>
                文档信息
              </Typography.Text>
              <Flex vertical gap={8} style={{ fontSize: 12.5 }}>
                <Flex justify="space-between" gap={8}>
                  <Typography.Text type="secondary">原始文件名称</Typography.Text>
                  <Typography.Text style={{ textAlign: "right" }}>
                    {docMeta?.original_filename ?? "—"}
                  </Typography.Text>
                </Flex>
                <Flex justify="space-between" gap={8}>
                  <Typography.Text type="secondary">文档版本</Typography.Text>
                  <Typography.Text>
                    v{page?.document_version ?? docMeta?.current_version ?? 1}
                  </Typography.Text>
                </Flex>
                <Flex justify="space-between" gap={8}>
                  <Typography.Text type="secondary">偏移基准</Typography.Text>
                  <Typography.Text>
                    {page?.offset_basis === "extracted_text" ? "原文偏移" : "清洗后偏移"}
                  </Typography.Text>
                </Flex>
              </Flex>
            </div>

            <div style={{ borderTop: "1px solid #f2f4f7", paddingTop: 14 }}>
              <Typography.Text strong style={{ fontSize: 13, display: "block", marginBottom: 10 }}>
                技术参数
              </Typography.Text>
              <Flex vertical gap={8} style={{ fontSize: 12.5 }}>
                <Flex justify="space-between" gap={8}>
                  <Typography.Text type="secondary">分段规则</Typography.Text>
                  <Typography.Text>{isParentChild ? "父子分段" : "通用"}</Typography.Text>
                </Flex>
                <Flex justify="space-between" gap={8}>
                  <Typography.Text type="secondary">段落长度</Typography.Text>
                  <Typography.Text>
                    {isParentChild
                      ? `${activeChunking.parent_max_chunk_chars ?? 1024} / 子 ${activeChunking.child_max_chunk_chars ?? 400} 字符`
                      : `${activeChunking.max_chunk_chars} 字符`}
                  </Typography.Text>
                </Flex>
                <Flex justify="space-between" gap={8}>
                  <Typography.Text type="secondary">段落数量</Typography.Text>
                  <Typography.Text>{page?.total_chunks ?? 0} 段落</Typography.Text>
                </Flex>
                <Flex justify="space-between" gap={8}>
                  <Typography.Text type="secondary">索引方式</Typography.Text>
                  <Typography.Text>
                    {technique === "economical" ? "经济（倒排索引）" : "高质量"}
                  </Typography.Text>
                </Flex>
              </Flex>
              <Button
                block
                size="small"
                icon={<Sliders size={13} />}
                style={{ marginTop: 14 }}
                onClick={onOpenPreviewRebuild}
              >
                调整分段并预览重建
              </Button>
            </div>
          </Flex>
        </div>
      )}
    </div>
  );
}

export function DifyHitTestPromptBox({
  retrieval,
  busy,
  onOpenRetrievalModal,
  onSearch,
}: {
  retrieval: KnowledgeRetrievalConfig;
  busy: string | null;
  onOpenRetrievalModal: () => void;
  onSearch: (query: string) => void;
}) {
  const [queryText, setQueryText] = useState("");
  const methodMeta = SEARCH_METHOD_META[retrieval.search_method] ?? SEARCH_METHOD_META.hybrid;
  return (
    <div className="eap-dify-prompt-box">
      <div className="eap-dify-prompt-header">
        <Typography.Text strong style={{ fontSize: 13, color: "#101828" }}>
          源文本
        </Typography.Text>
        <Button
          size="small"
          icon={<Settings2 size={12} color="#155eef" />}
          style={{
            borderRadius: 8,
            borderColor: "#b2ccff",
            background: "#ffffff",
            fontSize: 12,
            fontWeight: 500,
          }}
          onClick={onOpenRetrievalModal}
        >
          {methodMeta.title} · Top {retrieval.top_k}
        </Button>
      </div>
      <div className="eap-dify-prompt-body">
        <Input.TextArea
          aria-label="问题"
          variant="borderless"
          rows={4}
          maxLength={200}
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          placeholder="请输入文本，建议使用简短的陈述句。"
          style={{ padding: "2px 0 8px", fontSize: 13.5, resize: "none" }}
          onPressEnter={(e) => {
            if ((e.metaKey || e.ctrlKey) && queryText.trim()) {
              e.preventDefault();
              onSearch(queryText.trim());
            }
          }}
        />
        <Flex justify="space-between" align="center">
          <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
            {queryText.length}/200
          </Typography.Text>
          <Button
            type="primary"
            icon={<Search size={14} />}
            loading={busy === "knowledge-search"}
            disabled={!!busy && busy !== "knowledge-search"}
            onClick={() => {
              if (queryText.trim()) onSearch(queryText.trim());
            }}
          >
            检索
          </Button>
        </Flex>
      </div>
    </div>
  );
}

export function DifyHitTestResultsList({
  result,
}: {
  result: {
    sources: HitSource[];
    no_answer: boolean;
    message: string;
    diagnostics?: RetrievalDiagnostic[];
  } | null;
}) {
  const [detailModalSource, setDetailModalSource] = useState<{
    source: HitSource;
    idx: number;
  } | null>(null);
  const [collapsedChildHits, setCollapsedChildHits] = useState<Record<string, boolean>>({});

  if (!result) {
    return (
      <Flex
        vertical
        align="center"
        justify="center"
        gap={8}
        style={{ minHeight: 220, color: "#667085" }}
      >
        <Target size={28} strokeWidth={1.6} color="#98a2b3" />
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          召回段落将展示在这里
        </Typography.Text>
      </Flex>
    );
  }
  const diag = result.diagnostics?.[0];
  return (
    <Flex vertical gap={10}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
        <Typography.Text strong style={{ fontSize: 13.5 }}>
          {result.sources.length} 个召回段落
        </Typography.Text>
        {diag && (
          <Space wrap size={6}>
            <span className="eap-meta-pill">
              {(SEARCH_METHOD_META[diag.config.search_method] ?? SEARCH_METHOD_META.hybrid).title}
            </span>
            {diag.reranking_applied && <span className="eap-meta-pill">Rerank 精排</span>}
            {diag.threshold_applied && (
              <span className="eap-meta-pill">
                Score ≥ {diag.config.score_threshold.toFixed(2)}
              </span>
            )}
          </Space>
        )}
      </Flex>
      {diag?.fallback_reason && (
        <Alert
          type="warning"
          showIcon
          title={FALLBACK_REASON_TEXT[diag.fallback_reason] ?? `检索降级：${diag.fallback_reason}`}
        />
      )}
      {result.no_answer ? (
        <Alert type="warning" showIcon title={result.message || "未检索到满足条件的授权知识段落"} />
      ) : (
        result.sources.map((source, idx) => {
          const key = source.citation_id || `${source.document_id}-${source.ordinal ?? idx}`;
          const childHits = source.child_hits ?? [];
          const isParentHit = childHits.length > 0;
          const isChildCollapsed = Boolean(collapsedChildHits[key]);
          return (
            <div key={key} className="eap-kb-hit-card">
              <Flex
                justify="space-between"
                align="center"
                wrap="wrap"
                gap={8}
                style={{ marginBottom: 8 }}
              >
                <Space wrap size={6}>
                  <span className="eap-kb-chunk-badge">
                    {isParentHit
                      ? `Parent-Chunk-${String((source.ordinal ?? idx) + 1).padStart(2, "0")}`
                      : `Chunk-${String((source.ordinal ?? idx) + 1).padStart(2, "0")}`}
                  </span>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    · {source.content.length} 字符
                  </Typography.Text>
                </Space>
                <HitRanking source={source} />
              </Flex>

              <Typography.Paragraph
                ellipsis={{ rows: 3 }}
                style={{
                  marginBottom: isParentHit || (source.keywords?.length ?? 0) > 0 ? 8 : 10,
                  fontSize: 13,
                  lineHeight: 1.6,
                  whiteSpace: "pre-wrap",
                  color: "#1d2939",
                }}
              >
                {source.asset_urls?.length ? imageDescriptionText(source.content) : source.content}
              </Typography.Paragraph>

              {isParentHit && (
                <div style={{ marginBottom: 10 }}>
                  <button
                    type="button"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      border: "none",
                      background: "transparent",
                      padding: "2px 0",
                      fontSize: 12,
                      fontWeight: 600,
                      color: "#344054",
                      cursor: "pointer",
                    }}
                    onClick={() =>
                      setCollapsedChildHits((prev) => ({
                        ...prev,
                        [key]: !prev[key],
                      }))
                    }
                  >
                    {isChildCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    <span>命中 {childHits.length} 个子段落</span>
                  </button>
                  {!isChildCollapsed && (
                    <Flex vertical gap={6} style={{ marginTop: 4 }}>
                      {childHits.map((ch) => (
                        <div key={ch.child_ordinal} className="eap-dify-child-block">
                          <span className="eap-dify-child-tag">C-{ch.child_ordinal + 1}</span>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              color: "#155eef",
                              marginRight: 8,
                            }}
                          >
                            SCORE {ch.score.toFixed(2)}
                          </span>
                          <span>{ch.content}</span>
                        </div>
                      ))}
                    </Flex>
                  )}
                </div>
              )}

              {(source.keywords?.length ?? 0) > 0 && (
                <Space wrap size={[4, 4]} style={{ marginBottom: 10 }}>
                  {source.keywords!.map((kw) => (
                    <span key={kw} className="eap-dify-keyword-tag">
                      # {kw}
                    </span>
                  ))}
                </Space>
              )}

              <Flex
                justify="space-between"
                align="center"
                style={{ paddingTop: 8, borderTop: "1px solid #f2f4f7" }}
              >
                <Space size={6}>
                  <FileText size={13} color="#155eef" />
                  <Typography.Text strong style={{ fontSize: 12, color: "#344054" }}>
                    {source.document_title} · v{source.document_version}
                  </Typography.Text>
                </Space>
                <Button
                  type="text"
                  size="small"
                  style={{ fontSize: 12, color: "#475467", padding: "0 4px", height: 22 }}
                  onClick={() => setDetailModalSource({ source, idx })}
                >
                  打开 <ExternalLink size={11} style={{ marginLeft: 2 }} />
                </Button>
              </Flex>
            </div>
          );
        })
      )}

      {/* Dify Segment Detail Modal ("段落详情") */}
      <Modal
        title="段落详情"
        open={!!detailModalSource}
        onCancel={() => setDetailModalSource(null)}
        footer={null}
        width={(detailModalSource?.source.child_hits?.length ?? 0) > 0 ? 860 : 640}
      >
        {detailModalSource && (
          <Row gutter={[20, 16]}>
            <Col xs={24} md={(detailModalSource.source.child_hits?.length ?? 0) > 0 ? 12 : 24}>
              <Flex justify="space-between" align="center" style={{ marginBottom: 10 }}>
                <Space size={6}>
                  <span className="eap-kb-chunk-badge">
                    {(detailModalSource.source.child_hits?.length ?? 0) > 0
                      ? `父分段-${String((detailModalSource.source.ordinal ?? detailModalSource.idx) + 1).padStart(2, "0")}`
                      : `Chunk-${String((detailModalSource.source.ordinal ?? detailModalSource.idx) + 1).padStart(2, "0")}`}
                  </span>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    · {detailModalSource.source.document_title} · v
                    {detailModalSource.source.document_version}
                  </Typography.Text>
                </Space>
                <HitRanking source={detailModalSource.source} />
              </Flex>
              <div
                style={{
                  padding: "12px 14px",
                  borderRadius: 10,
                  background: "#f9fafb",
                  border: "1px solid #eaecf0",
                  fontSize: 13,
                  lineHeight: 1.7,
                  whiteSpace: "pre-wrap",
                  maxHeight: 420,
                  overflowY: "auto",
                }}
              >
                {detailModalSource.source.asset_urls?.length ? (
                  <KnowledgeMarkdown
                    content={detailModalSource.source.content}
                    assetUrls={detailModalSource.source.asset_urls}
                  />
                ) : (
                  detailModalSource.source.content
                )}
              </div>
              {(detailModalSource.source.keywords?.length ?? 0) > 0 && (
                <Space wrap size={[4, 4]} style={{ marginTop: 10 }}>
                  {detailModalSource.source.keywords!.map((kw) => (
                    <span key={kw} className="eap-dify-keyword-tag">
                      # {kw}
                    </span>
                  ))}
                </Space>
              )}
            </Col>

            {(detailModalSource.source.child_hits?.length ?? 0) > 0 && (
              <Col xs={24} md={12}>
                <Typography.Text
                  strong
                  style={{ fontSize: 13, display: "block", marginBottom: 10 }}
                >
                  命中 {detailModalSource.source.child_hits!.length} 个子段落
                </Typography.Text>
                <Flex vertical gap={8} style={{ maxHeight: 420, overflowY: "auto" }}>
                  {detailModalSource.source.child_hits!.map((ch) => (
                    <div key={ch.child_ordinal} className="eap-dify-child-block">
                      <div style={{ marginBottom: 4 }}>
                        <span className="eap-dify-child-tag">C-{ch.child_ordinal + 1}</span>
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: "#155eef",
                          }}
                        >
                          SCORE {ch.score.toFixed(2)}
                        </span>
                      </div>
                      <div style={{ whiteSpace: "pre-wrap" }}>{ch.content}</div>
                    </div>
                  ))}
                </Flex>
              </Col>
            )}
          </Row>
        )}
      </Modal>
    </Flex>
  );
}

export function ChunkPreviewWorkbench({
  readyDocs,
  sourceMode,
  onSourceModeChange,
  selectedDocId,
  onSelectDocId,
  sampleText,
  onSampleTextChange,
  config,
  onConfigChange,
  preview,
  loadingPreview,
  savingDefault,
  rebuildingDoc,
  onRunPreview,
  onSaveAsBaseDefault,
  onRebuildSelectedDoc,
  onRecommend,
  recommendDisabled = false,
  recommendDisabledReason = "请等待文档解析完成后使用",
  recommendLoading = false,
  recommendation = null,
  recommendError = null,
  onApplyRecommendation,
  canUndoRecommendation = false,
  onUndoRecommendation,
}: {
  readyDocs: { id: string; title: string; current_version: number }[];
  sourceMode: "document" | "text";
  onSourceModeChange: (mode: "document" | "text") => void;
  selectedDocId: string;
  onSelectDocId: (id: string) => void;
  sampleText: string;
  onSampleTextChange: (text: string) => void;
  config: KnowledgeChunkingConfig;
  onConfigChange: (next: KnowledgeChunkingConfig) => void;
  preview: ChunkPageResponse | null;
  loadingPreview: boolean;
  savingDefault: boolean;
  rebuildingDoc: boolean;
  onRunPreview: () => void;
  onSaveAsBaseDefault: () => void;
  onRebuildSelectedDoc: () => void;
  onRecommend?: () => void;
  recommendDisabled?: boolean;
  recommendDisabledReason?: string;
  recommendLoading?: boolean;
  recommendation?: ChunkingRecommendationResult | null;
  recommendError?: string | null;
  onApplyRecommendation?: () => void;
  canUndoRecommendation?: boolean;
  onUndoRecommendation?: () => void;
}) {
  return (
    <Flex vertical gap={14}>
      <div className="eap-config-section">
        <Flex
          justify="space-between"
          align="center"
          wrap="wrap"
          gap={8}
          style={{ marginBottom: 10 }}
        >
          <Typography.Text strong style={{ fontSize: 13 }}>
            1. 选择试切分数据源
          </Typography.Text>
          <Segmented
            size="small"
            value={sourceMode}
            options={[
              { label: "已上传文档提取文本", value: "document" },
              { label: "自定义示例文本", value: "text" },
            ]}
            onChange={(val) => onSourceModeChange(val as "document" | "text")}
          />
        </Flex>
        {sourceMode === "document" ? (
          readyDocs.length > 0 ? (
            <Select
              aria-label="选择预览文档"
              style={{ width: "100%" }}
              value={selectedDocId || null}
              placeholder="选择库内已解析完成的文档进行真实分段预览"
              options={readyDocs.map((d) => ({
                value: d.id,
                label: `${d.title} · v${d.current_version}`,
              }))}
              onChange={(val) => {
                if (val) onSelectDocId(val);
              }}
            />
          ) : (
            <Alert
              type="warning"
              showIcon
              title="当前知识库暂无已解析完成的文档，请先上传文档或切换至「自定义示例文本」预览。"
            />
          )
        ) : (
          <Input.TextArea
            rows={4}
            value={sampleText}
            onChange={(e) => onSampleTextChange(e.target.value)}
            placeholder="粘贴需要测试分段效果的企业规范或文本内容"
          />
        )}
      </div>

      <div className="eap-config-section">
        <Flex
          justify="space-between"
          align="center"
          wrap="wrap"
          gap={8}
          style={{ marginBottom: 10 }}
        >
          <Typography.Text strong style={{ fontSize: 13 }}>
            2. 分段与文本清洗设置
          </Typography.Text>
          <Space wrap size={6}>
            <Button
              size="small"
              icon={<Save size={13} />}
              loading={savingDefault}
              onClick={onSaveAsBaseDefault}
            >
              保存为知识库默认规则
            </Button>
            {sourceMode === "document" && selectedDocId && (
              <Button
                size="small"
                type="primary"
                ghost
                icon={<RefreshCw size={13} />}
                loading={rebuildingDoc}
                onClick={onRebuildSelectedDoc}
              >
                用此规则重建该文档索引
              </Button>
            )}
          </Space>
        </Flex>
        <ChunkingFieldsEditor
          value={config}
          onChange={onConfigChange}
          onPreview={onRunPreview}
          onReset={() => onConfigChange({ ...DEFAULT_CHUNKING_CONFIG })}
          loadingPreview={loadingPreview}
          onRecommend={onRecommend ?? undefined}
          recommendDisabled={recommendDisabled}
          recommendDisabledReason={recommendDisabledReason}
          recommendLoading={recommendLoading}
          recommendation={recommendation}
          recommendError={recommendError}
          onApplyRecommendation={onApplyRecommendation}
          canUndoRecommendation={canUndoRecommendation}
          onUndoRecommendation={onUndoRecommendation}
        />
      </div>

      <div className="eap-config-section" style={{ background: "#f9fafb" }}>
        <DifyLivePreviewPane
          preview={preview}
          chunkingMode={config.mode}
          indexingTechnique="high_quality"
          loading={loadingPreview}
        />
      </div>
    </Flex>
  );
}
