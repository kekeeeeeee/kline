import { describe, expect, it } from 'vitest';
import {
  aggregateFermentedThemes,
  aggregateKplPrimaryThemes,
  aggregateTightenedEmThemes,
  buildThemeDailyReview,
  computeCycleDayIndex,
  dailyReviewToCsv,
  evaluateThemeFade,
  isStrictUnopenedYizi,
  pickBestEmOverlapBoard,
  pickThemeHeightLeader,
  renderDailyReviewMarkdown,
  resolveMemberBaseline,
  type ThemeDtStock,
  type ThemeMemberBaseline,
} from '../src/shared/dailyReview.ts';
import type { DtPoolStock, KlineBar, ZtPoolStock } from '../src/shared/market.ts';

function makeZt(overrides: Partial<ZtPoolStock> = {}): ZtPoolStock {
  return {
    code: '000001.SZ',
    name: '甲股',
    exchange: 'SZ',
    price: 11,
    pct: 10,
    amountYuan: 5e8,
    floatMarketCapYuan: 5e9,
    totalMarketCapYuan: 6e9,
    turnover: 6,
    industry: '软件',
    boards: 1,
    firstSealTime: '10:00:00',
    lastSealTime: '10:00:00',
    sealFundYuan: 1e8,
    brokenCount: 0,
    statDays: 1,
    statCount: 1,
    ...overrides,
  };
}

function makeDt(overrides: Partial<DtPoolStock> = {}): DtPoolStock {
  return {
    code: '000002.SZ',
    name: '乙股',
    exchange: 'SZ',
    price: 9,
    pct: -10,
    amountYuan: 3e8,
    floatMarketCapYuan: 4e9,
    totalMarketCapYuan: 5e9,
    turnover: 5,
    industry: '软件',
    pe: 20,
    sealFundYuan: 5e7,
    lastSealTime: '14:30:00',
    boardAmountYuan: 1e8,
    consecutiveDownDays: 1,
    openCount: 0,
    ...overrides,
  };
}

function makeBar(date: string, close: number): KlineBar {
  return {
    date,
    open: close * 0.98,
    close,
    high: close * 1.01,
    low: close * 0.97,
    volume: 1000,
    amountWan: 1000,
    turnoverPct: 3,
    change: null,
    pct: null,
  };
}

describe('盘后板块发酵聚合与一字板口径', () => {
  it('严格按照涨停家数 > 8 家筛选发酵板块（8 家不入围，9 家入围），并排除 ST 与噪声概念', () => {
    const ztList: ZtPoolStock[] = [];
    for (let i = 1; i <= 9; i++) {
      ztList.push(makeZt({ code: `00000${i}.SZ`, name: `算力${i}` }));
    }
    // 1 只 ST 不应被计入
    ztList.push(makeZt({ code: '000099.SZ', name: '*ST测试' }));
    const concepts: Record<string, string[]> = {};
    for (let i = 1; i <= 9; i++) {
      concepts[`00000${i}`] = i <= 8 ? ['算力租赁', '人形机器人', '融资融券'] : ['算力租赁', '融资融券'];
    }
    concepts['000099'] = ['人形机器人'];

    const res = aggregateFermentedThemes(ztList, concepts);
    expect(res.map((r) => r.themeName)).toEqual(['算力租赁']);
    expect(res[0].ztCount).toBe(9);
  });

  it('未开板一字板要求 09:25 首封且炸板数为 0，并校验 OHLC 无上下影开板', () => {
    const strict = makeZt({ firstSealTime: '09:25:00', brokenCount: 0 });
    const tBoard = makeZt({ firstSealTime: '09:25:00', brokenCount: 1 });
    const normal = makeZt({ firstSealTime: '09:35:00', brokenCount: 0 });

    expect(isStrictUnopenedYizi(strict, { open: 11, high: 11, low: 11, close: 11 })).toEqual({ yizi: true, ohlcVerified: true });
    expect(isStrictUnopenedYizi(strict, { open: 10.9, high: 11, low: 10.8, close: 11 })).toEqual({ yizi: false, ohlcVerified: true });
    expect(isStrictUnopenedYizi(tBoard).yizi).toBe(false);
    expect(isStrictUnopenedYizi(normal).yizi).toBe(false);
  });
});

