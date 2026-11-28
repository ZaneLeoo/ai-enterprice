"use client";

import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useAuiState } from "@assistant-ui/react";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  LoaderCircleIcon,
  ScanSearchIcon,
  XIcon,
} from "lucide-react";
import { Sources } from "./sources.aui";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { WebSourceIcon } from "./web-search";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "../../ui/dialog";
import { ImagePreview } from "./image";
import {
  api,
  ApiError,
  errorText,
  type KnowledgeSource,
  type KnowledgeSourceDetail,
  type WebSource,
} from "../../../api";
import {
  isPdfKnowledgeSource,
  knowledgeAssetPath,
  knowledgeOriginalPath,
  knowledgeSourceOrdinal,
  knowledgeSourcePath,
} from "../../../knowledgeSources";
import { useCopyToClipboard } from "../../../hooks/use-copy-to-clipboard";
import { useReferenceSidebar, peersFromParts, type PeerSourceItem } from "./workspace-context";
import type { PdfHighlightBox } from "./pdf-reader";
export { ReferenceSidebarProvider, useReferenceSidebar } from "./workspace-context";
export { ReferenceInspectorSidebar, ReferenceSidebarHeaderToggle } from "./workspace-panel";
export type { PeerSourceItem } from "./workspace-context";

const PdfReader = lazy(() => import("./pdf-reader"));
const MAX_KNOWLEDGE_PDF_PREVIEW_BYTES = 25 * 1024 * 1024;
const NOOP_PDF_POSITION = () => {};

class KnowledgePdfError extends Error {}

class KnowledgePdfBoundary extends Component<
  { children: ReactNode; onFallbackToChunk: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div
        role="alert"
        className="bg-muted/30 flex flex-col items-start gap-2 rounded-md border p-3 text-xs"
      >
        <p className="text-muted-foreground">原文 PDF 阅读器加载失败，可切换为命中切片查看。</p>
        <Button type="button" variant="outline" size="sm" onClick={this.props.onFallbackToChunk}>
          切换到命中切片
        </Button>
      </div>
    ) : (
      this.props.children
    );
  }
}

function KnowledgeOriginalPdfPreview({
  originalPath,
  filename,
  targetPage,
  highlights,
  onFallbackToChunk,
}: {
  originalPath: string;
  filename: string;
  targetPage: number;
  highlights?: readonly PdfHighlightBox[] | undefined;
  onFallbackToChunk: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    attempt: number;
    path: string;
    url?: string;
    error?: string;
  } | null>(null);
  const current = loaded?.attempt === attempt && loaded.path === originalPath ? loaded : null;

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void (async () => {
        try {
          const response = await fetch(originalPath, {
            signal: controller.signal,
            credentials: "same-origin",
            cache: "no-store",
          });
          if (!response.ok) {
            const msg =
              response.status === 401
                ? "登录已失效，请重新登录后查看原 PDF。"
                : [403, 404, 410].includes(response.status)
                  ? "原文件不可访问或已失效。"
                  : "原 PDF 加载失败，请稍后重试。";
            throw new KnowledgePdfError(msg);
          }
          const contentType = response.headers.get("Content-Type")?.split(";")[0]?.trim() ?? "";
          if (contentType !== "application/pdf") {
            throw new KnowledgePdfError("原文件格式不是可预览的 PDF。");
          }
          const blob = await response.blob();
          if (blob.size > MAX_KNOWLEDGE_PDF_PREVIEW_BYTES) {
            throw new KnowledgePdfError("原 PDF 超过 25 MB 预览上限，请点击「打开原文件」查看。");
          }
          if ((await blob.slice(0, 5).text()) !== "%PDF-") {
            throw new KnowledgePdfError("原 PDF 内容异常，请点击「打开原文件」查看。");
          }
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(blob);
          setLoaded({ attempt, path: originalPath, url: objectUrl });
        } catch (cause: unknown) {
          if (!controller.signal.aborted) {
            setLoaded({
              attempt,
              path: originalPath,
              error:
                cause instanceof KnowledgePdfError
                  ? cause.message
                  : "原 PDF 暂无法预览，可切换到命中切片查看。",
            });
          }
        }
      })();
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [originalPath, attempt]);

  if (current?.error) {
    return (
      <div role="alert" className="bg-muted/30 space-y-2 rounded-md border p-3 text-xs">
        <p className="text-muted-foreground">{current.error}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAttempt((value) => value + 1)}
          >
            重试加载
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onFallbackToChunk}>
            查看命中切片
          </Button>
        </div>
      </div>
    );
  }

  if (!current?.url) {
    return (
      <div
        role="status"
        className="text-muted-foreground bg-muted/20 flex h-56 items-center justify-center gap-2 rounded-md border text-xs"
      >
        <LoaderCircleIcon
          className="size-4 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
        <span>正在加载原 PDF 第 {targetPage} 页…</span>
      </div>
    );
  }

  return (
    <div
      data-slot="knowledge-pdf-preview"
      aria-label={`原文 PDF 预览：${filename} 第 ${targetPage} 页`}
      className="h-[min(65dvh,680px)] min-h-[440px] w-full overflow-hidden rounded-md border"
    >
      <KnowledgePdfBoundary onFallbackToChunk={onFallbackToChunk}>
        <Suspense
          fallback={
            <p role="status" className="text-muted-foreground p-4 text-xs">
              正在加载 PDF 阅读器…
            </p>
          }
        >
          <PdfReader
            url={current.url}
            targetPage={Math.max(0, targetPage - 1)}
            highlights={highlights}
            onPosition={NOOP_PDF_POSITION}
          />
        </Suspense>
      </KnowledgePdfBoundary>
    </div>
  );
}

