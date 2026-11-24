import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_RETRIEVAL_CONFIG } from "./knowledgeConfig";
import {
  DifyHitTestResultsList,
  KnowledgeProcessingModels,
  RetrievalStrategyEditor,
} from "./KnowledgeWorkbenchParts";

describe("KnowledgeWorkbenchParts", () => {
  it("engineRankWithoutRerank 在关闭 Rerank 时禁用 Score 阈值并在开启后启用", () => {
    const offHtml = renderToStaticMarkup(
      <RetrievalStrategyEditor
        value={{
          ...DEFAULT_RETRIEVAL_CONFIG,
          search_method: "hybrid",
          reranking_mode: "weighted_score",
          reranking_enable: false,
          score_threshold_enabled: true,
        }}
        onChange={() => {}}
        engineRankWithoutRerank
      />,
    );

    expect(offHtml).toContain(
      "未启用 Rerank 时按引擎排序返回，不支持分数阈值过滤；开启 Rerank 模型后可启用。",
    );
    const offThresholdInputMatch = offHtml.match(/<input[^>]*aria-label="Score 阈值"[^>]*>/);
    expect(offThresholdInputMatch).not.toBeNull();
    expect(offThresholdInputMatch?.[0]).toContain("disabled");

    const onHtml = renderToStaticMarkup(
      <RetrievalStrategyEditor
        value={{
          ...DEFAULT_RETRIEVAL_CONFIG,
          search_method: "hybrid",
          reranking_mode: "reranking_model",
          reranking_enable: true,
          score_threshold_enabled: true,
        }}
        onChange={() => {}}
        engineRankWithoutRerank
      />,
    );

    expect(onHtml).not.toContain("未启用 Rerank 时按引擎排序返回，不支持分数阈值过滤");
    const thresholdInputMatch = onHtml.match(/<input[^>]*aria-label="Score 阈值"[^>]*>/);
    expect(thresholdInputMatch).not.toBeNull();
    expect(thresholdInputMatch?.[0]).not.toContain("disabled");
  });

  it("DifyHitTestResultsList 对 ranking=engine_rank 且 score=null 的命中渲染引擎排序 #1", () => {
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
              threshold_applied: false,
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
              score: null,
              ranking: "engine_rank",
            },
          ],
        }}
      />,
    );

    expect(html).toContain("引擎排序 #1");
    expect(html).not.toContain("SCORE");
  });

  it("KnowledgeProcessingModels 未选视觉模型时展示扫描件与流程图友好提示", () => {
    const html = renderToStaticMarkup(
      <KnowledgeProcessingModels
        models={[]}
        analysis={null}
        vision={null}
        onAnalysisChange={() => {}}
        onVisionChange={() => {}}
      />,
    );

    expect(html).toContain(
      "未配置视觉模型时仅支持提取原生电子文本与表格；若上传扫描件 PDF 或需识别流程图，请配置视觉模型。",
    );
  });
});
