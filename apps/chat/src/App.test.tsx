import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { App } from "./App";
import { ApiError, errorText, type Run, type RunEvent } from "./api";
import { toThreadMessages } from "./transcript";

it("渲染工作助手和只读工具入口", () => {
  const html = renderToStaticMarkup(<App />);
  expect(html).toContain("工作助手");
  expect(html).toContain("查看工单进度");
  expect(html).toContain("新建对话");
});

it("将写操作确认事件映射为官方 approval 状态机并支持批准后取消覆盖", () => {
  const baseRun: Run = {
    id: "run-confirm-1",
    session_id: "sess-1",
    user_message_id: "msg-u1",
    input: "给工单添加备注",
    output: "",
    status: "waiting_confirmation",
    error_code: null,
    seq: 2,
    trace_id: "trace-123",
    created_at: "2026-11-08T10:00:00Z",
    finished_at: null,
  };
  const events: RunEvent[] = [
    {
      run_id: "run-confirm-1",
      seq: 1,
      kind: "tool.started",
      data: {
        tool_call_id: "call-1",
        name: "mes_add_work_order_note",
        display_name: "添加工单备注",
        category: "tool",
        args: { order_id: "WO-20261106-001", note: "质检通过" },
      },
      created_at: "2026-11-08T10:00:01Z",
    },
    {
      run_id: "run-confirm-1",
      seq: 2,
      kind: "confirmation.required",
      data: {
        confirmation_id: "conf-1",
        tool_call_id: "call-1",
        name: "mes_add_work_order_note",
        display_name: "添加工单备注",
        category: "tool",
        prompt: "确认调用「添加工单备注」执行写入操作？",
        args: { order_id: "WO-20261106-001", note: "质检通过" },
      },
      created_at: "2026-11-08T10:00:02Z",
    },
  ];
  const pendingMessages = toThreadMessages([], [baseRun], baseRun, events);
  const assistantMsg = pendingMessages.find((m) => m.role === "assistant")!;
  expect(assistantMsg.status).toEqual({ type: "requires-action", reason: "interrupt" });
  const toolPart = (assistantMsg.content as Exclude<typeof assistantMsg.content, string>)[0] as {
    type: "tool-call";
    approval?: {
      id: string;
      prompt?: string;
      approved?: boolean;
      resolution?: "expired" | "cancelled";
      text?: string;
    };
  };
  expect(toolPart.approval).toEqual({
    id: "conf-1",
    prompt: "确认调用「添加工单备注」执行写入操作？",
    allowFreeform: true,
  });

  const approvedEvents: RunEvent[] = [
    ...events,
    {
      run_id: "run-confirm-1",
      seq: 3,
      kind: "confirmation.completed",
      data: {
        confirmation_id: "conf-1",
        tool_call_id: "call-1",
        approved: true,
        note: "同意写入",
      },
      created_at: "2026-11-08T10:00:03Z",
    },
  ];
  const runningRun: Run = { ...baseRun, status: "running", seq: 3 };
  const approvedMessages = toThreadMessages([], [runningRun], runningRun, approvedEvents);
  const approvedAssistant = approvedMessages.find((m) => m.role === "assistant")!;
  expect(approvedAssistant.status).toEqual({ type: "running" });
  const approvedPart = (
    approvedAssistant.content as Exclude<typeof approvedAssistant.content, string>
  )[0] as typeof toolPart;
  expect(approvedPart.approval?.approved).toBe(true);
  expect(approvedPart.approval?.text).toBe("同意写入");

  const cancelledEvents: RunEvent[] = [
    ...approvedEvents,
    {
      run_id: "run-confirm-1",
      seq: 4,
      kind: "confirmation.cancelled",
      data: {
        confirmation_id: "conf-1",
        tool_call_id: "call-1",
        resolution: "cancelled",
      },
      created_at: "2026-11-08T10:00:04Z",
    },
  ];
  const cancelledRun: Run = {
    ...baseRun,
    status: "cancelled",
    seq: 4,
    finished_at: "2026-11-08T10:00:04Z",
  };
  const cancelledMessages = toThreadMessages([], [cancelledRun], cancelledRun, cancelledEvents);
  const cancelledPart = (
    cancelledMessages.find((m) => m.role === "assistant")!.content as Exclude<
      typeof assistantMsg.content,
      string
    >
  )[0] as typeof toolPart;
  expect(cancelledPart.approval?.approved).toBeUndefined();
  expect(cancelledPart.approval?.resolution).toBe("cancelled");
});

it("格式化配额超限与请求限流错误信息", () => {
  const quotaErr = new ApiError("quota_exceeded", "req-1", {
    traceId: "trace-1",
    quotaScope: "user",
    quotaMetric: "credits",
  });
  expect(errorText(quotaErr)).toContain("当前账号可用积分已达到上限");

  const rateErr = new ApiError("rate_limited", "req-2", {
    retryAfterSeconds: 42,
  });
  expect(errorText(rateErr)).toContain("42 秒后重试");
});
