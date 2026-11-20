"use client";

import { Component, lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowLeftIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileCode2Icon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { cn } from "@/lib/utils";
import { useCopyToClipboard } from "../../../hooks/use-copy-to-clipboard";
import { getDesktopBridge, type DesktopFilePreview } from "../../../lib/desktop-bridge";
import { ErrorState } from "./error-state";
import { formatFileSize } from "./file";
import type { PdfReadingPosition } from "./pdf-reader";

const PdfReader = lazy(() => import("./pdf-reader"));

class LocalPdfBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="p-4">
        <ErrorState title="无法加载 PDF 阅读器" detail="请重试或点击右上角使用系统默认软件打开。" />
      </div>
    ) : (
      this.props.children
    );
  }
}

function base64ToPdfBlob(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: "application/pdf" });
}

function LocalPdfViewer({
  base64,
  position,
  onPosition,
}: {
  base64: string;
  position?: PdfReadingPosition | undefined;
  onPosition: (pos: PdfReadingPosition) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(base64ToPdfBlob(base64));
    queueMicrotask(() => setUrl(objectUrl));
    return () => URL.revokeObjectURL(objectUrl);
  }, [base64]);

  if (!url) {
    return (
      <p role="status" className="text-muted-foreground flex items-center gap-2 p-4 text-sm">
        <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
        正在加载本地 PDF…
      </p>
    );
  }

  return (
    <LocalPdfBoundary>
      <Suspense
        fallback={
          <p role="status" className="text-muted-foreground p-4 text-sm">
            正在加载阅读器…
          </p>
        }
      >
        <PdfReader url={url} position={position} onPosition={onPosition} />
      </Suspense>
    </LocalPdfBoundary>
  );
}

