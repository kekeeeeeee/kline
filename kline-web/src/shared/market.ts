/**
 * 行情模块的共享类型与纯函数。
 *
 * 这里不导入 `cloudflare:workers`、Hono 或任何 Node 内置模块，客户端、
 * Worker 与 vitest 都可以直接使用。所有解析函数把缺失/非法字段标成
 * `null` 并记录原因，绝不用 0 或猜测值填补。
 */

/* ------------------------------------------------------------------ */
/* 统一响应与基础类型                                                   */
/* ------------------------------------------------------------------ */

export type MarketStatus = 'ok' | 'partial' | 'unavailable';

export type MarketMeta = {
  /** 实际使用的上游来源，例如 `qt.gtimg.cn`、`push2ex.eastmoney.com`。 */
  source: string;
  /** 数据自身的时间（ISO 8601）；上游未给出可信时间时为 null，绝不用抓取时间伪装。 */
  asOf: string | null;
  /** 本次从上游抓取（或读取已采集快照）的时间（ISO 8601）。 */
  fetchedAt: string;
  status: MarketStatus;
  cacheStatus?: 'stale';
  fallback?: boolean;
  errors: string[];
};

export type MarketEnvelope<T> = { data: T | null; meta: MarketMeta };

/** 只降级整次失败；历史统计允许跨日，实时报价还要校验业务时间。 */
export function staleEnvelope<T>(stored: MarketEnvelope<T> | null, failed: MarketMeta, maxSeconds = 60,
  mode: 'quote' | 'today' | 'history' = 'quote', now = Date.parse(failed.fetchedAt)): MarketEnvelope<T> {
  const unavailable = { data: null, meta: failed };
  if (!stored || stored.data == null || stored.meta.status !== 'ok' || failed.status !== 'unavailable' || !Number.isFinite(now)) return unavailable;
  const { asOf, fetchedAt } = stored.meta;
  const recent = (stamp: string) => now >= Date.parse(stamp) && now - Date.parse(stamp) <= maxSeconds * 1000;
  if (!recent(fetchedAt) || (mode !== 'history' && (chinaDateOfIso(fetchedAt) !== chinaToday(now) || (asOf && chinaDateOfIso(asOf) !== chinaToday(now)))) ||
      (mode === 'quote' && (!asOf || !recent(asOf)))) return unavailable;
  return { data: stored.data, meta: { ...stored.meta, status: 'partial', cacheStatus: 'stale',
    errors: ['数据延迟，正在展示最近一次有效缓存', ...failed.errors] } };
}

export const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;

export function nowIso(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString();
}

/* ------------------------------------------------------------------ */
/* 日期与时间校验                                                       */
/* ------------------------------------------------------------------ */

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const COMPACT_DATE_RE = /^(\d{4})(\d{2})(\d{2})$/;

/** 严格校验 `YYYY-MM-DD`，包括闰年、月份天数和合理年份范围。 */
export function isValidDateOnly(value: string): boolean {
  const m = DATE_ONLY_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** 接受 `YYYY-MM-DD` 或 `YYYYMMDD`，返回 `YYYYMMDD`；否则返回 null。 */
export function compactDate8(value: string): string | null {
  const v = value.trim();
  const compact = COMPACT_DATE_RE.exec(v);
  if (compact) {
    return isValidDateOnly(`${compact[1]}-${compact[2]}-${compact[3]}`) ? v : null;
  }
  return isValidDateOnly(v) ? v.replace(/-/g, '') : null;
}

export function isoDateFromCompact(value: string): string | null {
  if (!COMPACT_DATE_RE.test(value)) return null;
  const dashed = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  return isValidDateOnly(dashed) ? dashed : null;
}

export function isValidTimeOnly(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value);
}

/**
 * 把 A 股交易日 + 北京时间拼成 ISO 时间。`date` 接受 `YYYY-MM-DD` /
 * `YYYYMMDD`；`time` 为 `HH:mm:ss`。非法输入返回 null。
 */
export function isoAt(date: string, time: string = '15:00:00'): string | null {
  const compact = compactDate8(date);
  const dashed = compact ? isoDateFromCompact(compact) : null;
  if (!dashed || !isValidTimeOnly(time)) return null;
  const ms = Date.parse(`${dashed}T${time}+08:00`);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** 解析腾讯 14 位时间戳 `YYYYMMDDHHmmss`（北京时间）为 ISO；非法返回 null。 */
export function parseTencentTimestamp(raw: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const dashed = `${m[1]}-${m[2]}-${m[3]}`;
  const time = `${m[4]}:${m[5]}:${m[6]}`;
  if (!isValidDateOnly(dashed) || !isValidTimeOnly(time)) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6]));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** 当前北京时间日期 `YYYY-MM-DD`（无夏令时，固定 +08:00）。 */
export function chinaToday(nowMs: number = Date.now()): string {
  return new Date(nowMs + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

/** 沪深北连续竞价时段，节假日由调用方按上证交易日历核验。 */
export function isTradingSession(nowMs: number = Date.now()): boolean {
  const local = new Date(nowMs + SHANGHAI_OFFSET_MS);
  if (local.getUTCDay() === 0 || local.getUTCDay() === 6) return false;
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  return (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) || (minutes >= 13 * 60 && minutes < 15 * 60);
}

/** 取 ISO 时间对应的北京时间日期；无法解析时返回 null。 */
export function chinaDateOfIso(iso: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * 日线/日级数据的数据时间：已收盘的交易日取当日 15:00（北京时间）；
 * 当日尚未收盘时，日线还是进行中的快照，取当前抓取时刻，避免把未来
 * 的 15:00 当成已发生的数据时间。
 */
export function dailyAsOf(date: string, nowMs: number = Date.now()): string | null {
  const close = isoAt(date, '15:00:00');
  if (!close) return null;
  return Date.parse(close) <= nowMs ? close : new Date(nowMs).toISOString();
}

/* ------------------------------------------------------------------ */
/* 证券代码校验                                                         */
/* ------------------------------------------------------------------ */

export type Exchange = 'SH' | 'SZ' | 'BJ';

export type SecurityRef = {
  /** 规范形式，例如 `600519.SH`。 */
  code: string;
  exchange: Exchange;
  /** 腾讯接口使用的形式，例如 `sh600519`。 */
  symbol: string;
  /** 六位数字代码。 */
  code6: string;
};

export type CodeParseResult = { ok: true; value: SecurityRef } | { ok: false; error: string };

function snippet(value: unknown): string {
  const s = typeof value === 'string' ? value.trim() : String(value);
  return s.length > 28 ? `${s.slice(0, 28)}…` : s;
}

/**
 * 从六位数字推断交易所。仅接受沪深北 A/B 股代码段，指数/基金代码不走这里：
 * - BJ: 43 / 83 / 87 / 88 / 92
 * - SH: 60 / 68 / 90
 * - SZ: 00 / 20 / 30
 */
export function inferExchangeFromDigits(code6: string): Exchange | null {
  if (!/^\d{6}$/.test(code6)) return null;
  if (/^(43|83|87|88|92)/.test(code6)) return 'BJ';
  if (/^(60|68|90)/.test(code6)) return 'SH';
  if (/^(00|20|30)/.test(code6)) return 'SZ';
  return null;
}

export function canonicalCodeFrom6(code6: string): string | null {
  const exchange = inferExchangeFromDigits(code6);
  return exchange ? `${code6}.${exchange}` : null;
}

/**
 * 校验并规范化证券代码。接受 `600519.SH`、`sh600519`、`SH600519`、`600519`；
 * 显式交易所与代码段不一致（如 `600519.SZ`）会被拒绝。
 */
export function parseSecurityCode(raw: unknown): CodeParseResult {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, error: '证券代码不能为空（示例：600519.SH）' };
  }
  const s = raw.trim().toUpperCase();
  let code6: string | null = null;
  let explicit: Exchange | null = null;

  let m = /^(\d{6})\.(SH|SZ|BJ)$/.exec(s);
  if (m) {
    code6 = m[1];
    explicit = m[2] as Exchange;
  } else {
    m = /^(SH|SZ|BJ)(\d{6})$/.exec(s);
    if (m) {
      explicit = m[1] as Exchange;
      code6 = m[2];
    } else if (/^\d{6}$/.test(s)) {
      code6 = s;
    }
  }
  if (!code6) {
    return { ok: false, error: `证券代码格式无效：${snippet(raw)}（需为 600519.SH、sh600519 或 600519）` };
  }
  const inferred = inferExchangeFromDigits(code6);
  if (!inferred) {
    return { ok: false, error: `无法识别的证券代码：${code6}（仅支持沪深北 A/B 股代码段）` };
  }
  if (explicit && explicit !== inferred) {
    return { ok: false, error: `证券代码与交易所不匹配：${code6}.${explicit}（该代码属于 ${inferred}）` };
  }
  return {
    ok: true,
    value: {
      code: `${code6}.${inferred}`,
      exchange: inferred,
      symbol: `${inferred.toLowerCase()}${code6}`,
      code6,
    },
  };
}

export type BatchParseResult = { items: SecurityRef[]; errors: string[] };

/**
 * 解析逗号/空白分隔的代码列表，去重并保留首次出现的顺序。非法代码不会
 * 被悄悄丢掉，而是写入 `errors`。
 */
export function parseSecurityCodes(raw: string | null | undefined, options: { max?: number } = {}): BatchParseResult {
  const max = options.max ?? 100;
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { items: [], errors: ['codes 不能为空（示例：codes=600519.SH,000001.SZ）'] };
  }
  const tokens = raw.split(/[\s,，;；]+/).map((x) => x.trim()).filter(Boolean);
  if (tokens.length > max) {
    return { items: [], errors: [`一次最多查询 ${max} 个证券代码（收到 ${tokens.length} 个）`] };
  }
  const items: SecurityRef[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const parsed = parseSecurityCode(token);
    if (!parsed.ok) {
      errors.push(parsed.error);
      continue;
    }
    if (seen.has(parsed.value.code)) continue;
    seen.add(parsed.value.code);
    items.push(parsed.value);
  }
  return { items, errors };
}

