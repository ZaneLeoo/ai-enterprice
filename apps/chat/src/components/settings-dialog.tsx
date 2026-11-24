"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BrainIcon,
  CheckIcon,
  CircleHelpIcon,
  DownloadIcon,
  FileTextIcon,
  Loader2Icon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  SunIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";

import {
  ApiError,
  clearMemories,
  createMemory,
  deleteMemory,
  errorText,
  listMemories,
  updateMemory,
  updateMemorySettings,
  type UserMemory,
  type UserMemoryCategory,
  type UserMemorySettings,
  type UserSession,
} from "@/api";
import {
  MEMORY_CATEGORY_LABELS,
  MEMORY_CATEGORY_OPTIONS,
  MEMORY_SOURCE_LABELS,
} from "@/lib/memory-labels";
import { useDesktopWorkspace } from "@/components/assistant-ui/elements/desktop-workspace-controls";
import { formatShortcutDisplay, useDesktopPreferences } from "@/lib/desktop-preferences";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useThemePreference, type ThemePreference } from "@/lib/theme";
import { useToolTechDetailsPreference } from "@/lib/tool-display";
import { cn } from "@/lib/utils";

export type SettingsTab = "general" | "memory" | "desktop" | "project-rules";

const THEME_OPTIONS: ReadonlyArray<{
  id: ThemePreference;
  label: string;
  description: string;
  icon: typeof SunIcon;
}> = [
  { id: "light", label: "浅色", description: "明亮通透的浅色界面", icon: SunIcon },
  { id: "dark", label: "深色", description: "低眩光深炭色界面", icon: MoonIcon },
  { id: "system", label: "跟随系统", description: "随操作系统外观切换", icon: MonitorIcon },
];

function ThemeMiniSkeleton({ mode }: { mode: ThemePreference }) {
  if (mode === "system") {
    return (
      <div
        aria-hidden="true"
        className="border-border/70 relative flex h-16 w-full overflow-hidden rounded-lg border"
      >
        <div className="flex w-1/2 gap-1 bg-[#f5f6f8] p-1.5">
          <div className="flex w-4 flex-col gap-1 pt-0.5">
            <div className="h-1.5 w-3 rounded-full bg-slate-300" />
            <div className="h-1 w-2.5 rounded-full bg-slate-200" />
          </div>
          <div className="flex flex-1 flex-col justify-between rounded-md bg-white p-1.5 shadow-[0_1px_2px_rgba(15,23,42,0.06)]">
            <div className="ml-auto h-2 w-6 rounded-full bg-[#f2f3f5]" />
            <div className="space-y-1">
              <div className="h-1 w-8 rounded-full bg-slate-300" />
              <div className="h-1 w-5 rounded-full bg-slate-200" />
            </div>
            <div className="h-2.5 w-full rounded-full border border-slate-200/80 bg-white" />
          </div>
        </div>
        <div className="flex w-1/2 gap-1 bg-[#111113] p-1.5">
          <div className="flex flex-1 flex-col justify-between rounded-md bg-[#1a1a1d] p-1.5 ring-1 ring-white/10">
            <div className="ml-auto h-2 w-6 rounded-full bg-[#26262b]" />
            <div className="space-y-1">
              <div className="h-1 w-8 rounded-full bg-zinc-600" />
              <div className="h-1 w-5 rounded-full bg-zinc-700" />
            </div>
            <div className="h-2.5 w-full rounded-full bg-[#232327] ring-1 ring-white/10" />
          </div>
        </div>
      </div>
    );
  }

  const isDark = mode === "dark";
  return (
    <div
      aria-hidden="true"
      className={cn(
        "border-border/70 flex h-16 w-full gap-1.5 overflow-hidden rounded-lg border p-1.5",
        isDark ? "bg-[#111113]" : "bg-[#f5f6f8]",
      )}
    >
      <div className="flex w-6 shrink-0 flex-col justify-between py-0.5">
        <div className="space-y-1">
          <div
            className={cn("h-2 w-full rounded-sm", isDark ? "bg-white/15" : "bg-white shadow-2xs")}
          />
          <div className={cn("h-1 w-4 rounded-full", isDark ? "bg-zinc-700" : "bg-slate-300")} />
          <div className={cn("h-1 w-5 rounded-full", isDark ? "bg-zinc-800" : "bg-slate-200")} />
        </div>
        <div className={cn("size-2 rounded-full", isDark ? "bg-zinc-700" : "bg-slate-300")} />
      </div>
      <div
        className={cn(
          "flex flex-1 flex-col justify-between rounded-md p-1.5",
          isDark
            ? "bg-[#1a1a1d] ring-1 ring-white/10"
            : "bg-white shadow-[0_1px_2px_rgba(15,23,42,0.05)]",
        )}
      >
        <div
          className={cn("ml-auto h-2 w-8 rounded-full", isDark ? "bg-[#26262b]" : "bg-[#f2f3f5]")}
        />
        <div className="space-y-1">
          <div className={cn("h-1 w-12 rounded-full", isDark ? "bg-zinc-600" : "bg-slate-300")} />
          <div className={cn("h-1 w-8 rounded-full", isDark ? "bg-zinc-700" : "bg-slate-200")} />
        </div>
        <div
          className={cn(
            "flex h-2.5 w-full items-center justify-end rounded-full px-1",
            isDark ? "bg-[#232327] ring-1 ring-white/10" : "border border-slate-200/80 bg-white",
          )}
        >
          <div className={cn("size-1.5 rounded-full", isDark ? "bg-zinc-200" : "bg-zinc-900")} />
        </div>
      </div>
    </div>
  );
}

