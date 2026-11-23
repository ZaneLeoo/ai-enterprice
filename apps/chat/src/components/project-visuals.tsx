import {
  BarChart3Icon,
  BookOpenIcon,
  BriefcaseIcon,
  Code2Icon,
  FolderIcon,
  RocketIcon,
  ShieldCheckIcon,
  SparklesIcon,
  type LucideIcon,
} from "lucide-react";
import type { ProjectColor, ProjectIcon } from "@/api";

export const PROJECT_ICON_OPTIONS: readonly {
  value: ProjectIcon;
  label: string;
  Icon: LucideIcon;
}[] = [
  { value: "folder", label: "文件夹", Icon: FolderIcon },
  { value: "briefcase", label: "业务项目", Icon: BriefcaseIcon },
  { value: "code", label: "研发技术", Icon: Code2Icon },
  { value: "chart", label: "数据分析", Icon: BarChart3Icon },
  { value: "book", label: "知识文档", Icon: BookOpenIcon },
  { value: "rocket", label: "专项推进", Icon: RocketIcon },
  { value: "shield", label: "合规风控", Icon: ShieldCheckIcon },
  { value: "sparkles", label: "创意策划", Icon: SparklesIcon },
];

export const PROJECT_COLOR_OPTIONS: readonly {
  value: ProjectColor;
  label: string;
  swatchClass: string;
  iconClass: string;
  badgeClass: string;
}[] = [
  {
    value: "blue",
    label: "商务蓝",
    swatchClass: "bg-blue-500",
    iconClass: "text-blue-600 dark:text-blue-400",
    badgeClass: "bg-blue-500/12 text-blue-600 dark:bg-blue-400/15 dark:text-blue-300",
  },
  {
    value: "emerald",
    label: "翠绿",
    swatchClass: "bg-emerald-500",
    iconClass: "text-emerald-600 dark:text-emerald-400",
    badgeClass: "bg-emerald-500/12 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-300",
  },
  {
    value: "amber",
    label: "琥珀",
    swatchClass: "bg-amber-500",
    iconClass: "text-amber-600 dark:text-amber-400",
    badgeClass: "bg-amber-500/12 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300",
  },
  {
    value: "violet",
    label: "紫罗兰",
    swatchClass: "bg-violet-500",
    iconClass: "text-violet-600 dark:text-violet-400",
    badgeClass: "bg-violet-500/12 text-violet-600 dark:bg-violet-400/15 dark:text-violet-300",
  },
  {
    value: "rose",
    label: "玫红",
    swatchClass: "bg-rose-500",
    iconClass: "text-rose-600 dark:text-rose-400",
    badgeClass: "bg-rose-500/12 text-rose-600 dark:bg-rose-400/15 dark:text-rose-300",
  },
  {
    value: "slate",
    label: "石墨灰",
    swatchClass: "bg-slate-500",
    iconClass: "text-slate-600 dark:text-slate-400",
    badgeClass: "bg-slate-500/12 text-slate-600 dark:bg-slate-400/15 dark:text-slate-300",
  },
];

export function getProjectIcon(icon?: ProjectIcon | null): LucideIcon {
  return PROJECT_ICON_OPTIONS.find((item) => item.value === icon)?.Icon ?? FolderIcon;
}

export function getProjectColorStyle(color?: ProjectColor | null) {
  return PROJECT_COLOR_OPTIONS.find((item) => item.value === color) ?? PROJECT_COLOR_OPTIONS[0]!;
}

/**
 * Kimi 风格「新建项目」6 档轮播预设（含中央默认空白 '+' 档与 5 个自动填词预设档）。
 * 排列顺序使「个人生活（牛角包）」居中时，左右恰好对应：[内容创作, 学习研究, 个人生活, 工作项目, 代码开发]。
 */
