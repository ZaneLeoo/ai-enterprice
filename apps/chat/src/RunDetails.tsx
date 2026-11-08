import { Component, useState, type ReactNode } from "react";
import { AlertTriangleIcon, HistoryIcon, RotateCcwIcon } from "lucide-react";
import { controlErrors, formatQuotaError, isActive, type Run, type RunEvent } from "./api";
import { field, mono, paper } from "./components/assistant-ui/elements/surfaces";
import { Button } from "./components/ui/button";
import { cn } from "./lib/utils";

const statuses: Record<string, string> = {
  queued: "等待执行",
  running: "正在处理",
  waiting_confirmation: "等待确认",
  cancelling: "正在停止",
  succeeded: "已完成",
  failed: "运行失败",
  cancelled: "已停止",
  interrupted: "服务重启，运行已中断",
};
const errors: Record<string, string> = {
  ...controlErrors,
  agent_timeout: "请求超过等待时间，请稍后重试。",
  agent_step_limit: "已达到本次执行上限，可以缩小问题范围后重试。",
  model_unavailable: "模型服务暂时不可用，请稍后重试。",
  runtime_error: "模型或工具暂时不可用，请稍后重试。",
  service_restarted: "服务重启前的运行未能完成。已产生的内容已保留。",
  empty_response: "模型没有返回有效回复，请重试。",
  output_limit: "模型已达到输出上限，已保留生成的内容。可以缩小问题范围后重试。",
};

export function RunHistory({ runs }: { runs: Run[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  if (!runs.length) return null;
  return (
    <details className="text-muted-foreground group border-border/60 border-t pt-1.5 text-xs">
      <summary className="hover:text-foreground flex cursor-pointer list-none items-center gap-1.5 py-1 transition-colors select-none">
        <HistoryIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />
        <span>运行记录 · {runs.length} 次</span>
      </summary>
      <div className="mt-1 flex flex-col gap-1 pb-1">
        {runs.map((run, index) => (
          <div key={run.id} className={cn(field, "rounded-xl px-1.5 py-1")}>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-full justify-between px-2 text-xs font-normal"
              onClick={() => setExpanded(expanded === run.id ? null : run.id)}
              aria-expanded={expanded === run.id}
            >
              <span>
                第 {index + 1} 次 · {statuses[run.status] ?? run.status}
              </span>
              <span className={cn(mono, "text-muted-foreground tabular-nums")}>
                {new Date(run.created_at).toLocaleTimeString("zh-CN", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </Button>
            {expanded === run.id && (
              <p
                className={cn(
                  mono,
                  "trace-id text-muted-foreground px-2 pt-0.5 pb-1 wrap-anywhere",
                )}
              >
                运行 ID：{run.id} · 事件：{run.seq}
                {run.trace_id ? ` · Trace ID：${run.trace_id}` : ""}
              </p>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}

export function RunOutcome({
  run,
  events,
  onRetry,
  disabled,
}: {
  run: Run | null;
  events?: RunEvent[] | undefined;
  onRetry: () => void;
  disabled: boolean;
}) {
  if (!run || isActive(run) || run.status === "succeeded") return null;
  const quotaEvent = events
    ?.filter((event) => event.run_id === run.id && event.kind === "quota.exceeded")
    .at(-1);
  const outcomeMessage =
    run.error_code === "quota_exceeded"
      ? formatQuotaError(quotaEvent?.data.quota_scope, quotaEvent?.data.quota_metric)
      : (errors[run.error_code ?? ""] ?? "本次运行已停止。已产生的内容和工具结果已保留。");
  return (
    <div
      className={cn(paper, "mb-2 flex flex-col gap-2 rounded-2xl px-4 py-3 text-sm")}
      role="status"
    >
      <div className="flex items-center gap-2">
        <AlertTriangleIcon aria-hidden="true" className="size-4 shrink-0 text-amber-500" />
        <strong className="text-[13.5px] font-medium">
          {statuses[run.status] ?? "运行已结束"}
        </strong>
      </div>
      <p className="text-muted-foreground text-[13px] leading-relaxed">{outcomeMessage}</p>
      {run.trace_id && (
        <p className={cn(mono, "text-muted-foreground text-xs wrap-anywhere")}>
          Trace ID：{run.trace_id}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <Button
          onClick={onRetry}
          disabled={disabled}
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 rounded-full px-3 text-xs"
        >
          <RotateCcwIcon aria-hidden="true" className="size-3" />
          重试本次问题
        </Button>
        <span className="text-muted-foreground text-xs">会创建一次新的运行</span>
      </div>
    </div>
  );
}

export class MessageFallback extends Component<
  { children: ReactNode; text: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="p-4">
        <p>消息展示遇到问题，已切换为文本。</p>
        <pre className="whitespace-pre-wrap wrap-anywhere">{this.props.text}</pre>
      </div>
    ) : (
      this.props.children
    );
  }
}
