import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { App } from "./App";
import type { Model } from "./catalog";
import { filterModelsByPurpose } from "./knowledgeConfig";
import { resolveModelSpecs } from "./providerCatalog";
import { parseToolParams } from "./toolSchema";

const makeModel = (id: string, modelName: string, displayName: string): Model => ({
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

  it("Embedding 与 Rerank 选择器严格过滤非对应类型的大语言模型", () => {
    const chatModels = [
      makeModel("m1", "deepseek-flash", "deepseek"),
      makeModel("m2", "Qwen/Qwen3.8-27B", "硅基流动 · Qwen3.8-27B"),
    ];
    expect(filterModelsByPurpose(chatModels, "embedding")).toEqual([]);
    expect(filterModelsByPurpose(chatModels, "rerank")).toEqual([]);

    const mixed = [
      ...chatModels,
      makeModel("m3", "text-embedding-3-small", "向量模型"),
      makeModel("m4", "Qwen/Qwen3-Reranker-4B", "Qwen3-Reranker-4B"),
      makeModel("m5", "BAAI/bge-reranker-v2-m3", "BAAI 精排"),
      makeModel("m6", "BAAI/bge-m3", "BAAI 嵌入"),
    ];
    expect(filterModelsByPurpose(mixed, "embedding").map((m) => m.id)).toEqual(["m3"]);
    expect(filterModelsByPurpose(mixed, "rerank")).toEqual([]);
  });

  it("已保存的用途优先于模型 ID，视觉候选要求明确支持图片输入", () => {
    const alias = makeModel("m1", "internal-model", "内网模型");
    alias.config.purpose = "rerank";
    alias.config.vision = true;
    const catalogVision = makeModel("m2", "Qwen/Qwen3-VL-32B-Instruct", "图片模型");
    const disabledVision = makeModel("m3", "Qwen/Qwen3-VL-8B-Instruct", "已关闭图片输入");
    disabledVision.config.vision = false;
    const unknownVision = makeModel("m4", "custom-vision-model", "未声明的视觉模型");
    const models = [alias, catalogVision, disabledVision, unknownVision];

    expect(filterModelsByPurpose(models, "rerank").map((model) => model.id)).toEqual(["m1"]);
    expect(filterModelsByPurpose(models, "inference", true).map((model) => model.id)).toEqual([
      "m2",
    ]);
    expect(resolveModelSpecs("custom-qwen-vl-reasoner-128k")).toMatchObject({
      purpose: null,
      vision: null,
      reasoning: null,
      contextTokens: null,
      toolCall: false,
    });
  });

  it("供应商声明优先于目录，目录最大向量维度可用于展示", () => {
    expect(
      resolveModelSpecs("Qwen/Qwen3-VL-32B-Instruct", undefined, {
        purpose: "rerank",
        vision: false,
      }),
    ).toMatchObject({ purpose: "rerank", vision: false });
    expect(resolveModelSpecs("text-embedding-3-small")).toMatchObject({
      purpose: "embedding",
      maxEmbeddingDimension: 1536,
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
