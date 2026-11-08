import { renderGenerativeUI } from "@assistant-ui/generative-ui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { App } from "./App";
import { ApiError, errorText, type Run, type RunEvent } from "./api";
import { styledGenerativeUILibrary } from "./components/assistant-ui/elements/generative-ui";
import {
  GENERATIVE_UI_COMPONENT_ID,
  isRenderablePresentToolCall,
  parsePresentResult,
} from "./components/assistant-ui/elements/present-schema";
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

it("将 present 完成事件的结构化 result 映射为可渲染图表节点并支持官方词表渲染", () => {
  const run: Run = {
    id: "run-present-1",
    session_id: "sess-present-1",
    user_message_id: "msg-u-present",
    input: "帮我随机画一个折线图",
    output: "已生成模拟折线图。",
    status: "succeeded",
    error_code: null,
    seq: 3,
    created_at: "2026-11-08T11:00:00Z",
    finished_at: "2026-11-08T11:00:02Z",
  };
  const presentResult = {
    ui_component: GENERATIVE_UI_COMPONENT_ID,
    node: {
      _type: "Card" as const,
      title: "随机折线趋势（模拟示例）",
      children: [
        {
          _type: "Chart" as const,
          variant: "line",
          showAxis: true,
          showLegend: true,
          series: [
            {
              label: "示例序列",
              color: "emphasis",
              data: [
                { label: "08:00", value: 12 },
                { label: "10:00", value: 25 },
                { label: "12:00", value: 19 },
              ],
            },
          ],
        },
      ],
    },
  };
  const events: RunEvent[] = [
    {
      run_id: "run-present-1",
      seq: 1,
      kind: "tool.started",
      data: {
        tool_call_id: "call-present-1",
        name: "present",
        category: "tool",
        display_name: "界面与图表展示",
        args: { _type: "Card" },
      },
      created_at: "2026-11-08T11:00:01Z",
    },
    {
      run_id: "run-present-1",
      seq: 2,
      kind: "tool.completed",
      data: {
        tool_call_id: "call-present-1",
        name: "present",
        category: "tool",
        display_name: "界面与图表展示",
        duration_ms: 15,
        ui_components: [{ id: GENERATIVE_UI_COMPONENT_ID, version: 3 }],
        summary: "truncated summary",
        result: presentResult,
      },
      created_at: "2026-11-08T11:00:01Z",
    },
    {
      run_id: "run-present-1",
      seq: 3,
      kind: "message.completed",
      data: {
        part_id: "answer",
        text: "已生成模拟折线图。",
      },
      created_at: "2026-11-08T11:00:02Z",
    },
  ];
  const messages = toThreadMessages([], [run], null, events);
  const assistantMsg = messages.find((m) => m.role === "assistant")!;
  const toolPart = (assistantMsg.content as Exclude<typeof assistantMsg.content, string>)[0] as {
    type: "tool-call";
    toolName: string;
    result?: unknown;
    artifact?: unknown;
    isError?: boolean;
  };
  expect(toolPart.toolName).toBe("present");
  expect(toolPart.result).toEqual(presentResult);
  expect(
    isRenderablePresentToolCall({
      ...toolPart,
      status: { type: "complete" },
    }),
  ).toBe(true);

  const parsed = parsePresentResult(toolPart.result)!;
  const chartHtml = renderToStaticMarkup(
    <>{renderGenerativeUI(parsed.node, styledGenerativeUILibrary, { status: "done" })}</>,
  );
  expect(chartHtml).toContain("随机折线趋势（模拟示例）");
  expect(chartHtml).toContain('data-aui="chart"');
  expect(chartHtml).toContain('data-aui-variant="line"');
  expect(chartHtml).toContain("示例序列");
});
