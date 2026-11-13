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
  BarChart3,
  Briefcase,
  Code2,
  Eye,
  HelpCircle,
  Layers,
  ListOrdered,
  Sparkles,
  Table2,
  Wrench,
} from "lucide-react";
import { adminApi } from "./api";
import { PanelBoundary } from "./PanelBoundary";
import type { PanelProps, UiComponent, UiComponentVersion } from "./catalog";

type ComponentFields = Pick<UiComponent, "display_name" | "description">;
type CategoryTab = "all" | "assistant-ui" | "eap";
type VocabDemoKey = "chart" | "table" | "timeline";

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

const WORK_ORDER_SAMPLE_JSON = {
  work_order_id: "WO-1001",
  status: "生产进行中",
  product: "精密轴承 A型 · 高速主轴组件",
  quantity: 500,
  completed: 360,
  progress_percent: 72,
  line: "一号智能装配线 (Line-A1)",
  expected_finish: "2026-11-09 18:00",
  source: "MES 生产执行系统",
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

function renderWorkOrderLivePreview() {
  const rows = [
    { label: "产品名称", value: WORK_ORDER_SAMPLE_JSON.product, emphasis: true },
    {
      label: "完成数量",
      value: `${WORK_ORDER_SAMPLE_JSON.completed} / ${WORK_ORDER_SAMPLE_JSON.quantity} 件（剩余 140 件）`,
      emphasis: true,
    },
    { label: "生产产线", value: WORK_ORDER_SAMPLE_JSON.line, emphasis: false },
    { label: "预计完工", value: WORK_ORDER_SAMPLE_JSON.expected_finish, emphasis: false },
    { label: "数据来源", value: WORK_ORDER_SAMPLE_JSON.source, emphasis: false },
  ];
  return (
    <div className="eap-genui-mock-card" style={{ maxWidth: 460 }}>
      <Flex justify="space-between" align="flex-start" gap={8}>
        <div>
          <div style={{ fontSize: 14.5, fontWeight: 600, color: "#101828" }}>
            工单 {WORK_ORDER_SAMPLE_JSON.work_order_id}
          </div>
          <div style={{ fontSize: 12, color: "#667085", marginTop: 2 }}>
            {WORK_ORDER_SAMPLE_JSON.product}
          </div>
        </div>
        <span
          style={{
            padding: "2px 10px",
            borderRadius: 999,
            background: "#ecfdf3",
            color: "#027a48",
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          {WORK_ORDER_SAMPLE_JSON.status}
        </span>
      </Flex>

      <div style={{ marginTop: 14, marginBottom: 14 }}>
        <Flex justify="space-between" style={{ fontSize: 12, marginBottom: 6 }}>
          <span style={{ color: "#667085" }}>完成进度</span>
          <span style={{ fontWeight: 600, color: "#101828" }}>
            {WORK_ORDER_SAMPLE_JSON.progress_percent}%
          </span>
        </Flex>
        <div
          style={{
            height: 7,
            borderRadius: 999,
            background: "#f2f4f7",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${WORK_ORDER_SAMPLE_JSON.progress_percent}%`,
              height: "100%",
              borderRadius: 999,
              background: "#101828",
            }}
          />
        </div>
      </div>

      <div>
        {rows.map((r, idx) => (
          <div
            key={r.label}
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: 12,
              padding: "7px 0",
              borderTop: idx === 0 ? "none" : "1px solid #f2f4f7",
              fontSize: 13,
            }}
          >
            <span style={{ color: "#667085" }}>{r.label}</span>
            <span
              style={{
                fontWeight: r.emphasis ? 600 : 400,
                color: r.emphasis ? "#101828" : "#475467",
                textAlign: "right",
              }}
            >
              {r.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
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
            <Tooltip title="通用组件由大模型通过 present 工具自由拼装图表与看板；业务组件绑定固定业务工具（如 mes_get_work_order）渲染定制卡片。">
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
                        关联工具：
                        {activeComponent.source === "assistant-ui"
                          ? "present（界面与图表展示）"
                          : "mes_get_work_order（工单查询）"}
                      </span>
                    </Space>

                    <Space size={8} wrap>
                      {activeComponent.source === "assistant-ui" && (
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

                  {activeComponent.source === "assistant-ui" && (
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
                          {activeComponent.source === "assistant-ui"
                            ? "大模型调用 present 工具传入的声明式组件树 JSON 示例："
                            : "mes_get_work_order 工具返回并触发工单卡片渲染的数据载荷："}
                        </Typography.Text>
                        <Input.TextArea
                          readOnly
                          autoSize={{ minRows: 10, maxRows: 18 }}
                          style={{ fontFamily: "monospace", fontSize: 12 }}
                          value={JSON.stringify(
                            activeComponent.source === "assistant-ui"
                              ? VOCAB_SAMPLE_TREES[vocabDemo]
                              : WORK_ORDER_SAMPLE_JSON,
                            null,
                            2,
                          )}
                        />
                      </div>
                    ) : activeComponent.source === "assistant-ui" ? (
                      renderVocabLivePreview(vocabDemo)
                    ) : (
                      renderWorkOrderLivePreview()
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
