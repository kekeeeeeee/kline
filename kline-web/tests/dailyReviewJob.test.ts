import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runDailyReviewJob } from '../src/worker/daily-review.ts';
import * as market from '../src/worker/market.ts';

// 使用真实复盘表结构和内存 SQLite，验证周期锁定、重算与归档回读。行情仅用测试输入。
vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));
vi.mock('../src/worker/market.ts', async (original) => ({
  ...await original<typeof market>(),
  fetchTencentKline: vi.fn(), fetchTencentQuotes: vi.fn(), fetchPoolsViaStore: vi.fn(),
  fetchKaipanlaHisDaBanList: vi.fn(), fetchKaipanlaZhiShuRanking: vi.fn(),
  fetchCoreThemeSnapshot: vi.fn(), fetchThemeMemberCounts: vi.fn(), fetchThemeMembers: vi.fn(),
}));

let db: DatabaseSync;
function prepare(sql: string) {
  const stmt = db.prepare(sql);
  let args: SQLInputValue[] = [];
  return {
    bind(...values: SQLInputValue[]) { args = values; return this; },
    first: () => stmt.get(...args) ?? null,
    all: () => ({ results: stmt.all(...args) }),
    run: () => stmt.run(...args),
  };
}
const env = { DB: {
  prepare,
  batch(statements: ReturnType<typeof prepare>[]) {
    db.exec('BEGIN');
    try {
      const results = statements.map((stmt) => stmt.run());
      db.exec('COMMIT');
      return results;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  },
} } as unknown as Parameters<typeof runDailyReviewJob>[0];
const stocks = Array.from({ length: 10 }, (_, i) => ({
  code: String(i + 1).padStart(6, '0') + '.SZ', name: '样本' + i, boards: i === 9 ? 5 : 1,
}));
const primary = stocks.map((s) => ({ code6: s.code.slice(0, 6), name: s.name, plateName: '机械', plateId: '1',
  reasonTags: [], boardsText: '首板', boards: s.boards }));
const members = primary.slice(0, 6);
const mapping = Object.fromEntries(primary.map((s, i) => [s.code6, i < 6 ? ['减速器'] : ['机械']]));

async function run(date = '2026-12-21') {
  const { report } = await runDailyReviewJob(env, { targetDate: date, triggerSource: 'manual' });
  return report!;
}

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0002_daily_review.sql', import.meta.url), 'utf8'));
  vi.mocked(market.fetchTencentKline).mockResolvedValue({
    bars: ['2026-12-18', '2026-12-21', '2026-12-22'].map((date) => ({ date, close: 10 })), invalidRows: 0,
  } as Awaited<ReturnType<typeof market.fetchTencentKline>>);
  vi.mocked(market.fetchTencentQuotes).mockResolvedValue({ quotes: [], errors: [] });
  const pools = new Map();
  for (const day of ['20261221', '20261222']) {
    pools.set('zt:' + day, { ok: true, items: day === '20261221' ? stocks : [] });
    pools.set('dt:' + day, { ok: true, items: day === '20261222' ? stocks.slice(7) : [] });
    pools.set('zb:' + day, { ok: true, items: [] });
  }
  vi.mocked(market.fetchPoolsViaStore).mockResolvedValue(pools);
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({ ok: true, items: primary });
  vi.mocked(market.fetchKaipanlaZhiShuRanking).mockResolvedValue([]);
  vi.mocked(market.fetchCoreThemeSnapshot).mockResolvedValue({ map: mapping, coveredStocks: 10, truncated: false, pagesFetched: 1 });
  vi.mocked(market.fetchThemeMemberCounts).mockResolvedValue({ 减速器: 6 });
  vi.mocked(market.fetchThemeMembers).mockResolvedValue({ items: members, complete: true });
});
afterEach(() => { db.close(); vi.clearAllMocks(); });

