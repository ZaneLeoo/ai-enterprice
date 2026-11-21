import { useEffect, useState } from "react";
import {
  Button,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  Pagination,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { Eye, RotateCcw, Search, ThumbsDown, ThumbsUp } from "lucide-react";
import type { components } from "@eap/contracts";
import { adminApi, describeError } from "./api";
import type { PanelProps } from "./catalog";
import { DateText, IdentityCard } from "./IdentityManagement";

type AdminFeedbackItem = components["schemas"]["AdminFeedbackItem"];
type AdminFeedbackPage = components["schemas"]["AdminFeedbackPage"];
type RatingFilter = "" | "positive" | "negative";

type FilterFormValues = {
  tenant_id: string;
  rating: RatingFilter;
  q: string;
};

const EMPTY_PAGE: AdminFeedbackPage = {
  items: [],
  total: 0,
  page: 1,
  page_size: 20,
  stats: { total: 0, positive: 0, negative: 0 },
};

function RatingTag({ rating }: { rating: AdminFeedbackItem["rating"] }) {
  if (rating === "negative") {
    return (
      <Tag color="error" style={{ marginInlineEnd: 0 }}>
        <Space size={4}>
          <ThumbsDown size={12} />
          <span>需改进</span>
        </Space>
      </Tag>
    );
  }
  return (
    <Tag color="success" style={{ marginInlineEnd: 0 }}>
      <Space size={4}>
        <ThumbsUp size={12} />
        <span>有帮助</span>
      </Space>
    </Tag>
  );
}

export function FeedbackPanel({ data }: PanelProps) {
  const [form] = Form.useForm<FilterFormValues>();
  const [query, setQuery] = useState<FilterFormValues>({ tenant_id: "", rating: "", q: "" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [state, setState] = useState<{
    key: string;
    refreshKey: unknown;
    result: AdminFeedbackPage;
    error: string;
  }>();
  const [viewing, setViewing] = useState<AdminFeedbackItem | null>(null);

  const params = new URLSearchParams({
    page: String(page),
    page_size: String(pageSize),
  });
  if (query.tenant_id) params.set("tenant_id", query.tenant_id);
  if (query.rating) params.set("rating", query.rating);
  if (query.q.trim()) params.set("q", query.q.trim());
  const requestQuery = params.toString();
  const requestKey = `/feedback?${requestQuery}`;
  const loading = state?.key !== requestKey || state?.refreshKey !== data;
  const result = state?.result ?? EMPTY_PAGE;
  const error = state?.error ?? "";

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await adminApi<AdminFeedbackPage>(requestKey, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setState({ key: requestKey, refreshKey: data, result: response, error: "" });
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          setState({
            key: requestKey,
            refreshKey: data,
            result: EMPTY_PAGE,
            error: describeError(failure),
          });
        }
      }
    })();
    return () => controller.abort();
  }, [data, requestKey]);

  function applyFilters(values: FilterFormValues) {
    setPage(1);
    setQuery({
      tenant_id: values.tenant_id ?? "",
      rating: values.rating ?? "",
      q: values.q ?? "",
    });
  }

  function resetFilters() {
    const cleared: FilterFormValues = { tenant_id: "", rating: "", q: "" };
    form.setFieldsValue(cleared);
    setPage(1);
    setQuery(cleared);
  }

  function quickFilterRating(rating: RatingFilter) {
    form.setFieldValue("rating", rating);
    setPage(1);
    setQuery((current) => ({ ...current, rating }));
  }

  const columns: ColumnsType<AdminFeedbackItem> = [
    {
      title: "评价",
      dataIndex: "rating",
      width: 108,
      render: (value: AdminFeedbackItem["rating"]) => <RatingTag rating={value} />,
    },
    {
      title: "原因与补充",
      key: "reason_comment",
      width: 220,
      render: (_: unknown, item) => {
        const reason = item.reason ?? "";
        const comment = item.comment ?? "";
        if (!reason && !comment) {
          return <Typography.Text type="secondary">—</Typography.Text>;
        }
        return (
          <Flex vertical gap={4}>
            {reason && (
              <div>
                <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                  {reason}
                </Tag>
              </div>
            )}
            {comment && (
              <Typography.Text
                ellipsis={{ tooltip: comment }}
                style={{ fontSize: 12.5, maxWidth: 200 }}
              >
                {comment}
              </Typography.Text>
            )}
          </Flex>
        );
      },
    },
    {
      title: "提问摘要",
      dataIndex: "prompt_preview",
      width: 220,
      render: (value?: string) =>
        value ? (
          <Typography.Text ellipsis={{ tooltip: value }} style={{ maxWidth: 204 }}>
            {value}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    {
      title: "回答摘要",
      dataIndex: "reply_preview",
      width: 250,
      render: (value?: string) =>
        value ? (
          <Typography.Text ellipsis={{ tooltip: value }} style={{ maxWidth: 234 }}>
            {value}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    {
      title: "Agent / 模型",
      key: "agent_model",
      width: 180,
      render: (_: unknown, item) => (
        <Flex vertical gap={2}>
          <Typography.Text strong style={{ fontSize: 13 }}>
            {item.agent_name || "未关联 Agent"}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {item.model_name || "—"}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      title: "反馈人",
      key: "user",
      width: 160,
      render: (_: unknown, item) => (
        <Flex vertical gap={2}>
          <Typography.Text style={{ fontSize: 13 }}>
            {item.display_name || item.username || item.user_id}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {item.tenant_name || item.tenant_id}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      title: "更新时间",
      dataIndex: "updated_at",
      width: 150,
      render: (value: string) => <DateText value={value} />,
    },
    {
      title: "操作",
      key: "actions",
      width: 88,
      fixed: "right",
      render: (_: unknown, item) => (
        <Button type="link" size="small" icon={<Eye size={13} />} onClick={() => setViewing(item)}>
          详情
        </Button>
      ),
    },
  ];

  const stats = result.stats ?? { total: 0, positive: 0, negative: 0 };

  return (
    <IdentityCard
      error={error}
      filters={
        <Form
          name="feedback-query"
          form={form}
          layout="inline"
          initialValues={{ tenant_id: "", rating: "", q: "" }}
          onFinish={applyFilters}
          className="eap-query-form"
        >
          <Form.Item name="tenant_id" label="租户">
            <Select
              aria-label="筛选租户"
              style={{ minWidth: 160 }}
              options={[
                { value: "", label: "全部租户" },
                ...data.tenants.map((tenant) => ({
                  value: tenant.id,
                  label: `${tenant.name} (${tenant.code})`,
                })),
              ]}
            />
          </Form.Item>
          <Form.Item name="rating" label="评价">
            <Select
              aria-label="筛选评价"
              style={{ width: 124 }}
              options={[
                { value: "", label: "全部评价" },
                { value: "positive", label: "有帮助" },
                { value: "negative", label: "需改进" },
              ]}
            />
          </Form.Item>
          <Form.Item name="q" label="关键字">
            <Input
              aria-label="搜索反馈内容"
              allowClear
              placeholder="原因、补充、提问、回答或 Agent"
              maxLength={200}
              style={{ width: 240 }}
            />
          </Form.Item>
          <Form.Item>
            <Space>
              <Button type="primary" htmlType="submit" icon={<Search size={14} />}>
                查询
              </Button>
              <Button icon={<RotateCcw size={14} />} onClick={resetFilters}>
                重置
              </Button>
            </Space>
          </Form.Item>
        </Form>
      }
    >
      <Flex
        justify="space-between"
        align="center"
        wrap="wrap"
        gap={12}
        style={{ marginBottom: 12 }}
      >
        <Space size={8} wrap>
          <Button
            size="small"
            type={query.rating === "" ? "primary" : "default"}
            onClick={() => quickFilterRating("")}
          >
            全部 {stats.total ?? 0}
          </Button>
          <Button
            size="small"
            type={query.rating === "positive" ? "primary" : "default"}
            icon={<ThumbsUp size={13} />}
            onClick={() => quickFilterRating("positive")}
          >
            有帮助 {stats.positive ?? 0}
          </Button>
          <Button
            size="small"
            type={query.rating === "negative" ? "primary" : "default"}
            danger={query.rating === "negative"}
            icon={<ThumbsDown size={13} />}
            onClick={() => quickFilterRating("negative")}
          >
            需改进 {stats.negative ?? 0}
          </Button>
        </Space>
        <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
          只读质量台账 · 摘要已自动脱敏
        </Typography.Text>
      </Flex>

      <div className="eap-table-viewport">
        <Table<AdminFeedbackItem>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={result.items ?? []}
          pagination={false}
          scroll={{ x: 1120 }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无符合条件的回答反馈记录"
              />
            ),
          }}
        />
      </div>

      <Flex justify="flex-end" style={{ marginTop: 12 }}>
        <Pagination
          size="small"
          current={result.page ?? page}
          pageSize={result.page_size ?? pageSize}
          total={result.total ?? 0}
          showSizeChanger
          showTotal={(total) => `共 ${total} 条反馈`}
          onChange={(nextPage, nextSize) => {
            setPage(nextPage);
            setPageSize(nextSize);
          }}
        />
      </Flex>

      <Drawer
        title="回答反馈详情"
        open={Boolean(viewing)}
        onClose={() => setViewing(null)}
        size="large"
        destroyOnHidden
      >
        {viewing && (
          <Flex vertical gap={16}>
            <Descriptions column={2} bordered size="small">
              <Descriptions.Item label="评价">
                <RatingTag rating={viewing.rating} />
              </Descriptions.Item>
              <Descriptions.Item label="反馈原因">
                {viewing.reason ? <Tag color="orange">{viewing.reason}</Tag> : "—"}
              </Descriptions.Item>
              <Descriptions.Item label="Agent">{viewing.agent_name || "—"}</Descriptions.Item>
              <Descriptions.Item label="模型">{viewing.model_name || "—"}</Descriptions.Item>
              <Descriptions.Item label="反馈人">
                {viewing.display_name || viewing.username || viewing.user_id}
                {viewing.username && viewing.display_name ? ` (${viewing.username})` : ""}
              </Descriptions.Item>
              <Descriptions.Item label="租户">
                {viewing.tenant_name || viewing.tenant_id}
              </Descriptions.Item>
              <Descriptions.Item label="创建时间">
                <DateText value={viewing.created_at} />
              </Descriptions.Item>
              <Descriptions.Item label="更新时间">
                <DateText value={viewing.updated_at} />
              </Descriptions.Item>
              <Descriptions.Item label="会话 ID" span={2}>
                <Typography.Text code copyable>
                  {viewing.session_id}
                </Typography.Text>
              </Descriptions.Item>
              <Descriptions.Item label="Run ID" span={2}>
                <Typography.Text code copyable>
                  {viewing.run_id}
                </Typography.Text>
              </Descriptions.Item>
            </Descriptions>

            {viewing.comment && (
              <div>
                <Typography.Text strong style={{ display: "block", marginBottom: 6 }}>
                  补充说明
                </Typography.Text>
                <div
                  style={{
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "#fff7e6",
                    border: "1px solid #ffd591",
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {viewing.comment}
                </div>
              </div>
            )}

            <div>
              <Typography.Text strong style={{ display: "block", marginBottom: 6 }}>
                提问摘要
              </Typography.Text>
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 8,
                  background: "#f9fafb",
                  border: "1px solid #eaecf0",
                  whiteSpace: "pre-wrap",
                }}
              >
                {viewing.prompt_preview || "（空）"}
              </div>
            </div>

            <div>
              <Typography.Text strong style={{ display: "block", marginBottom: 6 }}>
                回答摘要
              </Typography.Text>
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 8,
                  background: "#f9fafb",
                  border: "1px solid #eaecf0",
                  whiteSpace: "pre-wrap",
                }}
              >
                {viewing.reply_preview || "（空）"}
              </div>
            </div>
          </Flex>
        )}
      </Drawer>
    </IdentityCard>
  );
}
