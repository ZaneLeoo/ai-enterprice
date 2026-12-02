import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { AdminLoginScreen, type AdminLoginFields } from "./AdminLoginScreen";
import {
  Alert,
  Button,
  Col,
  Flex,
  Result,
  Row,
  Skeleton,
  Space,
  Tooltip,
  Typography,
  message,
} from "antd";
import {
  BarChart3,
  Blocks,
  BookOpen,
  Bot,
  Building2,
  Cpu,
  ExternalLink,
  FileSpreadsheet,
  HelpCircle,
  Home,
  KeyRound,
  LogOut,
  MessageSquareText,
  Package,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Users,
  UserRound,
  Wrench,
} from "lucide-react";
import { Route, Routes, useSearchParams } from "react-router-dom";
import { PanelBoundary } from "./PanelBoundary";
import { adminApi, AdminApiError, describeError } from "./api";
import { McpLogo } from "./ProviderLogos";
import type {
  ActionOptions,
  Agent,
  Catalog,
  IdentityDepartment,
  IdentityDirectory,
  IdentityOrganization,
  IdentityRole,
  IdentityUser,
  KnowledgeBase,
  McpServer,
  Model,
  PanelProps,
  ReadAction,
  Skill,
  SystemDefaultModels,
  Tool,
  UiComponent,
} from "./catalog";
import { writeStoredDefaultModels } from "./knowledgeConfig";

const AgentsPanel = lazy(() => import("./AgentsPanel").then((m) => ({ default: m.AgentsPanel })));
const McpPanel = lazy(() => import("./McpPanel").then((m) => ({ default: m.McpPanel })));
const ModelsPanel = lazy(() => import("./ModelsPanel").then((m) => ({ default: m.ModelsPanel })));
const SkillsPanel = lazy(() => import("./SkillsPanel").then((m) => ({ default: m.SkillsPanel })));
const ToolsPanel = lazy(() => import("./ToolsPanel").then((m) => ({ default: m.ToolsPanel })));
const KnowledgePanel = lazy(() =>
  import("./KnowledgePanel").then((m) => ({ default: m.KnowledgePanel })),
);
const UiComponentsPanel = lazy(() =>
  import("./UiComponentsPanel").then((m) => ({ default: m.UiComponentsPanel })),
);
const OfficeTemplatesPanel = lazy(() =>
  import("./OfficeTemplatesPanel").then((m) => ({ default: m.OfficeTemplatesPanel })),
);
const DepartmentsPanel = lazy(() =>
  import("./DepartmentsPanel").then((m) => ({ default: m.DepartmentsPanel })),
);
const DirectoryPanel = lazy(() =>
  import("./DirectoryPanel").then((m) => ({ default: m.DirectoryPanel })),
);
const FeedbackPanel = lazy(() =>
  import("./FeedbackPanel").then((m) => ({ default: m.FeedbackPanel })),
);
const AnalyticsPanel = lazy(() =>
  import("./AnalyticsPanel").then((m) => ({ default: m.AnalyticsPanel })),
);
const PermissionsPanel = lazy(() =>
  import("./PermissionsPanel").then((m) => ({ default: m.PermissionsPanel })),
);
const RolesPanel = lazy(() => import("./RolesPanel").then((m) => ({ default: m.RolesPanel })));
const UsersPanel = lazy(() => import("./UsersPanel").then((m) => ({ default: m.UsersPanel })));

function PanelLazyFallback() {
  return (
    <div className="eap-dify-card" style={{ padding: "20px 24px" }}>
      <Skeleton active paragraph={{ rows: 6 }} />
    </div>
  );
}

type AdminSession = { configured: boolean; username: string | null };
type LoginFields = AdminLoginFields;
type TabKey =
  | "home"
  | "analytics"
  | "models"
  | "agents"
  | "skills"
  | "tools"
  | "mcp"
  | "knowledge"
  | "ui-components"
  | "office-templates"
  | "tenants"
  | "organizations"
  | "departments"
  | "users"
  | "roles"
  | "permissions"
  | "feedback";

const INTEGRATION_KEYS: TabKey[] = [
  "models",
  "tools",
  "mcp",
  "skills",
  "ui-components",
  "office-templates",
];
const GOVERNANCE_KEYS: TabKey[] = [
  "tenants",
  "organizations",
  "departments",
  "users",
  "roles",
  "permissions",
  "feedback",
];

