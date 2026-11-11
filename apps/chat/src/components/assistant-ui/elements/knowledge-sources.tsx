"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useAuiState, type SourceMessagePart } from "@assistant-ui/react";
import { Dialog, Tabs } from "radix-ui";
import {
  BookOpenTextIcon,
  CheckIcon,
  CopyIcon,
  FileTextIcon,
  GlobeIcon,
  LoaderCircleIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  XIcon,
} from "lucide-react";
import { Sources } from "./sources.aui";
import { ArtifactPreview } from "./artifact-preview";
import { WebSourceIcon, WebSourceLinks } from "./web-search";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Sheet, SheetContent, SheetTitle } from "../../ui/sheet";
import { useSidebar } from "../../ui/sidebar";
import {
  api,
  ApiError,
  errorText,
  type GeneratedArtifact,
  type KnowledgeSource,
  type KnowledgeSourceDetail,
  type WebSource,
} from "../../../api";
import { knowledgeSourceOrdinal, knowledgeSourcePath } from "../../../knowledgeSources";
import { webSourceFromPart } from "../../../webSources";
import { useCopyToClipboard } from "../../../hooks/use-copy-to-clipboard";

export type PeerSourceItem = {
  href: string;
  title: string;
  ordinal?: number | undefined;
  web?: WebSource | undefined;
};

function peersFromParts(parts: readonly { type: string }[]): PeerSourceItem[] {
  const peers = new Map<string, PeerSourceItem>();
  for (const item of parts) {
    if (item.type !== "source") continue;
    const part = item as SourceMessagePart;
    if (part.sourceType !== "url") continue;
    const path = knowledgeSourcePath(part.url);
    const web = webSourceFromPart(part);
    if (path)
      peers.set(path, {
        href: path,
        title: part.title ?? "知识库来源",
        ordinal: knowledgeSourceOrdinal(path),
      });
    else if (web) peers.set(web.url, { href: web.url, title: web.title, web });
  }
  return [...peers.values()];
}

const ReferenceSidebarContext = createContext<{
  open: boolean;
  activeHref: string | null;
  revision: number;
  sources: readonly PeerSourceItem[];
  artifact: GeneratedArtifact | null;
  width: number;
  openReference: (href: string, title?: string, peers?: readonly PeerSourceItem[]) => void;
  openArtifact: (artifact: GeneratedArtifact) => void;
  closeReference: () => void;
  restoreFocus: () => void;
  setWidth: (width: number) => void;
} | null>(null);

const MIN_WIDTH = 320;
const DEFAULT_WIDTH = 440;

export function ReferenceSidebarProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [activeHref, setActiveHref] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [sources, setSources] = useState<readonly PeerSourceItem[]>([]);
  const [artifact, setArtifact] = useState<GeneratedArtifact | null>(null);
  const [referenceWidth, setReferenceWidth] = useState(DEFAULT_WIDTH);
  const [artifactWidth, setArtifactWidth] = useState(640);
  const opener = useRef<HTMLElement | null>(null);
  const setWidth = useCallback(
    (value: number) => {
      if (!Number.isFinite(value)) return;
      const width = Math.min(artifact ? 1000 : 720, Math.max(MIN_WIDTH, Math.round(value)));
      if (artifact) setArtifactWidth(width);
      else setReferenceWidth(width);
    },
    [artifact],
  );
  const openReference = useCallback(
    (href: string, title?: string, peers?: readonly PeerSourceItem[]) => {
      const path = knowledgeSourcePath(href, window.location.origin);
      const selected = peers?.find((item) => item.href === href);
      if (!path && !selected?.web) return;
      const target = selected ?? {
        href: path!,
        title: title ?? "知识库来源",
        ordinal: knowledgeSourceOrdinal(path),
      };
      const activeElement = document.activeElement;
      if (
        activeElement instanceof HTMLElement &&
        !activeElement.closest('[data-slot="reference-sidebar"]')
      )
        opener.current = activeElement;
      setSources([
        ...new Map([...(peers ?? []), target].map((item) => [item.href, item])).values(),
      ]);
      setActiveHref(target.href);
      setArtifact(null);
      setRevision((value) => value + 1);
      setOpen(true);
    },
    [],
  );
  const openArtifact = useCallback((value: GeneratedArtifact) => {
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && !activeElement.closest('[role="dialog"]'))
      opener.current = activeElement;
    setArtifact(value);
    setRevision((previous) => previous + 1);
    setOpen(true);
  }, []);
  const closeReference = useCallback(() => {
    setOpen(false);
    setActiveHref(null);
    setArtifact(null);
  }, []);
  const restoreFocus = useCallback(() => {
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }, []);
  const value = useMemo(
    () => ({
      open,
      activeHref,
      revision,
      sources,
      artifact,
      width: artifact ? artifactWidth : referenceWidth,
      openReference,
      openArtifact,
      closeReference,
      restoreFocus,
      setWidth,
    }),
    [
      open,
      activeHref,
      revision,
      sources,
      artifact,
      artifactWidth,
      referenceWidth,
      openReference,
      openArtifact,
      closeReference,
      restoreFocus,
      setWidth,
    ],
  );
  return (
    <ReferenceSidebarContext.Provider value={value}>{children}</ReferenceSidebarContext.Provider>
  );
}

