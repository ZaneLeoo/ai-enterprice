import { useCallback, useEffect, useRef, useState, type FC } from "react";
import { CheckIcon, DownloadIcon, MonitorIcon } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import {
  formatInstallerSize,
  resolveDesktopDownloadUrl,
  triggerDirectWindowsDownload,
  useWebDesktopRelease,
} from "@/lib/desktop-download";
import type { DesktopReleaseInfo } from "@/lib/desktop-update";
import { cn } from "@/lib/utils";

const DesktopLaptopIllustration: FC = () => (
  <div
    aria-hidden="true"
    data-slot="eap_desktop-laptop-visual"
    className="mx-auto flex w-[184px] flex-col items-center select-none"
  >
    {/* Metallic laptop screen lid */}
    <div className="relative h-[88px] w-[154px] overflow-hidden rounded-t-[10px] border-[3px] border-b-0 border-[#dcdfe6] bg-[#dcdfe6] shadow-[inset_0_1px_0_rgba(255,255,255,0.8)] dark:border-[#3f3f46] dark:bg-[#3f3f46] dark:shadow-none">
      {/* Crisp azure-to-mint desktop wallpaper inspired by Kimi */}
      <div className="absolute inset-0 bg-[linear-gradient(128deg,#4f7cff_0%,#6aa4ff_36%,#7de2db_78%,#bbf4ea_100%)]" />
      <div className="absolute inset-0 bg-[linear-gradient(155deg,rgba(255,255,255,0.34)_0%,transparent_48%,rgba(29,78,216,0.16)_100%)]" />

      {/* Centered frosted desktop dock with QiHaoAI brand mark */}
      <div className="absolute inset-x-0 bottom-3.5 flex justify-center">
        <div className="flex items-center gap-1.5 rounded-[9px] bg-white/35 px-2 py-1 shadow-[0_4px_12px_rgba(15,23,42,0.16)] ring-1 ring-white/45 backdrop-blur-md">
          <span className="size-3.5 rounded-[4px] bg-white/45" />
          <span className="size-3.5 rounded-[4px] bg-white/45" />
          <span className="bg-background -my-1.5 flex size-7 items-center justify-center overflow-hidden rounded-[7px] shadow-[0_3px_10px_rgba(15,23,42,0.28)] ring-1 ring-white/75">
            <BrandMark className="size-7 object-cover" />
          </span>
          <span className="size-3.5 rounded-[4px] bg-white/45" />
          <span className="size-3.5 rounded-[4px] bg-white/45" />
        </div>
      </div>
    </div>

    {/* Brushed aluminum base with centered thumb notch */}
    <div className="relative flex h-[7px] w-[184px] justify-center rounded-t-[1.5px] rounded-b-[5px] bg-[linear-gradient(180deg,#e9ecf1_0%,#cdd3dc_100%)] shadow-[0_2px_6px_rgba(15,23,42,0.08)] dark:bg-[linear-gradient(180deg,#52525b_0%,#3a3a42_100%)]">
      <span className="h-[2.5px] w-7 rounded-b-full bg-black/15 dark:bg-white/20" />
    </div>
  </div>
);

const DesktopDownloadCardBody: FC<{
  release: DesktopReleaseInfo | null;
  loading: boolean;
}> = ({ release, loading }) => {
  const [downloaded, setDownloaded] = useState(false);
  const [unavailableHint, setUnavailableHint] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const version = release?.latest_version?.trim() || "0.3.0";
  const downloadUrl = resolveDesktopDownloadUrl(release?.download_url);
  const sizeLabel = formatInstallerSize(release?.file_size_bytes);

  const handleDownload = useCallback(() => {
    if (!downloadUrl) {
      setUnavailableHint(true);
      return;
    }
    setUnavailableHint(false);
    if (triggerDirectWindowsDownload(downloadUrl, release?.filename)) {
      setDownloaded(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setDownloaded(false), 2200);
    }
  }, [downloadUrl, release?.filename]);

  return (
    <div data-slot="eap_desktop-download-card" className="flex flex-col">
      {/* Single-mode enterprise header matching Kimi's compact top pill proportions */}
      <div className="bg-muted/80 flex h-8 items-center justify-between rounded-[10px] px-2.5">
        <span className="text-foreground text-[12.5px] font-medium">桌面应用</span>
        <span className="text-muted-foreground text-[11px] font-medium tabular-nums">
          Win · v{version}
        </span>
      </div>

      {/* Laptop visual */}
      <div className="py-3">
        <DesktopLaptopIllustration />
      </div>

      {/* Primary CTA */}
      <button
        type="button"
        data-slot="eap_desktop-download-cta"
        disabled={loading}
        onClick={handleDownload}
        className={cn(
          "bg-[var(--action-ink)] text-[var(--action-ink-foreground)] focus-visible:ring-ring flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[10px] px-3 text-[13px] font-medium transition-[opacity,transform] duration-150 outline-none hover:opacity-90 focus-visible:ring-2 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-55",
          !downloadUrl && !loading && "opacity-75",
        )}
      >
        {downloaded ? (
          <>
            <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span>已开始下载</span>
          </>
        ) : (
          <>
            <DownloadIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span>下载 Windows 应用</span>
          </>
        )}
      </button>

      {/* Meta / honest unavailable state */}
      {unavailableHint ? (
        <p
          role="status"
          data-slot="eap_desktop-download-unavailable"
          className="text-muted-foreground mt-2 text-center text-[11px] leading-snug"
        >
          安装包尚未上传，请联系管理员部署 Windows 客户端。
        </p>
      ) : (
        <p className="text-muted-foreground mt-1.5 text-center text-[11px] tabular-nums">
          {sizeLabel ? `Windows 64位 · ${sizeLabel}` : "支持本地文件夹读写与快捷呼出"}
        </p>
      )}
    </div>
  );
};

