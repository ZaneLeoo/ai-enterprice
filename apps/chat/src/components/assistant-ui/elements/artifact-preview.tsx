"use client";

import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { ArrowLeftIcon, LoaderCircleIcon } from "lucide-react";
import type { GeneratedArtifact } from "../../../api";
import { Button } from "../../ui/button";
import { ErrorState } from "./error-state";
import { File, formatFileSize } from "./file";
import type { PdfReadingPosition } from "./pdf-reader";

const PdfReader = lazy(() => import("./pdf-reader"));

const MAX_PREVIEW_BYTES = 12 * 1024 * 1024;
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
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    attempt: number;
    url?: string;
    error?: string;
  } | null>(null);
  const current = loaded?.attempt === attempt ? loaded : null;
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    // Delay the read until StrictMode's mount/cleanup probe has finished.
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void (async () => {
        try {
          // Derive the same-origin endpoint from the server's artifact ID;
          // a transcript or a model-supplied URL never grants preview access.
          const response = await fetch(
            `/api/v1/artifacts/${encodeURIComponent(artifact.id)}/preview`,
            { signal: controller.signal, credentials: "same-origin", cache: "no-store" },
          );
          if (!response.ok) {
            const message =
              response.status === 401
                ? "登录已失效，请重新登录后查看文件。"
                : [403, 404, 410].includes(response.status)
                  ? "文件已过期、已删除或当前账号无权查看。"
                  : "暂时无法加载预览，请稍后重试。";
            throw new PreviewError(message);
          }
          if (response.headers.get("Content-Type")?.split(";")[0]?.trim() !== "application/pdf")
            throw new PreviewError("预览格式异常，请重试或下载原文件。");
          const blob = await response.blob();
          if (blob.size > MAX_PREVIEW_BYTES || (await blob.slice(0, 5).text()) !== "%PDF-")
            throw new PreviewError("预览文件异常，请重试或下载原文件。");
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(blob);
          setLoaded({ attempt, url: objectUrl });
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
  }, [artifact.id, attempt]);

  return (
    <section data-slot="artifact-preview" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-14 shrink-0 items-center gap-3 border-b px-4 py-3">
        <Button variant="ghost" size="icon" aria-label="返回文件列表" onClick={onClose}>
          <ArrowLeftIcon />
        </Button>
        <File.Icon mimeType={artifact.mime_type} className="size-9 shrink-0 [&_svg]:size-5" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold" title={artifact.filename}>
            {artifact.filename}
          </h2>
          <p className="text-muted-foreground text-xs">
            文档预览 · v{artifact.version} · {formatFileSize(artifact.bytes)}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
        <p className="text-muted-foreground text-xs">PDF 预览 · 下载保留原文件格式</p>
        <Button variant="outline" size="sm" asChild>
          <File.Download
            data={
              new URL(
                `/api/v1/artifacts/${encodeURIComponent(artifact.id)}/download`,
                window.location.origin,
              ).href
            }
            mimeType={artifact.mime_type}
            filename={artifact.filename}
            sourceType="url"
            aria-label={`下载原文件 ${artifact.filename}`}
          >
            下载原文件
          </File.Download>
        </Button>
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
      ) : !current?.url ? (
        <p role="status" className="text-muted-foreground flex items-center gap-2 p-4 text-sm">
          <LoaderCircleIcon
            className="size-4 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          正在加载文档预览…
        </p>
      ) : (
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
      )}
    </section>
  );
}
