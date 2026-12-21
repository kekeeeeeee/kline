import * as M from './market.ts';

/** 当日概念快照的涨幅单位为百分点，按涨幅从高到低返回。 */
export type Concept = { name: string; pct: number | null };
export type ConceptsData = { date: string; byCode: Record<string, Concept[] | null> };
export type Breadth = {
  up: number | null;
  flat: number | null;
  down: number | null;
  bands: { label: string; count: number | null }[];
};
export type LimitStock = M.ZtPoolStock & {
  reason: string | null;
  yizi: boolean | null;
  sealPct: number | null;
};

/** 缺池时保留其他来源的结果，空数组仅表示确认没有股票。 */
export type LimitUpData = {
  date: string;
  stocks: LimitStock[] | null;
  brokenStocks: M.ZbPoolStock[] | null;
  downStocks: M.DtPoolStock[] | null;
  breadth: Breadth | null;
  stats: {
    sealRate: number | null;
    lianban: number | null;
    maxBoards: number | null;
    yizi: number | null;
    sealFundYuan: number | null;
  };
};

/** 仅从同一交易日的已清洗行情池计算，分母为零或字段不完整时留空。 */
export function buildLimitUp(date: string, pool: M.ZtPoolStock[] | null, brokenStocks: M.ZbPoolStock[] | null,
  downStocks: M.DtPoolStock[] | null, reasons: Record<string, string>, breadth: Breadth | null): LimitUpData {
  const stocks = pool?.map((stock) => {
    const { sealFundYuan, floatMarketCapYuan } = stock;
    const sealPct = sealFundYuan !== null && floatMarketCapYuan !== null && floatMarketCapYuan > 0
      ? sealFundYuan / floatMarketCapYuan * 100 : null;
    // 演示页把一字板首封严格限定为 09:25:00，不能把同一分钟后续封板计入。
    const yizi = stock.firstSealTime === null || stock.brokenCount === null ? null
      : stock.firstSealTime === '09:25:00' && stock.brokenCount === 0;
    return { ...stock, sealPct, yizi, reason: reasons[stock.code] ?? null };
  }) ?? null;
  const boards = stocks?.every((s) => s.boards !== null) ? stocks.map((s) => s.boards!) : null;
  const stats = {
    sealRate: stocks && brokenStocks && stocks.length + brokenStocks.length > 0
      ? 100 * stocks.length / (stocks.length + brokenStocks.length) : null,
    lianban: boards ? boards.filter((n) => n >= 2).length : null,
    maxBoards: boards?.length ? Math.max(...boards) : null,
    yizi: stocks?.every((s) => s.yizi !== null) ? stocks.filter((s) => s.yizi).length : null,
    sealFundYuan: stocks?.every((s) => s.sealFundYuan !== null)
      ? stocks.reduce((sum, s) => sum + s.sealFundYuan!, 0) : null,
  };
  return { date, stocks, brokenStocks, downStocks, breadth, stats };
}

/** 财联社每侧五档以幅度上界命名，最外档包含超过 10% 的股票。 */
export function parseBreadth(payload: unknown): Breadth | null {
  // 涨停监控演示使用东财按交易日返回的 fenbu。优先解析它，保证历史日期和演示页同源。
  if (M.isRecord(payload) && M.isRecord(payload.data) && Array.isArray(payload.data.fenbu)) {
    const groups = [
      { label: '≥+9%', dir: 1, keys: [10, 11] },
      { label: '5~9%', dir: 1, keys: [7, 8, 9] },
      { label: '3~5%', dir: 1, keys: [4, 5, 6] },
      { label: '0~3%', dir: 1, keys: [1, 2, 3] },
      { label: '平盘', dir: 0, keys: [0] },
      { label: '0~-3%', dir: -1, keys: [-1, -2, -3] },
      { label: '-3~-5%', dir: -1, keys: [-4, -5] },
      { label: '-5~-9%', dir: -1, keys: [-6, -7, -8, -9] },
      { label: '≤-9%', dir: -1, keys: [-10, -11] },
    ];
    const counts = groups.map(() => 0);
    for (const item of payload.data.fenbu) {
      if (!M.isRecord(item)) continue;
      const key = Object.keys(item)[0];
      const ratio = Number(key);
      const count = M.toFiniteNumber(item[key]);
      if (!Number.isFinite(ratio) || count === null || count < 0) continue;
      const index = groups.findIndex((group) => group.keys.includes(ratio));
      if (index >= 0) counts[index] += count;
    }
    const up = counts.slice(0, 4).reduce((sum, value) => sum + value, 0);
    const flat = counts[4];
    const down = counts.slice(5).reduce((sum, value) => sum + value, 0);
    return { up, flat, down, bands: groups.map((group, index) => ({ label: group.label, count: counts[index] })) };
  }
  const totals = M.parseClsBreadthPayload(payload);
  if (!totals || !M.isRecord(payload) || !M.isRecord(payload.data)) return null;
  const dist = payload.data.up_down_dis;
  if (!M.isRecord(dist) || dist.status === false) return null;
  const count = (key: string) => {
    const n = M.toFiniteNumber(dist[key]);
    return n !== null && Number.isInteger(n) && n >= 0 ? n : null;
  };
  const bands = ['up', 'down'].flatMap((side) => ['0–2%', '2–4%', '4–6%', '6–8%', '8%以上'].map((range, i) => ({
    label: (side === 'up' ? '涨幅 ' : '跌幅 ') + range,
    count: count(side + '_' + (i + 1) * 2),
  })));
  return { up: totals.upCount, flat: count('flat_num'), down: totals.downCount, bands };
}

