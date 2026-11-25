export const GENERATIVE_UI_COMPONENT_ID = "assistant-ui:generative-ui";

/**
 * Fresh databases seed `assistant-ui:generative-ui` at v1; the local dev database
 * evolved through v1 -> v2 -> v3 -> v4 under the immutable manifest rule. Only explicit
 * supported versions are accepted.
 */
export const SUPPORTED_GENERATIVE_UI_VERSIONS: ReadonlySet<number> = new Set([1, 2, 3, 4]);

export const ALLOWED_PRESENT_NODE_TYPES = [
  "Card",
  "Row",
  "Col",
  "Fact",
  "Chart",
  "Table",
  "Timeline",
  "Steps",
  "Tabs",
  "Alert",
  "Badge",
  "Header",
  "Text",
  "Caption",
  "Markdown",
  "Divider",
  "ListView",
  "ListViewItem",
] as const;

export type PresentNodeType = (typeof ALLOWED_PRESENT_NODE_TYPES)[number];

const ALLOWED_TYPE_SET: ReadonlySet<string> = new Set(ALLOWED_PRESENT_NODE_TYPES);
const CONTAINER_TYPE_SET: ReadonlySet<string> = new Set([
  "Card",
  "Row",
  "Col",
  "Tabs",
  "ListView",
  "ListViewItem",
]);
const CHART_VARIANTS: ReadonlySet<string> = new Set(["line", "bar", "area", "sparkline", "pie"]);

const MAX_DEPTH = 6;
const MAX_NODES = 100;
const MAX_ABS_VALUE = 1e15;

export type PresentNode = {
  _type: PresentNodeType;
  _key?: string;
  children?: PresentNode[];
  [key: string]: unknown;
};

export type PresentResultData = {
  ui_component: typeof GENERATIVE_UI_COMPONENT_ID;
  node: PresentNode;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_ABS_VALUE;
}

function isValidDataPoints(points: unknown): boolean {
  return (
    Array.isArray(points) &&
    points.length >= 1 &&
    points.length <= 200 &&
    points.every(
      (point) =>
        isPlainObject(point) &&
        typeof point.label === "string" &&
        point.label.length <= 120 &&
        isBoundedNumber(point.value),
    )
  );
}

function isValidSeries(series: unknown): boolean {
  return (
    Array.isArray(series) &&
    series.length >= 1 &&
    series.length <= 8 &&
    series.every(
      (item) =>
        isPlainObject(item) &&
        typeof item.label === "string" &&
        item.label.length <= 120 &&
        isValidDataPoints(item.data),
    )
  );
}

