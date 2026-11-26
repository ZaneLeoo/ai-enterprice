"use client";

import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { ArrowLeftIcon, LoaderCircleIcon } from "lucide-react";
import type { GeneratedArtifact } from "../../../api";
import { Button } from "../../ui/button";
import { ErrorState } from "./error-state";
import { File, formatFileSize } from "./file";
import { ImagePreview, ImageZoom } from "./image";
import type { PdfReadingPosition } from "./pdf-reader";

const PdfReader = lazy(() => import("./pdf-reader"));

const MAX_PREVIEW_BYTES = 12 * 1024 * 1024;
const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;
const TEXT_MIMES = new Set([
  "text/plain",
  "text/csv",
  "text/tab-separated-values",
  "text/markdown",
  "text/yaml",
  "application/json",
  "application/xml",
]);
const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

class PreviewError extends Error {}

class ReaderBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="p-4">
        <ErrorState
          title="无法加载阅读器"
          detail="请刷新页面后重试，或下载原文件查看。"
          retryLabel="刷新页面"
          onRetry={() => window.location.reload()}
        />
      </div>
    ) : (
      this.props.children
    );
  }
}

type LoadedPreview = {
  attempt: number;
  kind?: "pdf" | "image" | "text" | "binary";
  url?: string;
  text?: string;
  truncated?: boolean;
  error?: string;
};

function pdfFilename(filename: string): string {
  const dot = filename.lastIndexOf(".");
  const stem = (dot > 0 ? filename.slice(0, dot) : filename).trim() || "文档";
  return `${stem}.pdf`;
}

