import type { Attachment, AttachmentAdapter, CompleteAttachment } from "@assistant-ui/react";
import {
  ApiError,
  deleteDraftAttachment,
  errorText,
  uploadAttachment,
  type ChatAttachment,
} from "./api";

export const MAX_ATTACHMENTS_PER_MESSAGE = 6;
export const MAX_IMAGES_PER_MESSAGE = 4;
export const MAX_IMAGE_BYTES = 10_000_000;
export const MAX_DOCUMENT_BYTES = 20_000_000;
export const MAX_TEXT_BYTES = 10_000_000;

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
const DOCUMENT_EXTENSIONS = new Set(["pdf", "docx", "pptx", "xlsx", "csv", "tsv"]);
const TEXT_EXTENSIONS = new Set(["json", "txt", "md", "yaml", "yml", "xml", "log"]);
const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "text/markdown": "md",
  "application/json": "json",
};

export const CHAT_ATTACHMENT_ACCEPT = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
  ".csv",
  ".tsv",
  ".json",
  ".txt",
  ".md",
  ".yaml",
  ".yml",
  ".xml",
  ".log",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "text/csv",
  "text/markdown",
  "application/json",
].join(",");

export function fileExtension(file: { name: string; type?: string | undefined }): string {
  const name = file.name.trim();
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    return name.slice(dot + 1).toLowerCase();
  }
  const mime = (file.type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_TO_EXT[mime] ?? "";
}