function HelpTip({ text, label = "查看说明" }: { text: string; label?: string }) {
  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={label}
            className="text-muted-foreground/70 hover:text-foreground focus-visible:ring-ring inline-flex size-4 shrink-0 items-center justify-center rounded-full transition-colors outline-none focus-visible:ring-1"
          >
            <CircleHelpIcon aria-hidden="true" className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-64 text-xs leading-relaxed">
          {text}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function formatMemoryDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export type SettingsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  user: UserSession | null;
  onLogout?: (() => void) | undefined;
  onAuthRequired?: (() => void) | undefined;
};

export function SettingsDialog({
  open,
  onOpenChange,
  tab,
  onTabChange,
  user,
  onLogout,
  onAuthRequired,
}: SettingsDialogProps) {
  const desktop = useDesktopWorkspace();
  const isDesktop = Boolean(desktop?.isDesktop);
  const {
    preferences: desktopPrefs,
    updating: updatingDesktopPrefs,
    updatePreferences: updateDesktopPrefs,
  } = useDesktopPreferences();
  const effectiveTab: SettingsTab =
    (tab === "project-rules" || tab === "desktop") && !isDesktop ? "general" : tab;
  const {
    preference: themePreference,
    resolved: resolvedTheme,
    setPreference: setThemePreference,
  } = useThemePreference();
  const { showTechDetails, setShowTechDetails } = useToolTechDetailsPreference();

  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [memories, setMemories] = useState<UserMemory[]>([]);
  const [settings, setSettings] = useState<UserMemorySettings | null>(null);
  const [maxItems, setMaxItems] = useState(100);
  const [memoryError, setMemoryError] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);

  const [draftContent, setDraftContent] = useState("");
  const [draftCategory, setDraftCategory] = useState<UserMemoryCategory>("preference");
  const [adding, setAdding] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState("");
  const [editingCategory, setEditingCategory] = useState<UserMemoryCategory>("general");
  const [savingEdit, setSavingEdit] = useState(false);

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const handleFailure = useCallback(
    (failure: unknown) => {
      if (failure instanceof ApiError && failure.code === "user_auth_required") {
        onOpenChange(false);
        onAuthRequired?.();
        return;
      }
      setMemoryError(errorText(failure));
    },
    [onAuthRequired, onOpenChange],
  );

  const refreshMemories = useCallback(async () => {
    setLoading(true);
    setMemoryError("");
    try {
      const data = await listMemories();
      setSettings(data.settings);
      setMemories(data.items ?? []);
      setMaxItems(data.max_items ?? 100);
      setLoadedOnce(true);
    } catch (failure) {
      handleFailure(failure);
    } finally {
      setLoading(false);
    }
  }, [handleFailure]);

  useEffect(() => {
    if (!open) return;
    // Fetch fresh personal memories whenever the Settings dialog opens.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshMemories();
  }, [open, refreshMemories]);

  async function handleToggle(patch: { enabled?: boolean; auto_extract?: boolean }) {
    if (savingSettings) return;
    setSavingSettings(true);
    setMemoryError("");
    try {
      const updated = await updateMemorySettings(patch);
      setSettings(updated);
    } catch (failure) {
      handleFailure(failure);
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleAdd(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = draftContent.trim();
    if (!trimmed || adding) return;
    setAdding(true);
    setMemoryError("");
    try {
      const created = await createMemory({ content: trimmed, category: draftCategory });
      setMemories((prev) => [created, ...prev]);
      setDraftContent("");
    } catch (failure) {
      handleFailure(failure);
    } finally {
      setAdding(false);
    }
  }

  function startEdit(item: UserMemory) {
    setEditingId(item.id);
    setEditingContent(item.content);
    setEditingCategory(item.category);
    setMemoryError("");
  }

  function cancelEdit() {
    setEditingId(null);
    setEditingContent("");
  }

  async function handleSaveEdit(memoryId: string) {
    const trimmed = editingContent.trim();
    if (!trimmed || savingEdit) return;
    setSavingEdit(true);
    setMemoryError("");
    try {
      const updated = await updateMemory(memoryId, {
        content: trimmed,
        category: editingCategory,
      });
      setMemories((prev) => prev.map((item) => (item.id === memoryId ? updated : item)));
      setEditingId(null);
      setEditingContent("");
    } catch (failure) {
      handleFailure(failure);
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDelete(memoryId: string) {
    if (deletingId) return;
    setDeletingId(memoryId);
    setMemoryError("");
    try {
      await deleteMemory(memoryId);
      setMemories((prev) => prev.filter((item) => item.id !== memoryId));
      if (editingId === memoryId) cancelEdit();
    } catch (failure) {
      handleFailure(failure);
    } finally {
      setDeletingId(null);
    }
  }

  async function handleClearAll() {
    if (clearing) return;
    setClearing(true);
    setMemoryError("");
    try {
      await clearMemories();
      setMemories([]);
      setConfirmClear(false);
      cancelEdit();
    } catch (failure) {
      handleFailure(failure);
    } finally {
      setClearing(false);
    }
  }

  const navItems: Array<{
    id: SettingsTab;
    label: string;
    icon: typeof SlidersHorizontalIcon;
    count?: number | undefined;
  }> = [
    { id: "general", label: "通用", icon: SlidersHorizontalIcon },
    {
      id: "memory",
      label: "个人记忆",
      icon: BrainIcon,
      count: loadedOnce ? memories.length : undefined,
    },
    ...(isDesktop
      ? [
          {
            id: "desktop" as const,
            label: "桌面端",
            icon: MonitorIcon,
          },
          {
            id: "project-rules" as const,
            label: "项目规范",
            icon: FileTextIcon,
          },
        ]
      : []),
  ];

  const enabled = settings?.enabled ?? true;
  const autoExtract = settings?.auto_extract ?? true;
  const displayName = user?.display_name || user?.username || "当前用户";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="eap_settings-dialog"
        className="flex h-[580px] max-h-[86dvh] w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-[780px] sm:flex-row"
      >
        <DialogDescription className="sr-only">
          管理企好AI 账号信息、外观主题与跨会话个人记忆设置。
        </DialogDescription>

        {/* Left Navigation Rail */}
        <aside className="bg-sidebar flex shrink-0 flex-row items-center gap-1 border-b px-3 py-2.5 sm:w-52 sm:flex-col sm:items-stretch sm:border-r sm:border-b-0 sm:p-3.5">
          <DialogTitle className="hidden px-2.5 pt-1 pb-3 text-[15px] font-semibold tracking-tight sm:block">
            设置
          </DialogTitle>
          <nav
            aria-label="设置分类"
            role="tablist"
            className="flex flex-1 flex-row gap-1 sm:flex-col"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = effectiveTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setConfirmClear(false);
                    onTabChange(item.id);
                  }}
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors",
                    active
                      ? "bg-background text-foreground font-medium shadow-[0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-none"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon aria-hidden="true" className="size-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.count !== undefined && (
                    <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">
                      {item.count}
                    </Badge>
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Right Detail Panel */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {effectiveTab === "general" && (
            <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-6">
              <div>
                <h2 className="text-base font-semibold">通用设置</h2>
                <p className="text-muted-foreground mt-1 text-xs">
                  查看当前登录账号信息与界面外观偏好。
                </p>
              </div>

              <section className="rounded-xl border p-4">
                <h3 className="text-sm font-medium">当前账号</h3>
                <div className="mt-3 flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="bg-primary-soft text-primary-soft-foreground flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold">
                      {displayName.trim().slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{displayName}</p>
                      <p className="text-muted-foreground truncate text-xs">
                        {user?.username ? `@${user.username}` : "企业账号"} ·{" "}
                        {isDesktop ? "企好AI 桌面端" : "企好AI 网页端"}
                      </p>
                    </div>
                  </div>
                  {onLogout && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        onOpenChange(false);
                        onLogout();
                      }}
                    >
                      <LogOutIcon aria-hidden="true" />
                      <span>退出登录</span>
                    </Button>
                  )}
                </div>
              </section>

              <section className="border-border/80 rounded-2xl border p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">外观主题</h3>
                  <Badge variant="secondary" className="text-[11px]">
                    当前：{resolvedTheme === "dark" ? "深色" : "浅色"}
                  </Badge>
                </div>
                <div
                  role="radiogroup"
                  aria-label="外观主题"
                  className="mt-3.5 grid grid-cols-3 gap-3"
                >
                  {THEME_OPTIONS.map((option) => {
                    const Icon = option.icon;
                    const selected = themePreference === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-slot={`theme-option-${option.id}`}
                        onClick={() => setThemePreference(option.id)}
                        className={cn(
                          "focus-visible:ring-ring flex flex-col gap-2 rounded-xl border p-2.5 text-left transition-[border-color,background-color,box-shadow] outline-none focus-visible:ring-2",
                          selected
                            ? "border-primary bg-primary-soft/35 text-foreground ring-primary/25 ring-1"
                            : "border-border/80 bg-card/50 text-foreground hover:bg-accent/50",
                        )}
                      >
                        <ThemeMiniSkeleton mode={option.id} />
                        <div className="flex items-center justify-between gap-1 px-0.5">
                          <span className="flex items-center gap-1.5 text-xs font-medium">
                            <Icon
                              aria-hidden="true"
                              className={cn(
                                "size-3.5",
                                selected ? "text-primary" : "text-muted-foreground",
                              )}
                            />
                            <span>{option.label}</span>
                          </span>
                          {selected && (
                            <span className="bg-primary text-primary-foreground flex size-4 items-center justify-center rounded-full">
                              <CheckIcon aria-hidden="true" className="size-2.5 stroke-[2.5]" />
                            </span>
                          )}
                        </div>
                        <span className="text-muted-foreground px-0.5 text-[11px] leading-tight">
                          {option.description}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-muted-foreground mt-3 text-[11px]">
                  外观偏好会保存在当前浏览器中，切换后立即生效并支持跟随系统自动明暗切换。
                </p>
              </section>

              <section className="border-border/80 rounded-2xl border px-4 py-3.5">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-1.5">
                    <h3 className="text-sm font-medium">显示工具技术详情</h3>
                    <HelpTip
                      label="工具技术详情说明"
                      text="开启后在对话思考链中展示工具调用的单步毫秒耗时、内联摘要码以及原始参数与返回值 JSON 技术详情；关闭时保持简洁步骤视图。"
                    />
                  </div>
                  <Switch
                    aria-label="显示工具技术详情"
                    checked={showTechDetails}
                    onCheckedChange={setShowTechDetails}
                  />
                </div>
              </section>
            </div>
          )}

          {effectiveTab === "memory" && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-6">
              <div className="flex shrink-0 items-center gap-1.5">
                <h2 className="text-base font-semibold">个人记忆</h2>
                <HelpTip
                  label="个人记忆说明"
                  text="跨会话记住你的长期工作偏好、岗位背景与常用项目，所有记忆仅你本人可见并可随时编辑或删除。"
                />
              </div>

              <div className="border-border/80 mt-4 shrink-0 space-y-2.5 rounded-2xl border px-4 py-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <p className="text-sm font-medium">开启个人记忆</p>
                    <HelpTip
                      label="开启个人记忆说明"
                      text="关闭后新对话不再注入或写入任何个人记忆。"
                    />
                  </div>
                  <Switch
                    aria-label="开启个人记忆"
                    checked={enabled}
                    disabled={savingSettings || loading}
                    onCheckedChange={(checked) => void handleToggle({ enabled: checked })}
                  />
                </div>
                <Separator />
                <div className="flex items-center justify-between gap-4">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <p className="text-sm font-medium">对话后自动提炼</p>
                    <HelpTip
                      label="对话后自动提炼说明"
                      text="对话静默 60 秒或同会话每满 5 轮自动提炼偏好并语义去重；关闭后仍支持在对话中显式说「请记住…」。"
                    />
                  </div>
                  <Switch
                    aria-label="对话后自动提炼"
                    checked={autoExtract}
                    disabled={!enabled || savingSettings || loading}
                    onCheckedChange={(checked) => void handleToggle({ auto_extract: checked })}
                  />
                </div>
              </div>

              <form
                onSubmit={(e) => void handleAdd(e)}
                className="mt-4 flex shrink-0 items-center gap-2"
              >
                <Input
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  maxLength={500}
                  disabled={adding}
                  aria-label="新增个人记忆内容"
                  placeholder="添加一条记忆，如：汇报优先给结论并用表格…"
                  className="h-9 flex-1 rounded-xl text-sm"
                />
                <select
                  aria-label="记忆分类"
                  value={draftCategory}
                  onChange={(e) => setDraftCategory(e.target.value as UserMemoryCategory)}
                  disabled={adding}
                  className="border-input bg-background focus-visible:ring-ring h-9 shrink-0 rounded-xl border px-2.5 py-1 text-xs outline-none focus-visible:ring-2"
                >
                  {MEMORY_CATEGORY_OPTIONS.map((cat) => (
                    <option key={cat} value={cat}>
                      {MEMORY_CATEGORY_LABELS[cat]}
                    </option>
                  ))}
                </select>
                <Button
                  type="submit"
                  size="sm"
                  className="h-9 shrink-0 rounded-xl px-3.5"
                  disabled={adding || !draftContent.trim()}
                >
                  {adding ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
                  <span>添加</span>
                </Button>
              </form>

              {memoryError && (
                <p
                  role="alert"
                  className="text-destructive bg-destructive/10 mt-2.5 shrink-0 rounded-lg px-3 py-2 text-xs"
                >
                  {memoryError}
                </p>
              )}

              <div className="mt-4 min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
                {loading && !loadedOnce ? (
                  <div className="space-y-2">
                    <Skeleton className="h-14 w-full rounded-xl" />
                    <Skeleton className="h-14 w-full rounded-xl" />
                  </div>
                ) : memories.length === 0 ? (
                  <div className="border-border/70 bg-muted/15 flex flex-col items-center justify-center rounded-2xl border border-dashed px-4 py-10 text-center">
                    <BrainIcon
                      aria-hidden="true"
                      className="text-muted-foreground/50 mb-2 size-6"
                    />
                    <p className="text-foreground/85 text-sm font-medium">还没有保存个人记忆</p>
                    <p className="text-muted-foreground mt-1 text-xs">
                      可在上方添加，或在对话中说「请记住…」
                    </p>
                  </div>
                ) : (
                  memories.map((item) => {
                    const isEditing = editingId === item.id;
                    return (
                      <div
                        key={item.id}
                        data-slot="eap_memory-item"
                        className="bg-card rounded-lg border px-3.5 py-2.5"
                      >
                        {isEditing ? (
                          <div className="space-y-2">
                            <Textarea
                              value={editingContent}
                              onChange={(e) => setEditingContent(e.target.value)}
                              maxLength={500}
                              rows={2}
                              aria-label="编辑记忆内容"
                              className="min-h-14 text-sm"
                            />
                            <div className="flex items-center justify-between gap-2">
                              <select
                                aria-label="编辑记忆分类"
                                value={editingCategory}
                                onChange={(e) =>
                                  setEditingCategory(e.target.value as UserMemoryCategory)
                                }
                                className="border-input bg-background h-8 rounded-md border px-2 text-xs"
                              >
                                {MEMORY_CATEGORY_OPTIONS.map((cat) => (
                                  <option key={cat} value={cat}>
                                    {MEMORY_CATEGORY_LABELS[cat]}
                                  </option>
                                ))}
                              </select>
                              <div className="flex items-center gap-1.5">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={savingEdit}
                                  onClick={cancelEdit}
                                >
                                  <XIcon />
                                  <span>取消</span>
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={savingEdit || !editingContent.trim()}
                                  onClick={() => void handleSaveEdit(item.id)}
                                >
                                  {savingEdit ? (
                                    <Loader2Icon className="animate-spin" />
                                  ) : (
                                    <CheckIcon />
                                  )}
                                  <span>保存</span>
                                </Button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <p className="text-sm leading-relaxed break-words">{item.content}</p>
                              <div className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                                <Badge variant="secondary" className="h-4.5 px-1.5 text-[10px]">
                                  {MEMORY_CATEGORY_LABELS[item.category]}
                                </Badge>
                                <span>{MEMORY_SOURCE_LABELS[item.source]}</span>
                                {item.updated_at && (
                                  <span>· {formatMemoryDate(item.updated_at)}</span>
                                )}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label="编辑记忆"
                                title="编辑记忆"
                                className="text-muted-foreground hover:text-foreground size-7"
                                onClick={() => startEdit(item)}
                              >
                                <PencilIcon className="size-3.5" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label="删除记忆"
                                title="删除记忆"
                                disabled={deletingId === item.id}
                                className="text-muted-foreground hover:text-destructive size-7"
                                onClick={() => void handleDelete(item.id)}
                              >
                                {deletingId === item.id ? (
                                  <Loader2Icon className="size-3.5 animate-spin" />
                                ) : (
                                  <Trash2Icon className="size-3.5" />
                                )}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <div className="mt-3 flex shrink-0 items-center justify-between border-t pt-3 text-xs">
                <span className="text-muted-foreground">
                  已保存 {memories.length} / {maxItems} 条
                </span>
                {memories.length > 0 &&
                  (confirmClear ? (
                    <div className="flex items-center gap-2">
                      <span className="text-destructive">确认清空全部个人记忆？</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={clearing}
                        onClick={() => setConfirmClear(false)}
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="h-7 px-2.5 text-xs"
                        disabled={clearing}
                        onClick={() => void handleClearAll()}
                      >
                        {clearing ? <Loader2Icon className="animate-spin" /> : null}
                        <span>确认清空</span>
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground hover:text-destructive h-7 px-2 text-xs"
                      onClick={() => setConfirmClear(true)}
                    >
                      <Trash2Icon className="size-3.5" />
                      <span>清空全部</span>
                    </Button>
                  ))}
              </div>
            </div>
          )}

          {effectiveTab === "desktop" && isDesktop && desktop && (
            <div
              data-slot="eap_desktop-settings-panel"
              className="flex flex-1 flex-col gap-5 overflow-y-auto p-6"
            >
              <div>
                <h2 className="text-base font-semibold">桌面端设置</h2>
                <p className="text-muted-foreground mt-1 text-xs">
                  配置 Windows 系统托盘、全局快捷键、原生通知与桌面客户端版本。
                </p>
              </div>

              {desktopPrefs && (
                <>
                  <section className="border-border/80 divide-y rounded-2xl border">
                    <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                      <div className="min-w-0">
                        <h3 className="text-sm font-medium">关闭窗口时最小化到系统托盘</h3>
                        <p className="text-muted-foreground mt-0.5 text-xs">
                          保持企好AI
                          在后台运行，定时任务与本地工作区不断线，点击右下角托盘图标秒开。
                        </p>
                      </div>
                      <Switch
                        aria-label="关闭窗口时最小化到系统托盘"
                        disabled={updatingDesktopPrefs}
                        checked={desktopPrefs.closeToTray}
                        onCheckedChange={(checked) =>
                          void updateDesktopPrefs({ closeToTray: checked })
                        }
                      />
                    </div>

                    <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                      <div className="min-w-0">
                        <h3 className="text-sm font-medium">窗口始终置顶</h3>
                        <p className="text-muted-foreground mt-0.5 text-xs">
                          方便在查看 Excel、ERP 或文档时始终对照企好AI（也可点击顶栏图钉切换）。
                        </p>
                      </div>
                      <Switch
                        aria-label="窗口始终置顶"
                        disabled={updatingDesktopPrefs}
                        checked={desktopPrefs.alwaysOnTop}
                        onCheckedChange={(checked) =>
                          void updateDesktopPrefs({ alwaysOnTop: checked })
                        }
                      />
                    </div>

                    <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                      <div className="min-w-0">
                        <h3 className="text-sm font-medium">任务完成桌面通知</h3>
                        <p className="text-muted-foreground mt-0.5 text-xs">
                          当窗口最小化或切到后台时，回复完成、文档生成或本地文件待确认会弹出系统通知。
                        </p>
                      </div>
                      <Switch
                        aria-label="任务完成桌面通知"
                        disabled={updatingDesktopPrefs}
                        checked={desktopPrefs.notificationsEnabled}
                        onCheckedChange={(checked) =>
                          void updateDesktopPrefs({ notificationsEnabled: checked })
                        }
                      />
                    </div>

                    <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                      <div className="min-w-0">
                        <h3 className="text-sm font-medium">开机自动启动</h3>
                        <p className="text-muted-foreground mt-0.5 text-xs">
                          {desktopPrefs.launchAtLoginSupported
                            ? "登录 Windows 后自动启动企好AI 桌面客户端。"
                            : "仅在安装版桌面客户端中支持配置开机自启。"}
                        </p>
                      </div>
                      <Switch
                        aria-label="开机自动启动"
                        disabled={updatingDesktopPrefs || !desktopPrefs.launchAtLoginSupported}
                        checked={desktopPrefs.launchAtLogin}
                        onCheckedChange={(checked) =>
                          void updateDesktopPrefs({ launchAtLogin: checked })
                        }
                      />
                    </div>
                  </section>

                  <section className="border-border/80 rounded-2xl border p-4">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-medium">全局快捷呼出</h3>
                          {desktopPrefs.globalShortcutEnabled && (
                            <Badge
                              variant={
                                desktopPrefs.shortcutRegistered ? "secondary" : "destructive"
                              }
                              className="text-[11px]"
                            >
                              {desktopPrefs.shortcutRegistered ? "已生效" : "快捷键已被占用"}
                            </Badge>
                          )}
                        </div>
                        <p className="text-muted-foreground mt-0.5 text-xs">
                          在任意软件中按下快捷键，一键将企好AI 拉起至最前并自动聚焦输入框。
                        </p>
                      </div>
                      <Switch
                        aria-label="全局快捷呼出"
                        disabled={updatingDesktopPrefs}
                        checked={desktopPrefs.globalShortcutEnabled}
                        onCheckedChange={(checked) =>
                          void updateDesktopPrefs({ globalShortcutEnabled: checked })
                        }
                      />
                    </div>
                    {desktopPrefs.globalShortcutEnabled &&
                      desktopPrefs.allowedShortcuts.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {desktopPrefs.allowedShortcuts.map((shortcut) => {
                            const selected = desktopPrefs.globalShortcut === shortcut;
                            return (
                              <button
                                key={shortcut}
                                type="button"
                                disabled={updatingDesktopPrefs}
                                onClick={() =>
                                  void updateDesktopPrefs({ globalShortcut: shortcut })
                                }
                                className={cn(
                                  "rounded-lg border px-2.5 py-1.5 font-mono text-xs transition-colors",
                                  selected
                                    ? "border-primary bg-primary-soft/50 text-primary-soft-foreground font-medium"
                                    : "border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground",
                                )}
                              >
                                {formatShortcutDisplay(shortcut)}
                              </button>
                            );
                          })}
                        </div>
                      )}
                  </section>
                </>
              )}

              <section data-slot="eap_desktop-version-section" className="rounded-xl border p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">客户端版本与更新</h3>
                  {desktop.updateState.status?.hasUpdate ? (
                    <Badge className="text-[11px]">
                      发现新版本 v{desktop.updateState.status.latestVersion}
                    </Badge>
                  ) : desktop.updateState.status ? (
                    <Badge variant="secondary" className="text-[11px]">
                      已是最新版本
                    </Badge>
                  ) : null}
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="text-sm font-medium">
                      当前版本：v{desktop.appVersion ?? "0.3.0"}
                      {desktop.updateState.status && (
                        <span className="text-muted-foreground ml-2 text-xs font-normal">
                          服务端最新：v{desktop.updateState.status.latestVersion}
                        </span>
                      )}
                    </p>
                    {desktop.updateState.status?.releaseNotes && (
                      <p className="text-muted-foreground text-xs leading-relaxed">
                        {desktop.updateState.status.releaseNotes}
                      </p>
                    )}
                    {desktop.updateState.error && (
                      <p role="alert" className="text-destructive text-xs">
                        检查更新失败：{desktop.updateState.error}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {desktop.updateState.status?.hasUpdate &&
                      desktop.updateState.status.downloadUrl && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() =>
                            void desktop.openDownloadUrl(desktop.updateState.status!.downloadUrl!)
                          }
                        >
                          <DownloadIcon aria-hidden="true" className="size-3.5" />
                          <span>下载新版安装包</span>
                        </Button>
                      )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={desktop.updateState.checking}
                      onClick={() => void desktop.checkForUpdates()}
                    >
                      {desktop.updateState.checking ? (
                        <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
                      ) : (
                        <RefreshCwIcon aria-hidden="true" className="size-3.5" />
                      )}
                      <span>{desktop.updateState.checking ? "检查中…" : "检查更新"}</span>
                    </Button>
                  </div>
                </div>
              </section>
            </div>
          )}

          {effectiveTab === "project-rules" && isDesktop && (
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-6">
              <div className="shrink-0">
                <h2 className="text-base font-semibold">桌面工作区项目规范</h2>
                <p className="text-muted-foreground mt-1 text-xs">
                  在本地电脑模式下，系统会自动只读加载工作区根目录的 <code>AGENTS.md</code>{" "}
                  并注入对话上下文（不会上传至知识库）。
                </p>
              </div>
              {desktop?.mode === "local" && desktop.folder && desktop.projectRules ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border">
                  <div className="bg-muted/30 flex shrink-0 items-center justify-between gap-2 border-b px-3.5 py-2 text-xs">
                    <span className="flex items-center gap-1.5 font-medium">
                      <FileTextIcon aria-hidden="true" className="size-3.5" />
                      <span>
                        {desktop.folder.name} / {desktop.projectRules.filename}
                      </span>
                    </span>
                    <span className="text-muted-foreground">
                      只读生效 · {desktop.projectRules.bytes} 字节
                      {desktop.projectRules.truncated ? "（已按上限截断）" : ""}
                    </span>
                  </div>
                  <pre className="min-h-0 flex-1 overflow-auto p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap">
                    {desktop.projectRules.content}
                  </pre>
                </div>
              ) : (
                <div className="border-border/70 bg-muted/20 flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed px-6 text-center">
                  <FileTextIcon
                    aria-hidden="true"
                    className="text-muted-foreground/60 mb-2 size-6"
                  />
                  <p className="text-sm font-medium">当前未检测到项目规范文件</p>
                  <p className="text-muted-foreground mt-1 max-w-md text-xs">
                    切换到「本地电脑」模式并在所选目录根路径放置 <code>AGENTS.md</code>{" "}
                    文件后，企好AI 将自动只读加载并在后续对话中遵循该规范。
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