export function ArtifactPreview({
  artifact,
  onClose,
  position,
  onPosition,
}: {
  artifact: GeneratedArtifact;
  onClose: () => void;
  position?: PdfReadingPosition | undefined;
  onPosition: (value: PdfReadingPosition) => void;
}) {
  const isSandbox = artifact.source === "sandbox";
  const isAttachment = artifact.source === "attachment";
  const isDirectContent = isSandbox || isAttachment;
  const downloadPath = isAttachment
    ? `/api/v1/attachments/${encodeURIComponent(artifact.id)}/download`
    : isSandbox
      ? `/api/v1/sandbox/files/${encodeURIComponent(artifact.id)}/download`
      : `/api/v1/artifacts/${encodeURIComponent(artifact.id)}/download`;
  const pdfDownloadPath = !isDirectContent
    ? (artifact.pdf_download_url ??
      `/api/v1/artifacts/${encodeURIComponent(artifact.id)}/download-pdf`)
    : null;
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<LoadedPreview | null>(null);
  const current = loaded?.attempt === attempt ? loaded : null;

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      if (
        isDirectContent &&
        !IMAGE_MIMES.has(artifact.mime_type) &&
        !TEXT_MIMES.has(artifact.mime_type) &&
        artifact.mime_type !== "application/pdf"
      ) {
        setLoaded({ attempt, kind: "binary" });
        return;
      }
      void (async () => {
        try {
          // Derive same-origin preview endpoint from server ID; never trust model URLs.
          const previewPath = isAttachment
            ? `/api/v1/attachments/${encodeURIComponent(artifact.id)}/content`
            : isSandbox
              ? `/api/v1/sandbox/files/${encodeURIComponent(artifact.id)}/content`
              : `/api/v1/artifacts/${encodeURIComponent(artifact.id)}/preview`;
          const response = await fetch(previewPath, {
            signal: controller.signal,
            credentials: "same-origin",
            cache: "no-store",
          });
          if (!response.ok) {
            const message =
              response.status === 401
                ? "登录已失效，请重新登录后查看文件。"
                : [403, 404, 410].includes(response.status)
                  ? "文件已过期、已删除或当前账号无权查看。"
                  : "暂时无法加载预览，请稍后重试。";
            throw new PreviewError(message);
          }
          const contentType = response.headers.get("Content-Type")?.split(";")[0]?.trim() ?? "";
          if (!isDirectContent || contentType === "application/pdf") {
            if (contentType !== "application/pdf")
              throw new PreviewError("预览格式异常，请重试或下载原文件。");
            const blob = await response.blob();
            if (blob.size > MAX_PREVIEW_BYTES || (await blob.slice(0, 5).text()) !== "%PDF-")
              throw new PreviewError("预览文件异常，请重试或下载原文件。");
            if (controller.signal.aborted) return;
            objectUrl = URL.createObjectURL(blob);
            setLoaded({ attempt, kind: "pdf", url: objectUrl });
            return;
          }
          if (IMAGE_MIMES.has(contentType)) {
            const blob = await response.blob();
            if (blob.size > MAX_PREVIEW_BYTES) throw new PreviewError("图片过大，请直接下载查看。");
            if (controller.signal.aborted) return;
            objectUrl = URL.createObjectURL(blob);
            setLoaded({ attempt, kind: "image", url: objectUrl });
            return;
          }
          if (TEXT_MIMES.has(contentType)) {
            const blob = await response.blob();
            const truncated = blob.size > MAX_TEXT_PREVIEW_BYTES;
            let text = await blob.slice(0, MAX_TEXT_PREVIEW_BYTES).text();
            if (contentType === "application/json" && !truncated) {
              try {
                text = JSON.stringify(JSON.parse(text), null, 2);
              } catch {
                // keep original text
              }
            }
            if (controller.signal.aborted) return;
            setLoaded({ attempt, kind: "text", text, truncated });
            return;
          }
          setLoaded({ attempt, kind: "binary" });
        } catch (cause: unknown) {
          if (!controller.signal.aborted)
            setLoaded({
              attempt,
              error:
                cause instanceof PreviewError ? cause.message : "暂时无法加载预览，请稍后重试。",
            });
        }
      })();
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [artifact.id, artifact.mime_type, attempt, isAttachment, isDirectContent, isSandbox]);

  const subtitle = isAttachment
    ? `上传附件 · ${formatFileSize(artifact.bytes)}`
    : isSandbox
      ? `沙箱产出 · ${formatFileSize(artifact.bytes)}`
      : `文档预览 · v${artifact.version} · ${formatFileSize(artifact.bytes)}`;
  const barLabel = isAttachment
    ? current?.kind === "image"
      ? "上传图片预览 · 点击图片可放大"
      : current?.kind === "text"
        ? "上传数据/文本预览"
        : current?.kind === "pdf"
          ? "上传 PDF 预览"
          : "会话上传附件 · 支持下载原文件"
    : isSandbox
      ? current?.kind === "image"
        ? "沙箱图表预览 · 点击图片可放大"
        : current?.kind === "text"
          ? "沙箱数据/文本预览"
          : current?.kind === "pdf"
            ? "PDF 预览"
            : "沙箱产出文件 · 支持下载原文件"
      : "PDF 预览 · 下载保留原文件格式";

  return (
    <section data-slot="artifact-preview" className="flex min-h-0 flex-1 flex-col">
      <div className="border-border/70 flex min-h-11.5 shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 rounded-lg"
            aria-label="返回文件列表"
            onClick={onClose}
          >
            <ArrowLeftIcon className="size-4" />
          </Button>
          <File.Icon mimeType={artifact.mime_type} className="size-6 shrink-0 [&_svg]:size-3.5" />
          <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <h2 className="truncate text-[13px] font-medium" title={artifact.filename}>
              {artifact.filename}
            </h2>
            <span className="text-muted-foreground hidden shrink-0 text-[11.5px] sm:inline">
              · {subtitle}
            </span>
          </div>
        </div>
        <span className="sr-only">{barLabel}</span>
        <div className="flex shrink-0 items-center gap-1.5">
          {pdfDownloadPath && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 rounded-lg px-2.5 text-xs shadow-none"
              asChild
            >
              <File.Download
                data={new URL(pdfDownloadPath, window.location.origin).href}
                mimeType="application/pdf"
                filename={pdfFilename(artifact.filename)}
                sourceType="url"
                aria-label={`下载 PDF ${pdfFilename(artifact.filename)}`}
              >
                下载 PDF
              </File.Download>
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-7 shrink-0 rounded-lg px-2.5 text-xs shadow-none"
            asChild
          >
            <File.Download
              data={new URL(downloadPath, window.location.origin).href}
              mimeType={artifact.mime_type}
              filename={artifact.filename}
              sourceType="url"
              aria-label={`下载原文件 ${artifact.filename}`}
            >
              下载原文件
            </File.Download>
          </Button>
        </div>
      </div>
      {current?.error ? (
        <div className="p-4">
          <ErrorState
            title="无法预览文件"
            detail={current.error}
            retryLabel="重新加载"
            onRetry={() => setAttempt((value) => value + 1)}
          />
        </div>
      ) : !current ? (
        <p role="status" className="text-muted-foreground flex items-center gap-2 p-4 text-sm">
          <LoaderCircleIcon
            className="size-4 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          正在加载文档预览…
        </p>
      ) : current.kind === "pdf" && current.url ? (
        <div aria-label={`文档预览：${artifact.filename}`} className="min-h-0 flex-1">
          <ReaderBoundary>
            <Suspense
              fallback={
                <p role="status" className="text-muted-foreground p-4 text-sm">
                  正在加载阅读器…
                </p>
              }
            >
              <PdfReader url={current.url} position={position} onPosition={onPosition} />
            </Suspense>
          </ReaderBoundary>
        </div>
      ) : current.kind === "image" && current.url ? (
        <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto p-4">
          <ImageZoom src={current.url} alt={artifact.filename}>
            <ImagePreview
              src={current.url}
              alt={artifact.filename}
              className="max-h-[75vh] w-auto max-w-full rounded-lg border object-contain"
            />
          </ImageZoom>
        </div>
      ) : current.kind === "text" ? (
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {current.truncated && (
            <p className="text-muted-foreground mb-2 text-xs">
              文件较大，仅展示前 512 KB 预览，完整内容请下载查看。
            </p>
          )}
          <pre className="bg-muted/40 overflow-x-auto rounded-lg border p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-all">
            {current.text}
          </pre>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <File.Icon mimeType={artifact.mime_type} className="size-12 [&_svg]:size-6" />
          <p className="text-sm font-medium">{artifact.filename}</p>
          <p className="text-muted-foreground max-w-xs text-xs leading-5">
            该格式暂不支持侧栏直接渲染，请点击上方「下载原文件」在本地应用中打开。
          </p>
        </div>
      )}
    </section>
  );
}
