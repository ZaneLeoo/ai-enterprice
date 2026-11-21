"use client";

import { type PropsWithChildren, useState, type FC, isValidElement } from "react";
import { XIcon, PlusIcon, FileText, Loader2Icon, AlertCircleIcon } from "lucide-react";
import { AttachmentPrimitive, ComposerPrimitive, MessagePrimitive } from "@assistant-ui/react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../ui/tooltip";
import { Dialog, DialogTitle, DialogContent, DialogTrigger } from "../../ui/dialog";
import { Avatar, AvatarImage, AvatarFallback } from "../../ui/avatar";
import { File as FileCard, formatFileSize } from "./file";
import { TooltipIconButton } from "./tooltip-icon-button";
import { useAttachmentState } from "./attachment-state";
import { useReferenceSidebar } from "./workspace-context";
import { getAttachmentMeta } from "../../../attachmentAdapter";
import { cn } from "../../../lib/utils";

type AttachmentPreviewProps = {
  src: string;
  name: string;
};

const AttachmentPreview: FC<AttachmentPreviewProps> = ({ src, name }) => {
  const [isLoaded, setIsLoaded] = useState(false);
  return (
    <img
      src={src}
      alt={`预览 ${name}`}
      className={cn(
        "block h-auto max-h-[80vh] w-auto max-w-full rounded-sm object-contain transition-opacity duration-300 motion-reduce:transition-none",
        isLoaded
          ? "aui-attachment-preview-image-loaded opacity-100"
          : "aui-attachment-preview-image-loading opacity-0",
      )}
      onLoad={() => setIsLoaded(true)}
    />
  );
};

type AttachmentPreviewDialogProps = PropsWithChildren<{
  src: string | undefined;
  name: string;
}>;

const AttachmentPreviewDialog: FC<AttachmentPreviewDialogProps> = ({ children, src, name }) => {
  if (!src) return children;

  return (
    <Dialog>
      <DialogTrigger className="aui-attachment-preview-trigger cursor-zoom-in" asChild>
        {isValidElement(children) ? children : <button type="button">{children}</button>}
      </DialogTrigger>
      <DialogContent className="aui-attachment-preview-dialog-content [&>button]:bg-foreground/60 [&>button]:hover:bg-foreground/80 [&_svg]:text-background p-2 sm:max-w-3xl [&>button]:rounded-full [&>button]:p-1 [&>button]:opacity-100 [&>button]:ring-0!">
        <DialogTitle className="aui-sr-only sr-only">预览 {name}</DialogTitle>
        <div className="aui-attachment-preview bg-background relative mx-auto flex max-h-[80dvh] w-full items-center justify-center overflow-hidden rounded-sm">
          <AttachmentPreview src={src} name={name} />
        </div>
      </DialogContent>
    </Dialog>
  );
};

const AttachmentThumb: FC<{ src: string | undefined }> = ({ src }) => {
  return (
    <Avatar className="aui-attachment-tile-avatar h-full w-full rounded-none">
      <AvatarImage
        src={src}
        alt=""
        className="aui-attachment-tile-image rounded-none object-cover"
      />
      <AvatarFallback>
        <FileText className="aui-attachment-tile-fallback-icon text-muted-foreground/80 size-6 stroke-[1.5]" />
      </AvatarFallback>
    </Avatar>
  );
};

function fileExtensionLabel(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    return name.slice(dot + 1).toUpperCase();
  }
  return "文件";
}

