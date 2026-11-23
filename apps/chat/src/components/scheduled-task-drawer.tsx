import { useEffect, useState } from "react";
import {
  AlertCircleIcon,
  GlobeIcon,
  HistoryIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  TrashIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import type { Agent, ScheduledTask, ScheduledTaskRun } from "@/api";
import { errorText, listScheduledTaskRuns } from "@/api";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  formatDateTimeShort,
  formatRunHistoryTime,
  formatScheduleRule,
  runStatusMeta,
} from "@/lib/schedule-helpers";
import { cn } from "@/lib/utils";

export function ScheduledTaskDrawer({
  task,
  agents,
  activeSessionId,
  busy,
  onClose,
  onToggleEnabled,
  onRunNow,
  onEdit,
  onDelete,
  onSelectRunSession,
}: {
  task: ScheduledTask;
  agents: Agent[];
  activeSessionId: string | null;
  busy: boolean;
  onClose: () => void;
  onToggleEnabled: (task: ScheduledTask, enabled: boolean) => Promise<void>;
  onRunNow: (task: ScheduledTask) => Promise<void>;
  onEdit: (task: ScheduledTask) => void;
  onDelete: (task: ScheduledTask) => void;
  onSelectRunSession: (sessionId: string, taskId: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [runs, setRuns] = useState<ScheduledTaskRun[]>([]);
  const [loadedTaskId, setLoadedTaskId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState("");
  const loading = loadedTaskId !== task.id;
  const visibleRuns = loading ? [] : runs;

  useEffect(() => {
    let cancelled = false;
    void listScheduledTaskRuns(task.id, 30)
      .then((items) => {
        if (!cancelled) {
          setRuns(items);
          setLoadError("");
          setLoadedTaskId(task.id);
        }
      })
      .catch((failure: unknown) => {
        if (!cancelled) {
          setLoadError(errorText(failure));
          setLoadedTaskId(task.id);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [task.id, task.run_count, task.last_run_status, task.last_run_at]);

  const isRunningNow = task.last_run_status === "running" || task.last_run_status === "queued";
  const agentLabel =
    task.agent_name ?? agents.find((item) => item.id === task.agent_id)?.name ?? task.agent_id;
  const footerStatusText =
    task.status === "active" && task.next_run_at
      ? `下一次执行: ${formatDateTimeShort(task.next_run_at)}`
      : task.status === "paused"
        ? "已暂停"
        : task.status === "completed"
          ? "已完成"
          : "已过期";

  return (
    <aside
      data-slot="eap_scheduled-task-drawer"
      aria-label="定时任务详情与历史"
      className="bg-background md:ring-border flex h-full w-full shrink-0 flex-col overflow-hidden md:ms-1.5 md:w-[376px] md:rounded-[14px] md:shadow-[0_1px_3px_rgba(15,23,42,0.03)] md:ring-1 dark:md:shadow-none"
    >
      <div className="border-border/70 flex h-[52px] shrink-0 items-center justify-between gap-2 border-b px-4">
        <h2 className="text-[15px] font-semibold tracking-tight">定时任务</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="关闭定时任务面板"
          onClick={onClose}
          className="text-muted-foreground hover:text-foreground size-8 rounded-lg"
        >
          <XIcon className="size-4" />
        </Button>
      </div>

      <div className="aui-quiet-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="border-border/70 flex flex-col gap-3 border-b px-4 py-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="min-w-0 truncate text-[15px] font-semibold">{task.name}</h3>
            <div className="flex shrink-0 items-center gap-2">
              <Switch
                aria-label={task.status === "active" ? `暂停 ${task.name}` : `启用 ${task.name}`}
                checked={task.status === "active"}
                disabled={busy}
                onCheckedChange={(checked) => void onToggleEnabled(task, checked)}
                className="data-[state=checked]:bg-primary"
              />
              <Popover open={menuOpen} onOpenChange={setMenuOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`${task.name} 抽屉更多操作`}
                    className="text-muted-foreground hover:text-foreground size-7 rounded-lg"
                  >
                    <MoreHorizontalIcon className="size-4" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" sideOffset={6} className="w-36 rounded-xl p-1.5">
                  <button
                    type="button"
                    disabled={busy || isRunningNow}
                    onClick={() => {
                      setMenuOpen(false);
                      void onRunNow(task);
                    }}
                    className="hover:bg-accent disabled:opacity-50 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                  >
                    {busy || isRunningNow ? (
                      <Loader2Icon className="size-3.5 shrink-0 animate-spin" />
                    ) : (
                      <PlayIcon className="size-3.5 shrink-0" />
                    )}
                    <span>现在运行</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onEdit(task);
                    }}
                    className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                  >
                    <PencilIcon className="size-3.5 shrink-0" />
                    <span>编辑</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onDelete(task);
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

          <p className="text-muted-foreground line-clamp-3 text-[13px] leading-relaxed">
            {task.prompt}
          </p>

          <div className="text-muted-foreground/85 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span>
              {agentLabel}
              {task.model_name ? ` · ${task.model_name}` : ""}
            </span>
            {task.web_search_enabled && (
              <span className="inline-flex items-center gap-0.5">
                <GlobeIcon aria-hidden="true" className="size-3" />
                <span>联网</span>
              </span>
            )}
          </div>

          {task.auto_paused_reason && (
            <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              {task.auto_paused_reason}
            </p>
          )}

          <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <HistoryIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span>{formatScheduleRule(task)}</span>
            </span>
            <span>{footerStatusText}</span>
          </div>
        </div>

        <div className="flex flex-col gap-2.5 px-4 py-4">
          <div className="flex items-center justify-between">
            <h4 className="text-[13.5px] font-semibold">任务历史</h4>
            {visibleRuns.length > 0 && (
              <span className="text-muted-foreground text-xs tabular-nums">
                {visibleRuns.length} 次
              </span>
            )}
          </div>

          {loadError && (
            <p role="alert" className="text-destructive text-xs">
              {loadError}
            </p>
          )}

          {loading && visibleRuns.length === 0 ? (
            <div className="text-muted-foreground flex items-center gap-2 py-4 text-xs">
              <Loader2Icon className="size-3.5 animate-spin" />
              <span>正在加载任务历史…</span>
            </div>
          ) : visibleRuns.length === 0 ? (
            <p className="text-muted-foreground py-4 text-xs leading-relaxed">
              暂无执行记录。可等待下一次计划触发，或在上方「···」菜单中点击「现在运行」立即试跑。
            </p>
          ) : (
            <div data-slot="eap_scheduled-task-runs" className="flex flex-col gap-2">
              {visibleRuns.map((run) => {
                const isSelected = Boolean(run.session_id && run.session_id === activeSessionId);
                const meta = runStatusMeta(run.status);
                const showNonOkStatus = run.status !== "succeeded";
                const snippet =
                  run.output_preview ||
                  run.error_message ||
                  (run.status === "running" || run.status === "queued"
                    ? "任务正在后台执行中…"
                    : "点击查看完整对话");

                return (
                  <button
                    key={run.id}
                    type="button"
                    data-slot="eap_scheduled-task-run-row"
                    data-active={isSelected ? "" : undefined}
                    disabled={!run.session_id}
                    onClick={() => {
                      if (run.session_id) onSelectRunSession(run.session_id, task.id);
                    }}
                    className={cn(
                      "flex w-full flex-col gap-1 rounded-xl px-3.5 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default",
                      isSelected
                        ? "bg-accent ring-border ring-1"
                        : "bg-muted/60 hover:bg-muted dark:bg-foreground/[0.05] dark:hover:bg-foreground/[0.09]",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold tabular-nums">
                        {formatRunHistoryTime(run.started_at)}
                      </span>
                      {showNonOkStatus && (
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 text-[11px] font-medium",
                            meta.toneClass,
                          )}
                        >
                          {(run.status === "running" || run.status === "queued") && (
                            <Loader2Icon className="size-3 animate-spin" />
                          )}
                          {run.status === "failed" && <XCircleIcon className="size-3" />}
                          {(run.status === "skipped_busy" || run.status === "interrupted") && (
                            <AlertCircleIcon className="size-3" />
                          )}
                          <span>{meta.label}</span>
                        </span>
                      )}
                    </div>
                    <p
                      className={cn(
                        "line-clamp-2 text-xs leading-relaxed",
                        run.status === "failed" && !run.output_preview
                          ? "text-destructive/90"
                          : "text-muted-foreground",
                      )}
                    >
                      {snippet}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
