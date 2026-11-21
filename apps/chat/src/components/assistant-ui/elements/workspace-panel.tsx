"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Dialog } from "radix-ui";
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
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Sheet, SheetContent, SheetTitle } from "../../ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../ui/tabs";
import { useSidebar } from "../../ui/sidebar";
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

export function ReferenceSidebarHeaderToggle() {
  const sidebar = useReferenceSidebar();
  const desktop = useDesktopWorkspace();
  if (!sidebar) return null;
  const hasLocal = Boolean(desktop?.isDesktop && desktop.mode === "local" && desktop.folder);
  const count = sidebar.artifacts.length + sidebar.sources.length + sidebar.workspaceChanges.length;
  return (
    <Button
      variant={sidebar.open ? "secondary" : "ghost"}
      size="sm"
      aria-label={sidebar.open ? "收起资料面板" : "打开资料面板"}
      aria-expanded={sidebar.open}
      onClick={() => sidebar.togglePanel(hasLocal ? "local" : undefined)}
    >
      {sidebar.open ? <PanelRightCloseIcon /> : <PanelRightOpenIcon />}
      <span>文件与资料</span>
      {count > 0 && <Badge variant="secondary">{count}</Badge>}
    </Button>
  );
}

const subscribeToWidth = (notify: () => void) => {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
};
const viewportWidth = () => window.innerWidth;

export function ReferenceInspectorSidebar() {
  const sidebar = useReferenceSidebar();
  const leftSidebar = useSidebar();
  const screenWidth = useSyncExternalStore(subscribeToWidth, viewportWidth, () => 1440);
  const availableWidth = screenWidth - (leftSidebar.open && !leftSidebar.isMobile ? 256 : 0);
  const compact = availableWidth < 960;
  const maxWidth = Math.max(320, Math.min(1000, availableWidth - 480));
  const width = Math.min(sidebar?.width ?? 560, maxWidth);
  const drag = useRef<{ x: number; width: number } | null>(null);
  if (!sidebar) return null;
  const title = sidebar.artifact
    ? "文档预览"
    : sidebar.activeLocalPath
      ? "本地文件预览"
      : sidebar.activeChangeId
        ? "文件变更详情"
        : sidebar.activeHref
          ? "引用详情"
          : "文件与资料";
  const content = sidebar.open ? <WorkspaceContent /> : null;
  const restore = (event: Event) => {
    event.preventDefault();
    sidebar.restoreFocus();
  };
  if (compact)
    return (
      <Sheet
        open={sidebar.open}
        onOpenChange={(value) => {
          if (!value) sidebar.closeReference();
        }}
      >
        <SheetContent
          className="max-w-full gap-0 p-0 sm:max-w-full"
          style={{ width: sidebar.expanded ? "100vw" : "min(640px, 100vw)" }}
          aria-describedby={undefined}
          onCloseAutoFocus={restore}
          showCloseButton={false}
        >
          <SheetTitle className="sr-only">{title}</SheetTitle>
          {content}
        </SheetContent>
      </Sheet>
    );
  return (
    <Dialog.Root
      modal={false}
      open={sidebar.open}
      onOpenChange={(value) => {
        if (!value) sidebar.closeReference();
      }}
    >
      <Dialog.Content
        aria-describedby={undefined}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={restore}
        style={{ width: sidebar.expanded ? availableWidth : width }}
        className={
          sidebar.expanded
            ? "bg-background absolute inset-y-0 right-0 z-30 flex min-h-0 flex-col border-l outline-none"
            : "bg-background relative flex h-full min-h-0 shrink-0 flex-col border-l outline-none"
        }
      >
        <Dialog.Title className="sr-only">{title}</Dialog.Title>
        {!sidebar.expanded && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="调整资料面板宽度"
            aria-valuemin={320}
            aria-valuemax={maxWidth}
            aria-valuenow={width}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              event.currentTarget.focus();
              drag.current = { x: event.clientX, width };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (!(event.buttons & 1)) {
                drag.current = null;
                return;
              }
              if (drag.current)
                sidebar.setWidth(
                  Math.min(maxWidth, drag.current.width + drag.current.x - event.clientX),
                );
            }}
            onPointerUp={(event) => {
              drag.current = null;
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
            onLostPointerCapture={() => {
              drag.current = null;
            }}
            onKeyDown={(event) => {
              const next =
                event.key === "ArrowLeft"
                  ? width + 16
                  : event.key === "ArrowRight"
                    ? width - 16
                    : event.key === "Home"
                      ? 320
                      : event.key === "End"
                        ? maxWidth
                        : null;
              if (next !== null) {
                event.preventDefault();
                sidebar.setWidth(Math.min(maxWidth, next));
              }
            }}
            className="hover:bg-accent focus-visible:bg-accent focus-visible:ring-ring absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none outline-none focus-visible:ring-2"
          />
        )}
        {content}
      </Dialog.Content>
    </Dialog.Root>
  );
}

