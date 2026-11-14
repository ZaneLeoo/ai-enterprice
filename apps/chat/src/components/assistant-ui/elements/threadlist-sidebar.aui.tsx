import type * as React from "react";
import { LogOutIcon } from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/brand-mark";
import { ThreadList } from "@/components/assistant-ui/elements/thread-list.aui";
import { cn } from "@/lib/utils";
import type { UserSession, UserUsage } from "@/api";

const usageStatusMeta: Record<UserUsage["status"], { label: string; badgeClass: string }> = {
  ok: {
    label: "额度正常",
    badgeClass: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  low: {
    label: "额度偏低",
    badgeClass: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  },
  exhausted: {
    label: "积分已耗尽",
    badgeClass: "bg-destructive/10 text-destructive",
  },
};

export function ThreadListSidebar({
  user,
  usage,
  onLogout,
  ...props
}: React.ComponentProps<typeof Sidebar> & {
  user?: UserSession | null | undefined;
  usage?: UserUsage | null | undefined;
  onLogout?: (() => void) | undefined;
}) {
  const displayName = user?.display_name || user?.username;
  const userInitial = (displayName || "·").trim().slice(0, 1).toUpperCase();

  return (
    <Sidebar {...props}>
      <SidebarHeader className="aui-sidebar-header mb-2 border-b">
        <div className="aui-sidebar-header-content flex items-center justify-between gap-2 p-2">
          <div className="aui-sidebar-header-brand flex min-w-0 items-center gap-2">
            <div className="aui-sidebar-header-icon-wrapper bg-primary text-primary-foreground flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg">
              <BrandMark className="size-[19px]" />
            </div>
            <div className="aui-sidebar-header-heading flex min-w-0 flex-col gap-0.5 leading-none">
              <span className="aui-sidebar-header-title truncate font-semibold">
                EAP 企业工作台
              </span>
              <span className="text-muted-foreground truncate text-[11px]">智能工作助手</span>
            </div>
          </div>
        </div>
      </SidebarHeader>
      <SidebarContent className="aui-sidebar-content px-2">
        <ThreadList />
      </SidebarContent>
      {props.collapsible !== "none" && <SidebarRail />}
      <SidebarFooter className="aui-sidebar-footer border-t px-3 py-3">
        {usage && (
          <div
            data-slot="user-usage-summary"
            className={cn(
              "mb-2 flex items-center justify-between gap-2 text-[11px]",
              usage.status === "ok" ? "text-muted-foreground px-1" : "rounded-lg border px-2 py-1",
              usage.status === "low" && "border-amber-500/40 bg-amber-500/5",
              usage.status === "exhausted" && "border-destructive/40 bg-destructive/5",
            )}
          >
            <span className="truncate">可用积分</span>
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="text-foreground/80 font-mono text-xs font-semibold tabular-nums">
                {usage.display_balance}
              </span>
              {usage.status !== "ok" && (
                <span
                  data-status={usage.status}
                  className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                    usageStatusMeta[usage.status].badgeClass,
                  )}
                >
                  {usageStatusMeta[usage.status].label}
                </span>
              )}
            </div>
          </div>
        )}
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