const AttachmentUI: FC = () => {
  const {
    id,
    isComposer,
    src,
    isImage,
    name,
    contentType,
    fileSize,
    fileDownloadUrl,
    typeLabel,
    isUploading,
    isError,
    errorMessage,
  } = useAttachmentState();
  const sidebar = useReferenceSidebar();
  const meta = id ? getAttachmentMeta(id) : undefined;
  const resolvedBytes = fileSize ?? meta?.bytes;
  const embeddedImageCount = meta?.embedded_image_count ?? 0;
  const isScannedPdf = Boolean(meta?.is_scanned_pdf);
  const visualBadge = isScannedPdf
    ? `扫描件 ${meta?.scanned_page_count || meta?.page_count || embeddedImageCount} 页`
    : embeddedImageCount > 0
      ? `含 ${embeddedImageCount} 图`
      : null;

  const canPreviewDocInSidebar = !isImage && !isComposer && Boolean(sidebar) && Boolean(id);

  function openInSidebar() {
    if (!canPreviewDocInSidebar || !sidebar) return;
    const mime = meta?.mime_type || contentType || "application/octet-stream";
    const downloadUrl =
      meta?.download_url ||
      fileDownloadUrl ||
      `/api/v1/attachments/${encodeURIComponent(id)}/download`;
    const contentUrl = meta?.content_url ?? `/api/v1/attachments/${encodeURIComponent(id)}/content`;
    sidebar.openArtifact({
      id,
      filename: meta?.filename || name,
      mime_type: mime,
      bytes: resolvedBytes ?? 1,
      version: 1,
      download_url: downloadUrl,
      preview_url: contentUrl,
      thumbnail_url: "",
      source: "attachment",
      content_url: contentUrl,
    });
  }

  return (
    <TooltipProvider>
      <Tooltip>
        <AttachmentPrimitive.Root
          className={cn(
            "aui-attachment-root relative shrink-0",
            isComposer && "animate-in fade-in-0 zoom-in-95 duration-200 motion-reduce:animate-none",
            isImage && !isComposer && "aui-attachment-root-message only:*:first:size-24",
          )}
        >
          {isImage ? (
            <AttachmentPreviewDialog src={src} name={name}>
              <TooltipTrigger asChild>
                <div
                  className={cn(
                    "aui-attachment-tile bg-muted hover:after:bg-foreground/10 focus-visible:ring-ring/50 relative size-14 overflow-hidden rounded-[calc(var(--composer-radius,1rem)-var(--composer-padding,8px))] transition-transform outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-black/10 after:transition-colors after:ring-inset focus-visible:ring-1 motion-reduce:transition-none dark:after:ring-white/10",
                    src ? "cursor-zoom-in active:scale-[0.96]" : "cursor-default",
                    isError && "after:ring-destructive/60 dark:after:ring-destructive/60",
                  )}
                  role={src ? "button" : "group"}
                  tabIndex={0}
                  onKeyDown={
                    src
                      ? (e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.currentTarget.click();
                          } else if (e.key === " ") {
                            e.preventDefault();
                          }
                        }
                      : undefined
                  }
                  onKeyUp={
                    src
                      ? (e) => {
                          if (e.key === " ") e.currentTarget.click();
                        }
                      : undefined
                  }
                  aria-label={`${src ? `预览 ${name}` : `${typeLabel}附件 ${name}`}${
                    isError ? "，上传失败" : isUploading ? "，上传中" : ""
                  }`}
                >
                  <AttachmentThumb src={src} />
                  {isUploading && (
                    <div
                      aria-hidden="true"
                      className="aui-attachment-tile-uploading bg-background/60 animate-in fade-in-0 absolute inset-0 flex items-center justify-center backdrop-blur-[2px] motion-reduce:animate-none"
                    >
                      <Loader2Icon className="text-muted-foreground size-4 animate-spin" />
                    </div>
                  )}
                  {isError && (
                    <div
                      aria-hidden="true"
                      className="aui-attachment-tile-error bg-background/70 animate-in fade-in-0 absolute inset-0 flex items-center justify-center backdrop-blur-[2px] motion-reduce:animate-none"
                    >
                      <AlertCircleIcon className="text-destructive size-4" />
                    </div>
                  )}
                </div>
              </TooltipTrigger>
            </AttachmentPreviewDialog>
          ) : (
            <TooltipTrigger asChild>
              <div
                className={cn(
                  "aui-attachment-tile bg-background/90 focus-visible:ring-ring/50 relative flex h-14 max-w-56 min-w-36 items-center gap-2.5 overflow-hidden rounded-[calc(var(--composer-radius,1rem)-var(--composer-padding,8px))] border px-2.5 transition-colors outline-none focus-visible:ring-1 motion-reduce:transition-none",
                  isComposer && "pe-7",
                  canPreviewDocInSidebar ? "hover:bg-accent/60 cursor-pointer" : "cursor-default",
                  isError && "border-destructive/60",
                )}
                role={canPreviewDocInSidebar ? "button" : "group"}
                tabIndex={0}
                onClick={canPreviewDocInSidebar ? openInSidebar : undefined}
                onKeyDown={
                  canPreviewDocInSidebar
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openInSidebar();
                        }
                      }
                    : undefined
                }
                aria-label={`${canPreviewDocInSidebar ? `预览 ${name}` : `${typeLabel}附件 ${name}`}${
                  isError ? "，上传失败" : isUploading ? "，上传中" : ""
                }`}
              >
                <FileCard.Icon
                  mimeType={contentType ?? "application/octet-stream"}
                  className="size-8 shrink-0 [&_svg]:size-4"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-foreground truncate text-xs font-medium">{name}</p>
                  <p className="text-muted-foreground truncate text-[11px]">
                    {isUploading
                      ? "上传并解析中…"
                      : isError
                        ? "上传失败"
                        : [
                            fileExtensionLabel(name),
                            resolvedBytes ? formatFileSize(resolvedBytes) : null,
                            visualBadge,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                  </p>
                </div>
                {isUploading && (
                  <Loader2Icon
                    aria-hidden="true"
                    className="text-muted-foreground size-3.5 shrink-0 animate-spin"
                  />
                )}
                {isError && (
                  <AlertCircleIcon
                    aria-hidden="true"
                    className="text-destructive size-3.5 shrink-0"
                  />
                )}
              </div>
            </TooltipTrigger>
          )}
          {isComposer && <AttachmentRemove name={name} />}
        </AttachmentPrimitive.Root>
        <TooltipContent side="top" className="max-w-xs">
          <AttachmentPrimitive.Name />
          {visualBadge && !isError && (
            <p className="text-muted-foreground mt-1 text-xs">
              {isScannedPdf
                ? `纯扫描件（${meta?.scanned_page_count || embeddedImageCount} 页），发送时自动由视觉模型逐页直读`
                : `已提取 ${embeddedImageCount} 张文档内嵌图片，发送时自动由视觉模型解析回填`}
            </p>
          )}
          {errorMessage && <p className="aui-attachment-error-message mt-1">{errorMessage}</p>}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};

