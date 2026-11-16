import { parseRunEvent } from "@eap/contracts";
import { expect, it } from "vitest";
import type { Run, RunEvent } from "./api";
import { webSourceFromPart, webSourcePart, webSources, webUrl } from "./webSources";
import { mergeEvents, toThreadMessages } from "./transcript";

const source = {
  source_type: "url" as const,
  citation_id: "WEB:0123456789abcdef01234567",
  url: "https://docs.example.com/start",
  title: "产品文档",
  site_name: "文档站",
  site_icon: "https://docs.example.com/icon.png",
  published_at: "2026-11-11",
};

it("网页来源与知识来源分别校验，去重并丢弃非展示字段", () => {
  expect(
    webSources([source, { ...source, content: "不进入界面", secret: "不复制" }, null]),
  ).toEqual([source]);
  expect(webSources([{ ...source, site_icon: "data:image/svg+xml,evil" }])[0]).not.toHaveProperty(
    "site_icon",
  );
  expect(
    webSources([
      { ...source, source_type: "document" },
      { ...source, citation_id: "KB:doc" },
      { ...source, title: " " },
      { url: "/api/v1/admin/users" },
    ]),
  ).toEqual([]);
  const part = webSourcePart(source);
  expect(webSourceFromPart(part)).toEqual(source);
  expect(
    webSourceFromPart({ ...part, sourceType: "url", url: "https://other.example.com" }),
  ).toBeUndefined();
});

it.each([
  "javascript:alert(1)",
  "data:text/html,evil",
  "file:///C:/test",
  "//evil.example.com",
  "/api/v1/admin/users",
  "https://user:secret@example.com",
  "https://example.com/\\evil",
  "https://example.com/\u0000evil",
  "https://example.com/\nevil",
  "https://example.com/ evil",
])("拒绝网页或图标中的不安全 URL：%s", (url) => {
  expect(webUrl(url)).toBeUndefined();
  expect(webSources([{ ...source, url }])).toEqual([]);
});

it("实时与历史回放一致，网页引用独立于截断摘要且搜索/读取去重保留图标", () => {
  const run: Run = {
    id: "run",
    session_id: "session",
    input: "查文档",
    output: "",
    status: "running",
    error_code: null,
    seq: 5,
    created_at: "2026-11-11T00:00:00Z",
    finished_at: null,
  };
  const event = (seq: number, kind: RunEvent["kind"], data: Record<string, unknown>): RunEvent =>
    parseRunEvent(
      JSON.stringify({
        run_id: run.id,
        seq,
        kind,
        data,
        created_at: run.created_at,
      }),
    );
  const events = [
    event(1, "tool.started", {
      tool_call_id: "search",
      name: "web_search",
      display_name: "联网查找",
      args: { query: "产品文档" },
    }),
    event(2, "tool.completed", {
      tool_call_id: "search",
      name: "web_search",
      duration_ms: 250,
      summary: '{"results":[truncated',
      sources: [source, source],
    }),
    event(3, "tool.completed", {
      tool_call_id: "fetch",
      name: "web_fetch",
      sources: [
        { source_type: "url", citation_id: source.citation_id, url: source.url, title: "文档正文" },
      ],
    }),
    event(4, "tool.completed", {
      tool_call_id: "kb",
      name: "knowledge_search",
      sources: [
        {
          citation_id: "KB:doc",
          document_title: "内部文档",
          url: "/api/v1/knowledge-bases/kb/sources/job/0",
        },
      ],
    }),
    event(5, "message.delta", { part_id: "model", text: "正文即时显示" }),
  ];
  const live = toThreadMessages([], [run], run, events);
  const replay = toThreadMessages([], [run], run, mergeEvents(events, events));
  expect(replay).toEqual(live);
  const content = live.find((message) => message.role === "assistant")!.content;
  expect(content).toContainEqual({ type: "text", id: "model", text: "正文即时显示" });
  expect(content).toContainEqual(webSourcePart({ ...source, title: "文档正文" }));
  expect(
    (content as readonly { type: string }[]).filter((part) => part.type === "source"),
  ).toHaveLength(2);
  expect(content).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: "tool-call",
        toolCallId: "search",
        artifact: expect.objectContaining({ webSources: [source], durationMs: 250 }),
      }),
    ]),
  );
  for (const kind of ["tool.started", "tool.failed", "tool.cancelled"] as const) {
    const message = toThreadMessages([], [run], run, [
      event(1, kind, { tool_call_id: "bad", name: "web_search", args: {}, sources: [source] }),
    ]).find((item) => item.role === "assistant")!;
    expect(
      (message.content as readonly { type: string }[]).some((part) => part.type === "source"),
    ).toBe(false);
  }
});
