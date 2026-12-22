/**
 * 盘后板块复盘与生命周期跟踪的共享类型与纯函数。
 *
 * 业务口径（按用户约定固化）：
 * 1. 新周期按开盘啦单股主板块唯一归属分组；开盘啦无有效归因时，东财精准概念按单股择优兜底。
 * 2. 区间涨幅起点：
 *    - 启动日为首板（boards === 1）或启动日未涨停的成分股：从板块启动日算起（基准价为启动日前一交易日收盘价）。
 *    - 启动日为身位板（boards >= 2）：从该身位板自身连板的首板日算起（基准价为该首板日前一交易日收盘价）。
 * 3. 一字板口径：仅统计全天未开板的严格一字涨停（涨停池、09:25 集合竞价首封、炸板次数为 0；有 OHLC 时额外核验 open=high=low）。
 * 4. 启动日专项统计：连板数 > 1 的个股、未开板一字板、成交额 > 30 亿元且涨停的个股。
 * 5. 退潮判定（dayIndex >= 2 起生效）：龙头个股大跌（跌停或主板 <= -7% / 20cm <= -10% / 北交所 <= -12%）或板块批量地板（非 ST 跌停 >= 3 家）。
 *
 * 所有计算遵循“缺值标 null / 不补零”原则，不导入任何运行时特定模块，Worker、Client 与 Vitest 共用。
 */

import {
  AUCTION_NOISE_BOARDS,
  cleanPool,
  isAuctionYiziTime,
  roundTo,
  type DtPoolStock,
  type Exchange,
  type KaipanlaDaBanItem,
  type KaipanlaPlateRankItem,
  type KlineBar,
  type TencentQuote,
  type ZbPoolStock,
  type ZtPoolStock,
} from './market.ts';

/* ------------------------------------------------------------------ */
/* 口径常量                                                             */
/* ------------------------------------------------------------------ */

export const REVIEW_THRESHOLDS = {
  /** 板块启动涨停家数下限（严格大于，即 >= 9 家）。 */
  startZtExclusive: 8,
  /** 高涨幅关注阈值（严格大于 40%）。 */
  overGainPctExclusive: 40,
  /** 大成交涨停阈值（严格大于 30 亿元）。 */
  bigAmountYiExclusive: 30,
  /** 板块批量地板阈值（当日板块内非 ST 跌停家数 >= 3）。 */
  fadeBatchDtMin: 3,
  /** 龙头大跌阈值：主板（%）。 */
  fadeLeaderDropMainPct: -7,
  /** 龙头大跌阈值：创业板/科创板 20cm（%）。 */
  fadeLeaderDrop20cmPct: -10,
  /** 龙头大跌阈值：北交所 30cm（%）。 */
  fadeLeaderDrop30cmPct: -12,
  /** 历史强关联映射采用未取整比例，保留原有纯函数的复算口径。 */
  minOverlapPct: 50,
  minOverlapStocks: 2,
  /** 东财 F10 兜底概念总成分上限（含边界）。 */
  maxEmConstituents: 250,
  /** 单日新启动板块上限（Top 5）。 */
  maxNewStartThemesPerDay: 5,
  /** 今日最发酵板块展示上限（Top 5）。 */
  maxFermentedDisplay: 5,
  /** 东财兜底查成分数前的最小原始涨停数。 */
  minEmRawZtForSizeCheck: 5,
  /** 单次复盘查询概念总成分数的请求预算。 */
  maxSizeChecks: 25,
} as const;

/**
 * 复盘专用宽泛母概念/地域/大厂标签黑名单（与竞价页 `AUCTION_NOISE_BOARDS` 解耦）。
 */
export const REVIEW_BROAD_BOARDS: ReadonlySet<string> = new Set([
  '央国企改革',
  '国企改革',
  '人工智能',
  '华为概念',
  '华为鲲鹏',
  '华为欧拉',
  '百度概念',
  '腾讯概念',
  '阿里概念',
  '阿里巴巴',
  '字节跳动',
  '深圳特区',
  '上海自贸',
  '广东自贸',
  '粤港澳',
  '粤港澳大湾区',
  '一带一路',
  '西部大开发',
  '雄安新区',
  '长三角',
  '京津冀',
  '中字头',
  '专精特新',
  '独角兽',
  '壳资源',
  '物联网',
  '大数据',
  '云计算',
  '智慧城市',
  '新能源车',
  '新能源汽车',
  '电池技术',
  '创投',
  '融资融券',
  '深股通',
  '沪股通',
  'MSCI中国',
  '富时罗素',
  '标准普尔',
  '军民融合',
  '新材料',
]);

export type AttributionSource = 'kpl_his' | 'em_f10_kpl_rank' | 'em_f10_tight';
export type MemberSourceKind = 'em_exact' | 'em_overlap' | 'kpl_core' | 'zt_only';

export type KplPlateRankRef = {
  plateId: string;
  name: string;
  strength: number;
  pct: number | null;
};

export type FilteredBroadTheme = {
  themeName: string;
  rawZtCount: number;
  memberTotalCount: number | null;
  reason: string;
};

/** 锁定启动日的交集与分母，后续交易日沿用，避免随行情变化。 */
export type ThemeAssociation = {
  primaryName: string;
  primaryZtCount: number;
  matchedZtCount: number;
  overlapPct: number;
};

export type ThemeAttributionMeta = {
  /** 存量周期收紧后锁定的有效成员；原成员表保留基准价和历史报告口径。 */
  lockedCodes?: string[];
  /** 当日报告对应的成员数，避免历史统计混用收紧后的名单。 */
  membersCount?: number;
  association?: ThemeAssociation;
  source: AttributionSource;
  plateId?: string | null;
  kplStrength?: number | null;
  memberTotalCount?: number | null;
  rawZtCount?: number | null;
  memberSource?: MemberSourceKind | null;
};

/* ------------------------------------------------------------------ */
/* 核心类型定义                                                         */
/* ------------------------------------------------------------------ */

export type ThemeCycleStatus = 'starting' | 'active' | 'faded';
export type MemberBaseKind = 'start_day' | 'position_first_board';
export type ReviewRunStatus = 'ok' | 'partial' | 'failed' | 'skipped_holiday';

export type ReviewStockBrief = {
  code: string;
  name: string;
  exchange: Exchange;
  boards: number | null;
  price: number | null;
  pct: number | null;
  amountYi: number | null;
  sealYi: number | null;
  turnover: number | null;
  firstSealTime: string | null;
  lastSealTime: string | null;
  brokenCount: number | null;
};

export type HeightLeaderInfo = {
  /** 主高度票（连板最高；同连板按封单额、成交额降序）。 */
  primary: ReviewStockBrief;
  /** 全部并列最高连板的标的。 */
  tied: ReviewStockBrief[];
  maxBoards: number;
};

export type ThemeGainStock = {
  code: string;
  name: string;
  exchange: Exchange;
  price: number | null;
  /** 当日涨跌幅（%）。 */
  dailyPct: number | null;
  /** 自基准前收日以来的累计涨幅（%）；任一价格缺失时为 null。 */
  cumGainPct: number | null;
  /** 当日连板数（非涨停为 null）。 */
  boards: number | null;
  amountYi: number | null;
  turnover: number | null;
  /** 涨幅起点口径：start_day=板块启动日；position_first_board=身位板首板日。 */
  baseKind: MemberBaseKind;
  /** 涨幅起算的首板日/启动日（YYYY-MM-DD）。 */
  originFirstBoardDate: string | null;
  /** 基准前收价对应的交易日（YYYY-MM-DD）。 */
  baseDate: string | null;
  /** 基准前收价（元）。 */
  basePrice: number | null;
  /** 启动日当天该股的连板数（用于审计身位板口径）。 */
  startDayBoards: number | null;
  /** 是否经过前复权日K复核。 */
  qfqVerified: boolean;
};