export function isImageFile(file: { name: string; type?: string | undefined }): boolean {
  const ext = fileExtension(file);
  if (IMAGE_EXTENSIONS.has(ext)) return true;
  const mime = (file.type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return IMAGE_MIMES.has(mime);
}

export function normalizeUploadFile(file: File): File {
  const trimmed = file.name.trim();
  const ext = fileExtension(file);
  if (trimmed && trimmed.includes(".")) return file;
  const stamp = new Date().toTimeString().slice(0, 8).replaceAll(":", "");
  const fallbackExt = ext || (file.type.startsWith("image/") ? "png" : "txt");
  const base = isImageFile(file) ? `截图-${stamp}` : `附件-${stamp}`;
  return new File([file], `${base}.${fallbackExt}`, {
    type: file.type,
    lastModified: file.lastModified,
  });
}

export function validateAttachmentClient(
  file: File,
  options: {
    currentCount: number;
    currentImageCount: number;
    modelName: string;
    modelVision: boolean;
  },
): string | null {
  if (options.currentCount >= MAX_ATTACHMENTS_PER_MESSAGE) {
    return `单条消息最多附加 ${MAX_ATTACHMENTS_PER_MESSAGE} 个文件。`;
  }
  const ext = fileExtension(file);
  const isImage = isImageFile(file);
  if (
    !ext ||
    (!IMAGE_EXTENSIONS.has(ext) && !DOCUMENT_EXTENSIONS.has(ext) && !TEXT_EXTENSIONS.has(ext))
  ) {
    return `暂不支持 ${ext ? `.${ext}` : "该"} 格式，请上传图片（PNG/JPG/WebP/GIF）或文档表格（PDF/DOCX/XLSX/PPTX/CSV/JSON/TXT/MD）。`;
  }
  if (file.size <= 0) {
    return "不能上传空文件。";
  }
  if (isImage) {
    if (!options.modelVision) {
      const label = options.modelName ? `「${options.modelName}」` : "当前模型";
      return `${label}不支持图片输入，请在输入框右下角切换支持视觉的模型后再上传图片。`;
    }
    if (options.currentImageCount >= MAX_IMAGES_PER_MESSAGE) {
      return `单条消息最多附加 ${MAX_IMAGES_PER_MESSAGE} 张图片。`;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      return `图片「${file.name}」超出 10 MB 大小上限。`;
    }
    return null;
  }
  const limit = DOCUMENT_EXTENSIONS.has(ext) ? MAX_DOCUMENT_BYTES : MAX_TEXT_BYTES;
  if (file.size > limit) {
    return `文件「${file.name}」超出 ${Math.round(limit / 1_000_000)} MB 大小上限。`;
  }
  return null;
}

const attachmentMetaRegistry = new Map<string, ChatAttachment>();

export function rememberAttachmentMeta(item: ChatAttachment, aliasId?: string): void {
  attachmentMetaRegistry.set(item.id, item);
  if (aliasId) {
    attachmentMetaRegistry.set(aliasId, item);
  }
}

export function getAttachmentMeta(id: string): ChatAttachment | undefined {
  return attachmentMetaRegistry.get(id);
}

export function toCompleteAttachment(item: ChatAttachment): CompleteAttachment {
  rememberAttachmentMeta(item);
  const isImage = item.kind === "image";
  const imageUrl = item.content_url ?? item.download_url;
  return {
    id: item.id,
    type: isImage ? "image" : "document",
    name: item.filename,
    contentType: item.mime_type,
    status: { type: "complete" },
    content: isImage
      ? [{ type: "image", image: imageUrl }]
      : [
          {
            type: "file",
            data: item.download_url,
            mimeType: item.mime_type,
            filename: item.filename,
          },
        ],
  };
}

export type ChatAttachmentContext = {
  sessionId: string | null;
  modelName: string;
  modelVision: boolean;
};

export type ChatAttachmentAdapter = AttachmentAdapter & {
  resolveUploaded: (id: string) => ChatAttachment | undefined;
  countPending: () => { total: number; images: number };
  setContext: (next: ChatAttachmentContext) => void;
};

export function createChatAttachmentAdapter(options: {
  getSessionId?: () => string | null;
  getModelInfo?: () => { name: string; vision: boolean };
  onNotice: (message: string) => void;
}): ChatAttachmentAdapter {
  const byLocalId = new Map<string, ChatAttachment>();
  const byServerId = new Map<string, ChatAttachment>();
  const inflight = new Set<string>();
  const inflightImages = new Set<string>();
  let context: ChatAttachmentContext = {
    sessionId: null,
    modelName: "",
    modelVision: false,
  };

  function currentSessionId(): string | null {
    return options.getSessionId ? options.getSessionId() : context.sessionId;
  }

  function currentModelInfo(): { name: string; vision: boolean } {
    return options.getModelInfo
      ? options.getModelInfo()
      : { name: context.modelName, vision: context.modelVision };
  }

  function countPending() {
    let images = inflightImages.size;
    for (const item of byLocalId.values()) {
      if (item.kind === "image") images += 1;
    }
    return { total: byLocalId.size + inflight.size, images };
  }

  return {
    accept: CHAT_ATTACHMENT_ACCEPT,
    resolveUploaded: (id: string) => byServerId.get(id) ?? byLocalId.get(id),
    countPending,
    setContext: (next: ChatAttachmentContext) => {
      context = next;
    },
    async *add({ file }) {
      options.onNotice("");
      const normalized = normalizeUploadFile(file);
      const model = currentModelInfo();
      const counts = countPending();
      const validationError = validateAttachmentClient(normalized, {
        currentCount: counts.total,
        currentImageCount: counts.images,
        modelName: model.name,
        modelVision: model.vision,
      });
      if (validationError) {
        options.onNotice(validationError);
        throw new Error(validationError);
      }

      const localId = crypto.randomUUID();
      const isImage = isImageFile(normalized);
      inflight.add(localId);
      if (isImage) inflightImages.add(localId);

      yield {
        id: localId,
        type: isImage ? "image" : "document",
        name: normalized.name,
        contentType: normalized.type || undefined,
        file: normalized,
        status: { type: "running", reason: "uploading", progress: 0 },
      };

      try {
        const uploaded = await uploadAttachment(normalized, currentSessionId());
        byLocalId.set(localId, uploaded);
        byServerId.set(uploaded.id, uploaded);
        rememberAttachmentMeta(uploaded, localId);
        yield {
          id: localId,
          type: uploaded.kind === "image" ? "image" : "document",
          name: uploaded.filename,
          contentType: uploaded.mime_type,
          file: normalized,
          status: { type: "requires-action", reason: "composer-send" },
        };
      } catch (failure) {
        const msg =
          failure instanceof ApiError
            ? (failure.serverMessage ?? errorText(failure))
            : failure instanceof Error
              ? failure.message
              : "附件上传失败，请重试。";
        options.onNotice(msg);
        yield {
          id: localId,
          type: isImage ? "image" : "document",
          name: normalized.name,
          contentType: normalized.type || undefined,
          file: normalized,
          status: { type: "incomplete", reason: "error", message: msg },
        };
      } finally {
        inflight.delete(localId);
        inflightImages.delete(localId);
      }
    },
    async remove(attachment: Attachment) {
      const uploaded = byLocalId.get(attachment.id) ?? byServerId.get(attachment.id);
      byLocalId.delete(attachment.id);
      if (uploaded) {
        byServerId.delete(uploaded.id);
        await deleteDraftAttachment(uploaded.id).catch(() => undefined);
      }
    },
    async send(attachment) {
      const uploaded = byLocalId.get(attachment.id) ?? byServerId.get(attachment.id);
      if (!uploaded) {
        const msg =
          attachment.status.type === "incomplete" && attachment.status.message
            ? attachment.status.message
            : "存在未上传成功的附件，请先移除后重试。";
        options.onNotice(msg);
        throw new Error(msg);
      }
      if (uploaded.kind === "image") {
        const model = currentModelInfo();
        if (!model.vision) {
          const label = model.name ? `「${model.name}」` : "当前模型";
          const msg = `${label}不支持图片输入，请切换支持视觉的模型或移除图片后再发送。`;
          options.onNotice(msg);
          throw new Error(msg);
        }
      }
      byLocalId.delete(attachment.id);
      return toCompleteAttachment(uploaded);
    },
  };
}
