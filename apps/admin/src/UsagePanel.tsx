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
  Space,
  Table,
  Tooltip,
  message,
} from "antd";
import { Coins, HelpCircle, Plus, RefreshCw } from "lucide-react";
import { AdminApiError, adminApi, describeError } from "./api";
import type {
  Agent,
  CreditAccount,
  DailyUsageSummary,
  IdentityUser,
  PriceVersion,
  UsageRecord,
  UsageSummary,
} from "./catalog";

type PriceFormFields = {
  provider: string;
  model_name: string;
  input_price_per_million: number;
  cached_input_price_per_million: number;
  reasoning_price_per_million: number;
  output_price_per_million: number;
  credit_multiplier: number;
};

type AccountFormFields = {
  balance: number;
  monthly_limit: number;
};

export function UsagePanel({
  onExpired,
  users = [],
  agents = [],
}: {
  onExpired: () => void;
  users?: IdentityUser[];
  agents?: Agent[];
}) {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [daily, setDaily] = useState<DailyUsageSummary[]>([]);
  const [prices, setPrices] = useState<PriceVersion[]>([]);
  const [accounts, setAccounts] = useState<CreditAccount[]>([]);
  const [records, setRecords] = useState<UsageRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [priceModalOpen, setPriceModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<CreditAccount | null>(null);
  const [priceForm] = Form.useForm<PriceFormFields>();
  const [accountForm] = Form.useForm<AccountFormFields>();
  const [messageApi, contextHolder] = message.useMessage();

  const userMap = new Map(users.map((u) => [u.id, `${u.display_name} (${u.username})`]));
  const agentMap = new Map(agents.map((a) => [a.id, a.draft.name]));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [sum, dayRows, priceRows, accountRows, recordRows] = await Promise.all([
        adminApi<UsageSummary>("/usage/summary"),
        adminApi<DailyUsageSummary[]>("/usage/summary/daily"),
        adminApi<PriceVersion[]>("/usage/prices"),
        adminApi<CreditAccount[]>("/usage/accounts"),
        adminApi<UsageRecord[]>("/usage/records?limit=50"),
      ]);
      setSummary(sum);
      setDaily(dayRows);
      setPrices(priceRows);
      setAccounts(accountRows);
      setRecords(recordRows);
    } catch (error) {
      if (error instanceof AdminApiError && error.status === 401) onExpired();
      else messageApi.error(describeError(error));
    } finally {
      setLoading(false);
    }
  }, [messageApi, onExpired]);

  useEffect(() => {
    // Synchronize usage summary, prices, accounts, and records from backend.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function handleCreatePrice(values: PriceFormFields) {
    setSaving(true);
    try {
      await adminApi("/usage/prices", {
        method: "POST",
        body: JSON.stringify(values),
      });
      messageApi.success("新价格版本已发布");
      setPriceModalOpen(false);
      await load();
    } catch (error) {
      if (error instanceof AdminApiError && error.status === 401) onExpired();
      else messageApi.error(describeError(error));
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateAccount(values: AccountFormFields) {
    if (!editingAccount) return;
    setSaving(true);
    try {
      await adminApi(
        `/usage/accounts/${encodeURIComponent(editingAccount.tenant_id)}/${encodeURIComponent(editingAccount.user_id)}`,
        {
          method: "PATCH",
          body: JSON.stringify(values),
        },
      );
      messageApi.success("积分账户额度已更新");
      setEditingAccount(null);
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
            <span>多模型 Token 用量与积分总览</span>
            <Tooltip title="记录普通输入、缓存命中、推理与输出四类 Token，按版本化价格表折算为内部积分并在调用前预留、调用后结算。">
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
              刷新用量
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<Plus size={13} />}
              onClick={() => {
                priceForm.setFieldsValue({
                  provider: "deepseek",
                  model_name: "deepseek-chat",
                  input_price_per_million: 2,
                  cached_input_price_per_million: 0.5,
                  reasoning_price_per_million: 4,
                  output_price_per_million: 8,
                  credit_multiplier: 100,
                });
                setPriceModalOpen(true);
              }}
            >
              新增价格版本
            </Button>
          </Space>
        }
      >
        {summary && (
          <Descriptions size="small" column={{ xs: 1, sm: 2, md: 4 }}>
            <Descriptions.Item label="累计模型调用">{summary.records}</Descriptions.Item>
            <Descriptions.Item label="输入 / 缓存 Token">
              {summary.input_tokens} / {summary.cached_input_tokens}
            </Descriptions.Item>
            <Descriptions.Item label="推理 / 输出 Token">
              {summary.reasoning_tokens} / {summary.output_tokens}
            </Descriptions.Item>
            <Descriptions.Item label="估算记录数">{summary.estimated_records}</Descriptions.Item>
            <Descriptions.Item label="累计成本">{summary.cost_amount}</Descriptions.Item>
            <Descriptions.Item label="累计扣减积分">{summary.credits}</Descriptions.Item>
          </Descriptions>
        )}
      </Card>
      <Card size="small" title="用户积分账户">
        <Table<CreditAccount>
          size="small"
          rowKey={(row) => `${row.tenant_id}:${row.user_id}`}
          loading={loading}
          dataSource={accounts}
          pagination={false}
          columns={[
            {
              title: "用户",
              dataIndex: "user_id",
              render: (uid: string) => userMap.get(uid) ?? uid,
            },
            { title: "当前余额", dataIndex: "balance" },
            { title: "运行中预留", dataIndex: "reserved" },
            { title: "月度初始额度", dataIndex: "monthly_limit" },
            { title: "本期已消耗", dataIndex: "consumed" },
            { title: "账期起点", dataIndex: "period_start" },
            {
              title: "操作",
              render: (_, row) => (
                <Button
                  size="small"
                  onClick={() => {
                    accountForm.setFieldsValue({
                      balance: Number(row.balance),
                      monthly_limit: Number(row.monthly_limit),
                    });
                    setEditingAccount(row);
                  }}
                >
                  调整额度
                </Button>
              ),
            },
          ]}
        />
      </Card>
      <Card size="small" title="版本化模型价格目录">
        <Table<PriceVersion>
          size="small"
          rowKey={(row) => `${row.provider}:${row.model_name}:${row.version}`}
          loading={loading}
          dataSource={prices}
          pagination={false}
          columns={[
            { title: "供应商", dataIndex: "provider" },
            { title: "模型名称", dataIndex: "model_name" },
            {
              title: "版本",
              dataIndex: "version",
              render: (v: number) => <span className="eap-meta-pill">v{v}</span>,
            },
            {
              title: "输入 / 缓存单价 (每百万)",
              render: (_, row) =>
                `${row.input_price_per_million} / ${row.cached_input_price_per_million}`,
            },
            {
              title: "推理 / 输出单价 (每百万)",
              render: (_, row) =>
                `${row.reasoning_price_per_million} / ${row.output_price_per_million}`,
            },
            { title: "积分换算倍率", dataIndex: "credit_multiplier" },
          ]}
        />
      </Card>
      <Card size="small" title="按日用量汇总">
        <Table<DailyUsageSummary>
          size="small"
          rowKey="day"
          loading={loading}
          dataSource={daily}
          pagination={false}
          columns={[
            { title: "日期", dataIndex: "day" },
            { title: "调用次数", dataIndex: "records" },
            {
              title: "输入 / 缓存 / 推理 / 输出 Token",
              render: (_, row) =>
                `${row.input_tokens} / ${row.cached_input_tokens} / ${row.reasoning_tokens} / ${row.output_tokens}`,
            },
            { title: "扣减积分", dataIndex: "credits" },
          ]}
        />
      </Card>
      <Card size="small" title="最近模型调用明细">
        <Table<UsageRecord>
          size="small"
          rowKey="id"
          loading={loading}
          dataSource={records}
          pagination={{ pageSize: 10 }}
          columns={[
            {
              title: "时间",
              dataIndex: "created_at",
              render: (v: string) => new Date(v).toLocaleString("zh-CN"),
            },
            {
              title: "用户",
              dataIndex: "user_id",
              render: (uid: string) => userMap.get(uid) ?? uid,
            },
            {
              title: "Agent",
              dataIndex: "agent_id",
              render: (aid: string | null) => (aid ? (agentMap.get(aid) ?? aid) : "默认工作助手"),
            },
            {
              title: "模型",
              render: (_, row) => `${row.provider} / ${row.model_name}`,
            },
            {
              title: "价格版本",
              render: (_, row) =>
                row.price_version != null ? `v${row.price_version}` : "技术兜底",
            },
            { title: "总 Token", dataIndex: "total_tokens" },
            {
              title: "计量方式",
              render: (_, row) =>
                row.estimated ? (
                  <span className="eap-corner-badge is-warning">估算</span>
                ) : (
                  <span className="eap-corner-badge is-published">精确</span>
                ),
            },
            { title: "积分", dataIndex: "credits" },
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
              <Coins size={15} />
            </span>
            <span>新增模型价格版本</span>
          </Space>
        }
        open={priceModalOpen}
        onClose={() => setPriceModalOpen(false)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setPriceModalOpen(false)}>取消</Button>
            <Button type="primary" loading={saving} onClick={() => priceForm.submit()}>
              确定
            </Button>
          </Flex>
        }
      >
        <Form<PriceFormFields>
          key={priceModalOpen ? "price-open" : "price-closed"}
          form={priceForm}
          layout="vertical"
          initialValues={{
            provider: "deepseek",
            model_name: "deepseek-chat",
            input_price_per_million: 2,
            cached_input_price_per_million: 0.5,
            reasoning_price_per_million: 4,
            output_price_per_million: 8,
            credit_multiplier: 100,
          }}
          onFinish={(values) => void handleCreatePrice(values)}
        >
          <div className="eap-config-section">
            <Form.Item
              name="provider"
              label="供应商标识"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input placeholder="deepseek 或 openai-compatible" />
            </Form.Item>
            <Form.Item
              name="model_name"
              label="模型 ID"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input placeholder="如 deepseek-chat" />
            </Form.Item>
            <Form.Item
              name="input_price_per_million"
              label="输入 Token 单价（每百万）"
              rules={[{ required: true }]}
            >
              <InputNumber min={0} step={0.1} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              name="cached_input_price_per_million"
              label="缓存命中输入单价（每百万）"
              rules={[{ required: true }]}
            >
              <InputNumber min={0} step={0.1} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              name="reasoning_price_per_million"
              label="推理 Token 单价（每百万）"
              rules={[{ required: true }]}
            >
              <InputNumber min={0} step={0.1} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              name="output_price_per_million"
              label="输出 Token 单价（每百万）"
              rules={[{ required: true }]}
            >
              <InputNumber min={0} step={0.1} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              name="credit_multiplier"
              label="积分换算倍率"
              rules={[{ required: true }]}
              style={{ marginBottom: 0 }}
            >
              <InputNumber min={0.0001} step={10} style={{ width: "100%" }} />
            </Form.Item>
          </div>
        </Form>
      </Drawer>
      <Drawer
        title={`调整积分账户 · ${editingAccount?.user_id ?? ""}`}
        open={!!editingAccount}
        onClose={() => setEditingAccount(null)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setEditingAccount(null)}>取消</Button>
            <Button type="primary" loading={saving} onClick={() => accountForm.submit()}>
              确定
            </Button>
          </Flex>
        }
      >
        <Form<AccountFormFields>
          key={editingAccount ? `${editingAccount.tenant_id}:${editingAccount.user_id}` : "closed"}
          form={accountForm}
          layout="vertical"
          initialValues={
            editingAccount
              ? {
                  balance: Number(editingAccount.balance),
                  monthly_limit: Number(editingAccount.monthly_limit),
                }
              : { balance: 0, monthly_limit: 0 }
          }
          onFinish={(values) => void handleUpdateAccount(values)}
        >
          <div className="eap-config-section">
            <Form.Item name="balance" label="当前积分余额" rules={[{ required: true }]}>
              <InputNumber step={10} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              name="monthly_limit"
              label="月度积分额度"
              rules={[{ required: true }]}
              style={{ marginBottom: 0 }}
            >
              <InputNumber min={0} step={10} style={{ width: "100%" }} />
            </Form.Item>
          </div>
        </Form>
      </Drawer>
    </Space>
  );
}
