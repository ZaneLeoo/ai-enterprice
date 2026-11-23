import { describe, expect, it } from "vitest";
import { compareSemver, evaluateDesktopUpdate, type DesktopReleaseInfo } from "./desktop-update";

describe("compareSemver", () => {
  it("compares basic semantic versions", () => {
    expect(compareSemver("0.1.0", "0.2.0")).toBe(-1);
    expect(compareSemver("0.2.0", "0.1.0")).toBe(1);
    expect(compareSemver("0.2.0", "0.2.0")).toBe(0);
  });

  it("normalizes leading v prefix and whitespace", () => {
    expect(compareSemver("0.2.0", "v0.2.0")).toBe(0);
    expect(compareSemver(" V0.2.0 ", "0.2.0")).toBe(0);
  });

  it("compares multi-digit segments numerically rather than lexicographically", () => {
    expect(compareSemver("0.10.0", "0.2.0")).toBe(1);
    expect(compareSemver("0.2.0", "0.10.0")).toBe(-1);
    expect(compareSemver("1.0.0", "0.9.9")).toBe(1);
  });

  it("strips prerelease suffixes when comparing major.minor.patch", () => {
    expect(compareSemver("0.2.0-beta.1", "0.2.0")).toBe(0);
    expect(compareSemver("0.2.0-beta.1", "0.1.9")).toBe(1);
    expect(compareSemver("0.2.0-beta.1", "0.2.1")).toBe(-1);
  });
});

describe("evaluateDesktopUpdate", () => {
  const baseRelease: DesktopReleaseInfo = {
    latest_version: "0.2.0",
    min_version: "0.1.0",
    download_url: "https://intranet.example/QiHaoAI-Desktop-0.2.0-win-x64.exe",
    release_notes: "新增深色模式与项目文件夹",
    platform: "win32",
  };

  it("reports hasUpdate=true when a newer version is available", () => {
    const status = evaluateDesktopUpdate("0.1.0", baseRelease);
    expect(status).toEqual({
      hasUpdate: true,
      belowMinimum: false,
      currentVersion: "0.1.0",
      latestVersion: "0.2.0",
      minVersion: "0.1.0",
      downloadUrl: "https://intranet.example/QiHaoAI-Desktop-0.2.0-win-x64.exe",
      releaseNotes: "新增深色模式与项目文件夹",
    });
  });

  it("reports hasUpdate=false when already on the latest version", () => {
    const status = evaluateDesktopUpdate("0.2.0", baseRelease);
    expect(status.hasUpdate).toBe(false);
    expect(status.belowMinimum).toBe(false);
    expect(status.currentVersion).toBe("0.2.0");
    expect(status.latestVersion).toBe("0.2.0");
  });

  it("reports belowMinimum=true when current version is lower than min_version", () => {
    const status = evaluateDesktopUpdate("0.0.9", {
      ...baseRelease,
      min_version: "0.1.0",
      download_url: null,
    });
    expect(status.hasUpdate).toBe(true);
    expect(status.belowMinimum).toBe(true);
    expect(status.downloadUrl).toBeNull();
  });

  it("handles malformed release payloads gracefully without throwing", () => {
    const status = evaluateDesktopUpdate("0.2.0", [] as unknown as DesktopReleaseInfo);
    expect(status).toEqual({
      hasUpdate: false,
      belowMinimum: false,
      currentVersion: "0.2.0",
      latestVersion: "0.2.0",
      minVersion: "0.1.0",
      downloadUrl: null,
      releaseNotes: "",
    });
  });
});
