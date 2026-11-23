import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Divider,
  Drawer,
  Flex,
  Row,
  Segmented,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
  message,
} from "antd";
import {
  Check,
  Eye,
  FileSpreadsheet,
  FileText,
  Layers,
  Presentation,
  Sparkles,
} from "lucide-react";
import { adminApi, describeError } from "./api";
import type {
  OfficeTemplateCatalogResponse,
  OfficeTemplateFormat,
  OfficeTemplateStyleId,
  OfficeTemplateStyleView,
} from "./catalog";

type FormatFilter = "all" | OfficeTemplateFormat;

const FORMAT_OPTIONS: { label: string; value: FormatFilter }[] = [
  { label: "全部格式", value: "all" },
  { label: "PPT 演示", value: "pptx" },
  { label: "Word 文档", value: "docx" },
  { label: "Excel 表格", value: "xlsx" },
];

function FormatIcon({ format, size = 14 }: { format: OfficeTemplateFormat; size?: number }) {
  if (format === "pptx") return <Presentation size={size} />;
  if (format === "docx") return <FileText size={size} />;
  return <FileSpreadsheet size={size} />;
}

/** 根据预置色板实时渲染缩略版式示意图，帮助管理员直观区分三种风格。 */
function StyleVisualPreview({
  style,
  format,
}: {
  style: OfficeTemplateStyleView;
  format: FormatFilter;
}) {
  const { palette } = style;
  const effectiveFormat: OfficeTemplateFormat = format === "all" ? "pptx" : format;

  if (effectiveFormat === "docx") {
    return (
      <div
        aria-label={`${style.name} Word 版式示意图`}
        style={{
          height: 144,
          borderRadius: 10,
          background: "#ffffff",
          border: `1px solid ${palette.border}`,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 8,
          overflow: "hidden",
        }}
      >
        <div style={{ height: 4, width: "100%", borderRadius: 2, background: palette.primary }} />
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ width: "58%", height: 9, borderRadius: 3, background: palette.ink }} />
          <div style={{ width: "22%", height: 6, borderRadius: 2, background: palette.border }} />
        </div>
        <div
          style={{
            borderRadius: 6,
            background: palette.surface,
            borderLeft: `3px solid ${palette.primary}`,
            padding: "6px 8px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div style={{ width: "42%", height: 6, borderRadius: 2, background: palette.primary }} />
          <div
            style={{
              width: "86%",
              height: 5,
              borderRadius: 2,
              background: palette.muted,
              opacity: 0.45,
            }}
          />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 3, marginTop: "auto" }}>
          <div
            style={{ height: 14, borderRadius: 3, background: palette.primary, opacity: 0.92 }}
          />
          <div style={{ height: 11, borderRadius: 2, background: palette.surface }} />
          <div
            style={{
              height: 11,
              borderRadius: 2,
              background: "#ffffff",
              border: `1px solid ${palette.border}`,
            }}
          />
        </div>
      </div>
    );
  }

  if (effectiveFormat === "xlsx") {
    return (
      <div
        aria-label={`${style.name} Excel 版式示意图`}
        style={{
          height: 144,
          borderRadius: 10,
          background: "#ffffff",
          border: `1px solid ${palette.border}`,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 6,
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ width: "48%", height: 8, borderRadius: 3, background: palette.primary }} />
          <div
            style={{
              width: "24%",
              height: 6,
              borderRadius: 2,
              background: palette.surface,
              border: `1px solid ${palette.border}`,
            }}
          />
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1.4fr 1fr 1fr 1fr",
            gap: 2,
            borderRadius: 4,
            overflow: "hidden",
            border: `1px solid ${palette.border}`,
            flex: 1,
          }}
        >
          {[0, 1, 2, 3].map((col) => (
            <div key={`h-${col}`} style={{ background: palette.primary, minHeight: 20 }} />
          ))}
          {[0, 1, 2].flatMap((row) =>
            [0, 1, 2, 3].map((col) => (
              <div
                key={`r-${row}-${col}`}
                style={{
                  background: row % 2 === 1 ? palette.surface : "#ffffff",
                  borderTop: `1px solid ${palette.border}`,
                  display: "flex",
                  alignItems: "center",
                  paddingInline: 6,
                }}
              >
                <div
                  style={{
                    height: 5,
                    width: col === 0 ? "75%" : "52%",
                    borderRadius: 2,
                    background: col === 3 ? palette.accent : palette.muted,
                    opacity: col === 3 ? 0.75 : 0.35,
                  }}
                />
              </div>
            )),
          )}
        </div>
      </div>
    );
  }

  // PPT 16:9 widescreen preview
  return (
    <div
      aria-label={`${style.name} PPT 版式示意图`}
      style={{
        height: 144,
        borderRadius: 10,
        background: "#ffffff",
        border: `1px solid ${palette.border}`,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div style={{ height: 5, background: palette.primary }} />
      <div
        style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8, flex: 1 }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ width: "54%", height: 9, borderRadius: 3, background: palette.ink }} />
          <div style={{ width: 22, height: 6, borderRadius: 99, background: palette.accent }} />
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
          {palette.chart_colors.slice(0, 3).map((hex, index) => (
            <div
              key={`${style.id}-kpi-${index}`}
              style={{
                borderRadius: 6,
                background: palette.surface,
                border: `1px solid ${palette.border}`,
                padding: "6px 7px",
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              <div style={{ width: 18, height: 3, borderRadius: 2, background: hex }} />
              <div
                style={{
                  width: "68%",
                  height: 8,
                  borderRadius: 2,
                  background: palette.ink,
                  opacity: 0.85,
                }}
              />
              <div
                style={{
                  width: "48%",
                  height: 4,
                  borderRadius: 2,
                  background: palette.muted,
                  opacity: 0.45,
                }}
              />
            </div>
          ))}
        </div>
        <div
          style={{
            marginTop: "auto",
            display: "flex",
            alignItems: "flex-end",
            gap: 5,
            height: 34,
            padding: "4px 6px",
            borderRadius: 6,
            background: palette.surface,
          }}
        >
          {[45, 72, 58, 92, 66].map((pct, index) => (
            <div
              key={`${style.id}-bar-${index}`}
              style={{
                flex: 1,
                height: `${pct}%`,
                borderRadius: "3px 3px 0 0",
                background: palette.chart_colors[index % palette.chart_colors.length],
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

export function OfficeTemplatesPanel() {
  const [catalog, setCatalog] = useState<OfficeTemplateCatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingStyleId, setSavingStyleId] = useState<OfficeTemplateStyleId | null>(null);
  const [error, setError] = useState("");
  const [formatFilter, setFormatFilter] = useState<FormatFilter>("all");
  const [selectedStyle, setSelectedStyle] = useState<OfficeTemplateStyleView | null>(null);
  const [messageApi, contextHolder] = message.useMessage();

  useEffect(() => {
    let active = true;
    adminApi<OfficeTemplateCatalogResponse>("/office-templates")
      .then((response) => {
        if (!active) return;
        setCatalog(response);
        setSelectedStyle((prev) =>
          prev ? (response.styles.find((item) => item.id === prev.id) ?? null) : null,
        );
        setError("");
      })
      .catch((failure: unknown) => {
        if (!active) return;
        setError(describeError(failure));
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSetDefault(styleId: OfficeTemplateStyleId) {
    if (savingStyleId) return;
    setSavingStyleId(styleId);
    try {
      const updated = await adminApi<OfficeTemplateCatalogResponse>("/office-templates/default", {
        method: "PUT",
        body: JSON.stringify({ default_style: styleId }),
      });
      setCatalog(updated);
      setSelectedStyle((prev) =>
        prev ? (updated.styles.find((item) => item.id === prev.id) ?? null) : null,
      );
      const active = updated.styles.find((item) => item.id === updated.default_style);
      messageApi.success(`已将默认办公模板风格切换为「${active?.name ?? styleId}」`);
    } catch (failure) {
      messageApi.error(describeError(failure));
    } finally {
      setSavingStyleId(null);
    }
  }

  const activeStyle = catalog?.styles.find((item) => item.is_default) ?? null;

  return (
    <Flex vertical gap={16}>
      {contextHolder}

      <Alert
        type="info"
        showIcon
        title="内置企业办公模板与精修排版套件（PPT / Word / Excel）"
        description="沙箱已内置 3 套中文办公模板风格及 eap_office_kit 版式助手。生成文件时默认应用下方选定的全局风格，用户也可在对话中按需指定其他风格；当前阶段暂不支持上传自定义 .docx / .pptx 母版文件。"
      />

      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <Segmented
          aria-label="按文档格式预览模板"
          options={FORMAT_OPTIONS}
          value={formatFilter}
          onChange={(value) => setFormatFilter(value as FormatFilter)}
        />
        {activeStyle && (
          <Space size={8}>
            <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
              当前工作空间默认风格：
            </Typography.Text>
            <Tag color="blue" style={{ marginInlineEnd: 0, fontWeight: 500 }}>
              <span
                style={{
                  display: "inline-block",
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: activeStyle.palette.primary,
                  marginRight: 6,
                }}
              />
              {activeStyle.name}
            </Tag>
          </Space>
        )}
      </Flex>

      {error && <Alert type="error" showIcon title={error} />}

      {loading && !catalog ? (
        <Row gutter={[16, 16]}>
          {[0, 1, 2].map((index) => (
            <Col key={index} xs={24} lg={8}>
              <Card>
                <Skeleton active paragraph={{ rows: 5 }} />
              </Card>
            </Col>
          ))}
        </Row>
      ) : (
        <Row gutter={[16, 16]}>
          {(catalog?.styles ?? []).map((style) => {
            const visibleFormats =
              formatFilter === "all"
                ? style.formats
                : style.formats.filter((fmt) => fmt.format === formatFilter);
            const isSaving = savingStyleId === style.id;
            return (
              <Col key={style.id} xs={24} lg={8}>
                <Card
                  data-testid={`office-template-card-${style.id}`}
                  styles={{
                    body: { display: "flex", flexDirection: "column", gap: 12, height: "100%" },
                  }}
                  style={{
                    height: "100%",
                    borderColor: style.is_default ? "#1952e6" : undefined,
                    boxShadow: style.is_default ? "0 0 0 1px rgba(25, 82, 230, 0.12)" : undefined,
                  }}
                >
                  <StyleVisualPreview style={style} format={formatFilter} />

                  <Flex justify="space-between" align="flex-start" gap={8}>
                    <div>
                      <Space size={6} align="center">
                        <Typography.Title level={5} style={{ margin: 0, fontSize: 15.5 }}>
                          {style.name}
                        </Typography.Title>
                        {style.is_default && (
                          <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                            当前默认
                          </Tag>
                        )}
                      </Space>
                      <Typography.Text
                        type="secondary"
                        style={{ display: "block", fontSize: 12, marginTop: 2 }}
                      >
                        {style.tagline}
                      </Typography.Text>
                    </div>
                  </Flex>

                  <Typography.Paragraph
                    type="secondary"
                    style={{ marginBottom: 0, fontSize: 12.5, lineHeight: 1.6 }}
                  >
                    {style.description}
                  </Typography.Paragraph>

                  {/* Palette swatch row */}
                  <div>
                    <Typography.Text
                      type="secondary"
                      style={{ display: "block", fontSize: 11.5, marginBottom: 6 }}
                    >
                      核心色板与图表序列
                    </Typography.Text>
                    <Space size={6} wrap>
                      {(
                        [
                          ["主色", style.palette.primary],
                          ["强调色", style.palette.accent],
                          ["正文墨色", style.palette.ink],
                          ["卡片底色", style.palette.surface],
                        ] as const
                      ).map(([label, hex]) => (
                        <Tooltip key={`${style.id}-${label}`} title={`${label} ${hex}`}>
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              padding: "2px 7px",
                              borderRadius: 999,
                              border: "1px solid #eaecf0",
                              background: "#ffffff",
                              fontSize: 11,
                            }}
                          >
                            <span
                              style={{
                                width: 10,
                                height: 10,
                                borderRadius: "50%",
                                background: hex,
                                border: "1px solid rgba(15,23,42,0.12)",
                              }}
                            />
                            <span style={{ fontFamily: "monospace" }}>{hex}</span>
                          </span>
                        </Tooltip>
                      ))}
                    </Space>
                  </div>

                  {/* Format highlights */}
                  <Flex vertical gap={6}>
                    {visibleFormats.map((fmt) => (
                      <div
                        key={`${style.id}-${fmt.format}`}
                        style={{
                          padding: "7px 10px",
                          borderRadius: 8,
                          background: "#f9fafb",
                          border: "1px solid #f0f2f5",
                        }}
                      >
                        <Space size={6} align="center">
                          <FormatIcon format={fmt.format} size={13} />
                          <Typography.Text strong style={{ fontSize: 12 }}>
                            {fmt.format_label}
                          </Typography.Text>
                        </Space>
                        <Typography.Text
                          type="secondary"
                          style={{ display: "block", fontSize: 11.5, marginTop: 2 }}
                        >
                          {fmt.page_spec}
                        </Typography.Text>
                      </div>
                    ))}
                  </Flex>

                  <Space size={[4, 4]} wrap>
                    {style.suitable_for.map((scene) => (
                      <Tag key={scene} style={{ marginInlineEnd: 0, fontSize: 11 }}>
                        {scene}
                      </Tag>
                    ))}
                  </Space>

                  <Flex gap={8} style={{ marginTop: "auto", paddingTop: 4 }}>
                    <Button
                      icon={<Eye size={14} />}
                      onClick={() => setSelectedStyle(style)}
                      style={{ flex: 1 }}
                    >
                      查看模板详情
                    </Button>
                    <Button
                      type={style.is_default ? "default" : "primary"}
                      disabled={Boolean(style.is_default)}
                      loading={isSaving}
                      icon={style.is_default ? <Check size={14} /> : <Sparkles size={14} />}
                      onClick={() => void handleSetDefault(style.id as OfficeTemplateStyleId)}
                      style={{ flex: 1 }}
                    >
                      {style.is_default ? "已是默认风格" : "设为默认风格"}
                    </Button>
                  </Flex>
                </Card>
              </Col>
            );
          })}
        </Row>
      )}

      <Drawer
        title={
          selectedStyle ? (
            <Space size={8} align="center">
              <span>{selectedStyle.name}</span>
              {selectedStyle.is_default && <Tag color="blue">当前默认</Tag>}
            </Space>
          ) : (
            "模板详情"
          )
        }
        open={selectedStyle !== null}
        onClose={() => setSelectedStyle(null)}
        size="large"
        extra={
          selectedStyle && (
            <Button
              type={selectedStyle.is_default ? "default" : "primary"}
              disabled={Boolean(selectedStyle.is_default)}
              loading={savingStyleId === selectedStyle.id}
              onClick={() => void handleSetDefault(selectedStyle.id as OfficeTemplateStyleId)}
            >
              {selectedStyle.is_default ? "已是默认风格" : "设为默认风格"}
            </Button>
          )
        }
      >
        {selectedStyle && (
          <Flex vertical gap={18}>
            <Row gutter={[12, 12]}>
              {(["pptx", "docx", "xlsx"] as const).map((fmt) => (
                <Col key={fmt} xs={24} sm={8}>
                  <Typography.Text
                    type="secondary"
                    style={{ display: "block", fontSize: 11.5, marginBottom: 6 }}
                  >
                    {fmt === "pptx" ? "PPT 演示" : fmt === "docx" ? "Word 文档" : "Excel 表格"}
                  </Typography.Text>
                  <StyleVisualPreview style={selectedStyle} format={fmt} />
                </Col>
              ))}
            </Row>

            <Descriptions bordered size="small" column={2}>
              <Descriptions.Item label="风格标识">
                <code>{selectedStyle.id}</code>
              </Descriptions.Item>
              <Descriptions.Item label="中文字体">
                {selectedStyle.typography.font_family}
              </Descriptions.Item>
              <Descriptions.Item label="字号体系">
                封面 {selectedStyle.typography.cover_title_pt}pt · 标题{" "}
                {selectedStyle.typography.heading_pt}pt · 正文 {selectedStyle.typography.body_pt}pt
                · 注释 {selectedStyle.typography.caption_pt}pt
              </Descriptions.Item>
              <Descriptions.Item label="正文行距">
                {selectedStyle.typography.line_spacing}
              </Descriptions.Item>
              <Descriptions.Item label="图表序列色" span={2}>
                <Space size={8} wrap>
                  {selectedStyle.palette.chart_colors.map((hex, index) => (
                    <Space key={`${hex}-${index}`} size={4}>
                      <span
                        style={{
                          display: "inline-block",
                          width: 12,
                          height: 12,
                          borderRadius: 3,
                          background: hex,
                          border: "1px solid rgba(15,23,42,0.12)",
                        }}
                      />
                      <code style={{ fontSize: 11.5 }}>{hex}</code>
                    </Space>
                  ))}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label="适用场景" span={2}>
                <Space size={[6, 6]} wrap>
                  {selectedStyle.suitable_for.map((scene) => (
                    <Tag key={scene}>{scene}</Tag>
                  ))}
                </Space>
              </Descriptions.Item>
            </Descriptions>

            <Divider style={{ margin: "4px 0" }} />

            {selectedStyle.formats.map((fmt) => (
              <Card
                key={fmt.format}
                size="small"
                title={
                  <Space size={8} align="center">
                    <FormatIcon format={fmt.format} size={15} />
                    <span>{fmt.format_label}</span>
                  </Space>
                }
              >
                <Flex vertical gap={8}>
                  <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                    {fmt.summary}
                  </Typography.Text>
                  <Typography.Text style={{ fontSize: 12 }}>
                    <strong>版面规格：</strong>
                    {fmt.page_spec}
                  </Typography.Text>
                  <div>
                    <Typography.Text
                      strong
                      style={{ fontSize: 12, display: "block", marginBottom: 4 }}
                    >
                      内置排版组件
                    </Typography.Text>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.7 }}>
                      {fmt.layout_components.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <Space size={6} align="center" style={{ marginBottom: 4 }}>
                      <Layers size={13} />
                      <Typography.Text strong style={{ fontSize: 12 }}>
                        沙箱内置调用接口（eap_office_kit）
                      </Typography.Text>
                    </Space>
                    <Space size={[6, 6]} wrap>
                      {fmt.helper_functions.map((fn) => (
                        <Tag key={fn} style={{ fontFamily: "monospace", fontSize: 11 }}>
                          {fn}
                        </Tag>
                      ))}
                    </Space>
                  </div>
                </Flex>
              </Card>
            ))}
          </Flex>
        )}
      </Drawer>
    </Flex>
  );
}