export function useReferenceSidebar() {
  return useContext(ReferenceSidebarContext);
}
function useMessagePeerSources() {
  const parts = useAuiState((state) => state.message.parts);
  return useMemo(() => peersFromParts(parts), [parts]);
}

export function ReferenceSidebarHeaderToggle() {
  const sidebar = useReferenceSidebar();
  const messages = useAuiState((state) => state.thread.messages);
  const latestSources = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index--) {
      const peers = peersFromParts(messages[index]!.content);
      if (peers.length) return peers;
    }
    return [];
  }, [messages]);
  if (!sidebar) return null;
  const list = sidebar.sources.length ? sidebar.sources : latestSources;
  if (!list.length) return null;
  const showingReferences = sidebar.open && !sidebar.artifact;
  return (
    <Button
      type="button"
      variant={showingReferences ? "secondary" : "ghost"}
      size="sm"
      aria-label={showingReferences ? "收起引用面板" : "打开引用面板"}
      aria-expanded={showingReferences}
      onClick={() =>
        showingReferences
          ? sidebar.closeReference()
          : sidebar.openReference(list[0]!.href, list[0]!.title, list)
      }
    >
      {showingReferences ? (
        <PanelRightCloseIcon aria-hidden="true" />
      ) : (
        <PanelRightOpenIcon aria-hidden="true" />
      )}
      <span>引用来源</span>
      <Badge variant="secondary">{list.length}</Badge>
    </Button>
  );
}

const subscribeToWidth = (notify: () => void) => {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
};
const viewportWidth = () => window.innerWidth;
const serverWidth = () => 1440;

