import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Drawer,
  Flex,
  Form,
  Input,
  Popconfirm,
  Progress,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  Upload,
} from "antd";
import {
  ArrowLeft,
  BookOpen,
  Eye,
  FileText,
  FileUp,
  HelpCircle,
  Home,
  Inbox,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings2,
  Sliders,
  Target,
} from "lucide-react";
import type { UploadFile } from "antd";
import { adminApi } from "./api";
import type {
  KnowledgeBase,
  KnowledgeChunkingConfig,
  KnowledgeIndexingTechnique,
  KnowledgeRetrievalConfig,
  PanelProps,
} from "./catalog";
import {
  ChunkingFieldsEditor,
  ChunkPreviewWorkbench,
  DifyHitTestPromptBox,
  DifyHitTestResultsList,
  DocumentChunkInspectorBody,
  IndexingTechniqueEditor,
  RetrievalStrategyEditor,
} from "./KnowledgeWorkbenchParts";
import { DifyKnowledgeWizard } from "./KnowledgeWizard";
import {
  type ChunkPageResponse,
  DEFAULT_CHUNKING_CONFIG,
  DEFAULT_RETRIEVAL_CONFIG,
  type HitSource,
  normalizeChunking,
  normalizeRetrieval,
  type RetrievalDiagnostic,
  SAMPLE_PREVIEW_TEXT,
  SEARCH_METHOD_META,
} from "./knowledgeConfig";

type DocumentRow = {
  id: string;
  title: string;
  original_filename: string;
  status: string;
  current_version: number;
  access_level: string;
  last_error: string | null;
  index_job_id: string | null;
  index_status: string | null;
  index_completed_chunks: number | null;
  index_chunk_count: number | null;
  index_error: string | null;
  cleanup_pending: boolean;
  user_grant_count?: number | null;
  role_grant_count?: number | null;
};

function needsDocumentGrant(doc: DocumentRow) {
  return (
    doc.status !== "deleted" &&
    doc.access_level === "restricted" &&
    doc.user_grant_count === 0 &&
    doc.role_grant_count === 0
  );
}
type IndexJob = {
  id: string;
  document_version: number;
  status: string;
  model: string;
  chunker?: string;
  chunking_config?: KnowledgeChunkingConfig | null;
  completed_chunks: number;
  chunk_count: number;
  error_message: string | null;
};
type Grants = { access_level: string; user_ids: string[]; role_ids: string[] };
type Role = { id: string; name: string; enabled: boolean };
type User = { id: string; display_name: string; username: string; enabled: boolean };
const statusLabels: Record<string, string> = {
  uploaded: "已上传",
  processing: "解析中",
  ready: "已解析",
  failed: "失败",
  deleted: "已删除",
  queued: "排队中",
  running: "生成中",
  succeeded: "已索引",
  cancelled: "已取消",
};

