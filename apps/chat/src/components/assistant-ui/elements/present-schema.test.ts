import { describe, expect, it } from "vitest";
import {
  GENERATIVE_UI_COMPONENT_ID,
  hasGenerativeUIComponent,
  isRenderablePresentToolCall,
  parsePresentResult,
} from "./present-schema";

describe("present Generative UI renderer contract", () => {
  it("accepts v1/v2/v3/v4 component bindings and validated read-only Chart/Card trees", () => {
    for (const version of [1, 2, 3, 4]) {
      expect(
        hasGenerativeUIComponent({
          uiComponents: [{ id: GENERATIVE_UI_COMPONENT_ID, version }],
        }),
      ).toBe(true);
    }

    const payload = {
      ui_component: GENERATIVE_UI_COMPONENT_ID,
      node: {
        _type: "Card",
        title: "模拟产量趋势（示例数据）",
        children: [
          {
            _type: "Chart",
            variant: "line",
            showAxis: true,
            showLegend: true,
            series: [
              {
                label: "模拟产量",
                color: "emphasis",
                data: [
                  { label: "周一", value: 120 },
                  { label: "周二", value: 180 },
                ],
              },
            ],
          },
          {
            _type: "Markdown",
            value: "**说明**：本图仅展示示例趋势。",
          },
        ],
      },
    };
    const parsed = parsePresentResult(payload);
    expect(parsed?.node._type).toBe("Card");
    expect(
      isRenderablePresentToolCall({
        type: "tool-call",
        toolName: "present",
        status: { type: "complete" },
        isError: false,
        artifact: { uiComponents: [{ id: GENERATIVE_UI_COMPONENT_ID, version: 3 }] },
        result: payload,
      }),
    ).toBe(true);
  });

  it("accepts valid pie chart nodes and rejects negative or zero-sum pie data", () => {
    const validPie = parsePresentResult({
      ui_component: GENERATIVE_UI_COMPONENT_ID,
      node: {
        _type: "Card",
        title: "采购品类占比",
        children: [
          {
            _type: "Chart",
            variant: "pie",
            showLegend: true,
            data: [
              { label: "原材料", value: 65 },
              { label: "辅料", value: 35 },
            ],
          },
        ],
      },
    });
    expect(validPie?.node._type).toBe("Card");
    expect(
      parsePresentResult({
        ui_component: GENERATIVE_UI_COMPONENT_ID,
        node: {
          _type: "Chart",
          variant: "pie",
          data: [{ label: "异常", value: -10 }],
        },
      }),
    ).toBeNull();
    expect(
      parsePresentResult({
        ui_component: GENERATIVE_UI_COMPONENT_ID,
        node: {
          _type: "Chart",
          variant: "pie",
          data: [{ label: "零", value: 0 }],
        },
      }),
    ).toBeNull();
  });

  it("rejects unsupported versions, string summaries, executable/unknown nodes, and markdown images", () => {
    expect(
      hasGenerativeUIComponent({
        uiComponents: [{ id: GENERATIVE_UI_COMPONENT_ID, version: 5 }],
      }),
    ).toBe(false);
    expect(
      hasGenerativeUIComponent({
        uiComponents: [{ id: GENERATIVE_UI_COMPONENT_ID, version: 0 }],
      }),
    ).toBe(false);

    expect(parsePresentResult('{"ui_component":"assistant-ui:generative-ui"}')).toBeNull();
    expect(
      parsePresentResult({
        ui_component: GENERATIVE_UI_COMPONENT_ID,
        error: "invalid_ui_node",
      }),
    ).toBeNull();
    expect(
      parsePresentResult({
        ui_component: GENERATIVE_UI_COMPONENT_ID,
        node: { _type: "Button", label: "Click" },
      }),
    ).toBeNull();
    expect(
      parsePresentResult({
        ui_component: GENERATIVE_UI_COMPONENT_ID,
        node: { _type: "Markdown", value: "![ leak ](https://evil.example/a.png)" },
      }),
    ).toBeNull();
    expect(
      parsePresentResult({
        ui_component: GENERATIVE_UI_COMPONENT_ID,
        node: { _type: "Text", value: "ok", _action: { type: "submit" } },
      }),
    ).toBeNull();
  });
});