describe('涨幅起点口径：首板按启动日 vs 身位板按自身首板日', () => {
  const calendar = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21'];

  it('启动日为首板(boards=1)或未涨停时，从板块启动日算起，基准取启动日前收', () => {
    const bars = [
      makeBar('2026-12-17', 10.0),
      makeBar('2026-12-18', 11.0),
    ];
    const firstBoard = resolveMemberBaseline({
      code: '000001.SZ',
      name: '首板股',
      startDate: '2026-12-18',
      calendar,
      startDayBoards: 1,
      qfqBars: bars,
    });
    expect(firstBoard.baseKind).toBe('start_day');
    expect(firstBoard.originFirstBoardDate).toBe('2026-12-18');
    expect(firstBoard.baseDate).toBe('2026-12-17');
    expect(firstBoard.basePrice).toBe(10.0);
  });

  it('启动日为身位板(boards=3)时，回溯到该股自身连板首板日的前一交易日收盘价', () => {
    const bars = [
      makeBar('2026-12-15', 10.0), // 首板日前一交易日（基准）
      makeBar('2026-12-16', 11.0), // 首板日（1板）
      makeBar('2026-12-17', 12.1), // 2板
      makeBar('2026-12-18', 13.31), // 板块启动日当天（3板身位板）
    ];
    const pos = resolveMemberBaseline({
      code: '000002.SZ',
      name: '身位板',
      startDate: '2026-12-18',
      calendar,
      startDayBoards: 3,
      qfqBars: bars,
    });
    expect(pos.baseKind).toBe('position_first_board');
    expect(pos.originFirstBoardDate).toBe('2026-12-16');
    expect(pos.baseDate).toBe('2026-12-15');
    expect(pos.basePrice).toBe(10.0);
  });
});

