import { useEffect, useRef, useState } from "react";
import {
  BanIcon,
  FolderMinusIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  TrashIcon,
} from "lucide-react";
import type { ChatProject, ChatProjectCreate, ChatProjectUpdate, Session } from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatSessionTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { KimiFolderCardGraphic, ProjectStickerSvg } from "./project-stickers";
import { KIMI_CREATE_CAROUSEL_PRESETS, KIMI_STICKER_PICKER_OPTIONS } from "./project-visuals";

const PRESET_NAMES_SET = new Set(
  KIMI_CREATE_CAROUSEL_PRESETS.map((p) => p.presetName).filter(Boolean),
);

/**
 * 计算环形轮播中第 itemIdx 项相对于当前居中 activeIdx 的有符号最短偏移（-2, -1, 0, +1, +2, +3）。
 */
function getCircularOffset(itemIdx: number, activeIdx: number, total: number): number {
  let diff = (itemIdx - activeIdx) % total;
  if (diff < 0) diff += total;
  if (diff > Math.floor(total / 2)) diff -= total;
  return diff;
}

export function ProjectCreateView({
  onCreate,
  onCancel,
}: {
  onCreate: (payload: ChatProjectCreate) => Promise<void>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, []);

  const total = KIMI_CREATE_CAROUSEL_PRESETS.length;
  const currentPreset =
    KIMI_CREATE_CAROUSEL_PRESETS[activeIndex] ?? KIMI_CREATE_CAROUSEL_PRESETS[0]!;
  const hasName = name.trim().length > 0;

  function selectCarouselPreset(nextIndex: number) {
    const normalized = ((nextIndex % total) + total) % total;
    const nextPreset = KIMI_CREATE_CAROUSEL_PRESETS[normalized] ?? KIMI_CREATE_CAROUSEL_PRESETS[0]!;
    setActiveIndex(normalized);
    setName((prev) => {
      const trimmed = prev.trim();
      if (!trimmed || PRESET_NAMES_SET.has(trimmed)) {
        return nextPreset.presetName;
      }
      return prev;
    });
  }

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

  return (
    <div
      data-slot="eap_project-create-view"
      className="fade-in animate-in flex h-full min-h-[440px] w-full flex-col items-center justify-center px-6 pb-16 duration-200"
    >
      <div className="flex w-full max-w-[680px] flex-col items-center text-center">
        <h2 className="text-foreground text-[28px] leading-8 font-medium tracking-tight">
          新建项目
        </h2>
        <p className="text-muted-foreground mt-3 text-[14px] leading-6">同一件事，都在这里聊</p>

        {/* Kimi 1:1 扇形 5 卡片白底文件夹轮播舞台（680×140） */}
        <div
          role="radiogroup"
          aria-label="选择项目图标"
          className="relative my-11 flex h-[142px] w-full max-w-[680px] items-center justify-center overflow-visible"
        >
          {KIMI_CREATE_CAROUSEL_PRESETS.map((preset, idx) => {
            const rel = getCircularOffset(idx, activeIndex, total);
            const isCenter = rel === 0;
            const isHidden = Math.abs(rel) > 2;

            // Kimi 原版扇形几何参数：中心 160×139，次侧 scale(0.5625) ±175px ±4deg，外侧 scale(0.394) ±301px ±5.5deg
            const transformStyle =
              rel === 0
                ? "translate3d(0px, 0px, 0) scale(1) rotate(0deg)"
                : rel === -1
                  ? "translate3d(-172px, 6px, 0) scale(0.5625) rotate(-4deg)"
                  : rel === 1
                    ? "translate3d(172px, 6px, 0) scale(0.5625) rotate(4deg)"
                    : rel === -2
                      ? "translate3d(-296px, 14px, 0) scale(0.394) rotate(-5.5deg)"
                      : rel === 2
                        ? "translate3d(296px, 14px, 0) scale(0.394) rotate(5.5deg)"
                        : "translate3d(380px, 22px, 0) scale(0.3) rotate(7deg)";

            const opacityValue =
              rel === 0 ? 1 : Math.abs(rel) === 1 ? 0.86 : Math.abs(rel) === 2 ? 0.52 : 0;

            const zIndexValue =
              rel === 0 ? 10 : Math.abs(rel) === 1 ? 5 : Math.abs(rel) === 2 ? 2 : 0;

            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={isCenter}
                aria-label={preset.label}
                tabIndex={isHidden ? -1 : 0}
                onClick={() => {
                  if (isCenter) {
                    selectCarouselPreset(activeIndex + 1);
                  } else {
                    selectCarouselPreset(idx);
                  }
                }}
                style={{
                  transform: transformStyle,
                  opacity: opacityValue,
                  zIndex: zIndexValue,
                }}
                className={cn(
                  "absolute flex cursor-pointer items-center justify-center rounded-2xl transition-[transform,opacity] duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none focus-visible:ring-2",
                  isHidden && "pointer-events-none",
                )}
              >
                <KimiFolderCardGraphic
                  icon={preset.icon}
                  isBlankPlus={preset.isBlankPlus}
                  className="w-[160px]"
                />
              </button>
            );
          })}
        </div>

        {/* Kimi 1:1 无外框柔和浅灰胶囊输入栏（424×40）+ 纯黑「创建」按钮（62×32） */}
        <form onSubmit={(e) => void handleSubmit(e)} className="w-full max-w-[424px]">
          <div className="bg-[#F4F4F5] dark:bg-[#232429] flex h-[40px] w-full items-center gap-2 rounded-[10px] py-1 ps-3.5 pe-1 transition-colors">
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
              className="placeholder:text-[#9CA3AF] text-foreground min-w-0 flex-1 bg-transparent text-[14px] leading-8 outline-none"
            />
            {hasName && (
              <button
                type="submit"
                disabled={saving}
                aria-label="创建项目"
                className="fade-in zoom-in-95 animate-in inline-flex h-[32px] min-w-[62px] shrink-0 cursor-pointer items-center justify-center gap-1 rounded-[8px] bg-[#1A1A1A] px-3 text-[13px] font-medium text-white transition-all duration-150 hover:bg-[#2E2E2E] disabled:opacity-50 dark:bg-[#F4F4F5] dark:text-[#141417] dark:hover:bg-white"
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

/**
 * Kimi 风格「指令」卡片内的极简双指令条示意插画
 */
function InstructionsCardIllustration() {
  return (
    <svg
      viewBox="0 0 132 42"
      fill="none"
      aria-hidden="true"
      className="h-[38px] w-[124px] select-none"
    >
      {/* 左侧示意小卡 */}
      <g transform="rotate(-3 34 21)">
        <rect
          x="4"
          y="7"
          width="56"
          height="28"
          rx="6"
          className="fill-[#F6F7F9] stroke-[#E6E8EE] dark:fill-[#25262C] dark:stroke-[#363842]"
          strokeWidth="1.2"
        />
        <path
          d="M12 16L15 18.5L12 21"
          className="stroke-[#C2C6D0] dark:stroke-[#5E6270]"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect
          x="20"
          y="15"
          width="28"
          height="2.6"
          rx="1.3"
          className="fill-[#E2E4EC] dark:fill-[#3A3C46]"
        />
        <rect
          x="20"
          y="21"
          width="22"
          height="2.6"
          rx="1.3"
          className="fill-[#ECEEF3] dark:fill-[#32343D]"
        />
      </g>
      {/* 右侧示意小卡 + 铅笔 */}
      <g transform="rotate(2 92 21)">
        <rect
          x="62"
          y="6"
          width="60"
          height="29"
          rx="6"
          className="fill-white stroke-[#E2E4EC] dark:fill-[#2A2B32] dark:stroke-[#3C3E48]"
          strokeWidth="1.2"
        />
        <rect
          x="70"
          y="14"
          width="32"
          height="2.6"
          rx="1.3"
          className="fill-[#DFE2EA] dark:fill-[#3E404C]"
        />
        <rect
          x="70"
          y="20"
          width="26"
          height="2.6"
          rx="1.3"
          className="fill-[#E8EAF0] dark:fill-[#353742]"
        />
        <rect
          x="70"
          y="26"
          width="18"
          height="2.4"
          rx="1.2"
          className="fill-[#EFEFF4] dark:fill-[#2F313A]"
        />
        <path
          d="M111 17L117 11L120 14L114 20L110 21L111 17Z"
          className="fill-[#D5D9E2] dark:fill-[#545866]"
        />
      </g>
    </svg>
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
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameVal, setRenameVal] = useState(project.name);
  const [menuOpen, setMenuOpen] = useState(false);
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState(project.instructions ?? "");
  const [savingInstructions, setSavingInstructions] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const hasInstructions = Boolean(project.instructions?.trim());

  useEffect(() => {
    if (isRenaming) {
      inputRef.current?.select();
    }
  }, [isRenaming]);

  function startRenaming() {
    setRenameVal(project.name);
    setIsRenaming(true);
  }

  async function commitRename() {
    const clean = renameVal.trim();
    setIsRenaming(false);
    if (!clean || clean === project.name) {
      setRenameVal(project.name);
      return;
    }
    await onUpdateProject({ name: clean });
  }

  function openInstructionsModal() {
    setInstructionsDraft(project.instructions ?? "");
    setInstructionsOpen(true);
  }

  async function handleSaveInstructions(event: React.FormEvent) {
    event.preventDefault();
    setSavingInstructions(true);
    try {
      await onUpdateProject({ instructions: instructionsDraft.trim() });
      setInstructionsOpen(false);
    } finally {
      setSavingInstructions(false);
    }
  }

  return (
    <div
      data-slot="eap_project-overview-header"
      className="fade-in slide-in-from-bottom-1 animate-in fill-mode-both mb-4 flex flex-col gap-5 pt-2 duration-200"
    >
      <div className="flex flex-col justify-between gap-5 md:flex-row md:items-start">
        {/* 左侧：Kimi 白底文件夹封面（点击弹出 8×4 彩色贴纸面板） + 下方项目大标题 + 更多菜单 */}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <Popover open={iconPickerOpen} onOpenChange={setIconPickerOpen}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-label="点击切换项目图标"
                      className="group/cover cursor-pointer rounded-2xl transition-transform duration-150 hover:scale-[1.03] active:scale-[0.98] outline-none focus-visible:ring-2"
                    >
                      <KimiFolderCardGraphic icon={project.icon} className="w-[82px]" />
                    </button>
                  </PopoverTrigger>
                </TooltipTrigger>
                <TooltipContent side="top" className="text-xs">
                  点击更换图标
                </TooltipContent>
              </Tooltip>

              <PopoverContent
                align="start"
                sideOffset={8}
                data-slot="eap_project-sticker-picker"
                className="w-[348px] rounded-2xl p-3.5 shadow-lg"
              >
                <div
                  role="radiogroup"
                  aria-label="选择项目图标"
                  className="grid grid-cols-8 gap-1.5"
                >
                  {KIMI_STICKER_PICKER_OPTIONS.map((item) => {
                    const isDefaultClear = item.icon === "folder";
                    const selected = (project.icon ?? "folder") === item.icon;
                    return (
                      <Tooltip key={item.icon}>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            aria-label={item.label}
                            onClick={() => {
                              setIconPickerOpen(false);
                              void onUpdateProject({ icon: item.icon, color: item.color });
                            }}
                            className={cn(
                              "hover:bg-foreground/[0.06] flex size-9 cursor-pointer items-center justify-center rounded-xl transition-colors",
                              selected && "bg-foreground/[0.09] ring-foreground/20 ring-1",
                            )}
                          >
                            {isDefaultClear ? (
                              <BanIcon className="text-muted-foreground size-4.5 stroke-[1.6]" />
                            ) : (
                              <ProjectStickerSvg icon={item.icon} className="size-5.5" />
                            )}
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="top" className="text-xs">
                          {item.label}
                        </TooltipContent>
                      </Tooltip>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>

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
              <PopoverContent align="end" sideOffset={6} className="w-40 rounded-xl p-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    startRenaming();
                  }}
                  className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
                >
                  <PencilIcon className="size-3.5 shrink-0" />
                  <span>编辑项目标题</span>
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

          {/* 文件夹正下方的项目标题（支持直接点击原位内联编辑） */}
          <div className="min-w-0">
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
                className="h-9 max-w-sm text-[22px] font-semibold"
              />
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={startRenaming}
                    className="hover:bg-foreground/[0.04] -mx-2 max-w-full truncate rounded-xl px-2 py-0.5 text-left text-[22px] leading-8 font-semibold tracking-tight transition-colors"
                  >
                    {project.name}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="text-xs">
                  点击编辑项目标题
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>

        {/* 右侧：Kimi 风格「指令」卡片（文案将 Kimi 替换为 AI） */}
        <button
          type="button"
          data-slot="eap_project-instructions-bar"
          onClick={openInstructionsModal}
          className="border-border/80 bg-card hover:border-foreground/20 group/inst flex w-full shrink-0 cursor-pointer flex-col justify-between gap-2.5 rounded-2xl border p-4 text-left transition-all md:w-[320px]"
        >
          <div className="flex w-full items-center justify-between gap-2">
            <span className="text-foreground text-[13.5px] font-medium">指令</span>
            <span className="text-muted-foreground group-hover/inst:text-foreground flex size-6 items-center justify-center rounded-md transition-colors">
              {hasInstructions ? (
                <PencilIcon className="size-3.5" />
              ) : (
                <PlusIcon className="size-4" />
              )}
            </span>
          </div>

          {hasInstructions ? (
            <p className="text-muted-foreground line-clamp-3 text-[12.5px] leading-relaxed">
              {(project.instructions ?? "").trim()}
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <InstructionsCardIllustration />
              <p className="text-muted-foreground text-[12px] leading-5">
                添加指令，让 AI 按照你的偏好回答
              </p>
            </div>
          )}
        </button>
      </div>

      {/* 独立轻量的「项目指令」编辑弹窗 */}
      <Dialog open={instructionsOpen} onOpenChange={setInstructionsOpen}>
        <DialogContent data-slot="eap_project-instructions-dialog" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>项目指令</DialogTitle>
            <DialogDescription>
              添加指令，让 AI 在「{project.name}」的所有对话中按照你的偏好回答。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleSaveInstructions(e)} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <textarea
                aria-label="项目专属指令"
                value={instructionsDraft}
                maxLength={8000}
                rows={5}
                autoFocus
                placeholder="例如：“先给结论，再展开分析；所有金额统一以万元保留两位小数。”"
                onChange={(e) => setInstructionsDraft(e.target.value)}
                className="border-input bg-background placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-ring/40 w-full resize-y rounded-xl border px-3.5 py-2.5 text-sm leading-relaxed outline-none focus-visible:ring-2"
              />
              <div className="flex justify-end">
                <span className="text-muted-foreground text-[11px] tabular-nums">
                  {instructionsDraft.length} / 8000
                </span>
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={savingInstructions}
                onClick={() => setInstructionsOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={savingInstructions}>
                {savingInstructions && <Loader2Icon className="size-3.5 animate-spin" />}
                保存
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Kimi 风格空状态双聊天气泡线稿插画
 */
function EmptyProjectBubblesIllustration() {
  return (
    <svg
      viewBox="0 0 88 72"
      fill="none"
      aria-hidden="true"
      className="h-[64px] w-[78px] select-none"
    >
      {/* 后方小气泡 */}
      <path
        d="M36 26H68C72.4 26 76 29.6 76 34V50C76 54.4 72.4 58 68 58H62L55 64V58H36C31.6 58 28 54.4 28 50V34C28 29.6 31.6 26 36 26Z"
        className="fill-[#F5F6F8] stroke-[#D5D8E0] dark:fill-[#222329] dark:stroke-[#3C3E4A]"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      {/* 前方主气泡 */}
      <path
        d="M20 12H56C60.4 12 64 15.6 64 20V38C64 42.4 60.4 46 56 46H37L28 53V46H20C15.6 46 12 42.4 12 38V20C12 15.6 15.6 12 20 12Z"
        className="fill-[#F8F9FB] stroke-[#C8CCD6] dark:fill-[#282A32] dark:stroke-[#484B58]"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <circle cx="28" cy="29" r="2.2" className="fill-[#C8CCD6] dark:fill-[#545868]" />
      <circle cx="38" cy="29" r="2.2" className="fill-[#C8CCD6] dark:fill-[#545868]" />
      <circle cx="48" cy="29" r="2.2" className="fill-[#C8CCD6] dark:fill-[#545868]" />
    </svg>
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
      className="flex flex-1 flex-col gap-2 px-1"
    >
      {projectSessions.length === 0 ? (
        <div className="my-auto flex flex-col items-center justify-center gap-3 py-12 text-center">
          <span className="sr-only">项目内对话（0）</span>
          <EmptyProjectBubblesIllustration />
          <div className="text-muted-foreground space-y-1 text-[13px] leading-5">
            <p>项目里的对话，共享同一份背景</p>
            <p>让 AI 越来越懂你</p>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between pt-2">
            <span className="text-muted-foreground text-xs font-medium">
              项目内对话（{projectSessions.length}）
            </span>
          </div>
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
        </>
      )}
    </section>
  );
}
