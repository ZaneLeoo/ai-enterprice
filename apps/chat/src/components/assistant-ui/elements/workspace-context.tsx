"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAuiState, type SourceMessagePart } from "@assistant-ui/react";
import type {
  GeneratedArtifact,
  WebPreviewContent,
  WebSource,
  WorkspaceFileChange,
} from "../../../api";
import { knowledgeSourceOrdinal, knowledgeSourcePath } from "../../../knowledgeSources";
import { getAttachmentMeta } from "../../../attachmentAdapter";
import { webSourceFromPart } from "../../../webSources";
import type { PdfReadingPosition } from "./pdf-reader";

export type PeerSourceItem = {
  href: string;
  title: string;
  ordinal?: number | undefined;
  web?: WebSource | undefined;
};

export type WorkspaceCategory = "local" | "changes" | "files" | "web" | "knowledge";

export type WorkspaceChangeItem = WorkspaceFileChange & {
  id: string;
};

export type WorkspaceOpenTab = {
  id: string;
  kind: "local" | "change" | "artifact" | "web" | "knowledge";
  title: string;
  badge?: string | undefined;
  target: string;
};

const MAX_OPEN_TABS = 8;

export function formatKnowledgeTabTitle(title: string, ordinal?: number): string {
  if (ordinal === undefined) return title;
  const suffix = ` · #${ordinal + 1}`;
  return title.endsWith(suffix) ? title : `${title}${suffix}`;
}

function upsertTab(tabs: readonly WorkspaceOpenTab[], next: WorkspaceOpenTab): WorkspaceOpenTab[] {
  const filtered = tabs.filter((item) => item.id !== next.id);
  const updated = [...filtered, next];
  return updated.length > MAX_OPEN_TABS ? updated.slice(updated.length - MAX_OPEN_TABS) : updated;
}

export function peersFromParts(parts: readonly { type: string }[]): PeerSourceItem[] {
  const peers = new Map<string, PeerSourceItem>();
  for (const item of parts) {
    if (item.type !== "source") continue;
    const part = item as SourceMessagePart;
    if (part.sourceType !== "url") continue;
    const path = knowledgeSourcePath(part.url);
    const web = webSourceFromPart(part);
    if (path)
      peers.set(path, {
        href: path,
        title: part.title ?? "知识库来源",
        ordinal: knowledgeSourceOrdinal(path),
      });
    else if (web) peers.set(web.url, { href: web.url, title: web.title, web });
  }
  return [...peers.values()];
}

const ReferenceSidebarContext = createContext<{
  open: boolean;
  activeHref: string | null;
  activeLocalPath: string | null;
  activeChangeId: string | null;
  activeTabId: string | null;
  openTabs: readonly WorkspaceOpenTab[];
  revision: number;
  sources: readonly PeerSourceItem[];
  artifacts: readonly GeneratedArtifact[];
  webPreviews: ReadonlyMap<string, WebPreviewContent>;
  workspaceChanges: readonly WorkspaceChangeItem[];
  artifact: GeneratedArtifact | null;
  category: WorkspaceCategory;
  expanded: boolean;
  width: number;
  positions: Map<string, PdfReadingPosition>;
  scrollPositions: Map<string, number>;
  openReference: (href: string, title?: string, peers?: readonly PeerSourceItem[]) => void;
  openArtifact: (artifact: GeneratedArtifact) => void;
  openLocalFile: (relativePath: string) => void;
  openChange: (change: WorkspaceChangeItem) => void;
  activateTab: (tab: WorkspaceOpenTab) => void;
  closeTab: (tabId: string) => void;
  registerArtifact: (key: string, artifact: GeneratedArtifact | null) => void;
  showList: (category: WorkspaceCategory) => void;
  togglePanel: (preferredCategory?: WorkspaceCategory) => void;
  toggleExpanded: () => void;
  closeReference: () => void;
  restoreFocus: () => void;
  setWidth: (width: number) => void;
} | null>(null);

