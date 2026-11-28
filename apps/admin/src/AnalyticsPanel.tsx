import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Progress,
  Row,
  Segmented,
  Select,
  Skeleton,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  Activity,
  AlertTriangle,
  Bot,
  Building2,
  Coins,
  Cpu,
  Eye,
  Gauge,
  HelpCircle,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
  Users,
  Zap,
} from "lucide-react";
import type { components } from "@eap/contracts";
import { adminApi, describeError } from "./api";
import type { Catalog, PanelProps } from "./catalog";
import { DateText } from "./IdentityManagement";

type AdminAnalyticsOverview = components["schemas"]["AdminAnalyticsOverview"];
type AnalyticsDailyPoint = components["schemas"]["AnalyticsDailyPoint"];
type AnalyticsAgentRow = components["schemas"]["AnalyticsAgentRow"];
type AnalyticsModelRow = components["schemas"]["AnalyticsModelRow"];
type AnalyticsDepartmentRow = components["schemas"]["AnalyticsDepartmentRow"];
type AnalyticsFailedToolRow = components["schemas"]["AnalyticsFailedToolRow"];
type AnalyticsNegativeFeedbackRow = components["schemas"]["AnalyticsNegativeFeedbackRow"];

type CurrencyMode = "CNY" | "USD";
type TrendMetric = "runs" | "tokens";

function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toLocaleString("zh-CN");
}

function formatCost(usd: number, currency: CurrencyMode, rate: number): string {
  const amount = currency === "CNY" ? usd * rate : usd;
  const symbol = currency === "CNY" ? "¥" : "$";
  if (!Number.isFinite(amount) || amount <= 0) return `${symbol}0.00`;
  if (amount < 0.01) return `${symbol}${amount.toFixed(4)}`;
  return `${symbol}${amount.toFixed(2)}`;
}

function formatPercent(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function DailyTrendChart({
  points,
  metric,
}: {
  points: readonly AnalyticsDailyPoint[];
  metric: TrendMetric;
}) {
  if (!points.length) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选周期暂无趋势数据" />;
  }

  const values = points.map((p) =>
    metric === "runs" ? (p.total_runs ?? 0) : (p.total_tokens ?? 0),
  );
  const maxVal = Math.max(1, ...values);
  const width = 760;
  const height = 190;
  const padLeft = 48;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const stepX = plotW / Math.max(1, points.length);
  const barW = Math.max(4, Math.min(26, stepX * 0.62));
  const labelStride = Math.max(1, Math.ceil(points.length / 8));

  return (
    <div style={{ width: "100%", overflowX: "auto" }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={metric === "runs" ? "每日对话调用趋势图" : "每日 Token 消耗趋势图"}
        style={{ width: "100%", minWidth: 520, height: 200, display: "block" }}
      >
        {[0, 0.5, 1].map((ratio) => {
          const y = padTop + plotH * (1 - ratio);
          const tick = Math.round(maxVal * ratio);
          return (
            <g key={ratio}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="#eaecf0"
                strokeDasharray={ratio === 0 ? undefined : "3 3"}
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                fontSize={10.5}
                fill="#667085"
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {formatCompactNumber(tick)}
              </text>
            </g>
          );
        })}

        {points.map((pt, idx) => {
          const totalRuns = pt.total_runs ?? 0;
          const succeededRuns = pt.succeeded_runs ?? 0;
          const failedRuns = pt.failed_runs ?? 0;
          const totalTokens = pt.total_tokens ?? 0;
          const cacheReadTokens = pt.cache_read_tokens ?? 0;
          const totalVal = metric === "runs" ? totalRuns : totalTokens;
          const secondaryVal = metric === "runs" ? failedRuns : cacheReadTokens;
          const barH = totalVal > 0 ? Math.max(2, (totalVal / maxVal) * plotH) : 0;
          const secH =
            secondaryVal > 0 ? Math.min(barH, Math.max(2, (secondaryVal / maxVal) * plotH)) : 0;
          const x = padLeft + idx * stepX + (stepX - barW) / 2;
          const y = padTop + plotH - barH;
          const secY = padTop + plotH - secH;
          const tooltipText =
            metric === "runs"
              ? `${pt.date}：总计 ${totalRuns} 次（成功 ${succeededRuns} / 失败 ${failedRuns}）`
              : `${pt.date}：总计 ${totalTokens.toLocaleString("zh-CN")} Tokens（缓存命中 ${cacheReadTokens.toLocaleString("zh-CN")}）`;

          return (
            <g key={pt.date}>
              <title>{tooltipText}</title>
              {barH > 0 && (
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={barH}
                  rx={3}
                  fill={metric === "runs" ? "#155eef" : "#444ce7"}
                  opacity={0.85}
                />
              )}
              {secH > 0 && (
                <rect
                  x={x}
                  y={secY}
                  width={barW}
                  height={secH}
                  rx={2}
                  fill={metric === "runs" ? "#f04438" : "#12b76a"}
                />
              )}
              {(idx % labelStride === 0 || idx === points.length - 1) && (
                <text
                  x={x + barW / 2}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize={10.5}
                  fill="#667085"
                >
                  {pt.date.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <Flex justify="flex-end" gap={16} style={{ marginTop: 4, fontSize: 12, color: "#667085" }}>
        {metric === "runs" ? (
          <>
            <Space size={6}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 2,
                  background: "#155eef",
                  display: "inline-block",
                }}
              />
              <span>总调用次数</span>
            </Space>
            <Space size={6}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 2,
                  background: "#f04438",
                  display: "inline-block",
                }}
              />
              <span>失败次数</span>
            </Space>
          </>
        ) : (
          <>
            <Space size={6}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 2,
                  background: "#444ce7",
                  display: "inline-block",
                }}
              />
              <span>总 Token 消耗</span>
            </Space>
            <Space size={6}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 2,
                  background: "#12b76a",
                  display: "inline-block",
                }}
              />
              <span>Prompt 缓存命中 Token</span>
            </Space>
          </>
        )}
      </Flex>
    </div>
  );
}

