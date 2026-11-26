"use client";

import { PDFViewer, type Viewer } from "@embedpdf/viewer-react";
import { useEffect, useRef } from "react";
import { useThemePreference } from "../../../lib/theme";

export type PdfReadingPosition = { page: number; zoom: number };

/** EmbedPDF owns page rendering, navigation, text selection and its worker lifetime. */
export default function PdfReader({
  url,
  position,
  targetPage,
  onPosition,
}: {
  url: string;
  position?: PdfReadingPosition | undefined;
  /** Optional 0-based page index override to jump directly on load or prop change. */
  targetPage?: number | undefined;
  onPosition: (value: PdfReadingPosition) => void;
}) {
  const { resolved: resolvedTheme } = useThemePreference();
  const saved = useRef(position);
  const targetPageRef = useRef(targetPage);
  const viewerRef = useRef<Viewer | null>(null);
  const readyRef = useRef(false);
  const notify = useRef(onPosition);
  useEffect(() => {
    notify.current = onPosition;
  }, [onPosition]);
  useEffect(() => {
    targetPageRef.current = targetPage;
    if (!readyRef.current || !viewerRef.current || targetPage === undefined) return;
    const stage = viewerRef.current.get("stage");
    const count = stage.getPageCount();
    if (count > 0) {
      const clamped = Math.min(Math.max(0, targetPage), count - 1);
      stage.goToPage(clamped);
    }
  }, [targetPage]);

  function ready(viewer: Viewer) {
    viewerRef.current = viewer;
    let restored = false;
    // Viewer listeners end with the viewer; no document or worker survives unmount.
    viewer.watch(
      () => viewer.get("stage").getPageCount(),
      (count) => {
        if (!count || restored) return;
        restored = true;
        readyRef.current = true;
        const stage = viewer.get("stage");
        if (targetPageRef.current !== undefined) {
          const clamped = Math.min(Math.max(0, targetPageRef.current), count - 1);
          stage.goToPage(clamped);
        } else if (saved.current) {
          stage.zoomTo(saved.current.zoom);
          stage.goToPage(saved.current.page);
        }
      },
      { immediate: true },
    );
    viewer.watch(
      () => viewer.get("stage").getCamera(),
      () => {
        if (!restored) return;
        const stage = viewer.get("stage");
        notify.current({ page: stage.getCurrentPageIndex(), zoom: stage.getZoomLevel() });
      },
    );
  }

  return (
    <PDFViewer
      src={url}
      className="h-full min-h-0 w-full flex-1"
      style={{ display: "block", height: "100%" }}
      locale="zh-CN"
      theme={{
        preference: resolvedTheme,
        tokens: {
          accent: "var(--primary)",
          background: "var(--background)",
          surface: "var(--card)",
          text: "var(--foreground)",
          "text-muted": "var(--muted-foreground)",
          border: "var(--border)",
          canvas: "var(--muted)",
          font: "inherit",
          radius: "8px",
        },
      }}
      readOnly
      features={{
        "documents.open": false,
        "documents.tabs": false,
        "documents.download": false,
        "documents.print": false,
        annotations: false,
        comments: false,
        forms: false,
        signatures: false,
        attachments: false,
        pages: false,
        measurement: false,
        snapshots: false,
        redaction: false,
      }}
      warnBeforeLeaving={false}
      onReady={ready}
    />
  );
}
