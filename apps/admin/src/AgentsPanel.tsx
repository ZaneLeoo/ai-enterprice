import { useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Divider,
  Drawer,
  Dropdown,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Segmented,
  Space,
  Spin,
  Switch,
  Table,
  Tooltip,
  Typography,
} from "antd";
import {
  ArrowLeft,
  BookOpen,
  Bot,
  Compass,
  ExternalLink,
  HelpCircle,
  History,
  Layers,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Trash2,
  Package,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Wrench,
} from "lucide-react";
import { adminApi } from "./api";
import { DateText } from "./IdentityManagement";
import { useAdminPage, useResourceQuery } from "./pagination";
import { ResourcePager } from "./ResourceListParts";
import { buildAgentDraftPayload, refValue } from "./catalog";
import type { Agent, AgentDraftFields, AgentVersion, PanelProps } from "./catalog";
import { SEARCH_METHOD_META, resolveDefaultModelId } from "./knowledgeConfig";
import { DifyModelSelector, SystemModelSettingsModal } from "./ModelSelector";
import { DifyResourceSelector, type ResourceSelectorItem } from "./ResourceSelector";

type DraftFields = AgentDraftFields;

const KNOWLEDGE_TOOL_ID = "mcp:knowledge:knowledge_search";

const AVATAR_PALETTES = [
  { bg: "#EFF4FF", color: "#155EEF", kind: "bot" as const },
  { bg: "#ECFDF3", color: "#027A48", kind: "sparkles" as const },
  { bg: "#FFF6ED", color: "#C4320A", kind: "compass" as const },
  { bg: "#F4F3FF", color: "#5925DC", kind: "layers" as const },
];

function pickAvatar(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return (
    AVATAR_PALETTES[Math.abs(hash) % AVATAR_PALETTES.length] ?? {
      bg: "#EFF4FF",
      color: "#155EEF",
      kind: "bot" as const,
    }
  );
}

function AvatarGlyph({
  kind,
  size = 18,
}: {
  kind: "bot" | "sparkles" | "compass" | "layers";
  size?: number;
}) {
  if (kind === "sparkles") return <Sparkles size={size} />;
  if (kind === "compass") return <Compass size={size} />;
  if (kind === "layers") return <Layers size={size} />;
  return <Bot size={size} />;
}

function SectionLabel({
  icon,
  title,
  tooltip,
}: {
  icon?: ReactNode;
  title: string;
  tooltip: string;
}) {
  return (
    <Space size={6} align="center" style={{ marginBottom: 8 }}>
      {icon}
      <Typography.Text strong style={{ fontSize: 13 }}>
        {title}
      </Typography.Text>
      <Tooltip title={tooltip}>
        <span className="eap-help-icon">
          <HelpCircle size={13.5} />
        </span>
      </Tooltip>
    </Space>
  );
}

