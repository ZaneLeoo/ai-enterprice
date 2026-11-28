import { useMemo, useState } from "react";
import {
  Button,
  Drawer,
  Flex,
  Form,
  Input,
  Segmented,
  Skeleton,
  Space,
  Switch,
  Table,
  Tooltip,
  Typography,
} from "antd";
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronRight,
  Code2,
  Columns3,
  Eye,
  FileCheck2,
  FileText,
  HelpCircle,
  Layers,
  Link2,
  ListOrdered,
  Loader2,
  Sparkles,
  Table2,
  Wrench,
  XCircle,
} from "lucide-react";
import { adminApi } from "./api";
import { PanelBoundary } from "./PanelBoundary";
import type { PanelProps, UiComponent, UiComponentVersion } from "./catalog";

type ComponentFields = Pick<UiComponent, "display_name" | "description">;
type CategoryTab = "all" | "assistant-ui" | "eap";
type VocabDemoKey = "chart" | "table" | "timeline";
type ActionPreviewState = "pending" | "running" | "succeeded" | "failed";
type ActionPreviewMode = "single" | "batch";

const GENERATIVE_UI_ID = "assistant-ui:generative-ui";
const BUSINESS_ACTION_ID = "eap:business-action-card";
const BUSINESS_DATA_ID = "eap:business-data-card";
const BUSINESS_DETAIL_ID = "eap:business-detail-card";

const VOCAB_ATOM_PILLS = [
  "Chart 折线/柱状/面积图",
  "Fact KPI 指标卡",
  "Table 结构化表格",
  "Timeline 时间线",
  "Steps 步骤条",
  "Tabs 标签页",
  "Card 卡片容器",
  "Row / Col 栅格",
  "Alert / Badge 状态",
];

const VOCAB_SAMPLE_TREES: Record<VocabDemoKey, Record<string, unknown>> = {
  chart: {
    _type: "Card",
    title: "一号车间周产量与良率趋势",
    children: [
      {
        _type: "Row",
        gap: 3,
        children: [
          { _type: "Fact", label: "本周总产量", value: "1,240 件", delta: "+12.4%", trend: "up" },
          { _type: "Fact", label: "平均一次良率", value: "99.2%", delta: "+0.4%", trend: "up" },
          {
            _type: "Fact",
            label: "平均节拍",
            value: "42s / 件",
            delta: "-3s",
            trend: "down",
            upIsGood: false,
          },
        ],
      },
      {
        _type: "Chart",
        variant: "line",
        showAxis: true,
        data: [
          { label: "周一", value: 180 },
          { label: "周二", value: 220 },
          { label: "周三", value: 195 },
          { label: "周四", value: 260 },
          { label: "周五", value: 385 },
        ],
      },
    ],
  },
  table: {
    _type: "Card",
    title: "产线工位实时负荷对比",
    children: [
      {
        _type: "Table",
        columns: [
          { label: "产线工位", align: "start" },
          { label: "在制品 (WIP)", align: "end" },
          { label: "今日完工", align: "end" },
          { label: "负荷率", align: "end" },
        ],
        rows: [
          ["CNC 精加工 A 线", 42, 310, "94%"],
          ["激光焊接 B 线", 18, 285, "86%"],
          ["自动装配 C 线", 25, 420, "98%"],
        ],
      },
    ],
  },
  timeline: {
    _type: "Card",
    title: "批次质检与放行里程碑",
    children: [
      {
        _type: "Timeline",
        items: [
          { time: "08:30", title: "首件检验 (FAI) 通过", detail: "尺寸公差 ±0.005mm 全部合格" },
          { time: "11:15", title: "中段巡检完成", detail: "抽检 30 件零缺陷，转入热处理工序" },
          {
            time: "14:40",
            title: "终检与入库放行",
            detail: "已同步生成 WMS 入库单 #IN-20261109",
          },
        ],
      },
    ],
  },
};

const BUSINESS_ACTION_SAMPLE_JSON = {
  action_type: "review",
  document_type: "采购订单",
  title: "审核精密轴承采购订单",
  summary: "请核对供应商、状态流转与物料明细后确认执行。",
  reference_id: "CGDD-20261127-018",
  header_fields: [
    { label: "供应商", value: "华东精密制造有限公司", emphasis: true },
    { label: "需求车间", value: "一号智能装配车间" },
    { label: "当前状态", value: "未审核" },
    { label: "审核后状态", value: "已审核", emphasis: true },
  ],
  items_title: "物料明细",
  columns: [
    { key: "item", label: "物料名称", align: "start" },
    { key: "qty", label: "数量", align: "end" },
    { key: "amount", label: "含税金额", align: "end" },
  ],
  rows: [
    { item: "精密主轴轴承 SKF-6205", qty: "200 套", amount: "¥36,000.00" },
    { item: "高强度紧固螺栓 M8", qty: "1,000 颗", amount: "¥2,400.00" },
  ],
  footer_totals: [
    { label: "明细行数", value: "2 项" },
    { label: "含税总金额", value: "¥38,400.00", emphasis: true },
  ],
  confirm_label: "确认审核单据",
  cancel_label: "取消",
  target_tool: "review_purchase_order",
};

const BUSINESS_ACTION_BATCH_SAMPLE_JSON = {
  action_type: "review",
  document_type: "采购到货单",
  title: "批量审核 3 张待检采购到货单",
  summary: "请核对以下 3 张到货单，可取消勾选暂不审核的单据后一键提交。",
  header_fields: [
    { label: "操作类型", value: "批量审核" },
    { label: "当前状态", value: "未审核" },
    { label: "审核后状态", value: "已审核", emphasis: true },
  ],
  target_tool: "review_purchase_document_v2",
  batch_items: [
    {
      reference_id: "SH20261126001",
      title: "华东精密制造有限公司 · 轴承到货单",
      summary: "关联采购订单 CGDD20261125011 · 含税 ¥48,000.00",
      fields: [
        { label: "到货数量", value: "200 套" },
        { label: "仓库", value: "一号智能主仓" },
      ],
    },
    {
      reference_id: "SH20261126002",
      title: "深圳精工轴承科技 · 联轴器到货单",
      summary: "关联采购订单 CGDD20261126014 · 含税 ¥26,000.00",
      fields: [
        { label: "到货数量", value: "130 套" },
        { label: "仓库", value: "二号备件仓" },
      ],
    },
    {
      reference_id: "SH20261127005",
      title: "苏州新材紧固件厂 · 螺栓到货单",
      summary: "关联采购订单 CGDD20261127018 · 含税 ¥12,400.00",
      fields: [
        { label: "到货数量", value: "600 颗" },
        { label: "仓库", value: "一号智能主仓" },
      ],
    },
  ],
  footer_totals: [
    { label: "待审单据数", value: "3 张" },
    { label: "合计金额", value: "¥86,400.00", emphasis: true },
  ],
  confirm_label: "确认批量审核",
  cancel_label: "取消",
};

const BUSINESS_DATA_SAMPLE_JSON = {
  title: "本月采购订单执行台账",
  entity_badge: "采购订单 · 11月",
  subtitle: "共 3 笔主单 · 点击单号可穿透详情，勾选可批量审核",
  drilldown_column: "order_no",
  drilldown_prompt: "请查询采购订单 {value} 的完整详情与上下游执行进度",
  row_selection: {
    id_column: "order_no",
    action_label: "批量审核",
    prompt_template: "请对以下已选采购订单发起批量审核确认：{values}",
    max_select: 20,
  },
  summary_metrics: [
    { label: "订单笔数", value: "3 笔", emphasis: false },
    { label: "含税总额", value: "¥186,400.00", emphasis: true },
    { label: "已入库金额", value: "¥124,000.00", emphasis: false },
    { label: "按期交付率", value: "95.0%", emphasis: false },
  ],
  columns: [
    { key: "order_no", label: "单据号", align: "start", priority: "primary" },
    {
      key: "delivery_date",
      label: "预计交期",
      align: "start",
      priority: "secondary",
      combine_under: "order_no",
    },
    { key: "supplier", label: "供应商", align: "start", priority: "primary" },
    {
      key: "buyer",
      label: "采购员",
      align: "start",
      priority: "secondary",
      combine_under: "supplier",
    },
    { key: "amount", label: "含税金额", align: "end", priority: "primary" },
    { key: "qty", label: "采购数量", align: "end", priority: "secondary" },
    { key: "warehouse", label: "收货仓库", align: "start", priority: "secondary" },
    { key: "status", label: "单据状态", align: "start", priority: "secondary" },
  ],
  rows: [
    {
      order_no: "CGDD-20261125-011",
      delivery_date: "2026-12-03",
      supplier: "华东精密制造有限公司",
      buyer: "张敏",
      amount: "¥96,000.00",
      qty: 400,
      warehouse: "一号智能主仓",
      status: "已审核",
    },
    {
      order_no: "CGDD-20261126-014",
      delivery_date: "2026-12-06",
      supplier: "深圳精工轴承科技",
      buyer: "李涛",
      amount: "¥52,000.00",
      qty: 260,
      warehouse: "二号备品备件仓",
      status: "部分入库",
    },
    {
      order_no: "CGDD-20261127-018",
      delivery_date: "2026-12-09",
      supplier: "苏州新材紧固件厂",
      buyer: "陈雪",
      amount: "¥38,400.00",
      qty: 1200,
      warehouse: "一号智能主仓",
      status: "待审核",
    },
  ],
  scope_note:
    "统计范围：2026-11-01 至 2026-11-27 期间有效采购订单，不含已作废及草稿单据；含税总额按本位币 CNY 折算并保留两位小数，按期交付率按应到货行实绩计算。",
};