export type StrictYiziStock = ReviewStockBrief & {
  /** 是否通过当日 OHLC（open === high === low）二次核验。 */
  ohlcVerified: boolean;
};

export type ThemeDtStock = {
  code: string;
  name: string;
  exchange: Exchange;
  price: number | null;
  pct: number | null;
  amountYi: number | null;
  sealYi: number | null;
  consecutiveDownDays: number | null;
};

export type ThemeMemberBaseline = {
  code: string;
  name: string;
  baseKind: MemberBaseKind;
  startDayBoards: number | null;
  originFirstBoardDate: string | null;
  baseDate: string | null;
  basePrice: number | null;
};

export type ThemeDailyReviewItem = {
  cycleId: string;
  themeName: string;
  cycleNo: number;
  startDate: string;
  startPrevDate: string | null;
  tradeDate: string;
  /** 启动后的第几天（启动日为 1）。 */
  dayIndex: number;
  isStartDay: boolean;
  status: ThemeCycleStatus;
  /** 当日板块内非 ST 涨停家数。 */
  ztCount: number;
  /** 当日板块内未开板严格一字板家数。 */
  yiziCount: number;
  /** 当日板块内非 ST 炸板家数。 */
  zbCount: number;
  /** 当日板块内非 ST 跌停家数。 */
  dtCount: number;
  /** 当日是否达到发酵阈值（ztCount > 8）。 */
  isFermentedToday: boolean;
  membersCount: number;
  membersComplete: boolean;
  /** 板块高度票（当日涨停连板最高）。 */
  heightLeader: HeightLeaderInfo | null;
  /** 板块区间最高涨幅票。 */
  topGainer: ThemeGainStock | null;
  /** 区间涨幅超过 40% 的个股清单。 */
  over40Stocks: ThemeGainStock[];
  /** 启动日专项：涨停板数 > 1 的个股（身位板）。 */
  startMultiBoardStocks: ReviewStockBrief[];
  /** 启动日专项：板块内未开板一字板。 */
  startYiziStocks: StrictYiziStock[];
  /** 启动日专项：成交额 > 30 亿且涨停的个股。 */
  startOver30YiZtStocks: ReviewStockBrief[];
  /** 当日板块内跌停股清单（便于核验批量地板）。 */
  dtStocks: ThemeDtStock[];
  /** 退潮原因（仅 status === 'faded' 时非空）。 */
  fadeReason: string | null;
  notes: string[];
  /** 归因元信息（可选，兼容历史 D1 记录）。 */
  association?: ThemeAssociation;
  attributionSource?: AttributionSource;
  kplStrength?: number | null;
  memberTotalCount?: number | null;
  rawZtCount?: number | null;
  memberSource?: MemberSourceKind | null;
};
export type ThemeCycleSummary = {
  id: string;
  themeName: string;
  cycleNo: number;
  startDate: string;
  startPrevDate: string | null;
  startZtCount: number;
  dayIndex: number;
  status: ThemeCycleStatus;
  lastTradeDate: string;
  endDate: string | null;
  fadeReason: string | null;
  membersComplete: boolean;
  membersCount: number;
};

export type DailyReviewSummary = {
  tradeDate: string;
  marketZtCount: number | null;
  marketZbCount: number | null;
  marketDtCount: number | null;
  /** 当日涨停 > 8 家的发酵板块数（含今日新启动与持续跟踪中再发酵）。 */
  fermentedCount: number;
  /** 今日新启动板块数。 */
  newStartedCount: number;
  /** 今日仍处于持续跟踪中的板块数（starting + active）。 */
  activeTrackedCount: number;
  /** 今日确认退潮的板块数。 */
  fadedTodayCount: number;
  /** F10 精准概念或开盘啦主板块对当日涨停股的覆盖情况。 */
  conceptCoveredZt: number | null;
  conceptTotalZt: number;
  conceptTruncated: boolean;
  /** 归因方式与收紧口径元数据（向后兼容历史记录）。 */
  attributionSource?: AttributionSource;
  attributionLabel?: string;
  kplTopPlates?: KplPlateRankRef[];
  filteredBroadThemes?: FilteredBroadTheme[];
  maxNewThemesPerDay?: number;
  maxConstituents?: number;
  minOverlapPct?: number;
  themeMetaByCycle?: Record<string, ThemeAttributionMeta>;
};

export type DailyReviewReportData = {
  tradeDate: string;
  runStatus: ReviewRunStatus;
  triggerSource: string;
  asOf: string | null;
  fetchedAt: string;
  summary: DailyReviewSummary;
  /** 当日最发酵板块（ztCount > 8，按涨停数/一字数/大额涨停数排序）。 */
  fermentedToday: ThemeDailyReviewItem[];
  /** 当日全部跟踪板块明细（新启动 + 持续跟踪 + 当日退潮收官）。 */
  trackedThemes: ThemeDailyReviewItem[];
  /** 当前仍处于活跃跟踪中的板块周期台账。 */
  activeCycles: ThemeCycleSummary[];
  /** 近期已退潮归档的板块周期台账。 */
  fadedCycles: ThemeCycleSummary[];
  markdown: string;
  errors: string[];
};

export type ThemeCycleDetailData = {
  cycle: ThemeCycleSummary;
  history: ThemeDailyReviewItem[];
};

/* ------------------------------------------------------------------ */
/* 纯计算工具                                                           */
/* ------------------------------------------------------------------ */

function code6Of(code: string): string {
  return code.split('.')[0] ?? code;
}

/** 根据 6 位代码段返回该股票对应的龙头大跌判定阈值（%）。 */
export function leaderDropThresholdPct(code: string): number {
  const c6 = code6Of(code);
  if (/^(43|83|87|88|92)/.test(c6)) return REVIEW_THRESHOLDS.fadeLeaderDrop30cmPct;
  if (/^(300|301|688)/.test(c6)) return REVIEW_THRESHOLDS.fadeLeaderDrop20cmPct;
  return REVIEW_THRESHOLDS.fadeLeaderDropMainPct;
}

export function toReviewStockBrief(stock: ZtPoolStock): ReviewStockBrief {
  return {
    code: stock.code,
    name: stock.name,
    exchange: stock.exchange,
    boards: stock.boards,
    price: stock.price,
    pct: stock.pct === null ? null : roundTo(stock.pct, 2),
    amountYi: stock.amountYuan === null ? null : roundTo(stock.amountYuan / 1e8, 2),
    sealYi: stock.sealFundYuan === null ? null : roundTo(stock.sealFundYuan / 1e8, 2),
    turnover: stock.turnover === null ? null : roundTo(stock.turnover, 2),
    firstSealTime: stock.firstSealTime,
    lastSealTime: stock.lastSealTime,
    brokenCount: stock.brokenCount,
  };
}

export function toThemeDtStock(stock: DtPoolStock): ThemeDtStock {
  return {
    code: stock.code,
    name: stock.name,
    exchange: stock.exchange,
    price: stock.price,
    pct: stock.pct === null ? null : roundTo(stock.pct, 2),
    amountYi: stock.amountYuan === null ? null : roundTo(stock.amountYuan / 1e8, 2),
    sealYi: stock.sealFundYuan === null ? null : roundTo(stock.sealFundYuan / 1e8, 2),
    consecutiveDownDays: stock.consecutiveDownDays,
  };
}

/**
 * 严格未开板一字板判定：
 * - 必须位于当日涨停池（收盘封死涨停）；
 * - 09:25 集合竞价首封；
 * - 炸板次数 === 0；
 * - 若有当日有效 OHLC，则必须 open === high === low（容差 1e-4），避免盘中漏单/开板误判。
 */
