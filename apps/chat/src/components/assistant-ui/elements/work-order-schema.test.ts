import { describe, expect, it } from "vitest";
import { hasWorkOrderCardComponent, parseWorkOrderCardResult } from "./work-order-schema";

describe("work_order_card renderer contract", () => {
  it("accepts the fixed MES payload and component binding", () => {
    const result = parseWorkOrderCardResult(
      JSON.stringify({
        work_order_id: "WO-20261106-001",
        status: "生产中",
        quantity: 500,
        completed: 320,
        progress_percent: 64,
      }),
    );
    expect(result?.progress_percent).toBe(64);
    expect(
      hasWorkOrderCardComponent({
        uiComponents: [{ id: "eap:work-order-card", version: 2 }],
      }),
    ).toBe(true);
  });

  it("returns null for errors, missing required fields, or unsafe progress", () => {
    expect(parseWorkOrderCardResult('{"error":"work_order_not_found"}')).toBeNull();
    expect(parseWorkOrderCardResult('{"work_order_id":"WO-1"}')).toBeNull();
    expect(
      parseWorkOrderCardResult('{"work_order_id":"WO-1","status":"生产中","progress_percent":101}'),
    ).toBeNull();
    expect(hasWorkOrderCardComponent({ uiComponents: [{ id: "eap:work-order-card" }] })).toBe(
      false,
    );
  });
});