const BUSINESS_DETAIL_SAMPLE_JSON = {
  document_type: "采购订单",
  title: "华东精密制造有限公司 · 轴承采购订单",
  reference_id: "CGDD-20261125-011",
  status_label: "部分到货",
  status_tone: "info" as const,
  subtitle: "制单日期 2026-11-25 · 采购员 张敏",
  progress_steps: [
    { label: "订单审核", status: "completed" as const, detail: "11-25 已审核" },
    { label: "采购到货", status: "active" as const, detail: "已到货 50%（200/400）" },
    { label: "采购入库", status: "pending" as const, detail: "待检验入库" },
    { label: "财务结算", status: "pending" as const, detail: "未开票" },
  ],
  header_fields: [
    { label: "供应商", value: "华东精密制造有限公司", emphasis: true },
    { label: "收货仓库", value: "一号智能主仓" },
    { label: "预计交期", value: "2026-12-03" },
    { label: "币别 / 税率", value: "CNY · 13%" },
  ],
  items_title: "订单物料明细",
  columns: [
    { key: "material", label: "物料名称", align: "start" as const },
    { key: "ordered", label: "订购数量", align: "end" as const },
    { key: "arrived", label: "已到货", align: "end" as const },
    { key: "amount", label: "含税金额", align: "end" as const },
  ],
  rows: [
    {
      material: "精密主轴轴承 SKF-6205",
      ordered: "200 套",
      arrived: "200 套",
      amount: "¥48,000.00",
    },
    { material: "重型角接触轴承 7208C", ordered: "200 套", arrived: "0 套", amount: "¥48,000.00" },
  ],
  footer_totals: [
    { label: "明细行数", value: "2 项" },
    { label: "含税总金额", value: "¥96,000.00", emphasis: true },
  ],
  related_docs: [
    {
      relation: "下游到货单",
      doc_type: "采购到货单",
      reference_id: "SH20261126001",
      status: "已审核",
      summary: "首批 200 套 SKF-6205 已到货",
    },
    {
      relation: "下游入库单",
      doc_type: "采购入库单",
      reference_id: "CGRK202611045",
      status: "待审核",
      summary: "待确认入库一号智能主仓",
    },
  ],
  quick_actions: [
    {
      label: "发起余量到货",
      prompt: "请为采购订单 CGDD-20261125-011 剩余 200 套创建采购到货单",
      tone: "primary" as const,
    },
    {
      label: "查看供应商台账",
      prompt: "请查询供应商华东精密制造有限公司近 30 天未结清采购订单",
      tone: "default" as const,
    },
  ],
  notes: ["首批 200 套已于 11-26 签收，余下 200 套预计 12-03 到厂。"],
};

