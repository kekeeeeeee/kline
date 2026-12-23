import { describe, expect, it } from 'vitest';
import {
  buildAuctionData,
  buildOverviewAnalytics,
  buildOverviewMetrics,
  buildStatsRows,
  cleanPool,
  compactDate8,
  computeOpenPct,
  decodeGbk,
  extractAuctionYiziStocks,
  inferExchangeFromDigits,
  isValidDateOnly,
  isoAt,
  normalizeSealTime,
  parseEastmoneyPool,
  parseSecurityCode,
  parseSecurityCodes,
  parseTencentKlinePayload,
  parseTencentQuotes,
  parseTencentTimestamp,
  aggregateKlineBars,
  replayPoints,
  findThemeCandidates,
  evaluateThemeHistory,
  parseClsBreadthPayload,
  parseKaipanlaDaBanListPayload,
  parseKaipanlaPlateStockListPayload,
  parseKaipanlaZhiShuRankingPayload,
  parseKaipanlaZtePayload,
  statsToCsv,
  staleEnvelope,
  type StatsDayInput,
  type ZtPoolStock,
} from '../src/shared/market.ts';

const REF = { code: '600519.SH', exchange: 'SH', symbol: 'sh600519', code6: '600519' };

describe('行情缓存降级', () => {
  it('实时加载失败时保留同交易日最近有效数据并标记 stale', () => {
    const stored = { data: { value: 42 }, meta: { source: 'test', asOf: '2026-12-23T02:00:00.000Z', fetchedAt: '2026-12-23T02:00:05.000Z', status: 'ok', errors: [] } };
    const result = staleEnvelope(stored, { source: 'test', asOf: null, fetchedAt: '2026-12-23T02:01:00.000Z', status: 'unavailable', errors: ['上游超时'] });
    expect(result.data).toEqual({ value: 42 });
    expect(result.meta.status).toBe('partial');
    expect(result.meta.cacheStatus).toBe('stale');
    expect(result.meta.errors).toContain('上游超时');
    expect(result.meta.fetchedAt).toBe(stored.meta.fetchedAt);
    expect(result.meta.asOf).toBe(stored.meta.asOf);
    for (const fetchedAt of ['2026-12-23T02:01:06Z', '2026-12-23T01:59:59Z', '2026-12-24T02:00:06Z']) {
      const failed = { source: 'test', asOf: null, fetchedAt, status: 'unavailable' as const, errors: ['失败'] };
      expect(staleEnvelope(stored, failed).data).toBeNull();
    }
  });
});

describe('周/月K聚合与分时回放', () => {
  const bars = [
    { date: '2026-12-14', open: 10, close: 11, high: 12, low: 9, volume: 100, amountWan: 10, turnoverPct: 1, change: null, pct: null },
    { date: '2026-12-15', open: 11, close: 10, high: 13, low: 8, volume: 200, amountWan: 20, turnoverPct: 2, change: -1, pct: -9.09 },
    { date: '2027-01-02', open: 10, close: 12, high: 14, low: 9, volume: 300, amountWan: 30, turnoverPct: 3, change: 2, pct: 20 },
  ] as const;
  it('aggregates daily bars by ISO week without summing turnover percentage', () => {
    const result = aggregateKlineBars(bars, 'week');
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ date: '2026-W51', open: 10, close: 10, high: 13, low: 8, volume: 300, amountWan: 30, turnoverPct: null });
    expect(result[0].change).toBeNull();
  });
  it('aggregates by calendar month with change from previous aggregate', () => {
    const result = aggregateKlineBars(bars, 'month');
    expect(result).toHaveLength(2);
    expect(result[1]).toMatchObject({ date: '2027-01', open: 10, close: 12, high: 14, low: 9, volume: 300, amountWan: 30, turnoverPct: null });
    expect(result[1].change).toBe(2);
  });
  it('returns only the replay prefix and never fabricates missing points', () => {
    const points = [{ time: '09:30', price: 10 }, { time: '09:31', price: 10.2 }, { time: '09:32', price: 10.1 }];
    expect(replayPoints(points, 2)).toEqual(points.slice(0, 2));
    expect(replayPoints(points, 99)).toEqual(points);
    expect(replayPoints(points, 0)).toEqual([]);
  });
});

