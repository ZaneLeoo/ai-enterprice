import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Col,
  Flex,
  Input,
  Progress,
  Row,
  Select,
  Space,
  Typography,
  Upload,
} from "antd";
import type { UploadFile } from "antd";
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
  DifyLivePreviewPane,
  IndexingTechniqueEditor,
  RetrievalStrategyEditor,
} from "./KnowledgeWorkbenchParts";
import {
  type ChunkPageResponse,
  DEFAULT_CHUNKING_CONFIG,
  DEFAULT_RETRIEVAL_CONFIG,
  normalizeChunking,
  normalizeRetrieval,
  resolveDefaultModelId,
  SEARCH_METHOD_META,
} from "./knowledgeConfig";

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
}: {
  mode: "create_kb" | "add_doc";
  targetBase: KnowledgeBase | null;
  models: Model[];
  busy: string;
  action: Action;
  onCancel: () => void;
  onOpenEmptyBaseModal: () => void;
  onCompleteToDocuments: (kbId: string) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [docTitle, setDocTitle] = useState("");
  const [accessLevel, setAccessLevel] = useState<"restricted" | "tenant">("restricted");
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
  const [previewRevision, setPreviewRevision] = useState(0);
  const [previewResult, setPreviewResult] = useState<{
    key: string;
    page: ChunkPageResponse | null;
    error: string | null;
    loading: boolean;
  } | null>(null);
  const [createdBase, setCreatedBase] = useState<KnowledgeBase | null>(targetBase);
  const [createdDoc, setCreatedDoc] = useState<UploadedDocSummary | null>(null);
  const previewFile = fileList[0]?.originFileObj;
  const previewConfigJson = JSON.stringify(normalizeChunking(chunking));
  const previewTechnique = chunking.mode === "parent_child" ? "high_quality" : indexingTechnique;
  const previewKey = JSON.stringify([
    previewFile?.uid,
    previewConfigJson,
    previewTechnique,
    keywordNumber,
    previewRevision,
  ]);
  const currentPreview = previewResult?.key === previewKey ? previewResult : null;
  const previewPage = currentPreview?.page ?? null;
  const previewError = currentPreview?.error ?? null;
  const previewLoading = Boolean(previewFile) && (!currentPreview || currentPreview.loading);

  function handleFileChange(nextFiles: UploadFile[]) {
    setFileList(nextFiles);
    const f = nextFiles[0]?.originFileObj;
    if (f) {
      const baseTitle = f.name.replace(/\.[^.]+$/, "");
      if (!docTitle.trim()) setDocTitle(baseTitle);
      if (!kbName.trim()) setKbName(baseTitle);
    }
  }

  useEffect(() => {
    if (step !== 2 || !previewFile) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setPreviewResult({ key: previewKey, page: null, error: null, loading: true });
      const data = new FormData();
      data.set("file", previewFile);
      data.set("chunking_config", previewConfigJson);
      data.set("indexing_technique", previewTechnique);
      data.set("keyword_number", String(keywordNumber));
      data.set("limit", "20");
      void adminApi<ChunkPageResponse>("/knowledge-bases/chunk-preview/file", {
        method: "POST",
        body: data,
        signal: controller.signal,
      })
        .then((page) => {
          if (!controller.signal.aborted) {
            setPreviewResult({ key: previewKey, page, error: null, loading: false });
          }
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            setPreviewResult({
              key: previewKey,
              page: null,
              error: describeError(error),
              loading: false,
            });
          }
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [step, previewFile, previewConfigJson, previewTechnique, keywordNumber, previewKey]);

  useEffect(() => {
    if (step !== 3 || !createdBase || !createdDoc) return;
    if (!["queued", "running"].includes(createdDoc.index_status ?? "queued")) return;
    const timer = window.setInterval(() => {
      void adminApi<UploadedDocSummary[]>(`/knowledge-bases/${createdBase.id}/documents`)
        .then((rows) => {
          const match = rows.find((r) => r.id === createdDoc.id);
          if (match) setCreatedDoc(match);
        })
        .catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [step, createdBase, createdDoc]);

  async function handleSaveAndProcess() {
    const fileObj = fileList[0]?.originFileObj;
    if (!fileObj) return;
    const finalTitle = (docTitle.trim() || fileObj.name.replace(/\.[^.]+$/, "")).slice(0, 100);
    const finalKbName = (kbName.trim() || finalTitle).slice(0, 100);
    const normChunking = normalizeChunking(chunking);
    const normTech: KnowledgeIndexingTechnique =
      normChunking.mode === "parent_child" ? "high_quality" : indexingTechnique;
    const normRetrieval = normalizeRetrieval(retrieval, normTech);

    await action("wizard-process", async () => {
      let kb = targetBase;
      if (mode === "create_kb" || !kb) {
        kb = await adminApi<KnowledgeBase>("/knowledge-bases", {
          method: "POST",
          body: JSON.stringify({
            name: finalKbName,
            description: `围绕 ${fileObj.name} 构建的企业知识库`,
            enabled: true,
            chunking_config: normChunking,
            retrieval_config: normRetrieval,
            indexing_technique: normTech,
            keyword_number: keywordNumber,
            embedding_model_id: normTech === "high_quality" ? embeddingModelId : null,
          }),
        });
      } else {
        kb = await adminApi<KnowledgeBase>(`/knowledge-bases/${kb.id}`, {
          method: "PUT",
          body: JSON.stringify({
            name: kb.name,
            description: kb.description ?? "",
            enabled: kb.enabled,
            chunking_config: normChunking,
            retrieval_config: normRetrieval,
            indexing_technique: normTech,
            keyword_number: keywordNumber,
            embedding_model_id:
              normTech === "high_quality"
                ? (embeddingModelId ?? kb.embedding_model_id ?? null)
                : null,
          }),
        });
      }

      const formData = new FormData();
      formData.set("title", finalTitle);
      formData.set("access_level", accessLevel);
      formData.set("file", fileObj);

      const uploaded = await adminApi<UploadedDocSummary>(`/knowledge-bases/${kb.id}/documents`, {
        method: "POST",
        body: formData,
      });
      setCreatedBase(kb);
      setKbName(kb.name);
      setCreatedDoc(uploaded);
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
              <Col xs={24} sm={10}>
                <Typography.Text
                  strong
                  style={{ fontSize: 12.5, display: "block", marginBottom: 4 }}
                >
                  初始文档权限
                </Typography.Text>
                <Select
                  style={{ width: "100%" }}
                  value={accessLevel}
                  options={[
                    { value: "restricted", label: "受限（上传后指定用户或角色）" },
                    { value: "tenant", label: "知识库授权范围内可访问" },
                  ]}
                  onChange={setAccessLevel}
                />
                {accessLevel === "restricted" && (
                  <Typography.Paragraph type="secondary">
                    上传后请在「文档授权」指定用户或角色，否则 Chat 无法检索此文档。
                  </Typography.Paragraph>
                )}
              </Col>
            </Row>
          )}

          <Button type="primary" disabled={fileList.length === 0} onClick={() => setStep(2)}>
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
        <div className="eap-dify-wizard-step2-grid">
          <div className="eap-dify-wizard-left">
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
                    setChunking(next);
                    if (next.mode === "parent_child" && indexingTechnique === "economical") {
                      setIndexingTechnique("high_quality");
                      setRetrieval((r) => normalizeRetrieval(r, "high_quality"));
                    }
                  }}
                  onPreview={() => setPreviewRevision((value) => value + 1)}
                  onReset={() => {
                    const def = { ...DEFAULT_CHUNKING_CONFIG };
                    setChunking(def);
                    setPreviewRevision((value) => value + 1);
                  }}
                  loadingPreview={previewLoading}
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
                  indexingTechnique={indexingTechnique}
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
                  value={retrieval}
                  onChange={setRetrieval}
                  indexingTechnique={indexingTechnique}
                  models={models}
                />
              </div>

              <Flex
                justify="space-between"
                align="center"
                style={{ paddingTop: 14, borderTop: "1px solid #eaecf0" }}
              >
                <Button icon={<ArrowLeft size={14} />} onClick={() => setStep(1)}>
                  上一步
                </Button>
                <Button
                  type="primary"
                  disabled={!previewPage || previewLoading || Boolean(previewError)}
                  loading={busy === "wizard-process"}
                  onClick={() => void handleSaveAndProcess()}
                >
                  保存并处理
                </Button>
              </Flex>
            </Flex>
          </div>

          <div className="eap-dify-wizard-right">
            {previewError && <Alert type="error" title={previewError} showIcon />}
            <DifyLivePreviewPane
              preview={previewPage}
              fileName={fileList[0]?.name}
              chunkingMode={chunking.mode}
              indexingTechnique={indexingTechnique}
              loading={previewLoading}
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
                    🎉 {mode === "create_kb" ? "知识库已创建" : "文档已添加至知识库"}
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
