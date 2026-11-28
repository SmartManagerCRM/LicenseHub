// All calls go to the same-origin Worker API. No secret ever lives in this bundle: auth is an HttpOnly session cookie.
export class ApiError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method, credentials: "same-origin",
    headers: { "content-type": "application/json", ...(method !== "GET" ? { "x-hub-csrf": "1" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = text; try { data = JSON.parse(text); } catch { /* csv */ }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? "error", data?.message ?? data?.error ?? `HTTP ${res.status}`);
  return data as T;
}

export const can = (role: string, min: "viewer" | "support" | "admin" | "super_admin") =>
  ({ viewer: 1, support: 2, admin: 3, super_admin: 4 } as Record<string, number>)[role] >= { viewer: 1, support: 2, admin: 3, super_admin: 4 }[min];

export const fmtDate = (s?: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "Never");
export const fmtTime = (s?: string | null) => (s ? new Date(s).toLocaleString() : "—");
