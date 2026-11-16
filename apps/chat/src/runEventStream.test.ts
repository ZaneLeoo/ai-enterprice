import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseRunEvent } from "@eap/contracts";
import type { Run, RunEvent } from "./api";
import { applyRunEvents, createRunEventBuffer } from "./runEventStream";

const run: Run = {
  id: "stream",
  session_id: "session",
  input: "问题",
  output: "",
  status: "running",
  error_code: null,
  seq: 0,
  created_at: "2026-11-14T00:00:00Z",
  finished_at: null,
};
const questions = [
  {
    id: "format",
    header: "格式",
    question: "请选择格式",
    options: [
      { label: "文档", description: "文本" },
      { label: "表格", description: "数据" },
    ],
  },
];
const event = (
  seq: number,
  kind: RunEvent["kind"] = "message.delta",
  data?: Record<string, unknown>,
): RunEvent => {
  const defaults: Partial<Record<RunEvent["kind"], Record<string, unknown>>> = {
    "message.delta": { text: `${seq}` },
    "message.completed": { text: "答案" },
    "tool.started": { tool_call_id: "call", name: "tool", args: {} },
    "question.required": { question_id: "q", run_id: run.id, tool_call_id: "call", questions },
    "run.finished": { status: "succeeded" },
  };
  return parseRunEvent(
    JSON.stringify({
      run_id: run.id,
      seq,
      kind,
      data: data ?? defaults[kind],
      created_at: "2026-11-14T00:00:01Z",
    }),
  );
};

describe("流式事件按帧提交", () => {
  let nextFrame = 0;
  let frames: Map<number, FrameRequestCallback>;
  let visibility: { visibilityState: string };
  beforeEach(() => {
    frames = new Map();
    visibility = { visibilityState: "visible" };
    vi.stubGlobal("document", visibility);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("同帧 1000 条增量只提交一次，保留每条事件且重放不重复", () => {
    const publish = vi.fn();
    const buffer = createRunEventBuffer(publish);
    const events = Array.from({ length: 1000 }, (_, index) => event(index + 1));
    for (const item of events) {
      buffer.push(item);
      buffer.push({ ...item });
    }
    expect(publish).not.toHaveBeenCalled();
    expect(frames.size).toBe(1);
    [...frames.values()][0]!(0);
    expect(publish).toHaveBeenCalledExactlyOnceWith(events);
    for (const item of events) buffer.push(item);
    buffer.flush();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each(["tool.started", "message.completed", "question.required", "run.finished"] as const)(
    "%s 立即连同排队正文提交，晚到帧不会重复提交",
    (kind) => {
      const publish = vi.fn();
      const buffer = createRunEventBuffer(publish);
      const text = event(1);
      const control = event(2, kind);
      buffer.push(text);
      const lateFrame = [...frames.values()][0]!;
      buffer.push(control);
      expect(publish).toHaveBeenCalledExactlyOnceWith([text, control]);
      expect(frames.size).toBe(0);
      lateFrame(0);
      expect(publish).toHaveBeenCalledTimes(1);
    },
  );

  it("隐藏标签页立即提交，切换可见性或断线可主动刷新尾部", () => {
    const publish = vi.fn();
    const buffer = createRunEventBuffer(publish);
    buffer.push(event(1));
    visibility.visibilityState = "hidden";
    buffer.flush();
    buffer.push(event(2));
    expect(publish.mock.calls).toEqual([[[event(1)]], [[event(2)]]]);
    expect(frames.size).toBe(0);
  });

  it("会话卸载取消帧，迟到回调与事件不会进入下一个运行", () => {
    const publish = vi.fn();
    const buffer = createRunEventBuffer(publish);
    buffer.push(event(1));
    const lateFrame = [...frames.values()][0]!;
    buffer.dispose();
    lateFrame(0);
    buffer.push(event(2, "run.finished"));
    buffer.flush();
    expect(frames.size).toBe(0);
    expect(publish).not.toHaveBeenCalled();
    const next = createRunEventBuffer(publish);
    next.push(event(1, "tool.started"));
    expect(publish).toHaveBeenCalledExactlyOnceWith([event(1, "tool.started")]);
  });
});

describe("运行快照与流式正文一致", () => {
  it("已被轮询覆盖的增量和其他 Run 不重复追加，完成文本采用服务端终值", () => {
    const snapshot = { ...run, output: "12", seq: 2 };
    expect(applyRunEvents(snapshot, run.id, [event(1), event(2), event(3)])).toMatchObject({
      seq: 3,
      output: "123",
    });
    expect(applyRunEvents(snapshot, "other", [event(3)])).toBe(snapshot);
    expect(
      applyRunEvents(snapshot, run.id, [
        event(3, "message.completed", { text: "最终答案" }),
        event(4, "run.finished", { status: "cancelled" }),
      ]),
    ).toMatchObject({
      seq: 4,
      output: "最终答案",
      status: "cancelled",
      finished_at: "2026-11-14T00:00:01Z",
    });
  });

  it("排队正文先于提问及回答状态生效", () => {
    const waiting = applyRunEvents(run, run.id, [event(1), event(2, "question.required")]);
    expect(waiting).toMatchObject({ output: "1", status: "waiting_input", seq: 2 });
    expect(
      applyRunEvents(waiting, run.id, [
        event(3, "question.completed", { question_id: "q", answers: { format: "文档" } }),
      ]),
    ).toMatchObject({ output: "1", status: "running", seq: 3 });
  });
});
