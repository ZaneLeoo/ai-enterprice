import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { isRenderableSandboxToolCall, sandboxExecutionFromPart } from "./sandbox-tool.aui";
import type { SandboxExecutionReceipt } from "../../../api";

const sampleReceipt: SandboxExecutionReceipt = {
  title: "部门费用对比",
  ok: true,
  exit_code: 0,
  stdout: "研发: 120, 销售: 95",
  stderr: "",
  stdout_truncated: false,
  stderr_truncated: false,
  timed_out: false,
  duration_ms: 380,
  files: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      filename: "dept_cost.png",
      extension: "png",
      mime_type: "image/png",
      bytes: 24576,
      kind: "image",
      download_url: "/api/v1/sandbox/files/11111111-1111-4111-8111-111111111111/download",
      content_url: "/api/v1/sandbox/files/11111111-1111-4111-8111-111111111111/content",
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      filename: "cleaned_summary.csv",
      extension: "csv",
      mime_type: "text/csv",
      bytes: 1024,
      kind: "data",
      download_url: "/api/v1/sandbox/files/22222222-2222-4222-8222-222222222222/download",
      content_url: "/api/v1/sandbox/files/22222222-2222-4222-8222-222222222222/content",
    },
  ],
};

it("仅当 run_python 产出文件或图表时在消息正文展示独立卡片", () => {
  expect(
    isRenderableSandboxToolCall({
      type: "tool-call",
      toolName: "run_python",
      artifact: { sandboxExecution: sampleReceipt },
    }),
  ).toBe(true);

  expect(
    isRenderableSandboxToolCall({
      type: "tool-call",
      toolName: "run_python",
      artifact: { sandboxExecution: { ...sampleReceipt, files: [] } },
    }),
  ).toBe(false);

  expect(
    isRenderableSandboxToolCall({
      type: "tool-call",
      toolName: "run_python",
      isError: true,
      artifact: { sandboxExecution: sampleReceipt },
    }),
  ).toBe(false);
});

it("可以从 tool-call 的 artifact 或 result 中提取沙箱执行回执", () => {
  expect(
    sandboxExecutionFromPart({
      type: "tool-call",
      toolName: "run_python",
      result: JSON.stringify(sampleReceipt),
    })?.files,
  ).toHaveLength(2);

  expect(
    sandboxExecutionFromPart({
      type: "tool-call",
      toolName: "calculator",
      result: '{"result":"2"}',
    }),
  ).toBeNull();
  expect(renderToStaticMarkup(<div data-slot="sandbox-check">ok</div>)).toContain("ok");
});
