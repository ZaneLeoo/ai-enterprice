import { createElement, useEffect, useMemo, useState, type ComponentType } from "react";
import { Button, Empty, Flex, Input, Popover, Spin, Tooltip, Typography } from "antd";
import {
  BookOpenText,
  Calculator,
  ChartColumn,
  ClipboardList,
  Clock,
  CodeXml,
  Cpu,
  Database,
  FileCode,
  FileSearch,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Globe,
  ListTodo,
  MessageCircleQuestion,
  Plug,
  Presentation,
  RotateCcw,
  Search,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";
import { McpLogo } from "./ProviderLogos";
import type { Tool } from "./catalog";

type IconComp = ComponentType<{ size?: number; strokeWidth?: number }>;

const RECOMMENDED_ICON_NAMES = [
  "Search",
  "Globe",
  "BookOpenText",
  "CodeXml",
  "ChartColumn",
  "FileText",
  "FileSpreadsheet",
  "Presentation",
  "FolderOpen",
  "FileSearch",
  "FileCode",
  "ListTodo",
  "MessageCircleQuestion",
  "Calculator",
  "Clock",
  "ClipboardList",
  "Database",
  "Terminal",
  "Cpu",
  "Plug",
  "Sparkles",
  "Wrench",
] as const;

const SYNC_ICONS: Record<string, IconComp> = {
  Search,
  Globe,
  BookOpenText,
  CodeXml,
  ChartColumn,
  FileText,
  FileSpreadsheet,
  Presentation,
  FolderOpen,
  FileSearch,
  FileCode,
  ListTodo,
  MessageCircleQuestion,
  Calculator,
  Clock,
  ClipboardList,
  Database,
  Terminal,
  Cpu,
  Plug,
  Sparkles,
  Wrench,
};

const BUILTIN_DEFAULT_ICONS: Record<string, string> = {
  calculator: "Calculator",
  get_current_time: "Clock",
  present: "ChartColumn",
  web_search: "Search",
  web_fetch: "Globe",
  create_document: "FileText",
  create_spreadsheet: "FileSpreadsheet",
  create_presentation: "Presentation",
  run_python: "CodeXml",
  ask_user_question: "MessageCircleQuestion",
  write_todos: "ListTodo",
  local_workspace: "FolderOpen",
  get_work_order: "ClipboardList",
  search_knowledge: "BookOpenText",
};

let cachedFullIcons: Record<string, IconComp> | null = null;
let cachedAllIconNames: string[] | null = null;
let fullIconsPromise: Promise<Record<string, IconComp>> | null = null;

function loadFullLucideIcons(): Promise<Record<string, IconComp>> {
  fullIconsPromise ??= import("lucide-react").then((mod) => {
    const raw = (mod as unknown as { icons?: Record<string, IconComp> }).icons ?? {};
    cachedFullIcons = raw;
    const recommendedSet = new Set<string>(RECOMMENDED_ICON_NAMES);
    const rest = Object.keys(raw)
      .filter((name) => !recommendedSet.has(name))
      .sort((a, b) => a.localeCompare(b));
    cachedAllIconNames = [...RECOMMENDED_ICON_NAMES.filter((n) => n in raw), ...rest];
    return raw;
  });
  return fullIconsPromise;
}

function resolveToolDefaultIconName(tool: Pick<Tool, "name" | "source" | "icon">): string | null {
  const explicit = tool.icon?.trim();
  if (explicit) {
    return explicit.endsWith("Icon") && explicit.length > 4 ? explicit.slice(0, -4) : explicit;
  }
  return BUILTIN_DEFAULT_ICONS[tool.name] ?? null;
}

export function ToolIconView({
  tool,
  size = 18,
}: {
  tool: Pick<Tool, "name" | "source" | "icon">;
  size?: number;
}) {
  const iconName = resolveToolDefaultIconName(tool);
  const needsAsync = Boolean(iconName && !SYNC_ICONS[iconName] && !cachedFullIcons?.[iconName]);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!needsAsync) return;
    let active = true;
    void loadFullLucideIcons().then(() => {
      if (active) setTick((v) => v + 1);
    });
    return () => {
      active = false;
    };
  }, [needsAsync, iconName]);

  if (iconName) {
    const Comp = SYNC_ICONS[iconName] ?? cachedFullIcons?.[iconName];
    if (Comp) {
      return createElement(Comp, { size, strokeWidth: 1.75 });
    }
  }

  return tool.source === "mcp" ? <McpLogo size={size} /> : <Wrench size={size} />;
}

const PAGE_BATCH_SIZE = 96;

