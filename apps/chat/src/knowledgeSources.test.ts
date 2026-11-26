import { parseRunEvent } from "@eap/contracts";
import { expect, it } from "vitest";
import { toThreadMessages } from "./transcript";
import {
  isPdfKnowledgeSource,
  knowledgeAssetPath,
  knowledgeOriginalPath,
  knowledgeSourceOrdinal,
  knowledgeSourcePath,
  knowledgeSources,
} from "./knowledgeSources";
import type { Run, RunEvent } from "./api";

const source = {
  citation_id: "KB:doc:v1:c0",
  url: "/api/v1/knowledge-bases/kb/sources/job/0",
  document_title: "电脑维修手册",
  document_version: 1,
};

it("图片预览仅接收本地知识库资产，拒绝外部地址与额外参数", () => {
  const path = "/api/v1/knowledge-bases/kb/documents/doc/versions/2/assets/image-18";
  expect(knowledgeAssetPath(path)).toBe(path);
  expect(knowledgeAssetPath(`https://chat.test${path}`, "https://chat.test")).toBe(path);
  for (const href of [
    `https://other.test${path}`,
    `//other.test${path}`,
    `https://chat.test.other.test${path}`,
    `${path}?target=external`,
    `${path}#fragment`,
    path.replace("/2/", "/0/"),
    path.replace("image-18", "../image-18"),
    path.replace("image-18", "%2e%2e/image-18"),
    "/api/v1/admin/users",
    "javascript:alert(1)",
  ])
    expect(knowledgeAssetPath(href, "https://chat.test")).toBeUndefined();
});

it("只为本地知识引用提供详情入口，保留普通链接", () => {
  expect(knowledgeSourcePath(source.url)).toBe(source.url);
  expect(knowledgeSourceOrdinal(source.url)).toBe(0);
  expect(knowledgeSourceOrdinal("/api/v1/knowledge-bases/kb/sources/job/12")).toBe(12);
  expect(knowledgeSourcePath(`https://chat.test${source.url}`, "https://chat.test")).toBe(
    source.url,
  );
  for (const href of [
    "javascript:alert(1)",
    `https://other.test${source.url}`,
    `//other.test${source.url}`,
    `${source.url}?target=external`,
    "/api/v1/admin/users",
    "/api/v1/knowledge-bases/kb/documents/doc",
    "/api/v1/knowledge-bases/kb/sources/../0",
    "/api/v1/knowledge-bases/kb/sources/%2e%2e/0",
  ])
    expect(knowledgeSourcePath(href, "https://chat.test")).toBeUndefined();
  expect(
    knowledgeSources([source, source, { ...source, url: "https://other.test" }, null]),
  ).toEqual([source]);
});

it("仅允许本地原文件地址用于引用 PDF 预览，并正确识别 PDF 来源", () => {
  const original = "/api/v1/knowledge-bases/kb/documents/doc/versions/2/original";
  expect(knowledgeOriginalPath(original)).toBe(original);
  expect(knowledgeOriginalPath(`https://chat.test${original}`, "https://chat.test")).toBe(original);
  for (const href of [
    `https://other.test${original}`,
    `//other.test${original}`,
    `${original}?download=1`,
    `${original}#page=3`,
    original.replace("/2/", "/0/"),
    original.replace("doc", "../doc"),
    "/api/v1/admin/users",
    "javascript:alert(1)",
  ]) {
    expect(knowledgeOriginalPath(href, "https://chat.test")).toBeUndefined();
  }
  expect(isPdfKnowledgeSource({ original_url: original, original_filename: "维修手册.PDF" })).toBe(
    true,
  );
  expect(isPdfKnowledgeSource({ original_url: original, original_filename: "规范.docx" })).toBe(
    false,
  );
  expect(isPdfKnowledgeSource({ original_url: null, original_filename: "维修手册.pdf" })).toBe(
    false,
  );
});

it("知识来源映射为官方 source part，重复检索去重且正文保持增量", () => {
  const run: Run = {
    id: "run",
    session_id: "session",
    input: "电脑开不了机",
    output: "",
    status: "running",
    error_code: null,
    seq: 4,
    created_at: "2026-11-11T00:00:00Z",
    finished_at: null,
  };
  const event = (seq: number, kind: RunEvent["kind"], data: Record<string, unknown>): RunEvent =>
    parseRunEvent(
      JSON.stringify({
        seq,
        kind,
        data,
        run_id: run.id,
        created_at: run.created_at,
      }),
    );
  const events = [
    event(1, "message.segment.completed", {
      part_id: "model:process",
      text: "核对故障现象",
      purpose: "commentary",
      source: "reasoning_summary",
    }),
    event(2, "tool.completed", {
      name: "knowledge_search",
      tool_call_id: "call1",
      sources: [source],
    }),
    event(3, "tool.completed", {
      name: "knowledge_search",
      tool_call_id: "call2",
      sources: [source],
    }),
    event(4, "message.delta", { part_id: "model", text: "先检查电源" }),
  ];
  const messages = toThreadMessages([], [run], run, events);
  const message = messages.find((item) => item.role === "assistant")!;
  expect(message.status?.type).toBe("running");
  expect(message.content).toContainEqual({ type: "text", id: "model", text: "先检查电源" });
  expect(message.content).toContainEqual({
    type: "text",
    id: "model:process",
    text: "核对故障现象",
  });
  expect(
    (message.content as readonly { type: string }[]).filter((part) => part.type === "source"),
  ).toEqual([
    {
      type: "source",
      sourceType: "url",
      id: source.url,
      url: source.url,
      title: "电脑维修手册 · v1",
    },
  ]);
});
