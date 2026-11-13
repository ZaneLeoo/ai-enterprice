import { useCallback, useEffect, useState } from "react";
import {
  Button,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  Space,
  Table,
  Tooltip,
  Typography,
  message,
} from "antd";
import { HelpCircle, Search } from "lucide-react";
import { AdminApiError, adminApi, describeError } from "./api";
import type { AuditListResponse, AuditRecord } from "./catalog";

type AuditFilterFields = {
  trace_id?: string;
  run_id?: string;
  user_id?: string;
  tool_name?: string;
  action?: string;
  status?: string;
};

export function AuditPanel({ onExpired }: { onExpired: () => void }) {
  const [form] = Form.useForm<AuditFilterFields>();
  const [items, setItems] = useState<AuditRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(20);
  const [loading, setLoading] = useState(true);
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<AuditRecord | null>(null);
  const [filters, setFilters] = useState<AuditFilterFields>({});
  const [messageApi, contextHolder] = message.useMessage();

  const load = useCallback(
    async (nextOffset = 0, nextLimit = limit, activeFilters = filters) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        params.set("offset", String(nextOffset));
        params.set("limit", String(nextLimit));
        for (const [key, value] of Object.entries(activeFilters)) {
          if (value?.trim()) params.set(key, value.trim());
        }
        const res = await adminApi<AuditListResponse>(`/audit?${params.toString()}`);
        setItems(res.items ?? []);
        setTotal(res.total ?? 0);
        setOffset(res.offset ?? nextOffset);
        setLimit(res.limit ?? nextLimit);
      } catch (error) {
        if (error instanceof AdminApiError && error.status === 401) onExpired();
        else messageApi.error(describeError(error));
      } finally {
        setLoading(false);
      }
    },
    [filters, limit, messageApi, onExpired],
  );

  useEffect(() => {
    // Synchronize audit table with server pagination and filters.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(0, limit, filters);
  }, [filters, limit, load]);

  async function inspectRecord(id: string) {
    // 按行记录加载态：否则首条记录永远不转圈（上一条 id 才会命中）。
    setDetailLoadingId(id);
    try {
      const record = await adminApi<AuditRecord>(`/audit/${encodeURIComponent(id)}`);
      setSelected(record);
    } catch (error) {
      if (error instanceof AdminApiError && error.status === 401) onExpired();
      else messageApi.error(describeError(error));
    } finally {
      setDetailLoadingId(null);
    }
  }

  return (
    <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
      {contextHolder}
      <Flex align="center" gap={6}>
        <Typography.Text strong style={{ fontSize: 14 }}>
          追加式审计与 Trace 追溯
        </Typography.Text>
        <Tooltip title="审计记录独立于聊天会话保存，数据库拒绝更新与删除；删除会话后仍可按 Trace ID 或运行 ID 检索完整操作链路，敏感凭据已自动脱敏。">
          <span className="eap-help-icon">
            <HelpCircle size={14} />
          </span>
        </Tooltip>
      </Flex>
      <Form<AuditFilterFields>
        form={form}
        layout="inline"
        onFinish={(values) => {
          setFilters(values);
        }}
      >
        <Form.Item name="trace_id" label="Trace ID">
          <Input placeholder="输入 Trace ID" allowClear />
        </Form.Item>
        <Form.Item name="run_id" label="运行 ID">
          <Input placeholder="输入 Run ID" allowClear />
        </Form.Item>
        <Form.Item name="user_id" label="用户 ID">
          <Input placeholder="输入用户 ID" allowClear />
        </Form.Item>
        <Form.Item name="tool_name" label="工具名称">
          <Input placeholder="如 mes_add_work_order_note" allowClear />
        </Form.Item>
        <Form.Item name="action" label="动作">
          <Input placeholder="如 tool.completed" allowClear />
        </Form.Item>
        <Form.Item name="status" label="状态">
          <Input placeholder="如 completed / denied" allowClear />
        </Form.Item>
        <Form.Item>
          <Space>
            <Button type="primary" icon={<Search size={13} />} htmlType="submit" loading={loading}>
              查询审计
            </Button>
            <Button
              onClick={() => {
                form.resetFields();
                setFilters({});
              }}
            >
              重置筛选
            </Button>
          </Space>
        </Form.Item>
      </Form>
      <Table<AuditRecord>
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={items}
        pagination={{
          current: Math.floor(offset / limit) + 1,
          pageSize: limit,
          total,
          showSizeChanger: false,
          onChange: (page, pageSize) => {
            void load((page - 1) * pageSize, pageSize, filters);
          },
        }}
        columns={[
          {
            title: "时间",
            dataIndex: "created_at",
            render: (value: string) => new Date(value).toLocaleString("zh-CN"),
          },
          {
            title: "动作",
            dataIndex: "action",
            render: (value: string) => <span className="eap-meta-pill">{value}</span>,
          },
          {
            title: "操作者",
            render: (_, row) => row.actor_name || row.user_id || "系统",
          },
          {
            title: "资源 / 工具",
            render: (_, row) =>
              row.display_name || row.tool_name || row.resource_id || row.resource_type || "-",
          },
          {
            title: "状态",
            render: (_, row) => (
              <Space size={4}>
                {row.status && <span className="eap-meta-pill">{row.status}</span>}
                {row.error_code && (
                  <span className="eap-corner-badge is-warning">{row.error_code}</span>
                )}
              </Space>
            ),
          },
          {
            title: "Trace ID",
            dataIndex: "trace_id",
            render: (value: string | null) => value || "-",
          },
          {
            title: "操作",
            render: (_, row) => (
              <Button
                size="small"
                loading={detailLoadingId === row.id}
                onClick={() => void inspectRecord(row.id)}
              >
                详情
              </Button>
            ),
          },
        ]}
      />
      <Drawer title="审计记录详情" open={!!selected} onClose={() => setSelected(null)} size="large">
        {selected && (
          <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
            <Descriptions bordered column={1} size="small">
              <Descriptions.Item label="审计 ID">{selected.id}</Descriptions.Item>
              <Descriptions.Item label="动作">{selected.action}</Descriptions.Item>
              <Descriptions.Item label="Trace ID">{selected.trace_id ?? "-"}</Descriptions.Item>
              <Descriptions.Item label="Request ID">{selected.request_id ?? "-"}</Descriptions.Item>
              <Descriptions.Item label="运行 ID">{selected.run_id ?? "-"}</Descriptions.Item>
              <Descriptions.Item label="会话 ID">{selected.session_id ?? "-"}</Descriptions.Item>
              <Descriptions.Item label="操作者">
                {selected.actor_name ?? "-"} ({selected.user_id ?? "无用户 ID"})
              </Descriptions.Item>
              <Descriptions.Item label="Agent">
                {selected.agent_id
                  ? `${selected.agent_id} · v${selected.agent_version ?? "-"}`
                  : "默认 Agent"}
              </Descriptions.Item>
              <Descriptions.Item label="工具 / 资源">
                {selected.display_name || selected.tool_name || selected.resource_id || "-"}
              </Descriptions.Item>
              <Descriptions.Item label="状态 / 错误码">
                {selected.status ?? "-"}
                {selected.error_code ? ` / ${selected.error_code}` : ""}
              </Descriptions.Item>
              <Descriptions.Item label="耗时">
                {typeof selected.duration_ms === "number" ? `${selected.duration_ms} ms` : "-"}
              </Descriptions.Item>
              <Descriptions.Item label="记录时间">
                {new Date(selected.created_at).toLocaleString("zh-CN")}
              </Descriptions.Item>
            </Descriptions>
            <Input.TextArea
              readOnly
              aria-label="脱敏审计载荷"
              autoSize={{ minRows: 6, maxRows: 20 }}
              value={JSON.stringify(selected.details ?? {}, null, 2)}
            />
          </Space>
        )}
      </Drawer>
    </Space>
  );
}