export function KnowledgePanel({
  data,
  busy,
  action,
  onImmersiveChange,
  onNavigateTab,
  onRefreshCatalog,
}: PanelProps & {
  onImmersiveChange?: ((immersive: boolean) => void) | undefined;
  onNavigateTab?: ((tab: string) => void) | undefined;
  onRefreshCatalog?: (() => void) | undefined;
}) {
  const [selected, setSelected] = useState("");
  const selectedRef = useRef("");
  const [wizardMode, setWizardMode] = useState<"create_kb" | "add_doc" | null>(null);
  const [navTab, setNavTab] = useState<"documents" | "hitTesting" | "settings">("documents");
  const [docSearch, setDocSearch] = useState("");
  const [docStatusFilter, setDocStatusFilter] = useState<string>("all");
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [editing, setEditing] = useState<KnowledgeBase | "new" | null>(null);
  const [formChunking, setFormChunking] =
    useState<KnowledgeChunkingConfig>(DEFAULT_CHUNKING_CONFIG);
  const [formRetrieval, setFormRetrieval] =
    useState<KnowledgeRetrievalConfig>(DEFAULT_RETRIEVAL_CONFIG);
  const [uploading, setUploading] = useState(false);
  const [replacing, setReplacing] = useState<DocumentRow | null>(null);
  const [grantState, setGrantState] = useState<{ doc: DocumentRow; grants: Grants } | null>(null);
  const [baseGrants, setBaseGrants] = useState<string[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [history, setHistory] = useState<{ document: DocumentRow; jobs: IndexJob[] } | null>(null);
  const [chunkDoc, setChunkDoc] = useState<DocumentRow | null>(null);
  const [chunkPage, setChunkPage] = useState<ChunkPageResponse | null>(null);
  const [chunkKeyword, setChunkKeyword] = useState("");
  const [chunkOffset, setChunkOffset] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState<"document" | "text">("text");
  const [previewDocId, setPreviewDocId] = useState("");
  const [previewText, setPreviewText] = useState(SAMPLE_PREVIEW_TEXT);
  const [previewConfig, setPreviewConfig] =
    useState<KnowledgeChunkingConfig>(DEFAULT_CHUNKING_CONFIG);
  const [previewPage, setPreviewPage] = useState<ChunkPageResponse | null>(null);
  const [testRetrieval, setTestRetrieval] =
    useState<KnowledgeRetrievalConfig>(DEFAULT_RETRIEVAL_CONFIG);
  const [retrievalModalOpen, setRetrievalModalOpen] = useState(false);
  const [queryHistory, setQueryHistory] = useState<
    { query: string; method: string; time: string }[]
  >([]);
  const [settingsName, setSettingsName] = useState("");
  const [settingsDesc, setSettingsDesc] = useState("");
  const [settingsEnabled, setSettingsEnabled] = useState(true);
  const [settingsChunking, setSettingsChunking] =
    useState<KnowledgeChunkingConfig>(DEFAULT_CHUNKING_CONFIG);
  const [settingsTechnique, setSettingsTechnique] =
    useState<KnowledgeIndexingTechnique>("high_quality");
  const [settingsKeywordNum, setSettingsKeywordNum] = useState(10);
  const [settingsEmbedModelId, setSettingsEmbedModelId] = useState<string | null>(null);
  const [settingsRetrieval, setSettingsRetrieval] =
    useState<KnowledgeRetrievalConfig>(DEFAULT_RETRIEVAL_CONFIG);
  const [result, setResult] = useState<{
    sources: HitSource[];
    no_answer: boolean;
    message: string;
    diagnostics?: RetrievalDiagnostic[];
  } | null>(null);
  const [baseForm] = Form.useForm<KnowledgeBase>();
  const [uploadForm] = Form.useForm<{ title: string; access_level: string; files: UploadFile[] }>();
  const [grantsForm] = Form.useForm<Grants>();
  const base = data.knowledge.find((item) => item.id === selected);
  const path = `/knowledge-bases/${selected}`;

  useEffect(() => {
    onImmersiveChange?.(Boolean(base || wizardMode));
    return () => {
      onImmersiveChange?.(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(base), wizardMode]);

  function selectBase(id: string) {
    selectedRef.current = id;
    setSelected(id);
    setWizardMode(null);
    setNavTab("documents");
    setChunkDoc(null);
    setChunkPage(null);
    setDocuments([]);
    setResult(null);
    const found = data.knowledge.find((item) => item.id === id);
    if (found) {
      const tech = found.indexing_technique ?? "high_quality";
      setTestRetrieval(normalizeRetrieval(found.retrieval_config, tech));
      setPreviewConfig(normalizeChunking(found.chunking_config));
      setSettingsName(found.name);
      setSettingsDesc(found.description ?? "");
      setSettingsEnabled(found.enabled);
      setSettingsChunking(normalizeChunking(found.chunking_config));
      setSettingsTechnique(tech);
      setSettingsKeywordNum(found.keyword_number ?? 10);
      setSettingsEmbedModelId(found.embedding_model_id ?? null);
      setSettingsRetrieval(normalizeRetrieval(found.retrieval_config, tech));
    }
  }
  async function loadDocuments() {
    if (!selected) return;
    await action("knowledge-documents", async () => {
      const rows = await adminApi<DocumentRow[]>(`${path}/documents`);
      if (selectedRef.current === selected) setDocuments(rows);
    });
  }
  useEffect(() => {
    if (!selected) return;
    // Synchronize this selected knowledge base after a navigation change.
    void loadDocuments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  useEffect(() => {
    if (
      !selected ||
      !documents.some(
        (doc) => doc.cleanup_pending || ["queued", "running"].includes(doc.index_status ?? ""),
      )
    )
      return;
    const timer = window.setInterval(() => {
      if (!busy) void loadDocuments();
    }, 2500);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, documents, busy]);
  async function perform(key: string, job: () => Promise<unknown>, success?: string) {
    setResult(null);
    const ok = await action(key, job, success);
    if (ok) await loadDocuments();
    return ok;
  }
  function openBase(value: KnowledgeBase | "new") {
    baseForm.resetFields();
    if (value === "new") {
      setFormChunking({ ...DEFAULT_CHUNKING_CONFIG });
      setFormRetrieval({ ...DEFAULT_RETRIEVAL_CONFIG });
    } else {
      setFormChunking(normalizeChunking(value.chunking_config));
      setFormRetrieval(normalizeRetrieval(value.retrieval_config));
    }
    setEditing(value);
  }
  async function saveBase(values: KnowledgeBase) {
    const id = editing && editing !== "new" ? editing.id : "";
    const payload = {
      ...values,
      chunking_config: normalizeChunking(formChunking),
      retrieval_config: normalizeRetrieval(formRetrieval),
    };
    const ok = await action(
      "knowledge-save",
      async () => {
        const saved = await adminApi<KnowledgeBase>(`/knowledge-bases${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify(payload),
        });
        selectedRef.current = saved.id;
        setSelected(saved.id);
        setNavTab("documents");
        setChunkDoc(null);
        setTestRetrieval(normalizeRetrieval(saved.retrieval_config));
        setPreviewConfig(normalizeChunking(saved.chunking_config));
      },
      "知识库已保存",
    );
    if (ok) setEditing(null);
  }
  async function runHitTest(query: string) {
    if (!base || !query.trim()) return;
    await action("knowledge-search", async () => {
      const cfg = normalizeRetrieval(testRetrieval, base.indexing_technique);
      const res = await adminApi<{
        sources: HitSource[];
        no_answer: boolean;
        message: string;
        diagnostics?: RetrievalDiagnostic[];
      }>(`${path}/search`, {
        method: "POST",
        body: JSON.stringify({
          query: query.trim(),
          search_method: cfg.search_method,
          top_k: cfg.top_k,
          score_threshold_enabled: cfg.score_threshold_enabled,
          min_score: cfg.score_threshold,
          reranking_mode: cfg.reranking_mode,
          reranking_enable: cfg.reranking_mode === "reranking_model",
          vector_weight: cfg.vector_weight,
          keyword_weight: cfg.keyword_weight,
        }),
      });
      setResult(res);
      const now = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
      setQueryHistory((prev) => [
        {
          query: query.trim(),
          method: SEARCH_METHOD_META[cfg.search_method].title,
          time: now,
        },
        ...prev.filter((item) => item.query !== query.trim()).slice(0, 7),
      ]);
    });
  }
  async function loadDocumentChunks(doc: DocumentRow, kw: string, nextOffset: number) {
    await action("knowledge-chunks", async () => {
      const params = new URLSearchParams({
        offset: String(nextOffset),
        limit: "50",
      });
      if (kw.trim()) params.set("keyword", kw.trim());
      const res = await adminApi<ChunkPageResponse>(
        `${path}/documents/${doc.id}/chunks?${params.toString()}`,
      );
      setChunkDoc(doc);
      setChunkPage(res);
      setChunkKeyword(kw);
      setChunkOffset(nextOffset);
    });
  }
  function openPreviewWorkbench(doc?: DocumentRow) {
    const readyList = documents.filter((d) => d.status === "ready");
    const cfg = normalizeChunking(base?.chunking_config);
    setPreviewConfig(cfg);
    setPreviewPage(null);
    if (doc && doc.status === "ready") {
      setPreviewMode("document");
      setPreviewDocId(doc.id);
    } else if (readyList[0]) {
      setPreviewMode("document");
      setPreviewDocId(readyList[0].id);
    } else {
      setPreviewMode("text");
      setPreviewDocId("");
    }
    setPreviewOpen(true);
  }
  async function runChunkPreview() {
    if (!base) return;
    await action("knowledge-chunk-preview", async () => {
      const body =
        previewMode === "document"
          ? {
              document_id: previewDocId,
              chunking_config: normalizeChunking(previewConfig),
              limit: 20,
            }
          : {
              text: previewText,
              chunking_config: normalizeChunking(previewConfig),
              limit: 20,
            };
      const res = await adminApi<ChunkPageResponse>(`${path}/chunk-preview`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setPreviewPage(res);
    });
  }
  async function showGrants(doc?: DocumentRow) {
    await action("knowledge-grants", async () => {
      const [roleRows, userRows] = await Promise.all([
        adminApi<Role[]>("/identity/roles"),
        adminApi<User[]>("/identity/users"),
      ]);
      setRoles(roleRows);
      setUsers(userRows);
      if (doc) {
        const grants = await adminApi<Grants>(`${path}/documents/${doc.id}/grants`);
        grantsForm.resetFields();
        setGrantState({ doc, grants });
      } else {
        setBaseGrants((await adminApi<{ role_ids: string[] }>(`${path}/roles`)).role_ids);
      }
    });
  }
  const filteredDocuments = documents.filter((doc) => {
    if (docStatusFilter !== "all") {
      if (docStatusFilter === "indexed" && doc.index_status !== "succeeded") return false;
      if (docStatusFilter === "failed" && doc.status !== "failed" && doc.index_status !== "failed")
        return false;
    }
    if (docSearch.trim()) {
      const q = docSearch.trim().toLowerCase();
      return doc.title.toLowerCase().includes(q) || doc.original_filename.toLowerCase().includes(q);
    }
    return true;
  });
  const boundAgentsCount = base
    ? data.agents.filter((a) => a.draft.knowledge_bases.includes(base.id)).length
    : 0;

  if (wizardMode) {
    return (
      <>
        <DifyKnowledgeWizard
          mode={wizardMode}
          targetBase={wizardMode === "add_doc" ? (base ?? null) : null}
          models={data.models}
          busy={busy}
          action={action}
          onCancel={() => setWizardMode(null)}
          onOpenEmptyBaseModal={() => {
            setWizardMode(null);
            openBase("new");
          }}
          onCompleteToDocuments={(kbId) => {
            setWizardMode(null);
            selectBase(kbId);
          }}
        />
      </>
    );
  }

  return (
    <Flex vertical gap={base ? 0 : "middle"}>
      {!base && (
        <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
          <Space wrap size={8}>
            <Select
              allowClear
              aria-label="选择知识库"
              placeholder="选择知识库"
              style={{ minWidth: 240 }}
              value={selected || undefined}
              options={data.knowledge.map((item) => ({
                value: item.id,
                label: `${item.name}${item.enabled ? "" : "（已停用）"}`,
              }))}
              onChange={(id) => selectBase(id ?? "")}
            />
            <Tooltip title="知识库角色授权与文档授权共同生效：企业内可访问的文档仍要求知识库权限；受限文档还需要指定用户或角色。上传后自动生成向量索引，成功后才可检索。">
              <span className="eap-help-icon">
                <HelpCircle size={14} />
              </span>
            </Tooltip>
          </Space>
          <Space size={8}>
            <Button icon={<Plus size={14} />} onClick={() => openBase("new")}>
              新建知识库
            </Button>
            <Button
              type="primary"
              icon={<FileUp size={14} />}
              onClick={() => setWizardMode("create_kb")}
            >
              创建知识库（向导）
            </Button>
          </Space>
        </Flex>
      )}
      {base ? (
        <div className="eap-dify-kb-shell">
          {/* Left Dify Dataset Sub-Sidebar */}
          <div className="eap-dify-kb-sider">
            <Flex vertical gap={16}>
              <Flex justify="space-between" align="center" gap={6}>
                <Space size={4} align="center">
                  <Button
                    type="text"
                    size="small"
                    icon={<ArrowLeft size={14} />}
                    title="返回知识库列表"
                    style={{ padding: "2px 4px", color: "#475467" }}
                    onClick={() => selectBase("")}
                  />
                  <Button
                    type="text"
                    size="small"
                    icon={<Home size={14} />}
                    title="返回工作台主页"
                    style={{ padding: "2px 4px", color: "#475467" }}
                    onClick={() => {
                      selectBase("");
                      onNavigateTab?.("home");
                    }}
                  />
                  <span style={{ color: "#d0d5dd", fontSize: 12 }}>/</span>
                  <Button
                    type="text"
                    size="small"
                    style={{ padding: "2px 6px", fontWeight: 600, color: "#101828" }}
                    onClick={() => selectBase("")}
                  >
                    知识库
                  </Button>
                </Space>
                <Space size={2}>
                  <Button
                    size="small"
                    type="text"
                    icon={<RefreshCw size={13} />}
                    disabled={!!busy}
                    onClick={() => {
                      onRefreshCatalog?.();
                      void loadDocuments();
                    }}
                  >
                    刷新
                  </Button>
                </Space>
              </Flex>

              <div
                style={{
                  padding: "10px 10px",
                  borderRadius: 10,
                  background: "#ffffff",
                  border: "1px solid #eaecf0",
                }}
              >
                <Space size={10} align="start" style={{ width: "100%" }}>
                  <span
                    className="eap-agent-avatar"
                    style={{
                      width: 34,
                      height: 34,
                      background: "#fff6ed",
                      color: "#c4320a",
                      flexShrink: 0,
                    }}
                  >
                    <BookOpen size={16} />
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <Select
                      aria-label="选择知识库"
                      variant="borderless"
                      size="small"
                      style={{ width: "100%", marginLeft: -7, fontWeight: 600 }}
                      value={selected}
                      options={data.knowledge.map((item) => ({
                        value: item.id,
                        label: item.name,
                      }))}
                      onChange={(id) => selectBase(id)}
                    />
                    <Space wrap size={[4, 4]} style={{ marginTop: 2 }}>
                      <span className="eap-meta-pill" style={{ fontSize: 10.5, padding: "0 5px" }}>
                        {normalizeChunking(base.chunking_config).mode === "parent_child"
                          ? "父子"
                          : "通用"}
                      </span>
                      <span className="eap-meta-pill" style={{ fontSize: 10.5, padding: "0 5px" }}>
                        {(base.indexing_technique ?? "high_quality") === "economical"
                          ? "经济 · 倒排索引"
                          : `高质量 · ${
                              (
                                SEARCH_METHOD_META[
                                  normalizeRetrieval(base.retrieval_config).search_method
                                ] ?? SEARCH_METHOD_META.hybrid
                              ).title
                            }`}
                      </span>
                    </Space>
                  </div>
                </Space>
              </div>

              <Flex vertical gap={4}>
                <button
                  type="button"
                  className={`eap-dify-kb-nav-btn ${navTab === "documents" ? "is-active" : ""}`}
                  onClick={() => {
                    setNavTab("documents");
                    setChunkDoc(null);
                  }}
                >
                  <FileText size={16} />
                  <span>文档</span>
                </button>
                <button
                  type="button"
                  className={`eap-dify-kb-nav-btn ${navTab === "hitTesting" ? "is-active" : ""}`}
                  onClick={() => {
                    setNavTab("hitTesting");
                    setChunkDoc(null);
                  }}
                >
                  <Target size={16} />
                  <span>召回测试</span>
                </button>
                <button
                  type="button"
                  className={`eap-dify-kb-nav-btn ${navTab === "settings" ? "is-active" : ""}`}
                  onClick={() => {
                    const tech = base.indexing_technique ?? "high_quality";
                    setSettingsName(base.name);
                    setSettingsDesc(base.description ?? "");
                    setSettingsEnabled(base.enabled);
                    setSettingsChunking(normalizeChunking(base.chunking_config));
                    setSettingsTechnique(tech);
                    setSettingsKeywordNum(base.keyword_number ?? 10);
                    setSettingsEmbedModelId(base.embedding_model_id ?? null);
                    setSettingsRetrieval(normalizeRetrieval(base.retrieval_config, tech));
                    setNavTab("settings");
                    setChunkDoc(null);
                  }}
                >
                  <Settings2 size={16} />
                  <span>设置</span>
                </button>
              </Flex>
            </Flex>

            <div style={{ paddingTop: 12, borderTop: "1px solid #eaecf0" }}>
              <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
                <div>
                  <Typography.Text strong style={{ fontSize: 15, display: "block" }}>
                    {documents.filter((d) => d.status !== "deleted").length}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                    文档
                  </Typography.Text>
                </div>
                <div>
                  <Typography.Text strong style={{ fontSize: 15, display: "block" }}>
                    {boundAgentsCount}
                  </Typography.Text>
                  <button
                    type="button"
                    role="tab"
                    aria-label="Agents"
                    style={{
                      border: "none",
                      background: "transparent",
                      padding: 0,
                      fontSize: 11.5,
                      color: "#667085",
                      cursor: "pointer",
                    }}
                    onClick={() => {
                      selectBase("");
                      onNavigateTab?.("agents");
                    }}
                  >
                    个关联应用
                  </button>
                </div>
              </Flex>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "6px 10px",
                  borderRadius: 8,
                  background: "#ffffff",
                  border: "1px solid #eaecf0",
                  fontSize: 12,
                }}
              >
                <span style={{ color: "#475467" }}>状态</span>
                <Space size={6}>
                  <span className={`eap-status-dot ${base.enabled ? "is-green" : "is-gray"}`} />
                  <span>{base.enabled ? "已启用" : "已停用"}</span>
                </Space>
              </div>
            </div>
          </div>

          {/* Right Dify Main Content Area */}
          <div className="eap-dify-kb-main">
            {navTab === "documents" && chunkDoc ? (
              /* Sub-View A2: Inline Dify Document Chunks Detail View (sale.txt style) */
              <Flex vertical gap={16}>
                <Flex
                  justify="space-between"
                  align="center"
                  wrap="wrap"
                  gap={10}
                  style={{ paddingBottom: 12, borderBottom: "1px solid #eaecf0" }}
                >
                  <Space size={10} wrap>
                    <Button
                      size="small"
                      icon={<ArrowLeft size={14} />}
                      onClick={() => {
                        setChunkDoc(null);
                        setChunkPage(null);
                      }}
                    >
                      返回文档列表
                    </Button>
                    <FileText size={16} color="#155eef" />
                    <Typography.Text strong style={{ fontSize: 15 }}>
                      {chunkDoc.title}
                    </Typography.Text>
                    <span className="eap-meta-pill">
                      {normalizeChunking(chunkPage?.chunking_config ?? base.chunking_config)
                        .mode === "parent_child"
                        ? "父子"
                        : "通用"}
                    </span>
                    <span
                      className={`eap-corner-badge ${chunkDoc.index_status === "succeeded" ? "is-published" : ""}`}
                    >
                      <span
                        className={`eap-status-dot ${chunkDoc.index_status === "succeeded" ? "is-green" : "is-gray"}`}
                      />
                      {statusLabels[chunkDoc.index_status ?? ""] ?? "未索引"}
                    </span>
                  </Space>
                  <Space wrap size={6}>
                    <Button
                      size="small"
                      disabled={!!busy}
                      onClick={() => void showGrants(chunkDoc)}
                    >
                      文档授权
                    </Button>
                    <Button
                      size="small"
                      disabled={!!busy}
                      onClick={() =>
                        void action("knowledge-history", async () => {
                          setHistory({
                            document: chunkDoc,
                            jobs: await adminApi<IndexJob[]>(
                              `${path}/documents/${chunkDoc.id}/index-jobs`,
                            ),
                          });
                        })
                      }
                    >
                      索引记录
                    </Button>
                    <Button
                      size="small"
                      disabled={
                        !!busy ||
                        chunkDoc.status !== "ready" ||
                        ["queued", "running"].includes(chunkDoc.index_status ?? "")
                      }
                      onClick={() =>
                        void perform(
                          "knowledge-index",
                          () =>
                            adminApi(`${path}/documents/${chunkDoc.id}/index-jobs`, {
                              method: "POST",
                            }),
                          "索引任务已排队",
                        )
                      }
                    >
                      重建索引
                    </Button>
                  </Space>
                </Flex>

                <DocumentChunkInspectorBody
                  page={chunkPage}
                  docMeta={{
                    title: chunkDoc.title,
                    original_filename: chunkDoc.original_filename,
                    current_version: chunkDoc.current_version,
                    status: chunkDoc.status,
                    access_level: chunkDoc.access_level,
                    chunking_config: base.chunking_config,
                    indexing_technique: base.indexing_technique ?? "high_quality",
                  }}
                  keyword={chunkKeyword}
                  offset={chunkOffset}
                  limit={50}
                  loading={busy === "knowledge-chunks"}
                  onKeywordChange={setChunkKeyword}
                  onSearch={(kw) => void loadDocumentChunks(chunkDoc, kw, 0)}
                  onPageChange={(nextOffset) =>
                    void loadDocumentChunks(chunkDoc, chunkKeyword, nextOffset)
                  }
                  onOpenPreviewRebuild={() => openPreviewWorkbench(chunkDoc)}
                />
              </Flex>
            ) : navTab === "documents" ? (
              /* Sub-View A1: Clean Dify Documents List + Compact Hit Testing Card */
              <Flex vertical gap={18}>
                <Flex justify="space-between" align="flex-start" wrap="wrap" gap={12}>
                  <div>
                    <Typography.Title level={5} style={{ margin: 0, fontSize: 16 }}>
                      文档
                    </Typography.Title>
                    <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                      知识库的所有文件都在这里展示，整个知识库可绑定到 Agent
                      或通过知识检索工具引用。
                    </Typography.Text>
                  </div>
                  <Space wrap size={8}>
                    <Button
                      size="small"
                      icon={<Eye size={13} />}
                      disabled={!!busy}
                      onClick={() => openPreviewWorkbench()}
                    >
                      分段预览与调优
                    </Button>
                    <Button
                      size="small"
                      icon={<KeyRound size={13} />}
                      disabled={!!busy}
                      onClick={() => void showGrants()}
                    >
                      知识库角色授权
                    </Button>
                    <Button
                      size="small"
                      icon={<RefreshCw size={13} />}
                      disabled={!!busy}
                      onClick={() => void loadDocuments()}
                    >
                      刷新文档
                    </Button>
                    <Button
                      size="small"
                      icon={<FileUp size={14} />}
                      disabled={!base.enabled || !!busy}
                      onClick={() => {
                        uploadForm.resetFields();
                        setReplacing(null);
                        setUploading(true);
                      }}
                    >
                      上传文档
                    </Button>
                    <Button
                      type="primary"
                      size="small"
                      icon={<Plus size={14} />}
                      disabled={!base.enabled || !!busy}
                      onClick={() => setWizardMode("add_doc")}
                    >
                      添加文件
                    </Button>
                  </Space>
                </Flex>

                <Flex justify="space-between" align="center" wrap="wrap" gap={10}>
                  <Space wrap size={8}>
                    <Select
                      size="small"
                      value={docStatusFilter}
                      style={{ width: 132 }}
                      options={[
                        { value: "all", label: "状态：全部" },
                        { value: "indexed", label: "状态：已索引" },
                        { value: "failed", label: "状态：异常" },
                      ]}
                      onChange={setDocStatusFilter}
                    />
                    <Input
                      allowClear
                      size="small"
                      prefix={<Search size={13} color="#98a2b3" />}
                      placeholder="搜索文档名称"
                      value={docSearch}
                      style={{ width: 220 }}
                      onChange={(e) => setDocSearch(e.target.value)}
                    />
                  </Space>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    共 {filteredDocuments.length} 篇文档 · 点击文档名称可进入分段详情与技术参数视图
                  </Typography.Text>
                </Flex>

                {documents.some(needsDocumentGrant) && (
                  <Alert
                    type="warning"
                    showIcon
                    title="有受限文档尚未授权，Chat 无法检索这些文档"
                    description="请点击对应文档的「文档授权」，指定可访问的用户或角色；如需所有具备知识库权限的用户访问，可将范围改为「知识库授权范围内」。授权保存后即时生效，无需重建索引。管理员召回测试不代表 Chat 用户已获授权。"
                  />
                )}

                <Table<DocumentRow>
                  rowKey="id"
                  size="small"
                  dataSource={filteredDocuments}
                  pagination={filteredDocuments.length > 10 ? { pageSize: 10 } : false}
                  scroll={{ x: 920 }}
                  columns={[
                    {
                      title: "#",
                      width: 40,
                      render: (_, __, index) => (
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          {index + 1}
                        </Typography.Text>
                      ),
                    },
                    {
                      title: "名称",
                      width: 240,
                      render: (_, doc) => (
                        <Space size={8}>
                          <FileText size={15} color="#155eef" style={{ flexShrink: 0 }} />
                          <Space orientation="vertical" size={0}>
                            <Typography.Link
                              strong
                              disabled={doc.status === "deleted"}
                              onClick={() => {
                                if (doc.status !== "deleted") void loadDocumentChunks(doc, "", 0);
                              }}
                            >
                              {doc.title}
                            </Typography.Link>
                            <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                              {doc.original_filename} · v{doc.current_version}
                            </Typography.Text>
                          </Space>
                        </Space>
                      ),
                    },
                    {
                      title: "分段模式",
                      width: 90,
                      render: () => (
                        <span className="eap-meta-pill">
                          {normalizeChunking(base.chunking_config).mode === "parent_child"
                            ? "父子"
                            : "通用"}
                        </span>
                      ),
                    },
                    {
                      title: "分段 / 权限",
                      width: 148,
                      render: (_, doc) => (
                        <Space size={6} wrap>
                          <span className="eap-meta-pill">
                            {doc.index_chunk_count !== null ? `${doc.index_chunk_count} 分段` : "—"}
                          </span>
                          {needsDocumentGrant(doc) ? (
                            <Tag color="warning">受限 · 未授权</Tag>
                          ) : (
                            <span className="eap-meta-pill">
                              {doc.access_level === "tenant" ? "库授权内" : "受限"}
                            </span>
                          )}
                        </Space>
                      ),
                    },
                    {
                      title: "状态",
                      width: 116,
                      render: (_, doc) => (
                        <Space orientation="vertical" size={2}>
                          <span
                            className={`eap-corner-badge ${doc.index_status === "succeeded" && doc.status !== "deleted" ? "is-published" : ""}`}
                          >
                            <span
                              className={`eap-status-dot ${
                                doc.status === "deleted"
                                  ? "is-gray"
                                  : doc.index_status === "succeeded"
                                    ? "is-green"
                                    : doc.index_status === "failed" || doc.status === "failed"
                                      ? "is-amber"
                                      : "is-gray"
                              }`}
                            />
                            {doc.status === "deleted"
                              ? "已删除"
                              : (statusLabels[doc.index_status ?? ""] ??
                                statusLabels[doc.status] ??
                                doc.status)}
                          </span>
                          {doc.index_status === "running" && (
                            <Progress
                              size="small"
                              percent={
                                doc.index_chunk_count
                                  ? Math.round(
                                      (100 * (doc.index_completed_chunks ?? 0)) /
                                        doc.index_chunk_count,
                                    )
                                  : 0
                              }
                            />
                          )}
                          {(doc.last_error || doc.index_error) && (
                            <Typography.Text type="danger" style={{ fontSize: 11.5 }}>
                              {doc.last_error || doc.index_error}
                            </Typography.Text>
                          )}
                        </Space>
                      ),
                    },
                    {
                      title: "操作",
                      render: (_, doc) => (
                        <Space wrap size={4}>
                          <Button
                            size="small"
                            type="text"
                            disabled={!!busy || doc.status === "deleted"}
                            onClick={() => void loadDocumentChunks(doc, "", 0)}
                          >
                            查看切片
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            disabled={
                              !!busy ||
                              !base.enabled ||
                              ["deleted", "processing"].includes(doc.status)
                            }
                            onClick={() => {
                              uploadForm.resetFields();
                              uploadForm.setFieldsValue({ title: doc.title });
                              setReplacing(doc);
                              setUploading(true);
                            }}
                          >
                            更新文档
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            disabled={!!busy || doc.status === "deleted"}
                            onClick={() => void showGrants(doc)}
                          >
                            文档授权
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            disabled={!!busy}
                            onClick={() =>
                              void action("knowledge-history", async () => {
                                setHistory({
                                  document: doc,
                                  jobs: await adminApi<IndexJob[]>(
                                    `${path}/documents/${doc.id}/index-jobs`,
                                  ),
                                });
                              })
                            }
                          >
                            索引记录
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            disabled={
                              !!busy ||
                              doc.status !== "ready" ||
                              ["queued", "running"].includes(doc.index_status ?? "")
                            }
                            onClick={() =>
                              void perform(
                                "knowledge-index",
                                () =>
                                  adminApi(
                                    `${path}/documents/${doc.id}/index-jobs${doc.index_status === "failed" && doc.index_job_id ? `/${doc.index_job_id}/retry` : ""}`,
                                    { method: "POST" },
                                  ),
                                "索引任务已排队",
                              )
                            }
                          >
                            {doc.index_status === "failed" ? "重试索引" : "重建索引"}
                          </Button>
                          <Popconfirm
                            title="删除此文档及所有版本文件？"
                            description="立即停止检索并取消索引任务；文件随后自动清理。"
                            onConfirm={() =>
                              perform(
                                "knowledge-delete",
                                () => adminApi(`${path}/documents/${doc.id}`, { method: "DELETE" }),
                                "文档已删除",
                              )
                            }
                          >
                            <Button
                              size="small"
                              type="text"
                              danger
                              disabled={!!busy || ["deleted", "processing"].includes(doc.status)}
                            >
                              删除文档
                            </Button>
                          </Popconfirm>
                        </Space>
                      ),
                    },
                  ]}
                />

                {/* Clean Dify-style quick Hit-Testing Card in Documents view */}
                <Card
                  size="small"
                  title="检索测试（管理员视角）"
                  extra={
                    <Button
                      size="small"
                      type="link"
                      onClick={() => setNavTab("hitTesting")}
                      style={{ padding: 0 }}
                    >
                      打开全屏召回测试视图 &rarr;
                    </Button>
                  }
                >
                  <Row gutter={[16, 16]} align="top">
                    <Col xs={24} lg={10}>
                      <DifyHitTestPromptBox
                        retrieval={testRetrieval}
                        busy={busy}
                        onOpenRetrievalModal={() => setRetrievalModalOpen(true)}
                        onSearch={(q) => void runHitTest(q)}
                      />
                    </Col>
                    <Col xs={24} lg={14}>
                      <div
                        className="eap-dify-hit-results-pane"
                        style={{ minHeight: 196, padding: "12px 14px" }}
                      >
                        <DifyHitTestResultsList result={result} />
                      </div>
                    </Col>
                  </Row>
                </Card>
              </Flex>
            ) : navTab === "hitTesting" ? (
              /* Sub-View B: Authentic Dify 2-Column Hit Testing Page */
              <div className="eap-dify-hit-split">
                <Flex vertical gap={16}>
                  <div>
                    <Typography.Title level={5} style={{ margin: 0, fontSize: 16 }}>
                      召回测试
                    </Typography.Title>
                    <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                      根据给定的查询文本测试知识的召回效果。点击右上角检索方式胶囊可调整混合检索权重或
                      Rerank。
                    </Typography.Text>
                  </div>

                  <DifyHitTestPromptBox
                    retrieval={testRetrieval}
                    busy={busy}
                    onOpenRetrievalModal={() => setRetrievalModalOpen(true)}
                    onSearch={(q) => void runHitTest(q)}
                  />

                  <div>
                    <Typography.Text
                      strong
                      style={{ fontSize: 13, display: "block", marginBottom: 8 }}
                    >
                      最近测试记录
                    </Typography.Text>
                    <Table
                      size="small"
                      rowKey={(r) => `${r.query}-${r.time}`}
                      pagination={false}
                      dataSource={queryHistory}
                      locale={{ emptyText: "暂无本次会话测试记录" }}
                      columns={[
                        {
                          title: "查询文本",
                          dataIndex: "query",
                          render: (q: string) => (
                            <Typography.Link onClick={() => void runHitTest(q)}>
                              {q}
                            </Typography.Link>
                          ),
                        },
                        { title: "检索模式", dataIndex: "method", width: 110 },
                        { title: "时间", dataIndex: "time", width: 80 },
                      ]}
                    />
                  </div>
                </Flex>

                <div className="eap-dify-hit-results-pane">
                  <DifyHitTestResultsList result={result} />
                </div>
              </div>
            ) : (
              /* Sub-View C: Authentic Dify Dataset Settings Page */
              <Flex vertical gap={4}>
                <div style={{ marginBottom: 12 }}>
                  <Typography.Title level={5} style={{ margin: 0, fontSize: 16 }}>
                    知识库设置
                  </Typography.Title>
                  <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                    在这里您可以修改知识库的属性、分段规则、索引模式和检索设置。
                  </Typography.Text>
                </div>

                <div className="eap-dify-setting-row">
                  <Typography.Text strong style={{ fontSize: 13, paddingTop: 4 }}>
                    知识库名称
                  </Typography.Text>
                  <Input
                    maxLength={100}
                    value={settingsName}
                    onChange={(e) => setSettingsName(e.target.value)}
                  />
                </div>

                <div className="eap-dify-setting-row">
                  <Typography.Text strong style={{ fontSize: 13, paddingTop: 4 }}>
                    知识库描述
                  </Typography.Text>
                  <Input.TextArea
                    rows={3}
                    maxLength={1000}
                    value={settingsDesc}
                    placeholder="描述该数据集的内容。详细描述可以让 AI 更快地访问数据集的内容。"
                    onChange={(e) => setSettingsDesc(e.target.value)}
                  />
                </div>

                <div className="eap-dify-setting-row">
                  <Typography.Text strong style={{ fontSize: 13 }}>
                    启用状态与可见权限
                  </Typography.Text>
                  <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
                    <Space size={8}>
                      <Switch checked={settingsEnabled} onChange={setSettingsEnabled} />
                      <Typography.Text style={{ fontSize: 13 }}>
                        {settingsEnabled ? "已启用（允许检索与上传）" : "已停用"}
                      </Typography.Text>
                    </Space>
                    <Button
                      size="small"
                      icon={<KeyRound size={13} />}
                      onClick={() => void showGrants()}
                    >
                      配置知识库角色授权
                    </Button>
                  </Flex>
                </div>

                <div className="eap-dify-setting-row">
                  <div>
                    <Typography.Text strong style={{ fontSize: 13, display: "block" }}>
                      分段模式
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                      配置通用或父子分段规则
                    </Typography.Text>
                  </div>
                  <div>
                    <ChunkingFieldsEditor
                      value={settingsChunking}
                      onChange={(next) => {
                        setSettingsChunking(next);
                        if (next.mode === "parent_child" && settingsTechnique === "economical") {
                          setSettingsTechnique("high_quality");
                          setSettingsRetrieval((r) => normalizeRetrieval(r, "high_quality"));
                        }
                      }}
                    />
                  </div>
                </div>

                <div className="eap-dify-setting-row">
                  <Typography.Text strong style={{ fontSize: 13, paddingTop: 4 }}>
                    索引模式
                  </Typography.Text>
                  <IndexingTechniqueEditor
                    indexingTechnique={settingsTechnique}
                    onChangeTechnique={(tech) => {
                      setSettingsTechnique(tech);
                      setSettingsRetrieval((r) => normalizeRetrieval(r, tech));
                    }}
                    chunkingMode={settingsChunking.mode}
                    keywordNumber={settingsKeywordNum}
                    onChangeKeywordNumber={setSettingsKeywordNum}
                    embeddingModelId={settingsEmbedModelId}
                    onChangeEmbeddingModelId={setSettingsEmbedModelId}
                    models={data.models}
                  />
                </div>

                <div className="eap-dify-setting-row" style={{ borderBottom: "none" }}>
                  <div>
                    <Typography.Text strong style={{ fontSize: 13, display: "block" }}>
                      检索设置
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                      选择最匹配的检索方法与重排策略
                    </Typography.Text>
                  </div>
                  <RetrievalStrategyEditor
                    value={settingsRetrieval}
                    onChange={setSettingsRetrieval}
                    indexingTechnique={settingsTechnique}
                    models={data.models}
                  />
                </div>

                <div style={{ paddingLeft: 184, paddingTop: 8 }}>
                  <Space wrap size={10}>
                    <Button
                      type="primary"
                      icon={<Save size={14} />}
                      loading={busy === "knowledge-save-settings"}
                      disabled={!settingsName.trim()}
                      onClick={() =>
                        void action(
                          "knowledge-save-settings",
                          async () => {
                            const normChunking = normalizeChunking(settingsChunking);
                            const normTech: KnowledgeIndexingTechnique =
                              normChunking.mode === "parent_child"
                                ? "high_quality"
                                : settingsTechnique;
                            const normRet = normalizeRetrieval(settingsRetrieval, normTech);
                            const saved = await adminApi<KnowledgeBase>(`${path}`, {
                              method: "PUT",
                              body: JSON.stringify({
                                name: settingsName.trim(),
                                description: settingsDesc,
                                enabled: settingsEnabled,
                                chunking_config: normChunking,
                                retrieval_config: normRet,
                                indexing_technique: normTech,
                                keyword_number: settingsKeywordNum,
                                embedding_model_id:
                                  normTech === "high_quality" ? settingsEmbedModelId : null,
                              }),
                            });
                            setTestRetrieval(
                              normalizeRetrieval(saved.retrieval_config, saved.indexing_technique),
                            );
                            setPreviewConfig(normalizeChunking(saved.chunking_config));
                          },
                          "知识库设置已保存",
                        )
                      }
                    >
                      保存
                    </Button>
                  </Space>
                </div>
              </Flex>
            )}
          </div>
        </div>
      ) : (
        <Row gutter={[14, 14]}>
          <Col xs={24} sm={12} lg={8}>
            <div className="eap-dify-create-card" onClick={() => setWizardMode("create_kb")}>
              <div>
                <Space size={10} align="start">
                  <span
                    className="eap-agent-avatar"
                    style={{
                      width: 34,
                      height: 34,
                      background: "#eff4ff",
                      color: "#155eef",
                    }}
                  >
                    <Plus size={17} />
                  </span>
                  <div>
                    <Typography.Text strong style={{ display: "block", fontSize: 14 }}>
                      创建知识库
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      从本地文件导入数据，构建通用或父子分段知识库
                    </Typography.Text>
                  </div>
                </Space>
              </div>
              <Flex
                justify="space-between"
                align="center"
                style={{ paddingTop: 10, borderTop: "1px dashed #e4e7ec" }}
              >
                <Space wrap size={[6, 6]}>
                  <span className="eap-meta-pill">通用 / 父子分段</span>
                  <span className="eap-meta-pill">高质量 / 经济</span>
                </Space>
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0, fontSize: 12 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    openBase("new");
                  }}
                >
                  创建一个空知识库
                </Button>
              </Flex>
            </div>
          </Col>
          {data.knowledge.map((item) => (
            <Col key={item.id} xs={24} sm={12} lg={8}>
              <div
                className="eap-dify-card"
                style={{ cursor: "pointer" }}
                onClick={() => selectBase(item.id)}
              >
                <Flex justify="space-between" align="flex-start" gap={8}>
                  <Space size={10} align="start">
                    <span
                      className="eap-agent-avatar"
                      style={{
                        width: 34,
                        height: 34,
                        background: "#fff6ed",
                        color: "#c4320a",
                      }}
                    >
                      <BookOpen size={17} />
                    </span>
                    <div>
                      <Typography.Text strong style={{ display: "block", fontSize: 14 }}>
                        {item.name}
                      </Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        点击进入管理文档与向量索引
                      </Typography.Text>
                    </div>
                  </Space>
                  <span className={`eap-corner-badge ${item.enabled ? "is-published" : ""}`}>
                    <span className={`eap-status-dot ${item.enabled ? "is-green" : "is-gray"}`} />
                    {item.enabled ? "已启用" : "已停用"}
                  </span>
                </Flex>
                {item.description && (
                  <Typography.Paragraph
                    type="secondary"
                    ellipsis={{ rows: 2 }}
                    style={{ fontSize: 12.5, marginTop: 10, marginBottom: 0 }}
                  >
                    {item.description}
                  </Typography.Paragraph>
                )}
                <Space
                  wrap
                  size={[6, 6]}
                  style={{ marginTop: 12, paddingTop: 10, borderTop: "1px dashed #eaecf0" }}
                >
                  <span className="eap-meta-pill">
                    {normalizeChunking(item.chunking_config).mode === "parent_child"
                      ? "父子分段"
                      : "通用"}
                  </span>
                  <span className="eap-meta-pill">
                    {(item.indexing_technique ?? "high_quality") === "economical"
                      ? "经济 · 倒排索引"
                      : `高质量 · ${
                          (
                            SEARCH_METHOD_META[
                              normalizeRetrieval(item.retrieval_config).search_method
                            ] ?? SEARCH_METHOD_META.hybrid
                          ).title
                        }`}
                  </span>
                </Space>
              </div>
            </Col>
          ))}
        </Row>
      )}
      {/* Dify ModifyRetrievalModal Drawer when clicking [混合检索 · Top K] pill */}
      <Drawer
        title="检索设置"
        open={retrievalModalOpen}
        onClose={() => setRetrievalModalOpen(false)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="space-between" align="center">
            <Button
              size="small"
              onClick={() => {
                if (base)
                  setTestRetrieval(
                    normalizeRetrieval(base.retrieval_config, base.indexing_technique),
                  );
              }}
            >
              重置为知识库默认
            </Button>
            <Space size={8}>
              {base && (
                <Button
                  loading={busy === "knowledge-save-retrieval"}
                  onClick={() =>
                    void action(
                      "knowledge-save-retrieval",
                      async () => {
                        await adminApi(`${path}`, {
                          method: "PUT",
                          body: JSON.stringify({
                            name: base.name,
                            description: base.description,
                            enabled: base.enabled,
                            retrieval_config: normalizeRetrieval(
                              testRetrieval,
                              base.indexing_technique,
                            ),
                          }),
                        });
                        setRetrievalModalOpen(false);
                      },
                      "已保存为知识库默认检索策略",
                    )
                  }
                >
                  保存为库默认策略
                </Button>
              )}
              <Button type="primary" onClick={() => setRetrievalModalOpen(false)}>
                应用到本次测试
              </Button>
            </Space>
          </Flex>
        }
      >
        <RetrievalStrategyEditor
          value={testRetrieval}
          onChange={setTestRetrieval}
          indexingTechnique={base?.indexing_technique ?? "high_quality"}
          models={data.models}
        />
      </Drawer>
      <Drawer
        title={
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{ width: 28, height: 28, background: "#fff6ed", color: "#c4320a" }}
            >
              <BookOpen size={15} />
            </span>
            <span>{editing === "new" ? "新建知识库" : "编辑知识库"}</span>
          </Space>
        }
        open={!!editing}
        onClose={() => setEditing(null)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setEditing(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy === "knowledge-save"}
              onClick={() => baseForm.submit()}
            >
              确定
            </Button>
          </Flex>
        }
      >
        <Form
          key={editing === "new" ? "new" : editing?.id}
          form={baseForm}
          layout="vertical"
          initialValues={
            editing && editing !== "new" ? editing : { enabled: true, description: "" }
          }
          onFinish={(values) => void saveBase(values)}
        >
          <div className="eap-config-section">
            <Form.Item
              name="name"
              label="知识库名称"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input maxLength={100} placeholder="例如：MES 生产作业规范库" />
            </Form.Item>
            <Form.Item name="description" label="知识库说明">
              <Input.TextArea
                rows={3}
                maxLength={1000}
                placeholder="说明该知识库收录的文档范围与适用检索场景"
              />
            </Form.Item>
            <Form.Item
              name="enabled"
              label="启用知识库"
              valuePropName="checked"
              style={{ marginBottom: 0 }}
            >
              <Switch />
            </Form.Item>
          </div>

          <div className="eap-config-section" style={{ marginTop: 14 }}>
            <Space size={6} style={{ marginBottom: 10 }}>
              <Layers size={15} color="#155eef" />
              <Typography.Text strong style={{ fontSize: 13.5 }}>
                默认分段与文本清洗规则
              </Typography.Text>
            </Space>
            <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
              新上传文档或触发重建索引时默认采用此分段规则；已运行的索引任务保持原配置快照不变。
            </Typography.Paragraph>
            <ChunkingFieldsEditor value={formChunking} onChange={setFormChunking} />
          </div>

          <div className="eap-config-section" style={{ marginTop: 14 }}>
            <Space size={6} style={{ marginBottom: 10 }}>
              <Sliders size={15} color="#155eef" />
              <Typography.Text strong style={{ fontSize: 13.5 }}>
                默认检索与重排策略（Agent 运行时同步生效）
              </Typography.Text>
            </Space>
            <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
              配置本知识库的检索模式、权重与阈值，管理端召回测试与聊天端 MCP{" "}
              <code>knowledge_search</code> 共用此策略。
            </Typography.Paragraph>
            <RetrievalStrategyEditor value={formRetrieval} onChange={setFormRetrieval} />
          </div>
        </Form>
      </Drawer>
      <Drawer
        title={
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{ width: 28, height: 28, background: "#eff4ff", color: "#155eef" }}
            >
              <FileUp size={15} />
            </span>
            <span>
              {replacing ? `更新文档 · v${replacing.current_version + 1}` : "上传知识文档"}
            </span>
          </Space>
        }
        open={uploading}
        onClose={() => setUploading(false)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setUploading(false)}>取消</Button>
            <Button
              type="primary"
              loading={busy === "knowledge-upload"}
              onClick={() => uploadForm.submit()}
            >
              确定
            </Button>
          </Flex>
        }
      >
        <div className="eap-dify-stepper">
          <span className="eap-dify-step-pill is-active">
            <span className="eap-dify-step-badge">STEP 1</span>
            选择数据源
          </span>
          <span style={{ color: "#d0d5dd" }}>—</span>
          <span className="eap-dify-step-pill">
            <span className="eap-dify-step-badge">2</span>
            文本分段与向量化
          </span>
          <span style={{ color: "#d0d5dd" }}>—</span>
          <span className="eap-dify-step-pill">
            <span className="eap-dify-step-badge">3</span>
            处理并完成
          </span>
        </div>

        <div style={{ marginBottom: 14 }}>
          <Typography.Text strong style={{ fontSize: 13, display: "block", marginBottom: 8 }}>
            选择数据源
          </Typography.Text>
          <div className="eap-source-card">
            <FileText size={16} color="#155eef" />
            <span>导入已有文本（PDF / DOCX / TXT / Markdown）</span>
          </div>
        </div>

        <Form
          key={replacing ? `replace-${replacing.id}` : "upload-new"}
          form={uploadForm}
          layout="vertical"
          initialValues={{
            title: replacing ? replacing.title : "",
            access_level: "restricted",
            files: [],
          }}
          onFinish={async (values) => {
            const file = values.files[0]?.originFileObj;
            if (!file) return;
            const body = new FormData();
            body.set("title", values.title);
            if (replacing) body.set("expected_version", String(replacing.current_version));
            else body.set("access_level", values.access_level);
            body.set("file", file);
            if (
              await perform(
                "knowledge-upload",
                () =>
                  adminApi(`${path}/documents${replacing ? `/${replacing.id}/versions` : ""}`, {
                    method: "POST",
                    body,
                  }),
                "文档已上传",
              )
            )
              setUploading(false);
          }}
        >
          <div className="eap-config-section">
            <Form.Item name="title" label="文档标题" rules={[{ required: true, whitespace: true }]}>
              <Input maxLength={100} placeholder="输入便于引用的规范或文档名称" />
            </Form.Item>
            {replacing && (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 12 }}
                title="保留文档授权，旧版本立即停止检索"
                description="新版本解析或索引失败时需重新上传或重试，不会自动使用旧内容回答。"
              />
            )}
            <Form.Item
              name="access_level"
              label="初始文档权限"
              hidden={!!replacing}
              extra="受限文档上传后还需指定用户或角色，否则 Chat 无法检索；已索引不等于已授权。"
            >
              <Select
                options={[
                  { value: "restricted", label: "受限（上传后指定用户或角色）" },
                  { value: "tenant", label: "知识库授权范围内可访问" },
                ]}
              />
            </Form.Item>
            <Form.Item
              name="files"
              label="上传文本文件"
              valuePropName="fileList"
              getValueFromEvent={(event: { fileList: UploadFile[] }) => event.fileList}
              rules={[{ type: "array", required: true, min: 1 }]}
              style={{ marginBottom: 0 }}
            >
              <Upload.Dragger
                accept=".pdf,.docx,.txt,.md,.markdown"
                beforeUpload={() => false}
                maxCount={1}
              >
                <p style={{ marginBottom: 6, color: "#155eef" }}>
                  <Inbox size={26} />
                </p>
                <Typography.Text strong style={{ display: "block", fontSize: 13 }}>
                  拖拽文件至此，或者点击选择文件
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  支持 PDF（含文本）、DOCX、TXT、Markdown，单文件上限 20 MiB
                </Typography.Text>
              </Upload.Dragger>
            </Form.Item>
          </div>
        </Form>
      </Drawer>
      <Drawer
        title={`文档授权 · ${grantState?.doc.title ?? ""}`}
        open={!!grantState}
        onClose={() => setGrantState(null)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setGrantState(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy === "knowledge-grant-save"}
              onClick={() => grantsForm.submit()}
            >
              确定
            </Button>
          </Flex>
        }
      >
        <Form
          key={grantState?.doc.id ?? "closed"}
          form={grantsForm}
          layout="vertical"
          initialValues={
            grantState?.grants ?? { access_level: "restricted", user_ids: [], role_ids: [] }
          }
          onFinish={async (values) => {
            if (
              grantState &&
              (await perform(
                "knowledge-grant-save",
                () =>
                  adminApi(`${path}/documents/${grantState.doc.id}/grants`, {
                    method: "PUT",
                    body: JSON.stringify(values),
                  }),
                "文档授权已保存",
              ))
            )
              setGrantState(null);
          }}
        >
          <div className="eap-config-section">
            <Form.Item noStyle shouldUpdate>
              {({ getFieldsValue }) => {
                const values: Partial<Grants> = getFieldsValue();
                return values.access_level === "restricted" &&
                  !values.user_ids?.length &&
                  !values.role_ids?.length ? (
                  <Alert
                    type="warning"
                    showIcon
                    title="尚未授权任何用户或角色"
                    description="保存后，普通 Chat 用户无法检索此文档。指定用户或角色后，还需具备知识库访问权限；权限变更即时生效，无需重建索引。"
                  />
                ) : null;
              }}
            </Form.Item>
            <Form.Item name="access_level" label="文档访问范围">
              <Select
                options={[
                  { value: "restricted", label: "受限（指定用户或角色）" },
                  { value: "tenant", label: "知识库授权范围内" },
                ]}
              />
            </Form.Item>
            <Form.Item name="user_ids" label="授权用户">
              <Select
                mode="multiple"
                options={users.map((user) => ({
                  value: user.id,
                  label: `${user.display_name} (${user.username})`,
                  disabled: !user.enabled,
                }))}
              />
            </Form.Item>
            <Form.Item name="role_ids" label="授权角色" style={{ marginBottom: 0 }}>
              <Select
                mode="multiple"
                options={roles.map((role) => ({
                  value: role.id,
                  label: role.name,
                  disabled: !role.enabled,
                }))}
              />
            </Form.Item>
          </div>
        </Form>
      </Drawer>
      <Drawer
        title="知识库角色授权"
        open={baseGrants !== null}
        onClose={() => setBaseGrants(null)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setBaseGrants(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy === "knowledge-base-grants"}
              onClick={async () => {
                if (
                  await action(
                    "knowledge-base-grants",
                    () =>
                      adminApi(`${path}/roles`, {
                        method: "PUT",
                        body: JSON.stringify({ role_ids: baseGrants }),
                      }),
                    "知识库授权已保存",
                  )
                )
                  setBaseGrants(null);
              }}
            >
              确定
            </Button>
          </Flex>
        }
      >
        <div className="eap-config-section">
          <Typography.Paragraph type="secondary" style={{ fontSize: 12.5, marginBottom: 12 }}>
            选择允许使用本知识库的角色。受限文档仍需文档授权；其他 Agent 和工具授权继续生效。
          </Typography.Paragraph>
          <Select
            aria-label="知识库授权角色"
            mode="multiple"
            style={{ width: "100%" }}
            value={baseGrants ?? []}
            onChange={setBaseGrants}
            options={roles.map((role) => ({
              value: role.id,
              label: role.name,
              disabled: !role.enabled,
            }))}
          />
        </div>
      </Drawer>
      <Drawer
        title={`索引记录 · ${history?.document.title ?? ""}`}
        open={!!history}
        onClose={() => setHistory(null)}
        size="large"
      >
        <Table<IndexJob>
          rowKey="id"
          dataSource={history?.jobs}
          columns={[
            { title: "文档版本", dataIndex: "document_version" },
            { title: "状态", render: (_, job) => statusLabels[job.status] ?? job.status },
            { title: "进度", render: (_, job) => `${job.completed_chunks}/${job.chunk_count}` },
            {
              title: "分段规格",
              render: (_, job) =>
                job.chunking_config
                  ? `${job.chunking_config.max_chunk_chars}字 / 重叠${job.chunking_config.chunk_overlap}`
                  : (job.chunker ?? "默认"),
            },
            { title: "模型", dataIndex: "model" },
            { title: "错误", dataIndex: "error_message" },
          ]}
        />
      </Drawer>
      {previewOpen && base && (
        <Drawer
          title={
            <Space size={8}>
              <span
                className="eap-agent-avatar"
                style={{ width: 28, height: 28, background: "#eff4ff", color: "#155eef" }}
              >
                <Eye size={15} />
              </span>
              <span>{`分段预览与调优 · ${base.name}`}</span>
            </Space>
          }
          open
          onClose={() => setPreviewOpen(false)}
          size="large"
          destroyOnHidden
        >
          <ChunkPreviewWorkbench
            readyDocs={documents.filter((d) => d.status === "ready")}
            sourceMode={previewMode}
            onSourceModeChange={(mode) => {
              setPreviewMode(mode);
              setPreviewPage(null);
            }}
            selectedDocId={previewDocId}
            onSelectDocId={(id) => {
              setPreviewDocId(id);
              setPreviewPage(null);
            }}
            sampleText={previewText}
            onSampleTextChange={setPreviewText}
            config={previewConfig}
            onConfigChange={setPreviewConfig}
            preview={previewPage}
            loadingPreview={busy === "knowledge-chunk-preview"}
            savingDefault={busy === "knowledge-save-chunking"}
            rebuildingDoc={busy === "knowledge-index-custom"}
            onRunPreview={() => void runChunkPreview()}
            onSaveAsBaseDefault={() =>
              void action(
                "knowledge-save-chunking",
                async () => {
                  await adminApi(`${path}`, {
                    method: "PUT",
                    body: JSON.stringify({
                      name: base.name,
                      description: base.description,
                      enabled: base.enabled,
                      chunking_config: normalizeChunking(previewConfig),
                    }),
                  });
                },
                "已保存为知识库默认分段规则",
              )
            }
            onRebuildSelectedDoc={() =>
              void perform(
                "knowledge-index-custom",
                async () => {
                  await adminApi(`${path}/documents/${previewDocId}/index-jobs`, {
                    method: "POST",
                    body: JSON.stringify({
                      chunking_config: normalizeChunking(previewConfig),
                    }),
                  });
                  setPreviewOpen(false);
                },
                "已按当前分段规则排队重建索引",
              )
            }
          />
        </Drawer>
      )}
    </Flex>
  );
}
