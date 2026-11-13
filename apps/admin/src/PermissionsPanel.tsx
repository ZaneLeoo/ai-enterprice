import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Table,
  Checkbox,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  Modal,
  Pagination,
  Radio,
  Segmented,
  Skeleton,
  Space,
  Tag,
  Typography,
} from "antd";
import {
  BarChart3,
  BookOpen,
  Bot,
  Check,
  FileText,
  RotateCcw,
  Search,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import { adminApi, describeError } from "./api";
import type { Agent, IdentityRole, IdentityUser, PanelProps } from "./catalog";
import { IdentityCard, TenantSelect } from "./IdentityManagement";
import { useAdminPage, useIdentityFilters } from "./pagination";

const AGENT_ICONS = [Bot, Wrench, BookOpen, FileText, BarChart3];
const AGENT_PAGE_SIZE = 10;

type AssignmentFilter = "all" | "assigned" | "unassigned";

function agentName(agent: Agent) {
  return agent.draft.name || "未命名 Agent";
}

export function PermissionsPanel({
  data,
  loading,
  busy,
  action,
  selectedTenant,
  onTenantChange,
  onEditAgent,
  initialRoleId,
}: PanelProps & { initialRoleId?: string | undefined }) {
  const [roleId, setRoleId] = useState<string | undefined>(initialRoleId);
  const roleTable = useIdentityFilters();
  const [roleError, setRoleError] = useState("");
  const [agentPage, setAgentPage] = useState(1);
  const [agentSearch, setAgentSearch] = useState("");
  const [filter, setFilter] = useState<AssignmentFilter>("all");
  const [draftIds, setDraftIds] = useState<Set<string> | null>(null);
  const [role, setRole] = useState<IdentityRole | null>(null);
  const [roleLoadId, setRoleLoadId] = useState<string | null>(null);
  const [membersOpen, setMembersOpen] = useState(false);
  const {
    result: roleResult,
    loading: rolesLoading,
    error: rolesError,
  } = useAdminPage<IdentityRole>(
    "/identity/roles",
    {
      tenant_id: selectedTenant,
      ...roleTable.query,
      page: roleTable.page,
      page_size: roleTable.pageSize,
    },
    data,
  );
  const selectedRoleId = roleId ?? data.roles[0]?.id;
  const roleLoading = !!selectedRoleId && roleLoadId !== selectedRoleId;
  const saving = busy.startsWith("permission-save-");

  useEffect(() => {
    if (!selectedRoleId) return;
    let active = true;
    void adminApi<IdentityRole>(
      `/identity/roles/${selectedRoleId}?tenant_id=${selectedTenant ?? ""}`,
    )
      .then((item) => {
        if (active) {
          setRole(item);
          setDraftIds(null);
          setRoleLoadId(selectedRoleId);
          setRoleError("");
        }
      })
      .catch((cause) => {
        if (active) {
          setRole(null);
          setRoleError(describeError(cause));
          setRoleLoadId(selectedRoleId);
        }
      });
    return () => {
      active = false;
    };
  }, [selectedRoleId, selectedTenant]);

  const storedIds = useMemo(() => new Set(role?.agent_ids ?? []), [role]);
  const selectedIds = draftIds ?? storedIds;
  const hasChanges =
    selectedIds.size !== storedIds.size || [...selectedIds].some((id) => !storedIds.has(id));
  const addedCount = [...selectedIds].filter((id) => !storedIds.has(id)).length;
  const removedCount = [...storedIds].filter((id) => !selectedIds.has(id)).length;
  const visibleAgents = data.agents.filter((agent) => {
    if (
      ![agentName(agent), agent.draft.description].some((value) =>
        value.toLowerCase().includes(agentSearch.toLowerCase()),
      )
    )
      return false;
    if (filter === "assigned") return selectedIds.has(agent.id);
    if (filter === "unassigned") return !selectedIds.has(agent.id);
    return true;
  });
  const agentPageCount = Math.max(1, Math.ceil(visibleAgents.length / AGENT_PAGE_SIZE));
  const currentAgentPage = Math.min(agentPage, agentPageCount);
  const pageAgents = visibleAgents.slice(
    (currentAgentPage - 1) * AGENT_PAGE_SIZE,
    currentAgentPage * AGENT_PAGE_SIZE,
  );
  const selectableVisible = pageAgents.filter(
    (agent) => agent.enabled && agent.published_version !== null,
  );
  const members = data.users.filter((user) => user.role_ids?.includes(role?.id ?? ""));

  function selectRole(id: string) {
    const proceed = () => {
      setRoleId(id);
      setDraftIds(null);
      setAgentSearch("");
      setFilter("all");
    };
    if (hasChanges) {
      Modal.confirm({
        title: "放弃未保存的权限修改？",
        content: "切换角色后，当前修改将丢失。",
        okText: "放弃修改",
        cancelText: "继续编辑",
        onOk: proceed,
      });
    } else proceed();
  }

  function setAssignment(agentId: string, checked: boolean) {
    const next = new Set(selectedIds);
    if (checked) next.add(agentId);
    else next.delete(agentId);
    setDraftIds(next);
  }

  function selectVisible(checked: boolean) {
    const next = new Set(selectedIds);
    selectableVisible.forEach((agent) => {
      if (checked) next.add(agent.id);
      else next.delete(agent.id);
    });
    setDraftIds(next);
  }

  async function save() {
    if (!role) return;
    await action(
      `permission-save-${role.id}`,
      async () => {
        const updated = await adminApi<IdentityRole>(
          `/identity/roles/${role.id}?tenant_id=${selectedTenant ?? ""}`,
          {
            method: "PUT",
            body: JSON.stringify({
              name: role.name,
              description: role.description,
              enabled: role.enabled,
              permissions: [...new Set([...role.permissions, "chat.use", "agent.use"])],
              agent_ids: [...selectedIds],
            }),
          },
        );
        setRole(updated);
        setDraftIds(null);
      },
      `已保存：新增 ${addedCount} 项，移除 ${removedCount} 项`,
    );
  }

  return (
    <Flex vertical gap={12} className="eap-permission-page">
      <Alert
        type="info"
        showIcon
        icon={<ShieldCheck size={16} />}
        title="按角色分配 Agent 使用权限"
        description="工具、Skill、知识库和交互组件跟随 Agent 的已发布配置生效；多个角色的授权取并集。"
        style={{ padding: "8px 12px" }}
      />
      <Card className="eap-query-card" variant="borderless">
        <Form
          name="permission-role-query"
          form={roleTable.form}
          layout="inline"
          onFinish={roleTable.search}
          className="eap-query-form eap-role-query"
        >
          <Form.Item label="当前租户">
            <TenantSelect
              tenants={data.tenants}
              value={selectedTenant ?? data.organization?.id ?? null}
              onChange={(value) => {
                onTenantChange?.(value);
                setRoleId(undefined);
                setDraftIds(null);
                setRoleLoadId(null);
              }}
            />
          </Form.Item>
          <Form.Item name="keyword" label="角色名">
            <Input aria-label="搜索角色" placeholder="搜索角色名称" allowClear maxLength={200} />
          </Form.Item>
          <Form.Item
            name="enabled"
            label="状态"
            // Option 是单值，表单里仍存成数组，保持 IdentityFilterFields 一致
            getValueProps={(value?: boolean[]) => ({ value: value?.[0] ?? "all" })}
            normalize={(value: boolean | "all") => (value === "all" ? undefined : [value])}
          >
            <Radio.Group
              aria-label="角色状态"
              options={[
                { value: "all", label: "全部" },
                { value: true, label: "启用" },
                { value: false, label: "停用" },
              ]}
            />
          </Form.Item>
          <Form.Item className="eap-query-actions">
            <Space>
              <Button type="primary" htmlType="submit" icon={<Search size={14} />}>
                查询
              </Button>
              <Button icon={<RotateCcw size={14} />} onClick={roleTable.reset}>
                重置
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Card>
      <div className="eap-permission-layout">
        <div className="eap-permission-roles">
          <IdentityCard error={rolesError}>
            <div className="eap-table-toolbar">
              <Typography.Text strong>选择角色</Typography.Text>
              <Typography.Text type="secondary">共 {roleResult.total} 条</Typography.Text>
            </div>
            <div className="eap-table-viewport">
              <Table<IdentityRole>
                className="eap-identity-table"
                bordered
                size="middle"
                rowKey="id"
                loading={loading || rolesLoading}
                dataSource={roleResult.items}
                pagination={false}
                scroll={{ x: 360, y: "var(--eap-table-body-height, 320px)" }}
                rowSelection={{
                  type: "radio",
                  selectedRowKeys: selectedRoleId ? [selectedRoleId] : [],
                  onChange: (keys) => {
                    if (keys[0]) selectRole(String(keys[0]));
                  },
                  getCheckboxProps: (item) => ({ disabled: saving, "aria-label": item.name }),
                }}
                columns={[
                  {
                    title: "角色名称",
                    dataIndex: "name",
                    ellipsis: true,
                    render: (name, item) => (
                      <Button
                        type="link"
                        className="eap-table-link"
                        disabled={saving}
                        onClick={() => selectRole(item.id)}
                      >
                        {name}
                      </Button>
                    ),
                  },
                  { title: "人员", dataIndex: "member_count", width: 68 },
                  {
                    title: "状态",
                    dataIndex: "enabled",
                    width: 80,
                    render: (enabled) => (
                      <Tag color={enabled ? "success" : "default"}>{enabled ? "启用" : "停用"}</Tag>
                    ),
                  },
                ]}
              />
            </div>
            <div className="eap-table-pager">
              <Pagination
                size="small"
                current={roleResult.page}
                total={roleResult.total}
                pageSize={roleTable.pageSize}
                showSizeChanger
                pageSizeOptions={[10, 20, 50, 100]}
                showQuickJumper
                onChange={roleTable.changePage}
              />
            </div>
          </IdentityCard>
        </div>
        <IdentityCard>
          <Flex
            className="eap-permission-editor-head"
            align="center"
            justify="space-between"
            gap={12}
            wrap
          >
            <Flex vertical gap={3}>
              <Space>
                <Typography.Text strong style={{ fontSize: 16 }}>
                  {role?.name ?? "选择角色"}
                </Typography.Text>
                {role && (
                  <Tag color={role.enabled ? "success" : "default"}>
                    {role.enabled ? "启用中" : "已停用"}
                  </Tag>
                )}
              </Space>
              <Typography.Text type="secondary">
                {role?.description || "为角色勾选允许使用的 Agent"}
              </Typography.Text>
            </Flex>
            <Space wrap>
              {hasChanges && <Tag color="warning">未保存</Tag>}
              <Button disabled={!role} onClick={() => setMembersOpen(true)}>
                查看成员 {role?.member_count ?? 0} 人
              </Button>
              <Button
                icon={<RotateCcw size={14} />}
                disabled={!hasChanges || saving}
                onClick={() => setDraftIds(null)}
              >
                取消修改
              </Button>
              <Button
                type="primary"
                icon={<Check size={15} />}
                disabled={!hasChanges}
                loading={saving}
                onClick={() => void save()}
              >
                保存分配
              </Button>
            </Space>
          </Flex>
          {roleError ? (
            <Alert type="error" title={roleError} showIcon />
          ) : roleLoading ? (
            <Skeleton active style={{ padding: 24 }} />
          ) : !role ? (
            <Empty description="请选择角色以分配 Agent" />
          ) : (
            <>
              <div className="eap-permission-toolbar">
                <Segmented
                  value={filter}
                  onChange={(value) => {
                    setFilter(value as AssignmentFilter);
                    setAgentPage(1);
                  }}
                  options={[
                    { label: "全部", value: "all" },
                    { label: `已分配 ${selectedIds.size}`, value: "assigned" },
                    { label: "未分配", value: "unassigned" },
                  ]}
                />
                <Space wrap>
                  <Input
                    prefix={<Search size={15} />}
                    placeholder="搜索 Agent"
                    allowClear
                    value={agentSearch}
                    onChange={(event) => {
                      setAgentSearch(event.target.value);
                      setAgentPage(1);
                    }}
                  />
                  <Checkbox
                    checked={
                      selectableVisible.length > 0 &&
                      selectableVisible.every((agent) => selectedIds.has(agent.id))
                    }
                    onChange={(event) => selectVisible(event.target.checked)}
                  >
                    全选当前结果
                  </Checkbox>
                </Space>
              </div>
              <div className="eap-permission-agent-grid">
                {pageAgents.length === 0 ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="没有匹配的 Agent"
                    style={{ width: "100%" }}
                  />
                ) : (
                  pageAgents.map((agent, index) => {
                    const Icon = AGENT_ICONS[index % AGENT_ICONS.length] ?? Bot;
                    const selected = selectedIds.has(agent.id);
                    const selectable = agent.enabled && agent.published_version !== null;
                    return (
                      <Card
                        key={agent.id}
                        className={`eap-permission-agent-card ${selected ? "is-selected" : ""}`}
                        onClick={() => onEditAgent?.(agent.id)}
                      >
                        <Flex vertical gap={12}>
                          <Flex justify="space-between" align="center">
                            <span
                              className="eap-permission-agent-icon-lg"
                              style={{ background: "#eff4ff", color: "#155eef" }}
                            >
                              <Icon size={18} />
                            </span>
                            <Checkbox
                              aria-label={`分配 ${agentName(agent)}`}
                              checked={selected}
                              disabled={!selectable && !selected}
                              onChange={(event) => setAssignment(agent.id, event.target.checked)}
                              onClick={(event) => event.stopPropagation()}
                            />
                          </Flex>
                          <Flex vertical gap={4}>
                            <Typography.Text strong style={{ fontSize: 14 }}>
                              {agentName(agent)}
                            </Typography.Text>
                            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                              {agent.draft.description || "暂无描述"}
                            </Typography.Text>
                          </Flex>
                          <Flex align="center" gap={8} wrap>
                            <Tag
                              color={
                                !agent.enabled
                                  ? "warning"
                                  : agent.published_version === null
                                    ? "default"
                                    : "success"
                              }
                              style={{ marginInlineEnd: 0 }}
                            >
                              {!agent.enabled
                                ? "已停用"
                                : agent.published_version === null
                                  ? "未发布"
                                  : `v${agent.published_version}`}
                            </Tag>
                            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                              {agent.draft.tools.length} 工具 · {agent.draft.skills.length} Skill ·{" "}
                              {agent.draft.knowledge_bases.length} 知识库
                            </Typography.Text>
                          </Flex>
                        </Flex>
                      </Card>
                    );
                  })
                )}
              </div>
              <Flex
                justify="flex-end"
                style={{ padding: "12px 20px 0", borderTop: "1px solid #f2f4f7" }}
              >
                <Pagination
                  size="small"
                  current={currentAgentPage}
                  total={visibleAgents.length}
                  pageSize={AGENT_PAGE_SIZE}
                  showSizeChanger={false}
                  showTotal={(total) => `共 ${total} 条`}
                  onChange={setAgentPage}
                />
              </Flex>
            </>
          )}
        </IdentityCard>
      </div>
      <Drawer
        title={`${role?.name ?? "角色"} · 关联成员`}
        open={membersOpen}
        onClose={() => setMembersOpen(false)}
      >
        {members.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无关联成员" />
        ) : (
          <Flex vertical gap={8}>
            {members.map((user: IdentityUser) => (
              <Flex
                key={user.id}
                align="center"
                justify="space-between"
                gap={12}
                style={{
                  padding: "10px 12px",
                  border: "1px solid #eaecf0",
                  borderRadius: 8,
                }}
              >
                <Flex vertical gap={2} style={{ minWidth: 0 }}>
                  <Typography.Text strong>{user.display_name}</Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {user.username} · {user.department_name ?? "未分配部门"}
                  </Typography.Text>
                </Flex>
                <Tag color={user.enabled ? "success" : "default"}>
                  {user.enabled ? "启用" : "停用"}
                </Tag>
              </Flex>
            ))}
          </Flex>
        )}
      </Drawer>
    </Flex>
  );
}
