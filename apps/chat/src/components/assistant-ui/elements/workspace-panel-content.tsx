"use client";

import { useEffect, useState } from "react";
import {
  ArrowLeftIcon,
  BookOpenTextIcon,
  ChevronRightIcon,
  FileDiffIcon,
  FilesIcon,
  FolderTreeIcon,
  GlobeIcon,
  Maximize2Icon,
  Minimize2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../ui/tabs";
import { cn } from "@/lib/utils";
import { getDesktopBridge, type DesktopUndoEntry } from "../../../lib/desktop-bridge";
import { displayFileName } from "../../../lib/filename";
import { ArtifactPreview } from "./artifact-preview";
import { CanvasSplitDocument } from "./canvas-split";
import { useDesktopWorkspace } from "./desktop-workspace-controls";
import { File, formatFileSize } from "./file";
import { KnowledgeSourceContent } from "./knowledge-sources";
import { LocalFileExplorer } from "./local-file-explorer";
import { LocalFilePreview } from "./local-file-preview";
import { WebPreview } from "./web-preview";
import { WebSourceIcon } from "./web-search";
import { DiffViewer } from "./workspace-approval-card";
import {
  useReferenceSidebar,
  type WorkspaceCategory,
  type WorkspaceChangeItem,
} from "./workspace-context";

const CHANGE_LABELS: Record<WorkspaceChangeItem["action"], { label: string; className: string }> = {
  created: {
    label: "新建",
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  edited: {
    label: "编辑",
    className: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  written: {
    label: "覆写",
    className: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  renamed: {
    label: "重命名",
    className: "border-primary/25 bg-primary-soft/60 text-primary-soft-foreground",
  },
  deleted: {
    label: "删除",
    className: "border-destructive/30 bg-destructive/10 text-destructive",
  },
};

export default function WorkspaceContent() {
  const sidebar = useReferenceSidebar()!;
  const desktop = useDesktopWorkspace();
  const bridge = getDesktopBridge();
  const hasLocal = Boolean(desktop?.isDesktop && desktop.mode === "local" && desktop.folder);
  const localFolder = hasLocal ? desktop!.folder! : null;
  const knowledge = sidebar.sources.filter((source) => !source.web);
  const web = sidebar.sources.filter((source) => source.web);
  const hasChanges = sidebar.workspaceChanges.length > 0;
  const [undoEntries, setUndoEntries] = useState<DesktopUndoEntry[]>([]);
  const [undoBusyId, setUndoBusyId] = useState<string | null>(null);
  const [undoNotice, setUndoNotice] = useState<{
    changeId: string;
    ok: boolean;
    message: string;
  } | null>(null);

  const localRootPath = localFolder?.path ?? null;
  const localRev = desktop?.localFilesRevision ?? 0;

  useEffect(() => {
    if (!localRootPath || !hasChanges || !bridge?.listUndoEntries) return;
    let cancelled = false;
    void bridge
      .listUndoEntries(localRootPath)
      .then((entries) => {
        if (!cancelled) setUndoEntries(entries);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [bridge, hasChanges, localRev, localRootPath, sidebar.workspaceChanges.length]);

  function findUndoEntry(item: WorkspaceChangeItem): DesktopUndoEntry | undefined {
    return undoEntries.find(
      (entry) =>
        entry.path === item.path &&
        entry.action === item.action &&
        (item.new_path ? entry.newPath === item.new_path : true),
    );
  }

  async function handleUndo(item: WorkspaceChangeItem, entry: DesktopUndoEntry) {
    if (!localRootPath || !bridge?.undoFileChange || undoBusyId) return;
    setUndoBusyId(entry.undoId);
    setUndoNotice(null);
    try {
      const result = await bridge.undoFileChange(localRootPath, entry.undoId);
      setUndoEntries((prev) =>
        prev.map((e) => (e.undoId === entry.undoId ? { ...e, undone: true } : e)),
      );
      setUndoNotice({ changeId: item.id, ok: true, message: result.message });
      desktop?.notifyLocalFilesChanged();
    } catch (error) {
      setUndoNotice({
        changeId: item.id,
        ok: false,
        message: error instanceof Error ? error.message : "撤销修改失败。",
      });
    } finally {
      setUndoBusyId(null);
    }
  }

  let activeTab: WorkspaceCategory = sidebar.category;
  if (activeTab === "local" && !hasLocal) activeTab = "files";
  if (activeTab === "changes" && !hasChanges) activeTab = hasLocal ? "local" : "files";
  if (activeTab === "knowledge" && !knowledge.length) activeTab = "files";

  const selectedSource = sidebar.sources.find((source) => source.href === sidebar.activeHref);
  const selectedChange = sidebar.workspaceChanges.find(
    (item) => item.id === sidebar.activeChangeId,
  );

  return (
    <CanvasSplitDocument data-slot="reference-sidebar" className="min-h-0">
      <Tabs
        value={activeTab}
        onValueChange={(value) => sidebar.showList(value as WorkspaceCategory)}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="border-border/70 flex h-[52px] shrink-0 items-center justify-between gap-2 border-b px-3">
          <h2 className="sr-only">文件与资料</h2>
          <TabsList
            aria-label="资料类型"
            className="bg-foreground/[0.045] h-8 w-auto shrink-0 rounded-lg p-0.5"
          >
            {hasLocal && (
              <TabsTrigger value="local" className="rounded-md px-2.5 py-1 text-xs">
                <FolderTreeIcon className="size-3.5" />
                工作区
              </TabsTrigger>
            )}
            {hasChanges && (
              <TabsTrigger value="changes" className="rounded-md px-2.5 py-1 text-xs">
                <FileDiffIcon className="size-3.5" />
                变更 {sidebar.workspaceChanges.length}
              </TabsTrigger>
            )}
            <TabsTrigger value="files" className="rounded-md px-2.5 py-1 text-xs">
              <FilesIcon className="size-3.5" />
              文件 {sidebar.artifacts.length}
            </TabsTrigger>
            <TabsTrigger value="web" className="rounded-md px-2.5 py-1 text-xs">
              <GlobeIcon className="size-3.5" />
              网页 {web.length}
            </TabsTrigger>
            {knowledge.length > 0 && (
              <TabsTrigger value="knowledge" className="rounded-md px-2.5 py-1 text-xs">
                <BookOpenTextIcon className="size-3.5" />
                引用 {knowledge.length}
              </TabsTrigger>
            )}
          </TabsList>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon"
              className="text-muted-foreground hover:text-foreground size-7 rounded-lg"
              aria-label={sidebar.expanded ? "还原资料面板" : "展开资料面板"}
              onClick={sidebar.toggleExpanded}
            >
              {sidebar.expanded ? (
                <Minimize2Icon className="size-3.5" />
              ) : (
                <Maximize2Icon className="size-3.5" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="text-muted-foreground hover:text-foreground size-7 rounded-lg"
              aria-label="关闭资料面板"
              onClick={sidebar.closeReference}
            >
              <XIcon className="size-4" />
            </Button>
          </div>
        </div>

        {/* 轻量多页签条：打开 2 项及以上资料时方便快速对照切换 */}
        {sidebar.openTabs.length >= 2 && (
          <div
            data-slot="workspace-open-tabs"
            role="tablist"
            aria-label="已打开资料页签"
            className="aui-quiet-scroll border-border/60 bg-foreground/[0.02] flex shrink-0 items-center gap-1 overflow-x-auto border-b px-3 py-1"
          >
            {sidebar.openTabs.map((tab) => {
              const active = sidebar.activeTabId === tab.id;
              return (
                <div
                  key={tab.id}
                  data-tab-title={tab.title}
                  className={cn(
                    "flex max-w-44 shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs transition-colors",
                    active
                      ? "bg-foreground/[0.08] text-foreground font-medium"
                      : "text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground bg-transparent",
                  )}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => sidebar.activateTab(tab)}
                    className="min-w-0 flex-1 truncate text-left"
                    title={tab.title}
                  >
                    {tab.title}
                  </button>
                  <button
                    type="button"
                    aria-label="关闭页签"
                    data-close-tab={tab.title}
                    onClick={() => sidebar.closeTab(tab.id)}
                    className="hover:bg-foreground/10 rounded p-0.5 opacity-70 hover:opacity-100"
                  >
                    <XIcon className="size-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {hasLocal && localFolder && (
          <TabsContent value="local" className="flex min-h-0 flex-col data-[state=inactive]:hidden">
            {sidebar.activeLocalPath ? (
              <LocalFilePreview
                key={`${sidebar.revision}:${localFolder.path}:${sidebar.activeLocalPath}`}
                root={localFolder.path}
                relativePath={sidebar.activeLocalPath}
                onBack={() => sidebar.showList("local")}
                position={sidebar.positions.get(`local:${sidebar.activeLocalPath}`)}
                onPosition={(value) =>
                  sidebar.positions.set(`local:${sidebar.activeLocalPath!}`, value)
                }
              />
            ) : (
              <LocalFileExplorer
                key={localFolder.path}
                root={localFolder.path}
                rootName={localFolder.name}
                changes={sidebar.workspaceChanges}
                refreshSignal={(desktop?.localFilesRevision ?? 0) + sidebar.workspaceChanges.length}
                onOpenFile={sidebar.openLocalFile}
              />
            )}
          </TabsContent>
        )}

        {hasChanges && (
          <TabsContent
            value="changes"
            className="flex min-h-0 flex-col data-[state=inactive]:hidden"
          >
            {selectedChange ? (
              <div
                data-slot="workspace-change-detail"
                className="aui-quiet-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button variant="ghost" size="sm" onClick={() => sidebar.showList("changes")}>
                    <ArrowLeftIcon />
                    返回变更列表
                  </Button>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(() => {
                      const undoEntry = findUndoEntry(selectedChange);
                      if (!hasLocal || !undoEntry) return null;
                      return undoEntry.undone ? (
                        <Badge
                          variant="outline"
                          data-slot="workspace-change-undone"
                          className="border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 rounded-md px-2 py-1 text-xs"
                        >
                          已撤销
                        </Badge>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={undoBusyId === undoEntry.undoId}
                          className="rounded-lg shadow-none"
                          onClick={() => void handleUndo(selectedChange, undoEntry)}
                        >
                          <Undo2Icon className="size-3.5" />
                          {undoBusyId === undoEntry.undoId ? "正在撤销…" : "撤销此次修改"}
                        </Button>
                      );
                    })()}
                    {hasLocal && selectedChange.action !== "deleted" && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="rounded-lg shadow-none"
                        onClick={() =>
                          sidebar.openLocalFile(selectedChange.new_path ?? selectedChange.path)
                        }
                      >
                        查看当前文件
                      </Button>
                    )}
                  </div>
                </div>
                {undoNotice?.changeId === selectedChange.id && (
                  <p
                    role="status"
                    className={cn(
                      "rounded-lg border px-2.5 py-1.5 text-xs",
                      undoNotice.ok
                        ? "border-emerald-500/25 bg-emerald-500/8 text-emerald-800 dark:text-emerald-300"
                        : "border-destructive/25 bg-destructive/8 text-destructive",
                    )}
                  >
                    {undoNotice.message}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant="outline"
                    className={cn(
                      "rounded-md text-xs",
                      CHANGE_LABELS[selectedChange.action].className,
                    )}
                  >
                    {CHANGE_LABELS[selectedChange.action].label}
                  </Badge>
                  <code className="bg-muted/70 rounded-md px-2 py-0.5 font-mono text-xs break-all">
                    {selectedChange.new_path
                      ? `${selectedChange.path} → ${selectedChange.new_path}`
                      : selectedChange.path}
                  </code>
                </div>
                {selectedChange.diff ? (
                  <DiffViewer diff={selectedChange.diff} className="max-h-none flex-1" />
                ) : (
                  <p className="text-muted-foreground text-xs">本次操作没有文本 Diff 记录。</p>
                )}
              </div>
            ) : (
              <div
                data-slot="workspace-change-list"
                className="aui-sidebar-scrollbar min-h-0 flex-1 space-y-1 overflow-y-auto p-2.5"
              >
                {sidebar.workspaceChanges.map((item) => {
                  const badge = CHANGE_LABELS[item.action];
                  return (
                    <Button
                      key={item.id}
                      variant="ghost"
                      className="hover:bg-foreground/[0.045] h-auto min-h-10 w-full justify-start gap-2.5 rounded-xl px-2.5 py-2 text-left font-normal whitespace-normal"
                      onClick={() => sidebar.openChange(item)}
                    >
                      <Badge
                        variant="outline"
                        className={cn("shrink-0 rounded-md text-[11px]", badge.className)}
                      >
                        {badge.label}
                      </Badge>
                      <span className="min-w-0 flex-1 truncate font-mono text-xs font-medium">
                        {item.new_path ? `${item.path} → ${item.new_path}` : item.path}
                      </span>
                      {typeof item.bytes === "number" && (
                        <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                          {formatFileSize(item.bytes)}
                        </span>
                      )}
                      <ChevronRightIcon className="text-muted-foreground/50 size-3.5 shrink-0" />
                    </Button>
                  );
                })}
              </div>
            )}
          </TabsContent>
        )}

        <TabsContent value="files" className="flex min-h-0 flex-col data-[state=inactive]:hidden">
          {sidebar.artifact ? (
            <ArtifactPreview
              key={`${sidebar.revision}:${sidebar.artifact.id}`}
              artifact={sidebar.artifact}
              onClose={() => sidebar.showList("files")}
              position={sidebar.positions.get(sidebar.artifact.id)}
              onPosition={(value) => sidebar.positions.set(sidebar.artifact!.id, value)}
            />
          ) : (
            <div
              data-slot="workspace-file-list"
              className="aui-sidebar-scrollbar min-h-0 flex-1 space-y-1 overflow-y-auto p-2.5"
            >
              {!sidebar.artifacts.length && (
                <EmptyResources>当前会话还没有生成的文件。</EmptyResources>
              )}
              {sidebar.artifacts.map((item) => (
                <Button
                  key={item.id}
                  variant="ghost"
                  className="hover:bg-foreground/[0.045] h-auto min-h-10.5 w-full justify-start gap-2.5 rounded-xl px-2.5 py-2 text-left font-normal whitespace-normal"
                  onClick={() => sidebar.openArtifact(item)}
                >
                  <File.Icon
                    mimeType={item.mime_type}
                    label={item.filename.split(".").pop()?.toUpperCase() ?? "FILE"}
                    className="size-7 shrink-0 [&_svg]:size-4"
                  />
                  <span className="min-w-0 flex-1">
                    <File.Name className="block truncate text-[13px] font-medium">
                      {displayFileName(item.filename)}
                    </File.Name>
                  </span>
                  <span className="text-muted-foreground shrink-0 text-[11.5px] tabular-nums">
                    {item.source === "attachment"
                      ? item.bytes > 1
                        ? `上传附件 · ${formatFileSize(item.bytes)}`
                        : "上传附件"
                      : item.source === "sandbox"
                        ? `沙箱产出 · ${formatFileSize(item.bytes)}`
                        : `v${item.version} · ${formatFileSize(item.bytes)}`}
                  </span>
                  <ChevronRightIcon className="text-muted-foreground/50 size-3.5 shrink-0" />
                </Button>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent
          value="web"
          className="aui-sidebar-scrollbar min-h-0 overflow-y-auto data-[state=inactive]:hidden"
        >
          {selectedSource?.web ? (
            <div className="space-y-3 p-3.5">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 rounded-lg px-2 text-xs"
                onClick={() => sidebar.showList("web")}
              >
                <ArrowLeftIcon className="size-3.5" />
                返回网页列表
              </Button>
              <WebPreview
                origin={selectedSource.href}
                loading={false}
                className="max-w-none rounded-xl"
                onOpenExternal={() =>
                  window.open(selectedSource.href, "_blank", "noopener,noreferrer")
                }
              >
                <article className="space-y-3 p-4" aria-label="网页资料内容">
                  <h3 className="text-sm font-medium break-words">{selectedSource.title}</h3>
                  <p className="text-muted-foreground text-xs">
                    {sidebar.webPreviews.get(selectedSource.href)?.kind === "content"
                      ? "工具已读取的正文"
                      : "搜索返回的摘要"}
                  </p>
                  <pre className="font-sans text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
                    {sidebar.webPreviews.get(selectedSource.href)?.content ||
                      "此来源只返回了链接信息，可打开原网页查看。"}
                  </pre>
                  {sidebar.webPreviews.get(selectedSource.href)?.truncated && (
                    <p role="status" className="text-muted-foreground text-xs">
                      内容已截取，完整资料请查看原网页。
                    </p>
                  )}
                </article>
              </WebPreview>
            </div>
          ) : (
            <div className="space-y-1 p-2.5">
              {!web.length && <EmptyResources>当前会话还没有网页来源。</EmptyResources>}
              {web.map((item) => (
                <Button
                  key={item.href}
                  variant="ghost"
                  className="hover:bg-foreground/[0.045] h-auto min-h-10 w-full justify-start gap-2.5 rounded-xl px-2.5 py-2 text-left font-normal whitespace-normal"
                  onClick={() => sidebar.openReference(item.href, item.title, sidebar.sources)}
                >
                  <WebSourceIcon source={item.web!} />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{item.title}</span>
                  <span className="text-muted-foreground max-w-32 shrink-0 truncate text-[11.5px]">
                    {item.web?.site_name || new URL(item.href).hostname}
                  </span>
                </Button>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent
          value="knowledge"
          className="aui-sidebar-scrollbar min-h-0 overflow-y-auto data-[state=inactive]:hidden"
        >
          {selectedSource && !selectedSource.web ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="mt-2.5 ml-3 h-7 rounded-lg px-2 text-xs"
                onClick={() => sidebar.showList("knowledge")}
              >
                <ArrowLeftIcon className="size-3.5" />
                返回引用列表
              </Button>
              <KnowledgeSourceContent
                key={`${sidebar.revision}:${selectedSource.href}`}
                selected={selectedSource}
                peers={knowledge}
              />
            </>
          ) : (
            <div className="space-y-1 p-2.5">
              {!knowledge.length && <EmptyResources>当前会话还没有知识库引用。</EmptyResources>}
              {knowledge.map((item) => (
                <Button
                  key={item.href}
                  variant="ghost"
                  className="hover:bg-foreground/[0.045] h-auto min-h-10 w-full justify-start gap-2.5 rounded-xl px-2.5 py-2 text-left font-normal whitespace-normal"
                  onClick={() => sidebar.openReference(item.href, item.title, sidebar.sources)}
                >
                  <BookOpenTextIcon className="text-muted-foreground size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{item.title}</span>
                  {item.ordinal !== undefined && (
                    <span className="text-muted-foreground shrink-0 text-[11.5px] tabular-nums">
                      分段 #{item.ordinal + 1}
                    </span>
                  )}
                </Button>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </CanvasSplitDocument>
  );
}

function EmptyResources({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="text-muted-foreground py-8 text-center text-sm">
      {children}
    </p>
  );
}