export function isStrictUnopenedYizi(
  stock: ZtPoolStock,
  ohlc?: { open: number | null; high: number | null; low: number | null; close?: number | null } | null,
): { yizi: boolean; ohlcVerified: boolean } {
  if (!isAuctionYiziTime(stock.firstSealTime)) return { yizi: false, ohlcVerified: false };
  if (stock.brokenCount !== 0) return { yizi: false, ohlcVerified: false };
  if (ohlc && ohlc.open !== null && ohlc.high !== null && ohlc.low !== null) {
    const flat = Math.abs(ohlc.open - ohlc.low) < 1e-4 && Math.abs(ohlc.high - ohlc.low) < 1e-4;
    if (!flat) return { yizi: false, ohlcVerified: true };
    if (ohlc.close !== null && ohlc.close !== undefined && Math.abs(ohlc.close - ohlc.high) >= 1e-4) {
      return { yizi: false, ohlcVerified: true };
    }
    return { yizi: true, ohlcVerified: true };
  }
  return { yizi: true, ohlcVerified: false };
}

/**
 * 聚合当日最发酵的板块：按精准概念分组，过滤噪声标签，仅保留涨停家数严格大于阈值的板块。
 */
export type FermentedThemeCandidate = {
  themeName: string;
  ztCount: number;
  ztStocks: ZtPoolStock[];
  plateId?: string | null;
  kplStrength?: number | null;
  memberTotalCount?: number | null;
  rawZtCount?: number | null;
  attributionSource?: AttributionSource;
};

function normalizeThemeKey(name: string): string {
  return name.trim().replace(/概念$/, '');
}

function isBroadOrNoiseBoard(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (trimmed === '无' || trimmed === '其他' || trimmed === 'ST板块' || trimmed === '未知') return true;
  return AUCTION_NOISE_BOARDS.has(trimmed) || REVIEW_BROAD_BOARDS.has(trimmed);
}

function buildKplStrengthLookup(kplRankings: readonly KaipanlaPlateRankItem[]): Map<string, KaipanlaPlateRankItem> {
  const byKey = new Map<string, KaipanlaPlateRankItem>();
  for (const item of kplRankings) {
    const exact = item.name.trim();
    const norm = normalizeThemeKey(exact);
    if (exact && !byKey.has(exact)) byKey.set(exact, item);
    if (norm && !byKey.has(norm)) byKey.set(norm, item);
  }
  return byKey;
}

export function aggregateFermentedThemes(
  ztPool: readonly ZtPoolStock[],
  conceptsByCode: Readonly<Record<string, readonly string[]>>,
  minZtExclusive: number = REVIEW_THRESHOLDS.startZtExclusive,
): FermentedThemeCandidate[] {
  const cleaned = cleanPool(ztPool);
  const groups = new Map<string, Map<string, ZtPoolStock>>();
  for (const stock of cleaned) {
    const c6 = code6Of(stock.code);
    const themes = conceptsByCode[c6] ?? [];
    for (const raw of themes) {
      const name = raw.trim();
      if (!name || AUCTION_NOISE_BOARDS.has(name)) continue;
      let bucket = groups.get(name);
      if (!bucket) {
        bucket = new Map<string, ZtPoolStock>();
        groups.set(name, bucket);
      }
      bucket.set(stock.code, stock);
    }
  }
  return [...groups.entries()]
    .filter(([, bucket]) => bucket.size > minZtExclusive)
    .map(([themeName, bucket]) => ({
      themeName,
      ztCount: bucket.size,
      ztStocks: [...bucket.values()],
    }))
    .sort((a, b) => b.ztCount - a.ztCount || (a.themeName < b.themeName ? -1 : 1));
}

/**
 * 方案 C 主路径：按开盘啦 `HisDaBanList` 单一主板块 `row[16]` 归因（零一票多挂）。
 */
export function aggregateKplPrimaryThemes(
  ztPool: readonly ZtPoolStock[],
  kplItems: readonly KaipanlaDaBanItem[],
  kplRankings: readonly KaipanlaPlateRankItem[] = [],
  minZtExclusive: number = REVIEW_THRESHOLDS.startZtExclusive,
): {
  candidates: FermentedThemeCandidate[];
  coveredZt: number;
  filteredBroadThemes: FilteredBroadTheme[];
} {
  const cleaned = cleanPool(ztPool);
  const kplByCode6 = new Map<string, KaipanlaDaBanItem>();
  for (const item of kplItems) {
    if (item.code6 && !kplByCode6.has(item.code6)) kplByCode6.set(item.code6, item);
  }
  const rankLookup = buildKplStrengthLookup(kplRankings);
  const groups = new Map<string, { plateId: string; stocks: Map<string, ZtPoolStock> }>();
  const filteredRaw = new Map<string, number>();
  let coveredZt = 0;

  for (const stock of cleaned) {
    const c6 = code6Of(stock.code);
    const hit = kplByCode6.get(c6);
    if (!hit) continue;
    const plateName = hit.plateName.trim();
    if (!plateName) continue;
    coveredZt++;
    if (isBroadOrNoiseBoard(plateName)) {
      filteredRaw.set(plateName, (filteredRaw.get(plateName) ?? 0) + 1);
      continue;
    }
    let bucket = groups.get(plateName);
    if (!bucket) {
      bucket = { plateId: hit.plateId, stocks: new Map<string, ZtPoolStock>() };
      groups.set(plateName, bucket);
    } else if (!bucket.plateId && hit.plateId) {
      bucket.plateId = hit.plateId;
    }
    bucket.stocks.set(stock.code, stock);
  }

  const filteredBroadThemes: FilteredBroadTheme[] = [...filteredRaw.entries()]
    .map(([themeName, rawZtCount]) => ({
      themeName,
      rawZtCount,
      memberTotalCount: null,
      reason: '宽泛/噪声标签',
    }))
    .sort((a, b) => b.rawZtCount - a.rawZtCount || (a.themeName < b.themeName ? -1 : 1));

  const candidates: FermentedThemeCandidate[] = [...groups.entries()]
    .filter(([, g]) => g.stocks.size > minZtExclusive)
    .map(([themeName, g]) => {
      const rankHit = rankLookup.get(themeName) ?? rankLookup.get(normalizeThemeKey(themeName)) ?? null;
      return {
        themeName,
        ztCount: g.stocks.size,
        ztStocks: [...g.stocks.values()],
        plateId: g.plateId || rankHit?.plateId || null,
        kplStrength: rankHit?.strength ?? null,
        memberTotalCount: null,
        rawZtCount: g.stocks.size,
        attributionSource: 'kpl_his' as const,
      };
    })
    .sort(
      (a, b) =>
        b.ztCount - a.ztCount ||
        (b.kplStrength ?? -1) - (a.kplStrength ?? -1) ||
        (a.themeName < b.themeName ? -1 : 1),
    );

  return { candidates, coveredZt, filteredBroadThemes };
}

/**
 * 方案 C 兜底路径：东财 F10 收紧归因（宽泛黑名单 + 总成分 <= 250 + 单股主归因去重）。
 */