export function NegativeFeedbackDetail({ feedback }: { feedback: AnalyticsNegativeFeedbackRow }) {
  return (
    <Descriptions column={1} bordered size="small">
      <Descriptions.Item label="提交时间">
        <DateText value={feedback.created_at} />
      </Descriptions.Item>
      <Descriptions.Item label="用户">{feedback.username}</Descriptions.Item>
      <Descriptions.Item label="Agent / 模型">
        {feedback.agent_name || "—"} · {feedback.model_name || "—"}
      </Descriptions.Item>
      <Descriptions.Item label="点踩原因">
        <Tag color="error">{feedback.reason || "未分类"}</Tag>
      </Descriptions.Item>
      <Descriptions.Item label="用户补充说明">{feedback.comment || "无"}</Descriptions.Item>
      <Descriptions.Item label="用户提问摘要">
        <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: "pre-wrap" }}>
          {feedback.prompt_preview || "—"}
        </Typography.Paragraph>
      </Descriptions.Item>
      <Descriptions.Item label="助手回答摘要">
        <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: "pre-wrap" }}>
          {feedback.reply_preview || "—"}
        </Typography.Paragraph>
      </Descriptions.Item>
    </Descriptions>
  );
}

export type AnalyticsPanelProps = PanelProps & {
  initialOverview?: AdminAnalyticsOverview | undefined;
  initialCurrency?: CurrencyMode | undefined;
  initialTrendMetric?: TrendMetric | undefined;
  initialActiveTab?: string | undefined;
};

