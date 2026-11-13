import { useEffect, useRef, type ReactNode } from "react";
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Form,
  Input,
  Popconfirm,
  Select,
  Space,
  Typography,
} from "antd";
import type { useIdentityFilters } from "./pagination";
import { RotateCcw, Search, Trash2 } from "lucide-react";
import { adminApi } from "./api";
import type { IdentityDirectory, PanelProps } from "./catalog";

export function IdentityCard({
  children,
  error,
  filters,
}: {
  children: ReactNode;
  error?: string;
  filters?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const viewport = root.current?.querySelector<HTMLElement>(".eap-table-viewport");
    if (!viewport) return;
    const measure = () => {
      const available = Math.max(100, viewport.clientHeight - 44 - 12);
      viewport.style.setProperty("--eap-table-body-height", `${available}px`);
      viewport.style.setProperty(
        "--eap-table-row-height",
        `${Math.max(40, Math.min(72, Math.floor(available / 10)))}px`,
      );
    };
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(viewport);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div className="eap-identity-page" ref={root}>
      {error && <Alert type="error" showIcon title={error} />}
      {filters && (
        <Card className="eap-query-card" variant="borderless">
          {filters}
        </Card>
      )}
      <Card className="eap-identity-card" variant="borderless">
        {children}
      </Card>
    </div>
  );
}

export function IdentitySearch({
  table,
  label,
  placeholder,
  children,
}: {
  table: ReturnType<typeof useIdentityFilters>;
  label: string;
  placeholder: string;
  children?: ReactNode;
}) {
  return (
    <Form
      name="identity-query"
      form={table.form}
      layout="inline"
      onFinish={table.search}
      className="eap-query-form"
    >
      {children}
      <Form.Item name="keyword" label="关键字">
        <Input aria-label={`搜索${label}`} allowClear placeholder={placeholder} maxLength={200} />
      </Form.Item>
      <Form.Item name="enabled" label="状态">
        <Select
          aria-label={`${label}状态`}
          mode="multiple"
          maxTagCount="responsive"
          allowClear
          placeholder="全部状态"
          options={[
            { value: true, label: "已启用" },
            { value: false, label: "已停用" },
          ]}
        />
      </Form.Item>
      <Form.Item name="created" label="创建时间">
        <DatePicker.RangePicker aria-label="创建时间范围" />
      </Form.Item>
      <Form.Item className="eap-query-actions">
        <Space>
          <Button type="primary" htmlType="submit" icon={<Search size={14} />}>
            查询
          </Button>
          <Button icon={<RotateCcw size={14} />} onClick={table.reset}>
            重置
          </Button>
        </Space>
      </Form.Item>
    </Form>
  );
}

export function IdentityBulkDelete({
  resource,
  tenant,
  table,
  busy,
  action,
  onDeleted,
}: {
  resource: "tenants" | "organizations" | "departments" | "users" | "roles";
  tenant: string | undefined;
  table: ReturnType<typeof useIdentityFilters>;
  busy: string;
  action: PanelProps["action"];
  onDeleted: () => void;
}) {
  return (
    <Popconfirm
      title={`删除选中的 ${table.selectedKeys.length} 条数据？`}
      description="有关联业务数据的记录需要先处理关联。整批操作失败时会回滚。"
      okText="删除"
      cancelText="取消"
      okButtonProps={{ danger: true }}
      onConfirm={() =>
        void action(
          `identity-batch-${resource}`,
          async () => {
            await adminApi(
              `/identity/${resource}/batch-delete?tenant_id=${encodeURIComponent(tenant ?? "")}`,
              {
                method: "POST",
                body: JSON.stringify({ ids: table.selectedKeys }),
              },
            );
            table.setSelectedKeys([]);
            onDeleted();
          },
          "所选记录已删除",
        )
      }
    >
      <Button
        danger
        disabled={table.selectedKeys.length === 0 || !!busy}
        icon={<Trash2 size={14} />}
      >
        批量删除
      </Button>
    </Popconfirm>
  );
}

export function TenantSelect({
  tenants,
  value,
  onChange,
}: {
  tenants: IdentityDirectory[];
  value: string | null | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      aria-label="当前租户"
      value={value ?? null}
      onChange={onChange}
      style={{ minWidth: 190 }}
      options={tenants.map((tenant) => ({
        value: tenant.id,
        label: `${tenant.name} (${tenant.code})`,
      }))}
    />
  );
}

export function TableActions({ children }: { children: ReactNode }) {
  return <Space size={4}>{children}</Space>;
}

export function DateText({ value }: { value?: string | null }) {
  if (!value) return <Typography.Text type="secondary">—</Typography.Text>;
  return (
    <Typography.Text type="secondary">
      {new Intl.DateTimeFormat("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(value))}
    </Typography.Text>
  );
}