describe('启动日专项、周期跟踪与退潮判定', () => {
  it('启动日准确输出连板>1、未开板一字板、成交额>30亿涨停、高度票与超40%清单', () => {
    const members: ThemeMemberBaseline[] = [
      { code: '600001.SH', name: '身位龙', baseKind: 'position_first_board', startDayBoards: 4, originFirstBoardDate: '2026-12-16', baseDate: '2026-12-15', basePrice: 10.0 },
      { code: '000001.SZ', name: '一字先手', baseKind: 'start_day', startDayBoards: 2, originFirstBoardDate: '2026-12-18', baseDate: '2026-12-17', basePrice: 10.0 },
      { code: '300001.SZ', name: '大成交20cm', baseKind: 'start_day', startDayBoards: 1, originFirstBoardDate: '2026-12-21', baseDate: '2026-12-18', basePrice: 20.0 },
      { code: '000002.SZ', name: '趋势中军', baseKind: 'start_day', startDayBoards: null, originFirstBoardDate: '2026-12-21', baseDate: '2026-12-18', basePrice: 10.0 },
    ];
    const ztPool: ZtPoolStock[] = [
      makeZt({ code: '600001.SH', name: '身位龙', exchange: 'SH', boards: 4, price: 14.64, pct: 10.0, amountYuan: 12e8, sealFundYuan: 3e8, firstSealTime: '09:40:00', brokenCount: 0 }),
      makeZt({ code: '000001.SZ', name: '一字先手', exchange: 'SZ', boards: 2, price: 12.1, pct: 10.0, amountYuan: 4e8, sealFundYuan: 5e8, firstSealTime: '09:25:00', brokenCount: 0 }),
      makeZt({ code: '300001.SZ', name: '大成交20cm', exchange: 'SZ', boards: 1, price: 24.0, pct: 20.0, amountYuan: 35e8, sealFundYuan: 2e8, firstSealTime: '10:15:00', brokenCount: 0 }),
    ];

    const review = buildThemeDailyReview({
      cycleId: 'c1',
      themeName: '商业航天',
      cycleNo: 1,
      startDate: '2026-12-21',
      startPrevDate: '2026-12-18',
      tradeDate: '2026-12-21',
      dayIndex: 1,
      members,
      membersComplete: true,
      ztPool,
      zbPool: [],
      dtPool: [],
      marketByCode: {
        '600001.SH': { price: 14.64, dailyPct: 10.0, amountYi: 12, turnover: 8, open: 13.5, high: 14.64, low: 13.3 },
        '000001.SZ': { price: 12.1, dailyPct: 10.0, amountYi: 4, turnover: 2, open: 12.1, high: 12.1, low: 12.1 },
        '300001.SZ': { price: 24.0, dailyPct: 20.0, amountYi: 35, turnover: 15, open: 20.5, high: 24.0, low: 20.2 },
        '000002.SZ': { price: 10.5, dailyPct: 5.0, amountYi: 8, turnover: 4, open: 10.0, high: 10.6, low: 9.9 },
      },
      prevLeaders: [],
    });

    expect(review.isStartDay).toBe(true);
    expect(review.status).toBe('starting');
    expect(review.heightLeader?.primary.code).toBe('600001.SH');
    expect(review.heightLeader?.maxBoards).toBe(4);
    expect(review.topGainer?.code).toBe('600001.SH');
    expect(review.topGainer?.cumGainPct).toBe(46.4);
    expect(review.over40Stocks.map((s) => s.code)).toEqual(['600001.SH']);
    expect(review.startMultiBoardStocks.map((s) => s.code)).toEqual(['600001.SH', '000001.SZ']);
    expect(review.startYiziStocks.map((s) => s.code)).toEqual(['000001.SZ']);
    expect(review.startOver30YiZtStocks.map((s) => s.code)).toEqual(['300001.SZ']);
  });

  it('退潮判定：龙头个股大跌或板块批量地板（>=3家跌停）即触发退潮', () => {
    const leaderDrop = evaluateThemeFade({
      dayIndex: 3,
      prevLeaders: [{ code: '600001.SH', name: '身位龙', role: '高度龙头' }],
      todayDtStocks: [],
      todayZtCodes: new Set(),
      todayPctByCode: { '600001.SH': -8.2 },
    });
    expect(leaderDrop.faded).toBe(true);
    expect(leaderDrop.triggerKind).toBe('leader_drop');
    expect(leaderDrop.reason).toContain('龙头大跌');

    const dtList: ThemeDtStock[] = [1, 2, 3].map((i) => ({
      code: `00000${i}.SZ`,
      name: `跌停${i}`,
      exchange: 'SZ',
      price: 9,
      pct: -10,
      amountYi: 3,
      sealYi: 1,
      consecutiveDownDays: 1,
    }));
    const batchDt = evaluateThemeFade({
      dayIndex: 4,
      prevLeaders: [{ code: '600001.SH', name: '身位龙', role: '高度龙头' }],
      todayDtStocks: dtList,
      todayZtCodes: new Set(['600001.SH']),
      todayPctByCode: { '600001.SH': 10.0 },
    });
    expect(batchDt.faded).toBe(true);
    expect(batchDt.triggerKind).toBe('batch_dt');
    expect(batchDt.reason).toContain('板块批量地板');
  });

  it('按交易日历正确计算启动后第几天，并生成防公式注入的 Markdown 与 CSV', () => {
    const calendar = ['2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22'];
    expect(computeCycleDayIndex('2026-12-18', '2026-12-18', calendar)).toBe(1);
    expect(computeCycleDayIndex('2026-12-18', '2026-12-21', calendar)).toBe(2);
    expect(computeCycleDayIndex('2026-12-18', '2026-12-22', calendar)).toBe(3);

    const hl = pickThemeHeightLeader([makeZt({ code: '000001.SZ', name: '=恶意公式', boards: 2 })]);
    expect(hl?.maxBoards).toBe(2);

    const review = buildThemeDailyReview({
      cycleId: 'c2',
      themeName: '测试板块',
      cycleNo: 1,
      startDate: '2026-12-21',
      startPrevDate: '2026-12-18',
      tradeDate: '2026-12-21',
      dayIndex: 1,
      members: [{ code: '000001.SZ', name: '=恶意公式', baseKind: 'start_day', startDayBoards: 2, originFirstBoardDate: '2026-12-21', baseDate: '2026-12-18', basePrice: 10 }],
      membersComplete: true,
      ztPool: [makeZt({ code: '000001.SZ', name: '=恶意公式', boards: 2, price: 11, pct: 10 })],
      zbPool: [],
      dtPool: [makeDt()],
      marketByCode: { '000001.SZ': { price: 11, dailyPct: 10, amountYi: 5, turnover: 6 } },
      prevLeaders: [],
    });

    review.association = { primaryName: '精密机械', primaryZtCount: 10, matchedZtCount: 6, overlapPct: 60 };
    const md = renderDailyReviewMarkdown({
      tradeDate: '2026-12-21',
      summary: {
        tradeDate: '2026-12-21',
        marketZtCount: 50,
        marketZbCount: 10,
        marketDtCount: 2,
        fermentedCount: 0,
        newStartedCount: 1,
        activeTrackedCount: 1,
        fadedTodayCount: 0,
        conceptCoveredZt: 45,
        conceptTotalZt: 50,
        conceptTruncated: false,
      },
      fermentedToday: [],
      trackedThemes: [review],
      errors: [],
    });
    expect(md).toContain('A 股盘后板块复盘统计（2026-12-21）');
    expect(md).toContain('【启动日】涨停板数 > 1');
    expect(md).toContain('精密机械');
    expect(md).toContain('6/10');
    expect(md).toContain('60%');

    const csv = dailyReviewToCsv([review]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain("'=恶意公式(2板)");
    expect(csv).toContain('精密机械,10,6,60');
    expect(dailyReviewToCsv([{ ...review, association: undefined }])).toMatch(/原有跟踪,\d+,,,,/);
    const currentSourceCsv = dailyReviewToCsv([{ ...review, association: undefined, attributionSource: 'kpl_his', memberSource: 'zt_only' }]);
    expect(currentSourceCsv).toContain('开盘啦单股主归属');
    expect(currentSourceCsv.split('\r\n')[0]).toContain('启动锁定成分数');
  });
});

describe('方案 C：开盘啦主板块归因与收紧东财 F10 兜底', () => {
  it('开盘啦主板块归因按单股唯一归属、过滤宽泛/ST标签并结合强度排序', () => {
    const ztPool = Array.from({ length: 10 }, (_, i) =>
      makeZt({ code: `0000${String(i + 1).padStart(2, '0')}.SZ`, name: `股票${i + 1}` }),
    );
    const kplItems = ztPool.map((s, i) => ({
      code6: s.code.slice(0, 6),
      name: s.name,
      plateName: i < 9 ? '海南' : '人工智能',
      plateId: i < 9 ? '801115' : '801085',
      reasonTags: [],
      boardsText: '首板',
      boards: 1,
    }));
    const res = aggregateKplPrimaryThemes(ztPool, kplItems, [{ plateId: '801115', name: '海南', strength: 5026, pct: 2.43 }]);
    expect(res.candidates.map((c) => c.themeName)).toEqual(['海南']);
    expect(res.candidates[0].ztCount).toBe(9);
    expect(res.candidates[0].kplStrength).toBe(5026);
    expect(res.coveredZt).toBe(10);
  });

  it('东财兜底执行黑名单、成分<=250上限与单股主归因去重', () => {
    const ztPool = Array.from({ length: 10 }, (_, i) =>
      makeZt({ code: `0001${String(i + 1).padStart(2, '0')}.SZ`, name: `票${i + 1}` }),
    );
    const conceptsByCode: Record<string, string[]> = {};
    for (const s of ztPool) {
      // 每只股票同时挂：宽泛黑名单“央国企改革”、超250只“AI应用”、窄概念“量子科技”(91)和“网络安全”(127)
      conceptsByCode[s.code.slice(0, 6)] = ['央国企改革', 'AI应用', '量子科技', '网络安全'];
    }
    const totalCountByBoard = {
      央国企改革: 1449,
      AI应用: 312,
      量子科技: 91,
      网络安全: 127,
    };
    const res = aggregateTightenedEmThemes({
      ztPool,
      conceptsByCode,
      totalCountByBoard,
      kplRankings: [{ plateId: '801848', name: '财税数字化', strength: 2060, pct: 6.2 }],
    });
    // 单股主归因：全部 10 只只计入密度更高/成分更小的「量子科技」，不会同时刷出「网络安全」
    expect(res.candidates.map((c) => [c.themeName, c.ztCount])).toEqual([['量子科技', 10]]);
    expect(res.attributionSource).toBe('em_f10_kpl_rank');
    expect(res.filteredBroadThemes.map((f) => f.themeName)).toEqual(['央国企改革', 'AI应用']);
  });

  it('F10 兜底先按开盘啦强度为每只股票选一个概念，再锁定唯一归属组', () => {
    const ztPool = Array.from({ length: 10 }, (_, i) =>
      makeZt({ code: `${String(i + 1001).padStart(6, '0')}.SZ`, name: `票${i + 1}` }),
    );
    const conceptsByCode = Object.fromEntries(ztPool.map((stock) => [stock.code.slice(0, 6), ['量子科技', '网络安全']]));
    const result = aggregateTightenedEmThemes({
      ztPool, conceptsByCode, totalCountByBoard: { '量子科技': 100, '网络安全': 100 },
      kplRankings: [
        { plateId: '1', name: '网络安全', strength: 5000, pct: 2 },
        { plateId: '2', name: '量子科技', strength: 1000, pct: 2 },
      ],
    });
    expect(result.candidates.map((candidate) => [candidate.themeName, candidate.ztCount])).toEqual([['网络安全', 10]]);
  });

  it('开盘啦主板块按涨停股重合度映射东财 F10 细分成分名', () => {
    const ztCodes = ['000503', '000572', '000735', '000793'];
    const conceptsByCode = {
      '000503': ['海南自贸', '免税概念'],
      '000572': ['海南自贸'],
      '000735': ['海南自贸'],
      '000793': ['免税概念'],
    };
    const best = pickBestEmOverlapBoard(ztCodes, conceptsByCode, { 海南自贸: 56, 免税概念: 40 });
    expect(best).toEqual({ boardName: '海南自贸', overlap: 3, totalCount: 56 });
  });

  it('用全部去重涨停股作分母，半数命中才准入，跳过宽泛、超限及未知成分数', () => {
    const codes = Array.from({ length: 10 }, (_, i) => String(i + 1).padStart(6, '0'));
    const counts = { 央国企改革: 30, 宽基: 251, 缺失: null, 乙: 250, 甲: 250, 丙: 249 };
    const pick = (size: number, hits: number, smaller = false) => pickBestEmOverlapBoard(
      [...codes.slice(0, size), codes[0]],
      Object.fromEntries(codes.map((c, i) => {
        const names = ['央国企改革', '宽基', '缺失'];
        if (i < hits) names.push('乙', '甲', '甲');
        if (i < hits && smaller) names.push('丙');
        return [c, names];
      })),
      counts,
    );
    expect(pick(10, 4)).toBeNull();
    expect(pick(9, 4)).toBeNull();
    expect(pick(9, 5)).toEqual({ boardName: '乙', overlap: 5, totalCount: 250 });
    expect(pick(10, 5, true)?.boardName).toBe('丙');
  });
});
