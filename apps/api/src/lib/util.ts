export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

const enc = new TextEncoder();
export const utf8 = (s: string) => enc.encode(s);
export const fromUtf8 = (b: ArrayBuffer | Uint8Array) => new TextDecoder().decode(b);

export function b64urlEncode(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function b64urlDecode(s: string): Uint8Array {
  const t = s.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const b64Decode = b64urlDecode; // accepts standard base64 too
export function hex(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256(data: string | Uint8Array): Promise<Uint8Array> {
  const buf = typeof data === "string" ? utf8(data) : data;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
}
export const sha256Hex = async (d: string | Uint8Array) => hex(await sha256(d));

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i];
  return r === 0;
}

export const nowIso = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();
export function randomBytes(n: number): Uint8Array {
  const u = new Uint8Array(n);
  crypto.getRandomValues(u);
  return u;
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function safeJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

/** Parse a JSON request body with a size cap. */
export async function readJson(req: Request, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, "payload_too_large");
  try {
    const v = JSON.parse(text);
    if (v === null || typeof v !== "object" || Array.isArray(v)) throw 0;
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "invalid_json");
  }
}

// ---- tiny validators (no dependencies) ----
export function str(o: Record<string, unknown>, k: string, opts: { min?: number; max?: number; optional?: boolean; pattern?: RegExp } = {}): string | undefined {
  const v = o[k];
  if (v === undefined || v === null || v === "") {
    if (opts.optional) return undefined;
    throw new HttpError(400, "invalid_request", `${k} is required`);
  }
  if (typeof v !== "string") throw new HttpError(400, "invalid_request", `${k} must be a string`);
  if (v.length < (opts.min ?? 1) || v.length > (opts.max ?? 512)) throw new HttpError(400, "invalid_request", `${k} has invalid length`);
  if (opts.pattern && !opts.pattern.test(v)) throw new HttpError(400, "invalid_request", `${k} has invalid format`);
  return v;
}
export const reqStr = (o: Record<string, unknown>, k: string, opts: Parameters<typeof str>[2] = {}) => str(o, k, { ...opts, optional: false }) as string;
export function int(o: Record<string, unknown>, k: string, opts: { min?: number; max?: number; optional?: boolean } = {}): number | undefined {
  const v = o[k];
  if (v === undefined || v === null) {
    if (opts.optional) return undefined;
    throw new HttpError(400, "invalid_request", `${k} is required`);
  }
  if (typeof v !== "number" || !Number.isInteger(v) || v < (opts.min ?? 0) || v > (opts.max ?? 1_000_000)) {
    throw new HttpError(400, "invalid_request", `${k} must be an integer in range`);
  }
  return v;
}
export function oneOf<T extends string>(o: Record<string, unknown>, k: string, values: readonly T[], optional = false): T | undefined {
  const v = o[k];
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw new HttpError(400, "invalid_request", `${k} is required`);
  }
  if (typeof v !== "string" || !(values as readonly string[]).includes(v)) throw new HttpError(400, "invalid_request", `${k} must be one of ${values.join(", ")}`);
  return v as T;
}
