import { useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Collapse,
  Descriptions,
  Divider,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  Row,
  Segmented,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { HelpCircle } from "lucide-react";
import { adminApi } from "./api";
import { ToolIconTrigger, ToolIconView } from "./ToolIconPicker";
import type { PanelProps, Tool, ToolVersion } from "./catalog";
import { useAdminPage, useResourceQuery } from "./pagination";
import { ResourcePager, ResourceStatus } from "./ResourceListParts";
import { parseToolParams, type ToolParamRow } from "./toolSchema";

function toolVersionMeta(tool: Tool): {
  pending: boolean;
  shortLabel: string;
  fullLabel: string;
  tagColor: string;
} {
  const pending = tool.current_version !== tool.observed_version || tool.current_version === null;
  if (pending) {
    if (tool.observed_version === null) {
      return {
        pending: true,
        shortLabel: "远端已移除",
        fullLabel: "远端已移除",
        tagColor: "error",
      };
    }
    return {
      pending: true,
      shortLabel: `v${tool.observed_version} 待确认`,
      fullLabel: `已发现 v${tool.observed_version}（当前 ${tool.current_version ? `v${tool.current_version}` : "未确认"}，待确认）`,
      tagColor: "warning",
    };
  }
  const current = tool.current_version!;
  return {
    pending: false,
    shortLabel: current > 1 ? `v${current}` : "",
    fullLabel: `v${current}`,
    tagColor: "blue",
  };
}

function toolSourceLabel(tool: Tool): string {
  if (tool.source === "builtin") return "内置工具";
  if (tool.source === "mcp") {
    return `MCP 工具${tool.server_id ? ` · ${tool.server_id}` : ""}`;
  }
  return tool.source;
}

function ToolParamsTable({ schema }: { schema: Record<string, unknown> | undefined }) {
  const rows = parseToolParams(schema);
  if (!rows.length) {
    return (
      <Typography.Text type="secondary" style={{ fontSize: 13 }}>
        该工具无需传入参数。
      </Typography.Text>
    );
  }
  return (
    <Table<ToolParamRow>
      size="small"
      bordered
      rowKey="name"
      pagination={false}
      dataSource={rows}
      {...(rows.length > 8 ? { scroll: { y: 300 } } : {})}
      columns={[
        {
          title: "参数名",
          dataIndex: "name",
          width: 170,
          render: (name: string, row) => (
            <Space size={6} wrap>
              <Typography.Text code>{name}</Typography.Text>
              {row.required && <Tag color="red">必填</Tag>}
            </Space>
          ),
        },
        {
          title: "类型",
          dataIndex: "typeLabel",
          width: 150,
          render: (typeLabel: string, row) => (
            <Flex vertical gap={2}>
              <Typography.Text code style={{ fontSize: 12 }}>
                {typeLabel}
              </Typography.Text>
              {row.defaultText && (
                <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                  默认：{row.defaultText}
                </Typography.Text>
              )}
            </Flex>
          ),
        },
        {
          title: "参数说明",
          dataIndex: "description",
          render: (description: string) =>
            description ? (
              <Typography.Text style={{ fontSize: 12.5 }}>{description}</Typography.Text>
            ) : (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                —
              </Typography.Text>
            ),
        },
      ]}
    />
  );
}

export function ToolsPanel({ data, loading, busy, action, read }: PanelProps) {
  const [viewingState, setViewingState] = useState<{ id: string; fallback: Tool } | null>(null);
  const [editing, setEditing] = useState<Tool | null>(null);
  const query = useResourceQuery("tools");
  const sourceFilter = ["builtin", "mcp"].includes(query.read("source"))
    ? query.read("source")
    : "all";
  const {
    result,
    loading: pageLoading,
    error,
  } = useAdminPage<Tool>(
    "/tools",
    {
      page: query.page,
      page_size: query.pageSize,
      keyword: query.keyword,
      source: sourceFilter === "all" ? undefined : sourceFilter,
    },
    data,
  );
  const [history, setHistory] = useState<{ tool: Tool; versions: ToolVersion[] } | null>(null);
  const [form] = Form.useForm<{
    display_name: string;
    notes: string;
    requires_confirmation?: boolean;
  }>();

  const viewing = viewingState
    ? (data.tools.find((item) => item.id === viewingState.id) ??
      result.items.find((item) => item.id === viewingState.id) ??
      viewingState.fallback)
    : null;

  async function update(
    row: Tool,
    values: {
      display_name?: string;
      notes?: string;
      enabled?: boolean;
      icon?: string | null;
      requires_confirmation?: boolean;
    },
  ) {
    return action(
      `tool-${row.id}`,
      () =>
        adminApi(`/tools/${encodeURIComponent(row.id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            display_name: row.display_name,
            notes: row.notes,
            enabled: row.enabled,
            icon: row.icon ?? null,
            ...(row.source === "mcp"
              ? { requires_confirmation: row.requires_confirmation ?? false }
              : {}),
            ...values,
          }),
        }),
      "工具配置已保存",
    );
  }

  function openVersions(tool: Tool) {
    void read(`tool-versions-${tool.id}`, async () => {
      const versions = await adminApi<ToolVersion[]>(
        `/tools/${encodeURIComponent(tool.id)}/versions`,
      );
      setHistory({ tool, versions });
    });
  }

  const viewingVersion = viewing ? toolVersionMeta(viewing) : null;
  const viewingParams = viewing ? parseToolParams(viewing.input_schema) : [];
  const editingVersion = editing ? toolVersionMeta(editing) : null;
  const editingParams = editing ? parseToolParams(editing.input_schema) : [];

  return (
    <>
      <div className="eap-resource-list eap-tool-registry">
        <div className="eap-resource-toolbar">
          <Segmented
            value={sourceFilter}
            onChange={(value) =>
              query.update({ source: value === "all" ? undefined : String(value) }, true)
            }
            options={[
              { label: `全部工具 (${data.tools.length})`, value: "all" },
              {
                label: `内置 (${data.tools.filter((tool) => tool.source === "builtin").length})`,
                value: "builtin",
              },
              {
                label: `MCP 发现 (${data.tools.filter((tool) => tool.source === "mcp").length})`,
                value: "mcp",
              },
            ]}
          />
          <Input.Search
            key={query.keyword}
            defaultValue={query.keyword}
            maxLength={200}
            allowClear
            aria-label="搜索工具"
            placeholder="搜索工具名称、调用名或说明..."
            onSearch={(value) => query.update({ q: value.trim() }, true)}
          />
          <Typography.Text type="secondary" className="eap-resource-hint">
            工具说明来源{" "}
            <Tooltip title="工具说明与参数由代码或 MCP 协议维护，点击卡片可查看完整定义；后台可编辑显示名称与管理备注。">
              <HelpCircle size={14} />
            </Tooltip>
          </Typography.Text>
        </div>
        {error && <Alert type="error" showIcon title={error} />}
        <Spin spinning={pageLoading || loading}>
          {result.items.length ? (
            <Row gutter={[16, 16]}>
              {result.items.map((tool) => {
                const version = toolVersionMeta(tool);
                return (
                  <Col key={tool.id} xs={24} lg={12} xl={8} xxl={6}>
                    <Card
                      role="article"
                      aria-label={tool.display_name}
                      className="eap-resource-card eap-compact-card"
                    >
                      <button
                        type="button"
                        className="eap-resource-card-open"
                        aria-label={`查看 ${tool.display_name} 详情`}
                        title={`查看 ${tool.display_name} 详情`}
                        onClick={() => setViewingState({ id: tool.id, fallback: tool })}
                      />
                      <div className="eap-resource-card-head">
                        <ToolIconTrigger
                          tool={tool}
                          disabled={!!busy}
                          onSelectIcon={(icon) => void update(tool, { icon })}
                        />
                        <div className="eap-resource-title">
                          <Typography.Text strong ellipsis={{ tooltip: tool.display_name }}>
                            {tool.display_name}
                          </Typography.Text>
                          {(tool.name !== tool.display_name ||
                            version.shortLabel ||
                            tool.requires_confirmation) && (
                            <div className="eap-tool-sub">
                              {tool.name !== tool.display_name && (
                                <Typography.Text
                                  className="eap-resource-call"
                                  ellipsis={{ tooltip: tool.name }}
                                >
                                  {tool.name}
                                </Typography.Text>
                              )}
                              {tool.requires_confirmation && (
                                <Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                                  写操作需确认
                                </Tag>
                              )}
                              {version.shortLabel && (
                                <span
                                  className={`eap-tool-version ${version.pending ? "is-pending" : ""}`}
                                  title={
                                    version.pending
                                      ? "远端版本与当前版本不一致，待确认"
                                      : "当前版本"
                                  }
                                >
                                  {version.shortLabel}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <ResourceStatus
                          enabled={tool.enabled}
                          name={tool.display_name}
                          disabled={!!busy}
                          loading={busy === `tool-${tool.id}`}
                          onChange={(enabled) => void update(tool, { enabled })}
                        />
                      </div>
                      <div className="eap-resource-card-foot">
                        <Typography.Text
                          className="eap-resource-source"
                          ellipsis={{ tooltip: tool.id }}
                        >
                          {toolSourceLabel(tool)}
                        </Typography.Text>
                        <Space size={4} className="eap-card-actions">
                          <Button size="small" type="text" onClick={() => setEditing(tool)}>
                            编辑
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            loading={busy === `tool-versions-${tool.id}`}
                            disabled={!!busy}
                            onClick={() => openVersions(tool)}
                          >
                            版本历史
                          </Button>
                        </Space>
                      </div>
                    </Card>
                  </Col>
                );
              })}
            </Row>
          ) : (
            !pageLoading && !error && <Empty description="没有匹配的工具" />
          )}
        </Spin>
        <ResourcePager
          result={result}
          label="工具"
          loading={loading}
          onChange={(page, size) =>
            query.update({ page: size === query.pageSize ? page : 1, size })
          }
        />
      </div>

      <Drawer
        title={
          viewing ? (
            <Space size={8} wrap>
              <span
                className="eap-agent-avatar"
                style={{
                  width: 28,
                  height: 28,
                  background: viewing.source === "mcp" ? "#f6efff" : "#eff4ff",
                  color: viewing.source === "mcp" ? "#7c4dff" : "#155eef",
                }}
              >
                <ToolIconView tool={viewing} size={15} />
              </span>
              <span>{viewing.display_name}</span>
              <Tag color={viewing.enabled ? "success" : "default"}>
                {viewing.enabled ? "已启用" : "已停用"}
              </Tag>
              {viewing.requires_confirmation && <Tag color="orange">写操作需确认</Tag>}
              {viewingVersion && (
                <Tag color={viewingVersion.tagColor}>{viewingVersion.fullLabel}</Tag>
              )}
            </Space>
          ) : (
            "工具详情"
          )
        }
        open={!!viewing}
        onClose={() => setViewingState(null)}
        size="large"
        destroyOnHidden
        footer={
          viewing && (
            <Flex justify="space-between" align="center" gap={8}>
              <Button
                loading={busy === `tool-versions-${viewing.id}`}
                disabled={!!busy}
                onClick={() => openVersions(viewing)}
              >
                版本历史
              </Button>
              <Space size={8}>
                <Button onClick={() => setViewingState(null)}>关闭</Button>
                <Button type="primary" onClick={() => setEditing(viewing)}>
                  编辑配置
                </Button>
              </Space>
            </Flex>
          )
        }
      >
        {viewing && viewingVersion && (
          <Flex vertical gap={18}>
            <Descriptions bordered size="small" column={2}>
              <Descriptions.Item label="工具 ID">
                <Typography.Text code copyable>
                  {viewing.id}
                </Typography.Text>
              </Descriptions.Item>
              <Descriptions.Item label="模型调用名">
                <Typography.Text code copyable>
                  {viewing.name}
                </Typography.Text>
              </Descriptions.Item>
              <Descriptions.Item label="工具来源">{toolSourceLabel(viewing)}</Descriptions.Item>
              <Descriptions.Item label="版本状态">{viewingVersion.fullLabel}</Descriptions.Item>
              {viewing.source === "mcp" && (
                <Descriptions.Item label="服务端写入拦截" span={2}>
                  <Space size={8} wrap>
                    <Tag color={viewing.requires_confirmation ? "orange" : "default"}>
                      {viewing.requires_confirmation ? "已开启 · 必须经确认卡放行" : "未开启"}
                    </Tag>
                    {viewing.annotations && (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        MCP 注解：
                        {viewing.annotations.read_only_hint === false
                          ? "非只读（写操作）"
                          : viewing.annotations.read_only_hint === true
                            ? "只读"
                            : "未声明只读属性"}
                        {viewing.annotations.destructive_hint === true ? " · 破坏性" : ""}
                        {viewing.annotations.idempotent_hint === true ? " · 幂等" : ""}
                      </Typography.Text>
                    )}
                  </Space>
                </Descriptions.Item>
              )}
            </Descriptions>

            <div>
              <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
                <Space size={6}>
                  <Typography.Text strong>模型可见说明</Typography.Text>
                  <Tag>{viewing.source === "builtin" ? "代码维护" : "MCP 协议同步"}</Tag>
                </Space>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  大模型依据此说明决定何时调用该工具
                </Typography.Text>
              </Flex>
              <div className="eap-tool-detail-box">
                <Typography.Paragraph
                  style={{ marginBottom: 0, whiteSpace: "pre-wrap" }}
                  copyable={Boolean(viewing.description?.trim())}
                >
                  {viewing.description?.trim() || "暂无模型说明"}
                </Typography.Paragraph>
              </div>
            </div>

            <div>
              <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
                <Typography.Text strong>管理备注</Typography.Text>
                <Button size="small" type="link" onClick={() => setEditing(viewing)}>
                  {viewing.notes.trim() ? "编辑备注" : "添加备注"}
                </Button>
              </Flex>
              <div className="eap-tool-detail-box">
                {viewing.notes.trim() ? (
                  <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: "pre-wrap" }}>
                    {viewing.notes}
                  </Typography.Paragraph>
                ) : (
                  <Typography.Text type="secondary">
                    暂无管理备注（仅管理后台可见，可用于记录适用场景与内部约定）。
                  </Typography.Text>
                )}
              </div>
            </div>

            <div>
              <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
                <Typography.Text strong>输入参数（{viewingParams.length}）</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  只读 · 由工具 Schema 声明
                </Typography.Text>
              </Flex>
              <Flex vertical gap={10}>
                <ToolParamsTable schema={viewing.input_schema} />
                <Collapse
                  size="small"
                  items={[
                    {
                      key: "raw-schema",
                      label: "查看完整 JSON Schema",
                      children: (
                        <Input.TextArea
                          readOnly
                          aria-label={`${viewing.display_name} JSON Schema`}
                          autoSize={{ minRows: 6, maxRows: 20 }}
                          style={{
                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                            fontSize: 12,
                          }}
                          value={JSON.stringify(viewing.input_schema ?? {}, null, 2)}
                        />
                      ),
                    },
                  ]}
                />
              </Flex>
            </div>
          </Flex>
        )}
      </Drawer>

      <Drawer
        title={
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{
                width: 28,
                height: 28,
                background: editing?.source === "mcp" ? "#f6efff" : "#eff4ff",
                color: editing?.source === "mcp" ? "#7c4dff" : "#155eef",
              }}
            >
              {editing ? <ToolIconView tool={editing} size={15} /> : null}
            </span>
            <span>{`编辑工具 · ${editing?.display_name ?? ""}`}</span>
          </Space>
        }
        open={!!editing}
        onClose={() => setEditing(null)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setEditing(null)}>取消</Button>
            <Button type="primary" loading={!!busy} onClick={() => form.submit()}>
              确定
            </Button>
          </Flex>
        }
      >
        <Form
          key={editing?.id ?? "closed"}
          name="tool-editor"
          form={form}
          layout="vertical"
          initialValues={
            editing
              ? {
                  display_name: editing.display_name,
                  notes: editing.notes,
                  requires_confirmation: editing.requires_confirmation ?? false,
                }
              : { display_name: "", notes: "", requires_confirmation: false }
          }
          onFinish={(values) => {
            if (editing)
              void update(editing, {
                display_name: values.display_name,
                notes: values.notes,
                ...(editing.source === "mcp"
                  ? { requires_confirmation: Boolean(values.requires_confirmation) }
                  : {}),
              }).then((ok) => {
                if (ok) setEditing(null);
              });
          }}
        >
          <div className="eap-config-section">
            <Form.Item
              name="display_name"
              label="显示名称"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input maxLength={100} />
            </Form.Item>
            {editing?.source === "mcp" && (
              <Form.Item
                name="requires_confirmation"
                label="写入强制确认（服务端拦截）"
                extra="开启后，模型调用此工具前必须先通过 confirm_action 业务单据卡获用户确认且参数完全一致，否则服务端直接拦截执行；定时任务等非交互运行一律禁止调用。"
                valuePropName="checked"
              >
                <Switch />
              </Form.Item>
            )}
            <Form.Item name="notes" label="管理备注" style={{ marginBottom: 0 }}>
              <Input.TextArea
                rows={3}
                maxLength={500}
                placeholder="可选：补充业务使用说明或运维注意事项（仅后台可见，不影响大模型调用契约）"
              />
            </Form.Item>
          </div>
        </Form>

        {editing && editingVersion && (
          <>
            <Divider style={{ margin: "16px 0" }} />
            <Flex vertical gap={12}>
              <Flex justify="space-between" align="center">
                <Typography.Text strong>工具定义参考（只读）</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  由代码或 MCP 协议版本化维护
                </Typography.Text>
              </Flex>
              <Descriptions bordered size="small" column={2}>
                <Descriptions.Item label="工具 ID">
                  <Typography.Text code>{editing.id}</Typography.Text>
                </Descriptions.Item>
                <Descriptions.Item label="模型调用名">
                  <Typography.Text code>{editing.name}</Typography.Text>
                </Descriptions.Item>
                <Descriptions.Item label="工具来源">{toolSourceLabel(editing)}</Descriptions.Item>
                <Descriptions.Item label="当前版本">{editingVersion.fullLabel}</Descriptions.Item>
              </Descriptions>
              <div>
                <Typography.Text
                  type="secondary"
                  style={{ display: "block", fontSize: 12, marginBottom: 6 }}
                >
                  模型可见说明
                </Typography.Text>
                <div className="eap-tool-detail-box">
                  <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: "pre-wrap" }}>
                    {editing.description?.trim() || "暂无模型说明"}
                  </Typography.Paragraph>
                </div>
              </div>
              <Collapse
                size="small"
                items={[
                  {
                    key: "edit-params",
                    label: `查看输入参数定义（${editingParams.length} 项）`,
                    children: <ToolParamsTable schema={editing.input_schema} />,
                  },
                ]}
              />
            </Flex>
          </>
        )}
      </Drawer>

      <Drawer
        title={`${history?.tool.display_name ?? ""} · 版本历史`}
        open={!!history}
        onClose={() => setHistory(null)}
        size="large"
      >
        <Table<ToolVersion>
          rowKey="version"
          dataSource={history?.versions}
          pagination={false}
          columns={[
            { title: "版本", dataIndex: "version", width: 80, render: (v: number) => `v${v}` },
            { title: "说明", render: (_, row) => row.spec.description },
          ]}
          expandable={{
            expandedRowRender: (row) => (
              <Input.TextArea
                readOnly
                aria-label={`工具 v${row.version} Schema`}
                autoSize={{ minRows: 8, maxRows: 24 }}
                value={JSON.stringify(row.spec, null, 2)}
              />
            ),
          }}
        />
      </Drawer>
    </>
  );
}
