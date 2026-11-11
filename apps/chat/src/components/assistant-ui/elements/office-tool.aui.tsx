"use client";

import { useEffect, useState } from "react";
import { makeAssistantToolUI, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { api, ApiError, type ArtifactJob } from "../../../api";
import { Button } from "../../ui/button";
import { ArtifactCard } from "./artifact-card";
import { File } from "./file";
import { ToolFallback } from "./tool-fallback.aui";

const officeNames = new Set(["create_document", "create_spreadsheet", "create_presentation"]);
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;
const phases: Record<ArtifactJob["status"], string> = {
  queued: "等待生成",
  generating: "正在准备文件内容",
  executing: "正在生成文件与预览",
  validating: "正在校验文件",
  cancelling: "正在停止并清理任务",
  succeeded: "已生成",
  failed: "生成失败，请调整要求后重试",
  cancelled: "已取消",
  interrupted: "服务重启，任务已中断，请重新生成",
};
const terminal = new Set(["succeeded", "failed", "cancelled", "interrupted"]);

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

function OfficeJobCard({ jobId, title }: { jobId: string; title: string }) {
  const [job, setJob] = useState<ArtifactJob | null>(null);
  const [error, setError] = useState("");
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const update = async () => {
      try {
        const next = await api<ArtifactJob>(`/artifacts/jobs/${jobId}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (controller.signal.aborted) return;
        setJob(next);
        setError("");
        failures = 0;
        if (!terminal.has(next.status)) timer = setTimeout(() => void update(), 1500);
      } catch (caught) {
        if (controller.signal.aborted) return;
        if (
          caught instanceof ApiError &&
          ["user_auth_required", "artifact_not_found", "session_not_found"].includes(caught.code)
        ) {
          setJob(null);
          setError("文件已过期、已删除或当前账号无权访问");
          return;
        }
        failures += 1;
        setError("暂时无法获取文件状态，正在重连");
        if (failures < 5) timer = setTimeout(() => void update(), 3000);
        else setError("无法连接文件服务，请刷新会话重试");
      }
    };
    void update();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [jobId]);

  const busy = job != null && !terminal.has(job.status);
  const artifact = job?.artifact;
  const meta =
    error ||
    (artifact
      ? `${job.format.toUpperCase()} · v${artifact.version}`
      : job
        ? job.status === "succeeded"
          ? "文件已过期或已清理"
          : job.error_code === "artifact_code_output_limit"
            ? "生成超出输出预算，请缩短要求或更换模型"
            : phases[job.status]
        : "正在读取文件任务");
  async function cancel() {
    setCancelling(true);
    try {
      setJob(await api<ArtifactJob>(`/artifacts/jobs/${jobId}/cancel`, { method: "POST" }));
    } catch {
      setError("尚未确认任务停止，请稍后重试");
    } finally {
      setCancelling(false);
    }
  }

  return (
    <div data-slot="office-artifact" className="my-3 space-y-2" aria-live="polite">
      <ArtifactCard
        title={artifact?.filename ?? job?.title ?? title}
        meta={meta}
        generating={busy && !error}
      />
      {busy && (
        <Button size="sm" variant="ghost" disabled={cancelling} onClick={() => void cancel()}>
          {cancelling ? "正在停止" : "取消生成"}
        </Button>
      )}
      {artifact && !error && (
        <div className="flex flex-wrap items-center gap-2">
          <File.Root>
            <File.Icon mimeType={artifact.mime_type} />
            <File.Name>{artifact.filename}</File.Name>
            <File.Size bytes={artifact.bytes} />
            <File.Download
              data={new URL(artifact.download_url, window.location.origin).href}
              mimeType={artifact.mime_type}
              filename={artifact.filename}
              sourceType="url"
              aria-label={`下载 ${artifact.filename}`}
            />
          </File.Root>
          <Button variant="outline" size="sm" asChild>
            <a href={artifact.preview_url} target="_blank" rel="noopener noreferrer">
              预览 PDF
            </a>
          </Button>
        </div>
      )}
    </div>
  );
}

const OfficeToolRenderer: ToolCallMessagePartComponent<Record<string, unknown>, unknown> = (
  part,
) => {
  const id = officeJobId({ ...part, type: "tool-call" });
  if (!id || part.isError) return <ToolFallback {...part} />;
  return (
    <OfficeJobCard
      key={id}
      jobId={id}
      title={typeof part.args.title === "string" ? part.args.title : "生成文件"}
    />
  );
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
