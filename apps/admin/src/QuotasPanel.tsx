import { useCallback, useEffect, useState } from "react";
import {
  Button,
  Card,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Select,
  Skeleton,
  Space,
  Table,
  Tooltip,
  Typography,
  message,
} from "antd";
import { Gauge, HelpCircle, Plus, RefreshCw } from "lucide-react";
import { AdminApiError, adminApi, describeError } from "./api";
import type {
  Agent,
  GovernanceCounter,
  GovernancePolicy,
  IdentityUser,
  QuotaPolicyConfig,
  QuotaScope,
  QuotasResponse,
} from "./catalog";

type PolicyFormFields = QuotaPolicyConfig & {
  scope: QuotaScope;
  scope_id: string;
};

const scopeLabels: Record<QuotaScope, string> = {
  tenant: "租户 (tenant)",
  user: "用户 (user)",
  agent: "Agent (agent)",
};

export function QuotasPanel({
  onExpired,
  agents,
  users = [],
}: {
  onExpired: () => void;
  agents: Agent[];
  users?: IdentityUser[];
}) {
  const [data, setData] = useState<QuotasResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [initialPolicy, setInitialPolicy] = useState<Partial<PolicyFormFields>>({});
  const [form] = Form.useForm<PolicyFormFields>();
  const [messageApi, contextHolder] = message.useMessage();

  function resolveScopeTarget(scope: QuotaScope, id: string) {
    if (scope === "agent") {
      if (id === "_default") return "默认 Agent (_default)";
      const found = agents.find((a) => a.id === id);
      return found ? `${found.draft.name} (${id})` : id;
    }
    if (scope === "user") {
      const found = users.find((u) => u.id === id);
      return found ? `${found.display_name} (${found.username})` : id;
    }
    return id;
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi<QuotasResponse>("/quotas");
      setData(res);
    } catch (error) {
      if (error instanceof AdminApiError && error.status === 401) onExpired();
      else messageApi.error(describeError(error));
    } finally {
      setLoading(false);
    }
  }, [messageApi, onExpired]);

  useEffect(() => {
    // Synchronize quota policies and daily counters from backend.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  function openCreate() {
    const defaults = data?.defaults ?? {
      runs_per_day: 1000,
      model_calls_per_day: 10000,
      tokens_per_day: 10000000,
      credits_per_day: null,
      concurrent_runs: 10,
      requests_per_minute: 60,
      tool_timeout_seconds: 15,
    };
    const next: PolicyFormFields = {
      scope: "agent",
      scope_id: "_default",
      ...defaults,
    };
    form.resetFields();
    setInitialPolicy(next);
    setOpen(true);
  }

  function openEdit(row: GovernancePolicy) {
    const next: PolicyFormFields = {
      scope: row.scope,
      scope_id: row.scope_id,
      ...row.config,
      credits_per_day:
        row.config.credits_per_day != null ? Number(row.config.credits_per_day) : null,
    };
    form.resetFields();
    setInitialPolicy(next);
    setOpen(true);
  }

  async function savePolicy(values: PolicyFormFields) {
    setSaving(true);
    try {
      const { scope, scope_id, ...config } = values;
      await adminApi(
        `/quotas/${encodeURIComponent(scope)}/${encodeURIComponent(scope_id.trim())}`,
        {
          method: "PUT",
          body: JSON.stringify({
            ...config,
            credits_per_day:
              config.credits_per_day === undefined || config.credits_per_day === ""
                ? null
                : config.credits_per_day,
          }),
        },
      );
      messageApi.success("配额与限流策略已保存");
      setOpen(false);
      await load();
    } catch (error) {
      if (error instanceof AdminApiError && error.status === 401) onExpired();
      else messageApi.error(describeError(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
      {contextHolder}
      <Card
        size="small"
        title={
          <Space size={6}>
            <span>默认工程配额基线</span>
            <Tooltip title="租户、用户、Agent 三级策略在每次 Run 准入、模型调用与工具调度边界取交集执行。默认 Agent 作用域 ID 填 _default。">
              <span className="eap-help-icon">
                <HelpCircle size={14} />
              </span>
            </Tooltip>
          </Space>
        }
        extra={
          <Space>
            <Button
              size="small"
              icon={<RefreshCw size={13} />}
              onClick={() => void load()}
              loading={loading}
            >
              刷新配额
            </Button>
            <Button size="small" type="primary" icon={<Plus size={13} />} onClick={openCreate}>
              配置配额策略
            </Button>
          </Space>
        }
      >
        {data?.defaults ? (
          <Descriptions size="small" column={{ xs: 1, sm: 2, md: 4 }}>
            <Descriptions.Item label="每日 Run 上限">
              {data.defaults.runs_per_day}
            </Descriptions.Item>
            <Descriptions.Item label="每日模型调用">
              {data.defaults.model_calls_per_day}
            </Descriptions.Item>
            <Descriptions.Item label="每日 Token 上限">
              {data.defaults.tokens_per_day}
            </Descriptions.Item>
            <Descriptions.Item label="并发活动 Run">
              {data.defaults.concurrent_runs}
            </Descriptions.Item>
            <Descriptions.Item label="每分钟新 Run 限流">
              {data.defaults.requests_per_minute}
            </Descriptions.Item>
            <Descriptions.Item label="单次工具超时">
              {data.defaults.tool_timeout_seconds} 秒
            </Descriptions.Item>
          </Descriptions>
        ) : (
          <Skeleton active title={false} paragraph={{ rows: 2 }} />
        )}
      </Card>
      <Card size="small" title="已配置的配额策略">
        <Table<GovernancePolicy>
          size="small"
          rowKey={(row) => `${row.scope}:${row.scope_id}`}
          loading={loading}
          dataSource={data?.items ?? []}
          pagination={false}
          columns={[
            {
              title: "作用域",
              dataIndex: "scope",
              render: (scope: QuotaScope) => (
                <span className="eap-meta-pill">{scopeLabels[scope] ?? scope}</span>
              ),
            },
            {
              title: "对象 ID",
              dataIndex: "scope_id",
              render: (id: string, row) => resolveScopeTarget(row.scope, id),
            },
            {
              title: "每日 Run / 模型调用",
              render: (_, row) => `${row.config.runs_per_day} / ${row.config.model_calls_per_day}`,
            },
            {
              title: "每日 Token / 积分",
              render: (_, row) =>
                `${row.config.tokens_per_day} / ${row.config.credits_per_day ?? "不限"}`,
            },
            {
              title: "并发 Run / 每分钟限流",
              render: (_, row) =>
                `${row.config.concurrent_runs} / ${row.config.requests_per_minute} RPM`,
            },
            {
              title: "工具超时",
              render: (_, row) => `${row.config.tool_timeout_seconds} 秒`,
            },
            {
              title: "操作",
              render: (_, row) => (
                <Button size="small" onClick={() => openEdit(row)}>
                  编辑策略
                </Button>
              ),
            },
          ]}
        />
      </Card>
      <Card size="small" title="今日实时配额计数 (UTC)">
        <Table<GovernanceCounter>
          size="small"
          rowKey={(row) => `${row.scope}:${row.scope_id}:${row.day}`}
          loading={loading}
          dataSource={data?.counters ?? []}
          pagination={false}
          columns={[
            {
              title: "作用域",
              dataIndex: "scope",
              render: (scope: QuotaScope) => (
                <span className="eap-meta-pill">{scopeLabels[scope] ?? scope}</span>
              ),
            },
            {
              title: "对象 ID",
              dataIndex: "scope_id",
              render: (id: string, row) => resolveScopeTarget(row.scope, id),
            },
            { title: "今日 Run", dataIndex: "runs" },
            { title: "今日模型调用", dataIndex: "model_calls" },
            {
              title: "已结算 / 预留 Token",
              render: (_, row) => `${row.tokens} / ${row.reserved_tokens}`,
            },
            { title: "今日消耗积分", dataIndex: "credits" },
          ]}
        />
      </Card>
      <Drawer
        title={
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{ width: 28, height: 28, background: "#eff4ff", color: "#155eef" }}
            >
              <Gauge size={15} />
            </span>
            <span>配置配额与限流策略</span>
          </Space>
        }
        open={open}
        onClose={() => setOpen(false)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setOpen(false)}>取消</Button>
            <Button type="primary" loading={saving} onClick={() => form.submit()}>
              确定
            </Button>
          </Flex>
        }
      >
        <Form<PolicyFormFields>
          key={`${initialPolicy.scope ?? "agent"}:${initialPolicy.scope_id ?? "_default"}`}
          form={form}
          layout="vertical"
          initialValues={initialPolicy}
          onFinish={(values) => void savePolicy(values)}
        >
          <div className="eap-config-section">
            <Form.Item name="scope" label="作用域类型" rules={[{ required: true }]}>
              <Select
                aria-label="作用域类型"
                options={[
                  { value: "tenant", label: "租户 (tenant)" },
                  { value: "user", label: "用户 (user)" },
                  { value: "agent", label: "Agent (agent)" },
                ]}
              />
            </Form.Item>
            <Form.Item
              name="scope_id"
              label="作用域对象 ID"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input placeholder="租户填 default，默认 Agent 填 _default，或填具体用户/Agent ID" />
            </Form.Item>
            <Space wrap size={[6, 6]} style={{ marginTop: -4 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                快捷填入：
              </Typography.Text>
              <Button size="small" onClick={() => form.setFieldValue("scope_id", "_default")}>
                默认 Agent (_default)
              </Button>
              <Button size="small" onClick={() => form.setFieldValue("scope_id", "default")}>
                默认租户 (default)
              </Button>
              {agents.slice(0, 3).map((a) => (
                <Button
                  key={a.id}
                  size="small"
                  onClick={() => {
                    form.setFieldValue("scope", "agent");
                    form.setFieldValue("scope_id", a.id);
                  }}
                >
                  {a.draft.name}
                </Button>
              ))}
            </Space>
          </div>
          <div className="eap-config-section">
            <Form.Item name="runs_per_day" label="每日最大 Run 次数" rules={[{ required: true }]}>
              <InputNumber min={0} max={10000000} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              name="model_calls_per_day"
              label="每日最大模型调用次数"
              rules={[{ required: true }]}
            >
              <InputNumber min={0} max={100000000} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="tokens_per_day" label="每日最大 Token 数" rules={[{ required: true }]}>
              <InputNumber min={0} max={1000000000000} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="credits_per_day" label="每日积分上限（留空表示不限）">
              <InputNumber min={0} step={1} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="concurrent_runs" label="最大并发活动 Run" rules={[{ required: true }]}>
              <InputNumber min={0} max={10000} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              name="requests_per_minute"
              label="每分钟新建 Run 限流 (RPM)"
              rules={[{ required: true }]}
            >
              <InputNumber min={0} max={100000} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              name="tool_timeout_seconds"
              label="工具执行超时（秒）"
              rules={[{ required: true }]}
              style={{ marginBottom: 0 }}
            >
              <InputNumber min={0.1} max={120} step={1} style={{ width: "100%" }} />
            </Form.Item>
          </div>
        </Form>
      </Drawer>
    </Space>
  );
}