function useMessagePeerSources() {
  const parts = useAuiState((state) => state.message.parts);
  return useMemo(() => peersFromParts(parts), [parts]);
}

export function KnowledgeSourceContent({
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
  const [viewMode, setViewMode] = useState<"pdf" | "chunk">("pdf");
  const [selectedPage, setSelectedPage] = useState<number | null>(null);
  const [showHighlights, setShowHighlights] = useState(true);
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const container = useRef<HTMLDivElement>(null);
  const detail = loaded?.attempt === attempt ? loaded.detail : undefined;
  const error = loaded?.attempt === attempt ? loaded.error : undefined;
  const origin = typeof location === "undefined" ? undefined : location.origin;
  const originalPath = knowledgeOriginalPath(detail?.original_url ?? undefined, origin);
  const canPreviewPdf = Boolean(originalPath && detail && isPdfKnowledgeSource(detail));
  const effectiveMode = canPreviewPdf ? viewMode : "chunk";
  const activePage = selectedPage ?? detail?.pages?.[0] ?? 1;
  const sourcePositions: readonly PdfHighlightBox[] = detail?.positions ?? [];
  const activePageHighlights = sourcePositions.filter((box) => box.page === activePage);
  useEffect(() => {
    const scroller = container.current?.parentElement;
    if (!detail || !scroller) return;
    scroller.scrollTop = sidebar.scrollPositions.get(selected.href) ?? 0;
    return () => {
      sidebar.scrollPositions.set(selected.href, scroller.scrollTop);
    };
  }, [detail, selected.href, sidebar.scrollPositions]);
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
    <div ref={container} className="flex min-w-0 flex-col gap-4 p-4">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold break-words">
          {detail?.document_title ?? selected.title}
        </h2>
        <p className="text-muted-foreground text-xs break-words">
          {detail
            ? detail.original_url
              ? `${detail.original_filename} · 原文件版本 ${detail.document_version} · 发布切片 ${detail.ordinal + 1}`
              : `${detail.original_filename} · 版本 ${detail.document_version} · 分段 ${detail.ordinal + 1} · 字符 ${detail.start_char}–${detail.end_char}`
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="secondary">分段 #{detail.ordinal + 1}</Badge>
              {canPreviewPdf && (
                <div
                  data-slot="knowledge-view-toggle"
                  role="group"
                  aria-label="引用查看模式"
                  className="bg-muted inline-flex rounded-md p-0.5"
                >
                  <Button
                    type="button"
                    size="sm"
                    variant={effectiveMode === "pdf" ? "secondary" : "ghost"}
                    className="h-6 px-2 text-xs shadow-none"
                    aria-pressed={effectiveMode === "pdf"}
                    onClick={() => setViewMode("pdf")}
                  >
                    原文 PDF
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={effectiveMode === "chunk" ? "secondary" : "ghost"}
                    className="h-6 px-2 text-xs shadow-none"
                    aria-pressed={effectiveMode === "chunk"}
                    onClick={() => setViewMode("chunk")}
                  >
                    命中切片
                  </Button>
                </div>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {detail.original_url && (
                <Button variant="outline" size="sm" asChild>
                  <a
                    href={`${originalPath ?? detail.original_url}#page=${activePage}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLinkIcon aria-hidden="true" />
                    打开原文件
                  </a>
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => copyToClipboard(detail.content)}>
                {isCopied ? <CheckIcon /> : <CopyIcon />}
                {isCopied ? "已复制" : detail.original_url ? "复制切片" : "复制原文"}
              </Button>
            </div>
          </div>
          {detail.pages?.length ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground text-xs">原文页码：</span>
              {detail.pages.map((page) => {
                const isActive = canPreviewPdf && activePage === page;
                return canPreviewPdf ? (
                  <Button
                    key={page}
                    type="button"
                    size="sm"
                    variant={isActive ? "secondary" : "outline"}
                    className="h-6 px-2 text-xs"
                    aria-pressed={isActive}
                    onClick={() => {
                      setSelectedPage(page);
                      setViewMode("pdf");
                    }}
                  >
                    第 {page} 页
                  </Button>
                ) : (
                  <span key={page} className="text-muted-foreground text-xs">
                    第 {page} 页
                  </span>
                );
              })}
              {canPreviewPdf && sourcePositions.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant={showHighlights ? "secondary" : "ghost"}
                  data-slot="knowledge-highlight-toggle"
                  className="ms-auto h-6 gap-1 px-2 text-xs shadow-none"
                  aria-pressed={showHighlights}
                  onClick={() => setShowHighlights((prev) => !prev)}
                >
                  <ScanSearchIcon className="size-3.5" aria-hidden="true" />
                  {showHighlights
                    ? `定位框 (${activePageHighlights.length || sourcePositions.length})`
                    : "显示定位框"}
                </Button>
              )}
            </div>
          ) : null}
          {effectiveMode === "pdf" && originalPath ? (
            <KnowledgeOriginalPdfPreview
              originalPath={originalPath}
              filename={detail.original_filename}
              targetPage={activePage}
              highlights={showHighlights ? sourcePositions : undefined}
              onFallbackToChunk={() => setViewMode("chunk")}
            />
          ) : (
            <>
              {detail.asset_urls?.map((url, index) => {
                const path = knowledgeAssetPath(url);
                if (!path) return null;
                const label = `${detail.document_title} · 来源图片 ${index + 1}`;
                return (
                  <KnowledgeImageLink
                    key={path}
                    href={path}
                    title={label}
                    className="block max-w-full cursor-zoom-in rounded-md"
                  >
                    <img
                      src={path}
                      alt={label}
                      className="h-auto max-w-full rounded-md border"
                      loading="lazy"
                    />
                  </KnowledgeImageLink>
                );
              })}
              {detail.kind === "table" || detail.asset_urls?.length ? (
                <div
                  data-slot="knowledge-source-content"
                  className="text-sm leading-relaxed wrap-anywhere"
                >
                  <ReactMarkdown
                    skipHtml
                    remarkPlugins={[remarkGfm]}
                    components={{
                      img: ({ alt }) => <span className="whitespace-pre-wrap">{alt}</span>,
                      table: ({ children }) => (
                        <div className="my-3 overflow-x-auto">
                          <table className="w-full border-collapse text-start">{children}</table>
                        </div>
                      ),
                      th: ({ children, style }) => (
                        <th
                          className="bg-muted border px-3 py-1.5 text-start font-medium"
                          style={style}
                        >
                          {children}
                        </th>
                      ),
                      td: ({ children, style }) => (
                        <td className="border px-3 py-1.5" style={style}>
                          {children}
                        </td>
                      ),
                    }}
                  >
                    {detail.content}
                  </ReactMarkdown>
                </div>
              ) : (
                <pre
                  data-slot="knowledge-source-content"
                  className="font-sans text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere"
                >
                  {detail.content}
                </pre>
              )}
            </>
          )}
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
      variant="muted"
      size="sm"
      className="mx-0.5 align-baseline no-underline"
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
        <span className="text-muted-foreground/80 text-[10px]">#{ordinal + 1}</span>
      )}
    </Sources.Root>
  );
}

function WebReferenceLink({
  source,
  children,
}: {
  source: WebSource;
  peers?: readonly PeerSourceItem[];
  children?: ReactNode;
}) {
  return (
    <Sources.Root
      variant="muted"
      size="sm"
      className="mx-0.5 align-baseline no-underline"
      href={source.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`查看网页来源：${source.title}`}
    >
      <WebSourceIcon source={source} />
      <Sources.Title>{children ?? source.title}</Sources.Title>
    </Sources.Root>
  );
}

function KnowledgeImageLink({
  href,
  className,
  title,
  children,
}: Pick<ComponentProps<"a">, "className" | "title" | "children"> & { href: string }) {
  const label = title || (typeof children === "string" ? children : "知识库图片");
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button type="button" className={className} title={title}>
          {children}
        </button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl"
        aria-describedby={undefined}
        showCloseButton={false}
      >
        <div className="flex items-center justify-between gap-4">
          <DialogTitle>{label}</DialogTitle>
          <DialogClose asChild>
            <Button variant="ghost" size="icon" aria-label="关闭图片预览">
              <XIcon aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>
        <ImagePreview src={href} alt={label} className="max-h-[75dvh]" />
      </DialogContent>
    </Dialog>
  );
}

export function KnowledgeCitationLink({ href, className, ...props }: ComponentProps<"a">) {
  const peers = useMessagePeerSources();
  const origin = typeof location === "undefined" ? undefined : location.origin;
  // Recover links that the model prefixed with a hostname, using this message's citations.
  const path =
    knowledgeSourcePath(href, origin) ??
    peers.find((source) => !source.web && href === `https://knowledge${source.href}`)?.href;
  const asset = knowledgeAssetPath(href, origin);
  const web = peers.find((source) => source.href === href)?.web;
  return path ? (
    <KnowledgeSourceLink {...props} href={path} />
  ) : asset ? (
    <KnowledgeImageLink href={asset} className={className} title={props.title}>
      {props.children}
    </KnowledgeImageLink>
  ) : web ? (
    <WebReferenceLink source={web} peers={peers}>
      {props.children}
    </WebReferenceLink>
  ) : (
    <a {...props} className={className} href={href} />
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
    const stackedWeb =
      kind === "web"
        ? items
            .map((item) => item.web)
            .filter((item): item is WebSource => Boolean(item))
            .slice(0, 3)
        : [];
    return (
      <div
        data-slot={kind === "knowledge" ? "knowledge-sources" : "web-sources"}
        aria-label={kind === "knowledge" ? "知识库来源" : "网页来源"}
        className="inline-flex items-center"
      >
        {items.length === 1 ? (
          first.web ? (
            <Sources.Root
              variant="outline"
              size="default"
              href={first.web.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`查看网页来源：${first.web.title}`}
              className="gap-1.5 text-[12px]"
            >
              <WebSourceIcon source={first.web} />
              <Sources.Title>{first.web.title}</Sources.Title>
            </Sources.Root>
          ) : (
            <Sources.Root
              variant="outline"
              size="default"
              href={first.href}
              target="_self"
              aria-label={`查看引用：${first.title}`}
              className="gap-1.5 text-[12px]"
              onClick={(event) => {
                if (sidebar) {
                  event.preventDefault();
                  sidebar.openReference(first.href, first.title, peers);
                }
              }}
            >
              <FileTextIcon aria-hidden="true" />
              <Sources.Title>{first.title}</Sources.Title>
            </Sources.Root>
          )
        ) : (
          <Sources.Root
            variant="outline"
            size="default"
            href={first.href}
            target="_self"
            className="gap-1.5 text-[12px]"
            aria-label={`查看${kind === "knowledge" ? "知识库引用" : "网页来源"}：${items.length} 个${kind === "knowledge" ? "片段" : "网页"}`}
            onClick={(event) => {
              if (sidebar) {
                event.preventDefault();
                sidebar.openReference(first.href, first.title, peers);
              }
            }}
          >
            {stackedWeb.length > 0 ? (
              <span aria-hidden="true" className="inline-flex items-center -space-x-1">
                {stackedWeb.map((webItem) => (
                  <span
                    key={webItem.url}
                    className="ring-background inline-flex rounded-full ring-1"
                  >
                    <WebSourceIcon source={webItem} />
                  </span>
                ))}
              </span>
            ) : (
              <FileTextIcon aria-hidden="true" />
            )}
            <Sources.Title>{kind === "knowledge" ? "知识库引用" : "网页来源"}</Sources.Title>
            <span className="text-foreground/75 text-[11px] font-medium tabular-nums">
              {items.length}
            </span>
          </Sources.Root>
        )}
      </div>
    );
  };
  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      {group(knowledge, "knowledge")}
      {group(web, "web")}
    </div>
  );
}