export const KIMI_CREATE_CAROUSEL_PRESETS: readonly {
  id: string;
  icon: ProjectIcon;
  color: ProjectColor;
  label: string;
  presetName: string;
  isBlankPlus?: boolean;
}[] = [
  {
    id: "plus",
    icon: "folder",
    color: "blue",
    label: "空白项目",
    presetName: "",
    isBlankPlus: true,
  },
  {
    id: "write",
    icon: "write" as ProjectIcon,
    color: "amber",
    label: "内容创作",
    presetName: "内容创作",
  },
  {
    id: "book",
    icon: "book",
    color: "blue",
    label: "学习研究",
    presetName: "学习研究",
  },
  {
    id: "croissant",
    icon: "croissant" as ProjectIcon,
    color: "amber",
    label: "个人生活",
    presetName: "个人生活",
  },
  {
    id: "computer",
    icon: "briefcase",
    color: "slate",
    label: "工作项目",
    presetName: "工作项目",
  },
  {
    id: "code",
    icon: "code",
    color: "emerald",
    label: "代码开发",
    presetName: "代码开发",
  },
];

/**
 * Kimi 风格项目图标选择面板全量贴纸清单（8 列 × 4 行 = 32 项，首项为「清除贴纸 / 默认文件夹」）。
 */
export const KIMI_STICKER_PICKER_OPTIONS: readonly {
  icon: ProjectIcon;
  color: ProjectColor;
  label: string;
}[] = [
  { icon: "folder", color: "blue", label: "默认文件夹" },
  { icon: "code", color: "emerald", label: "代码开发" },
  { icon: "briefcase", color: "slate", label: "工作项目" },
  { icon: "write" as ProjectIcon, color: "amber", label: "内容创作" },
  { icon: "book", color: "blue", label: "学习研究" },
  { icon: "croissant" as ProjectIcon, color: "amber", label: "个人生活" },
  { icon: "chart", color: "violet", label: "数据分析" },
  { icon: "rocket", color: "rose", label: "专项推进" },
  { icon: "shield", color: "blue", label: "合规风控" },
  { icon: "sparkles", color: "violet", label: "创意策划" },
  { icon: "robot" as ProjectIcon, color: "blue", label: "智能助手" },
  { icon: "coin" as ProjectIcon, color: "amber", label: "财务预算" },
  { icon: "herb" as ProjectIcon, color: "emerald", label: "绿色生态" },
  { icon: "graduation" as ProjectIcon, color: "slate", label: "培训课程" },
  { icon: "lab" as ProjectIcon, color: "blue", label: "实验调研" },
  { icon: "joystick" as ProjectIcon, color: "rose", label: "互动体验" },
  { icon: "search" as ProjectIcon, color: "blue", label: "深度检索" },
  { icon: "verified" as ProjectIcon, color: "blue", label: "质量认证" },
  { icon: "money" as ProjectIcon, color: "amber", label: "营收增长" },
  { icon: "rainbow" as ProjectIcon, color: "rose", label: "多元灵感" },
  { icon: "news" as ProjectIcon, color: "slate", label: "资讯动态" },
  { icon: "lightning" as ProjectIcon, color: "amber", label: "敏捷冲刺" },
  { icon: "trophy" as ProjectIcon, color: "amber", label: "重点攻坚" },
  { icon: "target" as ProjectIcon, color: "rose", label: "核心目标" },
  { icon: "heart" as ProjectIcon, color: "rose", label: "客户关怀" },
  { icon: "globe" as ProjectIcon, color: "blue", label: "海外业务" },
  { icon: "camera" as ProjectIcon, color: "slate", label: "视觉影像" },
  { icon: "music" as ProjectIcon, color: "violet", label: "音频播客" },
  { icon: "coffee" as ProjectIcon, color: "amber", label: "日常随笔" },
  { icon: "lightbulb" as ProjectIcon, color: "amber", label: "产品点子" },
  { icon: "terminal" as ProjectIcon, color: "emerald", label: "脚本运维" },
  { icon: "computer" as ProjectIcon, color: "slate", label: "办公系统" },
];
