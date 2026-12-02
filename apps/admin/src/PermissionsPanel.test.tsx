import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  PermissionsPanel,
  type RoleDraftPatch,
  addToDraftPatch,
  applyDraftPatch,
  toggleDraftPatch,
} from "./PermissionsPanel";
import type { Agent, AgentDraft, Catalog, IdentityRole, RoleAgentGrantsView } from "./catalog";

function makeDraft(overrides: Partial<AgentDraft> = {}): AgentDraft {
  return {
    name: "默认助手",
    description: "不应直接展示的默认冗余描述",
    prompt: "你是一个企业助手。",
    model_id: "model-1",
    additional_model_ids: [],
    tools: [],
    skills: [],
    ui_components: [],
    knowledge_bases: [],
    starter_prompts: [],
    limits: {
      max_model_calls: 12,
      max_graph_steps: 64,
      max_output_tokens: 4096,
      timeout_seconds: 60,
    },
    ...overrides,
  };
}

function makeAgent(
  id: string,
  overrides: Omit<Partial<Agent>, "draft" | "published_config"> & {
    draft?: Partial<AgentDraft>;
    published_config?: Partial<AgentDraft> | null;
  } = {},
): Agent {
  const { draft: draftOverrides, published_config: pubOverrides, ...rest } = overrides;
  return {
    id,
    enabled: true,
    published_version: 1,
    updated_at: "2026-12-01T00:00:00Z",
    draft: makeDraft({ name: `助手-${id}`, description: `草稿冗余描述-${id}`, ...draftOverrides }),
    published_config:
      pubOverrides === null
        ? null
        : makeDraft({ name: `助手-${id}`, description: `发布冗余描述-${id}`, ...pubOverrides }),
    ...rest,
  };
}

function makeRole(id: string, overrides: Partial<IdentityRole> = {}): IdentityRole {
  return {
    id,
    name: `角色-${id}`,
    description: `角色冗余描述-${id}`,
    enabled: true,
    member_count: 5,
    agent_count: 0,
    ...overrides,
  };
}

function makeCatalog(overrides: Partial<Catalog> = {}): Catalog {
  return {
    models: [
      {
        id: "model-1",
        display_name: "DeepSeek Chat",
        enabled: true,
        current_version: 1,
        has_key: true,
        config: {
          provider: "openai-compatible",
          model_name: "deepseek-chat",
          base_url: "https://api.deepseek.com/v1",
          thinking: false,
          temperature: 0.2,
          timeout_seconds: 60,
          probe_max_tokens: 64,
          purpose: "inference",
          vision: false,
        },
      },
    ],
    agents: [],
    skills: [],
    tools: [],
    mcp: [],
    knowledge: [],
    uiComponents: [],
    users: [],
    roles: [],
    departments: [],
    organization: { id: "tenant-1", name: "示范制造集团", enabled: true },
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
    ...overrides,
  };
}

function renderPermissionsPanel(props: {
  roles: IdentityRole[];
  agents: Agent[];
  grants: RoleAgentGrantsView;
  initialRoleId?: string;
}) {
  return renderToStaticMarkup(
    <PermissionsPanel
      data={makeCatalog({ roles: props.roles, agents: props.agents })}
      loading={false}
      busy=""
      action={vi.fn(async () => true)}
      read={vi.fn(async () => true)}
      selectedTenant="tenant-1"
      initialRoleId={props.initialRoleId}
      initialRoles={props.roles}
      initialAgents={props.agents}
      initialGrants={props.grants}
    />,
  );
}

