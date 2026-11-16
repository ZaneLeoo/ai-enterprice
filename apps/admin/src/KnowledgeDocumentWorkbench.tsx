import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { components } from "@eap/contracts";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Empty,
  Flex,
  Image,
  Input,
  InputNumber,
  Select,
  Space,
  Spin,
  Steps,
  Table,
  Tabs,
  Tag,
  Typography,
} from "antd";
import { ArrowLeft, Combine, ExternalLink, Save, Scissors, Upload } from "lucide-react";
import { adminApi, describeError } from "./api";
import type { KnowledgeBase, Model } from "./catalog";

type Draft = components["schemas"]["KnowledgeDraftView"];
type Chunk = components["schemas"]["DraftChunk"];
type Hit = {
  citation_id: string;
  content: string;
  document_title: string;
  pages?: number[];
};
const KnowledgePdfPreview = lazy(() => import("./KnowledgePdfPreview"));
const PHASES = new Set(["queued", "processing", "publishing"]);
const STATUS: Record<string, string> = {
  queued: "等待解析",
  processing: "解析与切片中",
  ready: "草稿待发布",
  publishing: "正在发布索引",
  published: "已发布",
  failed: "处理失败",
};

export function KnowledgeDocumentWorkbench({
  base,
  documentId,
  models,
  onBack,
  onPublished,
}: {
  base: KnowledgeBase;
  documentId: string;
  models: Model[];
  onBack: () => void;
  onPublished: () => void;
}) {
  const path = `/knowledge-bases/${base.id}/documents/${documentId}`;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [chunks, setChunks] = useState<Chunk[]>([]);
  const [selected, setSelected] = useState(0);
  const [splitAt, setSplitAt] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [analysis, setAnalysis] = useState(base.analysis_model_id ?? undefined);
  const [vision, setVision] = useState(base.vision_model_id ?? undefined);
  const [embedding, setEmbedding] = useState(base.embedding_model_id ?? undefined);
  const [maxChars, setMaxChars] = useState(1600);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const previousStatus = useRef("");
  const options = models
    .filter((model) => model.enabled)
    .map((model) => ({
      value: model.id,
      label: model.display_name,
    }));

  const load = useCallback(async () => {
    try {
      const response = await adminApi<Draft>(`${path}/draft`);
      if (dirtyRef.current) return;
      setDraft(response);
      setChunks(response.chunks);
      setSelected((index) => Math.min(index, Math.max(0, response.chunks.length - 1)));
      setMaxChars(response.max_chunk_chars);
      if (response.status === "published" && previousStatus.current === "publishing") onPublished();
      previousStatus.current = response.status;
    } catch (cause) {
      setError(describeError(cause));
    }
  }, [path, onPublished]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    if (!draft || !PHASES.has(draft.status)) return;
    const timer = window.setInterval(() => void load(), 2000);
    return () => window.clearInterval(timer);
  }, [draft, load]);

  function change(next: Chunk[]) {
    setChunks(next);
    dirtyRef.current = true;
    setDirty(true);
    setHits(null);
  }
  async function perform(key: string, operation: () => Promise<void>) {
    setBusy(key);
    setError("");
    try {
      await operation();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy("");
    }
  }
  async function save() {
    if (!draft) return;
    const response = await adminApi<Draft>(`${path}/draft`, {
      method: "PUT",
      body: JSON.stringify({ expected_revision: draft.revision, chunks }),
    });
    dirtyRef.current = false;
    setDirty(false);
    setDraft(response);
    setChunks(response.chunks);
  }
  async function saveModels() {
    await adminApi(`/knowledge-bases/${base.id}`, {
      method: "PUT",
      body: JSON.stringify({
        name: base.name,
        description: base.description,
        enabled: base.enabled,
        analysis_model_id: analysis ?? null,
        vision_model_id: vision ?? null,
        embedding_model_id: embedding ?? null,
        indexing_technique: "high_quality",
      }),
    });
  }
  const active = chunks[selected];
  const processing = Boolean(draft && PHASES.has(draft.status));
  const version = draft?.document_version ?? 1;
  const documentUrl = `/api/v1/admin${path}/versions/${version}`;
  const parsed = draft?.parsed.elements ?? [];
  const assetUrl = (id: string) => `${documentUrl}/assets/${encodeURIComponent(id)}`;

  return (
    <Flex vertical gap="middle">
      <Flex justify="space-between" align="center" wrap gap="small">
        <Space wrap>
          <Button icon={<ArrowLeft size={16} />} onClick={onBack} disabled={dirty}>
            返回文档
          </Button>
          <Typography.Title level={4} style={{ margin: 0 }}>
            文档处理工作台
          </Typography.Title>
          {draft && (
            <Tag color={draft.status === "published" ? "success" : "processing"}>
              {STATUS[draft.status] ?? draft.status}
            </Tag>
          )}
          {dirty && <Tag color="warning">有未保存的修改</Tag>}
        </Space>
        <Space wrap>
          <Button
            icon={<Save size={15} />}
            disabled={!dirty || processing || !!busy}
            onClick={() => void perform("save", save)}
            loading={busy === "save"}
          >
            保存草稿
          </Button>
          <Button
            type="primary"
            icon={<Upload size={15} />}
            disabled={!draft || dirty || processing || !!busy || chunks.length === 0 || !analysis}
            loading={busy === "publish" || draft?.status === "publishing"}
            onClick={() =>
              void perform("publish", async () => {
                await saveModels();
                await adminApi(`${path}/publish`, {
                  method: "POST",
                  body: JSON.stringify({ expected_revision: draft!.revision }),
                });
                await load();
              })
            }
          >
            发布入库
          </Button>
        </Space>
      </Flex>
      <Steps
        size="small"
        current={
          processing
            ? draft?.status === "publishing"
              ? 3
              : 1
            : draft?.status === "published"
              ? 4
              : 2
        }
        items={[
          { title: "上传文件" },
          { title: "自动解析与切片" },
          { title: "预览与调整" },
          { title: "发布入库" },
          { title: "访问测试" },
        ]}
      />
      {error && (
        <Alert
          type="error"
          showIcon
          title={error}
          action={
            <Button
              size="small"
              onClick={() => {
                dirtyRef.current = false;
                setDirty(false);
                void load();
              }}
            >
              重新加载草稿
            </Button>
          }
        />
      )}
      {draft?.error_message && <Alert type="error" showIcon title={draft.error_message} />}
      {(draft?.parsed.warnings ?? []).map((warning) => (
        <Alert key={warning} type="warning" showIcon title={warning} />
      ))}
      {draft?.published_version && draft.status !== "published" && (
        <Alert
          type="info"
          showIcon
          title={`当前成员访问的是已发布版本 v${draft.published_version}，草稿调整完成后可重新发布。`}
        />
      )}
      <Card size="small" title="处理设置">
        <Flex gap="middle" wrap align="end">
          <Flex vertical gap={4}>
            <Typography.Text>文字分析模型</Typography.Text>
            <Select
              aria-label="文字分析模型"
              placeholder="选择模型"
              style={{ width: 220 }}
              options={options}
              value={analysis}
              onChange={setAnalysis}
              disabled={processing || !!busy}
            />
          </Flex>
          <Flex vertical gap={4}>
            <Typography.Text>图片描述模型</Typography.Text>
            <Select
              aria-label="图片描述模型"
              placeholder="可选，需支持图片输入"
              style={{ width: 220 }}
              options={options}
              allowClear
              value={vision}
              onChange={setVision}
              disabled={processing || !!busy}
            />
          </Flex>
          <Flex vertical gap={4}>
            <Typography.Text>Embedding 模型</Typography.Text>
            <Select
              aria-label="Embedding 模型"
              placeholder="使用知识库默认配置"
              style={{ width: 220 }}
              options={options}
              allowClear
              value={embedding}
              onChange={setEmbedding}
              disabled={processing || !!busy}
            />
          </Flex>
          <Flex vertical gap={4}>
            <Typography.Text>切片目标字符数</Typography.Text>
            <InputNumber
              aria-label="切片目标字符数"
              min={200}
              max={4000}
              value={maxChars}
              onChange={(value) => setMaxChars(value ?? 1600)}
              disabled={processing || !!busy}
            />
          </Flex>
          <Button
            disabled={!draft || processing || dirty || !!busy}
            loading={busy === "prepare"}
            onClick={() =>
              void perform("prepare", async () => {
                await saveModels();
                await adminApi(`${path}/prepare`, {
                  method: "POST",
                  body: JSON.stringify({
                    expected_revision: draft!.revision,
                    max_chunk_chars: maxChars,
                  }),
                });
                await load();
              })
            }
          >
            重新解析与切片
          </Button>
        </Flex>
        <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
          按文档结构自动切片。大表按行组拆分并重复表头，图片描述与原图关联。修改后保存草稿，再发布入库。
        </Typography.Paragraph>
      </Card>
      {!draft ? (
        <Spin description="加载文档草稿中">
          <div style={{ minHeight: 160 }} />
        </Spin>
      ) : (
        <Tabs
          items={[
            {
              key: "review",
              label: "原文与解析预览",
              children: (
                <Flex gap="middle" wrap align="start">
                  <Card
                    size="small"
                    title="原文件"
                    style={{ flex: "1 1 420px", minWidth: 0 }}
                    extra={
                      <Button
                        type="link"
                        href={`${documentUrl}/original`}
                        target="_blank"
                        icon={<ExternalLink size={14} />}
                      >
                        打开原文
                      </Button>
                    }
                  >
                    {draft.media_type ===
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ? (
                      <Empty description="可打开 DOCX 原文件，并在右侧查看解析内容、表格和图片。" />
                    ) : draft.media_type === "application/pdf" ? (
                      <Suspense fallback={<Spin description="加载原文阅读器" />}>
                        <KnowledgePdfPreview url={`${documentUrl}/original`} />
                      </Suspense>
                    ) : (
                      <iframe
                        title="文档原文预览"
                        src={`${documentUrl}/original`}
                        style={{ width: "100%", height: 620, border: 0 }}
                      />
                    )}
                  </Card>
                  <Card
                    size="small"
                    title={`解析结果 · ${parsed.length} 个元素`}
                    style={{ flex: "1 1 420px", minWidth: 0 }}
                  >
                    <div style={{ maxHeight: 620, overflow: "auto" }}>
                      {processing && (
                        <Alert
                          type="info"
                          showIcon
                          title="处理正在后台执行，可以离开后返回查看。"
                        />
                      )}
                      {parsed.length === 0 && !processing && <Empty description="等待解析结果" />}
                      {parsed.map((element) => (
                        <section key={element.id} style={{ marginBottom: 16 }}>
                          <Space>
                            <Tag>
                              {element.kind === "table"
                                ? "表格"
                                : element.kind === "image"
                                  ? "图片"
                                  : "文本"}
                            </Tag>
                            {element.pages.length > 0 && (
                              <Typography.Text type="secondary">
                                第 {element.pages.join("、")} 页
                              </Typography.Text>
                            )}
                          </Space>
                          {element.kind === "image" && element.asset_id && (
                            <Image
                              src={assetUrl(element.asset_id)}
                              alt={element.heading || "文档图片"}
                            />
                          )}
                          {element.kind === "table" && element.rows?.length ? (
                            <Table
                              size="small"
                              pagination={false}
                              bordered
                              scroll={{ x: "max-content" }}
                              columns={element.rows[0]!.map((title, index) => ({
                                title,
                                dataIndex: String(index),
                                key: index,
                              }))}
                              dataSource={element.rows.slice(1).map((row, index) => ({
                                key: index,
                                ...Object.fromEntries(row.map((value, col) => [col, value])),
                              }))}
                            />
                          ) : (
                            <Typography.Paragraph style={{ whiteSpace: "pre-wrap" }}>
                              {element.content}
                            </Typography.Paragraph>
                          )}
                        </section>
                      ))}
                    </div>
                  </Card>
                </Flex>
              ),
            },
            {
              key: "chunks",
              label: `修改切片（${chunks.length}）`,
              children: (
                <Flex gap="middle" wrap align="start">
                  <Card
                    size="small"
                    style={{ flex: "0 1 280px", maxHeight: 680, overflow: "auto" }}
                  >
                    <Flex vertical gap="small">
                      {chunks.map((chunk, index) => (
                        <Button
                          key={chunk.id}
                          type={selected === index ? "primary" : "text"}
                          block
                          onClick={() => {
                            setSelected(index);
                            setSplitAt(0);
                          }}
                        >
                          #{index + 1} · {chunk.kind} · {chunk.content.length} 字
                          {chunk.enabled === false ? " · 已排除" : ""}
                        </Button>
                      ))}
                    </Flex>
                  </Card>
                  {active && (
                    <Card
                      size="small"
                      title={`切片 #${selected + 1}`}
                      style={{ flex: "1 1 440px", minWidth: 0 }}
                    >
                      <Flex vertical gap="middle">
                        <Space wrap>
                          <Checkbox
                            checked={active.enabled !== false}
                            disabled={processing || !!busy}
                            onChange={(event) =>
                              change(
                                chunks.map((chunk, index) =>
                                  index === selected
                                    ? { ...chunk, enabled: event.target.checked }
                                    : chunk,
                                ),
                              )
                            }
                          >
                            参与入库
                          </Checkbox>
                          {active.pages?.length ? <Tag>第 {active.pages.join("、")} 页</Tag> : null}
                        </Space>
                        <Input.TextArea
                          aria-label="切片内容"
                          value={active.content}
                          rows={18}
                          disabled={processing || !!busy}
                          maxLength={30000}
                          onSelect={(event) => setSplitAt(event.currentTarget.selectionStart)}
                          onChange={(event) =>
                            change(
                              chunks.map((chunk, index) =>
                                index === selected
                                  ? { ...chunk, content: event.target.value }
                                  : chunk,
                              ),
                            )
                          }
                        />
                        <Space wrap>
                          <Button
                            icon={<Scissors size={15} />}
                            disabled={
                              processing ||
                              !!busy ||
                              splitAt <= 0 ||
                              splitAt >= active.content.length
                            }
                            onClick={() => {
                              const left = active.content.slice(0, splitAt).trim();
                              const right = active.content.slice(splitAt).trim();
                              if (!left || !right) return;
                              change([
                                ...chunks.slice(0, selected),
                                { ...active, content: left },
                                { ...active, id: `c-${crypto.randomUUID()}`, content: right },
                                ...chunks.slice(selected + 1),
                              ]);
                              setSplitAt(0);
                            }}
                          >
                            在光标处拆分
                          </Button>
                          <Button
                            icon={<Combine size={15} />}
                            disabled={processing || !!busy || selected >= chunks.length - 1}
                            onClick={() => {
                              const next = chunks[selected + 1]!;
                              change([
                                ...chunks.slice(0, selected),
                                {
                                  ...active,
                                  content: `${active.content}\n\n${next.content}`,
                                  element_ids: [
                                    ...new Set([...active.element_ids!, ...next.element_ids!]),
                                  ],
                                  asset_ids: [
                                    ...new Set([...active.asset_ids!, ...next.asset_ids!]),
                                  ],
                                  pages: [...new Set([...active.pages!, ...next.pages!])].sort(
                                    (left, right) => left - right,
                                  ),
                                },
                                ...chunks.slice(selected + 2),
                              ]);
                            }}
                          >
                            与下一片合并
                          </Button>
                        </Space>
                        {active.asset_ids?.map((id) => (
                          <Image key={id} src={assetUrl(id)} alt="切片关联原图" />
                        ))}
                      </Flex>
                    </Card>
                  )}
                </Flex>
              ),
            },
            {
              key: "test",
              label: "访问测试",
              children: (
                <Flex vertical gap="middle">
                  <Alert
                    type="info"
                    showIcon
                    title="检索当前知识库已发布的内容。发布完成后，可由绑定该知识库的 Agent 在成员对话中访问。"
                  />
                  <Input.Search
                    aria-label="知识库测试问题"
                    placeholder="输入问题，测试已发布知识"
                    enterButton="检索测试"
                    loading={busy === "search"}
                    disabled={!draft.published_version || !!busy}
                    onSearch={(query) => {
                      if (!query.trim()) return;
                      void perform("search", async () => {
                        const response = await adminApi<{ sources: Hit[] }>(
                          `/knowledge-bases/${base.id}/search`,
                          {
                            method: "POST",
                            body: JSON.stringify({ query: query.trim() }),
                          },
                        );
                        setHits(response.sources);
                      });
                    }}
                  />
                  {hits && (
                    <Flex vertical gap="small">
                      {hits.length === 0 && <Empty description="未检索到相关内容" />}
                      {hits.map((hit) => (
                        <Card
                          key={hit.citation_id}
                          size="small"
                          title={hit.document_title}
                          style={{ width: "100%" }}
                        >
                          {hit.pages?.length ? <Tag>第 {hit.pages.join("、")} 页</Tag> : null}
                          <Typography.Paragraph style={{ whiteSpace: "pre-wrap" }}>
                            {hit.content}
                          </Typography.Paragraph>
                        </Card>
                      ))}
                    </Flex>
                  )}
                </Flex>
              ),
            },
          ]}
        />
      )}
    </Flex>
  );
}
