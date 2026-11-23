import { useState } from "react";
import {
  HistoryIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  TrashIcon,
} from "lucide-react";
import type { ScheduledTask } from "@/api";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { formatDateTimeShort, formatScheduleRule } from "@/lib/schedule-helpers";
import { cn } from "@/lib/utils";

function EmptyCalendarIllustration() {
  return (
    <svg
      width="88"
      height="74"
      viewBox="0 0 88 74"
      fill="none"
      aria-hidden="true"
      className="text-muted-foreground/40"
    >
      <rect
        x="22"
        y="12"
        width="56"
        height="48"
        rx="8"
        fill="currentColor"
        fillOpacity="0.08"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path
        d="M32 7.5V15M44 7.5V15M56 7.5V15M68 7.5V15"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M36 28H64M42 38H60M44 48H56"
        stroke="currentColor"
        strokeOpacity="0.45"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle
        cx="26"
        cy="44"
        r="16.5"
        className="fill-background"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path
        d="M26 35.5V44L31.5 47.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ScheduledTasksPage({
  tasks,
  loading,
  error,
  canCreate,
  selectedTaskId,
  busyTaskId,
  onOpenCreate,
  onOpenEdit,
  onRequestDelete,
  onToggleEnabled,
  onRunNow,
  onSelectTask,
}: {
  tasks: ScheduledTask[];
  loading: boolean;
  error: string;
  canCreate: boolean;
  selectedTaskId: string | null;
  busyTaskId: string | null;
  onOpenCreate: () => void;
  onOpenEdit: (task: ScheduledTask) => void;
  onRequestDelete: (task: ScheduledTask) => void;
  onToggleEnabled: (task: ScheduledTask, enabled: boolean) => Promise<void>;
  onRunNow: (task: ScheduledTask) => Promise<void>;
  onSelectTask: (task: ScheduledTask) => void;
}) {
  const [openMenuTaskId, setOpenMenuTaskId] = useState<string | null>(null);

  return (
    <div
      data-slot="eap_scheduled-tasks-page"
      className="aui-thread-viewport min-h-0 flex-1 overflow-y-auto"
    >
      <div className="mx-auto flex w-full max-w-[800px] flex-col px-6 pt-8 pb-16 sm:pt-12">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-[22px] leading-snug font-semibold tracking-tight">定时任务</h2>
            <p className="text-muted-foreground mt-1.5 text-[13.5px]">
              让企好AI 按计划自动执行任务，并把结果定时送达
            </p>
          </div>
          <Button
            type="button"
            data-slot="eap_create-scheduled-task-btn"
            disabled={!canCreate}
            onClick={onOpenCreate}
            className="bg-[var(--action-ink)] text-[var(--action-ink-foreground)] hover:bg-[var(--action-ink)]/90 h-8.5 shrink-0 rounded-full px-4 text-[13px] font-medium shadow-none"
          >
            创建
          </Button>
        </div>

        {error && (
          <p role="alert" className="text-destructive mt-4 text-xs">
            {error}
          </p>
        )}

        {loading && tasks.length === 0 ? (
          <div className="mt-7 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Skeleton className="h-[156px] w-full rounded-2xl" />
            <Skeleton className="h-[156px] w-full rounded-2xl" />
          </div>
        ) : tasks.length === 0 ? (
          <div
            data-slot="eap_scheduled-tasks-empty"
            className="flex flex-col items-center justify-center py-28 text-center"
          >
            <EmptyCalendarIllustration />
            <p className="text-muted-foreground mt-4 text-[13.5px]">创建定时任务</p>
            {canCreate ? (
              <button
                type="button"
                data-slot="eap_empty-create-task-link"
                onClick={onOpenCreate}
                className="text-primary mt-1.5 text-[13.5px] font-medium hover:underline"
              >
                手动添加
              </button>
            ) : (
              <p className="text-muted-foreground/75 mt-1.5 text-xs">
                当前暂无已发布可用的 Agent，请联系管理员配置后创建。
              </p>
            )}
          </div>
        ) : (
          <div
            data-slot="eap_scheduled-tasks-list"
            className={cn(
              "mt-7 grid grid-cols-1 gap-4",
              selectedTaskId ? "2xl:grid-cols-2" : "sm:grid-cols-2",
            )}
          >
            {tasks.map((task) => {
              const isBusy = busyTaskId === task.id;
              const isSelected = selectedTaskId === task.id;
              const isRunningNow =
                task.last_run_status === "running" || task.last_run_status === "queued";
              const footerRight =
                task.status === "active" && task.next_run_at
                  ? `下一次执行: ${formatDateTimeShort(task.next_run_at)}`
                  : task.status === "paused"
                    ? "已暂停"
                    : task.status === "completed"
                      ? "已完成"
                      : "已过期";

              return (
                <article
                  key={task.id}
                  data-slot="eap_scheduled-task-card"
                  data-task-id={task.id}
                  data-selected={isSelected ? "" : undefined}
                  onClick={() => onSelectTask(task)}
                  className={cn(
                    "group/card bg-card flex min-h-[156px] cursor-pointer flex-col justify-between rounded-2xl border p-5 transition-colors",
                    isSelected
                      ? "border-foreground/25 ring-foreground/10 ring-1"
                      : "border-border/80 hover:border-foreground/20",
                  )}
                >
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        {task.has_unread && (
                          <span
                            aria-label="有未读执行结果"
                            data-slot="eap_task-unread-dot"
                            className="bg-primary size-2 shrink-0 rounded-full"
                          />
                        )}
                        <h3 className="min-w-0 truncate text-[15px] font-semibold tracking-tight">
                          {task.name}
                        </h3>
                      </div>

                      <div
                        className="flex shrink-0 items-center gap-2"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <Switch
                          aria-label={
                            task.status === "active" ? `暂停 ${task.name}` : `启用 ${task.name}`
                          }
                          checked={task.status === "active"}
                          disabled={isBusy}
                          onCheckedChange={(checked) => void onToggleEnabled(task, checked)}
                          className="data-[state=checked]:bg-primary"
                        />
                        <Popover
                          open={openMenuTaskId === task.id}
                          onOpenChange={(open) => setOpenMenuTaskId(open ? task.id : null)}
                        >
                          <PopoverTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`${task.name} 更多操作`}
                              className="text-muted-foreground hover:text-foreground size-6 rounded-md"
                            >
                              <MoreHorizontalIcon className="size-4" />
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent
                            align="end"
                            sideOffset={6}
                            className="w-36 rounded-xl p-1.5"
                          >
                            <button
                              type="button"
                              disabled={isBusy || isRunningNow}
                              onClick={() => {
                                setOpenMenuTaskId(null);
                                void onRunNow(task);
                              }}
                              className="hover:bg-accent disabled:opacity-50 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                            >
                              {isBusy || isRunningNow ? (
                                <Loader2Icon className="size-3.5 shrink-0 animate-spin" />
                              ) : (
                                <PlayIcon className="size-3.5 shrink-0" />
                              )}
                              <span>现在运行</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuTaskId(null);
                                onOpenEdit(task);
                              }}
                              className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                            >
                              <PencilIcon className="size-3.5 shrink-0" />
                              <span>编辑</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuTaskId(null);
                                onRequestDelete(task);
                              }}
                              className="text-destructive hover:bg-destructive/10 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                            >
                              <TrashIcon className="size-3.5 shrink-0" />
                              <span>删除</span>
                            </button>
                          </PopoverContent>
                        </Popover>
                      </div>
                    </div>

                    <p className="text-muted-foreground line-clamp-2 text-[13.5px] leading-relaxed">
                      {task.prompt}
                    </p>

                    {task.auto_paused_reason && (
                      <p className="mt-1 rounded-lg bg-amber-500/10 px-2.5 py-1 text-[11.5px] text-amber-700 dark:text-amber-300">
                        {task.auto_paused_reason}
                      </p>
                    )}
                  </div>

                  <div className="border-border/70 text-muted-foreground mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t pt-3 text-xs tabular-nums">
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <HistoryIcon aria-hidden="true" className="size-3.5 shrink-0" />
                      <span className="truncate">{formatScheduleRule(task)}</span>
                    </span>
                    <span className="shrink-0">{footerRight}</span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
