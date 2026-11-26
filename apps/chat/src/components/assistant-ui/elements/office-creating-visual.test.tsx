import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  OfficeCreatingVisual,
  OfficeDocumentBanner,
  computeOfficeProgress,
} from "./office-creating-visual";

it("按真实任务阶段与耗时单调推进进度百分比", () => {
  const q0 = computeOfficeProgress("queued", 0);
  const g5 = computeOfficeProgress("generating", 5_000);
  const g30 = computeOfficeProgress("generating", 30_000);
  const e10 = computeOfficeProgress("executing", 10_000);
  const v5 = computeOfficeProgress("validating", 5_000);
  const done = computeOfficeProgress("succeeded", 40_000);

  expect(q0).toBeGreaterThanOrEqual(8);
  expect(q0).toBeLessThan(g5);
  expect(g5).toBeLessThan(g30);
  expect(g30).toBeLessThan(e10);
  expect(e10).toBeLessThan(v5);
  expect(v5).toBeLessThan(100);
  expect(done).toBe(100);
});

it("为 Word / Excel / PowerPoint 渲染全宽窄条、唯一 pattern ID 且 GPU 流畅粒子流", () => {
  const html = renderToStaticMarkup(
    <div>
      <OfficeDocumentBanner format="docx" state="creating" progress={25} />
      <OfficeDocumentBanner format="xlsx" state="creating" progress={65} />
      <OfficeDocumentBanner format="pptx" state="completed" />
    </div>,
  );

  expect(html).toContain('aria-label="正在生成 Word 文档"');
  expect(html).toContain('aria-label="正在生成 Excel 表格"');
  expect(html).toContain('aria-label="PowerPoint 演示文稿已生成"');
  expect(html).toContain('data-progress="25"');
  expect(html).toContain('data-progress="65"');
  expect(html).toContain('data-progress="100"');
  expect(html).toContain("width:25%");
  expect(html).toContain("width:65%");
  expect(html).toContain("eap-office-particles-layer");
  expect(html).toContain(">W</text>");
  expect(html).toContain(">X</text>");
  expect(html).toContain(">P</text>");

  const patternIds = Array.from(html.matchAll(/<pattern id="([^"]+)"/g), (m) => m[1]);
  expect(patternIds).toHaveLength(3);
  expect(new Set(patternIds).size).toBe(3);
});

it("保留 OfficeCreatingVisual 兼容入口并透传进度", () => {
  const html = renderToStaticMarkup(<OfficeCreatingVisual format="xlsx" progress={52} />);
  expect(html).toContain('aria-label="正在生成 Excel 表格"');
  expect(html).toContain('data-progress="52"');
  expect(html).toContain("width:52%");
});