describe('竞价题材候选（仅当日精准概念快照）', () => {
  const stock = (code: string, name: string) => ({ code, name, exchange: 'SZ' as const, firstSealTime: '09:25:00', lastSealTime: null, boards: 1, heldLimitUp: true, brokenCount: 0, industry: null, pct: null, turnover: null, amountYi: null, sealYi: null, openPrice: 10, prevClose: 10, openPct: 0 });
  it('只聚合同题材至少两只一字、排除噪声标签且去重个股', () => {
    const a = stock('000001.SZ', '甲'), b = stock('000002.SZ', '乙'), c = stock('600001.SH', '丙');
    const out = findThemeCandidates([a, b, c], { '000001': ['人工智能', '人工智能', '融资融券'], '000002': ['芯片'], '600001': ['芯片'] }, 2);
    expect(out.map((x) => x.name)).toEqual(['芯片']);
    expect(out[0].yiziCount).toBe(2);
    expect(out[0].yiziStocks.map((x) => x.code)).toEqual(['000002.SZ', '600001.SH']);
  });
  it('缺少概念映射或阈值不满足时返回空，不把空当已发酵结论', () => {
    const a = stock('000001.SZ', '甲'); expect(findThemeCandidates([a], {}, 2)).toEqual([]);
    expect(findThemeCandidates([a], { '000001': ['人工智能'] }, 2)).toEqual([]);
  });
});

describe('当前成分回溯的题材发酵判定（非历史点时效）', () => {
  const history = [
    { date: '2026-12-16', ztCodes: ['000001.SZ', '000002.SZ', '600001.SH'], yiziCodes: ['600001.SH'] },
    { date: '2026-12-17', ztCodes: ['000001.SZ'], yiziCodes: ['000001.SZ'] },
  ];
  it('按阈值命中任一交易日涨停>=5或一字>=2', () => {
    const out = evaluateThemeHistory(['000001.SZ', '000002.SZ', '600001.SH', '600002.SH', '300001.SZ'], history, [], 3, 1);
    expect(out.fermented).toBe(true); expect(out.maxZtCount).toBe(3); expect(out.maxYiziCount).toBe(1);
  });
  it('完整20日无事件才判未发酵；有缺口时无法判定而不伪装安全', () => {
    expect(evaluateThemeHistory(['600002.SH'], history, []).fermented).toBe(false);
    expect(evaluateThemeHistory(['600002.SH'], history, ['2026-12-15']).fermented).toBeNull();
    expect(evaluateThemeHistory([], [], ['2026-12-15']).requestedDays).toBe(1);
  });
  it('历史事件足以确认已发酵时，即使有缺失日期也不改判', () => {
    const out = evaluateThemeHistory(['000001.SZ', '000002.SZ', '600001.SH'], history, ['2026-12-15'], 2, 2);
    expect(out.fermented).toBe(true); expect(out.events.length).toBe(1); expect(out.events[0].ztCount).toBe(3);
  });
});

function quoteFields(overrides: Record<number, string> = {}): string {
  const f: string[] = new Array(88).fill('');
  f[0] = '1'; f[1] = '贵州茅台'; f[2] = '600519'; f[3] = '1490.00'; f[4] = '1486.40'; f[5] = '1490.00';
  f[6] = '358'; f[30] = '20261218092753'; f[31] = '3.60'; f[32] = '0.24'; f[33] = '1490.00'; f[34] = '1486.60';
  f[36] = '358'; f[37] = '5334'; f[38] = '0.00'; f[39] = '22.67'; f[43] = '0.23'; f[44] = '18626.22'; f[45] = '18626.22';
  f[46] = '7.79'; f[47] = '1635.04'; f[48] = '1337.76'; f[49] = '0.00'; f[51] = '1490.00';
  for (const [index, value] of Object.entries(overrides)) f[Number(index)] = value;
  return f.join('~');
}

