import type { components } from "@eap/contracts";
export type { VersionRef } from "@eap/contracts";
import type { VersionRef } from "@eap/contracts";
// Forms materialize server defaults. View-only catalog aggregation stays local.
type ModelConfigSchema = components["schemas"]["ModelConfig"];
export type ModelPurpose = NonNullable<ModelConfigSchema["purpose"]>;
export type ModelCapabilities = components["schemas"]["ModelCapabilities"];
export type CatalogModelSpec = components["schemas"]["CatalogModelSpec"];
export type ModelCatalogStatus = components["schemas"]["ModelCatalogStatus"];
export type ModelCatalogSyncResult = components["schemas"]["ModelCatalogSyncResult"];
export type SystemDefaultModels = components["schemas"]["SystemDefaultModels"];
export type OfficeTemplateStyleId = "business_blue" | "minimal_mono" | "executive_report";
export type OfficeTemplateFormat = "pptx" | "docx" | "xlsx";
export type OfficeTemplateFormatSpec = components["schemas"]["OfficeTemplateFormatSpec"];
export type OfficeTemplateStyleView = components["schemas"]["OfficeTemplateStyleView"];
export type OfficeTemplateCatalogResponse = components["schemas"]["OfficeTemplateCatalogResponse"];
export type ModelConfig = Required<
  Omit<ModelConfigSchema, "credential_name" | "vision" | "context_window" | "purpose">
> &
  Pick<ModelConfigSchema, "credential_name" | "vision" | "context_window" | "purpose">;
export type Model = Pick<
  components["schemas"]["ModelView"],
  "id" | "display_name" | "enabled" | "current_version"
> & {
  has_key: boolean;
  config: ModelConfig;
  capabilities?: ModelCapabilities | undefined;
};
export type StarterPrompt = components["schemas"]["StarterPrompt"];
export type AgentDraft = Required<
  Omit<components["schemas"]["AgentDraft"], "limits" | "knowledge_tenant_id">
> & { limits: Required<components["schemas"]["AgentSettings"]> };
export type AgentDraftFields = Omit<AgentDraft, "tools" | "skills" | "ui_components"> & {
  tools: string[];
  skills: string[];
  ui_components: string[];
};
export function buildAgentDraftPayload(values: AgentDraftFields) {
  return {
    ...values,
    description: values.description ?? "",
    starter_prompts: (values.starter_prompts ?? []).map((item) => ({
      title: item.title,
      label: item.label ?? "",
      prompt: item.prompt,
    })),
    tools: readRefs(values.tools),
    skills: readRefs(values.skills),
    ui_components: readRefs(values.ui_components),
    knowledge_bases: values.knowledge_bases ?? [],
  };
}
export type Agent = Omit<
  components["schemas"]["AgentView"],
  "draft" | "enabled" | "published_config"
> & {
  draft: AgentDraft;
  published_config?: AgentDraft | null | undefined;
  enabled: boolean;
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
  icon?: string | null;
  source: "builtin" | "mcp";
  server_id?: string | null;
  enabled: boolean;
  requires_confirmation?: boolean;
  annotations?: Record<string, boolean> | null;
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
    annotations?: Record<string, boolean> | null;
  };
};
export type McpServer = {
  id: string;
  display_name: string;
  url: string;
  enabled: boolean;
  has_token: boolean;
  has_headers?: boolean;
  header_names?: string[];
  timeout_seconds?: number;
  forward_user_context?: boolean;
  strict_user_mapping?: boolean;
  default_mapped_username?: string | null;
  user_mappings?: Record<string, string>;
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
export type IdentityUser = {
  id: string;
  tenant_id: string;
  username: string;
  display_name: string;
  external_username?: string | null;
  enabled: boolean;
  role_ids?: string[];
  department_id?: string | null;
  department_code?: string | null;
  department_name?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};
export type IdentityDepartment = {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  parent_id?: string | null;
  enabled: boolean;
  member_count: number;
  organization_id?: string | null;
  organization_name?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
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
  organization_count: number;
  created_at?: string | null;
  updated_at?: string | null;
};
export type IdentityRole = Omit<components["schemas"]["RoleView"], "member_count"> & {
  member_count: number;
};
export type RoleAgentGrantsView = components["schemas"]["RoleAgentGrantsView"];
export type RoleAgentAssignment = components["schemas"]["RoleAgentAssignment"];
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
  analysis_model_id?: string | null;
  vision_model_id?: string | null;
  document_count?: number;
  indexed_document_count?: number;
  needs_republish_count?: number;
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
export type ActionOptions = {
  /** 默认 true：成功后重拉整个 catalog，让其他面板与计数同步。 */
  reload?: boolean;
};
export type Action = (
  key: string,
  job: () => Promise<unknown>,
  success?: string,
  options?: ActionOptions,
) => Promise<boolean>;
/** 只读取数据、不改变服务端状态的 action，成功后不重拉 catalog。 */
export type ReadAction = (key: string, job: () => Promise<unknown>) => Promise<boolean>;
export type PanelProps = {
  data: Catalog;
  loading: boolean;
  busy: string;
  action: Action;
  read: ReadAction;
  onNavigate?: (tab: string) => void;
  selectedTenant?: string | undefined;
  onTenantChange?: (tenantId: string) => void;
  onEditAgent?: (agentId: string) => void;
  onOpenPermissions?: (roleId: string) => void;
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
