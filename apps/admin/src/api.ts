import { isErrorResponse } from "@eap/contracts";
export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function adminApi<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === "string") headers.set("Content-Type", "application/json");
  const response = await fetch(`/api/v1/admin${path}`, {
    ...init,
    headers,
    credentials: "same-origin",
  });
  if (!response.ok) {
    const raw: unknown = await response.json().catch(() => null);
    const payload = isErrorResponse(raw) ? raw : null;
    throw new AdminApiError(
      response.status,
      payload?.error?.code ?? "request_failed",
      payload?.error?.message ?? "操作未能完成，请稍后重试。",
    );
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export function describeError(error: unknown) {
  return error instanceof AdminApiError ? error.message : "暂时无法连接服务，请检查网络后重试。";
}
