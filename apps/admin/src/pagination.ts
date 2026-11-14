import { useCallback, useEffect, useState } from "react";
import { Form } from "antd";
import type { RangePickerProps } from "antd/es/date-picker";
import type { Key } from "react";
import { useSearchParams } from "react-router-dom";
import { adminApi, describeError } from "./api";

/** 资源卡片列表默认每页 20 条，可切换为 50 或 100 条。 */
export const PAGE_SIZE_OPTIONS = [20, 50, 100];
export const DEFAULT_PAGE_SIZE = 20;

export type PageResult<T> = { items: T[]; total: number; page: number; page_size: number };

export function queryString(values: Record<string, string | number | boolean | undefined>) {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value !== "") params.set(key, String(value));
  });
  const result = params.toString();
  return result ? `?${result}` : "";
}

export function useAdminPage<T>(
  path: string,
  filters: Record<string, string | number | boolean | undefined>,
  refreshKey?: unknown,
) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    key: string;
    refreshKey: unknown;
    result: PageResult<T>;
    error: string;
  }>();
  const query = queryString(filters);
  const key = `${path}${query}#${revision}`;
  const loading = state?.key !== key || state?.refreshKey !== refreshKey;
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const result = await adminApi<PageResult<T>>(`${path}${query}`, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setState({ key, refreshKey, result, error: "" });
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setState({
            key,
            refreshKey,
            result: {
              items: [],
              total: 0,
              page: 1,
              page_size: Number(filters.page_size) || DEFAULT_PAGE_SIZE,
            },
            error: describeError(cause),
          });
        }
      }
    })();
    return () => controller.abort();
  }, [path, query, key, refreshKey, filters.page_size]);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const result = state?.result ?? {
    items: [],
    total: 0,
    page: 1,
    page_size: Number(filters.page_size) || DEFAULT_PAGE_SIZE,
  };
  return { result, loading, error: state?.error ?? "", reload };
}

export function useResourceQuery(scope: string) {
  const [params, setParams] = useSearchParams();
  const read = (name: string) => params.get(`${scope}.${name}`) ?? "";
  const rawPage = Number(read("page"));
  const rawSize = Number(read("size"));
  const page = Number.isInteger(rawPage) && rawPage > 0 && rawPage <= 1000000 ? rawPage : 1;
  const pageSize = PAGE_SIZE_OPTIONS.includes(rawSize) ? rawSize : DEFAULT_PAGE_SIZE;
  const update = (patch: Record<string, string | number | undefined>, resetPage = false) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      Object.entries(patch).forEach(([name, value]) => {
        if (value === undefined || value === "") next.delete(`${scope}.${name}`);
        else next.set(`${scope}.${name}`, String(value));
      });
      if (resetPage) next.delete(`${scope}.page`);
      return next;
    });
  };
  return { page, pageSize, keyword: read("q").slice(0, 200), read, update };
}

type IdentityFilterFields = {
  keyword?: string;
  enabled?: boolean[];
  created?: RangePickerProps["value"];
  organization_id?: string;
  department_id?: string;
  role_id?: string;
};

export function useIdentityFilters() {
  const [form] = Form.useForm<IdentityFilterFields>();
  const [query, setQuery] = useState<Record<string, string | boolean | undefined>>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedKeys, setSelectedKeys] = useState<Key[]>([]);
  function search(values: IdentityFilterFields) {
    const enabled = values.enabled?.length === 1 ? values.enabled[0] : undefined;
    setQuery({
      keyword: values.keyword?.trim(),
      enabled,
      organization_id: values.organization_id,
      department_id: values.department_id,
      role_id: values.role_id,
      created_from: values.created?.[0]?.startOf("day").toISOString(),
      created_to: values.created?.[1]?.add(1, "day").startOf("day").toISOString(),
    });
    setPage(1);
  }
  function reset() {
    form.resetFields();
    setQuery({});
    setPage(1);
  }
  function changePage(next: number, size: number) {
    setPage(size === pageSize ? next : 1);
    setPageSize(size);
  }
  return { form, query, page, pageSize, selectedKeys, setSelectedKeys, search, reset, changePage };
}
