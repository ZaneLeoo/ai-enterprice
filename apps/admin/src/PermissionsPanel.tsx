import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Input,
  Pagination,
  Row,
  Segmented,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import { BookOpen, ExternalLink, RotateCcw, Save, ShieldCheck, Users, Wrench } from "lucide-react";
import { AdminApiError, adminApi, describeError } from "./api";
import type {
  Agent,
  AgentDraft,
  IdentityRole,
  IdentityUser,
  PanelProps,
  RoleAgentGrantsView,
} from "./catalog";
import { TenantSelect } from "./IdentityManagement";
import { queryString, useAdminPage } from "./pagination";

type AssignmentFilter = "all" | "assigned" | "unassigned";

const PAGE_SIZE_OPTIONS = [9, 12, 24];
const DEFAULT_PAGE_SIZE = 12;

const AVATAR_PALETTE = [
  { bg: "#eff4ff", color: "#155eef" },
  { bg: "#ecfdf3", color: "#027a48" },
  { bg: "#f4f3ff", color: "#5925dc" },
  { bg: "#fffaeb", color: "#b54708" },
  { bg: "#fdf2fa", color: "#c11574" },
];

export type RoleDraftPatch = {
  baseRevision: string;
  added: string[];
  removed: string[];
};

function pickAvatar(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length]!;
}

function effectiveAgentConfig(agent: Agent): AgentDraft {
  return agent.published_version !== null && agent.published_config
    ? agent.published_config
    : agent.draft;
}

function effectiveAgentName(agent: Agent): string {
  const cfg = effectiveAgentConfig(agent);
  return cfg.name || agent.draft.name || "未命名 Agent";
}

function roleKey(tenantId: string, roleId: string): string {
  return `${tenantId}::${roleId}`;
}

/** Apply an explicit delta patch on top of a baseline grant set. */
// eslint-disable-next-line react-refresh/only-export-components
export function applyDraftPatch(
  baselineIds: readonly string[],
  patch: RoleDraftPatch | undefined,
): Set<string> {
  const result = new Set(baselineIds);
  if (!patch) return result;
  for (const id of patch.added) result.add(id);
  for (const id of patch.removed) result.delete(id);
  return result;
}

/** Toggle one Agent ID against the saved baseline, returning undefined when back to clean. */
// eslint-disable-next-line react-refresh/only-export-components
export function toggleDraftPatch(
  savedIds: readonly string[],
  revision: string,
  prevPatch: RoleDraftPatch | undefined,
  agentId: string,
): RoleDraftPatch | undefined {
  const savedSet = new Set(savedIds);
  const added = new Set(prevPatch?.added ?? []);
  const removed = new Set(prevPatch?.removed ?? []);
  const currentChecked = applyDraftPatch(savedIds, prevPatch).has(agentId);

  if (currentChecked) {
    added.delete(agentId);
    if (savedSet.has(agentId)) removed.add(agentId);
  } else {
    removed.delete(agentId);
    if (!savedSet.has(agentId)) added.add(agentId);
  }

  if (added.size === 0 && removed.size === 0) return undefined;
  return {
    baseRevision: prevPatch?.baseRevision ?? revision,
    added: [...added].sort(),
    removed: [...removed].sort(),
  };
}

/** Additively mark multiple Agent IDs as granted against the saved baseline. */
// eslint-disable-next-line react-refresh/only-export-components
export function addToDraftPatch(
  savedIds: readonly string[],
  revision: string,
  prevPatch: RoleDraftPatch | undefined,
  agentIds: readonly string[],
): RoleDraftPatch | undefined {
  const savedSet = new Set(savedIds);
  const added = new Set(prevPatch?.added ?? []);
  const removed = new Set(prevPatch?.removed ?? []);
  for (const id of agentIds) {
    removed.delete(id);
    if (!savedSet.has(id)) added.add(id);
  }
  if (added.size === 0 && removed.size === 0) return undefined;
  return {
    baseRevision: prevPatch?.baseRevision ?? revision,
    added: [...added].sort(),
    removed: [...removed].sort(),
  };
}