/** 盘中只读取当日成分，f124 是东财的秒级行情时间，fltt=2 时 f3 已为百分点。 */
export function parseConcepts(payload: unknown, date: string): Concept[] | null {
  if (!M.isRecord(payload) || payload.rc !== 0 || !M.isRecord(payload.data)) return null;
  const { diff, total } = payload.data;
  if (!Array.isArray(diff) && !M.isRecord(diff)) return null;
  const rows = Object.values(diff);
  if (rows.length !== M.toFiniteNumber(total)) return null;
  const concepts = new Map<string, Concept>();
  for (const row of rows) {
    if (!M.isRecord(row) || typeof row.f14 !== 'string') return null;
    const name = row.f14.trim();
    if (!name || M.AUCTION_NOISE_BOARDS.has(name) || name.startsWith('昨日')) continue;
    const stamp = M.toFiniteNumber(row.f124);
    const pct = stamp && stamp > 0 && stamp < 1e11 && M.chinaToday(stamp * 1000) === date ? M.toFiniteNumber(row.f3) : null;
    concepts.set(name, { name, pct });
  }
  return [...concepts.values()].sort((a, b) => (b.pct ?? -Infinity) - (a.pct ?? -Infinity));
}

/** 同花顺可能回退到最近交易日，必须校验响应日期与分页信息。 */
export function parseReasons(payload: unknown, date8: string, page: number) {
  if (!M.isRecord(payload) || payload.status_code !== 0 || !M.isRecord(payload.data)) return null;
  const data = payload.data;
  if (String(data.date) !== date8 || !Array.isArray(data.info) || !M.isRecord(data.page) || data.page.page !== page) return null;
  const pages = M.toFiniteNumber(data.page.count);
  if (pages === null || !Number.isInteger(pages) || pages < 0) return null;
  const reasons: Record<string, string> = {};
  for (const row of data.info) {
    if (!M.isRecord(row) || typeof row.reason_type !== 'string') continue;
    const parsed = M.parseSecurityCode(row.code);
    const reason = row.reason_type.trim();
    if (parsed.ok && reason && !/^-+$/.test(reason)) reasons[parsed.value.code] = reason;
  }
  return { pages, reasons };
}