function zt(overrides: Partial<ZtPoolStock> = {}): ZtPoolStock {
  return {
    code: '600001.SH', name: '测试股份', exchange: 'SH', price: 10, pct: 10, amountYuan: 2e8,
    floatMarketCapYuan: 5e9, totalMarketCapYuan: 6e9, turnover: 8, industry: '软件开发',
    boards: 1, firstSealTime: '10:00:00', lastSealTime: '10:00:00', sealFundYuan: 1e8,
    brokenCount: 0, statDays: 1, statCount: 1, ...overrides,
  };
}

describe('证券代码与日期校验', () => {
  it('接受多种规范写法并校验交易所前缀', () => {
    expect(parseSecurityCode('600519.SH')).toMatchObject({ ok: true, value: REF });
    expect(parseSecurityCode('sz000001')).toMatchObject({ ok: true, value: { code: '000001.SZ', exchange: 'SZ', symbol: 'sz000001' } });
    expect(parseSecurityCode('300750')).toMatchObject({ ok: true, value: { code: '300750.SZ' } });
    expect(parseSecurityCode('920002')).toMatchObject({ ok: true, value: { code: '920002.BJ', exchange: 'BJ' } });
    expect(parseSecurityCode('600519.SZ').ok).toBe(false);
    expect(parseSecurityCode('123456').ok).toBe(false);
    expect(parseSecurityCode('../etc/passwd').ok).toBe(false);
    expect(inferExchangeFromDigits('688001')).toBe('SH');
    expect(inferExchangeFromDigits('830001')).toBe('BJ');
  });

  it('批量解析去重、保留非法项错误，并限制数量', () => {
    const r = parseSecurityCodes('600519.SH, sh600519, 000001.SZ, BAD');
    expect(r.items.map((x) => x.code)).toEqual(['600519.SH', '000001.SZ']);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain('BAD');
    expect(parseSecurityCodes('', {}).errors.length).toBeGreaterThan(0);
    expect(parseSecurityCodes('600519.SH,000001.SZ', { max: 1 }).items).toEqual([]);
  });

  it('严格校验真实日历日期与北京时间格式', () => {
    expect(isValidDateOnly('2024-02-29')).toBe(true);
    expect(isValidDateOnly('2026-02-29')).toBe(false);
    expect(isValidDateOnly('2026-13-01')).toBe(false);
    expect(isValidDateOnly('2026-02-30')).toBe(false);
    expect(compactDate8('20261218')).toBe('20261218');
    expect(compactDate8('2026-12-18')).toBe('20261218');
    expect(compactDate8('20260230')).toBeNull();
    expect(isoAt('20261218', '09:25:00')).toBe('2026-12-18T01:25:00.000Z');
    expect(isoAt('2026-12-18', '24:00:00')).toBeNull();
    expect(parseTencentTimestamp('20261218092753')).toBe('2026-12-18T01:27:53.000Z');
    expect(parseTencentTimestamp('20261318092753')).toBeNull();
  });
});

describe('腾讯报价解析（GBK）', () => {
  it('GBK 解码出中文名称', () => {
    const bytes = new Uint8Array([0xb9, 0xf3, 0xd6, 0xdd, 0xc3, 0xa9, 0xcc, 0xa8]); // 贵州茅台
    expect(decodeGbk(bytes)).toBe('贵州茅台');
  });

  it('按腾讯字段映射解析，空字段标 null 并进入 missing，时间转 ISO', () => {
    const text = `v_sh600519="${quoteFields({ 39: '', 51: '--' })}";`;
    const result = parseTencentQuotes(text);
    expect(result.errors).toEqual([]);
    expect(result.quotes).toHaveLength(1);
    const q = result.quotes[0];
    expect(q.code).toBe('600519.SH');
    expect(q.name).toBe('贵州茅台');
    expect(q.price).toBe(1490);
    expect(q.prevClose).toBe(1486.4);
    expect(q.amountWan).toBe(5334);
    expect(q.amountYi).toBeCloseTo(0.5334, 6);
    expect(q.time).toBe('2026-12-18T01:27:53.000Z');
    expect(q.pe).toBeNull();
    expect(q.avgPrice).toBeNull();
    expect(q.missing).toEqual(expect.arrayContaining(['pe', 'avgPrice']));
  });

  it('空报价、字段不足与代码不匹配写入 errors 并跳过', () => {
    const badCode = quoteFields().split('~'); badCode[2] = '600000';
    const short = new Array(10).fill('x').join('~');
    const text = `v_sh600519=""; v_sz000001="${short}"; v_sh600519="${badCode.join('~')}";`;
    const result = parseTencentQuotes(text);
    expect(result.quotes).toEqual([]);
    expect(result.errors.length).toBeGreaterThanOrEqual(2);
    expect(parseTencentQuotes('garbage').errors.length).toBeGreaterThan(0);
  });
});

