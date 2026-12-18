import type { MeResponse } from './types';

/** The CSRF token is held in memory only and refreshed from /api/me when needed. */
let csrfToken: string | null = null;
let csrfRefresh: Promise<boolean> | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = typeof token === 'string' && token ? token : null;
}

export function clearCsrfToken(): void {
  csrfToken = null;
}

export const AUTH_EXPIRED_EVENT = 'kline:auth-expired';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly payload: Record<string, unknown>;

  constructor(status: number, message: string, code = '', payload: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export interface ApiOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Auth endpoints must not trigger the global "session expired" flow. */
  skipAuthEvent?: boolean;
  headers?: HeadersInit;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function textValue(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function statusFallback(status: number): string {
  if (status === 400) return '请求参数有误';
  if (status === 401) return '登录状态已失效，请重新登录';
  if (status === 403) return '没有权限执行此操作';
  if (status === 404) return '请求的内容不存在';
  if (status === 409) return '数据状态已变化，请刷新后重试';
  if (status === 413) return '提交内容过大';
  if (status === 429) return '操作过于频繁，请稍后再试';
  if (status >= 500) return '服务暂时不可用，请稍后重试';
  return `请求失败（HTTP ${status}）`;
}

function errorFromResponse(status: number, body: unknown): { message: string; code: string; payload: Record<string, unknown> } {
  const payload: Record<string, unknown> = isRecord(body) ? { ...body } : {};
  let message = '';
  let code = textValue(payload.code);
  const rawError = payload.error;
  if (typeof rawError === 'string') {
    message = rawError.trim();
  } else if (isRecord(rawError)) {
    message = textValue(rawError.message) || textValue(rawError.error);
    code = code || textValue(rawError.code);
    // Some handlers keep extra fields (for example `current`) inside `error`.
    for (const [key, value] of Object.entries(rawError)) {
      if (!(key in payload)) payload[key] = value;
    }
  }
  if (!message) message = textValue(payload.message) || textValue(payload.detail);
  if (!message) message = statusFallback(status);
  if (!code) code = textValue(payload.code);
  return { message, code, payload };
}

async function parseBody(response: Response): Promise<unknown> {
  if (response.status === 204 || response.status === 205) return null;
  const text = await response.text();
  if (!text) return null;
  const type = response.headers.get('content-type') || '';
  if (type.includes('json') || /^\s*[\[{]/.test(text)) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

function announceExpired(message?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT, { detail: { message } }));
}

async function refreshCsrfToken(): Promise<boolean> {
  if (csrfRefresh) return csrfRefresh;
  csrfRefresh = (async () => {
    try {
      const response = await fetch('/api/me', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!response.ok) return false;
      const body = (await parseBody(response)) as Partial<MeResponse> | null;
      if (body && body.user && typeof body.csrfToken === 'string') {
        setCsrfToken(body.csrfToken);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      csrfRefresh = null;
    }
  })();
  return csrfRefresh;
}

/**
 * Single fetch entry point.
 * - always sends credentials for the same-origin session cookie
 * - adds X-CSRF-Token for state-changing requests
 * - normalises {error} / network / timeout failures into ApiError
 * - on 401 broadcasts an auth-expired event (auth endpoints opt out)
 * - retries once after refreshing CSRF on 403 CSRF_FAILED
 */
export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  const controller = new AbortController();
  let timedOut = false;
  const timeout = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? 30_000);
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const send = async (): Promise<Response> => {
    const headers = new Headers(options.headers);
    headers.set('Accept', 'application/json');
    let body: BodyInit | undefined;
    if (options.body !== undefined) {
      if (typeof options.body === 'string' || options.body instanceof FormData || options.body instanceof Blob) {
        body = options.body as BodyInit;
      } else {
        headers.set('Content-Type', 'application/json');
        body = JSON.stringify(options.body);
      }
    }
    if (unsafe && csrfToken) headers.set('X-CSRF-Token', csrfToken);
    try {
      return await fetch(path, {
        method,
        body,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        if (externalSignal?.aborted) throw error;
        if (timedOut) throw new ApiError(0, '请求超时，请稍后重试', 'TIMEOUT');
      }
      throw new ApiError(0, '无法连接服务，请检查网络后重试', 'NETWORK');
    }
  };

  try {
    let response: Response;
    try {
      response = await send();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(0, '无法连接服务，请检查网络后重试', 'NETWORK');
    }

    let raw = await parseBody(response).catch(() => null);
    // Report downloads are plain Markdown; keep checking the HTTP status for errors.
    if (!response.ok) raw = response.headers.get('content-type')?.includes('json') ? raw : { error: typeof raw === 'string' ? raw : null };
    let info = errorFromResponse(response.status, raw);

    // CSRF tokens are tied to the session. If the token went stale, fetch /api/me once and retry.
    if (!response.ok && response.status === 403 && info.code === 'CSRF_FAILED' && unsafe) {
      const refreshed = await refreshCsrfToken();
      if (refreshed) {
        response = await send();
        raw = await parseBody(response).catch(() => null);
        info = errorFromResponse(response.status, raw);
      }
    }

    if (!response.ok) {
      if (response.status === 401 && !options.skipAuthEvent) announceExpired(info.message);
      throw new ApiError(response.status, info.message, info.code, info.payload);
    }
    return raw as T;
  } finally {
    window.clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/** Load the current session without triggering the global expired-session flow. Returns null on 401. */
export async function fetchMe(): Promise<MeResponse | null> {
  try {
    const data = await api<MeResponse>('/api/me', { skipAuthEvent: true });
    if (!data || !data.user) return null;
    setCsrfToken(data.csrfToken || null);
    return data;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return '发生未知错误';
}

export function errorCode(error: unknown): string {
  return error instanceof ApiError ? error.code : '';
}

export function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && (error as { name?: string }).name === 'AbortError';
}
