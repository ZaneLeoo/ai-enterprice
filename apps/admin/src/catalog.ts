export type VersionRef = { id: string; version: number };
export type ModelConfig = {
  base_url: string;
  provider: "auto" | "openai-compatible" | "deepseek";
  model_name: string;
  thinking: boolean;
  credential_name?: string | null;
  vision?: boolean | null;
  context_window?: number | null;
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
  server_id?: string | null;
  enabled: boolean;
  write_enabled?: boolean;
  read_only?: boolean;
  effect?: "read" | "external_write" | "artifact_create" | "user_input" | "session_state";
  description?: string;
  input_schema?: Record<string, unknown>;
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
  updated_at?: string;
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
export type ResourceType = "agent" | "skill" | "tool" | "knowledge_base" | "ui_component";
export type ResourceGrant = {
  resource_type: ResourceType;
  resource_id: string;
};
export type IdentityUser = {
  id: string;
  tenant_id: string;
  username: string;
  display_name: string;
  enabled: boolean;
  role_ids?: string[];
  department_id?: string | null;
  department_code?: string | null;
  department_name?: string | null;
};
export type IdentityDepartment = {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  parent_id?: string | null;
  enabled: boolean;
  member_count: number;
};
export type IdentityOrganization = { id: string; name: string; enabled: boolean };
export type IdentityDirectory = {
  id: string;
  code: string;
  name: string;
  description: string;
  enabled: boolean;
  member_count: number;
  department_count: number;
  role_count: number;
};
export type IdentityRole = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  permissions: string[];
  resources: ResourceGrant[];
};
export type Catalog = {
  models: Model[];
  agents: Agent[];
  skills: Skill[];
  tools: Tool[];
  mcp: McpServer[];
  knowledge: KnowledgeBase[];
  uiComponents: UiComponent[];
  users: IdentityUser[];
  roles: IdentityRole[];
  departments: IdentityDepartment[];
  organization: IdentityOrganization | null;
  tenants: IdentityDirectory[];
  organizations: IdentityDirectory[];
};
export type KnowledgeSearchMethod = "semantic" | "full_text" | "hybrid" | "inverted_index";
export type KnowledgeRerankingMode = "weighted_score" | "reranking_model";
export type KnowledgeIndexingTechnique = "high_quality" | "economical";
export type KnowledgeChunkingConfig = {
  mode: "general" | "parent_child";
  separator: string;
  max_chunk_chars: number;
  chunk_overlap: number;
  remove_extra_spaces: boolean;
  remove_urls_emails: boolean;
  parent_mode?: "paragraph" | "full_doc";
  parent_separator?: string;
  parent_max_chunk_chars?: number;
  child_separator?: string;
  child_max_chunk_chars?: number;
};
export type KnowledgeRetrievalConfig = {
  search_method: KnowledgeSearchMethod;
  top_k: number;
  score_threshold_enabled: boolean;
  score_threshold: number;
  reranking_mode: KnowledgeRerankingMode;
  vector_weight: number;
  keyword_weight: number;
  reranking_enable: boolean;
  reranking_model: string | null;
  reranking_model_id?: string | null;
};
export type KnowledgeBase = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  chunking_config?: KnowledgeChunkingConfig;
  retrieval_config?: KnowledgeRetrievalConfig;
  indexing_technique?: KnowledgeIndexingTechnique;
  keyword_number?: number;
  embedding_model_id?: string | null;
};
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
export type AuditRecord = {
  id: string;
  tenant_id: string;
  user_id: string | null;
  actor_name: string | null;
  session_id: string | null;
  run_id: string | null;
  trace_id: string | null;
  request_id: string | null;
  event_seq: number | null;
  agent_id: string | null;
  agent_version: number | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  tool_call_id: string | null;
  tool_name: string | null;
  display_name: string | null;
  category: string | null;
  status: string | null;
  error_code: string | null;
  duration_ms: number | null;
  details: Record<string, unknown>;
  created_at: string;
};
export type AuditListResponse = {
  items: AuditRecord[];
  total: number;
  offset: number;
  limit: number;
};
export type QuotaScope = "tenant" | "user" | "agent";
export type QuotaPolicyConfig = {
  runs_per_day: number;
  model_calls_per_day: number;
  tokens_per_day: number;
  credits_per_day: string | number | null;
  concurrent_runs: number;
  requests_per_minute: number;
  tool_timeout_seconds: number;
};
export type GovernancePolicy = {
  tenant_id: string;
  scope: QuotaScope;
  scope_id: string;
  config: QuotaPolicyConfig;
  updated_at: string;
};
export type GovernanceCounter = {
  tenant_id: string;
  scope: QuotaScope;
  scope_id: string;
  day: string;
  runs: number;
  model_calls: number;
  tokens: number;
  reserved_tokens: number;
  credits: string;
};
export type QuotasResponse = {
  defaults: QuotaPolicyConfig;
  items: GovernancePolicy[];
  counters: GovernanceCounter[];
};
export type PriceVersion = {
  provider: string;
  model_name: string;
  version: number;
  input_price_per_million: string;
  cached_input_price_per_million: string;
  reasoning_price_per_million: string;
  output_price_per_million: string;
  credit_multiplier: string;
  enabled: boolean;
  effective_at: string;
  created_at: string;
};
export type CreditAccount = {
  tenant_id: string;
  user_id: string;
  balance: string;
  reserved: string;
  monthly_limit: string;
  consumed: string;
  period_start: string;
  updated_at: string;
};
export type UsageSummary = {
  records: number;
  input_tokens: number;
  cached_input_tokens: number;
  reasoning_tokens: number;
  output_tokens: number;
  estimated_records: number;
  cost_amount: string;
  credits: string;
};
export type DailyUsageSummary = UsageSummary & { day: string };
export type UsageRecord = {
  id: string;
  run_id: string;
  model_call_id: string;
  tenant_id: string;
  user_id: string;
  agent_id: string | null;
  provider: string;
  model_name: string;
  price_version: number | null;
  input_tokens: number;
  cached_input_tokens: number;
  reasoning_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated: boolean;
  cost_amount: string | null;
  credits: string;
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
export function managedToolEffectLabel(tool: Pick<Tool, "effect">) {
  switch (tool.effect) {
    case "artifact_create":
      return "会话文件生成";
    case "user_input":
      return "用户交互";
    case "session_state":
      return "会话状态";
    default:
      return null;
  }
}
export function requiresToolWritePermission(tool: Pick<Tool, "effect" | "read_only">) {
  return (
    tool.effect === "external_write" || (tool.effect === undefined && tool.read_only === false)
  );
}
export function toolEffectBadge(tool: Pick<Tool, "effect" | "read_only">) {
  const managedLabel = managedToolEffectLabel(tool);
  if (managedLabel) return { text: managedLabel, tone: "blue" as const };
  return requiresToolWritePermission(tool)
    ? { text: "写确认", tone: "amber" as const }
    : { text: "只读", tone: "green" as const };
}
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
