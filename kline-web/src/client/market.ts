import {
  isRecord,
  pickField,
  pickNumber,
  toDate,
  toNumber,
  fmtFullDateTime,
  fmtDate,
  chinaToday,
  normalizeCode,
} from './format';
import type { MarketMeta, WatchItem } from './types';

/* ------------------------------------------------------------------ */
/* Generic extractors                                                  */
/* ------------------------------------------------------------------ */

export function findArray(
  data: unknown,
  preferred: readonly string[],
  depth = 0,
  allowFallback = false,
): unknown[] | null {
  if (Array.isArray(data)) return data;
  if (!isRecord(data)) return null;
  for (const key of preferred) {
    const value = data[key];
    if (Array.isArray(value)) return value;
  }
  if (depth < 2) {
    // 腾讯原始报价的十一位盘口与最新价无关。没有盘口数据时保持缺失，不推断。
    if (Array.isArray(data.quotes)) {
      if (preferred.includes('quotes')) return data.quotes;
      return null;
    }
    for (const key of preferred) {
      const value = data[key];
      if (isRecord(value)) {
        const found = findArray(value, preferred, depth + 1, false);
        if (found) return found;
      }
    }
    // Common envelopes: { data: { ... } } / { result: { ... } }.
    for (const key of ['data', 'result', 'results', 'payload', 'body']) {
      const value = data[key];
      if (isRecord(value)) {
        const found = findArray(value, preferred, depth + 1, allowFallback);
        if (found) return found;
      }
    }
  }
  if (allowFallback) {
    for (const value of Object.values(data)) {
      if (Array.isArray(value)) return value;
    }
  }
  return null;
}

