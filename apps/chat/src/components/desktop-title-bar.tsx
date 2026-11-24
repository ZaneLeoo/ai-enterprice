import { useEffect, type FC } from "react";
import { FolderIcon, PinIcon, PinOffIcon } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { useDesktopPreferences } from "@/lib/desktop-preferences";
import { cn } from "@/lib/utils";

export const DesktopTitleBar: FC<{
  subtitle?: string | undefined;
  activeFolderName?: string | null | undefined;
}> = ({ subtitle, activeFolderName }) => {
  const bridge = getDesktopBridge();
  const hasNativeTitlebar = Boolean(bridge?.capabilities?.nativeTitlebar);
  const { preferences, updatePreferences } = useDesktopPreferences();

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!hasNativeTitlebar) {
      document.documentElement.classList.remove("eap-desktop");
      return;
    }
    document.documentElement.classList.add("eap-desktop");
    return () => {
      document.documentElement.classList.remove("eap-desktop");
    };
  }, [hasNativeTitlebar]);

  if (!hasNativeTitlebar) return null;

  const alwaysOnTop = Boolean(preferences?.alwaysOnTop);

  return (
    <div
      data-slot="eap_desktop-titlebar"
      className="eap-desktop-drag bg-sidebar text-sidebar-foreground flex h-[38px] w-full shrink-0 items-center justify-between gap-3 pr-[144px] pl-3.5 select-none"
    >
      {/* Left: Brand lockup + optional active local workspace folder */}
      <div className="flex min-w-0 items-center gap-2">
        <BrandMark className="size-[18px] shrink-0 rounded-[5px] object-contain" />
        <span className="text-foreground shrink-0 text-[12.5px] leading-none font-semibold tracking-tight">
          企好AI
        </span>
        {activeFolderName && (
          <span
            data-slot="eap_desktop-titlebar-folder"
            title={`当前本机工作区：${activeFolderName}`}
            className="bg-sidebar-accent text-sidebar-foreground/85 hidden max-w-[180px] items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium sm:inline-flex"
          >
            <FolderIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
            <span className="truncate">{activeFolderName}</span>
          </span>
        )}
      </div>

      {/* Center: Quiet current view/session title */}
      {subtitle && (
        <span className="text-muted-foreground hidden min-w-0 max-w-[36ch] truncate text-xs md:block">
          {subtitle}
        </span>
      )}

      {/* Right (left of Windows titleBarOverlay controls): Always-on-top pin */}
      <div className="eap-desktop-no-drag flex shrink-0 items-center gap-1">
        {bridge?.capabilities?.alwaysOnTop && (
          <button
            type="button"
            data-slot="eap_desktop-pin-toggle"
            aria-label={alwaysOnTop ? "取消窗口置顶" : "窗口置顶"}
            aria-pressed={alwaysOnTop}
            title={alwaysOnTop ? "取消窗口置顶" : "窗口始终置顶（对照办公）"}
            onClick={() => void updatePreferences({ alwaysOnTop: !alwaysOnTop })}
            className={cn(
              "focus-visible:ring-ring flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2",
              alwaysOnTop
                ? "bg-primary-soft text-primary-soft-foreground"
                : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
            )}
          >
            {alwaysOnTop ? (
              <PinOffIcon aria-hidden="true" className="size-3.5" />
            ) : (
              <PinIcon aria-hidden="true" className="size-3.5" />
            )}
          </button>
        )}
      </div>
    </div>
  );
};