/** Nonmodal desktop split; the existing official Sheet handles constrained layouts. */
export function ReferenceInspectorSidebar() {
  const sidebar = useReferenceSidebar();
  const leftSidebar = useSidebar();
  const screenWidth = useSyncExternalStore(subscribeToWidth, viewportWidth, serverWidth);
  const availableWidth = screenWidth - (leftSidebar.open && !leftSidebar.isMobile ? 256 : 0);
  const compact = availableWidth < 960;
  const maxWidth = Math.max(
    MIN_WIDTH,
    Math.min(sidebar?.artifact ? 1000 : 720, availableWidth - 480),
  );
  const width = Math.min(sidebar?.width ?? DEFAULT_WIDTH, maxWidth);
  const drag = useRef<{ x: number; width: number } | null>(null);
  if (!sidebar) return null;
  const title = sidebar.artifact ? "文档预览" : "引用详情";
  const content = sidebar.open ? (
    sidebar.artifact ? (
      <ArtifactPreview
        key={`${sidebar.revision}:${sidebar.artifact.id}`}
        artifact={sidebar.artifact}
        onClose={sidebar.closeReference}
      />
    ) : (
      <ReferencePanelContent />
    )
  ) : null;
  const restore = (event: Event) => {
    event.preventDefault();
    sidebar.restoreFocus();
  };
  if (compact)
    return (
      <Sheet
        open={sidebar.open}
        onOpenChange={(next) => {
          if (!next) sidebar.closeReference();
        }}
      >
        <SheetContent
          className="max-w-full gap-0 p-0 sm:max-w-full"
          style={{ width: `min(${sidebar.artifact ? 640 : 440}px, 100vw)` }}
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
      onOpenChange={(next) => {
        if (!next) sidebar.closeReference();
      }}
    >
      <Dialog.Content
        aria-describedby={undefined}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={restore}
        style={{ width }}
        className="bg-background border-border relative flex h-full min-h-0 shrink-0 flex-col border-l outline-none"
      >
        <Dialog.Title className="sr-only">{title}</Dialog.Title>
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={sidebar.artifact ? "调整文档预览宽度" : "调整引用面板宽度"}
          aria-valuemin={MIN_WIDTH}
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
                    ? MIN_WIDTH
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
        {content}
      </Dialog.Content>
    </Dialog.Root>
  );
}