function extractPreClose(data: unknown): number | null {
  if (!isRecord(data)) return null;
  const keys = ['preClose', 'prevClose', 'preclose', 'prev_close', 'pre_close', 'yesterdayClose', 'lastClose', 'basePrice', 'settlement', 'referPrice'];
  let n = pickNumber(data, keys);
  if (n !== null) return n;
  for (const nestedKey of ['quote', 'stock', 'summary', 'meta', 'base']) {
    const nested = data[nestedKey];
    if (isRecord(nested)) {
      n = pickNumber(nested, keys);
      if (n !== null) return n;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Quotes                                                              */
/* ------------------------------------------------------------------ */

export interface Quote {
  avgPrice?: number | null;
  volumeRatio?: number | null;
  code: string;
  name: string;
  price: number | null;
  pct: number | null;
  change: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  preClose: number | null;
  volume: number | null;
  amount: number | null;
  turnoverRate: number | null;
  amplitude: number | null;
  pe: number | null;
  pb: number | null;
  marketCap: number | null;
  extra: Record<string, unknown>;
}

const PRICE_KEYS = ['price', 'last', 'latest', 'latestPrice', 'lastPrice', 'close', 'current', 'currentPrice', 'now', 'trade', 'tradePrice', 'priceNow'];
const PCT_KEYS = ['pct', 'pctChange', 'changePct', 'changePercent', 'percent', 'changeRatio', 'pct_chg', '涨跌幅'];
const CHANGE_KEYS = ['change', 'chg', 'priceChange', 'changeAmount', 'diff', '涨跌额'];

function stringish(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

export function normalizeQuote(row: Record<string, unknown>, fallbackCode = ''): Quote {
  const code = normalizeCode(stringish(pickField(row, ['code', 'symbol', 'ts_code', 'secCode', 'securityCode', 'stockCode', 'ticker'])) || fallbackCode);
  const name = stringish(pickField(row, ['name', 'stockName', 'securityName', 'displayName', 'shortName', 'cnName', 'title', 'secName']));
  return {
    code,
    name,
    price: pickNumber(row, PRICE_KEYS),
    pct: pickNumber(row, PCT_KEYS),
    change: pickNumber(row, CHANGE_KEYS),
    open: pickNumber(row, ['open', 'openPrice', 'todayOpen']),
    high: pickNumber(row, ['high', 'highPrice', 'todayHigh']),
    low: pickNumber(row, ['low', 'lowPrice', 'todayLow']),
    preClose: pickNumber(row, ['preClose', 'prevClose', 'preclose', 'prev_close', 'pre_close', 'lastClose', 'yesterdayClose']),
    volume: pickNumber(row, ['volume', 'vol', 'totalVolume', '成交量']),
    amount: (() => { const wan = toNumber(row.amountWan); return wan === null ? pickNumber(row, ['amount', 'amountYi', 'turnoverAmount', 'totalAmount', '成交额']) : wan * 10000; })(),
    turnoverRate: pickNumber(row, ['turnoverRate', 'turnover_rate', 'turnover', 'turnRate', 'turn_rate', '换手率']),
    amplitude: pickNumber(row, ['amplitude', '振幅']),
    pe: pickNumber(row, ['pe', 'peTTM', 'pe_ttm', 'peRatio', '市盈率']),
    pb: pickNumber(row, ['pb', 'pbRatio', '市净率']),
    marketCap: pickNumber(row, ['marketCap', 'totalMarketCap', 'market_cap', '总市值']),
    avgPrice: pickNumber(row, ['avgPrice']), volumeRatio: pickNumber(row, ['volumeRatio']),
    extra: row,
  };
}

/** Accepts arrays, {items|quotes|...}, nested envelopes or code-keyed maps. */
export function normalizeQuotes(data: unknown): Quote[] {
  const preferred = ['items', 'quotes', 'list', 'rows', 'symbols', 'stocks', 'result', 'results', 'data'];
  const arr = findArray(data, preferred, 0, false);
  if (arr) {
    const out: Quote[] = [];
    for (const item of arr) {
      if (isRecord(item)) {
        const q = normalizeQuote(item);
        if (q.code || q.name || q.price !== null) out.push(q);
      } else if (typeof item === 'string' && item.trim()) {
        out.push(normalizeQuote({ code: item.trim() }));
      }
    }
    return out;
  }
  if (isRecord(data)) {
    // A single quote object.
    if (pickField(data, ['code', 'symbol', 'name', 'price', 'last', 'close']) !== undefined) {
      return [normalizeQuote(data)];
    }
    // A map keyed by stock code.
    const entries = Object.entries(data).filter(([, value]) => isRecord(value));
    if (entries.length > 0) {
      return entries.map(([key, value]) => normalizeQuote(value as Record<string, unknown>, /^\d{6}/.test(key) ? key : ''));
    }
  }
  return [];
}

/* ------------------------------------------------------------------ */
/* K-line candles                                                      */
/* ------------------------------------------------------------------ */

export interface Candle {
  label: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  amount: number | null;
}

export interface CandleResult {
  candles: Candle[];
  totalRows: number;
  skipped: number;
}

function isNumericLike(value: unknown): boolean {
  return toNumber(value) !== null;
}

/** Human-friendly axis/tooltip label from various timestamp representations. */
export function timeLabel(value: unknown): string {
  if (typeof value === 'string') {
    const s = value.trim();
    if (/^\d{14}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}`;
    if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    if (/^\d{10,13}$/.test(s)) {
      const d = toDate(Number(s));
      return d ? fmtFullDateTime(d) : s;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    if (/^\d{4}-\d{2}-\d{2}[ T]/.test(s) && /(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
      const d = new Date(s);
      if (!Number.isNaN(d.getTime())) return fmtFullDateTime(d);
    }
    return s;
  }
  if (typeof value === 'number') {
    const d = toDate(value);
    return d ? fmtFullDateTime(d) : String(value);
  }
  const d = toDate(value);
  return d ? fmtFullDateTime(d) : String(value ?? '');
}

const OHLC_OPEN = ['open', 'o', '开盘', 'openPrice', 'open_price'];
const OHLC_HIGH = ['high', 'h', '最高', 'highPrice', 'high_price'];
const OHLC_LOW = ['low', 'l', '最低', 'lowPrice', 'low_price'];
const OHLC_CLOSE = ['close', 'c', '收盘', 'closePrice', 'close_price', 'price'];
const OHLC_TIME = ['time', 'date', 'datetime', 'day', 'tradeDate', 'trade_date', 'timestamp', 'ts', 'dt', 't', '日期', '时间'];

function normalizeCandleRow(row: unknown): Candle | null {
  if (Array.isArray(row)) {
    if (row.length < 5) return null;
    // Common compact format: [time, open, close, high, low, volume, amount] (Eastmoney order).
    // Detect it heuristically; otherwise assume the standard OHLC order [time, open, high, low, close].
    const n1 = toNumber(row[1]);
    const n2 = toNumber(row[2]);
    const n3 = toNumber(row[3]);
    const n4 = toNumber(row[4]);
    if (n1 === null || n2 === null || n3 === null || n4 === null) return null;
    const looksLikeOclh = n3 >= Math.max(n1, n2, n4) && n4 <= Math.min(n1, n2, n3);
    const open = n1;
    const close = looksLikeOclh ? n2 : n4;
    const high = looksLikeOclh ? n3 : n2;
    const low = looksLikeOclh ? n4 : n3;
    return {
      label: timeLabel(row[0]),
      open,
      high,
      low,
      close,
      volume: row.length > 5 ? toNumber(row[5]) : null,
      amount: row.length > 6 ? toNumber(row[6]) : null,
    };
  }
  if (!isRecord(row)) return null;
  const open = pickNumber(row, OHLC_OPEN);
  const high = pickNumber(row, OHLC_HIGH);
  const low = pickNumber(row, OHLC_LOW);
  const close = pickNumber(row, OHLC_CLOSE);
  if (open === null || high === null || low === null || close === null) return null;
  if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) return null;
  const rawTime = pickField(row, OHLC_TIME);
  return {
    label: timeLabel(typeof rawTime === 'string' ? rawTime.trim().replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1$2$3') : rawTime),
    open,
    high,
    low,
    close,
    volume: pickNumber(row, ['volume', 'vol', 'v', '成交量', 'totalVolume']),
    amount: (() => { const wan = toNumber(row.amountWan); return wan === null ? pickNumber(row, ['amount', 'turnover', 'a', '成交额', 'totalAmount']) : wan * 10000; })(),
  };
}

export function normalizeCandles(data: unknown): CandleResult {
  const arr =
    findArray(data, ['candles', 'klines', 'kline', 'rows', 'bars', 'items', 'list', 'records', 'result', 'results', 'data'], 0, false) ||
    [];
  const candles: Candle[] = [];
  let skipped = 0;
  for (const row of arr) {
    const candle = normalizeCandleRow(row);
    if (candle) candles.push(candle);
    else skipped += 1;
  }
  return { candles, totalRows: arr.length, skipped };
}

/* ------------------------------------------------------------------ */
/* Intraday                                                            */
/* ------------------------------------------------------------------ */

export interface IntradayPoint {
  label: string;
  price: number;
  avg: number | null;
  volume: number | null;
  amount: number | null;
  pct: number | null;
}

export interface IntradayResult {
  points: IntradayPoint[];
  preClose: number | null;
  name: string;
  code: string;
  totalRows: number;
  skipped: number;
}

const TIME_KEYS = ['time', 'timestamp', 'ts', 'minute', 'datetime', 't', 'x', 'label', '时间'];

export function normalizeIntraday(data: unknown): IntradayResult {
  const arr =
    findArray(data, ['points', 'trends', 'ticks', 'items', 'minutes', 'rows', 'list', 'records', 'prices', 'result', 'results', 'data'], 0, false) || [];
  const preClose = extractPreClose(data);
  const points: IntradayPoint[] = [];
  let skipped = 0;
  for (const row of arr) {
    let rawTime: unknown;
    let price: number | null = null;
    let avg: number | null = null;
    let volume: number | null = null;
    let amount: number | null = null;
    let pct: number | null = null;
    if (Array.isArray(row)) {
      if (row.length < 2) {
        skipped += 1;
        continue;
      }
      rawTime = row[0];
      price = toNumber(row[1]);
      avg = row.length > 2 ? toNumber(row[2]) : null;
      volume = row.length > 3 ? toNumber(row[3]) : null;
      amount = row.length > 4 ? toNumber(row[4]) : null;
    } else if (isRecord(row)) {
      rawTime = pickField(row, TIME_KEYS);
      price = pickNumber(row, ['price', 'last', 'close', 'current', 'p', 'value', 'latest']);
      avg = pickNumber(row, ['avgPrice', 'avg_price', 'avg', 'averagePrice', 'average', 'vwap', '均价']);
      // 腾讯分时给的是累计量而不是分钟量。先按累计量保存，作图时取相邻差分。
      volume = pickNumber(row, ['cumVolume', 'volume', 'vol', 'v', '成交量', 'totalVolume']);
      amount = pickNumber(row, ['cumAmount', 'amount', 'turnover', 'a', '成交额']);
      pct = pickNumber(row, PCT_KEYS);
    } else {
      skipped += 1;
      continue;
    }
    if (price === null) {
      skipped += 1;
      continue;
    }
    const label = timeLabel(rawTime);
    if (pct === null && preClose !== null && preClose > 0) pct = ((price - preClose) / preClose) * 100;
    points.push({ label, price, avg, volume, amount, pct });
  }
  let name = '';
  let code = '';
  if (isRecord(data)) {
    name = stringish(pickField(data, ['name', 'stockName', 'securityName'])) || (isRecord(data.quote) ? stringish(pickField(data.quote, ['name'])) : '');
    code = normalizeCode(stringish(pickField(data, ['code', 'symbol', 'ts_code'])) || (isRecord(data.quote) ? stringish(pickField(data.quote, ['code', 'symbol'])) : ''));
  }
  return { points, preClose, name, code, totalRows: arr.length, skipped };
}

/* ------------------------------------------------------------------ */
/* Overview                                                            */
/* ------------------------------------------------------------------ */

export interface Breadth {
  up: number | null;
  down: number | null;
  flat: number | null;
  limitUp: number | null;
  limitDown: number | null;
  keysUsed: string[];
}

export interface OverviewShape {
  indices: Quote[];
  breadth: Breadth;
  scalars: Array<{ key: string; value: unknown }>;
}

const BREADTH_UP = ['up', 'advancing', 'advance', 'rising', 'riseCount', 'upCount', 'up_count', 'advanceCount', '上涨', '上涨家数'];
const BREADTH_DOWN = ['down', 'declining', 'decline', 'falling', 'fallCount', 'downCount', 'down_count', 'declineCount', '下跌', '下跌家数'];
const BREADTH_FLAT = ['flat', 'unchanged', 'unchangedCount', 'flatCount', '平盘'];
const BREADTH_LIMIT_UP = ['limitUp', 'limitUpCount', 'limit_up_count', 'ztCount', 'zt', '涨停', '涨停家数'];
const BREADTH_LIMIT_DOWN = ['limitDown', 'limitDownCount', 'limit_down_count', 'dtCount', 'dt', '跌停', '跌停家数'];

export function extractBreadth(data: unknown): Breadth {
  const empty: Breadth = { up: null, down: null, flat: null, limitUp: null, limitDown: null, keysUsed: [] };
  if (!isRecord(data)) return empty;
  const candidates: Array<{ obj: Record<string, unknown>; prefix: string }> = [];
  for (const key of ['breadth', 'marketBreadth', 'advanceDecline', 'upDown', 'breadthStats', 'sentiment', 'market']) {
    const value = data[key];
    if (isRecord(value)) candidates.push({ obj: value, prefix: `${key}.` });
  }
  candidates.push({ obj: data, prefix: '' });
  const find = (keys: readonly string[]): { value: number | null; key: string | null } => {
    for (const candidate of candidates) {
      const value = pickNumber(candidate.obj, keys);
      if (value !== null) {
        const actualKey = keys.find((k) => toNumber(candidate.obj[k]) === value);
        return { value, key: actualKey ? `${candidate.prefix}${actualKey}` : null };
      }
    }
    return { value: null, key: null };
  };
  const up = find(BREADTH_UP);
  const down = find(BREADTH_DOWN);
  const flat = find(BREADTH_FLAT);
  const limitUp = find(BREADTH_LIMIT_UP);
  const limitDown = find(BREADTH_LIMIT_DOWN);
  const keysUsed = [up.key, down.key, flat.key, limitUp.key, limitDown.key].filter((x): x is string => Boolean(x));
  return { up: up.value, down: down.value, flat: flat.value, limitUp: limitUp.value, limitDown: limitDown.value, keysUsed };
}

export function shapeOverview(data: unknown): OverviewShape {
  const indices: Quote[] = [];
  if (isRecord(data)) {
    const arr = findArray(data, ['indices', 'indexes', 'majorIndices', 'marketIndices', 'indexQuotes', 'benchmarks', 'index'], 0, false);
    if (arr) {
      for (const item of arr) {
        if (isRecord(item)) indices.push(normalizeQuote(item));
      }
    } else if (isRecord(data.indices)) {
      for (const raw of Object.values(data.indices)) {
        if (isRecord(raw)) indices.push(normalizeQuote(raw));
      }
    }
  } else if (Array.isArray(data)) {
    for (const item of data) {
      if (isRecord(item)) indices.push(normalizeQuote(item));
    }
  }
  const breadth = extractBreadth(data);
  const scalars: Array<{ key: string; value: unknown }> = [];
  if (isRecord(data)) {
    for (const [key, value] of Object.entries(data)) {
      if (value === null || value === undefined) continue;
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        if (breadth.keysUsed.includes(key)) continue;
        scalars.push({ key, value });
      }
    }
  }
  return { indices, breadth, scalars };
}

/* ------------------------------------------------------------------ */
/* Dynamic tables (stats / auction)                                    */
/* ------------------------------------------------------------------ */

export interface DynamicTable {
  columns: string[];
  rows: Record<string, unknown>[];
  /** false when no array-shaped dataset was found and we fell back to scalar key/value rows. */
  tabular: boolean;
  /** true when rows were generated by flattening a non-array object. */
  flattened: boolean;
}

const TABLE_KEYS = ['rows', 'auctionYiziStocks', 'quotes', 'items', 'records', 'list', 'table', 'results', 'data', 'stocks', 'signals', 'matches', 'candidates', 'values', 'entries', 'points', 'picks'];

function rowsFromArray(arr: unknown[]): DynamicTable {
  if (arr.length === 0) return { columns: [], rows: [], tabular: true, flattened: false };
  const columns: string[] = [];
  const seen = new Set<string>();
  const addColumn = (key: string) => {
    if (!seen.has(key)) {
      seen.add(key);
      columns.push(key);
    }
  };
  let objectRows = 0;
  for (const item of arr) {
    if (isRecord(item)) {
      objectRows += 1;
      for (const key of Object.keys(item)) addColumn(key);
    }
  }
  if (objectRows > 0) {
    const rows = arr.map((item) => {
      if (!isRecord(item)) return { value: item };
      const row = { ...item };
      if (typeof row.amountWan === 'number' && Number.isFinite(row.amountWan)) row.amountWan = `${(row.amountWan / 10000).toFixed(2)} 亿元`;
      return row;
    });
    // If a mix of object and primitive rows exists, expose the primitive under `value` too.
    for (const col of columns.slice()) {
      if (!seen.has(col)) addColumn(col);
    }
    return { columns, rows, tabular: true, flattened: false };
  }
  if (arr.every((item) => Array.isArray(item))) {
    const width = arr.reduce((max, item) => Math.max(max, Array.isArray(item) ? item.length : 0), 0);
    const arrayColumns = Array.from({ length: width }, (_, i) => `列 ${i + 1}`);
    const rows = arr.map((item) => {
      const row: Record<string, unknown> = {};
      (Array.isArray(item) ? item : []).forEach((value, i) => {
        row[arrayColumns[i]!] = value;
      });
      return row;
    });
    return { columns: arrayColumns, rows, tabular: true, flattened: false };
  }
  // Row-per-primitive list.
  return {
    columns: ['value'],
    rows: arr.map((item) => ({ value: item })),
    tabular: true,
    flattened: false,
  };
}

function flattenObject(obj: Record<string, unknown>, prefix = '', depth = 0, out: Array<{ key: string; value: unknown }> = []): Array<{ key: string; value: unknown }> {
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (isRecord(value) && depth < 3) {
      flattenObject(value, fullKey, depth + 1, out);
    } else if (value !== undefined) {
      out.push({ key: fullKey, value });
    }
  }
  return out;
}

export function extractTable(data: unknown, depth = 0): DynamicTable {
  if (data === null || data === undefined) return { columns: [], rows: [], tabular: false, flattened: false };
  if (Array.isArray(data)) return rowsFromArray(data);
  if (isRecord(data)) {
    // Explicit {columns:[...], rows:[[...]]} table shape.
    const headerCandidate = data.columns ?? data.headers;
    if (Array.isArray(headerCandidate) && headerCandidate.every((h) => typeof h === 'string' || typeof h === 'number')) {
      const rowsCandidate = data.rows ?? data.values;
      if (Array.isArray(rowsCandidate) && rowsCandidate.every((r) => Array.isArray(r))) {
        const headers = headerCandidate.map((h) => String(h));
        const rows = rowsCandidate.map((row) => {
          const out: Record<string, unknown> = {};
          headers.forEach((h, i) => {
            out[h] = (row as unknown[])[i];
          });
          return out;
        });
        return { columns: headers, rows, tabular: true, flattened: false };
      }
    }
    for (const key of TABLE_KEYS) {
      const value = data[key];
      if (Array.isArray(value)) return rowsFromArray(value);
    }
    if (depth < 1) {
      for (const key of ['data', 'result', 'results', 'payload']) {
        const value = data[key];
        if (isRecord(value) || Array.isArray(value)) {
          const nested = extractTable(value, depth + 1);
          if (nested.rows.length > 0 || nested.columns.length > 0) return nested;
        }
      }
    }
    const flat = flattenObject(data);
    return {
      columns: ['field', 'value'],
      rows: flat.map(({ key, value }) => ({ field: key, value })),
      tabular: false,
      flattened: true,
    };
  }
  return {
    columns: ['value'],
    rows: [{ value: data }],
    tabular: false,
    flattened: true,
  };
}

/* ------------------------------------------------------------------ */
/* Column labels                                                       */
/* ------------------------------------------------------------------ */

const LABELS: Record<string, string> = {
  code: '代码', name: '名称', date: '日期', time: '时间', datetime: '时间', tradeDate: '交易日', trade_date: '交易日',
  open: '开盘', high: '最高', low: '最低', close: '收盘', preClose: '昨收', prevClose: '昨收', price: '最新价',
  pct: '涨跌幅', pctChange: '涨跌幅', changePct: '涨跌幅', pct_chg: '涨跌幅', percent: '百分比', changePercent: '涨跌幅',
  change: '涨跌额', chg: '涨跌额', changeAmount: '涨跌额', volume: '成交量', vol: '成交量', amount: '成交额',
  turnover: '成交额', turnoverAmount: '成交额', turnoverRate: '换手率', turnover_rate: '换手率', amplitude: '振幅',
  pe: '市盈率', peTTM: '市盈率TTM', pe_ttm: '市盈率TTM', pb: '市净率', marketCap: '总市值', totalMarketCap: '总市值',
  floatMarketCap: '流通市值', up: '上涨', down: '下跌', flat: '平盘', count: '数量', total: '合计', ratio: '比例',
  score: '评分', rank: '排名', source: '来源', status: '状态', level: '等级', label: '标签', title: '标题',
  message: '消息', value: '数值', field: '字段', avg: '均价', avgPrice: '均价', average: '均价', vwap: '均价',
  ma5: 'MA5', ma10: 'MA10', ma20: 'MA20', ma30: 'MA30', ma60: 'MA60', net: '净额', netInflow: '净流入', netOutflow: '净流出',
  netAmount: '净额', buy: '买入', sell: '卖出', seat: '席位', outstanding: '流通股本', shares: '股本', eps: '每股收益',
  roe: '净资产收益率', revenue: '营业收入', profit: '净利润', growth: '增长率', zt: '涨停', dt: '跌停', ztCount: '涨停家数',
  dtCount: '跌停家数', limitUp: '涨停', limitDown: '跌停', limitUpCount: '涨停家数', limitDownCount: '跌停家数',
  firstTime: '首次封板', lastTime: '最后封板', openTimes: '开板次数', industry: '行业', sector: '板块', concept: '概念',
  reason: '原因', summary: '摘要', days: '天数', updatedAt: '更新时间', createdAt: '创建时间', importedAt: '导入时间',
  successRate: '成功率', avgReturn: '平均收益', winRate: '胜率', profitLossRatio: '盈亏比', averageReturn: '平均收益',
  dateLabel: '日期', index: '序号', id: 'ID', note: '备注', samples: '样本数', trades: '交易数',
};

export function columnLabel(key: string): string {
  if (LABELS[key]) return LABELS[key]!;
  const last = key.includes('.') ? key.slice(key.lastIndexOf('.') + 1) : key;
  if (LABELS[last]) return LABELS[last]!;
  const labels: Record<string, string> = {
    ztCount: '涨停家数', ztDiff: '涨停增减', dtCount: '跌停家数', dtDiff: '跌停增减', lianban: '连板家数', lianbanDiff: '连板增减',
    lb2: '二连板', lb3: '三连板', lb4: '四连板', lb5Plus: '五板及以上', maxBoard: '最高连板', maxBoardText: '最高板股票',
    zbCount: '炸板家数', zbRate: '炸板率%', amountYi: '两市成交额（亿元）', amountDiffPct: '成交量能增减%',
    prevZtPerf: '昨日涨停表现%', prevLbPerf: '昨日连板表现%', prevZbPerf: '昨日炸板表现%', upCount: '上涨家数', downCount: '下跌家数',
    firstSealTime: '首次封板', lastSealTime: '最后封板', boards: '连板数', heldLimitUp: '封住涨停', brokenCount: '开板次数',
    openPct: '开盘涨幅%', exchange: '交易所', amountWan: '成交额（万元）', prevBoards: '昨日连板数',
  };
  return labels[last] || last;
}

export function isChangeColumn(key: string): boolean {
  return /pct|change|涨跌|收益|return|ratio|rate/i.test(key) && !/turnover|换手/i.test(key);
}

/* ------------------------------------------------------------------ */
/* Meta                                                                */
/* ------------------------------------------------------------------ */

export type MetaTone = 'good' | 'warn' | 'bad' | 'neutral';

export interface MetaClass {
  tone: MetaTone;
  label: string;
}

export function classifyStatus(status: unknown): MetaClass {
  const raw = typeof status === 'string' ? status.trim() : status === null || status === undefined ? '' : String(status);
  const lower = raw.toLowerCase();
  if (!lower) return { tone: 'neutral', label: '状态未知' };
  if (['ok', 'success', 'succeeded', 'live', 'fresh', 'normal', 'complete', 'completed', 'ready'].includes(lower)) {
    return { tone: 'good', label: '数据正常' };
  }
  if (['degraded', 'partial', 'stale', 'fallback', 'cached', 'timeout', 'delayed'].includes(lower)) {
    return { tone: 'warn', label: '数据降级' };
  }
  if (['error', 'failed', 'failure', 'unavailable', 'down', 'empty'].includes(lower)) {
    return { tone: 'bad', label: '数据异常' };
  }
  if (['loading', 'pending', 'queued', 'running'].includes(lower)) {
    return { tone: 'neutral', label: '加载中' };
  }
  // Unknown status is shown verbatim instead of being treated as success.
  return { tone: 'neutral', label: raw };
}

export function metaErrors(meta: MarketMeta | undefined | null): string[] {
  if (!meta || !Array.isArray(meta.errors)) return [];
  return meta.errors.map((error) => {
    if (typeof error === 'string') return error;
    if (isRecord(error)) return stringish(error.message) || stringish(error.error) || safeJson(error);
    return safeJson(error);
  }).filter((x) => x.trim().length > 0);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function statusTimeLabel(meta: MarketMeta | undefined | null): string {
  if (!meta) return '未提供';
  if (meta.fetchedAt !== null && meta.fetchedAt !== undefined) return fmtFullDateTime(meta.fetchedAt);
  return '未提供';
}

export function asOfLabel(meta: MarketMeta | undefined | null): string {
  if (!meta) return '未提供';
  if (meta.asOf !== null && meta.asOf !== undefined) {
    if (typeof meta.asOf === 'string' && !/^\d+$/.test(meta.asOf) && !/\d{4}-\d{2}-\d{2}T/.test(meta.asOf)) {
      // Trade date/time sent as a descriptive string from the provider.
      return fmtFullDateTime(meta.asOf) === '—' ? meta.asOf : fmtFullDateTime(meta.asOf);
    }
    return fmtFullDateTime(meta.asOf);
  }
  return '未提供';
}

/* ------------------------------------------------------------------ */
/* Small domain helpers                                               */
/* ------------------------------------------------------------------ */

export function watchlistCodes(items: WatchItem[]): string {
  return items.map((item) => item.code).join(',');
}

export function quoteMissingCodes(items: WatchItem[], quotes: Quote[]): string[] {
  const got = new Set(quotes.map((q) => q.code));
  return items.map((item) => item.code).filter((code) => !got.has(code));
}

export function mergeWatchlistNames(quotes: Quote[], items: WatchItem[]): Quote[] {
  const names = new Map(items.map((item) => [item.code, item.name]));
  return quotes.map((quote) => {
    if (!quote.name && names.has(quote.code)) return { ...quote, name: names.get(quote.code)! };
    return quote;
  });
}

export function defaultAuctionDate(): string {
  return chinaToday();
}

export function dateFromInput(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : chinaToday();
}

export { fmtDate };
