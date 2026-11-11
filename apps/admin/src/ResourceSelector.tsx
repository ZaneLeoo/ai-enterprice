import { useMemo, useState, type ReactNode } from "react";
import { Input, Popover, Space, Typography } from "antd";
import { Check, ChevronDown, ChevronRight, Plus, Search, Trash2 } from "lucide-react";

export type ResourceSelectorItem = {
  value: string;
  id: string;
  title: string;
  optionLabel: string;
  groupKey: string;
  groupTitle: string;
  groupBadge?: string;
  versionBadge?: string;
  badges?: { text: string; tone?: "blue" | "green" | "amber" | "purple" | "gray" }[];
  description?: string;
  metaLines?: { label: string; value: string }[];
  icon: ReactNode;
  disabled?: boolean;
};

const TONE_STYLES: Record<
  NonNullable<NonNullable<ResourceSelectorItem["badges"]>[number]["tone"]>,
  { bg: string; color: string; border: string }
> = {
  blue: { bg: "#eff4ff", color: "#155eef", border: "#b2ccff" },
  green: { bg: "#ecfdf3", color: "#027a48", border: "#abefc6" },
  amber: { bg: "#fffaeb", color: "#b54708", border: "#fedf89" },
  purple: { bg: "#f4f3ff", color: "#5925dc", border: "#d9d6fe" },
  gray: { bg: "#f2f4f7", color: "#475467", border: "#e4e7ec" },
};

