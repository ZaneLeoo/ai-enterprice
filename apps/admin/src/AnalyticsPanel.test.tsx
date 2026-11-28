import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { components } from "@eap/contracts";
import { AnalyticsPanel, NegativeFeedbackDetail } from "./AnalyticsPanel";
import type { Catalog } from "./catalog";

type AdminAnalyticsOverview = components["schemas"]["AdminAnalyticsOverview"];

function makeCatalog(): Catalog {
  return {
    models: [],
    agents: [],
    skills: [],
    tools: [],
    mcp: [],
    knowledge: [],
    uiComponents: [],
    users: [],
    roles: [],
    departments: [],
    organization: null,
    tenants: [
      {
        id: "tenant-1",
        code: "T1",
        name: "示范制造集团",
        description: "",
        enabled: true,
        member_count: 10,
        department_count: 2,
        role_count: 2,
        organization_count: 1,
      },
    ],
    organizations: [],
  };
}

function makeOverview(): AdminAnalyticsOverview {
  return {
    days: 30,
    tenant_id: null,
    usd_to_cny_rate: 7.2,
    catalog_synced_at: "2026-11-28T08:00:00Z",
    summary: {
      total_runs: 100,
      succeeded_runs: 80,
      failed_runs: 12,
      cancelled_runs: 8,
      success_rate: 0.8,
      active_users: 24,
      total_sessions: 45,
      input_tokens: 1_200_000,
      cache_read_tokens: 720_000,
      cache_write_tokens: 80_000,
      output_tokens: 300_000,
      reasoning_tokens: 90_000,
      total_tokens: 1_500_000,
      telemetry_run_count: 95,
      cache_hit_rate: 0.6,
      reasoning_ratio: 0.3,
      estimated_cost_usd: 1.5,
      cache_saved_usd: 0.5,
      priced_run_count: 90,
      unpriced_run_count: 5,
      avg_ttft_ms: 450,
      p50_execution_ms: 1850,
      p95_execution_ms: 6200,
      feedback_total: 20,
      feedback_positive: 17,
      feedback_negative: 3,
      positive_rate: 0.85,
    },
    daily_trend: [
      {
        date: "2026-11-27",
        total_runs: 40,
        succeeded_runs: 35,
        failed_runs: 5,
        total_tokens: 600_000,
        cache_read_tokens: 360_000,
        estimated_cost_usd: 0.6,
      },
      {
        date: "2026-11-28",
        total_runs: 60,
        succeeded_runs: 45,
        failed_runs: 7,
        total_tokens: 900_000,
        cache_read_tokens: 360_000,
        estimated_cost_usd: 0.9,
      },
    ],
    by_agent: [
      {
        agent_id: "agent-1",
        agent_name: "生产排程助手",
        run_count: 70,
        succeeded_runs: 63,
        active_users: 18,
        input_tokens: 900_000,
        cache_read_tokens: 540_000,
        total_tokens: 1_100_000,
        cache_hit_rate: 0.6,
        estimated_cost_usd: 1.1,
        avg_execution_ms: 1650,
      },
    ],
    by_model: [
      {
        model_key: "m-1",
        model_name: "deepseek-flash",
        display_name: "DeepSeek Flash",
        run_count: 90,
        input_tokens: 1_100_000,
        cache_read_tokens: 700_000,
        cache_write_tokens: 70_000,
        output_tokens: 280_000,
        reasoning_tokens: 85_000,
        total_tokens: 1_380_000,
        cache_hit_rate: 0.6364,
        estimated_cost_usd: 1.5,
        cache_saved_usd: 0.5,
        pricing_source: "catalog",
      },
      {
        model_key: "m-2",
        model_name: "internal-private-llm",
        display_name: "内网私有模型",
        run_count: 10,
        input_tokens: 100_000,
        cache_read_tokens: 20_000,
        cache_write_tokens: 10_000,
        output_tokens: 20_000,
        reasoning_tokens: 5_000,
        total_tokens: 120_000,
        cache_hit_rate: 0.2,
        estimated_cost_usd: 0,
        cache_saved_usd: 0,
        pricing_source: "unpriced",
      },
    ],
    by_department: [
      {
        department_id: "dept-1",
        department_name: "智能制造部",
        active_users: 15,
        run_count: 68,
        total_tokens: 1_050_000,
        estimated_cost_usd: 1.05,
      },
    ],
    top_failed_tools: [
      {
        tool_name: "knowledge_search",
        display_name: "企业知识库检索",
        failed_count: 4,
        last_error_code: "embedding_unavailable",
        last_summary: "Embedding 服务请求超时",
        last_failed_at: "2026-11-28T07:30:00Z",
      },
    ],
    recent_negative_feedback: [
      {
        id: "fb-1",
        run_id: "run-99",
        session_id: "sess-12",
        user_id: "user-1",
        username: "张工",
        agent_name: "生产排程助手",
        model_name: "deepseek-flash",
        reason: "引用不完整",
        comment: "缺少 3 号产线明细",
        prompt_preview: "统计今日各产线产能与故障停机",
        reply_preview: "目前仅查询到 1 号产线与 2 号产线数据。",
        created_at: "2026-11-28T06:15:00Z",
      },
    ],
  };
}

