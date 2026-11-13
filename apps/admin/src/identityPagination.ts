import { useCallback, useEffect, useState } from "react";
import { adminApi, describeError } from "./api";

export type PageResult<T> = { items: T[]; total: number; page: number; page_size: number };

export function queryString(values: Record<string, string | number | boolean | undefined>) {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value !== "") params.set(key, String(value));
  });
  const result = params.toString();
  return result ? `?${result}` : "";
}

export function useIdentityPage<T>(
  path: string,
  filters: Record<string, string | number | boolean | undefined>,
) {
  const [result, setResult] = useState<PageResult<T>>({
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
  });
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [error, setError] = useState("");
  const query = queryString(filters);
  const loading = loadedQuery !== query;
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const next = await adminApi<PageResult<T>>(`${path}${query}`);
        if (active) {
          setResult(next);
          setLoadedQuery(query);
          setError("");
        }
      } catch (cause) {
        if (active) setError(describeError(cause));
      }
    })();
    return () => {
      active = false;
    };
  }, [path, query]);
  const reload = useCallback(async () => {
    try {
      setResult(await adminApi<PageResult<T>>(`${path}${query}`));
      setLoadedQuery(query);
      setError("");
    } catch (cause) {
      setError(describeError(cause));
    }
  }, [path, query]);
  return { result, loading, error, reload };
}
