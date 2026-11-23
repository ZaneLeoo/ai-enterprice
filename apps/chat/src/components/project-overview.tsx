import { useEffect, useRef, useState } from "react";
import {
  FolderMinusIcon,
  Loader2Icon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  TrashIcon,
} from "lucide-react";
import type {
  ChatProject,
  ChatProjectCreate,
  ChatProjectUpdate,
  ProjectColor,
  ProjectIcon,
  Session,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatSessionTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { ProjectIconView } from "./project-icon-view";
import { getProjectColorStyle } from "./project-visuals";

const PROJECT_VISUAL_PRESETS: readonly {
  icon: ProjectIcon;
  color: ProjectColor;
  label: string;
  tabBg: string;
  frontBg: string;
  iconColor: string;
}[] = [
  {
    icon: "folder",
    color: "blue",
    label: "文件夹",
    tabBg: "bg-blue-500/85 dark:bg-blue-500/75",
    frontBg: "bg-gradient-to-b from-blue-400 to-blue-600",
    iconColor: "text-white",
  },
  {
    icon: "code",
    color: "emerald",
    label: "研发技术",
    tabBg: "bg-emerald-500/85 dark:bg-emerald-500/75",
    frontBg: "bg-gradient-to-b from-emerald-400 to-emerald-600",
    iconColor: "text-white",
  },
  {
    icon: "chart",
    color: "violet",
    label: "数据分析",
    tabBg: "bg-violet-500/85 dark:bg-violet-500/75",
    frontBg: "bg-gradient-to-b from-violet-400 to-violet-600",
    iconColor: "text-white",
  },
  {
    icon: "book",
    color: "amber",
    label: "知识文档",
    tabBg: "bg-amber-500/85 dark:bg-amber-500/75",
    frontBg: "bg-gradient-to-b from-amber-400 to-amber-500",
    iconColor: "text-white",
  },
  {
    icon: "briefcase",
    color: "slate",
    label: "业务项目",
    tabBg: "bg-slate-600/85 dark:bg-slate-500/75",
    frontBg: "bg-gradient-to-b from-slate-500 to-slate-700",
    iconColor: "text-white",
  },
  {
    icon: "rocket",
    color: "rose",
    label: "专项推进",
    tabBg: "bg-rose-500/85 dark:bg-rose-500/75",
    frontBg: "bg-gradient-to-b from-rose-400 to-rose-600",
    iconColor: "text-white",
  },
  {
    icon: "shield",
    color: "emerald",
    label: "合规风控",
    tabBg: "bg-teal-500/85 dark:bg-teal-500/75",
    frontBg: "bg-gradient-to-b from-teal-400 to-teal-600",
    iconColor: "text-white",
  },
  {
    icon: "sparkles",
    color: "violet",
    label: "创意策划",
    tabBg: "bg-indigo-500/85 dark:bg-indigo-500/75",
    frontBg: "bg-gradient-to-b from-indigo-400 to-indigo-600",
    iconColor: "text-white",
  },
];

function FolderCardGraphic({
  preset,
  active,
}: {
  preset: (typeof PROJECT_VISUAL_PRESETS)[number];
  active: boolean;
}) {
  return (
    <div className="relative h-[62px] w-[78px] select-none">
      {/* 文件夹后盖与顶耳 */}
      <div
        className={cn(
          "absolute inset-x-0 top-0 h-[52px] rounded-xl transition-colors duration-200",
          active ? preset.tabBg : "bg-foreground/15 dark:bg-foreground/20",
        )}
      >
        <div
          className={cn(
            "absolute -top-1.5 left-2.5 h-3 w-7 rounded-t-md",
            active ? preset.tabBg : "bg-foreground/15 dark:bg-foreground/20",
          )}
        />
      </div>
      {/* 夹层白色内页 */}
      <div
        className={cn(
          "absolute inset-x-2 top-1.5 h-9 rounded-lg bg-white/95 shadow-xs transition-transform duration-200 dark:bg-white/85",
          active && "-translate-y-0.5",
        )}
      />
      {/* 文件夹前盖 */}
      <div
        className={cn(
          "absolute inset-x-0 bottom-0 flex h-[46px] items-center justify-center rounded-xl shadow-sm transition-all duration-200",
          active
            ? preset.frontBg
            : "bg-foreground/[0.08] text-muted-foreground dark:bg-foreground/[0.14]",
        )}
      >
        <ProjectIconView
          icon={preset.icon}
          className={cn("size-5 transition-transform duration-200", active ? preset.iconColor : "")}
        />
      </div>
    </div>
  );
}

export function ProjectCreateView({
  onCreate,
  onCancel,
}: {
  onCreate: (payload: ChatProjectCreate) => Promise<void>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState("");
  const [presetIndex, setPresetIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, []);

  const currentPreset = PROJECT_VISUAL_PRESETS[presetIndex] ?? PROJECT_VISUAL_PRESETS[0]!;
  const hasName = name.trim().length > 0;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const cleanName = name.trim();
    if (!cleanName || saving) return;
    setSaving(true);
    setError("");
    try {
      await onCreate({
        name: cleanName,
        description: "",
        instructions: "",
        icon: currentPreset.icon,
        color: currentPreset.color,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "创建项目失败，请稍后重试。");
      setSaving(false);
    }
  }

  const offsets = [-2, -1, 0, 1, 2] as const;

  return (
    <div
      data-slot="eap_project-create-view"
      className="fade-in animate-in flex h-full min-h-[420px] w-full flex-col items-center justify-center px-6 pb-16 duration-200"
    >
      <div className="flex w-full max-w-[440px] flex-col items-center text-center">
        <h2 className="text-foreground text-[28px] font-medium tracking-tight">新建项目</h2>
        <p className="text-muted-foreground mt-2 text-sm">同一件事，都在这里聊</p>

        {/* Kimi 风格 5 文件夹水平轮播选图标 */}
        <div
          role="radiogroup"
          aria-label="选择项目图标"
          className="relative my-8 flex h-24 w-full items-center justify-center"
        >
          {offsets.map((offset) => {
            const total = PROJECT_VISUAL_PRESETS.length;
            const idx = (presetIndex + offset + total) % total;
            const preset = PROJECT_VISUAL_PRESETS[idx]!;
            const isCenter = offset === 0;
            const translateX =
              offset === -2
                ? "-translate-x-[152px] scale-[0.74] opacity-45 hover:opacity-70"
                : offset === -1
                  ? "-translate-x-[82px] scale-[0.88] opacity-75 hover:opacity-95"
                  : offset === 0
                    ? "translate-x-0 scale-[1.06] opacity-100 z-10"
                    : offset === 1
                      ? "translate-x-[82px] scale-[0.88] opacity-75 hover:opacity-95"
                      : "translate-x-[152px] scale-[0.74] opacity-45 hover:opacity-70";

            const cardButton = (
              <button
                key={`${offset}-${preset.icon}`}
                type="button"
                role="radio"
                aria-checked={isCenter}
                aria-label={isCenter ? `点击切换图标（当前：${preset.label}）` : preset.label}
                onClick={() => {
                  if (isCenter) {
                    setPresetIndex((prev) => (prev + 1) % total);
                  } else {
                    setPresetIndex(idx);
                  }
                }}
                className={cn(
                  "absolute flex cursor-pointer items-center justify-center rounded-2xl p-1.5 transition-all duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none focus-visible:ring-2",
                  translateX,
                )}
              >
                <FolderCardGraphic preset={preset} active={isCenter} />
              </button>
            );

            if (!isCenter) return cardButton;
            return (
              <Tooltip key={`${offset}-${preset.icon}`}>
                <TooltipTrigger asChild>{cardButton}</TooltipTrigger>
                <TooltipContent side="top" className="text-xs">
                  点击切换图标
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>

        {/* 单行 400px 圆角输入框 + 渐进式出现「创建」按钮 */}
        <form onSubmit={(e) => void handleSubmit(e)} className="w-full max-w-[400px]">
          <div className="border-border bg-card focus-within:border-foreground/35 flex h-[50px] w-full items-center gap-2 rounded-[16px] border px-4 shadow-[0_2px_10px_rgba(15,23,42,0.04)] transition-all">
            <input
              ref={inputRef}
              value={name}
              maxLength={60}
              disabled={saving}
              aria-label="项目名称"
              placeholder="取个名字"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && onCancel) {
                  e.preventDefault();
                  onCancel();
                }
              }}
              className="placeholder:text-muted-foreground/70 text-foreground min-w-0 flex-1 bg-transparent text-[15px] outline-none"
            />
            {hasName && (
              <button
                type="submit"
                disabled={saving}
                aria-label="创建项目"
                className="fade-in zoom-in-95 animate-in bg-foreground text-background hover:bg-foreground/90 inline-flex h-[34px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[10px] px-4 text-[13px] font-medium transition-all duration-150 disabled:opacity-50"
              >
                {saving && <Loader2Icon className="size-3.5 animate-spin" />}
                <span>创建</span>
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="text-destructive mt-2 text-xs">
              {error}
            </p>
          )}
        </form>
      </div>
    </div>
  );
}

export function ProjectOverviewWelcome({
  project,
  onUpdateProject,
  onDeleteProject,
}: {
  project: ChatProject;
  onUpdateProject: (payload: ChatProjectUpdate) => Promise<void>;
  onDeleteProject: () => void;
}) {
  const colorStyle = getProjectColorStyle(project.color);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameVal, setRenameVal] = useState(project.name);
  const [menuOpen, setMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function startRenaming() {
    setRenameVal(project.name);
    setIsRenaming(true);
  }

  useEffect(() => {
    if (isRenaming) {
      inputRef.current?.select();
    }
  }, [isRenaming]);

  async function commitRename() {
    const clean = renameVal.trim();
    setIsRenaming(false);
    if (!clean || clean === project.name) {
      setRenameVal(project.name);
      return;
    }
    await onUpdateProject({ name: clean });
  }

  function handleCycleVisual() {
    const currentIdx = PROJECT_VISUAL_PRESETS.findIndex(
      (p) => p.icon === project.icon && p.color === project.color,
    );
    const nextPreset =
      PROJECT_VISUAL_PRESETS[(currentIdx + 1) % PROJECT_VISUAL_PRESETS.length] ??
      PROJECT_VISUAL_PRESETS[0]!;
    void onUpdateProject({
      icon: nextPreset.icon,
      color: nextPreset.color,
    });
  }

  return (
    <div
      data-slot="eap_project-overview-header"
      className="fade-in slide-in-from-bottom-1 animate-in fill-mode-both mb-5 flex flex-col gap-3 px-1 duration-200"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="点击切换项目图标"
                onClick={handleCycleVisual}
                className={cn(
                  "flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-2xl transition-transform hover:scale-105 active:scale-95",
                  colorStyle.badgeClass,
                )}
              >
                <ProjectIconView icon={project.icon} className="size-6" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" className="text-xs">
              点击切换图标
            </TooltipContent>
          </Tooltip>

          <div className="min-w-0 flex-1">
            {isRenaming ? (
              <Input
                ref={inputRef}
                autoFocus
                aria-label="项目名称"
                value={renameVal}
                maxLength={60}
                onChange={(e) => setRenameVal(e.target.value)}
                onBlur={() => void commitRename()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commitRename();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setRenameVal(project.name);
                    setIsRenaming(false);
                  }
                }}
                className="h-9 max-w-sm text-xl font-semibold"
              />
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={startRenaming}
                    className="hover:bg-foreground/[0.04] -mx-2 truncate rounded-xl px-2 py-1 text-left text-2xl font-semibold tracking-tight transition-colors"
                  >
                    {project.name}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" className="text-xs">
                  点击修改名称
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>

        <Popover open={menuOpen} onOpenChange={setMenuOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="项目更多操作"
              className="text-muted-foreground hover:text-foreground size-8 rounded-lg"
            >
              <MoreHorizontalIcon className="size-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={6} className="w-36 rounded-xl p-1.5">
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                startRenaming();
              }}
              className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
            >
              <PencilIcon className="size-3.5 shrink-0" />
              <span>重命名</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onDeleteProject();
              }}
              className="text-destructive hover:bg-destructive/10 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
            >
              <TrashIcon className="size-3.5 shrink-0" />
              <span>删除项目</span>
            </button>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}

export function ProjectOverviewSessions({
  project,
  sessions,
  onSelectSession,
  onTogglePin,
  onRemoveFromProject,
}: {
  project: ChatProject;
  sessions: Session[];
  onSelectSession: (sessionId: string) => void;
  onTogglePin: (sessionId: string, pinned: boolean) => Promise<void>;
  onRemoveFromProject: (sessionId: string) => Promise<void>;
}) {
  const projectSessions = sessions
    .filter((item) => item.status !== "archived" && item.project_id === project.id)
    .sort((a, b) => {
      const pinA = a.pinned_at ? new Date(a.pinned_at).getTime() : 0;
      const pinB = b.pinned_at ? new Date(b.pinned_at).getTime() : 0;
      if (pinA !== pinB) return pinB - pinA;
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
    });

  return (
    <section
      data-slot="eap_project-overview-sessions"
      aria-label={`${project.name} 项目对话列表`}
      className="mt-3 flex flex-col gap-2 px-1"
    >
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground text-xs font-medium">
          项目内对话（{projectSessions.length}）
        </span>
      </div>

      {projectSessions.length === 0 ? (
        <div className="text-muted-foreground flex flex-col items-center justify-center gap-2 py-10 text-center">
          <MessagesSquareIcon className="text-muted-foreground/35 size-9 stroke-[1.5]" />
          <p className="text-foreground/75 text-sm font-medium">同一件事，都在这里聊</p>
          <p className="text-muted-foreground text-xs">
            在上方输入框发一条消息，即可在「{project.name}」中开始新对话
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          {projectSessions.map((session) => {
            const isPinned = Boolean(session.pinned_at);
            return (
              <div
                key={session.id}
                className="group/row hover:bg-foreground/[0.04] flex items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 transition-colors"
              >
                <button
                  type="button"
                  onClick={() => onSelectSession(session.id)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none"
                >
                  {isPinned && <PinIcon className="text-primary size-3.5 shrink-0" />}
                  <span className="text-foreground/90 min-w-0 flex-1 truncate text-[14px] font-normal">
                    {session.title || "新对话"}
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <span className="text-muted-foreground me-1 text-xs tabular-nums">
                    {formatSessionTime(new Date(session.updated_at))}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
                    title={isPinned ? "取消置顶" : "置顶会话"}
                    aria-label={isPinned ? `取消置顶 ${session.title}` : `置顶 ${session.title}`}
                    onClick={() => void onTogglePin(session.id, !isPinned)}
                  >
                    {isPinned ? (
                      <PinOffIcon className="size-3.5" />
                    ) : (
                      <PinIcon className="size-3.5" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
                    title="移出项目"
                    aria-label={`将 ${session.title} 移出项目`}
                    onClick={() => void onRemoveFromProject(session.id)}
                  >
                    <FolderMinusIcon className="size-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