function renderPanel(extra?: {
  initialCurrency?: "CNY" | "USD";
  initialTrendMetric?: "runs" | "tokens";
  initialActiveTab?: string;
}): string {
  return renderToStaticMarkup(
    <AnalyticsPanel
      data={makeCatalog()}
      loading={false}
      busy=""
      action={vi.fn(async () => true)}
      read={vi.fn(async () => true)}
      initialOverview={makeOverview()}
      {...extra}
    />,
  );
}

describe("AnalyticsPanel", () => {
  it("renders all KPI cards, CNY cost/savings, trend SVG, and default agent breakdown", () => {
    const html = renderPanel();

    expect(html).toContain("总对话轮次");
    expect(html).toContain("100");
    expect(html).toContain("80.0%");
    expect(html).toContain("成功 80 · 失败 12 · 取消 8");

    expect(html).toContain("活跃用户数");
    expect(html).toContain("24");
    expect(html).toContain("覆盖 45 个对话会话");

    expect(html).toContain("累计 Token 消耗");
    expect(html).toContain("1.50M");
    expect(html).toContain("已采集 95 次");

    expect(html).toContain("估算参考费用");
    expect(html).toContain("¥10.80");
    expect(html).toContain("已定价 90 次");
    expect(html).toContain("未命中目录价 5 次");

    expect(html).toContain("Prompt 缓存命中率");
    expect(html).toContain("60.0%");
    expect(html).toContain("¥3.60");

    expect(html).toContain("思考 Token 占比");
    expect(html).toContain("30.0%");

    expect(html).toContain("平均首字耗时 (TTFT)");
    expect(html).toContain("450 ms");
    expect(html).toContain("P50 1.85 s · P95 6.20 s");

    expect(html).toContain("回答好评率");
    expect(html).toContain("85.0%");
    expect(html).toContain("有帮助 17 · 需改进 3（共 20 条）");

    // Currency switcher options & SVG chart
    expect(html).toContain("人民币 (CNY)");
    expect(html).toContain("美元 (USD)");
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="每日对话调用趋势图"');
    expect(html).toContain("<rect");

    // Default tab: Agents
    expect(html).toContain("Agent 排行 (1)");
    expect(html).toContain("生产排程助手");
    expect(html).toContain("成功率 90%");
  });

  it("supports USD currency formatting and token trend chart mode", () => {
    const html = renderPanel({
      initialCurrency: "USD",
      initialTrendMetric: "tokens",
    });

    expect(html).toContain("$1.50");
    expect(html).toContain("$0.50");
    expect(html).toContain('aria-label="每日 Token 消耗趋势图"');
    expect(html).toContain("Prompt 缓存命中 Token");
  });

  it("renders models, departments, failed tools, and negative feedback tabs plus drawer", () => {
    const modelsHtml = renderPanel({ initialActiveTab: "models" });
    expect(modelsHtml).toContain("模型用量与成本 (2)");
    expect(modelsHtml).toContain("DeepSeek Flash");
    expect(modelsHtml).toContain("models.dev");
    expect(modelsHtml).toContain("内网私有模型");
    expect(modelsHtml).toContain("未定价");

    const deptHtml = renderPanel({ initialActiveTab: "departments" });
    expect(deptHtml).toContain("部门活跃排行 (1)");
    expect(deptHtml).toContain("智能制造部");

    const toolsHtml = renderPanel({ initialActiveTab: "failed-tools" });
    expect(toolsHtml).toContain("高频失败工具 Top 10 (1)");
    expect(toolsHtml).toContain("企业知识库检索");
    expect(toolsHtml).toContain("embedding_unavailable");
    expect(toolsHtml).toContain("Embedding 服务请求超时");

    const fbHtml = renderPanel({
      initialActiveTab: "negative-feedback",
    });
    expect(fbHtml).toContain("近期点踩回看 (1)");
    expect(fbHtml).toContain("张工");
    expect(fbHtml).toContain("引用不完整");
    expect(fbHtml).toContain("回看");

    const feedback = makeOverview().recent_negative_feedback?.[0];
    expect(feedback).toBeDefined();
    const drawerDetailHtml = renderToStaticMarkup(<NegativeFeedbackDetail feedback={feedback!} />);
    expect(drawerDetailHtml).toContain("点踩原因");
    expect(drawerDetailHtml).toContain("引用不完整");
    expect(drawerDetailHtml).toContain("缺少 3 号产线明细");
    expect(drawerDetailHtml).toContain("统计今日各产线产能与故障停机");
    expect(drawerDetailHtml).toContain("目前仅查询到 1 号产线与 2 号产线数据。");
  });
});
