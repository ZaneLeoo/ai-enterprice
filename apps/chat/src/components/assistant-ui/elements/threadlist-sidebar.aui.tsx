import type * as React from "react";
import { LogOutIcon } from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/brand-mark";
import { ThreadList } from "@/components/assistant-ui/elements/thread-list.aui";
import type { UserSession } from "@/api";

export function ThreadListSidebar({
  user,
  onLogout,
  ...props
}: React.ComponentProps<typeof Sidebar> & {
  user?: UserSession | null | undefined;
  onLogout?: (() => void) | undefined;
}) {
  const displayName = user?.display_name || user?.username;
  const userInitial = (displayName || "·").trim().slice(0, 1).toUpperCase();

  return (
    <Sidebar {...props}>
      <SidebarHeader className="aui-sidebar-header px-1 pt-3.5 pb-2">
        <div className="aui-sidebar-header-brand flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <BrandMark className="aui-sidebar-header-mark size-8 shrink-0 object-contain" />
            <span className="aui-sidebar-header-title min-w-0 truncate text-[17px] leading-none font-semibold tracking-tight">
              E-AI
            </span>
          </div>
          <SidebarTrigger
            aria-label="收起侧栏"
            title="收起侧栏"
            className="text-muted-foreground hover:text-foreground size-7 shrink-0"
          />
        </div>
      </SidebarHeader>
      <SidebarContent className="aui-sidebar-content aui-quiet-scroll px-2 pb-2">
        <ThreadList />
      </SidebarContent>
      {props.collapsible !== "none" && <SidebarRail />}
      <SidebarFooter className="aui-sidebar-footer border-t px-3 py-3">
        {user?.authenticated && (user.display_name || user.username) ? (
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="bg-primary-soft text-primary-soft-foreground flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-medium">
                {userInitial}
              </span>
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-xs font-medium">
                  {user.display_name || user.username}
                </span>
                {user.username && (
                  <span className="text-muted-foreground truncate font-mono text-[11px]">
                    @{user.username}
                  </span>
                )}
              </div>
            </div>
            {onLogout && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="text-muted-foreground hover:text-foreground size-7 shrink-0 rounded-full"
                onClick={onLogout}
                aria-label="退出登录"
                title="退出登录"
              >
                <LogOutIcon className="size-3.5" />
              </Button>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">未登录 · 请使用企业账号登录</p>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}
