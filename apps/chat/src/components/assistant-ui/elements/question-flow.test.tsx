import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TooltipProvider } from "../../ui/tooltip";
import { QuestionFlow } from "./question-flow";

const steps = [
  {
    id: "format",
    header: "报告格式",
    question: "需要哪种报告格式？",
    options: [
      { id: "option-0", label: "文档", description: "适合详细阅读" },
      { id: "option-1", label: "演示文稿", description: "适合会议展示" },
    ],
  },
];

it("渲染紧凑的底部提问卡片、主题标签与隐藏序号的选项", () => {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <QuestionFlow steps={steps} onComplete={() => {}} onCancel={() => {}} onStop={() => {}} />
    </TooltipProvider>,
  );
  expect(html).toContain('data-slot="question-flow"');
  expect(html).toContain("报告格式");
  expect(html).toContain("需要哪种报告格式？");
  expect(html).toContain("问题 1 / 1");
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain("文档");
  expect(html).toContain("适合详细阅读");
  expect(html).toContain("自定义回答");
  expect(html).toContain("取消提问");
  expect(html).toContain("提交回答");
});