export function AgentsPanel({
  data,
  busy,
  action,
  read,
  initialEditingId,
}: PanelProps & { initialEditingId?: string | undefined }) {
  const initialEditing = initialEditingId
    ? (data.agents.find((agent) => agent.id === initialEditingId) ?? null)
    : null;
  const [editing, setEditing] = useState<Agent | "new" | null>(initialEditing);
  const query = useResourceQuery("agents");
  const statusFilter = ["published", "draft"].includes(query.read("status"))
    ? query.read("status")
    : "all";
  const {
    result: agentPage,
    loading: pageLoading,
    error: pageError,
  } = useAdminPage<Agent>(
    "/agents",
    {
      page: query.page,
      page_size: query.pageSize,
      keyword: query.keyword,
      status: statusFilter === "all" ? undefined : statusFilter,
    },
    data,
  );
  const [metadataAgent, setMetadataAgent] = useState<Agent | null>(null);
  const [metadataForm] = Form.useForm<{ name: string; description: string }>();
  const [history, setHistory] = useState<{ agent: Agent; versions: AgentVersion[] } | null>(null);
  const [sysModelModalOpen, setSysModelModalOpen] = useState(false);
  const [form] = Form.useForm<DraftFields>();
  const watchedValues = Form.useWatch([], form);

  function syncDependencies(nextValues: Partial<DraftFields>, targetForm: typeof form) {
    let currentTools: string[] = nextValues.tools ?? targetForm.getFieldValue("tools") ?? [];
    const currentKbs: string[] =
      nextValues.knowledge_bases ?? targetForm.getFieldValue("knowledge_bases") ?? [];
    const currentUi: string[] =
      nextValues.ui_components ?? targetForm.getFieldValue("ui_components") ?? [];

    if (currentKbs.length > 0) {
      const kbTool = data.tools.find(
        (t) =>
          t.id === KNOWLEDGE_TOOL_ID &&
          t.enabled &&
          t.current_version !== null &&
          t.current_version === t.observed_version,
      );
      if (kbTool) {
        const kbToolRef = `${kbTool.id}@${kbTool.current_version}`;
        if (!currentTools.some((ref: string) => ref.startsWith(`${KNOWLEDGE_TOOL_ID}@`))) {
          currentTools = [...currentTools, kbToolRef];
          targetForm.setFieldValue("tools", currentTools);
        }
      }
    }

    const nextUi = new Set<string>(
      currentUi.filter(
        (ref: string) =>
          !ref.startsWith("assistant-ui:generative-ui@") &&
          !ref.startsWith("eap:business-action-card@") &&
          !ref.startsWith("eap:business-data-card@") &&
          !ref.startsWith("eap:business-detail-card@"),
      ),
    );

    const hasPresentTool = currentTools.some((ref: string) => ref.startsWith("builtin:present@"));
    if (hasPresentTool) {
      const generativeUi = data.uiComponents.find(
        (c) => c.id === "assistant-ui:generative-ui" && c.enabled && c.current_version !== null,
      );
      if (generativeUi) {
        nextUi.add(`${generativeUi.id}@${generativeUi.current_version}`);
      }
    }

    const hasConfirmTool = currentTools.some((ref: string) =>
      ref.startsWith("builtin:confirm_action@"),
    );
    if (hasConfirmTool) {
      const confirmationUi = data.uiComponents.find(
        (c) => c.id === "eap:business-action-card" && c.enabled && c.current_version !== null,
      );
      if (confirmationUi) {
        nextUi.add(`${confirmationUi.id}@${confirmationUi.current_version}`);
      }
    }

    const hasBusinessDataTool = currentTools.some((ref: string) =>
      ref.startsWith("builtin:present_business_data@"),
    );
    if (hasBusinessDataTool) {
      const businessDataUi = data.uiComponents.find(
        (c) => c.id === "eap:business-data-card" && c.enabled && c.current_version !== null,
      );
      if (businessDataUi) {
        nextUi.add(`${businessDataUi.id}@${businessDataUi.current_version}`);
      }
    }

    const hasBusinessDetailTool = currentTools.some((ref: string) =>
      ref.startsWith("builtin:present_business_detail@"),
    );
    if (hasBusinessDetailTool) {
      const businessDetailUi = data.uiComponents.find(
        (c) => c.id === "eap:business-detail-card" && c.enabled && c.current_version !== null,
      );
      if (businessDetailUi) {
        nextUi.add(`${businessDetailUi.id}@${businessDetailUi.current_version}`);
      }
    }

    targetForm.setFieldValue("ui_components", Array.from(nextUi));
  }

  /**
   * 新建草稿的完整初始值。必须显式 setFieldsValue，不能只依赖 Form 的
   * initialValues：rc-field-form 在 store 已有值时以 store 为准，
   * 从详情返回后再点「新增」会残留上一个 Agent 的字段。
   */
  function emptyDraft(): Partial<DraftFields> {
    return {
      name: "",
      description: "",
      prompt: "你是企业工作助手，请准确、简洁地用中文回答。",
      model_id: resolveDefaultModelId(data.models, "inference") ?? "",
      additional_model_ids: [],
      tools: [],
      skills: [],
      knowledge_bases: [],
      ui_components: [],
      starter_prompts: [],
      limits: {
        max_model_calls: 12,
        max_graph_steps: 64,
        timeout_seconds: 120,
        max_output_tokens: 4096,
      },
    };
  }

  function open(agent: Agent | "new") {
    form.resetFields();
    if (agent !== "new") {
      form.setFieldsValue({
        ...agent.draft,
        starter_prompts: agent.draft.starter_prompts ?? [],
        tools: agent.draft.tools.map(refValue),
        skills: agent.draft.skills.map(refValue),
        ui_components: agent.draft.ui_components.map(refValue),
      });
    } else {
      form.setFieldsValue(emptyDraft());
    }
    syncDependencies({}, form);
    setEditing(agent);
  }

  function closeStudio() {
    setEditing(null);
    form.resetFields();
  }

  async function save(values: DraftFields, publishAfterSave = false) {
    syncDependencies(values, form);
    values = {
      ...values,
      tools: form.getFieldValue("tools"),
      ui_components: form.getFieldValue("ui_components"),
    };
    const id = editing && editing !== "new" ? editing.id : null;
    const saved = await action(
      publishAfterSave && id ? `agent-publish-${id}` : "agent-save",
      async () => {
        const res = await adminApi<Agent>(`/agents${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify({
            enabled: editing && editing !== "new" ? editing.enabled : true,
            draft: buildAgentDraftPayload(values),
          }),
        });
        if (publishAfterSave) {
          await adminApi(`/agents/${res.id}/publish`, { method: "POST" });
        }
      },
      publishAfterSave ? "Agent 草稿已保存并发布生效" : "草稿已保存，发布后供新运行使用",
    );
    if (saved) {
      closeStudio();
    }
  }

  async function triggerSaveAndPublish() {
    const values = await form.validateFields();
    await save(values, true);
  }

  async function showHistory(agent: Agent) {
    await read("agent-history", async () => {
      const versions = await adminApi<AgentVersion[]>(`/agents/${agent.id}/versions`);
      setHistory({ agent, versions });
    });
  }
  const bound = editing && editing !== "new" ? editing.draft : undefined;
  const publishedCount = data.agents.filter((a) => a.published_version !== null).length;
  const draftOnlyCount = data.agents.length - publishedCount;

  const toolNameMap = new Map(data.tools.map((t) => [t.id, t.display_name]));
  const serverNameMap = new Map(data.mcp.map((s) => [s.id, s.display_name]));
  const skillNameMap = new Map(data.skills.map((s) => [s.id, s.name]));
  const activeStudioAgent =
    editing && editing !== "new"
      ? (data.agents.find((item) => item.id === editing.id) ?? editing)
      : null;

  const toolSelectorItems: ResourceSelectorItem[] = (() => {
    const activeTools = data.tools.filter(
      (t) => t.enabled && t.current_version !== null && t.current_version === t.observed_version,
    );
    const items: ResourceSelectorItem[] = activeTools.map((t) => {
      const ver = t.current_version!;
      const value = `${t.id}@${ver}`;
      const isBuiltin = t.source === "builtin";
      const serverName = t.server_id ? (serverNameMap.get(t.server_id) ?? "MCP 服务") : "MCP 服务";
      const hasGenerativeUi =
        t.id === "builtin:present" ||
        t.id === "builtin:confirm_action" ||
        t.id === "builtin:present_business_data" ||
        t.id === "builtin:present_business_detail";
      return {
        value,
        id: t.id,
        title: t.display_name,
        optionLabel: `${t.display_name} · v${ver}`,
        groupKey: isBuiltin ? "builtin" : `mcp:${t.server_id ?? "default"}`,
        groupTitle: isBuiltin ? "内置工具 (Built-in)" : `MCP · ${serverName}`,
        groupBadge: isBuiltin ? "系统内置" : "远程协议",
        versionBadge: `v${ver}`,
        badges: [
          {
            text: isBuiltin ? "内置" : serverName,
            tone: isBuiltin ? "blue" : "purple",
          },
          ...(hasGenerativeUi ? [{ text: "✨ Generative UI", tone: "blue" as const }] : []),
          ...(t.requires_confirmation ? [{ text: "写操作需确认", tone: "amber" as const }] : []),
        ],
        description:
          t.id === "builtin:present"
            ? "调用后自动启用 Generative UI 组件词表，支持在对话中动态生成折线图、柱状图、数据表与结构化卡片。"
            : t.id === "builtin:confirm_action"
              ? "调用后自动启用业务单据确认卡片，支持单笔主子表及多单据批量合并勾选确认，严格绑定服务端写操作守卫。"
              : t.id === "builtin:present_business_data"
                ? "调用后自动启用业务数据列表卡片，前置核心 KPI 汇总、精简主视图与完整核对列切换，支持点击单号下钻与行勾选批量触发。"
                : t.id === "builtin:present_business_detail"
                  ? "调用后自动启用业务单据详情穿透卡片，展示单据全表头、上下游执行进度节点、明细与关联单据穿透。"
                  : `工具函数名：${t.name}`,
        icon: (
          <span
            style={{
              width: 20,
              height: 20,
              borderRadius: 5,
              background: isBuiltin ? "#eff4ff" : "#f4f3ff",
              color: isBuiltin ? "#155eef" : "#5925dc",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Wrench size={12} />
          </span>
        ),
      };
    });
    for (const ref of bound?.tools ?? []) {
      const val = refValue(ref);
      if (!items.some((it) => it.value === val)) {
        const label = toolNameMap.get(ref.id) ?? ref.id;
        items.push({
          value: val,
          id: ref.id,
          title: label,
          optionLabel: `${label} · v${ref.version}（当前已绑定）`,
          groupKey: "bound",
          groupTitle: "当前已绑定历史版本",
          versionBadge: `v${ref.version}`,
          badges: [{ text: "历史版本", tone: "amber" }],
          icon: (
            <span
              style={{
                width: 20,
                height: 20,
                borderRadius: 5,
                background: "#fffaeb",
                color: "#b54708",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Wrench size={12} />
            </span>
          ),
        });
      }
    }
    return items;
  })();

  const skillSelectorItems: ResourceSelectorItem[] = (() => {
    const items: ResourceSelectorItem[] = data.skills
      .filter((s) => s.enabled)
      .map((s) => {
        const value = `${s.id}@${s.current_version}`;
        return {
          value,
          id: s.id,
          title: s.name,
          optionLabel: `${s.name} · v${s.current_version}`,
          groupKey: "skills",
          groupTitle: "已启用 Skill 技能包",
          groupBadge: `${data.skills.filter((it) => it.enabled).length} 个可用`,
          versionBadge: `v${s.current_version}`,
          badges: [{ text: "SKILL.md", tone: "green" }],
          description: s.description || "提供标准作业程序 (SOP) 与参考资料，供 Agent 按需读取。",
          icon: (
            <span
              style={{
                width: 20,
                height: 20,
                borderRadius: 5,
                background: "#ecfdf3",
                color: "#027a48",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Package size={12} />
            </span>
          ),
        };
      });
    for (const ref of bound?.skills ?? []) {
      const val = refValue(ref);
      if (!items.some((it) => it.value === val)) {
        const label = skillNameMap.get(ref.id) ?? ref.id;
        items.push({
          value: val,
          id: ref.id,
          title: label,
          optionLabel: `${label} · v${ref.version}（当前已绑定）`,
          groupKey: "bound",
          groupTitle: "当前已绑定历史版本",
          versionBadge: `v${ref.version}`,
          badges: [{ text: "历史版本", tone: "amber" }],
          icon: (
            <span
              style={{
                width: 20,
                height: 20,
                borderRadius: 5,
                background: "#fffaeb",
                color: "#b54708",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Package size={12} />
            </span>
          ),
        });
      }
    }
    return items;
  })();

  const kbSelectorItems: ResourceSelectorItem[] = data.knowledge.map((kb) => {
    const isEconomical = kb.indexing_technique === "economical";
    const isParentChild = kb.chunking_config?.mode === "parent_child";
    const searchMethod = kb.retrieval_config?.search_method ?? "hybrid";
    const methodLabel = SEARCH_METHOD_META[searchMethod]?.title ?? "混合检索";
    return {
      value: kb.id,
      id: kb.id,
      title: kb.name,
      optionLabel: kb.name,
      groupKey: isEconomical ? "economical" : "high_quality",
      groupTitle: isEconomical ? "经济型索引 (倒排检索)" : "高质量索引 (向量 / 混合检索)",
      badges: [
        {
          text: isEconomical ? "经济索引" : "高质量",
          tone: isEconomical ? "amber" : "blue",
        },
        {
          text: isParentChild ? "父子分段" : "通用分段",
          tone: isParentChild ? "purple" : "gray",
        },
        {
          text: methodLabel,
          tone: "green",
        },
      ],
      description: kb.description || "企业结构化知识库文档集合，选中后自动关联知识检索工具。",
      metaLines: [
        { label: "索引方式", value: isEconomical ? "经济 (关键词倒排)" : "高质量 (Embedding)" },
        { label: "分段模式", value: isParentChild ? "父子分层分段" : "通用段落切分" },
        { label: "检索策略", value: methodLabel },
      ],
      disabled: !kb.enabled,
      icon: (
        <span
          style={{
            width: 20,
            height: 20,
            borderRadius: 5,
            background: "#eff4ff",
            color: "#155eef",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <BookOpen size={12} />
        </span>
      ),
    };
  });

  return (
    <>
      {editing ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            editing === "new"
              ? "新建 Agent 编排工作台"
              : `${activeStudioAgent?.draft.name ?? "Agent"} 编排工作台`
          }
          style={{
            border: "1px solid #eaecf0",
            borderRadius: 12,
            overflow: "hidden",
            background: "#fff",
          }}
        >
          <Flex
            align="center"
            justify="space-between"
            wrap="wrap"
            gap={12}
            style={{
              padding: "12px 20px",
              background: "#f9fafb",
              borderBottom: "1px solid #eaecf0",
            }}
          >
            <Space size={10}>
              <Button size="small" icon={<ArrowLeft size={13} />} onClick={closeStudio}>
                返回
              </Button>
              <span
                className="eap-agent-avatar"
                style={{
                  width: 30,
                  height: 30,
                  background: pickAvatar(activeStudioAgent?.id ?? "new").bg,
                  color: pickAvatar(activeStudioAgent?.id ?? "new").color,
                }}
              >
                <AvatarGlyph kind={pickAvatar(activeStudioAgent?.id ?? "new").kind} size={16} />
              </span>
              <Space size={8}>
                <Typography.Text strong style={{ fontSize: 14.5 }}>
                  {editing === "new"
                    ? watchedValues?.name || "新建 Agent 编排"
                    : activeStudioAgent?.draft.name}
                </Typography.Text>
                {activeStudioAgent && activeStudioAgent.published_version !== null ? (
                  <span className="eap-corner-badge is-published">
                    <span className="eap-status-dot is-green" />v
                    {activeStudioAgent.published_version}
                  </span>
                ) : (
                  <span className="eap-corner-badge">
                    <span className="eap-status-dot is-gray" />
                    {editing === "new" ? "新草稿" : "草稿"}
                  </span>
                )}
              </Space>
            </Space>
            <Space wrap>
              {activeStudioAgent && (
                <>
                  <Switch
                    checked={activeStudioAgent.enabled}
                    disabled={!!busy}
                    aria-label={`启用 ${activeStudioAgent.draft.name}`}
                    onChange={(enabled) =>
                      void action(`agent-${activeStudioAgent.id}`, () =>
                        adminApi(`/agents/${activeStudioAgent.id}`, {
                          method: "PUT",
                          body: JSON.stringify({ draft: activeStudioAgent.draft, enabled }),
                        }),
                      )
                    }
                  />
                  <Button
                    size="small"
                    icon={<History size={13} />}
                    loading={busy === "agent-history"}
                    onClick={() => void showHistory(activeStudioAgent)}
                  >
                    版本历史
                  </Button>
                </>
              )}
              <Button onClick={closeStudio}>取消</Button>
              <Button
                loading={busy === "agent-save"}
                disabled={!!busy}
                onClick={() => form.submit()}
              >
                保存草稿
              </Button>
              <Button
                type="primary"
                loading={busy.startsWith("agent-publish-")}
                disabled={!!busy}
                onClick={() => void triggerSaveAndPublish()}
              >
                {editing === "new" ? "保存并发布" : "发布更新"}
              </Button>
            </Space>
          </Flex>

          <div className="eap-configure-split">
            <div className="eap-configure-left">
              <Form<DraftFields>
                key={editing === "new" ? "new" : editing.id}
                name="agent-editor"
                form={form}
                layout="vertical"
                onValuesChange={(changed: Partial<DraftFields>) => {
                  if (changed.model_id) {
                    const additional = form.getFieldValue("additional_model_ids") as
                      string[] | undefined;
                    if (additional?.includes(changed.model_id)) {
                      form.setFieldValue(
                        "additional_model_ids",
                        additional.filter((id) => id !== changed.model_id),
                      );
                    }
                  }
                  syncDependencies(changed, form);
                }}
                onFinish={(values) => void save(values, false)}
                initialValues={
                  editing !== "new"
                    ? {
                        ...editing.draft,
                        starter_prompts: editing.draft.starter_prompts ?? [],
                        tools: editing.draft.tools.map(refValue),
                        skills: editing.draft.skills.map(refValue),
                        ui_components: editing.draft.ui_components.map(refValue),
                      }
                    : {
                        prompt: "你是企业工作助手，请准确、简洁地用中文回答。",
                        tools: [],
                        skills: [],
                        knowledge_bases: [],
                        ui_components: [],
                        starter_prompts: [],
                        limits: {
                          max_model_calls: 12,
                          max_graph_steps: 64,
                          timeout_seconds: 120,
                          max_output_tokens: 4096,
                        },
                        model_id: resolveDefaultModelId(data.models, "inference"),
                        additional_model_ids: [],
                      }
                }
              >
                <Row gutter={12}>
                  <Col span={10}>
                    <Form.Item
                      name="name"
                      label="名称"
                      rules={[{ required: true, whitespace: true }]}
                    >
                      <Input maxLength={100} placeholder="如：生产排程助手" />
                    </Form.Item>
                  </Col>
                  <Col span={14}>
                    <Form.Item name="model_id" label="默认推理模型" rules={[{ required: true }]}>
                      <DifyModelSelector
                        ariaLabel="默认推理模型"
                        models={data.models}
                        purpose="inference"
                        placeholder="选择语言模型"
                        onOpenSystemModelSettings={() => setSysModelModalOpen(true)}
                      />
                    </Form.Item>
                  </Col>
                </Row>
                <Form.Item
                  name="additional_model_ids"
                  label="可切换的推理模型"
                  extra="发布后，成员可在聊天输入框中切换到这些模型。"
                >
                  <DifyModelSelector
                    ariaLabel="可切换的推理模型"
                    models={data.models}
                    purpose="inference"
                    multiple
                    maxCount={19}
                    excludedId={watchedValues?.model_id}
                    placeholder="选择其他推理模型"
                  />
                </Form.Item>
                <Form.Item name="description" label="说明">
                  <Input maxLength={500} placeholder="简述该 Agent 的业务定位与适用场景" />
                </Form.Item>
                <div className="eap-dify-prompt-box">
                  <Form.Item
                    name="prompt"
                    label={
                      <Space size={5}>
                        <span>提示词</span>
                        <Tooltip title="编写系统指令，约束 Agent 的角色、工具调用策略与输出风格。">
                          <span className="eap-help-icon">
                            <HelpCircle size={13.5} />
                          </span>
                        </Tooltip>
                      </Space>
                    }
                    rules={[{ required: true, whitespace: true }]}
                    style={{ marginBottom: 4 }}
                  >
                    <Input.TextArea
                      rows={6}
                      maxLength={16000}
                      placeholder="在此编写系统指令，约束 Agent 的角色、工具调用策略与输出风格..."
                    />
                  </Form.Item>
                </div>

                <div className="eap-config-section">
                  <SectionLabel
                    icon={<Wrench size={14} color="#475467" />}
                    title="工具与版本"
                    tooltip="选择允许该 Agent 调用的内置工具或 MCP 工具；勾选「界面与图表展示」或「业务单据确认」时将自动启用对应的 Generative UI 渲染器。"
                  />
                  <Form.Item name="tools" label="工具与版本" style={{ marginBottom: 0 }}>
                    <DifyResourceSelector
                      ariaLabel="工具与版本"
                      placeholder="+ 添加工具与版本"
                      emptyHint="暂未添加工具，点击上方按钮选择内置或 MCP 工具"
                      items={toolSelectorItems}
                    />
                  </Form.Item>
                  <Form.Item name="ui_components" hidden>
                    <Input />
                  </Form.Item>
                </div>

                <div className="eap-config-section">
                  <SectionLabel
                    icon={<Package size={14} color="#475467" />}
                    title="SKILL 技能包"
                    tooltip="为 Agent 提供工作时可按需读取的专业 SOP 与参考资料；Skill 内引用的工具也需在上方「工具与版本」中显式绑定。"
                  />
                  <Form.Item name="skills" label="Skills 与版本" style={{ marginBottom: 0 }}>
                    <DifyResourceSelector
                      ariaLabel="Skills 与版本"
                      placeholder="+ 添加 Skill 技能包"
                      emptyHint="暂未挂载 Skill 技能包"
                      items={skillSelectorItems}
                    />
                  </Form.Item>
                </div>

                <div className="eap-config-section">
                  <SectionLabel
                    icon={<BookOpen size={14} color="#475467" />}
                    title="AGENT 知识库"
                    tooltip="关联知识库后自动挂载知识检索工具，无需重复选择。已发布 Agent 可由已登录用户直接使用，受限文档仍按文档可见范围校验。"
                  />
                  <Form.Item name="knowledge_bases" label="知识库" style={{ marginBottom: 0 }}>
                    <DifyResourceSelector
                      ariaLabel="知识库"
                      placeholder="+ 选择关联的知识库"
                      emptyHint="暂未关联企业知识库"
                      items={kbSelectorItems}
                    />
                  </Form.Item>
                  {(watchedValues?.knowledge_bases?.length ?? 0) > 0 && (
                    <Alert
                      type="info"
                      showIcon
                      title="知识检索工具自动关联"
                      description="发布时会固定工具版本和知识库绑定。租户内已登录用户可通过该 Agent 检索绑定知识库中的已索引文档。"
                    />
                  )}
                </div>

                <div className="eap-config-section">
                  <SectionLabel
                    icon={<MessageSquare size={14} color="#475467" />}
                    title="推荐问法"
                    tooltip="显示在 Chat 欢迎页，帮助用户了解该助手能做什么"
                  />
                  <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
                    显示在 Chat 欢迎页，帮助用户了解该助手能做什么
                  </Typography.Paragraph>
                  <Form.List name="starter_prompts">
                    {(fields, { add, remove }) => (
                      <Flex vertical gap={10}>
                        {fields.map(({ key, name, ...restField }, index) => (
                          <Card
                            key={key}
                            size="small"
                            title={`推荐问法 ${index + 1}`}
                            extra={
                              <Button
                                type="text"
                                danger
                                size="small"
                                icon={<Trash2 size={14} />}
                                aria-label={`删除推荐问法 ${index + 1}`}
                                onClick={() => remove(name)}
                              />
                            }
                          >
                            <Row gutter={12}>
                              <Col span={10}>
                                <Form.Item
                                  {...restField}
                                  name={[name, "title"]}
                                  label="标题"
                                  rules={[
                                    { required: true, whitespace: true, message: "请输入标题" },
                                    { max: 30, message: "标题最多 30 字" },
                                  ]}
                                >
                                  <Input maxLength={30} placeholder="如：查看工单进度" />
                                </Form.Item>
                              </Col>
                              <Col span={14}>
                                <Form.Item
                                  {...restField}
                                  name={[name, "label"]}
                                  label="说明（可选）"
                                  rules={[{ max: 60, message: "说明最多 60 字" }]}
                                >
                                  <Input
                                    maxLength={60}
                                    placeholder="如：MES · 工序、负责人与预计完成时间"
                                  />
                                </Form.Item>
                              </Col>
                            </Row>
                            <Form.Item
                              {...restField}
                              name={[name, "prompt"]}
                              label="提问内容"
                              rules={[
                                { required: true, whitespace: true, message: "请输入提问内容" },
                                { max: 500, message: "提问内容最多 500 字" },
                              ]}
                              style={{ marginBottom: 0 }}
                            >
                              <Input.TextArea
                                rows={2}
                                maxLength={500}
                                placeholder="点击推荐卡片后发送给助手的完整问题..."
                              />
                            </Form.Item>
                          </Card>
                        ))}
                        {fields.length < 4 && (
                          <Button
                            type="dashed"
                            block
                            icon={<Plus size={14} />}
                            onClick={() => add({ title: "", label: "", prompt: "" })}
                          >
                            添加推荐问法（{fields.length}/4）
                          </Button>
                        )}
                      </Flex>
                    )}
                  </Form.List>
                </div>

                <div className="eap-config-section">
                  <SectionLabel
                    icon={<SlidersHorizontal size={14} color="#475467" />}
                    title="运行边界参数"
                    tooltip="按 Agent 独立配置单次 Run 上限。参考值：知识问答 8–10 轮 / 90s / 4096；采购与业务工具 12–15 轮 / 120s / 4096；通用办公与联网 12–15 轮 / 180s / 6144。"
                  />
                  <Row gutter={10}>
                    <Col span={6}>
                      <Form.Item
                        name={["limits", "max_model_calls"]}
                        label="模型调用上限"
                        rules={[{ required: true }]}
                        style={{ marginBottom: 0 }}
                      >
                        <InputNumber min={1} max={30} style={{ width: "100%" }} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item
                        name={["limits", "max_graph_steps"]}
                        label="图步数上限"
                        rules={[{ required: true }]}
                        style={{ marginBottom: 0 }}
                      >
                        <InputNumber min={4} max={256} style={{ width: "100%" }} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item
                        name={["limits", "timeout_seconds"]}
                        label="总超时（秒）"
                        rules={[{ required: true }]}
                        style={{ marginBottom: 0 }}
                      >
                        <InputNumber min={1} max={300} style={{ width: "100%" }} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item
                        name={["limits", "max_output_tokens"]}
                        label="输出上限"
                        rules={[{ required: true }]}
                        style={{ marginBottom: 0 }}
                      >
                        <InputNumber min={16} max={16384} style={{ width: "100%" }} />
                      </Form.Item>
                    </Col>
                  </Row>
                </div>
              </Form>
            </div>

            <div className="eap-configure-right">
              <Flex vertical gap="middle">
                <Card
                  size="small"
                  title={
                    <Space size={6}>
                      <Sparkles size={14} color="#155eef" />
                      <span>实时架构预览与就绪检查</span>
                    </Space>
                  }
                >
                  <Descriptions column={1} size="small">
                    <Descriptions.Item label="发布状态">
                      {activeStudioAgent && activeStudioAgent.published_version !== null ? (
                        <span className="eap-corner-badge is-published">
                          <span className="eap-status-dot is-green" />
                          已发布 v{activeStudioAgent.published_version}
                        </span>
                      ) : (
                        <span className="eap-corner-badge is-warning">
                          <span className="eap-status-dot is-amber" />
                          {editing === "new" ? "新建草稿（保存或发布后生效）" : "未发布"}
                        </span>
                      )}
                    </Descriptions.Item>
                    <Descriptions.Item label="能力拓扑">
                      <Space wrap size={[4, 4]}>
                        <span className="eap-meta-pill">
                          <Wrench size={11} /> 工具 {(watchedValues?.tools ?? []).length}
                        </span>
                        <span className="eap-meta-pill">
                          <Package size={11} /> Skills {(watchedValues?.skills ?? []).length}
                        </span>
                        <span className="eap-meta-pill">
                          <BookOpen size={11} /> 知识库{" "}
                          {(watchedValues?.knowledge_bases ?? []).length}
                        </span>
                        <span className="eap-meta-pill">
                          <Sparkles size={11} /> UI {(watchedValues?.ui_components ?? []).length}
                        </span>
                      </Space>
                    </Descriptions.Item>
                  </Descriptions>
                  <Divider style={{ marginBlock: 12 }} />
                  <Space wrap>
                    <Button
                      size="small"
                      icon={<ExternalLink size={13} />}
                      href={`http://${window.location.hostname}:8081`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      打开 Chat 测试
                    </Button>
                  </Space>
                </Card>
              </Flex>
            </div>
          </div>
        </div>
      ) : (
        <div className="eap-resource-list">
          <div className="eap-resource-toolbar">
            <Segmented
              value={statusFilter}
              onChange={(value) =>
                query.update({ status: value === "all" ? undefined : String(value) }, true)
              }
              options={[
                { label: `全部 ${data.agents.length}`, value: "all" },
                { label: `已发布 ${publishedCount}`, value: "published" },
                { label: `草稿 ${draftOnlyCount}`, value: "draft" },
              ]}
            />
            <Input.Search
              key={query.keyword}
              defaultValue={query.keyword}
              maxLength={200}
              allowClear
              aria-label="搜索 Agent"
              placeholder="按名称搜索 Agent..."
              onSearch={(value) => query.update({ q: value.trim() }, true)}
            />
            <Button
              className="eap-resource-create"
              type="primary"
              icon={<Plus size={14} />}
              onClick={() => open("new")}
            >
              新建 Agent
            </Button>
          </div>
          {pageError && <Alert type="error" showIcon title={pageError} />}
          <Spin spinning={pageLoading}>
            <Row gutter={[16, 16]}>
              {agentPage.items.map((agent) => {
                const avatar = pickAvatar(agent.id);
                return (
                  <Col key={agent.id} xs={24} lg={12} xl={8} xxl={6}>
                    <Card role="article" aria-label={agent.draft.name} className="eap-agent-card">
                      <button
                        type="button"
                        className="eap-agent-card-open"
                        aria-label={`打开 ${agent.draft.name}`}
                        onClick={() => open(agent)}
                      />
                      {agent.published_version === null && (
                        <span className="eap-agent-draft">草稿</span>
                      )}
                      <div className="eap-agent-card-main">
                        <span
                          className="eap-agent-card-avatar"
                          style={{ background: avatar.bg, color: avatar.color }}
                        >
                          {agent.draft.name.slice(0, 1)}
                        </span>
                        <div className="eap-agent-card-info">
                          <Typography.Text strong ellipsis={{ tooltip: agent.draft.name }}>
                            {agent.draft.name}
                          </Typography.Text>
                          <Typography.Text
                            type="secondary"
                            ellipsis={{ tooltip: agent.draft.description || agent.draft.prompt }}
                          >
                            {agent.draft.description || agent.draft.prompt}
                          </Typography.Text>
                        </div>
                        <Dropdown
                          trigger={["click"]}
                          menu={{
                            items: [
                              { key: "edit", label: "编辑信息", icon: <Pencil size={14} /> },
                              { type: "divider" },
                              {
                                key: "delete",
                                label:
                                  agent.published_version === null
                                    ? "删除"
                                    : "已发布，请在编排中停用",
                                danger: true,
                                disabled: agent.published_version !== null,
                                icon: <Trash2 size={14} />,
                              },
                            ],
                            onClick: ({ key }) => {
                              if (key === "edit") {
                                setMetadataAgent(agent);
                                return;
                              }
                              Modal.confirm({
                                title: `删除“${agent.draft.name}”？`,
                                content: "删除后无法恢复。",
                                okText: "删除",
                                cancelText: "取消",
                                okButtonProps: { danger: true },
                                onOk: async () => {
                                  await action(
                                    `agent-delete-${agent.id}`,
                                    () => adminApi(`/agents/${agent.id}`, { method: "DELETE" }),
                                    "Agent 已删除",
                                  );
                                },
                              });
                            },
                          }}
                        >
                          <Button
                            className="eap-agent-more"
                            type="text"
                            size="small"
                            aria-label={`${agent.draft.name} 更多操作`}
                            disabled={!!busy}
                            icon={<MoreHorizontal size={16} />}
                          />
                        </Dropdown>
                      </div>
                      <div className="eap-agent-card-bottom">
                        <span title="已配置工具数">
                          <Wrench size={13} /> {agent.draft.tools.length}
                        </span>
                        {agent.published_version !== null && agent.published_version > 1 && (
                          <span>v{agent.published_version}</span>
                        )}
                        {!agent.enabled && <span className="eap-agent-off">已停用</span>}
                        <span className="eap-agent-card-time">
                          <DateText value={agent.updated_at} />
                        </span>
                      </div>
                    </Card>
                  </Col>
                );
              })}
            </Row>
            {!agentPage.items.length && !pageLoading && !pageError && (
              <Empty description="没有匹配的 Agent" />
            )}
          </Spin>
          <ResourcePager
            result={agentPage}
            label="Agent"
            loading={pageLoading}
            onChange={(page, size) =>
              query.update({ page: size === query.pageSize ? page : 1, size })
            }
          />
        </div>
      )}
      <Modal
        title="编辑信息"
        open={metadataAgent !== null}
        destroyOnHidden
        okText="保存"
        cancelText="取消"
        onCancel={() => setMetadataAgent(null)}
        onOk={() => metadataForm.submit()}
        confirmLoading={busy === "agent-metadata"}
      >
        {metadataAgent && (
          <Form
            preserve={false}
            key={metadataAgent.id}
            form={metadataForm}
            layout="vertical"
            initialValues={{
              name: metadataAgent.draft.name,
              description: metadataAgent.draft.description,
            }}
            onFinish={(values) =>
              void action(
                "agent-metadata",
                async () => {
                  await adminApi(`/agents/${metadataAgent.id}/metadata`, {
                    method: "PATCH",
                    body: JSON.stringify(values),
                  });
                  setMetadataAgent(null);
                },
                "Agent 信息已保存到草稿",
              )
            }
          >
            <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true }]}>
              <Input maxLength={100} />
            </Form.Item>
            <Form.Item name="description" label="简介">
              <Input.TextArea rows={4} maxLength={500} showCount />
            </Form.Item>
          </Form>
        )}
      </Modal>
      <Drawer
        title={`${history?.agent.draft.name ?? ""} · 发布历史`}
        open={!!history}
        onClose={() => setHistory(null)}
        size="large"
      >
        <Table<AgentVersion>
          rowKey="version"
          dataSource={history?.versions}
          pagination={false}
          columns={[
            { title: "版本", dataIndex: "version" },
            { title: "模型修订", dataIndex: "model_version" },
            { title: "发布时间", dataIndex: "created_at" },
            {
              title: "操作",
              render: (_, version) =>
                version.version === history?.agent.published_version ? (
                  "当前生效"
                ) : (
                  <Popconfirm
                    title={`切换到 v${version.version}？`}
                    onConfirm={async () => {
                      if (!history) return;
                      const ok = await action(
                        "agent-activate",
                        () =>
                          adminApi(`/agents/${history.agent.id}/activate/${version.version}`, {
                            method: "POST",
                          }),
                        "已切换生效版本",
                      );
                      if (ok)
                        setHistory({
                          ...history,
                          agent: { ...history.agent, published_version: version.version },
                        });
                    }}
                  >
                    <Button disabled={!!busy}>切换至此版本</Button>
                  </Popconfirm>
                ),
            },
          ]}
          expandable={{
            expandedRowRender: (version) => (
              <Input.TextArea
                aria-label={`v${version.version} 配置`}
                readOnly
                autoSize={{ minRows: 6, maxRows: 20 }}
                value={JSON.stringify(version.config, null, 2)}
              />
            ),
          }}
        />
      </Drawer>

      <SystemModelSettingsModal
        open={sysModelModalOpen}
        onClose={() => setSysModelModalOpen(false)}
        models={data.models}
      />
    </>
  );
}