describe('腾讯日K解析', () => {
  const payload = {
    code: 0,
    data: {
      sh600519: {
        qfqday: [
          ['2026-12-16', '1500.00', '1510.00', '1520.00', '1490.00', '1000.00', {}, '0.30', '15000.00', ''],
          ['2026-12-15', '1480.00', '1500.00', '1505.00', '1470.00', '2000.00', {}, '', '30000.00', ''],
          ['2026-12-17', '1510.00', '1520.00', '1530.00', '1500.00', '1500.00', {}, '0.45', '23000.00', ''],
          ['bad-date', '1', '2', '3', '0', '1', {}, '', '', ''],
          ['2026-12-18', '1520.00', '1510.00', '1550.00', '1515.00', '800.00', {}, '', '12000.00', ''],
        ],
        qt: { sh600519: ['1', '贵州茅台'] },
      },
    },
  };

  it('识别 qfq 键、排序去重、计算涨跌额/涨跌幅并跳过非法行', () => {
    const r = parseTencentKlinePayload(payload, 'sh600519', 'qfq');
    expect(r.error).toBeNull();
    expect(r.name).toBe('贵州茅台');
    expect(r.invalidRows).toBe(2);
    expect(r.bars.map((b) => b.date)).toEqual(['2026-12-15', '2026-12-16', '2026-12-17']);
    expect(r.bars[0]).toMatchObject({ open: 1480, close: 1500, change: null, pct: null, turnoverPct: null, amountWan: 30000 });
    expect(r.bars[1].change).toBe(10);
    expect(r.bars[1].pct).toBeCloseTo(0.67, 2);
  });

  it('复权键缺失不冒充日K；错误响应给出 error', () => {
    expect(parseTencentKlinePayload(payload, 'sh600519', 'hfq').error).toContain('hfqday');
    expect(parseTencentKlinePayload(payload, 'sh600519', 'none').error).toContain('day');
    expect(parseTencentKlinePayload({ code: 1 }, 'sh600519', 'qfq').error).toContain('code=1');
    expect(parseTencentKlinePayload(null, 'sh600519', 'qfq').error).not.toBeNull();
  });
});

describe('东财涨跌停池解析与清洗', () => {
  it('解析涨停池字段（价格 /1000、封板时间、封板资金）并过滤 ST/重复', () => {
    const payload = {
      rc: 0,
      data: {
        tc: 3,
        pool: [
          { c: '600001', m: 1, n: '测试股份', p: 11000, zdp: 10.01, amount: 2e8, ltsz: 5e9, tshare: 6e9, hs: 8.2, lbc: 2, fbt: 92500, lbt: 93021, fund: 1e8, zbc: 1, hybk: '软件开发', zttj: { days: 2, ct: 2 } },
          { c: '600002', m: 1, n: '*ST风险', p: 5000, zdp: 5, amount: 1e7, lbc: 1, fbt: 100000 },
          { c: '600001', m: 1, n: '测试股份', p: 11000, zdp: 10.01, lbc: 2, fbt: 92500 },
        ],
      },
    };
    const r = parseEastmoneyPool(payload, 'zt');
    expect(r.error).toBeNull();
    expect(r.rawCount).toBe(3);
    expect(r.items[0]).toMatchObject({ code: '600001.SH', price: 11, boards: 2, firstSealTime: '09:25:00', lastSealTime: '09:30:21', sealFundYuan: 1e8, brokenCount: 1, statDays: 2, statCount: 2 });
    expect(cleanPool(r.items).map((x) => x.code)).toEqual(['600001.SH']);
    expect(normalizeSealTime(92500)).toBe('09:25:00');
    expect(normalizeSealTime('0')).toBeNull();
  });

  it('data 为 null / tc 与明细不一致时报错，空池是合法空数组', () => {
    expect(parseEastmoneyPool({ rc: 0, data: null }, 'dt').error).toContain('未返回数据');
    expect(parseEastmoneyPool({ rc: 0, data: { tc: 8, pool: [] } }, 'dt').error).toContain('声明 8 条');
    const empty = parseEastmoneyPool({ rc: 0, data: { tc: 0, pool: [] } }, 'dt');
    expect(empty.error).toBeNull();
    expect(empty.items).toEqual([]);
  });
});