/* ------------------------------------------------------------------ */
/* 数值与记录辅助                                                       */
/* ------------------------------------------------------------------ */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 把上游空串、`--`、`NaN` 等统一转为 null；0 仍是合法的 0。 */
export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const s = value.trim();
    if (s === '' || s === '-' || s === '--') return null;
    const lower = s.toLowerCase();
    if (lower === 'nan' || lower === 'null' || lower === 'none') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function roundTo(value: number, digits: number = 2): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function clamp(value: number, lo: number = 0, hi: number = 100): number {
  return Math.max(lo, Math.min(hi, value));
}

/* ------------------------------------------------------------------ */
/* 腾讯报价（GBK）                                                      */
/* ------------------------------------------------------------------ */

/** 腾讯行情返回 GBK 字节；这里的解码在 Worker 与 Node(ICU) 中均可用。 */
export function decodeGbk(input: ArrayBuffer | Uint8Array): string {
  try {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    return new TextDecoder('gbk', { fatal: false }).decode(bytes);
  } catch {
    throw new Error('GBK 解码失败：当前运行环境不支持 GBK TextDecoder');
  }
}

export type TencentQuote = {
  /** 规范代码，例如 `600519.SH`。 */
  code: string;
  symbol: string;
  exchange: Exchange;
  name: string;
  price: number | null;
  prevClose: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  change: number | null;
  pct: number | null;
  /** 成交量，单位：手。 */
  volume: number | null;
  /** 成交额，单位：万元（腾讯原始口径）。 */
  amountWan: number | null;
  /** 成交额，单位：亿元（= amountWan / 10000）。 */
  amountYi: number | null;
  /** 换手率，单位：%。 */
  turnover: number | null;
  /** 振幅，单位：%。 */
  amplitude: number | null;
  pe: number | null;
  pb: number | null;
  /** 流通市值，单位：亿元。 */
  floatMarketCap: number | null;
  /** 总市值，单位：亿元。 */
  totalMarketCap: number | null;
  limitUp: number | null;
  limitDown: number | null;
  volumeRatio: number | null;
  avgPrice: number | null;
  /** 报价时间（ISO 8601）；上游时间非法/缺失时为 null。 */
  time: string | null;
  rawTime: string | null;
  /** 买卖五档价格与对应数量（手），仅取 qt.gtimg.cn 的原始事实。 */
  book?: { bids: Array<{ price: number | null; lots: number | null }>; asks: Array<{ price: number | null; lots: number | null }> };
  /** 因上游为空或非法而置为 null 的字段名。 */
  missing: string[];
};

function optionalNumber(fields: string[], index: number, key: string, mode: 'any' | 'positive' | 'nonnegative', missing: string[]): number | null {
  const raw = (fields[index] ?? '').trim();
  const n = toFiniteNumber(raw);
  if (n === null || (mode === 'positive' && n <= 0) || (mode === 'nonnegative' && n < 0)) {
    missing.push(key);
    return null;
  }
  return n;
}

function quoteFromFields(symbol: string, fields: string[]): TencentQuote {
  const exchange = symbol.slice(0, 2).toUpperCase() as Exchange;
  const code6 = symbol.slice(2);
  const missing: string[] = [];
  const nameRaw = (fields[1] ?? '').trim().replace(/[\u0000-\u001f<>{}\[\]]/g, '').slice(0, 40);
  if (!nameRaw) missing.push('name');
  const name = nameRaw || code6;
  const price = optionalNumber(fields, 3, 'price', 'positive', missing);
  const prevClose = optionalNumber(fields, 4, 'prevClose', 'positive', missing);
  const open = optionalNumber(fields, 5, 'open', 'positive', missing);
  const high = optionalNumber(fields, 33, 'high', 'positive', missing);
  const low = optionalNumber(fields, 34, 'low', 'positive', missing);
  const change = optionalNumber(fields, 31, 'change', 'any', missing);
  const pct = optionalNumber(fields, 32, 'pct', 'any', missing);
  const volumeRaw = ((fields[36] ?? '').trim() || (fields[6] ?? '').trim());
  let volume = toFiniteNumber(volumeRaw);
  if (volume === null || volume < 0) {
    volume = null;
    missing.push('volume');
  }
  const amountWan = optionalNumber(fields, 37, 'amountWan', 'nonnegative', missing);
  const turnover = optionalNumber(fields, 38, 'turnover', 'nonnegative', missing);
  const pe = optionalNumber(fields, 39, 'pe', 'any', missing);
  const amplitude = optionalNumber(fields, 43, 'amplitude', 'nonnegative', missing);
  const floatMarketCap = optionalNumber(fields, 44, 'floatMarketCap', 'nonnegative', missing);
  const totalMarketCap = optionalNumber(fields, 45, 'totalMarketCap', 'nonnegative', missing);
  const pb = optionalNumber(fields, 46, 'pb', 'any', missing);
  const limitUp = optionalNumber(fields, 47, 'limitUp', 'positive', missing);
  const limitDown = optionalNumber(fields, 48, 'limitDown', 'positive', missing);
  const volumeRatio = optionalNumber(fields, 49, 'volumeRatio', 'nonnegative', missing);
  const avgPrice = optionalNumber(fields, 51, 'avgPrice', 'positive', missing);
  const rawTime = (fields[30] ?? '').trim();
  const time = parseTencentTimestamp(rawTime);
  if (!time) missing.push('time');
  const levels = (start: number) => Array.from({ length: 5 }, (_, i) => ({
    price: optionalNumber(fields, start + 2 * i, 'bookPrice', 'positive', missing),
    lots: optionalNumber(fields, start + 2 * i + 1, 'bookLots', 'nonnegative', missing),
  }));

  return {
    code: `${code6}.${exchange}`,
    symbol,
    exchange,
    name,
    price,
    prevClose,
    open,
    high,
    low,
    change,
    pct,
    volume,
    amountWan,
    amountYi: amountWan === null ? null : roundTo(amountWan / 1e4, 4),
    turnover,
    amplitude,
    pe,
    pb,
    floatMarketCap,
    totalMarketCap,
    limitUp,
    limitDown,
    volumeRatio,
    avgPrice,
    time,
    rawTime: time ? rawTime : null,
    book: fields.length >= 28 ? { bids: levels(9), asks: levels(19) } : undefined,
    missing,
  };
}

/**
 * 解析腾讯 `qt.gtimg.cn` 的文本响应（应已按 GBK 解码）。每行形如
 * `v_sh600519="1~贵州茅台~600519~...";`。字段数不足、代码不匹配的记录
 * 会被跳过并写入 errors。
 */
export function parseTencentQuotes(text: string): { quotes: TencentQuote[]; errors: string[] } {
  const quotes: TencentQuote[] = [];
  const errors: string[] = [];
  const re = /v_([a-z]{2}\d{6})="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const symbol = match[1];
    const body = match[2];
    if (!body) {
      errors.push(`腾讯行情未返回 ${symbol} 的有效字段`);
      continue;
    }
    const fields = body.split('~');
    if (fields.length < 50) {
      errors.push(`腾讯行情字段不足（${symbol} 仅 ${fields.length} 个字段）`);
      continue;
    }
    const expected = symbol.slice(2);
    if ((fields[2] ?? '').trim() !== expected) {
      errors.push(`腾讯行情代码不匹配（请求 ${symbol}，返回 ${snippet(fields[2] ?? '')}）`);
      continue;
    }
    quotes.push(quoteFromFields(symbol, fields));
  }
  if (quotes.length === 0 && errors.length === 0) {
    errors.push('腾讯行情响应中没有可解析的报价');
  }
  return { quotes, errors };
}

/* ------------------------------------------------------------------ */
/* 腾讯日 K                                                            */
/* ------------------------------------------------------------------ */

export type KlineAdjust = 'qfq' | 'hfq' | 'none';

export type KlineBar = {
  date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  /** 成交量，单位：手。 */
  volume: number;
  /** 成交额，单位：万元（腾讯原始口径）；上游缺失时为 null。 */
  amountWan: number | null;
  /** 换手率，单位：%；上游缺失时为 null。 */
  turnoverPct: number | null;
  /** 相对前一交易日的涨跌额（复权序列内部计算）；首条为 null。 */
  change: number | null;
  /** 相对前一交易日的涨跌幅（%）；首条为 null。 */
  pct: number | null;
};

export type KlinePeriod = 'day' | 'week' | 'month';

