import { describe, expect, it } from 'vitest';
import {
  buildLimitUp, calculatePopularity, defaultWeights, parseBreadth, parseConcepts, parseList, parsePlates, parseReasons,
  type Entry, type Lists, type Ranking,
} from '../src/shared/boards.ts';
import { isTradingSession, parseEastmoneyPool } from '../src/shared/market.ts';

const date = '2026-12-21';
const date8 = '20261221';

describe('涨停监控的日期与统计口径', () => {
  const stock = { c: '000001', n: '甲股', fbt: 92500, lbc: 2, zbc: 0, fund: 30000, ltsz: 1000000 };
  const zt = parseEastmoneyPool({ data: { pool: [stock, { ...stock, c: '000002', zbc: 1, lbc: 1 }] } }, 'zt').items;
  const zb = parseEastmoneyPool({ data: { pool: [{ ...stock, c: '000003' }] } }, 'zb').items;
  it('按池计算封板率，竞价封板后曾开板的个股不计一字', () => {
    const data = buildLimitUp(date, zt, zb, [], { '000001.SZ': '回购' }, null);
    expect(data.stats).toMatchObject({ lianban: 1, maxBoards: 2, yizi: 1, sealFundYuan: 60000 });
    expect(data.stats.sealRate).toBeCloseTo(200 / 3);
    expect(data.stocks?.[0]).toMatchObject({ sealPct: 3, reason: '回购', yizi: true });
    expect(data.stocks?.[1]).toMatchObject({ reason: null, yizi: false });
  });
  it('一字板只接受演示页定义的 09:25:00 首封', () => {
    const late = parseEastmoneyPool({ data: { pool: [{ ...stock, c: '000003', fbt: 92501 }] } }, 'zt').items;
    expect(buildLimitUp(date, late, [], [], {}, null).stats.yizi).toBe(0);
    expect(buildLimitUp(date, late, [], [], {}, null).stocks?.[0].yizi).toBe(false);
  });
  it('缺失封单、连板、开板信息或行情池时保留缺失状态', () => {
    const incomplete = [{ ...zt[0], sealFundYuan: null, boards: null, brokenCount: null }];
    const data = buildLimitUp(date, incomplete, null, null, {}, null);
    expect(Object.values(data.stats).every((v) => v === null)).toBe(true);
    expect(data.stocks?.[0].sealPct).toBeNull();
    expect(buildLimitUp(date, [], [], [], {}, null).stats.sealRate).toBeNull();
    expect(buildLimitUp(date, null, zb, [], {}, null).stocks).toBeNull();
  });
  it('拒绝跨日原因和错页，概念只用同日涨幅并剔除噪声标签', () => {
    const payload = { status_code: 0, data: { date: date8, page: { page: 1, count: 2 }, info: [{ code: '000001', reason_type: '回购' }] } };
    expect(parseReasons(payload, date8, 1)?.reasons).toEqual({ '000001.SZ': '回购' });
    expect(parseReasons(payload, '20261218', 1)).toBeNull();
    expect(parseReasons(payload, date8, 2)).toBeNull();
    const f124 = Date.parse(date + 'T10:00:00+08:00') / 1000;
    const diff = [{ f14: '昨日涨停', f3: 10, f124 }, { f14: '甲', f3: null, f124 }, { f14: '乙', f3: 2.6, f124 }];
    const concepts = { rc: 0, data: { diff, total: 3 } };
    expect(parseConcepts(concepts, date)).toEqual([{ name: '乙', pct: 2.6 }, { name: '甲', pct: null }]);
    expect(parseConcepts(concepts, '2026-12-18')?.every((s) => s.pct === null)).toBe(true);
  });
  it('上涨、平盘与分档分别保留真实零值和缺失值', () => {
    const data = parseBreadth({ code: 200, data: { up_down_dis: { rise_num: 5, fall_num: 6, flat_num: 0, up_2: 0 } } });
    expect(data?.flat).toBe(0);
    expect(data?.bands[0].count).toBe(0);
    expect(data?.bands[1].count).toBeNull();
  });
  it('按演示页的东财 fenbu 计算历史涨跌分档', () => {
    const data = parseBreadth({ data: { fenbu: [{ '10': 2 }, { '5': 3 }, { '0': 4 }, { '-3': 5 }, { '-10': 6 }] } });
    expect(data).toMatchObject({ up: 5, flat: 4, down: 11 });
    expect(data?.bands.map((item) => item.count)).toEqual([2, 0, 3, 0, 4, 5, 0, 0, 6]);
  });
  it('按北京时间处理开盘、午休、收盘和周末', () => {
    const times = ['09:29', '09:30', '11:30', '13:00', '15:00'];
    expect(times.map((t) => isTradingSession(Date.parse(date + 'T' + t + ':00+08:00')))).toEqual([false, true, false, true, false]);
    expect(isTradingSession(Date.parse('2026-12-20T10:00:00+08:00'))).toBe(false);
  });
});

