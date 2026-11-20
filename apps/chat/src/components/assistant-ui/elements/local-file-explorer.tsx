"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useAui } from "@assistant-ui/react";
import {
  ArrowUpIcon,
  AtSignIcon,
  ChevronRightIcon,
  FileCode2Icon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { cn } from "@/lib/utils";
import { getDesktopBridge, type DesktopDirEntry } from "../../../lib/desktop-bridge";
import { ErrorState } from "./error-state";
import { formatFileSize } from "./file";
import type { WorkspaceChangeItem } from "./workspace-context";

function fileIconForExt(ext: string) {
  if ([".xlsx", ".xls", ".csv"].includes(ext)) return FileSpreadsheetIcon;
  if ([".png", ".jpg", ".jpeg", ".webp"].includes(ext)) return FileImageIcon;
  if (
    [".ts", ".tsx", ".js", ".mjs", ".py", ".json", ".yaml", ".yml", ".css", ".html"].includes(ext)
  )
    return FileCode2Icon;
  return FileTextIcon;
}

const CHANGE_BADGE: Record<WorkspaceChangeItem["action"], { label: string; className: string }> = {
  created: {
    label: "新建",
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  edited: {
    label: "已编辑",
    className: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  written: {
    label: "已更新",
    className: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  renamed: {
    label: "重命名",
    className: "border-primary/25 bg-primary-soft/60 text-primary-soft-foreground",
  },
  deleted: {
    label: "已删除",
    className: "border-destructive/30 bg-destructive/10 text-destructive",
  },
};

export function LocalFileExplorer({
  root,
  rootName,
  changes,
  refreshSignal = 0,
  onOpenFile,
}: {
  root: string;
  rootName: string;
  changes: readonly WorkspaceChangeItem[];
  refreshSignal?: number | undefined;
  onOpenFile: (relativePath: string) => void;
}) {
  const bridge = getDesktopBridge();
  const aui = useAui();
  const [dir, setDir] = useState(".");
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    entries?: DesktopDirEntry[];
    error?: string;
  } | null>(null);

  const key = `${root}:${dir}:${revision}:${refreshSignal}`;
  const current = loaded?.key === key ? loaded : null;

  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    void bridge
      .listDir(root, dir)
      .then((entries) => {
        if (!cancelled) setLoaded({ key, entries });
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setLoaded({
            key,
            error: err instanceof Error ? err.message : "读取本地目录失败。",
          });
      });
    return () => {
      cancelled = true;
    };
  }, [bridge, root, dir, key]);

  // Live fs.watch subscription for the currently browsed folder.
  useEffect(() => {
    if (!bridge?.watchDirectory) return;
    void bridge.watchDirectory(root, dir).catch(() => {});
    return () => {
      void bridge.unwatchDirectory?.().catch(() => {});
    };
  }, [bridge, root, dir]);

  const changeByPath = useMemo(() => {
    const map = new Map<string, WorkspaceChangeItem>();
    for (const item of changes) {
      map.set(item.new_path ?? item.path, item);
    }
    return map;
  }, [changes]);

  const filtered = useMemo(() => {
    const entries = current?.entries ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter((entry) => entry.name.toLowerCase().includes(needle));
  }, [current?.entries, query]);

  const crumbs = useMemo(() => (dir === "." ? [] : dir.split("/")), [dir]);

  const referenceInComposer = useCallback(
    (relPath: string) => {
      try {
        const existing = aui.composer().getState().text;
        const mention = `@${relPath}`;
        const next = existing.trim() ? `${existing} ${mention} ` : `请查看 ${mention} `;
        aui.composer().setText(next);
      } catch {
        // Ignore if composer is not mounted (e.g. during approval dock).
      }
    },
    [aui],
  );

  return (
    <div data-slot="local-file-explorer" className="flex min-h-0 flex-1 flex-col">
      {/* Header breadcrumb & actions */}
      <div className="border-border/70 flex shrink-0 flex-col gap-2 border-b px-3 py-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-xs">
            <button
              type="button"
              onClick={() => setDir(".")}
              className={cn(
                "hover:text-foreground shrink-0 truncate font-medium transition-colors",
                dir === "." ? "text-foreground" : "text-muted-foreground",
              )}
              title={root}
            >
              {rootName}
            </button>
            {crumbs.map((segment, index) => {
              const target = crumbs.slice(0, index + 1).join("/");
              const isLast = index === crumbs.length - 1;
              return (
                <span key={target} className="flex shrink-0 items-center gap-1">
                  <ChevronRightIcon className="text-muted-foreground/60 size-3" />
                  <button
                    type="button"
                    onClick={() => setDir(target)}
                    className={cn(
                      "hover:text-foreground max-w-28 truncate transition-colors",
                      isLast ? "text-foreground font-medium" : "text-muted-foreground",
                    )}
                  >
                    {segment}
                  </button>
                </span>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {dir !== "." && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="返回上一级目录"
                title="返回上一级"
                onClick={() => {
                  const parts = dir.split("/");
                  parts.pop();
                  setDir(parts.length ? parts.join("/") : ".");
                }}
              >
                <ArrowUpIcon className="size-3.5" />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="刷新目录"
              title="刷新目录"
              onClick={() => setRevision((v) => v + 1)}
            >
              <RefreshCwIcon className="size-3.5" />
            </Button>
            {bridge && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="在资源管理器中打开目录"
                title="在资源管理器中打开"
                onClick={() => void bridge.revealInFolder(root, dir).catch(() => {})}
              >
                <FolderOpenIcon className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
        <div className="relative">
          <SearchIcon
            aria-hidden="true"
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder="筛选当前目录文件…"
            aria-label="筛选本地文件"
            className="h-8 rounded-lg pl-8 text-xs shadow-none"
          />
        </div>
      </div>

      {/* Entries list */}
      <div className="aui-quiet-scroll min-h-0 flex-1 overflow-y-auto p-2">
        {current?.error ? (
          <div className="p-2">
            <ErrorState
              title="目录读取失败"
              detail={current.error}
              retryLabel="重试"
              onRetry={() => setRevision((v) => v + 1)}
            />
          </div>
        ) : !current ? (
          <p role="status" className="text-muted-foreground flex items-center gap-2 p-4 text-xs">
            <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
            正在读取目录…
          </p>
        ) : filtered.length === 0 ? (
          <p role="status" className="text-muted-foreground py-8 text-center text-xs">
            {query.trim() ? "没有匹配的文件或子目录。" : "此目录为空。"}
          </p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {filtered.map((entry) => {
              const Icon = entry.type === "directory" ? FolderIcon : fileIconForExt(entry.ext);
              const changed = changeByPath.get(entry.relativePath);
              const badge = changed ? CHANGE_BADGE[changed.action] : null;
              return (
                <div
                  key={entry.relativePath}
                  draggable={entry.type === "file"}
                  onDragStart={(event) => {
                    if (entry.type !== "file") return;
                    event.dataTransfer.setData(
                      "application/x-eap-workspace-path",
                      entry.relativePath,
                    );
                    event.dataTransfer.setData("text/plain", `@${entry.relativePath}`);
                    event.dataTransfer.effectAllowed = "copy";
                  }}
                  title={
                    entry.type === "file"
                      ? `${entry.relativePath}（点击预览，或拖拽到输入框引用）`
                      : entry.relativePath
                  }
                  className="group hover:bg-accent/70 flex items-center gap-1 rounded-lg px-2 py-1.5 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (entry.type === "directory") {
                        setDir(entry.relativePath);
                        setQuery("");
                      } else {
                        onOpenFile(entry.relativePath);
                      }
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <Icon
                      aria-hidden="true"
                      className={cn(
                        "size-4 shrink-0",
                        entry.type === "directory" ? "text-primary" : "text-muted-foreground",
                      )}
                    />
                    <span className="text-foreground min-w-0 flex-1 truncate text-xs font-medium">
                      {entry.name}
                    </span>
                    {badge && (
                      <Badge
                        variant="outline"
                        className={cn("h-4 shrink-0 rounded px-1.5 text-[10px]", badge.className)}
                      >
                        {badge.label}
                      </Badge>
                    )}
                    {entry.type === "file" && (
                      <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                        {formatFileSize(entry.size)}
                      </span>
                    )}
                    {entry.type === "directory" && (
                      <ChevronRightIcon className="text-muted-foreground/60 size-3.5 shrink-0" />
                    )}
                  </button>
                  {entry.type === "file" && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`引用 ${entry.name}`}
                      title="引用文件路径到输入框"
                      className="size-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                      onClick={() => referenceInComposer(entry.relativePath)}
                    >
                      <AtSignIcon className="size-3" />
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
