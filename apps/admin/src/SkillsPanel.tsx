import { useState } from "react";
import {
  Alert,
  Button,
  Card,
  Empty,
  Col,
  Drawer,
  Flex,
  Form,
  Input,
  Row,
  Segmented,
  Spin,
  Select,
  Space,
  Tabs,
  Tooltip,
  Typography,
  Upload,
} from "antd";
import { HelpCircle, Inbox, Package, Plus, Wrench } from "lucide-react";
import { adminApi } from "./api";
import { useAdminPage, useResourceQuery } from "./pagination";
import { ResourcePager, ResourceStatus } from "./ResourceListParts";
import { readRefs } from "./catalog";
import type { PanelProps, Skill, SkillRevision, SkillVersion } from "./catalog";
import { DifyResourceSelector, type ResourceSelectorItem } from "./ResourceSelector";

export function SkillsPanel({ data, busy, action, read }: PanelProps) {
  const [uploading, setUploading] = useState<Skill | "new" | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const query = useResourceQuery("skills");
  const status = ["enabled", "disabled"].includes(query.read("status"))
    ? query.read("status")
    : "all";
  const {
    result,
    loading: pageLoading,
    error,
  } = useAdminPage<Skill>(
    "/skills",
    {
      page: query.page,
      page_size: query.pageSize,
      keyword: query.keyword,
      enabled: status === "all" ? undefined : status === "enabled",
    },
    data,
  );
  const [preview, setPreview] = useState<{
    skill: Skill;
    versions: SkillRevision[];
    selected: SkillVersion;
  } | null>(null);
  const [form] = Form.useForm<{ tools: string[] }>();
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
    await read(`skill-preview-${skill.id}`, async () => {
      const [versions, selected] = await Promise.all([
        adminApi<SkillRevision[]>(`/skills/${skill.id}/versions`),
        adminApi<SkillVersion>(`/skills/${skill.id}/versions/${skill.current_version}`),
      ]);
      setPreview({ skill, versions, selected });
    });
  }
  return (
    <>
      <div className="eap-resource-list">
        <div className="eap-resource-toolbar">
          <Segmented
            value={status}
            onChange={(value) =>
              query.update({ status: value === "all" ? undefined : String(value) }, true)
            }
            options={[
              { value: "all", label: `全部 ${data.skills.length}` },
              { value: "enabled", label: "已启用" },
              { value: "disabled", label: "已停用" },
            ]}
          />
          <Input.Search
            key={query.keyword}
            defaultValue={query.keyword}
            maxLength={200}
            allowClear
            aria-label="搜索 Skill"
            placeholder="搜索技能包名称或说明..."
            onSearch={(value) => query.update({ q: value.trim() }, true)}
          />
          <Button
            className="eap-resource-create"
            type="primary"
            icon={<Plus size={14} />}
            onClick={() => setUploading("new")}
          >
            上传 Skill ZIP
          </Button>
        </div>
        {error && <Alert type="error" showIcon title={error} />}
        <Spin spinning={pageLoading}>
          <Row gutter={[16, 16]}>
            {result.items.map((row) => (
              <Col key={row.id} xs={24} lg={12} xl={8} xxl={6}>
                <Card
                  role="article"
                  aria-label={row.name}
                  className="eap-resource-card eap-compact-card"
                >
                  <div className="eap-resource-card-head">
                    <span className="eap-resource-icon is-green">
                      <Package size={18} />
                    </span>
                    <div className="eap-resource-title">
                      <Typography.Text strong ellipsis={{ tooltip: row.name }}>
                        {row.name}
                      </Typography.Text>
                      <Typography.Paragraph
                        type="secondary"
                        className="eap-card-desc"
                        ellipsis={{ rows: 2, tooltip: row.description }}
                      >
                        {row.description || "暂无说明"}
                      </Typography.Paragraph>
                    </div>
                    <ResourceStatus
                      enabled={row.enabled}
                      name={row.name}
                      disabled={!!busy}
                      onChange={(enabled) =>
                        void action(`skill-${row.id}`, () =>
                          adminApi(`/skills/${row.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({ enabled }),
                          }),
                        )
                      }
                    />
                  </div>
                  <div className="eap-resource-card-foot">
                    <span className="eap-compact-sub">
                      <Typography.Text
                        className="eap-resource-source"
                        ellipsis={{ tooltip: row.id }}
                      >
                        {row.id}
                      </Typography.Text>
                      {row.current_version > 1 && (
                        <span className="eap-tool-version">v{row.current_version}</span>
                      )}
                    </span>
                    <Space size={4}>
                      <Button
                        size="small"
                        type="text"
                        loading={busy === `skill-preview-${row.id}`}
                        disabled={!!busy}
                        onClick={() => void show(row)}
                      >
                        文档与版本
                      </Button>
                      <Button size="small" type="text" onClick={() => setUploading(row)}>
                        上传新版
                      </Button>
                    </Space>
                  </div>
                </Card>
              </Col>
            ))}
          </Row>
          {!result.items.length && !pageLoading && !error && (
            <Empty description="没有匹配的 Skill" />
          )}
        </Spin>
        <ResourcePager
          result={result}
          label="Skill"
          loading={pageLoading}
          onChange={(page, size) =>
            query.update({ page: size === query.pageSize ? page : 1, size })
          }
        />
      </div>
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
                void read("skill-version", async () => {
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
