import type { ThreadMessageLike } from "@assistant-ui/react";
import { isActive, type ChatMessage, type Run, type RunEvent } from "./api";

type Part = Exclude<ThreadMessageLike["content"], string>[number];

export function mergeEvents(current: RunEvent[], incoming: RunEvent[]) {
  const events = new Map(current.map((event) => [`${event.run_id}:${event.seq}`, event]));
  for (const event of incoming) events.set(`${event.run_id}:${event.seq}`, event);
  return [...events.values()];
}

function assistantParts(run: Run, events: RunEvent[], canonical?: string): Part[] {
  const parts: Part[] = [];
  const indexes = new Map<string, number>();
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
      update(`reasoning:${data.part_id ?? "legacy"}`, (previous) => ({
        type: "reasoning",
        text: (previous?.type === "reasoning" ? previous.text : "") + data.text,
      }));
    } else if (
      (kind === "message.delta" || kind === "message.completed") &&
      data.text &&
      data.part_id
    ) {
      update(`text:${data.part_id}`, (previous) => ({
        type: "text",
        text:
          (kind === "message.delta" && previous?.type === "text" ? previous.text : "") + data.text,
      }));
    } else if (kind.startsWith("tool.") && data.tool_call_id) {
      const id = data.tool_call_id;
      update(`tool:${id}`, (previous) => {
        const prior = previous?.type === "tool-call" ? previous : undefined;
        const failed = kind === "tool.failed";
        const ended = kind !== "tool.started";
        return {
          type: "tool-call",
          toolCallId: id,
          toolName: data.name ?? prior?.toolName ?? "工具",
          argsText: data.args ? JSON.stringify(data.args, null, 2) : (prior?.argsText ?? ""),
          artifact: { eapToolEvent: kind },
          ...(ended
            ? {
                result: data.summary ?? (kind === "tool.cancelled" ? "工具执行已停止" : ""),
                isError: failed || kind === "tool.cancelled",
              }
            : {}),
        };
      });
    }
  }
  // Pre-upgrade runs have no model segment IDs; restore their canonical text as-is.
  if (!parts.some((part) => part.type === "text") && (canonical || run.output))
    parts.push({ type: "text", text: canonical || run.output });
  return parts;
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
    const parts = assistantParts(run, byRun.get(run.id) ?? [], assistant.get(run.id)?.content);
    if (!parts.length && !isActive(run)) return;
    items.push({
      time: assistant.get(run.id)?.created_at ?? run.finished_at ?? run.created_at,
      message: {
        id: `run-${run.id}`,
        role: "assistant",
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
