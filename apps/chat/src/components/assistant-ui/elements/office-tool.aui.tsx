"use client";

import { useEffect, useRef, useState } from "react";
import { makeAssistantToolUI, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  FolderDownIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
} from "lucide-react";
import { api, type ArtifactJob } from "../../../api";
import { getDesktopBridge } from "../../../lib/desktop-bridge";
import { OfficeJobsProvider } from "../../../OfficeJobsProvider";
import { terminalOfficeJobs, useOfficeJobs } from "../../../officeJobs";
import { formatElapsedZh, useTaskElapsed } from "../utils/task";
import { Button } from "../../ui/button";
import { ArtifactCard } from "./artifact-card";
import { useDesktopWorkspace } from "./desktop-workspace-controls";
import { File, formatFileSize } from "./file";
import { JobProgress } from "./job-progress";
import { useReferenceSidebar } from "./knowledge-sources";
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
const stages = [
  { name: "排队", weight: 1 },
  { name: "生成内容", weight: 1 },
  { name: "制作文件", weight: 1 },
  { name: "检查保存", weight: 1 },
];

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

  return (
    <div data-slot="office-artifact" data-job-id={jobId} className="my-3">
      <ArtifactCard
        title={artifact?.filename ?? job?.title ?? title}
        meta={meta}
        thumbnailUrl={artifact && !error ? artifact.thumbnail_url : undefined}
        onPreview={artifact && !error ? () => sidebar?.openArtifact(artifact) : undefined}
        icon={
          <File.Icon mimeType={artifact?.mime_type ?? officeMimeTypes[format]} label={extension} />
        }
        actions={
          busy ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={cancelling || job.status === "cancelling"}
              onClick={() => void cancel()}
            >
              {cancelling || job.status === "cancelling" ? "正在停止" : "取消生成"}
            </Button>
          ) : null
        }
      >
        {busy && !error && job.status !== "cancelling" && (
          <JobProgress
            className="max-w-none rounded-none border-0 bg-transparent p-0 dark:bg-transparent"
            title={
              job.status === "generating" && job.attempt > 1
                ? `正在修正内容 · 第 ${job.attempt} 次尝试`
                : phases[job.status]
            }
            stages={stages}
            stageIndex={Math.max(
              0,
              ["queued", "generating", "executing", "validating"].indexOf(job.status),
            )}
            stageProgress={0}
            eta={
              elapsed === undefined
                ? ""
                : `${job.status === "queued" ? "已等待" : "已用时"} ${formatElapsedZh(elapsed)}`
            }
          />
        )}
        {(error || job?.status === "cancelling") && (
          <p role="status" className="text-muted-foreground text-sm">
            {error || phases.cancelling}
          </p>
        )}
        {record?.error && (
          <Button variant="ghost" size="sm" onClick={state.retry}>
            重新获取状态
          </Button>
        )}
        {artifact && !error && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => sidebar?.openArtifact(artifact)}>
                <File.Icon mimeType="application/pdf" className="[&_svg]:size-4" />
                预览
              </Button>
              <Button variant="ghost" size="sm" asChild>
                <File.Download
                  data={new URL(artifact.download_url, window.location.origin).href}
                  mimeType={artifact.mime_type}
                  filename={artifact.filename}
                  sourceType="url"
                  aria-label={`下载 ${artifact.filename}`}
                >
                  下载文件
                </File.Download>
              </Button>
              <Button variant="ghost" size="sm" asChild>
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
                  下载 PDF
                </File.Download>
              </Button>
              {desktopLocalActive && syncState?.status !== "saved" && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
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
              )}
            </div>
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
      </ArtifactCard>
    </div>
  );
}

const officeMimeTypes = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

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
