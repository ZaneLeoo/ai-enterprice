import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Drawer,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  Upload,
} from "antd";
import type { UploadFile } from "antd";
import { adminApi } from "./api";
import type { KnowledgeBase, PanelProps } from "./catalog";

type DocumentRow = {
  id: string;
  title: string;
  original_filename: string;
  status: string;
  current_version: number;
  access_level: string;
  last_error: string | null;
  index_job_id: string | null;
  index_status: string | null;
  index_completed_chunks: number | null;
  index_chunk_count: number | null;
  index_error: string | null;
  cleanup_pending: boolean;
};
type IndexJob = {
  id: string;
  document_version: number;
  status: string;
  model: string;
  completed_chunks: number;
  chunk_count: number;
  error_message: string | null;
};
type Grants = { access_level: string; user_ids: string[]; role_ids: string[] };
type Role = { id: string; name: string; enabled: boolean };
type User = { id: string; display_name: string; username: string; enabled: boolean };
type Source = {
  citation_id: string;
  document_title: string;
  document_version: number;
  content: string;
  score: number;
};
const statusLabels: Record<string, string> = {
  uploaded: "已上传",
  processing: "解析中",
  ready: "已解析",
  failed: "失败",
  deleted: "已删除",
  queued: "排队中",
  running: "生成中",
  succeeded: "已索引",
  cancelled: "已取消",
};

