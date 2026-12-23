import { describe, expect, it } from 'vitest';
import { clsPool, coverage, mergeSnapshot, nextRun, rotate } from '../src/shared/reliability.ts';
import { isoAt } from '../src/shared/market.ts';

const date = '2026-12-23';
const record = { secu_code: 'sz003043', secu_name: '华亚智能', change: 0.0999, last_px: 45.9, limit_up_days: 1, time: date + ' 09:36:42', num_stocks: 1, is_st: 0 };
describe('财联社池边界', () => {
  it('按原始条数核验，再清洗 ST，不推断首封', () => {
    const data = [{ ...record, num_stocks: 2 }, { ...record, num_stocks: 2, secu_code: 'sh600519', is_st: 1 }];
    expect(clsPool({ code: 200, data }, 'zt', date)).toMatchObject([{ code: '003043.SZ', pct: 9.99, boards: 1, firstSealTime: null, brokenCount: null }]);
  });
  it('拒绝日期错位、缺字段、条数不一致及无日期空池', () => {
    for (const data of [[], [{ ...record, num_stocks: 2 }], [{ ...record, time: '2026-12-22 09:31:00' }], [{ ...record, is_st: undefined }]]) {
      expect(() => clsPool({ code: 200, data }, 'zt', date)).toThrow();
    }
    expect(() => clsPool({ code: 400, data: [record] }, 'zt', date)).toThrow();
  });
});

describe('分时采集', () => {
  it('乱序短响应补缺，不重复、不回退、不跨日', () => {
    const point = (time: string, price: number) => ({ time, price, cumVolume: null, cumAmount: null, pct: null });
    const latest = { code: '600519.SH', name: '贵州茅台', date, prevClose: null, collectedAt: isoAt(date)!, points: [point('09:31', 10), point('09:33', 12)] };
    const earlier = { ...latest, collectedAt: isoAt(date, '09:32:00')!, points: [point('09:31', 9), point('09:32', 11)] };
    expect(mergeSnapshot(latest, earlier).points.map(item => item.price)).toEqual([10, 11, 12]);
    expect(mergeSnapshot(earlier, latest).points).toEqual(mergeSnapshot(latest, earlier).points);
    expect(() => mergeSnapshot(latest, { ...earlier, date: '2026-12-22' })).toThrow();
    expect(coverage(latest.points).gaps).toEqual(['09:32', '09:34–11:30', '13:01–15:00']);
  });
  it('去重轮转覆盖后排，午休、周末跳过常规采集', () => {
    const codes = Array.from({ length: 95 }, (_, index) => String(index).padStart(6, '0'));
    const first = rotate([...codes, ...codes], '', 40);
    const second = rotate(codes, first.at(-1)!, 40);
    const third = rotate(codes, second.at(-1)!, 40);
    expect(new Set([...first, ...second, ...third]).size).toBe(95);
    expect(nextRun(Date.parse(isoAt(date, '11:36:00')!))).toBe(Date.parse(isoAt(date, '13:00:00')!));
    expect(nextRun(Date.parse(isoAt('2026-12-25', '15:21:00')!))).toBe(Date.parse(isoAt('2026-12-28', '09:15:00')!));
  });
});
