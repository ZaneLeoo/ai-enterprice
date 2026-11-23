"use client";

import { useEffect, useMemo } from "react";
import { makeAssistantToolUI, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import {
  CheckCircle2Icon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  FolderDownIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
} from "lucide-react";
import type { GeneratedArtifact, SandboxExecutionReceipt, SandboxOutputFile } from "../../../api";
import { getDesktopBridge } from "../../../lib/desktop-bridge";
import { Button } from "../../ui/button";
import { ArtifactCard } from "./artifact-card";
import { useDesktopWorkspace } from "./desktop-workspace-controls";
import { File, formatFileSize } from "./file";
import { ImagePreview, ImageRoot, ImageZoom } from "./image";
import { useReferenceSidebar } from "./workspace-context";

const UUID_RE = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;

export function sandboxExecutionFromPart(part: {
  type: string;
  toolName?: string | undefined;
  artifact?: unknown;
  result?: unknown;
}): SandboxExecutionReceipt | null {
  if (part.type !== "tool-call" || part.toolName !== "run_python") return null;
  const artifact = part.artifact as { sandboxExecution?: SandboxExecutionReceipt } | undefined;
  if (artifact?.sandboxExecution && Array.isArray(artifact.sandboxExecution.files)) {
    return artifact.sandboxExecution;
  }
  if (part.result && typeof part.result === "object") {
    const candidate = part.result as Partial<SandboxExecutionReceipt>;
    if (typeof candidate.ok === "boolean" && Array.isArray(candidate.files)) {
      return candidate as SandboxExecutionReceipt;
    }
  }
  if (typeof part.result === "string") {
    try {
      const parsed = JSON.parse(part.result) as Partial<SandboxExecutionReceipt>;
      if (typeof parsed.ok === "boolean" && Array.isArray(parsed.files)) {
        return parsed as SandboxExecutionReceipt;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function isRenderableSandboxToolCall(part: {
  type: string;
  toolName?: string | undefined;
  isError?: boolean | undefined;
  artifact?: unknown;
  result?: unknown;
}): boolean {
  if (part.isError) return false;
  const execution = sandboxExecutionFromPart(part);
  return Boolean(execution && (execution.files?.length ?? 0) > 0);
}

function toGeneratedArtifact(file: SandboxOutputFile): GeneratedArtifact {
  const safeId = UUID_RE.test(file.id) ? file.id : encodeURIComponent(file.id);
  return {
    id: file.id,
    filename: file.filename,
    mime_type: file.mime_type,
    bytes: file.bytes,
    version: 1,
    download_url: `/api/v1/sandbox/files/${safeId}/download`,
    preview_url: `/api/v1/sandbox/files/${safeId}/content`,
    thumbnail_url: `/api/v1/sandbox/files/${safeId}/content`,
    source: "sandbox",
    content_url: file.content_url ?? null,
  };
}

function SandboxDesktopSaveRow({ artifact }: { artifact: GeneratedArtifact }) {
  const desktop = useDesktopWorkspace();
  const bridge = getDesktopBridge();
  const desktopLocalActive = Boolean(
    desktop?.isDesktop && desktop.mode === "local" && desktop.folder,
  );
  if (!desktopLocalActive || !desktop?.folder) return null;
  const syncState = desktop.getArtifactSyncState(artifact.id);
  if (syncState?.status === "saved") {
    return (
      <div
        data-slot="sandbox-local-saved"
        className="border-emerald-500/25 bg-emerald-500/8 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-xs"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-emerald-800 dark:text-emerald-300">
          <CheckCircle2Icon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate" title={syncState.relativePath}>
            已保存到工作区 · {syncState.relativePath}
          </span>
        </span>
        {bridge && syncState.relativePath && (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() =>
                void bridge.openPath(desktop.folder!.path, syncState.relativePath!).catch(() => {})
              }
            >
              <ExternalLinkIcon aria-hidden="true" className="size-3" />
              打开
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() =>
                void bridge
                  .revealInFolder(desktop.folder!.path, syncState.relativePath!)
                  .catch(() => {})
              }
            >
              <FolderOpenIcon aria-hidden="true" className="size-3" />
              定位
            </Button>
          </div>
        )}
      </div>
    );
  }
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      disabled={syncState?.status === "saving"}
      onClick={() => void desktop.saveArtifactToLocal(artifact, { auto: false })}
    >
      {syncState?.status === "saving" ? (
        <>
          <LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin" />
          正在保存…
        </>
      ) : (
        <>
          <FolderDownIcon aria-hidden="true" className="size-3.5" />
          保存到工作区
        </>
      )}
    </Button>
  );
}

function SandboxImageOutput({ file }: { file: SandboxOutputFile }) {
  const sidebar = useReferenceSidebar();
  const artifact = toGeneratedArtifact(file);
  const src = new URL(artifact.preview_url, window.location.origin).href;
  const downloadHref = new URL(artifact.download_url, window.location.origin).href;

  return (
    <div
      data-slot="sandbox-image-card"
      className="border-border/85 bg-card dark:bg-card/90 flex flex-col gap-2.5 overflow-hidden rounded-[16px] border p-3.5 shadow-[0_1px_4px_rgba(15,23,42,0.03)] dark:shadow-none"
    >
      <ImageRoot className="max-w-none">
        <ImageZoom src={src} alt={file.filename}>
          <ImagePreview
            src={src}
            alt={file.filename}
            className="bg-background max-h-[420px] w-full rounded-lg border object-contain"
          />
        </ImageZoom>
      </ImageRoot>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium" title={file.filename}>
            {file.filename}
          </p>
          <p className="text-muted-foreground text-[11px]">
            {file.extension.toUpperCase()} · {formatFileSize(file.bytes)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2.5 text-xs"
            onClick={() => sidebar?.openArtifact(artifact)}
          >
            <EyeIcon aria-hidden="true" className="size-3.5" />
            侧栏查看
          </Button>
          <Button variant="ghost" size="sm" className="h-7 px-2.5 text-xs" asChild>
            <a href={downloadHref} download={file.filename} rel="noopener">
              <DownloadIcon aria-hidden="true" className="size-3.5" />
              下载图片
            </a>
          </Button>
          <SandboxDesktopSaveRow artifact={artifact} />
        </div>
      </div>
    </div>
  );
}

function SandboxFileOutput({ file }: { file: SandboxOutputFile }) {
  const sidebar = useReferenceSidebar();
  const artifact = toGeneratedArtifact(file);
  const downloadHref = new URL(artifact.download_url, window.location.origin).href;
  const canPreview = Boolean(file.content_url);

  return (
    <div data-slot="sandbox-file-card">
      <ArtifactCard
        title={file.filename}
        meta={`沙箱产出 · ${file.extension.toUpperCase()} · ${formatFileSize(file.bytes)}`}
        icon={<File.Icon mimeType={file.mime_type} label={file.extension.toUpperCase()} />}
      >
        <div className="flex flex-wrap items-center gap-2">
          {canPreview && (
            <Button variant="outline" size="sm" onClick={() => sidebar?.openArtifact(artifact)}>
              <EyeIcon aria-hidden="true" className="size-3.5" />
              预览
            </Button>
          )}
          <Button variant="ghost" size="sm" asChild>
            <File.Download
              data={downloadHref}
              mimeType={file.mime_type}
              filename={file.filename}
              sourceType="url"
              aria-label={`下载 ${file.filename}`}
            >
              下载文件
            </File.Download>
          </Button>
          <SandboxDesktopSaveRow artifact={artifact} />
        </div>
      </ArtifactCard>
    </div>
  );
}

const SandboxToolView: ToolCallMessagePartComponent = (props) => {
  const sidebar = useReferenceSidebar();
  const execution = sandboxExecutionFromPart({
    type: "tool-call",
    toolName: props.toolName,
    artifact: props.artifact,
    result: props.result,
  });
  const registerArtifact = sidebar?.registerArtifact;

  const files = useMemo(() => execution?.files ?? [], [execution]);

  useEffect(() => {
    if (!registerArtifact || files.length === 0) return;
    const keys: string[] = [];
    for (const file of files) {
      const key = `sandbox:${props.toolCallId}:${file.id}`;
      keys.push(key);
      registerArtifact(key, toGeneratedArtifact(file));
    }
    return () => {
      for (const key of keys) registerArtifact(key, null);
    };
  }, [files, props.toolCallId, registerArtifact]);

  if (!execution || files.length === 0) return null;

  const images = files.filter((item) => item.kind === "image");
  const otherFiles = files.filter((item) => item.kind !== "image");

  return (
    <div data-slot="sandbox-outputs" className="my-3 flex flex-col gap-3">
      {images.length > 0 && (
        <div
          className={
            images.length > 1 ? "grid grid-cols-1 gap-3 md:grid-cols-2" : "grid grid-cols-1 gap-3"
          }
        >
          {images.map((file) => (
            <SandboxImageOutput key={file.id} file={file} />
          ))}
        </div>
      )}
      {otherFiles.length > 0 && (
        <div className="flex flex-col gap-2">
          {otherFiles.map((file) => (
            <SandboxFileOutput key={file.id} file={file} />
          ))}
        </div>
      )}
    </div>
  );
};

export const SandboxToolUI = makeAssistantToolUI({
  toolName: "run_python",
  render: SandboxToolView,
});