export function aggregateTightenedEmThemes(input: {
  ztPool: readonly ZtPoolStock[];
  conceptsByCode: Readonly<Record<string, readonly string[]>>;
  totalCountByBoard: Readonly<Record<string, number | null | undefined>>;
  kplRankings?: readonly KaipanlaPlateRankItem[];
  minZtExclusive?: number;
  maxConstituents?: number;
}): {
  candidates: FermentedThemeCandidate[];
  attributionSource: AttributionSource;
  filteredBroadThemes: FilteredBroadTheme[];
  coveredZt: number;
} {
  const minZtExclusive = input.minZtExclusive ?? REVIEW_THRESHOLDS.startZtExclusive;
  const maxConstituents = input.maxConstituents ?? REVIEW_THRESHOLDS.maxEmConstituents;
  const kplRankings = input.kplRankings ?? [];
  const rankLookup = buildKplStrengthLookup(kplRankings);
  const cleaned = cleanPool(input.ztPool);

  const rawBoardStocks = new Map<string, Set<string>>();
  let coveredZt = 0;
  for (const stock of cleaned) {
    const c6 = code6Of(stock.code);
    const rawList = input.conceptsByCode[c6] ?? [];
    if (rawList.length > 0) coveredZt++;
    for (const raw of rawList) {
      const name = raw.trim();
      if (!name) continue;
      let set = rawBoardStocks.get(name);
      if (!set) {
        set = new Set<string>();
        rawBoardStocks.set(name, set);
      }
      set.add(stock.code);
    }
  }

  const eligibleRawCount = new Map<string, number>();
  const filteredBroadThemes: FilteredBroadTheme[] = [];

  for (const [board, stocks] of rawBoardStocks.entries()) {
    const rawZtCount = stocks.size;
    const totalCount = input.totalCountByBoard[board] ?? null;
    if (isBroadOrNoiseBoard(board)) {
      if (rawZtCount >= REVIEW_THRESHOLDS.minEmRawZtForSizeCheck) {
        filteredBroadThemes.push({
          themeName: board,
          rawZtCount,
          memberTotalCount: totalCount,
          reason: '宽泛/噪声标签',
        });
      }
      continue;
    }
    if (totalCount === null || totalCount <= 0) continue;
    if (totalCount > maxConstituents) {
      if (rawZtCount >= REVIEW_THRESHOLDS.minEmRawZtForSizeCheck) {
        filteredBroadThemes.push({
          themeName: board,
          rawZtCount,
          memberTotalCount: totalCount,
          reason: `成分超过 ${maxConstituents} 只`,
        });
      }
      continue;
    }
    eligibleRawCount.set(board, rawZtCount);
  }

  filteredBroadThemes.sort(
    (a, b) =>
      b.rawZtCount - a.rawZtCount ||
      (b.memberTotalCount ?? -1) - (a.memberTotalCount ?? -1) ||
      (a.themeName < b.themeName ? -1 : 1),
  );

  const strengthOf = (board: string): number => {
    const hit = rankLookup.get(board) ?? rankLookup.get(normalizeThemeKey(board));
    return hit?.strength ?? 0;
  };

  const attributionSource: AttributionSource = kplRankings.length > 0 ? 'em_f10_kpl_rank' : 'em_f10_tight';
  const primaryBuckets = new Map<string, Map<string, ZtPoolStock>>();

  // 单股主归因：每只涨停股仅计入 1 个最聚焦候选板块
  for (const stock of cleaned) {
    const c6 = code6Of(stock.code);
    const candidatesForStock = [...new Set((input.conceptsByCode[c6] ?? []).map((x) => x.trim()))].filter((b) =>
      eligibleRawCount.has(b),
    );
    if (candidatesForStock.length === 0) continue;
    candidatesForStock.sort((a, b) => {
      const sa = strengthOf(a);
      const sb = strengthOf(b);
      if ((sa > 0) !== (sb > 0)) return sb > 0 ? 1 : -1;
      if (sa !== sb) return sb - sa;
      const ta = input.totalCountByBoard[a] as number;
      const tb = input.totalCountByBoard[b] as number;
      const da = (eligibleRawCount.get(a) ?? 0) / ta;
      const db = (eligibleRawCount.get(b) ?? 0) / tb;
      if (Math.abs(db - da) > 1e-6) return db - da;
      if (ta !== tb) return ta - tb;
      const ra = eligibleRawCount.get(a) ?? 0;
      const rb = eligibleRawCount.get(b) ?? 0;
      if (rb !== ra) return rb - ra;
      return a < b ? -1 : 1;
    });
    const winner = candidatesForStock[0]!;
    let bucket = primaryBuckets.get(winner);
    if (!bucket) {
      bucket = new Map<string, ZtPoolStock>();
      primaryBuckets.set(winner, bucket);
    }
    bucket.set(stock.code, stock);
  }

  const candidates: FermentedThemeCandidate[] = [...primaryBuckets.entries()]
    .filter(([, bucket]) => bucket.size > minZtExclusive)
    .map(([themeName, bucket]) => {
      const totalCount = input.totalCountByBoard[themeName] ?? null;
      const rankHit = rankLookup.get(themeName) ?? rankLookup.get(normalizeThemeKey(themeName)) ?? null;
      return {
        themeName,
        ztCount: bucket.size,
        ztStocks: [...bucket.values()],
        plateId: rankHit?.plateId ?? null,
        kplStrength: rankHit?.strength ?? null,
        memberTotalCount: totalCount,
        rawZtCount: eligibleRawCount.get(themeName) ?? bucket.size,
        attributionSource,
      };
    })
    .sort((a, b) => {
      if (b.ztCount !== a.ztCount) return b.ztCount - a.ztCount;
      const sa = a.kplStrength ?? -1;
      const sb = b.kplStrength ?? -1;
      if (sb !== sa) return sb - sa;
      const da = a.memberTotalCount ? (a.rawZtCount ?? a.ztCount) / a.memberTotalCount : 0;
      const db = b.memberTotalCount ? (b.rawZtCount ?? b.ztCount) / b.memberTotalCount : 0;
      if (Math.abs(db - da) > 1e-6) return db - da;
      return a.themeName < b.themeName ? -1 : 1;
    });

  return { candidates, attributionSource, filteredBroadThemes, coveredZt };
}

