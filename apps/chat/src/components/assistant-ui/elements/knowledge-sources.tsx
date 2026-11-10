"use client";

import { useEffect, useState, type ComponentProps } from "react";
import {
  MessagePrimitive,
  useAuiState,
  type SourceMessagePartComponent,
} from "@assistant-ui/react";
import { FileTextIcon, LoaderCircleIcon } from "lucide-react";
import { Sources } from "./sources.aui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../ui/dialog";
import { Button } from "../../ui/button";
import { api, ApiError, errorText, type KnowledgeSourceDetail } from "../../../api";
import { knowledgeSourcePath } from "../../../knowledgeSources";

/** EAP data binding for the official Sources element and shadcn Dialog. */
function KnowledgeSourceLink({ href, children, ...props }: ComponentProps<"a"> & { href: string }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<KnowledgeSourceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const onOpenChange = (next: boolean) => {
    setDetail(null);
    setError(null);
    setOpen(next);
  };

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void api<KnowledgeSourceDetail>(href.slice("/api/v1".length), {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((data) => {
        if (!controller.signal.aborted) setDetail(data);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          cause instanceof ApiError && cause.code === "knowledge_source_not_found"
            ? "此引用已失效，或当前账号没有查看权限。"
            : errorText(cause),
        );
      });
    return () => controller.abort();
  }, [open, href, attempt]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Sources.Root
          {...props}
          href={href}
          target="_self"
          onClick={(event) => {
            event.preventDefault();
            onOpenChange(true);
          }}
          aria-label={`查看引用：${props.title ?? (typeof children === "string" ? children : "知识库来源")}`}
        >
          <FileTextIcon aria-hidden="true" />
          <Sources.Title>{children}</Sources.Title>
        </Sources.Root>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl" aria-label="知识库引用详情">
        <DialogHeader>
          <DialogTitle>{detail?.document_title ?? "知识库引用详情"}</DialogTitle>
          <DialogDescription>
            {detail
              ? `${detail.original_filename} · 版本 ${detail.document_version} · 分段 ${detail.ordinal + 1} · 字符 ${detail.start_char}–${detail.end_char}`
              : "查看当前账号可访问的原文片段。"}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <div role="alert" className="space-y-3">
            <p className="text-muted-foreground text-sm">{error}</p>
            <Button
              variant="outline"
              onClick={() => {
                setError(null);
                setDetail(null);
                setAttempt((value) => value + 1);
              }}
            >
              重试
            </Button>
          </div>
        ) : detail ? (
          <pre
            data-slot="knowledge-source-content"
            className="max-h-[60dvh] overflow-y-auto font-sans text-sm leading-relaxed whitespace-pre-wrap break-words"
          >
            {detail.content}
          </pre>
        ) : (
          <p role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
            正在加载引用原文…
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function KnowledgeCitationLink({ href, ...props }: ComponentProps<"a">) {
  const path = knowledgeSourcePath(
    href,
    typeof location === "undefined" ? undefined : location.origin,
  );
  return path ? <KnowledgeSourceLink {...props} href={path} /> : <a {...props} href={href} />;
}

const KnowledgeSourcePart: SourceMessagePartComponent = (part) => {
  const path = part.sourceType === "url" ? knowledgeSourcePath(part.url) : undefined;
  if (!path) return <Sources {...part} />;
  return (
    <KnowledgeSourceLink href={path} title={part.title}>
      {part.title ?? "知识库来源"}
    </KnowledgeSourceLink>
  );
};

export function MessageSources() {
  const parts = useAuiState((state) => state.message.parts);
  const indices = parts.flatMap((part, index) => (part.type === "source" ? [index] : []));
  if (!indices.length) return null;
  return (
    <div
      data-slot="knowledge-sources"
      aria-label="知识库来源"
      className="my-3 flex flex-wrap gap-2"
    >
      {indices.map((index) => (
        <MessagePrimitive.PartByIndex
          key={index}
          index={index}
          components={{ Source: KnowledgeSourcePart }}
        />
      ))}
    </div>
  );
}
