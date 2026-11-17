import { useEffect, useRef, useState } from "react";
import { Alert, Button, Col, Flex, Input, Progress, Row, Space, Typography, Upload } from "antd";
import type { UploadFile } from "antd";
import type { components } from "@eap/contracts";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  FileText,
  FolderPlus,
  Inbox,
  Sparkles,
} from "lucide-react";
import { adminApi, describeError } from "./api";
import type {
  Action,
  KnowledgeBase,
  KnowledgeChunkingConfig,
  KnowledgeIndexingTechnique,
  KnowledgeRetrievalConfig,
  Model,
} from "./catalog";
import {
  ChunkingFieldsEditor,
  IndexingTechniqueEditor,
  RetrievalStrategyEditor,
} from "./KnowledgeWorkbenchParts";
import { DraftDocumentPane } from "./KnowledgeMarkdownEditor";
import { draftMarkdown, parseMarkdown } from "./knowledgeMarkdown";
import {
  DEFAULT_CHUNKING_CONFIG,
  DEFAULT_RETRIEVAL_CONFIG,
  normalizeChunking,
  normalizeRetrieval,
  resolveDefaultModelId,
  SEARCH_METHOD_META,
} from "./knowledgeConfig";

type KnowledgeDraft = components["schemas"]["KnowledgeDraftView"];

type UploadedDocSummary = {
  id: string;
  title: string;
  original_filename: string;
  status: string;
  index_status: string | null;
  index_completed_chunks: number | null;
  index_chunk_count: number | null;
  index_error: string | null;
};