function WorkspaceContent() {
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
      <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b px-4 py-2">
        <h2 className="text-sm font-medium">文件与资料</h2>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={sidebar.expanded ? "还原资料面板" : "展开资料面板"}
            onClick={sidebar.toggleExpanded}
          >
            {sidebar.expanded ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭资料面板"
            onClick={sidebar.closeReference}
          >
            <XIcon />
          </Button>
        </div>
      </div>

      {/* 轻量多页签条：打开 2 项及以上资料时方便快速对照切换 */}
      {sidebar.openTabs.length >= 2 && (
        <div
          data-slot="workspace-open-tabs"
          role="tablist"
          aria-label="已打开资料页签"
          className="aui-quiet-scroll border-border/70 bg-muted/20 flex shrink-0 items-center gap-1 overflow-x-auto border-b px-3 py-1.5"
        >
          {sidebar.openTabs.map((tab) => {
            const active = sidebar.activeTabId === tab.id;
            return (
              <div
                key={tab.id}
                data-tab-title={tab.title}
                className={cn(
                  "flex max-w-44 shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-xs transition-colors",
                  active
                    ? "border-primary/30 bg-primary-soft/75 text-primary-soft-foreground font-medium"
                    : "border-transparent bg-transparent text-muted-foreground hover:bg-accent/70 hover:text-foreground",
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

      <Tabs
        value={activeTab}
        onValueChange={(value) => sidebar.showList(value as WorkspaceCategory)}
        className="min-h-0 flex-1 gap-0"
      >
        <TabsList aria-label="资料类型" className="mx-4 my-3 w-auto shrink-0">
          {hasLocal && (
            <TabsTrigger value="local">
              <FolderTreeIcon />
              工作区
            </TabsTrigger>
          )}
          {hasChanges && (
            <TabsTrigger value="changes">
              <FileDiffIcon />
              变更 {sidebar.workspaceChanges.length}
            </TabsTrigger>
          )}
          <TabsTrigger value="files">
            <FilesIcon />
            文件 {sidebar.artifacts.length}
          </TabsTrigger>
          <TabsTrigger value="web">
            <GlobeIcon />
            网页 {web.length}
          </TabsTrigger>
          {knowledge.length > 0 && (
            <TabsTrigger value="knowledge">
              <BookOpenTextIcon />
              引用 {knowledge.length}
            </TabsTrigger>
          )}
        </TabsList>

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
                className="aui-sidebar-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto p-4"
              >
                {sidebar.workspaceChanges.map((item) => {
                  const badge = CHANGE_LABELS[item.action];
                  return (
                    <Button
                      key={item.id}
                      variant="outline"
                      className="h-auto w-full justify-start gap-2.5 px-3 py-3 text-left whitespace-normal shadow-none"
                      onClick={() => sidebar.openChange(item)}
                    >
                      <Badge
                        variant="outline"
                        className={cn("shrink-0 rounded-md text-[11px]", badge.className)}
                      >
                        {badge.label}
                      </Badge>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-xs font-medium">
                          {item.new_path ? `${item.path} → ${item.new_path}` : item.path}
                        </span>
                        {typeof item.bytes === "number" && (
                          <span className="text-muted-foreground mt-0.5 block text-[11px]">
                            {formatFileSize(item.bytes)}
                          </span>
                        )}
                      </span>
                      <ChevronRightIcon className="shrink-0" />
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
              className="aui-sidebar-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
            >
              {!sidebar.artifacts.length && (
                <EmptyResources>当前会话还没有生成的文件。</EmptyResources>
              )}
              {sidebar.artifacts.map((item) => (
                <Button
                  key={item.id}
                  variant="outline"
                  className="h-auto w-full justify-start gap-3 px-3 py-4 text-left whitespace-normal"
                  onClick={() => sidebar.openArtifact(item)}
                >
                  <File.Icon
                    mimeType={item.mime_type}
                    label={item.filename.split(".").pop()?.toUpperCase() ?? "FILE"}
                    className="size-10 [&_svg]:size-5"
                  />
                  <span className="min-w-0 flex-1">
                    <File.Name className="block whitespace-normal">
                      {displayFileName(item.filename)}
                    </File.Name>
                    <span className="text-muted-foreground mt-1 block text-xs">
                      {item.source === "attachment"
                        ? item.bytes > 1
                          ? `上传附件 · ${formatFileSize(item.bytes)}`
                          : "上传附件"
                        : item.source === "sandbox"
                          ? `沙箱产出 · ${formatFileSize(item.bytes)}`
                          : `已生成 · v${item.version} · ${formatFileSize(item.bytes)}`}
                    </span>
                  </span>
                  <ChevronRightIcon className="shrink-0" />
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
            <div className="space-y-3 p-4">
              <Button variant="ghost" size="sm" onClick={() => sidebar.showList("web")}>
                <ArrowLeftIcon />
                返回网页列表
              </Button>
              <WebPreview
                origin={selectedSource.href}
                loading={false}
                className="max-w-none rounded-lg"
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
            <div className="space-y-3 p-4">
              {!web.length && <EmptyResources>当前会话还没有网页来源。</EmptyResources>}
              {web.map((item) => (
                <Button
                  key={item.href}
                  variant="outline"
                  className="h-auto w-full justify-start gap-3 py-3 text-left whitespace-normal"
                  onClick={() => sidebar.openReference(item.href, item.title, sidebar.sources)}
                >
                  <WebSourceIcon source={item.web!} />
                  <span className="min-w-0 flex-1 break-words">
                    {item.title}
                    <span className="text-muted-foreground mt-1 block truncate text-xs">
                      {item.web?.site_name || new URL(item.href).hostname}
                    </span>
                  </span>
                  <ChevronRightIcon />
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
                className="mt-3 ml-4"
                onClick={() => sidebar.showList("knowledge")}
              >
                <ArrowLeftIcon />
                返回引用列表
              </Button>
              <KnowledgeSourceContent
                key={`${sidebar.revision}:${selectedSource.href}`}
                selected={selectedSource}
                peers={knowledge}
              />
            </>
          ) : (
            <div className="space-y-3 p-4">
              {!knowledge.length && <EmptyResources>当前会话还没有知识库引用。</EmptyResources>}
              {knowledge.map((item) => (
                <Button
                  key={item.href}
                  variant="outline"
                  className="h-auto w-full justify-start gap-3 py-3 text-left whitespace-normal"
                  onClick={() => sidebar.openReference(item.href, item.title, sidebar.sources)}
                >
                  <BookOpenTextIcon className="shrink-0" />
                  <span className="min-w-0 flex-1 break-words">
                    {item.title}
                    {item.ordinal !== undefined && (
                      <span className="text-muted-foreground mt-1 block text-xs">
                        分段 #{item.ordinal + 1}
                      </span>
                    )}
                  </span>
                  <ChevronRightIcon />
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
