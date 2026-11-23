import type {
  ScheduleFrequency,
  ScheduledTask,
  ScheduledTaskRunStatus,
  ScheduledTaskStatus,
} from "@/api";

export const SCHEDULE_FREQUENCY_OPTIONS: readonly {
  value: ScheduleFrequency;
  label: string;
  hint?: string;
}[] = [
  { value: "daily", label: "每天" },
  { value: "weekdays", label: "工作日", hint: "周一至周五" },
  { value: "weekly", label: "每周" },
  { value: "monthly", label: "每月" },
  { value: "once", label: "不重复" },
];

export const WEEKDAY_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 1, label: "周一" },
  { value: 2, label: "周二" },
  { value: 3, label: "周三" },
  { value: 4, label: "周四" },
  { value: 5, label: "周五" },
  { value: 6, label: "周六" },
  { value: 7, label: "周日" },
];

export const DAY_OF_MONTH_OPTIONS: readonly { value: number; label: string }[] = Array.from(
  { length: 31 },
  (_, index) => ({
    value: index + 1,
    label: `${index + 1}日`,
  }),
);

export const HOUR_OPTIONS: readonly string[] = Array.from({ length: 24 }, (_, hour) =>
  String(hour).padStart(2, "0"),
);

export const MINUTE_OPTIONS: readonly string[] = Array.from({ length: 12 }, (_, step) =>
  String(step * 5).padStart(2, "0"),
);

export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function toIsoDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function parseIsoDate(iso: string): Date {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year || 2026, (month || 1) - 1, day || 1);
}

export function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  } catch {
    return "Asia/Shanghai";
  }
}

/** Round up to the next 5-minute slot, matching Kimi's default time picker behavior. */
export function getDefaultRunTime(now: Date = new Date()): { runTime: string; dateIso: string } {
  const next = new Date(now.getTime());
  next.setSeconds(0, 0);
  const remainder = next.getMinutes() % 5;
  const addMinutes = remainder === 0 ? 5 : 5 - remainder;
  next.setMinutes(next.getMinutes() + addMinutes);
  return {
    runTime: `${pad2(next.getHours())}:${pad2(next.getMinutes())}`,
    dateIso: toIsoDate(next),
  };
}

export function addDaysIso(baseIso: string, days: number): string {
  const dt = parseIsoDate(baseIso);
  dt.setDate(dt.getDate() + days);
  return toIsoDate(dt);
}

export function addMonthsIso(baseIso: string, months: number): string {
  const dt = parseIsoDate(baseIso);
  const origDay = dt.getDate();
  const targetMonthIndex = dt.getFullYear() * 12 + dt.getMonth() + months;
  const year = Math.floor(targetMonthIndex / 12);
  const month = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(year, month + 1, 0).getDate();
  return toIsoDate(new Date(year, month, Math.min(origDay, lastDay)));
}

/** Frequency-aware default expiration matching Kimi (+7d / +14d / +1m / +3m / none). */
export function getDefaultExpiresOn(
  frequency: ScheduleFrequency,
  baseIso: string = toIsoDate(new Date()),
): string | null {
  if (frequency === "once") return null;
  if (frequency === "daily") return addDaysIso(baseIso, 7);
  if (frequency === "weekdays") return addDaysIso(baseIso, 14);
  if (frequency === "weekly") return addMonthsIso(baseIso, 1);
  return addMonthsIso(baseIso, 3);
}

export function formatDateZh(isoDate: string | null | undefined): string {
  if (!isoDate) return "";
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return isoDate;
  return `${year}年${month}月${day}日`;
}

export function formatScheduleRule(
  task: Pick<
    ScheduledTask,
    "frequency" | "run_time" | "day_of_week" | "day_of_month" | "once_date"
  >,
): string {
  const time = task.run_time;
  if (task.frequency === "daily") return `每天的 ${time} 重复`;
  if (task.frequency === "weekdays") return `工作日的 ${time} 重复`;
  if (task.frequency === "weekly") {
    const label = WEEKDAY_OPTIONS.find((item) => item.value === task.day_of_week)?.label ?? "周一";
    return `每${label}的 ${time} 重复`;
  }
  if (task.frequency === "monthly") {
    return `每月 ${task.day_of_month ?? 1}日的 ${time} 重复`;
  }
  return `${formatDateZh(task.once_date) || "指定日期"} ${time}`;
}

export function formatRunHistoryTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  return `${dt.getFullYear()}/${pad2(dt.getMonth() + 1)}/${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

export function formatDateTimeShort(
  iso: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!iso) return "";
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return "";
  const hm = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
  const todayIso = toIsoDate(now);
  const tomorrowIso = addDaysIso(todayIso, 1);
  const targetIso = toIsoDate(target);
  if (targetIso === todayIso) return `今天 ${hm}`;
  if (targetIso === tomorrowIso) return `明天 ${hm}`;
  if (target.getFullYear() === now.getFullYear()) {
    return `${target.getMonth() + 1}月${target.getDate()}日 ${hm}`;
  }
  return `${target.getFullYear()}年${target.getMonth() + 1}月${target.getDate()}日 ${hm}`;
}

export function taskStatusMeta(status: ScheduledTaskStatus): {
  label: string;
  toneClass: string;
} {
  switch (status) {
    case "active":
      return {
        label: "运行中",
        toneClass: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
      };
    case "paused":
      return {
        label: "已暂停",
        toneClass: "border-border bg-muted/70 text-muted-foreground",
      };
    case "completed":
      return {
        label: "已完成",
        toneClass: "border-border bg-muted/70 text-muted-foreground",
      };
    case "expired":
      return {
        label: "已过期",
        toneClass: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      };
  }
}

export function runStatusMeta(status: ScheduledTaskRunStatus): {
  label: string;
  toneClass: string;
} {
  switch (status) {
    case "queued":
      return { label: "排队中", toneClass: "text-muted-foreground" };
    case "running":
      return { label: "执行中", toneClass: "text-primary" };
    case "succeeded":
      return { label: "已完成", toneClass: "text-emerald-600 dark:text-emerald-400" };
    case "failed":
      return { label: "执行失败", toneClass: "text-destructive" };
    case "cancelled":
      return { label: "已取消", toneClass: "text-muted-foreground" };
    case "interrupted":
      return { label: "已中断", toneClass: "text-amber-600 dark:text-amber-400" };
    case "skipped_busy":
      return { label: "已跳过", toneClass: "text-amber-600 dark:text-amber-400" };
  }
}

export type CalendarCell = {
  iso: string;
  day: number;
  inCurrentMonth: boolean;
};

/** Build a 42-day Sunday-first calendar grid matching Kimi's monthly date picker. */
export function buildMonthGrid(year: number, monthIndex: number): CalendarCell[] {
  const firstDay = new Date(year, monthIndex, 1);
  const startOffset = firstDay.getDay();
  const startDate = new Date(year, monthIndex, 1 - startOffset);
  const cells: CalendarCell[] = [];
  for (let idx = 0; idx < 42; idx += 1) {
    const dt = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + idx);
    cells.push({
      iso: toIsoDate(dt),
      day: dt.getDate(),
      inCurrentMonth: dt.getMonth() === monthIndex,
    });
  }
  return cells;
}

export function getIsoWeekday(date: Date = new Date()): number {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}
