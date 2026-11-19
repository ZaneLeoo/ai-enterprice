import type { KnowledgeSource } from "./api";

const sourcePath = /^\/api\/v1\/knowledge-bases\/[A-Za-z0-9_-]+\/sources\/[A-Za-z0-9_-]+\/[0-9]+$/;
const sourceOrdinalMatch =
  /^\/api\/v1\/knowledge-bases\/[A-Za-z0-9_-]+\/sources\/[A-Za-z0-9_-]+\/([0-9]+)$/;
const assetPath =
  /^\/api\/v1\/knowledge-bases\/[A-Za-z0-9_-]+\/documents\/[A-Za-z0-9_-]+\/versions\/[1-9][0-9]*\/assets\/[A-Za-z0-9_-]+$/;

/** Image previews load only the authenticated local knowledge asset endpoint. */
export function knowledgeAssetPath(href: string | undefined, origin?: string) {
  if (!href) return undefined;
  if (assetPath.test(href)) return href;
  if (origin && href.startsWith(`${origin}/`)) {
    const path = href.slice(origin.length);
    if (assetPath.test(path)) return path;
  }
  return undefined;
}

/** Accept only local source detail endpoints, never model-selected external APIs. */
export function knowledgeSourcePath(href: string | undefined, origin?: string) {
  if (!href) return undefined;
  if (sourcePath.test(href)) return href;
  if (!origin) return undefined;
  try {
    const url = new URL(href);
    if (
      url.origin === origin &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      sourcePath.test(url.pathname)
    )
      return url.pathname;
  } catch {
    // Ordinary Markdown links remain ordinary links.
  }
  return undefined;
}

export function knowledgeSourceOrdinal(
  href: string | undefined,
  origin?: string,
): number | undefined {
  const path = knowledgeSourcePath(href, origin);
  if (!path) return undefined;
  const match = sourceOrdinalMatch.exec(path);
  if (!match?.[1]) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

export function knowledgeSources(value: unknown): KnowledgeSource[] {
  if (!Array.isArray(value)) return [];
  const byUrl = new Map<string, KnowledgeSource>();
  for (const item of value.slice(0, 20)) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.url !== "string" ||
      !knowledgeSourcePath(item.url) ||
      typeof item.citation_id !== "string" ||
      !item.citation_id ||
      typeof item.document_title !== "string" ||
      !item.document_title
    )
      continue;
    byUrl.set(item.url, item as KnowledgeSource);
  }
  return [...byUrl.values()];
}
