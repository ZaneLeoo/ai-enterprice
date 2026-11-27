import {
  createElement,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type ElementType,
} from "react";
import {
  BookOpenTextIcon,
  CalculatorIcon,
  ChartColumnIcon,
  ClipboardListIcon,
  ClockIcon,
  CodeXmlIcon,
  CpuIcon,
  DatabaseIcon,
  FileCheck2Icon,
  FileCodeIcon,
  FilePenLineIcon,
  FileSearchIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeIcon,
  LibraryIcon,
  ListTodoIcon,
  MessageCircleQuestionIcon,
  PlugIcon,
  PresentationIcon,
  SearchIcon,
  SparklesIcon,
  Table2Icon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";

export const TOOL_TECH_DETAILS_STORAGE_KEY = "eap.chat.tool_tech_details";

const listeners = new Set<() => void>();
let storageListenerInitialized = false;

export function readToolTechDetailsPreference(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(TOOL_TECH_DETAILS_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setToolTechDetailsPreference(enabled: boolean): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(TOOL_TECH_DETAILS_STORAGE_KEY, enabled ? "true" : "false");
    } catch {
      // Ignore storage quota or private mode restrictions.
    }
  }
  for (const listener of listeners) {
    listener();
  }
}

function subscribeToolTechDetails(listener: () => void): () => void {
  if (!storageListenerInitialized && typeof window !== "undefined") {
    storageListenerInitialized = true;
    window.addEventListener("storage", (event) => {
      if (event.key !== TOOL_TECH_DETAILS_STORAGE_KEY && event.key !== null) return;
      for (const l of listeners) l();
    });
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useToolTechDetailsPreference(): {
  showTechDetails: boolean;
  setShowTechDetails: (enabled: boolean) => void;
} {
  const showTechDetails = useSyncExternalStore(
    subscribeToolTechDetails,
    readToolTechDetailsPreference,
    () => false,
  );
  const setShowTechDetails = useCallback((enabled: boolean) => {
    setToolTechDetailsPreference(enabled);
  }, []);
  return { showTechDetails, setShowTechDetails };
}

/**
 * Synchronous Lucide lookup map for built-in defaults and common enterprise icons (0ms, no async chunk needed).
 */
const SYNC_LUCIDE_ICONS: Readonly<Record<string, ElementType>> = {
  Search: SearchIcon,
  Globe: GlobeIcon,
  BookOpenText: BookOpenTextIcon,
  CodeXml: CodeXmlIcon,
  ChartColumn: ChartColumnIcon,
  Table2: Table2Icon,
  FileText: FileTextIcon,
  FileSpreadsheet: FileSpreadsheetIcon,
  Presentation: PresentationIcon,
  FolderOpen: FolderOpenIcon,
  FileSearch: FileSearchIcon,
  FileCheck2: FileCheck2Icon,
  FileCode: FileCodeIcon,
  FilePenLine: FilePenLineIcon,
  ListTodo: ListTodoIcon,
  MessageCircleQuestion: MessageCircleQuestionIcon,
  Calculator: CalculatorIcon,
  Clock: ClockIcon,
  ClipboardList: ClipboardListIcon,
  Library: LibraryIcon,
  Sparkles: SparklesIcon,
  Database: DatabaseIcon,
  Terminal: TerminalIcon,
  Cpu: CpuIcon,
  Plug: PlugIcon,
  Wrench: WrenchIcon,
};

let cachedFullLucideIcons: Record<string, ElementType> | null = null;
let loadingFullLucidePromise: Promise<Record<string, ElementType>> | null = null;

function normalizeLucideName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed.endsWith("Icon") && trimmed.length > 4 ? trimmed.slice(0, -4) : trimmed;
}

/**
 * Tier 2: Declarative registry for built-in platform tools.
 */
const BUILTIN_TOOL_ICON_REGISTRY: Readonly<Record<string, ElementType>> = {
  web_search: SearchIcon,
  web_fetch: GlobeIcon,
  knowledge_search: BookOpenTextIcon,
  search_knowledge: BookOpenTextIcon,
  run_python: CodeXmlIcon,
  present: ChartColumnIcon,
  present_business_data: Table2Icon,
  create_document: FileTextIcon,
  create_spreadsheet: FileSpreadsheetIcon,
  create_presentation: PresentationIcon,
  local_workspace: FolderOpenIcon,
  workspace_list: FolderOpenIcon,
  workspace_read: FileCodeIcon,
  workspace_search: FileSearchIcon,
  workspace_write: FilePenLineIcon,
  workspace_edit: FilePenLineIcon,
  write_todos: ListTodoIcon,
  ask_user_question: MessageCircleQuestionIcon,
  confirm_action: FileCheck2Icon,
  calculator: CalculatorIcon,
  get_current_time: ClockIcon,
  get_work_order: ClipboardListIcon,
  mes_get_work_order: ClipboardListIcon,
  load_skill: SparklesIcon,
};

/**
 * Tier 3: Semantic keyword matchers for dynamic MCP or custom enterprise tools.
 */
const SEMANTIC_TOOL_MATCHERS: ReadonlyArray<{
  pattern: RegExp;
  icon: ElementType;
}> = [
  { pattern: /(search|query|find|lookup|检索|搜索|查询)/i, icon: SearchIcon },
  { pattern: /(knowledge|kb|wiki|manual|知识库|文档库)/i, icon: BookOpenTextIcon },
  { pattern: /(web|http|url|fetch|crawl|browser|网页|抓取)/i, icon: GlobeIcon },
  { pattern: /(python|code|script|sql|exec|shell|sandbox|代码|脚本|沙箱)/i, icon: CodeXmlIcon },
  { pattern: /(chart|plot|graph|dashboard|present|visual|图表|看板)/i, icon: ChartColumnIcon },
  { pattern: /(excel|sheet|csv|table|表格)/i, icon: FileSpreadsheetIcon },
  { pattern: /(ppt|slide|presentation|演示|幻灯片)/i, icon: PresentationIcon },
  { pattern: /(doc|word|pdf|report|file|报告|文档|文件)/i, icon: FileTextIcon },
  { pattern: /(folder|dir|workspace|目录|工作区)/i, icon: FolderOpenIcon },
  { pattern: /(todo|task|plan|checklist|任务|清单)/i, icon: ListTodoIcon },
  { pattern: /(ask|question|confirm|提问|确认)/i, icon: MessageCircleQuestionIcon },
  { pattern: /(calc|math|计算)/i, icon: CalculatorIcon },
  { pattern: /(time|date|clock|时间|日期)/i, icon: ClockIcon },
  { pattern: /(order|ticket|mes|erp|工单|订单)/i, icon: ClipboardListIcon },
  { pattern: /(skill|技能)/i, icon: SparklesIcon },
];

/**
 * 3-tier semantic icon resolver for tool/skill calls:
 * 1. Explicit SSE `icon` from Admin tool registry (or protocol category "skill")
 * 2. Built-in tool contract registry
 * 3. Dynamic MCP / custom tool semantic stem matching -> WrenchIcon fallback
 */
export function resolveToolIcon(
  toolName: string,
  category?: "tool" | "skill" | undefined,
  displayName?: string | undefined,
  configuredIcon?: string | undefined,
): ElementType {
  if (configuredIcon) {
    const key = normalizeLucideName(configuredIcon);
    const syncMatch = SYNC_LUCIDE_ICONS[key];
    if (syncMatch) return syncMatch;
    if (cachedFullLucideIcons?.[key]) return cachedFullLucideIcons[key]!;
  }

  if (category === "skill") return SparklesIcon;

  const normalizedName = toolName.replace(/^builtin:/, "").trim();
  const direct = BUILTIN_TOOL_ICON_REGISTRY[normalizedName];
  if (direct) return direct;

  const haystack = `${normalizedName} ${displayName ?? ""}`;
  for (const matcher of SEMANTIC_TOOL_MATCHERS) {
    if (matcher.pattern.test(haystack)) {
      return matcher.icon;
    }
  }

  return WrenchIcon;
}

export function ResolvedToolIcon({
  toolName,
  category,
  displayName,
  configuredIcon,
  className,
}: {
  toolName: string;
  category?: "tool" | "skill" | undefined;
  displayName?: string | undefined;
  configuredIcon?: string | undefined;
  className?: string | undefined;
}) {
  const normalizedKey = configuredIcon ? normalizeLucideName(configuredIcon) : "";
  const needsAsyncCatalog =
    Boolean(normalizedKey) &&
    !SYNC_LUCIDE_ICONS[normalizedKey] &&
    !cachedFullLucideIcons?.[normalizedKey];
  const [, setCatalogVersion] = useState(0);

  useEffect(() => {
    if (!needsAsyncCatalog) return;
    let active = true;
    loadingFullLucidePromise ??= import("./lucide-full-catalog").then((mod) => {
      cachedFullLucideIcons = mod.icons as unknown as Record<string, ElementType>;
      return cachedFullLucideIcons;
    });
    void loadingFullLucidePromise.then(() => {
      if (active) setCatalogVersion((v) => v + 1);
    });
    return () => {
      active = false;
    };
  }, [needsAsyncCatalog, normalizedKey]);

  const IconComp = resolveToolIcon(toolName, category, displayName, configuredIcon);
  return createElement(IconComp, { className });
}
