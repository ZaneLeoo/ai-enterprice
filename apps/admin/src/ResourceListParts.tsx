import { Button, Flex, Pagination, Typography } from "antd";
import { PAGE_SIZE_OPTIONS, type PageResult } from "./pagination";

export function ResourcePager<T>({
  result,
  label,
  loading,
  onChange,
}: {
  result: PageResult<T>;
  label: string;
  /** 资源目录还在加载：先不显示「共 0 个」，避免把未加载当成空列表。 */
  loading?: boolean;
  onChange: (page: number, size: number) => void;
}) {
  return (
    <Flex className="eap-resource-pager" align="center" justify="space-between" gap={12} wrap>
      <Typography.Text type="secondary">
        共 {loading ? "…" : result.total} 个{label}
      </Typography.Text>
      <Pagination
        current={result.page}
        pageSize={result.page_size}
        total={result.total}
        showSizeChanger
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        disabled={!!loading}
        locale={{ items_per_page: "个/页" }}
        onChange={onChange}
      />
    </Flex>
  );
}

export function ResourceStatus({
  enabled,
  name,
  disabled,
  loading,
  onChange,
}: {
  enabled: boolean;
  name: string;
  disabled?: boolean;
  loading?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <Button
      size="small"
      role="switch"
      aria-label={`启用 ${name}`}
      aria-checked={enabled}
      className={`eap-resource-status ${enabled ? "is-on" : ""}`}
      disabled={disabled ?? false}
      loading={loading ?? false}
      onClick={(event) => {
        event.stopPropagation();
        onChange(!enabled);
      }}
    >
      <span className="eap-status-dot" />
      {enabled ? "已启用" : "已停用"}
    </Button>
  );
}
