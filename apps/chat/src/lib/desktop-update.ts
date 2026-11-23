import type { components } from "@eap/contracts";
import { api } from "@/api";

export type DesktopReleaseInfo = components["schemas"]["DesktopReleaseResponse"];

export type DesktopUpdateStatus = {
  hasUpdate: boolean;
  belowMinimum: boolean;
  currentVersion: string;
  latestVersion: string;
  minVersion: string;
  downloadUrl: string | null;
  releaseNotes: string;
};

function parseSemverParts(raw: string): [number, number, number] {
  const cleaned = raw.trim().replace(/^v/i, "").split("-")[0] ?? "";
  const parts = cleaned.split(".").map((segment) => {
    const num = Number.parseInt(segment, 10);
    return Number.isFinite(num) && num >= 0 ? num : 0;
  });
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/** Compare two semantic versions (major.minor.patch): returns -1, 0, or 1. */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const [aMaj, aMin, aPat] = parseSemverParts(a);
  const [bMaj, bMin, bPat] = parseSemverParts(b);
  if (aMaj !== bMaj) return aMaj < bMaj ? -1 : 1;
  if (aMin !== bMin) return aMin < bMin ? -1 : 1;
  if (aPat !== bPat) return aPat < bPat ? -1 : 1;
  return 0;
}

export function evaluateDesktopUpdate(
  currentVersion: string,
  release: DesktopReleaseInfo,
): DesktopUpdateStatus {
  const normalizedCurrent = currentVersion.trim() || "0.1.0";
  const latestVersion =
    typeof release?.latest_version === "string" && release.latest_version.trim()
      ? release.latest_version.trim()
      : normalizedCurrent;
  const minVersion =
    typeof release?.min_version === "string" && release.min_version.trim()
      ? release.min_version.trim()
      : "0.1.0";
  return {
    hasUpdate: compareSemver(normalizedCurrent, latestVersion) < 0,
    belowMinimum: compareSemver(normalizedCurrent, minVersion) < 0,
    currentVersion: normalizedCurrent,
    latestVersion,
    minVersion,
    downloadUrl: typeof release?.download_url === "string" ? release.download_url : null,
    releaseNotes: typeof release?.release_notes === "string" ? release.release_notes : "",
  };
}

export async function fetchDesktopRelease(): Promise<DesktopReleaseInfo> {
  return api<DesktopReleaseInfo>("/desktop/release", { cache: "no-store" });
}