export function DifyKnowledgeWizard({
  mode,
  targetBase,
  models,
  busy,
  action,
  onCancel,
  onOpenEmptyBaseModal,
  onCompleteToDocuments,
  targetDocument = null,
}: {
  mode: "create_kb" | "add_doc" | "edit_doc";
  targetBase: KnowledgeBase | null;
  targetDocument?: UploadedDocSummary | null;
  models: Model[];
  busy: string;
  action: Action;
  onCancel: () => void;
  onOpenEmptyBaseModal: () => void;
  onCompleteToDocuments: (kbId: string) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(mode === "edit_doc" ? 2 : 1);
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [docTitle, setDocTitle] = useState("");
  const [kbName, setKbName] = useState("");
  const [chunking, setChunking] = useState<KnowledgeChunkingConfig>(() =>
    targetBase ? normalizeChunking(targetBase.chunking_config) : { ...DEFAULT_CHUNKING_CONFIG },
  );
  const [indexingTechnique, setIndexingTechnique] = useState<KnowledgeIndexingTechnique>(
    () => targetBase?.indexing_technique ?? "high_quality",
  );
  const [keywordNumber, setKeywordNumber] = useState<number>(
    () => targetBase?.keyword_number ?? 10,
  );
  const [embeddingModelId, setEmbeddingModelId] = useState<string | null>(
    () => targetBase?.embedding_model_id ?? resolveDefaultModelId(models, "TEXT EMBEDDING"),
  );
  const [retrieval, setRetrieval] = useState<KnowledgeRetrievalConfig>(() =>
    targetBase
      ? normalizeRetrieval(targetBase.retrieval_config, targetBase.indexing_technique)
      : {
          ...DEFAULT_RETRIEVAL_CONFIG,
          reranking_model_id: resolveDefaultModelId(models, "RERANK"),
        },
  );
  const [createdBase, setCreatedBase] = useState<KnowledgeBase | null>(targetBase);
  const [createdDoc, setCreatedDoc] = useState<UploadedDocSummary | null>(targetDocument);
  const [draft, setDraft] = useState<KnowledgeDraft | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [rechunking, setRechunking] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const previewFile = fileList[0]?.originFileObj;
  const previewLoading =
    parsing || rechunking || !draft || ["queued", "processing"].includes(draft.status);
  const markdownText = markdown ?? (draft ? draftMarkdown(draft) : "");
  const markdownDirty = Boolean(draft && markdownText !== draftMarkdown(draft));
  const chunksDirty = Boolean(
    draft &&
    (!draft.parsed.chunking_config ||
      JSON.stringify(normalizeChunking(chunking)) !==
        JSON.stringify(normalizeChunking(draft.parsed.chunking_config))),
  );

  function handleFileChange(nextFiles: UploadFile[]) {
    setFileList(nextFiles);
    setCreatedDoc(null);
    setDraft(null);
    setMarkdown(null);
    setPreviewError(null);
    const f = nextFiles[0]?.originFileObj;
    if (f) {
      const baseTitle = f.name.replace(/\.[^.]+$/, "");
      if (!docTitle.trim()) setDocTitle(baseTitle);
      if (!kbName.trim()) setKbName(baseTitle);
    }
  }

  async function prepareForPreview() {
    if (!previewFile) return;
    setParsing(true);
    setPreviewError(null);
    try {
      const kb = await saveBaseConfiguration();
      const formData = new FormData();
      formData.set(
        "title",
        (docTitle.trim() || previewFile.name.replace(/\.[^.]+$/, "")).slice(0, 100),
      );
      formData.set("file", previewFile);
      formData.set("max_chunk_chars", String(normalizeChunking(chunking).max_chunk_chars));
      const uploaded = await adminApi<UploadedDocSummary>(
        `/knowledge-bases/${kb.id}/document-drafts`,
        { method: "POST", body: formData },
      );
      const document = await adminApi<UploadedDocSummary>(
        `/knowledge-bases/${kb.id}/documents/${uploaded.id}`,
      );
      setCreatedDoc(document);
      setStep(2);
    } catch (error) {
      setPreviewError(describeError(error));
    } finally {
      setParsing(false);
    }
  }

  useEffect(() => {
    if (step !== 2 || !createdBase || !createdDoc || draft) return;
    const controller = new AbortController();
    void adminApi<KnowledgeDraft>(
      `/knowledge-bases/${createdBase.id}/documents/${createdDoc.id}/draft`,
      { signal: controller.signal },
    )
      .then((loaded) => {
        setDraft(loaded);
        if (loaded.parsed.chunking_config) {
          setChunking(normalizeChunking(loaded.parsed.chunking_config));
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setPreviewError(describeError(error));
      });
    return () => controller.abort();
  }, [step, createdBase, createdDoc, draft]);

  useEffect(() => {
    if (step !== 3 || !createdBase || !createdDoc) return;
    const timer = window.setInterval(() => {
      void adminApi<UploadedDocSummary>(
        `/knowledge-bases/${createdBase.id}/documents/${createdDoc.id}`,
      )
        .then(setCreatedDoc)
        .catch((error: unknown) => setPreviewError(describeError(error)));
    }, 2000);
    return () => window.clearInterval(timer);
  }, [step, createdBase, createdDoc]);

  useEffect(() => {
    if (![2, 3].includes(step) || !createdBase || !createdDoc) return;
    if (draft && ["ready", "published", "failed"].includes(draft.status)) return;
    const timer = window.setInterval(() => {
      void adminApi<KnowledgeDraft>(
        `/knowledge-bases/${createdBase.id}/documents/${createdDoc.id}/draft`,
      )
        .then(setDraft)
        .catch((error: unknown) => setPreviewError(describeError(error)));
    }, 2000);
    return () => window.clearInterval(timer);
  }, [step, createdBase, createdDoc, draft]);

  async function saveBaseConfiguration(): Promise<KnowledgeBase> {
    const fileObj = fileList[0]?.originFileObj;
    if (!fileObj && mode !== "edit_doc") throw new Error("请先选择文件。");
    const finalTitle = (
      docTitle.trim() ||
      fileObj?.name.replace(/\.[^.]+$/, "") ||
      targetDocument?.title ||
      "未命名文档"
    ).slice(0, 100);
    const normChunking = normalizeChunking(chunking);
    const normTech: KnowledgeIndexingTechnique = "high_quality";
    const current = createdBase ?? targetBase;
    const payload = {
      name: current?.name ?? (kbName.trim() || finalTitle).slice(0, 100),
      description: current?.description ?? `围绕 ${fileObj?.name ?? finalTitle} 构建的企业知识库`,
      enabled: current?.enabled ?? true,
      chunking_config: { ...normChunking, mode: "general" as const },
      retrieval_config: normalizeRetrieval({ ...retrieval, search_method: "semantic" }, normTech),
      indexing_technique: normTech,
      keyword_number: keywordNumber,
      embedding_model_id: normTech === "high_quality" ? embeddingModelId : null,
      analysis_model_id: current?.analysis_model_id ?? resolveDefaultModelId(models, "LLM"),
      vision_model_id: current?.vision_model_id ?? null,
    };
    const saved = current
      ? await adminApi<KnowledgeBase>(`/knowledge-bases/${current.id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        })
      : await adminApi<KnowledgeBase>("/knowledge-bases", {
          method: "POST",
          body: JSON.stringify(payload),
        });
    setCreatedBase(saved);
    setKbName(saved.name);
    return saved;
  }

  async function refreshChunks() {
    if (!createdBase || !draft || previewLoading) return;
    setPreviewError(null);
    setRechunking(true);
    try {
      const config = normalizeChunking(chunking);
      const elements = parseMarkdown(markdownText, draft);
      await saveBaseConfiguration();
      const updated = await adminApi<KnowledgeDraft>(
        `/knowledge-bases/${createdBase.id}/documents/${draft.document_id}/draft/content`,
        {
          method: "PUT",
          body: JSON.stringify({
            expected_revision: draft.revision,
            max_chunk_chars: config.max_chunk_chars,
            chunking_config: config,
            markdown: markdownText,
            elements,
          }),
        },
      );
      setDraft(updated);
      setMarkdown(null);
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : describeError(error));
    } finally {
      setRechunking(false);
    }
  }

  async function handleSaveAndProcess() {
    await action("wizard-process", async () => {
      const kb = await saveBaseConfiguration();
      if (!draft || markdownDirty || chunksDirty || rechunking)
        throw new Error("请先保存 Markdown 并重新生成分段。");
      await adminApi(`/knowledge-bases/${kb.id}/documents/${draft.document_id}/publish`, {
        method: "POST",
        body: JSON.stringify({ expected_revision: draft.revision }),
      });
      setDraft({ ...draft, status: "publishing" });
      setCreatedDoc({
        ...createdDoc!,
        index_status: "running",
        index_chunk_count: draft.chunks.filter((chunk) => chunk.enabled).length,
      });
      setStep(3);
    });
  }

  async function handleRenameCreatedKb() {
    if (!createdBase || !kbName.trim() || kbName.trim() === createdBase.name) return;
    await action(
      "wizard-rename-kb",
      async () => {
        const updated = await adminApi<KnowledgeBase>(`/knowledge-bases/${createdBase.id}`, {
          method: "PUT",
          body: JSON.stringify({
            name: kbName.trim(),
            description: createdBase.description ?? "",
            enabled: createdBase.enabled,
          }),
        });
        setCreatedBase(updated);
      },
      "知识库名称已更新",
    );
  }

  return (
    <div className="eap-dify-wizard-shell">
      {/* Sticky Top Stepper Bar */}
      <div className="eap-dify-wizard-topbar">
        <Space size={10}>
          <Button
            type="text"
            size="small"
            icon={<ArrowLeft size={15} />}
            style={{ fontWeight: 600, color: "#344054" }}
            onClick={onCancel}
          >
            {mode === "create_kb" ? "知识库" : `返回 · ${targetBase?.name ?? "文档"}`}
          </Button>
        </Space>

        <div className="eap-dify-stepper" style={{ marginBottom: 0 }}>
          <span className={`eap-dify-step-pill ${step === 1 ? "is-active" : ""}`}>
            <span className="eap-dify-step-badge">{step === 1 ? "STEP 1" : "1"}</span>
            选择数据源
          </span>
          <span style={{ color: "#d0d5dd" }}>—</span>
          <span className={`eap-dify-step-pill ${step === 2 ? "is-active" : ""}`}>
            <span className="eap-dify-step-badge">{step === 2 ? "STEP 2" : "2"}</span>
            文本分段与清洗
          </span>
          <span style={{ color: "#d0d5dd" }}>—</span>
          <span className={`eap-dify-step-pill ${step === 3 ? "is-active" : ""}`}>
            <span className="eap-dify-step-badge">{step === 3 ? "STEP 3" : "3"}</span>
            处理并完成
          </span>
        </div>

        <div style={{ width: 96 }} />
      </div>

      {/* Step 1: Select Data Source */}
      {step === 1 && (
        <div style={{ maxWidth: 680, width: "100%", margin: "36px auto", padding: "0 24px" }}>
          <Typography.Title level={4} style={{ marginTop: 0, marginBottom: 16, fontSize: 18 }}>
            选择数据源
          </Typography.Title>

          <div style={{ marginBottom: 20 }}>
            <div className="eap-source-card" style={{ display: "inline-flex" }}>
              <FileText size={16} color="#155eef" />
              <span>导入已有文本</span>
            </div>
          </div>

          <div style={{ marginBottom: 18 }}>
            <Typography.Text strong style={{ fontSize: 13, display: "block", marginBottom: 8 }}>
              上传文本文件
            </Typography.Text>
            <Upload.Dragger
              accept=".pdf,.docx,.txt,.md,.markdown"
              beforeUpload={() => false}
              maxCount={1}
              fileList={fileList}
              onChange={({ fileList: next }) => handleFileChange(next)}
            >
              <p style={{ marginBottom: 6, color: "#155eef" }}>
                <Inbox size={28} />
              </p>
              <Typography.Text strong style={{ display: "block", fontSize: 13.5 }}>
                拖拽文件至此，或者 <span style={{ color: "#155eef" }}>选择文件</span>
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                已支持 TXT、MARKDOWN、PDF、DOCX，每个文件不超过 20MB。
              </Typography.Text>
            </Upload.Dragger>
          </div>

          {fileList.length > 0 && (
            <Row gutter={[12, 12]} style={{ marginBottom: 20 }}>
              <Col xs={24} sm={14}>
                <Typography.Text
                  strong
                  style={{ fontSize: 12.5, display: "block", marginBottom: 4 }}
                >
                  文档标题
                </Typography.Text>
                <Input
                  aria-label="文档标题"
                  maxLength={100}
                  value={docTitle}
                  placeholder="输入便于检索引用展示的文档标题"
                  onChange={(e) => setDocTitle(e.target.value)}
                />
              </Col>
            </Row>
          )}

          {previewError && (
            <Alert type="error" showIcon title={previewError} style={{ marginBottom: 16 }} />
          )}
          <Button
            type="primary"
            disabled={fileList.length === 0}
            loading={parsing}
            onClick={() => void prepareForPreview()}
          >
            下一步 <ArrowRight size={14} style={{ marginLeft: 4 }} />
          </Button>

          {mode === "create_kb" && (
            <div
              style={{
                marginTop: 32,
                paddingTop: 20,
                borderTop: "1px solid #eaecf0",
              }}
            >
              <Button
                type="link"
                icon={<FolderPlus size={14} />}
                style={{ padding: 0, fontWeight: 500 }}
                onClick={onOpenEmptyBaseModal}
              >
                创建一个空知识库
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Step 2: 50/50 Split — Left Config Accordion + Right Live Chunk Preview */}
      {step === 2 && (
        <div className="eap-dify-wizard-step2-grid eap-dify-wizard-step2-flex" ref={splitRef}>
          <div
            className="eap-dify-wizard-left"
            style={{ flex: `0 0 ${splitPct}%`, maxWidth: `${splitPct}%` }}
          >
            <Flex vertical gap={22}>
              <div>
                <Typography.Text
                  strong
                  style={{ fontSize: 14, display: "block", marginBottom: 10 }}
                >
                  分段设置
                </Typography.Text>
                <ChunkingFieldsEditor
                  value={chunking}
                  onChange={(next) => {
                    setChunking({ ...next, mode: "general" });
                  }}
                  onPreview={() => void refreshChunks()}
                  onReset={() => {
                    const def = { ...DEFAULT_CHUNKING_CONFIG };
                    setChunking(def);
                  }}
                  loadingPreview={previewLoading}
                  generalOnly
                />
              </div>

              <div>
                <Typography.Text
                  strong
                  style={{ fontSize: 14, display: "block", marginBottom: 10 }}
                >
                  索引方式
                </Typography.Text>
                <IndexingTechniqueEditor
                  indexingTechnique="high_quality"
                  onChangeTechnique={(tech) => {
                    setIndexingTechnique(tech);
                    setRetrieval((prev) => normalizeRetrieval(prev, tech));
                  }}
                  chunkingMode={chunking.mode}
                  keywordNumber={keywordNumber}
                  onChangeKeywordNumber={(num) => {
                    setKeywordNumber(num);
                  }}
                  embeddingModelId={embeddingModelId}
                  onChangeEmbeddingModelId={setEmbeddingModelId}
                  models={models}
                  highQualityOnly
                />
              </div>

              <div>
                <Typography.Text strong style={{ fontSize: 14, display: "block", marginBottom: 4 }}>
                  检索设置
                </Typography.Text>
                <Typography.Text
                  type="secondary"
                  style={{ fontSize: 12, display: "block", marginBottom: 10 }}
                >
                  您可以随时在知识库设置中更改检索方法与重排序策略。
                </Typography.Text>
                <RetrievalStrategyEditor
                  value={{ ...retrieval, search_method: "semantic" }}
                  onChange={(next) => {
                    setRetrieval(next);
                  }}
                  indexingTechnique={indexingTechnique}
                  models={models}
                  semanticOnly
                />
              </div>

              <Flex
                justify="space-between"
                align="center"
                style={{ paddingTop: 14, borderTop: "1px solid #eaecf0" }}
              >
                <Button
                  icon={<ArrowLeft size={14} />}
                  onClick={() => (mode === "edit_doc" ? onCancel() : setStep(1))}
                >
                  上一步
                </Button>
                <Button
                  type="primary"
                  disabled={
                    !draft ||
                    draft.status !== "ready" ||
                    previewLoading ||
                    markdownDirty ||
                    chunksDirty ||
                    Boolean(previewError)
                  }
                  loading={busy === "wizard-process"}
                  onClick={() => void handleSaveAndProcess()}
                >
                  发布入库
                </Button>
              </Flex>
            </Flex>
          </div>

          <div
            className="eap-dify-splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整分段设置与预览宽度"
            onPointerDown={(event) => {
              event.preventDefault();
              const container = splitRef.current;
              if (!container) return;
              const rect = container.getBoundingClientRect();
              const onMove = (moveEvent: PointerEvent) => {
                const pct = ((moveEvent.clientX - rect.left) / rect.width) * 100;
                setSplitPct(Math.min(70, Math.max(30, Math.round(pct))));
              };
              const onUp = () => {
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onUp);
              };
              window.addEventListener("pointermove", onMove);
              window.addEventListener("pointerup", onUp);
            }}
          />
          <div className="eap-dify-wizard-right" style={{ flex: 1, minWidth: 0 }}>
            {previewError && <Alert type="error" title={previewError} showIcon />}
            <DraftDocumentPane
              draft={draft}
              baseId={createdBase?.id ?? null}
              markdown={markdownText}
              onMarkdownChange={setMarkdown}
              onSave={() => void refreshChunks()}
              saving={rechunking}
              dirty={markdownDirty || chunksDirty}
            />
          </div>
        </div>
      )}

      {/* Step 3: Processing & Completed */}
      {step === 3 && createdBase && (
        <div style={{ maxWidth: 940, width: "100%", margin: "36px auto", padding: "0 24px" }}>
          <Row gutter={[32, 24]} align="top">
            <Col xs={24} md={15}>
              <Flex vertical gap={18}>
                <div>
                  <Typography.Title level={4} style={{ margin: 0, fontSize: 20 }}>
                    {createdDoc?.index_status === "succeeded"
                      ? "发布入库完成"
                      : createdDoc?.index_status === "failed"
                        ? "发布入库失败"
                        : mode === "create_kb"
                          ? "知识库已创建，正在发布"
                          : "文档正在发布入库"}
                  </Typography.Title>
                  <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                    我们自动为该知识库设置了名称，您也可以随时修改。
                  </Typography.Text>
                </div>

                <Flex align="center" gap={12}>
                  <span
                    className="eap-agent-avatar"
                    style={{
                      width: 42,
                      height: 42,
                      borderRadius: 10,
                      background: "#fff6ed",
                      color: "#c4320a",
                      flexShrink: 0,
                    }}
                  >
                    <BookOpen size={20} />
                  </span>
                  <div style={{ flex: 1 }}>
                    <Typography.Text
                      type="secondary"
                      style={{ fontSize: 12, display: "block", marginBottom: 4 }}
                    >
                      知识库名称
                    </Typography.Text>
                    <Input
                      value={kbName}
                      maxLength={100}
                      onChange={(e) => setKbName(e.target.value)}
                      onBlur={() => void handleRenameCreatedKb()}
                      onPressEnter={() => void handleRenameCreatedKb()}
                    />
                  </div>
                </Flex>

                {createdDoc && (
                  <div
                    style={{
                      padding: "12px 16px",
                      borderRadius: 10,
                      border: "1px solid #eaecf0",
                      background: "#f9fafb",
                    }}
                  >
                    <Flex justify="space-between" align="center" style={{ marginBottom: 6 }}>
                      <Space size={8}>
                        <FileText size={15} color="#155eef" />
                        <Typography.Text strong style={{ fontSize: 13 }}>
                          {createdDoc.title}
                        </Typography.Text>
                        <span className="eap-meta-pill">
                          {chunking.mode === "parent_child" ? "父子" : "通用"}
                        </span>
                      </Space>
                      <Space size={6}>
                        {createdDoc.index_status === "succeeded" ? (
                          <>
                            <CheckCircle2 size={15} color="#12b76a" />
                            <Typography.Text style={{ fontSize: 12.5, color: "#027a48" }}>
                              嵌入已完成
                            </Typography.Text>
                          </>
                        ) : (
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            {createdDoc.index_status === "failed" ? "索引失败" : "嵌入处理中..."}
                          </Typography.Text>
                        )}
                      </Space>
                    </Flex>
                    <Progress
                      size="small"
                      status={
                        createdDoc.index_status === "failed"
                          ? "exception"
                          : createdDoc.index_status === "succeeded"
                            ? "success"
                            : "active"
                      }
                      percent={
                        createdDoc.index_status === "succeeded"
                          ? 100
                          : createdDoc.index_chunk_count
                            ? Math.round(
                                (100 * (createdDoc.index_completed_chunks ?? 0)) /
                                  createdDoc.index_chunk_count,
                              )
                            : 15
                      }
                    />
                    {createdDoc.index_error && (
                      <Alert
                        type="error"
                        showIcon
                        style={{ marginTop: 8 }}
                        title={createdDoc.index_error}
                      />
                    )}
                  </div>
                )}

                <div
                  style={{
                    borderTop: "1px solid #f2f4f7",
                    paddingTop: 12,
                    fontSize: 13,
                  }}
                >
                  <Flex justify="space-between" style={{ padding: "6px 0" }}>
                    <Typography.Text type="secondary">分段模式</Typography.Text>
                    <Typography.Text>
                      {chunking.mode === "parent_child" ? "父子分段" : "通用"}
                    </Typography.Text>
                  </Flex>
                  <Flex justify="space-between" style={{ padding: "6px 0" }}>
                    <Typography.Text type="secondary">最大分段长度</Typography.Text>
                    <Typography.Text>
                      {chunking.mode === "parent_child"
                        ? `父 ${chunking.parent_max_chunk_chars ?? 1024} / 子 ${chunking.child_max_chunk_chars ?? 400}`
                        : chunking.max_chunk_chars}
                    </Typography.Text>
                  </Flex>
                  <Flex justify="space-between" style={{ padding: "6px 0" }}>
                    <Typography.Text type="secondary">文本预处理规则</Typography.Text>
                    <Typography.Text>
                      {chunking.remove_extra_spaces
                        ? "替换掉连续的空格、换行符和制表符"
                        : "保留原空白"}
                    </Typography.Text>
                  </Flex>
                  <Flex justify="space-between" style={{ padding: "6px 0" }}>
                    <Typography.Text type="secondary">索引方式</Typography.Text>
                    <Typography.Text>
                      {indexingTechnique === "economical" ? "经济" : "高质量"}
                    </Typography.Text>
                  </Flex>
                  <Flex justify="space-between" style={{ padding: "6px 0" }}>
                    <Typography.Text type="secondary">检索设置</Typography.Text>
                    <Typography.Text>
                      {indexingTechnique === "economical"
                        ? "倒排索引"
                        : (SEARCH_METHOD_META[retrieval.search_method]?.title ?? "混合检索")}
                    </Typography.Text>
                  </Flex>
                </div>

                <div>
                  <Button type="primary" onClick={() => onCompleteToDocuments(createdBase.id)}>
                    前往文档 <ArrowRight size={14} style={{ marginLeft: 4 }} />
                  </Button>
                </div>
              </Flex>
            </Col>

            <Col xs={24} md={9}>
              <div
                style={{
                  padding: "20px",
                  borderRadius: 14,
                  background: "#f9fafb",
                  border: "1px solid #eaecf0",
                }}
              >
                <span
                  className="eap-agent-avatar"
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 10,
                    background: "#eff4ff",
                    color: "#155eef",
                    marginBottom: 12,
                  }}
                >
                  <Sparkles size={18} />
                </span>
                <Typography.Title level={5} style={{ margin: "0 0 8px", fontSize: 15 }}>
                  接下来做什么
                </Typography.Title>
                <Typography.Paragraph
                  type="secondary"
                  style={{ fontSize: 12.5, lineHeight: 1.65, marginBottom: 0 }}
                >
                  当文档完成索引后，您可以管理和查看文档分段、运行召回测试以验证混合检索/重排序得分，并将知识库绑定到
                  Agent 中作为授权上下文使用。
                </Typography.Paragraph>
              </div>
            </Col>
          </Row>
        </div>
      )}
    </div>
  );
}
