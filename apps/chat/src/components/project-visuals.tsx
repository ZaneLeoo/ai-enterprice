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
