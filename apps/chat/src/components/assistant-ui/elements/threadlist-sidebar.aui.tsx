import type * as React from "react";
import { LogOutIcon, MessagesSquare, UserIcon } from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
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
  return (
    <Sidebar {...props}>
      <SidebarHeader className="aui-sidebar-header mb-2 border-b">
        <div className="aui-sidebar-header-content flex items-center justify-between">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="lg" asChild>
                <a href="/">
                  <div className="aui-sidebar-header-icon-wrapper bg-sidebar-primary text-sidebar-primary-foreground flex aspect-square size-8 items-center justify-center rounded-lg">
                    <MessagesSquare className="aui-sidebar-header-icon size-4" />
                  </div>
                  <div className="aui-sidebar-header-heading me-6 flex flex-col gap-0.5 leading-none">
                    <span className="aui-sidebar-header-title font-semibold">EAP 企业工作台</span>
                    <span className="text-muted-foreground text-[11px]">智能工作助手</span>
                  </div>
                </a>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </div>
      </SidebarHeader>
      <SidebarContent className="aui-sidebar-content px-2">
        <ThreadList />
      </SidebarContent>
      {props.collapsible !== "none" && <SidebarRail />}
      <SidebarFooter className="aui-sidebar-footer border-t px-3 py-3">
        {user?.authenticated && (user.display_name || user.username) ? (
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="bg-foreground/[0.06] text-foreground/80 flex size-7 shrink-0 items-center justify-center rounded-full">
                <UserIcon className="size-3.5" />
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
          <p className="text-muted-foreground text-xs">EAP · DeepAgents Runtime</p>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}
