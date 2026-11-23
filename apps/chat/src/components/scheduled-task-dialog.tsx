import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  GlobeIcon,
  Loader2Icon,
} from "lucide-react";
import type {
  Agent,
  ScheduleFrequency,
  ScheduledTask,
  ScheduledTaskCreate,
  ScheduledTaskUpdate,
} from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  DAY_OF_MONTH_OPTIONS,
  HOUR_OPTIONS,
  MINUTE_OPTIONS,
  SCHEDULE_FREQUENCY_OPTIONS,
  WEEKDAY_OPTIONS,
  buildMonthGrid,
  formatDateZh,
  getBrowserTimeZone,
  getDefaultExpiresOn,
  getDefaultRunTime,
  getIsoWeekday,
  parseIsoDate,
  toIsoDate,
} from "@/lib/schedule-helpers";
import { cn } from "@/lib/utils";

const KIMI_FIELD_TRIGGER_CLASS =
  "bg-muted/75 hover:bg-muted dark:bg-foreground/[0.06] dark:hover:bg-foreground/[0.1] focus-visible:ring-ring flex h-10 w-full items-center justify-between gap-2 rounded-xl px-3.5 text-left text-[13.5px] transition-colors outline-none focus-visible:ring-2";

const CALENDAR_WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"] as const;

