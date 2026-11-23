"use client";

import { lazy, Suspense, useEffect, useRef, useSyncExternalStore } from "react";
import { Dialog } from "radix-ui";
import { LoaderCircleIcon, PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import { Button } from "../../ui/button";
import { Sheet, SheetContent, SheetTitle } from "../../ui/sheet";
import { useSidebar } from "../../ui/sidebar";
import { useDesktopWorkspace } from "./desktop-workspace-controls";
import { useReferenceSidebar } from "./workspace-context";

const WorkspaceContent = lazy(() => import("./workspace-panel-content"));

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
      className="h-8 gap-1.5 rounded-lg px-2.5 text-[13px] font-normal"
      onClick={() => sidebar.togglePanel(hasLocal ? "local" : undefined)}
    >
      {sidebar.open ? (
        <PanelRightCloseIcon className="size-4" />
      ) : (
        <PanelRightOpenIcon className="size-4" />
      )}
      <span>文件与资料</span>
      {count > 0 && (
        <span className="bg-foreground/[0.07] text-foreground/80 rounded-full px-1.5 py-0.5 text-[11px] leading-none font-medium tabular-nums">
          {count}
        </span>
      )}
    </Button>
  );
}

const subscribeToWidth = (notify: () => void) => {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
};
const viewportWidth = () => window.innerWidth;

function WorkspaceContentFallback() {
  return (
    <div
      role="status"
      className="text-muted-foreground flex flex-1 items-center justify-center gap-2 p-6 text-sm"
    >
      <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
      <span>正在加载资料面板…</span>
    </div>
  );
}

export function ReferenceInspectorSidebar() {
  const sidebar = useReferenceSidebar();
  const leftSidebar = useSidebar();
  const screenWidth = useSyncExternalStore(subscribeToWidth, viewportWidth, () => 1440);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const isOpen = Boolean(sidebar?.open);
    if (isOpen && !prevOpenRef.current) {
      if (!leftSidebar.isMobile && leftSidebar.open && window.innerWidth < 1280) {
        leftSidebar.setOpen(false);
      }
    }
    prevOpenRef.current = isOpen;
  }, [sidebar?.open, leftSidebar]);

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
  const content = sidebar.open ? (
    <Suspense fallback={<WorkspaceContentFallback />}>
      <WorkspaceContent />
    </Suspense>
  ) : null;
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
            ? "bg-background md:ring-border absolute inset-y-0 right-0 z-30 flex min-h-0 flex-col overflow-hidden border-l outline-none md:rounded-[14px] md:border-l-0 md:ring-1"
            : "bg-background md:ring-border relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden border-l outline-none md:ms-1.5 md:rounded-[14px] md:border-l-0 md:shadow-[0_1px_3px_rgba(15,23,42,0.03)] md:ring-1 dark:md:shadow-none"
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
