import { useEffect, useState } from "react";
import { fetchDesktopRelease, type DesktopReleaseInfo } from "@/lib/desktop-update";

let cachedRelease: DesktopReleaseInfo | null = null;
let inflightRelease: Promise<DesktopReleaseInfo | null> | null = null;

export function resetDesktopReleaseCacheForTest(): void {
  cachedRelease = null;
  inflightRelease = null;
}

function loadDesktopReleaseOnce(): Promise<DesktopReleaseInfo | null> {
  if (cachedRelease) return Promise.resolve(cachedRelease);
  if (!inflightRelease) {
    inflightRelease = fetchDesktopRelease()
      .then((info) => {
        cachedRelease = info;
        return info;
      })
      .catch(() => null)
      .finally(() => {
        inflightRelease = null;
      });
  }
  return inflightRelease;
}

export function useWebDesktopRelease(enabled: boolean): {
  release: DesktopReleaseInfo | null;
  loading: boolean;
} {
  const [release, setRelease] = useState<DesktopReleaseInfo | null>(() => cachedRelease);
  const [loading, setLoading] = useState<boolean>(() => enabled && cachedRelease === null);

  useEffect(() => {
    if (!enabled || cachedRelease !== null) return;
    let cancelled = false;
    void loadDesktopReleaseOnce().then((info) => {
      if (cancelled) return;
      setRelease(info);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return { release: enabled ? (cachedRelease ?? release) : null, loading: enabled && loading };
}

export function formatInstallerSize(bytes: number | null | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  if (mb >= 10) return `${Math.round(mb)} MB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function resolveDesktopDownloadUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1";
    const parsed = new URL(trimmed, base);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function triggerDirectWindowsDownload(url: string, filename?: string | null): boolean {
  const resolved = resolveDesktopDownloadUrl(url);
  if (!resolved || typeof document === "undefined") return false;
  const anchor = document.createElement("a");
  anchor.href = resolved;
  anchor.download = filename?.trim() || "QiHaoAI-Desktop-win-x64.exe";
  anchor.rel = "noopener noreferrer";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  return true;
}
