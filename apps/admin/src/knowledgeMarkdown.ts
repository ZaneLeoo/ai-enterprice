import { fromMarkdown } from "mdast-util-from-markdown";
import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import type { Image, Nodes, RootContent, TableRow } from "mdast";
import type { components } from "@eap/contracts";

type Draft = components["schemas"]["KnowledgeDraftView"];
type Element = components["schemas"]["KnowledgeParsedElement"];

export function imageMarkdown(description: string, assetId: string): string {
  const escaped = description.replace(/[&<>[\]\\\r\n]/g, (char) => `&#${char.charCodeAt(0)};`);
  return `![${escaped}](${assetId})`;
}

export function markdownImages(markdown: string): Image[] {
  const tree = fromMarkdown(markdown);
  return tree.children.flatMap((node) =>
    node.type === "paragraph" ? node.children.filter((child) => child.type === "image") : [],
  );
}

export function updateImageDescription(markdown: string, assetId: string, description: string) {
  let result = markdown;
  for (const image of markdownImages(markdown).reverse()) {
    if (image.url !== assetId || !image.position) continue;
    result =
      result.slice(0, image.position.start.offset) +
      imageMarkdown(description, assetId) +
      result.slice(image.position.end.offset);
  }
  return result;
}

export function imageDescriptionText(markdown: string): string {
  let text = markdown;
  for (const image of markdownImages(markdown).reverse()) {
    if (!image.position) continue;
    text =
      text.slice(0, image.position.start.offset) +
      (image.alt ?? "") +
      text.slice(image.position.end.offset);
  }
  return text;
}

export function adminAssetUrls(urls: readonly string[]): string[] {
  return urls
    .filter((url) =>
      /^\/api\/v1\/(?:admin\/)?knowledge-bases\/[\w-]+\/documents\/[\w-]+\/versions\/\d+\/assets\/[\w-]+(?:\?published=true)?$/.test(
        url,
      ),
    )
    .map((url) =>
      url.startsWith("/api/v1/knowledge-bases/")
        ? url.replace("/api/v1/knowledge-bases/", "/api/v1/admin/knowledge-bases/") +
          (url.includes("?") ? "" : "?published=true")
        : url,
    );
}

export function draftMarkdown(draft: Draft): string {
  if (draft.parsed.markdown != null) return draft.parsed.markdown;
  return (draft.parsed.elements ?? [])
    .map((element) =>
      element.asset_id ? imageMarkdown(element.content, element.asset_id) : element.content,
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

export function parseMarkdown(
  markdown: string,
  draft: Draft,
): { markdown: string; elements: Element[] } {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const elements: Element[] = [];
  const source = draft.parsed.elements ?? [];
  let textPosition = 0;
  let tablePosition = 0;
  let heading = "";
  const images: Image[] = [];

  function appendText(content: string, isHeading = false) {
    if (!content) return;
    if (isHeading) heading = content.replace(/^#+\s*/, "");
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
          kind: image ? "image" : "table",
          content,
          heading,
          pages: image
            ? (draft.parsed.assets?.find((asset) => asset.id === image.url)?.pages ?? [])
            : [],
          asset_id: image?.url ?? null,
          rows,
          positions: [],
        });
      }
      if (image) images.push(image);
      return;
    }
    appendText(
      markdown.slice(offset, node.position?.end.offset ?? offset).trim(),
      node.type === "heading",
    );
  }

  for (const node of tree.children) {
    if (node.type === "paragraph" && node.children.some((child) => child.type === "image")) {
      let cursor = node.position?.start.offset ?? 0;
      for (const child of node.children) {
        if (child.type !== "image" || !child.position) continue;
        const start = child.position.start.offset ?? cursor;
        appendText(markdown.slice(cursor, start).trim());
        append(child, start);
        cursor = child.position.end.offset ?? start;
      }
      appendText(markdown.slice(cursor, node.position?.end.offset ?? cursor).trim());
    } else if (node.type !== "html") {
      append(node, node.position?.start.offset ?? 0);
    }
  }
  if (!elements.length || elements.some((element) => !element.content.trim())) {
    throw new Error("请保留有效的标题、正文或表格内容。");
  }
  let normalized = markdown;
  for (const image of images.reverse()) {
    if (!image.position) continue;
    normalized =
      normalized.slice(0, image.position.start.offset) +
      imageMarkdown(image.alt || "文档图片", image.url) +
      normalized.slice(image.position.end.offset);
  }
  return { markdown: normalized, elements };
}
