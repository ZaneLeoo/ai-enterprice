"use client";

import { PDFViewer, type Viewer } from "@embedpdf/viewer-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useThemePreference } from "../../../lib/theme";

export type PdfReadingPosition = { page: number; zoom: number };

export type PdfHighlightBox = {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

type OverlayRect = {
  key: string;
  left: number;
  top: number;
  width: number;
  height: number;
};

type OverlayViewport = {
  left: number;
  top: number;
  width: number;
  height: number;
  rects: OverlayRect[];
};

export function normalizeHighlightBoxesForPage(
  boxes: readonly PdfHighlightBox[] | undefined,
  pageOneBased: number,
): PdfHighlightBox[] {
  if (!boxes?.length || pageOneBased < 1) return [];
  const filtered: PdfHighlightBox[] = [];
  for (const box of boxes) {
    if (box.page !== pageOneBased) continue;
    const x0 = Math.max(0, Math.min(1, box.x0));
    const y0 = Math.max(0, Math.min(1, box.y0));
    const x1 = Math.max(0, Math.min(1, box.x1));
    const y1 = Math.max(0, Math.min(1, box.y1));
    if (x1 > x0 && y1 > y0) {
      filtered.push({ page: pageOneBased, x0, y0, x1, y1 });
    }
  }
  return filtered;
}

export function pagePointsUnionRect(
  boxes: readonly PdfHighlightBox[],
  pageWidthPts: number,
  pageHeightPts: number,
): { x: number; y: number; width: number; height: number } | null {
  if (!boxes.length || pageWidthPts <= 0 || pageHeightPts <= 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const box of boxes) {
    minX = Math.min(minX, box.x0 * pageWidthPts);
    minY = Math.min(minY, box.y0 * pageHeightPts);
    maxX = Math.max(maxX, box.x1 * pageWidthPts);
    maxY = Math.max(maxY, box.y1 * pageHeightPts);
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
  return {
    x: minX,
    y: minY,
    width: Math.max(8, maxX - minX),
    height: Math.max(8, maxY - minY),
  };
}

function resolveStageSurfaceOffset(
  wrapper: HTMLElement,
  hostEl: HTMLElement | null,
  stageWidth: number,
  stageHeight: number,
): { left: number; top: number } {
  const wrapperRect = wrapper.getBoundingClientRect();
  const root: ParentNode | null =
    (hostEl as (HTMLElement & { shadowRoot?: ShadowRoot | null }) | null)?.shadowRoot ?? hostEl;
  if (root) {
    const candidates = root.querySelectorAll<HTMLElement>("div");
    let matched: HTMLElement | null = null;
    for (const el of candidates) {
      if (
        Math.abs(el.clientWidth - stageWidth) <= 2 &&
        Math.abs(el.clientHeight - stageHeight) <= 2
      ) {
        matched = el;
        if (el.style.overflow === "hidden") break;
      }
    }
    if (matched) {
      const stageRect = matched.getBoundingClientRect();
      return {
        left: Math.max(0, Math.round(stageRect.left - wrapperRect.left)),
        top: Math.max(0, Math.round(stageRect.top - wrapperRect.top)),
      };
    }
  }
  return {
    left: Math.max(0, Math.round(wrapper.clientWidth - stageWidth)),
    top: Math.max(0, Math.round(wrapper.clientHeight - stageHeight)),
  };
}

/** EmbedPDF owns page rendering, navigation, text selection and its worker lifetime. */
export default function PdfReader({
  url,
  position,
  targetPage,
  highlights,
  onPosition,
}: {
  url: string;
  position?: PdfReadingPosition | undefined;
  /** Optional 0-based page index override to jump directly on load or prop change. */
  targetPage?: number | undefined;
  /** Optional normalized [0..1] highlight bounding boxes (1-based page numbers). */
  highlights?: readonly PdfHighlightBox[] | undefined;
  onPosition: (value: PdfReadingPosition) => void;
}) {
  const { resolved: resolvedTheme } = useThemePreference();
  const saved = useRef(position);
  const targetPageRef = useRef(targetPage);
  const highlightsRef = useRef(highlights);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const hostElRef = useRef<HTMLElement | null>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const readyRef = useRef(false);
  const notify = useRef(onPosition);
  const [overlay, setOverlay] = useState<OverlayViewport | null>(null);

  useEffect(() => {
    notify.current = onPosition;
  }, [onPosition]);

  const syncOverlay = useCallback(() => {
    const viewer = viewerRef.current;
    const wrapper = wrapperRef.current;
    const boxes = highlightsRef.current;
    if (!readyRef.current || !viewer || !wrapper || !boxes?.length) {
      setOverlay((prev) => (prev === null ? null : null));
      return;
    }
    const stage = viewer.get("stage");
    const stageSize = stage.getViewportSize();
    if (stageSize.width <= 0 || stageSize.height <= 0) {
      setOverlay(null);
      return;
    }
    const offset = resolveStageSurfaceOffset(
      wrapper,
      hostElRef.current,
      stageSize.width,
      stageSize.height,
    );
    const rects: OverlayRect[] = [];
    boxes.forEach((box, idx) => {
      const pageIdx = box.page - 1;
      if (pageIdx < 0 || !stage.isPageVisible(pageIdx)) return;
      const pageBox = stage.getPageBox(pageIdx);
      if (!pageBox || pageBox.transform.viewScale <= 0) return;
      const ptsW = pageBox.transform.contentWidth / pageBox.transform.viewScale;
      const ptsH = pageBox.transform.contentHeight / pageBox.transform.viewScale;
      const pageRect = {
        x: Math.max(0, Math.min(1, box.x0)) * ptsW,
        y: Math.max(0, Math.min(1, box.y0)) * ptsH,
        width: Math.max(4, (Math.min(1, box.x1) - Math.max(0, box.x0)) * ptsW),
        height: Math.max(4, (Math.min(1, box.y1) - Math.max(0, box.y0)) * ptsH),
      };
      const vpRect = stage.pageRectToViewport(pageIdx, pageRect);
      if (!vpRect || vpRect.width <= 0 || vpRect.height <= 0) return;
      rects.push({
        key: `${box.page}-${idx}`,
        left: vpRect.x,
        top: vpRect.y,
        width: vpRect.width,
        height: vpRect.height,
      });
    });
    setOverlay({
      left: offset.left,
      top: offset.top,
      width: stageSize.width,
      height: stageSize.height,
      rects,
    });
  }, []);

  const revealTargetWithHighlights = useCallback(
    (pageIndexZeroBased: number) => {
      const viewer = viewerRef.current;
      if (!readyRef.current || !viewer) return;
      const stage = viewer.get("stage");
      const count = stage.getPageCount();
      if (count <= 0) return;
      const clamped = Math.min(Math.max(0, pageIndexZeroBased), count - 1);
      const pageBoxes = normalizeHighlightBoxesForPage(highlightsRef.current, clamped + 1);
      const pageBox = stage.getPageBox(clamped);
      if (pageBoxes.length > 0 && pageBox && pageBox.transform.viewScale > 0) {
        const ptsW = pageBox.transform.contentWidth / pageBox.transform.viewScale;
        const ptsH = pageBox.transform.contentHeight / pageBox.transform.viewScale;
        const union = pagePointsUnionRect(pageBoxes, ptsW, ptsH);
        if (union) {
          stage.reveal(clamped, {
            rect: union,
            zoom: "keep",
            align: { y: 0.28 },
            behavior: "instant",
          });
          syncOverlay();
          return;
        }
      }
      stage.goToPage(clamped, { behavior: "instant" });
      if (pageBoxes.length > 0 && typeof requestAnimationFrame !== "undefined") {
        requestAnimationFrame(() => {
          const currentViewer = viewerRef.current;
          if (!currentViewer) return;
          const nextStage = currentViewer.get("stage");
          const pb = nextStage.getPageBox(clamped);
          if (pb && pb.transform.viewScale > 0) {
            const union = pagePointsUnionRect(
              pageBoxes,
              pb.transform.contentWidth / pb.transform.viewScale,
              pb.transform.contentHeight / pb.transform.viewScale,
            );
            if (union) {
              nextStage.reveal(clamped, {
                rect: union,
                zoom: "keep",
                align: { y: 0.28 },
                behavior: "instant",
              });
            }
          }
          syncOverlay();
        });
      } else {
        syncOverlay();
      }
    },
    [syncOverlay],
  );

  useEffect(() => {
    targetPageRef.current = targetPage;
    highlightsRef.current = highlights;
    if (!readyRef.current || !viewerRef.current) return;
    if (targetPage !== undefined) {
      revealTargetWithHighlights(targetPage);
    } else {
      syncOverlay();
    }
  }, [targetPage, highlights, revealTargetWithHighlights, syncOverlay]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncOverlay());
    ro.observe(wrapper);
    return () => ro.disconnect();
  }, [syncOverlay]);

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
          revealTargetWithHighlights(targetPageRef.current);
        } else if (saved.current) {
          stage.zoomTo(saved.current.zoom);
          stage.goToPage(saved.current.page);
          syncOverlay();
        } else {
          syncOverlay();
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
        syncOverlay();
      },
    );
    viewer.watch(
      () => viewer.get("stage").getViewportSize(),
      () => {
        if (!restored) return;
        syncOverlay();
      },
    );
  }

  return (
    <div ref={wrapperRef} className="relative flex h-full min-h-0 w-full flex-1 flex-col">
      <PDFViewer
        elementRef={(el) => {
          hostElRef.current = el as unknown as HTMLElement | null;
        }}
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
      {overlay && overlay.rects.length > 0 && (
        <div
          data-slot="pdf-highlight-layer"
          aria-hidden="true"
          className="pointer-events-none absolute z-10 overflow-hidden"
          style={{
            left: overlay.left,
            top: overlay.top,
            width: overlay.width,
            height: overlay.height,
          }}
        >
          {overlay.rects.map((rect) => (
            <div
              key={rect.key}
              data-slot="pdf-highlight-box"
              className="border-primary/80 bg-primary/14 dark:border-blue-400/85 dark:bg-blue-400/18 absolute rounded-[4px] border-2 shadow-[0_0_0_2px_rgba(25,82,230,0.10)]"
              style={{
                left: Math.round(rect.left - 3),
                top: Math.round(rect.top - 3),
                width: Math.round(rect.width + 6),
                height: Math.round(rect.height + 6),
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
