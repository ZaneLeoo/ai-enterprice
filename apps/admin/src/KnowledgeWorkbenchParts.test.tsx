import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Model } from "./catalog";
import {
  DEFAULT_CHUNKING_CONFIG,
  DEFAULT_RETRIEVAL_CONFIG,
  defaultRetrievalConfigForModels,
} from "./knowledgeConfig";
import {
  ChunkingFieldsEditor,
  DifyHitTestResultsList,
  KnowledgeEngineUpgradeBanner,
  KnowledgeProcessingModels,
  RetrievalStrategyEditor,
} from "./KnowledgeWorkbenchParts";

function makeModel(
  id: string,
  modelName: string,
  displayName: string,
  overrides: Partial<Model["config"]> = {},
  enabled = true,
): Model {
  return {
    id,
    display_name: displayName,
    enabled,
    current_version: 1,
    has_key: true,
    config: {
      provider: "openai-compatible",
      model_name: modelName,
      base_url: "https://api.example.com/v1",
      thinking: false,
      temperature: 0.2,
      timeout_seconds: 30,
      probe_max_tokens: 64,
      ...overrides,
    },
  };
}

describe("KnowledgeWorkbenchParts", () => {
  it("RetrievalStrategyEditor 在 weighted_score 与 reranking_model 模式下均启用 Score 阈值", () => {
    const weightedHtml = renderToStaticMarkup(
      <RetrievalStrategyEditor
        value={{
          ...DEFAULT_RETRIEVAL_CONFIG,
          search_method: "hybrid",
          reranking_mode: "weighted_score",
          reranking_enable: false,
          score_threshold_enabled: true,
        }}
        onChange={() => {}}
      />,
    );

    const weightedThresholdMatch = weightedHtml.match(/<input[^>]*aria-label="Score 阈值"[^>]*>/);
    expect(weightedThresholdMatch).not.toBeNull();
    expect(weightedThresholdMatch?.[0]).not.toContain("disabled");

    const rerankHtml = renderToStaticMarkup(
      <RetrievalStrategyEditor
        value={{
          ...DEFAULT_RETRIEVAL_CONFIG,
          search_method: "hybrid",
          reranking_mode: "reranking_model",
          reranking_enable: true,
          score_threshold_enabled: true,
        }}
        onChange={() => {}}
      />,
    );

    const rerankThresholdMatch = rerankHtml.match(/<input[^>]*aria-label="Score 阈值"[^>]*>/);
    expect(rerankThresholdMatch).not.toBeNull();
    expect(rerankThresholdMatch?.[0]).not.toContain("disabled");
  });

  it("DifyHitTestResultsList 渲染真实 SCORE 分数条而非引擎排序", () => {
    const html = renderToStaticMarkup(
      <DifyHitTestResultsList
        result={{
          no_answer: false,
          message: "命中 1 条",
          diagnostics: [
            {
              knowledge_base_id: "kb-1",
              config: {
                ...DEFAULT_RETRIEVAL_CONFIG,
                reranking_enable: false,
                reranking_mode: "weighted_score",
              },
              reranking_applied: false,
              threshold_applied: true,
              fallback_reason: null,
            },
          ],
          sources: [
            {
              citation_id: "KB:doc-1:v1:c0",
              document_id: "doc-1",
              document_title: "QH-CNC-850运维手册",
              document_version: 1,
              ordinal: 0,
              content: "主轴温升异常排查步骤。",
              score: 0.87,
              ranking: "similarity",
            },
          ],
        }}
      />,
    );

    expect(html).toContain("SCORE");
    expect(html).toContain("0.87");
    expect(html).not.toContain("引擎排序");
  });

  it("ChunkingFieldsEditor 在 generalOnly 时禁用父子分段并展示提示文案", () => {
    const html = renderToStaticMarkup(
      <ChunkingFieldsEditor value={DEFAULT_CHUNKING_CONFIG} onChange={() => {}} generalOnly />,
    );

    expect(html).toContain("父子分段");
    expect(html).toContain("暂不支持");
    expect(html).toContain("结构化文档工作台当前仅支持通用分段，父子分段留待后续版本支持");
    const disabledMatch = html.match(/<button[^>]*aria-disabled="true"[^>]*>/);
    expect(disabledMatch).not.toBeNull();
    expect(disabledMatch?.[0]).toContain("disabled");
  });

  it("KnowledgeProcessingModels 不再渲染文字分析模型，保留可选图片描述模型与友好提示", () => {
    const html = renderToStaticMarkup(
      <KnowledgeProcessingModels models={[]} vision={null} onVisionChange={() => {}} />,
    );

    expect(html).not.toContain("文字分析模型");
    expect(html).toContain("图片描述模型（可选）");
    expect(html).toContain(
      "未配置视觉模型时仅支持提取原生电子文本与表格；若上传扫描件 PDF 或需识别流程图，请配置视觉模型。",
    );
  });

  it("defaultRetrievalConfigForModels 存在启用 Rerank 模型时默认开启 reranking_model，否则回退 weighted_score", () => {
    const enabledRerank = makeModel("rerank-1", "Qwen/Qwen3-Reranker-4B", "Rerank 模型", {
      purpose: "rerank",
      vision: false,
    });
    const disabledRerank = makeModel(
      "rerank-2",
      "bge-reranker",
      "已停用 Rerank",
      { purpose: "rerank", vision: false },
      false,
    );
    const chatOnly = makeModel("chat-1", "deepseek-chat", "推理模型", {
      purpose: "inference",
      vision: false,
    });

    const withRerank = defaultRetrievalConfigForModels([chatOnly, enabledRerank]);
    expect(withRerank.search_method).toBe("hybrid");
    expect(withRerank.reranking_mode).toBe("reranking_model");
    expect(withRerank.reranking_enable).toBe(true);
    expect(withRerank.reranking_model_id).toBe("rerank-1");

    const withoutRerank = defaultRetrievalConfigForModels([chatOnly, disabledRerank]);
    expect(withoutRerank.search_method).toBe("hybrid");
    expect(withoutRerank.reranking_mode).toBe("weighted_score");
    expect(withoutRerank.reranking_enable).toBe(false);
    expect(withoutRerank.reranking_model_id).toBeNull();
  });

  it("KnowledgeEngineUpgradeBanner 正确展示引擎升级提示与一键重新发布按钮", () => {
    const withRepublishAll = renderToStaticMarkup(
      <KnowledgeEngineUpgradeBanner
        republishCount={2}
        republishableDraftCount={2}
        totalDocuments={2}
        indexedDocuments={0}
        onRepublishAll={() => {}}
      />,
    );
    expect(withRepublishAll).toContain(
      "检索引擎已升级至 PostgreSQL，当前知识库有 2 篇文档待重新发布或重新上传",
    );
    expect(withRepublishAll).toContain("一键重新发布全部");

    const withoutDraft = renderToStaticMarkup(
      <KnowledgeEngineUpgradeBanner
        republishCount={1}
        republishableDraftCount={0}
        totalDocuments={1}
        indexedDocuments={0}
      />,
    );
    expect(withoutDraft).toContain("更新文档");
    expect(withoutDraft).not.toContain("一键重新发布全部");

    const noIndexedDocs = renderToStaticMarkup(
      <KnowledgeEngineUpgradeBanner
        republishCount={0}
        republishableDraftCount={0}
        totalDocuments={2}
        indexedDocuments={0}
      />,
    );
    expect(noIndexedDocs).toContain("当前知识库尚无有效已发布索引，暂不可用于检索问答");

    const allIndexed = renderToStaticMarkup(
      <KnowledgeEngineUpgradeBanner
        republishCount={0}
        republishableDraftCount={0}
        totalDocuments={2}
        indexedDocuments={2}
      />,
    );
    expect(allIndexed).toBe("");
  });

  it("ChunkingFieldsEditor 渲染 AI切片推荐按钮（PencilSparkles 图标）、禁用态与推荐结果卡片", () => {
    const htmlDisabled = renderToStaticMarkup(
      <ChunkingFieldsEditor
        headerTitle="分段设置"
        value={DEFAULT_CHUNKING_CONFIG}
        onChange={() => {}}
        recommendDisabled
        onRecommend={() => {}}
      />,
    );
    expect(htmlDisabled).toContain("分段设置");
    expect(htmlDisabled).toContain("AI切片推荐");
    expect(htmlDisabled).toContain("lucide-pencil-sparkles");
    expect(htmlDisabled).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?AI切片推荐/);

    const recommendation = {
      document_type: "设备运维手册",
      reason: "包含丰富的操作步骤和参数表格，建议保持完整表格与步骤分段。",
      model_name: "硅基流动 · DeepSeek-V4.1-Flash",
      chunking_config: {
        ...DEFAULT_CHUNKING_CONFIG,
        max_chunk_chars: 1200,
        chunk_overlap: 150,
      },
    };

    const htmlWithRec = renderToStaticMarkup(
      <ChunkingFieldsEditor
        headerTitle="分段设置"
        value={DEFAULT_CHUNKING_CONFIG}
        onChange={() => {}}
        onRecommend={() => {}}
        recommendation={recommendation}
        onApplyRecommendation={() => {}}
        canUndoRecommendation
        onUndoRecommendation={() => {}}
      />,
    );

    expect(htmlWithRec).toContain("设备运维手册");
    expect(htmlWithRec).toContain("包含丰富的操作步骤和参数表格，建议保持完整表格与步骤分段。");
    expect(htmlWithRec).toContain("硅基流动 · DeepSeek-V4.1-Flash");
    expect(htmlWithRec).toContain("分段标识符：\\n\\n");
    expect(htmlWithRec).toContain("最大长度：1200 字符");
    expect(htmlWithRec).toContain("重叠：150 字符");
    expect(htmlWithRec).toContain("预处理：清理连续空白");
    expect(htmlWithRec).toContain("应用推荐");
    expect(htmlWithRec).toContain("撤销恢复原参数");
  });
});
