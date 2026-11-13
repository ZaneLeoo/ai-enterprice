import type { ReactNode } from "react";
import { Alert, Card, Flex, Select, Space, Typography } from "antd";
import type { IdentityDirectory } from "./catalog";

export function IdentityCard({ children, error }: { children: ReactNode; error?: string }) {
  return (
    <Flex vertical gap={16}>
      {error && <Alert type="error" showIcon title={error} />}
      <Card className="eap-identity-card" styles={{ body: { padding: 0 } }}>
        {children}
      </Card>
    </Flex>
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
      }).format(new Date(value))}
    </Typography.Text>
  );
}
