import { useState } from "react";
import {
  Button,
  Col,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  Pagination,
  Row,
  Segmented,
  Space,
  Switch,
  Table,
  Typography,
} from "antd";
import { Wrench } from "lucide-react";
import { adminApi } from "./api";
import { McpLogo } from "./ProviderLogos";
import type { PanelProps, Tool, ToolVersion } from "./catalog";

export function ToolsPanel({ data, loading, busy, action }: PanelProps) {
  const [editing, setEditing] = useState<Tool | null>(null);
  const [sourceFilter, setSourceFilter] = useState<"all" | "builtin" | "mcp">("all");
  const [searchText, setSearchText] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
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

  const filteredTools = data.tools.filter((tool) => {
    if (sourceFilter !== "all" && tool.source !== sourceFilter) return false;
    if (searchText.trim()) {
      const q = searchText.trim().toLowerCase();
      return (
        tool.display_name.toLowerCase().includes(q) ||
        tool.name.toLowerCase().includes(q) ||
        tool.notes.toLowerCase().includes(q)
      );
    }
    return true;
  });
  const pageCount = Math.max(1, Math.ceil(filteredTools.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pagedTools = filteredTools.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  return (
    <>
      <Flex
        justify="space-between"
        align="center"
        wrap="wrap"
        gap={12}
        style={{ marginBottom: 16 }}
      >
        <Space wrap>
          <Segmented
            value={sourceFilter}
            onChange={(val) => {
              setSourceFilter(val as "all" | "builtin" | "mcp");
              setPage(1);
            }}
            options={[
              { label: `全部工具 (${data.tools.length})`, value: "all" },
              {
                label: `内置 (${data.tools.filter((t) => t.source === "builtin").length})`,
                value: "builtin",
              },
              {
                label: `MCP 发现 (${data.tools.filter((t) => t.source === "mcp").length})`,
                value: "mcp",
              },
            ]}
          />
          <Input.Search
            allowClear
            placeholder="搜索工具名称或调用名..."
            style={{ width: 240 }}
            value={searchText}
            onChange={(e) => {
              setSearchText(e.target.value);
              setPage(1);
            }}
          />
        </Space>
      </Flex>
      {filteredTools.length > 0 ? (
        <>
          <Row gutter={[14, 14]}>
            {pagedTools.map((tool) => (
              <Col key={`card-${tool.id}`} xs={24} sm={12} lg={8}>
                <div role="row" className="eap-dify-card">
                  <div>
                    <Flex justify="space-between" align="flex-start" gap={8}>
                      <Space align="start" size={10}>
                        <span
                          className="eap-agent-avatar"
                          style={{
                            width: 34,
                            height: 34,
                            background: tool.source === "builtin" ? "#eff4ff" : "#f4f3ff",
                            color: tool.source === "builtin" ? "#155eef" : "#5925dc",
                          }}
                        >
                          {tool.source === "builtin" ? <Wrench size={16} /> : <McpLogo size={17} />}
                        </span>
                        <div>
                          <Typography.Text strong style={{ display: "block", fontSize: 14 }}>
                            {tool.display_name}
                          </Typography.Text>
                          <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                            {tool.name}
                          </Typography.Text>
                        </div>
                      </Space>
                      <Switch
                        size="small"
                        checked={tool.enabled}
                        disabled={!!busy}
                        aria-label={`启用 ${tool.display_name}`}
                        onChange={(enabled) => void update(tool, { enabled })}
                      />
                    </Flex>
                    {tool.notes && (
                      <Typography.Paragraph
                        type="secondary"
                        ellipsis={{ rows: 1 }}
                        style={{ fontSize: 12.5, marginTop: 8, marginBottom: 0 }}
                      >
                        {tool.notes}
                      </Typography.Paragraph>
                    )}
                    <Space wrap size={[6, 6]} style={{ marginTop: 10, marginBottom: 12 }}>
                      <span className="eap-meta-pill">{tool.source}</span>
                      <span className="eap-meta-pill">
                        v{tool.current_version ?? "待确认"} / {tool.observed_version ?? "已移除"}
                      </span>
                    </Space>
                  </div>
                  <Flex
                    justify="space-between"
                    align="center"
                    wrap="wrap"
                    gap={6}
                    style={{ paddingTop: 10, borderTop: "1px solid #f2f4f7" }}
                  >
                    <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                      {tool.id}
                    </Typography.Text>
                    <Space size={4} wrap>
                      <Button
                        size="small"
                        onClick={() => {
                          form.setFieldsValue({
                            display_name: tool.display_name,
                            notes: tool.notes,
                          });
                          setEditing(tool);
                        }}
                      >
                        编辑说明
                      </Button>
                      <Button
                        size="small"
                        disabled={!!busy}
                        onClick={() =>
                          void action("tool-versions", async () => {
                            const versions = await adminApi<ToolVersion[]>(
                              `/tools/${encodeURIComponent(tool.id)}/versions`,
                            );
                            setHistory({ tool, versions });
                          })
                        }
                      >
                        Schema 历史
                      </Button>
                    </Space>
                  </Flex>
                </div>
              </Col>
            ))}
          </Row>
          <Flex justify="flex-end" style={{ marginTop: 16 }}>
            <Pagination
              current={currentPage}
              pageSize={pageSize}
              total={filteredTools.length}
              showSizeChanger
              pageSizeOptions={[10, 20, 50]}
              showTotal={(total) => `共 ${total} 条`}
              onChange={(nextPage, nextPageSize) => {
                if (nextPageSize !== pageSize) {
                  setPage(1);
                  setPageSize(nextPageSize);
                } else {
                  setPage(nextPage);
                }
              }}
            />
          </Flex>
        </>
      ) : (
        !loading && <Empty description="暂无匹配的工具" />
      )}
      <Drawer
        title={
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{ width: 28, height: 28, background: "#eff4ff", color: "#155eef" }}
            >
              <Wrench size={15} />
            </span>
            <span>{`工具说明 · ${editing?.display_name ?? ""}`}</span>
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
        title={`${history?.tool.display_name ?? ""} · Schema 历史`}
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
