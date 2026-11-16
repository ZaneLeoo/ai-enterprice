import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  isErrorResponse,
  isRunEvent,
  parseRunEvent,
  parseTranscriptEvents,
  type RunEvent,
} from "./index";

const examples: unknown[] = JSON.parse(
  readFileSync(new URL("../fixtures/events.json", import.meta.url), "utf8"),
);
const envelope = (body: unknown) => ({
  run_id: "run",
  seq: 1,
  created_at: "2026-11-16T00:00:00Z",
  ...(body as object),
});

describe("服务端生成的流式与回放契约", () => {
  it.each(examples)("接受当前事件及历史可选字段 %#", (example) => {
    const value = envelope(example);
    expect(parseRunEvent(JSON.stringify(value))).toEqual(value);
    expect(parseTranscriptEvents([value])).toEqual([value]);
  });

  it.each([
    { kind: "tool.completed", data: { name: "calculator" } },
    { kind: "message.delta", data: {} },
    { kind: "message.delta", data: { text: 1 } },
    { kind: "run.finished", data: { status: "running" } },
    { kind: "run.unknown", data: {} },
    { kind: "question.required", data: { question_id: "q" } },
    { kind: "model.usage", data: { model_call_id: "call" } },
    { kind: "message.delta", data: { text: "ok" }, seq: 0 },
    { kind: "message.delta", data: { text: "ok" }, seq: "1" },
    { kind: "message.delta", data: { text: "ok" }, created_at: "invalid" },
  ])("拒绝破损数据 %#，实时和回放行为一致", (example) => {
    const value = envelope(example);
    expect(isRunEvent(value)).toBe(false);
    expect(() => parseRunEvent(JSON.stringify(value))).toThrow("invalid_run_event");
    expect(() => parseTranscriptEvents([value])).toThrow("invalid_transcript_events");
  });

  it("区分事件后得到必填的工具调用 ID，禁止不完整的编译期类型", () => {
    const event = parseRunEvent(JSON.stringify(envelope(examples[11])));
    if (event.kind !== "tool.completed") throw new Error("fixture");
    const callId: string = event.data.tool_call_id;
    expect(callId).toBe("call");
    const incomplete: RunEvent = {
      run_id: "run",
      seq: 1,
      created_at: "",
      kind: "tool.completed",
      // @ts-expect-error tool.completed requires tool_call_id
      data: { name: "calculator" },
    };
    expect(isRunEvent(incomplete)).toBe(false);
  });

  it("保持 JSON 边界的错误可见且不改写输入", () => {
    expect(() => parseRunEvent("{")).toThrow();
    expect(() => parseTranscriptEvents(null)).toThrow("invalid_transcript_events");
    const original = envelope(examples[7]);
    expect(parseTranscriptEvents([original])[0]).toBe(original);
    expect(original).not.toHaveProperty("data.part_id");
  });

  it("识别两端共享的标准错误结构", () => {
    expect(isErrorResponse({ error: { code: "quota_exceeded", message: "超额" } })).toBe(true);
    expect(isErrorResponse({ error: { code: 1 } })).toBe(false);
    expect(isErrorResponse("<html>gateway</html>")).toBe(false);
  });
});
