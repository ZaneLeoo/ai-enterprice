import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { App } from "./App";
import type { Model } from "./catalog";
import { filterEmbeddingModels, filterRerankModels } from "./knowledgeConfig";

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
    expect(html).toContain("企业 Agent 平台");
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
    expect(filterEmbeddingModels(chatModels)).toEqual([]);
    expect(filterRerankModels(chatModels)).toEqual([]);

    const mixed = [
      ...chatModels,
      makeModel("m3", "Qwen/Qwen3-Embedding-4B", "Qwen3-Embedding-4B"),
      makeModel("m4", "Qwen/Qwen3-Reranker-4B", "Qwen3-Reranker-4B"),
      makeModel("m5", "BAAI/bge-reranker-v2-m3", "BAAI 精排"),
      makeModel("m6", "BAAI/bge-m3", "BAAI 嵌入"),
    ];
    expect(filterEmbeddingModels(mixed).map((m) => m.id)).toEqual(["m3", "m6"]);
    expect(filterRerankModels(mixed).map((m) => m.id)).toEqual(["m4", "m5"]);
  });
});