describe('大盘概览指标与情绪分析', () => {
  it('缺失的池返回 null 而不是 0 家', () => {
    const m = buildOverviewMetrics({ zt: [zt({ boards: 1 }), zt({ code: '600002.SH', boards: 3 })], zb: null, dt: null });
    expect(m).toMatchObject({ ztCount: 2, zbCount: null, dtCount: null, lianbanCount: 1, maxBoard: 3, zbRate: null, sealRate: null, ztDtRatio: null });
    expect(buildOverviewMetrics({ zt: null, zb: null, dt: null })).toBeNull();
  });

  it('完整输入时产出与 Python 参考一致的八阶段结构；缺指数时返回 null', () => {
    const metrics = buildOverviewMetrics({
      zt: [zt({ boards: 1 }), zt({ code: '600002.SH', boards: 2 }), zt({ code: '600003.SH', boards: 4 })],
      zb: [zt({ code: '600004.SH' }) as any],
      dt: [],
    });
    const a = buildOverviewAnalytics(metrics, 0.3);
    expect(a).not.toBeNull();
    expect(a!.cycle.stages).toEqual(['退潮', '冰点', '试错', '启动', '确认', '主升', '高潮', '分歧']);
    expect(a!.cycle.stages).toContain(a!.cycle.current);
    expect(a!.profit.items).toHaveLength(4);
    expect(a!.loss.items).toHaveLength(4);
    expect(a!.position.pct).toBeGreaterThan(0);
    expect(a!.attack.tag).toBeTruthy();
    expect(buildOverviewAnalytics(metrics, null)).toBeNull();
  });
});

