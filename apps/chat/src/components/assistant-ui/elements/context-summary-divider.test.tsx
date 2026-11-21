import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { ContextSummary } from "../../../api";
import { ContextSummaryDivider } from "./context-summary-divider";

const sampleSummary: ContextSummary = {
  summary: "**已确认的关键事实与数据**\n- 项目代号：星海-778\n- 预算：385万",
  summarized_until_run_id: "run-02",
  summarized_turns: 4,
  source_chars: 18420,
  model_name: "deepseek-chat",
  updated_at: "2026-11-21T09:30:00Z",
};

it("默认折叠展示压缩轮次与查看摘要提示", () => {
  const html = renderToStaticMarkup(<ContextSummaryDivider summary={sampleSummary} />);
  expect(html).toContain("已压缩上方 4 轮对话上下文");
  expect(html).toContain("查看摘要");
  expect(html).toContain('data-slot="eap_context-summary-divider"');
});

it("展开后渲染结构化摘要内容、元信息与原始记录保留说明", () => {
  const html = renderToStaticMarkup(<ContextSummaryDivider summary={sampleSummary} defaultOpen />);
  expect(html).toContain("收起摘要");
  expect(html).toContain("早期对话压缩摘要");
  expect(html).toContain("覆盖前 4 轮");
  expect(html).toContain("原始约 1.8 万字");
  expect(html).toContain("模型 deepseek-chat");
  expect(html).toContain("星海-778");
  expect(html).toContain("385万");
  expect(html).toContain("原始对话记录均完整保留");
});
