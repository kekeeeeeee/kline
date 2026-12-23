import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadCurrentDailyReview, runDailyReviewJob } from '../src/worker/daily-review.ts';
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
});
afterEach(() => { db.close(); vi.clearAllMocks(); });

it('开盘啦单股主归属直接锁定启动涨停股，重跑保留归因且旧周期不受缺源影响', async () => {
  const first = await run();
  expect(first.trackedThemes).toMatchObject([{ themeName: '机械', attributionSource: 'kpl_his', memberSource: 'zt_only', membersCount: 10, ztCount: 10, heightLeader: { maxBoards: 5 } }]);
  expect(first.activeCycles[0].startZtCount).toBe(10);
  expect(first.fermentedToday).toHaveLength(1);
  expect(first.markdown).toContain('开盘啦单股主归属');
  const id = first.trackedThemes[0].cycleId;
  const rerun = await run();
  expect(rerun.trackedThemes).toMatchObject([{ cycleId: id, attributionSource: 'kpl_his', membersCount: 10 }]);
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({ ok: false, items: [] });
  vi.mocked(market.fetchPoolsViaStore).mockResolvedValueOnce(new Map([
    ['zt:20261222', { key: 'zt:20261222', ok: true, items: [] }],
    ['dt:20261222', { key: 'dt:20261222', ok: true, items: [] }],
    ['zb:20261222', { key: 'zb:20261222', ok: true, items: [] }],
  ]));
  const next = await run('2026-12-22');
  expect(next.trackedThemes).toMatchObject([{ cycleId: id, dayIndex: 2, status: 'active', dtCount: 0, membersCount: 10 }]);
  expect(next.trackedThemes[0].attributionSource).toBe('kpl_his');
});

it('开盘啦原因标签无主板块时仍独立启动并冻结命中股', async () => {
  const tagged = primary.map((stock, index) => ({ ...stock, plateName: '', reasonTags: index < 9 ? ['华为昇腾', '国产替代/量子科技'] : ['华为昇腾'] }));
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({ ok: true, items: tagged });
  const report = await run();
  expect(report.trackedThemes.map((item) => item.themeName)).toContain('量子科技');
  expect(report.trackedThemes.find((item) => item.themeName === '华为昇腾')).toMatchObject({
    membersCount: 10, memberSource: 'zt_only', attributionSources: ['kpl_reason'],
  });
  expect(report.trackedThemes.find((item) => item.themeName === '国产替代')).toMatchObject({ membersCount: 9, memberSource: 'zt_only' });
  expect(report.trackedThemes.find((item) => item.themeName === '量子科技')).toMatchObject({ membersCount: 9, memberSource: 'zt_only' });
  expect(report.markdown).toContain('启动日命中涨停股');
});

it('最新日同名原因标签与 F10 概念合并来源且成员仍是命中涨停股', async () => {
  vi.mocked(market.fetchTencentKline).mockResolvedValue({
    bars: ['2026-12-18', '2026-12-21'].map((date) => ({ date, close: 10 })), invalidRows: 0,
  } as Awaited<ReturnType<typeof market.fetchTencentKline>>);
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({
    ok: true, items: primary.map((stock) => ({ ...stock, reasonTags: ['华为昇腾'] })),
  });
  const map = Object.fromEntries(stocks.map((stock) => [stock.code.slice(0, 6), ['华为昇腾']]));
  vi.mocked(market.fetchCoreThemeSnapshot).mockResolvedValue({ map, coveredStocks: 10, truncated: false, pagesFetched: 1 });
  vi.mocked(market.fetchThemeMemberCounts).mockResolvedValue({ 华为昇腾: 30 });
  const report = await run();
  expect(report.trackedThemes.find((item) => item.themeName === '华为昇腾')).toMatchObject({
    membersCount: 10, memberSource: 'zt_only', attributionSources: ['kpl_reason', 'em_f10'],
  });
});

