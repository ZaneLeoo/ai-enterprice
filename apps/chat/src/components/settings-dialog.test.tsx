import { expect, it } from "vitest";

import { MEMORY_CATEGORY_LABELS, MEMORY_SOURCE_LABELS } from "@/lib/memory-labels";

it("完整声明个人记忆分类与来源中文标签", () => {
  expect(MEMORY_CATEGORY_LABELS).toEqual({
    preference: "工作偏好",
    role: "岗位职责",
    project: "长期项目",
    fact: "个人背景",
    general: "通用记忆",
  });
  expect(MEMORY_SOURCE_LABELS).toEqual({
    manual: "手动添加",
    explicit: "对话记住",
    auto: "自动提炼",
  });
});
