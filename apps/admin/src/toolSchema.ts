export type ToolParamRow = {
  name: string;
  required: boolean;
  typeLabel: string;
  defaultText: string;
  description: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatSchemaType(schema: Record<string, unknown>): string {
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const preview = schema.enum.slice(0, 6).map((item) => String(item));
    return `enum(${preview.join(" | ")}${schema.enum.length > 6 ? " | …" : ""})`;
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const parts: string[] = [];
    let nullable = false;
    for (const branch of schema.anyOf) {
      if (!isRecord(branch)) continue;
      if (branch.type === "null") {
        nullable = true;
      } else {
        const label = formatSchemaType(branch);
        if (!parts.includes(label)) parts.push(label);
      }
    }
    const base = parts.length ? parts.join(" | ") : "any";
    return nullable ? `${base} | null` : base;
  }
  if (schema.type === "array") {
    const items = isRecord(schema.items) ? formatSchemaType(schema.items) : "any";
    return `${items}[]`;
  }
  if (typeof schema.type === "string") {
    return schema.type;
  }
  if (typeof schema.$ref === "string") {
    return schema.$ref.split("/").pop() ?? "ref";
  }
  return "any";
}

function formatConstraintHint(schema: Record<string, unknown>): string {
  const hints: string[] = [];
  if (typeof schema.maxItems === "number") hints.push(`最多 ${schema.maxItems} 项`);
  if (typeof schema.maxLength === "number") hints.push(`≤ ${schema.maxLength} 字符`);
  if (typeof schema.minimum === "number" && typeof schema.maximum === "number") {
    hints.push(`范围 ${schema.minimum}–${schema.maximum}`);
  }
  return hints.length ? `（${hints.join("，")}）` : "";
}

export function parseToolParams(inputSchema?: Record<string, unknown>): ToolParamRow[] {
  if (!isRecord(inputSchema) || !isRecord(inputSchema.properties)) return [];
  const requiredSet = new Set(
    Array.isArray(inputSchema.required)
      ? inputSchema.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  return Object.entries(inputSchema.properties).map(([name, raw]) => {
    const prop = isRecord(raw) ? raw : {};
    const defaultValue = prop.default;
    const defaultText =
      defaultValue === undefined
        ? ""
        : typeof defaultValue === "string"
          ? defaultValue === ""
            ? '""'
            : defaultValue
          : JSON.stringify(defaultValue);
    const baseDesc = typeof prop.description === "string" ? prop.description.trim() : "";
    const constraint = formatConstraintHint(prop);
    return {
      name,
      required: requiredSet.has(name),
      typeLabel: formatSchemaType(prop),
      defaultText,
      description: baseDesc ? `${baseDesc}${constraint}` : constraint.replace(/^（|）$/g, ""),
    };
  });
}
