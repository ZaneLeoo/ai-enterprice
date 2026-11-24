import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SidebarDesktopDownloadButton, WebDesktopDownloadHint } from "./desktop-download-popover";
import {
  formatInstallerSize,
  resetDesktopReleaseCacheForTest,
  resolveDesktopDownloadUrl,
} from "@/lib/desktop-download";

describe("desktop-download-popover", () => {
  beforeEach(() => {
    resetDesktopReleaseCacheForTest();
    if (typeof window !== "undefined") delete window.eapDesktop;
  });

  afterEach(() => {
    if (typeof window !== "undefined") delete window.eapDesktop;
  });

  it("formats installer file sizes and safely resolves relative download URLs", () => {
    expect(formatInstallerSize(92 * 1024 * 1024)).toBe("92 MB");
    expect(formatInstallerSize(3.5 * 1024 * 1024)).toBe("3.5 MB");
    expect(formatInstallerSize(512 * 1024)).toBe("512 KB");
    expect(formatInstallerSize(null)).toBeNull();
    expect(resolveDesktopDownloadUrl("/api/v1/desktop/download/windows")).toMatch(
      /^https?:\/\/.*\/api\/v1\/desktop\/download\/windows$/,
    );
    expect(resolveDesktopDownloadUrl("https://intranet.example/QiHaoAI.exe")).toBe(
      "https://intranet.example/QiHaoAI.exe",
    );
    expect(resolveDesktopDownloadUrl("javascript:alert(1)")).toBeNull();
    expect(resolveDesktopDownloadUrl("file:///C:/test.exe")).toBeNull();
  });

  it("renders bottom-left download trigger and welcome hint on Web without C-end promo copy", () => {
    const sidebarHtml = renderToStaticMarkup(<SidebarDesktopDownloadButton />);
    expect(sidebarHtml).toContain('data-slot="eap_sidebar-download-desktop"');
    expect(sidebarHtml).toContain("下载企好AI 桌面应用");
    expect(sidebarHtml).not.toMatch(/优惠|邀请|手机应用/);

    const hintHtml = renderToStaticMarkup(<WebDesktopDownloadHint />);
    expect(hintHtml).toContain('data-slot="eap_web-use-desktop-btn"');
    expect(hintHtml).toContain("使用桌面端");
    expect(hintHtml).not.toMatch(/限时优惠|升级/);
  });

  it("hides download triggers completely inside the Electron desktop shell", () => {
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      value: {
        eapDesktop: {
          isDesktop: true,
          platform: "win32",
        },
      },
      configurable: true,
    });
    try {
      expect(renderToStaticMarkup(<SidebarDesktopDownloadButton />)).toBe("");
      expect(renderToStaticMarkup(<WebDesktopDownloadHint />)).toBe("");
    } finally {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
      });
    }
  });
});
