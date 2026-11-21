import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { App } from "./App";
import type { Model } from "./catalog";
import { filterModelsByPurpose, resolveDefaultModelId } from "./knowledgeConfig";
import { projectModelSpecs } from "./providerCatalog";
import { parseToolParams } from "./toolSchema";

const makeModel = (
  id: string,
  modelName: string,
  displayName: string,
  overrides: Partial<Model["config"]> = {},
): Model => ({
  id,
  display_name: displayName,
  enabled: true,
  current_version: 1,
  has_key: true,
  config: {
    provider: "openai-compatible",
    model_name: modelName,
    base_url: "https://api.siliconflow.cn/v1",
    thinking: false,
    temperature: 0.2,
    timeout_seconds: 30,
    probe_max_tokens: 64,
    ...overrides,
  },
});

describe("管理后台基础布局", () => {
  it("首页渲染管理员登录布局", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );
    expect(html).toContain("企好AI 管理平台");
    expect(html).toContain("管理后台");
  });

  it("未知路径提供返回首页入口", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/missing"]}>
        <App />
      </MemoryRouter>,
    );
    expect(html).toContain("页面不存在");
    expect(html).toContain('href="/"');
  });

  it("前端严格按后端已落库能力过滤模型，禁止按模型名称前缀自行猜测", () => {
    const unconfiguredChat = makeModel("m1", "deepseek-chat", "未配置用途的 DeepSeek");
    const unconfiguredEmbed = makeModel("m2", "text-embedding-3-small", "未配置用途的向量模型");
    const unconfiguredVision = makeModel("m3", "Qwen/Qwen3-VL-32B-Instruct", "未配置视觉的 VL");
    const inferenceText = makeModel("m4", "deepseek-reasoner", "推理纯文本", {
      purpose: "inference",
      vision: false,
    });
    const inferenceVision = makeModel("m5", "internal-custom-id", "视觉推理模型", {
      purpose: "inference",
      vision: true,
    });
    const embeddingModel = makeModel("m6", "bge-custom", "向量模型", {
      purpose: "embedding",
      vision: false,
    });
    const rerankModel = makeModel("m7", "rerank-custom", "精排模型", {
      purpose: "rerank",
      vision: false,
    });
    const disabledVision = {
      ...makeModel("m8", "disabled-vl", "已停用视觉", { purpose: "inference", vision: true }),
      enabled: false,
    };

    const all = [
      unconfiguredChat,
      unconfiguredEmbed,
      unconfiguredVision,
      inferenceText,
      inferenceVision,
      embeddingModel,
      rerankModel,
      disabledVision,
    ];

    // 未落库 purpose 的模型不会被任何用途选择器按名字猜进来
    expect(filterModelsByPurpose(all, "inference").map((m) => m.id)).toEqual(["m4", "m5"]);
    // 视觉选择器严格排除纯文本推理模型、未配置视觉模型与已停用模型
    expect(filterModelsByPurpose(all, "inference", true).map((m) => m.id)).toEqual(["m5"]);
    expect(filterModelsByPurpose(all, "embedding").map((m) => m.id)).toEqual(["m6"]);
    expect(filterModelsByPurpose(all, "rerank").map((m) => m.id)).toEqual(["m7"]);
  });

  it("系统默认模型解析按槽位区分推理与视觉，且展示投影完全服从后端能力字段", () => {
    const textModel = makeModel("m-text", "deepseek-chat", "纯文本", {
      purpose: "inference",
      vision: false,
      context_window: 131072,
    });
    const visionModel = makeModel("m-vl", "qwen-vl", "视觉模型", {
      purpose: "inference",
      vision: true,
      context_window: 262144,
    });
    const embedModel = makeModel("m-emb", "qwen-emb", "向量模型", {
      purpose: "embedding",
      vision: true, // 即使脏数据带 vision=true，投影也应压制为 false
    });

    const models = [textModel, visionModel, embedModel];
    const stored = { llm: "m-text", vision: "m-vl", embedding: "m-emb", rerank: null };
    expect(resolveDefaultModelId(models, "inference", stored, false)).toBe("m-text");
    expect(resolveDefaultModelId(models, "inference", stored, true)).toBe("m-vl");
    expect(resolveDefaultModelId(models, "embedding", stored, false)).toBe("m-emb");
    expect(resolveDefaultModelId(models, "rerank", stored, false)).toBeNull();

    // 即使 llm 指向纯文本，vision 槽位若错误指向纯文本也不会被视觉选择器接受
    expect(resolveDefaultModelId(models, "inference", { vision: "m-text" }, true)).toBe("m-vl");

    expect(
      projectModelSpecs(embedModel.config, {
        purpose: "embedding",
        vision: false,
        context_window: 8192,
        max_embedding_dimension: 1536,
        reasoning: false,
        tool_call: false,
        catalog_matched: true,
      }),
    ).toMatchObject({
      purpose: "embedding",
      vision: false,
      contextTokens: 8192,
      maxEmbeddingDimension: 1536,
      toolCall: false,
    });
  });

  it("解析工具 JSON Schema 参数列表，保留必填、复合类型、默认值与说明", () => {
    const rows = parseToolParams({
      type: "object",
      required: ["code"],
      properties: {
        title: {
          type: "string",
          default: "数据分析",
          maxLength: 100,
          description: "简短标题",
        },
        code: {
          type: "string",
          description: "执行代码",
        },
        input_file_ids: {
          type: "array",
          items: { type: "string" },
          maxItems: 8,
          default: [],
          description: "挂载文件 ID",
        },
        source_artifact_id: {
          anyOf: [{ type: "string" }, { type: "null" }],
          default: null,
        },
      },
    });
    expect(rows).toEqual([
      {
        name: "title",
        required: false,
        typeLabel: "string",
        defaultText: "数据分析",
        description: "简短标题（≤ 100 字符）",
      },
      {
        name: "code",
        required: true,
        typeLabel: "string",
        defaultText: "",
        description: "执行代码",
      },
      {
        name: "input_file_ids",
        required: false,
        typeLabel: "string[]",
        defaultText: "[]",
        description: "挂载文件 ID（最多 8 项）",
      },
      {
        name: "source_artifact_id",
        required: false,
        typeLabel: "string | null",
        defaultText: "null",
        description: "",
      },
    ]);
    expect(parseToolParams(undefined)).toEqual([]);
  });
});
