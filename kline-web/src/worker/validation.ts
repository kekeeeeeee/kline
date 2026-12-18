export type Role = 'member' | 'admin';
export type User = { id: string; email: string; name: string; role: Role; status: 'active' | 'disabled'; mfaEnabled: boolean; mfaSecretEnc: string | null; pendingMfaSecretEnc: string | null; lastTotpStep: number | null; passwordHash: string; createdAt: number; updatedAt: number };
export type Env = { DB: D1Database; MARKET: DurableObjectNamespace; RESEARCH: DurableObjectNamespace; APP_SECRET?: string; APP_ORIGIN?: string; SETUP_TOKEN?: string; MODEL_BASE_URL?: string; MODEL_API_KEY?: string; MODEL_NAME?: string; MODEL_MAX_TOKENS?: string; RESEARCH_BACKEND?: string; CREW_SERVICE_URL?: string; CREW_SERVICE_TOKEN?: string; [key: string]: unknown };
export class ApiError extends Error {
  constructor(public status: number, public code: string, message?: string, public extra?: Record<string, unknown>) { super(message || code); }
}
export const MAX_BODY = 128 * 1024;
export function str(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null; const s = v.trim(); return s.length > 0 && s.length <= max ? s : null;
}
export function normalizeEmail(v: unknown): string | null {
  const s = str(v, 254)?.toLowerCase(); return s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}
export function isStrongPassword(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 12 && v.length <= 128 && new TextEncoder().encode(v).byteLength <= 512;
}
export async function readJson(req: Request): Promise<Record<string, unknown>> {
  if (!(req.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) throw new ApiError(415, 'JSON_REQUIRED', '请求必须为 JSON');
  const raw = await req.text(); if (raw.length > MAX_BODY) throw new ApiError(413, 'TOO_LARGE', '请求过大');
  try { const v = JSON.parse(raw); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(); return v as Record<string, unknown>; }
  catch (e) { if (e instanceof ApiError) throw e; throw new ApiError(400, 'INVALID_JSON', '请求体不是合法 JSON'); }
}
export function originFrom(req: Request, env: Env): string {
  return (env.APP_ORIGIN || new URL(req.url).origin).replace(/\/$/, '');
}
export function assertWriteOrigin(req: Request, env: Env): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  if (req.headers.get('Sec-Fetch-Site') === 'cross-site') throw new ApiError(403, 'FORBIDDEN', '跨站请求已拦截');
  const origin = req.headers.get('Origin');
  if (origin) {
    const allow = [new URL(req.url).origin, ...(env.APP_ORIGIN || '').split(',').map((x) => x.trim()).filter(Boolean)];
    if (!allow.includes(origin)) throw new ApiError(403, 'FORBIDDEN', '来源不受信任');
  }
}
export function cookieValue(req: Request, name: string): string | null {
  const cookie = req.headers.get('Cookie') || '';
  for (const part of cookie.split(';')) { const [k, ...v] = part.trim().split('='); if (k === name) return v.join('='); }
  return null;
}
