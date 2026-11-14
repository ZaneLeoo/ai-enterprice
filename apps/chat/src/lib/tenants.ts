const RECENT_TENANTS_KEY = "eap.recent_tenants";
const MAX_RECENT_TENANTS = 5;

export type TenantStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

function defaultStorage(): TenantStorage | null {
  return typeof window === "undefined" ? null : window.localStorage;
}

function readAll(storage: TenantStorage | null): string[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(RECENT_TENANTS_KEY) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.trim() !== "")
      : [];
  } catch {
    return [];
  }
}

/** 最近在本机登录成功的租户编码，最新的在前。 */
export function readRecentTenants(storage: TenantStorage | null = defaultStorage()): string[] {
  return readAll(storage).slice(0, MAX_RECENT_TENANTS);
}

/** 记录一次成功的租户登录；返回更新后的最近列表。 */
export function rememberTenant(
  code: string,
  storage: TenantStorage | null = defaultStorage(),
): string[] {
  const normalized = code.trim();
  if (!normalized || !storage) return readAll(storage);
  const next = [normalized, ...readAll(storage).filter((item) => item !== normalized)].slice(
    0,
    MAX_RECENT_TENANTS,
  );
  try {
    storage.setItem(RECENT_TENANTS_KEY, JSON.stringify(next));
  } catch {
    return next;
  }
  return next;
}
