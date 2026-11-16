import { renderToStaticMarkup } from "react-dom/server";
import { parseRunEvent } from "@eap/contracts";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { isActive, type QuestionRequest, type Run, type RunEvent, type UserQuestion } from "./api";
import { ElicitationForm } from "./components/assistant-ui/elements/question-elicitation";
import { QuestionFlow } from "./components/assistant-ui/elements/question-flow";
import { createThreadMessageConverter, mergeEvents, toThreadMessages } from "./transcript";
import { webPreviews } from "./webSources";

const run: Run = {
  id: "question-run",
  session_id: "question-session",
  input: "整理本月报告",
  output: "",
  status: "waiting_input",
  error_code: null,
  seq: 3,
  created_at: "2026-11-12T00:00:00Z",
  finished_at: null,
};
const questionId = "11111111-1111-4111-8111-111111111111";
const questions: UserQuestion[] = [
  {
    id: "format",
    header: "报告格式",
    question: "需要哪种报告格式？",
    options: [
      { label: "文档", description: "适合详细阅读" },
      { label: "演示文稿", description: "适合会议展示" },
    ],
  },
];
function event(seq: number, kind: RunEvent["kind"], data: Record<string, unknown>): RunEvent {
  return parseRunEvent(
    JSON.stringify({ run_id: run.id, seq, kind, data, created_at: run.created_at }),
  );
}
const required = [
  event(1, "tool.started", {
    tool_call_id: "ask-1",
    name: "ask_user_question",
    args: { questions },
    meta: { effect: "user_input" },
  }),
  event(2, "question.required", {
    question_id: questionId,
    run_id: run.id,
    tool_call_id: "ask-1",
    questions,
  }),
];
function assistant(events: RunEvent[], current = run, runs = [current]) {
  return toThreadMessages([], runs, current, events).find(
    (message) => message.id === `run-${run.id}`,
  )!;
}
function toolParts(events: RunEvent[], current = run, runs = [current]) {
  const message = assistant(events, current, runs);
  if (typeof message.content === "string") throw new Error("Expected structured transcript");
  return message.content.filter((part) => part.type === "tool-call");
}
function question(events: RunEvent[], current = run, runs = [current]) {
  return (toolParts(events, current, runs)[0]!.artifact as { question: QuestionRequest }).question;
}

describe("流式历史消息复用", () => {
  it("新正文复用已完成轮次和未变来源，去重回放保持事件引用", () => {
    const convert = createThreadMessageConverter();
    const history: Run = { ...run, id: "history", status: "succeeded", output: "历史回答" };
    const runs = [history, run];
    const source = {
      source_type: "url" as const,
      citation_id: "WEB:0123456789abcdef01234567",
      url: "https://docs.example.com/guide",
      title: "来源",
    };
    const events = [
      { ...event(1, "message.completed", { text: history.output }), run_id: history.id },
      event(1, "tool.completed", { tool_call_id: "search", name: "web_search", sources: [source] }),
    ];
    const before = convert([], runs, run, events);
    const incoming = event(2, "message.delta", { part_id: "answer", text: "新回答" });
    const merged = mergeEvents(events, [incoming]);
    const after = convert([], runs, { ...run, seq: 2, output: "新回答" }, merged);
    expect(after.find((message) => message.id === "run-history")).toBe(
      before.find((message) => message.id === "run-history"),
    );
    const sourceOf = (items: typeof before) => {
      const content = items.find((message) => message.id === `run-${run.id}`)!.content;
      return typeof content === "string"
        ? undefined
        : content.find((part) => part.type === "source");
    };
    expect(sourceOf(after)).toBe(sourceOf(before));
    expect(
      mergeEvents(
        merged,
        merged.map((item) => ({ ...item })),
      ),
    ).toBe(merged);
    const removed = convert(
      [],
      [run],
      run,
      events.filter((item) => item.run_id === run.id),
    );
    expect(removed.some((message) => message.id === "run-history")).toBe(false);
  });

  it("历史补取与新运行使旧提问失效，独立工作区不复用另一会话缓存", () => {
    const convert = createThreadMessageConverter();
    const before = convert([], [run], run, required);
    const next: Run = { ...run, id: "next", status: "running" };
    const after = convert([], [run, next], next, required);
    const prior = after.find((message) => message.id === `run-${run.id}`)!;
    expect(prior).not.toBe(before.find((message) => message.id === prior.id));
    expect(prior).toEqual(
      toThreadMessages([], [run, next], next, required).find((message) => message.id === prior.id),
    );
    const refreshed = convert([], [run], run, [
      ...required,
      event(3, "question.completed", { question_id: questionId, answers: { format: "文档" } }),
    ]);
    expect(refreshed).toEqual(
      toThreadMessages([], [run], run, [
        ...required,
        event(3, "question.completed", { question_id: questionId, answers: { format: "文档" } }),
      ]),
    );
    expect(createThreadMessageConverter()([], [run], run, required)[0]).not.toBe(before[0]);
  });
});

