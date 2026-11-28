"use client";

import { useEffect, useRef, useState } from "react";
import {
  makeAssistantToolUI,
  useAui,
  type ToolCallMessagePartComponent,
} from "@assistant-ui/react";
import {
  CheckCircle2Icon,
  DownloadIcon,
  EyeIcon,
  ExternalLinkIcon,
  FileDownIcon,
  FolderDownIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
  PencilLineIcon,
} from "lucide-react";
import { prefillArtifactEditPrompt } from "./spreadsheet-preview";
import { api, type ArtifactJob } from "../../../api";
import { getDesktopBridge } from "../../../lib/desktop-bridge";
import { cn } from "../../../lib/utils";
import { OfficeJobsProvider } from "../../../OfficeJobsProvider";
import { terminalOfficeJobs, useOfficeJobs } from "../../../officeJobs";
import { formatElapsedZh, useTaskElapsed } from "../utils/task";
import { Button } from "../../ui/button";
import { useDesktopWorkspace } from "./desktop-workspace-controls";
import { File, formatFileSize } from "./file";
import { useReferenceSidebar } from "./knowledge-sources";
import {
  OFFICE_FORMAT_THEMES,
  OfficeDocumentBanner,
  computeOfficeProgress,
} from "./office-creating-visual";
import { ShimmerLabel } from "./surfaces";
import { ToolFallback } from "./tool-fallback.aui";

const officeNames = new Set(["create_document", "create_spreadsheet", "create_presentation"]);
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;
const phases: Record<ArtifactJob["status"], string> = {
  queued: "等待生成",
  generating: "正在生成内容",
  executing: "正在制作文件与预览",
  validating: "正在检查并保存文件",
  cancelling: "正在停止并清理任务",
  succeeded: "已生成",
  failed: "生成失败，请调整要求后重试",
  cancelled: "已取消",
  interrupted: "服务重启，任务已中断，请重新生成",
};
const stageShortLabel: Partial<Record<ArtifactJob["status"], string>> = {
  queued: "排队中",
  generating: "正在生成内容",
  executing: "正在制作文件",
  validating: "正在检查保存",
};

export function officeJobId(part: {
  type: string;
  toolName?: string;
  artifact?: unknown;
}): string | null {
  if (part.type !== "tool-call" || !officeNames.has(part.toolName ?? "")) return null;
  const metadata = part.artifact as { artifactJob?: { job_id?: unknown } } | undefined;
  const id = metadata?.artifactJob?.job_id;
  return typeof id === "string" && uuid.test(id) ? id : null;
}

function pdfFilename(filename: string): string {
  const dot = filename.lastIndexOf(".");
  const stem = (dot > 0 ? filename.slice(0, dot) : filename).trim() || "文档";
  return `${stem}.pdf`;
}

