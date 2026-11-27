import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AgentsPanel } from "./AgentsPanel";
import { buildAgentDraftPayload, type Agent, type AgentDraftFields, type Catalog } from "./catalog";

function makeCatalog(agents: Agent[]): Catalog {
  return {
    models: [
      {
        id: "model-1",
        display_name: "默认推理模型",
        enabled: true,
        current_version: 1,
        has_key: true,
        config: {
          provider: "openai-compatible",
          model_name: "deepseek-chat",
          base_url: "https://api.example.com/v1",
          thinking: false,
          temperature: 0.2,
          timeout_seconds: 30,
          probe_max_tokens: 64,
          purpose: "inference",
          vision: false,
        },
      },
    ],
    agents,
    skills: [],
    tools: [],
    mcp: [],
    knowledge: [],
    uiComponents: [],
    users: [],
    roles: [],
    departments: [],
    organization: null,
    tenants: [],
    organizations: [],
  };
}

function makeAgent(id: string, starterPrompts: Agent["draft"]["starter_prompts"] = []): Agent {
  return {
    id,
    enabled: true,
    published_version: 1,
    updated_at: "2026-11-26T00:00:00Z",
    draft: {
      name: "生产排程助手",
      description: "协助处理工单与排程",
      prompt: "你是企业工作助手。",
      model_id: "model-1",
      additional_model_ids: [],
      tools: [],
      skills: [],
      knowledge_bases: [],
      ui_components: [],
      starter_prompts: starterPrompts,
      limits: {
        max_model_calls: 12,
        max_graph_steps: 64,
        timeout_seconds: 120,
        max_output_tokens: 4096,
      },
    },
  };
}

describe("AgentsPanel 推荐问法配置", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { hostname: "127.0.0.1" } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("编辑表单渲染推荐问法区块、说明文字并回显已配置条目", () => {
    const agent = makeAgent("agent-1", [
      {
        title: "查看工单进度",
        label: "MES · 工序与负责人",
        prompt: "查询工单 WO-001 的进度。",
      },
      {
        title: "每日产能汇总",
        label: "",
        prompt: "汇总今日各车间产能。",
      },
    ]);

    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AgentsPanel
          data={makeCatalog([agent])}
          loading={false}
          busy=""
          action={async () => true}
          read={async () => true}
          initialEditingId="agent-1"
        />
      </MemoryRouter>,
    );

    expect(html).toContain("推荐问法");
    expect(html).toContain("显示在 Chat 欢迎页，帮助用户了解该助手能做什么");
    expect(html).toContain("推荐问法 1");
    expect(html).toContain("查看工单进度");
    expect(html).toContain("MES · 工序与负责人");
    expect(html).toContain("查询工单 WO-001 的进度。");
    expect(html).toContain("推荐问法 2");
    expect(html).toContain("每日产能汇总");
    expect(html).toContain("添加推荐问法（2/4）");
  });

  it("达到 4 条推荐问法上限时隐藏添加按钮", () => {
    const agent = makeAgent(
      "agent-max",
      [1, 2, 3, 4].map((index) => ({
        title: `推荐 ${index}`,
        label: `说明 ${index}`,
        prompt: `问题 ${index}`,
      })),
    );

    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AgentsPanel
          data={makeCatalog([agent])}
          loading={false}
          busy=""
          action={async () => true}
          read={async () => true}
          initialEditingId="agent-max"
        />
      </MemoryRouter>,
    );

    expect(html).toContain("推荐问法 4");
    expect(html).not.toContain("添加推荐问法");
  });

  it("保存与发布载荷正确规范化 starter_prompts 字段", () => {
    const draftValues: AgentDraftFields = {
      name: "生产助手",
      description: "",
      prompt: "你是企业工作助手。",
      model_id: "model-1",
      additional_model_ids: [],
      tools: ["builtin:calculator@1"],
      skills: [],
      knowledge_bases: ["kb-1"],
      ui_components: [],
      starter_prompts: [
        { title: "快速计算", prompt: "计算 1+1" },
        { title: "查询排程", label: "按产线", prompt: "查看今日排程" },
      ],
      limits: {
        max_model_calls: 12,
        max_graph_steps: 64,
        timeout_seconds: 120,
        max_output_tokens: 4096,
      },
    };

    const payload = buildAgentDraftPayload(draftValues);
    expect(payload.starter_prompts).toEqual([
      { title: "快速计算", label: "", prompt: "计算 1+1" },
      { title: "查询排程", label: "按产线", prompt: "查看今日排程" },
    ]);
    expect(payload.tools).toEqual([{ id: "builtin:calculator", version: 1 }]);
  });
});
