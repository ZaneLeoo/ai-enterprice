"use client";

import "@assistant-ui/react-markdown/styles/dot.css";

import {
  type CodeHeaderProps,
  MarkdownTextPrimitive,
  type MarkdownTextPrimitiveProps,
  memoizeMarkdownComponents,
  useIsMarkdownCodeBlock,
} from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import { type ComponentProps, type FC, memo, useMemo, useRef } from "react";
import type { TextMessagePartProps } from "@assistant-ui/react";
import { CheckIcon, CopyIcon } from "lucide-react";

import { TooltipIconButton } from "./tooltip-icon-button";
import { KnowledgeCitationLink } from "./knowledge-sources";
import { useCopyToClipboard } from "../../../hooks/use-copy-to-clipboard";
import { cn } from "../../../lib/utils";

type MarkdownTextProps = Partial<TextMessagePartProps> & {
  components?: Parameters<typeof memoizeMarkdownComponents>[0];
  componentsByLanguage?: MarkdownTextPrimitiveProps["componentsByLanguage"];
};

const useShallowStable = <T extends Record<string, unknown> | undefined>(value: T): T => {
  const ref = useRef(value);
  if (value !== ref.current) {
    const prev = ref.current;
    const stable =
      value !== undefined &&
      prev !== undefined &&
      Object.keys(prev).length === Object.keys(value).length &&
      Object.keys(value).every((key) => prev[key] === value[key]);
    if (!stable) ref.current = value;
  }
  return ref.current;
};

const MarkdownTextImpl: FC<MarkdownTextProps> = ({ components, componentsByLanguage }) => {
  const stableComponents = useShallowStable(components);
  const stableComponentsByLanguage = useShallowStable(componentsByLanguage);
  const markdownComponents = useMemo(() => {
    if (!stableComponents) return defaultComponents;
    return {
      ...defaultComponents,
      ...memoizeMarkdownComponents(stableComponents),
    };
  }, [stableComponents]);

  return (
    <MarkdownTextPrimitive
      skipHtml
      disallowedElements={["img"]}
      remarkPlugins={[remarkGfm]}
      className="aui-md"
      components={markdownComponents}
      componentsByLanguage={stableComponentsByLanguage}
      defer
    />
  );
};

export const MarkdownText = memo(MarkdownTextImpl);

const CodeHeader: FC<CodeHeaderProps> = ({ language, code }) => {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const onCopy = () => {
    if (!code || isCopied) return;
    copyToClipboard(code);
  };

  return (
    <div className="aui-code-header-root border-border/75 bg-foreground/[0.03] dark:bg-white/[0.04] mt-3.5 flex items-center justify-between rounded-t-xl border border-b-0 px-3.5 py-1.5 text-xs">
      <span className="aui-code-header-language text-muted-foreground font-mono text-[11.5px] font-medium lowercase">
        {language}
      </span>
      <TooltipIconButton tooltip={isCopied ? "已复制" : "复制代码"} onClick={onCopy}>
        {!isCopied && <CopyIcon className="animate-in zoom-in-75 fade-in size-3.5 duration-150" />}
        {isCopied && (
          <CheckIcon className="animate-in zoom-in-50 fade-in size-3.5 duration-200 ease-out" />
        )}
      </TooltipIconButton>
    </div>
  );
};