export function KnowledgePanel({ data, busy, action }: PanelProps) {
  const [selected, setSelected] = useState("");
  const selectedRef = useRef("");
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [editing, setEditing] = useState<KnowledgeBase | "new" | null>(null);
  const [uploading, setUploading] = useState(false);
  const [replacing, setReplacing] = useState<DocumentRow | null>(null);
  const [grantDocument, setGrantDocument] = useState<DocumentRow | null>(null);
  const [baseGrants, setBaseGrants] = useState<string[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [history, setHistory] = useState<{ document: DocumentRow; jobs: IndexJob[] } | null>(null);
  const [result, setResult] = useState<{
    sources: Source[];
    no_answer: boolean;
    message: string;
  } | null>(null);
  const [baseForm] = Form.useForm<KnowledgeBase>();
  const [uploadForm] = Form.useForm<{ title: string; access_level: string; files: UploadFile[] }>();
  const [grantsForm] = Form.useForm<Grants>();
  const base = data.knowledge.find((item) => item.id === selected);
  const path = `/knowledge-bases/${selected}`;
  async function loadDocuments() {
    if (!selected) return;
    await action("knowledge-documents", async () => {
      const rows = await adminApi<DocumentRow[]>(`${path}/documents`);
      if (selectedRef.current === selected) setDocuments(rows);
    });
  }
  useEffect(() => {
    if (!selected) return;
    // Synchronize this selected knowledge base after a navigation change.
    void loadDocuments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  useEffect(() => {
    if (
      !selected ||
      !documents.some(
        (doc) => doc.cleanup_pending || ["queued", "running"].includes(doc.index_status ?? ""),
      )
    )
      return;
    const timer = window.setInterval(() => {
      if (!busy) void loadDocuments();
    }, 2500);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, documents, busy]);
  async function perform(key: string, job: () => Promise<unknown>, success?: string) {
    setResult(null);
    const ok = await action(key, job, success);
    if (ok) await loadDocuments();
    return ok;
  }
  function openBase(value: KnowledgeBase | "new") {
    baseForm.resetFields();
    if (value !== "new") baseForm.setFieldsValue(value);
    setEditing(value);
  }
  async function saveBase(values: KnowledgeBase) {
    const id = editing && editing !== "new" ? editing.id : "";
    const ok = await action(
      "knowledge-save",
      async () => {
        const saved = await adminApi<KnowledgeBase>(`/knowledge-bases${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify(values),
        });
        selectedRef.current = saved.id;
        setSelected(saved.id);
      },
      "知识库已保存",
    );
    if (ok) setEditing(null);
  }
  async function showGrants(doc?: DocumentRow) {
    await action("knowledge-grants", async () => {
      const [roleRows, userRows] = await Promise.all([
        adminApi<Role[]>("/identity/roles"),
        adminApi<User[]>("/identity/users"),
      ]);
      setRoles(roleRows);
      setUsers(userRows);
      if (doc) {
        grantsForm.setFieldsValue(await adminApi<Grants>(`${path}/documents/${doc.id}/grants`));
        setGrantDocument(doc);
      } else {
        setBaseGrants((await adminApi<{ role_ids: string[] }>(`${path}/roles`)).role_ids);
      }
    });
  }
  return (
    <Flex vertical gap="middle">
      <Space wrap>
        <Select
          aria-label="选择知识库"
          placeholder="选择知识库"
          style={{ minWidth: 240 }}
          value={selected || undefined}
          options={data.knowledge.map((item) => ({
            value: item.id,
            label: `${item.name}${item.enabled ? "" : "（已停用）"}`,
          }))}
          onChange={(id) => {
            selectedRef.current = id ?? "";
            setSelected(id ?? "");
            setDocuments([]);
            setResult(null);
          }}
        />
        <Button type="primary" onClick={() => openBase("new")}>
          新建知识库
        </Button>
        {base && (
          <>
            <Button onClick={() => openBase(base)}>编辑知识库</Button>
            <Button disabled={!!busy} onClick={() => void showGrants()}>
              知识库角色授权
            </Button>
            <Button disabled={!!busy} onClick={() => void loadDocuments()}>
              刷新文档
            </Button>
          </>
        )}
      </Space>
      {base ? (
        <>
          {base.description && <Typography.Paragraph>{base.description}</Typography.Paragraph>}
          <Alert
            type="info"
            showIcon
            title="知识库角色授权与文档授权共同生效"
            description="企业内可访问的文档仍要求知识库权限；受限文档还需要指定用户或角色。上传后自动生成索引，成功后才可检索。"
          />
          <Button
            type="primary"
            disabled={!base.enabled || !!busy}
            onClick={() => {
              uploadForm.resetFields();
              setReplacing(null);
              setUploading(true);
            }}
          >
            上传文档
          </Button>
          <Table<DocumentRow>
            rowKey="id"
            dataSource={documents}
            scroll={{ x: 1000 }}
            columns={[
              {
                title: "文档",
                render: (_, doc) => (
                  <Space orientation="vertical" size={0}>
                    <Typography.Text>{doc.title}</Typography.Text>
                    <Typography.Text type="secondary">
                      {doc.original_filename} · v{doc.current_version}
                    </Typography.Text>
                  </Space>
                ),
              },
              {
                title: "解析",
                render: (_, doc) => (
                  <Space orientation="vertical" size={0}>
                    <Tag>{statusLabels[doc.status] ?? doc.status}</Tag>
                    {doc.cleanup_pending && <Tag>文件清理中</Tag>}
                    {doc.last_error && (
                      <Typography.Text type="danger">{doc.last_error}</Typography.Text>
                    )}
                  </Space>
                ),
              },
              {
                title: "索引",
                render: (_, doc) => (
                  <Space orientation="vertical" size={0}>
                    <Tag>{statusLabels[doc.index_status ?? ""] ?? "未索引"}</Tag>
                    {doc.index_status === "running" && (
                      <Progress
                        size="small"
                        percent={
                          doc.index_chunk_count
                            ? Math.round(
                                (100 * (doc.index_completed_chunks ?? 0)) / doc.index_chunk_count,
                              )
                            : 0
                        }
                      />
                    )}
                    {doc.index_error && (
                      <Typography.Text type="danger">{doc.index_error}</Typography.Text>
                    )}
                  </Space>
                ),
              },
              {
                title: "文档权限",
                render: (_, doc) => (doc.access_level === "tenant" ? "知识库授权范围内" : "受限"),
              },
              {
                title: "操作",
                render: (_, doc) => (
                  <Space wrap>
                    <Button
                      disabled={
                        !!busy || !base.enabled || ["deleted", "processing"].includes(doc.status)
                      }
                      onClick={() => {
                        uploadForm.resetFields();
                        uploadForm.setFieldsValue({ title: doc.title });
                        setReplacing(doc);
                        setUploading(true);
                      }}
                    >
                      更新文档
                    </Button>
                    <Button
                      disabled={!!busy || doc.status === "deleted"}
                      onClick={() => void showGrants(doc)}
                    >
                      文档授权
                    </Button>
                    <Button
                      disabled={!!busy}
                      onClick={() =>
                        void action("knowledge-history", async () => {
                          setHistory({
                            document: doc,
                            jobs: await adminApi<IndexJob[]>(
                              `${path}/documents/${doc.id}/index-jobs`,
                            ),
                          });
                        })
                      }
                    >
                      索引记录
                    </Button>
                    <Button
                      disabled={
                        !!busy ||
                        doc.status !== "ready" ||
                        ["queued", "running"].includes(doc.index_status ?? "")
                      }
                      onClick={() =>
                        void perform(
                          "knowledge-index",
                          () =>
                            adminApi(
                              `${path}/documents/${doc.id}/index-jobs${doc.index_status === "failed" && doc.index_job_id ? `/${doc.index_job_id}/retry` : ""}`,
                              { method: "POST" },
                            ),
                          "索引任务已排队",
                        )
                      }
                    >
                      {doc.index_status === "failed" ? "重试索引" : "重建索引"}
                    </Button>
                    <Popconfirm
                      title="删除此文档及所有版本文件？"
                      description="立即停止检索并取消索引任务；文件随后自动清理。"
                      onConfirm={() =>
                        perform(
                          "knowledge-delete",
                          () => adminApi(`${path}/documents/${doc.id}`, { method: "DELETE" }),
                          "文档已删除",
                        )
                      }
                    >
                      <Button
                        danger
                        disabled={!!busy || ["deleted", "processing"].includes(doc.status)}
                      >
                        删除文档
                      </Button>
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
          <Card title="检索测试（管理员视角）">
            <Form<{ query: string }>
              layout="vertical"
              onFinish={(values) =>
                void action("knowledge-search", async () => {
                  setResult(
                    await adminApi(`${path}/search`, {
                      method: "POST",
                      body: JSON.stringify(values),
                    }),
                  );
                })
              }
            >
              <Form.Item name="query" label="问题" rules={[{ required: true, whitespace: true }]}>
                <Input.TextArea rows={2} maxLength={1000} />
              </Form.Item>
              <Button
                htmlType="submit"
                loading={busy === "knowledge-search"}
                disabled={!base.enabled}
              >
                检索
              </Button>
            </Form>
            {result &&
              (result.no_answer ? (
                <Alert type="info" showIcon title={result.message} />
              ) : (
                <Table<Source>
                  rowKey="citation_id"
                  dataSource={result.sources}
                  pagination={false}
                  columns={[
                    {
                      title: "来源",
                      render: (_, source) =>
                        `${source.document_title} · v${source.document_version}`,
                    },
                    { title: "相似度", render: (_, source) => source.score.toFixed(3) },
                    { title: "原文片段", dataIndex: "content" },
                  ]}
                />
              ))}
          </Card>
        </>
      ) : (
        <Alert type="info" showIcon title="选择或新建知识库，然后上传企业文档。" />
      )}
      <Modal
        title={editing === "new" ? "新建知识库" : "编辑知识库"}
        open={!!editing}
        onCancel={() => setEditing(null)}
        onOk={() => baseForm.submit()}
        confirmLoading={busy === "knowledge-save"}
        forceRender
      >
        <Form
          form={baseForm}
          layout="vertical"
          initialValues={{ enabled: true, description: "" }}
          onFinish={(values) => void saveBase(values)}
        >
          <Form.Item name="name" label="知识库名称" rules={[{ required: true, whitespace: true }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="description" label="知识库说明">
            <Input.TextArea maxLength={1000} />
          </Form.Item>
          <Form.Item name="enabled" label="启用知识库" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title={replacing ? `更新文档 · v${replacing.current_version + 1}` : "上传知识文档"}
        open={uploading}
        onCancel={() => setUploading(false)}
        onOk={() => uploadForm.submit()}
        confirmLoading={busy === "knowledge-upload"}
        forceRender
      >
        <Form
          form={uploadForm}
          layout="vertical"
          initialValues={{ access_level: "restricted", files: [] }}
          onFinish={async (values) => {
            const file = values.files[0]?.originFileObj;
            if (!file) return;
            const body = new FormData();
            body.set("title", values.title);
            if (replacing) body.set("expected_version", String(replacing.current_version));
            else body.set("access_level", values.access_level);
            body.set("file", file);
            if (
              await perform(
                "knowledge-upload",
                () =>
                  adminApi(`${path}/documents${replacing ? `/${replacing.id}/versions` : ""}`, {
                    method: "POST",
                    body,
                  }),
                "文档已上传",
              )
            )
              setUploading(false);
          }}
        >
          <Form.Item name="title" label="文档标题" rules={[{ required: true, whitespace: true }]}>
            <Input maxLength={100} />
          </Form.Item>
          {replacing && (
            <Alert
              type="info"
              showIcon
              title="保留文档授权，旧版本立即停止检索"
              description="新版本解析或索引失败时需重新上传或重试，不会自动使用旧内容回答。"
            />
          )}
          <Form.Item name="access_level" label="初始文档权限" hidden={!!replacing}>
            <Select
              options={[
                { value: "restricted", label: "受限（上传后指定用户或角色）" },
                { value: "tenant", label: "知识库授权范围内可访问" },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="files"
            label="文档文件"
            valuePropName="fileList"
            getValueFromEvent={(event: { fileList: UploadFile[] }) => event.fileList}
            rules={[{ type: "array", required: true, min: 1 }]}
            extra="PDF（需含文本）、DOCX、TXT 或 Markdown，单文件最多 20 MiB。"
          >
            <Upload accept=".pdf,.docx,.txt,.md,.markdown" beforeUpload={() => false} maxCount={1}>
              <Button>选择文档文件</Button>
            </Upload>
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title={`文档授权 · ${grantDocument?.title ?? ""}`}
        open={!!grantDocument}
        onCancel={() => setGrantDocument(null)}
        onOk={() => grantsForm.submit()}
        forceRender
        confirmLoading={busy === "knowledge-grant-save"}
      >
        <Form
          form={grantsForm}
          layout="vertical"
          onFinish={async (values) => {
            if (
              grantDocument &&
              (await perform(
                "knowledge-grant-save",
                () =>
                  adminApi(`${path}/documents/${grantDocument.id}/grants`, {
                    method: "PUT",
                    body: JSON.stringify(values),
                  }),
                "文档授权已保存",
              ))
            )
              setGrantDocument(null);
          }}
        >
          <Form.Item name="access_level" label="文档访问范围">
            <Select
              options={[
                { value: "restricted", label: "受限（指定用户或角色）" },
                { value: "tenant", label: "知识库授权范围内" },
              ]}
            />
          </Form.Item>
          <Form.Item name="user_ids" label="授权用户">
            <Select
              mode="multiple"
              options={users.map((user) => ({
                value: user.id,
                label: `${user.display_name} (${user.username})`,
                disabled: !user.enabled,
              }))}
            />
          </Form.Item>
          <Form.Item name="role_ids" label="授权角色">
            <Select
              mode="multiple"
              options={roles.map((role) => ({
                value: role.id,
                label: role.name,
                disabled: !role.enabled,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="知识库角色授权"
        open={baseGrants !== null}
        onCancel={() => setBaseGrants(null)}
        onOk={async () => {
          if (
            await action(
              "knowledge-base-grants",
              () =>
                adminApi(`${path}/roles`, {
                  method: "PUT",
                  body: JSON.stringify({ role_ids: baseGrants }),
                }),
              "知识库授权已保存",
            )
          )
            setBaseGrants(null);
        }}
        confirmLoading={busy === "knowledge-base-grants"}
      >
        <Typography.Paragraph>
          选择允许使用本知识库的角色。受限文档仍需文档授权；其他 Agent 和工具授权继续生效。
        </Typography.Paragraph>
        <Select
          aria-label="知识库授权角色"
          mode="multiple"
          style={{ width: "100%" }}
          value={baseGrants ?? []}
          onChange={setBaseGrants}
          options={roles.map((role) => ({
            value: role.id,
            label: role.name,
            disabled: !role.enabled,
          }))}
        />
      </Modal>
      <Drawer
        title={`索引记录 · ${history?.document.title ?? ""}`}
        open={!!history}
        onClose={() => setHistory(null)}
        size="large"
      >
        <Table<IndexJob>
          rowKey="id"
          dataSource={history?.jobs}
          columns={[
            { title: "文档版本", dataIndex: "document_version" },
            { title: "状态", render: (_, job) => statusLabels[job.status] ?? job.status },
            { title: "进度", render: (_, job) => `${job.completed_chunks}/${job.chunk_count}` },
            { title: "模型", dataIndex: "model" },
            { title: "错误", dataIndex: "error_message" },
          ]}
        />
      </Drawer>
    </Flex>
  );
}