describe('人气榜权重、分歧和缺源', () => {
  const rank = (...codes: string[]): Ranking<Entry> => ({
    items: codes.length ? codes.map((code, i) => ({ code, name: null, rank: i + 1, concepts: [], tag: null })) : null,
    fetchedAt: date, error: codes.length ? null : '不可用',
  });
  const lists: Lists = { ths24: rank('甲', '乙'), eastmoney: rank('乙', '甲'), ths1: rank('甲', '丙'), xueqiu: rank() };
  it('按真实榜长和有效权重归一化，单榜名次不计算分歧与共识', () => {
    const result = calculatePopularity(lists, defaultWeights);
    expect(result.total).toBe(90);
    expect(result.threshold).toBe(2);
    expect(result.rows.map((s) => s.score)).toEqual([100, 85.7, 7.1]);
    expect(result.rows[0].appear).toBe(3);
    expect(result.rows[1].deviation).toBe(0.5);
    expect(result.rows[1].consensus).toBe(Math.round(100 / (1 + 0.5 / 7)));
    expect(result.rows[2].consensus).toBeNull();
    expect(calculatePopularity({ ...lists, xueqiu: rank('丙') }, defaultWeights).threshold).toBe(3);
  });
  it('零权重排除该榜，平分按代码稳定排序，全部失败返回空榜', () => {
    const result = calculatePopularity({ ...lists, ths24: rank('b', 'a'), eastmoney: rank('a', 'b') }, { ...defaultWeights, ths1: 0 });
    expect(result.rows.map((s) => s.code)).toEqual(['a', 'b']);
    expect(calculatePopularity({ ths24: rank(), eastmoney: rank(), ths1: rank(), xueqiu: rank() }, defaultWeights).rows).toEqual([]);
    expect(calculatePopularity(lists, { ths24: 0, eastmoney: 0, ths1: 0, xueqiu: 0 }).rows).toEqual([]);
  });
  it('统一交易所后缀，防止重复排名或异常响应进入计分', () => {
    const row = { sc: 'BJ920001', rk: 1 };
    expect(parseList('eastmoney', { code: 0, data: [row] })?.[0].code).toBe('920001.BJ');
    expect(parseList('eastmoney', { code: 0, data: [row, row] })).toBeNull();
    expect(parseList('xueqiu', { error_code: '400016' })).toBeNull();
    expect(parseList('xueqiu', { data: { items: [{ code: 'SZ000001', rank: 0 }, { code: 'SZ000002', rank: 0 }] } })?.map((item) => item.rank)).toEqual([1, 2]);
    const plate = { code: '885459', name: '网络安全', order: 1, rate: '162345', hot_rank_chg: -1 };
    expect(parsePlates({ status_code: 0, data: { plate_list: [plate] } })?.[0]).toMatchObject({ heat: 162345, change: -1 });
  });
});
