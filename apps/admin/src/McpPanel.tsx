import { useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Drawer,
  Dropdown,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Spin,
  Segmented,
  Space,
  Switch,
  Table,
  Tabs,
  Typography,
} from "antd";
import {
  ChevronDown,
  ChevronUp,
  Code2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { adminApi } from "./api";
import { useAdminPage, useResourceQuery } from "./pagination";
import { ResourcePager, ResourceStatus } from "./ResourceListParts";
import { McpLogo } from "./ProviderLogos";
import type { McpServer, PanelProps, Tool, ToolChange } from "./catalog";

function maskServerUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}/******`;
  } catch {
    return url;
  }
}

function formatRelativeUpdate(iso: string | null | undefined): string {
  if (!iso) return "尚未同步";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "已同步";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "更新于刚刚";
  if (diffSec < 3600) return `更新于 ${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `更新于 ${Math.floor(diffSec / 3600)} 小时前`;
  return `更新于 ${Math.floor(diffSec / 86400)} 天前`;
}

type ParsedParam = {
  name: string;
  typeLabel: string;
  required: boolean;
  description: string;
  constraints: string[];
};

function parseInputSchemaParams(schema: Record<string, unknown> | undefined): ParsedParam[] {
  if (!schema || typeof schema !== "object") return [];
  const properties = schema.properties as Record<string, Record<string, unknown>> | undefined;
  if (!properties || typeof properties !== "object") return [];
  const requiredSet = new Set(
    Array.isArray(schema.required) ? schema.required.map((item) => String(item)) : [],
  );
  return Object.entries(properties).map(([name, prop]) => {
    const p = prop && typeof prop === "object" ? prop : {};
    const rawType = p.type;
    const typeLabel = Array.isArray(rawType)
      ? rawType.join(" | ")
      : typeof rawType === "string"
        ? rawType
        : p.anyOf
          ? "union"
          : "any";
    const description = typeof p.description === "string" ? p.description : "";
    const constraints: string[] = [];
    if (Array.isArray(p.enum)) {
      constraints.push(`可选值: ${p.enum.map(String).join(", ")}`);
    }
    if (typeof p.minLength === "number") constraints.push(`最小长度: ${p.minLength}`);
    if (typeof p.maxLength === "number") constraints.push(`最大长度: ${p.maxLength}`);
    if (typeof p.minimum === "number") constraints.push(`最小值: ${p.minimum}`);
    if (typeof p.maximum === "number") constraints.push(`最大值: ${p.maximum}`);
    if (p.default !== undefined) constraints.push(`默认值: ${JSON.stringify(p.default)}`);
    return {
      name,
      typeLabel,
      required: requiredSet.has(name),
      description,
      constraints,
    };
  });
}

type ServerFields = {
  display_name: string;
  url: string;
  enabled: boolean;
  token?: string;
  clear_token: boolean;
  clear_headers: boolean;
  server_identifier?: string;
  timeout_seconds?: number;
  forward_user_context?: boolean;
  strict_user_mapping?: boolean;
  default_mapped_username?: string;
};

type HeaderRow = { key: string; value: string };
type UserMappingRow = { eap: string; target: string };

export function McpPanel({ data, loading, busy, action, read }: PanelProps) {
  const [editing, setEditing] = useState<McpServer | "new" | null>(null);
  const [changes, setChanges] = useState<{ server: McpServer; rows: ToolChange[] } | null>(null);
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [expandedToolId, setExpandedToolId] = useState<string | null>(null);
  const [showRawSchemaToolId, setShowRawSchemaToolId] = useState<string | null>(null);
  const query = useResourceQuery("mcp");
  const status = ["enabled", "disabled"].includes(query.read("status"))
    ? query.read("status")
    : "all";
  const {
    result,
    loading: pageLoading,
    error,
  } = useAdminPage<McpServer>(
    "/mcp-servers",
    {
      page: query.page,
      page_size: query.pageSize,
      keyword: query.keyword,
      enabled: status === "all" ? undefined : status === "enabled",
    },
    data,
  );
  const [modalTab, setModalTab] = useState<"auth" | "headers" | "config">("auth");
  const [customHeaders, setCustomHeaders] = useState<HeaderRow[]>([{ key: "", value: "" }]);
  const [userMappings, setUserMappings] = useState<UserMappingRow[]>([{ eap: "", target: "" }]);
  const [form] = Form.useForm<ServerFields>();
  const forwardUserContext = Form.useWatch("forward_user_context", form);
  const strictUserMapping = Form.useWatch("strict_user_mapping", form);

  const selectedServer = useMemo(
    () => data.mcp.find((item) => item.id === selectedServerId) ?? null,
    [data.mcp, selectedServerId],
  );

  function toolsForServer(serverId: string): Tool[] {
    return data.tools.filter(
      (tool) =>
        tool.source === "mcp" &&
        (tool.server_id === serverId || tool.id.startsWith(`mcp:${serverId}:`)),
    );
  }

  function boundTargetsForTool(toolId: string): { kind: string; name: string; version: string }[] {
    const list: { kind: string; name: string; version: string }[] = [];
    for (const agent of data.agents) {
      const ref = agent.draft.tools.find((t) => t.id === toolId);
      if (ref) {
        list.push({
          kind: "Agent",
          name: agent.draft.name,
          version: `绑定 v${ref.version}`,
        });
      }
    }
    return list;
  }

  function open(server: McpServer | "new") {
    form.resetFields();
    setModalTab("auth");
    setCustomHeaders([{ key: "", value: "" }]);
    if (server !== "new" && server.user_mappings && Object.keys(server.user_mappings).length > 0) {
      setUserMappings(
        Object.entries(server.user_mappings).map(([eap, target]) => ({ eap, target })),
      );
    } else {
      setUserMappings([{ eap: "", target: "" }]);
    }
    setEditing(server);
  }
  function close() {
    setEditing(null);
    form.resetFields();
  }
  async function save(values: ServerFields) {
    const id = editing && editing !== "new" ? editing.id : null;
    const headerAuth = customHeaders.find(
      (h) => h.key.trim().toLowerCase() === "authorization" && h.value.trim(),
    );
    const resolvedToken =
      values.token?.trim() ||
      (headerAuth ? headerAuth.value.trim().replace(/^Bearer\s+/i, "") : undefined);
    const extraHeaders: Record<string, string> = {};
    for (const row of customHeaders) {
      const k = row.key.trim();
      const v = row.value.trim();
      if (!k || !v || k.toLowerCase() === "authorization") continue;
      extraHeaders[k] = v;
    }
    const mappingsObj: Record<string, string> = {};
    for (const row of userMappings) {
      const eap = row.eap.trim();
      const target = row.target.trim();
      if (eap && target) mappingsObj[eap] = target;
    }
    if (
      await action(
        "mcp-save",
        () =>
          adminApi(`/mcp-servers${id ? `/${id}` : ""}`, {
            method: id ? "PUT" : "POST",
            body: JSON.stringify({
              display_name: values.display_name,
              url: values.url,
              enabled: values.enabled ?? true,
              token: resolvedToken || undefined,
              clear_token: values.clear_token ?? false,
              headers: Object.keys(extraHeaders).length > 0 ? extraHeaders : undefined,
              clear_headers: values.clear_headers ?? false,
              timeout_seconds: values.timeout_seconds ?? 30,
              forward_user_context: values.forward_user_context ?? false,
              strict_user_mapping: values.strict_user_mapping ?? false,
              default_mapped_username: values.default_mapped_username?.trim() || null,
              user_mappings: mappingsObj,
            }),
          }),
        "连接配置已保存；连接变更后请刷新工具并确认版本",
      )
    )
      close();
  }
  async function showChanges(server: McpServer) {
    await read(`mcp-changes-${server.id}`, async () => {
      const rows = await adminApi<ToolChange[]>(`/mcp-servers/${server.id}/changes`);
      setChanges({ server, rows });
    });
  }

  async function updateToolQuick(
    tool: Tool,
    patch: { enabled?: boolean; requires_confirmation?: boolean },
  ) {
    await action(
      `mcp-tool-${tool.id}`,
      () =>
        adminApi(`/tools/${encodeURIComponent(tool.id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            display_name: tool.display_name,
            notes: tool.notes,
            enabled: patch.enabled ?? tool.enabled,
            requires_confirmation:
              patch.requires_confirmation ?? tool.requires_confirmation ?? false,
          }),
        }),
      "工具治理状态已更新",
    );
  }

  const mock = editing !== null && editing !== "new" && editing.id === "mock-mes";
  const serverTools = selectedServer ? toolsForServer(selectedServer.id) : [];

  return (
    <>
      <div className="eap-resource-list">
        <div className="eap-resource-toolbar">
          <Segmented
            value={status}
            onChange={(value) =>
              query.update({ status: value === "all" ? undefined : String(value) }, true)
            }
            options={[
              { value: "all", label: `全部服务 (${data.mcp.length})` },
              { value: "enabled", label: "已启用" },
              { value: "disabled", label: "已停用" },
            ]}
          />
          <Input.Search
            key={query.keyword}
            defaultValue={query.keyword}
            maxLength={200}
            allowClear
            aria-label="搜索 MCP"
            placeholder="搜索 MCP 服务或标识符..."
            onSearch={(value) => query.update({ q: value.trim() }, true)}
          />
          <Button
            className="eap-resource-create"
            type="primary"
            icon={<Plus size={14} />}
            onClick={() => open("new")}
          >
            注册 MCP Server
          </Button>
        </div>
        {error && <Alert type="error" showIcon title={error} />}
        <Spin spinning={pageLoading}>
          <Row gutter={[16, 16]}>
            {result.items.map((row) => {
              const rowTools = toolsForServer(row.id);
              const pendingCount = rowTools.filter(
                (tool) => tool.current_version !== tool.observed_version,
              ).length;
              const shortUrl = maskServerUrl(row.url).replace(/^https?:\/\//, "");
              return (
                <Col key={row.id} xs={24} lg={12} xl={8} xxl={6}>
                  <Card
                    role="article"
                    aria-label={row.display_name}
                    className="eap-resource-card eap-mcp-card"
                  >
                    <div className="eap-resource-card-head">
                      <span className="eap-resource-icon is-purple">
                        <McpLogo size={20} />
                      </span>
                      <div className="eap-resource-title">
                        <Typography.Text strong ellipsis={{ tooltip: row.display_name }}>
                          {row.display_name}
                        </Typography.Text>
                        <Typography.Text
                          className="eap-resource-call"
                          ellipsis={{ tooltip: row.id }}
                        >
                          {row.id}
                        </Typography.Text>
                      </div>
                      <ResourceStatus
                        enabled={row.enabled}
                        name={row.display_name}
                        disabled={!!busy}
                        onChange={(enabled) =>
                          void action(`mcp-${row.id}`, () =>
                            adminApi(`/mcp-servers/${row.id}`, {
                              method: "PUT",
                              body: JSON.stringify({
                                display_name: row.display_name,
                                url: row.url,
                                enabled,
                                timeout_seconds: row.timeout_seconds ?? 30,
                                forward_user_context: row.forward_user_context ?? false,
                                strict_user_mapping: row.strict_user_mapping ?? false,
                                default_mapped_username: row.default_mapped_username ?? null,
                                user_mappings: row.user_mappings ?? {},
                              }),
                            }),
                          )
                        }
                      />
                    </div>
                    <div className="eap-mcp-meta">
                      <span>{rowTools.length} 个工具</span>
                      <span>{formatRelativeUpdate(row.last_sync_at)}</span>
                      {pendingCount > 0 && (
                        <span className="is-pending">{pendingCount} 项待确认</span>
                      )}
                    </div>
                    <div className="eap-resource-card-foot">
                      <Typography.Text
                        className="eap-resource-id"
                        ellipsis={{ tooltip: maskServerUrl(row.url) }}
                      >
                        {shortUrl}
                      </Typography.Text>
                      <Space size={2}>
                        <Button
                          type="text"
                          size="small"
                          onClick={() => {
                            setSelectedServerId(row.id);
                            setExpandedToolId(rowTools[0]?.id ?? null);
                          }}
                        >
                          工具详情
                        </Button>
                        <Button type="text" size="small" onClick={() => open(row)}>
                          编辑
                        </Button>
                        <Dropdown
                          trigger={["click"]}
                          menu={{
                            items: [
                              { key: "test", label: "测试连接" },
                              { key: "sync", label: "刷新工具" },
                              { key: "changes", label: "变化与影响" },
                            ],
                            onClick: ({ key }) => {
                              if (key === "changes") {
                                void showChanges(row);
                                return;
                              }
                              void action(
                                `mcp-${key}-${row.id}`,
                                async () => {
                                  await adminApi(`/mcp-servers/${row.id}/${key}`, {
                                    method: "POST",
                                  });
                                  if (key === "sync") {
                                    const rows = await adminApi<ToolChange[]>(
                                      `/mcp-servers/${row.id}/changes`,
                                    );
                                    setChanges({ server: row, rows });
                                  }
                                },
                                key === "sync" ? "工具发现已刷新" : "MCP 连接与工具发现成功",
                              );
                            },
                          }}
                        >
                          <Button
                            type="text"
                            size="small"
                            aria-label={`${row.display_name} 更多操作`}
                            loading={busy === `mcp-changes-${row.id}`}
                            disabled={!!busy}
                            icon={<MoreHorizontal size={16} />}
                          />
                        </Dropdown>
                      </Space>
                    </div>
                  </Card>
                </Col>
              );
            })}
          </Row>
          {!result.items.length && !pageLoading && !error && (
            <Empty description="没有匹配的 MCP 服务" />
          )}
        </Spin>
        <ResourcePager
          result={result}
          label="服务"
          loading={loading}
          onChange={(page, size) =>
            query.update({ page: size === query.pageSize ? page : 1, size })
          }
        />
      </div>

      {/* Dify-Style Right-Side MCP Server Detail Panel + Enhanced Tool Inspector */}
      <Drawer
        title={
          selectedServer ? (
            <Flex justify="space-between" align="center" style={{ width: "100%" }}>
              <Space size={12} align="center">
                <span className="eap-mcp-icon-badge">
                  <McpLogo size={20} />
                </span>
                <div>
                  <Typography.Text strong style={{ fontSize: 15, display: "block" }}>
                    {selectedServer.display_name}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {selectedServer.id} · {maskServerUrl(selectedServer.url)}
                  </Typography.Text>
                </div>
              </Space>
              <Dropdown
                menu={{
                  items: [
                    {
                      key: "edit",
                      label: "编辑 MCP 服务配置",
                      onClick: () => open(selectedServer),
                    },
                    {
                      key: "test",
                      label: "测试连接连通性",
                      onClick: () =>
                        void action(
                          `mcp-test-${selectedServer.id}`,
                          () =>
                            adminApi(`/mcp-servers/${selectedServer.id}/test`, { method: "POST" }),
                          "MCP 连接与工具发现成功",
                        ),
                    },
                    {
                      key: "changes",
                      label: "查看 Schema 变化与影响",
                      onClick: () => void showChanges(selectedServer),
                    },
                  ],
                }}
              >
                <Button size="small" type="text" icon={<MoreHorizontal size={16} />} />
              </Dropdown>
            </Flex>
          ) : null
        }
        open={!!selectedServer}
        onClose={() => setSelectedServerId(null)}
        size="large"
      >
        {selectedServer && (
          <Flex vertical gap={16}>
            <div className="eap-mcp-auth-banner">
              <span
                className={`eap-status-dot ${selectedServer.enabled ? "is-green" : "is-gray"}`}
              />
              <span>
                {selectedServer.enabled ? "已启用" : "已停用"}
                {selectedServer.has_token ? " · Bearer 密钥已加密配置" : " · 服务端内置鉴权"}
              </span>
              <span className="eap-meta-pill" style={{ marginLeft: 4 }}>
                连接 v{selectedServer.connection_version}
              </span>
            </div>

            <Flex justify="space-between" align="center">
              <Space size={8}>
                <Typography.Text strong style={{ fontSize: 13.5 }}>
                  包含 {serverTools.length} 个工具
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  （点击工具卡片查看参数表、启停状态与关联引用）
                </Typography.Text>
              </Space>
              <Space size={6}>
                <Button
                  size="small"
                  icon={<RefreshCw size={13} />}
                  disabled={!!busy}
                  loading={busy === `mcp-sync-drawer-${selectedServer.id}`}
                  onClick={() =>
                    void action(
                      `mcp-sync-drawer-${selectedServer.id}`,
                      async () => {
                        await adminApi(`/mcp-servers/${selectedServer.id}/sync`, {
                          method: "POST",
                        });
                      },
                      "已同步最新 MCP 工具目录",
                    )
                  }
                >
                  更新
                </Button>
                <Button
                  size="small"
                  disabled={!!busy}
                  onClick={() => void showChanges(selectedServer)}
                >
                  变化与影响
                </Button>
              </Space>
            </Flex>

            {serverTools.length > 0 ? (
              <Flex vertical gap={10}>
                {serverTools.map((tool) => {
                  const isExpanded = expandedToolId === tool.id;
                  const params = parseInputSchemaParams(tool.input_schema);
                  const bindings = boundTargetsForTool(tool.id);
                  const hasUnconfirmed = tool.current_version !== tool.observed_version;
                  const showRaw = showRawSchemaToolId === tool.id;

                  return (
                    <div
                      key={tool.id}
                      className={`eap-mcp-tool-card ${isExpanded ? "is-expanded" : ""}`}
                    >
                      <button
                        type="button"
                        className="eap-mcp-tool-header"
                        onClick={() => setExpandedToolId(isExpanded ? null : tool.id)}
                      >
                        <Flex justify="space-between" align="flex-start" gap={12}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <Space size={8} wrap align="center">
                              <Typography.Text
                                strong
                                style={{ fontSize: 14, color: "#101828", fontFamily: "monospace" }}
                              >
                                {tool.name}
                              </Typography.Text>
                              {tool.display_name && tool.display_name !== tool.name && (
                                <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                                  {tool.display_name}
                                </Typography.Text>
                              )}
                            </Space>
                            <Typography.Paragraph
                              type="secondary"
                              ellipsis={isExpanded ? false : { rows: 2 }}
                              style={{ fontSize: 12.5, marginTop: 6, marginBottom: 0 }}
                            >
                              {tool.description || tool.notes || "暂无工具描述"}
                            </Typography.Paragraph>
                          </div>
                          <Space size={8} align="center">
                            <span className="eap-dify-badge">{params.length} 个参数</span>
                            <span style={{ color: "#667085", display: "inline-flex" }}>
                              {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                            </span>
                          </Space>
                        </Flex>
                      </button>

                      {isExpanded && (
                        <div className="eap-mcp-tool-inspector">
                          <Flex vertical gap={14}>
                            {/* Quick Governance Bar */}
                            <Flex
                              justify="space-between"
                              align="center"
                              wrap="wrap"
                              gap={8}
                              style={{
                                padding: "8px 12px",
                                borderRadius: 8,
                                background: "#f2f4f7",
                              }}
                            >
                              <Space size={12} wrap>
                                <Space size={6}>
                                  <Typography.Text style={{ fontSize: 12, color: "#475467" }}>
                                    工具启用状态:
                                  </Typography.Text>
                                  <Switch
                                    size="small"
                                    checked={tool.enabled}
                                    disabled={!!busy || hasUnconfirmed}
                                    onChange={(enabled) => void updateToolQuick(tool, { enabled })}
                                  />
                                </Space>
                                <Space size={6}>
                                  <Typography.Text style={{ fontSize: 12, color: "#475467" }}>
                                    写操作需确认:
                                  </Typography.Text>
                                  <Switch
                                    size="small"
                                    checked={Boolean(tool.requires_confirmation)}
                                    disabled={!!busy}
                                    onChange={(requires_confirmation) =>
                                      void updateToolQuick(tool, { requires_confirmation })
                                    }
                                  />
                                </Space>
                              </Space>
                              <Button
                                size="small"
                                type="text"
                                icon={<Code2 size={13} />}
                                onClick={() => setShowRawSchemaToolId(showRaw ? null : tool.id)}
                              >
                                {showRaw ? "隐藏 JSON Schema" : "查看原始 Schema"}
                              </Button>
                            </Flex>

                            {/* Structured Parameters Table */}
                            <div>
                              <Typography.Text
                                strong
                                style={{ fontSize: 12.5, display: "block", marginBottom: 6 }}
                              >
                                输入参数定义 ({params.length})
                              </Typography.Text>
                              {params.length > 0 ? (
                                <table className="eap-mcp-param-table">
                                  <thead>
                                    <tr>
                                      <th style={{ width: "26%" }}>参数名</th>
                                      <th style={{ width: "16%" }}>类型</th>
                                      <th style={{ width: "14%" }}>必填</th>
                                      <th>参数说明与约束</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {params.map((param) => (
                                      <tr key={param.name}>
                                        <td>
                                          <Typography.Text
                                            code
                                            style={{ fontSize: 12, fontWeight: 600 }}
                                          >
                                            {param.name}
                                          </Typography.Text>
                                        </td>
                                        <td>
                                          <span className="eap-dify-badge">{param.typeLabel}</span>
                                        </td>
                                        <td>
                                          {param.required ? (
                                            <span
                                              className="eap-corner-badge is-warning"
                                              style={{ fontSize: 10.5 }}
                                            >
                                              必填
                                            </span>
                                          ) : (
                                            <Typography.Text
                                              type="secondary"
                                              style={{ fontSize: 11.5 }}
                                            >
                                              可选
                                            </Typography.Text>
                                          )}
                                        </td>
                                        <td>
                                          <div>{param.description || "—"}</div>
                                          {param.constraints.length > 0 && (
                                            <Space size={[4, 4]} wrap style={{ marginTop: 4 }}>
                                              {param.constraints.map((c) => (
                                                <span key={c} className="eap-meta-pill">
                                                  {c}
                                                </span>
                                              ))}
                                            </Space>
                                          )}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              ) : (
                                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                  该工具无需输入参数
                                </Typography.Text>
                              )}
                            </div>

                            {/* Bound Agents Info */}
                            <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                              <Space size={6} wrap>
                                <Typography.Text
                                  type="secondary"
                                  style={{ fontSize: 12, fontWeight: 500 }}
                                >
                                  当前关联引用:
                                </Typography.Text>
                                {bindings.length > 0 ? (
                                  bindings.map((b) => (
                                    <span
                                      key={`${b.kind}-${b.name}`}
                                      className="eap-dify-badge is-vision"
                                    >
                                      {b.kind}: {b.name} ({b.version})
                                    </span>
                                  ))
                                ) : (
                                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                    暂未被 Agent 草稿直接引用
                                  </Typography.Text>
                                )}
                              </Space>
                              <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                                工具 ID: {tool.id}
                              </Typography.Text>
                            </Flex>

                            {showRaw && (
                              <Input.TextArea
                                readOnly
                                autoSize={{ minRows: 5, maxRows: 14 }}
                                style={{
                                  fontFamily: "monospace",
                                  fontSize: 11.5,
                                  background: "#101828",
                                  color: "#f9fafb",
                                  borderRadius: 8,
                                }}
                                value={JSON.stringify(tool.input_schema ?? {}, null, 2)}
                              />
                            )}
                          </Flex>
                        </div>
                      )}
                    </div>
                  );
                })}
              </Flex>
            ) : (
              <Empty description="当前 MCP 服务尚未发现工具，请点击右上角「更新」同步" />
            )}
          </Flex>
        )}
      </Drawer>

      {/* Dify-Style Add / Edit MCP Server (HTTP) Modal */}
      <Modal
        title={
          <Typography.Title level={4} style={{ margin: 0, fontSize: 18 }}>
            {editing === "new" ? "添加 MCP 服务 (HTTP)" : "编辑 MCP 服务 (HTTP)"}
          </Typography.Title>
        }
        open={!!editing}
        onCancel={close}
        width={540}
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={close}>取消</Button>
            <Button type="primary" loading={busy === "mcp-save"} onClick={() => form.submit()}>
              确定
            </Button>
          </Flex>
        }
      >
        <Form<ServerFields>
          key={editing === "new" ? "new" : editing?.id}
          name="mcp-editor"
          form={form}
          layout="vertical"
          requiredMark={false}
          initialValues={
            editing && editing !== "new"
              ? {
                  ...editing,
                  server_identifier: editing.id,
                  timeout_seconds: editing.timeout_seconds ?? 30,
                  forward_user_context: editing.forward_user_context ?? false,
                  strict_user_mapping: editing.strict_user_mapping ?? false,
                  default_mapped_username: editing.default_mapped_username ?? "",
                  clear_token: false,
                  clear_headers: false,
                }
              : {
                  enabled: true,
                  clear_token: false,
                  clear_headers: false,
                  timeout_seconds: 30,
                  forward_user_context: false,
                  strict_user_mapping: false,
                  default_mapped_username: "",
                }
          }
          onFinish={(values) => void save(values)}
        >
          <Form.Item
            name="url"
            label="Streamable HTTP 地址"
            rules={[{ required: true, type: "url" }]}
            style={{ marginBottom: 14 }}
          >
            <Input
              className="eap-dify-input"
              disabled={mock}
              maxLength={512}
              placeholder="服务端点的 URL，例如 https://mcp.example.com/mcp"
            />
          </Form.Item>

          <Flex gap={12} align="flex-start">
            <div style={{ flex: 1 }}>
              <Form.Item
                name="display_name"
                label="名称"
                rules={[{ required: true, whitespace: true }]}
                style={{ marginBottom: 14 }}
              >
                <Input className="eap-dify-input" maxLength={100} placeholder="命名你的 MCP 服务" />
              </Form.Item>
            </div>
            <div style={{ paddingTop: 22 }}>
              <span className="eap-mcp-icon-badge is-lg" title="MCP 服务图标">
                <McpLogo size={26} />
              </span>
            </div>
          </Flex>

          <Form.Item
            name="server_identifier"
            label="服务器标识符"
            extra="工作空间内服务器的唯一标识。创建后固定并与已发现工具版本绑定。"
            style={{ marginBottom: 16 }}
          >
            <Input
              className="eap-dify-input"
              disabled={editing !== "new"}
              placeholder="服务器唯一标识，例如 my-mcp-server（留空自动生成）"
            />
          </Form.Item>

          <Segmented
            block
            value={modalTab}
            onChange={(val) => setModalTab(val as "auth" | "headers" | "config")}
            options={[
              { label: "认证", value: "auth" },
              { label: "请求头", value: "headers" },
              { label: "配置", value: "config" },
            ]}
            style={{ marginBottom: 16 }}
          />

          <div style={{ display: modalTab === "auth" ? "block" : "none" }}>
            <Form.Item name="token" label="Bearer Token" style={{ marginBottom: 12 }}>
              <Input.Password
                className="eap-dify-input"
                disabled={mock}
                autoComplete="new-password"
                placeholder={
                  editing !== "new" && editing?.has_token
                    ? "已加密保存密钥，留空保留现有凭据"
                    : "输入访问 MCP 服务的 Bearer Token / 密钥"
                }
              />
            </Form.Item>
            {editing !== "new" && (
              <Form.Item
                name="clear_token"
                label="清除已有 Token"
                valuePropName="checked"
                style={{ marginBottom: 0 }}
              >
                <Switch size="small" disabled={mock} />
              </Form.Item>
            )}
          </div>

          <div style={{ display: modalTab === "headers" ? "block" : "none" }}>
            <Typography.Text strong style={{ fontSize: 13, display: "block" }}>
              自定义认证 / 业务请求头
            </Typography.Text>
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12, display: "block", marginBottom: 8 }}
            >
              加密保存并随每次 MCP 请求发送（如
              X-Agent-Tool-Key）。编辑时留空将保留已存请求头；填写新值将整体覆盖。
            </Typography.Text>
            {editing && editing !== "new" && (editing.header_names?.length ?? 0) > 0 && (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 10 }}
                title={`已加密保存请求头：${editing.header_names?.join("、")}`}
              />
            )}
            <div className="eap-mcp-headers-grid">
              <div className="eap-mcp-headers-head">
                <div>请求头名称</div>
                <div>请求头值（加密保存）</div>
                <div />
              </div>
              {customHeaders.map((row, idx) => (
                <div key={idx} className="eap-mcp-headers-row">
                  <div style={{ padding: 6 }}>
                    <Input
                      variant="borderless"
                      disabled={mock}
                      placeholder="例如: X-Agent-Tool-Key"
                      value={row.key}
                      onChange={(e) => {
                        const next = [...customHeaders];
                        next[idx] = { ...row, key: e.target.value };
                        setCustomHeaders(next);
                      }}
                    />
                  </div>
                  <div style={{ padding: 6, borderLeft: "1px solid #f2f4f7" }}>
                    <Input.Password
                      variant="borderless"
                      disabled={mock}
                      autoComplete="new-password"
                      placeholder="输入请求头密钥或值"
                      value={row.value}
                      onChange={(e) => {
                        const next = [...customHeaders];
                        next[idx] = { ...row, value: e.target.value };
                        setCustomHeaders(next);
                      }}
                    />
                  </div>
                  <Flex justify="center">
                    <Button
                      type="text"
                      size="small"
                      danger
                      disabled={mock}
                      icon={<Trash2 size={13} />}
                      onClick={() =>
                        setCustomHeaders(
                          customHeaders.length > 1
                            ? customHeaders.filter((_, i) => i !== idx)
                            : [{ key: "", value: "" }],
                        )
                      }
                    />
                  </Flex>
                </div>
              ))}
            </div>
            <Button
              block
              disabled={mock}
              icon={<Plus size={13} />}
              style={{ marginTop: 10, borderRadius: 8 }}
              onClick={() => setCustomHeaders([...customHeaders, { key: "", value: "" }])}
            >
              添加请求头
            </Button>
            {editing !== "new" && editing?.has_headers && (
              <Form.Item
                name="clear_headers"
                label="清除已有自定义请求头"
                valuePropName="checked"
                style={{ marginTop: 12, marginBottom: 0 }}
              >
                <Switch size="small" disabled={mock} />
              </Form.Item>
            )}
          </div>

          <div style={{ display: modalTab === "config" ? "block" : "none" }}>
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item
                  name="timeout_seconds"
                  label="调用超时时间（秒）"
                  style={{ marginBottom: 12 }}
                >
                  <InputNumber min={5} max={120} style={{ width: "100%" }} placeholder="30" />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name="enabled"
                  label="启用服务"
                  valuePropName="checked"
                  style={{ marginBottom: 12 }}
                >
                  <Switch />
                </Form.Item>
              </Col>
            </Row>

            <Form.Item
              name="forward_user_context"
              label="透传 EAP 用户身份头"
              extra="开启后，后端自动注入 X-EAP-Username / X-EAP-User-Id / X-EAP-Tenant-Id（优先级：下方专属映射 > 人员外部映射用户名 > 默认映射用户名 > 登录账号）。"
              valuePropName="checked"
              style={{ marginBottom: 12 }}
            >
              <Switch />
            </Form.Item>

            {forwardUserContext && (
              <>
                <Form.Item
                  name="strict_user_mapping"
                  label="严格用户映射（未映射拒绝调用）"
                  extra="开启后，仅允许已配置下方专属映射或人员外部映射用户名的账号调用此 MCP；禁止回退到默认映射用户名或 EAP 登录账号。"
                  valuePropName="checked"
                  style={{ marginBottom: 12 }}
                >
                  <Switch />
                </Form.Item>
                <Form.Item
                  name="default_mapped_username"
                  label="默认映射用户名（兜底）"
                  extra={
                    strictUserMapping
                      ? "当前已开启「严格用户映射」，默认映射用户名不会作为兜底生效。"
                      : "当用户未配置专属映射和人员外部映射用户名时使用的外部业务账号。"
                  }
                  style={{ marginBottom: 12 }}
                >
                  <Input
                    className="eap-dify-input"
                    disabled={Boolean(strictUserMapping)}
                    maxLength={80}
                    allowClear
                    placeholder="留空则直接透传 EAP 登录账号"
                  />
                </Form.Item>
                <Typography.Text strong style={{ fontSize: 13, display: "block", marginBottom: 6 }}>
                  MCP 专属用户名映射（覆盖人员默认映射）
                </Typography.Text>
                <div className="eap-mcp-headers-grid">
                  <div className="eap-mcp-headers-head">
                    <div>EAP 登录账号</div>
                    <div>目标业务用户名</div>
                    <div />
                  </div>
                  {userMappings.map((row, idx) => (
                    <div key={idx} className="eap-mcp-headers-row">
                      <div style={{ padding: 6 }}>
                        <Input
                          variant="borderless"
                          placeholder="例如: dylan"
                          value={row.eap}
                          onChange={(e) => {
                            const next = [...userMappings];
                            next[idx] = { ...row, eap: e.target.value };
                            setUserMappings(next);
                          }}
                        />
                      </div>
                      <div style={{ padding: 6, borderLeft: "1px solid #f2f4f7" }}>
                        <Input
                          variant="borderless"
                          placeholder="例如: admin"
                          value={row.target}
                          onChange={(e) => {
                            const next = [...userMappings];
                            next[idx] = { ...row, target: e.target.value };
                            setUserMappings(next);
                          }}
                        />
                      </div>
                      <Flex justify="center">
                        <Button
                          type="text"
                          size="small"
                          danger
                          icon={<Trash2 size={13} />}
                          onClick={() =>
                            setUserMappings(
                              userMappings.length > 1
                                ? userMappings.filter((_, i) => i !== idx)
                                : [{ eap: "", target: "" }],
                            )
                          }
                        />
                      </Flex>
                    </div>
                  ))}
                </div>
                <Button
                  block
                  icon={<Plus size={13} />}
                  style={{ marginTop: 8, borderRadius: 8 }}
                  onClick={() => setUserMappings([...userMappings, { eap: "", target: "" }])}
                >
                  添加用户名映射
                </Button>
              </>
            )}
          </div>
        </Form>
      </Modal>

      <Drawer
        title={`${changes?.server.display_name ?? ""} · 变化与影响`}
        open={!!changes}
        onClose={() => setChanges(null)}
        size="large"
      >
        <Flex vertical gap="middle">
          <Table<ToolChange>
            rowKey={(row) => row.tool.id}
            dataSource={changes?.rows}
            pagination={false}
            locale={{ emptyText: "没有待确认变化" }}
            columns={[
              { title: "工具", render: (_, row) => row.tool.display_name },
              { title: "已确认", render: (_, row) => row.approved?.version ?? "无" },
              {
                title: "发现",
                render: (_, row) =>
                  row.observed?.version ?? (
                    <span className="eap-corner-badge is-warning">已移除</span>
                  ),
              },
              {
                title: "操作",
                render: (_, row) =>
                  row.observed && (
                    <Popconfirm
                      title={`确认工具 v${row.observed.version}？`}
                      description="请先展开查看 Schema 与受影响绑定。"
                      onConfirm={async () => {
                        if (!changes || !row.observed) return;
                        const ok = await action(
                          "mcp-confirm",
                          async () => {
                            await adminApi(
                              `/mcp-servers/${changes.server.id}/tools/${encodeURIComponent(row.tool.id)}/confirm/${row.observed!.version}`,
                              { method: "POST" },
                            );
                            const rows = await adminApi<ToolChange[]>(
                              `/mcp-servers/${changes.server.id}/changes`,
                            );
                            setChanges({ ...changes, rows });
                          },
                          "已确认发现版本；新工具需在 Tool Registry 启用",
                        );
                        return ok;
                      }}
                    >
                      <Button disabled={!!busy}>确认版本</Button>
                    </Popconfirm>
                  ),
              },
            ]}
            expandable={{
              expandedRowRender: (row) => (
                <Tabs
                  items={[
                    {
                      key: "schema",
                      label: "Schema 对比",
                      children: (
                        <Flex vertical gap="small">
                          <Input.TextArea
                            aria-label="已确认 Schema"
                            readOnly
                            autoSize={{ minRows: 5, maxRows: 16 }}
                            value={JSON.stringify(row.approved?.spec ?? null, null, 2)}
                          />
                          <Input.TextArea
                            aria-label="发现 Schema"
                            readOnly
                            autoSize={{ minRows: 5, maxRows: 16 }}
                            value={JSON.stringify(row.observed?.spec ?? null, null, 2)}
                          />
                        </Flex>
                      ),
                    },
                    {
                      key: "bindings",
                      label: `受影响绑定（${row.bindings.length}）`,
                      children: (
                        <Table
                          rowKey={(binding) => `${binding.kind}:${binding.id}:${binding.version}`}
                          dataSource={row.bindings}
                          pagination={false}
                          columns={[
                            { title: "类型", dataIndex: "kind" },
                            { title: "名称", dataIndex: "name" },
                            { title: "版本", dataIndex: "version" },
                            { title: "绑定工具版本", dataIndex: "bound_version" },
                            {
                              title: "当前",
                              render: (_, binding) => (binding.current ? "是" : "历史"),
                            },
                          ]}
                        />
                      ),
                    },
                  ]}
                />
              ),
            }}
          />
        </Flex>
      </Drawer>
    </>
  );
}
