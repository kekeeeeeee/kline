import { afterEach, expect, it, vi } from 'vitest';
import { MarketFeed, withCache, type MarketBindings } from '../src/worker/market.ts';
import { nowIso } from '../src/shared/market.ts';
import { fetchResearchFacts } from '../src/worker/research-runner.ts';
import { scan } from '../src/worker/scan.ts';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {
  constructor(public ctx: unknown, public env: unknown) {}
} }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('报价不可用时不冒充行情时间，也不把不复权日线当作前复权', async () => {
  const fetcher = vi.fn(async (input: string) => {
    if (input.startsWith('https://qt.gtimg.cn')) throw new Error('上游超时');
    return Response.json({ code: 0, data: { sh600519: { qfqday: [['2026-12-23', 1, 1, 1, 1, 10]] } } });
  });
  vi.stubGlobal
  vi.stubGlobal('fetch', fetcher);
  const facts = await fetchResearchFacts('600519.SH', '贵州茅台', {} as MarketBindings);
  expect(facts.asOf).toBeNull();
  expect(facts.snapshot.dailyQfqBars).toMatchObject([{ date: '2026-12-23', open: 1, close: 1 }]);
  expect(facts.snapshot.missingDimensions).toEqual(expect.arrayContaining(['实时报价', '前复权日线', '龙虎榜']));
  expect(fetcher).toHaveBeenCalledWith('https://qt.gtimg.cn/q=sh600519', expect.anything());
});

it('服务端扫描超过二十个标的且样本不足不能命中', async () => {
  const codes = Array.from({ length: 25 }, (_, index) => String(600100 + index) + '.SH');
  vi.stubGlobal('fetch', async (url: string) => {
    const symbol = new URL(url).searchParams.get('param')!.split(',')[0];
    return Response.json({ code: 0, data: { [symbol]: { qfqday: [['2026-12-23', 1, 1, 1, 1, 10]] } } });
  });
  const result = await scan({} as MarketBindings, codes, 'ma-trend-breakout', {});
  expect(result.signals).toHaveLength(25);
  expect(result.signals.every(item => !item.dataSufficient && !item.matched)).toBe(true);
});

it('同键合并、失败冷却保留成功缓存、主源恢复后更新', async () => {
  vi.useFakeTimers();
  const cache = new Map<string, { value: unknown; until: number }>();
  const stub = { fetch: async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (body.keys) return Response.json({ values: Object.fromEntries(body.keys.map((key: string) => {
      const entry = cache.get(key);
      return [key, entry && entry.until > Date.now() ? entry.value : null];
    })) });
    cache.set(new URL(url).searchParams.get('key')!, { value: body.value, until: Date.now() + body.ttlSeconds * 1000 });
    return Response.json({ ok: true });
  } };
  const env = { MARKET: { get: () => stub, idFromName: String } } as unknown as MarketBindings;
  let calls = 0;
  const read = () => withCache(env, 'overview', 15, async () => {
    calls++;
    return { data: calls === 2 ? null : calls, meta: { source: '测试', asOf: nowIso(), fetchedAt: nowIso(), status: calls === 2 ? 'unavailable' : 'ok', errors: [] } };
  }, 300);
  await Promise.all([read(), read()]);
  expect(calls).toBe(1);
  vi.advanceTimersByTime(16000);
  expect(await read()).toMatchObject({ data: 1, meta: { cacheStatus: 'stale' } });
  expect((await read()).data).toBe(1);
  vi.advanceTimersByTime(16000);
  expect((await read()).data).toBe(3);
});

it('监控东财超时转当日财联社，历史与归档不取备源', async () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-23T02:00:00Z') });
  const fetcher = vi.fn(async (url: string) => {
    if (!url.includes('x-quote.cls.cn')) throw new Error('超时');
    return Response.json({ code: 200, data: [{ secu_code: 'sz003043', secu_name: '华亚智能', change: 0.0999, last_px: 45.9, limit_up_days: 1, time: '2026-12-23 09:36:42', num_stocks: 1, is_st: 0 }] });
  });
  vi.stubGlobal('fetch', fetcher);
  const state = { storage: { sql: { exec: () => ({ toArray: () => [] }) } }, blockConcurrencyWhile: (fn: () => void) => fn() };
  const feed = new MarketFeed(state as never, {} as never);
  const request = async (date: string, monitor: boolean) => {
    const response = await feed.fetch(new Request('https://market-feed.internal/pools/batch', { method: 'POST', body: JSON.stringify({ requests: [{ kind: 'zt', date, monitor }] }) }));
    return (await response.json()).results[0];
  };
  expect(await request('20261223', true)).toMatchObject({ ok: true, fallback: true, items: [{ code: '003043.SZ' }] });
  expect(await request('20261222', true)).toMatchObject({ ok: false });
  expect(await request('20261223', false)).toMatchObject({ ok: false });
  expect(fetcher.mock.calls.filter(([url]) => url.includes('x-quote.cls.cn'))).toHaveLength(1);
});