function CodeLinesView({ text }: { text: string }) {
  const lines = useMemo(() => text.replace(/\r\n/g, "\n").split("\n"), [text]);
  return (
    <div className="aui-quiet-scroll min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-5">
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, index) => (
            <tr key={index} className="hover:bg-muted/40">
              <td className="text-muted-foreground/60 w-10 pr-3 text-right align-top tabular-nums select-none">
                {index + 1}
              </td>
              <td className="text-foreground whitespace-pre-wrap break-all">{line || " "}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SpreadsheetView({
  sheets,
}: {
  sheets: Extract<DesktopFilePreview, { kind: "spreadsheet" }>["sheets"];
}) {
  const [sheetIndex, setSheetIndex] = useState(0);
  const current = sheets[Math.min(sheetIndex, Math.max(0, sheets.length - 1))];
  if (!current) {
    return (
      <p role="status" className="text-muted-foreground py-8 text-center text-sm">
        工作簿不包含可展示的数据表。
      </p>
    );
  }
  const header = current.rows[0] ?? [];
  const body = current.rows.slice(1);
  const colCount = Math.max(header.length, ...body.map((r) => r.length), 1);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border/70 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex flex-wrap items-center gap-1">
          {sheets.map((sheet, idx) => (
            <button
              key={sheet.name}
              type="button"
              onClick={() => setSheetIndex(idx)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                idx === sheetIndex
                  ? "bg-primary-soft text-primary-soft-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {sheet.name}
            </button>
          ))}
        </div>
        <span className="text-muted-foreground text-xs tabular-nums">
          显示 {current.rows.length} / {current.totalRows} 行
        </span>
      </div>
      <div className="aui-quiet-scroll min-h-0 flex-1 overflow-auto">
        {current.rows.length === 0 ? (
          <p className="text-muted-foreground py-8 text-center text-sm">此工作表为空。</p>
        ) : (
          <table className="w-full border-collapse text-xs">
            <thead className="bg-muted/80 sticky top-0 z-10 backdrop-blur-xs">
              <tr>
                <th className="border-border/60 text-muted-foreground w-10 border-r border-b px-2 py-1.5 text-right font-medium tabular-nums">
                  #
                </th>
                {Array.from({ length: colCount }, (_, c) => (
                  <th
                    key={c}
                    className="border-border/60 text-foreground max-w-56 border-r border-b px-2.5 py-1.5 text-left font-medium whitespace-nowrap"
                  >
                    {header[c] || `列 ${c + 1}`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-muted/30">
                  <td className="border-border/50 text-muted-foreground/70 border-r border-b px-2 py-1 text-right tabular-nums">
                    {rIdx + 2}
                  </td>
                  {Array.from({ length: colCount }, (_, c) => (
                    <td
                      key={c}
                      className="border-border/50 text-foreground max-w-64 border-r border-b px-2.5 py-1 align-top break-words"
                    >
                      {row[c] ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function PreviewKindIcon({
  kind,
  className,
}: {
  kind: DesktopFilePreview["kind"] | undefined;
  className?: string;
}) {
  if (kind === "spreadsheet")
    return <FileSpreadsheetIcon aria-hidden="true" className={className} />;
  if (kind === "image") return <FileImageIcon aria-hidden="true" className={className} />;
  if (kind === "code" || kind === "json")
    return <FileCode2Icon aria-hidden="true" className={className} />;
  return <FileTextIcon aria-hidden="true" className={className} />;
}

export function LocalFilePreview({
  root,
  relativePath,
  onBack,
  position,
  onPosition,
}: {
  root: string;
  relativePath: string;
  onBack: () => void;
  position?: PdfReadingPosition | undefined;
  onPosition: (value: PdfReadingPosition) => void;
}) {
  const bridge = getDesktopBridge();
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    data?: DesktopFilePreview;
    error?: string;
  } | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [prettyJson, setPrettyJson] = useState(true);
  const [zoomed, setZoomed] = useState(false);
  const { isCopied, copyToClipboard } = useCopyToClipboard();

  const requestKey = `${root}:${relativePath}:${attempt}`;
  const current = loaded?.key === requestKey ? loaded : null;

  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    void bridge
      .readPreview(root, relativePath)
      .then((data) => {
        if (!cancelled) setLoaded({ key: requestKey, data });
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setLoaded({
            key: requestKey,
            error: err instanceof Error ? err.message : "读取本地文件失败。",
          });
      });
    return () => {
      cancelled = true;
    };
  }, [bridge, root, relativePath, requestKey]);

  const preview = current?.data;
  const textContent =
    preview && (preview.kind === "markdown" || preview.kind === "code" || preview.kind === "json")
      ? preview.content
      : null;

  const formattedJson = useMemo(() => {
    if (preview?.kind !== "json") return null;
    try {
      return JSON.stringify(JSON.parse(preview.content), null, 2);
    } catch {
      return preview.content;
    }
  }, [preview]);

  return (
    <section data-slot="local-file-preview" className="flex min-h-0 flex-1 flex-col">
      <div className="border-border/70 flex shrink-0 items-center gap-2 border-b px-3 py-2.5">
        <Button variant="ghost" size="icon-sm" aria-label="返回本地目录" onClick={onBack}>
          <ArrowLeftIcon className="size-4" />
        </Button>
        <PreviewKindIcon kind={preview?.kind} className="text-primary size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-xs font-medium" title={relativePath}>
            {relativePath}
          </p>
          {preview && (
            <p className="text-muted-foreground text-[11px]">
              本地直读 · {formatFileSize(preview.size)}
              {"truncated" in preview && preview.truncated ? " · 已截取前部预览" : ""}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {preview?.kind === "markdown" && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 rounded-lg px-2 text-xs shadow-none"
              onClick={() => setRawMode((v) => !v)}
            >
              {rawMode ? (
                <>
                  <EyeIcon className="size-3.5" />
                  渲染
                </>
              ) : (
                <>
                  <Code2Icon className="size-3.5" />
                  源码
                </>
              )}
            </Button>
          )}
          {preview?.kind === "json" && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 rounded-lg px-2 text-xs shadow-none"
              onClick={() => setPrettyJson((v) => !v)}
            >
              {prettyJson ? "原文" : "格式化"}
            </Button>
          )}
          {textContent !== null && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="复制文件内容"
              title="复制内容"
              onClick={() => copyToClipboard(textContent)}
            >
              {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
            </Button>
          )}
          {bridge && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="在资源管理器中显示"
                title="在资源管理器中显示"
                onClick={() => void bridge.revealInFolder(root, relativePath).catch(() => {})}
              >
                <FolderOpenIcon className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="用系统默认软件打开"
                title="用系统默认软件打开"
                onClick={() => void bridge.openPath(root, relativePath).catch(() => {})}
              >
                <ExternalLinkIcon className="size-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>

      {current?.error ? (
        <div className="p-4">
          <ErrorState
            title="无法读取本地文件"
            detail={current.error}
            retryLabel="重新读取"
            onRetry={() => setAttempt((v) => v + 1)}
          />
        </div>
      ) : !preview ? (
        <p role="status" className="text-muted-foreground flex items-center gap-2 p-4 text-sm">
          <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
          正在从本机读取文件…
        </p>
      ) : preview.kind === "markdown" ? (
        rawMode ? (
          <CodeLinesView text={preview.content} />
        ) : (
          <div className="aui-quiet-scroll aui-md min-h-0 flex-1 overflow-auto p-4 text-sm leading-relaxed">
            <ReactMarkdown skipHtml disallowedElements={["img"]} remarkPlugins={[remarkGfm]}>
              {preview.content}
            </ReactMarkdown>
          </div>
        )
      ) : preview.kind === "json" ? (
        <CodeLinesView text={prettyJson && formattedJson ? formattedJson : preview.content} />
      ) : preview.kind === "code" ? (
        <CodeLinesView text={preview.content} />
      ) : preview.kind === "spreadsheet" ? (
        <SpreadsheetView sheets={preview.sheets} />
      ) : preview.kind === "pdf" ? (
        <div aria-label={`本地 PDF 预览：${relativePath}`} className="flex min-h-0 flex-1 flex-col">
          <LocalPdfViewer base64={preview.base64} position={position} onPosition={onPosition} />
        </div>
      ) : preview.kind === "image" ? (
        <div className="aui-quiet-scroll flex min-h-0 flex-1 flex-col items-center gap-3 overflow-auto p-4">
          <div className="flex w-full items-center justify-between">
            <Badge variant="outline" className="text-xs">
              {preview.mimeType}
            </Badge>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 rounded-lg text-xs shadow-none"
              onClick={() => setZoomed((z) => !z)}
            >
              {zoomed ? (
                <>
                  <ZoomOutIcon className="size-3.5" />
                  适应窗口
                </>
              ) : (
                <>
                  <ZoomInIcon className="size-3.5" />
                  原始大小
                </>
              )}
            </Button>
          </div>
          <img
            src={preview.dataUrl}
            alt={relativePath}
            className={cn(
              "rounded-lg border shadow-xs",
              zoomed ? "max-w-none" : "max-h-[70vh] max-w-full object-contain",
            )}
          />
        </div>
      ) : preview.kind === "binary" ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <FileTextIcon className="text-muted-foreground/50 size-10" />
          <p className="text-muted-foreground max-w-xs text-sm">{preview.message}</p>
          {bridge && (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void bridge.revealInFolder(root, relativePath).catch(() => {})}
              >
                <FolderOpenIcon className="size-3.5" />
                在资源管理器中显示
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => void bridge.openPath(root, relativePath).catch(() => {})}
              >
                <ExternalLinkIcon className="size-3.5" />
                用默认软件打开
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