/**
 * 1:1 Kimi-inspired bottom-left sidebar download trigger + hover/click popover.
 * Only rendered on Web (hidden automatically inside the Electron desktop shell).
 */
export const SidebarDesktopDownloadButton: FC = () => {
  const isDesktop = Boolean(getDesktopBridge());
  const [open, setOpen] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const { release, loading } = useWebDesktopRelease(!isDesktop);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      closeTimerRef.current = null;
    }, 180);
  }, [cancelClose]);

  useEffect(() => cancelClose, [cancelClose]);

  if (isDesktop) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="下载企好AI 桌面应用"
          title="下载 Windows 桌面应用"
          data-slot="eap_sidebar-download-desktop"
          onMouseEnter={() => {
            cancelClose();
            setOpen(true);
          }}
          onMouseLeave={scheduleClose}
          className={cn(
            "border-border/75 bg-background/85 text-foreground/85 hover:bg-background hover:text-foreground focus-visible:ring-ring flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors outline-none focus-visible:ring-2 dark:bg-card/80 dark:hover:bg-card dark:shadow-none",
            open && "bg-background text-foreground border-border",
          )}
        >
          <DownloadIcon aria-hidden="true" className="size-[17px]" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="end"
        sideOffset={10}
        onMouseEnter={cancelClose}
        onMouseLeave={scheduleClose}
        onOpenAutoFocus={(event) => event.preventDefault()}
        data-slot="eap_desktop-download-popover"
        className="w-[228px] rounded-2xl border-0 p-2.5 shadow-[0_10px_32px_rgba(15,23,42,0.12)] ring-1 ring-black/[0.06] dark:shadow-[0_14px_38px_rgba(0,0,0,0.55)] dark:ring-white/[0.1]"
      >
        <DesktopDownloadCardBody release={release} loading={loading} />
      </PopoverContent>
    </Popover>
  );
};

/**
 * Quiet right-aligned entry below the welcome composer on Web, inspired by Kimi's
 * "使用客户端" button — stripped of all C-end promotional/discount copy.
 */
export const WebDesktopDownloadHint: FC = () => {
  const isDesktop = Boolean(getDesktopBridge());
  const [open, setOpen] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const { release, loading } = useWebDesktopRelease(!isDesktop);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      closeTimerRef.current = null;
    }, 180);
  }, [cancelClose]);

  useEffect(() => cancelClose, [cancelClose]);

  if (isDesktop) return null;

  return (
    <div data-slot="eap_web-desktop-hint-bar" className="mt-1.5 flex items-center justify-end px-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-slot="eap_web-use-desktop-btn"
            onMouseEnter={() => {
              cancelClose();
              setOpen(true);
            }}
            onMouseLeave={scheduleClose}
            className="text-muted-foreground hover:bg-accent/70 hover:text-foreground focus-visible:ring-ring inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors outline-none focus-visible:ring-2"
          >
            <MonitorIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span>使用桌面端</span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          sideOffset={8}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          onOpenAutoFocus={(event) => event.preventDefault()}
          data-slot="eap_web-desktop-hint-popover"
          className="w-[228px] rounded-2xl border-0 p-2.5 shadow-[0_10px_32px_rgba(15,23,42,0.12)] ring-1 ring-black/[0.06] dark:shadow-[0_14px_38px_rgba(0,0,0,0.55)] dark:ring-white/[0.1]"
        >
          <DesktopDownloadCardBody release={release} loading={loading} />
        </PopoverContent>
      </Popover>
    </div>
  );
};
