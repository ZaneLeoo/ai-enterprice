export type VersionRef = { id: string; version: number };
export type ModelConfig = {
  base_url: string;
  provider: "auto" | "openai-compatible" | "deepseek";
  model_name: string;
  thinking: boolean;
  timeout_seconds: number;
  probe_max_tokens: number;
  temperature: number | null;
};
export type Model = {
  id: string;
  display_name: string;
  enabled: boolean;
  current_version: number;
  has_key: boolean;
  config: ModelConfig;
};
export type AgentDraft = {
  name: string;
  description: string;
  prompt: string;
  model_id: string;
  limits: {
    max_model_calls: number;
    max_graph_steps: number;
    timeout_seconds: number;
    max_output_tokens: number;
  };
  tools: VersionRef[];
  skills: VersionRef[];
  knowledge_bases: string[];
  ui_components: VersionRef[];
};
export type Agent = {
  id: string;
  draft: AgentDraft;
  enabled: boolean;
  published_version: number | null;
};
export type AgentVersion = {
  version: number;
  model_version: number;
  config: AgentDraft;
  created_at: string;
};
export type Skill = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  current_version: number;
};
export type SkillRevision = {
  skill_id: string;
  version: number;
  description: string;
  tools: VersionRef[];
};
export type SkillVersion = SkillRevision & { documents: Record<string, string> };
export type Tool = {
  id: string;
  name: string;
  display_name: string;
  notes: string;
  source: "builtin" | "mcp";
  enabled: boolean;
  current_version: number | null;
  observed_version: number | null;
};
export type ToolVersion = {
  version: number;
  spec: {
    description: string;
    input_schema: Record<string, unknown>;
    output_schema: Record<string, unknown> | null;
    read_only: boolean;
  };
};
export type McpServer = {
  id: string;
  display_name: string;
  url: string;
  enabled: boolean;
  has_token: boolean;
  connection_version: number;
  last_sync_at: string | null;
};
export type ToolChange = {
  tool: Tool;
  approved: ToolVersion | null;
  observed: ToolVersion | null;
  bindings: {
    kind: string;
    id: string;
    name: string;
    version: number | null;
    bound_version: number;
    current: boolean;
  }[];
};
export type Catalog = {
  models: Model[];
  agents: Agent[];
  skills: Skill[];
  tools: Tool[];
  mcp: McpServer[];
  knowledge: KnowledgeBase[];
  uiComponents: UiComponent[];
};
export type KnowledgeBase = { id: string; name: string; description: string; enabled: boolean };
export type UiComponent = {
  id: string;
  name: string;
  display_name: string;
  source: "assistant-ui" | "eap";
  description: string;
  enabled: boolean;
  current_version: number | null;
};
export type UiComponentVersion = {
  component_id: string;
  version: number;
  manifest: {
    renderer_key: string;
    data_schema: Record<string, unknown>;
    interactive: boolean;
    source_package: string;
  };
  fingerprint: string;
  created_at: string;
};
export type Action = (
  key: string,
  job: () => Promise<unknown>,
  success?: string,
) => Promise<boolean>;
export type PanelProps = {
  data: Catalog;
  loading: boolean;
  busy: string;
  action: Action;
};
export const refValue = (ref: VersionRef) => `${ref.id}@${ref.version}`;
export function readRefs(values: string[] = []): VersionRef[] {
  return values.map((value) => {
    const split = value.lastIndexOf("@");
    return { id: value.slice(0, split), version: Number(value.slice(split + 1)) };
  });
}
export function bindingOptions(
  rows: { id: string; label: string; version: number }[],
  bound: VersionRef[] = [],
) {
  const options = new Map(
    rows.map((row) => [
      refValue(row),
      { value: refValue(row), label: `${row.label} · v${row.version}` },
    ]),
  );
  for (const ref of bound) {
    if (!options.has(refValue(ref))) {
      options.set(refValue(ref), {
        value: refValue(ref),
        label: `${ref.id} · v${ref.version}（历史绑定）`,
      });
    }
  }
  return [...options.values()];
}
