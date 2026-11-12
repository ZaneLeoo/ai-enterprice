export type WorkOrderCardData = {
  work_order_id: string;
  status: string;
  product?: string;
  quantity?: number;
  completed?: number;
  progress_percent?: number;
  line?: string;
  expected_finish?: string;
  source?: string;
};

function objectValue(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value.trim());
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Validate the code-published work_order_card contract before rendering it. */
export function parseWorkOrderCardResult(value: unknown): WorkOrderCardData | null {
  const parsed = objectValue(value);
  if (
    !parsed ||
    typeof parsed.work_order_id !== "string" ||
    !parsed.work_order_id.trim() ||
    typeof parsed.status !== "string" ||
    !parsed.status.trim() ||
    typeof parsed.error === "string"
  )
    return null;

  const progress = optionalNumber(parsed.progress_percent);
  if (progress !== undefined && (progress < 0 || progress > 100)) return null;
  return {
    work_order_id: parsed.work_order_id,
    status: parsed.status,
    ...(optionalString(parsed.product) !== undefined && { product: parsed.product as string }),
    ...(optionalNumber(parsed.quantity) !== undefined && { quantity: parsed.quantity as number }),
    ...(optionalNumber(parsed.completed) !== undefined && {
      completed: parsed.completed as number,
    }),
    ...(progress !== undefined && { progress_percent: progress }),
    ...(optionalString(parsed.line) !== undefined && { line: parsed.line as string }),
    ...(optionalString(parsed.expected_finish) !== undefined && {
      expected_finish: parsed.expected_finish as string,
    }),
    ...(optionalString(parsed.source) !== undefined && { source: parsed.source as string }),
  };
}

export function hasWorkOrderCardComponent(artifact: unknown): boolean {
  if (!artifact || typeof artifact !== "object") return false;
  const refs = (artifact as { uiComponents?: unknown }).uiComponents;
  return (
    Array.isArray(refs) &&
    refs.some(
      (ref) =>
        ref &&
        typeof ref === "object" &&
        (ref as { id?: unknown }).id === "eap:work-order-card" &&
        Number.isInteger((ref as { version?: unknown }).version),
    )
  );
}

export function isRenderableWorkOrderToolCall(part: {
  type: string;
  toolName?: string | undefined;
  status?: { type: string } | undefined;
  isError?: boolean | undefined;
  artifact?: unknown;
  result?: unknown;
}): boolean {
  return (
    part.type === "tool-call" &&
    part.toolName === "mes_get_work_order" &&
    part.status?.type === "complete" &&
    !part.isError &&
    hasWorkOrderCardComponent(part.artifact) &&
    parseWorkOrderCardResult(part.result) !== null
  );
}
