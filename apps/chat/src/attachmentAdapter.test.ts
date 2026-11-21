import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createChatAttachmentAdapter,
  toCompleteAttachment,
  validateAttachmentClient,
} from "./attachmentAdapter";
import type { ChatAttachment } from "./api";

const sampleImageAttachment: ChatAttachment = {
  id: "11111111-1111-4111-8111-111111111111",
  filename: "shot.png",
  extension: "png",
  mime_type: "image/png",
  bytes: 2048,
  kind: "image",
  extracted_chars: 0,
  truncated: false,
  page_count: null,
  width: 800,
  height: 600,
  download_url: "/api/v1/attachments/11111111-1111-4111-8111-111111111111/download",
  content_url: "/api/v1/attachments/11111111-1111-4111-8111-111111111111/content",
};

describe("Chat 临时附件校验与适配器", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("纯文本模型拦截图片上传并提示切换视觉模型，文档正常放行", () => {
    const img = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    const blocked = validateAttachmentClient(img, {
      currentCount: 0,
      currentImageCount: 0,
      modelName: "deepseek",
      modelVision: false,
    });
    expect(blocked).toContain("deepseek");
    expect(blocked).toContain("不支持图片输入");

    const allowed = validateAttachmentClient(img, {
      currentCount: 0,
      currentImageCount: 0,
      modelName: "Qwen3-VL",
      modelVision: true,
    });
    expect(allowed).toBeNull();

    const csv = new File(["a,b\n1,2\n"], "sales.csv", { type: "text/csv" });
    expect(
      validateAttachmentClient(csv, {
        currentCount: 0,
        currentImageCount: 0,
        modelName: "deepseek",
        modelVision: false,
      }),
    ).toBeNull();

    const exe = new File(["MZ"], "bad.exe", { type: "application/octet-stream" });
    expect(
      validateAttachmentClient(exe, {
        currentCount: 0,
        currentImageCount: 0,
        modelName: "Qwen3-VL",
        modelVision: true,
      }),
    ).toContain("暂不支持");
  });

  it("toCompleteAttachment 正确转换图片与文档为 assistant-ui CompleteAttachment", () => {
    const imgComplete = toCompleteAttachment(sampleImageAttachment);
    expect(imgComplete.type).toBe("image");
    expect(imgComplete.content).toEqual([
      { type: "image", image: sampleImageAttachment.content_url },
    ]);

    const docComplete = toCompleteAttachment({
      ...sampleImageAttachment,
      id: "22222222-2222-4222-8222-222222222222",
      filename: "report.pdf",
      extension: "pdf",
      mime_type: "application/pdf",
      kind: "document",
      download_url: "/api/v1/attachments/22222222-2222-4222-8222-222222222222/download",
      content_url: "/api/v1/attachments/22222222-2222-4222-8222-222222222222/content",
    });
    expect(docComplete.type).toBe("document");
    expect(docComplete.content[0]).toMatchObject({
      type: "file",
      mimeType: "application/pdf",
      filename: "report.pdf",
    });
  });

  it("适配器在切换回纯文本模型后发送图片时再次拦截，并在移除草稿时调用 DELETE", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify(sampleImageAttachment), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    let vision = true;
    const notices: string[] = [];
    const adapter = createChatAttachmentAdapter({
      getSessionId: () => null,
      getModelInfo: () => ({ name: vision ? "Qwen3-VL" : "deepseek", vision }),
      onNotice: (msg) => notices.push(msg),
    });

    const img = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    const gen = adapter.add({ file: img });
    const yielded: unknown[] = [];
    if (Symbol.asyncIterator in gen) {
      for await (const step of gen) {
        yielded.push(step);
      }
    }
    expect(yielded.length).toBe(2);
    const ready = yielded[1] as Parameters<typeof adapter.send>[0];

    // Switch back to text-only model before sending
    vision = false;
    await expect(adapter.send(ready)).rejects.toThrow("不支持图片输入");
    expect(notices.at(-1)).toContain("deepseek");

    // Remove draft triggers DELETE
    await adapter.remove(ready);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/attachments/${sampleImageAttachment.id}`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