export const sources = { ths24: '同花顺24小时', eastmoney: '东方财富', ths1: '同花顺1小时', xueqiu: '雪球热股' };
export type Source = keyof typeof sources;
export const sourceIds = Object.keys(sources) as Source[];
export type Weights = Record<Source, number>;
export const defaultWeights: Weights = { ths24: 40, eastmoney: 40, ths1: 10, xueqiu: 10 };
export type Entry = { code: string; name: string | null; rank: number; concepts: string[]; tag: string | null };
export type Plate = { code: string; name: string; rank: number; change: number | null; tag: string | null; heat: number | null };
export type Ranking<T> = { items: T[] | null; fetchedAt: string; error: string | null };
export type Lists = Record<Source, Ranking<Entry>>;
/** 仅传输榜单展示所需行情，避免重复传输数百只股票的盘口。 */
export type PopularityData = {
  lists: Lists;
  plates: Ranking<Plate>;
  quotes: Record<string, Pick<M.TencentQuote, 'name' | 'pct' | 'time'>>;
  limitCodes: string[] | null;
  date: string | null;
};

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** 使用各平台的原始名次。雪球公开列表按返回顺序排列。 */
export function parseList(id: Source, payload: unknown): Entry[] | null {
  if (!M.isRecord(payload)) return null;
  let rows: unknown;
  if (id === 'eastmoney' && payload.code === 0) rows = payload.data;
  else if (M.isRecord(payload.data)) {
    if (id === 'xueqiu') rows = payload.data.items;
    else if (payload.status_code === 0) rows = payload.data.stock_list;
  }
  if (!Array.isArray(rows) || !rows.length) return null;
  const items = new Map<string, Entry>();
  const ranks = new Set<number>();
  for (const [index, row] of rows.entries()) {
    if (!M.isRecord(row)) return null;
    const parsed = M.parseSecurityCode(row.sc ?? row.code ?? row.symbol);
    const sourceRank = M.toFiniteNumber(id === 'xueqiu' ? row.rank ?? index + 1 : row.rk ?? row.order);
    // 雪球匿名接口的部分版本返回 0 作为占位名次，按返回顺序恢复可用名次。
    const rank = id === 'xueqiu' && (sourceRank === null || sourceRank < 1) ? index + 1 : sourceRank;
    if (!parsed.ok || !rank || !Number.isInteger(rank) || rank < 1 || rank > rows.length) return null;
    const code = parsed.value.code;
    if (items.has(code) || ranks.has(rank)) return null;
    ranks.add(rank);
    const tag = M.isRecord(row.tag) ? row.tag : {};
    const concepts = Array.isArray(tag.concept_tag) ? tag.concept_tag.filter((x): x is string => !!text(x)) : [];
    items.set(code, { code, name: text(row.name), rank, concepts, tag: text(tag.popularity_tag) });
  }
  return [...items.values()].sort((a, b) => a.rank - b.rank).slice(0, 100);
}

/** 同花顺 rate 是热度值，hot_rank_chg 是排名变化。 */
export function parsePlates(payload: unknown): Plate[] | null {
  if (!M.isRecord(payload) || payload.status_code !== 0 || !M.isRecord(payload.data)) return null;
  const rows = payload.data.plate_list;
  if (!Array.isArray(rows) || !rows.length) return null;
  const items: Plate[] = [];
  for (const row of rows) {
    if (!M.isRecord(row)) return null;
    const rank = M.toFiniteNumber(row.order);
    const name = text(row.name);
    if (!name || !text(row.code) || !rank || rank < 1 || !Number.isInteger(rank)) return null;
    const tag = [text(row.hot_tag), text(row.tag)].filter(Boolean).join(' · ') || null;
    items.push({ code: String(row.code), name, rank, heat: M.toFiniteNumber(row.rate), change: M.toFiniteNumber(row.hot_rank_chg), tag });
  }
  return items;
}

/** 仅按可用且权重大于零的榜单计算名次和共振。单榜无法衡量分歧。 */
export function calculatePopularity(lists: Lists, weights: Weights) {
  const active = sourceIds.filter((id) => lists[id].items?.length && weights[id] > 0);
  const total = active.reduce((sum, id) => sum + weights[id], 0);
  const threshold = Math.max(2, active.length - 1);
  const byCode = new Map<string, { raw: number; ranks: number[] }>();
  for (const id of active) {
    const items = lists[id].items!;
    for (const { code, rank } of items) {
      const stock = byCode.get(code) ?? { raw: 0, ranks: [] as number[] };
      stock.ranks.push(rank);
      // 每榜第一名取得全部权重，最后一名仍有该榜权重的 1 / 榜长。
      stock.raw += weights[id] / total * (1 - (rank - 1) / items.length);
      byCode.set(code, stock);
    }
  }
  const max = Math.max(...Array.from(byCode.values(), (stock) => stock.raw));
  const rows = Array.from(byCode, ([code, { raw, ranks: values }]) => {
    const appear = values.length;
    const average = values.reduce((sum, n) => sum + n, 0) / appear;
    const deviation = appear < 2 ? null : Math.sqrt(values.reduce((sum, n) => sum + (n - average) ** 2, 0) / appear);
    return {
      code, appear, average, deviation, best: Math.min(...values), score: M.roundTo(raw / max * 100, 1),
      // 演示页按整数展示共识度，保留同一四舍五入口径。
      consensus: deviation === null ? null : Math.round(100 / (1 + deviation / 7)),
    };
  });
  rows.sort((a, b) => b.score - a.score || b.appear - a.appear || a.best - b.best || a.code.localeCompare(b.code));
  return { rows, threshold, active, total };
}
