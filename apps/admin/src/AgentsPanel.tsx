import { useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Divider,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Row,
  Segmented,
  Space,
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
  KeyRound,
  Layers,
  Package,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Wrench,
} from "lucide-react";
import { adminApi } from "./api";
import { readRefs, refValue } from "./catalog";
import type { Agent, AgentDraft, AgentVersion, PanelProps } from "./catalog";
import { SEARCH_METHOD_META, resolveDefaultModelId } from "./knowledgeConfig";
import { DifyModelSelector, SystemModelSettingsModal } from "./ModelSelector";
import { DifyResourceSelector, type ResourceSelectorItem } from "./ResourceSelector";

type DraftFields = Omit<AgentDraft, "tools" | "skills" | "ui_components"> & {
  tools: string[];
  skills: string[];
  ui_components: string[];
};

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

export function AgentsPanel({ data, busy, action }: PanelProps) {
  const [editing, setEditing] = useState<Agent | "new" | null>(null);
  const [presetDraft, setPresetDraft] = useState<Partial<DraftFields> | null>(null);
  const [studioSubTab, setStudioSubTab] = useState<"configure" | "access">("configure");
  const [statusFilter, setStatusFilter] = useState<"all" | "published" | "draft">("all");
  const [searchText, setSearchText] = useState("");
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
      currentUi.filter((ref: string) => !ref.startsWith("assistant-ui:generative-ui@")),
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

    targetForm.setFieldValue("ui_components", Array.from(nextUi));
  }

  function open(agent: Agent | "new", templatePreset?: Partial<DraftFields>) {
    form.resetFields();
    setPresetDraft(templatePreset ?? null);
    if (agent !== "new") {
      form.setFieldsValue({
        ...agent.draft,
        tools: agent.draft.tools.map(refValue),
        skills: agent.draft.skills.map(refValue),
        ui_components: agent.draft.ui_components.map(refValue),
      });
    } else {
      const defaultLlmId = resolveDefaultModelId(data.models, "LLM");
      form.setFieldsValue({
        ...(defaultLlmId ? { model_id: defaultLlmId } : {}),
        ...templatePreset,
      });
    }
    syncDependencies({}, form);
    setStudioSubTab("configure");
    setEditing(agent);
  }

  function closeStudio() {
    setEditing(null);
    setPresetDraft(null);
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
            draft: {
              ...values,
              description: values.description ?? "",
              tools: readRefs(values.tools),
              skills: readRefs(values.skills),
              ui_components: readRefs(values.ui_components),
              knowledge_bases: values.knowledge_bases ?? [],
            },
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

  async function grantAgentToAllRoles(agent: Agent) {
    const activeRoles = data.roles.filter((r) => r.enabled);
    if (!activeRoles.length) return;
    await action(
      `agent-grant-all-${agent.id}`,
      async () => {
        for (const role of activeRoles) {
          const nextPerms = new Set([
            ...role.permissions,
            "chat.use",
            "agent.use",
            "tool.use",
            "skill.use",
            "knowledge_base.use",
            "ui_component.use",
          ]);
          const existingKeys = new Set(
            role.resources.map((g) => `${g.resource_type}:${g.resource_id}`),
          );
          const nextResources = [...role.resources];
          const requiredGrants = [
            { resource_type: "agent" as const, resource_id: agent.id },
            ...agent.draft.tools.map((t) => ({
              resource_type: "tool" as const,
              resource_id: t.id,
            })),
            ...agent.draft.skills.map((s) => ({
              resource_type: "skill" as const,
              resource_id: s.id,
            })),
            ...agent.draft.knowledge_bases.map((k) => ({
              resource_type: "knowledge_base" as const,
              resource_id: k,
            })),
            ...agent.draft.ui_components.map((u) => ({
              resource_type: "ui_component" as const,
              resource_id: u.id,
            })),
          ];
          for (const g of requiredGrants) {
            const key = `${g.resource_type}:${g.resource_id}`;
            if (!existingKeys.has(key)) {
              existingKeys.add(key);
              nextResources.push(g);
            }
          }
          await adminApi(`/identity/roles/${role.id}`, {
            method: "PUT",
            body: JSON.stringify({
              name: role.name,
              description: role.description,
              enabled: role.enabled,
              permissions: [...nextPerms],
              resources: nextResources,
            }),
          });
        }
      },
      `已将「${agent.draft.name}」及其挂载的工具/组件授权给所有启用角色`,
    );
  }

  async function showHistory(agent: Agent) {
    await action("agent-history", async () => {
      const versions = await adminApi<AgentVersion[]>(`/agents/${agent.id}/versions`);
      setHistory({ agent, versions });
    });
  }
  const bound = editing && editing !== "new" ? editing.draft : undefined;
  const publishedCount = data.agents.filter((a) => a.published_version !== null).length;
  const draftOnlyCount = data.agents.length - publishedCount;

  const filteredAgents = data.agents.filter((agent) => {
    if (statusFilter === "published" && agent.published_version === null) return false;
    if (statusFilter === "draft" && agent.published_version !== null) return false;
    if (searchText.trim()) {
      const q = searchText.trim().toLowerCase();
      return (
        agent.draft.name.toLowerCase().includes(q) ||
        agent.draft.description.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const toolNameMap = new Map(data.tools.map((t) => [t.id, t.display_name]));
  const serverNameMap = new Map(data.mcp.map((s) => [s.id, s.display_name]));
  const skillNameMap = new Map(data.skills.map((s) => [s.id, s.name]));
  const kbNameMap = new Map(data.knowledge.map((k) => [k.id, k.name]));
  const uiNameMap = new Map(data.uiComponents.map((u) => [u.id, u.display_name]));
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
      const hasGenerativeUi = t.id === "builtin:present" || t.name === "mes_get_work_order";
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
          {
            text: t.effect === "artifact_create" ? "文件生成" : t.read_only ? "只读" : "写确认",
            tone: t.effect === "artifact_create" ? "blue" : t.read_only ? "green" : "amber",
          },
          ...(hasGenerativeUi ? [{ text: "✨ Generative UI", tone: "blue" as const }] : []),
        ],
        description:
          t.id === "builtin:present"
            ? "调用后自动启用 Generative UI 组件词表，支持在对话中动态生成折线图、柱状图、数据表与结构化卡片。"
            : t.name === "mes_get_work_order"
              ? "查询 MES 模拟工单数据，并自动联动渲染工单进度结构化卡片。"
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
                  <Segmented
                    size="small"
                    value={studioSubTab}
                    onChange={(val) => setStudioSubTab(val as "configure" | "access")}
                    options={[
                      { label: "编排配置", value: "configure" },
                      { label: "访问授权", value: "access" },
                    ]}
                  />
                  <Button
                    size="small"
                    icon={<History size={13} />}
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

          {studioSubTab === "configure" ? (
            <div className="eap-configure-split">
              <div className="eap-configure-left">
                <Form<DraftFields>
                  key={editing === "new" ? `new-${presetDraft?.name ?? "blank"}` : editing.id}
                  name="agent-editor"
                  form={form}
                  layout="vertical"
                  onValuesChange={(changed) => syncDependencies(changed, form)}
                  onFinish={(values) => void save(values, false)}
                  initialValues={
                    editing !== "new"
                      ? {
                          ...editing.draft,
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
                          limits: {
                            max_model_calls: 6,
                            max_graph_steps: 64,
                            timeout_seconds: 60,
                            max_output_tokens: 2048,
                          },
                          ...presetDraft,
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
                      <Form.Item name="model_id" label="模型" rules={[{ required: true }]}>
                        <DifyModelSelector
                          ariaLabel="模型"
                          models={data.models}
                          modelType="LLM"
                          placeholder="选择语言模型"
                          onOpenSystemModelSettings={() => setSysModelModalOpen(true)}
                        />
                      </Form.Item>
                    </Col>
                  </Row>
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
                      tooltip="选择允许该 Agent 调用的内置工具或 MCP 工具；勾选「界面与图表展示」或「查询模拟工单」时将自动启用对应的 Generative UI 渲染器。"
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
                      tooltip="关联知识库后自动挂载知识检索工具，无需重复选择。使用者仍需工具和知识库权限；受限文档还需要用户或角色授权。"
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
                        description="发布时会固定已确认的工具版本。请在知识库中检查文档授权；仅绑定知识库不会让受限文档自动对用户可见。"
                      />
                    )}
                  </div>

                  <div className="eap-config-section">
                    <SectionLabel
                      icon={<SlidersHorizontal size={14} color="#475467" />}
                      title="运行边界参数"
                      tooltip="限制单次 Run 的模型调用次数、LangGraph 图步数、超时秒数与最大输出 Token。"
                    />
                    <Row gutter={10}>
                      <Col span={6}>
                        <Form.Item
                          name={["limits", "max_model_calls"]}
                          label="模型调用上限"
                          rules={[{ required: true }]}
                          style={{ marginBottom: 0 }}
                        >
                          <InputNumber min={1} max={20} style={{ width: "100%" }} />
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
                          <InputNumber min={16} max={8192} style={{ width: "100%" }} />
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
                      <Descriptions.Item label="已授权角色">
                        {(() => {
                          if (!activeStudioAgent) {
                            return (
                              <span className="eap-meta-pill">保存后可一键同步至企业角色</span>
                            );
                          }
                          const authorizedRoles = data.roles.filter((r) =>
                            r.resources.some(
                              (res) =>
                                res.resource_type === "agent" &&
                                res.resource_id === activeStudioAgent.id,
                            ),
                          );
                          if (!authorizedRoles.length) {
                            return (
                              <span className="eap-corner-badge is-warning">
                                <span className="eap-status-dot is-amber" />
                                未分配角色
                              </span>
                            );
                          }
                          return (
                            <Space wrap size={[4, 4]}>
                              {authorizedRoles.map((r) => (
                                <span key={r.id} className="eap-meta-pill">
                                  {r.name}
                                </span>
                              ))}
                            </Space>
                          );
                        })()}
                      </Descriptions.Item>
                    </Descriptions>
                    <Divider style={{ marginBlock: 12 }} />
                    <Space wrap>
                      {activeStudioAgent && (
                        <Button
                          size="small"
                          type="primary"
                          ghost
                          icon={<KeyRound size={13} />}
                          loading={busy === `agent-grant-all-${activeStudioAgent.id}`}
                          disabled={!!busy}
                          onClick={() => void grantAgentToAllRoles(activeStudioAgent)}
                        >
                          同步授权给全部角色
                        </Button>
                      )}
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
          ) : (
            <div style={{ padding: 24 }}>
              <Flex align="center" gap={8} style={{ marginBottom: 16 }}>
                <Typography.Text strong>访问控制</Typography.Text>
                <Tooltip title="只有被授权了该 Agent 及其底层工具/组件的角色，其名下的企业员工才能在 Chat 端下拉列表中选择并使用该 Agent。">
                  <span className="eap-help-icon">
                    <HelpCircle size={14} />
                  </span>
                </Tooltip>
              </Flex>
              {activeStudioAgent && (
                <Button
                  type="primary"
                  icon={<KeyRound size={14} />}
                  loading={busy === `agent-grant-all-${activeStudioAgent.id}`}
                  disabled={!!busy}
                  onClick={() => void grantAgentToAllRoles(activeStudioAgent)}
                >
                  一键将本 Agent 及挂载资源同步授权给所有角色
                </Button>
              )}
            </div>
          )}
        </div>
      ) : (
        <Flex vertical gap="middle">
          <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
            <Space wrap>
              <Segmented
                value={statusFilter}
                onChange={(val) => setStatusFilter(val as "all" | "published" | "draft")}
                options={[
                  { label: `全部 ${data.agents.length}`, value: "all" },
                  { label: `已发布 ${publishedCount}`, value: "published" },
                  { label: `草稿 ${draftOnlyCount}`, value: "draft" },
                ]}
              />
              <Input.Search
                allowClear
                placeholder="按名称搜索 Agent..."
                style={{ width: 240 }}
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
              />
            </Space>
            <Button type="primary" icon={<Plus size={14} />} onClick={() => open("new")}>
              新建 Agent
            </Button>
          </Flex>

          <Row gutter={[16, 16]}>
            <Col xs={24} sm={12} lg={8}>
              <div className="eap-dify-create-card" onClick={() => open("new")}>
                <div>
                  <Space size={10} align="center">
                    <span
                      className="eap-agent-avatar"
                      style={{ background: "#eff4ff", color: "#155eef" }}
                    >
                      <Plus size={18} />
                    </span>
                    <div>
                      <Typography.Text strong style={{ fontSize: 14, display: "block" }}>
                        新建空白 Agent
                      </Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                        进入 Studio 编排提示词、工具与知识库
                      </Typography.Text>
                    </div>
                  </Space>
                </div>
                <Space
                  wrap
                  size={[6, 6]}
                  style={{ paddingTop: 10, borderTop: "1px dashed #e4e7ec" }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                    快捷模板：
                  </Typography.Text>
                  <span
                    className="eap-meta-pill"
                    onClick={() =>
                      open("new", {
                        name: "数据分析助手",
                        description: "查询数据并调用 Generative UI 绘制图表",
                        prompt:
                          "你是企业数据分析助手，请结合工具与 present 组件为用户输出直观的图表与结论。",
                      })
                    }
                  >
                    <Sparkles size={11} /> 数据图表助手
                  </span>
                  <span
                    className="eap-meta-pill"
                    onClick={() =>
                      open("new", {
                        name: "知识库问答助手",
                        description: "基于企业知识库文档提供带引用的专业解答",
                        prompt:
                          "你是企业知识库顾问，请优先调用知识检索工具并严格依据命中的文档片段回答问题。",
                      })
                    }
                  >
                    <BookOpen size={11} /> 知识问答助手
                  </span>
                </Space>
              </div>
            </Col>
            {filteredAgents.map((agent) => {
              const avatar = pickAvatar(agent.id);
              const modelLabel =
                data.models.find((m) => m.id === agent.draft.model_id)?.display_name ??
                agent.draft.model_id;
              const authorizedRoles = data.roles.filter((r) =>
                r.resources.some(
                  (res) => res.resource_type === "agent" && res.resource_id === agent.id,
                ),
              );
              const boundNames = [
                ...agent.draft.tools.map(
                  (ref) => `${toolNameMap.get(ref.id) ?? ref.id} · v${ref.version}`,
                ),
                ...agent.draft.skills.map(
                  (ref) => `${skillNameMap.get(ref.id) ?? ref.id} · v${ref.version}`,
                ),
                ...agent.draft.knowledge_bases.map((kid) => kbNameMap.get(kid) ?? kid),
                ...agent.draft.ui_components.map(
                  (ref) => `${uiNameMap.get(ref.id) ?? ref.id} · v${ref.version}`,
                ),
              ];
              return (
                <Col key={agent.id} xs={24} sm={12} lg={8}>
                  <div role="row" className="eap-dify-card">
                    <div>
                      <Flex justify="space-between" align="flex-start" gap={12}>
                        <Space align="start" size={10}>
                          <span
                            className="eap-agent-avatar"
                            style={{ background: avatar.bg, color: avatar.color }}
                          >
                            <AvatarGlyph kind={avatar.kind} size={18} />
                          </span>
                          <div>
                            <Typography.Text strong style={{ fontSize: 14.5, display: "block" }}>
                              {agent.draft.name}
                            </Typography.Text>
                            <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                              {modelLabel}
                            </Typography.Text>
                          </div>
                        </Space>
                        <Space size={6} align="center">
                          {agent.published_version === null ? (
                            <span className="eap-corner-badge">
                              <span className="eap-status-dot is-gray" />
                              草稿
                            </span>
                          ) : (
                            <span className="eap-corner-badge is-published">
                              <span className="eap-status-dot is-green" />v{agent.published_version}
                            </span>
                          )}
                          <Switch
                            size="small"
                            checked={agent.enabled}
                            disabled={!!busy}
                            aria-label={`启用 ${agent.draft.name}`}
                            onChange={(enabled) =>
                              void action(`agent-${agent.id}`, () =>
                                adminApi(`/agents/${agent.id}`, {
                                  method: "PUT",
                                  body: JSON.stringify({ draft: agent.draft, enabled }),
                                }),
                              )
                            }
                          />
                        </Space>
                      </Flex>
                      <Typography.Paragraph
                        type="secondary"
                        ellipsis={{ rows: 1 }}
                        style={{ marginTop: 10, marginBottom: 10, fontSize: 12.5 }}
                      >
                        {agent.draft.description || agent.draft.prompt}
                      </Typography.Paragraph>
                      <Tooltip
                        title={
                          boundNames.length > 0
                            ? `已挂载：${boundNames.join("、")}`
                            : "未挂载额外工具或知识库"
                        }
                      >
                        <Space wrap size={[6, 6]} style={{ marginBottom: 12 }}>
                          <span className="eap-meta-pill">
                            <Wrench size={11} /> {agent.draft.tools.length}
                          </span>
                          <span className="eap-meta-pill">
                            <Package size={11} /> {agent.draft.skills.length}
                          </span>
                          <span className="eap-meta-pill">
                            <BookOpen size={11} /> {agent.draft.knowledge_bases.length}
                          </span>
                          <span className="eap-meta-pill">
                            <Sparkles size={11} /> {agent.draft.ui_components.length}
                          </span>
                          {authorizedRoles.length === 0 && agent.published_version !== null && (
                            <span className="eap-corner-badge is-warning">
                              <span className="eap-status-dot is-amber" />
                              待授权
                            </span>
                          )}
                        </Space>
                      </Tooltip>
                    </div>
                    <Flex
                      justify="space-between"
                      align="center"
                      wrap="wrap"
                      gap={6}
                      style={{
                        paddingTop: 10,
                        borderTop: "1px solid #f2f4f7",
                      }}
                    >
                      <Button
                        type="link"
                        size="small"
                        style={{ paddingLeft: 0 }}
                        onClick={() => open(agent)}
                      >
                        编排工作台
                      </Button>
                      <Space size={4} wrap>
                        <Button size="small" onClick={() => open(agent)}>
                          编辑草稿
                        </Button>
                        <Popconfirm
                          title="发布当前草稿？"
                          description="正在执行的 Run 保持原版本；下一次 Run 使用发布版本。"
                          onConfirm={() =>
                            action(
                              `agent-publish-${agent.id}`,
                              () => adminApi(`/agents/${agent.id}/publish`, { method: "POST" }),
                              "Agent 已发布",
                            )
                          }
                        >
                          <Button size="small" disabled={!!busy}>
                            发布草稿
                          </Button>
                        </Popconfirm>
                        <Button
                          size="small"
                          disabled={!!busy}
                          onClick={() => void showHistory(agent)}
                        >
                          版本历史
                        </Button>
                        {agent.published_version === null && (
                          <Popconfirm
                            title="删除未发布的 Agent？"
                            onConfirm={() =>
                              action(
                                `agent-delete-${agent.id}`,
                                () => adminApi(`/agents/${agent.id}`, { method: "DELETE" }),
                                "Agent 已删除",
                              )
                            }
                          >
                            <Button size="small" danger disabled={!!busy}>
                              删除
                            </Button>
                          </Popconfirm>
                        )}
                      </Space>
                    </Flex>
                  </div>
                </Col>
              );
            })}
          </Row>
        </Flex>
      )}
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
