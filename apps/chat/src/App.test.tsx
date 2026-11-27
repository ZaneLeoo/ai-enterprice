import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { renderGenerativeUI } from "@assistant-ui/generative-ui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { App } from "./App";
import { starterSuggestionsForAgent, type Agent, type Run, type RunEvent } from "./api";
import { Thread } from "./components/assistant-ui/elements/thread.aui";
import { styledGenerativeUILibrary } from "./components/assistant-ui/elements/generative-ui";
import {
  GENERATIVE_UI_COMPONENT_ID,
  isRenderablePresentToolCall,
  parsePresentResult,
} from "./components/assistant-ui/elements/present-schema";
import { toThreadMessages } from "./transcript";

it("未登录时渲染独立登录页而不是工作区", () => {
  const html = renderToStaticMarkup(<App />);
  expect(html).toContain("登录 企好AI");
  expect(html).toContain("用户名");
  expect(html).not.toContain("租户编码");
  expect(html).toContain("输入企业账号继续");
  expect(html).not.toContain('data-slot="sidebar"');
});

it("将工具调用直接映射为执行和完成状态", () => {
  const run: Run = {
    id: "run-tool-1",
    session_id: "sess-1",
    input: "给工单添加备注",
    output: "",
    status: "running",
    error_code: null,
    seq: 1,
    created_at: "2026-11-13T10:00:00Z",
    finished_at: null,
  };
  const started: RunEvent = {
    run_id: run.id,
    seq: 1,
    kind: "tool.started",
    data: {
      tool_call_id: "call-1",
      name: "mes_update_work_order_note",
      args: { note: "质检通过" },
    },
    created_at: run.created_at,
  };
  const running = toThreadMessages([], [run], run, [started]).find(
    (message) => message.role === "assistant",
  )!;
  expect(running.status).toEqual({ type: "running" });
  const completed: RunEvent = {
    ...started,
    seq: 2,
    kind: "tool.completed",
    data: { ...started.data, summary: "已更新", duration_ms: 10 },
  };
  const finished = toThreadMessages([], [run], run, [started, completed]).find(
    (message) => message.role === "assistant",
  )!;
  expect(finished.content).toEqual([
    expect.objectContaining({ type: "tool-call", result: "已更新", isError: false }),
  ]);
  expect(finished.content).not.toEqual([expect.objectContaining({ approval: expect.anything() })]);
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

function renderWelcomeThread(agent: Agent | undefined, messages: ThreadMessageLike[] = []): string {
  const Harness = () => {
    const runtime = useExternalStoreRuntime<ThreadMessageLike>({
      messages,
      suggestions: messages.length === 0 ? starterSuggestionsForAgent(agent) : [],
      convertMessage: (m) => m,
      onNew: async () => {},
    });
    return (
      <AssistantRuntimeProvider runtime={runtime}>
        <Thread autoFocus={false} />
      </AssistantRuntimeProvider>
    );
  };
  return renderToStaticMarkup(<Harness />);
}

it("欢迎页推荐问法随当前 Agent 配置切换并在无配置时不渲染", () => {
  const agentA: Agent = {
    id: "agent-a",
    name: "生产助手",
    description: "",
    published_version: 1,
    starter_prompts: [
      { title: "今日排程", label: "产线计划", prompt: "查看今日排程。" },
      { title: "设备点检", label: "", prompt: "列出待点检设备。" },
    ],
  };
  const agentB: Agent = {
    id: "agent-b",
    name: "财务助手",
    description: "",
    published_version: 2,
    starter_prompts: [{ title: "报销制度", label: "差旅标准", prompt: "差旅住宿标准是多少？" }],
  };
  const agentEmpty: Agent = {
    id: "agent-empty",
    name: "通用助手",
    description: "",
    published_version: 1,
    starter_prompts: [],
  };

  const htmlA = renderWelcomeThread(agentA);
  expect(htmlA).toContain("aui-thread-welcome-suggestion");
  expect(htmlA).toContain("今日排程");
  expect(htmlA).toContain("产线计划");
  expect(htmlA).toContain("设备点检");
  expect(htmlA).not.toContain("报销制度");
  expect(htmlA).not.toContain("查看工单进度");

  const htmlB = renderWelcomeThread(agentB);
  expect(htmlB).toContain("aui-thread-welcome-suggestion");
  expect(htmlB).toContain("报销制度");
  expect(htmlB).toContain("差旅标准");
  expect(htmlB).not.toContain("今日排程");

  const htmlEmpty = renderWelcomeThread(agentEmpty);
  expect(htmlEmpty).not.toContain("aui-thread-welcome-suggestion");
  expect(htmlEmpty).not.toContain("aui-thread-welcome-suggestions");

  const htmlUndefined = renderWelcomeThread(undefined);
  expect(htmlUndefined).not.toContain("aui-thread-welcome-suggestion");
  expect(htmlUndefined).not.toContain("aui-thread-welcome-suggestions");
});
