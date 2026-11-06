import { Component, useEffect, useState, type ReactNode } from "react";
import { CheckCircle2, CircleAlert, LoaderCircle, Wrench } from "lucide-react";
import { isActive, type Run, type RunEvent } from "./api";

const names: Record<string, string> = {
  calculator: "计算器",
  get_current_time: "时间查询",
  mes_get_work_order: "工单查询 · 模拟 MES",
};
const statuses: Record<string, string> = {
  queued: "等待执行",
  running: "正在处理",
  cancelling: "正在停止",
  succeeded: "已完成",
  failed: "运行失败",
  cancelled: "已停止",
  interrupted: "服务重启，运行已中断",
};
const errors: Record<string, string> = {
  agent_timeout: "请求超过等待时间，请稍后重试。",
  agent_step_limit: "已达到本次执行上限，可以缩小问题范围后重试。",
  model_unavailable: "模型服务暂时不可用，请稍后重试。",
  runtime_error: "模型或工具暂时不可用，请稍后重试。",
  service_restarted: "服务重启前的运行未能完成。已产生的内容已保留。",
  empty_response: "模型没有返回有效回复，请重试。",
};

export function ToolActivity({ events, active }: { events: RunEvent[]; active: boolean }) {
  const latest = new Map<string, RunEvent>();
  for (const item of events)
    if (item.kind.startsWith("tool.") && item.data.tool_call_id)
      latest.set(item.data.tool_call_id, item);
  if (!latest.size) return null;
  return (
    <div className="tool-activity" aria-label="工具执行记录">
      {[...latest.values()].map((item) => {
        const failed = item.kind === "tool.failed";
        const complete = item.kind === "tool.completed";
        const waiting = item.kind === "tool.started" && active;
        const Icon = complete
          ? CheckCircle2
          : failed
            ? CircleAlert
            : waiting
              ? LoaderCircle
              : Wrench;
        return (
          <details
            key={item.data.tool_call_id}
            className={failed ? "tool-card tool-error" : "tool-card"}
          >
            <summary>
              <Icon size={15} className={waiting ? "spinning" : ""} aria-hidden="true" />
              <span>{names[item.data.name ?? ""] ?? item.data.name ?? "工具"}</span>
              <span className="tool-status">
                {complete ? "完成" : failed ? "失败" : waiting ? "执行中" : "已中断"}
              </span>
            </summary>
            {item.data.summary && <pre>{item.data.summary}</pre>}
          </details>
        );
      })}
    </div>
  );
}

function HistoricalEvents({ run }: { run: Run }) {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const source = new EventSource(`/api/v1/runs/${run.id}/events`);
    source.onerror = () => setFailed(true);
    source.onopen = () => setFailed(false);
    source.addEventListener("run_event", (event: MessageEvent<string>) => {
      try {
        const item = JSON.parse(event.data) as RunEvent;
        setEvents((old) => (old.some((entry) => entry.seq === item.seq) ? old : [...old, item]));
        if (item.kind === "run.finished") source.close();
      } catch {
        setFailed(true);
      }
    });
    return () => source.close();
  }, [run.id]);
  return (
    <>
      <p className="trace-id">运行 ID：{run.id}</p>
      <p>
        状态：{statuses[run.status] ?? run.status} · 事件：{run.seq}
      </p>
      <ToolActivity events={events} active={isActive(run)} />
      {failed && <p role="status">记录暂时无法读取，正在重连。</p>}
    </>
  );
}

export function RunHistory({ runs }: { runs: Run[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  if (!runs.length) return null;
  return (
    <details className="run-history">
      <summary>运行记录 · {runs.length} 次</summary>
      {runs.map((run, index) => (
        <div className="run-history-row" key={run.id}>
          <button
            onClick={() => setExpanded(expanded === run.id ? null : run.id)}
            aria-expanded={expanded === run.id}
          >
            第 {index + 1} 次 · {statuses[run.status] ?? run.status}
            <span>
              {new Date(run.created_at).toLocaleTimeString("zh-CN", {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          </button>
          {expanded === run.id && <HistoricalEvents run={run} />}
        </div>
      ))}
    </details>
  );
}

export function RunOutcome({
  run,
  onRetry,
  disabled,
}: {
  run: Run | null;
  onRetry: () => void;
  disabled: boolean;
}) {
  if (!run || isActive(run) || run.status === "succeeded") return null;
  return (
    <div className="run-outcome" role="status">
      <strong>{statuses[run.status] ?? "运行已结束"}</strong>
      <p>{errors[run.error_code ?? ""] ?? "本次运行已停止。已产生的内容和工具结果已保留。"}</p>
      <button onClick={onRetry} disabled={disabled}>
        重试本次问题
      </button>
      <span>会创建一次新的运行</span>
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
      <div className="render-fallback">
        <p>消息展示遇到问题，已切换为文本。</p>
        <pre>{this.props.text}</pre>
      </div>
    ) : (
      this.props.children
    );
  }
}