const MarkdownTable: FC<ComponentProps<"table">> = ({ className, ...props }) => {
  const tableRef = useRef<HTMLTableElement>(null);
  const { isCopied, copyToClipboard } = useCopyToClipboard();

  const onCopyTable = () => {
    const table = tableRef.current;
    if (!table || isCopied) return;
    const rows = Array.from(table.querySelectorAll("tr")).map((row) =>
      Array.from(row.querySelectorAll("th, td"))
        .map((cell) => (cell.textContent ?? "").replace(/\s+/g, " ").trim())
        .join("\t"),
    );
    const tsv = rows.join("\n").trim();
    if (tsv) copyToClipboard(tsv);
  };

  return (
    <div className="aui-md-table-wrapper group/table border-border/75 bg-background dark:bg-card/40 relative my-4 overflow-hidden rounded-xl border">
      <div className="absolute top-1.5 right-1.5 z-10 opacity-0 transition-opacity duration-150 group-hover/table:opacity-100 focus-within:opacity-100">
        <TooltipIconButton
          tooltip={isCopied ? "已复制表格" : "复制表格"}
          aria-label="复制表格"
          onClick={onCopyTable}
          className="border-border/80 bg-background/95 hover:bg-accent text-muted-foreground hover:text-foreground size-7 rounded-lg border shadow-xs backdrop-blur-xs"
        >
          {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
        </TooltipIconButton>
      </div>
      <div className="overflow-x-auto">
        <table
          ref={tableRef}
          className={cn("aui-md-table w-full border-collapse text-[13.5px]", className)}
          {...props}
        />
      </div>
    </div>
  );
};

const defaultComponents = memoizeMarkdownComponents({
  h1: ({ className, ...props }) => (
    <h1
      className={cn(
        "aui-md-h1 mt-6 mb-2.5 scroll-m-20 text-[21px] leading-snug font-semibold tracking-[-0.015em] first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h2: ({ className, ...props }) => (
    <h2
      className={cn(
        "aui-md-h2 mt-5 mb-2 scroll-m-20 text-[17.5px] leading-snug font-semibold tracking-[-0.01em] first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h3: ({ className, ...props }) => (
    <h3
      className={cn(
        "aui-md-h3 mt-4 mb-1.5 scroll-m-20 text-[15.5px] leading-snug font-semibold first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h4: ({ className, ...props }) => (
    <h4
      className={cn(
        "aui-md-h4 mt-3.5 mb-1 scroll-m-20 text-[15px] font-medium first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h5: ({ className, ...props }) => (
    <h5
      className={cn("aui-md-h5 mt-3 mb-1 text-sm font-semibold first:mt-0 last:mb-0", className)}
      {...props}
    />
  ),
  h6: ({ className, ...props }) => (
    <h6
      className={cn("aui-md-h6 mt-3 mb-1 text-sm font-medium first:mt-0 last:mb-0", className)}
      {...props}
    />
  ),
  p: ({ className, ...props }) => (
    <p
      className={cn("aui-md-p my-3 text-[15px] leading-[1.72] first:mt-0 last:mb-0", className)}
      {...props}
    />
  ),
  a: ({ className, ...props }) => (
    <KnowledgeCitationLink
      className={cn(
        "aui-md-a text-primary hover:text-primary/80 underline underline-offset-2",
        className,
      )}
      {...props}
    />
  ),
  blockquote: ({ className, ...props }) => (
    <blockquote
      className={cn(
        "aui-md-blockquote border-border text-muted-foreground my-3.5 border-s-2 ps-4 text-[14.5px]",
        className,
      )}
      {...props}
    />
  ),
  ul: ({ className, ...props }) => (
    <ul
      className={cn(
        "aui-md-ul marker:text-muted-foreground my-3 ms-5 list-disc [&>li]:mt-1.5 [&:has(>li>[data-slot=source])]:ms-0 [&:has(>li>[data-slot=source])]:flex [&:has(>li>[data-slot=source])]:list-none [&:has(>li>[data-slot=source])]:flex-wrap [&:has(>li>[data-slot=source])]:gap-1.5 [&:has(>li>[data-slot=source])>li]:mt-0",
        className,
      )}
      {...props}
    />
  ),
  ol: ({ className, ...props }) => (
    <ol
      className={cn(
        "aui-md-ol marker:text-muted-foreground my-3 ms-5 list-decimal [&>li]:mt-1.5",
        className,
      )}
      {...props}
    />
  ),
  hr: ({ className, ...props }) => (
    <hr className={cn("aui-md-hr border-border my-4", className)} {...props} />
  ),
  table: MarkdownTable,
  th: ({ className, ...props }) => (
    <th
      className={cn(
        "aui-md-th border-border/75 bg-foreground/[0.025] text-foreground/85 dark:bg-white/[0.03] border-b px-3.5 py-2.5 text-start text-[12.5px] font-semibold whitespace-nowrap [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  td: ({ className, ...props }) => (
    <td
      className={cn(
        "aui-md-td border-border/55 text-foreground/90 border-b px-3.5 py-2.5 text-start align-top leading-6 [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  tr: ({ className, ...props }) => (
    <tr
      className={cn(
        "aui-md-tr hover:bg-foreground/[0.018] m-0 p-0 transition-colors last:[&>td]:border-b-0",
        className,
      )}
      {...props}
    />
  ),
  li: ({ className, ...props }) => (
    <li className={cn("aui-md-li text-[15px] leading-[1.7]", className)} {...props} />
  ),
  strong: ({ className, ...props }) => (
    <strong className={cn("aui-md-strong font-semibold", className)} {...props} />
  ),
  sup: ({ className, ...props }) => (
    <sup className={cn("aui-md-sup [&>a]:text-xs [&>a]:no-underline", className)} {...props} />
  ),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        "aui-md-pre border-border/75 bg-foreground/[0.02] dark:bg-white/[0.025] overflow-x-auto rounded-t-none rounded-b-xl border border-t-0 p-3.5 text-[13px] leading-relaxed",
        className,
      )}
      {...props}
    />
  ),
  code: function Code({ className, ...props }) {
    const isCodeBlock = useIsMarkdownCodeBlock();
    return (
      <code
        className={cn(
          !isCodeBlock &&
            "aui-md-inline-code bg-muted rounded-md px-1.5 py-0.5 font-mono text-[0.85em]",
          className,
        )}
        {...props}
      />
    );
  },
  CodeHeader,
});
