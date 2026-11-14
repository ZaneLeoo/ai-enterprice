import { describe, expect, it } from "vitest";
import { readRecentTenants, rememberTenant, type TenantStorage } from "./tenants";

function memoryStorage(initial?: string): TenantStorage & { value: string | null } {
  const store = {
    value: initial ?? null,
    getItem: () => store.value,
    setItem: (_key: string, next: string) => {
      store.value = next;
    },
  };
  return store;
}

describe("recent tenants", () => {
  it("reads an empty list without browser storage", () => {
    expect(readRecentTenants(null)).toEqual([]);
  });

  it("ignores corrupted payloads", () => {
    expect(readRecentTenants(memoryStorage("not-json"))).toEqual([]);
    expect(readRecentTenants(memoryStorage('{"code":"acme"}'))).toEqual([]);
  });

  it("keeps the newest tenant first without duplicates", () => {
    const storage = memoryStorage();
    expect(rememberTenant("acme", storage)).toEqual(["acme"]);
    expect(rememberTenant("beta", storage)).toEqual(["beta", "acme"]);
    expect(rememberTenant("acme", storage)).toEqual(["acme", "beta"]);
    expect(readRecentTenants(storage)).toEqual(["acme", "beta"]);
  });

  it("caps the history and trims codes", () => {
    const storage = memoryStorage();
    for (const code of ["a", "b", "c", "d", "e", "f"]) rememberTenant(` ${code} `, storage);
    expect(readRecentTenants(storage)).toEqual(["f", "e", "d", "c", "b"]);
  });
});