export function DifyResourceSelector({
  ariaLabel,
  placeholder = "+ 添加资源",
  emptyHint = "暂未添加",
  items,
  value = [],
  onChange,
  disabled = false,
}: {
  ariaLabel: string;
  placeholder?: string;
  emptyHint?: string;
  items: ResourceSelectorItem[];
  value?: string[];
  onChange?: (next: string[]) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const selectedSet = useMemo(() => new Set(value), [value]);
  const itemMap = useMemo(() => new Map(items.map((it) => [it.value, it])), [items]);

  const selectedItems = useMemo(
    () =>
      value.map(
        (val) =>
          itemMap.get(val) ?? {
            value: val,
            id: val,
            title: val,
            optionLabel: val,
            groupKey: "bound",
            groupTitle: "已绑定",
            icon: null,
          },
      ),
    [value, itemMap],
  );

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        it.id.toLowerCase().includes(q) ||
        it.optionLabel.toLowerCase().includes(q) ||
        it.groupTitle.toLowerCase().includes(q) ||
        (it.description ?? "").toLowerCase().includes(q),
    );
  }, [items, search]);

  const groups = useMemo(() => {
    const map = new Map<
      string,
      {
        groupKey: string;
        groupTitle: string;
        groupBadge?: string | undefined;
        list: ResourceSelectorItem[];
      }
    >();
    for (const item of filteredItems) {
      const existing = map.get(item.groupKey);
      if (existing) {
        existing.list.push(item);
      } else {
        map.set(item.groupKey, {
          groupKey: item.groupKey,
          groupTitle: item.groupTitle,
          groupBadge: item.groupBadge,
          list: [item],
        });
      }
    }
    return Array.from(map.values());
  }, [filteredItems]);

  const toggleItem = (targetValue: string) => {
    if (disabled) return;
    if (selectedSet.has(targetValue)) {
      onChange?.(value.filter((v) => v !== targetValue));
    } else {
      onChange?.([...value, targetValue]);
    }
  };

  const removeItem = (targetValue: string) => {
    if (disabled) return;
    onChange?.(value.filter((v) => v !== targetValue));
  };

  const renderPreviewCard = (item: ResourceSelectorItem) => (
    <div style={{ width: 230, padding: "2px 0" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        {item.icon}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div
            style={{
              fontSize: 13.5,
              fontWeight: 600,
              color: "#101828",
              wordBreak: "break-word",
              lineHeight: 1.35,
            }}
          >
            {item.title}
          </div>
          <div
            style={{
              fontSize: 11,
              color: "#667085",
              fontFamily: "monospace",
              wordBreak: "break-all",
            }}
          >
            {item.id}
          </div>
        </div>
      </div>

      {(item.versionBadge || (item.badges && item.badges.length > 0)) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 8 }}>
          {item.versionBadge && (
            <span className="eap-dify-badge is-context" style={{ fontSize: 10, padding: "0 5px" }}>
              {item.versionBadge}
            </span>
          )}
          {item.badges?.map((b) => {
            const style = TONE_STYLES[b.tone ?? "gray"];
            return (
              <span
                key={b.text}
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  padding: "1px 6px",
                  borderRadius: 4,
                  background: style.bg,
                  color: style.color,
                  border: `1px solid ${style.border}`,
                  whiteSpace: "nowrap",
                }}
              >
                {b.text}
              </span>
            );
          })}
        </div>
      )}

      {item.description && (
        <div
          style={{
            fontSize: 12,
            color: "#475467",
            lineHeight: 1.5,
            marginTop: 8,
            paddingTop: 8,
            borderTop: "1px solid #f2f4f7",
          }}
        >
          {item.description}
        </div>
      )}

      {item.metaLines && item.metaLines.length > 0 && (
        <div
          style={{
            marginTop: 8,
            paddingTop: 6,
            borderTop: "1px solid #f2f4f7",
            display: "flex",
            flexDirection: "column",
            gap: 3,
          }}
        >
          {item.metaLines.map((line) => (
            <div
              key={line.label}
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: 11,
                color: "#667085",
              }}
            >
              <span>{line.label}</span>
              <span style={{ color: "#344054", fontWeight: 500 }}>{line.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const popupContent = (
    <div className="eap-dify-model-popup" onClick={(e) => e.stopPropagation()}>
      <div style={{ padding: "8px 8px 6px", borderBottom: "1px solid #f2f4f7" }}>
        <Input
          size="small"
          prefix={<Search size={13} color="#667085" />}
          placeholder="搜索名称或标识..."
          allowClear
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ borderRadius: 7 }}
        />
      </div>

      <div style={{ maxHeight: 320, overflowY: "auto", overflowX: "hidden", padding: "4px 0" }}>
        {groups.length === 0 ? (
          <div style={{ padding: "18px 16px", textAlign: "center" }}>
            <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
              未找到匹配项
            </Typography.Text>
          </div>
        ) : (
          groups.map((group) => {
            const isCollapsed = Boolean(collapsedGroups[group.groupKey]);
            return (
              <div key={group.groupKey} style={{ marginBottom: 4 }}>
                <div
                  className="eap-dify-model-group-header"
                  onClick={() =>
                    setCollapsedGroups((prev) => ({
                      ...prev,
                      [group.groupKey]: !prev[group.groupKey],
                    }))
                  }
                >
                  <Space size={4} align="center">
                    <span>{group.groupTitle}</span>
                    {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  </Space>
                  {group.groupBadge && (
                    <span style={{ fontSize: 11, color: "#98a2b3" }}>{group.groupBadge}</span>
                  )}
                </div>

                {!isCollapsed &&
                  group.list.map((item) => {
                    const isSelected = selectedSet.has(item.value);
                    const hasDifferentOptionLabel =
                      item.optionLabel && item.optionLabel !== item.title;
                    return (
                      <Popover
                        key={item.value}
                        placement="rightTop"
                        trigger="hover"
                        mouseEnterDelay={0.15}
                        arrow={false}
                        content={renderPreviewCard(item)}
                      >
                        <div
                          role="option"
                          aria-selected={isSelected}
                          className={`eap-dify-model-option ${isSelected ? "is-selected" : ""}`}
                          style={
                            item.disabled ? { opacity: 0.5, cursor: "not-allowed" } : undefined
                          }
                          onClick={() => {
                            if (item.disabled) return;
                            toggleItem(item.value);
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 8,
                              minWidth: 0,
                              flex: 1,
                              overflow: "hidden",
                            }}
                          >
                            {item.icon}
                            <span
                              style={{
                                fontSize: 13,
                                fontWeight: isSelected ? 600 : 500,
                                color: "#101828",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                              title={item.title}
                            >
                              {item.title}
                            </span>
                            {hasDifferentOptionLabel && (
                              <span
                                style={{
                                  position: "absolute",
                                  inset: 0,
                                  opacity: 0,
                                  zIndex: 2,
                                }}
                              >
                                {item.optionLabel}
                              </span>
                            )}
                          </div>

                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 5,
                              flexShrink: 0,
                            }}
                          >
                            {item.versionBadge && (
                              <span
                                className="eap-dify-badge is-context"
                                style={{ fontSize: 10, padding: "0 4px", whiteSpace: "nowrap" }}
                              >
                                {item.versionBadge}
                              </span>
                            )}
                            {isSelected && <Check size={15} color="#155eef" strokeWidth={2.5} />}
                          </div>
                        </div>
                      </Popover>
                    );
                  })}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <div className="eap-dify-resource-selector">
      <Popover
        open={disabled ? false : open}
        onOpenChange={(next) => {
          if (disabled) return;
          setOpen(next);
          if (!next) setSearch("");
        }}
        trigger="click"
        placement="bottomLeft"
        arrow={false}
        overlayClassName="ant-select-dropdown eap-dify-model-popup-overlay"
        content={popupContent}
      >
        <div
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          tabIndex={disabled ? -1 : 0}
          className={`eap-dify-model-trigger ${open ? "is-open" : ""} ${disabled ? "is-disabled" : ""}`}
          onKeyDown={(e) => {
            if (disabled) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setOpen((prev) => !prev);
            } else if (e.key === "Escape" && open) {
              setOpen(false);
            }
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              minWidth: 0,
              flex: 1,
              overflow: "hidden",
            }}
          >
            <span
              style={{
                width: 20,
                height: 20,
                borderRadius: 5,
                background: "#eff4ff",
                color: "#155eef",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Plus size={13} />
            </span>
            <span
              style={{
                fontSize: 13,
                color: "#344054",
                fontWeight: 500,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {placeholder.replace(/^\+\s*/, "")}
            </span>
            {selectedItems.length > 0 && (
              <span
                className="eap-meta-pill"
                style={{
                  fontSize: 10.5,
                  padding: "0 6px",
                  background: "#eff4ff",
                  color: "#155eef",
                  borderColor: "#b2ccff",
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                }}
              >
                已选 {selectedItems.length}
              </span>
            )}
          </div>
          <ChevronDown size={14} color="#667085" />
        </div>
      </Popover>

      {selectedItems.length > 0 ? (
        <div className="eap-dify-resource-bound-list">
          {selectedItems.map((item) => (
            <div key={item.value} className="eap-dify-resource-bound-row">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  minWidth: 0,
                  flex: 1,
                  overflow: "hidden",
                }}
              >
                {item.icon}
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 500,
                    color: "#101828",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={item.title}
                >
                  {item.title}
                </span>
                {item.versionBadge && (
                  <span
                    className="eap-dify-badge is-context"
                    style={{ fontSize: 10, padding: "0 4px", whiteSpace: "nowrap", flexShrink: 0 }}
                  >
                    {item.versionBadge}
                  </span>
                )}
                {item.badges?.slice(0, 2).map((b) => {
                  const style = TONE_STYLES[b.tone ?? "gray"];
                  return (
                    <span
                      key={b.text}
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        padding: "0 5px",
                        lineHeight: "17px",
                        borderRadius: 4,
                        background: style.bg,
                        color: style.color,
                        border: `1px solid ${style.border}`,
                        whiteSpace: "nowrap",
                        flexShrink: 0,
                      }}
                    >
                      {b.text}
                    </span>
                  );
                })}
              </div>
              {!disabled && (
                <button
                  type="button"
                  aria-label={`移除 ${item.title}`}
                  className="eap-dify-resource-remove-btn"
                  onClick={() => removeItem(item.value)}
                >
                  <Trash2 size={13.5} />
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: "#98a2b3", paddingTop: 6, paddingLeft: 2 }}>
          {emptyHint}
        </div>
      )}
    </div>
  );
}
