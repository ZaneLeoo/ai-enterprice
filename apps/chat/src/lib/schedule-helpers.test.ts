import { describe, expect, it } from "vitest";
import {
  buildMonthGrid,
  formatDateZh,
  formatRunHistoryTime,
  formatScheduleRule,
  getDefaultExpiresOn,
  getDefaultRunTime,
} from "./schedule-helpers";

describe("schedule-helpers", () => {
  it("rounds default run time up to the next 5-minute slot with hour and day rollover", () => {
    expect(getDefaultRunTime(new Date(2026, 10, 23, 9, 0, 12))).toEqual({
      runTime: "09:05",
      dateIso: "2026-11-23",
    });
    expect(getDefaultRunTime(new Date(2026, 10, 23, 9, 1, 0))).toEqual({
      runTime: "09:05",
      dateIso: "2026-11-23",
    });
    expect(getDefaultRunTime(new Date(2026, 10, 23, 9, 57, 45))).toEqual({
      runTime: "10:00",
      dateIso: "2026-11-23",
    });
    expect(getDefaultRunTime(new Date(2026, 10, 23, 23, 58, 30))).toEqual({
      runTime: "00:00",
      dateIso: "2026-11-24",
    });
  });

  it("computes frequency-aware default expiration dates with month-end clamping", () => {
    expect(getDefaultExpiresOn("once", "2026-01-31")).toBeNull();
    expect(getDefaultExpiresOn("daily", "2026-01-31")).toBe("2026-02-07");
    expect(getDefaultExpiresOn("weekdays", "2026-01-31")).toBe("2026-02-14");
    expect(getDefaultExpiresOn("weekly", "2026-01-31")).toBe("2026-02-28");
    expect(getDefaultExpiresOn("weekly", "2024-01-31")).toBe("2024-02-29");
    expect(getDefaultExpiresOn("monthly", "2026-01-31")).toBe("2026-04-30");
  });

  it("formats schedule rules for all 5 frequencies", () => {
    expect(
      formatScheduleRule({
        frequency: "daily",
        run_time: "09:00",
        day_of_week: null,
        day_of_month: null,
        once_date: null,
      }),
    ).toBe("每天的 09:00 重复");
    expect(
      formatScheduleRule({
        frequency: "weekdays",
        run_time: "08:30",
        day_of_week: null,
        day_of_month: null,
        once_date: null,
      }),
    ).toBe("工作日的 08:30 重复");
    expect(
      formatScheduleRule({
        frequency: "weekly",
        run_time: "18:00",
        day_of_week: 5,
        day_of_month: null,
        once_date: null,
      }),
    ).toBe("每周五的 18:00 重复");
    expect(
      formatScheduleRule({
        frequency: "monthly",
        run_time: "10:15",
        day_of_week: null,
        day_of_month: 28,
        once_date: null,
      }),
    ).toBe("每月 28日的 10:15 重复");
    expect(
      formatScheduleRule({
        frequency: "once",
        run_time: "14:20",
        day_of_week: null,
        day_of_month: null,
        once_date: "2026-12-01",
      }),
    ).toBe("2026年12月1日 14:20");
  });

  it("formats run history timestamps as YYYY/MM/DD HH:MM and handles invalid values", () => {
    const sample = new Date(2026, 10, 23, 9, 5, 0).toISOString();
    expect(formatRunHistoryTime(sample)).toBe("2026/11/23 09:05");
    expect(formatRunHistoryTime("")).toBe("");
    expect(formatRunHistoryTime(null)).toBe("");
    expect(formatRunHistoryTime(undefined)).toBe("");
    expect(formatRunHistoryTime("not-a-date")).toBe("");
  });

  it("formats ISO dates into Chinese labels and handles empty values", () => {
    expect(formatDateZh("2026-11-23")).toBe("2026年11月23日");
    expect(formatDateZh("2026-01-05")).toBe("2026年1月5日");
    expect(formatDateZh("")).toBe("");
    expect(formatDateZh(null)).toBe("");
    expect(formatDateZh(undefined)).toBe("");
    expect(formatDateZh("invalid")).toBe("invalid");
  });

  it("builds a 42-cell Sunday-first calendar grid", () => {
    // 2026-11-01 is a Sunday (monthIndex = 10)
    const nov2026 = buildMonthGrid(2026, 10);
    expect(nov2026).toHaveLength(42);
    expect(nov2026[0]).toEqual({ iso: "2026-11-01", day: 1, inCurrentMonth: true });
    expect(nov2026[29]).toEqual({ iso: "2026-11-30", day: 30, inCurrentMonth: true });
    expect(nov2026[30]).toEqual({ iso: "2026-12-01", day: 1, inCurrentMonth: false });

    // 2026-12-01 is a Tuesday (day 2), so Sunday-first grid starts at 2026-11-29
    const dec2026 = buildMonthGrid(2026, 11);
    expect(dec2026).toHaveLength(42);
    const firstDate = new Date(2026, 10, 29);
    expect(firstDate.getDay()).toBe(0);
    expect(dec2026[0]).toEqual({ iso: "2026-11-29", day: 29, inCurrentMonth: false });
    expect(dec2026[2]).toEqual({ iso: "2026-12-01", day: 1, inCurrentMonth: true });
    expect(dec2026.filter((c) => c.inCurrentMonth)).toHaveLength(31);
  });
});
