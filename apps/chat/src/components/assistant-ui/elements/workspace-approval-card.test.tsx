import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DEFAULT_PERMISSION_MODE, PERMISSION_TIERS } from "../../../lib/desktop-bridge";
import { TooltipProvider } from "../../ui/tooltip";
import { WorkspaceApprovalCard } from "./workspace-approval-card";

it("默认权限档位为第二档写入确认（方案 A）", () => {
  expect(DEFAULT_PERMISSION_MODE).toBe("guarded");
  expect(PERMISSION_TIERS.map((tier) => tier.value)).toEqual(["ask", "guarded", "allow"]);
  expect(PERMISSION_TIERS[1]?.label).toBe("写入确认");
});

it("在底部交互卡片中渲染本地文件编辑审批与 Diff 预览", () => {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <WorkspaceApprovalCard
        request={{
          approvalId: "appr-1",
          sessionId: "sess-1",
          runId: "run-1",
          taskId: "task-1",
          operation: "edit",
          path: "docs/summary.md",
          exists: true,
          diff: "--- a/docs/summary.md\n+++ b/docs/summary.md\n@@ -1,2 +1,2 @@\n-旧结论\n+新结论",
          mode: "guarded",
        }}
        onRespond={() => {}}
        onStop={() => {}}
      />
    </TooltipProvider>,
  );
  expect(html).toContain('data-slot="workspace-approval-card"');
  expect(html).toContain("编辑文件");
  expect(html).toContain("docs/summary.md");
  expect(html).toContain('data-slot="workspace-diff"');
  expect(html).toContain("-旧结论");
  expect(html).toContain("+新结论");
  expect(html).toContain("允许本次");
  expect(html).toContain("拒绝");
});