function OfficeJobCard({
  jobId,
  title,
  format,
}: {
  jobId: string;
  title: string;
  format: ArtifactJob["format"];
}) {
  const aui = useAui();
  const hasComposer = aui.thread.source !== null || aui.composer.source !== null;
  const state = useOfficeJobs()!;
  const sidebar = useReferenceSidebar();
  const desktop = useDesktopWorkspace();
  const bridge = getDesktopBridge();
  const record = state.records[jobId];
  const job = record?.job;
  const [cancelError, setCancelError] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const error = record?.error || (job && terminalOfficeJobs.has(job.status) ? "" : cancelError);
  const busy = job != null && !terminalOfficeJobs.has(job.status);
  const artifact = job?.artifact;
  const sawBusyRef = useRef(false);
  const registerArtifact = sidebar?.registerArtifact;
  useEffect(() => {
    if (busy) sawBusyRef.current = true;
  }, [busy]);
  useEffect(() => {
    registerArtifact?.(jobId, record?.error ? null : (artifact ?? null));
    return () => registerArtifact?.(jobId, null);
  }, [registerArtifact, jobId, artifact, record?.error]);
  const extension = (job?.format ?? format).toUpperCase();
  const createdAt = job?.created_at ? Date.parse(job.created_at) : NaN;
  const finishedAt = job?.finished_at ? Date.parse(job.finished_at) : NaN;
  const desktopLocalActive = Boolean(
    desktop?.isDesktop && desktop.mode === "local" && desktop.folder,
  );
  const saveArtifactToLocal = desktop?.saveArtifactToLocal;
  const syncState =
    artifact && desktopLocalActive ? desktop?.getArtifactSyncState(artifact.id) : undefined;
  useEffect(() => {
    if (!desktopLocalActive || !saveArtifactToLocal || !artifact || error || busy) return;
    const recentlyFinished = Number.isFinite(finishedAt) && Date.now() - finishedAt < 120_000;
    if (!sawBusyRef.current && !recentlyFinished) return;
    void saveArtifactToLocal(artifact, { auto: true });
  }, [artifact, busy, desktopLocalActive, error, finishedAt, saveArtifactToLocal]);
  const elapsed = useTaskElapsed(
    Number.isFinite(createdAt)
      ? {
          startedAt: createdAt,
          ...(Number.isFinite(finishedAt) ? { completedAt: finishedAt } : {}),
        }
      : undefined,
    busy,
  );
  const meta =
    (error ? `${extension} · 状态待确认` : "") ||
    (artifact
      ? `${extension} · v${artifact.version} · ${formatFileSize(artifact.bytes)}`
      : job
        ? job.status === "succeeded"
          ? "文件已过期或已清理"
          : job.error_code === "artifact_code_output_limit"
            ? "生成超出输出预算，请缩短要求或更换模型"
            : `${extension} · ${busy ? "生成中" : phases[job.status]}`
        : "正在读取文件任务");
  async function cancel() {
    setCancelling(true);
    setCancelError("");
    try {
      state.update(await api<ArtifactJob>(`/artifacts/jobs/${jobId}/cancel`, { method: "POST" }));
    } catch {
      setCancelError("尚未确认任务停止，请稍后重试");
    } finally {
      setCancelling(false);
    }
  }

  const resolvedFormat = job?.format ?? format;
  const formatTheme = OFFICE_FORMAT_THEMES[resolvedFormat];
  const progressPercent = computeOfficeProgress(job?.status, elapsed ?? 0);
  const displayTitle = artifact?.filename ?? job?.title ?? title;
  const busySubtitle =
    job?.status === "generating" && job.attempt > 1
      ? `${extension} · 正在修正内容（第 ${job.attempt} 次尝试）`
      : `${extension} · ${stageShortLabel[job?.status ?? "queued"] ?? "正在生成"}`;

  return (
    <div data-slot="office-artifact" data-job-id={jobId} className="my-2.5 w-full">
      <div
        data-slot="artifact-card"
        className="border-border/85 bg-card hover:border-border dark:bg-card/90 flex w-full flex-col gap-2.5 rounded-2xl border p-3 shadow-[0_2px_10px_rgba(15,23,42,0.04)] transition-colors dark:shadow-none"
      >
        {busy && !error && job.status !== "cancelling" ? (
          <OfficeDocumentBanner
            format={resolvedFormat}
            state="creating"
            progress={progressPercent}
          />
        ) : artifact && !error ? (
          <button
            type="button"
            onClick={() => sidebar?.openArtifact(artifact)}
            aria-label={`预览 ${artifact.filename}`}
            className="block w-full cursor-pointer rounded-xl text-left transition-opacity hover:opacity-95 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
          >
            <OfficeDocumentBanner format={resolvedFormat} state="completed" />
          </button>
        ) : (
          <OfficeDocumentBanner format={resolvedFormat} state="failed" />
        )}

        <div className="flex min-w-0 items-center justify-between gap-3 px-0.5">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] leading-5 font-semibold" title={displayTitle}>
              {displayTitle}
            </p>
            {busy && !error ? (
              <p className="text-muted-foreground mt-0.5 text-xs leading-5">
                <ShimmerLabel className="relative inline-block leading-none">
                  {busySubtitle}
                </ShimmerLabel>
              </p>
            ) : (
              <p className="text-muted-foreground mt-0.5 text-xs leading-5">
                {artifact && !error ? `${extension} · v${artifact.version} · 已生成` : meta}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {busy && (
              <Button
                size="sm"
                variant="outline"
                className="h-8 rounded-full px-3.5 text-xs font-normal shadow-none"
                disabled={cancelling || job.status === "cancelling"}
                onClick={() => void cancel()}
              >
                {cancelling || job.status === "cancelling" ? "正在停止" : "取消生成"}
              </Button>
            )}
            {artifact && !error && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 rounded-full px-3 text-xs font-normal shadow-none"
                  onClick={() => sidebar?.openArtifact(artifact)}
                >
                  <EyeIcon className="size-3.5" aria-hidden="true" />
                  预览
                </Button>
                {hasComposer && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-slot="office-continue-edit"
                    className="h-8 gap-1 rounded-full px-2.5 text-xs font-normal"
                    onClick={() => prefillArtifactEditPrompt(aui, artifact)}
                  >
                    <PencilLineIcon className="size-3.5" aria-hidden="true" />
                    继续修改
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1 rounded-full px-2.5 text-xs font-normal"
                  asChild
                >
                  <File.Download
                    data={new URL(artifact.download_url, window.location.origin).href}
                    mimeType={artifact.mime_type}
                    filename={artifact.filename}
                    sourceType="url"
                    aria-label={`下载 ${artifact.filename}`}
                  >
                    <DownloadIcon className="size-3.5" aria-hidden="true" />
                    下载
                  </File.Download>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1 rounded-full px-2.5 text-xs font-normal"
                  asChild
                >
                  <File.Download
                    data={
                      new URL(
                        artifact.pdf_download_url ??
                          `/api/v1/artifacts/${encodeURIComponent(artifact.id)}/download-pdf`,
                        window.location.origin,
                      ).href
                    }
                    mimeType="application/pdf"
                    filename={pdfFilename(artifact.filename)}
                    sourceType="url"
                    aria-label={`下载 PDF ${pdfFilename(artifact.filename)}`}
                  >
                    <FileDownIcon className="size-3.5" aria-hidden="true" />
                    PDF
                  </File.Download>
                </Button>
              </>
            )}
          </div>
        </div>

        {busy && !error && job.status !== "cancelling" && (
          <div className="flex flex-col gap-1.5 px-0.5" data-slot="job-progress">
            <div
              role="progressbar"
              aria-label="文件生成进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
              aria-valuetext={busySubtitle}
              className="bg-foreground/[0.08] h-1.5 w-full overflow-hidden rounded-full"
            >
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-1000 ease-linear motion-reduce:transition-none",
                  formatTheme.barClass,
                )}
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <div className="text-muted-foreground flex items-center justify-between text-xs tabular-nums">
              <span>{phases[job.status]}</span>
              <span>
                {elapsed === undefined
                  ? ""
                  : `${job.status === "queued" ? "已等待" : "已用时"} ${formatElapsedZh(elapsed)}`}
              </span>
            </div>
          </div>
        )}

        {(error || job?.status === "cancelling") && (
          <div className="flex items-center justify-between gap-2 px-0.5">
            <p role="status" className="text-muted-foreground text-xs">
              {error || phases.cancelling}
            </p>
            {record?.error && (
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={state.retry}>
                重新获取状态
              </Button>
            )}
          </div>
        )}

        {artifact && !error && (
          <div className="flex flex-col gap-2 px-0.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex min-w-0 items-center gap-1.5 text-foreground/85">
                <CheckCircle2Icon
                  aria-hidden="true"
                  className={cn(
                    "size-4 shrink-0",
                    resolvedFormat === "docx"
                      ? "text-[#185abd] dark:text-blue-400"
                      : "text-emerald-600 dark:text-emerald-400",
                  )}
                />
                <span className="truncate">文档已生成，可预览或下载</span>
              </span>
              <span className="text-muted-foreground shrink-0 tabular-nums">
                {formatFileSize(artifact.bytes)}
              </span>
            </div>

            {desktopLocalActive && syncState?.status !== "saved" && (
              <div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-7 rounded-lg text-xs"
                  disabled={syncState?.status === "saving"}
                  onClick={() => void desktop?.saveArtifactToLocal(artifact, { auto: false })}
                >
                  {syncState?.status === "saving" ? (
                    <>
                      <LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin" />
                      正在保存到工作区…
                    </>
                  ) : (
                    <>
                      <FolderDownIcon aria-hidden="true" className="size-3.5" />
                      保存到工作区
                    </>
                  )}
                </Button>
              </div>
            )}

            {desktopLocalActive && syncState?.status === "saved" && desktop?.folder && (
              <div
                data-slot="artifact-local-saved"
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
                        void bridge
                          .openPath(desktop.folder!.path, syncState.relativePath!)
                          .catch(() => {})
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
            )}
            {desktopLocalActive && syncState?.status === "error" && syncState.error && (
              <p role="status" className="text-destructive text-xs">
                {syncState.error}
              </p>
            )}
          </div>
        )}

        {!busy && !error && job && (
          <span role="status" className="sr-only">
            {phases[job.status]}
          </span>
        )}
      </div>
    </div>
  );
}