function ReferencePanelContent() {
  const sidebar = useReferenceSidebar()!;
  const knowledge = sidebar.sources.filter((source) => !source.web);
  const web = sidebar.sources.flatMap((source) => (source.web ? [source.web] : []));
  const selected = sidebar.sources.find((source) => source.href === sidebar.activeHref);
  const tab = selected?.web ? "web" : "knowledge";
  return (
    <div data-slot="reference-sidebar" className="flex min-h-0 flex-1 flex-col">
      <Tabs.Root
        value={tab}
        onValueChange={(value) => {
          const first = sidebar.sources.find((source) =>
            value === "web" ? !!source.web : !source.web,
          );
          if (first) sidebar.openReference(first.href, first.title, sidebar.sources);
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b px-3 py-2">
          <Tabs.List
            aria-label="引用类型"
            className="bg-muted text-muted-foreground inline-flex h-9 min-w-0 items-center rounded-lg p-1"
          >
            <Tabs.Trigger
              value="knowledge"
              disabled={!knowledge.length}
              className="data-[state=active]:bg-background data-[state=active]:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium outline-none focus-visible:ring-2 disabled:opacity-50"
            >
              <BookOpenTextIcon className="size-3.5" aria-hidden="true" />
              知识片段 {knowledge.length}
            </Tabs.Trigger>
            <Tabs.Trigger
              value="web"
              disabled={!web.length}
              className="data-[state=active]:bg-background data-[state=active]:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium outline-none focus-visible:ring-2 disabled:opacity-50"
            >
              <GlobeIcon className="size-3.5" aria-hidden="true" />
              网页来源 {web.length}
            </Tabs.Trigger>
          </Tabs.List>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            aria-label="关闭引用详情"
            onClick={sidebar.closeReference}
          >
            <XIcon />
          </Button>
        </div>
        <Tabs.Content
          value="knowledge"
          className="aui-sidebar-scrollbar min-h-0 flex-1 overflow-y-auto outline-none"
        >
          {selected && !selected.web && (
            <KnowledgeSourceContent
              key={`${sidebar.revision}:${selected.href}`}
              selected={selected}
              peers={knowledge}
            />
          )}
        </Tabs.Content>
        <Tabs.Content
          value="web"
          className="aui-sidebar-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto p-4 outline-none"
        >
          <p className="text-muted-foreground text-xs">
            所选回答的公开网页来源，点击在新标签页打开原站。
          </p>
          <WebSourceLinks sources={web} />
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}

function KnowledgeSourceContent({
  selected,
  peers,
}: {
  selected: PeerSourceItem;
  peers: readonly PeerSourceItem[];
}) {
  const sidebar = useReferenceSidebar()!;
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    attempt: number;
    detail?: KnowledgeSourceDetail;
    error?: string;
  } | null>(null);
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const detail = loaded?.attempt === attempt ? loaded.detail : undefined;
  const error = loaded?.attempt === attempt ? loaded.error : undefined;
  useEffect(() => {
    const path = knowledgeSourcePath(selected.href);
    if (!path) return;
    const controller = new AbortController();
    // StrictMode probes mount/cleanup synchronously. Do not start an already
    // cancelled read; opening the panel should issue one current-permission read.
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void api<KnowledgeSourceDetail>(path.slice("/api/v1".length), {
        signal: controller.signal,
        cache: "no-store",
      })
        .then((data) => {
          if (!controller.signal.aborted) setLoaded({ attempt, detail: data });
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted)
            setLoaded({
              attempt,
              error:
                cause instanceof ApiError && cause.code === "knowledge_source_not_found"
                  ? "此引用已失效，或当前账号没有查看权限。"
                  : errorText(cause),
            });
        });
    });
    return () => controller.abort();
  }, [selected.href, attempt]);
  return (
    <div className="flex min-w-0 flex-col gap-4 p-4">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold break-words">
          {detail?.document_title ?? selected.title}
        </h2>
        <p className="text-muted-foreground text-xs break-words">
          {detail
            ? `${detail.original_filename} · 版本 ${detail.document_version} · 分段 ${detail.ordinal + 1} · 字符 ${detail.start_char}–${detail.end_char}`
            : "查看当前账号可访问的原文片段。"}
        </p>
      </div>
      {error ? (
        <div role="alert" className="space-y-3">
          <p className="text-muted-foreground text-sm">{error}</p>
          <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
            重试
          </Button>
        </div>
      ) : !detail ? (
        <p role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
          <LoaderCircleIcon
            className="size-4 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          正在加载引用原文…
        </p>
      ) : (
        <section className="space-y-3 rounded-lg border p-3" aria-label="命中片段原文">
          <div className="flex items-center justify-between gap-2">
            <Badge variant="secondary">分段 #{detail.ordinal + 1}</Badge>
            <Button variant="outline" size="sm" onClick={() => copyToClipboard(detail.content)}>
              {isCopied ? <CheckIcon /> : <CopyIcon />}
              {isCopied ? "已复制" : "复制原文"}
            </Button>
          </div>
          <pre
            data-slot="knowledge-source-content"
            className="font-sans text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere"
          >
            {detail.content}
          </pre>
        </section>
      )}
      {peers.length > 1 && (
        <div className="space-y-2" aria-label="本回答的知识引用">
          <p className="text-muted-foreground text-xs">本回答引用的知识片段（{peers.length}）</p>
          {peers.map((item) => (
            <Button
              key={item.href}
              type="button"
              variant={item.href === selected.href ? "secondary" : "ghost"}
              aria-current={item.href === selected.href ? "true" : undefined}
              className="h-auto w-full justify-start gap-2 py-2 text-left whitespace-normal"
              onClick={() => sidebar.openReference(item.href, item.title, sidebar.sources)}
            >
              <FileTextIcon className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">
                {item.title}
                {item.ordinal !== undefined ? ` · 分段 #${item.ordinal + 1}` : ""}
              </span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function KnowledgeSourceLink({ href, children, ...props }: ComponentProps<"a"> & { href: string }) {
  const sidebar = useReferenceSidebar();
  const peers = useMessagePeerSources();
  const ordinal = knowledgeSourceOrdinal(href);
  const label = props.title ?? (typeof children === "string" ? children : "知识库来源");
  return (
    <Sources.Root
      {...props}
      href={href}
      target="_self"
      aria-label={`查看引用：${label}`}
      onClick={(event) => {
        if (sidebar) {
          event.preventDefault();
          sidebar.openReference(href, label, peers);
        }
      }}
    >
      <FileTextIcon aria-hidden="true" />
      <Sources.Title>{children}</Sources.Title>
      {ordinal !== undefined && (
        <span className="text-muted-foreground text-[10px]">#{ordinal + 1}</span>
      )}
    </Sources.Root>
  );
}

function WebReferenceLink({
  source,
  peers,
  children,
}: {
  source: WebSource;
  peers: readonly PeerSourceItem[];
  children?: ReactNode;
}) {
  const sidebar = useReferenceSidebar();
  return (
    <Sources.Root
      href={source.url}
      aria-label={`查看网页来源：${source.title}`}
      onClick={(event) => {
        if (sidebar && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          sidebar.openReference(source.url, source.title, peers);
        }
      }}
    >
      <WebSourceIcon source={source} />
      <Sources.Title>{children ?? source.title}</Sources.Title>
    </Sources.Root>
  );
}

export function KnowledgeCitationLink({ href, ...props }: ComponentProps<"a">) {
  const peers = useMessagePeerSources();
  const path = knowledgeSourcePath(
    href,
    typeof location === "undefined" ? undefined : location.origin,
  );
  const web = peers.find((source) => source.href === href)?.web;
  return path ? (
    <KnowledgeSourceLink {...props} href={path} />
  ) : web ? (
    <WebReferenceLink source={web} peers={peers}>
      {props.children}
    </WebReferenceLink>
  ) : (
    <a {...props} href={href} />
  );
}

export function KnowledgeToolSourcesList({ sources }: { sources: readonly KnowledgeSource[] }) {
  const sidebar = useReferenceSidebar();
  const messagePeers = useMessagePeerSources();
  const peers = sources.map((source) => ({
    href: source.url,
    title: `${source.document_title}${source.document_version ? ` · v${source.document_version}` : ""}`,
    ordinal: source.ordinal ?? knowledgeSourceOrdinal(source.url),
  }));
  return (
    <div data-slot="knowledge-tool-sources" className="flex flex-col gap-1">
      {peers.map((source) => (
        <Button
          key={source.href}
          variant="ghost"
          className="h-auto justify-start py-2 text-left whitespace-normal"
          onClick={() =>
            sidebar?.openReference(
              source.href,
              source.title,
              messagePeers.length ? messagePeers : peers,
            )
          }
        >
          <FileTextIcon className="shrink-0" aria-hidden="true" />
          <span>
            {source.title}
            {source.ordinal !== undefined ? ` · 分段 #${source.ordinal + 1}` : ""}
          </span>
        </Button>
      ))}
    </div>
  );
}

export function MessageSources() {
  const peers = useMessagePeerSources();
  const knowledge = peers.filter((source) => !source.web);
  const web = peers.filter((source) => source.web);
  const sidebar = useReferenceSidebar();
  if (!peers.length) return null;
  const group = (items: readonly PeerSourceItem[], kind: "knowledge" | "web") => {
    const first = items[0];
    if (!first) return null;
    return (
      <div
        data-slot={kind === "knowledge" ? "knowledge-sources" : "web-sources"}
        aria-label={kind === "knowledge" ? "知识库来源" : "网页来源"}
      >
        {items.length === 1 ? (
          first.web ? (
            <WebReferenceLink source={first.web} peers={peers} />
          ) : (
            <KnowledgeSourceLink href={first.href} title={first.title}>
              {first.title}
            </KnowledgeSourceLink>
          )
        ) : (
          <Sources.Root
            href={first.href}
            target="_self"
            aria-label={`查看${kind === "knowledge" ? "知识库引用" : "网页来源"}：${items.length} 个${kind === "knowledge" ? "片段" : "网页"}`}
            onClick={(event) => {
              if (sidebar) {
                event.preventDefault();
                sidebar.openReference(first.href, first.title, peers);
              }
            }}
          >
            {first.web ? <WebSourceIcon source={first.web} /> : <FileTextIcon aria-hidden="true" />}
            <Sources.Title>{kind === "knowledge" ? "知识库引用" : "网页来源"}</Sources.Title>
            <Badge variant="secondary">{items.length}</Badge>
          </Sources.Root>
        )}
      </div>
    );
  };
  return (
    <div className="my-3 flex flex-wrap gap-2">
      {group(knowledge, "knowledge")}
      {group(web, "web")}
    </div>
  );
}