function OptionSelect({
  value,
  options,
  ariaLabel,
  onChange,
  align = "start",
  maxHeightClass = "max-h-60",
  accentCheck = false,
}: {
  value: string;
  options: readonly { value: string; label: string; hint?: string }[];
  ariaLabel: string;
  onChange: (next: string) => void;
  align?: "start" | "end";
  maxHeightClass?: string;
  accentCheck?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((opt) => opt.value === value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={ariaLabel} className={KIMI_FIELD_TRIGGER_CLASS}>
          <span className="truncate">{current?.label ?? value}</span>
          <ChevronDownIcon aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        sideOffset={6}
        className="w-[var(--radix-popover-trigger-width)] min-w-36 rounded-xl p-1.5"
      >
        <div
          role="listbox"
          aria-label={ariaLabel}
          className={cn("aui-quiet-scroll flex flex-col gap-0.5 overflow-y-auto", maxHeightClass)}
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={cn(
                  "hover:bg-accent flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors",
                  active && "bg-accent/70 font-medium",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">{opt.label}</span>
                  {opt.hint && (
                    <span className="text-muted-foreground shrink-0 text-[11px] font-normal">
                      {opt.hint}
                    </span>
                  )}
                </span>
                {active && (
                  <CheckIcon
                    aria-hidden="true"
                    className={cn(
                      "size-3.5 shrink-0",
                      accentCheck ? "text-primary" : "text-foreground",
                    )}
                  />
                )}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TimeSlotPicker({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const [open, setOpen] = useState(false);
  const [hour = "09", minute = "00"] = value.split(":");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="选择执行时间"
          data-slot="eap_schedule-time-trigger"
          className={cn(KIMI_FIELD_TRIGGER_CLASS, "tabular-nums")}
        >
          <span>{value}</span>
          <ChevronDownIcon aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        data-slot="eap_schedule-time-popover"
        className="w-48 rounded-xl p-2"
      >
        <div className="grid grid-cols-2 gap-1.5">
          <div
            role="listbox"
            aria-label="选择小时"
            className="aui-quiet-scroll flex max-h-52 flex-col gap-0.5 overflow-y-auto pe-0.5"
          >
            {HOUR_OPTIONS.map((h) => {
              const active = h === hour;
              return (
                <button
                  key={h}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => onChange(`${h}:${minute}`)}
                  className={cn(
                    "hover:bg-accent rounded-lg py-1.5 text-center text-[13px] tabular-nums transition-colors",
                    active ? "bg-muted text-foreground font-semibold" : "text-muted-foreground",
                  )}
                >
                  {h}
                </button>
              );
            })}
          </div>
          <div
            role="listbox"
            aria-label="选择分钟"
            className="aui-quiet-scroll flex max-h-52 flex-col gap-0.5 overflow-y-auto ps-0.5"
          >
            {MINUTE_OPTIONS.map((m) => {
              const active = m === minute;
              return (
                <button
                  key={m}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onChange(`${hour}:${m}`);
                    setOpen(false);
                  }}
                  className={cn(
                    "hover:bg-accent rounded-lg py-1.5 text-center text-[13px] tabular-nums transition-colors",
                    active ? "bg-muted text-foreground font-semibold" : "text-muted-foreground",
                  )}
                >
                  {m}
                </button>
              );
            })}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function DateCalendarPicker({
  value,
  minIso,
  ariaLabel,
  placeholder,
  onChange,
}: {
  value: string;
  minIso: string;
  ariaLabel: string;
  placeholder: string;
  onChange: (nextIso: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const initialDate = useMemo(() => (value ? parseIsoDate(value) : new Date()), [value]);
  const [viewYear, setViewYear] = useState(() => initialDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => initialDate.getMonth());
  const todayIso = useMemo(() => toIsoDate(new Date()), []);
  const cells = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      const target = value ? parseIsoDate(value) : new Date();
      setViewYear(target.getFullYear());
      setViewMonth(target.getMonth());
    }
    setOpen(nextOpen);
  }

  function shiftMonth(delta: number) {
    const shifted = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(shifted.getFullYear());
    setViewMonth(shifted.getMonth());
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          className={cn(KIMI_FIELD_TRIGGER_CLASS, "tabular-nums")}
        >
          <span className={cn("truncate", !value && "text-muted-foreground")}>
            {value ? formatDateZh(value) : placeholder}
          </span>
          <ChevronDownIcon aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-72 rounded-xl p-3">
        <div className="mb-2 flex items-center justify-between">
          <button
            type="button"
            aria-label="上个月"
            onClick={() => shiftMonth(-1)}
            className="hover:bg-accent text-muted-foreground hover:text-foreground flex size-7 items-center justify-center rounded-lg transition-colors"
          >
            <ChevronLeftIcon className="size-4" />
          </button>
          <span className="text-[13px] font-medium tabular-nums">
            {viewYear}年{viewMonth + 1}月
          </span>
          <button
            type="button"
            aria-label="下个月"
            onClick={() => shiftMonth(1)}
            className="hover:bg-accent text-muted-foreground hover:text-foreground flex size-7 items-center justify-center rounded-lg transition-colors"
          >
            <ChevronRightIcon className="size-4" />
          </button>
        </div>
        <div className="mb-1 grid grid-cols-7 text-center text-[11px] text-muted-foreground">
          {CALENDAR_WEEKDAYS.map((wd) => (
            <span key={wd} className="py-1">
              {wd}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-0.5 text-center">
          {cells.map((cell) => {
            const disabled = cell.iso < minIso;
            const selected = cell.iso === value;
            const isToday = cell.iso === todayIso;
            return (
              <button
                key={cell.iso}
                type="button"
                disabled={disabled}
                aria-label={formatDateZh(cell.iso)}
                aria-pressed={selected}
                onClick={() => {
                  onChange(cell.iso);
                  setOpen(false);
                }}
                className={cn(
                  "relative flex h-8 flex-col items-center justify-center rounded-lg text-[12.5px] tabular-nums transition-colors",
                  selected
                    ? "bg-[var(--action-ink)] text-[var(--action-ink-foreground)] font-medium"
                    : disabled
                      ? "text-muted-foreground/35 cursor-not-allowed"
                      : cell.inCurrentMonth
                        ? "hover:bg-accent text-foreground"
                        : "hover:bg-accent text-muted-foreground/60",
                )}
              >
                <span>{cell.day}</span>
                {isToday && !selected && (
                  <span
                    aria-hidden="true"
                    className="bg-primary absolute bottom-1 size-1 rounded-full"
                  />
                )}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ScheduledTaskForm({
  mode,
  task,
  agents,
  defaultAgentId,
  onClose,
  onSave,
}: {
  mode: "create" | "edit";
  task: ScheduledTask | null;
  agents: Agent[];
  defaultAgentId: string | null;
  onClose: () => void;
  onSave: (payload: ScheduledTaskCreate | ScheduledTaskUpdate) => Promise<void>;
}) {
  const defaultSlot = useMemo(() => getDefaultRunTime(), []);
  const todayIso = useMemo(() => toIsoDate(new Date()), []);
  const [name, setName] = useState(() => (mode === "edit" && task ? task.name : ""));
  const [prompt, setPrompt] = useState(() => (mode === "edit" && task ? task.prompt : ""));
  const [agentId, setAgentId] = useState<string>(() => {
    if (mode === "edit" && task) return task.agent_id;
    if (defaultAgentId && agents.some((a) => a.id === defaultAgentId)) return defaultAgentId;
    return agents[0]?.id ?? "";
  });
  const selectedAgent = useMemo(
    () => agents.find((item) => item.id === agentId) ?? agents[0] ?? null,
    [agents, agentId],
  );
  const [modelId, setModelId] = useState<string>(() => {
    if (mode === "edit" && task?.model_id) return task.model_id;
    return selectedAgent?.models?.[0]?.id ?? "";
  });
  const [webSearchEnabled, setWebSearchEnabled] = useState<boolean>(() =>
    mode === "edit" && task ? Boolean(task.web_search_enabled) : false,
  );
  const [frequency, setFrequency] = useState<ScheduleFrequency>(() =>
    mode === "edit" && task ? task.frequency : "daily",
  );
  const [dayOfWeek, setDayOfWeek] = useState<number>(() =>
    mode === "edit" && task?.day_of_week ? task.day_of_week : getIsoWeekday(),
  );
  const [dayOfMonth, setDayOfMonth] = useState<number>(() =>
    mode === "edit" && task?.day_of_month ? task.day_of_month : new Date().getDate(),
  );
  const [onceDate, setOnceDate] = useState<string>(() =>
    mode === "edit" && task?.once_date ? task.once_date : defaultSlot.dateIso,
  );
  const [runTime, setRunTime] = useState<string>(() =>
    mode === "edit" && task ? task.run_time : defaultSlot.runTime,
  );
  const [expiresOn, setExpiresOn] = useState<string>(() => {
    if (mode === "edit" && task) {
      return task.expires_on ?? getDefaultExpiresOn(task.frequency, todayIso) ?? "";
    }
    return getDefaultExpiresOn("daily", todayIso) ?? "";
  });
  const [expiresTouched, setExpiresTouched] = useState(mode === "edit");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => nameRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, []);

  function handleAgentChange(nextAgentId: string) {
    setAgentId(nextAgentId);
    const nextAgent = agents.find((item) => item.id === nextAgentId);
    setModelId(nextAgent?.models?.[0]?.id ?? "");
    if (!nextAgent?.web_search_available) {
      setWebSearchEnabled(false);
    }
  }

  function handleFrequencyChange(nextFreq: ScheduleFrequency) {
    setFrequency(nextFreq);
    if (nextFreq === "once") {
      if (!onceDate || onceDate < todayIso) {
        setOnceDate(defaultSlot.dateIso);
      }
      return;
    }
    if (!expiresTouched) {
      setExpiresOn(getDefaultExpiresOn(nextFreq, todayIso) ?? "");
    }
  }

  const effectiveAgentModels = selectedAgent?.models ?? [];
  const effectiveModelId = effectiveAgentModels.some((item) => item.id === modelId)
    ? modelId
    : (effectiveAgentModels[0]?.id ?? "");

  const canSubmit = Boolean(name.trim() && prompt.trim() && agentId && !saving);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const cleanName = name.trim();
    const cleanPrompt = prompt.trim();
    if (!cleanName) {
      setError("请输入任务名称。");
      nameRef.current?.focus();
      return;
    }
    if (!cleanPrompt) {
      setError("请输入任务提示词。");
      return;
    }
    if (!agentId) {
      setError("请选择一个可用的 Agent。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const basePayload: ScheduledTaskCreate = {
        name: cleanName,
        prompt: cleanPrompt,
        agent_id: agentId,
        model_id: effectiveModelId || null,
        web_search_enabled: Boolean(selectedAgent?.web_search_available && webSearchEnabled),
        frequency,
        day_of_week: frequency === "weekly" ? dayOfWeek : null,
        day_of_month: frequency === "monthly" ? dayOfMonth : null,
        once_date: frequency === "once" ? onceDate : null,
        run_time: runTime,
        timezone: task?.timezone || getBrowserTimeZone(),
        expires_on: frequency === "once" ? null : expiresOn || null,
      };
      if (mode === "edit" && task && (task.status === "expired" || task.status === "completed")) {
        await onSave({ ...basePayload, enabled: true });
      } else {
        await onSave(basePayload);
      }
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "保存定时任务失败，请稍后重试。");
    } finally {
      setSaving(false);
    }
  }

  const scheduleColsClass =
    frequency === "weekly" || frequency === "monthly" || frequency === "once"
      ? "grid-cols-3"
      : "grid-cols-2";

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-5 pt-1">
      <div className="flex flex-col gap-2">
        <label
          htmlFor="eap-schedule-name"
          className="text-muted-foreground text-[13px] font-medium"
        >
          名称
        </label>
        <div className="bg-muted/75 dark:bg-foreground/[0.06] focus-within:ring-ring flex h-10 items-center gap-2 rounded-xl px-3.5 transition-shadow focus-within:ring-2">
          <input
            id="eap-schedule-name"
            ref={nameRef}
            type="text"
            value={name}
            maxLength={50}
            placeholder="输入任务名称"
            onChange={(event) => setName(event.target.value)}
            className="placeholder:text-muted-foreground/70 min-w-0 flex-1 bg-transparent text-[13.5px] outline-none"
          />
          <span className="text-muted-foreground/70 shrink-0 text-xs tabular-nums">
            {name.length}/50
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <label
          htmlFor="eap-schedule-prompt"
          className="text-muted-foreground text-[13px] font-medium"
        >
          提示词
        </label>
        <textarea
          id="eap-schedule-prompt"
          value={prompt}
          maxLength={8000}
          rows={4}
          placeholder="输入你的需求"
          onChange={(event) => setPrompt(event.target.value)}
          className="bg-muted/75 dark:bg-foreground/[0.06] placeholder:text-muted-foreground/70 focus-visible:ring-ring min-h-[112px] w-full resize-y rounded-xl px-3.5 py-2.5 text-[13.5px] leading-relaxed outline-none focus-visible:ring-2"
        />
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-muted-foreground text-[13px] font-medium">
          {effectiveAgentModels.length > 1 ? "执行助手与模型" : "执行助手"}
        </span>
        <div
          className={cn(
            "grid gap-2.5",
            effectiveAgentModels.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1",
          )}
        >
          <OptionSelect
            ariaLabel="选择执行助手"
            value={agentId}
            options={agents.map((item) => ({ value: item.id, label: item.name }))}
            onChange={handleAgentChange}
            accentCheck
          />
          {effectiveAgentModels.length > 1 && (
            <OptionSelect
              ariaLabel="选择执行模型"
              value={effectiveModelId}
              options={effectiveAgentModels.map((item) => ({
                value: item.id,
                label: item.name,
              }))}
              onChange={setModelId}
              align="end"
              accentCheck
            />
          )}
        </div>
        {selectedAgent?.web_search_available && (
          <div className="mt-0.5 flex items-center justify-between rounded-xl px-1 py-1">
            <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
              <GlobeIcon aria-hidden="true" className="size-3.5" />
              <span>执行时启用联网搜索</span>
            </span>
            <Switch
              aria-label="执行时启用联网搜索"
              checked={webSearchEnabled}
              onCheckedChange={setWebSearchEnabled}
            />
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-muted-foreground text-[13px] font-medium">执行时间</span>
        <div className={cn("grid gap-2.5", scheduleColsClass)}>
          <OptionSelect
            ariaLabel="选择执行频率"
            value={frequency}
            options={SCHEDULE_FREQUENCY_OPTIONS}
            onChange={(val) => handleFrequencyChange(val as ScheduleFrequency)}
          />
          {frequency === "weekly" && (
            <OptionSelect
              ariaLabel="选择星期"
              value={String(dayOfWeek)}
              options={WEEKDAY_OPTIONS.map((item) => ({
                value: String(item.value),
                label: item.label,
              }))}
              onChange={(val) => setDayOfWeek(Number(val))}
            />
          )}
          {frequency === "monthly" && (
            <OptionSelect
              ariaLabel="选择每月日期"
              value={String(dayOfMonth)}
              options={DAY_OF_MONTH_OPTIONS.map((item) => ({
                value: String(item.value),
                label: item.label,
              }))}
              onChange={(val) => setDayOfMonth(Number(val))}
            />
          )}
          {frequency === "once" && (
            <DateCalendarPicker
              ariaLabel="选择执行日期"
              value={onceDate}
              minIso={todayIso}
              placeholder="选择日期"
              onChange={setOnceDate}
            />
          )}
          <TimeSlotPicker value={runTime} onChange={setRunTime} />
        </div>
      </div>

      {frequency !== "once" && (
        <div className="flex flex-col gap-2">
          <span className="text-muted-foreground text-[13px] font-medium">过期时间</span>
          <DateCalendarPicker
            ariaLabel="选择过期时间"
            value={expiresOn}
            minIso={todayIso}
            placeholder="选择过期日期"
            onChange={(nextIso) => {
              setExpiresTouched(true);
              setExpiresOn(nextIso);
            }}
          />
        </div>
      )}

      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}

      <DialogFooter className="pt-1">
        <Button
          type="button"
          variant="secondary"
          disabled={saving}
          onClick={onClose}
          className="h-9 rounded-xl px-5 text-[13px]"
        >
          取消
        </Button>
        <Button
          type="submit"
          disabled={!canSubmit}
          className="bg-[var(--action-ink)] text-[var(--action-ink-foreground)] hover:bg-[var(--action-ink)]/90 h-9 rounded-xl px-5 text-[13px]"
        >
          {saving && <Loader2Icon className="size-3.5 animate-spin" />}
          保存
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ScheduledTaskDialog({
  open,
  mode,
  task,
  agents,
  defaultAgentId,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  mode: "create" | "edit";
  task: ScheduledTask | null;
  agents: Agent[];
  defaultAgentId: string | null;
  onOpenChange: (open: boolean) => void;
  onSave: (payload: ScheduledTaskCreate | ScheduledTaskUpdate) => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="eap_scheduled-task-dialog"
        className="rounded-2xl p-6 sm:max-w-[540px]"
      >
        <DialogHeader className="space-y-0">
          <DialogTitle className="text-[17px] font-semibold">
            {mode === "create" ? "新建定时任务" : "编辑定时任务"}
          </DialogTitle>
          <DialogDescription className="sr-only">
            配置定时任务名称、执行提示词、执行助手、重复周期与过期时间。
          </DialogDescription>
        </DialogHeader>
        {open && (
          <ScheduledTaskForm
            key={`${mode}:${task?.id ?? "new"}`}
            mode={mode}
            task={task}
            agents={agents}
            defaultAgentId={defaultAgentId}
            onClose={() => onOpenChange(false)}
            onSave={onSave}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function DeleteScheduledTaskDialog({
  task,
  onOpenChange,
  onConfirm,
}: {
  task: ScheduledTask | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (taskId: string) => Promise<void>;
}) {
  const [deleting, setDeleting] = useState(false);

  async function handleConfirm() {
    if (!task) return;
    setDeleting(true);
    try {
      await onConfirm(task.id);
      onOpenChange(false);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog open={Boolean(task)} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="eap_delete-scheduled-task-dialog"
        className="rounded-2xl sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>删除「{task?.name}」</DialogTitle>
          <DialogDescription>
            将停止所有未来运行并删除该任务配置，此前已生成的对话记录将安全保留。
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            disabled={deleting}
            onClick={() => onOpenChange(false)}
            className="rounded-xl"
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deleting}
            onClick={() => void handleConfirm()}
            className="rounded-xl"
          >
            {deleting && <Loader2Icon className="size-3.5 animate-spin" />}
            删除
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
