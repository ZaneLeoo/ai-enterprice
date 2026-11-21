"use client";

import { useAui, useAuiState } from "@assistant-ui/react";
import { useAttachmentSrc } from "../../../hooks/use-attachment-src";

export function useAttachmentState() {
  const aui = useAui();
  const isComposer = aui.attachment.source !== "message";
  const src = useAttachmentSrc();

  const id = useAuiState((s) => s.attachment.id);
  const isImage = useAuiState((s) => s.attachment.type === "image");
  const name = useAuiState((s) => s.attachment.name);
  const contentType = useAuiState((s) => s.attachment.contentType);
  const fileSize = useAuiState((s) => s.attachment.file?.size);
  const fileDownloadUrl = useAuiState((s) => {
    const filePart = s.attachment.content?.find((part) => part.type === "file");
    return filePart?.type === "file" ? filePart.data : undefined;
  });
  const typeLabel = useAuiState((s) => {
    const type = s.attachment.type;
    switch (type) {
      case "image":
        return "图片";
      case "document":
        return "文档";
      case "file":
        return "文件";
      default:
        return type;
    }
  });

  // An attachment on a submission is still being prepared, whether or not the
  // adapter reports progress while it uploads.
  const uploadState = useAuiState((s) =>
    s.attachment.status.type === "incomplete" && s.attachment.status.reason === "error"
      ? "error"
      : s.attachment.status.type === "running" ||
          (s.optional.message?.submission !== undefined && s.attachment.status.type !== "complete")
        ? "uploading"
        : undefined,
  );
  const isUploading = uploadState === "uploading";
  const isError = uploadState === "error";

  const errorMessage = useAuiState((s) =>
    s.attachment.status.type === "incomplete" && s.attachment.status.reason === "error"
      ? (s.attachment.status.message ?? "上传失败")
      : undefined,
  );

  return {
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
  };
}