/** 先计算交集，只为达到重合门槛的概念查询总成分数。缺少映射的股票仍计入分母。 */
export function collectEmOverlaps(
  ztCodes: readonly string[],
  conceptsByCode: Readonly<Record<string, readonly string[]>>,
): Map<string, number> {
  const codes = new Set(ztCodes.map(code6Of).filter(Boolean));
  const counts = new Map<string, number>();
  for (const code of codes) {
    const names = new Set((conceptsByCode[code] ?? []).map((name) => name.trim()));
    for (const name of names) {
      if (!isBroadOrNoiseBoard(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  for (const [name, hits] of counts) {
    if (hits < REVIEW_THRESHOLDS.minOverlapStocks || hits * 100 < codes.size * REVIEW_THRESHOLDS.minOverlapPct) {
      counts.delete(name);
    }
  }
  return counts;
}

/** 同名也必须通过交集和成分上限校验。优先命中多、成分少的概念，同分按名称稳定排序。 */
export function pickBestEmOverlapBoard(
  ztCodes: readonly string[],
  conceptsByCode: Readonly<Record<string, readonly string[]>>,
  totalCountByBoard: Readonly<Record<string, number | null | undefined>>,
): { boardName: string; overlap: number; totalCount: number } | null {
  const eligible = [];
  for (const [boardName, overlap] of collectEmOverlaps(ztCodes, conceptsByCode)) {
    const totalCount = totalCountByBoard[boardName];
    if (totalCount == null || !Number.isInteger(totalCount) || totalCount < overlap || totalCount > REVIEW_THRESHOLDS.maxEmConstituents) continue;
    eligible.push({ boardName, overlap, totalCount });
  }
  return eligible.sort((a, b) => b.overlap - a.overlap || a.totalCount - b.totalCount ||
    (a.boardName < b.boardName ? -1 : 1))[0] ?? null;
}

/**
 * 计算区间累计涨幅（%）：`(currentPrice - basePrice) / basePrice * 100`。
 * 基准价或当前价缺失/非正数时返回 null，绝不补 0。
 */
export function computeCumulativeGainPct(currentPrice: number | null, basePrice: number | null): number | null {
  if (
    currentPrice === null ||
    basePrice === null ||
    !Number.isFinite(currentPrice) ||
    !Number.isFinite(basePrice) ||
    currentPrice <= 0 ||
    basePrice <= 0
  ) {
    return null;
  }
  return roundTo(((currentPrice - basePrice) / basePrice) * 100, 2);
}

/**
 * 按用户口径确定成分股在板块启动日锁定时的涨幅基准：
 * - 启动日连板数 >= 2（身位板）：回溯到该身位板自身连板的首板日，基准价取首板日前一交易日收盘价；
 * - 启动日首板（boards === 1）或未涨停普通成分股：按板块启动日算起，基准价取启动日前一交易日收盘价。
 */
export function resolveMemberBaseline(input: {
  code: string;
  name: string;
  startDate: string;
  /** 升序交易日历（至少覆盖 startDate 往前足够天数）。 */
  calendar: readonly string[];
  /** 启动日当天该股在涨停池中的连板数（非涨停传 null）。 */
  startDayBoards: number | null;
  /** 该股前复权日 K 线（优先用于身位板精确回溯及历史补跑）。 */
  qfqBars?: readonly KlineBar[] | null;
  /** 若 startDate 为最新交易日，可直接提供当日有效报价中的 prevClose 作为启动日前收价。 */
  startDayPrevClose?: number | null;
}): ThemeMemberBaseline {
  const startIdx = input.calendar.indexOf(input.startDate);
  const startPrevDate = startIdx > 0 ? input.calendar[startIdx - 1] : null;
  const boards = input.startDayBoards !== null && Number.isFinite(input.startDayBoards) && input.startDayBoards >= 1
    ? Math.trunc(input.startDayBoards)
    : null;

  const closeFromBars = (targetDate: string | null): number | null => {
    if (!targetDate || !input.qfqBars || input.qfqBars.length === 0) return null;
    const hit = input.qfqBars.find((b) => b.date === targetDate);
    return hit && Number.isFinite(hit.close) && hit.close > 0 ? hit.close : null;
  };

  // 身位板（启动日连板数 >= 2）：从身位板自身连板的首板日算起
  if (boards !== null && boards >= 2) {
    const firstBoardIdx = startIdx >= 0 ? startIdx - (boards - 1) : -1;
    const baseIdx = firstBoardIdx - 1;
    const originFirstBoardDate = firstBoardIdx >= 0 ? input.calendar[firstBoardIdx] : null;
    let baseDate = baseIdx >= 0 ? input.calendar[baseIdx] : null;
    let basePrice = closeFromBars(baseDate);

    // 若个股在日历窗口内有停牌导致交易日历索引与个股K线略有偏移，按个股 K 线本身在 startDate 处往前推 boards 根作为兜底
    if (basePrice === null && input.qfqBars && input.qfqBars.length > 0) {
      const barStartIdx = input.qfqBars.findIndex((b) => b.date === input.startDate);
      const barBaseIdx = barStartIdx - boards;
      if (barStartIdx >= 0 && barBaseIdx >= 0) {
        const baseBar = input.qfqBars[barBaseIdx];
        if (baseBar && baseBar.close > 0) {
          baseDate = baseBar.date;
          basePrice = baseBar.close;
        }
      }
    }

    return {
      code: input.code,
      name: input.name,
      baseKind: 'position_first_board',
      startDayBoards: boards,
      originFirstBoardDate,
      baseDate,
      basePrice,
    };
  }

  // 启动日首板或普通成分股：从板块启动日算起（基准价为启动日前一交易日收盘价）
  let basePrice = closeFromBars(startPrevDate);
  let baseDate = startPrevDate;
  if (basePrice === null && input.startDayPrevClose !== undefined && input.startDayPrevClose !== null && input.startDayPrevClose > 0) {
    basePrice = input.startDayPrevClose;
  }
  if (basePrice === null && input.qfqBars && input.qfqBars.length > 0) {
    const barStartIdx = input.qfqBars.findIndex((b) => b.date === input.startDate);
    if (barStartIdx > 0) {
      const prevBar = input.qfqBars[barStartIdx - 1];
      if (prevBar && prevBar.close > 0) {
        baseDate = prevBar.date;
        basePrice = prevBar.close;
      }
    }
  }

  return {
    code: input.code,
    name: input.name,
    baseKind: 'start_day',
    startDayBoards: boards,
    originFirstBoardDate: input.startDate,
    baseDate,
    basePrice,
  };
}

/** 计算板块当日高度票（连板最高；并列时按封单资金、成交额降序）。 */
export function pickThemeHeightLeader(themeZt: readonly ZtPoolStock[]): HeightLeaderInfo | null {
  const items = cleanPool(themeZt);
  if (items.length === 0) return null;
  const boardsOf = (x: ZtPoolStock): number => (x.boards === null || x.boards < 1 ? 1 : Math.trunc(x.boards));
  const maxBoards = Math.max(...items.map(boardsOf));
  const tied = items
    .filter((x) => boardsOf(x) === maxBoards)
    .sort(
      (a, b) =>
        (b.sealFundYuan ?? -Infinity) - (a.sealFundYuan ?? -Infinity) ||
        (b.amountYuan ?? -Infinity) - (a.amountYuan ?? -Infinity) ||
        (a.code < b.code ? -1 : 1),
    )
    .map(toReviewStockBrief);
  return {
    primary: tied[0],
    tied,
    maxBoards,
  };
}

/**
 * 计算交易日历上的周期天数（启动日为 1）。
 * 日历未覆盖时退回 `fallbackPrevDayIndex + 1`。
 */
export function computeCycleDayIndex(
  startDate: string,
  tradeDate: string,
  calendar: readonly string[],
  fallbackPrevDayIndex: number = 0,
): number {
  if (startDate === tradeDate) return 1;
  const startIdx = calendar.indexOf(startDate);
  const currIdx = calendar.indexOf(tradeDate);
  if (startIdx >= 0 && currIdx >= startIdx) {
    return currIdx - startIdx + 1;
  }
  return Math.max(1, fallbackPrevDayIndex + 1);
}

/* ------------------------------------------------------------------ */
/* 退潮判定：龙头个股大跌 或 板块批量地板                                 */
/* ------------------------------------------------------------------ */

export type FadeEvaluation = {
  faded: boolean;
  triggerKind: 'leader_drop' | 'batch_dt' | 'both' | null;
  reason: string | null;
};

export type PrevLeaderRef = {
  code: string;
  name: string;
  role: '高度龙头' | '涨幅龙头';
};

export function evaluateThemeFade(input: {
  dayIndex: number;
  /** 前一交易日板块核心龙头（高度龙头 + 最高涨幅龙头，已去重）。 */
  prevLeaders: readonly PrevLeaderRef[];
  /** 当日板块内已封死跌停（非 ST）的个股。 */
  todayDtStocks: readonly ThemeDtStock[];
  /** 当日板块内涨停股代码集合（若龙头当日仍涨停，不判大跌）。 */
  todayZtCodes: ReadonlySet<string>;
  /** 当日个股收盘涨跌幅映射（key 为规范代码 `600519.SH`）。 */
  todayPctByCode: Readonly<Record<string, number | null>>;
}): FadeEvaluation {
  // 启动日当天不判退潮
  if (input.dayIndex <= 1) {
    return { faded: false, triggerKind: null, reason: null };
  }

  const dtSet = new Set(input.todayDtStocks.map((x) => x.code));
  const droppedLeaders: string[] = [];

  for (const leader of input.prevLeaders) {
    if (input.todayZtCodes.has(leader.code)) continue;
    const pct = input.todayPctByCode[leader.code] ?? null;
    if (dtSet.has(leader.code)) {
      droppedLeaders.push(`${leader.role}${leader.name}(${pct !== null ? `${pct.toFixed(2)}%` : '跌停'})`);
      continue;
    }
    const threshold = leaderDropThresholdPct(leader.code);
    if (pct !== null && pct <= threshold) {
      droppedLeaders.push(`${leader.role}${leader.name}(${pct.toFixed(2)}% <= ${threshold}%)`);
    }
  }

  const batchDt = input.todayDtStocks.length >= REVIEW_THRESHOLDS.fadeBatchDtMin;
  const leaderDrop = droppedLeaders.length > 0;

  if (!leaderDrop && !batchDt) {
    return { faded: false, triggerKind: null, reason: null };
  }

  const parts: string[] = [];
  if (leaderDrop) parts.push(`龙头大跌：${droppedLeaders.join('、')}`);
  if (batchDt) {
    const sample = input.todayDtStocks.slice(0, 5).map((x) => x.name).join('、');
    const suffix = input.todayDtStocks.length > 5 ? `等` : '';
    parts.push(`板块批量地板：跌停 ${input.todayDtStocks.length} 家（${sample}${suffix}）`);
  }

  return {
    faded: true,
    triggerKind: leaderDrop && batchDt ? 'both' : leaderDrop ? 'leader_drop' : 'batch_dt',
    reason: parts.join('；'),
  };
}

/* ------------------------------------------------------------------ */
/* 单板块当日复盘组装                                                   */
/* ------------------------------------------------------------------ */

export type MemberDayMarketData = {
  price: number | null;
  dailyPct: number | null;
  amountYi: number | null;
  turnover: number | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  /** 若该股经过前复权日K复核，直接提供复核后的累计涨幅与基准价。 */
  qfqOverride?: {
    basePrice: number;
    baseDate: string;
    cumGainPct: number;
  } | null;
};

export function buildThemeDailyReview(input: {
  cycleId: string;
  themeName: string;
  cycleNo: number;
  startDate: string;
  startPrevDate: string | null;
  tradeDate: string;
  dayIndex: number;
  members: readonly ThemeMemberBaseline[];
  membersComplete: boolean;
  ztPool: readonly ZtPoolStock[];
  zbPool: readonly ZbPoolStock[];
  dtPool: readonly DtPoolStock[];
  marketByCode: Readonly<Record<string, MemberDayMarketData>>;
  prevLeaders: readonly PrevLeaderRef[];
}): ThemeDailyReviewItem {
  const isStartDay = input.dayIndex === 1;
  const memberByCode = new Map(input.members.map((m) => [m.code, m]));
  const memberCodes = new Set(memberByCode.keys());

  const themeZt = cleanPool(input.ztPool).filter((s) => memberCodes.has(s.code));
  const themeZb = cleanPool(input.zbPool).filter((s) => memberCodes.has(s.code));
  const themeDt = cleanPool(input.dtPool).filter((s) => memberCodes.has(s.code));

  const ztByCode = new Map(themeZt.map((s) => [s.code, s]));
  const dtStocks = themeDt
    .map(toThemeDtStock)
    .sort((a, b) => (b.sealYi ?? -Infinity) - (a.sealYi ?? -Infinity) || (a.code < b.code ? -1 : 1));

  // 严格未开板一字板（每日计数，启动日同步输出明细清单）
  const strictYiziList: StrictYiziStock[] = [];
  for (const s of themeZt) {
    const md = input.marketByCode[s.code];
    const check = isStrictUnopenedYizi(
      s,
      md && md.open !== undefined && md.high !== undefined && md.low !== undefined
        ? { open: md.open ?? null, high: md.high ?? null, low: md.low ?? null, close: md.price }
        : null,
    );
    if (check.yizi) {
      strictYiziList.push({ ...toReviewStockBrief(s), ohlcVerified: check.ohlcVerified });
    }
  }
  strictYiziList.sort(
    (a, b) =>
      (b.sealYi ?? -Infinity) - (a.sealYi ?? -Infinity) ||
      (b.boards ?? 0) - (a.boards ?? 0) ||
      (a.code < b.code ? -1 : 1),
  );

  // 板块高度票
  const heightLeader = pickThemeHeightLeader(themeZt);

  // 成分股区间累计涨幅计算
  const gainList: ThemeGainStock[] = [];
  let missingPriceCount = 0;
  let missingBaseCount = 0;
  const todayPctByCode: Record<string, number | null> = {};

  for (const m of input.members) {
    const md = input.marketByCode[m.code];
    const ztItem = ztByCode.get(m.code);
    const dtItem = themeDt.find((x) => x.code === m.code);
    const price = md?.price ?? ztItem?.price ?? dtItem?.price ?? null;
    const dailyPct = md?.dailyPct ?? (ztItem?.pct !== null && ztItem?.pct !== undefined ? roundTo(ztItem.pct, 2) : dtItem?.pct ?? null);
    todayPctByCode[m.code] = dailyPct;

    const basePrice = md?.qfqOverride ? md.qfqOverride.basePrice : m.basePrice;
    const baseDate = md?.qfqOverride ? md.qfqOverride.baseDate : m.baseDate;
    const cumGainPct = md?.qfqOverride ? md.qfqOverride.cumGainPct : computeCumulativeGainPct(price, basePrice);

    if (price === null) missingPriceCount++;
    if (basePrice === null) missingBaseCount++;

    gainList.push({
      code: m.code,
      name: ztItem?.name ?? m.name,
      exchange: (m.code.split('.')[1] as Exchange) || 'SZ',
      price,
      dailyPct,
      cumGainPct,
      boards: ztItem?.boards ?? null,
      amountYi: md?.amountYi ?? (ztItem?.amountYuan !== null && ztItem?.amountYuan !== undefined ? roundTo(ztItem.amountYuan / 1e8, 2) : null),
      turnover: md?.turnover ?? (ztItem?.turnover !== null && ztItem?.turnover !== undefined ? roundTo(ztItem.turnover, 2) : null),
      baseKind: m.baseKind,
      originFirstBoardDate: m.originFirstBoardDate,
      baseDate,
      basePrice,
      startDayBoards: m.startDayBoards,
      qfqVerified: Boolean(md?.qfqOverride),
    });
  }

  const validGains = gainList
    .filter((g) => g.cumGainPct !== null)
    .sort(
      (a, b) =>
        (b.cumGainPct as number) - (a.cumGainPct as number) ||
        (b.dailyPct ?? -Infinity) - (a.dailyPct ?? -Infinity) ||
        (b.amountYi ?? -Infinity) - (a.amountYi ?? -Infinity) ||
        (a.code < b.code ? -1 : 1),
    );

  const topGainer = validGains.length > 0 ? validGains[0] : null;
  const over40Stocks = validGains.filter((g) => (g.cumGainPct as number) > REVIEW_THRESHOLDS.overGainPctExclusive);

  // 启动日三项专项清单（仅启动日输出，非启动日保持空数组）
  const startMultiBoardStocks = isStartDay
    ? themeZt
        .filter((s) => s.boards !== null && s.boards > 1)
        .sort(
          (a, b) =>
            (b.boards ?? 0) - (a.boards ?? 0) ||
            (a.firstSealTime ?? '99:99:99').localeCompare(b.firstSealTime ?? '99:99:99') ||
            (b.sealFundYuan ?? -Infinity) - (a.sealFundYuan ?? -Infinity),
        )
        .map(toReviewStockBrief)
    : [];

  const startYiziStocks = isStartDay ? strictYiziList : [];

  const startOver30YiZtStocks = isStartDay
    ? themeZt
        .filter((s) => s.amountYuan !== null && s.amountYuan > REVIEW_THRESHOLDS.bigAmountYiExclusive * 1e8)
        .sort((a, b) => (b.amountYuan ?? -Infinity) - (a.amountYuan ?? -Infinity))
        .map(toReviewStockBrief)
    : [];

  // 退潮判定
  const fade = evaluateThemeFade({
    dayIndex: input.dayIndex,
    prevLeaders: input.prevLeaders,
    todayDtStocks: dtStocks,
    todayZtCodes: new Set(themeZt.map((s) => s.code)),
    todayPctByCode,
  });

  const status: ThemeCycleStatus = isStartDay ? 'starting' : fade.faded ? 'faded' : 'active';

  const notes: string[] = [];
  if (!input.membersComplete) notes.push('启动日 F10 成分分页曾被截断，成分股可能不完整');
  if (missingBaseCount > 0) notes.push(`${missingBaseCount} 只成分股缺少基准前收价，累计涨幅记为 null`);
  if (missingPriceCount > 0) notes.push(`${missingPriceCount} 只成分股缺少当日有效收盘价，未计入涨幅排行`);
  if (isStartDay && strictYiziList.some((x) => !x.ohlcVerified)) {
    notes.push('部分未开板一字板缺少当日 OHLC 报价，仅按 09:25 首封且炸板 0 次判定');
  }

  return {
    cycleId: input.cycleId,
    themeName: input.themeName,
    cycleNo: input.cycleNo,
    startDate: input.startDate,
    startPrevDate: input.startPrevDate,
    tradeDate: input.tradeDate,
    dayIndex: input.dayIndex,
    isStartDay,
    status,
    ztCount: themeZt.length,
    yiziCount: strictYiziList.length,
    zbCount: themeZb.length,
    dtCount: dtStocks.length,
    isFermentedToday: themeZt.length > REVIEW_THRESHOLDS.startZtExclusive,
    membersCount: input.members.length,
    membersComplete: input.membersComplete,
    heightLeader,
    topGainer,
    over40Stocks,
    startMultiBoardStocks,
    startYiziStocks,
    startOver30YiZtStocks,
    dtStocks,
    fadeReason: fade.reason,
    notes,
  };
}

/* ------------------------------------------------------------------ */
/* 排序、Markdown 复盘简报与 CSV 导出                                   */
/* ------------------------------------------------------------------ */

export function sortThemeDailyItems(items: readonly ThemeDailyReviewItem[]): ThemeDailyReviewItem[] {
  const statusWeight: Record<ThemeCycleStatus, number> = { starting: 0, active: 1, faded: 2 };
  return [...items].sort(
    (a, b) =>
      statusWeight[a.status] - statusWeight[b.status] ||
      b.ztCount - a.ztCount ||
      b.yiziCount - a.yiziCount ||
      b.over40Stocks.length - a.over40Stocks.length ||
      (a.themeName < b.themeName ? -1 : 1),
  );
}

function fmtPctText(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

function fmtYiText(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return `${v.toFixed(2)}亿`;
}

function statusLabelCn(status: ThemeCycleStatus): string {
  if (status === 'starting') return '启动日';
  if (status === 'active') return '持续跟踪';
  return '确认退潮';
}

function attributionLabelCn(source: AttributionSource | undefined): string | null {
  if (source === 'kpl_his') return '开盘啦单股主归属';
  if (source === 'em_f10_kpl_rank') return '东财 F10 按开盘啦强度择优';
  if (source === 'em_f10_tight') return '东财 F10 单股择优';
  return null;
}

/** 生成结构化中文 Markdown 收盘复盘简报。 */
export function renderDailyReviewMarkdown(input: {
  tradeDate: string;
  summary: DailyReviewSummary;
  fermentedToday: readonly ThemeDailyReviewItem[];
  trackedThemes: readonly ThemeDailyReviewItem[];
  errors: readonly string[];
}): string {
  const lines: string[] = [];
  lines.push(`# A 股盘后板块复盘统计（${input.tradeDate}）`);
  lines.push('');
  lines.push('## 一、复盘口径与今日总览');
  lines.push(
    `- **全市场涨跌停（非ST去重）**：涨停 ${input.summary.marketZtCount ?? '—'} 家 / 炸板 ${input.summary.marketZbCount ?? '—'} 家 / 跌停 ${input.summary.marketDtCount ?? '—'} 家`,
  );
  lines.push(
    `- **板块统计**：今日发酵（涨停 > ${REVIEW_THRESHOLDS.startZtExclusive} 家）**${input.summary.fermentedCount}** 个；新启动 **${input.summary.newStartedCount}** 个；跟踪中 **${input.summary.activeTrackedCount}** 个；今日确认退潮 **${input.summary.fadedTodayCount}** 个`,
  );
  lines.push(
    `- **新启动**：每只股票只归属一个最相关概念，优先使用开盘啦单股主板块，概念内唯一归属涨停股 > ${REVIEW_THRESHOLDS.startZtExclusive} 家才启动。开盘啦无有效归属时，以东财 F10 兜底，优先匹配开盘啦概念强度，再比较涨停股重合密度与成分规模，概念成分 ≤ ${REVIEW_THRESHOLDS.maxEmConstituents} 只。启动后只跟踪锁定的归属启动股，单日最多新增 ${REVIEW_THRESHOLDS.maxNewStartThemesPerDay} 个。`,
    `- **规则口径**：涨幅 = 首板/普通股自启动日前收起算，身位板自其连板首板日前收起算；一字板 = 09:25 首封且全天未开板；退潮 = 龙头大跌或板块批量地板（跌停 ≥ ${REVIEW_THRESHOLDS.fadeBatchDtMin} 家）`,
  );
  if (input.summary.attributionLabel) {
    lines.push(`- **归因来源**：${input.summary.attributionLabel}`);
  }
  if (input.summary.kplTopPlates && input.summary.kplTopPlates.length > 0) {
    const ref = input.summary.kplTopPlates
      .slice(0, 6)
      .map((p) => `${p.name}(${p.strength}${p.pct !== null ? `, ${fmtPctText(p.pct)}` : ''})`)
      .join('、');
    lines.push(`- **开盘啦强弱榜参考（不等同涨停启动）**：${ref}`);
  }
  if (input.summary.filteredBroadThemes && input.summary.filteredBroadThemes.length > 0) {
    const filtered = input.summary.filteredBroadThemes
      .slice(0, 8)
      .map((f) => `${f.themeName}(${f.rawZtCount}板${f.memberTotalCount ? `/${f.memberTotalCount}只` : ''})`)
      .join('、');
    lines.push(
      `- **已过滤宽泛/噪声板块（${input.summary.filteredBroadThemes.length} 个）**：${filtered}${input.summary.filteredBroadThemes.length > 8 ? ' 等' : ''}`,
    );
  }
  lines.push('');

  lines.push('## 二、今日最发酵板块（涨停 > 8 家）');
  if (input.fermentedToday.length === 0) {
    lines.push('今日暂无满足“涨停 > 8 家”阈值的发酵板块。');
  } else {
    lines.push('| 板块 | 状态 | 启动后天数 | 涨停 | 未开板一字 | 炸板 | 跌停 | 高度票 | 最高涨幅票 | 涨幅>40%家数 |');
    lines.push('|---|---|---:|---:|---:|---:|---:|---|---|---:|');
    for (const item of input.fermentedToday) {
      const heightText = item.heightLeader
        ? item.heightLeader.tied.map((x) => `${x.name}(${item.heightLeader!.maxBoards}板)`).join('、')
        : '—';
      const topText = item.topGainer
        ? `${item.topGainer.name}(${fmtPctText(item.topGainer.cumGainPct)})`
        : '—';
      lines.push(
        `| ${item.themeName} | ${statusLabelCn(item.status)} | D${item.dayIndex} | ${item.ztCount} | ${item.yiziCount} | ${item.zbCount} | ${item.dtCount} | ${heightText} | ${topText} | ${item.over40Stocks.length} |`,
      );
    }
  }
  lines.push('');

  lines.push('## 三、各跟踪板块复盘明细');
  if (input.trackedThemes.length === 0) {
    lines.push('当前无活跃跟踪板块。');
  } else {
    for (const item of input.trackedThemes) {
      lines.push(
        `### ${item.themeName}（第 ${item.cycleNo} 轮 · D${item.dayIndex} · ${statusLabelCn(item.status)}）`,
      );
      lines.push(
        `- **启动日**：${item.startDate}（基准前收日：${item.startPrevDate ?? '—'}）｜**当日统计**：涨停 ${item.ztCount} / 未开板一字 ${item.yiziCount} / 炸板 ${item.zbCount} / 跌停 ${item.dtCount}`,
      );
      const association = item.association;
      lines.push(association
        ? `- **强关联 ${association.overlapPct}%**：主板块 ${association.primaryName}，启动日命中 ${association.matchedZtCount}/${association.primaryZtCount} 只，精准成分 ${item.membersCount} 只`
        : attributionLabelCn(item.attributionSource)
          ? `- **单股唯一归属**：${attributionLabelCn(item.attributionSource)}，启动日锁定 ${item.membersCount} 只涨停股`
          : '- **原有跟踪**');
      if (item.fadeReason) {
        lines.push(`- **退潮触发**：${item.fadeReason}`);
      }
      const heightStr = item.heightLeader
        ? item.heightLeader.tied.map((x) => `${x.name}(${x.code}, ${item.heightLeader!.maxBoards}板, 封单${fmtYiText(x.sealYi)})`).join('；')
        : '当日无涨停高度票';
      lines.push(`- **板块高度票**：${heightStr}`);
      if (item.topGainer) {
        const originLabel = item.topGainer.baseKind === 'position_first_board' ? '身位板首板起算' : '启动日起算';
        lines.push(
          `- **最高涨幅票**：${item.topGainer.name}（${item.topGainer.code}）累计 **${fmtPctText(item.topGainer.cumGainPct)}**（当日 ${fmtPctText(item.topGainer.dailyPct)}，${originLabel}，基准日 ${item.topGainer.baseDate ?? '—'}）`,
        );
      } else {
        lines.push('- **最高涨幅票**：—（缺少有效行情或基准价）');
      }

      if (item.over40Stocks.length > 0) {
        const list = item.over40Stocks
          .map(
            (s) =>
              `${s.name}(${s.code}, ${fmtPctText(s.cumGainPct)}, ${s.baseKind === 'position_first_board' ? '身位板首板起' : '启动日起'})`,
          )
          .join('；');
        lines.push(`- **涨幅超过 40% 个股（${item.over40Stocks.length} 只）**：${list}`);
      } else {
        lines.push('- **涨幅超过 40% 个股**：无');
      }

      if (item.isStartDay) {
        const multiStr =
          item.startMultiBoardStocks.length > 0
            ? item.startMultiBoardStocks.map((s) => `${s.name}(${s.boards}板, 首封${s.firstSealTime ?? '—'})`).join('、')
            : '无';
        const yiziStr =
          item.startYiziStocks.length > 0
            ? item.startYiziStocks.map((s) => `${s.name}(${s.boards ?? 1}板, 封单${fmtYiText(s.sealYi)})`).join('、')
            : '无';
        const bigStr =
          item.startOver30YiZtStocks.length > 0
            ? item.startOver30YiZtStocks
                .map((s) => `${s.name}(${fmtYiText(s.amountYi)}, ${s.boards ?? 1}板, 换手${s.turnover ?? '—'}%)`)
                .join('、')
            : '无';
        lines.push(`- **【启动日】涨停板数 > 1（身位板）**：${multiStr}`);
        lines.push(`- **【启动日】未开板一字板**：${yiziStr}`);
        lines.push(`- **【启动日】成交额 > 30 亿且涨停**：${bigStr}`);
      }

      if (item.notes.length > 0) {
        lines.push(`- **数据说明**：${item.notes.join('；')}`);
      }
      lines.push('');
    }
  }

  if (input.errors.length > 0) {
    lines.push('## 四、上游异常与缺失提示');
    for (const err of input.errors) lines.push(`- ${err}`);
    lines.push('');
  }

  return `${lines.join('\n').trim()}\n`;
}

export const DAILY_REVIEW_CSV_HEADERS = [
  '交易日',
  '板块名称',
  '周期轮次',
  '状态',
  '启动日',
  '启动后第几天',
  '涨停家数',
  '未开板一字家数',
  '炸板家数',
  '跌停家数',
  '高度票',
  '最高涨幅票',
  '最高累计涨幅(%)',
  '涨幅超40%个股',
  '启动日连板>1',
  '启动日未开板一字',
  '启动日成交额>30亿涨停',
  '退潮原因',
  '跟踪口径',
  '启动锁定成分数',
  '启动日主板块',
  '主板块涨停家数',
  '启动日命中家数',
  '启动日重合度(%)',
  '口径说明',
] as const;

function csvCell(value: string | number | null): string {
  if (value === null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** 导出盘后板块复盘 CSV（UTF-8 BOM、中文表头、防公式注入）。 */
export function dailyReviewToCsv(items: readonly ThemeDailyReviewItem[]): string {
  const lines: string[] = [DAILY_REVIEW_CSV_HEADERS.map(csvCell).join(',')];
  for (const item of items) {
    const heightText = item.heightLeader
      ? item.heightLeader.tied.map((x) => `${x.name}(${item.heightLeader!.maxBoards}板)`).join('、')
      : '';
    const topName = item.topGainer ? `${item.topGainer.name}(${item.topGainer.code})` : '';
    const topPct = item.topGainer?.cumGainPct ?? null;
    const over40Text = item.over40Stocks.map((s) => `${s.name}(${fmtPctText(s.cumGainPct)})`).join('、');
    const multiText = item.startMultiBoardStocks.map((s) => `${s.name}(${s.boards}板)`).join('、');
    const yiziText = item.startYiziStocks.map((s) => `${s.name}(${s.boards ?? 1}板)`).join('、');
    const bigText = item.startOver30YiZtStocks.map((s) => `${s.name}(${fmtYiText(s.amountYi)})`).join('、');

    const cells: Array<string | number | null> = [
      item.tradeDate,
      item.themeName,
      item.cycleNo,
      statusLabelCn(item.status),
      item.startDate,
      item.dayIndex,
      item.ztCount,
      item.yiziCount,
      item.zbCount,
      item.dtCount,
      heightText,
      topName,
      topPct,
      over40Text,
      multiText,
      yiziText,
      bigText,
      item.fadeReason ?? '',
      item.association ? '历史强关联' : attributionLabelCn(item.attributionSource) ?? '原有跟踪',
      item.membersCount,
      item.association?.primaryName ?? null,
      item.association?.primaryZtCount ?? null,
      item.association?.matchedZtCount ?? null,
      item.association?.overlapPct ?? null,
      item.notes.join('；'),
    ];
    lines.push(cells.map(csvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** 从腾讯报价构造单只成分股的当日行情输入（仅接受与目标交易日一致的报价）。 */
export function quoteToMemberDayMarket(
  quote: TencentQuote | undefined,
  tradeDate: string,
  chinaDateOfIso: (iso: string) => string | null,
): MemberDayMarketData | null {
  if (!quote || !quote.time || chinaDateOfIso(quote.time) !== tradeDate) return null;
  return {
    price: quote.price,
    dailyPct: quote.pct === null ? null : roundTo(quote.pct, 2),
    amountYi: quote.amountYi === null ? null : roundTo(quote.amountYi, 2),
    turnover: quote.turnover === null ? null : roundTo(quote.turnover, 2),
    open: quote.open,
    high: quote.high,
    low: quote.low,
  };
}
