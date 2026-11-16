import { useState } from "react";
import { Button, Card, Flex, Form, Input, Select, Space, Typography, Upload } from "antd";
import type { UploadFile } from "antd";
import { ArrowLeft, FileUp } from "lucide-react";
import { adminApi } from "./api";
import type { Action, KnowledgeBase, Model } from "./catalog";
import { KnowledgeDocumentWorkbench } from "./KnowledgeDocumentWorkbench";

export function DifyKnowledgeWizard({
  mode,
  targetBase,
  models,
  busy,
  action,
  onCancel,
  onCompleteToDocuments,
}: {
  mode: "create_kb" | "add_doc";
  targetBase: KnowledgeBase | null;
  models: Model[];
  busy: string;
  action: Action;
  onCancel: () => void;
  onCompleteToDocuments: (kbId: string) => void;
}) {
  const [files, setFiles] = useState<UploadFile[]>([]);
  const [baseName, setBaseName] = useState(targetBase?.name ?? "");
  const [title, setTitle] = useState("");
  const [analysis, setAnalysis] = useState(targetBase?.analysis_model_id ?? undefined);
  const [vision, setVision] = useState(targetBase?.vision_model_id ?? undefined);
  const [embedding, setEmbedding] = useState(targetBase?.embedding_model_id ?? undefined);
  const [created, setCreated] = useState<{ base: KnowledgeBase; documentId: string } | null>(null);
  const options = models
    .filter((model) => model.enabled)
    .map((model) => ({
      value: model.id,
      label: model.display_name,
    }));

  if (created) {
    return (
      <KnowledgeDocumentWorkbench
        base={created.base}
        documentId={created.documentId}
        models={models}
        onBack={() => onCompleteToDocuments(created.base.id)}
        onPublished={() => undefined}
      />
    );
  }
  return (
    <Flex vertical gap="middle">
      <Button icon={<ArrowLeft size={16} />} onClick={onCancel} style={{ alignSelf: "start" }}>
        返回知识库
      </Button>
      <Card
        title={mode === "create_kb" ? "创建知识库并上传文件" : "上传文件"}
        style={{ maxWidth: 800, width: "100%", alignSelf: "center" }}
      >
        <Form
          layout="vertical"
          onFinish={() => {
            const file = files[0]?.originFileObj;
            if (!file) return;
            void action("knowledge-import", async () => {
              const payload = {
                name: baseName.trim() || title.trim(),
                description: targetBase?.description ?? "",
                enabled: true,
                indexing_technique: "high_quality",
                analysis_model_id: analysis ?? null,
                vision_model_id: vision ?? null,
                embedding_model_id: embedding ?? null,
              };
              const base = await adminApi<KnowledgeBase>(
                targetBase ? `/knowledge-bases/${targetBase.id}` : "/knowledge-bases",
                { method: targetBase ? "PUT" : "POST", body: JSON.stringify(payload) },
              );
              const body = new FormData();
              body.set("file", file);
              body.set("title", title.trim() || file.name.replace(/\.[^.]+$/, "").slice(0, 100));
              const uploaded = await adminApi<{ id: string }>(
                `/knowledge-bases/${base.id}/document-drafts`,
                { method: "POST", body },
              );
              setCreated({ base, documentId: uploaded.id });
            });
          }}
        >
          {mode === "create_kb" && (
            <Form.Item label="知识库名称" required>
              <Input
                aria-label="知识库名称"
                value={baseName}
                maxLength={100}
                onChange={(event) => setBaseName(event.target.value)}
              />
            </Form.Item>
          )}
          <Form.Item label="原文件" required>
            <Upload.Dragger
              accept=".pdf,.docx,.txt,.md,.markdown"
              beforeUpload={() => false}
              maxCount={1}
              fileList={files}
              onChange={({ fileList }) => {
                setFiles(fileList);
                const name = fileList[0]?.name.replace(/\.[^.]+$/, "").slice(0, 100) ?? "";
                if (!title) setTitle(name);
                if (!baseName) setBaseName(name);
              }}
            >
              <FileUp size={28} />
              <Typography.Paragraph>拖入文件，或点击选择文件</Typography.Paragraph>
              <Typography.Text type="secondary">
                支持 PDF、DOCX、TXT、Markdown，最大 20 MiB。上传后自动解析与切片。
              </Typography.Text>
            </Upload.Dragger>
          </Form.Item>
          <Form.Item label="文档标题">
            <Input
              aria-label="文档标题"
              value={title}
              maxLength={100}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Form.Item>
          <Form.Item label="文字分析模型" required>
            <Select
              aria-label="文字分析模型"
              options={options}
              value={analysis}
              placeholder="用于构建知识索引"
              onChange={setAnalysis}
            />
          </Form.Item>
          <Form.Item label="图片描述模型">
            <Select
              aria-label="图片描述模型"
              options={options}
              value={vision}
              allowClear
              placeholder="包含图片时，选择支持图片输入的模型"
              onChange={setVision}
            />
          </Form.Item>
          <Form.Item label="Embedding 模型">
            <Select
              aria-label="Embedding 模型"
              options={options}
              value={embedding}
              allowClear
              placeholder="使用部署默认配置"
              onChange={setEmbedding}
            />
          </Form.Item>
          <Space>
            <Button
              type="primary"
              htmlType="submit"
              loading={busy === "knowledge-import"}
              disabled={!files.length || !title.trim() || !baseName.trim() || !analysis || !!busy}
            >
              上传并自动解析
            </Button>
            <Button onClick={onCancel}>取消</Button>
          </Space>
        </Form>
      </Card>
    </Flex>
  );
}
