import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  Checkbox,
  Empty,
  Flex,
  Input,
  Progress,
  Segmented,
  Skeleton,
  Space,
  Statistic,
  Tag,
  Typography,
  message,
} from "antd";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Bot,
  Check,
  Eye,
  FileText,
  Info,
  Search,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";
import { adminApi, describeError } from "./api";
import type { Agent, IdentityRole, PanelProps, ResourceGrant } from "./catalog";

type AssignmentFilter = "all" | "assigned" | "unassigned";

const agentIconByIndex = [Bot, Wrench, BookOpen, FileText, BarChart3];

function agentName(agent: Agent) {
  return agent.draft.name || "未命名 Agent";
}

function agentStatus(agent: Agent) {
  if (!agent.enabled) return { label: "已停用", color: "warning" as const };
  if (agent.published_version === null) return { label: "未发布", color: "default" as const };
  return { label: `已发布 v${agent.published_version}`, color: "success" as const };
}

function getAgentResources(role: IdentityRole) {
  return role.resources.filter((grant) => grant.resource_type === "agent");
}

function resourceIds(resources: ResourceGrant[]) {
  return new Set(resources.map((grant) => grant.resource_id));
}

function useRoleDetail(selectedRoleId: string | undefined, onError: (error: unknown) => void) {
  const [role, setRole] = useState<IdentityRole | null>(null);
  const [failedRoleId, setFailedRoleId] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedRoleId) return;
    let active = true;
    void adminApi<IdentityRole>(`/identity/roles/${selectedRoleId}`)
      .then((item) => {
        if (active) {
          setRole(item);
          setFailedRoleId(null);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setFailedRoleId(selectedRoleId);
          onError(error);
        }
      });
    return () => {
      active = false;
    };
  }, [onError, selectedRoleId]);

  return {
    role: role?.id === selectedRoleId ? role : null,
    loadingRole: Boolean(
      selectedRoleId && role?.id !== selectedRoleId && failedRoleId !== selectedRoleId,
    ),
    updateRole: setRole,
  };
}