it('只锁定细分成分，重跑保留归因，主板块缺失时延续且不被外围股票跌停误判退潮', async () => {
  const first = await run();
  const association = { primaryName: '机械', primaryZtCount: 10, matchedZtCount: 6, overlapPct: 60 };
  expect(first.trackedThemes).toMatchObject([{ themeName: '减速器', association, membersCount: 6, ztCount: 6, heightLeader: { maxBoards: 1 } }]);
  expect(first.activeCycles[0].startZtCount).toBe(6);
  expect(first.fermentedToday).toHaveLength(0);
  expect(first.markdown).toContain('6/10');
  const id = first.trackedThemes[0].cycleId;
  const rerun = await run();
  expect(rerun.trackedThemes).toMatchObject([{ cycleId: id, association }]);
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({ ok: false, items: [] });
  const next = await run('2026-12-22');
  expect(next.trackedThemes).toMatchObject([{ cycleId: id, dayIndex: 2, status: 'active', dtCount: 0, association }]);
  expect(next.errors.join('')).toContain('暂停新增');
});

it('开盘啦未归档时暂停新增，不用 F10 自行归因', async () => {
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({ ok: false, items: [] });
  const report = await run();
  expect(report.summary.conceptCoveredZt).toBeNull();
  expect(report.trackedThemes).toHaveLength(0);
  expect(market.fetchCoreThemeSnapshot).not.toHaveBeenCalled();
});

it('成分列表缺行时跳过概念，允许数据恢复后重跑补建', async () => {
  vi.mocked(market.fetchThemeMembers).mockResolvedValueOnce({ items: members.slice(1), complete: true });
  const missing = await run();
  expect(missing.runStatus).toBe('partial');
  expect(missing.trackedThemes).toHaveLength(0);
  expect((await run()).trackedThemes).toHaveLength(1);
});

it('跨主板块去重优先重合度，涨停数、身位板和发酵榜统计整个细分概念', async () => {
  const extra = stocks.slice(0, 9).map((s, i) => ({ ...s, code: '00002' + i + '.SZ', boards: 2 }));
  const other = extra.map((s) => ({ ...primary[0], code6: s.code.slice(0, 6), plateName: '自动化' }));
  const all = [...primary, ...other];
  const fine = [...members, ...other.slice(0, 6)];
  vi.mocked(market.fetchPoolsViaStore).mockResolvedValueOnce(new Map([
    ['zt:20261221', { key: 'zt:20261221', ok: true, items: [...stocks, ...extra] }],
    ['dt:20261221', { key: 'dt:20261221', ok: true, items: [] }],
    ['zb:20261221', { key: 'zb:20261221', ok: true, items: [] }],
  ]));
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValueOnce({ ok: true, items: all });
  vi.mocked(market.fetchCoreThemeSnapshot).mockResolvedValueOnce({
    map: Object.fromEntries(all.map((s) => [s.code6, fine.includes(s) ? ['减速器'] : [s.plateName]])),
    coveredStocks: all.length, truncated: false, pagesFetched: 1,
  });
  vi.mocked(market.fetchThemeMemberCounts).mockResolvedValueOnce({ 减速器: fine.length });
  vi.mocked(market.fetchThemeMembers).mockResolvedValueOnce({ items: fine, complete: true });
  const report = await run();
  expect(report.trackedThemes).toMatchObject([{
    themeName: '减速器', ztCount: 12, association: { primaryName: '自动化', matchedZtCount: 6, primaryZtCount: 9, overlapPct: 66.67 },
  }]);
  expect(report.activeCycles[0].startZtCount).toBe(12);
  expect(report.fermentedToday[0].startMultiBoardStocks).toHaveLength(6);
});

it('同日重跑已满五个旧周期时保留原有跟踪，不能额外增开周期', async () => {
  for (let n = 1; n <= 5; n++) {
    db.prepare(`INSERT INTO theme_cycles (id,theme_name,start_date,start_zt_count,day_index,status,last_trade_date,created_at,updated_at)
      VALUES (?,?,'2026-12-21',9,1,'starting','2026-12-21',1,1)`).run(String(n), '原有板块' + n);
  }
  const report = await run();
  expect(report.trackedThemes).toHaveLength(5);
  expect(report.trackedThemes.every((item) => !item.association)).toBe(true);
  expect(report.markdown).toContain('原有跟踪');
});

