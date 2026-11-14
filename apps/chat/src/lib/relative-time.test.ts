import { describe, expect, it } from "vitest";
import { formatSessionTime } from "./relative-time";

const at = (iso: string) => new Date(iso);

describe("formatSessionTime", () => {
  const now = at("2026-11-14T15:30:00");

  it("uses the clock time for today", () => {
    expect(formatSessionTime(at("2026-11-14T09:05:00"), now)).toBe("09:05");
    expect(formatSessionTime(at("2026-11-14T14:23:00"), now)).toBe("14:23");
  });

  it("labels yesterday by name", () => {
    expect(formatSessionTime(at("2026-11-13T23:59:00"), now)).toBe("昨天");
    expect(formatSessionTime(at("2026-11-13T00:01:00"), now)).toBe("昨天");
  });

  it("counts whole days within the week", () => {
    expect(formatSessionTime(at("2026-11-12T10:00:00"), now)).toBe("2 天前");
    expect(formatSessionTime(at("2026-11-08T10:00:00"), now)).toBe("6 天前");
  });

  it("falls back to the calendar date beyond a week", () => {
    expect(formatSessionTime(at("2026-11-07T10:00:00"), now)).toBe("11 月 7 日");
    expect(formatSessionTime(at("2026-01-05T10:00:00"), now)).toBe("1 月 5 日");
  });

  it("includes the year for earlier years", () => {
    expect(formatSessionTime(at("2025-12-31T10:00:00"), now)).toBe("2025/12/31");
  });

  it("treats future timestamps as today", () => {
    expect(formatSessionTime(at("2026-11-15T08:07:00"), now)).toBe("08:07");
  });
});