const OfficeToolRenderer: ToolCallMessagePartComponent<Record<string, unknown>, unknown> = (
  part,
) => {
  const state = useOfficeJobs();
  const id = officeJobId({ ...part, type: "tool-call" });
  if (!id || part.isError) return <ToolFallback {...part} />;
  const card = (
    <OfficeJobCard
      key={id}
      jobId={id}
      title={typeof part.args.title === "string" ? part.args.title : "生成文件"}
      format={
        part.toolName === "create_spreadsheet"
          ? "xlsx"
          : part.toolName === "create_presentation"
            ? "pptx"
            : "docx"
      }
    />
  );
  return state ? card : <OfficeJobsProvider jobIds={[id]}>{card}</OfficeJobsProvider>;
};

const DocumentToolUI = makeAssistantToolUI({
  toolName: "create_document",
  render: OfficeToolRenderer,
});
const SpreadsheetToolUI = makeAssistantToolUI({
  toolName: "create_spreadsheet",
  render: OfficeToolRenderer,
});
const PresentationToolUI = makeAssistantToolUI({
  toolName: "create_presentation",
  render: OfficeToolRenderer,
});

export function OfficeToolUIs() {
  return (
    <>
      <DocumentToolUI />
      <SpreadsheetToolUI />
      <PresentationToolUI />
    </>
  );
}