function renderVocabLivePreview(demoKey: VocabDemoKey) {
  if (demoKey === "chart") {
    const points = [
      { label: "周一", value: 180, x: 45, y: 112 },
      { label: "周二", value: 220, x: 155, y: 88 },
      { label: "周三", value: 195, x: 265, y: 103 },
      { label: "周四", value: 260, x: 375, y: 62 },
      { label: "周五", value: 385, x: 485, y: 24 },
    ];
    const polyline = points.map((p) => `${p.x},${p.y}`).join(" ");
    const areaPath = `M ${points[0]!.x},145 L ${points.map((p) => `${p.x},${p.y}`).join(" L ")} L ${points[points.length - 1]!.x},145 Z`;

    return (
      <div className="eap-genui-mock-card">
        <Flex justify="space-between" align="center" style={{ marginBottom: 14 }}>
          <div>
            <Typography.Text strong style={{ fontSize: 15 }}>
              一号车间周产量与良率趋势
            </Typography.Text>
            <Typography.Text
              type="secondary"
              style={{ display: "block", fontSize: 12, marginTop: 2 }}
            >
              由 present 工具动态组合 Card + Row(Fact × 3) + Chart(line)
            </Typography.Text>
          </div>
          <span className="eap-dify-badge is-vision">_type: &quot;Card&quot;</span>
        </Flex>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, 1fr)",
            gap: 10,
            marginBottom: 16,
          }}
        >
          {[
            { label: "本周总产量", value: "1,240 件", delta: "+12.4%", good: true },
            { label: "平均一次良率", value: "99.2%", delta: "+0.4%", good: true },
            { label: "平均单件节拍", value: "42s / 件", delta: "-3.0s", good: true },
          ].map((kpi) => (
            <div
              key={kpi.label}
              style={{
                padding: "10px 12px",
                borderRadius: 10,
                background: "#f9fafb",
                border: "1px solid #eaecf0",
              }}
            >
              <div style={{ fontSize: 11.5, color: "#667085" }}>{kpi.label}</div>
              <Flex justify="space-between" align="baseline" style={{ marginTop: 4 }}>
                <span style={{ fontSize: 16, fontWeight: 700, color: "#101828" }}>{kpi.value}</span>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: kpi.good ? "#027a48" : "#b42318",
                    background: kpi.good ? "#ecfdf3" : "#fef3f2",
                    padding: "1px 6px",
                    borderRadius: 999,
                  }}
                >
                  {kpi.delta}
                </span>
              </Flex>
            </div>
          ))}
        </div>

        <div
          style={{
            padding: "12px 14px 8px",
            borderRadius: 12,
            border: "1px solid #f2f4f7",
            background: "#fcfcfd",
          }}
        >
          <svg viewBox="0 0 530 170" style={{ width: "100%", height: 170, display: "block" }}>
            <defs>
              <linearGradient id="genuiPreviewArea" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#155eef" stopOpacity="0.18" />
                <stop offset="100%" stopColor="#155eef" stopOpacity="0.0" />
              </linearGradient>
            </defs>
            {[35, 72, 108, 145].map((y) => (
              <line key={y} x1="30" y1={y} x2="505" y2={y} stroke="#eaecf0" strokeDasharray="3 3" />
            ))}
            <path d={areaPath} fill="url(#genuiPreviewArea)" />
            <polyline
              fill="none"
              stroke="#155eef"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={polyline}
            />
            {points.map((p) => (
              <g key={p.label}>
                <circle
                  cx={p.x}
                  cy={p.y}
                  r="4.5"
                  fill="#ffffff"
                  stroke="#155eef"
                  strokeWidth="2.5"
                />
                <text
                  x={p.x}
                  y={p.y - 10}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight="600"
                  fill="#344054"
                >
                  {p.value}
                </text>
                <text x={p.x} y={163} textAnchor="middle" fontSize="11" fill="#667085">
                  {p.label}
                </text>
              </g>
            ))}
          </svg>
        </div>
      </div>
    );
  }

  if (demoKey === "table") {
    const rows = [
      { line: "CNC 精加工 A 线", wip: "42 件", done: "310 件", rate: "94%" },
      { line: "激光焊接 B 线", wip: "18 件", done: "285 件", rate: "86%" },
      { line: "自动装配 C 线", wip: "25 件", done: "420 件", rate: "98%" },
    ];
    return (
      <div className="eap-genui-mock-card">
        <Flex justify="space-between" align="center" style={{ marginBottom: 12 }}>
          <Typography.Text strong style={{ fontSize: 15 }}>
            产线工位实时负荷对比
          </Typography.Text>
          <span className="eap-dify-badge is-vision">_type: &quot;Table&quot;</span>
        </Flex>
        <div
          style={{
            borderRadius: 10,
            border: "1px solid #eaecf0",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "2fr 1fr 1fr 1fr",
              padding: "9px 14px",
              background: "#f9fafb",
              borderBottom: "1px solid #eaecf0",
              fontSize: 12,
              fontWeight: 600,
              color: "#475467",
            }}
          >
            <span>产线工位</span>
            <span style={{ textAlign: "right" }}>在制品 (WIP)</span>
            <span style={{ textAlign: "right" }}>今日完工</span>
            <span style={{ textAlign: "right" }}>负荷率</span>
          </div>
          {rows.map((r, idx) => (
            <div
              key={r.line}
              style={{
                display: "grid",
                gridTemplateColumns: "2fr 1fr 1fr 1fr",
                padding: "10px 14px",
                borderBottom: idx < rows.length - 1 ? "1px solid #f2f4f7" : "none",
                fontSize: 13,
                color: "#101828",
              }}
            >
              <span style={{ fontWeight: 500 }}>{r.line}</span>
              <span style={{ textAlign: "right", color: "#475467" }}>{r.wip}</span>
              <span style={{ textAlign: "right", color: "#475467" }}>{r.done}</span>
              <span style={{ textAlign: "right", fontWeight: 600, color: "#155eef" }}>
                {r.rate}
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const events = [
    { time: "08:30", title: "首件检验 (FAI) 通过", detail: "尺寸公差 ±0.005mm 全部合格" },
    { time: "11:15", title: "中段巡检完成", detail: "抽检 30 件零缺陷，转入热处理工序" },
    { time: "14:40", title: "终检与入库放行", detail: "已同步生成 WMS 入库单 #IN-20261109" },
  ];
  return (
    <div className="eap-genui-mock-card">
      <Flex justify="space-between" align="center" style={{ marginBottom: 14 }}>
        <Typography.Text strong style={{ fontSize: 15 }}>
          批次质检与放行里程碑
        </Typography.Text>
        <span className="eap-dify-badge is-vision">_type: &quot;Timeline&quot;</span>
      </Flex>
      <Flex vertical gap={12}>
        {events.map((ev, idx) => (
          <div
            key={ev.time}
            style={{
              display: "flex",
              gap: 12,
              alignItems: "flex-start",
              paddingBottom: idx < events.length - 1 ? 10 : 0,
              borderBottom: idx < events.length - 1 ? "1px dashed #eaecf0" : "none",
            }}
          >
            <span className="eap-code-pill" style={{ fontSize: 11.5, marginTop: 2 }}>
              {ev.time}
            </span>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: "#101828" }}>{ev.title}</div>
              <div style={{ fontSize: 12.5, color: "#667085", marginTop: 2 }}>{ev.detail}</div>
            </div>
          </div>
        ))}
      </Flex>
    </div>
  );
}

function renderBusinessActionLivePreview(state: ActionPreviewState) {
  const borderColor =
    state === "pending"
      ? "rgba(25, 82, 230, 0.35)"
      : state === "running"
        ? "rgba(25, 82, 230, 0.4)"
        : state === "failed"
          ? "rgba(217, 45, 32, 0.35)"
          : "rgba(16, 24, 40, 0.12)";
  const headerBg =
    state === "pending" || state === "running"
      ? "rgba(25, 82, 230, 0.04)"
      : state === "failed"
        ? "rgba(217, 45, 32, 0.04)"
        : "#f9fafb";
  const statusPill =
    state === "pending"
      ? { bg: "#fffaeb", color: "#b54708", label: "待确认" }
      : state === "running"
        ? { bg: "#eff4ff", color: "#155eef", label: "执行中" }
        : state === "succeeded"
          ? { bg: "#ecfdf3", color: "#027a48", label: "审核成功" }
          : { bg: "#fef3f2", color: "#b42318", label: "执行失败" };

  return (
    <div
      style={{
        maxWidth: 620,
        margin: "0 auto",
        borderRadius: 16,
        border: `1px solid ${borderColor}`,
        background: "#ffffff",
        overflow: "hidden",
      }}
    >
      {/* Top Header Band */}
      <div
        style={{
          padding: "16px 20px",
          background: headerBg,
          borderBottom: "1px solid #eaecf0",
        }}
      >
        <Flex justify="space-between" align="flex-start" gap={12}>
          <Flex align="flex-start" gap={12} style={{ minWidth: 0, flex: 1 }}>
            <span
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                background: "#ecfdf3",
                border: "1px solid rgba(2, 122, 72, 0.2)",
                color: "#027a48",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <FileCheck2 size={16} />
            </span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <Space size={8} wrap align="center">
                <span
                  style={{
                    fontSize: 15.5,
                    fontWeight: 600,
                    color: "#101828",
                    letterSpacing: "-0.015em",
                  }}
                >
                  {BUSINESS_ACTION_SAMPLE_JSON.title}
                </span>
                <span
                  style={{
                    padding: "2px 6px",
                    borderRadius: 6,
                    border: "1px solid #d0d5dd",
                    background: "#ffffff",
                    fontFamily: "monospace",
                    fontSize: 12,
                    color: "#344054",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  #{BUSINESS_ACTION_SAMPLE_JSON.reference_id}
                </span>
              </Space>

              <Space size={6} wrap style={{ marginTop: 6 }}>
                <span
                  style={{
                    padding: "2px 6px",
                    borderRadius: 6,
                    border: "1px solid rgba(2, 122, 72, 0.25)",
                    background: "#ecfdf3",
                    color: "#027a48",
                    fontSize: 11,
                    fontWeight: 500,
                  }}
                >
                  审核单据
                </span>
                <span style={{ fontSize: 12, fontWeight: 500, color: "#344054" }}>
                  {BUSINESS_ACTION_SAMPLE_JSON.document_type}
                </span>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    paddingLeft: 4,
                    fontSize: 11,
                  }}
                >
                  <span
                    style={{
                      padding: "2px 6px",
                      borderRadius: 4,
                      border: "1px solid #d0d5dd",
                      background: "#ffffff",
                      color: "#475467",
                      fontWeight: 500,
                    }}
                  >
                    未审核
                  </span>
                  <ArrowRight size={11} color="#667085" />
                  <span
                    style={{
                      padding: "2px 6px",
                      borderRadius: 4,
                      border:
                        state === "succeeded"
                          ? "1px solid rgba(2, 122, 72, 0.25)"
                          : "1px solid rgba(25, 82, 230, 0.22)",
                      background: state === "succeeded" ? "#ecfdf3" : "#eff4ff",
                      color: state === "succeeded" ? "#027a48" : "#155eef",
                      fontWeight: 600,
                    }}
                  >
                    已审核
                  </span>
                </span>
              </Space>
            </div>
          </Flex>

          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "4px 10px",
              borderRadius: 999,
              background: statusPill.bg,
              color: statusPill.color,
              fontSize: 12,
              fontWeight: 500,
              flexShrink: 0,
            }}
          >
            {state === "pending" && (
              <span style={{ width: 6, height: 6, borderRadius: 999, background: "#f79009" }} />
            )}
            {state === "running" && <Loader2 size={12} />}
            {state === "succeeded" && <CheckCircle2 size={12} />}
            {state === "failed" && <XCircle size={12} />}
            {statusPill.label}
          </span>
        </Flex>

        <div style={{ marginTop: 10, fontSize: 13, color: "#475467" }}>
          {BUSINESS_ACTION_SAMPLE_JSON.summary}
        </div>
      </div>

      {/* Header Fields */}
      <div style={{ padding: "14px 20px" }}>
        <div style={{ fontSize: 12, color: "#667085", fontWeight: 500, marginBottom: 8 }}>
          单据表头
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: "10px 20px",
          }}
        >
          {BUSINESS_ACTION_SAMPLE_JSON.header_fields.map((field) => (
            <div key={field.label}>
              <div style={{ fontSize: 12, color: "#667085" }}>{field.label}</div>
              <div
                style={{
                  fontSize: field.emphasis ? 13.5 : 13,
                  fontWeight: field.emphasis ? 600 : 400,
                  color: "#101828",
                  marginTop: 2,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {field.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Line-Items Table */}
      <div style={{ borderTop: "1px solid #eaecf0" }}>
        <Flex
          justify="space-between"
          align="center"
          style={{ padding: "12px 20px 8px", fontSize: 12 }}
        >
          <span style={{ fontWeight: 500, color: "#344054" }}>
            {BUSINESS_ACTION_SAMPLE_JSON.items_title}
          </span>
          <span style={{ color: "#667085", fontVariantNumeric: "tabular-nums" }}>
            共 {BUSINESS_ACTION_SAMPLE_JSON.rows.length} 项
          </span>
        </Flex>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left" }}>
            <thead>
              <tr
                style={{
                  background: "#f9fafb",
                  borderTop: "1px solid #eaecf0",
                  borderBottom: "1px solid #eaecf0",
                }}
              >
                <th
                  style={{
                    padding: "9px 14px 9px 20px",
                    fontSize: 12,
                    fontWeight: 500,
                    color: "#475467",
                    whiteSpace: "nowrap",
                  }}
                >
                  物料名称
                </th>
                <th
                  style={{
                    padding: "9px 14px",
                    fontSize: 12,
                    fontWeight: 500,
                    color: "#475467",
                    textAlign: "right",
                    whiteSpace: "nowrap",
                  }}
                >
                  数量
                </th>
                <th
                  style={{
                    padding: "9px 20px 9px 14px",
                    fontSize: 12,
                    fontWeight: 500,
                    color: "#475467",
                    textAlign: "right",
                    whiteSpace: "nowrap",
                  }}
                >
                  含税金额
                </th>
              </tr>
            </thead>
            <tbody>
              {BUSINESS_ACTION_SAMPLE_JSON.rows.map((row, idx) => (
                <tr
                  key={row.item}
                  style={{
                    borderBottom:
                      idx < BUSINESS_ACTION_SAMPLE_JSON.rows.length - 1
                        ? "1px solid #f2f4f7"
                        : "none",
                    fontSize: 13,
                    color: "#101828",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  <td style={{ padding: "10px 14px 10px 20px", fontWeight: 500 }}>{row.item}</td>
                  <td
                    style={{
                      padding: "10px 14px",
                      textAlign: "right",
                      whiteSpace: "nowrap",
                      color: "#475467",
                    }}
                  >
                    {row.qty}
                  </td>
                  <td
                    style={{
                      padding: "10px 20px 10px 14px",
                      textAlign: "right",
                      whiteSpace: "nowrap",
                      fontWeight: 600,
                    }}
                  >
                    {row.amount}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dashed Voucher Totals Anchor */}
      <Flex
        justify="space-between"
        align="center"
        wrap="wrap"
        gap={12}
        style={{
          padding: "12px 20px",
          background: "#f9fafb",
          borderTop: "1px dashed rgba(16, 24, 40, 0.16)",
        }}
      >
        <span style={{ fontSize: 12, color: "#667085" }}>
          明细行数：<strong style={{ color: "#101828", fontSize: 13 }}>2 项</strong>
        </span>
        <Space size={8} align="baseline">
          <span style={{ fontSize: 12, fontWeight: 500, color: "#475467" }}>含税总金额</span>
          <span
            style={{
              fontSize: 19,
              fontWeight: 600,
              color: "#101828",
              letterSpacing: "-0.02em",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            ¥38,400.00
          </span>
        </Space>
      </Flex>

      {/* State-specific Footer */}
      {state === "pending" ? (
        <div
          style={{
            padding: "12px 20px",
            background: "#fcfcfd",
            borderTop: "1px solid #eaecf0",
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <Input
            size="small"
            readOnly
            value=""
            placeholder="补充备注或修改意见（可选）"
            style={{ flex: 1, minWidth: 180 }}
          />
          <Space size={8}>
            <Button size="small">{BUSINESS_ACTION_SAMPLE_JSON.cancel_label}</Button>
            <Button size="small" type="primary">
              {BUSINESS_ACTION_SAMPLE_JSON.confirm_label}
            </Button>
          </Space>
        </div>
      ) : (
        <Flex
          justify="space-between"
          align="center"
          gap={8}
          style={{
            padding: "10px 20px",
            borderTop:
              state === "running"
                ? "1px solid rgba(25, 82, 230, 0.2)"
                : state === "succeeded"
                  ? "1px solid rgba(2, 122, 72, 0.18)"
                  : "1px solid rgba(217, 45, 32, 0.2)",
            background:
              state === "running"
                ? "rgba(25, 82, 230, 0.06)"
                : state === "succeeded"
                  ? "rgba(2, 122, 72, 0.06)"
                  : "rgba(217, 45, 32, 0.06)",
            color: state === "running" ? "#155eef" : state === "succeeded" ? "#027a48" : "#b42318",
            fontSize: 12,
          }}
        >
          <Space size={6}>
            {state === "running" && <Loader2 size={13} />}
            {state === "succeeded" && <CheckCircle2 size={13} />}
            {state === "failed" && <XCircle size={13} />}
            <span style={{ fontWeight: 500 }}>
              {state === "running"
                ? "正在执行 审核采购单据…"
                : state === "succeeded"
                  ? `单据已审核生效 · #${BUSINESS_ACTION_SAMPLE_JSON.reference_id}`
                  : "执行未成功：单据已关闭，不允许审核"}
            </span>
          </Space>
          {state === "succeeded" && (
            <span style={{ fontFamily: "monospace", fontSize: 11, opacity: 0.75 }}>0.8s</span>
          )}
        </Flex>
      )}
    </div>
  );
}

function renderBusinessDataLivePreview(expanded: boolean, onToggleExpanded: () => void) {
  const cols = BUSINESS_DATA_SAMPLE_JSON.columns;
  const primaryCols = cols.filter((col) => col.priority === "primary" && !col.combine_under);
  const visibleCols = expanded ? cols : primaryCols;
  const subColsByParent = new Map<string, typeof cols>();
  for (const col of cols) {
    if ("combine_under" in col && col.combine_under) {
      const list = subColsByParent.get(col.combine_under) ?? [];
      list.push(col);
      subColsByParent.set(col.combine_under, list);
    }
  }

  return (
    <div
      style={{
        maxWidth: 640,
        margin: "0 auto",
        borderRadius: 16,
        border: "1px solid rgba(16, 24, 40, 0.12)",
        background: "#ffffff",
        overflow: "hidden",
      }}
    >
      {/* Top Header */}
      <div
        style={{
          padding: "16px 20px",
          background: "#f9fafb",
          borderBottom: "1px solid #eaecf0",
        }}
      >
        <Flex justify="space-between" align="flex-start" gap={12} wrap="wrap">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              style={{
                fontSize: 15.5,
                fontWeight: 600,
                color: "#101828",
                letterSpacing: "-0.015em",
              }}
            >
              {BUSINESS_DATA_SAMPLE_JSON.title}
            </div>
            <Space size={8} wrap style={{ marginTop: 6 }}>
              <span
                style={{
                  padding: "2px 6px",
                  borderRadius: 6,
                  border: "1px solid #d0d5dd",
                  background: "#ffffff",
                  fontFamily: "monospace",
                  fontSize: 12,
                  color: "#344054",
                }}
              >
                {BUSINESS_DATA_SAMPLE_JSON.entity_badge}
              </span>
              <span style={{ fontSize: 12, color: "#475467" }}>
                {BUSINESS_DATA_SAMPLE_JSON.subtitle}
              </span>
            </Space>
          </div>
          <Button
            size="small"
            icon={<Columns3 size={13} />}
            onClick={onToggleExpanded}
            style={{ fontSize: 12 }}
          >
            {expanded ? "收起精简视图" : `展开完整 ${cols.length} 列`}
          </Button>
        </Flex>
      </div>

      {/* Front KPI Summary Strip */}
      <div
        style={{
          padding: "14px 20px",
          borderBottom: "1px solid #eaecf0",
          background: "#ffffff",
          display: "grid",
          gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
          gap: "10px 16px",
        }}
      >
        {BUSINESS_DATA_SAMPLE_JSON.summary_metrics.map((metric) => (
          <div key={metric.label}>
            <div style={{ fontSize: 12, color: "#667085" }}>{metric.label}</div>
            <div
              style={{
                marginTop: 2,
                fontSize: metric.emphasis ? 18 : 17,
                fontWeight: 600,
                color: "#101828",
                letterSpacing: "-0.02em",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {metric.value}
            </div>
          </div>
        ))}
      </div>

      {/* Dual-View Table */}
      <div style={{ overflowX: "auto" }}>
        <table
          style={{
            width: "100%",
            minWidth: "max-content",
            borderCollapse: "collapse",
            textAlign: "left",
          }}
        >
          <thead>
            <tr style={{ background: "#f9fafb", borderBottom: "1px solid #eaecf0" }}>
              {visibleCols.map((col, idx) => (
                <th
                  key={col.key}
                  style={{
                    padding:
                      idx === 0
                        ? "10px 14px 10px 20px"
                        : idx === visibleCols.length - 1
                          ? "10px 20px 10px 14px"
                          : "10px 14px",
                    fontSize: 12,
                    fontWeight: 500,
                    color: "#475467",
                    textAlign: col.align === "end" ? "right" : "left",
                    whiteSpace: "nowrap",
                  }}
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {BUSINESS_DATA_SAMPLE_JSON.rows.map((row, rowIdx) => (
              <tr
                key={row.order_no}
                style={{
                  borderBottom:
                    rowIdx < BUSINESS_DATA_SAMPLE_JSON.rows.length - 1
                      ? "1px solid #f2f4f7"
                      : "none",
                  background: rowIdx % 2 === 1 ? "rgba(249, 250, 251, 0.5)" : "#ffffff",
                  fontSize: 13,
                  color: "#101828",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {visibleCols.map((col, idx) => {
                  const subCols = !expanded ? (subColsByParent.get(col.key) ?? []) : [];
                  const val = row[col.key as keyof typeof row];
                  return (
                    <td
                      key={col.key}
                      style={{
                        padding:
                          idx === 0
                            ? "11px 14px 11px 20px"
                            : idx === visibleCols.length - 1
                              ? "11px 20px 11px 14px"
                              : "11px 14px",
                        verticalAlign: "top",
                        textAlign: col.align === "end" ? "right" : "left",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {col.key === BUSINESS_DATA_SAMPLE_JSON.drilldown_column ? (
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 2,
                            color: "#155eef",
                            fontFamily: "monospace",
                            fontWeight: 500,
                          }}
                        >
                          <span>{String(val)}</span>
                          <ChevronRight size={13} style={{ opacity: 0.7 }} />
                        </span>
                      ) : (
                        <div>{typeof val === "number" ? val.toLocaleString("zh-CN") : val}</div>
                      )}
                      {subCols.length > 0 && (
                        <div style={{ marginTop: 2, fontSize: 12, color: "#667085" }}>
                          {subCols
                            .map((sub) => `${sub.label}：${row[sub.key as keyof typeof row]}`)
                            .join(" · ")}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Bottom Scope Note */}
      <div
        style={{
          padding: "12px 20px",
          background: "#f9fafb",
          borderTop: "1px solid #eaecf0",
          fontSize: 12,
          lineHeight: 1.6,
          color: "#475467",
        }}
      >
        <strong style={{ color: "#1d2939" }}>统计口径：</strong>
        {BUSINESS_DATA_SAMPLE_JSON.scope_note}
      </div>
    </div>
  );
}

function renderBusinessBatchActionLivePreview(state: ActionPreviewState) {
  const isPending = state === "pending";
  const isRunning = state === "running";
  const isSucceeded = state === "succeeded";
  const isFailed = state === "failed";

  return (
    <div
      style={{
        maxWidth: 640,
        margin: "0 auto",
        borderRadius: 16,
        border: isPending
          ? "1px solid rgba(25, 82, 230, 0.35)"
          : isFailed
            ? "1px solid rgba(217, 45, 32, 0.35)"
            : "1px solid rgba(16, 24, 40, 0.12)",
        background: "#ffffff",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          padding: "16px 20px",
          background: isPending ? "rgba(25, 82, 230, 0.035)" : "#f9fafb",
          borderBottom: "1px solid #eaecf0",
        }}
      >
        <Flex justify="space-between" align="flex-start" gap={12}>
          <Space size={12} align="start">
            <span
              style={{
                width: 36,
                height: 36,
                borderRadius: 12,
                background: "rgba(16, 185, 129, 0.10)",
                border: "1px solid rgba(16, 185, 129, 0.20)",
                color: "#047857",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <FileCheck2 size={17} />
            </span>
            <div>
              <div style={{ fontSize: 15.5, fontWeight: 600, color: "#101828" }}>
                {BUSINESS_ACTION_BATCH_SAMPLE_JSON.title}
              </div>
              <Space size={8} wrap style={{ marginTop: 6 }}>
                <span
                  style={{
                    padding: "2px 7px",
                    borderRadius: 6,
                    fontSize: 11,
                    fontWeight: 500,
                    background: "rgba(16, 185, 129, 0.10)",
                    border: "1px solid rgba(16, 185, 129, 0.25)",
                    color: "#047857",
                  }}
                >
                  审核单据
                </span>
                <span style={{ fontSize: 12, color: "#344054", fontWeight: 500 }}>
                  {BUSINESS_ACTION_BATCH_SAMPLE_JSON.document_type}
                </span>
                <span
                  style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11 }}
                >
                  <span
                    style={{
                      padding: "2px 6px",
                      borderRadius: 5,
                      border: "1px solid #d0d5dd",
                      background: "#ffffff",
                      color: "#475467",
                    }}
                  >
                    未审核
                  </span>
                  <ArrowRight size={11} color="#98a2b3" />
                  <span
                    style={{
                      padding: "2px 6px",
                      borderRadius: 5,
                      border: "1px solid rgba(16, 185, 129, 0.25)",
                      background: "rgba(16, 185, 129, 0.10)",
                      color: "#047857",
                      fontWeight: 600,
                    }}
                  >
                    已审核
                  </span>
                </span>
              </Space>
            </div>
          </Space>
          <span
            style={{
              padding: "4px 10px",
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 500,
              background: isPending
                ? "rgba(245, 158, 11, 0.14)"
                : isRunning
                  ? "#eff4ff"
                  : isSucceeded
                    ? "rgba(16, 185, 129, 0.12)"
                    : "rgba(217, 45, 32, 0.12)",
              color: isPending
                ? "#92400e"
                : isRunning
                  ? "#155eef"
                  : isSucceeded
                    ? "#047857"
                    : "#b42318",
            }}
          >
            {isPending ? "待确认" : isRunning ? "执行中" : isSucceeded ? "审核成功" : "执行失败"}
          </span>
        </Flex>
      </div>

      <div
        style={{
          padding: "10px 20px",
          background: "#f9fafb",
          borderBottom: "1px solid #eaecf0",
          display: "flex",
          justifyContent: "space-between",
          fontSize: 12,
          color: "#475467",
        }}
      >
        <span>{isPending ? "☑ 全选待审单据（支持取消勾选）" : "批量操作清单"}</span>
        <span>{isPending ? "已勾选 3 / 3 条" : "已确认 2 / 3 条"}</span>
      </div>

      <div>
        {BUSINESS_ACTION_BATCH_SAMPLE_JSON.batch_items.map((item, idx) => {
          const skipped = !isPending && idx === 2;
          const itemStatus = skipped
            ? "skipped"
            : isRunning
              ? idx === 0
                ? "succeeded"
                : "running"
              : isSucceeded
                ? "succeeded"
                : isFailed
                  ? idx === 1
                    ? "failed"
                    : "succeeded"
                  : "pending";
          return (
            <div
              key={item.reference_id}
              style={{
                padding: "12px 20px",
                borderBottom: "1px solid #f2f4f7",
                background: skipped ? "#f9fafb" : "#ffffff",
                opacity: skipped ? 0.6 : 1,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: 12,
              }}
            >
              <div>
                <Space size={8} wrap>
                  {isPending && <span style={{ color: "#155eef" }}>☑</span>}
                  <span
                    style={{
                      padding: "2px 6px",
                      borderRadius: 5,
                      border: "1px solid #d0d5dd",
                      background: "#f9fafb",
                      fontFamily: "monospace",
                      fontSize: 12,
                    }}
                  >
                    #{item.reference_id}
                  </span>
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 500,
                      color: "#101828",
                      textDecoration: skipped ? "line-through" : "none",
                    }}
                  >
                    {item.title}
                  </span>
                </Space>
                <div style={{ marginTop: 4, fontSize: 12, color: "#667085" }}>{item.summary}</div>
              </div>
              {itemStatus === "skipped" && (
                <span
                  style={{
                    fontSize: 11,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "#f2f4f7",
                    color: "#667085",
                  }}
                >
                  已跳过
                </span>
              )}
              {itemStatus === "running" && (
                <span
                  style={{
                    fontSize: 11,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "#eff4ff",
                    color: "#155eef",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <Loader2 size={11} />
                  执行中
                </span>
              )}
              {itemStatus === "succeeded" && (
                <span
                  style={{
                    fontSize: 11,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "rgba(16, 185, 129, 0.12)",
                    color: "#047857",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <CheckCircle2 size={11} />
                  成功 · 1.1s
                </span>
              )}
              {itemStatus === "failed" && (
                <span
                  style={{
                    fontSize: 11,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "rgba(217, 45, 32, 0.12)",
                    color: "#b42318",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <XCircle size={11} />
                  失败
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div
        style={{
          padding: "12px 20px",
          borderTop: "1px dashed rgba(16, 24, 40, 0.16)",
          background: "#f9fafb",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontSize: 12.5,
        }}
      >
        <span style={{ color: "#475467" }}>
          {isPending
            ? "未勾选单据将由服务端硬拦截，绝不误审"
            : isRunning
              ? "正在批量执行（已完成 1/2 条）…"
              : isSucceeded
                ? "批量执行完成：2/2 条成功 · 1 条已跳过"
                : "批量执行存在异常：1 成功 / 1 失败"}
        </span>
        <strong style={{ fontSize: 17, color: "#101828", fontVariantNumeric: "tabular-nums" }}>
          ¥86,400.00
        </strong>
      </div>
    </div>
  );
}

function renderBusinessDetailLivePreview() {
  return (
    <div
      style={{
        maxWidth: 640,
        margin: "0 auto",
        borderRadius: 16,
        border: "1px solid rgba(16, 24, 40, 0.12)",
        background: "#ffffff",
        overflow: "hidden",
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: "16px 20px",
          background: "#f9fafb",
          borderBottom: "1px solid #eaecf0",
        }}
      >
        <Flex justify="space-between" align="flex-start" gap={12} wrap="wrap">
          <Space size={12} align="start">
            <span
              style={{
                width: 36,
                height: 36,
                borderRadius: 12,
                background: "#eff4ff",
                border: "1px solid rgba(25, 82, 230, 0.18)",
                color: "#155eef",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <FileText size={17} />
            </span>
            <div>
              <Space size={8} wrap>
                <span style={{ fontSize: 15.5, fontWeight: 600, color: "#101828" }}>
                  {BUSINESS_DETAIL_SAMPLE_JSON.title}
                </span>
                <span
                  style={{
                    padding: "2px 6px",
                    borderRadius: 6,
                    border: "1px solid #d0d5dd",
                    background: "#ffffff",
                    fontFamily: "monospace",
                    fontSize: 12,
                  }}
                >
                  #{BUSINESS_DETAIL_SAMPLE_JSON.reference_id}
                </span>
                <span
                  style={{
                    padding: "2px 8px",
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 500,
                    background: "#eff4ff",
                    color: "#155eef",
                    border: "1px solid rgba(25, 82, 230, 0.2)",
                  }}
                >
                  {BUSINESS_DETAIL_SAMPLE_JSON.status_label}
                </span>
              </Space>
              <div style={{ marginTop: 6, fontSize: 12, color: "#475467" }}>
                {BUSINESS_DETAIL_SAMPLE_JSON.document_type} · {BUSINESS_DETAIL_SAMPLE_JSON.subtitle}
              </div>
            </div>
          </Space>
          <Space size={6}>
            <Button size="small" type="primary" style={{ fontSize: 12 }}>
              发起余量到货
            </Button>
          </Space>
        </Flex>
      </div>

      {/* Progress Rail */}
      <div style={{ padding: "14px 20px", borderBottom: "1px solid #eaecf0" }}>
        <div style={{ fontSize: 12, fontWeight: 500, color: "#667085", marginBottom: 10 }}>
          上下游执行进度
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
            gap: 10,
          }}
        >
          {BUSINESS_DETAIL_SAMPLE_JSON.progress_steps.map((step, idx) => (
            <div key={step.label}>
              <Space size={6} align="center">
                <span
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 999,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 11,
                    fontWeight: 600,
                    background:
                      step.status === "completed"
                        ? "rgba(16, 185, 129, 0.14)"
                        : step.status === "active"
                          ? "#eff4ff"
                          : "#f2f4f7",
                    color:
                      step.status === "completed"
                        ? "#047857"
                        : step.status === "active"
                          ? "#155eef"
                          : "#667085",
                    border:
                      step.status === "active"
                        ? "1.5px solid #155eef"
                        : "1px solid rgba(16, 24, 40, 0.12)",
                  }}
                >
                  {step.status === "completed" ? <Check size={11} /> : idx + 1}
                </span>
                <span style={{ fontSize: 12, fontWeight: 500, color: "#101828" }}>
                  {step.label}
                </span>
              </Space>
              <div style={{ marginTop: 4, fontSize: 11.5, color: "#667085" }}>{step.detail}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Header Fields */}
      <div
        style={{
          padding: "14px 20px",
          borderBottom: "1px solid #eaecf0",
          display: "grid",
          gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
          gap: "10px 14px",
        }}
      >
        {BUSINESS_DETAIL_SAMPLE_JSON.header_fields.map((field) => (
          <div key={field.label}>
            <div style={{ fontSize: 12, color: "#667085" }}>{field.label}</div>
            <div
              style={{
                marginTop: 2,
                fontSize: 13,
                fontWeight: field.emphasis ? 600 : 400,
                color: "#101828",
              }}
            >
              {field.value}
            </div>
          </div>
        ))}
      </div>

      {/* Line Items */}
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left" }}>
          <thead>
            <tr style={{ background: "#f9fafb", borderBottom: "1px solid #eaecf0" }}>
              {BUSINESS_DETAIL_SAMPLE_JSON.columns.map((col, idx) => (
                <th
                  key={col.key}
                  style={{
                    padding: idx === 0 ? "9px 14px 9px 20px" : "9px 14px",
                    fontSize: 12,
                    fontWeight: 500,
                    color: "#475467",
                    textAlign: col.align === "end" ? "right" : "left",
                  }}
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {BUSINESS_DETAIL_SAMPLE_JSON.rows.map((row) => (
              <tr
                key={row.material}
                style={{
                  borderBottom: "1px solid #f2f4f7",
                  fontSize: 13,
                  color: "#101828",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                <td style={{ padding: "10px 14px 10px 20px" }}>{row.material}</td>
                <td style={{ padding: "10px 14px", textAlign: "right" }}>{row.ordered}</td>
                <td style={{ padding: "10px 14px", textAlign: "right" }}>{row.arrived}</td>
                <td style={{ padding: "10px 20px 10px 14px", textAlign: "right" }}>{row.amount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Dashed Voucher Totals */}
      <div
        style={{
          padding: "12px 20px",
          borderTop: "1px dashed rgba(16, 24, 40, 0.16)",
          background: "#f9fafb",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span style={{ fontSize: 12, color: "#475467" }}>明细行数 2 项</span>
        <Space size={8} align="baseline">
          <span style={{ fontSize: 12, color: "#475467" }}>含税总金额</span>
          <strong style={{ fontSize: 18, color: "#101828", fontVariantNumeric: "tabular-nums" }}>
            ¥96,000.00
          </strong>
        </Space>
      </div>

      {/* Related Docs */}
      <div style={{ padding: "14px 20px", borderTop: "1px solid #eaecf0" }}>
        <Space size={6} style={{ fontSize: 12, color: "#667085", marginBottom: 8 }}>
          <Link2 size={13} />
          <span>关联上下游单据（点击继续穿透查看）</span>
        </Space>
        <Space size={8} wrap>
          {BUSINESS_DETAIL_SAMPLE_JSON.related_docs.map((doc) => (
            <span
              key={doc.reference_id}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "6px 10px",
                borderRadius: 10,
                border: "1px solid #d0d5dd",
                background: "#fcfcfd",
                fontSize: 12,
              }}
            >
              <span style={{ color: "#667085" }}>{doc.relation}</span>
              <span style={{ fontFamily: "monospace", color: "#155eef", fontWeight: 500 }}>
                #{doc.reference_id}
              </span>
              <span style={{ fontSize: 11, color: "#475467" }}>{doc.status}</span>
              <ArrowUpRight size={12} color="#667085" />
            </span>
          ))}
        </Space>
      </div>
    </div>
  );
}

function linkedToolLabel(componentId: string): string {
  if (componentId === GENERATIVE_UI_ID) return "present（界面与图表展示）";
  if (componentId === BUSINESS_ACTION_ID) return "confirm_action（单笔/批量业务单据确认）";
  if (componentId === BUSINESS_DATA_ID) return "present_business_data（业务数据列表卡片）";
  if (componentId === BUSINESS_DETAIL_ID) return "present_business_detail（业务单据详情卡片）";
  return "未绑定工具";
}

export function UiComponentsPanel({ data, loading, busy, action, read }: PanelProps) {
  const [editing, setEditing] = useState<UiComponent | null>(null);
  const [history, setHistory] = useState<{
    component: UiComponent;
    versions: UiComponentVersion[];
  } | null>(null);
  const [categoryTab, setCategoryTab] = useState<CategoryTab>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [vocabDemo, setVocabDemo] = useState<VocabDemoKey>("chart");
  const [actionStateDemo, setActionStateDemo] = useState<ActionPreviewState>("pending");
  const [actionModeDemo, setActionModeDemo] = useState<ActionPreviewMode>("single");
  const [dataViewExpanded, setDataViewExpanded] = useState(false);
  const [showSchemaJson, setShowSchemaJson] = useState(false);
  const [form] = Form.useForm<ComponentFields>();

  const officialCount = useMemo(
    () => data.uiComponents.filter((c) => c.source === "assistant-ui").length,
    [data.uiComponents],
  );
  const eapCount = useMemo(
    () => data.uiComponents.filter((c) => c.source === "eap").length,
    [data.uiComponents],
  );

  const filteredComponents = useMemo(() => {
    if (categoryTab === "all") return data.uiComponents;
    return data.uiComponents.filter((c) => c.source === categoryTab);
  }, [data.uiComponents, categoryTab]);

  const activeComponent = useMemo(() => {
    return (
      filteredComponents.find((c) => c.id === selectedId) ??
      filteredComponents[0] ??
      data.uiComponents[0] ??
      null
    );
  }, [filteredComponents, selectedId, data.uiComponents]);

  function open(component: UiComponent) {
    form.setFieldsValue({
      display_name: component.display_name,
      description: component.description,
    });
    setEditing(component);
  }

  async function save(values: ComponentFields) {
    if (!editing) return;
    const ok = await action(
      `ui-component-${editing.id}`,
      () =>
        adminApi(`/ui-components/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ ...values, enabled: editing.enabled }),
        }),
      "组件配置已保存",
    );
    if (ok) setEditing(null);
  }

  return (
    <>
      <Flex vertical gap="middle">
        <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
          <Space size={10} align="center" wrap>
            <Segmented
              value={categoryTab}
              onChange={(val) => setCategoryTab(val as CategoryTab)}
              options={[
                { label: `全部组件 (${loading ? "…" : data.uiComponents.length})`, value: "all" },
                {
                  label: `通用 · 官方 assistant-ui (${loading ? "…" : officialCount})`,
                  value: "assistant-ui",
                },
                { label: `业务 · 平台自研 EAP (${loading ? "…" : eapCount})`, value: "eap" },
              ]}
            />
            <Tooltip title="通用组件由大模型通过 present 工具自由拼装图表与看板；业务组件绑定固定业务工具（confirm_action / present_business_data / present_business_detail）渲染受控业务卡片。">
              <span className="eap-help-icon">
                <HelpCircle size={14} />
              </span>
            </Tooltip>
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
            点击左侧组件可在右侧画布实时预览渲染效果
          </Typography.Text>
        </Flex>

        <PanelBoundary
          loading={loading}
          skeleton={<Skeleton active paragraph={{ rows: 8 }} />}
          empty={filteredComponents.length === 0}
          emptyText="暂无 Generative UI 组件"
        >
          {filteredComponents.length > 0 ? (
            <div className="eap-genui-split">
              <Flex vertical gap={10}>
                {filteredComponents.map((row) => {
                  const isSelected = activeComponent?.id === row.id;
                  const isOfficial = row.source === "assistant-ui";
                  return (
                    <div
                      key={row.id}
                      role="row"
                      className={`eap-genui-list-item ${isSelected ? "is-selected" : ""}`}
                      onClick={() => setSelectedId(row.id)}
                    >
                      <Flex justify="space-between" align="flex-start" gap={8}>
                        <Space size={10} align="start">
                          <span
                            className="eap-agent-avatar"
                            style={{
                              width: 36,
                              height: 36,
                              background: isOfficial ? "#eff4ff" : "#f5f3ff",
                              color: isOfficial ? "#155eef" : "#6941c6",
                            }}
                          >
                            {isOfficial ? <Layers size={17} /> : <Briefcase size={17} />}
                          </span>
                          <div>
                            <Space size={6} wrap>
                              <Typography.Text strong style={{ fontSize: 14 }}>
                                {row.display_name}
                              </Typography.Text>
                              <span className="eap-code-pill" style={{ fontSize: 11 }}>
                                {row.name}
                              </span>
                            </Space>
                            <Space size={4} wrap style={{ marginTop: 5 }}>
                              <span
                                className={`eap-dify-badge ${
                                  isOfficial ? "is-vision" : "is-reasoning"
                                }`}
                              >
                                {isOfficial ? "通用 · 模型自由组合" : "业务 · 固定工具卡片"}
                              </span>
                              <span className="eap-meta-pill">{row.source}</span>
                              <span className="eap-meta-pill">
                                v{row.current_version ?? "未发布"}
                              </span>
                            </Space>
                          </div>
                        </Space>
                        <div onClick={(e) => e.stopPropagation()}>
                          <Switch
                            size="small"
                            checked={row.enabled}
                            disabled={!!busy || row.current_version === null}
                            aria-label={`启用 ${row.display_name}`}
                            onChange={(enabled) =>
                              void action(`ui-component-${row.id}`, () =>
                                adminApi(`/ui-components/${encodeURIComponent(row.id)}`, {
                                  method: "PATCH",
                                  body: JSON.stringify({
                                    display_name: row.display_name,
                                    description: row.description,
                                    enabled,
                                  }),
                                }),
                              )
                            }
                          />
                        </div>
                      </Flex>
                      <Typography.Paragraph
                        type="secondary"
                        ellipsis={{ rows: 2 }}
                        style={{ fontSize: 12.5, marginTop: 10, marginBottom: 10 }}
                      >
                        {row.description}
                      </Typography.Paragraph>
                      <Flex
                        justify="space-between"
                        align="center"
                        style={{ paddingTop: 8, borderTop: "1px solid #f2f4f7" }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                          {row.id}
                        </Typography.Text>
                        <Space size={6}>
                          <Button
                            size="small"
                            type={isSelected ? "primary" : "default"}
                            ghost={isSelected}
                            icon={<Eye size={12} />}
                            onClick={() => setSelectedId(row.id)}
                          >
                            预览
                          </Button>
                          <Button size="small" onClick={() => open(row)}>
                            编辑说明
                          </Button>
                          <Button
                            size="small"
                            loading={busy === `ui-component-versions-${row.id}`}
                            disabled={!!busy}
                            onClick={() =>
                              void read(`ui-component-versions-${row.id}`, async () => {
                                const versions = await adminApi<UiComponentVersion[]>(
                                  `/ui-components/${encodeURIComponent(row.id)}/versions`,
                                );
                                setHistory({ component: row, versions });
                              })
                            }
                          >
                            版本历史
                          </Button>
                        </Space>
                      </Flex>
                    </div>
                  );
                })}
              </Flex>

              {activeComponent && (
                <div className="eap-genui-preview-stage">
                  <div className="eap-genui-preview-header">
                    <Space size={10} align="center" wrap>
                      <Sparkles size={16} color="#155eef" />
                      <Typography.Text strong style={{ fontSize: 14.5 }}>
                        实时渲染预览 · {activeComponent.display_name}
                      </Typography.Text>
                      <span className="eap-code-pill" style={{ fontSize: 11 }}>
                        <Wrench size={10} style={{ marginRight: 4 }} />
                        关联工具：{linkedToolLabel(activeComponent.id)}
                      </span>
                    </Space>

                    <Space size={8} wrap>
                      {activeComponent.id === GENERATIVE_UI_ID && (
                        <Segmented
                          size="small"
                          value={vocabDemo}
                          onChange={(val) => setVocabDemo(val as VocabDemoKey)}
                          options={[
                            {
                              label: (
                                <Space size={4}>
                                  <BarChart3 size={12} />
                                  <span>折线图与 KPI</span>
                                </Space>
                              ),
                              value: "chart",
                            },
                            {
                              label: (
                                <Space size={4}>
                                  <Table2 size={12} />
                                  <span>结构化表格</span>
                                </Space>
                              ),
                              value: "table",
                            },
                            {
                              label: (
                                <Space size={4}>
                                  <ListOrdered size={12} />
                                  <span>时间线看板</span>
                                </Space>
                              ),
                              value: "timeline",
                            },
                          ]}
                        />
                      )}
                      {activeComponent.id === BUSINESS_ACTION_ID && (
                        <>
                          <Segmented
                            size="small"
                            value={actionModeDemo}
                            onChange={(val) => setActionModeDemo(val as ActionPreviewMode)}
                            options={[
                              { label: "单笔单据", value: "single" },
                              { label: "批量多单", value: "batch" },
                            ]}
                          />
                          <Segmented
                            size="small"
                            value={actionStateDemo}
                            onChange={(val) => setActionStateDemo(val as ActionPreviewState)}
                            options={[
                              { label: "待确认", value: "pending" },
                              { label: "执行中", value: "running" },
                              { label: "审核成功", value: "succeeded" },
                              { label: "执行失败", value: "failed" },
                            ]}
                          />
                        </>
                      )}
                      {activeComponent.id === BUSINESS_DATA_ID && (
                        <Segmented
                          size="small"
                          value={dataViewExpanded ? "full" : "compact"}
                          onChange={(val) => setDataViewExpanded(val === "full")}
                          options={[
                            { label: "精简主视图", value: "compact" },
                            {
                              label: `展开完整 ${BUSINESS_DATA_SAMPLE_JSON.columns.length} 列`,
                              value: "full",
                            },
                          ]}
                        />
                      )}
                      <Button
                        size="small"
                        icon={<Code2 size={13} />}
                        type={showSchemaJson ? "primary" : "default"}
                        ghost={showSchemaJson}
                        onClick={() => setShowSchemaJson((prev) => !prev)}
                      >
                        {showSchemaJson ? "返回画布预览" : "查看模型调用 JSON"}
                      </Button>
                    </Space>
                  </div>

                  {activeComponent.id === GENERATIVE_UI_ID && (
                    <div
                      style={{
                        padding: "10px 20px",
                        borderBottom: "1px solid #f2f4f7",
                        background: "#fcfcfd",
                      }}
                    >
                      <Space size={[6, 6]} wrap>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          内置可组合原子组件：
                        </Typography.Text>
                        {VOCAB_ATOM_PILLS.map((pill) => (
                          <span key={pill} className="eap-dify-badge">
                            {pill}
                          </span>
                        ))}
                      </Space>
                    </div>
                  )}

                  <div className="eap-genui-canvas">
                    {showSchemaJson ? (
                      <div className="eap-genui-mock-card">
                        <Typography.Text
                          strong
                          style={{ display: "block", fontSize: 13, marginBottom: 8 }}
                        >
                          {activeComponent.id === GENERATIVE_UI_ID
                            ? "大模型调用 present 工具传入的声明式组件树 JSON 示例："
                            : activeComponent.id === BUSINESS_DATA_ID
                              ? "大模型调用 present_business_data 工具传入的业务数据列表载荷示例："
                              : activeComponent.id === BUSINESS_DETAIL_ID
                                ? "大模型调用 present_business_detail 工具传入的单据详情穿透载荷示例："
                                : actionModeDemo === "batch"
                                  ? "大模型调用 confirm_action 工具传入的多单据批量确认载荷示例："
                                  : "大模型调用 confirm_action 工具传入的单笔业务单据确认载荷示例："}
                        </Typography.Text>
                        <Input.TextArea
                          readOnly
                          autoSize={{ minRows: 10, maxRows: 18 }}
                          style={{ fontFamily: "monospace", fontSize: 12 }}
                          value={JSON.stringify(
                            activeComponent.id === GENERATIVE_UI_ID
                              ? VOCAB_SAMPLE_TREES[vocabDemo]
                              : activeComponent.id === BUSINESS_DATA_ID
                                ? BUSINESS_DATA_SAMPLE_JSON
                                : activeComponent.id === BUSINESS_DETAIL_ID
                                  ? BUSINESS_DETAIL_SAMPLE_JSON
                                  : actionModeDemo === "batch"
                                    ? BUSINESS_ACTION_BATCH_SAMPLE_JSON
                                    : BUSINESS_ACTION_SAMPLE_JSON,
                            null,
                            2,
                          )}
                        />
                      </div>
                    ) : activeComponent.id === GENERATIVE_UI_ID ? (
                      renderVocabLivePreview(vocabDemo)
                    ) : activeComponent.id === BUSINESS_DATA_ID ? (
                      renderBusinessDataLivePreview(dataViewExpanded, () =>
                        setDataViewExpanded((prev) => !prev),
                      )
                    ) : activeComponent.id === BUSINESS_DETAIL_ID ? (
                      renderBusinessDetailLivePreview()
                    ) : actionModeDemo === "batch" ? (
                      renderBusinessBatchActionLivePreview(actionStateDemo)
                    ) : (
                      renderBusinessActionLivePreview(actionStateDemo)
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </PanelBoundary>
      </Flex>
      <Drawer
        title={
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{ width: 28, height: 28, background: "#eff4ff", color: "#155eef" }}
            >
              <Sparkles size={15} />
            </span>
            <span>{`组件说明 · ${editing?.display_name ?? ""}`}</span>
          </Space>
        }
        open={!!editing}
        onClose={() => setEditing(null)}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={() => setEditing(null)}>取消</Button>
            <Button
              type="primary"
              loading={busy.startsWith("ui-component-")}
              onClick={() => form.submit()}
            >
              确定
            </Button>
          </Flex>
        }
      >
        <Form
          key={editing?.id ?? "closed"}
          form={form}
          layout="vertical"
          initialValues={
            editing
              ? {
                  display_name: editing.display_name,
                  description: editing.description,
                }
              : { display_name: "", description: "" }
          }
          onFinish={(values) => void save(values)}
        >
          <div className="eap-config-section">
            <Form.Item name="display_name" label="显示名称" rules={[{ required: true }]}>
              <Input maxLength={100} />
            </Form.Item>
            <Form.Item name="description" label="说明" style={{ marginBottom: 0 }}>
              <Input.TextArea rows={3} maxLength={500} />
            </Form.Item>
          </div>
        </Form>
      </Drawer>
      <Drawer
        title={`${history?.component.display_name ?? ""} · 版本历史`}
        open={!!history}
        onClose={() => setHistory(null)}
        size="large"
      >
        <Table<UiComponentVersion>
          rowKey="version"
          dataSource={history?.versions}
          pagination={false}
          columns={[
            { title: "版本", dataIndex: "version" },
            { title: "Renderer", render: (_, row) => row.manifest.renderer_key },
            { title: "来源包", render: (_, row) => row.manifest.source_package },
            { title: "交互", render: (_, row) => (row.manifest.interactive ? "是" : "否") },
            { title: "指纹", dataIndex: "fingerprint" },
          ]}
          expandable={{
            expandedRowRender: (row) => (
              <Input.TextArea
                readOnly
                aria-label={`组件 v${row.version} manifest`}
                autoSize={{ minRows: 10, maxRows: 28 }}
                value={JSON.stringify(row.manifest, null, 2)}
              />
            ),
          }}
        />
      </Drawer>
    </>
  );
}