/** Session-scoped resource metadata; every server content open still rechecks server permissions. */
export function ReferenceSidebarProvider({ children }: { children: ReactNode }) {
  const messages = useAuiState((state) => state.thread.messages);
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<WorkspaceCategory>("files");
  const [activeHref, setActiveHref] = useState<string | null>(null);
  const [activeLocalPath, setActiveLocalPath] = useState<string | null>(null);
  const [activeChangeId, setActiveChangeId] = useState<string | null>(null);
  const [artifact, setArtifact] = useState<GeneratedArtifact | null>(null);
  const [openTabs, setOpenTabs] = useState<WorkspaceOpenTab[]>([]);
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [width, setPanelWidth] = useState(560);
  const [extraSources, setExtraSources] = useState<readonly PeerSourceItem[]>([]);
  const [registered, setRegistered] = useState<Record<string, GeneratedArtifact>>({});
  const opener = useRef<HTMLElement | null>(null);
  const positions = useMemo(() => new Map<string, PdfReadingPosition>(), []);
  const scrollPositions = useMemo(() => new Map<string, number>(), []);

  const sources = useMemo(
    () => [
      ...new Map(
        [...messages.flatMap((message) => peersFromParts(message.content)), ...extraSources].map(
          (item) => [item.href, item],
        ),
      ).values(),
    ],
    [messages, extraSources],
  );

  const webPreviews = useMemo(() => {
    const values = new Map<string, WebPreviewContent>();
    for (const message of messages)
      for (const part of message.content) {
        if (part.type !== "tool-call") continue;
        const metadata = part.artifact as { webPreviews?: WebPreviewContent[] } | undefined;
        for (const preview of metadata?.webPreviews ?? []) {
          const previous = values.get(preview.url);
          if (previous?.kind !== "content" || preview.kind === "content")
            values.set(preview.url, preview);
        }
      }
    return values;
  }, [messages]);

  const workspaceChanges = useMemo(() => {
    const items: WorkspaceChangeItem[] = [];
    const seen = new Set<string>();
    for (const message of messages) {
      for (const part of message.content) {
        if (part.type !== "tool-call") continue;
        const metadata = part.artifact as { workspaceChange?: WorkspaceFileChange } | undefined;
        const change = metadata?.workspaceChange;
        if (!change || seen.has(part.toolCallId)) continue;
        seen.add(part.toolCallId);
        items.push({ ...change, id: part.toolCallId });
      }
    }
    return items;
  }, [messages]);

  const artifacts = useMemo(() => {
    const map = new Map<string, GeneratedArtifact>();
    for (const message of messages) {
      if (message.role !== "user" || !message.attachments?.length) continue;
      for (const att of message.attachments) {
        if (!att.id || map.has(att.id)) continue;
        const meta = getAttachmentMeta(att.id);
        const mime = meta?.mime_type || att.contentType || "application/octet-stream";
        const downloadUrl =
          meta?.download_url || `/api/v1/attachments/${encodeURIComponent(att.id)}/download`;
        const contentUrl =
          meta?.content_url ?? `/api/v1/attachments/${encodeURIComponent(att.id)}/content`;
        map.set(att.id, {
          id: att.id,
          filename: meta?.filename || att.name,
          mime_type: mime,
          bytes: meta?.bytes ?? att.file?.size ?? 1,
          version: 1,
          download_url: downloadUrl,
          preview_url: contentUrl,
          thumbnail_url: "",
          source: "attachment",
          content_url: contentUrl,
        });
      }
    }
    for (const item of Object.values(registered)) {
      map.set(item.id, item);
    }
    return [...map.values()];
  }, [messages, registered]);

  const activeTabId = artifact
    ? `artifact:${artifact.id}`
    : activeLocalPath
      ? `local:${activeLocalPath}`
      : activeChangeId
        ? `change:${activeChangeId}`
        : activeHref
          ? `source:${activeHref}`
          : null;

  const rememberOpener = useCallback(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.closest('[data-slot="reference-sidebar"]'))
      opener.current = active;
  }, []);

  const openReference = useCallback(
    (href: string, title?: string, peers?: readonly PeerSourceItem[]) => {
      const path = knowledgeSourcePath(href, window.location.origin);
      const selected =
        peers?.find((item) => item.href === href) ?? sources.find((item) => item.href === href);
      if (!path && !selected?.web) return;
      const target = selected ?? {
        href: path!,
        title: title ?? "知识库来源",
        ordinal: knowledgeSourceOrdinal(path),
      };
      rememberOpener();
      setExtraSources((old) => [
        ...new Map([...old, ...(peers ?? []), target].map((item) => [item.href, item])).values(),
      ]);
      const nextKind = target.web ? "web" : "knowledge";
      setArtifact(null);
      setActiveLocalPath(null);
      setActiveChangeId(null);
      setCategory(nextKind);
      if (target.web) {
        setActiveHref(null);
      } else {
        const ordinal = target.ordinal ?? knowledgeSourceOrdinal(target.href);
        setActiveHref(target.href);
        setOpenTabs((tabs) =>
          upsertTab(tabs, {
            id: `source:${target.href}`,
            kind: nextKind,
            title: formatKnowledgeTabTitle(target.title, ordinal),
            ...(ordinal !== undefined ? { badge: `#${ordinal + 1}` } : {}),
            target: target.href,
          }),
        );
      }
      setRevision((value) => value + 1);
      setOpen(true);
    },
    [sources, rememberOpener],
  );

  const openArtifact = useCallback(
    (value: GeneratedArtifact) => {
      rememberOpener();
      setArtifact(value);
      setActiveHref(null);
      setActiveLocalPath(null);
      setActiveChangeId(null);
      setCategory("files");
      setOpenTabs((tabs) =>
        upsertTab(tabs, {
          id: `artifact:${value.id}`,
          kind: "artifact",
          title: value.filename,
          target: value.id,
        }),
      );
      setRevision((previous) => previous + 1);
      setOpen(true);
    },
    [rememberOpener],
  );

  const openLocalFile = useCallback(
    (relativePath: string) => {
      rememberOpener();
      const label = relativePath.split("/").pop() || relativePath;
      setActiveLocalPath(relativePath);
      setArtifact(null);
      setActiveHref(null);
      setActiveChangeId(null);
      setCategory("local");
      setOpenTabs((tabs) =>
        upsertTab(tabs, {
          id: `local:${relativePath}`,
          kind: "local",
          title: label,
          target: relativePath,
        }),
      );
      setRevision((previous) => previous + 1);
      setOpen(true);
    },
    [rememberOpener],
  );

  const openChange = useCallback(
    (change: WorkspaceChangeItem) => {
      rememberOpener();
      const label = (change.new_path ?? change.path).split("/").pop() || change.path;
      setActiveChangeId(change.id);
      setArtifact(null);
      setActiveHref(null);
      setActiveLocalPath(null);
      setCategory("changes");
      setOpenTabs((tabs) =>
        upsertTab(tabs, {
          id: `change:${change.id}`,
          kind: "change",
          title: `变更 · ${label}`,
          target: change.id,
        }),
      );
      setRevision((previous) => previous + 1);
      setOpen(true);
    },
    [rememberOpener],
  );

  const activateTab = useCallback(
    (tab: WorkspaceOpenTab) => {
      if (tab.kind === "local") {
        openLocalFile(tab.target);
      } else if (tab.kind === "change") {
        const matched = workspaceChanges.find((c) => c.id === tab.target);
        if (matched) openChange(matched);
      } else if (tab.kind === "artifact") {
        const matched = artifacts.find((a) => a.id === tab.target);
        if (matched) openArtifact(matched);
      } else {
        openReference(tab.target, tab.title);
      }
    },
    [artifacts, openArtifact, openChange, openLocalFile, openReference, workspaceChanges],
  );

  const showList = useCallback((value: WorkspaceCategory) => {
    setCategory(value);
    setArtifact(null);
    setActiveHref(null);
    setActiveLocalPath(null);
    setActiveChangeId(null);
    setOpen(true);
  }, []);

  const closeTab = useCallback(
    (tabId: string) => {
      setOpenTabs((tabs) => {
        const idx = tabs.findIndex((t) => t.id === tabId);
        if (idx < 0) return tabs;
        const next = tabs.filter((t) => t.id !== tabId);
        if (activeTabId === tabId) {
          const fallback = next[Math.min(idx, next.length - 1)];
          if (fallback) {
            queueMicrotask(() => activateTab(fallback));
          } else {
            setArtifact(null);
            setActiveHref(null);
            setActiveLocalPath(null);
            setActiveChangeId(null);
          }
        }
        return next;
      });
    },
    [activeTabId, activateTab],
  );

  const registerArtifact = useCallback((key: string, value: GeneratedArtifact | null) => {
    setRegistered((old) => {
      if (value && JSON.stringify(old[key]) === JSON.stringify(value)) return old;
      if (!value && !old[key]) return old;
      const next = { ...old };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
  }, []);

  const closeReference = useCallback(() => {
    setOpen(false);
    setArtifact(null);
    setActiveHref(null);
    setActiveLocalPath(null);
    setActiveChangeId(null);
    setOpenTabs([]);
    setExpanded(false);
  }, []);

  const restoreFocus = useCallback(() => {
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }, []);

  const togglePanel = useCallback(
    (preferredCategory?: WorkspaceCategory) => {
      if (open) closeReference();
      else {
        rememberOpener();
        if (preferredCategory) setCategory(preferredCategory);
        setOpen(true);
      }
    },
    [open, closeReference, rememberOpener],
  );

  const toggleExpanded = useCallback(() => setExpanded((value) => !value), []);
  const setWidth = useCallback((value: number) => {
    if (Number.isFinite(value)) setPanelWidth(Math.min(1000, Math.max(320, Math.round(value))));
  }, []);

  const value = useMemo(
    () => ({
      open,
      activeHref,
      activeLocalPath,
      activeChangeId,
      activeTabId,
      openTabs,
      revision,
      sources,
      artifacts,
      webPreviews,
      workspaceChanges,
      artifact,
      category,
      expanded,
      width,
      positions,
      scrollPositions,
      openReference,
      openArtifact,
      openLocalFile,
      openChange,
      activateTab,
      closeTab,
      registerArtifact,
      showList,
      togglePanel,
      toggleExpanded,
      closeReference,
      restoreFocus,
      setWidth,
    }),
    [
      open,
      activeHref,
      activeLocalPath,
      activeChangeId,
      activeTabId,
      openTabs,
      revision,
      sources,
      artifacts,
      webPreviews,
      workspaceChanges,
      artifact,
      category,
      expanded,
      width,
      positions,
      scrollPositions,
      openReference,
      openArtifact,
      openLocalFile,
      openChange,
      activateTab,
      closeTab,
      registerArtifact,
      showList,
      togglePanel,
      toggleExpanded,
      closeReference,
      restoreFocus,
      setWidth,
    ],
  );

  return (
    <ReferenceSidebarContext.Provider value={value}>{children}</ReferenceSidebarContext.Provider>
  );
}

export function useReferenceSidebar() {
  return useContext(ReferenceSidebarContext);
}