/** Aggregate validated daily bars. Turnover is not additive, so it becomes null. */
export function aggregateKlineBars<T extends Pick<KlineBar, 'date' | 'open' | 'close' | 'high' | 'low' | 'volume' | 'amountWan' | 'turnoverPct' | 'change' | 'pct'>>(bars: readonly T[], period: Exclude<KlinePeriod, 'day'>): Array<T & { date: string; turnoverPct: number | null }> {
  const keyOf = (date: string): string => {
    if (period === 'month') return date.slice(0, 7);
    const dt = new Date(`${date}T00:00:00Z`); const day = dt.getUTCDay() || 7;
    const thursday = new Date(dt); thursday.setUTCDate(dt.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
    const week = Math.ceil((((thursday.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
    return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
  };
  const groups = new Map<string, T[]>();
  for (const bar of bars) { const key = keyOf(bar.date); const list = groups.get(key) ?? []; list.push(bar); groups.set(key, list); }
  const output: Array<T & { date: string; turnoverPct: number | null }> = [];
  let previous: number | null = null;
  for (const [date, list] of groups) {
    const first = list[0]!, last = list[list.length - 1]!; const close = last.close;
    const change = previous === null ? null : roundTo(close - previous, 4); const pct = previous && previous > 0 ? roundTo(((close - previous) / previous) * 100, 2) : null;
    output.push({ ...last, date, open: first.open, close, high: Math.max(...list.map((x) => x.high)), low: Math.min(...list.map((x) => x.low)), volume: roundTo(list.reduce((sum, x) => sum + x.volume, 0), 4), amountWan: list.every((x) => x.amountWan === null) ? null : roundTo(list.reduce((sum, x) => sum + (x.amountWan ?? 0), 0), 4), turnoverPct: null, change, pct });
    previous = close;
  }
  return output;
}

export function replayPoints<T>(points: readonly T[], count: number): T[] {
  if (!Number.isFinite(count) || count <= 0) return [];
  return points.slice(0, Math.floor(count));
}

export type KlineParseResult = {
  bars: KlineBar[];
  name: string | null;
  invalidRows: number;
  error: string | null;
};

export type KlineData = {
  code: string;
  name: string | null;
  period: KlinePeriod;
  adjust: KlineAdjust;
  bars: KlineBar[];
  aggregation?: { sourceInterval: 'day'; leadingPeriodMayBeIncomplete: boolean; method: string };
};

function klineKeyFor(adjust: KlineAdjust): 'qfqday' | 'hfqday' | 'day' {
  if (adjust === 'qfq') return 'qfqday';
  if (adjust === 'hfq') return 'hfqday';
  return 'day';
}

/**
 * 解析腾讯 `newfqkline/get` 的 JSON。行格式：
 * `[date, open, close, high, low, volume(手), 除权信息, turnover(%), amount(万元), ...]`。
 * 缺失的上游数值保持 null；OHLC 数值非法/不自洽的行会被跳过并计入 invalidRows。
 */
export function parseTencentKlinePayload(payload: unknown, symbol: string, adjust: KlineAdjust): KlineParseResult {
  const fail = (error: string): KlineParseResult => ({ bars: [], name: null, invalidRows: 0, error });
  if (!isRecord(payload)) return fail('腾讯K线返回不是 JSON 对象');
  const rc = toFiniteNumber(payload.code);
  if (rc !== null && rc !== 0) return fail(`腾讯K线返回错误(code=${rc})`);
  if (payload.data === null || payload.data === undefined) return fail('腾讯K线响应缺少 data');
  if (!isRecord(payload.data)) return fail('腾讯K线响应 data 结构无效');
  const node = payload.data[symbol];
  if (!isRecord(node)) return fail(`腾讯K线未返回 ${symbol} 数据`);
  const key = klineKeyFor(adjust);
  const rawRows = node[key];
  if (!Array.isArray(rawRows)) return fail(`腾讯K线响应缺少 ${key} 数组`);
  if (rawRows.length === 0) return { bars: [], name: null, invalidRows: 0, error: null };

  let name: string | null = null;
  if (isRecord(node.qt)) {
    const qt = node.qt[symbol];
    if (Array.isArray(qt) && typeof qt[1] === 'string' && qt[1].trim()) name = qt[1].trim();
  }

  let invalidRows = 0;
  const byDate = new Map<string, Omit<KlineBar, 'change' | 'pct'>>();
  for (const row of rawRows) {
    if (!Array.isArray(row) || row.length < 6) {
      invalidRows++;
      continue;
    }
    const date = typeof row[0] === 'string' ? row[0].trim() : '';
    const open = toFiniteNumber(row[1]);
    const close = toFiniteNumber(row[2]);
    const high = toFiniteNumber(row[3]);
    const low = toFiniteNumber(row[4]);
    const volume = toFiniteNumber(row[5]);
    const turnover = toFiniteNumber(row[7]);
    const amountWan = toFiniteNumber(row[8]);
    const valid =
      isValidDateOnly(date) &&
      open !== null && close !== null && high !== null && low !== null &&
      open > 0 && close > 0 && high > 0 && low > 0 &&
      high >= low && high >= Math.max(open, close) && low <= Math.min(open, close) &&
      volume !== null && volume >= 0 &&
      (turnover === null || turnover >= 0) &&
      (amountWan === null || amountWan >= 0);
    if (!valid) {
      invalidRows++;
      continue;
    }
    byDate.set(date, {
      date,
      open: open as number,
      close: close as number,
      high: high as number,
      low: low as number,
      volume: volume as number,
      amountWan,
      turnoverPct: turnover,
    });
  }

  const sorted = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const bars: KlineBar[] = sorted.map((bar, index) => {
    const prev = index > 0 ? sorted[index - 1] : null;
    if (!prev) return { ...bar, change: null, pct: null };
    const change = roundTo(bar.close - prev.close, 4);
    const pct = roundTo(((bar.close - prev.close) / prev.close) * 100, 2);
    return { ...bar, change, pct };
  });
  return { bars, name, invalidRows, error: null };
}

/* ------------------------------------------------------------------ */
/* 东方财富涨跌停/炸板/昨日涨停池                                       */
/* ------------------------------------------------------------------ */

export type PoolKind = 'zt' | 'zb' | 'dt' | 'prevZt';

export type PoolBaseStock = {
  code: string;
  name: string;
  exchange: Exchange;
  price: number | null;
  pct: number | null;
  /** 成交额，单位：元。 */
  amountYuan: number | null;
  /** 流通市值，单位：元。 */
  floatMarketCapYuan: number | null;
  /** 总市值，单位：元。 */
  totalMarketCapYuan: number | null;
  /** 换手率，单位：%。 */
  turnover: number | null;
  industry: string | null;
};

export type ZtPoolStock = PoolBaseStock & {
  clsReason?: string | null;
  /** 连板数。 */
  boards: number | null;
  firstSealTime: string | null;
  lastSealTime: string | null;
  /** 封板资金，单位：元。 */
  sealFundYuan: number | null;
  /** 炸板次数。 */
  brokenCount: number | null;
  /** 涨停统计：N 天 M 板中的 N。 */
  statDays: number | null;
  statCount: number | null;
};

export type ZbPoolStock = PoolBaseStock & {
  limitUpPrice: number | null;
  firstSealTime: string | null;
  brokenCount: number | null;
  /** 振幅，%。 */
  amplitude: number | null;
  statDays: number | null;
  statCount: number | null;
};

export type DtPoolStock = PoolBaseStock & {
  pe: number | null;
  /** 封单资金，单位：元。 */
  sealFundYuan: number | null;
  lastSealTime: string | null;
  /** 板上成交额，单位：元。 */
  boardAmountYuan: number | null;
  /** 连续跌停天数。 */
  consecutiveDownDays: number | null;
  /** 开板次数。 */
  openCount: number | null;
};

export type PrevZtPoolStock = PoolBaseStock & {
  limitUpPrice: number | null;
  /** 振幅，%。 */
  amplitude: number | null;
  prevSealTime: string | null;
  /** 昨日连板数。 */
  prevBoards: number | null;
  statDays: number | null;
  statCount: number | null;
};

export type PoolItemMap = {
  zt: ZtPoolStock;
  zb: ZbPoolStock;
  dt: DtPoolStock;
  prevZt: PrevZtPoolStock;
};

const POOL_LABEL: Record<PoolKind, string> = {
  zt: '涨停池',
  zb: '炸板池',
  dt: '跌停池',
  prevZt: '昨日涨停池',
};

/** 把东财的封板时间（如 `92500` / `"09:25:00"`）规范为 `HH:mm:ss`；非法/缺失为 null。 */
export function normalizeSealTime(value: unknown): string | null {
  let raw: string;
  if (typeof value === 'number' && Number.isFinite(value)) raw = String(Math.trunc(value));
  else if (typeof value === 'string') raw = value.trim();
  else return null;
  if (!raw || raw === '-' || raw === '--') return null;
  raw = raw.replace(/[:\s]/g, '');
  if (raw.endsWith('.0')) raw = raw.slice(0, -2);
  if (!/^\d{1,6}$/.test(raw)) return null;
  raw = raw.padStart(6, '0');
  const hh = Number(raw.slice(0, 2));
  const mm = Number(raw.slice(2, 4));
  const ss = Number(raw.slice(4, 6));
  if (hh > 23 || mm > 59 || ss > 59) return null;
  if (hh === 0 && mm === 0 && ss === 0) return null;
  return `${raw.slice(0, 2)}:${raw.slice(2, 4)}:${raw.slice(4, 6)}`;
}

/** 是否属于 09:25 集合竞价时段的首次封板。 */
export function isAuctionYiziTime(time: string | null): boolean {
  return typeof time === 'string' && time.startsWith('09:25');
}

function scaledPrice(value: unknown): number | null {
  const n = toFiniteNumber(value);
  return n === null ? null : roundTo(n / 1000, 4);
}

function basePoolStock(raw: Record<string, unknown>): PoolBaseStock | null {
  let code6 = '';
  if (typeof raw.c === 'string') code6 = raw.c.trim();
  else if (typeof raw.c === 'number' && Number.isFinite(raw.c)) code6 = String(Math.trunc(raw.c)).padStart(6, '0');
  if (!/^\d{6}$/.test(code6)) return null;
  const exchange = inferExchangeFromDigits(code6);
  if (!exchange) return null;
  const name = typeof raw.n === 'string' ? raw.n.trim() : '';
  if (!name) return null;
  return {
    code: `${code6}.${exchange}`,
    name,
    exchange,
    price: scaledPrice(raw.p),
    pct: toFiniteNumber(raw.zdp),
    amountYuan: toFiniteNumber(raw.amount),
    floatMarketCapYuan: toFiniteNumber(raw.ltsz),
    totalMarketCapYuan: toFiniteNumber(raw.tshare),
    turnover: toFiniteNumber(raw.hs),
    industry: typeof raw.hybk === 'string' && raw.hybk.trim() ? raw.hybk.trim() : null,
  };
}

function parsePoolItem(kind: PoolKind, raw: Record<string, unknown>): PoolItemMap[PoolKind] | null {
  const base = basePoolStock(raw);
  if (!base) return null;
  const zttj = isRecord(raw.zttj) ? raw.zttj : null;
  const statDays = zttj ? toFiniteNumber(zttj.days) : null;
  const statCount = zttj ? toFiniteNumber(zttj.ct) : null;
  if (kind === 'zt') {
    const item: ZtPoolStock = {
      ...base,
      boards: toFiniteNumber(raw.lbc),
      firstSealTime: normalizeSealTime(raw.fbt),
      lastSealTime: normalizeSealTime(raw.lbt),
      sealFundYuan: toFiniteNumber(raw.fund),
      brokenCount: toFiniteNumber(raw.zbc),
      statDays,
      statCount,
    };
    return item;
  }
  if (kind === 'zb') {
    const item: ZbPoolStock = {
      ...base,
      limitUpPrice: scaledPrice(raw.ztp),
      firstSealTime: normalizeSealTime(raw.fbt),
      brokenCount: toFiniteNumber(raw.zbc),
      amplitude: toFiniteNumber(raw.zf),
      statDays,
      statCount,
    };
    return item;
  }
  if (kind === 'dt') {
    const item: DtPoolStock = {
      ...base,
      pe: toFiniteNumber(raw.pe),
      sealFundYuan: toFiniteNumber(raw.fund),
      lastSealTime: normalizeSealTime(raw.lbt),
      boardAmountYuan: toFiniteNumber(raw.fba),
      consecutiveDownDays: toFiniteNumber(raw.days),
      openCount: toFiniteNumber(raw.oc),
    };
    return item;
  }
  const item: PrevZtPoolStock = {
    ...base,
    limitUpPrice: scaledPrice(raw.ztp),
    amplitude: toFiniteNumber(raw.zf),
    prevSealTime: normalizeSealTime(raw.yfbt),
    prevBoards: toFiniteNumber(raw.ylbc),
    statDays,
    statCount,
  };
  return item;
}

export type PoolParseResult<K extends PoolKind> = {
  items: PoolItemMap[K][];
  error: string | null;
  rawCount: number;
};

/**
 * 解析 `push2ex.eastmoney.com` 的涨停/炸板/跌停/昨日涨停池 JSON。
 * 这里保留 ST 股票和重复代码（供查看原始池），统计口径请再调用 `cleanPool`。
 */
export function parseEastmoneyPool<K extends PoolKind>(payload: unknown, kind: K): PoolParseResult<K> {
  const label = POOL_LABEL[kind];
  const fail = (error: string): PoolParseResult<K> => ({ items: [], error, rawCount: 0 });
  if (!isRecord(payload)) return fail(`东财${label}返回不是 JSON 对象`);
  const rc = toFiniteNumber(payload.rc);
  if (rc !== null && rc !== 0) return fail(`东财${label}返回错误(rc=${rc})`);
  if (payload.data === null || payload.data === undefined) {
    return fail(`东财${label}未返回数据（可能是非交易日、超出可查询范围或上游暂不可用）`);
  }
  if (!isRecord(payload.data) || !Array.isArray(payload.data.pool)) return fail(`东财${label}响应缺少 pool 数组`);
  const rawPool = payload.data.pool;
  const declared = toFiniteNumber(payload.data.tc);
  if (rawPool.length === 0 && declared !== null && declared > 0) {
    return fail(`东财${label}声明 ${declared} 条但未返回明细（上游响应不完整）`);
  }
  if (declared !== null && declared !== rawPool.length) return { items: [], rawCount: rawPool.length, error: '东财池明细与声明总数不一致' };
  const items: PoolItemMap[K][] = [];
  let invalid = 0;
  for (const raw of rawPool) {
    if (!isRecord(raw)) {
      invalid++;
      continue;
    }
    const item = parsePoolItem(kind, raw);
    if (item) items.push(item as PoolItemMap[K]);
    else invalid++;
  }
  return {
    items,
    error: invalid > 0 ? `东财${label}跳过 ${invalid} 条无效记录` : null,
    rawCount: rawPool.length,
  };
}

/** Python 参考实现口径：名称含 ST 或“退”的股票不计入统计。 */
export function isStName(name: string): boolean {
  const upper = (name || '').toUpperCase();
  return upper.includes('ST') || upper.includes('退');
}

/** 去掉 ST/退市股并按代码去重（保留首次出现）。 */
export function cleanPool<T extends { code: string; name: string }>(items: readonly T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (isStName(item.name) || seen.has(item.code)) continue;
    seen.add(item.code);
    out.push(item);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 分时（实时抓取快照 / DO SQLite 已采集查询）                           */
/* ------------------------------------------------------------------ */

export type IntradayPoint = {
  /** 北京时间 `HH:MM`。 */
  time: string;
  price: number;
  /** 截至该分钟的累计成交量，单位：手（腾讯原始口径）。 */
  cumVolume: number | null;
  /** 截至该分钟的累计成交额，单位：元（腾讯原始口径）。 */
  cumAmount: number | null;
  /** 相对昨收的涨跌幅（%），昨收缺失时为 null。 */
  pct: number | null;
};

export type IntradaySnapshot = {
  code: string;
  name: string;
  /** 分时所属交易日 `YYYY-MM-DD`（来自上游 date 字段，不是抓取日期）。 */
  date: string;
  prevClose: number | null;
  points: IntradayPoint[];
  /** 采集/抓取该快照的 ISO 时间。 */
  collectedAt: string;
};

export type IntradayData = IntradaySnapshot & {
  /** live=本次实时抓取；stored=读取 DO SQLite 中已采集的快照。 */
  origin: 'live' | 'stored';
};

export type QuotesData = {
  quotes: TencentQuote[];
  requested: number;
  returned: number;
};

/* ------------------------------------------------------------------ */
/* 大盘概览                                                             */
/* ------------------------------------------------------------------ */

export type IndexKey = 'sh' | 'sz' | 'cyb';

export type OverviewIndex = {
  key: IndexKey;
  code: string;
  name: string;
  price: number | null;
  prevClose: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  change: number | null;
  pct: number | null;
  /** 成交额，单位：万元（腾讯原始口径）。 */
  amountWan: number | null;
  time: string | null;
};

export type Resonance = { label: string; tone: 'up' | 'down' | 'flat' };

export type OverviewMetrics = {
  ztCount: number | null;
  zbCount: number | null;
  dtCount: number | null;
  lianbanCount: number | null;
  maxBoard: number | null;
  /** 炸板率 = 炸板 / (涨停 + 炸板) × 100，单位：%。 */
  zbRate: number | null;
  /** 封板成功率 = 涨停 / (涨停 + 炸板) × 100，单位：%。 */
  sealRate: number | null;
  /** 连板占比 = 连板家数 / 涨停家数 × 100，单位：%。 */
  promoRate: number | null;
  /** 涨停 / 跌停；跌停为 0 时该比值无定义，返回 null。 */
  ztDtRatio: number | null;
};

export type ScoreItem = { label: string; value: string; pct: number };

export type OverviewAnalytics = {
  cycle: { stages: string[]; current: string; temperature: number; summary: string };
  profit: { score: number; items: ScoreItem[] };
  loss: { score: number; items: ScoreItem[] };
  position: { pct: number; action: string; sub: { label: string; val: string }[] };
  attack: { verdict: string; tag: string; diff: number };
};

export type LeaderStock = {
  code: string;
  name: string;
  market: Exchange;
  boards: number | null;
  industry: string;
  pct: number | null;
  turnover: number | null;
  amountYi: number | null;
  sealYi: number | null;
  price: number | null;
};

export type ThemeCount = { name: string; count: number; samples: string[] };

export type OverviewData = {
  tradeDate: string;
  indices: Record<IndexKey, OverviewIndex>;
  totalAmountWan: number | null;
  totalAmountYi: number | null;
  totalAmountTrillion: number | null;
  resonance: Resonance;
  metrics: OverviewMetrics | null;
  pools: {
    zt: ZtPoolStock[] | null;
    zb: ZbPoolStock[] | null;
    dt: DtPoolStock[] | null;
  };
  leader: LeaderStock | null;
  themes: ThemeCount[];
  analytics: OverviewAnalytics | null;
};

export type OverviewPools = {
  zt: readonly ZtPoolStock[] | null;
  zb: readonly ZbPoolStock[] | null;
  dt: readonly DtPoolStock[] | null;
};

/**
 * 按 Python `market_dashboard.py` 的口径计算涨跌停统计；任一池缺失时
 * 依赖它的指标为 null，而不是按 0 家计算。
 */
export function buildOverviewMetrics(pools: OverviewPools): OverviewMetrics | null {
  const hasAny = pools.zt !== null || pools.zb !== null || pools.dt !== null;
  if (!hasAny) return null;
  const zt = pools.zt === null ? null : cleanPool(pools.zt);
  const zb = pools.zb === null ? null : cleanPool(pools.zb);
  const dt = pools.dt === null ? null : cleanPool(pools.dt);

  const ztCount = zt ? zt.length : null;
  const zbCount = zb ? zb.length : null;
  const dtCount = dt ? dt.length : null;
  let lianbanCount: number | null = null;
  let maxBoard: number | null = null;
  let promoRate: number | null = null;
  if (zt) {
    const boards = zt.map((x) => (x.boards === null ? 1 : x.boards));
    lianbanCount = boards.filter((b) => b >= 2).length;
    maxBoard = boards.length ? Math.max(...boards) : 0;
    promoRate = ztCount! > 0 ? roundTo((lianbanCount / ztCount!) * 100, 1) : 0;
  }
  let zbRate: number | null = null;
  let sealRate: number | null = null;
  if (ztCount !== null && zbCount !== null) {
    const touch = ztCount + zbCount;
    zbRate = touch > 0 ? roundTo((zbCount / touch) * 100, 1) : 0;
    sealRate = touch > 0 ? roundTo((ztCount / touch) * 100, 1) : 0;
  }
  let ztDtRatio: number | null = null;
  if (ztCount !== null && dtCount !== null) {
    ztDtRatio = dtCount > 0 ? roundTo(ztCount / dtCount, 1) : null;
  }
  return { ztCount, zbCount, dtCount, lianbanCount, maxBoard, zbRate, sealRate, promoRate, ztDtRatio };
}

/**
 * 移植 Python `get_market_overview` 的赚钱/亏钱效应、情绪温度、八阶段周期与
 * 仓位裁决。需要三项池统计与三大指数平均涨幅都存在；否则返回 null。
 */
export function buildOverviewAnalytics(metrics: OverviewMetrics | null, avgIndexPct: number | null): OverviewAnalytics | null {
  if (!metrics || avgIndexPct === null || !Number.isFinite(avgIndexPct)) return null;
  const { ztCount, zbCount, dtCount, lianbanCount, maxBoard, zbRate, sealRate } = metrics;
  if (
    ztCount === null || zbCount === null || dtCount === null ||
    lianbanCount === null || maxBoard === null || zbRate === null || sealRate === null
  ) {
    return null;
  }

  const scoreZt = clamp((ztCount / 90) * 100);
  const scoreLb = clamp((lianbanCount / 20) * 100);
  const scoreHeight = clamp((maxBoard / 8) * 100);
  const scoreSeal = clamp(sealRate);
  const profitScore = roundTo(scoreZt * 0.35 + scoreLb * 0.25 + scoreHeight * 0.2 + scoreSeal * 0.2, 1);

  const lossDt = clamp((dtCount / 30) * 100);
  const lossZb = clamp((zbCount / 35) * 100);
  const lossZbr = clamp((zbRate / 45) * 100);
  const lossIdx = clamp((Math.max(0, -avgIndexPct) / 2.5) * 100);
  const lossScore = roundTo(lossDt * 0.35 + lossZb * 0.25 + lossZbr * 0.25 + lossIdx * 0.15, 1);

  const temperature = roundTo(clamp(profitScore * 0.65 + (100 - lossScore) * 0.35), 1);
  const stages = ['退潮', '冰点', '试错', '启动', '确认', '主升', '高潮', '分歧'];
  let stage: string;
  if (lossScore >= 65 && ztCount < 35) stage = '退潮';
  else if (ztCount < 30 && maxBoard <= 3) stage = '冰点';
  else if (temperature < 42) stage = '试错';
  else if (temperature < 55) stage = '启动';
  else if (temperature < 65) stage = '确认';
  else if (temperature < 78 && zbRate < 32) stage = '主升';
  else if (ztCount >= 85 && zbRate < 28) stage = '高潮';
  else stage = '分歧';

  let posPct: number;
  let posAction: string;
  if (stage === '主升' || stage === '高潮') {
    posPct = 80;
    posAction = '可开仓 · 积极做多';
  } else if (stage === '确认' || stage === '启动') {
    posPct = 60;
    posAction = '可开仓 · 顺势参与';
  } else if (stage === '分歧') {
    posPct = 40;
    posAction = '控仓博弈 · 去弱留强';
  } else if (stage === '试错') {
    posPct = 20;
    posAction = '轻仓试错 · 严控回撤';
  } else {
    posPct = 10;
    posAction = '防守观望 · 少动多看';
  }

  const diffScore = roundTo(profitScore - lossScore, 1);
  let attackVerdict: string;
  let attackTag: string;
  if (diffScore >= 25) {
    attackVerdict = `赚钱效应 ${profitScore} 明显强于亏钱效应 ${lossScore}，两者差 +${diffScore} —— 市场在发钱不在杀人`;
    attackTag = '偏进攻';
  } else if (diffScore <= -15) {
    attackVerdict = `亏钱效应 ${lossScore} 压制赚钱效应 ${profitScore}，两者差 ${diffScore} —— 优先保住本金`;
    attackTag = '偏防守';
  } else {
    const signed = diffScore > 0 ? `+${diffScore}` : `${diffScore}`;
    attackVerdict = `赚钱效应 ${profitScore} 与亏钱效应 ${lossScore} 接近（差值 ${signed}）—— 结构性分化行情`;
    attackTag = '均衡博弈';
  }

  return {
    cycle: {
      stages,
      current: stage,
      temperature,
      summary: `当前处于「${stage}」阶段，市场温度 ${temperature}℃，最高连板 ${maxBoard} 板，涨停 ${ztCount} 家 / 跌停 ${dtCount} 家，建议仓位 ${posPct}%。`,
    },
    profit: {
      score: profitScore,
      items: [
        { label: '涨停家数', value: `${ztCount} 家`, pct: roundTo(scoreZt, 1) },
        { label: '连板家数', value: `${lianbanCount} 家`, pct: roundTo(scoreLb, 1) },
        { label: '最高连板', value: `${maxBoard} 板`, pct: roundTo(scoreHeight, 1) },
        { label: '封板成功率', value: `${sealRate}%`, pct: roundTo(scoreSeal, 1) },
      ],
    },
    loss: {
      score: lossScore,
      items: [
        { label: '跌停家数', value: `${dtCount} 家`, pct: roundTo(lossDt, 1) },
        { label: '炸板家数', value: `${zbCount} 家`, pct: roundTo(lossZb, 1) },
        { label: '炸板率', value: `${zbRate}%`, pct: roundTo(lossZbr, 1) },
        { label: '指数回撤压力', value: `${avgIndexPct >= 0 ? '+' : ''}${roundTo(avgIndexPct, 2)}%`, pct: roundTo(lossIdx, 1) },
      ],
    },
    position: {
      pct: posPct,
      action: posAction,
      sub: [
        { label: '趋势仓', val: `${posPct}%` },
        { label: '短线仓', val: `${Math.max(0, posPct - 10)}%` },
        { label: '风控', val: posPct >= 40 ? '开' : '严' },
        { label: '上限', val: `${Math.min(90, posPct + 10)}%` },
      ],
    },
    attack: { verdict: attackVerdict, tag: attackTag, diff: diffScore },
  };
}

/** 龙头：连板最高；同连板按封板资金、成交额降序（与 Python 参考一致）。 */
export function pickLeader(zt: readonly ZtPoolStock[] | null): LeaderStock | null {
  if (!zt) return null;
  const items = cleanPool(zt);
  if (items.length === 0) return null;
  let top = items[0];
  const weight = (x: ZtPoolStock) => [
    x.boards === null ? 1 : x.boards,
    x.sealFundYuan === null ? -Infinity : x.sealFundYuan,
    x.amountYuan === null ? -Infinity : x.amountYuan,
  ] as const;
  for (const item of items.slice(1)) {
    const a = weight(item);
    const b = weight(top);
    if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]) || (a[0] === b[0] && a[1] === b[1] && a[2] > b[2])) top = item;
  }
  return {
    code: top.code,
    name: top.name,
    market: top.exchange,
    boards: top.boards,
    industry: top.industry ?? '未知',
    pct: top.pct === null ? null : roundTo(top.pct, 2),
    turnover: top.turnover === null ? null : roundTo(top.turnover, 2),
    amountYi: top.amountYuan === null ? null : roundTo(top.amountYuan / 1e8, 2),
    sealYi: top.sealFundYuan === null ? null : roundTo(top.sealFundYuan / 1e8, 2),
    price: top.price,
  };
}

/** 按所属行业统计涨停家数，取前 8（同家数按首次出现顺序）。 */
export function buildThemes(zt: readonly ZtPoolStock[] | null): ThemeCount[] {
  if (!zt) return [];
  const groups = new Map<string, string[]>();
  for (const item of cleanPool(zt)) {
    const industry = item.industry?.trim();
    if (!industry) continue;
    const list = groups.get(industry);
    if (list) list.push(item.name);
    else groups.set(industry, [item.name]);
  }
  return [...groups.entries()]
    .map(([name, samples]) => ({ name, count: samples.length, samples: samples.slice(0, 3) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
}

/* ------------------------------------------------------------------ */
/* 近 N 个交易日统计                                                    */
/* ------------------------------------------------------------------ */

export type StatsDayInput = {
  /** `YYYY-MM-DD`。 */
  date: string;
  /** 当日涨停池（非 ST、去重后由 buildStatsRows 再清洗一次）；缺失时传 null。 */
  zt: readonly ZtPoolStock[] | null;
  zb: readonly ZbPoolStock[] | null;
  dt: readonly DtPoolStock[] | null;
  /** 东财“昨日涨停池”（date 参数为目标日，其涨跌幅是目标日表现）。 */
  prevZt: readonly PrevZtPoolStock[] | null;
  /** 两市成交额，单位：亿元。 */
  amountYi: number | null;
  /** 昨日炸板股目标日平均涨跌幅（%）；仅最新交易日可用报价核验，其余为 null。 */
  prevZbPerf?: number | null;
  /** 上涨家数（仅在最新交易日能取得）。 */
  upCount?: number | null;
  /** 下跌家数（仅在最新交易日能取得）。 */
  downCount?: number | null;
};

export type StatsRow = {
  date: string;
  /** 非 ST、按代码去重后的涨停家数。 */
  ztCount: number | null;
  ztDiff: number | null;
  dtCount: number | null;
  dtDiff: number | null;
  /** 连板家数（连板数 ≥ 2）。 */
  lianban: number | null;
  lianbanDiff: number | null;
  lb2: number | null;
  lb3: number | null;
  lb4: number | null;
  lb5Plus: number | null;
  maxBoard: number | null;
  /** 最高连板股票文本，例如 `思特奇(4板)、某某(4板)`；无涨停时为 '--'。 */
  maxBoardText: string | null;
  zbCount: number | null;
  zbRate: number | null;
  /** 两市成交额，单位：亿元。 */
  amountYi: number | null;
  amountDiffPct: number | null;
  /** 昨日涨停股在当日的平均涨跌幅（%）。 */
  prevZtPerf: number | null;
  /** 昨日连板股（昨日连板数 ≥ 2）在当日的平均涨跌幅（%）。 */
  prevLbPerf: number | null;
  /** 昨日炸板股在当日的平均涨跌幅（%）；仅最新交易日可用实时报价核验。 */
  prevZbPerf: number | null;
  /** 上涨家数；仅最新交易日可取得。 */
  upCount: number | null;
  /** 下跌家数；仅最新交易日可取得。 */
  downCount: number | null;
};

export type StatsData = {
  /** 实际返回行数。 */
  days: number;
  /** 请求的天数（5/10/15）。 */
  requestedDays: number;
  rows: StatsRow[];
  startDate: string | null;
  endDate: string | null;
  /** 对 null 列的来源/口径说明。 */
  notes: string[];
};

function meanNullable(values: Array<number | null>): number | null {
  const nums = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (nums.length === 0) return null;
  return roundTo(nums.reduce((a, b) => a + b, 0) / nums.length, 2);
}

/**
 * 根据按交易日升序排列的输入生成统计行（与 Python `stats_table.py` 的主要
 * 口径一致：过滤 ST/退市并去重）。第一行没有前一日输入时增减为 null；相邻
 * 输入之间前一日为 null 时，对应增减也为 null。
 */
export function buildStatsRows(inputs: readonly StatsDayInput[]): StatsRow[] {
  const rows: StatsRow[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    const prev = i > 0 ? inputs[i - 1] : null;
    const zt = input.zt === null ? null : cleanPool(input.zt);
    const zb = input.zb === null ? null : cleanPool(input.zb);
    const dt = input.dt === null ? null : cleanPool(input.dt);
    const prevZt = input.prevZt === null ? null : cleanPool(input.prevZt);

    let ztCount: number | null = null;
    let lianban: number | null = null;
    let lb2: number | null = null;
    let lb3: number | null = null;
    let lb4: number | null = null;
    let lb5Plus: number | null = null;
    let maxBoard: number | null = null;
    let maxBoardText: string | null = null;
    if (zt) {
      ztCount = zt.length;
      const boardsOf = zt.map((x) => (x.boards === null ? 1 : x.boards));
      lianban = boardsOf.filter((b) => b >= 2).length;
      lb2 = boardsOf.filter((b) => b === 2).length;
      lb3 = boardsOf.filter((b) => b === 3).length;
      lb4 = boardsOf.filter((b) => b === 4).length;
      lb5Plus = boardsOf.filter((b) => b >= 5).length;
      maxBoard = boardsOf.length ? Math.max(...boardsOf) : 0;
      if (maxBoard > 0) {
        const tops = zt
          .filter((x) => (x.boards === null ? 1 : x.boards) === maxBoard)
          .sort((a, b) => (b.sealFundYuan ?? -Infinity) - (a.sealFundYuan ?? -Infinity) || (b.amountYuan ?? -Infinity) - (a.amountYuan ?? -Infinity));
        maxBoardText = tops.map((x) => `${x.name}(${maxBoard}板)`).join('、');
      } else {
        maxBoardText = '--';
      }
    }
    const dtCount = dt ? dt.length : null;
    const zbCount = zb ? zb.length : null;
    let zbRate: number | null = null;
    if (ztCount !== null && zbCount !== null) {
      const touch = ztCount + zbCount;
      zbRate = touch > 0 ? roundTo((zbCount / touch) * 100, 2) : 0;
    }

    let prevZtPerf: number | null = null;
    let prevLbPerf: number | null = null;
    if (prevZt) {
      prevZtPerf = meanNullable(prevZt.map((x) => x.pct));
      prevLbPerf = meanNullable(prevZt.filter((x) => (x.prevBoards ?? 1) >= 2).map((x) => x.pct));
    }

    const prevZtCount = prev && prev.zt !== null ? cleanPool(prev.zt).length : null;
    const prevLianban = prev && prev.zt !== null
      ? cleanPool(prev.zt).filter((x) => (x.boards === null ? 1 : x.boards) >= 2).length
      : null;
    const prevDtCount = prev && prev.dt !== null ? cleanPool(prev.dt).length : null;
    let amountDiffPct: number | null = null;
    if (prev && prev.amountYi !== null && prev.amountYi > 0 && input.amountYi !== null && input.amountYi > 0) {
      amountDiffPct = roundTo(((input.amountYi - prev.amountYi) / prev.amountYi) * 100, 2);
    }

    rows.push({
      date: input.date,
      ztCount,
      ztDiff: ztCount !== null && prevZtCount !== null ? ztCount - prevZtCount : null,
      dtCount,
      dtDiff: dtCount !== null && prevDtCount !== null ? dtCount - prevDtCount : null,
      lianban,
      lianbanDiff: lianban !== null && prevLianban !== null ? lianban - prevLianban : null,
      lb2,
      lb3,
      lb4,
      lb5Plus,
      maxBoard,
      maxBoardText,
      zbCount,
      zbRate,
      amountYi: input.amountYi,
      amountDiffPct,
      prevZtPerf,
      prevLbPerf,
      prevZbPerf: input.prevZbPerf ?? null,
      upCount: input.upCount ?? null,
      downCount: input.downCount ?? null,
    });
  }
  return rows;
}

export const STATS_CSV_HEADERS = [
  '日期', '涨停家数', '涨停增减', '跌停家数', '跌停增减', '连板家数', '连板增减',
  '二连板', '三连板', '四连板', '五板及以上', '最高连板', '最高板股票', '炸板家数',
  '炸板率(%)', '两市成交额(亿元)', '量能增减(%)', '昨日涨停表现(%)', '昨日连板表现(%)',
  '昨日炸板表现(%)', '上涨家数', '下跌家数',
] as const;

function csvCell(value: string | number | null): string {
  if (value === null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = value;
  // 公式注入防护：上游名称若以 = + - @ 等开头，前置单引号。
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** 昨日炸板表现等来自开盘啦历史张停表现接口的解析结果。 */
export type KaipanlaZteSnapshot = {
  /** 二连板家数（info[1]）。 */
  lb2: number | null;
  /** 三连板家数（info[2]）。 */
  lb3: number | null;
  /** 四板及以上家数（info[3]）。 */
  lb4Plus: number | null;
  /** 炸板率（%，info[7]）。 */
  zbRate: number | null;
  /** 昨日涨停表现（%，info[8]）。 */
  prevZtPerf: number | null;
  /** 昨日连板表现（%，info[9]）。 */
  prevLbPerf: number | null;
  /** 昨日炸板表现（%，info[10]）。 */
  prevZbPerf: number | null;
};

/**
 * 解析开盘啦 `HisHomeDingPan/ZhangTingExpression` 响应。
 * 该接口无完整签名时会返回包含 `"longhuvip.com"` 的占位数组，必须显式拦截。
 */
export function parseKaipanlaZtePayload(payload: unknown): KaipanlaZteSnapshot | null {
  if (!isRecord(payload)) return null;
  // 拦截风控占位假数据
  if (Array.isArray(payload.list) && JSON.stringify(payload.list).includes('longhuvip.com')) {
    return null;
  }
  const errcode = payload.errcode;
  if (errcode !== undefined && String(errcode) !== '0') return null;
  if (!Array.isArray(payload.info) || payload.info.length < 11) return null;
  const info = payload.info;
  const numAt = (idx: number, digits = 2): number | null => {
    const n = toFiniteNumber(info[idx]);
    return n === null ? null : roundTo(n, digits);
  };
  return {
    lb2: numAt(1, 0),
    lb3: numAt(2, 0),
    lb4Plus: numAt(3, 0),
    zbRate: numAt(7, 2),
    prevZtPerf: numAt(8, 2),
    prevLbPerf: numAt(9, 2),
    prevZbPerf: numAt(10, 2),
  };
}

/** 开盘啦板块强度榜项（`ZhiShuRanking/RealRankingInfo`）。 */
export type KaipanlaPlateRankItem = {
  plateId: string;
  name: string;
  strength: number;
  pct: number | null;
};

/**
 * 解析开盘啦 `ZhiShuRanking/RealRankingInfo` 强弱榜响应。
 * 拦截 `"longhuvip.com"` 风控占位假数据与非 0 `errcode`。
 */
export function parseKaipanlaZhiShuRankingPayload(payload: unknown): KaipanlaPlateRankItem[] | null {
  if (!isRecord(payload)) return null;
  if (payload.errcode !== undefined && String(payload.errcode) !== '0') return null;
  if (!Array.isArray(payload.list)) return null;
  if (payload.list.length > 0 && JSON.stringify(payload.list[0]).includes('longhuvip.com')) return null;
  const items: KaipanlaPlateRankItem[] = [];
  for (const row of payload.list) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const plateId = String(row[0] ?? '').trim();
    const name = String(row[1] ?? '').trim();
    const strength = toFiniteNumber(row[2]);
    const pct = toFiniteNumber(row[3]);
    if (!plateId || !name || name.includes('longhuvip.com') || strength === null) continue;
    items.push({ plateId, name, strength, pct: pct === null ? null : roundTo(pct, 2) });
  }
  return items;
}

/** 开盘啦历史涨停明细项（`HisHomeDingPan/HisDaBanList`，每只股票归属单一主板块）。 */
export type KaipanlaDaBanItem = {
  code6: string;
  name: string;
  plateName: string;
  plateId: string;
  reasonTags: string[];
  boardsText: string;
  boards: number | null;
};

/**
 * 解析开盘啦 `HisHomeDingPan/HisDaBanList`（`PidType=1` 涨停池）响应。
 * 显式拦截 `"longhuvip.com"` 风控占位假数据与非 0 `errcode`（如当日未归档的 `1020`）。
 */
export function parseKaipanlaDaBanListPayload(payload: unknown): { items: KaipanlaDaBanItem[]; ok: boolean } {
  if (!isRecord(payload)) return { items: [], ok: false };
  if (payload.errcode !== undefined && String(payload.errcode) !== '0') return { items: [], ok: false };
  if (!Array.isArray(payload.list)) return { items: [], ok: false };
  if (payload.list.length > 0 && JSON.stringify(payload.list[0]).includes('longhuvip.com')) {
    return { items: [], ok: false };
  }
  const items: KaipanlaDaBanItem[] = [];
  for (const row of payload.list) {
    if (!Array.isArray(row) || row.length < 17) continue;
    const code6 = String(row[0] ?? '').trim();
    const name = String(row[1] ?? '').trim();
    if (!/^\d{6}$/.test(code6) || !name || name.includes('longhuvip.com')) continue;
    const plateName = String(row[16] ?? '').trim();
    const plateId = row.length > 26 ? String(row[26] ?? '').trim() : '';
    const boardsText = row.length > 9 ? String(row[9] ?? '').trim() : '';
    const boards = row.length > 10 ? toFiniteNumber(row[10]) : null;
    const reasonRaw = row.length > 11 ? String(row[11] ?? '') : '';
    const reasonTags = reasonRaw
      .split(/[、,，；;|+／/]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const uniqueReasonTags = [...new Set(reasonTags)];
    items.push({ code6, name, plateName, plateId, reasonTags: uniqueReasonTags, boardsText, boards });
  }
  return { items, ok: true };
}

/**
 * 解析开盘啦 `ZhiShuRanking/ZhiShuStockList_W8` 板块核心股池。
 */
export function parseKaipanlaPlateStockListPayload(payload: unknown): Array<{ code6: string; name: string }> | null {
  if (!isRecord(payload)) return null;
  if (payload.errcode !== undefined && String(payload.errcode) !== '0') return null;
  if (!Array.isArray(payload.list)) return null;
  if (payload.list.length > 0 && JSON.stringify(payload.list[0]).includes('longhuvip.com')) return null;
  const items: Array<{ code6: string; name: string }> = [];
  const seen = new Set<string>();
  for (const row of payload.list) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const code6 = String(row[0] ?? '').trim();
    const name = String(row[1] ?? '').trim();
    if (!/^\d{6}$/.test(code6) || !name || name.includes('longhuvip.com') || seen.has(code6)) continue;
    seen.add(code6);
    items.push({ code6, name });
  }
  return items;
}

/**
 * 解析财联社 `x-quote.cls.cn/quote/index/home` 的全市场涨跌分布。
 * 只接受 `code === 200` 且含非负整数 rise_num/fall_num 的真实响应。
 */
export function parseClsBreadthPayload(payload: unknown): { upCount: number; downCount: number } | null {
  if (!isRecord(payload) || Number(payload.code) !== 200) return null;
  const data = isRecord(payload.data) ? payload.data : null;
  const dis = data && isRecord(data.up_down_dis) ? data.up_down_dis : null;
  if (!dis) return null;
  const up = toFiniteNumber(dis.rise_num);
  const down = toFiniteNumber(dis.fall_num);
  if (up === null || down === null || up < 0 || down < 0 || (up === 0 && down === 0)) return null;
  return { upCount: Math.round(up), downCount: Math.round(down) };
}

/** 统计表 CSV（UTF-8 BOM、CRLF、中文表头）；null 输出为空单元格。 */
export function statsToCsv(rows: readonly StatsRow[]): string {
  const lines: string[] = [STATS_CSV_HEADERS.map((h) => csvCell(h)).join(',')];
  for (const r of rows) {
    const cells: Array<string | number | null> = [
      r.date, r.ztCount, r.ztDiff, r.dtCount, r.dtDiff, r.lianban, r.lianbanDiff,
      r.lb2, r.lb3, r.lb4, r.lb5Plus, r.maxBoard, r.maxBoardText, r.zbCount, r.zbRate,
      r.amountYi, r.amountDiffPct, r.prevZtPerf, r.prevLbPerf, r.prevZbPerf, r.upCount, r.downCount,
    ];
    lines.push(cells.map(csvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/* ------------------------------------------------------------------ */
/* 竞价一字（可核验部分）与显式未计算说明                               */
/* ------------------------------------------------------------------ */

export type AuctionStock = {
  code: string;
  name: string;
  exchange: Exchange;
  firstSealTime: string | null;
  lastSealTime: string | null;
  boards: number | null;
  /** true=涨停池（封住）；false=炸板池（09:25 曾封后开板）。 */
  heldLimitUp: boolean;
  brokenCount: number | null;
  industry: string | null;
  pct: number | null;
  turnover: number | null;
  amountYi: number | null;
  sealYi: number | null;
  /** 目标日开盘价（由目标日 K 线或目标日实时报价核验）；缺失为 null。 */
  openPrice: number | null;
  prevClose: number | null;
  /** 开盘涨幅 = (openPrice - prevClose) / prevClose × 100；缺失为 null。 */
  openPct: number | null;
};

export type AuctionOpenPrice = { open: number | null; prevClose: number | null };

export type AuctionData = {
  date: string;
  latestTradingDate: string | null;
  isLatestTradingDay: boolean;
  /** 恒为 false：题材成分/发酵历史/策略筛选目前不具备可核验数据源。 */
  complete: false;
  yiziCount: number;
  heldCount: number;
  brokenCount: number;
  openPctVerified: number;
  openPctMissing: number;
  auctionYiziStocks: AuctionStock[];
  /** 明确未计算的字段，避免前端把空数组误解为“无符合条件的标的”。 */
  notComputed: string[];
  unverified: string[];
  /** 仅最新交易日可选的当前 F10 精准概念聚合；不含历史成分或完整策略。 */
  candidateThemes?: AuctionThemeCandidate[];
  themeEvidence?: { basis: 'current-f10-precise-snapshot'; queriedAt: string; coveredStocks: number; totalStocks: number; pagesFetched: number; truncated: boolean; limitation: string };
  /** 最新日的辅助策略候选：当前成分回溯，不等同原版完整历史点时效筛选。 */
  provisionalThemes?: {
    basis: 'current-membership-retrospective';
    evaluatedThemeNames: string[];
    skippedThemes: Array<{ name: string; reason: string }>;
    fermentation: Array<{ name: string; result: AuctionThemeFermentation }>;
    strategy20cm: Array<{ code: string; name: string; themes: string[]; openPct: number | null; pct: number | null; price: number | null; turnover: number | null; amountYi: number | null }>;
    strategyPositionBoard: Array<{ code: string; name: string; themes: string[]; prevBoards: number | null; prevSealTime: string | null; openPct: number | null; pct: number | null; price: number | null; turnover: number | null; amountYi: number | null }>;
    notes: string[];
  };
  summary: string;
};

export const AUCTION_NOT_COMPUTED: readonly string[] = [
  'candidateThemes',
  'breakoutThemes',
  'strategy20cm',
  'strategyPositionBoard',
];

export const AUCTION_UNVERIFIED_REASONS: readonly string[] = [
  '未接入可核验的题材/概念成分数据，candidateThemes 未计算',
  '缺少近 20 个交易日题材成分内涨停/一字板历史，发酵判定未执行',
  '策略1（同题材 20cm 竞价涨幅≥15%）与策略2（同题材主板昨日已上板）未执行',
];

/** 与旧版 auction_screener.NOISE_BOARDS 对齐：这类“标签”不是产业题材。 */
export const AUCTION_NOISE_BOARDS = new Set([
  '昨日涨停', '昨日连板', '昨日触板', '昨日涨停_含一字', '昨日连板_含一字', '沪股通', '深股通', '融资融券',
  '转融券标的', '标准普尔', '富时罗素', 'MSCI中国', '中证500', '沪深300', '上证180_', '上证380', '深证100R', '深成500',
  '创业板综', '百元股', '低价股', '微盘股', '破净股', '高股息精选', '预盈预增', '预亏预减', '股权转让', '送转预期',
  '次新股', '注册制次新股', 'ST股', '参股新三板', 'QFII重仓', '基金重仓', '社保重仓', '机构重仓', 'HS300_',
]);

export type AuctionThemeCandidate<T extends { code: string; name: string } = AuctionStock> = { name: string; yiziCount: number; yiziStocks: T[] };

/**
 * 仅按调用方给出的精准概念快照聚合同一交易日竞价一字板。
 * 不代表历史概念归属，不判断发酵或两策略，也不构造买入结论。
 */
export function findThemeCandidates<T extends { code: string; name: string }>(stocks: readonly T[], conceptsByCode: Readonly<Record<string, readonly string[]>>, minStocks = 2): AuctionThemeCandidate<T>[] {
  const groups = new Map<string, Map<string, T>>();
  for (const stock of stocks) {
    const code6 = stock.code.split('.')[0];
    for (const raw of conceptsByCode[code6] ?? []) {
      const name = raw.trim(); if (!name || AUCTION_NOISE_BOARDS.has(name)) continue;
      const bucket = groups.get(name) ?? new Map<string, T>(); bucket.set(stock.code, stock); groups.set(name, bucket);
    }
  }
  return [...groups.entries()].filter(([, matched]) => matched.size >= Math.max(1, minStocks)).map(([name, matched]) => ({ name, yiziCount: matched.size, yiziStocks: [...matched.values()].sort((a, b) => a.code < b.code ? -1 : 1) })).sort((a, b) => b.yiziCount - a.yiziCount || (a.name < b.name ? -1 : 1));
}

export type AuctionThemeFermentation = {
  basis: 'current-membership-retrospective';
  fermented: boolean | null;
  requestedDays: number;
  observedDays: number;
  missingDates: string[];
  maxZtCount: number;
  maxYiziCount: number;
  events: Array<{ date: string; ztCount: number; yiziCount: number }>;
};

/**
 * 用调用方提供的“当前题材成员”回看过去的涨停池。结果只能称为当前成分回溯，
 * 不是目标日历史成分核验；有缺失日期且未观察到事件时无法判定，返回 null。
 */
export function evaluateThemeHistory(members: readonly string[], history: readonly { date: string; ztCodes: readonly string[]; yiziCodes: readonly string[] }[], missingDates: readonly string[], thresholdZt = 5, thresholdYizi = 2): AuctionThemeFermentation {
  const set = new Set(members.map((x) => String(x).split('.')[0]!));
  const events: AuctionThemeFermentation['events'] = [];
  let maxZtCount = 0, maxYiziCount = 0;
  for (const day of history) {
    const ztCount = new Set(day.ztCodes.map((x) => x.split('.')[0]!).filter((x) => set.has(x))).size;
    const yiziCount = new Set(day.yiziCodes.map((x) => x.split('.')[0]!).filter((x) => set.has(x))).size;
    if (ztCount > maxZtCount) maxZtCount = ztCount; if (yiziCount > maxYiziCount) maxYiziCount = yiziCount;
    if (ztCount >= thresholdZt || yiziCount >= thresholdYizi) events.push({ date: day.date, ztCount, yiziCount });
  }
  return { basis: 'current-membership-retrospective', fermented: events.length > 0 ? true : missingDates.length > 0 ? null : false, requestedDays: history.length + missingDates.length, observedDays: history.length, missingDates: [...missingDates], maxZtCount, maxYiziCount, events };
}

/** 开盘涨幅（%），open 与 prevClose 必须均为正数，否则返回 null。 */
export function computeOpenPct(open: number | null, prevClose: number | null): number | null {
  if (open === null || prevClose === null || !Number.isFinite(open) || !Number.isFinite(prevClose) || open <= 0 || prevClose <= 0) {
    return null;
  }
  return roundTo(((open - prevClose) / prevClose) * 100, 2);
}

/**
 * 从当日涨停池与炸板池提取 09:25 竞价封板（非 ST）的股票：涨停池优先，
 * 炸板池补充；按代码去重。openPrices 以六位代码或规范代码为键。
 */
export function extractAuctionYiziStocks(
  zt: readonly ZtPoolStock[] | null,
  zb: readonly ZbPoolStock[] | null,
  openPrices: Record<string, AuctionOpenPrice> = {},
): AuctionStock[] {
  const out: AuctionStock[] = [];
  const seen = new Set<string>();
  const priceOf = (code: string, code6: string): AuctionOpenPrice | null => openPrices[code] ?? openPrices[code6] ?? null;
  if (zt) {
    for (const item of cleanPool(zt)) {
      if (seen.has(item.code) || !isAuctionYiziTime(item.firstSealTime)) continue;
      seen.add(item.code);
      const p = priceOf(item.code, item.code.slice(0, 6));
      out.push({
        code: item.code,
        name: item.name,
        exchange: item.exchange,
        firstSealTime: item.firstSealTime,
        lastSealTime: item.lastSealTime,
        boards: item.boards,
        heldLimitUp: true,
        brokenCount: item.brokenCount,
        industry: item.industry,
        pct: item.pct === null ? null : roundTo(item.pct, 2),
        turnover: item.turnover === null ? null : roundTo(item.turnover, 2),
        amountYi: item.amountYuan === null ? null : roundTo(item.amountYuan / 1e8, 2),
        sealYi: item.sealFundYuan === null ? null : roundTo(item.sealFundYuan / 1e8, 2),
        openPrice: p?.open ?? null,
        prevClose: p?.prevClose ?? null,
        openPct: computeOpenPct(p?.open ?? null, p?.prevClose ?? null),
      });
    }
  }
  if (zb) {
    for (const item of cleanPool(zb)) {
      if (seen.has(item.code) || !isAuctionYiziTime(item.firstSealTime)) continue;
      seen.add(item.code);
      const p = priceOf(item.code, item.code.slice(0, 6));
      out.push({
        code: item.code,
        name: item.name,
        exchange: item.exchange,
        firstSealTime: item.firstSealTime,
        lastSealTime: null,
        boards: null,
        heldLimitUp: false,
        brokenCount: item.brokenCount,
        industry: item.industry,
        pct: item.pct === null ? null : roundTo(item.pct, 2),
        turnover: item.turnover === null ? null : roundTo(item.turnover, 2),
        amountYi: item.amountYuan === null ? null : roundTo(item.amountYuan / 1e8, 2),
        sealYi: null,
        openPrice: p?.open ?? null,
        prevClose: p?.prevClose ?? null,
        openPct: computeOpenPct(p?.open ?? null, p?.prevClose ?? null),
      });
    }
  }
  return out;
}

/**
 * 组装竞价结果。`complete` 恒为 false，`notComputed`/`unverified` 明确列出
 * 尚未执行的原策略筛选；即便所有一字板都能核验开盘涨幅也不会伪装成完整筛选。
 */
export function buildAuctionData(input: {
  date: string;
  latestTradingDate: string | null;
  zt: readonly ZtPoolStock[] | null;
  zb: readonly ZbPoolStock[] | null;
  openPrices?: Record<string, AuctionOpenPrice>;
}): AuctionData {
  const stocks = extractAuctionYiziStocks(input.zt, input.zb, input.openPrices ?? {});
  const heldCount = stocks.filter((s) => s.heldLimitUp).length;
  const brokenCount = stocks.length - heldCount;
  const openPctVerified = stocks.filter((s) => s.openPct !== null).length;
  const openPctMissing = stocks.length - openPctVerified;
  const isLatestTradingDay = input.latestTradingDate !== null && input.latestTradingDate === input.date;
  const summary = `${input.date} 09:25 竞价一字板（非ST）共 ${stocks.length} 只：封住 ${heldCount} 只、炸板 ${brokenCount} 只；开盘涨幅已核验 ${openPctVerified} 只、缺失 ${openPctMissing} 只。结果不完整，完整策略尚未全部计算，详见 notComputed/unverified。`;
  return {
    date: input.date,
    latestTradingDate: input.latestTradingDate,
    isLatestTradingDay,
    complete: false,
    yiziCount: stocks.length,
    heldCount,
    brokenCount,
    openPctVerified,
    openPctMissing,
    auctionYiziStocks: stocks,
    notComputed: [...AUCTION_NOT_COMPUTED],
    unverified: [...AUCTION_UNVERIFIED_REASONS],
    summary,
  };
}