const TAB_META: Record<TabKey, { title: string; tooltip: string }> = {
  home: { title: "工作台概览", tooltip: "查看平台核心资源状态、最近编排的 Agent 与快捷能力入口。" },
  analytics: {
    title: "运营看板",
    tooltip:
      "只读查看对话调用趋势、5 维 Token 消耗、Prompt 缓存命中率、models.dev 参考成本估算、耗时分布与工具报错质量。",
  },
  agents: {
    title: "Agents 编排工作台",
    tooltip: "构建、调试与发布企业级 Agent，按版本绑定模型、工具、Skill、知识库与 Generative UI。",
  },
  knowledge: {
    title: "企业知识库",
    tooltip: "管理企业文档、切片索引与召回测试，在 Agent 编排中配置知识库。",
  },
  models: {
    title: "模型库",
    tooltip: "管理 DeepSeek 及 OpenAI 兼容协议的模型端点、密钥与连通性测试。",
  },
  tools: {
    title: "Tool Registry",
    tooltip: "管理内置工具与 MCP 工具的 Schema 版本和启停状态。",
  },
  mcp: {
    title: "MCP Servers",
    tooltip: "接入外部 Streamable HTTP MCP 服务，发现工具变更并审核受影响绑定。",
  },
  skills: {
    title: "Skills 技能包",
    tooltip: "上传包含 SKILL.md 与参考资料的技能包，供 Agent 在运行时按需读取。",
  },
  "ui-components": {
    title: "Generative UI",
    tooltip: "管理可在对话中动态渲染的官方图表、指标卡与业务工单组件。",
  },
  "office-templates": {
    title: "办公模板",
    tooltip:
      "查看沙箱内置的 PPT / Word / Excel 企业预置排版风格与色板规范，并设置工作空间默认模板风格。",
  },
  tenants: { title: "租户管理", tooltip: "管理登录与数据隔离的租户范围、状态和基础信息。" },
  organizations: { title: "组织管理", tooltip: "管理企业组织资料、部门与人员规模。" },
  departments: { title: "部门管理", tooltip: "维护组织内多级部门、上级关系和人员归属。" },
  users: { title: "人员管理", tooltip: "管理人员账号、部门、角色、启停状态与密码。" },
  roles: {
    title: "角色管理",
    tooltip: "维护角色基础信息与关联人员，并在权限分配中授予可用 Agent。",
  },
  permissions: {
    title: "权限分配",
    tooltip: "按角色分配可使用的 Agent；工具、Skill、知识库与卡片随 Agent 已发布版本自动生效。",
  },
  feedback: {
    title: "回答反馈",
    tooltip:
      "只读查看用户在对话中对回答提交的点赞、点踩及问题说明，用于持续改进 Agent 与知识库质量。",
  },
};

function NotFound() {
  return (
    <Result
      status="404"
      title={<Typography.Title level={1}>页面不存在</Typography.Title>}
      extra={<Button href="/">返回首页</Button>}
    />
  );
}