describe('近N日统计与 CSV', () => {
  const day1: StatsDayInput = {
    date: '2026-12-16',
    zt: [zt({ boards: 1, pct: 10 }), zt({ code: '600002.SH', boards: 2, pct: 10, sealFundYuan: 2e8 })],
    zb: [], dt: [], prevZt: null, amountYi: 10000,
  };
  const day2: StatsDayInput = {
    date: '2026-12-17',
    zt: [zt({ boards: 5, name: '高标,A', pct: 10 }), zt({ code: '600002.SH', boards: 3, pct: -2 }), zt({ code: '600003.SH', boards: 3, pct: 4 })],
    zb: [],
    dt: [],
    prevZt: [
      { ...zt({ code: '600001.SH', pct: 10 }), limitUpPrice: 10, amplitude: 1, prevSealTime: '10:00:00', prevBoards: 1 },
      { ...zt({ code: '600002.SH', pct: -2 }), limitUpPrice: 10, amplitude: 1, prevSealTime: '10:00:00', prevBoards: 2 },
    ],
    amountYi: 12000, prevZbPerf: 1.5, upCount: 3000, downCount: 2000,
  };

  it('按非 ST 去重口径统计连板/最高板文本，差值对比前一交易日，昨涨停/昨连板表现取均值', () => {
    const rows = buildStatsRows([day1, day2]);
    expect(rows[0]).toMatchObject({ date: '2026-12-16', ztCount: 2, lianban: 1, ztDiff: null, maxBoard: 2, maxBoardText: '测试股份(2板)' });
    expect(rows[1]).toMatchObject({
      date: '2026-12-17', ztCount: 3, ztDiff: 1, dtCount: 0, dtDiff: 0, lianban: 3, lianbanDiff: 2,
      lb2: 0, lb3: 2, lb4: 0, lb5Plus: 1, maxBoard: 5, maxBoardText: '高标,A(5板)',
      zbCount: 0, zbRate: 0, amountYi: 12000, amountDiffPct: 20, prevZtPerf: 4, prevLbPerf: -2,
      prevZbPerf: 1.5, upCount: 3000, downCount: 2000,
    });
  });

  it('池缺失时统计字段为 null 且不恶化成 0', () => {
    const rows = buildStatsRows([{ ...day1, zt: null, zb: null, dt: null }, { ...day2, zb: null, dt: null, prevZt: null }]);
    expect(rows[0]).toMatchObject({ ztCount: null, lianban: null, maxBoardText: null, zbRate: null });
    expect(rows[1]).toMatchObject({ ztCount: 3, ztDiff: null, dtCount: null, dtDiff: null, zbCount: null, zbRate: null, prevZtPerf: null, prevLbPerf: null });
  });

  it('CSV 带 BOM/CRLF/中文表头，null 为空单元格，并防护公式注入与引号', () => {
    const rows = buildStatsRows([day1, { ...day2, zt: day2.zt!.map((x) => ({ ...x, name: x.boards === 5 ? '=cmd' : x.name })), zb: null }]);
    const csv = statsToCsv(rows);
    expect(csv.startsWith('\uFEFF日期,涨停家数')).toBe(true);
    expect(csv).toContain('\r\n');
    expect(csv.split('\r\n')[0]).toContain('昨日炸板表现(%)');
    expect(csv).toContain("'=cmd(5板)");
    const withComma = statsToCsv([{ ...rows[0], maxBoardText: '高标,股份' }]);
    expect(withComma).toContain('"高标,股份"');
    expect(csv).not.toContain('undefined');
    expect(csv).not.toContain('NaN');
  });
});

describe('财联社涨跌家数与开盘啦历史张停表现解析', () => {
  it('解析财联社全市场涨跌分布并拒绝无效或全零响应', () => {
    expect(parseClsBreadthPayload({ code: 200, data: { up_down_dis: { rise_num: 4389, fall_num: 744 } } })).toEqual({
      upCount: 4389,
      downCount: 744,
    });
    expect(parseClsBreadthPayload({ code: 500, data: { up_down_dis: { rise_num: 100, fall_num: 50 } } })).toBeNull();
    expect(parseClsBreadthPayload({ code: 200, data: { up_down_dis: { rise_num: 0, fall_num: 0 } } })).toBeNull();
    expect(parseClsBreadthPayload({ code: 200, data: {} })).toBeNull();
  });

  it('解析开盘啦 ZhangTingExpression 并拦截 longhuvip.com 风控假数据与 errcode', () => {
    const ok = parseKaipanlaZtePayload({
      errcode: '0',
      info: [40, 8, 2, 0, 20, 33.3333, 0, 25.3731, 1.966, 2.926, -0.871, '题材存在炒作机会'],
    });
    expect(ok).toEqual({
      lb2: 8,
      lb3: 2,
      lb4Plus: 0,
      zbRate: 25.37,
      prevZtPerf: 1.97,
      prevLbPerf: 2.93,
      prevZbPerf: -0.87,
    });
    expect(parseKaipanlaZtePayload({ errcode: '1020', errmsg: '参数出错' })).toBeNull();
    expect(parseKaipanlaZtePayload({ list: [['longhuvip.com', 'longhuvip.com']] })).toBeNull();
    expect(parseKaipanlaZtePayload({ errcode: '0', info: [1, 2, 3] })).toBeNull();
  });

  it('解析开盘啦强弱榜、历史涨停主板块与核心股池，并拦截假数据与 errcode', () => {
    const rank = parseKaipanlaZhiShuRankingPayload({
      errcode: '0',
      list: [['801115', '海南', 5026, 2.431], ['801001', '芯片', 4483, -1.064]],
    });
    expect(rank).toEqual([
      { plateId: '801115', name: '海南', strength: 5026, pct: 2.43 },
      { plateId: '801001', name: '芯片', strength: 4483, pct: -1.06 },
    ]);
    expect(parseKaipanlaZhiShuRankingPayload({ errcode: '1020', list: [] })).toBeNull();
    expect(parseKaipanlaZhiShuRankingPayload({ errcode: '0', list: [['longhuvip.com', 'longhuvip.com', 0, 0]] })).toBeNull();

    const dabanRow = new Array(28).fill('');
    dabanRow[0] = '000503';
    dabanRow[1] = '国新健康';
    dabanRow[9] = '2连板';
    dabanRow[10] = 2;
    dabanRow[11] = '免税、海南+免税, 海南，';
    dabanRow[16] = '海南';
    dabanRow[26] = '801115';
    const daban = parseKaipanlaDaBanListPayload({ errcode: '0', list: [dabanRow] });
    expect(daban.ok).toBe(true);
    expect(daban.items[0]).toEqual({
      code6: '000503',
      name: '国新健康',
      plateName: '海南',
      plateId: '801115',
      reasonTags: ['免税', '海南'],
      boardsText: '2连板',
      boards: 2,
    });
    expect(parseKaipanlaDaBanListPayload({ errcode: '1020', list: [] })).toEqual({ items: [], ok: false });
    expect(parseKaipanlaDaBanListPayload({ errcode: '0', list: [['longhuvip.com']] })).toEqual({ items: [], ok: false });

    const core = parseKaipanlaPlateStockListPayload({ errcode: '0', list: [['000503', '国新健康'], ['000503', '国新健康']] });
    expect(core).toEqual([{ code6: '000503', name: '国新健康' }]);
  });
});