/** Conditional subcomponent so member queries only fire while the drawer is open. */
function RoleMembersDrawer({
  tenantId,
  role,
  onClose,
}: {
  tenantId: string;
  role: IdentityRole;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const membersState = useAdminPage<IdentityUser>(
    "/identity/users",
    {
      tenant_id: tenantId || undefined,
      role_id: role.id,
      page,
      page_size: 20,
    },
    `${tenantId}#${role.id}`,
  );

  return (
    <Drawer title={`${role.name} · 关联成员`} open width={480} onClose={onClose}>
      {membersState.error && (
        <Alert type="error" showIcon title={membersState.error} style={{ marginBottom: 12 }} />
      )}
      <Table<IdentityUser>
        size="small"
        rowKey="id"
        loading={membersState.loading}
        dataSource={membersState.result.items}
        pagination={false}
        columns={[
          {
            title: "姓名",
            dataIndex: "display_name",
            render: (value: string, user) => (
              <Space size={6}>
                <Typography.Text strong>{value}</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  @{user.username}
                </Typography.Text>
              </Space>
            ),
          },
          {
            title: "部门",
            dataIndex: "department_name",
            render: (value: string | null | undefined) => value || "—",
          },
          {
            title: "状态",
            dataIndex: "enabled",
            width: 72,
            render: (value: boolean) => (
              <Tag color={value ? "success" : "default"}>{value ? "启用" : "停用"}</Tag>
            ),
          },
        ]}
      />
      <Flex justify="end" style={{ marginTop: 12 }}>
        <Pagination
          size="small"
          current={membersState.result.page}
          pageSize={20}
          total={membersState.result.total}
          showSizeChanger={false}
          showTotal={(total) => `共 ${total} 人`}
          onChange={(nextPage) => setPage(nextPage)}
        />
      </Flex>
    </Drawer>
  );
}

export type PermissionsPanelProps = PanelProps & {
  refreshRevision?: number | undefined;
  initialRoleId?: string | undefined;
  initialRoles?: IdentityRole[] | undefined;
  initialAgents?: Agent[] | undefined;
  initialGrants?: RoleAgentGrantsView | undefined;
};

export function PermissionsPanel({
  data,
  busy,
  action,
  selectedTenant,
  onTenantChange,
  onEditAgent,
  refreshRevision = 0,
  initialRoleId,
  initialRoles,
  initialAgents,
  initialGrants,
}: PermissionsPanelProps) {
  const isMocked = Boolean(initialRoles || initialAgents || initialGrants);
  const effectiveTenant = selectedTenant ?? data.organization?.id ?? data.tenants[0]?.id ?? "";

  // Role list query state (server-side paginated, 9 / 12 / 24 per page)
  const [roleKeyword, setRoleKeyword] = useState("");
  const [rolePage, setRolePage] = useState(1);
  const [rolePageSize, setRolePageSize] = useState(DEFAULT_PAGE_SIZE);
  const [roleRefresh, setRoleRefresh] = useState(0);

  // Per-tenant selected role state (preserved when switching tenants)
  const [selectedRoleByTenant, setSelectedRoleByTenant] = useState<Record<string, string>>({});
  const [pinnedRoleByKey, setPinnedRoleByKey] = useState<Record<string, IdentityRole>>(() => {
    const seededId = initialRoleId ?? initialGrants?.role_id;
    const match = seededId ? initialRoles?.find((item) => item.id === seededId) : undefined;
    return match && effectiveTenant ? { [roleKey(effectiveTenant, match.id)]: match } : {};
  });

  // Agent list query state (server-side paginated, 9 / 12 / 24 per page)
  const [agentKeyword, setAgentKeyword] = useState("");
  const [agentFilter, setAgentFilter] = useState<AssignmentFilter>("all");
  const [agentPage, setAgentPage] = useState(1);
  const [agentPageSize, setAgentPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [agentRefresh, setAgentRefresh] = useState(0);

  // Saved server baselines & revision-bound delta patches keyed by `${tenant}::${roleId}`
  const [grantsByKey, setGrantsByKey] = useState<Record<string, RoleAgentGrantsView>>(() =>
    initialGrants
      ? {
          [roleKey(initialGrants.tenant_id || effectiveTenant, initialGrants.role_id)]:
            initialGrants,
        }
      : {},
  );
  const [patchesByKey, setPatchesByKey] = useState<Record<string, RoleDraftPatch | undefined>>({});
  const [grantsLoadedToken, setGrantsLoadedToken] = useState<string>(() =>
    initialGrants
      ? `${roleKey(initialGrants.tenant_id || effectiveTenant, initialGrants.role_id)}#0#0`
      : "",
  );
  const [grantsError, setGrantsError] = useState("");

  // Drawers
  const [inspectAgent, setInspectAgent] = useState<Agent | null>(null);
  const [membersOpen, setMembersOpen] = useState(false);

  const rolePageState = useAdminPage<IdentityRole>(
    "/identity/roles",
    {
      tenant_id: effectiveTenant || undefined,
      keyword: roleKeyword || undefined,
      page: rolePage,
      page_size: rolePageSize,
    },
    isMocked ? "mocked" : `${effectiveTenant}#${refreshRevision}#${roleRefresh}`,
  );

  const rolesResult = useMemo(() => {
    if (initialRoles) {
      const q = roleKeyword.trim().toLowerCase();
      const filtered = q
        ? initialRoles.filter((item) => item.name.toLowerCase().includes(q))
        : initialRoles;
      const start = (rolePage - 1) * rolePageSize;
      return {
        items: filtered.slice(start, start + rolePageSize),
        total: filtered.length,
        page: rolePage,
        page_size: rolePageSize,
      };
    }
    return rolePageState.result;
  }, [initialRoles, roleKeyword, rolePage, rolePageSize, rolePageState.result]);

  const rolesLoading = initialRoles ? false : rolePageState.loading;
  const rolesError = initialRoles ? "" : rolePageState.error;

  const selectedRoleId =
    (effectiveTenant ? selectedRoleByTenant[effectiveTenant] : undefined) ??
    initialRoleId ??
    initialGrants?.role_id ??
    rolesResult.items[0]?.id;

  const currentKey =
    effectiveTenant && selectedRoleId ? roleKey(effectiveTenant, selectedRoleId) : "";

  const activeRoleFromPage = useMemo(
    () => rolesResult.items.find((item) => item.id === selectedRoleId) ?? null,
    [rolesResult.items, selectedRoleId],
  );

  useEffect(() => {
    if (isMocked || !selectedRoleId || !effectiveTenant || activeRoleFromPage) return;
    const targetKey = roleKey(effectiveTenant, selectedRoleId);
    const controller = new AbortController();
    void adminApi<IdentityRole>(
      `/identity/roles/${selectedRoleId}${queryString({ tenant_id: effectiveTenant })}`,
      { signal: controller.signal },
    )
      .then((role) => {
        if (!controller.signal.aborted) {
          setPinnedRoleByKey((prev) => ({ ...prev, [targetKey]: role }));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setPinnedRoleByKey((prev) => {
            if (!(targetKey in prev)) return prev;
            const next = { ...prev };
            delete next[targetKey];
            return next;
          });
        }
      });
    return () => controller.abort();
  }, [isMocked, selectedRoleId, effectiveTenant, activeRoleFromPage]);

  const activeRole =
    activeRoleFromPage ?? (currentKey ? (pinnedRoleByKey[currentKey] ?? null) : null);

  const expectedGrantsToken = currentKey ? `${currentKey}#${refreshRevision}#${agentRefresh}` : "";

  const applyFetchedGrants = useCallback(
    (k: string, token: string, result: RoleAgentGrantsView) => {
      setGrantsByKey((prev) => ({ ...prev, [k]: result }));
      // Untouched roles automatically follow fresh server grants; dirty patches keep their
      // original baseRevision and explicit added/removed deltas so a stale set is never
      // silently submitted with a fresh revision.
      setGrantsLoadedToken(token);
      setGrantsError("");
    },
    [],
  );

  const reloadRoleGrants = useCallback(
    async (tenant: string, roleId: string) => {
      const k = roleKey(tenant, roleId);
      const token = `${k}#${refreshRevision}#${agentRefresh}`;
      const result = await adminApi<RoleAgentGrantsView>(
        `/identity/roles/${roleId}/agents${queryString({ tenant_id: tenant })}`,
      );
      applyFetchedGrants(k, token, result);
      return result;
    },
    [refreshRevision, agentRefresh, applyFetchedGrants],
  );

  useEffect(() => {
    if (isMocked || !effectiveTenant || !selectedRoleId || !currentKey) return;
    const controller = new AbortController();
    const targetKey = currentKey;
    const targetToken = expectedGrantsToken;
    void adminApi<RoleAgentGrantsView>(
      `/identity/roles/${selectedRoleId}/agents${queryString({ tenant_id: effectiveTenant })}`,
      { signal: controller.signal },
    )
      .then((result) => {
        if (!controller.signal.aborted) {
          applyFetchedGrants(targetKey, targetToken, result);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setGrantsLoadedToken(targetToken);
          setGrantsError(describeError(cause));
        }
      });
    return () => controller.abort();
  }, [
    isMocked,
    effectiveTenant,
    selectedRoleId,
    currentKey,
    expectedGrantsToken,
    applyFetchedGrants,
  ]);

  const currentGrants = currentKey ? grantsByKey[currentKey] : undefined;
  const currentPatch = currentKey ? patchesByKey[currentKey] : undefined;
  const grantsLoading = Boolean(
    currentKey && !isMocked && grantsLoadedToken !== expectedGrantsToken,
  );
  const revisionDrifted = Boolean(
    currentGrants && currentPatch && currentPatch.baseRevision !== currentGrants.revision,
  );

  // Server-side paginated Agent directory filtered by tenant, keyword, and saved assignment
  const agentPageState = useAdminPage<Agent>(
    "/agents",
    {
      page: agentPage,
      page_size: agentPageSize,
      keyword: agentKeyword || undefined,
      tenant_id: effectiveTenant || undefined,
      role_id: selectedRoleId,
      assignment: selectedRoleId ? agentFilter : "all",
    },
    isMocked
      ? "mocked"
      : `${effectiveTenant}#${selectedRoleId ?? ""}#${refreshRevision}#${agentRefresh}`,
  );

  const agentsResult = useMemo(() => {
    if (initialAgents) {
      const q = agentKeyword.trim().toLowerCase();
      const savedSet = new Set(currentGrants?.agent_ids ?? []);
      const filtered = initialAgents.filter((agent) => {
        if (q && !effectiveAgentName(agent).toLowerCase().includes(q)) return false;
        if (agentFilter === "assigned" && !savedSet.has(agent.id)) return false;
        if (agentFilter === "unassigned" && savedSet.has(agent.id)) return false;
        return true;
      });
      const start = (agentPage - 1) * agentPageSize;
      return {
        items: filtered.slice(start, start + agentPageSize),
        total: filtered.length,
        page: agentPage,
        page_size: agentPageSize,
      };
    }
    return agentPageState.result;
  }, [
    initialAgents,
    agentKeyword,
    agentFilter,
    agentPage,
    agentPageSize,
    currentGrants,
    agentPageState.result,
  ]);

  const agentsLoading = initialAgents ? false : agentPageState.loading;
  const agentsError = initialAgents ? "" : agentPageState.error;

  const savedSet = useMemo(() => new Set(currentGrants?.agent_ids ?? []), [currentGrants]);
  const draftSet = useMemo(
    () => applyDraftPatch(currentGrants?.agent_ids ?? [], currentPatch),
    [currentGrants, currentPatch],
  );

  const diff = useMemo(() => {
    const added = [...draftSet].filter((id) => !savedSet.has(id));
    const removed = [...savedSet].filter((id) => !draftSet.has(id));
    return { added, removed, dirty: added.length > 0 || removed.length > 0 };
  }, [draftSet, savedSet]);

  const selectionLocked =
    !activeRole || !currentGrants || grantsLoading || agentsLoading || Boolean(busy);

  const eligibleTotal =
    currentGrants?.eligible_agent_count ??
    (initialAgents ? initialAgents.length : data.agents.length);

  function isRoleDirty(roleId: string): boolean {
    if (!effectiveTenant) return false;
    const k = roleKey(effectiveTenant, roleId);
    const patch = patchesByKey[k];
    if (!patch) return false;
    const baseline = grantsByKey[k]?.agent_ids;
    if (!baseline) return patch.added.length > 0 || patch.removed.length > 0;
    const baseSet = new Set(baseline);
    const effective = applyDraftPatch(baseline, patch);
    if (effective.size !== baseSet.size) return true;
    for (const id of effective) {
      if (!baseSet.has(id)) return true;
    }
    return false;
  }

  function displayRoleAgentCount(role: IdentityRole): number {
    if (!effectiveTenant) return role.agent_count ?? 0;
    const k = roleKey(effectiveTenant, role.id);
    const saved = grantsByKey[k];
    if (saved) {
      return applyDraftPatch(saved.agent_ids, patchesByKey[k]).size;
    }
    return role.agent_count ?? 0;
  }

  function toggleAgent(agentId: string) {
    if (selectionLocked || !currentKey || !currentGrants) return;
    setPatchesByKey((prev) => ({
      ...prev,
      [currentKey]: toggleDraftPatch(
        currentGrants.agent_ids,
        currentGrants.revision,
        prev[currentKey],
        agentId,
      ),
    }));
  }

  function selectCurrentPagePublished() {
    if (selectionLocked || !currentKey || !currentGrants) return;
    const pagePublishedIds = agentsResult.items
      .filter((agent) => agent.enabled && agent.published_version !== null)
      .map((agent) => agent.id);
    if (!pagePublishedIds.length) return;
    setPatchesByKey((prev) => ({
      ...prev,
      [currentKey]: addToDraftPatch(
        currentGrants.agent_ids,
        currentGrants.revision,
        prev[currentKey],
        pagePublishedIds,
      ),
    }));
  }

  function resetCurrentDraft() {
    if (!currentKey) return;
    setPatchesByKey((prev) => {
      if (!(currentKey in prev)) return prev;
      const next = { ...prev };
      delete next[currentKey];
      return next;
    });
  }

  function rebasePatchOntoLatest() {
    if (!currentKey || !currentGrants || !currentPatch) return;
    const saved = new Set(currentGrants.agent_ids);
    const added = currentPatch.added.filter((id) => !saved.has(id));
    const removed = currentPatch.removed.filter((id) => saved.has(id));
    setPatchesByKey((prev) => {
      if (added.length === 0 && removed.length === 0) {
        const next = { ...prev };
        delete next[currentKey];
        return next;
      }
      return {
        ...prev,
        [currentKey]: {
          baseRevision: currentGrants.revision,
          added,
          removed,
        },
      };
    });
  }

  async function saveCurrentDraft() {
    if (
      Boolean(busy) ||
      !activeRole ||
      !effectiveTenant ||
      !currentGrants ||
      !currentPatch ||
      !diff.dirty ||
      revisionDrifted
    ) {
      return;
    }
    const targetRoleId = activeRole.id;
    const targetTenant = effectiveTenant;
    const k = roleKey(targetTenant, targetRoleId);
    const payload = {
      agent_ids: [...draftSet].sort(),
      expected_revision: currentPatch.baseRevision,
    };
    const ok = await action(
      `role-agents-${targetRoleId}`,
      async () => {
        try {
          const updated = await adminApi<RoleAgentGrantsView>(
            `/identity/roles/${targetRoleId}/agents${queryString({ tenant_id: targetTenant })}`,
            {
              method: "PUT",
              body: JSON.stringify(payload),
            },
          );
          setGrantsByKey((prev) => ({ ...prev, [k]: updated }));
          setPatchesByKey((prev) => {
            const next = { ...prev };
            delete next[k];
            return next;
          });
          setRoleRefresh((value) => value + 1);
          setAgentRefresh((value) => value + 1);
        } catch (cause) {
          if (
            cause instanceof AdminApiError &&
            cause.status === 409 &&
            cause.code === "role_agents_conflict"
          ) {
            await reloadRoleGrants(targetTenant, targetRoleId).catch(() => undefined);
            setRoleRefresh((value) => value + 1);
            setAgentRefresh((value) => value + 1);
          }
          throw cause;
        }
      },
      `已保存“${activeRole.name}”的 Agent 权限分配`,
      { reload: false },
    );
    if (ok) {
      setGrantsError("");
    }
  }

  // Lookup maps for the Binding Drawer
  const modelNameMap = useMemo(
    () => new Map(data.models.map((item) => [item.id, item.display_name])),
    [data.models],
  );
  const toolMap = useMemo(() => new Map(data.tools.map((item) => [item.id, item])), [data.tools]);
  const kbNameMap = useMemo(
    () => new Map(data.knowledge.map((item) => [item.id, item.name])),
    [data.knowledge],
  );
  const skillNameMap = useMemo(
    () => new Map(data.skills.map((item) => [item.id, item.name])),
    [data.skills],
  );
  const uiNameMap = useMemo(
    () => new Map(data.uiComponents.map((item) => [item.id, item.display_name])),
    [data.uiComponents],
  );

  const inspectConfig = inspectAgent ? effectiveAgentConfig(inspectAgent) : null;

  return (
    <div className="eap-permissions-page">
      {/* Left Role List Column (Minimal: No role description, paginated 9/12/24) */}
      <Card
        className="eap-perm-roles-card"
        size="small"
        styles={{
          body: {
            display: "flex",
            flexDirection: "column",
            height: "100%",
            minHeight: 0,
            padding: 0,
          },
        }}
      >
        <div className="eap-perm-roles-head">
          <Flex align="center" justify="space-between" gap={8}>
            <Space size={6}>
              <ShieldCheck size={14} color="#155eef" />
              <Typography.Text strong style={{ fontSize: 13 }}>
                角色列表
              </Typography.Text>
            </Space>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              共 {rolesResult.total} 个
            </Typography.Text>
          </Flex>
          {data.tenants.length > 1 && (
            <TenantSelect
              tenants={data.tenants}
              value={effectiveTenant}
              onChange={(value) => {
                setRolePage(1);
                setAgentPage(1);
                setAgentFilter("all");
                onTenantChange?.(value);
              }}
            />
          )}
          <Input.Search
            allowClear
            size="small"
            placeholder="搜索角色名称..."
            aria-label="搜索角色"
            value={roleKeyword}
            onChange={(event) => {
              setRoleKeyword(event.target.value);
              setRolePage(1);
            }}
            onSearch={(value) => {
              setRoleKeyword(value.trim());
              setRolePage(1);
            }}
          />
        </div>

        <div className="eap-perm-roles-body">
          {rolesError && <Alert type="error" showIcon title={rolesError} style={{ margin: 10 }} />}
          <Spin spinning={rolesLoading}>
            {rolesResult.items.length === 0 && !rolesLoading ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无匹配角色"
                style={{ marginBlock: 28 }}
              />
            ) : (
              <div className="eap-perm-role-list" role="list" aria-label="角色列表">
                {rolesResult.items.map((role) => {
                  const active = role.id === selectedRoleId;
                  const dirty = isRoleDirty(role.id);
                  const count = displayRoleAgentCount(role);
                  return (
                    <div key={role.id} role="listitem">
                      <button
                        type="button"
                        aria-pressed={active}
                        className={`eap-perm-role-item ${active ? "is-active" : ""}`}
                        onClick={() => {
                          if (effectiveTenant) {
                            setSelectedRoleByTenant((prev) => ({
                              ...prev,
                              [effectiveTenant]: role.id,
                            }));
                          }
                          setAgentPage(1);
                        }}
                      >
                        <div className="eap-perm-role-top">
                          <span className="eap-perm-role-name-wrap">
                            <span
                              className={`eap-status-dot ${role.enabled ? "is-green" : "is-gray"}`}
                            />
                            <Typography.Text
                              strong
                              ellipsis={{ tooltip: role.name }}
                              className="eap-perm-role-name"
                            >
                              {role.name}
                            </Typography.Text>
                            {dirty && (
                              <Tag
                                color="warning"
                                style={{
                                  margin: 0,
                                  fontSize: 10,
                                  lineHeight: "16px",
                                  paddingInline: 4,
                                }}
                              >
                                待保存
                              </Tag>
                            )}
                          </span>
                          <span
                            className={`eap-perm-count-pill ${count > 0 ? "has-grants" : ""}`}
                            title={`已分配 ${count} 个 Agent`}
                          >
                            {count}/{eligibleTotal}
                          </span>
                        </div>
                        <div className="eap-perm-role-meta">
                          <span>{role.member_count} 名成员</span>
                          <span>{role.enabled ? "启用" : "已停用"}</span>
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </Spin>
        </div>

        <div className="eap-perm-roles-foot">
          <Pagination
            size="small"
            current={rolesResult.page}
            pageSize={rolePageSize}
            total={rolesResult.total}
            showSizeChanger
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            onChange={(page, size) => {
              if (size !== rolePageSize) {
                setRolePageSize(size);
                setRolePage(1);
              } else {
                setRolePage(page);
              }
            }}
          />
        </div>
      </Card>

      {/* Right Agent Allocation Card Workbench */}
      <Card
        className="eap-perm-agents-card"
        size="small"
        styles={{
          body: {
            display: "flex",
            flexDirection: "column",
            height: "100%",
            minHeight: 0,
            padding: 0,
          },
        }}
      >
        {!activeRole ? (
          <Flex flex={1} align="center" justify="center" style={{ padding: 32 }}>
            <Empty description={rolesLoading ? "加载角色中..." : "请在左侧选择一个角色"} />
          </Flex>
        ) : (
          <>
            {/* Top Role Context + Agent Filters Bar */}
            <div className="eap-perm-agents-head">
              <div className="eap-perm-agents-title">
                <Space size={8} align="center" wrap>
                  <Typography.Text strong style={{ fontSize: 14.5 }}>
                    {activeRole.name}
                  </Typography.Text>
                  <Tag color={activeRole.enabled ? "success" : "default"} style={{ margin: 0 }}>
                    {activeRole.enabled ? "启用" : "已停用"}
                  </Tag>
                  <Button
                    type="link"
                    size="small"
                    icon={<Users size={13} />}
                    style={{ paddingInline: 4 }}
                    onClick={() => setMembersOpen(true)}
                  >
                    {activeRole.member_count} 名成员
                  </Button>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    已选 <strong style={{ color: "#101828" }}>{draftSet.size}</strong> /{" "}
                    {eligibleTotal}
                  </Typography.Text>
                </Space>
              </div>
              <Space size={8} wrap>
                <Input.Search
                  allowClear
                  size="small"
                  style={{ width: 180 }}
                  placeholder="搜索 Agent..."
                  aria-label="搜索 Agent"
                  value={agentKeyword}
                  onChange={(event) => {
                    setAgentKeyword(event.target.value);
                    setAgentPage(1);
                  }}
                  onSearch={(value) => {
                    setAgentKeyword(value.trim());
                    setAgentPage(1);
                  }}
                />
                <Segmented<AssignmentFilter>
                  size="small"
                  value={agentFilter}
                  options={[
                    { label: "全部", value: "all" },
                    { label: "已分配", value: "assigned" },
                    { label: "未分配", value: "unassigned" },
                  ]}
                  onChange={(value) => {
                    setAgentFilter(value);
                    setAgentPage(1);
                  }}
                />
                <Button
                  size="small"
                  disabled={selectionLocked}
                  onClick={selectCurrentPagePublished}
                >
                  全选本页已发布
                </Button>
              </Space>
            </div>

            {!activeRole.enabled && (
              <Alert
                type="warning"
                showIcon
                style={{ margin: "12px 16px 0" }}
                title="该角色当前已停用：仍可提前维护 Agent 分配，待角色重新启用后自动对成员生效。"
              />
            )}
            {revisionDrifted && (
              <Alert
                type="warning"
                showIcon
                style={{ margin: "12px 16px 0" }}
                title="该角色的线上 Agent 分配已发生变更，当前保留了您的未保存勾选。请核对最新基线后再确认覆盖或重置。"
                action={
                  <Space size={6}>
                    <Button size="small" type="primary" onClick={rebasePatchOntoLatest}>
                      基于最新基线继续
                    </Button>
                    <Button size="small" onClick={resetCurrentDraft}>
                      放弃并重置
                    </Button>
                  </Space>
                }
              />
            )}
            {(grantsError || agentsError) && (
              <Alert
                type="error"
                showIcon
                style={{ margin: "12px 16px 0" }}
                title={grantsError || agentsError}
              />
            )}

            {/* Agent Cards Grid (AgentsPanel card aesthetic, ZERO description text) */}
            <div className="eap-perm-agents-body">
              <Spin spinning={agentsLoading || grantsLoading}>
                {agentsResult.items.length === 0 && !agentsLoading ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="当前筛选条件下暂无 Agent"
                    style={{ marginBlock: 48 }}
                  />
                ) : (
                  <Row gutter={[14, 14]}>
                    {agentsResult.items.map((agent) => {
                      const cfg = effectiveAgentConfig(agent);
                      const title = effectiveAgentName(agent);
                      const avatar = pickAvatar(agent.id);
                      const checked = draftSet.has(agent.id);
                      const wasSaved = savedSet.has(agent.id);
                      const changed = Boolean(currentGrants) && checked !== wasSaved;
                      const isPublished = agent.published_version !== null;
                      return (
                        <Col key={agent.id} xs={24} md={12} xl={8}>
                          <Card
                            role="article"
                            aria-label={title}
                            className={`eap-agent-card eap-perm-agent-card ${checked ? "is-selected" : ""}`}
                            onClick={() => toggleAgent(agent.id)}
                          >
                            {!isPublished && <span className="eap-agent-draft">草稿</span>}
                            <div className="eap-perm-card-main">
                              <span
                                className="eap-agent-card-avatar"
                                style={{ background: avatar.bg, color: avatar.color }}
                              >
                                {title.slice(0, 1)}
                              </span>
                              <div className="eap-perm-card-title-col">
                                <Typography.Text
                                  strong
                                  ellipsis={{ tooltip: title }}
                                  style={{ fontSize: 14, lineHeight: "22px", display: "block" }}
                                >
                                  {title}
                                </Typography.Text>
                                <Space size={4} wrap style={{ marginTop: 4 }}>
                                  {isPublished ? (
                                    <span className="eap-corner-badge is-published">
                                      v{agent.published_version}
                                    </span>
                                  ) : (
                                    <span className="eap-corner-badge">未发布</span>
                                  )}
                                  {!agent.enabled && <span className="eap-agent-off">已停用</span>}
                                  {changed && (
                                    <Tag
                                      color={checked ? "blue" : "error"}
                                      style={{
                                        margin: 0,
                                        fontSize: 10.5,
                                        lineHeight: "17px",
                                        paddingInline: 5,
                                      }}
                                    >
                                      {checked ? "+新增" : "-移除"}
                                    </Tag>
                                  )}
                                </Space>
                              </div>
                              <div
                                className="eap-perm-card-check"
                                onClick={(event) => event.stopPropagation()}
                              >
                                <Checkbox
                                  aria-label={`分配 ${title}`}
                                  checked={checked}
                                  disabled={selectionLocked}
                                  onChange={() => toggleAgent(agent.id)}
                                />
                              </div>
                            </div>

                            <div className="eap-agent-card-bottom">
                              <span title="已绑定工具数">
                                <Wrench size={13} /> {cfg.tools.length}
                              </span>
                              <span title="已绑定知识库数">
                                <BookOpen size={13} /> {cfg.knowledge_bases.length}
                              </span>
                              <Button
                                type="link"
                                size="small"
                                className="eap-perm-card-inspect"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setInspectAgent(agent);
                                }}
                              >
                                查看绑定
                              </Button>
                            </div>
                          </Card>
                        </Col>
                      );
                    })}
                  </Row>
                )}
              </Spin>
            </div>

            {/* Agent Pagination (9 / 12 / 24 per page) + Sticky Save Bar */}
            <div className="eap-perm-agents-pager">
              <Pagination
                size="small"
                current={agentsResult.page}
                pageSize={agentPageSize}
                total={agentsResult.total}
                showSizeChanger
                pageSizeOptions={PAGE_SIZE_OPTIONS}
                showTotal={(total) => `共 ${total} 个 Agent`}
                onChange={(page, size) => {
                  if (size !== agentPageSize) {
                    setAgentPageSize(size);
                    setAgentPage(1);
                  } else {
                    setAgentPage(page);
                  }
                }}
              />
            </div>

            <div className="eap-perm-save-bar">
              <div className="eap-perm-save-summary">
                {diff.dirty ? (
                  <Space size={8}>
                    <span className="eap-status-dot is-amber" />
                    <Typography.Text style={{ fontSize: 12.5 }}>
                      待保存变更：
                      {diff.added.length > 0 && (
                        <strong style={{ color: "#155eef", marginLeft: 4 }}>
                          +{diff.added.length} 新增
                        </strong>
                      )}
                      {diff.removed.length > 0 && (
                        <strong style={{ color: "#d92d20", marginLeft: 6 }}>
                          -{diff.removed.length} 移除
                        </strong>
                      )}
                    </Typography.Text>
                  </Space>
                ) : (
                  <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                    当前分配与线上生效配置一致
                  </Typography.Text>
                )}
              </div>
              <Space size={8}>
                <Button
                  size="small"
                  icon={<RotateCcw size={13} />}
                  disabled={!diff.dirty || Boolean(busy)}
                  onClick={resetCurrentDraft}
                >
                  重置
                </Button>
                <Button
                  type="primary"
                  size="small"
                  icon={<Save size={13} />}
                  disabled={!diff.dirty || grantsLoading || revisionDrifted || Boolean(busy)}
                  loading={busy === `role-agents-${activeRole.id}`}
                  onClick={() => void saveCurrentDraft()}
                >
                  保存分配
                </Button>
              </Space>
            </div>
          </>
        )}
      </Card>

      {/* Agent Binding & Description Drawer */}
      <Drawer
        title={inspectAgent ? `${effectiveAgentName(inspectAgent)} · 绑定详情` : "绑定详情"}
        open={inspectAgent !== null}
        width={420}
        onClose={() => setInspectAgent(null)}
        extra={
          inspectAgent &&
          onEditAgent && (
            <Button
              size="small"
              icon={<ExternalLink size={13} />}
              onClick={() => {
                const id = inspectAgent.id;
                setInspectAgent(null);
                onEditAgent(id);
              }}
            >
              编辑编排
            </Button>
          )
        }
      >
        {inspectAgent && inspectConfig && (
          <Flex vertical gap={16}>
            {inspectAgent.published_version === null && (
              <Alert
                type="info"
                showIcon
                title="该 Agent 尚未发布，以下展示草稿配置；可提前授权，发布后即对角色成员可见。"
              />
            )}
            <Descriptions
              column={1}
              bordered
              size="small"
              items={[
                {
                  key: "status",
                  label: "发布状态",
                  children:
                    inspectAgent.published_version !== null ? (
                      <Space size={6}>
                        <Tag color="success">已发布 v{inspectAgent.published_version}</Tag>
                        {!inspectAgent.enabled && <Tag>已停用</Tag>}
                      </Space>
                    ) : (
                      <Tag>草稿（未发布）</Tag>
                    ),
                },
                {
                  key: "description",
                  label: "说明",
                  children: inspectConfig.description || "暂无说明",
                },
                {
                  key: "model",
                  label: "默认模型",
                  children: modelNameMap.get(inspectConfig.model_id) ?? inspectConfig.model_id,
                },
              ]}
            />

            <div>
              <Typography.Text strong style={{ fontSize: 13, display: "block", marginBottom: 8 }}>
                已绑定工具（{inspectConfig.tools.length}）
              </Typography.Text>
              {inspectConfig.tools.length === 0 ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  未绑定工具
                </Typography.Text>
              ) : (
                <Space wrap size={[6, 6]}>
                  {inspectConfig.tools.map((ref) => {
                    const tool = toolMap.get(ref.id);
                    const label = tool?.display_name || tool?.name || ref.id;
                    const needsConfirm = Boolean(tool?.requires_confirmation);
                    return (
                      <Tag
                        key={`${ref.id}@${ref.version}`}
                        color={needsConfirm ? "warning" : "default"}
                        style={{ margin: 0 }}
                      >
                        {label}
                        {needsConfirm ? "（写确认）" : ""}
                      </Tag>
                    );
                  })}
                </Space>
              )}
            </div>

            <div>
              <Typography.Text strong style={{ fontSize: 13, display: "block", marginBottom: 8 }}>
                已绑定知识库（{inspectConfig.knowledge_bases.length}）
              </Typography.Text>
              {inspectConfig.knowledge_bases.length === 0 ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  未绑定知识库
                </Typography.Text>
              ) : (
                <Space wrap size={[6, 6]}>
                  {inspectConfig.knowledge_bases.map((kbId) => (
                    <Tag key={kbId} color="blue" style={{ margin: 0 }}>
                      {kbNameMap.get(kbId) ?? kbId}
                    </Tag>
                  ))}
                </Space>
              )}
            </div>

            <div>
              <Typography.Text strong style={{ fontSize: 13, display: "block", marginBottom: 8 }}>
                已绑定 Skills（{inspectConfig.skills.length}）
              </Typography.Text>
              {inspectConfig.skills.length === 0 ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  未绑定 Skill
                </Typography.Text>
              ) : (
                <Space wrap size={[6, 6]}>
                  {inspectConfig.skills.map((ref) => (
                    <Tag key={`${ref.id}@${ref.version}`} color="green" style={{ margin: 0 }}>
                      {skillNameMap.get(ref.id) ?? ref.id} · v{ref.version}
                    </Tag>
                  ))}
                </Space>
              )}
            </div>

            <div>
              <Typography.Text strong style={{ fontSize: 13, display: "block", marginBottom: 8 }}>
                已绑定卡片组件（{inspectConfig.ui_components.length}）
              </Typography.Text>
              {inspectConfig.ui_components.length === 0 ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  未绑定自定义组件
                </Typography.Text>
              ) : (
                <Space wrap size={[6, 6]}>
                  {inspectConfig.ui_components.map((ref) => (
                    <Tag key={`${ref.id}@${ref.version}`} color="purple" style={{ margin: 0 }}>
                      {uiNameMap.get(ref.id) ?? ref.id}
                    </Tag>
                  ))}
                </Space>
              )}
            </div>
          </Flex>
        )}
      </Drawer>

      {/* Conditional Role Members Drawer (fires request only while open) */}
      {membersOpen && activeRole && !isMocked && (
        <RoleMembersDrawer
          tenantId={effectiveTenant}
          role={activeRole}
          onClose={() => setMembersOpen(false)}
        />
      )}
    </div>
  );
}
