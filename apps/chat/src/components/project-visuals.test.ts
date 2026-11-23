import { describe, expect, it } from "vitest";
import { FolderIcon, RocketIcon } from "lucide-react";
import type { ProjectColor, ProjectIcon } from "@/api";
import {
  getProjectColorStyle,
  getProjectIcon,
  PROJECT_COLOR_OPTIONS,
  PROJECT_ICON_OPTIONS,
} from "./project-visuals";

describe("project-visuals", () => {
  it("maps every supported project icon and falls back safely", () => {
    for (const option of PROJECT_ICON_OPTIONS) {
      expect(getProjectIcon(option.value)).toBe(option.Icon);
      expect(option.label.length).toBeGreaterThan(0);
    }

    expect(getProjectIcon("rocket")).toBe(RocketIcon);
    expect(getProjectIcon(undefined)).toBe(FolderIcon);
    expect(getProjectIcon(null)).toBe(FolderIcon);
    expect(getProjectIcon("unknown-icon" as ProjectIcon)).toBe(FolderIcon);
  });

  it("maps every supported project color and falls back safely", () => {
    for (const option of PROJECT_COLOR_OPTIONS) {
      const style = getProjectColorStyle(option.value);
      expect(style.value).toBe(option.value);
      expect(style.swatchClass).toBeTruthy();
      expect(style.iconClass).toBeTruthy();
      expect(style.badgeClass).toBeTruthy();
    }

    const defaultColor = PROJECT_COLOR_OPTIONS[0]!;
    expect(getProjectColorStyle(undefined)).toBe(defaultColor);
    expect(getProjectColorStyle(null)).toBe(defaultColor);
    expect(getProjectColorStyle("unknown-color" as ProjectColor)).toBe(defaultColor);
  });
});