function HomeOverview({
  data,
  loading,
  onNavigate,
}: {
  data: Catalog;
  loading: boolean;
  onNavigate: (tab: TabKey) => void;
}) {
  const publishedAgents = data.agents.filter((a) => a.published_version !== null);
  const enabledModels = data.models.filter((m) => m.enabled);
  const enabledTools = data.tools.filter((t) => t.enabled && t.current_version !== null);
  const enabledSkills = data.skills.filter((s) => s.enabled);

  return (
    <Flex vertical gap={20}>
      <div
        style={{
          padding: "20px 24px",
          borderRadius: 12,
          background: "#f9fafb",
          border: "1px solid #eaecf0",
        }}
      >
        <Flex justify="space-between" align="center" wrap="wrap" gap={16}>
          <Space size={12}>
            <span
              className="eap-agent-avatar"
              style={{ background: "#eff4ff", color: "#155eef", width: 40, height: 40 }}
            >
              <Sparkles size={20} />
            </span>
            <div>
              <Space size={6} align="center">
                <Typography.Title level={4} style={{ margin: 0, fontSize: 17 }}>
                  企业 Agent 编排与治理中心
                </Typography.Title>
                <Tooltip title="一站式管理基础模型、MCP 工具、Skills、知识库与 Generative UI，并发布可供租户用户使用的 Agent。">
                  <span className="eap-help-icon">
                    <HelpCircle size={14} />
                  </span>
                </Tooltip>
              </Space>
              <Typography.Text type="secondary" style={{ fontSize: 12.5, display: "block" }}>
                Studio 编排工作台 · 基础能力中心 · 组织资料管理
              </Typography.Text>
            </div>
          </Space>
          <Space wrap>
            <Button type="primary" icon={<Bot size={14} />} onClick={() => onNavigate("agents")}>
              编排 Agent
            </Button>
            <Button icon={<Users size={14} />} onClick={() => onNavigate("users")}>
              账号与组织
            </Button>
            <Button
              icon={<ExternalLink size={14} />}
              href={`http://${window.location.hostname}:8081`}
              target="_blank"
              rel="noreferrer"
            >
              Chat 工作助手
            </Button>
          </Space>
        </Flex>
      </div>

      <PanelBoundary loading={loading} skeleton={<HomeSkeleton />}>
        <Flex vertical gap={20}>
          <Row gutter={[14, 14]}>
            <Col xs={12} sm={6}>
              <div
                className="eap-dify-card"
                style={{ cursor: "pointer", padding: "14px 16px" }}
                onClick={() => onNavigate("agents")}
              >
                <Flex justify="space-between" align="center">
                  <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                    已发布 Agents
                  </Typography.Text>
                  <Bot size={16} color="#155eef" />
                </Flex>
                <div style={{ marginTop: 8 }}>
                  <Typography.Text strong style={{ fontSize: 22 }}>
                    {publishedAgents.length}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12.5, marginLeft: 4 }}>
                    / {data.agents.length}
                  </Typography.Text>
                </div>
              </div>
            </Col>
            <Col xs={12} sm={6}>
              <div
                className="eap-dify-card"
                style={{ cursor: "pointer", padding: "14px 16px" }}
                onClick={() => onNavigate("models")}
              >
                <Flex justify="space-between" align="center">
                  <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                    在线模型
                  </Typography.Text>
                  <Cpu size={16} color="#475467" />
                </Flex>
                <div style={{ marginTop: 8 }}>
                  <Typography.Text strong style={{ fontSize: 22 }}>
                    {enabledModels.length}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12.5, marginLeft: 4 }}>
                    / {data.models.length}
                  </Typography.Text>
                </div>
              </div>
            </Col>
            <Col xs={12} sm={6}>
              <div
                className="eap-dify-card"
                style={{ cursor: "pointer", padding: "14px 16px" }}
                onClick={() => onNavigate("tools")}
              >
                <Flex justify="space-between" align="center">
                  <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                    可用工具 & Skills
                  </Typography.Text>
                  <Wrench size={16} color="#475467" />
                </Flex>
                <div style={{ marginTop: 8 }}>
                  <Typography.Text strong style={{ fontSize: 22 }}>
                    {enabledTools.length}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12.5, marginLeft: 6 }}>
                    + {enabledSkills.length} Skills
                  </Typography.Text>
                </div>
              </div>
            </Col>
            <Col xs={12} sm={6}>
              <div
                className="eap-dify-card"
                style={{ cursor: "pointer", padding: "14px 16px" }}
                onClick={() => onNavigate("users")}
              >
                <Flex justify="space-between" align="center">
                  <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                    账号与角色
                  </Typography.Text>
                  <ShieldCheck size={16} color="#475467" />
                </Flex>
                <div style={{ marginTop: 8 }}>
                  <Typography.Text strong style={{ fontSize: 22 }}>
                    {data.users.length}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12.5, marginLeft: 6 }}>
                    账号 · {data.roles.length} 角色
                  </Typography.Text>
                </div>
              </div>
            </Col>
          </Row>

          <div>
            <Flex justify="space-between" align="center" style={{ marginBottom: 10 }}>
              <Typography.Text strong style={{ fontSize: 14 }}>
                最近 Agents
              </Typography.Text>
              <Button type="link" size="small" onClick={() => onNavigate("agents")}>
                全部 Agents →
              </Button>
            </Flex>
            <Row gutter={[14, 14]}>
              {data.agents.slice(0, 6).map((agent) => (
                <Col key={agent.id} xs={24} sm={12} md={8}>
                  <div
                    className="eap-dify-card"
                    style={{ cursor: "pointer", padding: "14px 16px" }}
                    onClick={() => onNavigate("agents")}
                  >
                    <Flex justify="space-between" align="center">
                      <Space size={10}>
                        <span
                          className="eap-agent-avatar"
                          style={{ background: "#eff4ff", color: "#155eef", width: 32, height: 32 }}
                        >
                          <Bot size={16} />
                        </span>
                        <div>
                          <Typography.Text strong style={{ display: "block", fontSize: 13.5 }}>
                            {agent.draft.name}
                          </Typography.Text>
                          <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                            工具 {agent.draft.tools.length} · 知识库{" "}
                            {agent.draft.knowledge_bases.length} · UI{" "}
                            {agent.draft.ui_components.length}
                          </Typography.Text>
                        </div>
                      </Space>
                      {agent.published_version !== null ? (
                        <span className="eap-corner-badge is-published">
                          <span className="eap-status-dot is-green" />v{agent.published_version}
                        </span>
                      ) : (
                        <span className="eap-corner-badge">
                          <span className="eap-status-dot is-gray" />
                          草稿
                        </span>
                      )}
                    </Flex>
                  </div>
                </Col>
              ))}
            </Row>
          </div>
        </Flex>
      </PanelBoundary>
    </Flex>
  );
}

