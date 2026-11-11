import type { SourceMessagePart } from "@assistant-ui/react";
import type { WebPreviewContent, WebSource } from "./api";

/** Web citations never become authenticated API requests or executable links. */
export function webUrl(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > 8192 ||
    [...value].some(
      (char) => /[\s\\]/u.test(char) || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  )
    return undefined;
  try {
    const url = new URL(value);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    )
      return undefined;
    return value;
  } catch {
    return undefined;
  }
}

export function webSources(value: unknown): WebSource[] {
  if (!Array.isArray(value)) return [];
  const byUrl = new Map<string, WebSource>();
  for (const raw of value.slice(0, 20)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const url = webUrl(item.url);
    if (
      item.source_type !== "url" ||
      typeof item.citation_id !== "string" ||
      !/^WEB:[a-f0-9]{24}$/.test(item.citation_id) ||
      !url ||
      typeof item.title !== "string" ||
      !item.title.trim()
    )
      continue;
    const siteIcon = webUrl(item.site_icon);
    byUrl.set(url, {
      source_type: "url",
      citation_id: item.citation_id,
      url,
      title: item.title.slice(0, 300),
      ...(typeof item.site_name === "string" ? { site_name: item.site_name.slice(0, 200) } : {}),
      ...(typeof item.published_at === "string"
        ? { published_at: item.published_at.slice(0, 200) }
        : {}),
      ...(siteIcon ? { site_icon: siteIcon } : {}),
    });
  }
  return [...byUrl.values()];
}

export function webSourcePart(source: WebSource): SourceMessagePart {
  return {
    type: "source",
    sourceType: "url",
    id: source.url,
    url: source.url,
    title: source.title,
    providerMetadata: { eap: { ...source } },
  };
}

/** Only bounded text returned with this tool's own citations may enter the inspector. */
export function webPreviews(value: unknown, sources: unknown): WebPreviewContent[] {
  if (!Array.isArray(value)) return [];
  const sourceUrls = new Set(webSources(sources).map((source) => source.url));
  const byUrl = new Map<string, WebPreviewContent>();
  for (const raw of value.slice(0, 20)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const url = webUrl(item.url);
    if (
      !url ||
      !sourceUrls.has(url) ||
      typeof item.title !== "string" ||
      !item.title.trim() ||
      typeof item.content !== "string" ||
      typeof item.truncated !== "boolean" ||
      (item.kind !== "snippet" && item.kind !== "content")
    )
      continue;
    byUrl.set(url, {
      url,
      title: item.title.slice(0, 300),
      content: item.content.slice(0, 20000),
      truncated: item.truncated || item.content.length > 20000,
      kind: item.kind,
    });
  }
  return [...byUrl.values()];
}

export function webSourceFromPart(part: SourceMessagePart): WebSource | undefined {
  if (part.sourceType !== "url") return undefined;
  const source = webSources([part.providerMetadata?.eap])[0];
  return source?.url === part.url ? source : undefined;
}
