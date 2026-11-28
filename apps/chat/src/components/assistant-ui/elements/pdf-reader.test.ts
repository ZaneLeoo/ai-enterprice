import { describe, expect, it } from "vitest";
import {
  normalizeHighlightBoxesForPage,
  pagePointsUnionRect,
  type PdfHighlightBox,
} from "./pdf-reader";

describe("pdf-reader highlight geometry helpers", () => {
  it("按页过滤并裁剪高亮框，剔除反向与零面积框", () => {
    const boxes: PdfHighlightBox[] = [
      { page: 1, x0: 0.1, y0: 0.2, x1: 0.8, y1: 0.4 },
      { page: 2, x0: -0.2, y0: 0.1, x1: 1.3, y1: 0.9 },
      { page: 2, x0: 0.5, y0: 0.2, x1: 0.5, y1: 0.6 }, // zero width
      { page: 2, x0: 0.6, y0: 0.5, x1: 0.3, y1: 0.8 }, // inverted x
      { page: 2, x0: 0.1, y0: 0.7, x1: 0.4, y1: 0.3 }, // inverted y
      { page: 2, x0: 1.1, y0: 0.2, x1: 1.5, y1: 0.6 }, // zero width after clamping to 1
    ];

    expect(normalizeHighlightBoxesForPage(undefined, 1)).toEqual([]);
    expect(normalizeHighlightBoxesForPage(boxes, 0)).toEqual([]);
    expect(normalizeHighlightBoxesForPage(boxes, 1)).toEqual([
      { page: 1, x0: 0.1, y0: 0.2, x1: 0.8, y1: 0.4 },
    ]);
    expect(normalizeHighlightBoxesForPage(boxes, 2)).toEqual([
      { page: 2, x0: 0, y0: 0.1, x1: 1, y1: 0.9 },
    ]);
  });

  it("计算单框与多框在页面坐标点下的并集，并保留最小 8pt 保护", () => {
    expect(pagePointsUnionRect([], 600, 800)).toBeNull();
    expect(
      pagePointsUnionRect([{ page: 1, x0: 0.1, y0: 0.2, x1: 0.5, y1: 0.6 }], 0, 800),
    ).toBeNull();
    expect(
      pagePointsUnionRect([{ page: 1, x0: 0.1, y0: 0.2, x1: 0.5, y1: 0.6 }], 600, -1),
    ).toBeNull();
    expect(
      pagePointsUnionRect([{ page: 1, x0: 0.5, y0: 0.2, x1: 0.5, y1: 0.6 }], 600, 800),
    ).toBeNull();

    const single = pagePointsUnionRect(
      [{ page: 1, x0: 0.1, y0: 0.25, x1: 0.6, y1: 0.5 }],
      600,
      800,
    );
    expect(single).toEqual({ x: 60, y: 200, width: 300, height: 200 });

    const multi = pagePointsUnionRect(
      [
        { page: 1, x0: 0.2, y0: 0.1, x1: 0.4, y1: 0.2 },
        { page: 1, x0: 0.1, y0: 0.3, x1: 0.7, y1: 0.5 },
      ],
      500,
      1000,
    );
    expect(multi).toEqual({ x: 50, y: 100, width: 300, height: 400 });

    const tiny = pagePointsUnionRect(
      [{ page: 1, x0: 0.5, y0: 0.5, x1: 0.502, y1: 0.503 }],
      1000,
      1000,
    );
    expect(tiny).toEqual({ x: 500, y: 500, width: 8, height: 8 });
  });
});
