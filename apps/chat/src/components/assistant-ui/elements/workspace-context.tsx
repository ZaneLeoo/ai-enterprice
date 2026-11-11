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
import type { GeneratedArtifact, WebSource, WebPreviewContent } from "../../../api";
import { knowledgeSourceOrdinal, knowledgeSourcePath } from "../../../knowledgeSources";
import { webSourceFromPart } from "../../../webSources";
import type { PdfReadingPosition } from "./pdf-reader";

export type PeerSourceItem = {
  href: string;
  title: string;
  ordinal?: number | undefined;
  web?: WebSource | undefined;
};
export type WorkspaceCategory = "files" | "web" | "knowledge";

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
  revision: number;
  sources: readonly PeerSourceItem[];
  artifacts: readonly GeneratedArtifact[];
  webPreviews: ReadonlyMap<string, WebPreviewContent>;
  artifact: GeneratedArtifact | null;
  category: WorkspaceCategory;
  expanded: boolean;
  width: number;
  positions: Map<string, PdfReadingPosition>;
  scrollPositions: Map<string, number>;
  openReference: (href: string, title?: string, peers?: readonly PeerSourceItem[]) => void;
  openArtifact: (artifact: GeneratedArtifact) => void;
  registerArtifact: (key: string, artifact: GeneratedArtifact | null) => void;
  showList: (category: WorkspaceCategory) => void;
  togglePanel: () => void;
  toggleExpanded: () => void;
  closeReference: () => void;
  restoreFocus: () => void;
  setWidth: (width: number) => void;
} | null>(null);

/** Session-scoped resource metadata; every content open still rechecks server permissions. */
export function ReferenceSidebarProvider({ children }: { children: ReactNode }) {
  const messages = useAuiState((state) => state.thread.messages);
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<WorkspaceCategory>("files");
  const [activeHref, setActiveHref] = useState<string | null>(null);
  const [artifact, setArtifact] = useState<GeneratedArtifact | null>(null);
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
  const artifacts = useMemo(
    () => [...new Map(Object.values(registered).map((item) => [item.id, item])).values()],
    [registered],
  );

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
      setActiveHref(target.href);
      setArtifact(null);
      setCategory(target.web ? "web" : "knowledge");
      setRevision((value) => value + 1);
      setOpen(true);
    },
    [sources, rememberOpener],
  );
  const openArtifact = useCallback(
    (value: GeneratedArtifact) => {
      rememberOpener();
      setArtifact(value);
      setCategory("files");
      setRevision((previous) => previous + 1);
      setOpen(true);
    },
    [rememberOpener],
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
  const showList = useCallback((value: WorkspaceCategory) => {
    setCategory(value);
    setArtifact(null);
    setActiveHref(null);
    setOpen(true);
  }, []);
  const closeReference = useCallback(() => {
    setOpen(false);
    setArtifact(null);
    setActiveHref(null);
    setExpanded(false);
  }, []);
  const restoreFocus = useCallback(() => {
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }, []);
  const togglePanel = useCallback(() => {
    if (open) closeReference();
    else {
      rememberOpener();
      setOpen(true);
    }
  }, [open, closeReference, rememberOpener]);
  const toggleExpanded = useCallback(() => setExpanded((value) => !value), []);
  const setWidth = useCallback((value: number) => {
    if (Number.isFinite(value)) setPanelWidth(Math.min(1000, Math.max(320, Math.round(value))));
  }, []);
  const value = useMemo(
    () => ({
      open,
      activeHref,
      revision,
      sources,
      artifacts,
      webPreviews,
      artifact,
      category,
      expanded,
      width,
      positions,
      scrollPositions,
      openReference,
      openArtifact,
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
      revision,
      sources,
      artifacts,
      webPreviews,
      artifact,
      category,
      expanded,
      width,
      positions,
      scrollPositions,
      openReference,
      openArtifact,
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