describe('竞价一字可核验部分与显式不完整', () => {
  it('只取 09:25 首次封板、去重、区分封住/炸板并计算开盘涨幅', () => {
    const held = zt({ code: '600001.SH', name: '一字封住', boards: 2, firstSealTime: '09:25:01', lastSealTime: '09:25:01' });
    const notYizi = zt({ code: '600002.SH', name: '盘中封板', firstSealTime: '10:01:00' });
    const broken = { ...zt({ code: '300001.SZ', name: '一字炸板', firstSealTime: '09:25:00' }), exchange: 'SZ' as const };
    const stocks = extractAuctionYiziStocks([held, notYizi, held], [broken as any], { '600001': { open: 11, prevClose: 10 } });
    expect(stocks.map((s) => s.code)).toEqual(['600001.SH', '300001.SZ']);
    expect(stocks[0]).toMatchObject({ heldLimitUp: true, boards: 2, openPct: 10, openPrice: 11, prevClose: 10 });
    expect(stocks[1]).toMatchObject({ heldLimitUp: false, boards: null, openPct: null });
    expect(computeOpenPct(11, 0)).toBeNull();
    expect(computeOpenPct(-1, 10)).toBeNull();
    expect(computeOpenPct(10, 11)).toBeCloseTo(-9.09, 2);
  });

  it('即使全部核验成功 complete 仍为 false，notComputed 明确列出未执行内容', () => {
    const held = zt({ code: '600001.SH', name: '一字封住', boards: 2, firstSealTime: '09:25:00' });
    const data = buildAuctionData({
      date: '2026-12-18', latestTradingDate: '2026-12-18', zt: [held], zb: [],
      openPrices: { '600001': { open: 11, prevClose: 10 } },
    });
    expect(data.complete).toBe(false);
    expect(data.yiziCount).toBe(1);
    expect(data.heldCount).toBe(1);
    expect(data.openPctVerified).toBe(1);
    expect(data.openPctMissing).toBe(0);
    expect(data.notComputed).toEqual(expect.arrayContaining(['candidateThemes', 'breakoutThemes', 'strategy20cm', 'strategyPositionBoard']));
    expect(data.unverified.length).toBeGreaterThan(0);
    expect(data.summary).toContain('不完整');
    const empty = buildAuctionData({ date: '2026-12-18', latestTradingDate: '2026-12-17', zt: [], zb: [], openPrices: {} });
    expect(empty.complete).toBe(false);
    expect(empty.isLatestTradingDay).toBe(false);
    expect(empty.unverified.length).toBeGreaterThan(0);
  });
});