describe("结构化提问实时映射和历史回放", () => {
  it("等待输入保持活动状态，并通过独立提问呈现 requires-action", () => {
    expect(isActive(run)).toBe(true);
    const beforeStatusUpdate: Run = { ...run, status: "running" };
    expect(assistant(required, beforeStatusUpdate).status).toEqual({
      type: "requires-action",
      reason: "interrupt",
    });
    expect(toolParts(required)).toHaveLength(1);
    expect(question(required)).toEqual({
      question_id: questionId,
      run_id: run.id,
      tool_call_id: "ask-1",
      questions,
      status: "pending",
    });
    expect(toolParts(required)[0]).not.toHaveProperty("approval");
    expect(assistant(required).metadata?.custom).toMatchObject({
      activityPresentation: { entries: { "tool-call:ask-1": { kind: "attention" } } },
    });
  });

  it("完成事件无需 tool_call_id，恢复选项和自定义回答且不重复问卡", () => {
    const answers = { format: "自定义电子表格" };
    const events = [
      ...required,
      event(3, "question.completed", { question_id: questionId, run_id: run.id, answers }),
      event(4, "tool.started", {
        tool_call_id: "ask-1",
        name: "ask_user_question",
        args: {},
        meta: { resumed: true },
      }),
      event(5, "tool.completed", {
        tool_call_id: "ask-1",
        name: "ask_user_question",
        result: { answers },
        meta: { answered: true },
      }),
    ];
    const completed: Run = {
      ...run,
      status: "succeeded",
      seq: 5,
      finished_at: "2026-11-12T00:01:00Z",
    };
    expect(question(events, completed)).toMatchObject({ status: "answered", answers });
    expect(toolParts(events, completed)).toHaveLength(1);
    expect(toolParts(events, completed)[0]!.artifact).toMatchObject({
      meta: { effect: "user_input", resumed: true, answered: true },
    });
    expect(assistant(mergeEvents(events, events), completed)).toEqual(
      assistant([...events].reverse(), completed),
    );
    expect(assistant(events, { ...run, status: "running" }).status).toEqual({ type: "running" });
  });

  it.each(["succeeded", "failed", "cancelled", "interrupted", "cancelling"] as const)(
    "%s 后使旧提问失效且不产生代答",
    (status) => {
      const state = question(required, { ...run, status });
      expect(state.status).toBe("inactive");
      expect(state.answers).toBeUndefined();
    },
  );

  it("后续运行存在时，历史上仍标记等待中的提问失效", () => {
    const next: Run = { ...run, id: "next-run", status: "running" };
    expect(question(required, next, [run, next]).status).toBe("inactive");
  });

  it("取消事件与工具完成事件保留同一取消回执", () => {
    const events = [
      ...required,
      event(3, "question.cancelled", { question_id: questionId, run_id: run.id }),
      event(4, "tool.completed", {
        tool_call_id: "ask-1",
        name: "ask_user_question",
        result: { cancelled: true },
      }),
    ];
    expect(question(events, { ...run, status: "running" })).toMatchObject({ status: "cancelled" });
    expect(question(events, { ...run, status: "cancelled" })).toMatchObject({
      status: "cancelled",
    });
  });

  it("回答后的运行取消保留已答内容，服务端过期事件呈现失效", () => {
    const answers = { format: "文档" };
    const events = [
      ...required,
      event(3, "question.completed", { question_id: questionId, answers }),
      event(4, "question.cancelled", { question_id: questionId, reason: "cancelled" }),
    ];
    expect(question(events, { ...run, status: "cancelled" })).toMatchObject({
      status: "cancelled",
      answers,
    });
    const expired = [
      ...required,
      event(3, "question.cancelled", { question_id: questionId, reason: "expired" }),
    ];
    expect(question(expired, { ...run, status: "failed" })).toMatchObject({ status: "inactive" });
    const failedTool = [
      ...required,
      event(3, "tool.failed", { tool_call_id: "ask-1", name: "ask_user_question" }),
    ];
    expect(question(failedTool, { ...run, status: "running" })).toMatchObject({
      status: "inactive",
    });
  });

  it("只读提问回执展示历史回答且没有可提交控件", () => {
    const html = renderToStaticMarkup(
      createElement(ElicitationForm, {
        state: "accepted",
        fields: questions.map((item) => ({
          name: item.id,
          label: item.header,
          description: item.question,
          value: "文档",
          options: item.options,
          customSelected: false,
        })),
      }),
    );
    expect(html).toContain("已回答");
    expect(html).toContain("查看已提交的回答");
    expect(html).not.toContain('role="radio"');
    expect(html).not.toContain("提交回答");
    expect(html).not.toContain("<input");
  });

  it("等待时呈现有说明的单选项、自定义入口和禁用的空提交", () => {
    const html = renderToStaticMarkup(
      createElement(QuestionFlow, {
        steps: questions.map((item) => ({
          ...item,
          options: item.options.map((option, index) => ({ ...option, id: `option-${index}` })),
        })),
        onComplete: () => {},
        onCancel: () => {},
        onStop: () => {},
      }),
    );
    expect(html).toContain("适合详细阅读");
    expect(html).toContain("自定义回答");
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="停止生成"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?提交回答<\/button>/);
  });
});

