import { useState } from "react";
import {
  Button,
  Col,
  Drawer,
  Flex,
  Form,
  Input,
  Pagination,
  Row,
  Select,
  Space,
  Switch,
  Tabs,
  Tooltip,
  Typography,
  Upload,
} from "antd";
import { HelpCircle, Inbox, Package, Plus, Wrench } from "lucide-react";
import { adminApi } from "./api";
import { readRefs } from "./catalog";
import type { PanelProps, Skill, SkillRevision, SkillVersion } from "./catalog";
import { DifyResourceSelector, type ResourceSelectorItem } from "./ResourceSelector";

export function SkillsPanel({ data, busy, action }: PanelProps) {
  const [uploading, setUploading] = useState<Skill | "new" | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [preview, setPreview] = useState<{
    skill: Skill;
    versions: SkillRevision[];
    selected: SkillVersion;
  } | null>(null);
  const [form] = Form.useForm<{ tools: string[] }>();
  const pageCount = Math.max(1, Math.ceil(data.skills.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pagedSkills = data.skills.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const serverNameMap = new Map(data.mcp.map((s) => [s.id, s.display_name]));
  const toolSelectorItems: ResourceSelectorItem[] = data.tools
    .filter(
      (t) => t.enabled && t.current_version !== null && t.current_version === t.observed_version,
    )
    .map((t) => {
      const ver = t.current_version!;
      const isBuiltin = t.source === "builtin";
      const serverName = t.server_id ? (serverNameMap.get(t.server_id) ?? "MCP 服务") : "MCP 服务";
      return {
        value: `${t.id}@${ver}`,
        id: t.id,
        title: t.display_name,
        optionLabel: `${t.display_name} · v${ver}`,
        groupKey: isBuiltin ? "builtin" : `mcp:${t.server_id ?? "default"}`,
        groupTitle: isBuiltin ? "内置工具 (Built-in)" : `MCP · ${serverName}`,
        groupBadge: isBuiltin ? "系统内置" : "远程协议",
        versionBadge: `v${ver}`,
        badges: [{ text: isBuiltin ? "内置" : serverName, tone: isBuiltin ? "blue" : "purple" }],
        description: `工具函数名：${t.name}`,
        icon: (
          <span
            style={{
              width: 20,
              height: 20,
              borderRadius: 5,
              background: isBuiltin ? "#eff4ff" : "#f4f3ff",
              color: isBuiltin ? "#155eef" : "#5925dc",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Wrench size={12} />
          </span>
        ),
      };
    });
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
        <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
          <Space size={6} align="center">
            <Typography.Text strong style={{ fontSize: 14 }}>
              Skills 技能包 ({data.skills.length})
            </Typography.Text>
            <Tooltip title="上传包含 SKILL.md 与参考资料的 ZIP 技能包，Agent 可在运行时按需读取SOP与参考模板。">
              <span className="eap-help-icon">
                <HelpCircle size={14} />
              </span>
            </Tooltip>
          </Space>
          <Button type="primary" icon={<Plus size={14} />} onClick={() => setUploading("new")}>
            上传 Skill ZIP
          </Button>
        </Flex>
        <Row gutter={[14, 14]}>
          {currentPage === 1 && (
            <Col xs={24} sm={12} lg={8}>
              <div className="eap-dify-create-card" onClick={() => setUploading("new")}>
                <div>
                  <Space size={10} align="start">
                    <span
                      className="eap-agent-avatar"
                      style={{
                        width: 34,
                        height: 34,
                        background: "#ecfdf3",
                        color: "#027a48",
                      }}
                    >
                      <Plus size={17} />
                    </span>
                    <div>
                      <Typography.Text strong style={{ display: "block", fontSize: 14 }}>
                        上传 Skill ZIP
                      </Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        导入包含 SKILL.md 与参考资料的技能包供 Agent 调用
                      </Typography.Text>
                    </div>
                  </Space>
                </div>
                <Space
                  wrap
                  size={[6, 6]}
                  style={{ paddingTop: 10, borderTop: "1px dashed #e4e7ec" }}
                >
                  <span className="eap-meta-pill">SKILL.md</span>
                  <span className="eap-meta-pill">版本化归档</span>
                </Space>
              </div>
            </Col>
          )}
          {pagedSkills.map((row) => (
            <Col key={row.id} xs={24} sm={12} lg={8}>
              <div role="row" className="eap-dify-card">
                <div>
                  <Flex justify="space-between" align="flex-start" gap={8}>
                    <Space size={10} align="start">
                      <span
                        className="eap-agent-avatar"
                        style={{
                          width: 34,
                          height: 34,
                          background: "#ecfdf3",
                          color: "#027a48",
                        }}
                      >
                        <Package size={17} />
                      </span>
                      <div>
                        <Typography.Text strong style={{ display: "block", fontSize: 14 }}>
                          {row.name}
                        </Typography.Text>
                        <span className="eap-meta-pill" style={{ marginTop: 2 }}>
                          v{row.current_version}
                        </span>
                      </div>
                    </Space>
                    <Switch
                      size="small"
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
                  </Flex>
                  <Typography.Paragraph
                    type="secondary"
                    ellipsis={{ rows: 2 }}
                    style={{ fontSize: 12.5, marginTop: 10, marginBottom: 12 }}
                  >
                    {row.description || "无描述"}
                  </Typography.Paragraph>
                </div>
                <Flex
                  justify="space-between"
                  align="center"
                  style={{ paddingTop: 10, borderTop: "1px solid #f2f4f7" }}
                >
                  <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                    {row.id}
                  </Typography.Text>
                  <Space size={6}>
                    <Button size="small" disabled={!!busy} onClick={() => void show(row)}>
                      文档与版本
                    </Button>
                    <Button size="small" onClick={() => setUploading(row)}>
                      上传新版本
                    </Button>
                  </Space>
                </Flex>
              </div>
            </Col>
          ))}
        </Row>
        <Flex justify="flex-end">
          <Pagination
            current={currentPage}
            pageSize={pageSize}
            total={data.skills.length}
            showSizeChanger
            pageSizeOptions={[10, 20, 50]}
            showTotal={(total) => `共 ${total} 条`}
            onChange={(nextPage, nextPageSize) => {
              if (nextPageSize !== pageSize) {
                setPage(1);
                setPageSize(nextPageSize);
              } else {
                setPage(nextPage);
              }
            }}
          />
        </Flex>
      </Flex>
      <Drawer
        title={
          <Space size={8}>
            <span
              className="eap-agent-avatar"
              style={{ width: 28, height: 28, background: "#ecfdf3", color: "#027a48" }}
            >
              <Package size={15} />
            </span>
            <span>{uploading === "new" ? "上传 Skill" : `${uploading?.name ?? ""} · 新版本`}</span>
          </Space>
        }
        open={!!uploading}
        onClose={closeUpload}
        size="large"
        destroyOnHidden
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={closeUpload}>取消</Button>
            <Button type="primary" loading={busy === "skill-upload"} onClick={() => form.submit()}>
              确定
            </Button>
          </Flex>
        }
      >
        <Form
          key={uploading === "new" ? "new" : uploading?.id}
          name="skill-upload"
          form={form}
          layout="vertical"
          initialValues={{ tools: [] }}
          onFinish={(values) => void upload(values)}
        >
          <div className="eap-config-section">
            <Form.Item
              label={
                <Space size={5}>
                  <span>Skill ZIP</span>
                  <Tooltip title="包含 SKILL.md 和 UTF-8 参考资料。若有顶层目录，目录名须与 SKILL.md 的 name 一致。ZIP ≤ 768 KiB，解压后合计 ≤ 256 KiB。">
                    <span className="eap-help-icon">
                      <HelpCircle size={13.5} />
                    </span>
                  </Tooltip>
                </Space>
              }
              required
              validateStatus={fileError ? "error" : ""}
              help={fileError || undefined}
            >
              <Upload.Dragger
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
                <p style={{ marginBottom: 6, color: "#027a48" }}>
                  <Inbox size={26} />
                </p>
                <Typography.Text strong style={{ display: "block", fontSize: 13 }}>
                  拖拽 Skill ZIP 至此，或点击选择文件
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  需包含 SKILL.md 与 UTF-8 参考资料（ZIP ≤ 768 KiB）
                </Typography.Text>
              </Upload.Dragger>
            </Form.Item>
            <Form.Item name="tools" label="引用工具与版本" style={{ marginBottom: 0 }}>
              <DifyResourceSelector
                ariaLabel="引用工具与版本"
                placeholder="选择该 Skill 配套使用的工具与版本"
                emptyHint="暂未选择配套工具"
                items={toolSelectorItems}
              />
            </Form.Item>
          </div>
        </Form>
      </Drawer>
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