function validateNodeTree(raw: unknown): PresentNode | null {
  let nodeCount = 0;

  function visit(current: unknown, depth: number): PresentNode | null {
    nodeCount += 1;
    if (depth > MAX_DEPTH || nodeCount > MAX_NODES || !isPlainObject(current)) {
      return null;
    }
    const kind = current._type;
    if (typeof kind !== "string" || !ALLOWED_TYPE_SET.has(kind)) {
      return null;
    }
    for (const key of Object.keys(current)) {
      if (
        key === "_action" ||
        key === "$action" ||
        key === "action" ||
        key === "src" ||
        key.startsWith("on")
      ) {
        return null;
      }
    }
    if (
      "_key" in current &&
      current._key !== undefined &&
      (typeof current._key !== "string" || current._key.length > 120)
    ) {
      return null;
    }

    if (kind === "Chart") {
      if (typeof current.variant !== "string" || !CHART_VARIANTS.has(current.variant)) {
        return null;
      }
      const hasData = current.data !== undefined && isValidDataPoints(current.data);
      const hasSeries = current.series !== undefined && isValidSeries(current.series);
      if (!hasData && !hasSeries) {
        return null;
      }
      if (current.data !== undefined && !hasData) return null;
      if (current.series !== undefined && !hasSeries) return null;
      if (current.variant === "pie") {
        const piePoints = hasData
          ? (current.data as Array<{ value: number }>)
          : ((current.series as Array<{ data: Array<{ value: number }> }>)[0]?.data ?? []);
        let total = 0;
        for (const point of piePoints) {
          if (point.value < 0) return null;
          total += point.value;
        }
        if (total <= 0) return null;
      }
    } else if (kind === "Fact") {
      if (typeof current.label !== "string" || typeof current.value !== "string") {
        return null;
      }
    } else if (kind === "Table") {
      if (
        !Array.isArray(current.columns) ||
        current.columns.length < 1 ||
        current.columns.length > 20 ||
        !current.columns.every((col) => isPlainObject(col) && typeof col.label === "string") ||
        !Array.isArray(current.rows) ||
        current.rows.length > 200 ||
        !current.rows.every(
          (row) =>
            Array.isArray(row) &&
            row.length === (current.columns as unknown[]).length &&
            row.every((cell) => typeof cell === "string" || isBoundedNumber(cell)),
        )
      ) {
        return null;
      }
    } else if (kind === "Timeline") {
      if (
        !Array.isArray(current.items) ||
        current.items.length < 1 ||
        current.items.length > 100 ||
        !current.items.every(
          (item) =>
            isPlainObject(item) && typeof item.time === "string" && typeof item.title === "string",
        )
      ) {
        return null;
      }
    } else if (kind === "Steps") {
      if (
        !Array.isArray(current.steps) ||
        current.steps.length < 1 ||
        current.steps.length > 100 ||
        !current.steps.every((step) => isPlainObject(step) && typeof step.title === "string")
      ) {
        return null;
      }
    } else if (kind === "Tabs") {
      if (
        !Array.isArray(current.tabs) ||
        current.tabs.length < 1 ||
        current.tabs.length > 20 ||
        !current.tabs.every((tab) => typeof tab === "string") ||
        !Array.isArray(current.children) ||
        current.children.length !== current.tabs.length
      ) {
        return null;
      }
    } else if (kind === "Header") {
      if (typeof current.text !== "string") return null;
    } else if (kind === "Text" || kind === "Caption" || kind === "Badge") {
      if (typeof current.value !== "string") return null;
    } else if (kind === "Markdown") {
      if (typeof current.value !== "string" || /!\s*\[/.test(current.value)) {
        return null;
      }
    }

    if ("children" in current && current.children !== undefined) {
      if (!Array.isArray(current.children) || current.children.length > MAX_NODES) {
        return null;
      }
      if (current.children.length > 0 && !CONTAINER_TYPE_SET.has(kind)) {
        return null;
      }
      if (
        kind === "ListView" &&
        current.children.some((child) => !isPlainObject(child) || child._type !== "ListViewItem")
      ) {
        return null;
      }
      const validatedChildren: PresentNode[] = [];
      for (const child of current.children) {
        const next = visit(child, depth + 1);
        if (!next) return null;
        validatedChildren.push(next);
      }
      return {
        ...(current as PresentNode),
        _type: kind as PresentNodeType,
        children: validatedChildren,
      };
    }

    return {
      ...(current as PresentNode),
      _type: kind as PresentNodeType,
    };
  }

  return visit(raw, 1);
}

export function hasGenerativeUIComponent(artifact: unknown): boolean {
  if (!isPlainObject(artifact)) return false;
  const refs = artifact.uiComponents;
  return (
    Array.isArray(refs) &&
    refs.some(
      (ref) =>
        isPlainObject(ref) &&
        ref.id === GENERATIVE_UI_COMPONENT_ID &&
        typeof ref.version === "number" &&
        Number.isInteger(ref.version) &&
        SUPPORTED_GENERATIVE_UI_VERSIONS.has(ref.version),
    )
  );
}

/**
 * Validate a structured `present` tool result (`tool.completed.data.result`).
 * String summaries may be truncated at 2,000 chars and must not be guessed into
 * partial charts; only structured `result` objects pass.
 */
export function parsePresentResult(value: unknown): PresentResultData | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.error === "string") return null;
  if (value.ui_component !== GENERATIVE_UI_COMPONENT_ID) return null;
  const node = validateNodeTree(value.node);
  if (!node) return null;
  return {
    ui_component: GENERATIVE_UI_COMPONENT_ID,
    node,
  };
}

export function isRenderablePresentToolCall(part: {
  type: string;
  toolName?: string | undefined;
  status?: { type: string } | undefined;
  isError?: boolean | undefined;
  artifact?: unknown;
  result?: unknown;
}): boolean {
  return (
    part.type === "tool-call" &&
    part.toolName === "present" &&
    part.status?.type === "complete" &&
    !part.isError &&
    hasGenerativeUIComponent(part.artifact) &&
    parsePresentResult(part.result) !== null
  );
}