it('交集数量相同但名单更换时不能锁定错误成分', async () => {
  vi.mocked(market.fetchThemeMembers).mockResolvedValueOnce({ items: primary.slice(1, 7), complete: true });
  const report = await run();
  expect(report.trackedThemes).toHaveLength(0);
  expect(report.runStatus).toBe('partial');
});

it('补跑早期交易日新增的细分概念，后续交易日仍能读取启动证据', async () => {
  vi.mocked(market.fetchTencentKline).mockResolvedValue({
    bars: ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'].map((date) => ({ date, close: 10 })), invalidRows: 0,
  } as Awaited<ReturnType<typeof market.fetchTencentKline>>);
  const pools = new Map();
  for (const day of ['20261222', '20261223', '20261224']) {
    for (const kind of ['zt', 'dt', 'zb']) pools.set(kind + ':' + day, { ok: true, items: [] });
  }
  vi.mocked(market.fetchPoolsViaStore).mockResolvedValueOnce(pools).mockResolvedValueOnce(pools);
  await run('2026-12-22');
  await run('2026-12-23');
  await run('2026-12-21');
  vi.mocked(market.fetchPoolsViaStore).mockResolvedValueOnce(pools);
  const next = await run('2026-12-24');
  expect(next.trackedThemes[0].association?.primaryName).toBe('机械');
});

it('历史补跑避免和后来启动的同名周期重叠', async () => {
  db.exec(`INSERT INTO theme_cycles (id,theme_name,start_date,start_zt_count,day_index,status,last_trade_date,created_at,updated_at)
    VALUES ('later','减速器','2026-12-22',9,1,'starting','2026-12-22',1,1)`);
  const report = await run();
  expect(report.trackedThemes).toHaveLength(0);
  expect(report.activeCycles).toHaveLength(1);
});

it('已归档的退潮日重算遇到跌停池缺失，保留当日有效统计', async () => {
  await run();
  const pools = new Map();
  pools.set('zt:20261222', { ok: true, items: [] });
  pools.set('zb:20261222', { ok: true, items: [] });
  pools.set('dt:20261222', { ok: true, items: stocks.slice(0, 3) });
  vi.mocked(market.fetchPoolsViaStore).mockResolvedValue(pools);
  const faded = await run('2026-12-22');
  expect(faded.trackedThemes[0].status).toBe('faded');
  pools.delete('dt:20261222');
  const rerun = await run('2026-12-22');
  expect(rerun.runStatus).toBe('partial');
  expect(rerun.trackedThemes).toMatchObject([{ status: 'faded', dtCount: 3 }]);
  expect(rerun.activeCycles).toHaveLength(0);
});

it('启动摘要写入失败时周期和成分一同回滚', async () => {
  db.exec(`CREATE TRIGGER fail_summary BEFORE INSERT ON daily_review_runs
    BEGIN SELECT RAISE(ABORT, '模拟写入失败'); END`);
  await expect(run()).rejects.toThrow('模拟写入失败');
  expect(db.prepare('SELECT * FROM theme_cycles').all()).toHaveLength(0);
  expect(db.prepare('SELECT * FROM theme_cycle_members').all()).toHaveLength(0);
});

it('只有噪声标签的个股计入分母，真正缺失映射时跳过候选', async () => {
  const map: Record<string, string[]> = { ...mapping, '000010': [] };
  vi.mocked(market.fetchCoreThemeSnapshot).mockResolvedValue({ map, coveredStocks: 9, truncated: false, pagesFetched: 1 });
  delete map['000009'];
  expect((await run()).trackedThemes).toHaveLength(0);
  map['000009'] = ['机械'];
  expect((await run()).trackedThemes[0]?.association?.overlapPct).toBe(60);
});
