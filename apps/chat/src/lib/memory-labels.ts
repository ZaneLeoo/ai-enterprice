import type { UserMemoryCategory, UserMemorySource } from "@/api";

export const MEMORY_CATEGORY_LABELS: Record<UserMemoryCategory, string> = {
  preference: "工作偏好",
  role: "岗位职责",
  project: "长期项目",
  fact: "个人背景",
  general: "通用记忆",
};

export const MEMORY_CATEGORY_OPTIONS: readonly UserMemoryCategory[] = [
  "preference",
  "role",
  "project",
  "fact",
  "general",
];

export const MEMORY_SOURCE_LABELS: Record<UserMemorySource, string> = {
  manual: "手动添加",
  explicit: "对话记住",
  auto: "自动提炼",
};