export function ToolIconTrigger({
  tool,
  disabled,
  onSelectIcon,
}: {
  tool: Tool;
  disabled?: boolean;
  onSelectIcon: (icon: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_BATCH_SIZE);
  const [catalogLoaded, setCatalogLoaded] = useState(Boolean(cachedFullIcons));

  useEffect(() => {
    if (!open || catalogLoaded) return;
    let active = true;
    void loadFullLucideIcons().then(() => {
      if (active) setCatalogLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [open, catalogLoaded]);

  const currentIconName = resolveToolDefaultIconName(tool);
  const defaultBuiltinIcon = BUILTIN_DEFAULT_ICONS[tool.name] ?? null;
  const allNames = useMemo(() => {
    if (catalogLoaded && cachedAllIconNames) return cachedAllIconNames;
    return [...RECOMMENDED_ICON_NAMES];
  }, [catalogLoaded]);

  const filteredNames = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return allNames;
    return allNames.filter((name) => name.toLowerCase().includes(q));
  }, [allNames, keyword]);

  const displayedNames = useMemo(
    () => filteredNames.slice(0, visibleCount),
    [filteredNames, visibleCount],
  );

  const content = (
    <div
      className="eap-tool-icon-picker-popover"
      data-testid={`tool-icon-picker-${tool.id}`}
      onClick={(e) => e.stopPropagation()}
    >
      <Flex vertical gap={10} style={{ width: 328 }}>
        <Flex justify="space-between" align="center">
          <Typography.Text strong style={{ fontSize: 13 }}>
            选择工具图标（Lucide 全库 {allNames.length} 个）
          </Typography.Text>
          {tool.icon && tool.icon !== defaultBuiltinIcon && (
            <Button
              type="link"
              size="small"
              icon={<RotateCcw size={12} />}
              style={{ padding: 0, height: "auto", fontSize: 12 }}
              onClick={() => {
                onSelectIcon(defaultBuiltinIcon);
                setOpen(false);
              }}
            >
              恢复默认
            </Button>
          )}
        </Flex>
        <Input
          allowClear
          size="small"
          value={keyword}
          aria-label="搜索 Lucide 图标"
          placeholder="搜索图标英文名，如 search, database, chart..."
          onChange={(e) => {
            setKeyword(e.target.value);
            setVisibleCount(PAGE_BATCH_SIZE);
          }}
        />
        <div
          className="eap-tool-icon-grid-scroll"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (
              el.scrollTop + el.clientHeight >= el.scrollHeight - 48 &&
              visibleCount < filteredNames.length
            ) {
              setVisibleCount((prev) => Math.min(filteredNames.length, prev + PAGE_BATCH_SIZE));
            }
          }}
        >
          {!catalogLoaded && !cachedFullIcons ? (
            <Flex justify="center" align="center" style={{ height: 180 }}>
              <Spin size="small" />
            </Flex>
          ) : displayedNames.length > 0 ? (
            <div className="eap-tool-icon-grid">
              {displayedNames.map((name) => {
                const Comp = SYNC_ICONS[name] ?? cachedFullIcons?.[name];
                if (!Comp) return null;
                const selected = currentIconName === name;
                return (
                  <Tooltip key={name} title={name} mouseEnterDelay={0.2}>
                    <button
                      type="button"
                      aria-label={`选择图标 ${name}`}
                      data-icon-name={name}
                      className={`eap-tool-icon-option ${selected ? "is-selected" : ""}`}
                      onClick={() => {
                        onSelectIcon(name);
                        setOpen(false);
                      }}
                    >
                      {createElement(Comp, { size: 17, strokeWidth: 1.75 })}
                    </button>
                  </Tooltip>
                );
              })}
            </div>
          ) : (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="未找到匹配图标"
              style={{ margin: "24px 0" }}
            />
          )}
        </div>
        <Flex justify="space-between" align="center">
          <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
            当前：{currentIconName ?? (tool.source === "mcp" ? "MCP 默认" : "Wrench")}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
            显示 {displayedNames.length} / {filteredNames.length}
          </Typography.Text>
        </Flex>
      </Flex>
    </div>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (disabled) return;
        setOpen(next);
        if (next) {
          setKeyword("");
          setVisibleCount(PAGE_BATCH_SIZE);
        }
      }}
      trigger="click"
      placement="bottomLeft"
      content={content}
    >
      <Tooltip title="点击更换图标" placement="top">
        <button
          type="button"
          disabled={disabled}
          aria-label={`更换 ${tool.display_name} 图标`}
          data-current-icon={currentIconName ?? ""}
          className={`eap-resource-icon eap-tool-icon-trigger ${tool.source === "mcp" ? "is-purple" : "is-blue"}`}
          onClick={(e) => {
            e.stopPropagation();
          }}
        >
          <ToolIconView tool={tool} size={18} />
        </button>
      </Tooltip>
    </Popover>
  );
}