describe("PermissionsPanel", () => {
  it("renders minimal role list and agent cards without role or agent description text", () => {
    const roles: IdentityRole[] = [
      makeRole("role-1", {
        name: "财务分析岗",
        description: "SECRET_ROLE_DESC_SHOULD_NOT_APPEAR_1",
        member_count: 18,
        agent_count: 1,
        enabled: true,
      }),
      makeRole("role-2", {
        name: "生产班组长",
        description: "SECRET_ROLE_DESC_SHOULD_NOT_APPEAR_2",
        member_count: 42,
        agent_count: 0,
        enabled: true,
      }),
    ];

    const agents: Agent[] = [
      makeAgent("agent-1", {
        published_version: 2,
        draft: {
          name: "财报核对助手",
          description: "DRAFT_DESC_SHOULD_NOT_APPEAR_1",
          tools: [
            { id: "tool-1", version: 1 },
            { id: "tool-2", version: 1 },
          ],
          knowledge_bases: ["kb-1"],
        },
        published_config: {
          name: "财报核对助手",
          description: "PUB_DESC_SHOULD_NOT_APPEAR_1",
          tools: [
            { id: "tool-1", version: 1 },
            { id: "tool-2", version: 1 },
          ],
          knowledge_bases: ["kb-1"],
        },
      }),
      makeAgent("agent-2", {
        published_version: null,
        draft: {
          name: "班次巡检草稿",
          description: "DRAFT_DESC_SHOULD_NOT_APPEAR_2",
          tools: [{ id: "tool-3", version: 1 }],
          knowledge_bases: ["kb-1", "kb-2", "kb-3"],
        },
        published_config: null,
      }),
    ];

    const grants: RoleAgentGrantsView = {
      role_id: "role-1",
      tenant_id: "tenant-1",
      agent_ids: ["agent-1"],
      revision: "rev-1",
      eligible_agent_count: 2,
    };

    const html = renderPermissionsPanel({
      roles,
      agents,
      grants,
      initialRoleId: "role-1",
    });

    // 左侧角色列表关键信息与分页容器
    expect(html).toContain("角色列表");
    expect(html).toContain("共 2 个");
    expect(html).toContain("财务分析岗");
    expect(html).toContain("18 名成员");
    expect(html).toContain("1/2");
    expect(html).toContain("生产班组长");
    expect(html).toContain("42 名成员");
    expect(html).toContain("0/2");
    expect(html).toContain("eap-perm-roles-foot");
    expect(html).toContain("ant-pagination");

    // 明确断言角色卡片不显示 role.description 冗余描述
    expect(html).not.toContain("SECRET_ROLE_DESC_SHOULD_NOT_APPEAR_1");
    expect(html).not.toContain("SECRET_ROLE_DESC_SHOULD_NOT_APPEAR_2");

    // 右侧 Agent 卡片网格关键信息（头像首字、名称、版本/草稿标、复选框、工具/知识库数、查看绑定、分页器与差异保存栏）
    expect(html).toContain("eap-agent-card-avatar");
    expect(html).toContain(">财<");
    expect(html).toContain("财报核对助手");
    expect(html).toContain("v2");
    expect(html).toContain('aria-label="分配 财报核对助手"');
    expect(html).toContain(">班<");
    expect(html).toContain("班次巡检草稿");
    expect(html).toContain("草稿");
    expect(html).toContain("未发布");
    expect(html).toContain('aria-label="分配 班次巡检草稿"');
    expect(html).toContain('title="已绑定工具数"');
    expect(html).toContain('title="已绑定知识库数"');
    expect(html).toContain("查看绑定");
    expect(html).toContain("共 2 个 Agent");
    expect(html).toContain("ant-pagination-options-size-changer");
    expect(html).toContain("12 / page");
    expect(html).toContain("eap-perm-save-bar");
    expect(html).toContain("当前分配与线上生效配置一致");
    expect(html).toContain("重置");
    expect(html).toContain("保存分配");

    // 明确断言 Agent 卡片本身不显示 draft.description / published_config.description 冗余描述
    expect(html).not.toContain("DRAFT_DESC_SHOULD_NOT_APPEAR_1");
    expect(html).not.toContain("PUB_DESC_SHOULD_NOT_APPEAR_1");
    expect(html).not.toContain("DRAFT_DESC_SHOULD_NOT_APPEAR_2");

    // 启用角色不展示停用提醒横幅
    expect(html).not.toContain("该角色当前已停用");
  });

  it("prefers published_config name and tool/knowledge counts over draft for published agents", () => {
    const roles: IdentityRole[] = [makeRole("role-1", { name: "质量工程师" })];
    const agents: Agent[] = [
      makeAgent("agent-pub", {
        published_version: 4,
        draft: {
          name: "草稿态新名称",
          description: "草稿描述不应出现",
          tools: [{ id: "t1", version: 1 }],
          knowledge_bases: ["kb-1"],
        },
        published_config: {
          name: "线上质检专员",
          description: "发布描述不应出现",
          tools: [
            { id: "t1", version: 1 },
            { id: "t2", version: 1 },
            { id: "t3", version: 1 },
          ],
          knowledge_bases: ["kb-1", "kb-2"],
        },
      }),
    ];

    const html = renderPermissionsPanel({
      roles,
      agents,
      grants: {
        role_id: "role-1",
        tenant_id: "tenant-1",
        agent_ids: [],
        revision: "rev-1",
        eligible_agent_count: 1,
      },
      initialRoleId: "role-1",
    });

    expect(html).toContain("线上质检专员");
    expect(html).toContain(">线<");
    expect(html).toContain("v4");
    expect(html).toMatch(/title="已绑定工具数"[\s\S]*?>\s*3\s*<\/span>/);
    expect(html).toMatch(/title="已绑定知识库数"[\s\S]*?>\s*2\s*<\/span>/);

    expect(html).not.toContain("草稿态新名称");
    expect(html).not.toContain("草稿描述不应出现");
    expect(html).not.toContain("发布描述不应出现");
  });

  it("shows disabled-role warning banner and paginates roles (>12) and agents (>12)", () => {
    const roles: IdentityRole[] = Array.from({ length: 14 }, (_, idx) =>
      makeRole(`role-${idx + 1}`, {
        name: `角色第${String(idx + 1).padStart(2, "0")}号`,
        description: `角色说明-${idx + 1}`,
        enabled: idx !== 1,
        member_count: idx + 3,
      }),
    );

    const agents: Agent[] = Array.from({ length: 15 }, (_, idx) =>
      makeAgent(`agent-${idx + 1}`, {
        published_version: idx + 1,
        published_config: {
          name: `Agent第${String(idx + 1).padStart(2, "0")}号`,
          description: `Agent说明-${idx + 1}`,
          tools: [],
          knowledge_bases: [],
        },
      }),
    );

    const html = renderPermissionsPanel({
      roles,
      agents,
      grants: {
        role_id: "role-2",
        tenant_id: "tenant-1",
        agent_ids: ["agent-1"],
        revision: "rev-2",
        eligible_agent_count: 15,
      },
      initialRoleId: "role-2",
    });

    // 停用角色提醒横幅
    expect(html).toContain(
      "该角色当前已停用：仍可提前维护 Agent 分配，待角色重新启用后自动对成员生效。",
    );

    // 角色分页边界（默认每页 12 条：第 1~12 条可见，第 13~14 条不在第一页）
    expect(html).toContain("共 14 个");
    expect(html).toContain("角色第01号");
    expect(html).toContain("角色第12号");
    expect(html).not.toContain("角色第13号");
    expect(html).not.toContain("角色第14号");

    // Agent 分页边界（默认每页 12 条：第 1~12 条可见，第 13~15 条不在第一页）
    expect(html).toContain("共 15 个 Agent");
    expect(html).toContain("Agent第01号");
    expect(html).toContain("Agent第12号");
    expect(html).not.toContain("Agent第13号");
    expect(html).not.toContain("Agent第14号");
    expect(html).not.toContain("Agent第15号");

    // 两侧分页器均渲染第 2 页按钮
    expect(html).toMatch(/eap-perm-roles-foot[\s\S]*?title="2"/);
    expect(html).toMatch(/eap-perm-agents-pager[\s\S]*?title="2"/);
  });
});

