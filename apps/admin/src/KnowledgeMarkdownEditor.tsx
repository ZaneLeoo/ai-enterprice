import { Alert, Button, Flex, Input, Space, Spin, Tabs, Tag, Tooltip, Typography } from "antd";
import { FileText, ImageIcon, Pencil, RefreshCw, Save } from "lucide-react";
import { useEffect, useState } from "react";
import type { components } from "@eap/contracts";
import { describeError } from "./api";
import { KnowledgeImage, KnowledgeMarkdown } from "./KnowledgeMarkdownView";
import { markdownImages, updateImageDescription } from "./knowledgeMarkdown";

type Draft = components["schemas"]["KnowledgeDraftView"];

export function DraftDocumentPane({
  draft,
  baseId,
  markdown,
  onMarkdownChange,
  onSave,
  saving,
  dirty,
  onRetryParse,
  retrying,
  onDescribeImage,
  describingAssetId = null,
  hasVisionModel = false,
}: {
  draft: Draft | null;
  baseId: string | null;
  markdown: string;
  onMarkdownChange: (markdown: string) => void;
  onSave: () => void;
  saving: boolean;
  dirty: boolean;
  onRetryParse: () => void;
  retrying: boolean;
  onDescribeImage?: (assetId: string) => void;
  describingAssetId?: string | null;
  hasVisionModel?: boolean;
}) {
  const [tab, setTab] = useState("chunks");
  const [pageUrl, setPageUrl] = useState("");
  const [pageError, setPageError] = useState("");
  const sourceUrl =
    draft && baseId
      ? `/api/v1/admin/knowledge-bases/${baseId}/documents/${draft.document_id}/versions/${draft.document_version}/original`
      : "";
  const processing = !draft || ["queued", "processing", "publishing"].includes(draft.status);
  const parseFailed = draft?.status === "failed" && draft.job?.kind !== "publish";
  const imagesProgress = draft?.job?.images;
  const assets = draft?.parsed.assets ?? [];
  const assetUrls = assets.map((asset) => sourceUrl.replace(/\/original$/, `/assets/${asset.id}`));
  const images = markdownImages(markdown);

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
        {!processing && !parseFailed && <Tag color="blue">{draft.chunks.length} 预估块</Tag>}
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
          ...(assets.length ? [{ key: "images", label: `图片 (${assets.length})` }] : []),
        ]}
      />
      {processing ? (
        <Flex
          vertical
          align="center"
          justify="center"
          gap={12}
          style={{ minHeight: 360 }}
          role="status"
        >
          <Spin />
          <Typography.Text type="secondary">
            {draft?.status === "publishing"
              ? draft.job?.status === "queued"
                ? "等待索引"
                : "正在索引"
              : imagesProgress
                ? `正在生成图片描述（已处理 ${imagesProgress.completed}/${imagesProgress.total} 张）`
                : !draft
                  ? "正在读取草稿"
                  : draft.job?.status === "queued"
                    ? "等待解析"
                    : "正在解析文档"}
          </Typography.Text>
        </Flex>
      ) : parseFailed && tab !== "source" ? (
        <Alert
          type="error"
          showIcon
          title="文档解析失败"
          description={draft.error_message}
          action={
            <Button size="small" loading={retrying} onClick={onRetryParse}>
              重试解析
            </Button>
          }
        />
      ) : tab === "chunks" ? (
        <Flex vertical gap={10}>
          {draft?.parsed.warnings?.map((warning) => (
            <Alert key={warning} type="warning" showIcon title={warning} />
          ))}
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
                  {!!chunk.asset_ids?.length && <Tag icon={<ImageIcon size={12} />}>含图片</Tag>}
                  {(chunk.pages?.length ?? 0) > 0 && (
                    <Typography.Text type="secondary">
                      第 {chunk.pages?.join("、")} 页
                    </Typography.Text>
                  )}
                </Flex>
                <KnowledgeMarkdown
                  content={chunk.content}
                  assetUrls={assetUrls.filter((url) =>
                    chunk.asset_ids?.includes(url.split("/").at(-1)!),
                  )}
                />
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
            <KnowledgeMarkdown
              content={markdown}
              assetUrls={assetUrls.filter((url) =>
                images.some((image) => image.url === url.split("/").at(-1)),
              )}
            />
          </div>
        </Flex>
      ) : tab === "images" ? (
        <Flex vertical gap={14}>
          <Typography.Text type="secondary">
            描述用于检索，可结合原图修订。修改后保存并重新分段，再发布入库。
          </Typography.Text>
          {draft?.parsed.warnings?.map((warning) => (
            <Alert key={warning} type="warning" showIcon title={warning} />
          ))}
          {assets.map((asset, index) => {
            const image = images.find((item) => item.url === asset.id);
            const retryDisabledReason = !hasVisionModel
              ? "请先在左侧配置图片描述模型"
              : !image
                ? "该图片已从 Markdown 移除"
                : dirty
                  ? "请先保存当前修改后再重新生成描述"
                  : undefined;
            return (
              <Flex vertical gap={8} key={asset.id} className="eap-knowledge-chunk-card">
                <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                  <Space>
                    <Typography.Text strong>图片 {index + 1}</Typography.Text>
                    {!!asset.pages?.length && (
                      <Typography.Text type="secondary">
                        第 {asset.pages.join("、")} 页
                      </Typography.Text>
                    )}
                    {!image && <Tag>已从 Markdown 移除</Tag>}
                  </Space>
                  {onDescribeImage && (
                    <Tooltip title={retryDisabledReason}>
                      <Button
                        size="small"
                        icon={<RefreshCw size={12} />}
                        loading={describingAssetId === asset.id}
                        disabled={
                          saving || Boolean(describingAssetId) || Boolean(retryDisabledReason)
                        }
                        onClick={() => onDescribeImage(asset.id)}
                      >
                        重新生成描述
                      </Button>
                    </Tooltip>
                  )}
                </Flex>
                <KnowledgeImage key={assetUrls[index]} src={assetUrls[index]!} description="" />
                {image && (
                  <Input.TextArea
                    aria-label={`图片 ${index + 1} 描述`}
                    value={image.alt ?? ""}
                    disabled={saving || describingAssetId === asset.id}
                    autoSize={{ minRows: 3, maxRows: 10 }}
                    onChange={(event) =>
                      onMarkdownChange(
                        updateImageDescription(markdown, asset.id, event.target.value),
                      )
                    }
                  />
                )}
              </Flex>
            );
          })}
          <Button type="primary" loading={saving} disabled={!dirty} onClick={onSave}>
            保存并重新分段
          </Button>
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