export function AnalyticsPanel({
  data,
  initialOverview,
  initialCurrency,
  initialTrendMetric,
  initialActiveTab,
}: AnalyticsPanelProps) {
  const [days, setDays] = useState<number>(initialOverview?.days ?? 30);
  const [tenantId, setTenantId] = useState<string>("");
  const [currency, setCurrency] = useState<CurrencyMode>(initialCurrency ?? "CNY");
  const [trendMetric, setTrendMetric] = useState<TrendMetric>(initialTrendMetric ?? "runs");
  const [refreshTick, setRefreshTick] = useState(0);
  const [viewingFeedback, setViewingFeedback] = useState<AnalyticsNegativeFeedbackRow | null>(null);

  const requestPath = useMemo(() => {
    const params = new URLSearchParams({ days: String(days) });
    if (tenantId) params.set("tenant_id", tenantId);
    return `/analytics/overview?${params.toString()}`;
  }, [days, tenantId]);

  const usingInitial = Boolean(
    initialOverview && refreshTick === 0 && days === initialOverview.days && !tenantId,
  );
  const currentKey = `${requestPath}#${refreshTick}`;

  const [fetchState, setFetchState] = useState<{
    key: string;
    dataRef: Catalog;
    overview: AdminAnalyticsOverview | null;
    error: string;
  }>({
    key: "",
    dataRef: data,
    overview: initialOverview ?? null,
    error: "",
  });

  const loading = !usingInitial && (fetchState.key !== currentKey || fetchState.dataRef !== data);
  const overview = usingInitial ? (initialOverview ?? null) : fetchState.overview;
  const error = usingInitial ? "" : fetchState.error;

  useEffect(() => {
    if (usingInitial) {
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await adminApi<AdminAnalyticsOverview>(requestPath, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setFetchState({ key: currentKey, dataRef: data, overview: res, error: "" });
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          setFetchState((prev) => ({
            key: currentKey,
            dataRef: data,
            overview: prev.overview,
            error: describeError(failure),
          }));
        }
      }
    })();
    return () => controller.abort();
  }, [usingInitial, requestPath, currentKey, data]);

  const rate = overview?.usd_to_cny_rate ?? 7.2;
  const summary = overview?.summary;

  const agentColumns: ColumnsType<AnalyticsAgentRow> = [
    {
      title: "Agent",
      dataIndex: "agent_name",
      render: (name: string) => <Typography.Text strong>{name}</Typography.Text>,
    },
    {
      title: "调用轮次",
      dataIndex: "run_count",
      align: "right",
      render: (v: number, r) => (
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          {v.toLocaleString("zh-CN")}（成功率{" "}
          {v > 0 ? `${(((r.succeeded_runs ?? 0) / v) * 100).toFixed(0)}%` : "—"}）
        </span>
      ),
    },
    { title: "活跃人数", dataIndex: "active_users", align: "right" },
    {
      title: "累计 Token",
      dataIndex: "total_tokens",
      align: "right",
      render: (v: number) => (
        <span style={{ fontVariantNumeric: "tabular-nums" }}>{formatCompactNumber(v)}</span>
      ),
    },
    {
      title: "缓存命中率",
      dataIndex: "cache_hit_rate",
      width: 150,
      render: (ratio: number | null) =>
        ratio === null ? (
          <Typography.Text type="secondary">—</Typography.Text>
        ) : (
          <Progress
            percent={Number((ratio * 100).toFixed(1))}
            size="small"
            strokeColor={ratio >= 0.5 ? "#12b76a" : ratio >= 0.2 ? "#155eef" : "#f79009"}
          />
        ),
    },
    {
      title: "参考费用",
      dataIndex: "estimated_cost_usd",
      align: "right",
      render: (usd: number) => (
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          {formatCost(usd, currency, rate)}
        </span>
      ),
    },
    {
      title: "平均耗时",
      dataIndex: "avg_execution_ms",
      align: "right",
      render: (ms: number | null) => (
        <span style={{ fontVariantNumeric: "tabular-nums" }}>{formatMs(ms)}</span>
      ),
    },
  ];

  const modelColumns: ColumnsType<AnalyticsModelRow> = [
    {
      title: "模型",
      dataIndex: "display_name",
      render: (name: string, row) => (
        <div>
          <Typography.Text strong>{name}</Typography.Text>
          <div style={{ fontSize: 11.5, color: "#667085", fontFamily: "monospace" }}>
            {row.model_name}
          </div>
        </div>
      ),
    },
    {
      title: "定价来源",
      dataIndex: "pricing_source",
      width: 110,
      render: (src: string) =>
        src === "catalog" ? (
          <Tag color="blue" style={{ marginInlineEnd: 0 }}>
            models.dev
          </Tag>
        ) : (
          <Tag style={{ marginInlineEnd: 0 }}>未定价</Tag>
        ),
    },
    { title: "调用轮次", dataIndex: "run_count", align: "right" },
    {
      title: "输入 / 缓存命中",
      align: "right",
      render: (_, row) => (
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          {formatCompactNumber(row.input_tokens ?? 0)} /{" "}
          <span style={{ color: "#027a48" }}>
            {formatCompactNumber(row.cache_read_tokens ?? 0)}
          </span>
        </span>
      ),
    },
    {
      title: "输出 / 思考",
      align: "right",
      render: (_, row) => (
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          {formatCompactNumber(row.output_tokens ?? 0)} /{" "}
          {formatCompactNumber(row.reasoning_tokens ?? 0)}
        </span>
      ),
    },
    {
      title: "缓存命中率",
      dataIndex: "cache_hit_rate",
      align: "right",
      render: (ratio: number | null) => (
        <span style={{ fontVariantNumeric: "tabular-nums" }}>{formatPercent(ratio)}</span>
      ),
    },
    {
      title: "估算费用",
      dataIndex: "estimated_cost_usd",
      align: "right",
      render: (usd: number, row) =>
        row.pricing_source === "catalog" ? (
          <Typography.Text strong style={{ fontVariantNumeric: "tabular-nums" }}>
            {formatCost(usd, currency, rate)}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    {
      title: "缓存节省",
      dataIndex: "cache_saved_usd",
      align: "right",
      render: (usd: number, row) =>
        row.pricing_source === "catalog" && usd > 0 ? (
          <Typography.Text type="success" style={{ fontVariantNumeric: "tabular-nums" }}>
            -{formatCost(usd, currency, rate)}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
  ];

  const deptColumns: ColumnsType<AnalyticsDepartmentRow> = [
    {
      title: "部门",
      dataIndex: "department_name",
      render: (v: string) => <Typography.Text strong>{v}</Typography.Text>,
    },
    { title: "活跃人数", dataIndex: "active_users", align: "right" },
    { title: "对话轮次", dataIndex: "run_count", align: "right" },
    {
      title: "累计 Token",
      dataIndex: "total_tokens",
      align: "right",
      render: (v: number) => (
        <span style={{ fontVariantNumeric: "tabular-nums" }}>{formatCompactNumber(v)}</span>
      ),
    },
    {
      title: "参考费用",
      dataIndex: "estimated_cost_usd",
      align: "right",
      render: (usd: number) => (
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          {formatCost(usd, currency, rate)}
        </span>
      ),
    },
  ];

  const failedToolColumns: ColumnsType<AnalyticsFailedToolRow> = [
    {
      title: "工具名称",
      dataIndex: "display_name",
      render: (label: string, row) => (
        <div>
          <Typography.Text strong>{label}</Typography.Text>
          <div style={{ fontSize: 11.5, color: "#667085", fontFamily: "monospace" }}>
            {row.tool_name}
          </div>
        </div>
      ),
    },
    {
      title: "失败次数",
      dataIndex: "failed_count",
      align: "right",
      width: 100,
      render: (v: number) => <Tag color="error">{v} 次</Tag>,
    },
    {
      title: "最近错误码",
      dataIndex: "last_error_code",
      width: 180,
      render: (code: string | null) =>
        code ? <Tag style={{ fontFamily: "monospace" }}>{code}</Tag> : "—",
    },
    {
      title: "最近报错摘要",
      dataIndex: "last_summary",
      ellipsis: true,
      render: (text: string | null) => (
        <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
          {text || "—"}
        </Typography.Text>
      ),
    },
    {
      title: "最近发生时间",
      dataIndex: "last_failed_at",
      width: 170,
      render: (ts: string | null) => (ts ? <DateText value={ts} /> : "—"),
    },
  ];

  const negativeFbColumns: ColumnsType<AnalyticsNegativeFeedbackRow> = [
    {
      title: "时间",
      dataIndex: "created_at",
      width: 165,
      render: (ts: string) => <DateText value={ts} />,
    },
    { title: "用户", dataIndex: "username", width: 110 },
    { title: "Agent", dataIndex: "agent_name", width: 140 },
    {
      title: "原因 / 备注",
      render: (_, row) => (
        <Space size={4} wrap>
          {row.reason && <Tag color="error">{row.reason}</Tag>}
          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
            {row.comment || row.prompt_preview.slice(0, 60)}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: "操作",
      width: 90,
      align: "right",
      render: (_, row) => (
        <Button
          size="small"
          type="link"
          icon={<Eye size={13} />}
          onClick={() => setViewingFeedback(row)}
        >
          回看
        </Button>
      ),
    },
  ];

  return (
    <Flex vertical gap={16} data-slot="admin-analytics-panel">
      {/* Toolbar */}
      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <Space size={10} wrap>
          <Segmented
            value={days}
            onChange={(val) => setDays(Number(val))}
            options={[
              { label: "近 7 天", value: 7 },
              { label: "近 30 天", value: 30 },
              { label: "近 90 天", value: 90 },
            ]}
          />
          {data.tenants.length > 0 && (
            <Select
              allowClear
              placeholder="全部租户"
              style={{ width: 180 }}
              value={tenantId || undefined}
              onChange={(val) => setTenantId(val ?? "")}
              options={data.tenants.map((t) => ({ label: t.name, value: t.id }))}
            />
          )}
          <Segmented
            value={currency}
            onChange={(val) => setCurrency(val as CurrencyMode)}
            options={[
              { label: "人民币 (CNY)", value: "CNY" },
              { label: "美元 (USD)", value: "USD" },
            ]}
          />
        </Space>

        <Space size={8}>
          <Tooltip title="成本依据 models.dev 公开目录四维参考单价（input / output / cache_read / cache_write）在每次 Run 结束时锁价估算，仅作趋势分析参考，不作为财务对账依据。">
            <Typography.Text type="secondary" style={{ fontSize: 12, cursor: "help" }}>
              <Space size={4}>
                <HelpCircle size={13} />
                <span>参考单价来源：models.dev（汇率 1 USD ≈ ¥{rate.toFixed(2)}）</span>
              </Space>
            </Typography.Text>
          </Tooltip>
          <Button
            size="small"
            icon={<RefreshCw size={13} />}
            loading={loading}
            onClick={() => setRefreshTick((v) => v + 1)}
          >
            刷新
          </Button>
        </Space>
      </Flex>

      {error && <Alert type="error" showIcon title={error} />}

      {loading && !overview ? (
        <Card>
          <Skeleton active paragraph={{ rows: 8 }} />
        </Card>
      ) : summary ? (
        <>
          {/* KPI Row 1: Volume, Adoption, Tokens, Cost */}
          <Row gutter={[14, 14]}>
            <Col xs={24} sm={12} lg={6}>
              <Card size="small">
                <Statistic
                  title={
                    <Space size={6}>
                      <Activity size={14} color="#155eef" />
                      <span>总对话轮次</span>
                    </Space>
                  }
                  value={summary.total_runs ?? 0}
                  suffix={
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      成功率 {formatPercent(summary.success_rate)}
                    </Typography.Text>
                  }
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  成功 {summary.succeeded_runs ?? 0} · 失败 {summary.failed_runs ?? 0} · 取消{" "}
                  {summary.cancelled_runs ?? 0}
                </Typography.Text>
              </Card>
            </Col>

            <Col xs={24} sm={12} lg={6}>
              <Card size="small">
                <Statistic
                  title={
                    <Space size={6}>
                      <Users size={14} color="#155eef" />
                      <span>活跃用户数</span>
                    </Space>
                  }
                  value={summary.active_users ?? 0}
                  suffix="人"
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  覆盖 {(summary.total_sessions ?? 0).toLocaleString("zh-CN")} 个对话会话
                </Typography.Text>
              </Card>
            </Col>

            <Col xs={24} sm={12} lg={6}>
              <Card size="small">
                <Statistic
                  title={
                    <Space size={6}>
                      <Cpu size={14} color="#444ce7" />
                      <span>累计 Token 消耗</span>
                    </Space>
                  }
                  value={formatCompactNumber(summary.total_tokens ?? 0)}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  输入 {formatCompactNumber(summary.input_tokens ?? 0)} · 输出{" "}
                  {formatCompactNumber(summary.output_tokens ?? 0)}（已采集{" "}
                  {summary.telemetry_run_count ?? 0} 次）
                </Typography.Text>
              </Card>
            </Col>

            <Col xs={24} sm={12} lg={6}>
              <Card size="small">
                <Statistic
                  title={
                    <Space size={6}>
                      <Coins size={14} color="#d97706" />
                      <span>估算参考费用</span>
                    </Space>
                  }
                  value={formatCost(summary.estimated_cost_usd ?? 0, currency, rate)}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  已定价 {summary.priced_run_count ?? 0} 次
                  {(summary.unpriced_run_count ?? 0) > 0
                    ? ` · 未命中目录价 ${summary.unpriced_run_count ?? 0} 次`
                    : " · 全量命中目录价"}
                </Typography.Text>
              </Card>
            </Col>
          </Row>

          {/* KPI Row 2: Cache Hit Rate & Savings, Reasoning Ratio, Latency, Quality */}
          <Row gutter={[14, 14]}>
            <Col xs={24} sm={12} lg={6}>
              <Card size="small">
                <Statistic
                  title={
                    <Space size={6}>
                      <Zap size={14} color="#12b76a" />
                      <span>Prompt 缓存命中率</span>
                    </Space>
                  }
                  value={formatPercent(summary.cache_hit_rate)}
                  styles={{ content: { color: "#027a48" } }}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  命中 {formatCompactNumber(summary.cache_read_tokens ?? 0)} · 累计节省{" "}
                  <strong style={{ color: "#027a48" }}>
                    {formatCost(summary.cache_saved_usd ?? 0, currency, rate)}
                  </strong>
                </Typography.Text>
              </Card>
            </Col>

            <Col xs={24} sm={12} lg={6}>
              <Card size="small">
                <Statistic
                  title={
                    <Space size={6}>
                      <Bot size={14} color="#6941c6" />
                      <span>思考 Token 占比</span>
                    </Space>
                  }
                  value={formatPercent(summary.reasoning_ratio)}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  思考输出 {formatCompactNumber(summary.reasoning_tokens ?? 0)} / 总输出{" "}
                  {formatCompactNumber(summary.output_tokens ?? 0)}
                </Typography.Text>
              </Card>
            </Col>

            <Col xs={24} sm={12} lg={6}>
              <Card size="small">
                <Statistic
                  title={
                    <Space size={6}>
                      <Gauge size={14} color="#155eef" />
                      <span>平均首字耗时 (TTFT)</span>
                    </Space>
                  }
                  value={formatMs(summary.avg_ttft_ms)}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  P50 {formatMs(summary.p50_execution_ms)} · P95{" "}
                  {formatMs(summary.p95_execution_ms)}
                </Typography.Text>
              </Card>
            </Col>

            <Col xs={24} sm={12} lg={6}>
              <Card size="small">
                <Statistic
                  title={
                    <Space size={6}>
                      <ThumbsUp size={14} color="#027a48" />
                      <span>回答好评率</span>
                    </Space>
                  }
                  value={formatPercent(summary.positive_rate)}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  有帮助 {summary.feedback_positive ?? 0} · 需改进 {summary.feedback_negative ?? 0}
                  （共 {summary.feedback_total ?? 0} 条）
                </Typography.Text>
              </Card>
            </Col>
          </Row>

          {/* Daily Trend Card */}
          <Card
            size="small"
            title={`每日运行趋势（近 ${overview.days} 天）`}
            extra={
              <Segmented
                size="small"
                value={trendMetric}
                onChange={(val) => setTrendMetric(val as TrendMetric)}
                options={[
                  { label: "调用次数", value: "runs" },
                  { label: "Token 与缓存", value: "tokens" },
                ]}
              />
            }
          >
            <DailyTrendChart points={overview.daily_trend ?? []} metric={trendMetric} />
          </Card>

          {/* Breakdown Tabs */}
          <Card size="small">
            <Tabs
              defaultActiveKey={initialActiveTab ?? "agents"}
              items={[
                {
                  key: "agents",
                  label: (
                    <Space size={6}>
                      <Bot size={14} />
                      <span>Agent 排行 ({(overview.by_agent ?? []).length})</span>
                    </Space>
                  ),
                  children: (
                    <Table<AnalyticsAgentRow>
                      size="small"
                      rowKey="agent_id"
                      pagination={false}
                      dataSource={overview.by_agent ?? []}
                      columns={agentColumns}
                      locale={{ emptyText: "周期内暂无 Agent 调用记录" }}
                    />
                  ),
                },
                {
                  key: "models",
                  label: (
                    <Space size={6}>
                      <Cpu size={14} />
                      <span>模型用量与成本 ({(overview.by_model ?? []).length})</span>
                    </Space>
                  ),
                  children: (
                    <Table<AnalyticsModelRow>
                      size="small"
                      rowKey="model_key"
                      pagination={false}
                      dataSource={overview.by_model ?? []}
                      columns={modelColumns}
                      locale={{ emptyText: "周期内暂无模型调用记录" }}
                    />
                  ),
                },
                {
                  key: "departments",
                  label: (
                    <Space size={6}>
                      <Building2 size={14} />
                      <span>部门活跃排行 ({(overview.by_department ?? []).length})</span>
                    </Space>
                  ),
                  children: (
                    <Table<AnalyticsDepartmentRow>
                      size="small"
                      rowKey="department_id"
                      pagination={false}
                      dataSource={overview.by_department ?? []}
                      columns={deptColumns}
                      locale={{ emptyText: "周期内暂无部门使用记录" }}
                    />
                  ),
                },
                {
                  key: "failed-tools",
                  label: (
                    <Space size={6}>
                      <AlertTriangle size={14} color="#f04438" />
                      <span>高频失败工具 Top 10 ({(overview.top_failed_tools ?? []).length})</span>
                    </Space>
                  ),
                  children: (
                    <Table<AnalyticsFailedToolRow>
                      size="small"
                      rowKey="tool_name"
                      pagination={false}
                      dataSource={overview.top_failed_tools ?? []}
                      columns={failedToolColumns}
                      locale={{ emptyText: "周期内零工具失败记录" }}
                    />
                  ),
                },
                {
                  key: "negative-feedback",
                  label: (
                    <Space size={6}>
                      <ThumbsDown size={14} color="#f04438" />
                      <span>近期点踩回看 ({(overview.recent_negative_feedback ?? []).length})</span>
                    </Space>
                  ),
                  children: (
                    <Table<AnalyticsNegativeFeedbackRow>
                      size="small"
                      rowKey="id"
                      pagination={false}
                      dataSource={overview.recent_negative_feedback ?? []}
                      columns={negativeFbColumns}
                      locale={{ emptyText: "周期内暂无点踩反馈" }}
                    />
                  ),
                },
              ]}
            />
          </Card>
        </>
      ) : null}

      <Drawer
        title="点踩对话详情回看"
        open={Boolean(viewingFeedback)}
        onClose={() => setViewingFeedback(null)}
        size="large"
      >
        {viewingFeedback && <NegativeFeedbackDetail feedback={viewingFeedback} />}
      </Drawer>
    </Flex>
  );
}
