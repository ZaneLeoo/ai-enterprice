import { Alert, Button, Flex, Input, Space, Spin, Tabs, Tag, Typography } from "antd";
import { FileText, Pencil, Save } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { components } from "@eap/contracts";
import { describeError } from "./api";

type Draft = components["schemas"]["KnowledgeDraftView"];

export function DraftDocumentPane({
  draft,
  baseId,
  markdown,
  onMarkdownChange,
  onSave,
  saving,
  dirty,
}: {
  draft: Draft | null;
  baseId: string | null;
  markdown: string;
  onMarkdownChange: (markdown: string) => void;
  onSave: () => void;
  saving: boolean;
  dirty: boolean;
}) {
  const [tab, setTab] = useState("chunks");
  const [pageUrl, setPageUrl] = useState("");
  const [pageError, setPageError] = useState("");
  const sourceUrl =
    draft && baseId
      ? `/api/v1/admin/knowledge-bases/${baseId}/documents/${draft.document_id}/versions/${draft.document_version}/original`
      : "";
  const processing = !draft || ["queued", "processing", "publishing"].includes(draft.status);
  const preview = useMemo(
    () => <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>,
    [markdown],
  );

  async function reloadPage() {
    if (!sourceUrl) return;
    setPageError("");
    try {
      const response = await fetch(sourceUrl, { credentials: "same-origin" });
      if (!response.ok) throw new Error("原文件暂时无法加载，请稍后重试。");
      const url = URL.createObjectURL(await response.blob());
      setPageUrl((previous) => {
        if (previous) URL.revokeObjectURL(previous);
        return url;
      });
    } catch (reason) {
      setPageError(describeError(reason));
    }
  }

  useEffect(() => {
    return () => {
      if (pageUrl) URL.revokeObjectURL(pageUrl);
    };
  }, [pageUrl]);

  return (
    <Flex vertical gap={12}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
        <Space size={6}>
          <Typography.Text strong style={{ color: "#155eef" }}>
            预览
          </Typography.Text>
          <FileText size={14} color="#155eef" />
          <Typography.Text strong>{draft?.original_filename ?? "等待上传"}</Typography.Text>
        </Space>
        <Tag color="blue">{draft ? `${draft.chunks.length} 预估块` : "自动解析中"}</Tag>
      </Flex>
      <Tabs
        activeKey={tab}
        onChange={(key) => {
          setTab(key);
          if (key === "source") void reloadPage();
        }}
        items={[
          { key: "chunks", label: "分段预览" },
          {
            key: "document",
            label: (
              <span>
                <Pencil size={13} /> 解析文档
              </span>
            ),
          },
          { key: "source", label: "原文件" },
        ]}
      />
      {processing ? (
        <Flex vertical align="center" justify="center" gap={12} style={{ minHeight: 360 }}>
          <Spin />
          <Typography.Text type="secondary">
            {draft?.status === "publishing"
              ? "正在发布知识库..."
              : "正在使用 Docling 自动解析文档..."}
          </Typography.Text>
          {draft?.error_message && <Alert type="error" showIcon title={draft.error_message} />}
        </Flex>
      ) : draft?.status === "failed" ? (
        <Alert type="error" showIcon title={draft.error_message ?? "文档解析失败，请重新上传。"} />
      ) : tab === "chunks" ? (
        <Flex vertical gap={10}>
          {draft?.chunks
            .filter((chunk) => chunk.enabled)
            .map((chunk, index) => (
              <div key={chunk.id} className="eap-knowledge-chunk-card">
                <Flex align="center" gap={8} wrap="wrap" style={{ marginBottom: 10 }}>
                  <span className="eap-kb-chunk-badge">
                    Chunk-{String(index + 1).padStart(2, "0")}
                  </span>
                  <Typography.Text type="secondary">· {chunk.content.length} 字符</Typography.Text>
                  {chunk.kind === "table" && <Tag icon={<FileText size={12} />}>表格</Tag>}
                  {(chunk.pages?.length ?? 0) > 0 && (
                    <Typography.Text type="secondary">
                      第 {chunk.pages?.join("、")} 页
                    </Typography.Text>
                  )}
                </Flex>
                <div className="eap-markdown-preview">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{chunk.content}</ReactMarkdown>
                </div>
              </div>
            ))}
        </Flex>
      ) : tab === "document" ? (
        <Flex vertical gap={10}>
          <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
            <Typography.Text type="secondary">
              修改后保存并重新生成分段，原始文件不会改变。
            </Typography.Text>
            <Button
              size="small"
              type="primary"
              ghost
              icon={<Save size={13} />}
              loading={saving}
              disabled={!dirty}
              onClick={onSave}
            >
              保存并重新分段
            </Button>
          </Flex>
          <div className="eap-markdown-editor-grid">
            <Input.TextArea
              aria-label="Markdown 文档"
              value={markdown}
              onChange={(event) => onMarkdownChange(event.target.value)}
              disabled={saving}
              className="eap-markdown-source"
              style={{
                minHeight: 560,
                height: "calc(100dvh - 315px)",
                maxHeight: "calc(100dvh - 315px)",
              }}
            />
            <div className="eap-markdown-preview">{preview}</div>
          </div>
        </Flex>
      ) : (
        <Flex vertical gap={10}>
          {pageError && <Alert type="error" showIcon title={pageError} />}
          {!pageUrl && <Spin />}
          {pageUrl &&
            (draft?.media_type === "application/pdf" ? (
              <iframe title="PDF 原文件" src={pageUrl} className="eap-document-original" />
            ) : (
              <iframe title="原文件" src={pageUrl} className="eap-document-original" />
            ))}
        </Flex>
      )}
    </Flex>
  );
}