const AttachmentRemove: FC<{ name: string }> = ({ name }) => {
  return (
    <AttachmentPrimitive.Remove asChild>
      <TooltipIconButton
        tooltip={`移除 ${name}`}
        className="aui-attachment-tile-remove absolute end-1 top-1 size-5 rounded-full bg-black/50! text-white after:absolute after:-inset-1.5 hover:bg-black/70! hover:text-white! active:scale-[0.96] motion-reduce:transition-none"
        side="top"
      >
        <XIcon className="aui-attachment-remove-icon size-3 stroke-[2.5]" />
      </TooltipIconButton>
    </AttachmentPrimitive.Remove>
  );
};

export const UserMessageAttachments: FC = () => {
  return (
    <div className="aui-user-message-attachments-end col-span-full col-start-1 row-start-1 flex w-full flex-row flex-wrap justify-end gap-2 empty:hidden">
      <MessagePrimitive.Attachments>{() => <AttachmentUI />}</MessagePrimitive.Attachments>
    </div>
  );
};

export const ComposerAttachments: FC = () => {
  return (
    <div className="aui-composer-attachments flex w-full flex-row items-center gap-2 overflow-x-auto empty:hidden">
      <ComposerPrimitive.Attachments>{() => <AttachmentUI />}</ComposerPrimitive.Attachments>
    </div>
  );
};

export const ComposerAddAttachment: FC = () => {
  return (
    <ComposerPrimitive.AddAttachment asChild>
      <TooltipIconButton
        tooltip="添加附件（支持图片粘贴与文档）"
        side="bottom"
        variant="ghost"
        size="icon"
        className="aui-composer-add-attachment text-muted-foreground hover:text-foreground hover:bg-muted-foreground/15 dark:border-muted-foreground/15 dark:hover:bg-muted-foreground/30 size-7 rounded-full active:scale-[0.96] motion-reduce:transition-none"
        aria-label="添加附件"
      >
        <PlusIcon className="aui-attachment-add-icon size-4" />
      </TooltipIconButton>
    </ComposerPrimitive.AddAttachment>
  );
};
