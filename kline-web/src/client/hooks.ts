import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { isAbortError } from './api';

export interface LiveResult<T> {
  data: T | null;
  error: unknown | null;
  loading: boolean;
  refreshing: boolean;
  updatedAt: number | null;
  nextRefreshAt?: number;
  refresh: () => void;
  setData: Dispatch<SetStateAction<T | null>>;
}

/**
 * Data loader with:
 * - request-sequence protection (old responses can't overwrite new queries)
 * - optional polling that only runs while the page is visible
 * - immediate refresh on visibilitychange → visible
 * - stale-while-error semantics: refresh failures keep the last data and expose `error`
 */
export function useLive<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
  options: { pollMs?: number; enabled?: boolean; afterCompletion?: boolean } = {},
): LiveResult<T> {
  const { pollMs = 0, enabled = true, afterCompletion = false } = options;
  const [finishedAt, setFinishedAt] = useState<number>();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const dataRef = useRef<T | null>(data);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const inFlightRef = useRef(false);
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const run = useCallback(async (quiet: boolean, force = false): Promise<void> => {
    if (!enabledRef.current) return;
    if (inFlightRef.current && !force) return;
    const seq = ++seqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    inFlightRef.current = true;
    if (quiet) setRefreshing(true);
    else if (dataRef.current === null) setLoading(true);
    else setRefreshing(true);
    try {
      const result = await loaderRef.current(controller.signal);
      if (seq !== seqRef.current || controller.signal.aborted) return;
      setData(result);
      dataRef.current = result;
      setError(null);
      setUpdatedAt(Date.now());
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err) || seq !== seqRef.current) return;
      setError(err);
    } finally {
      if (seq === seqRef.current) {
        if (afterCompletion) setFinishedAt(Date.now());
        inFlightRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [afterCompletion]);

  // Query/loader dependencies changed: abort the previous request and start fresh.
  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    seqRef.current += 1;
    abortRef.current?.abort();
    inFlightRef.current = false;
    setData(null);
    dataRef.current = null;
    setError(null);
    setUpdatedAt(null);
    setLoading(true);
    void run(false, true);
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      inFlightRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled]);

  // Poll only while the document is visible; background time does not consume requests.
  useEffect(() => {
    if (!enabled || !pollMs || pollMs <= 0) return;
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') void run(true, false);
    };
    // 共享行情缓存从取数完成开始计时，手动刷新后同步重置倒计时。
    const timer = afterCompletion
      ? window.setTimeout(tick, Math.max(0, (finishedAt ?? Date.now()) + pollMs - Date.now()))
      : window.setInterval(tick, pollMs);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void run(true, false);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [pollMs, enabled, run, afterCompletion, finishedAt]);

  const refresh = useCallback(() => {
    void run(false, false);
  }, [run]);

  const nextRefreshAt = finishedAt && pollMs && !refreshing ? finishedAt + pollMs : undefined;
  return { data, error, loading, refreshing, updatedAt, refresh, setData, nextRefreshAt };
}

/** true when the browser reports connectivity; UI uses it for a non-blocking banner only. */
export function useOnline(): boolean {
  const [online, setOnline] = useState<boolean>(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

/** Re-render periodically (e.g. relative timestamps) without doing network work. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!intervalMs) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setNow(Date.now());
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}
