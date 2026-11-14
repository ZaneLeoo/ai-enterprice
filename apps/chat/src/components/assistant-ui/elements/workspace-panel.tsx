"use client";

import { useRef, useSyncExternalStore } from "react";
import { Dialog } from "radix-ui";
import {
  ArrowLeftIcon,
  BookOpenTextIcon,
  ChevronRightIcon,
  FilesIcon,
  GlobeIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  XIcon,
} from "lucide-react";
import { Button } from "../../ui/button";
import { Badge } from "../../ui/badge";
import { Sheet, SheetContent, SheetTitle } from "../../ui/sheet";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "../../ui/tabs";
import { useSidebar } from "../../ui/sidebar";
import { ArtifactPreview } from "./artifact-preview";
import { CanvasSplitDocument } from "./canvas-split";
import { File, formatFileSize } from "./file";
import { KnowledgeSourceContent } from "./knowledge-sources";
import { WebSourceIcon } from "./web-search";
import { WebPreview } from "./web-preview";
import { useReferenceSidebar, type WorkspaceCategory } from "./workspace-context";
import { displayFileName } from "../../../lib/filename";

export function ReferenceSidebarHeaderToggle() {
  const sidebar = useReferenceSidebar();
  if (!sidebar) return null;
  const count = sidebar.artifacts.length + sidebar.sources.length;
  return (
    <Button
      variant={sidebar.open ? "secondary" : "ghost"}
      size="sm"
      aria-label={sidebar.open ? "收起资料面板" : "打开资料面板"}
      aria-expanded={sidebar.open}
      onClick={sidebar.togglePanel}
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
  const title = sidebar.artifact ? "文档预览" : sidebar.activeHref ? "引用详情" : "文件与资料";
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
  const knowledge = sidebar.sources.filter((source) => !source.web);
  const web = sidebar.sources.filter((source) => source.web);
  const activeTab =
    sidebar.category === "knowledge" && !knowledge.length ? "files" : sidebar.category;
  const selected = sidebar.sources.find((source) => source.href === sidebar.activeHref);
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
      <Tabs
        value={activeTab}
        onValueChange={(value) => sidebar.showList(value as WorkspaceCategory)}
        className="min-h-0 flex-1 gap-0"
      >
        <TabsList aria-label="资料类型" className="mx-4 my-3 w-auto shrink-0">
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
                      已生成 · v{item.version} · {formatFileSize(item.bytes)}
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
          {selected?.web ? (
            <div className="space-y-3 p-4">
              <Button variant="ghost" size="sm" onClick={() => sidebar.showList("web")}>
                <ArrowLeftIcon />
                返回网页列表
              </Button>
              <WebPreview
                origin={selected.href}
                loading={false}
                className="max-w-none rounded-lg"
                onOpenExternal={() => window.open(selected.href, "_blank", "noopener,noreferrer")}
              >
                <article className="space-y-3 p-4" aria-label="网页资料内容">
                  <h3 className="text-sm font-medium break-words">{selected.title}</h3>
                  <p className="text-muted-foreground text-xs">
                    {sidebar.webPreviews.get(selected.href)?.kind === "content"
                      ? "工具已读取的正文"
                      : "搜索返回的摘要"}
                  </p>
                  <pre className="font-sans text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
                    {sidebar.webPreviews.get(selected.href)?.content ||
                      "此来源只返回了链接信息，可打开原网页查看。"}
                  </pre>
                  {sidebar.webPreviews.get(selected.href)?.truncated && (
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
          {selected && !selected.web ? (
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
                key={`${sidebar.revision}:${selected.href}`}
                selected={selected}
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
