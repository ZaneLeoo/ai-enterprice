"use client";

import { useState, type KeyboardEvent } from "react";
import {
  CheckIcon,
  CornerDownLeftIcon,
  DownloadIcon,
  FilePenLineIcon,
  FilePlus2Icon,
  FolderSearchIcon,
  ShieldAlertIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { cn } from "@/lib/utils";
import type {
  DesktopApprovalOperation,
  DesktopApprovalRequest,
  DesktopPermissionMode,
} from "../../../lib/desktop-bridge";
import { formatFileSize } from "./file";
import {
  InteractionDock,
  InteractionDockBody,
  InteractionDockFooter,
  InteractionDockHeader,
} from "./interaction-dock";
import { TooltipIconButton } from "./tooltip-icon-button";

function operationMeta(op: DesktopApprovalOperation, exists?: boolean) {
  switch (op) {
    case "save_artifact":
      return {
        label: "保存文档到工作区",
        tone: "border-primary/25 bg-primary-soft/60 text-primary-soft-foreground",
        Icon: DownloadIcon,
      };
    case "edit":
      return {
        label: "编辑文件",
        tone: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
        Icon: FilePenLineIcon,
      };
    case "write":
      return {
        label: exists ? "覆写文件" : "新建文件",
        tone: exists
          ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
          : "border-primary/25 bg-primary-soft/60 text-primary-soft-foreground",
        Icon: FilePlus2Icon,
      };
    case "rename":
      return {
        label: "重命名文件",
        tone: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
        Icon: FilePenLineIcon,
      };
    case "delete":
      return {
        label: "删除文件",
        tone: "border-destructive/30 bg-destructive/10 text-destructive",
        Icon: Trash2Icon,
      };
    case "read":
      return {
        label: "读取文件",
        tone: "border-primary/20 bg-primary-soft/60 text-primary-soft-foreground",
        Icon: FolderSearchIcon,
      };
    case "search":
      return {
        label: "搜索文件",
        tone: "border-primary/20 bg-primary-soft/60 text-primary-soft-foreground",
        Icon: FolderSearchIcon,
      };
    case "list":
      return {
        label: "浏览目录",
        tone: "border-primary/20 bg-primary-soft/60 text-primary-soft-foreground",
        Icon: FolderSearchIcon,
      };
  }
}

export function DiffViewer({ diff, className }: { diff: string; className?: string | undefined }) {
  const lines = diff.split("\n");
  return (
    <pre
      data-slot="workspace-diff"
      className={cn(
        "aui-quiet-scroll bg-muted/40 border-border/70 max-h-60 overflow-auto rounded-xl border p-2.5 font-mono text-xs leading-5",
        className,
      )}
    >
      {lines.map((line, index) => {
        const isAdd = line.startsWith("+") && !line.startsWith("+++");
        const isDel = line.startsWith("-") && !line.startsWith("---");
        const isHunk = line.startsWith("@@") || line.startsWith("---") || line.startsWith("+++");
        return (
          <div
            key={index}
            className={cn(
              "px-1.5 whitespace-pre-wrap break-all",
              isAdd && "bg-emerald-500/12 text-emerald-800 dark:text-emerald-300",
              isDel && "bg-destructive/10 text-destructive",
              isHunk && "text-muted-foreground font-medium",
            )}
          >
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

export function WorkspaceApprovalCard({
  request,
  onRespond,
  onStop,
}: {
  request: DesktopApprovalRequest;
  onRespond: (
    approved: boolean,
    switchMode?: DesktopPermissionMode | undefined,
  ) => Promise<void> | void;
  onStop: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const meta = operationMeta(request.operation, request.exists);
  const Icon = meta.Icon;

  async function decide(approved: boolean, switchMode?: DesktopPermissionMode) {
    if (busy) return;
    setBusy(true);
    try {
      await onRespond(approved, switchMode);
    } finally {
      setBusy(false);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (busy || event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      void decide(false);
    } else if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void decide(true);
    }
  }

  return (
    <InteractionDock
      role="region"
      aria-label="本地文件操作确认"
      data-slot="workspace-approval-card"
      data-operation={request.operation}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <InteractionDockHeader>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Badge
            variant="outline"
            className={cn("shrink-0 gap-1 rounded-md px-2 py-0.5 text-xs font-medium", meta.tone)}
          >
            <Icon aria-hidden="true" className="size-3" />
            {meta.label}
          </Badge>
          <code className="bg-muted/70 text-foreground max-w-full truncate rounded-md px-2 py-0.5 font-mono text-xs">
            {request.newPath ? `${request.path} → ${request.newPath}` : request.path}
          </code>
        </div>
        {request.operation !== "save_artifact" && (
          <TooltipIconButton
            type="button"
            tooltip="停止整个运行"
            aria-label="停止生成"
            size="icon-sm"
            className="text-muted-foreground hover:text-destructive size-7 shrink-0 rounded-lg"
            disabled={busy}
            onClick={onStop}
          >
            <SquareIcon className="size-3.5" />
          </TooltipIconButton>
        )}
      </InteractionDockHeader>

      <InteractionDockBody className="px-4">
        {request.diff ? (
          <DiffViewer diff={request.diff} />
        ) : request.operation === "save_artifact" ? (
          <p className="text-muted-foreground text-xs leading-5">
            办公文档已生成
            {typeof request.artifactBytes === "number"
              ? `（${formatFileSize(request.artifactBytes)}）`
              : ""}
            ，确认后将保存到本地工作区 <strong className="text-foreground">{request.path}</strong>
            （若存在同名文件将自动编号，不会覆盖原文件）。
          </p>
        ) : request.operation === "delete" ? (
          <div className="border-destructive/25 bg-destructive/5 text-destructive flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs leading-5">
            <ShieldAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>
              确认后将从本机授权目录中删除文件 <strong>{request.path}</strong>
              ，请确认无需保留再允许。
            </span>
          </div>
        ) : request.operation === "rename" ? (
          <p className="text-muted-foreground text-xs leading-5">
            将工作区内的 <strong className="text-foreground">{request.path}</strong> 重命名为{" "}
            <strong className="text-foreground">{request.newPath}</strong>。
          </p>
        ) : (
          <p className="text-muted-foreground text-xs leading-5">
            {request.operation === "search" && request.query
              ? `将在目录 ${request.path} 中搜索「${request.query}」，命中的文本片段会发送给 EAP 和后台配置的模型。`
              : `将访问本机工作区路径 ${request.path}，所需内容片段会发送给 EAP 和后台配置的模型。`}
          </p>
        )}
      </InteractionDockBody>

      <InteractionDockFooter
        hint={
          <span className="hidden items-center gap-1 sm:inline-flex">
            <CornerDownLeftIcon aria-hidden="true" className="size-3" />
            <span>Esc 拒绝 · Ctrl+Enter 允许本次</span>
          </span>
        }
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-lg shadow-none"
              disabled={busy}
              onClick={() => void decide(false)}
            >
              <XIcon aria-hidden="true" className="size-3.5" />
              拒绝
            </Button>
            {request.mode !== "allow" && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-foreground hidden rounded-lg sm:inline-flex"
                disabled={busy}
                onClick={() => void decide(true, "allow")}
              >
                允许并切为完全允许
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              className="rounded-lg px-3.5"
              disabled={busy}
              onClick={() => void decide(true)}
            >
              <CheckIcon aria-hidden="true" className="size-3.5" />
              允许本次
            </Button>
          </>
        }
      />
    </InteractionDock>
  );
}