it('旧周期按启动日主归属收紧，保留原基准及历史统计并跨日锁定', async () => {
  const first = await run();
  const id = first.trackedThemes[0].cycleId;
  const summary = JSON.parse(String(db.prepare('SELECT summary_json FROM daily_review_runs').get()!.summary_json));
  delete summary.themeMetaByCycle[id].lockedCodes;
  delete summary.themeMetaByCycle[id].membersCount;
  db.prepare('UPDATE daily_review_runs SET summary_json = ?').run(JSON.stringify(summary));
  db.prepare(`INSERT INTO theme_cycle_members (cycle_id,code,name,base_kind,base_price)
    VALUES (?, '000099.SZ', '其他概念股', 'start_day', 8)`).run(id);
  db.prepare('UPDATE theme_cycles SET members_count = 11').run();
  const next = await run('2026-12-22');
  expect(next.trackedThemes[0].membersCount).toBe(10);
  expect(next.markdown).toContain('旧周期已按启动日单股归属收紧');
  expect(next.activeCycles.concat(next.fadedCycles)[0].membersCount).toBe(10);
  expect(next.summary.themeMetaByCycle![id].lockedCodes).toEqual(stocks.map((stock) => stock.code));
  // 原成员基准与旧日报保留，收紧名单随每日摘要原子保存。
  expect(db.prepare('SELECT COUNT(*) AS count FROM theme_cycle_members').get()!.count).toBe(11);
  const { loadSavedDailyReview } = await import('../src/worker/daily-review.ts');
  expect((await loadSavedDailyReview(env, '2026-12-21'))!.trackedThemes[0].membersCount).toBe(11);
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({ ok: false, items: [] });
  expect((await run('2026-12-22')).trackedThemes[0].membersCount).toBe(10);
});

it('旧周期启动日归属缺失时显式告警并保留原成员', async () => {
  const first = await run();
  const summary = JSON.parse(String(db.prepare('SELECT summary_json FROM daily_review_runs').get()!.summary_json));
  summary.themeMetaByCycle[first.trackedThemes[0].cycleId].memberSource = 'em_exact';
  delete summary.themeMetaByCycle[first.trackedThemes[0].cycleId].lockedCodes;
  db.prepare('UPDATE daily_review_runs SET summary_json = ?').run(JSON.stringify(summary));
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({ ok: false, items: [] });
  vi.mocked(market.fetchCoreThemeSnapshot).mockResolvedValue({ map: {}, coveredStocks: 0, truncated: true, pagesFetched: 1 });
  const next = await run('2026-12-22');
  expect(next.trackedThemes[0].membersCount).toBe(10);
  expect(next.errors.join('')).toContain('启动日细分归属无法核实');
  expect(next.runStatus).toBe('partial');
});

it('开盘啦主归属不可用时完全停用，不调用东财 F10 或其他当前概念快照', async () => {
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({ ok: false, items: [] });
  const allFine = Object.fromEntries(stocks.map((stock) => [stock.code.slice(0, 6), ['减速器']]));
  vi.mocked(market.fetchCoreThemeSnapshot).mockResolvedValue({ map: allFine, coveredStocks: 10, truncated: false, pagesFetched: 1 });
  vi.mocked(market.fetchThemeMemberCounts).mockResolvedValue({ 减速器: 10 });
  const report = await run();
  expect(report.trackedThemes).toHaveLength(0);
  expect(report.errors.join('')).toContain('未使用其他概念快照替代');
  expect(market.fetchCoreThemeSnapshot).not.toHaveBeenCalled();
  expect(market.fetchThemeMemberCounts).not.toHaveBeenCalled();
  expect(market.fetchThemeMembers).not.toHaveBeenCalled();
});

it('开盘啦恢复之前不把上一轮东财 F10 数据当作概念归属', async () => {
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({ ok: false, items: [] });
  vi.mocked(market.fetchCoreThemeSnapshot).mockResolvedValue({ map: {}, coveredStocks: 0, truncated: true, pagesFetched: 6 });
  const missing = await run();
  expect(missing.trackedThemes).toHaveLength(0);
  vi.mocked(market.fetchCoreThemeSnapshot).mockResolvedValue({
    map: Object.fromEntries(stocks.map((stock) => [stock.code.slice(0, 6), ['减速器']])),
    coveredStocks: 10, truncated: false, pagesFetched: 1,
  });
  expect((await run()).trackedThemes).toHaveLength(0);
  expect(market.fetchCoreThemeSnapshot).not.toHaveBeenCalled();
});

