import { useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  Row,
  Spin,
  Segmented,
  Space,
  Table,
  Tooltip,
  Typography,
} from "antd";
import { HelpCircle, Wrench } from "lucide-react";
import { adminApi } from "./api";
import { McpLogo } from "./ProviderLogos";
import type { PanelProps, Tool, ToolVersion } from "./catalog";
import { useAdminPage, useResourceQuery } from "./pagination";
import { ResourcePager, ResourceStatus } from "./ResourceListParts";

export function ToolsPanel({ data, loading, busy, action, read }: PanelProps) {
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
  const [form] = Form.useForm<{ display_name: string; notes: string }>();
  async function update(
    row: Tool,
    values: { display_name?: string; notes?: string; enabled?: boolean },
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
            ...values,
          }),
        }),
      "工具配置已保存",
    );
  }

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
            placeholder="搜索工具名称或调用名..."
            onSearch={(value) => query.update({ q: value.trim() }, true)}
          />
          <Typography.Text type="secondary" className="eap-resource-hint">
            工具说明来源{" "}
            <Tooltip title="工具说明由代码或 MCP 发现维护，后台可编辑显示名称与管理备注。">
              <HelpCircle size={14} />
            </Tooltip>
          </Typography.Text>
        </div>
        {error && <Alert type="error" showIcon title={error} />}
        <Spin spinning={pageLoading || loading}>
          {result.items.length ? (
            <Row gutter={[16, 16]}>
              {result.items.map((tool) => {
                const pending =
                  tool.current_version !== tool.observed_version || tool.current_version === null;
                const version = pending
                  ? tool.observed_version === null
                    ? "远端已移除"
                    : `v${tool.observed_version} 待确认`
                  : tool.current_version! > 1
                    ? `v${tool.current_version}`
                    : "";
                return (
                  <Col key={tool.id} xs={24} lg={12} xl={8} xxl={6}>
                    <Card
                      role="article"
                      aria-label={tool.display_name}
                      className="eap-resource-card eap-compact-card"
                    >
                      <div className="eap-resource-card-head">
                        <span
                          className={`eap-resource-icon ${tool.source === "mcp" ? "is-purple" : "is-blue"}`}
                        >
                          {tool.source === "builtin" ? <Wrench size={18} /> : <McpLogo size={18} />}
                        </span>
                        <div className="eap-resource-title">
                          <Typography.Text strong ellipsis={{ tooltip: tool.display_name }}>
                            {tool.display_name}
                          </Typography.Text>
                          {(tool.name !== tool.display_name || version) && (
                            <div className="eap-tool-sub">
                              {tool.name !== tool.display_name && (
                                <Typography.Text
                                  className="eap-resource-call"
                                  ellipsis={{ tooltip: tool.name }}
                                >
                                  {tool.name}
                                </Typography.Text>
                              )}
                              {version && (
                                <span
                                  className={`eap-tool-version ${pending ? "is-pending" : ""}`}
                                  title={pending ? "远端版本与当前版本不一致，待确认" : "当前版本"}
                                >
                                  {version}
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
                          {tool.source === "builtin"
                            ? "内置工具"
                            : tool.source === "mcp"
                              ? `MCP 工具${tool.server_id ? ` · ${tool.server_id}` : ""}`
                              : tool.source}
                        </Typography.Text>
                        <Space size={4}>
                          <Button size="small" type="text" onClick={() => setEditing(tool)}>
                            编辑
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            loading={busy === "tool-versions"}
                            disabled={!!busy}
                            onClick={() =>
                              void read("tool-versions", async () => {
                                const versions = await adminApi<ToolVersion[]>(
                                  `/tools/${encodeURIComponent(tool.id)}/versions`,
                                );
                                setHistory({ tool, versions });
                              })
                            }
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
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{ width: 28, height: 28, background: "#eff4ff", color: "#155eef" }}
            >
              <Wrench size={15} />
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
                }
              : { display_name: "", notes: "" }
          }
          onFinish={(values) => {
            if (editing)
              void update(editing, values).then((ok) => {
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
            <Form.Item name="notes" label="管理备注">
              <Input.TextArea rows={3} maxLength={500} />
            </Form.Item>
          </div>
        </Form>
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
            { title: "版本", dataIndex: "version" },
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