export function PermissionsPanel({ data, loading, busy, action }: PanelProps) {
  const [roleId, setRoleId] = useState<string | undefined>(() => data.roles[0]?.id);
  const [roleSearch, setRoleSearch] = useState("");
  const [agentSearch, setAgentSearch] = useState("");
  const [filter, setFilter] = useState<AssignmentFilter>("all");
  const [draftAgentIds, setDraftAgentIds] = useState<Record<string, string[]>>({});
  const [messageApi, contextHolder] = message.useMessage();
  const selectedRoleId =
    roleId && data.roles.some((item) => item.id === roleId) ? roleId : data.roles[0]?.id;
  const onRoleError = useMemo(
    () => (error: unknown) => messageApi.error(describeError(error)),
    [messageApi],
  );
  const { role, loadingRole, updateRole } = useRoleDetail(selectedRoleId, onRoleError);
  const saving = busy.startsWith("permission-save-");

  const filteredRoles = useMemo(() => {
    const normalized = roleSearch.trim().toLowerCase();
    if (!normalized) return data.roles;
    return data.roles.filter((item) =>
      [item.name, item.description].some((value) => value.toLowerCase().includes(normalized)),
    );
  }, [data.roles, roleSearch]);

  const publishedAgents = data.agents.filter(
    (agent) => agent.enabled && agent.published_version !== null,
  );
  const agentRelations = data.roles.reduce(
    (total, item) => total + getAgentResources(item).length,
    0,
  );
  const attentionCount =
    data.roles.filter((item) => !item.enabled).length +
    data.agents.filter((agent) => !agent.enabled || agent.published_version === null).length;
  const memberCount = (id: string) =>
    data.users.filter((user) => user.role_ids?.includes(id)).length;
  const roleAgentCount = (id: string) => {
    const current = data.roles.find((item) => item.id === id);
    return current ? getAgentResources(current).length : 0;
  };
  const availableMemberCount = (agentId: string) =>
    data.users.filter(
      (user) =>
        user.enabled &&
        user.role_ids?.some((id) => {
          const item = data.roles.find((candidate) => candidate.id === id);
          return (
            item?.enabled && getAgentResources(item).some((grant) => grant.resource_id === agentId)
          );
        }),
    ).length;
  const availableRoleCount = (agentId: string) =>
    data.roles.filter(
      (item) =>
        item.enabled && getAgentResources(item).some((grant) => grant.resource_id === agentId),
    ).length;

  const selectedRoleAgentIds = new Set(
    role ? (draftAgentIds[role.id] ?? [...resourceIds(getAgentResources(role))]) : [],
  );
  const selectedRoleStoredIds = role ? resourceIds(getAgentResources(role)) : new Set<string>();
  const selectedRoleHasChanges =
    role !== null &&
    (selectedRoleAgentIds.size !== selectedRoleStoredIds.size ||
      [...selectedRoleAgentIds].some((id) => !selectedRoleStoredIds.has(id)));
  const visibleAgents = data.agents.filter((agent) => {
    const matchesSearch = [agentName(agent), agent.draft.description].some((value) =>
      value.toLowerCase().includes(agentSearch.trim().toLowerCase()),
    );
    if (!matchesSearch) return false;
    if (filter === "assigned") return selectedRoleAgentIds.has(agent.id);
    if (filter === "unassigned") return !selectedRoleAgentIds.has(agent.id);
    return true;
  });
  const selectableAgents = data.agents.filter(
    (agent) => agent.enabled && agent.published_version !== null,
  );
  const allSelectableSelected =
    selectableAgents.length > 0 &&
    selectableAgents.every((agent) => selectedRoleAgentIds.has(agent.id));

  function selectRole(id: string) {
    setRoleId(id);
    setFilter("all");
    setAgentSearch("");
  }

  function setAgentAssignment(agentId: string, checked: boolean) {
    if (!role) return;
    setDraftAgentIds((current) => {
      const currentIds = current[role.id] ?? [...resourceIds(getAgentResources(role))];
      return {
        ...current,
        [role.id]: checked
          ? [...new Set([...currentIds, agentId])]
          : currentIds.filter((id) => id !== agentId),
      };
    });
  }

  function selectAllSelectable(checked: boolean) {
    if (!role) return;
    setDraftAgentIds((current) => {
      const currentIds = current[role.id] ?? [...resourceIds(getAgentResources(role))];
      return {
        ...current,
        [role.id]: checked
          ? [...new Set([...currentIds, ...selectableAgents.map((agent) => agent.id)])]
          : currentIds.filter((id) => !selectableAgents.some((agent) => agent.id === id)),
      };
    });
  }

  async function save() {
    if (!role || role.id !== selectedRoleId) return;
    const selectedIds = [...selectedRoleAgentIds];
    const nextResources = [
      ...role.resources.filter((grant) => grant.resource_type !== "agent"),
      ...selectedIds.map((resource_id) => ({ resource_type: "agent" as const, resource_id })),
    ];
    const nextPermissions = [...new Set([...role.permissions, "chat.use", "agent.use"])].filter(
      (permission) =>
        !["tool.use", "skill.use", "knowledge_base.use", "ui_component.use"].includes(permission),
    );
    await action(
      `permission-save-${role.id}`,
      async () => {
        const updated = await adminApi<IdentityRole>(`/identity/roles/${role.id}`, {
          method: "PUT",
          body: JSON.stringify({
            name: role.name,
            description: role.description,
            enabled: role.enabled,
            permissions: nextPermissions,
            resources: nextResources,
          }),
        });
        updateRole(updated);
        setDraftAgentIds((current) => {
          const next = { ...current };
          delete next[role.id];
          return next;
        });
      },
      "权限分配已保存",
    );
  }

  return (
    <>
      {contextHolder}
      <Flex vertical gap={16}>
        <Alert
          type="info"
          showIcon
          icon={<ShieldCheck size={16} />}
          title="Agent 是成员使用权限的唯一业务粒度"
          description="工具、Skill、知识库和交互组件跟随 Agent 的已发布配置生效。成员通过角色获得 Agent 使用资格，成员拥有多个角色时取授权并集。"
        />

        <div className="eap-permission-stat-grid">
          <Card size="small">
            <Statistic
              title="企业成员"
              value={data.users.filter((item) => item.enabled).length}
              prefix={<Users size={18} />}
              suffix="人"
            />
          </Card>
          <Card size="small">
            <Statistic
              title="可用 Agent"
              value={publishedAgents.length}
              prefix={<Bot size={18} />}
              suffix={`/ ${data.agents.length}`}
            />
          </Card>
          <Card size="small">
            <Statistic
              title="角色分配关系"
              value={agentRelations}
              prefix={<Check size={18} />}
              suffix="条"
            />
          </Card>
          <Card size="small">
            <Statistic
              title="待处理"
              value={attentionCount}
              prefix={<AlertTriangle size={18} />}
              suffix="项"
            />
          </Card>
        </div>

        <div className="eap-permission-layout">
          <Card
            className="eap-permission-roles"
            title={
              <Flex justify="space-between" align="center">
                <Typography.Text strong>角色</Typography.Text>
                <Typography.Text type="secondary">{data.roles.length}</Typography.Text>
              </Flex>
            }
            styles={{ body: { padding: 0 } }}
          >
            <div className="eap-permission-role-search">
              <Input
                prefix={<Search size={15} />}
                aria-label="搜索角色"
                placeholder="搜索角色"
                allowClear
                value={roleSearch}
                onChange={(event) => setRoleSearch(event.target.value)}
              />
            </div>
            <div role="list" aria-label="角色列表">
              {loading ? (
                <div style={{ padding: 16 }}>
                  <Skeleton active paragraph={{ rows: 5 }} />
                </div>
              ) : filteredRoles.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无角色" />
              ) : (
                filteredRoles.map((item) => {
                  const members = memberCount(item.id);
                  const assigned = roleAgentCount(item.id);
                  const ratio = data.agents.length
                    ? Math.round((assigned / data.agents.length) * 100)
                    : 0;
                  return (
                    <div
                      role="listitem"
                      key={item.id}
                      className={`eap-permission-role-item ${item.id === selectedRoleId ? "is-selected" : ""}`}
                      onClick={() => selectRole(item.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") selectRole(item.id);
                      }}
                      tabIndex={0}
                    >
                      <Flex vertical gap={4} style={{ width: "100%" }}>
                        <Flex justify="space-between" align="center" gap={8}>
                          <Typography.Text strong ellipsis={{ tooltip: item.name }}>
                            {item.name}
                          </Typography.Text>
                          {!item.enabled && <Tag color="warning">已停用</Tag>}
                        </Flex>
                        <Typography.Text type="secondary" ellipsis>
                          {members} 位成员 · {assigned} 个 Agent
                        </Typography.Text>
                        <Progress
                          percent={ratio}
                          showInfo={false}
                          size="small"
                          {...(item.id === selectedRoleId ? { strokeColor: "#1677ff" } : {})}
                        />
                      </Flex>
                    </div>
                  );
                })
              )}
            </div>
          </Card>

          <Card
            className="eap-permission-editor"
            title={
              role ? (
                <Flex vertical gap={4}>
                  <Flex align="center" gap={8} wrap>
                    <Typography.Title level={4} style={{ margin: 0 }}>
                      {role.name}
                    </Typography.Title>
                    <Badge
                      status={role.enabled ? "success" : "default"}
                      text={role.enabled ? "启用中" : "已停用"}
                    />
                  </Flex>
                  <Typography.Text type="secondary" ellipsis>
                    {role.description || "为角色勾选需要开放的 Agent。"}
                  </Typography.Text>
                </Flex>
              ) : (
                <Skeleton active paragraph={{ rows: 1 }} />
              )
            }
            extra={
              <Space wrap>
                {role && (
                  <Button
                    icon={<Users size={15} />}
                    onClick={() => messageApi.info(`该角色关联 ${memberCount(role.id)} 位成员`)}
                  >
                    查看成员 {memberCount(role.id)} 人
                  </Button>
                )}
                <Button
                  type="primary"
                  icon={<Check size={15} />}
                  disabled={!role || loadingRole || !selectedRoleHasChanges}
                  loading={saving}
                  onClick={() => void save()}
                >
                  保存分配
                </Button>
              </Space>
            }
            styles={{ body: { padding: 0 } }}
          >
            {loadingRole || !role ? (
              <div style={{ padding: 24 }}>
                <Skeleton active paragraph={{ rows: 7 }} />
              </div>
            ) : (
              <>
                <div className="eap-permission-toolbar">
                  <Segmented
                    aria-label="筛选 Agent"
                    value={filter}
                    onChange={(value) => setFilter(value as AssignmentFilter)}
                    options={[
                      { label: `全部 ${data.agents.length}`, value: "all" },
                      { label: `已分配 ${selectedRoleAgentIds.size}`, value: "assigned" },
                      {
                        label: `未分配 ${Math.max(0, data.agents.length - selectedRoleAgentIds.size)}`,
                        value: "unassigned",
                      },
                    ]}
                  />
                  <Space wrap>
                    <Input
                      prefix={<Search size={15} />}
                      aria-label="搜索 Agent"
                      placeholder="搜索 Agent"
                      allowClear
                      value={agentSearch}
                      onChange={(event) => setAgentSearch(event.target.value)}
                    />
                    <Checkbox
                      aria-label="全选可用 Agent"
                      checked={allSelectableSelected}
                      indeterminate={
                        [...selectedRoleAgentIds].some((id) =>
                          selectableAgents.some((agent) => agent.id === id),
                        ) && !allSelectableSelected
                      }
                      onChange={(event) => selectAllSelectable(event.target.checked)}
                    >
                      全选可用
                    </Checkbox>
                  </Space>
                </div>
                <div className="eap-permission-agent-list">
                  {visibleAgents.length === 0 ? (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的 Agent" />
                  ) : (
                    visibleAgents.map((agent, index) => {
                      const Icon = agentIconByIndex[index % agentIconByIndex.length] ?? Bot;
                      const status = agentStatus(agent);
                      const selected = selectedRoleAgentIds.has(agent.id);
                      const selectable = agent.enabled && agent.published_version !== null;
                      const toolCount = agent.draft.tools.length;
                      const skillCount = agent.draft.skills.length;
                      const knowledgeCount = agent.draft.knowledge_bases.length;
                      const uiCount = agent.draft.ui_components.length;
                      return (
                        <div className="eap-permission-agent-row" key={agent.id}>
                          <Checkbox
                            aria-label={`分配 ${agentName(agent)}`}
                            checked={selected}
                            disabled={!selectable && !selected}
                            onChange={(event) => setAgentAssignment(agent.id, event.target.checked)}
                          />
                          <Avatar
                            shape="square"
                            className="eap-permission-agent-icon"
                            icon={<Icon size={18} />}
                          />
                          <div className="eap-permission-agent-main">
                            <Flex align="center" gap={8} wrap>
                              <Typography.Text strong>{agentName(agent)}</Typography.Text>
                              <Tag color={status.color}>{status.label}</Tag>
                            </Flex>
                            <Typography.Text type="secondary">
                              {agent.draft.description || "暂无描述"}
                            </Typography.Text>
                            <Space size={[6, 4]} wrap>
                              <Tag bordered={false}>{toolCount} 工具</Tag>
                              <Tag bordered={false}>{skillCount} Skill</Tag>
                              <Tag bordered={false}>{knowledgeCount} 知识库</Tag>
                              {uiCount > 0 && <Tag bordered={false}>{uiCount} 组件</Tag>}
                            </Space>
                          </div>
                          <div className="eap-permission-agent-audience">
                            <Typography.Text strong>
                              {availableMemberCount(agent.id)} 人可用
                            </Typography.Text>
                            <Typography.Text type="secondary">
                              {selectable
                                ? `${availableRoleCount(agent.id)} 个角色分配`
                                : agent.enabled
                                  ? "发布后可分配"
                                  : "不可用 · 已停用"}
                            </Typography.Text>
                            <Button
                              type="link"
                              size="small"
                              icon={<Eye size={14} />}
                              onClick={() =>
                                messageApi.info(
                                  `${agentName(agent)} 已配置 ${toolCount} 个工具、${skillCount} 个 Skill、${knowledgeCount} 个知识库${uiCount ? `、${uiCount} 个组件` : ""}`,
                                )
                              }
                            >
                              查看配置
                            </Button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
                <div className="eap-permission-footer">
                  <Flex align="center" gap={8}>
                    <Info size={15} />
                    <Typography.Text type="secondary">
                      已分配 {selectedRoleAgentIds.size} 个 Agent ·{" "}
                      {
                        [...selectedRoleAgentIds].filter((id) =>
                          publishedAgents.some((agent) => agent.id === id),
                        ).length
                      }{" "}
                      个处于可用状态
                    </Typography.Text>
                  </Flex>
                  <Button
                    type="primary"
                    icon={<Check size={15} />}
                    disabled={!selectedRoleHasChanges}
                    loading={saving}
                    onClick={() => void save()}
                  >
                    保存分配
                  </Button>
                </div>
              </>
            )}
          </Card>
        </div>
      </Flex>
    </>
  );
}