it('KPL 单股主归属分别建周期，股票不会被另一主板块概念重新分组', async () => {
  const extra = stocks.slice(0, 9).map((s, i) => ({ ...s, code: '00002' + i + '.SZ', boards: 2 }));
  const other = extra.map((s) => ({ ...primary[0], code6: s.code.slice(0, 6), plateName: '自动化' }));
  const all = [...primary, ...other];
  vi.mocked(market.fetchPoolsViaStore).mockResolvedValueOnce(new Map([
    ['zt:20261221', { key: 'zt:20261221', ok: true, items: [...stocks, ...extra] }],
    ['dt:20261221', { key: 'dt:20261221', ok: true, items: [] }],
    ['zb:20261221', { key: 'zb:20261221', ok: true, items: [] }],
  ]));
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValueOnce({ ok: true, items: all });
  const report = await run();
  expect(report.trackedThemes.map((item) => [item.themeName, item.ztCount, item.membersCount])).toEqual([['机械', 10, 10], ['自动化', 9, 9]]);
  expect(report.activeCycles.map((item) => item.startZtCount)).toEqual([10, 9]);
  expect(market.fetchCoreThemeSnapshot).not.toHaveBeenCalled();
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

it('旧数据库有十八个活跃周期时归档到五个并显式记录数量收紧', async () => {
  await run('2026-12-21');
  const saved = JSON.parse(String(db.prepare('SELECT summary_json FROM daily_review_runs WHERE trade_date = ?').get('2026-12-21')!.summary_json));
  delete saved.rulesVersion;
  db.prepare('UPDATE daily_review_runs SET summary_json = ? WHERE trade_date = ?').run(JSON.stringify(saved), '2026-12-21');
  for (let n = 1; n <= 18; n++) {
    db.prepare(`INSERT INTO theme_cycles (id,theme_name,start_date,start_zt_count,day_index,status,last_trade_date,created_at,updated_at)
      VALUES (?,?,'2026-12-18',9,2,'active','2026-12-18',?,?)`).run(String(n), `旧板块${n}`, n, n);
  }
  const report = (await loadCurrentDailyReview(env))!;
  expect(report.tradeDate).toBe('2026-12-22');
  expect(report.activeCycles.length).toBeLessThanOrEqual(5);
  expect(report.fadedCycles.filter((cycle) => cycle.fadeReason?.includes('跟踪数量收紧')).length).toBeGreaterThanOrEqual(14);
  expect(report.errors.join('')).toContain('活跃跟踪超过 5 个上限');
  const rerun = (await loadCurrentDailyReview(env))!;
  expect(rerun.activeCycles.length).toBeLessThanOrEqual(5);
  expect(rerun.fadedCycles.filter((cycle) => cycle.fadeReason?.includes('跟踪数量收紧')).length).toBeGreaterThanOrEqual(14);
});

it('同日重跑时已锁定的启动股不能因归属变化进入第二个周期', async () => {
  await run();
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({
    ok: true, items: primary.map((item) => ({ ...item, plateName: '自动化' })),
  });
  const report = await run();
  expect(report.trackedThemes.map((item) => [item.themeName, item.membersCount])).toEqual([['机械', 10]]);
  expect(report.errors.join('')).toContain('唯一归属的启动涨停股不足');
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
  expect(next.trackedThemes[0].attributionSource).toBe('kpl_his');
});

it('历史补跑避免和后来启动的同名周期重叠', async () => {
  db.exec(`INSERT INTO theme_cycles (id,theme_name,start_date,start_zt_count,day_index,status,last_trade_date,created_at,updated_at)
    VALUES ('later','机械','2026-12-22',9,1,'starting','2026-12-22',1,1)`);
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

it('开盘啦宽泛主归属被过滤，部分覆盖时不混入东财概念重分组', async () => {
  const broad = primary.map((item, index) => index === 9 ? { ...item, plateName: '人工智能' } : item);
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValueOnce({ ok: true, items: broad });
  const report = await run();
  expect(report.trackedThemes).toMatchObject([{ themeName: '机械', ztCount: 9, membersCount: 9 }]);
  expect(report.summary.filteredBroadThemes?.map((item) => item.themeName)).toContain('人工智能');
  expect(market.fetchCoreThemeSnapshot).not.toHaveBeenCalled();
});

it('开盘啦部分覆盖时不把缺失个股改由东财 F10 归组', async () => {
  vi.mocked(market.fetchPoolsViaStore).mockResolvedValue(new Map([
    ['zt:20261221', { key: 'zt:20261221', ok: true, items: stocks }],
    ['dt:20261221', { key: 'dt:20261221', ok: true, items: [] }],
    ['zb:20261221', { key: 'zb:20261221', ok: true, items: [] }],
  ]));
  vi.mocked(market.fetchTencentKline).mockResolvedValue({
    bars: ['2026-12-18', '2026-12-21'].map((date) => ({ date, close: 10 })), invalidRows: 0,
  } as Awaited<ReturnType<typeof market.fetchTencentKline>>);
  vi.mocked(market.fetchKaipanlaHisDaBanList).mockResolvedValue({ ok: true, items: primary.slice(0, 8) });
  vi.mocked(market.fetchKaipanlaZhiShuRanking).mockResolvedValue([]);
  expect((await run()).trackedThemes).toHaveLength(0);
  expect(market.fetchCoreThemeSnapshot).toHaveBeenCalledTimes(1);
});
