import type { ThreadMessageLike } from "@assistant-ui/react";
import { isActive, type ChatMessage, type Run, type RunEvent, type UiComponentRef } from "./api";

type Part = Exclude<ThreadMessageLike["content"], string>[number];

export type ActivityKind = "commentary" | "tool" | "pending" | "answer" | "attention";

export type ActivityPresentation = {
  timing?: { startedAt: number; completedAt?: number };
  entries: Record<
    string,
    {
      kind: ActivityKind;
      label: string;
      subkind?: "reasoning" | "commentary" | "tool" | undefined;
      isError?: boolean | undefined;
      uiComponents?: UiComponentRef[] | undefined;
    }
  >;
};

export function mergeEvents(current: RunEvent[], incoming: RunEvent[]) {
  const events = new Map(current.map((event) => [`${event.run_id}:${event.seq}`, event]));
  for (const event of incoming) events.set(`${event.run_id}:${event.seq}`, event);
  return [...events.values()];
}

function toolActivityLabel(name: string, args?: Record<string, unknown>) {
  if (name === "mes_get_work_order") return "查询工单进度";
  if (name === "calculator") return "计算结果";
  if (name === "get_current_time") return "查询当前时间";
  if (name === "read_file" && typeof args?.file_path === "string") {
    const skill = /^\/skills\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(SKILL\.md|references\/.+)$/.exec(
      args.file_path,
    );
    if (skill)
      return skill[2] === "SKILL.md" ? `读取技能 · ${skill[1]}` : `读取技能资料 · ${skill[1]}`;
  }
  return `执行工具 · ${name}`;
}

function assistantParts(
  run: Run,
  events: RunEvent[],
  canonical?: string,
): { parts: Part[]; presentation: ActivityPresentation } {
  const parts: Part[] = [];
  const indexes = new Map<string, number>();
  const entries: ActivityPresentation["entries"] = {};
  let reasoningCount = 0;
  let hasTool = false;
  function componentRefs(value: unknown): UiComponentRef[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const refs = value.filter(
      (ref): ref is UiComponentRef =>
        !!ref &&
        typeof ref === "object" &&
        typeof (ref as { id?: unknown }).id === "string" &&
        Number.isInteger((ref as { version?: unknown }).version),
    );
    return refs.length ? refs : undefined;
  }
  function update(key: string, make: (previous: Part | undefined) => Part) {
    const index = indexes.get(key);
    if (index !== undefined) parts[index] = make(parts[index]);
    else {
      indexes.set(key, parts.length);
      parts.push(make(undefined));
    }
  }
  for (const { kind, data } of events.sort((a, b) => a.seq - b.seq)) {
    if (kind === "reasoning.delta" && data.text) {
      const partId = data.part_id ?? "legacy";
      update(`reasoning:${partId}`, (previous) => ({
        type: "reasoning",
        id: partId,
        text: (previous?.type === "reasoning" ? previous.text : "") + data.text,
      }));
      if (!entries[`reasoning:${partId}`]) {
        reasoningCount += 1;
        entries[`reasoning:${partId}`] = {
          kind: "commentary",
          label: hasTool || reasoningCount > 1 ? "继续分析" : "分析请求",
          subkind: "reasoning",
        };
      }
    } else if (
      ["message.delta", "message.segment.completed", "message.completed"].includes(kind) &&
      data.text
    ) {
      const partId = data.part_id ?? "answer";
      update(`text:${partId}`, (previous) => ({
        type: "text",
        id: partId,
        text:
          (kind === "message.delta" && previous?.type === "text" ? previous.text : "") + data.text,
      }));
      if (kind === "message.completed")
        entries[`text:${partId}`] = { kind: "answer", label: "最终回答" };
      else if (kind === "message.segment.completed" && data.purpose === "commentary") {
        const isReasoningSummary = data.source === "reasoning_summary";
        if (isReasoningSummary) reasoningCount += 1;
        entries[`text:${partId}`] = {
          kind: "commentary",
          label: isReasoningSummary
            ? hasTool || reasoningCount > 1
              ? "继续分析"
              : "分析请求"
            : "执行说明",
          subkind: isReasoningSummary ? "reasoning" : "commentary",
        };
      } else entries[`text:${partId}`] ??= { kind: "pending", label: "正在生成" };
    } else if (kind.startsWith("tool.") && data.tool_call_id) {
      const id = data.tool_call_id;
      hasTool = true;
      const failed = kind === "tool.failed";
      const ended = kind !== "tool.started";
      update(`tool:${id}`, (previous) => {
        const prior = previous?.type === "tool-call" ? previous : undefined;
        const priorArtifact = (prior?.artifact ?? {}) as {
          eapToolEvent?: string;
          durationMs?: number;
          uiComponents?: UiComponentRef[];
        };
        return {
          type: "tool-call",
          toolCallId: id,
          toolName: data.name ?? prior?.toolName ?? "工具",
          args: (data.args ?? prior?.args ?? {}) as NonNullable<
            Extract<Part, { type: "tool-call" }>["args"]
          >,
          argsText: data.args ? JSON.stringify(data.args, null, 2) : (prior?.argsText ?? ""),
          artifact: {
            eapToolEvent: kind,
            ...(componentRefs(data.ui_components)
              ? { uiComponents: componentRefs(data.ui_components) }
              : priorArtifact.uiComponents
                ? { uiComponents: priorArtifact.uiComponents }
                : {}),
            ...(typeof data.duration_ms === "number"
              ? { durationMs: data.duration_ms }
              : typeof priorArtifact.durationMs === "number"
                ? { durationMs: priorArtifact.durationMs }
                : {}),
          },
          ...(ended
            ? {
                result: data.summary ?? (kind === "tool.cancelled" ? "工具执行已停止" : ""),
                isError: failed || kind === "tool.cancelled",
              }
            : {}),
        };
      });
      entries[`tool-call:${id}`] = {
        kind: "tool",
        label:
          entries[`tool-call:${id}`]?.label ?? toolActivityLabel(data.name ?? "工具", data.args),
        subkind: "tool",
        isError: ended ? failed : entries[`tool-call:${id}`]?.isError,
      };
    }
  }
  // Pre-upgrade runs have no model segment IDs; restore their canonical text as-is.
  if (!parts.some((part) => part.type === "text") && (canonical || run.output))
    parts.push({ type: "text", id: "answer", text: canonical || run.output });
  if (!entries["text:answer"] && parts.some((part) => part.type === "text" && part.id === "answer"))
    entries["text:answer"] = { kind: "answer", label: "最终回答" };
  return {
    parts,
    presentation: {
      timing: {
        startedAt: Date.parse(run.created_at),
        ...(run.finished_at ? { completedAt: Date.parse(run.finished_at) } : {}),
      },
      entries,
    },
  };
}