it("任务清单保留完整结构化结果、原始状态和 tool metadata", () => {
  const todos = Array.from({ length: 30 }, (_, index) => ({
    content: `任务 ${index} ${"内容".repeat(100)}`,
    status: index === 0 ? "in_progress" : "pending",
  }));
  const events = [
    event(1, "tool.started", {
      tool_call_id: "todo-1",
      name: "write_todos",
      args: { todos },
      meta: { effect: "state_update" },
    }),
    event(2, "tool.completed", {
      tool_call_id: "todo-1",
      name: "write_todos",
      result: { todos },
      summary: "{truncated",
      meta: { version: 1 },
    }),
  ];
  const part = toolParts(events, { ...run, status: "succeeded" })[0]!;
  expect(part.result).toEqual({ todos });
  expect(part.artifact).toMatchObject({ meta: { effect: "state_update", version: 1 } });
});

describe("网页预览仅接收本次工具结果", () => {
  const source = {
    source_type: "url" as const,
    citation_id: "WEB:0123456789abcdef01234567",
    url: "https://docs.example.com/guide",
    title: "使用说明",
  };
  const preview = {
    url: source.url,
    title: "使用说明",
    content: "工具已返回的摘要",
    truncated: false,
    kind: "snippet" as const,
  };

  it("校验 URL 与同事件 sources 对应，丢弃额外字段并约束长度", () => {
    expect(
      webPreviews(
        [
          { ...preview, extra: "ignored" },
          { ...preview, url: "https://other.example.com" },
          { ...preview, kind: "html" },
          { ...preview, content: 10 },
          { ...preview, truncated: "false" },
          null,
        ],
        [source],
      ),
    ).toEqual([preview]);
    expect(
      webPreviews(
        [{ ...preview, url: "javascript:alert(1)" }],
        [{ ...source, url: "javascript:alert(1)" }],
      ),
    ).toEqual([]);
    expect(webPreviews([preview], [])).toEqual([]);
    const bounded = webPreviews([{ ...preview, content: "字".repeat(20001) }], [source])[0]!;
    expect(bounded.content).toHaveLength(20000);
    expect(bounded.truncated).toBe(true);
  });

  it.each(["web_search", "web_fetch"])("成功 %s 保留 webPreviews 和已有 metadata", (name) => {
    const events = [
      event(1, "tool.started", { tool_call_id: "web-1", name, args: {}, meta: { origin: "web" } }),
      event(2, "tool.completed", {
        tool_call_id: "web-1",
        name,
        sources: [source],
        web_previews: [preview],
      }),
    ];
    const part = toolParts(events)[0]!;
    expect(part.artifact).toMatchObject({ webPreviews: [preview], meta: { origin: "web" } });
  });

  it.each(["tool.started", "tool.failed", "tool.cancelled"] as const)(
    "%s 不接受网页预览",
    (kind) => {
      const part = toolParts([
        event(1, kind, {
          tool_call_id: "web-1",
          name: "web_fetch",
          args: {},
          sources: [source],
          web_previews: [preview],
        }),
      ])[0]!;
      expect(part.artifact).not.toHaveProperty("webPreviews");
    },
  );

  it("其他工具不接受预览，不从上次工具调用的 sources 借用 URL", () => {
    for (const name of ["calculator", "web_fetch"]) {
      const events = [
        event(1, "tool.started", { tool_call_id: "web-1", name, args: {}, sources: [source] }),
        event(2, "tool.completed", { tool_call_id: "web-1", name, web_previews: [preview] }),
      ];
      expect(toolParts(events)[0]!.artifact).not.toHaveProperty("webPreviews");
    }
  });
});