/** 主页统计与最近 Agents 的骨架，尺寸与真实卡片一致，避免加载完成时页面跳动。 */
function HomeSkeleton() {
  return (
    <Flex vertical gap={20}>
      <Row gutter={[14, 14]}>
        {[0, 1, 2, 3].map((key) => (
          <Col key={key} xs={12} sm={6}>
            <div className="eap-dify-card" style={{ padding: "14px 16px" }}>
              <Skeleton active title={false} paragraph={{ rows: 2, width: ["60%", "40%"] }} />
            </div>
          </Col>
        ))}
      </Row>
      <Row gutter={[14, 14]}>
        {[0, 1, 2].map((key) => (
          <Col key={key} xs={24} sm={12} md={8}>
            <div className="eap-dify-card" style={{ padding: "14px 16px" }}>
              <Skeleton active paragraph={{ rows: 3 }} />
            </div>
          </Col>
        ))}
      </Row>
    </Flex>
  );
}

function Resources({
  onExpired,
  activeTab,
  onTabChange,
  onCatalogLoaded,
  immersiveKnowledge,
  onImmersiveKnowledgeChange,
}: {
  onExpired: () => void;
  activeTab: TabKey;
  onTabChange: (tab: TabKey) => void;
  onCatalogLoaded?: (catalog: Catalog) => void;
  immersiveKnowledge?: boolean;
  onImmersiveKnowledgeChange?: (immersive: boolean) => void;
}) {
  const [data, setData] = useState<Catalog>({
    models: [],
    agents: [],
    skills: [],
    tools: [],
    mcp: [],
    knowledge: [],
    uiComponents: [],
    users: [],
    roles: [],
    departments: [],
    organization: null,
    tenants: [],
    organizations: [],
  });
  const [loading, setLoading] = useState(true);
  const [selectedTenant, setSelectedTenant] = useState<string>();
  const [editingAgentId, setEditingAgentId] = useState<string>();
  const [permissionTarget, setPermissionTarget] = useState<{
    tenantId?: string | undefined;
    roleId: string;
  }>();
  const [catalogRevision, setCatalogRevision] = useState(0);
  const loadGenRef = useRef(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [messageApi, contextHolder] = message.useMessage();
  function failure(error: unknown) {
    if (error instanceof AdminApiError && error.status === 401) onExpired();
    return describeError(error);
  }
  async function load(tenantOverride?: string) {
    const gen = ++loadGenRef.current;
    const requestedTenant = tenantOverride ?? selectedTenant;
    setLoading(true);
    try {
      const [
        models,
        agents,
        skills,
        tools,
        mcp,
        knowledge,
        uiComponents,
        users,
        roles,
        departments,
        organization,
        tenants,
        organizations,
        defaultModels,
      ] = await Promise.all([
        adminApi<Model[]>("/models"),
        adminApi<Agent[]>("/agents"),
        adminApi<Skill[]>("/skills"),
        adminApi<Tool[]>("/tools"),
        adminApi<McpServer[]>("/mcp-servers"),
        adminApi<KnowledgeBase[]>("/knowledge-bases"),
        adminApi<UiComponent[]>("/ui-components"),
        adminApi<IdentityUser[]>(`/identity/users?tenant_id=${requestedTenant ?? ""}`),
        adminApi<IdentityRole[]>(`/identity/roles?tenant_id=${requestedTenant ?? ""}`),
        adminApi<IdentityDepartment[]>(`/identity/departments?tenant_id=${requestedTenant ?? ""}`),
        adminApi<IdentityOrganization>("/identity/organization"),
        adminApi<IdentityDirectory[]>("/identity/tenants"),
        adminApi<IdentityDirectory[]>(`/identity/organizations?tenant_id=${requestedTenant ?? ""}`),
        adminApi<SystemDefaultModels>("/models/defaults").catch(() => null),
      ]);
      if (gen !== loadGenRef.current) return;
      if (defaultModels) {
        writeStoredDefaultModels({
          llm: defaultModels.llm ?? null,
          vision: defaultModels.vision ?? null,
          embedding: defaultModels.embedding ?? null,
          rerank: defaultModels.rerank ?? null,
        });
      }
      const nextCatalog = {
        models,
        agents,
        skills,
        tools,
        mcp,
        knowledge,
        uiComponents,
        users,
        roles,
        departments,
        organization,
        tenants,
        organizations,
      };
      setSelectedTenant(requestedTenant ?? organization.id);
      setData(nextCatalog);
      setCatalogRevision((value) => value + 1);
      onCatalogLoaded?.(nextCatalog);
      setError("");
    } catch (error) {
      if (gen !== loadGenRef.current) return;
      setError(failure(error));
    } finally {
      if (gen === loadGenRef.current) setLoading(false);
    }
  }
  useEffect(() => {
    // Synchronize the protected catalog only after authentication.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function action(
    key: string,
    job: () => Promise<unknown>,
    success?: string,
    options?: ActionOptions,
  ) {
    setBusy(key);
    try {
      await job();
      // 读操作不重拉 catalog：否则打开一次详情会连带 13 个列表请求，
      // 知识库轮询还会把全站按钮周期性地置为 disabled。
      if (options?.reload !== false) await load();
      if (success) messageApi.success(success);
      return true;
    } catch (error) {
      messageApi.error(failure(error));
      return false;
    } finally {
      setBusy("");
    }
  }
  const read: ReadAction = (key, job) => action(key, job, undefined, { reload: false });
  const props: PanelProps = { data, loading, busy, action, read };
  const panelProps: PanelProps = {
    ...props,
    selectedTenant,
    onTenantChange: (tenantId) => {
      setSelectedTenant(tenantId);
      void load(tenantId);
    },
    onEditAgent: (agentId) => {
      setEditingAgentId(agentId);
      onTabChange("agents");
    },
    onOpenPermissions: (roleId) => {
      setPermissionTarget({ tenantId: selectedTenant ?? data.organization?.id, roleId });
      onTabChange("permissions");
    },
    onNavigate: (tab) => onTabChange(tab as TabKey),
  };
  const currentMeta = TAB_META[activeTab];
  const isIdentityTable = [
    "tenants",
    "organizations",
    "departments",
    "users",
    "roles",
    "permissions",
    "feedback",
  ].includes(activeTab);
  const isResourceList = ["agents", "tools", "mcp", "skills", "knowledge"].includes(activeTab);
  const isFullKnowledge = activeTab === "knowledge" && Boolean(immersiveKnowledge);

  return (
    <>
      {contextHolder}
      {!isFullKnowledge && (
        <div className="eap-page-header">
          <Space size={8} align="center">
            <Typography.Text strong style={{ fontSize: 16 }}>
              {currentMeta.title}
            </Typography.Text>
            <Tooltip title={currentMeta.tooltip}>
              <span className="eap-help-icon">
                <HelpCircle size={15} />
              </span>
            </Tooltip>
            <span className="eap-corner-badge" style={{ marginLeft: 4 }}>
              资源管理
            </span>
          </Space>
          <Button
            size="small"
            icon={<RefreshCw size={13} />}
            loading={loading}
            disabled={!!busy}
            onClick={() => void load()}
          >
            刷新
          </Button>
        </div>
      )}
      <div
        className={`eap-page-body ${isIdentityTable ? "eap-table-page-body" : ""} ${isResourceList && !isFullKnowledge ? "eap-resource-page-body" : ""}`}
        style={isFullKnowledge ? { padding: 0 } : undefined}
      >
        {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />}
        {activeTab === "home" && (
          <HomeOverview data={data} loading={loading} onNavigate={onTabChange} />
        )}
        <Suspense fallback={<PanelLazyFallback />}>
          {activeTab === "models" && <ModelsPanel {...props} />}
          {activeTab === "agents" && <AgentsPanel {...props} initialEditingId={editingAgentId} />}
          {activeTab === "skills" && <SkillsPanel {...props} />}
          {activeTab === "tools" && <ToolsPanel {...props} />}
          {activeTab === "mcp" && <McpPanel {...props} />}
          {activeTab === "knowledge" && (
            <KnowledgePanel
              {...props}
              onImmersiveChange={onImmersiveKnowledgeChange}
              onNavigateTab={(tab) => {
                onImmersiveKnowledgeChange?.(false);
                onTabChange(tab as TabKey);
              }}
              onRefreshCatalog={() => void load()}
            />
          )}
          {activeTab === "ui-components" && <UiComponentsPanel {...props} />}
          {activeTab === "office-templates" && <OfficeTemplatesPanel />}
          {activeTab === "tenants" && (
            <DirectoryPanel
              key={`tenants-${selectedTenant}`}
              {...panelProps}
              resource="tenants"
              title="租户"
            />
          )}
          {activeTab === "organizations" && (
            <DirectoryPanel
              key={`organizations-${selectedTenant}`}
              {...panelProps}
              resource="organizations"
              title="组织"
            />
          )}
          {activeTab === "departments" && <DepartmentsPanel key={selectedTenant} {...panelProps} />}
          {activeTab === "users" && <UsersPanel key={selectedTenant} {...panelProps} />}
          {activeTab === "roles" && <RolesPanel key={selectedTenant} {...panelProps} />}
          {activeTab === "permissions" && (
            <PermissionsPanel
              {...panelProps}
              refreshRevision={catalogRevision}
              initialRoleId={
                permissionTarget &&
                (!permissionTarget.tenantId ||
                  permissionTarget.tenantId === (selectedTenant ?? data.organization?.id))
                  ? permissionTarget.roleId
                  : undefined
              }
            />
          )}
          {activeTab === "feedback" && <FeedbackPanel {...panelProps} />}
          {activeTab === "analytics" && <AnalyticsPanel {...panelProps} />}
        </Suspense>
      </div>
    </>
  );
}

function Console() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get("tab");
  const activeTab: TabKey = tab && Object.hasOwn(TAB_META, tab) ? (tab as TabKey) : "models";
  function setActiveTab(next: TabKey) {
    setSearchParams((previous) => {
      const params = new URLSearchParams(previous);
      params.set("tab", next);
      return params;
    });
  }
  const [immersiveKnowledge, setImmersiveKnowledge] = useState(false);
  const [catalogSnap, setCatalogSnap] = useState<Catalog | null>(null);

  function switchTab(nextTab: TabKey) {
    if (nextTab !== "knowledge") setImmersiveKnowledge(false);
    setActiveTab(nextTab);
  }

  useEffect(() => {
    void adminApi<AdminSession>("/session")
      .then(setSession)
      .catch((failure: unknown) => setError(describeError(failure)));
  }, []);
  async function login(values: LoginFields) {
    setPending(true);
    setError("");
    try {
      setSession(
        await adminApi<AdminSession>("/login", { method: "POST", body: JSON.stringify(values) }),
      );
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setPending(false);
    }
  }
  function expired() {
    setSession((old) => old && { ...old, username: null });
    setError("登录已过期，请重新登录。");
  }
  async function logout() {
    try {
      await adminApi("/logout", { method: "POST" });
      setSession((old) => old && { ...old, username: null });
    } catch (failure) {
      setError(describeError(failure));
    }
  }

  const isIntegrationActive = INTEGRATION_KEYS.includes(activeTab);
  const isGovernanceActive = GOVERNANCE_KEYS.includes(activeTab);
  const hideGlobalSidebar = Boolean(
    session?.username && activeTab === "knowledge" && immersiveKnowledge,
  );

  if (!session?.username) {
    return (
      <AdminLoginScreen
        configured={session?.configured !== false}
        loading={!session && !error}
        error={error}
        pending={pending}
        onLogin={(values: AdminLoginFields) => void login(values)}
      />
    );
  }

  return (
    <div className="eap-studio-shell">
      {session?.username && !hideGlobalSidebar && (
        <>
          <aside className="eap-primary-sidebar">
            <Flex vertical gap={14}>
              <Flex align="center" justify="space-between" style={{ paddingInline: 6 }}>
                <Space size={10}>
                  <img
                    src={`${import.meta.env.BASE_URL}brand-mark.png`}
                    alt=""
                    aria-hidden="true"
                    style={{ width: 30, height: 30, borderRadius: 7, objectFit: "contain" }}
                  />
                  <Typography.Title level={1} style={{ fontSize: 16, margin: 0 }}>
                    企好AI 管理平台
                  </Typography.Title>
                </Space>
              </Flex>

              <div className="eap-workspace-badge">
                <Flex justify="space-between" align="center">
                  <Typography.Text strong style={{ fontSize: 12.5 }}>
                    {catalogSnap?.organization?.name ?? "企业工作空间"}
                  </Typography.Text>
                  <span className="eap-corner-badge">STUDIO</span>
                </Flex>
                <Typography.Text
                  type="secondary"
                  style={{ fontSize: 11, display: "block", marginTop: 3 }}
                >
                  {catalogSnap
                    ? `${catalogSnap.agents.filter((a) => a.published_version !== null).length} 已发布 Agent · ${catalogSnap.models.filter((m) => m.enabled).length} 在线模型`
                    : "正在同步资源目录..."}
                </Typography.Text>
              </div>

              <div
                role="tablist"
                aria-label="控制台导航"
                style={{ display: "flex", flexDirection: "column", gap: 3 }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "home"}
                  className={`eap-nav-item ${activeTab === "home" ? "is-active" : ""}`}
                  onClick={() => setActiveTab("home")}
                >
                  <span className="eap-nav-item-label">
                    <Home size={15} />
                    <span>主页</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "analytics"}
                  className={`eap-nav-item ${activeTab === "analytics" ? "is-active" : ""}`}
                  onClick={() => setActiveTab("analytics")}
                >
                  <span className="eap-nav-item-label">
                    <BarChart3 size={15} />
                    <span>运营看板</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "agents"}
                  className={`eap-nav-item ${activeTab === "agents" ? "is-active" : ""}`}
                  onClick={() => setActiveTab("agents")}
                >
                  <span className="eap-nav-item-label">
                    <Bot size={15} />
                    <span>Agents</span>
                  </span>
                  {catalogSnap && (
                    <span className="eap-corner-badge" aria-hidden="true">
                      {catalogSnap.agents.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "knowledge"}
                  className={`eap-nav-item ${activeTab === "knowledge" ? "is-active" : ""}`}
                  onClick={() => setActiveTab("knowledge")}
                >
                  <span className="eap-nav-item-label">
                    <BookOpen size={15} />
                    <span>知识库</span>
                  </span>
                </button>

                <button
                  type="button"
                  className={`eap-nav-item ${isIntegrationActive ? "is-active" : ""}`}
                  onClick={() => setActiveTab("models")}
                >
                  <span className="eap-nav-item-label">
                    <Blocks size={15} />
                    <span>能力集成</span>
                  </span>
                </button>
                <div className="eap-subnav-group">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "models"}
                    className={`eap-nav-item ${activeTab === "models" ? "is-active" : ""}`}
                    style={{ paddingBlock: 5, fontSize: 12.5 }}
                    onClick={() => setActiveTab("models")}
                  >
                    <span className="eap-nav-item-label">
                      <Cpu size={13} />
                      <span>模型库</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "tools"}
                    className={`eap-nav-item ${activeTab === "tools" ? "is-active" : ""}`}
                    style={{ paddingBlock: 5, fontSize: 12.5 }}
                    onClick={() => setActiveTab("tools")}
                  >
                    <span className="eap-nav-item-label">
                      <Wrench size={13} />
                      <span>Tool Registry</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "mcp"}
                    className={`eap-nav-item ${activeTab === "mcp" ? "is-active" : ""}`}
                    style={{ paddingBlock: 5, fontSize: 12.5 }}
                    onClick={() => setActiveTab("mcp")}
                  >
                    <span className="eap-nav-item-label">
                      <McpLogo size={13} />
                      <span>MCP Servers</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "skills"}
                    className={`eap-nav-item ${activeTab === "skills" ? "is-active" : ""}`}
                    style={{ paddingBlock: 5, fontSize: 12.5 }}
                    onClick={() => setActiveTab("skills")}
                  >
                    <span className="eap-nav-item-label">
                      <Package size={13} />
                      <span>Skills</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "ui-components"}
                    className={`eap-nav-item ${activeTab === "ui-components" ? "is-active" : ""}`}
                    style={{ paddingBlock: 5, fontSize: 12.5 }}
                    onClick={() => setActiveTab("ui-components")}
                  >
                    <span className="eap-nav-item-label">
                      <Sparkles size={13} />
                      <span>Generative UI</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "office-templates"}
                    className={`eap-nav-item ${activeTab === "office-templates" ? "is-active" : ""}`}
                    style={{ paddingBlock: 5, fontSize: 12.5 }}
                    onClick={() => setActiveTab("office-templates")}
                  >
                    <span className="eap-nav-item-label">
                      <FileSpreadsheet size={13} />
                      <span>办公模板</span>
                    </span>
                  </button>
                </div>

                <button
                  type="button"
                  className={`eap-nav-item ${isGovernanceActive ? "is-active" : ""}`}
                  onClick={() => setActiveTab("users")}
                >
                  <span className="eap-nav-item-label">
                    <ShieldCheck size={15} />
                    <span>组织与管理</span>
                  </span>
                </button>
                <div className="eap-subnav-group">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "tenants"}
                    className={`eap-nav-item ${activeTab === "tenants" ? "is-active" : ""}`}
                    style={{ paddingBlock: 5, fontSize: 12.5 }}
                    onClick={() => setActiveTab("tenants")}
                  >
                    <span className="eap-nav-item-label">
                      <ShieldCheck size={13} />
                      <span>租户</span>
                    </span>
                  </button>
                  {(
                    [
                      ["organizations", "组织", Building2],
                      ["departments", "部门", Blocks],
                      ["users", "人员", UserRound],
                      ["roles", "角色", Users],
                      ["permissions", "权限分配", KeyRound],
                      ["feedback", "回答反馈", MessageSquareText],
                    ] as const
                  ).map(([key, label, Icon]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === key}
                      className={`eap-nav-item ${activeTab === key ? "is-active" : ""}`}
                      style={{ paddingBlock: 5, fontSize: 12.5 }}
                      onClick={() => setActiveTab(key)}
                    >
                      <span className="eap-nav-item-label">
                        <Icon size={13} />
                        <span>{label}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {catalogSnap && catalogSnap.agents.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <Typography.Text
                    type="secondary"
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      paddingInline: 10,
                      letterSpacing: "0.04em",
                      display: "block",
                      marginBottom: 6,
                    }}
                  >
                    AGENTS
                  </Typography.Text>
                  <Flex vertical gap={2}>
                    {catalogSnap.agents.slice(0, 6).map((agent) => (
                      <button
                        key={agent.id}
                        type="button"
                        className="eap-nav-item"
                        style={{ paddingBlock: 6, fontSize: 12.5 }}
                        onClick={() => setActiveTab("agents")}
                      >
                        <span className="eap-nav-item-label">
                          <Bot size={13} />
                          <span
                            style={{
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {agent.draft.name}
                          </span>
                        </span>
                        <span
                          className={`eap-status-dot ${agent.published_version !== null ? "is-green" : "is-gray"}`}
                        />
                      </button>
                    ))}
                  </Flex>
                </div>
              )}
            </Flex>

            <Flex
              align="center"
              justify="space-between"
              style={{
                paddingTop: 12,
                borderTop: "1px solid #eaecf0",
                paddingInline: 4,
              }}
            >
              <Space size={8}>
                <span
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: "50%",
                    background: "#155eef",
                    color: "#fff",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  {session.username.slice(0, 1).toUpperCase()}
                </span>
                <Typography.Text strong style={{ fontSize: 13 }}>
                  {session.username}
                </Typography.Text>
              </Space>
              <Button size="small" icon={<LogOut size={13} />} onClick={() => void logout()}>
                退出登录
              </Button>
            </Flex>
          </aside>
        </>
      )}

      <main className="eap-main-canvas">
        <div className="eap-app-content" style={{ padding: 0 }}>
          {error && <Alert title={error} type="error" showIcon style={{ marginBottom: 16 }} />}
          <Resources
            onExpired={expired}
            activeTab={activeTab}
            onTabChange={switchTab}
            onCatalogLoaded={setCatalogSnap}
            immersiveKnowledge={immersiveKnowledge}
            onImmersiveKnowledgeChange={setImmersiveKnowledge}
          />
        </div>
      </main>
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Console />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