export function toThreadMessages(
  messages: ChatMessage[],
  runs: Run[],
  active: Run | null,
  events: RunEvent[],
): ThreadMessageLike[] {
  const byId = new Map(runs.map((run) => [run.id, run]));
  if (active) byId.set(active.id, active);
  const byRun = new Map<string, RunEvent[]>();
  for (const event of events) {
    const items = byRun.get(event.run_id) ?? [];
    items.push(event);
    byRun.set(event.run_id, items);
  }
  const assistant = new Map(
    messages.filter((m) => m.role === "assistant" && m.run_id).map((m) => [m.run_id, m]),
  );
  const emitted = new Set<string>();
  const items: { message: ThreadMessageLike; time?: string | undefined }[] = [];
  function addRun(run: Run) {
    if (emitted.has(run.id)) return;
    emitted.add(run.id);
    const { parts, presentation } = assistantParts(
      run,
      byRun.get(run.id) ?? [],
      assistant.get(run.id)?.content,
    );
    if (!parts.length && !isActive(run)) return;
    items.push({
      time: assistant.get(run.id)?.created_at ?? run.finished_at ?? run.created_at,
      message: {
        id: `run-${run.id}`,
        role: "assistant",
        createdAt: new Date(run.created_at),
        content: parts,
        status: isActive(run)
          ? { type: "running" }
          : run.status === "succeeded"
            ? { type: "complete", reason: "stop" }
            : {
                type: "incomplete",
                reason:
                  run.status === "cancelled"
                    ? "cancelled"
                    : run.status === "failed"
                      ? "error"
                      : "other",
              },
        metadata: {
          runId: run.id,
          custom: { activityPresentation: presentation },
        },
      },
    });
  }
  for (const message of messages) {
    const run = message.run_id ? byId.get(message.run_id) : undefined;
    if (message.role === "assistant" && run) addRun(run);
    else
      items.push({
        time: message.created_at,
        message: { id: message.id, role: message.role, content: message.content },
      });
  }
  for (const run of byId.values()) {
    if (
      !emitted.has(run.id) &&
      run.user_message_id &&
      !messages.some((m) => m.id === run.user_message_id)
    )
      items.push({
        time: run.created_at,
        message: { id: run.user_message_id, role: "user", content: run.input },
      });
    addRun(run);
  }
  // A cancelled turn can have only tool/reasoning events, without a canonical
  // assistant row. Keep it at the original turn when later replies are loaded.
  return items
    .sort((a, b) => {
      if (!a.time) return b.time ? -1 : 0;
      if (!b.time) return 1;
      return a.time.localeCompare(b.time);
    })
    .map((item) => item.message);
}
