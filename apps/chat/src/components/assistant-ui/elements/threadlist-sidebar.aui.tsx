import { useState, type ComponentProps } from "react";
import { BrainIcon, ChevronsUpDownIcon, LogOutIcon, SettingsIcon } from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { BrandMark } from "@/components/brand-mark";
import { SidebarDesktopDownloadButton } from "@/components/desktop-download-popover";
import { ThreadList } from "@/components/assistant-ui/elements/thread-list.aui";
import type { SettingsTab } from "@/components/settings-dialog";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { UserSession } from "@/api";

export function ThreadListSidebar({
  user,
  onLogout,
  onOpenSettings,
  ...props
}: ComponentProps<typeof Sidebar> & {
  user?: UserSession | null | undefined;
  onLogout?: (() => void) | undefined;
  onOpenSettings?: ((tab: SettingsTab) => void) | undefined;
}) {
  const [accountOpen, setAccountOpen] = useState(false);
  const hasNativeTitlebar = Boolean(getDesktopBridge()?.capabilities?.nativeTitlebar);
  const displayName = user?.display_name || user?.username;
  const userInitial = (displayName || "·").trim().slice(0, 1).toUpperCase();

  return (
    <Sidebar {...props}>
      <SidebarHeader
        className={
          hasNativeTitlebar
            ? "aui-sidebar-header px-3 pt-1.5 pb-1"
            : "aui-sidebar-header px-3 pt-3.5 pb-2"
        }
      >
        <div className="aui-sidebar-header-brand flex items-center justify-between gap-2">
          {hasNativeTitlebar ? (
            <span className="text-muted-foreground px-1 text-xs font-medium">工作台</span>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <BrandMark className="aui-sidebar-header-mark size-7 shrink-0 object-contain" />
              <span className="aui-sidebar-header-title min-w-0 truncate text-[15px] leading-none font-semibold tracking-tight">
                企好AI
              </span>
            </div>
          )}
          <SidebarTrigger
            aria-label="收起侧栏"
            title="收起侧栏 (Ctrl+B)"
            className="text-muted-foreground hover:bg-sidebar-accent hover:text-foreground size-7 shrink-0 rounded-lg"
          />
        </div>
      </SidebarHeader>
      <SidebarContent className="aui-sidebar-content aui-quiet-scroll px-2.5 pb-2">
        <ThreadList />
      </SidebarContent>
      {props.collapsible !== "none" && <SidebarRail />}
      <SidebarFooter className="aui-sidebar-footer px-2.5 pt-1.5 pb-2.5">
        {user?.authenticated && (user.display_name || user.username) ? (
          <div className="flex items-center gap-1.5">
            <Popover open={accountOpen} onOpenChange={setAccountOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="账户菜单"
                  data-slot="eap_account-menu-trigger"
                  className="hover:bg-sidebar-accent focus-visible:ring-ring flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xl px-2 py-2 text-left transition-colors outline-none focus-visible:ring-2"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span className="bg-foreground/[0.08] text-foreground dark:bg-foreground/[0.12] flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold">
                      {userInitial}
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-[13px] leading-tight font-medium">
                        {displayName}
                      </span>
                      {user.username && (
                        <span className="text-muted-foreground mt-0.5 truncate font-mono text-[11px] leading-tight">
                          @{user.username}
                        </span>
                      )}
                    </span>
                  </span>
                  <ChevronsUpDownIcon
                    aria-hidden="true"
                    className="text-muted-foreground size-3.5 shrink-0"
                  />
                </button>
              </PopoverTrigger>
              <PopoverContent
                side="top"
                align="start"
                sideOffset={8}
                data-slot="eap_account-menu"
                className="w-56 rounded-xl p-1.5"
              >
                <div className="px-2.5 py-2">
                  <p className="truncate text-xs font-medium">{displayName}</p>
                  {user.username && (
                    <p className="text-muted-foreground truncate font-mono text-[11px]">
                      @{user.username}
                    </p>
                  )}
                </div>
                <Separator className="my-1" />
                <div className="flex flex-col gap-0.5">
                  {onOpenSettings && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setAccountOpen(false);
                          onOpenSettings("general");
                        }}
                        className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors"
                      >
                        <SettingsIcon
                          aria-hidden="true"
                          className="text-muted-foreground size-3.5 shrink-0"
                        />
                        <span>设置</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAccountOpen(false);
                          onOpenSettings("memory");
                        }}
                        className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors"
                      >
                        <BrainIcon
                          aria-hidden="true"
                          className="text-muted-foreground size-3.5 shrink-0"
                        />
                        <span>个人记忆</span>
                      </button>
                    </>
                  )}
                  {onLogout && (
                    <>
                      {onOpenSettings && <Separator className="my-1" />}
                      <button
                        type="button"
                        onClick={() => {
                          setAccountOpen(false);
                          onLogout();
                        }}
                        className="hover:bg-destructive/10 hover:text-destructive flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors"
                      >
                        <LogOutIcon aria-hidden="true" className="size-3.5 shrink-0" />
                        <span>退出登录</span>
                      </button>
                    </>
                  )}
                </div>
              </PopoverContent>
            </Popover>
            <SidebarDesktopDownloadButton />
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <p className="text-muted-foreground px-1 text-xs">未登录 · 请使用企业账号登录</p>
            <SidebarDesktopDownloadButton />
          </div>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}
