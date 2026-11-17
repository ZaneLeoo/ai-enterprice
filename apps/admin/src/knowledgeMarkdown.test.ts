import { describe, expect, it } from "vitest";
import type { components } from "@eap/contracts";
import { draftMarkdown, parseMarkdown } from "./knowledgeMarkdown";

type Draft = components["schemas"]["KnowledgeDraftView"];

const draft: Draft = {
  document_id: "manual",
  document_version: 1,
  revision: 1,
  status: "ready",
  original_filename: "manual.pdf",
  media_type: "application/pdf",
  max_chunk_chars: 800,
  published_version: null,
  error_message: null,
  chunks: [],
  parsed: {
    elements: [
      { id: "heading", kind: "text", content: "## 保养", heading: "保养", pages: [1] },
      { id: "desc", kind: "text", content: "每日检查油位。", heading: "保养", pages: [1] },
      {
        id: "table",
        kind: "table",
        content: "| 项目 | 标准 |\n| --- | --- |\n| 油位 | 1/2以上 |",
        heading: "保养",
        pages: [1],
      },
    ],
  },
};

describe("知识草稿 Markdown 编辑", () => {
  it("删除描述与表格之间的空行后仍能识别表格并保留编辑原文", () => {
    const edited = draftMarkdown(draft).replaceAll("\n\n", "\n");
    const elements = parseMarkdown(edited, draft);
    expect(elements.map((element) => element.kind)).toEqual(["text", "text", "table"]);
    expect(elements[2]?.rows).toEqual([
      ["项目", "标准"],
      ["油位", "1/2以上"],
    ]);
    expect(
      draftMarkdown({ ...draft, parsed: { ...draft.parsed, elements, markdown: edited } }),
    ).toBe(edited);
  });

  it("重新分段时能保留独立图片的原有资产关联", () => {
    const withImage: Draft = {
      ...draft,
      parsed: {
        ...draft.parsed,
        assets: [
          { id: "photo", media_type: "image/png", storage_key: "manual/photo.png", pages: [2] },
        ],
        elements: [
          ...draft.parsed.elements!,
          {
            id: "image",
            kind: "image",
            content: "油位视窗",
            asset_id: "photo",
            heading: "保养",
            pages: [2],
          },
        ],
      },
    };
    const parsed = parseMarkdown(draftMarkdown(withImage), withImage);
    expect(parsed.at(-1)?.asset_id).toBe("photo");
    expect(parsed.at(-1)?.kind).toBe("image");
  });
});
