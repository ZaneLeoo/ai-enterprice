import { useState } from "react";
import {
  Button,
  Drawer,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Upload,
} from "antd";
import { adminApi } from "./api";
import { bindingOptions, readRefs } from "./catalog";
import type { PanelProps, Skill, SkillRevision, SkillVersion } from "./catalog";

export function SkillsPanel({ data, loading, busy, action }: PanelProps) {
  const [uploading, setUploading] = useState<Skill | "new" | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [preview, setPreview] = useState<{
    skill: Skill;
    versions: SkillRevision[];
    selected: SkillVersion;
  } | null>(null);
  const [form] = Form.useForm<{ tools: string[] }>();
  function closeUpload() {
    setUploading(null);
    setFile(null);
    setFileError("");
    form.resetFields();
  }
  async function upload(values: { tools: string[] }) {
    if (!file) {
      setFileError("请选择 Skill ZIP");
      return;
    }
    const body = new FormData();
    body.append("file", file);
    body.append("tools", JSON.stringify(readRefs(values.tools)));
    const target = uploading && uploading !== "new" ? `/${uploading.id}/versions` : "";
    if (
      await action(
        "skill-upload",
        () => adminApi(`/skills${target}`, { method: "POST", body }),
        "Skill 版本已保存",
      )
    )
      closeUpload();
  }
  async function show(skill: Skill) {
    await action("skill-preview", async () => {
      const [versions, selected] = await Promise.all([
        adminApi<SkillRevision[]>(`/skills/${skill.id}/versions`),
        adminApi<SkillVersion>(`/skills/${skill.id}/versions/${skill.current_version}`),
      ]);
      setPreview({ skill, versions, selected });
    });
  }
  return (
    <>
      <Flex vertical gap="middle">
        <Button type="primary" onClick={() => setUploading("new")}>
          上传 Skill ZIP
        </Button>
        <Table<Skill>
          rowKey="id"
          loading={loading}
          dataSource={data.skills}
          columns={[
            { title: "名称", dataIndex: "name" },
            { title: "说明", dataIndex: "description" },
            { title: "当前版本", dataIndex: "current_version" },
            {
              title: "启用",
              render: (_, row) => (
                <Switch
                  checked={row.enabled}
                  disabled={!!busy}
                  aria-label={`启用 ${row.name}`}
                  onChange={(enabled) =>
                    void action(`skill-${row.id}`, () =>
                      adminApi(`/skills/${row.id}`, {
                        method: "PATCH",
                        body: JSON.stringify({ enabled }),
                      }),
                    )
                  }
                />
              ),
            },
            {
              title: "操作",
              render: (_, row) => (
                <Space>
                  <Button disabled={!!busy} onClick={() => void show(row)}>
                    文档与版本
                  </Button>
                  <Button onClick={() => setUploading(row)}>上传新版本</Button>
                </Space>
              ),
            },
          ]}
        />
      </Flex>
      <Modal
        title={uploading === "new" ? "上传 Skill" : `${uploading?.name ?? ""} · 新版本`}
        open={!!uploading}
        onCancel={closeUpload}
        onOk={() => form.submit()}
        confirmLoading={busy === "skill-upload"}
        forceRender
      >
        <Form
          name="skill-upload"
          form={form}
          layout="vertical"
          initialValues={{ tools: [] }}
          onFinish={(values) => void upload(values)}
        >
          <Form.Item
            label="Skill ZIP"
            required
            validateStatus={fileError ? "error" : ""}
            help={fileError || undefined}
            extra="包含 SKILL.md 和 UTF-8 参考资料。若有顶层目录，目录名须与 SKILL.md 的 name 一致。ZIP ≤ 768 KiB，解压后合计 ≤ 256 KiB。"
          >
            <Upload
              accept=".zip"
              maxCount={1}
              fileList={file ? [{ uid: "skill", name: file.name, status: "done" }] : []}
              beforeUpload={(raw) => {
                setFile(raw);
                setFileError("");
                return false;
              }}
              onRemove={() => {
                setFile(null);
                return true;
              }}
            >
              <Button>选择文件</Button>
            </Upload>
          </Form.Item>
          <Form.Item
            name="tools"
            label="引用工具与版本"
            extra="Skill 只声明依赖，不会自动扩展 Agent 的工具权限。"
          >
            <Select
              aria-label="引用工具与版本"
              mode="multiple"
              showSearch
              optionFilterProp="label"
              options={bindingOptions(
                data.tools
                  .filter(
                    (t) =>
                      t.enabled &&
                      t.current_version !== null &&
                      t.current_version === t.observed_version,
                  )
                  .map((t) => ({ id: t.id, label: t.display_name, version: t.current_version! })),
              )}
            />
          </Form.Item>
        </Form>
      </Modal>
      <Drawer
        title={`${preview?.skill.name ?? ""} · 文档与版本`}
        open={!!preview}
        onClose={() => setPreview(null)}
        size="large"
      >
        {preview && (
          <Flex vertical gap="middle">
            <Select
              aria-label="Skill 版本"
              value={preview.selected.version}
              disabled={!!busy}
              options={preview.versions.map((v) => ({
                value: v.version,
                label: `v${v.version} · ${v.description}`,
              }))}
              onChange={(version) =>
                void action("skill-version", async () => {
                  const selected = await adminApi<SkillVersion>(
                    `/skills/${preview.skill.id}/versions/${version}`,
                  );
                  setPreview({ ...preview, selected });
                })
              }
            />
            <Input.TextArea
              aria-label="Skill 工具引用"
              readOnly
              autoSize
              value={JSON.stringify(preview.selected.tools, null, 2)}
            />
            <Tabs
              key={preview.selected.version}
              items={Object.entries(preview.selected.documents).map(([path, content]) => ({
                key: path,
                label: path,
                children: (
                  <Input.TextArea
                    aria-label={path}
                    readOnly
                    autoSize={{ minRows: 12, maxRows: 28 }}
                    value={content}
                  />
                ),
              }))}
            />
          </Flex>
        )}
      </Drawer>
    </>
  );
}
