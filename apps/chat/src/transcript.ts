import type { ThreadMessageLike } from "@assistant-ui/react";
import {
  isActive,
  type ChatMessage,
  type QuestionRequest,
  type Run,
  type RunEvent,
  type UiComponentRef,
} from "./api";
import { knowledgeSources } from "./knowledgeSources";
import { webPreviews, webSourcePart, webSources } from "./webSources";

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

function toolActivityLabel(data: RunEvent["data"]) {
  const displayName = data.display_name ?? data.name ?? "工具";
  if (data.category === "skill") {
    return data.skill_path === "SKILL.md" || !data.skill_path
      ? `读取技能 · ${displayName}`
      : `读取技能资料 · ${displayName}`;
  }
  return `执行工具 · ${displayName}`;
}

function assistantParts(
  run: Run,
  events: RunEvent[],
  canonical?: string,
  currentRunId?: string,
): { parts: Part[]; presentation: ActivityPresentation } {
  const parts: Part[] = [];
  const indexes = new Map<string, number>();
  const entries: ActivityPresentation["entries"] = {};
  let reasoningCount = 0;
  let hasTool = false;
  const sourceParts = new Map<string, Part>();
  const questionTools = new Map<string, string>();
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
    if (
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
      if (kind === "tool.completed" && data.name === "knowledge_search") {
        for (const source of knowledgeSources(data.sources))
          sourceParts.set(source.url, {
            type: "source",
            sourceType: "url",
            id: source.url,
            url: source.url,
            title: `${source.document_title}${source.document_version ? ` · v${source.document_version}` : ""}`,
          });
      }
      const isWebTool = data.name === "web_search" || data.name === "web_fetch";
      if (kind === "tool.completed" && isWebTool) {
        for (const source of webSources(data.sources)) {
          const previous = sourceParts.get(source.url);
          const previousMeta =
            previous?.type === "source" ? previous.providerMetadata?.eap : undefined;
          sourceParts.set(
            source.url,
            webSourcePart({ ...webSources([previousMeta])[0], ...source }),
          );
        }
      }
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
          category?: "tool" | "skill";
          displayName?: string;
          skillPath?: string;
          sources?: ReturnType<typeof knowledgeSources>;
          webSources?: ReturnType<typeof webSources>;
          webPreviews?: ReturnType<typeof webPreviews>;
          meta?: Record<string, unknown>;
          question?: QuestionRequest;
        };
        const category = data.category ?? priorArtifact.category;
        const displayName = data.display_name ?? priorArtifact.displayName;
        const skillPath = data.skill_path ?? priorArtifact.skillPath;
        const matchedSources =
          kind === "tool.completed" && data.name === "knowledge_search"
            ? knowledgeSources(data.sources)
            : [];
        const matchedWebSources =
          kind === "tool.completed" && isWebTool ? webSources(data.sources) : [];
        const matchedWebPreviews =
          kind === "tool.completed" && isWebTool
            ? webPreviews(data.web_previews, data.sources)
            : [];
        return {
          type: "tool-call",
          toolCallId: id,
          toolName: data.name ?? prior?.toolName ?? "工具",
          args: (data.args ?? prior?.args ?? {}) as NonNullable<
            Extract<Part, { type: "tool-call" }>["args"]
          >,
          argsText: data.args ? JSON.stringify(data.args, null, 2) : (prior?.argsText ?? ""),
          artifact: {
            ...priorArtifact,
            eapToolEvent: kind,
            ...(data.meta ? { meta: { ...priorArtifact.meta, ...data.meta } } : {}),
            ...(category ? { category } : {}),
            ...(displayName ? { displayName } : {}),
            ...(skillPath ? { skillPath } : {}),
            ...(data.artifact_job ? { artifactJob: data.artifact_job } : {}),
            ...(matchedWebSources.length ? { webSources: matchedWebSources } : {}),
            ...(matchedWebPreviews.length ? { webPreviews: matchedWebPreviews } : {}),
            ...((failed || kind === "tool.cancelled") &&
            priorArtifact.question?.status === "pending"
              ? { question: { ...priorArtifact.question, status: "inactive" } }
              : {}),
            ...(matchedSources.length
              ? { sources: matchedSources }
              : priorArtifact.sources
                ? { sources: priorArtifact.sources }
                : {}),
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
          ...(prior?.approval ? { approval: prior.approval } : {}),
          ...(ended
            ? {
                result:
                  data.result !== undefined
                    ? data.result
                    : (data.summary ?? (kind === "tool.cancelled" ? "工具执行已停止" : "")),
                isError: failed || kind === "tool.cancelled",
              }
            : {}),
        };
      });
      const tool = parts[indexes.get(`tool:${id}`)!];
      entries[`tool-call:${id}`] = {
        kind:
          tool?.type === "tool-call" && tool.toolName === "ask_user_question"
            ? "attention"
            : "tool",
        label: entries[`tool-call:${id}`]?.label ?? toolActivityLabel(data),
        subkind: "tool",
        isError: ended ? failed : entries[`tool-call:${id}`]?.isError,
      };
    } else if (
      ["question.required", "question.completed", "question.cancelled"].includes(kind) &&
      data.question_id
    ) {
      if (data.run_id && data.run_id !== run.id) continue;
      const id = data.tool_call_id ?? questionTools.get(data.question_id);
      if (!id) continue;
      questionTools.set(data.question_id, id);
      hasTool = true;
      update(`tool:${id}`, (previous) => {
        const prior = previous?.type === "tool-call" ? previous : undefined;
        const priorArtifact = (prior?.artifact ?? {}) as { question?: QuestionRequest };
        const previousQuestion = priorArtifact.question;
        const question: QuestionRequest = {
          question_id: data.question_id!,
          run_id: run.id,
          tool_call_id: id,
          questions: data.questions ?? previousQuestion?.questions ?? [],
          status:
            kind === "question.required"
              ? "pending"
              : kind === "question.completed"
                ? "answered"
                : data.reason === "expired"
                  ? "inactive"
                  : "cancelled",
          ...(data.answers
            ? { answers: data.answers }
            : previousQuestion?.answers
              ? { answers: previousQuestion.answers }
              : {}),
        };
        return {
          type: "tool-call",
          toolCallId: id,
          toolName: "ask_user_question",
          args: prior?.args ?? { questions: question.questions },
          argsText: prior?.argsText ?? JSON.stringify({ questions: question.questions }),
          artifact: { ...priorArtifact, question },
          ...(prior?.result !== undefined ? { result: prior.result } : {}),
          ...(prior?.isError !== undefined ? { isError: prior.isError } : {}),
        };
      });
      entries[`tool-call:${id}`] = { kind: "attention", label: "补充信息", subkind: "tool" };
    } else if (kind.startsWith("confirmation.") && data.tool_call_id) {
      const id = data.tool_call_id;
      hasTool = true;
      update(`tool:${id}`, (previous) => {
        const prior = previous?.type === "tool-call" ? previous : undefined;
        const priorArtifact = (prior?.artifact ?? {}) as {
          eapToolEvent?: string;
          durationMs?: number;
          uiComponents?: UiComponentRef[];
          category?: "tool" | "skill";
          displayName?: string;
          skillPath?: string;
        };
        const category = data.category ?? priorArtifact.category ?? "tool";
        const displayName = data.display_name ?? priorArtifact.displayName;
        const approvalId = data.confirmation_id ?? prior?.approval?.id ?? id;
        const prompt =
          data.prompt ??
          prior?.approval?.prompt ??
          `确认调用「${displayName ?? data.name ?? prior?.toolName ?? "工具"}」执行写入操作？`;
        const nextApproval =
          kind === "confirmation.required"
            ? {
                id: approvalId,
                prompt,
                allowFreeform: true,
              }
            : kind === "confirmation.completed" || kind === "confirmation.rejected"
              ? {
                  id: approvalId,
                  prompt,
                  approved: kind === "confirmation.completed" ? (data.approved ?? true) : false,
                  ...(data.note ? { text: data.note, reason: data.note } : {}),
                }
              : {
                  id: approvalId,
                  prompt,
                  ...(prior?.approval?.text ? { text: prior.approval.text } : {}),
                  ...(prior?.approval?.reason ? { reason: prior.approval.reason } : {}),
                  resolution:
                    data.resolution ?? (kind === "confirmation.expired" ? "expired" : "cancelled"),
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
            ...priorArtifact,
            eapToolEvent: priorArtifact.eapToolEvent ?? "tool.started",
            category,
            ...(displayName ? { displayName } : {}),
          },
          approval: nextApproval,
          ...(prior?.result !== undefined ? { result: prior.result } : {}),
          ...(prior?.isError !== undefined ? { isError: prior.isError } : {}),
        };
      });
      entries[`tool-call:${id}`] ??= {
        kind: "tool",
        label: toolActivityLabel(data),
        subkind: "tool",
        isError: kind === "confirmation.rejected" || kind === "confirmation.expired",
      };
      if (kind === "confirmation.rejected" || kind === "confirmation.expired") {
        entries[`tool-call:${id}`] = {
          ...entries[`tool-call:${id}`]!,
          isError: true,
        };
      }
    }
  }
  if (!isActive(run) || run.status === "cancelling" || run.id !== currentRunId) {
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part?.type === "tool-call") {
        const artifact = part.artifact as { question?: QuestionRequest } | undefined;
        if (artifact?.question?.status === "pending") {
          parts[i] = {
            ...part,
            artifact: {
              ...artifact,
              question: { ...artifact.question, status: "inactive" },
            },
          };
        }
      }
      if (
        part?.type === "tool-call" &&
        part.approval &&
        part.approval.approved === undefined &&
        part.approval.resolution === undefined
      ) {
        parts[i] = {
          ...part,
          approval: {
            ...part.approval,
            resolution: run.error_code === "confirmation_expired" ? "expired" : "cancelled",
          },
        };
      }
    }
  }
  // Pre-upgrade runs have no model segment IDs; restore their canonical text as-is.
  if (!parts.some((part) => part.type === "text") && (canonical || run.output))
    parts.push({ type: "text", id: "answer", text: canonical || run.output });
  if (!entries["text:answer"] && parts.some((part) => part.type === "text" && part.id === "answer"))
    entries["text:answer"] = { kind: "answer", label: "最终回答" };
  return {
    parts: [...parts, ...sourceParts.values()],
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
      active?.id ?? runs.at(-1)?.id,
    );
    if (!parts.length && !isActive(run)) return;
    const hasPendingApproval = parts.some(
      (part) =>
        part.type === "tool-call" &&
        part.approval != null &&
        part.approval.approved === undefined &&
        part.approval.resolution === undefined,
    );
    const hasPendingQuestion = parts.some(
      (part) =>
        part.type === "tool-call" &&
        (part.artifact as { question?: QuestionRequest } | undefined)?.question?.status ===
          "pending",
    );
    items.push({
      time: assistant.get(run.id)?.created_at ?? run.finished_at ?? run.created_at,
      message: {
        id: `run-${run.id}`,
        role: "assistant",
        createdAt: new Date(run.created_at),
        content: parts,
        status: isActive(run)
          ? run.status === "waiting_confirmation" ||
            run.status === "waiting_input" ||
            hasPendingApproval ||
            hasPendingQuestion
            ? { type: "requires-action", reason: "interrupt" }
            : { type: "running" }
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
