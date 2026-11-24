import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DesktopTitleBar } from "./desktop-title-bar";
import { formatShortcutDisplay } from "@/lib/desktop-preferences";

describe("DesktopTitleBar", () => {
  it("renders nothing on Web when no desktop bridge is present", () => {
    expect(renderToStaticMarkup(<DesktopTitleBar subtitle="测试会话" />)).toBe("");
  });

  it("formats Electron accelerator labels cleanly for Windows", () => {
    expect(formatShortcutDisplay("Alt+Space")).toBe("Alt + Space");
    expect(formatShortcutDisplay("CommandOrControl+Shift+Space")).toBe("Ctrl + Shift + Space");
    expect(formatShortcutDisplay("CommandOrControl+Alt+K")).toBe("Ctrl + Alt + K");
  });

  it("renders frameless native titlebar with brand lockup, folder badge, and pin button in Desktop mode", () => {
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      value: {
        eapDesktop: {
          isDesktop: true,
          platform: "win32",
          capabilities: {
            nativeTitlebar: true,
            alwaysOnTop: true,
          },
        },
      },
      configurable: true,
    });
    try {
      const html = renderToStaticMarkup(
        <DesktopTitleBar subtitle="年度预算分析" activeFolderName="Q4-Reports" />,
      );
      expect(html).toContain('data-slot="eap_desktop-titlebar"');
      expect(html).toContain("eap-desktop-drag");
      expect(html).toContain("企好AI");
      expect(html).toContain("Q4-Reports");
      expect(html).toContain("年度预算分析");
      expect(html).toContain('data-slot="eap_desktop-pin-toggle"');
    } finally {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
      });
    }
  });
});