describe("PermissionsPanel draft patch helpers", () => {
  it("uses latest server baselineIds when role is unedited (patch === undefined)", () => {
    expect([...applyDraftPatch(["agent-1"], undefined)]).toEqual(["agent-1"]);
    expect([...applyDraftPatch(["agent-1", "agent-3"], undefined)]).toEqual(["agent-1", "agent-3"]);
  });

  it("preserves concurrent server additions and original baseRevision when applying delta patches", () => {
    const initialBaseline = ["agent-1"];
    const patchFromToggle = toggleDraftPatch(initialBaseline, "rev-1", undefined, "agent-2");
    expect(patchFromToggle).toEqual<RoleDraftPatch>({
      baseRevision: "rev-1",
      added: ["agent-2"],
      removed: [],
    });

    const mergedPatch = addToDraftPatch(initialBaseline, "rev-1", patchFromToggle, [
      "agent-1",
      "agent-4",
    ]);
    expect(mergedPatch).toEqual<RoleDraftPatch>({
      baseRevision: "rev-1",
      added: ["agent-2", "agent-4"],
      removed: [],
    });

    // 另一位管理员在服务端新增了 agent-3，本地刷新基线后应保留 agent-3 且保留自己的 baseRevision
    const refreshedBaseline = ["agent-1", "agent-3"];
    const effective = applyDraftPatch(refreshedBaseline, mergedPatch);
    expect([...effective].sort()).toEqual(["agent-1", "agent-2", "agent-3", "agent-4"]);
    expect(mergedPatch?.baseRevision).toBe("rev-1");
    expect(mergedPatch?.removed).toEqual([]);
  });

  it("returns undefined when toggling or adding reverts back to clean baseline", () => {
    const addedPatch = toggleDraftPatch(["agent-1"], "rev-1", undefined, "agent-2");
    expect(addedPatch).toEqual({
      baseRevision: "rev-1",
      added: ["agent-2"],
      removed: [],
    });
    expect(toggleDraftPatch(["agent-1"], "rev-1", addedPatch, "agent-2")).toBeUndefined();

    const removedPatch = toggleDraftPatch(["agent-1"], "rev-1", undefined, "agent-1");
    expect(removedPatch).toEqual({
      baseRevision: "rev-1",
      added: [],
      removed: ["agent-1"],
    });
    expect(toggleDraftPatch(["agent-1"], "rev-1", removedPatch, "agent-1")).toBeUndefined();
    expect(addToDraftPatch(["agent-1"], "rev-1", removedPatch, ["agent-1"])).toBeUndefined();
    expect(addToDraftPatch(["agent-1"], "rev-1", undefined, ["agent-1"])).toBeUndefined();
  });
});
