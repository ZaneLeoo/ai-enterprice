import { fromMarkdown } from "mdast-util-from-markdown";
import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import type { Nodes, RootContent, TableRow } from "mdast";
import type { components } from "@eap/contracts";

type Draft = components["schemas"]["KnowledgeDraftView"];
type Element = components["schemas"]["KnowledgeParsedElement"];

export function draftMarkdown(draft: Draft): string {
  if (draft.parsed.markdown != null) return draft.parsed.markdown;
  return (draft.parsed.elements ?? [])
    .map((element) =>
      element.asset_id ? `![${element.content}](${element.asset_id})` : element.content,
    )
    .join("\n\n");
}

function nodeText(node: Nodes): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  return "children" in node ? node.children.map(nodeText).join("") : "";
}

function tableRow(row: TableRow): string[] {
  return row.children.map((cell) => cell.children.map(nodeText).join(""));
}

export function parseMarkdown(markdown: string, draft: Draft): Element[] {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const elements: Element[] = [];
  const source = draft.parsed.elements ?? [];
  let textPosition = 0;
  let tablePosition = 0;
  let heading = "";

  function append(node: RootContent, offset: number) {
    if (node.type === "table" || node.type === "image") {
      const image = node.type === "image" ? node : undefined;
      const rows = node.type === "table" ? node.children.map(tableRow) : [];
      if (image && !(draft.parsed.assets ?? []).some((asset) => asset.id === image.url)) {
        throw new Error("新增图片请上传源文件后重新解析。");
      }
      const previous = image
        ? source.find((element) => element.asset_id === image.url)
        : source.filter((element) => element.kind === "table")[tablePosition++];
      const content = image
        ? image.alt || "文档图片"
        : markdown.slice(offset, node.position?.end.offset ?? offset);
      if (previous) {
        elements.push({ ...previous, content, rows, heading });
      } else {
        elements.push({
          id: `edited-element-${elements.length}`,
          kind: "table",
          content,
          heading,
          pages: [],
          rows,
          positions: [],
        });
      }
      return;
    }
    const content = markdown.slice(offset, node.position?.end.offset ?? offset).trim();
    if (!content) return;
    if (node.type === "paragraph" && node.children.some((child) => child.type === "image")) {
      throw new Error("图片请保留在独立段落中。");
    }
    if (node.type === "heading") heading = content.replace(/^#+\s*/, "");
    const previous = source.filter((element) => element.kind === "text")[textPosition++];
    elements.push({
      id: previous?.id ?? `edited-element-${elements.length}`,
      kind: "text",
      content,
      heading,
      pages: previous?.pages ?? [],
      asset_id: null,
      positions: previous?.positions ?? [],
      source_ref: previous?.source_ref ?? null,
    });
  }

  for (const node of tree.children) {
    if (
      node.type === "paragraph" &&
      node.children.length === 1 &&
      node.children[0]?.type === "image"
    ) {
      append(node.children[0], node.position?.start.offset ?? 0);
    } else if (node.type !== "html") {
      append(node, node.position?.start.offset ?? 0);
    }
  }
  if (!elements.length || elements.some((element) => !element.content.trim())) {
    throw new Error("请保留有效的标题、正文或表格内容。");
  }
  return elements;
}
