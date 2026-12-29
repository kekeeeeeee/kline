/**
 * kline-web 行情模块 Worker 侧实现。
 *
 * - `marketRoutes`：挂载在 `/api/market` 下的 Hono 路由；鉴权由主入口负责。
 * - `MarketFeed`：Durable Object（SQLite 存储），负责共享缓存、东财池批量取数
 *   （隔离单次请求的子请求数量）、已采集分时快照与定时采集 alarm。
 *
 * 所有外部请求只能访问 `ALLOWED_HOSTS` 内的 HTTPS 源，禁用重定向，带超时与
 * 响应大小上限；上游失败一律显式报错，不返回编造的兜底数据。
 */
import { Hono, type Context } from 'hono';
import { DurableObject } from 'cloudflare:workers';
import * as M from '../shared/market.ts';
import * as B from '../shared/boards.ts';
import { clsPool, clsTypes, coverage, mergeSnapshot, nextRun, rotate } from '../shared/reliability.ts';
import { recordHealth, type Health } from '../shared/health.ts';

/* ------------------------------------------------------------------ */
/* 公共类型与常量                                                       */
/* ------------------------------------------------------------------ */

export type MarketBindings = {
  DB: D1Database;
  MARKET: DurableObjectNamespace;
  [key: string]: unknown;
};

type MarketContext = Context<{ Bindings: MarketBindings }>;

export const marketRoutes = new Hono<{ Bindings: MarketBindings }>();

const ALLOWED_HOSTS = new Set([
  'qt.gtimg.cn',
  'proxy.finance.qq.com',
  'push2ex.eastmoney.com',
  'push2.eastmoney.com',
  '79.push2.eastmoney.com',
  'push2his.eastmoney.com',
  'datacenter-web.eastmoney.com',
  'datacenter.eastmoney.com',
  'x-quote.cls.cn',
  'apphis.longhuvip.com',
  'apphq.longhuvip.com',
  'eq.10jqka.com.cn',
  'data.10jqka.com.cn',
  'emappdata.eastmoney.com',
  'stock.xueqiu.com',
]);

const MAX_BODY_BYTES = 3 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 8000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const EM_HEADERS: Record<string, string> = { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/ztb/detail' };
const TENCENT_HEADERS: Record<string, string> = { 'User-Agent': UA };
const KPL_HEADERS: Record<string, string> = {
  'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
  'User-Agent': 'lhb/5.17.9 (com.kaipanla.www; build:0; iOS 16.6.0) Alamofire/4.9.1',
};

const OVERVIEW_SOURCE = 'qt.gtimg.cn+proxy.finance.qq.com+push2ex.eastmoney.com';
const STATS_SOURCE = 'proxy.finance.qq.com+push2ex.eastmoney.com+apphis.longhuvip.com+x-quote.cls.cn+qt.gtimg.cn';
const AUCTION_SOURCE = 'proxy.finance.qq.com+push2ex.eastmoney.com+qt.gtimg.cn+datacenter.eastmoney.com';

const POOL_LABEL_CN: Record<M.PoolKind, string> = { zt: '涨停池', zb: '炸板池', dt: '跌停池', prevZt: '昨日涨停池' };

export const INDEX_DEFS: Array<{ key: M.IndexKey; code: string; name: string; ref: M.SecurityRef }> = [
  { key: 'sh', code: '000001.SH', name: '上证指数', ref: { code: '000001.SH', exchange: 'SH', symbol: 'sh000001', code6: '000001' } },
  { key: 'sz', code: '399001.SZ', name: '深证成指', ref: { code: '399001.SZ', exchange: 'SZ', symbol: 'sz399001', code6: '399001' } },
  { key: 'cyb', code: '399006.SZ', name: '创业板指', ref: { code: '399006.SZ', exchange: 'SZ', symbol: 'sz399006', code6: '399006' } },
];

class UpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamError';
  }
}

/** 连接中断、超时或网关短暂失败时，允许幂等查询切换节点。 */
export class TransientUpstreamError extends UpstreamError {}

class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}

export function safeErrorText(err: unknown, fallback = '上游请求失败'): string {
  return err instanceof UpstreamError ? err.message : fallback;
}

export function uniqueErrors(list: readonly string[]): string[] {
  return [...new Set(list.map((s) => s.trim()).filter(Boolean))];
}

export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () => worker()));
  return results;
}

/* ------------------------------------------------------------------ */
/* 响应工具                                                             */
/* ------------------------------------------------------------------ */

function jsonResponse(status: number, data: unknown, meta: M.MarketMeta): Response {
  return new Response(JSON.stringify({ data, meta }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function okMeta(source: string, asOf: string | null, fetchedAt: string, errors: string[]): M.MarketMeta {
  const cleaned = uniqueErrors(errors);
  return { source, asOf, fetchedAt, status: cleaned.length ? 'partial' : 'ok', errors: cleaned };
}

function unavailableMeta(source: string, errors: string[], fetchedAt: string = M.nowIso()): M.MarketMeta {
  return { source, asOf: null, fetchedAt, status: 'unavailable', errors: uniqueErrors(errors) };
}

function badRequest(message: string): Response {
  return jsonResponse(400, null, unavailableMeta('input', [message]));
}

function failFromError(err: unknown, source: string): Response {
  if (err instanceof BadRequestError) return badRequest(err.message);
  if (err instanceof UpstreamError) return jsonResponse(502, null, unavailableMeta(source, [err.message]));
  // 不把未知异常细节回传给客户端；日志里也不打印上游响应体或密钥。
  console.error(JSON.stringify({ event: 'market_route_error', source, at: M.nowIso() }));
  return jsonResponse(500, null, unavailableMeta(source, ['行情服务暂时不可用，请稍后重试']));
}

/* ------------------------------------------------------------------ */
/* 带 allowlist、超时、大小上限的上游 fetch                              */
/* ------------------------------------------------------------------ */

type FetchOptions = {
  method?: 'GET' | 'POST';
  body?: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
};

async function fetchBytes(url: URL, options: FetchOptions = {}): Promise<ArrayBuffer> {
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname)) {
    throw new UpstreamError(`行情源不在允许列表内：${url.hostname}`);
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url.toString(), {
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
      body: options.body,
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status !== 200) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      const message = `上游 ${url.hostname} 返回 HTTP ${res.status}`;
      if ([502, 503, 504].includes(res.status)) throw new TransientUpstreamError(message);
      throw new UpstreamError(message);
    }
    const declared = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      throw new UpstreamError(`上游 ${url.hostname} 响应过大`);
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_BODY_BYTES) throw new UpstreamError(`上游 ${url.hostname} 响应过大`);
    return buf;
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    if (controller.signal.aborted) throw new TransientUpstreamError(`上游 ${url.hostname} 请求超时（${Math.round(timeoutMs / 1000)}s）`);
    throw new TransientUpstreamError(`无法连接上游 ${url.hostname}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url: URL, options: FetchOptions = {}): Promise<unknown> {
  const buf = await fetchBytes(url, options);
  try {
    return JSON.parse(new TextDecoder().decode(buf)) as unknown;
  } catch {
    throw new UpstreamError(`上游 ${url.hostname} 返回的不是有效 JSON`);
  }
}

/* ------------------------------------------------------------------ */
/* 上游数据抓取（只使用固定 URL 模板 + 已校验参数）                      */
/* ------------------------------------------------------------------ */

export async function fetchTencentQuotes(refs: readonly M.SecurityRef[]): Promise<{ quotes: M.TencentQuote[]; errors: string[] }> {
  const bySymbol = new Map<string, M.TencentQuote>();
  const errors: string[] = [];
  const failedSymbols = new Set<string>();
  for (let i = 0; i < refs.length; i += 60) {
    const chunk = refs.slice(i, i + 60);
    const url = new URL(`https://qt.gtimg.cn/q=${chunk.map((r) => r.symbol).join(',')}`);
    try {
      const buf = await fetchBytes(url, { headers: TENCENT_HEADERS });
      let text: string;
      try {
        text = M.decodeGbk(buf);
      } catch {
        errors.push('腾讯报价 GBK 解码失败');
        for (const ref of chunk) failedSymbols.add(ref.symbol);
        continue;
      }
      const parsed = M.parseTencentQuotes(text);
      errors.push(...parsed.errors);
      for (const quote of parsed.quotes) bySymbol.set(quote.symbol, quote);
    } catch (err) {
      errors.push(safeErrorText(err, '腾讯报价请求失败'));
      for (const ref of chunk) failedSymbols.add(ref.symbol);
    }
  }
  const quotes: M.TencentQuote[] = [];
  for (const ref of refs) {
    const quote = bySymbol.get(ref.symbol);
    if (quote) quotes.push(quote);
    else if (!failedSymbols.has(ref.symbol)) errors.push(`腾讯行情未返回 ${ref.code}`);
  }
  return { quotes, errors };
}

type KlineFetchResult = { bars: M.KlineBar[]; name: string | null; invalidRows: number };

export async function fetchTencentKline(ref: M.SecurityRef, count: number, adjust: M.KlineAdjust, interval: M.KlinePeriod = 'day'): Promise<KlineFetchResult> {
  const safeCount = Math.max(1, Math.min(650, Math.floor(count)));
  const adj = adjust === 'none' ? '' : adjust;
  const key = adjust === 'qfq' ? `qfq${interval}` : adjust === 'hfq' ? `hfq${interval}` : interval;
  const url = new URL(`https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=${ref.symbol},${interval},,,${safeCount},${adj}`);
  const payload = await fetchJson(url, { headers: TENCENT_HEADERS });
  // 周/月接口的复权键是 qfqweek/qfqmonth 等。只对已知的日线键重命名后再复用严格解析器。
  let normalized = payload;
  if (interval !== 'day' && M.isRecord(payload) && M.isRecord(payload.data) && M.isRecord(payload.data[ref.symbol])) {
    const node = payload.data[ref.symbol] as Record<string, unknown>;
    if (!Array.isArray(node[klineResponseKey(adjust)]) && Array.isArray(node[key])) {
      normalized = { ...payload, data: { ...payload.data, [ref.symbol]: { ...node, [klineResponseKey(adjust)]: node[key] } } };
    }
  }
  const parsed = M.parseTencentKlinePayload(normalized, ref.symbol, adjust);
  if (parsed.error) throw new UpstreamError(parsed.error);
  return { bars: parsed.bars, name: parsed.name, invalidRows: parsed.invalidRows };
}

function klineResponseKey(adjust: M.KlineAdjust): 'qfqday' | 'hfqday' | 'day' {
  return adjust === 'qfq' ? 'qfqday' : adjust === 'hfq' ? 'hfqday' : 'day';
}

const POOL_PATH: Record<M.PoolKind, { path: string; sort: string; pagesize: string }> = {
  zt: { path: 'getTopicZTPool', sort: 'fbt:asc', pagesize: '10000' },
  zb: { path: 'getTopicZBPool', sort: 'fbt:asc', pagesize: '5000' },
  dt: { path: 'getTopicDTPool', sort: 'fund:asc', pagesize: '10000' },
  prevZt: { path: 'getYesterdayZTPool', sort: 'zs:desc', pagesize: '5000' },
};

async function fetchCls(kind: keyof typeof clsTypes) {
  const url = new URL('https://x-quote.cls.cn/quote/index/up_down_analysis');
  url.search = new URLSearchParams({ app: 'CailianpressWeb', os: 'web', sv: '8.7.9', type: clsTypes[kind], way: 'last_px', rever: '1' }).toString();
  return fetchJson(url, { headers: { 'User-Agent': UA, Referer: 'https://www.cls.cn/' }, timeoutMs: 5000 });
}

async function fetchEastmoneyPool<K extends M.PoolKind>(kind: K, date8: string, observe?: (payload: unknown) => void): Promise<M.PoolParseResult<K>> {
  if (!/^\d{8}$/.test(date8) || !M.isoDateFromCompact(date8)) throw new UpstreamError('东财池请求日期无效');
  const conf = POOL_PATH[kind];
  const url = new URL(
    `https://push2ex.eastmoney.com/${conf.path}?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&Pageindex=0&pagesize=${conf.pagesize}&sort=${conf.sort}&date=${date8}`,
  );
  const payload = await fetchJson(url, { headers: EM_HEADERS, timeoutMs: 10000 });
  const result = M.parseEastmoneyPool(payload, kind);
  if (observe && (!result.error || result.items.length)) observe(payload);
  return result;
}

async function fetchTencentMinuteSnapshot(ref: M.SecurityRef): Promise<M.IntradaySnapshot> {
  const url = new URL(`https://proxy.finance.qq.com/ifzqgtimg/appstock/app/minute/query?code=${ref.symbol}`);
  const payload = await fetchJson(url, { headers: TENCENT_HEADERS });
  if (!M.isRecord(payload)) throw new UpstreamError('腾讯分时返回不是 JSON 对象');
  const rc = M.toFiniteNumber(payload.code);
  if (rc !== null && rc !== 0) throw new UpstreamError(`腾讯分时返回错误(code=${rc})`);
  const data = M.isRecord(payload.data) ? payload.data : null;
  const rawNode = data ? data[ref.symbol] : undefined;
  const node = M.isRecord(rawNode) ? rawNode : null;
  if (!node) throw new UpstreamError(`腾讯分时未返回 ${ref.code} 数据`);
  const inner = M.isRecord(node.data) ? node.data : null;
  const rawPoints = inner && Array.isArray(inner.data) ? inner.data : null;
  const dateRaw = inner && typeof inner.date === 'string' ? inner.date.trim() : '';
  const date = M.isoDateFromCompact(dateRaw);
  if (!rawPoints || !date) throw new UpstreamError(`腾讯分时未返回 ${ref.code} 的有效日期或分时明细`);

  let name = ref.code;
  let prevClose: number | null = null;
  if (M.isRecord(node.qt)) {
    const qt = node.qt[ref.symbol];
    if (Array.isArray(qt)) {
      if (typeof qt[1] === 'string' && qt[1].trim()) name = qt[1].trim();
      const pc = M.toFiniteNumber(qt[4]);
      if (pc !== null && pc > 0) prevClose = pc;
    }
  }

  const points: M.IntradayPoint[] = [];
  const seen = new Set<string>();
  for (const line of rawPoints) {
    if (typeof line !== 'string') continue;
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4) continue;
    const rawTime = parts[0];
    if (!/^\d{4}$/.test(rawTime)) continue;
    const hh = Number(rawTime.slice(0, 2));
    const mm = Number(rawTime.slice(2, 4));
    if (hh > 23 || mm > 59) continue;
    const time = `${rawTime.slice(0, 2)}:${rawTime.slice(2, 4)}`;
    if (seen.has(time)) continue;
    const price = M.toFiniteNumber(parts[1]);
    const cumVolume = M.toFiniteNumber(parts[2]);
    const cumAmount = M.toFiniteNumber(parts[3]);
    if (price === null || price <= 0 || cumVolume === null || cumVolume < 0 || cumAmount === null || cumAmount < 0) continue;
    seen.add(time);
    points.push({
      time,
      price,
      cumVolume,
      cumAmount,
      pct: prevClose !== null ? M.roundTo(((price - prevClose) / prevClose) * 100, 2) : null,
    });
  }
  points.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  if (points.length === 0) throw new UpstreamError(`腾讯分时未返回 ${ref.code} 的有效分时点`);
  return { code: ref.code, name, date, prevClose, points, collectedAt: M.nowIso() };
}

const F10_THEME_URL = 'https://datacenter.eastmoney.com/securities/api/data/v1/get';
/**
 * 当前时间的 F10“精准概念”快照，不是带生效日期的历史成分库。按 60 只/批分片查询，
 * 避免大盘涨停家数较多时 URL 过长；并如实报告覆盖率与分页截断情况。
 */
export async function fetchCoreThemeSnapshot(stocks: readonly { code: string }[]): Promise<{ map: Record<string, string[]>; coveredStocks: number; pagesFetched: number; truncated: boolean }> {
  const codes = [...new Set(stocks.map((s) => s.code.split('.')[0]!).filter((x) => /^\d{6}$/.test(x)))];
  if (codes.length === 0) return { map: {}, coveredStocks: 0, pagesFetched: 0, truncated: false };
  const map: Record<string, string[]> = {};
  let totalPagesFetched = 0;
  let anyTruncated = false;
  for (let start = 0; start < codes.length; start += 60) {
    const chunk = codes.slice(start, start + 60);
    let pages = 1, fetched = 0;
    for (let page = 1; page <= 6; page++) {
      const url = new URL(F10_THEME_URL);
      url.search = new URLSearchParams({
        reportName: 'RPT_F10_CORETHEME_BOARDTYPE',
        columns: 'SECURITY_CODE,SECURITY_NAME_ABBR,BOARD_NAME,IS_PRECISE',
        filter: `(SECURITY_CODE in (${chunk.map((c) => `"${c}"`).join(',')}))(IS_PRECISE="1")`,
        pageNumber: String(page), pageSize: '500',
      }).toString();
      const payload = await fetchJson(url, { headers: EM_HEADERS, timeoutMs: 10000 });
      if (!M.isRecord(payload) || payload.success === false) throw new UpstreamError('东财 F10 主题接口返回失败');
      const result = M.isRecord(payload.result) ? payload.result : null;
      const rows = result && Array.isArray(result.data) ? result.data : [];
      if (page === 1) pages = Math.max(1, Math.trunc(M.toFiniteNumber(result?.pages) ?? 1));
      fetched = page;
      totalPagesFetched++;
      for (const row of rows) {
        if (!M.isRecord(row)) continue;
        const code = typeof row.SECURITY_CODE === 'string' ? row.SECURITY_CODE.trim() : '';
        const name = typeof row.BOARD_NAME === 'string' ? row.BOARD_NAME.trim() : '';
        if (!/^\d{6}$/.test(code) || !name) continue;
        // 仅返回噪声标签也表示收到过该股映射。复盘按空集合计入分母，竞价覆盖仍只计有效概念。
        const bucket = map[code] ??= [];
        if (!M.AUCTION_NOISE_BOARDS.has(name) && !bucket.includes(name)) bucket.push(name);
      }
      if (rows.length === 0 || page >= pages) break;
    }
    if (pages > fetched) anyTruncated = true;
  }
  const coveredStocks = Object.values(map).filter((names) => names.length > 0).length;
  return { map, coveredStocks, pagesFetched: totalPagesFetched, truncated: anyTruncated };
}

export async function fetchThemeMemberCounts(boardNames: readonly string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  const unique = [...new Set(boardNames.map((n) => n.trim()).filter(Boolean))];
  if (unique.length === 0) return out;
  await mapLimit(unique, 5, async (name) => {
    try {
      const url = new URL(F10_THEME_URL);
      url.search = new URLSearchParams({
        reportName: 'RPT_F10_CORETHEME_BOARDTYPE',
        columns: 'SECURITY_CODE',
        filter: `(BOARD_NAME="${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")(IS_PRECISE="1")`,
        pageNumber: '1',
        pageSize: '1',
      }).toString();
      const payload = await fetchJson(url, { headers: EM_HEADERS, timeoutMs: 6000 });
      if (!M.isRecord(payload) || payload.success === false) {
        out[name] = null;
        return;
      }
      const result = M.isRecord(payload.result) ? payload.result : null;
      const count = result ? M.toFiniteNumber(result.count) : null;
      out[name] = count !== null && count >= 0 ? Math.trunc(count) : null;
    } catch {
      out[name] = null;
    }
  });
  return out;
}

export async function fetchThemeMembers(name: string): Promise<{ items: Array<{ code6: string; name: string }>; complete: boolean }> {
  const items: Array<{ code6: string; name: string }> = []; const seen = new Set<string>(); let pages = 1, fetched = 0;
  for (let page = 1; page <= 6; page++) {
    const url = new URL(F10_THEME_URL);
    url.search = new URLSearchParams({ reportName: 'RPT_F10_CORETHEME_BOARDTYPE', columns: 'SECURITY_CODE,SECURITY_NAME_ABBR,BOARD_NAME,IS_PRECISE', filter: `(BOARD_NAME="${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")(IS_PRECISE="1")`, pageNumber: String(page), pageSize: '500' }).toString();
    const payload = await fetchJson(url, { headers: EM_HEADERS, timeoutMs: 10000 });
    if (!M.isRecord(payload) || payload.success === false) throw new UpstreamError('东财 F10 题材成分接口返回失败');
    const result = M.isRecord(payload.result) ? payload.result : null; const rows = result && Array.isArray(result.data) ? result.data : [];
    if (page === 1) pages = Math.max(1, Math.trunc(M.toFiniteNumber(result?.pages) ?? 1)); fetched = page;
    for (const row of rows) { if (!M.isRecord(row)) continue; const code6 = typeof row.SECURITY_CODE === 'string' ? row.SECURITY_CODE.trim() : ''; const stockName = typeof row.SECURITY_NAME_ABBR === 'string' ? row.SECURITY_NAME_ABBR.trim().replace(/[\u0000-\u001f<>{}\[\]]/g, '').slice(0, 40) : ''; if (/^\d{6}$/.test(code6) && stockName && !seen.has(code6)) { seen.add(code6); items.push({ code6, name: stockName }); } }
    if (rows.length === 0 || page >= pages) break;
  }
  return { items, complete: fetched >= pages };
}

/** 最新日辅助策略：用当前 F10 成分回溯历史涨停池；不是历史点时效复现，不更改原 notComputed。 */
async function buildProvisionalThemes(env: MarketBindings, date: string, calendar: readonly string[], zt: readonly M.ZtPoolStock[] | null, candidates: readonly M.AuctionThemeCandidate[], yizi: readonly M.AuctionStock[], errors: string[]): Promise<NonNullable<M.AuctionData['provisionalThemes']>> {
  const result: NonNullable<M.AuctionData['provisionalThemes']> = { basis: 'current-membership-retrospective', evaluatedThemeNames: [], skippedThemes: [], fermentation: [], strategy20cm: [], strategyPositionBoard: [], notes: ['最新日辅助观察：成分来自当前 F10 精准概念快照，不是历史成分；发酵为当前成分回溯，不构成原版完整复现或买卖建议。'] };
  const selected = candidates.slice(0, 6);
  if (selected.length < candidates.length) result.skippedThemes.push({ name: `其余 ${candidates.length - selected.length} 个题材`, reason: '为限制上游调用仅检查前 6 个候选' });
  if (selected.length === 0) return result;
  const idx = calendar.indexOf(date), pastDates = calendar.slice(Math.max(0, idx - 20), idx), missing = pastDates.length < 20 ? ['交易日历不足 20 日'] : [];
  const fetched = await mapLimit(selected, 3, async (t) => { try { return await fetchThemeMembers(t.name); } catch (err) { errors.push(safeErrorText(err, `F10 成分读取 ${t.name} 失败`)); return null; } });
  const valid: Array<{ name: string; items: Array<{ code6: string; name: string }> }> = [];
  selected.forEach((t, i) => { const m = fetched[i]; if (!m || !m.complete || m.items.length === 0) result.skippedThemes.push({ name: t.name, reason: !m ? '当前成分未取得' : !m.complete ? '成分分页被截断' : '当前成分为空' }); else valid.push({ name: t.name, items: m.items }); });
  if (valid.length === 0) return result;
  const pastMap = await fetchPoolsViaStore(env, pastDates.map((d) => ({ kind: 'zt' as const, date: d.replace(/-/g, '') })));
  const history: Array<{ date: string; ztCodes: string[]; yiziCodes: string[] }> = [];
  for (const d of pastDates) { const arr = poolItems<'zt'>(pastMap, 'zt', d.replace(/-/g, ''), errors); if (arr === null) missing.push(d); else history.push({ date: d, ztCodes: arr.map((x) => x.code), yiziCodes: arr.filter((x) => M.isAuctionYiziTime(x.firstSealTime)).map((x) => x.code) }); }
  const eligible: typeof valid = [];
  for (const t of valid) { const f = M.evaluateThemeHistory(t.items.map((x) => x.code6), history, missing, 5, 2); result.fermentation.push({ name: t.name, result: f }); if (f.fermented === true) result.skippedThemes.push({ name: t.name, reason: '当前成分回溯近 20 日达到发酵阈值' }); else if (f.fermented === null) result.skippedThemes.push({ name: t.name, reason: `历史涨停池缺失 ${f.missingDates.length} 日，无法判定未发酵` }); else eligible.push(t); }
  result.evaluatedThemeNames = eligible.map((t) => t.name); if (eligible.length === 0) return result;
  const yizi6 = new Set(yizi.map((x) => x.code.split('.')[0]!)), ztMap = new Map((zt ?? []).map((x) => [x.code.split('.')[0]!, x]));
  const pMap = new Map<string, { name: string; themes: string[]; prev: M.PrevZtPoolStock | null }>();
  for (const t of eligible) for (const m of t.items) { if (yizi6.has(m.code6) || M.isStName(m.name)) continue; const tw = /^(300|301|688)/.test(m.code6) || /^(000|001|002|003|600|601|603|605)/.test(m.code6); if (!tw) continue; const key = m.code6; const existing = pMap.get(key); if (existing) { if (!existing.themes.includes(t.name)) existing.themes.push(t.name); } else pMap.set(key, { name: m.name, themes: [t.name], prev: null }); }
  const pm = await fetchPoolsViaStore(env, [{ kind: 'prevZt', date: date.replace(/-/g, '') }]); const pe: string[] = []; const prev = poolItems<'prevZt'>(pm, 'prevZt', date.replace(/-/g, ''), pe) ?? [];
  const prevBy6 = new Map(prev.map((x) => [x.code.split('.')[0]!, x]));
  const refs: M.SecurityRef[] = []; for (const k of pMap.keys()) { const p = M.parseSecurityCode(k); if (p.ok) refs.push(p.value); }
  let quotes: M.TencentQuote[] = []; if (refs.length) { try { const q = await fetchTencentQuotes(refs); quotes = q.quotes; errors.push(...q.errors); } catch (err) { errors.push(safeErrorText(err, '腾讯报价请求失败，辅助策略候选无法核验开盘涨幅')); } }
  const qBy6 = new Map(quotes.map((q) => [q.code.split('.')[0]!, q])); let missingQuotes = 0;
  for (const [code6, m] of pMap) {
    const q = qBy6.get(code6); const openPct = q && q.time && M.chinaDateOfIso(q.time) === date ? M.computeOpenPct(q.open, q.prevClose) : null; if (!q || openPct === null || openPct === undefined) { missingQuotes++; continue; }
    const name = ztMap.get(code6)?.name ?? m.name;
    if (/^(300|301|688)/.test(code6)) { if (openPct >= 15) result.strategy20cm.push({ code: q.code, name, themes: m.themes, openPct, pct: q.pct, price: q.price, turnover: q.turnover, amountYi: q.amountYi }); }
    const prevItem = prevBy6.get(code6); if (prevItem && /^(000|001|002|003|600|601|603|605)/.test(code6)) result.strategyPositionBoard.push({ code: q.code, name, themes: m.themes, prevBoards: prevItem.prevBoards, prevSealTime: prevItem.prevSealTime, openPct, pct: q.pct, price: q.price, turnover: q.turnover, amountYi: q.amountYi });
  }
  result.strategy20cm.sort((a, b) => (b.openPct ?? -1) - (a.openPct ?? -1) || (a.code < b.code ? -1 : 1)); if (missingQuotes) result.notes.push(`${missingQuotes} 个候选缺少同日有效报价/开盘价，已排除，不补 0。`); if (pe.length) result.notes.push(...pe.slice(0, 2)); return result;
}
type Breadth = { upCount: number; downCount: number; source: string };

function isBreadth(value: unknown): value is { upCount: number; downCount: number } {
  return M.isRecord(value) && typeof value.upCount === 'number' && Number.isFinite(value.upCount) &&
    typeof value.downCount === 'number' && Number.isFinite(value.downCount);
}

/** 财联社首页全 A 涨跌分布（优先源，本机与国内网络响应快且稳定）；失败再回退东财 ulist。 */
async function fetchBreadth(): Promise<Breadth> {
  let clsErr: unknown = null;
  try {
    const clsUrl = new URL('https://x-quote.cls.cn/quote/index/home?app=CailianpressWeb&os=web&sv=7.7.5');
    const clsPayload = await fetchJson(clsUrl, { headers: TENCENT_HEADERS, timeoutMs: 5000 });
    const parsed = M.parseClsBreadthPayload(clsPayload);
    if (parsed) return { ...parsed, source: 'cls' };
    clsErr = new UpstreamError('财联社涨跌家数响应结构无效');
  } catch (err) {
    clsErr = err;
  }

  const url = new URL('https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&secids=1.000001,0.399001&fields=f104,f105');
  try {
    const payload = await fetchJson(url, { headers: EM_HEADERS, timeoutMs: 5000 });
    if (!M.isRecord(payload) || !M.isRecord(payload.data) || !Array.isArray(payload.data.diff)) {
      throw new UpstreamError('东财涨跌家数响应结构无效');
    }
    const diff = payload.data.diff;
    if (diff.length < 2) throw new UpstreamError('东财涨跌家数返回不完整');
    let upCount = 0;
    let downCount = 0;
    for (const item of diff) {
      if (!M.isRecord(item)) throw new UpstreamError('东财涨跌家数记录无效');
      const up = M.toFiniteNumber(item.f104);
      const down = M.toFiniteNumber(item.f105);
      if (up === null || down === null || up < 0 || down < 0) throw new UpstreamError('东财涨跌家数字段缺失');
      upCount += up;
      downCount += down;
    }
    return { upCount, downCount, source: 'eastmoney_ulist' };
  } catch (emErr) {
    throw new UpstreamError(`${safeErrorText(clsErr, '财联社涨跌家数失败')}；回退${safeErrorText(emErr, '东财涨跌家数失败')}`);
  }
}

/** 调用开盘啦历史接口 `HisHomeDingPan/ZhangTingExpression`，提取昨日炸板表现等汇总指标。 */
async function fetchKaipanlaZte(date: string): Promise<M.KaipanlaZteSnapshot | null> {
  if (!M.isValidDateOnly(date)) return null;
  const url = new URL('https://apphis.longhuvip.com/w1/api/index.php');
  const body = new URLSearchParams({
    apiv: 'w38',
    PhoneOSNew: '2',
    VerSion: '5.17.0.9',
    c: 'HisHomeDingPan',
    a: 'ZhangTingExpression',
    Day: date,
  }).toString();
  const payload = await fetchJson(url, {
    method: 'POST',
    headers: KPL_HEADERS,
    body,
    timeoutMs: 4500,
  });
  return M.parseKaipanlaZtePayload(payload);
}

/**
 * 分页抓取开盘啦历史涨停池（`apphis HisHomeDingPan/HisDaBanList`，单一主板块 `row[16]`）。
 * 当日盘后未归档时返回 `ok: false`（`errcode=1020`）。
 */
export async function fetchKaipanlaHisDaBanList(date: string): Promise<{ items: M.KaipanlaDaBanItem[]; ok: boolean }> {
  if (!M.isValidDateOnly(date)) return { items: [], ok: false };
  const url = new URL('https://apphis.longhuvip.com/w1/api/index.php');
  const items: M.KaipanlaDaBanItem[] = [];
  for (let idx = 0; idx < 240; idx += 60) {
    const body = new URLSearchParams({
      apiv: 'w38',
      PhoneOSNew: '2',
      VerSion: '5.17.0.9',
      c: 'HisHomeDingPan',
      a: 'HisDaBanList',
      Day: date,
      PidType: '1',
      Order: '0',
      Type: '6',
      Index: String(idx),
      st: '60',
    }).toString();
    const payload = await fetchJson(url, {
      method: 'POST',
      headers: KPL_HEADERS,
      body,
      timeoutMs: 5000,
    });
    const parsed = M.parseKaipanlaDaBanListPayload(payload);
    if (!parsed.ok) return { items: [], ok: false };
    items.push(...parsed.items);
    if (parsed.items.length < 60) break;
  }
  return { items, ok: items.length > 0 };
}

/**
 * 抓取开盘啦板块/概念强弱榜（`ZhiShuRanking/RealRankingInfo`）。
 * 传入 `date` 时查历史 `apphis`；不传 `date` 时查实时 `apphq`（已实测无占位假数据）。
 */
export async function fetchKaipanlaZhiShuRanking(date?: string | null): Promise<M.KaipanlaPlateRankItem[] | null> {
  const isHis = Boolean(date && M.isValidDateOnly(date));
  const host = isHis ? 'apphis.longhuvip.com' : 'apphq.longhuvip.com';
  const url = new URL(`https://${host}/w1/api/index.php`);
  const params: Record<string, string> = {
    apiv: 'w38',
    PhoneOSNew: '2',
    VerSion: '5.17.0.9',
    c: 'ZhiShuRanking',
    a: 'RealRankingInfo',
    ZSType: '7',
    Type: '1',
    Order: '1',
    Index: '0',
    st: '30',
  };
  if (isHis && date) params.Date = date;
  const payload = await fetchJson(url, {
    method: 'POST',
    headers: KPL_HEADERS,
    body: new URLSearchParams(params).toString(),
    timeoutMs: 5000,
  });
  return M.parseKaipanlaZhiShuRankingPayload(payload);
}

/**
 * 抓取开盘啦历史板块核心股池（`ZhiShuStockList_W8`），仅作东财成分无法匹配时的兜底。
 */
export async function fetchKaipanlaPlateStocks(
  plateId: string,
  date: string,
): Promise<Array<{ code6: string; name: string }> | null> {
  if (!plateId || !/^\d+$/.test(plateId) || !M.isValidDateOnly(date)) return null;
  const url = new URL('https://apphis.longhuvip.com/w1/api/index.php');
  const body = new URLSearchParams({
    apiv: 'w38',
    PhoneOSNew: '2',
    VerSion: '5.17.0.9',
    c: 'ZhiShuRanking',
    a: 'ZhiShuStockList_W8',
    PlateID: plateId,
    Date: date,
    Type: '6',
    Order: '1',
    Index: '0',
    st: '100',
  }).toString();
  const payload = await fetchJson(url, {
    method: 'POST',
    headers: KPL_HEADERS,
    body,
    timeoutMs: 5000,
  });
  return M.parseKaipanlaPlateStockListPayload(payload);
}

type PersistedDailyStatsRow = {
  trade_date: string;
  up_count: number | null;
  down_count: number | null;
  breadth_source: string | null;
  prev_zb_perf: number | null;
  prev_zb_source: string | null;
};

/** 批量读取 D1 中持久化的历史涨跌家数与昨日炸板表现（忽略表尚未迁移等异常，不阻塞主查询）。 */
async function loadPersistedDailyStats(
  env: MarketBindings,
  dates: readonly string[],
): Promise<Map<string, PersistedDailyStatsRow>> {
  const map = new Map<string, PersistedDailyStatsRow>();
  if (dates.length === 0) return map;
  try {
    const placeholders = dates.map(() => '?').join(',');
    const res = await env.DB.prepare(
      `SELECT trade_date, up_count, down_count, breadth_source, prev_zb_perf, prev_zb_source
       FROM daily_market_stats
       WHERE trade_date IN (${placeholders})`,
    )
      .bind(...dates)
      .all<PersistedDailyStatsRow>();
    for (const row of res.results) {
      map.set(row.trade_date, row);
    }
  } catch {
    // 兼容未执行 0003 迁移的旧环境
  }
  return map;
}

/** 写入或更新 D1 中的涨跌家数与昨日炸板表现（单字段为空时不覆盖已有非空值）。 */
async function savePersistedDailyStats(
  env: MarketBindings,
  entries: ReadonlyArray<{
    tradeDate: string;
    upCount?: number | null;
    downCount?: number | null;
    breadthSource?: string | null;
    prevZbPerf?: number | null;
    prevZbSource?: string | null;
  }>,
): Promise<void> {
  if (entries.length === 0) return;
  const nowMs = Date.now();
  try {
    const stmts = entries.map((e) =>
      env.DB.prepare(
        `INSERT INTO daily_market_stats (trade_date, up_count, down_count, breadth_source, prev_zb_perf, prev_zb_source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trade_date) DO UPDATE SET
           up_count = COALESCE(excluded.up_count, daily_market_stats.up_count),
           down_count = COALESCE(excluded.down_count, daily_market_stats.down_count),
           breadth_source = COALESCE(excluded.breadth_source, daily_market_stats.breadth_source),
           prev_zb_perf = COALESCE(excluded.prev_zb_perf, daily_market_stats.prev_zb_perf),
           prev_zb_source = COALESCE(excluded.prev_zb_source, daily_market_stats.prev_zb_source),
           updated_at = excluded.updated_at`,
      ).bind(
        e.tradeDate,
        e.upCount ?? null,
        e.downCount ?? null,
        e.breadthSource ?? null,
        e.prevZbPerf ?? null,
        e.prevZbSource ?? null,
        nowMs,
      ),
    );
    await env.DB.batch(stmts);
  } catch {
    // 写入失败不影响本次页面返回
  }
}

/* ------------------------------------------------------------------ */
/* Durable Object 共享缓存与分时采集                                     */
/* ------------------------------------------------------------------ */

type PoolBatchEntry = {
  fallback?: boolean;
  stale?: boolean;
  key: string;
  ok: boolean;
  items?: unknown[];
  warnings?: string[];
  error?: string;
  fetchedAt?: string;
};


function isIntradaySnapshot(value: unknown): value is M.IntradaySnapshot {
  return M.isRecord(value) &&
    typeof value.code === 'string' &&
    typeof value.name === 'string' &&
    typeof value.date === 'string' &&
    M.isValidDateOnly(value.date) &&
    Array.isArray(value.points) &&
    typeof value.collectedAt === 'string';
}

const SHANGHAI_DAY_MS = 24 * 3600 * 1000;


/**
 * Durable Object：SQLite 持久化共享缓存 + 分时快照 + 采集订阅。
 * 通过内部 URL（`https://market-feed.internal/...`）的 fetch 接口被路由调用。
 */
export class MarketFeed extends DurableObject<MarketBindings> {
  // 同一池的并发请求共享解析后的结果，避免多人盯盘时重复访问上游。
  private readonly pendingPools = new Map<string, Promise<PoolBatchEntry>>();

  constructor(ctx: DurableObjectState, env: MarketBindings) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.initSchema();
    });
  }

  private initSchema(): void {
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS intraday_snapshots (code TEXT NOT NULL, trade_date TEXT NOT NULL, collected_at TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (code, trade_date))');
    sql.exec('CREATE TABLE IF NOT EXISTS intraday_subscriptions (code TEXT PRIMARY KEY, updated_at INTEGER NOT NULL)');
    sql.exec('CREATE INDEX IF NOT EXISTS idx_intraday_code_date ON intraday_snapshots(code, trade_date DESC)');
  }

  private json(data: unknown, status: number = 200): Response {
    return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
  }

  private kvGet(key: string): unknown {
    const rows = this.ctx.storage.sql.exec('SELECT value, expires_at FROM kv WHERE key = ?', key).toArray();
    const row = rows[0];
    if (!row) return null;
    const expiresAt = Number(row.expires_at);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      this.ctx.storage.sql.exec('DELETE FROM kv WHERE key = ?', key);
      return null;
    }
    try {
      return JSON.parse(String(row.value)) as unknown;
    } catch {
      return null;
    }
  }

  private kvPut(key: string, value: unknown, ttlSeconds: number): boolean {
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(value);
    } catch {
      return false;
    }
    if (typeof serialized !== 'string' || serialized.length > 1_500_000) return false;
    const ttl = Math.max(1, Math.min(7 * 24 * 3600, Math.floor(ttlSeconds)));
    const now = Date.now();
    this.ctx.storage.sql.exec(
      'INSERT INTO kv (key, value, expires_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at, updated_at = excluded.updated_at',
      key, serialized, now + ttl * 1000, now,
    );
    return true;
  }

  private saveSnapshot(incoming: M.IntradaySnapshot): M.IntradaySnapshot {
    const snapshot = mergeSnapshot(this.getSnapshot(incoming.code, incoming.date), incoming);
    this.ctx.storage.sql.exec(
      'INSERT INTO intraday_snapshots (code, trade_date, collected_at, payload) VALUES (?, ?, ?, ?) ON CONFLICT(code, trade_date) DO UPDATE SET collected_at = excluded.collected_at, payload = excluded.payload',
      snapshot.code, snapshot.date, snapshot.collectedAt, JSON.stringify(snapshot),
    );
    const cutoff = M.chinaToday(Date.now() - 45 * SHANGHAI_DAY_MS);
    this.ctx.storage.sql.exec('DELETE FROM intraday_snapshots WHERE trade_date < ?', cutoff);
    return snapshot;
  }

  private getSnapshot(code: string, date: string | null): M.IntradaySnapshot | null {
    const rows = date
      ? this.ctx.storage.sql.exec('SELECT payload FROM intraday_snapshots WHERE code = ? AND trade_date = ?', code, date).toArray()
      : this.ctx.storage.sql.exec('SELECT payload FROM intraday_snapshots WHERE code = ? ORDER BY trade_date DESC LIMIT 1', code).toArray();
    const row = rows[0];
    if (!row) return null;
    try {
      const parsed = JSON.parse(String(row.payload)) as unknown;
      return isIntradaySnapshot(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private listSubscriptions(): string[] {
    const cutoff = Date.now() - 30 * 60000;
    this.ctx.storage.sql.exec('DELETE FROM intraday_subscriptions WHERE updated_at < ?', cutoff);
    const temporary = this.ctx.storage.sql.exec('SELECT code FROM intraday_subscriptions').toArray().map(row => String(row.code));
    const permanent = this.env.ACTIVE_COLLECTION === '1' ? this.kvGet('watch:codes') : null;
    return [...new Set([...temporary, ...(Array.isArray(permanent) ? permanent as string[] : [])])];
  }

  /** 直接从在用账户的自选重建并集，不在公共缓存中记录账户身份。 */
  private async syncSubscriptions() {
    if (this.env.ACTIVE_COLLECTION !== '1') return;
    const codes: string[] = [];
    let cursor = '';
    while (true) {
      const page = await this.env.DB.prepare("SELECT DISTINCT w.code FROM watchlist w JOIN users u ON u.id=w.user_id WHERE u.status='active' AND w.code>? ORDER BY w.code LIMIT 100")
        .bind(cursor).all<{ code: string }>();
      codes.push(...page.results.map(row => row.code));
      if (page.results.length < 100) break;
      cursor = page.results.at(-1)!.code;
    }
    this.kvPut('watch:codes', codes, 7 * 86400);
  }

  private async ensureAlarm(): Promise<void> {
    if (this.env.ACTIVE_COLLECTION !== '1' && !this.listSubscriptions().length) return;
    const current = await this.ctx.storage.getAlarm();
    const next = nextRun(Date.now());
    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
  }

  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const path = url.pathname;

      if (request.method === 'GET' && path === '/kv') {
        const key = url.searchParams.get('key');
        if (!key) return this.json({ error: 'missing key' }, 400);
        const value = this.kvGet(key);
        if (value === null || value === undefined) return this.json({ hit: false }, 404);
        return this.json({ hit: true, value });
      }
      if (request.method === 'PUT' && path === '/kv') {
        const key = url.searchParams.get('key');
        if (!key) return this.json({ error: 'missing key' }, 400);
        let body: unknown;
        try { body = await request.json(); } catch { return this.json({ error: 'invalid json' }, 400); }
        if (!M.isRecord(body) || body.value === undefined) return this.json({ error: 'missing value' }, 400);
        const ttl = typeof body.ttlSeconds === 'number' && Number.isFinite(body.ttlSeconds) ? body.ttlSeconds : 60;
        const stored = this.kvPut(key, body.value, ttl);
        return this.json({ ok: stored }, stored ? 200 : 422);
      }
      if (request.method === 'POST' && path === '/kv/batch-get') {
        let body: unknown;
        try { body = await request.json(); } catch { return this.json({ error: 'invalid json' }, 400); }
        if (!M.isRecord(body) || !Array.isArray(body.keys) || body.keys.length > 80) return this.json({ error: 'keys 必须为不超过 80 项的数组' }, 400);
        const values: Record<string, unknown> = {};
        for (const rawKey of body.keys) {
          if (typeof rawKey !== 'string' || !rawKey) continue;
          values[rawKey] = this.kvGet(rawKey);
        }
        return this.json({ values });
      }
      if (request.method === 'POST' && path === '/pools/batch') return await this.handlePoolsBatch(request);

      if (request.method === 'POST' && path === '/intraday/snapshot/put') {
        let body: unknown;
        try { body = await request.json(); } catch { return this.json({ error: 'invalid json' }, 400); }
        if (!M.isRecord(body) || !isIntradaySnapshot(body.snapshot)) return this.json({ error: 'invalid snapshot' }, 400);
        this.saveSnapshot(body.snapshot);
        return this.json({ ok: true });
      }
      if (request.method === 'GET' && path === '/intraday/snapshot/get') {
        const code = url.searchParams.get('code');
        if (!code) return this.json({ error: 'missing code' }, 400);
        const rawDate = url.searchParams.get('date');
        const date = rawDate && rawDate.trim() !== '' ? rawDate.trim() : null;
        if (date && !M.isValidDateOnly(date)) return this.json({ error: 'invalid date' }, 400);
        const snapshot = this.getSnapshot(code, date);
        if (!snapshot) return this.json({ hit: false }, 404);
        return this.json({ hit: true, snapshot });
      }
      if (request.method === 'GET' && path === '/intraday/snapshot/dates') {
        const code = url.searchParams.get('code');
        if (!code) return this.json({ error: 'missing code' }, 400);
        const rows = this.ctx.storage.sql.exec('SELECT trade_date FROM intraday_snapshots WHERE code = ? ORDER BY trade_date DESC LIMIT 45', code).toArray();
        return this.json({ dates: rows.map((row) => String(row.trade_date)) });
      }
      if (request.method === 'POST' && path === '/intraday/sync') {
        await this.ctx.blockConcurrencyWhile(() => this.syncSubscriptions());
        await this.ensureAlarm();
        return this.json({ ok: true });
      }
      if (request.method === 'POST' && path === '/intraday/watch') {
        let body: unknown;
        try { body = await request.json(); } catch { return this.json({ error: 'invalid json' }, 400); }
        if (!M.isRecord(body) || !Array.isArray(body.codes)) return this.json({ error: 'codes 必须为数组' }, 400);
        const now = Date.now();
        for (const rawCode of body.codes) {
          const parsed = M.parseSecurityCode(rawCode);
          if (!parsed.ok) continue;
          this.ctx.storage.sql.exec(
            'INSERT INTO intraday_subscriptions (code, updated_at) VALUES (?, ?) ON CONFLICT(code) DO UPDATE SET updated_at = excluded.updated_at',
            parsed.value.code, now,
          );
        }
        await this.ensureAlarm();
        return this.json({ ok: true, watching: this.listSubscriptions().length });
      }
      return this.json({ error: 'not_found' }, 404);
    } catch {
      return this.json({ error: 'internal_error' }, 500);
    }
  }

  private async handlePoolsBatch(request: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return this.json({ error: 'invalid json' }, 400);
    }
    if (!M.isRecord(body) || !Array.isArray(body.requests)) return this.json({ error: 'requests 必须为数组' }, 400);
    const rawRequests = body.requests;
    if (rawRequests.length === 0 || rawRequests.length > 24) return this.json({ error: 'requests 必须为 1–24 项' }, 400);
    const results: PoolBatchEntry[] = new Array(rawRequests.length);
    let cursor = 0;
    const lane = async () => {
      while (cursor < rawRequests.length) {
        const index = cursor++;
        results[index] = await this.handleOnePoolRequest(rawRequests[index]);
      }
    };
    await Promise.all([lane(), lane(), lane(), lane()]);
    return this.json({ results });
  }

  private async handleOnePoolRequest(raw: unknown): Promise<PoolBatchEntry> {
    if (!M.isRecord(raw) || typeof raw.kind !== 'string' || typeof raw.date !== 'string') {
      return { key: 'invalid', ok: false, error: '无效的池请求' };
    }
    const kind = raw.kind as M.PoolKind;
    const date8 = raw.date;
    if (!(kind in POOL_PATH) || !/^\d{8}$/.test(date8) || !M.isoDateFromCompact(date8)) {
      return { key: 'invalid', ok: false, error: '无效的池请求' };
    }
    const key = `${kind}:${date8}`;
    const cacheKey = 'pool:v2:' + key;
    const monitor = raw.monitor === true && kind !== 'prevZt' && date8 === M.compactDate8(M.chinaToday());
    const hit = this.kvGet(cacheKey) as PoolBatchEntry | null;
    if (hit?.ok) return hit;
    const pending = this.pendingPools.get(key);
    let result: PoolBatchEntry;
    if (pending) result = await pending;
    else {
      const task = this.refreshPool(kind, date8, key, cacheKey);
      this.pendingPools.set(key, task);
      try { result = await task; } finally { this.pendingPools.delete(key); }
    }
    if (result.ok || !monitor) return result;
    // 备源和旧值仅走监控分支，不能进入基础统计、竞价和正式复盘。
    const backupKey = 'monitor:' + key;
    const cached = this.kvGet(backupKey) as PoolBatchEntry | null;
    if (cached && !cached.stale) return cached;
    if (cached?.stale && cached.fetchedAt && Date.now() - Date.parse(cached.fetchedAt) < 15000) return cached;
    const inFlight = this.pendingPools.get(backupKey);
    if (inFlight) return inFlight;
    const task = this.backupPool(kind, date8, result);
    this.pendingPools.set(backupKey, task);
    try {
      const backup = await task;
      if (!backup.stale) this.kvPut(backupKey, backup, 15);
      return backup;
    } finally { this.pendingPools.delete(backupKey); }
  }

  private async refreshPool(kind: M.PoolKind, date8: string, key: string, cacheKey: string): Promise<PoolBatchEntry> {
    const cool = this.kvGet('cool:' + key) as PoolBatchEntry | null;
    if (cool) return cool;
    const start = Date.now();
    try {
      const parsed = await fetchEastmoneyPool(kind, date8, payload => this.observe('东财.' + kind, payload, start));
      if (parsed.error && !parsed.items.length) throw new UpstreamError(parsed.error);
      const result = { key, ok: true, items: M.cleanPool(parsed.items), warnings: parsed.error ? [parsed.error] : [], fetchedAt: M.nowIso() };
      const historical = date8 < M.chinaToday().replace(/-/g, '');
      if (!parsed.error) {
        this.kvPut(cacheKey, result, historical ? 43200 : 30);
        if (!historical) this.kvPut('last:' + key, result, 300);
      }
      return result;
    } catch (err) {
      const error = safeErrorText(err, '东财池抓取失败');
      this.observe('东财.' + kind, null, start, error);
      const failed = { key, ok: false, error };
      this.kvPut('cool:' + key, failed, 15);
      return failed;
    }
  }

  private async backupPool(kind: Exclude<M.PoolKind, 'prevZt'>, date8: string, failed: PoolBatchEntry): Promise<PoolBatchEntry> {
    const start = Date.now();
    let reason = '';
    try {
      const payload = await fetchCls(kind);
      const items = clsPool(payload, kind, M.isoDateFromCompact(date8)!);
      this.observe('财联社.' + kind, payload, start);
      const result = { key: failed.key, ok: true, items, fetchedAt: M.nowIso(), fallback: true,
        warnings: [failed.error + '，使用财联社备用来源，缺失字段保持为空'] };
      this.kvPut('last:' + failed.key, result, 300);
      return result;
    } catch (error) {
      reason = error instanceof Error && error.message.startsWith('财联社') ? error.message : safeErrorText(error, '财联社池不可用');
      this.observe('财联社.' + kind, null, start, reason);
    }
    const old = this.kvGet('last:' + failed.key) as PoolBatchEntry | null;
    const warning = [failed.error, reason].filter(Boolean).join('；');
    if (old?.fetchedAt && Date.now() - Date.parse(old.fetchedAt) <= 300000 && M.chinaDateOfIso(old.fetchedAt) === M.chinaToday()) {
      return { ...old, stale: true, warnings: ['数据延迟：' + warning, ...(old.warnings ?? [])] };
    }
    return { ...failed, error: warning };
  }

  private observe(id: string, payload: unknown, start: number, error?: string) {
    const now = Date.now();
    const key = 'health:' + id;
    const previous = this.kvGet(key) as Health | null;
    const health = recordHealth(previous, id, payload, start, now, error);
    this.kvPut(key, health, 7 * 86400);
  }

  /** 单轮最多四十只，保存游标轮转。盘后与午间只请求有缺口的股票。 */
  async alarm(): Promise<void> {
    const now = Date.now();
    const date = M.chinaToday(now);
    const local = new Date(now + M.SHANGHAI_OFFSET_MS);
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
    const active = this.env.ACTIVE_COLLECTION === '1';
    const report = { date, startedAt: M.nowIso(now), total: 0, pending: 0, requested: 0, success: 0, complete: 0, timeouts: 0, reason: '' };
    try {
      if (local.getUTCDay() % 6 === 0) return;
      if (active && (minute === 555 || !this.kvGet('watch:codes'))) await this.syncSubscriptions();
      const subs = this.listSubscriptions();
      report.total = subs.length;
      const repair = [695, 905, 920].includes(minute);
      if (!subs.length || !(M.isTradingSession(now) || [690, 900].includes(minute) || (active && (repair || minute === 555)))) return;
      if (!this.kvGet('trading:' + date)) {
        const calendar = await fetchTencentKline(INDEX_DEFS[0].ref, 3, 'none');
        if (calendar.bars.at(-1)?.date !== date) { report.reason = '指数日线尚未确认今日开市'; return; }
        this.kvPut('trading:' + date, true, 86400);
      }
      if (minute === 555) return;
      const queue = repair ? subs.filter(code => coverage(this.getSnapshot(code, date)?.points ?? [], minute).gaps.length) : subs;
      const cursorKey = repair ? 'repair:cursor' : 'watch:cursor';
      const selected = rotate(queue, String(this.kvGet(cursorKey) ?? ''), 40);
      report.pending = queue.length - selected.length;
      report.requested = selected.length;
      if (selected.length) this.kvPut(cursorKey, selected.at(-1), 86400);
      await mapLimit(selected, 4, async code => {
        const parsed = M.parseSecurityCode(code);
        if (!parsed.ok) return;
        try {
          const snapshot = await fetchTencentMinuteSnapshot(parsed.value);
          if (snapshot.date !== date) { report.reason = '部分分时日期错位'; return; }
          const saved = this.saveSnapshot(snapshot);
          report.success++;
          if (!coverage(saved.points, minute).gaps.length) report.complete++;
        } catch (error) {
          report.reason = safeErrorText(error, '部分标的采集失败');
          if (report.reason.includes('超时')) report.timeouts++;
        }
      });
    } catch (error) {
      report.reason = safeErrorText(error, '订阅或交易日核验失败');
    } finally {
      this.kvPut('collection:latest', { ...report, durationMs: Date.now() - now }, 7 * 86400);
      await this.ensureAlarm();
    }
  }
}

/* ------------------------------------------------------------------ */
/* 路由 → DO 的内部调用工具                                             */
/* ------------------------------------------------------------------ */

function getStub(env: MarketBindings): DurableObjectStub | null {
  try {
    const ns = env.MARKET;
    if (!ns) return null;
    return ns.get(ns.idFromName('market-feed-global'));
  } catch {
    return null;
  }
}

const INTERNAL_BASE = 'https://market-feed.internal';

export async function syncCollection(env: MarketBindings) {
  if (env.ACTIVE_COLLECTION !== '1') return;
  try {
    const response = await getStub(env)?.fetch(INTERNAL_BASE + '/intraday/sync', { method: 'POST' });
    if (!response?.ok) throw new Error();
  } catch {
    console.warn('主动采集订阅同步失败，等待下次核对');
  }
}

marketRoutes.get('/collection/status', async context => context.json({
  enabled: context.env.ACTIVE_COLLECTION === '1', latest: await kvGetJson(context.env, 'collection:latest'),
}));

async function kvGetJson<T>(env: MarketBindings, key: string): Promise<T | null> {
  const stub = getStub(env);
  if (!stub) return null;
  try {
    const res = await stub.fetch(`${INTERNAL_BASE}/kv?key=${encodeURIComponent(key)}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { value?: T } | null;
    return body && body.value !== undefined ? body.value : null;
  } catch {
    return null;
  }
}

async function kvPutJson(env: MarketBindings, key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const stub = getStub(env);
  if (!stub) return;
  try {
    await stub.fetch(`${INTERNAL_BASE}/kv?key=${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value, ttlSeconds }),
    });
  } catch {
    // 共享缓存不可用时降级为实时抓取；不影响本次数据真实性。
  }
}

export async function sourceHealth(env: MarketBindings) {
  const ids = [...Object.keys(POOL_PATH).map(kind => '东财.' + kind), '财联社.zt', '财联社.zb', '财联社.dt'];
  const values = await kvBatchGet<Health>(env, ids.map(id => 'health:' + id));
  const cutoff = Math.floor(Date.now() / 3600000) - 24;
  return ids.map(id => {
    const health = values['health:' + id];
    return { id, health: health ? { ...health, hours: health.hours.filter(item => item.hour > cutoff) } : null };
  });
}

async function kvBatchGet<T>(env: MarketBindings, keys: readonly string[]): Promise<Record<string, T | null>> {
  const out: Record<string, T | null> = {};
  if (keys.length === 0) return out;
  const stub = getStub(env);
  if (!stub) return out;
  for (let i = 0; i < keys.length; i += 80) {
    const chunk = keys.slice(i, i + 80);
    try {
      const res = await stub.fetch(`${INTERNAL_BASE}/kv/batch-get`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ keys: chunk }),
      });
      if (!res.ok) continue;
      const body = (await res.json()) as { values?: Record<string, T | null> } | null;
      if (body && body.values) Object.assign(out, body.values);
    } catch {
      // ignore: 调用方把缺失值当作 null 并给出说明
    }
  }
  return out;
}

const pendingLoads = new Map<string, Promise<M.MarketEnvelope<unknown>>>();

/** 仅合并公共行情，私有用户数据不得进入此缓存。冷却期间仍按当前时刻检查旧值。 */
export async function withCache<T>(env: MarketBindings, key: string, ttlSeconds: number,
  loader: () => Promise<M.MarketEnvelope<T>>, maxSeconds = ttlSeconds,
  mode: 'quote' | 'today' | 'history' = 'today'): Promise<M.MarketEnvelope<T>> {
  const pending = pendingLoads.get(key);
  if (pending) return pending as Promise<M.MarketEnvelope<T>>;
  const load = async (): Promise<M.MarketEnvelope<T>> => {
    const failureKey = 'failed:' + key;
    const values = await kvBatchGet<M.MarketEnvelope<T>>(env, [key, key + ':last', failureKey]);
    const live = values[key];
    const hit = live?.data != null && live.meta?.status === 'ok' ? live : values[key + ':last'];
    const now = Date.now();
    if (live?.data != null && live.meta?.status === 'ok' && now >= Date.parse(live.meta.fetchedAt) &&
        now - Date.parse(live.meta.fetchedAt) < ttlSeconds * 1000 && (mode === 'history' || M.chinaDateOfIso(live.meta.fetchedAt) === M.chinaToday(now))) return live;
    let failed = values[failureKey];
    if (!failed || M.chinaDateOfIso(failed.meta.fetchedAt) !== M.chinaToday(now)) {
      try {
        const fresh = await loader();
        if (fresh.data !== null) {
          if (fresh.meta.status === 'ok') {
            await Promise.all([kvPutJson(env, key, fresh, ttlSeconds), kvPutJson(env, key + ':last', fresh, maxSeconds)]);
          }
          return fresh;
        }
        failed = fresh;
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        failed = { data: null, meta: unavailableMeta(hit?.meta.source ?? key.split(':')[0], [error.message]) };
      }
      await kvPutJson(env, failureKey, failed, Math.min(ttlSeconds, 30));
    }
    if (!hit || maxSeconds <= ttlSeconds) return failed;
    if (mode === 'quote' && !(hit.data as M.QuotesData | null)?.quotes.every(quote => quote.time && M.chinaDateOfIso(quote.time) === M.chinaToday() &&
        Date.parse(quote.time) <= Date.now() && Date.now() - Date.parse(quote.time) <= maxSeconds * 1000)) return failed;
    return M.staleEnvelope(hit, failed.meta, maxSeconds, mode, Date.now());
  };
  const task = load();
  pendingLoads.set(key, task);
  try { return await task; } finally { pendingLoads.delete(key); }
}

export async function fetchPoolsViaStore(
  env: MarketBindings,
  requests: ReadonlyArray<{ kind: M.PoolKind; date: string }>,
  monitor = false,
): Promise<Map<string, PoolBatchEntry>> {
  const map = new Map<string, PoolBatchEntry>();
  if (requests.length === 0) return map;
  const stub = getStub(env);
  if (!stub) {
    // 没有 DO 绑定时的直连降级（本地单测/极端情况）。
    for (const req of requests) {
      const key = `${req.kind}:${req.date}`;
      try {
        const parsed = await fetchEastmoneyPool(req.kind, req.date);
        const cleaned = M.cleanPool(parsed.items as Array<{ code: string; name: string }>);
        if (parsed.items.length === 0 && parsed.error) map.set(key, { key, ok: false, error: parsed.error });
        else map.set(key, { key, ok: true, items: cleaned, warnings: parsed.error ? [parsed.error] : [], fetchedAt: M.nowIso() });
      } catch (err) {
        map.set(key, { key, ok: false, error: safeErrorText(err, '东财池抓取失败') });
      }
    }
    return map;
  }
  for (let i = 0; i < requests.length; i += 10) {
    const chunk = requests.slice(i, i + 10);
    try {
      const res = await stub.fetch(`${INTERNAL_BASE}/pools/batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requests: chunk.map((r) => ({ kind: r.kind, date: r.date, monitor })) }),
      });
      if (!res.ok) throw new Error(`bad status ${res.status}`);
      const body = (await res.json()) as { results?: PoolBatchEntry[] } | null;
      if (!body || !Array.isArray(body.results)) throw new Error('bad body');
      for (const entry of body.results) {
        if (entry && typeof entry.key === 'string') map.set(entry.key, entry);
      }
    } catch {
      for (const req of chunk) {
        const key = `${req.kind}:${req.date}`;
        map.set(key, { key, ok: false, error: '共享池缓存服务暂不可用' });
      }
    }
  }
  return map;
}

export function poolItems<K extends M.PoolKind>(
  map: Map<string, PoolBatchEntry>,
  kind: K,
  date8: string,
  errors: string[],
): M.PoolItemMap[K][] | null {
  const key = `${kind}:${date8}`;
  const entry = map.get(key);
  const label = POOL_LABEL_CN[kind];
  if (!entry) {
    errors.push(`${label} ${date8} 未取到结果`);
    return null;
  }
  if (!entry.ok) {
    errors.push(`${label} ${date8} 获取失败：${entry.error ?? '上游不可用'}`);
    return null;
  }
  if (Array.isArray(entry.warnings)) {
    for (const warning of entry.warnings) errors.push(`${label} ${date8}：${warning}`);
  }
  if (!Array.isArray(entry.items)) {
    errors.push(`${label} ${date8} 响应缺少 items`);
    return null;
  }
  return entry.items as M.PoolItemMap[K][];
}

/* ------------------------------------------------------------------ */
/* 分时快照 DO 接口                                                     */
/* ------------------------------------------------------------------ */

async function snapshotGet(env: MarketBindings, code: string, date?: string): Promise<M.IntradaySnapshot | null> {
  const stub = getStub(env);
  if (!stub) return null;
  try {
    const query = date
      ? `code=${encodeURIComponent(code)}&date=${encodeURIComponent(date)}`
      : `code=${encodeURIComponent(code)}`;
    const res = await stub.fetch(`${INTERNAL_BASE}/intraday/snapshot/get?${query}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { hit?: boolean; snapshot?: unknown } | null;
    return body && body.hit === true && isIntradaySnapshot(body.snapshot) ? body.snapshot : null;
  } catch {
    return null;
  }
}

async function snapshotPut(env: MarketBindings, snapshot: M.IntradaySnapshot): Promise<void> {
  const stub = getStub(env);
  if (!stub) return;
  try {
    await stub.fetch(`${INTERNAL_BASE}/intraday/snapshot/put`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ snapshot }),
    });
  } catch {
    // 快照存储失败不影响本次实时结果；下次采集/查询会重试。
  }
}

async function snapshotDates(env: MarketBindings, code: string): Promise<string[] | null> {
  const stub = getStub(env);
  if (!stub) return null;
  try {
    const res = await stub.fetch(`${INTERNAL_BASE}/intraday/snapshot/dates?code=${encodeURIComponent(code)}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { dates?: unknown };
    if (!Array.isArray(body.dates)) return null;
    return body.dates.filter((value): value is string => typeof value === 'string' && M.isValidDateOnly(value)).slice(0, 45);
  } catch {
    return null;
  }
}

async function snapshotWatch(env: MarketBindings, code: string): Promise<void> {
  const stub = getStub(env);
  if (!stub) return;
  try {
    await stub.fetch(`${INTERNAL_BASE}/intraday/watch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ codes: [code] }),
    });
  } catch {
    // 订阅失败不影响本次返回。
  }
}

function intradayAsOf(snapshot: M.IntradaySnapshot): string | null {
  const last = snapshot.points.length ? snapshot.points[snapshot.points.length - 1] : null;
  if (!last || typeof last.time !== 'string' || !/^\d{2}:\d{2}$/.test(last.time)) return null;
  return M.isoAt(snapshot.date, `${last.time}:00`);
}

/* ------------------------------------------------------------------ */
/* /quotes                                                              */
/* ------------------------------------------------------------------ */

marketRoutes.get('/quotes', async (c) => {
  const source = 'qt.gtimg.cn';
  try {
    const parsed = M.parseSecurityCodes(c.req.query('codes') ?? null, { max: 100 });
    if (parsed.items.length === 0) return badRequest(parsed.errors[0] ?? 'codes 参数无效');
    const refs = parsed.items;
    const cacheKey = `quotes:v1:${refs.map((r) => r.symbol).sort().join(',')}`;
    const envelope = await withCache<M.QuotesData>(c.env, cacheKey, 5, async (): Promise<M.MarketEnvelope<M.QuotesData>> => {
      const fetchedAt = M.nowIso();
      const result = await fetchTencentQuotes(refs);
      const errors = [...parsed.errors, ...result.errors];
      if (result.quotes.length === 0) {
        return {
          data: null,
          meta: unavailableMeta(source, errors.length ? errors : ['腾讯行情未返回任何请求的证券'], fetchedAt),
        };
      }
      const times = result.quotes.map((q) => q.time).filter((t): t is string => t !== null).sort();
      const asOf = times.length ? times[times.length - 1] : null;
      const data: M.QuotesData = { quotes: result.quotes, requested: refs.length, returned: result.quotes.length };
      return { data, meta: okMeta(source, asOf, fetchedAt, errors) };
    }, 60, 'quote');
    if (envelope.data === null) return jsonResponse(502, null, envelope.meta);
    return jsonResponse(200, envelope.data, envelope.meta);
  } catch (err) {
    return failFromError(err, source);
  }
});

/* ------------------------------------------------------------------ */
/* /kline                                                               */
/* ------------------------------------------------------------------ */

marketRoutes.get('/kline', async (c) => {
  const source = 'proxy.finance.qq.com';
  try {
    const parsedCode = M.parseSecurityCode(c.req.query('code') ?? '');
    if (!parsedCode.ok) return badRequest(parsedCode.error);
    const ref = parsedCode.value;

    const period = (c.req.query('period') ?? 'day').trim().toLowerCase();
    if (period !== 'day' && period !== 'week' && period !== 'month') return badRequest('period 仅支持 day、week、month');
    const adjustRaw = (c.req.query('adjust') ?? 'qfq').trim().toLowerCase();
    let adjust: M.KlineAdjust;
    if (adjustRaw === 'qfq' || adjustRaw === 'hfq' || adjustRaw === 'none') adjust = adjustRaw;
    else if (adjustRaw === '' || adjustRaw === 'bfq') adjust = 'none';
    else return badRequest('adjust 仅支持 qfq、hfq、none');

    const limitRaw = c.req.query('limit');
    let limit = 120;
    if (limitRaw !== undefined && limitRaw.trim() !== '') {
      if (!/^\d+$/.test(limitRaw.trim())) return badRequest('limit 需为 1–500 的整数');
      limit = Number(limitRaw.trim());
      if (!Number.isFinite(limit) || limit < 1 || limit > 500) return badRequest('limit 需为 1–500 的整数');
    }

    const cacheKey = `kline:v2:${ref.symbol}:${adjust}:${limit}:${period}`;
    const envelope = await withCache<M.KlineData>(c.env, cacheKey, 60, async (): Promise<M.MarketEnvelope<M.KlineData>> => {
      const fetchedAt = M.nowIso();
      // 周/月统一从已验证日线聚合。不能假定上游已处理除权日、边界或不完整当前周期；
      // 不复权时按区间高/低/开/收聚合，成交量按手求和，成交额按万元求和，换手率不累加。
      const fetched = await fetchTencentKline(ref, period === 'day' ? limit + 1 : Math.min(500, limit * (period === 'week' ? 6 : 23) + 24), adjust);
      if (fetched.bars.length === 0) {
        return { data: null, meta: unavailableMeta(source, [`腾讯K线未返回 ${ref.code} 的有效日K数据`], fetchedAt) };
      }
      const errors: string[] = [];
      if (fetched.invalidRows > 0) errors.push(`腾讯K线跳过 ${fetched.invalidRows} 条无效记录`);
      const bars = (period === 'day' ? fetched.bars : M.aggregateKlineBars(fetched.bars, period)).slice(-limit);
      const lastDate = period === 'day' ? bars[bars.length - 1]?.date : fetched.bars[fetched.bars.length - 1]?.date;
      const data: M.KlineData = { code: ref.code, name: fetched.name, period, adjust, bars, ...(period === 'day' ? {} : { aggregation: { sourceInterval: 'day' as const, leadingPeriodMayBeIncomplete: true, method: '日 K 聚合：首开、末收、区间高低；成交量/额求和；换手率不累加；首末周期可能不完整' } }) };
      return { data, meta: okMeta(source, M.dailyAsOf(lastDate ?? M.chinaToday()), fetchedAt, errors) };
    });
    if (envelope.data === null) return jsonResponse(502, null, envelope.meta);
    return jsonResponse(200, envelope.data, envelope.meta);
  } catch (err) {
    return failFromError(err, source);
  }
});

/* ------------------------------------------------------------------ */
/* /overview                                                            */
/* ------------------------------------------------------------------ */

marketRoutes.get('/overview', async (c) => {
  const source = OVERVIEW_SOURCE;
  try {
    const cacheKey = 'overview:v1';
    const envelope = await withCache<M.OverviewData>(c.env, cacheKey, 15, async (): Promise<M.MarketEnvelope<M.OverviewData>> => {
      const fetchedAt = M.nowIso();
      const errors: string[] = [];
      const [quoteSettled, klineSettled] = await Promise.allSettled([
        fetchTencentQuotes(INDEX_DEFS.map((d) => d.ref)),
        fetchTencentKline(INDEX_DEFS[0].ref, 3, 'none'),
      ]);

      let quotes: M.TencentQuote[] = [];
      if (quoteSettled.status === 'fulfilled') {
        quotes = quoteSettled.value.quotes;
        errors.push(...quoteSettled.value.errors);
      } else {
        errors.push(safeErrorText(quoteSettled.reason, '腾讯指数报价请求失败'));
      }

      let tradeDate: string | null = null;
      if (klineSettled.status === 'fulfilled' && klineSettled.value.bars.length > 0) {
        const bars = klineSettled.value.bars;
        tradeDate = bars[bars.length - 1].date;
        if (klineSettled.value.invalidRows > 0) errors.push(`腾讯指数K线跳过 ${klineSettled.value.invalidRows} 条无效记录`);
      } else {
        errors.push(klineSettled.status === 'rejected' ? safeErrorText(klineSettled.reason, '腾讯指数K线请求失败') : '腾讯指数K线未返回有效交易日');
      }
      if (!tradeDate) {
        const dates = quotes
          .map((q) => (q.time ? M.chinaDateOfIso(q.time) : null))
          .filter((d): d is string => d !== null)
          .sort();
        if (dates.length > 0) {
          tradeDate = dates[dates.length - 1];
          errors.push('交易日历K线不可用，tradeDate 按指数报价的北京时间日期推断');
        }
      }
      if (!tradeDate) {
        return { data: null, meta: unavailableMeta(source, [...errors, '无法确定最近交易日'], fetchedAt) };
      }

      const quoteBySymbol = new Map(quotes.map((q) => [q.symbol, q]));
      const indices = {} as Record<M.IndexKey, M.OverviewIndex>;
      for (const def of INDEX_DEFS) {
        const q = quoteBySymbol.get(def.ref.symbol);
        indices[def.key] = {
          key: def.key,
          code: def.code,
          name: q?.name || def.name,
          price: q?.price ?? null,
          prevClose: q?.prevClose ?? null,
          open: q?.open ?? null,
          high: q?.high ?? null,
          low: q?.low ?? null,
          change: q?.change ?? null,
          pct: q?.pct ?? null,
          amountWan: q?.amountWan ?? null,
          time: q?.time ?? null,
        };
        if (!q) errors.push(`腾讯指数报价缺失：${def.name}（${def.ref.symbol}）`);
      }

      const shAmount = indices.sh.amountWan;
      const szAmount = indices.sz.amountWan;
      const totalAmountWan = shAmount !== null && szAmount !== null ? shAmount + szAmount : null;
      const totalAmountYi = totalAmountWan === null ? null : M.roundTo(totalAmountWan / 1e4, 2);
      const totalAmountTrillion = totalAmountWan === null ? null : M.roundTo(totalAmountWan / 1e8, 2);

      const pcts = [indices.sh.pct, indices.sz.pct, indices.cyb.pct] as Array<number | null>;
      let resonance: M.Resonance;
      if (pcts.some((p) => p === null)) resonance = { label: '数据不足', tone: 'flat' };
      else if (pcts.every((p) => (p as number) > 0.15)) resonance = { label: '共振向上', tone: 'up' };
      else if (pcts.every((p) => (p as number) < -0.15)) resonance = { label: '共振向下', tone: 'down' };
      else resonance = { label: '分化震荡', tone: 'flat' };

      const date8 = tradeDate.replace(/-/g, '');
      const poolMap = await fetchPoolsViaStore(c.env, [
        { kind: 'zt', date: date8 },
        { kind: 'zb', date: date8 },
        { kind: 'dt', date: date8 },
      ]);
      const zt = poolItems<'zt'>(poolMap, 'zt', date8, errors);
      const zb = poolItems<'zb'>(poolMap, 'zb', date8, errors);
      const dt = poolItems<'dt'>(poolMap, 'dt', date8, errors);

      if (quotes.length === 0 && zt === null && zb === null && dt === null) {
        return { data: null, meta: unavailableMeta(source, [...errors, '腾讯指数与东财涨跌停池均不可用'], fetchedAt) };
      }

      const metrics = M.buildOverviewMetrics({ zt, zb, dt });
      const avgPct = pcts.every((p) => p !== null) ? ((pcts[0] as number) + (pcts[1] as number) + (pcts[2] as number)) / 3 : null;
      const analytics = M.buildOverviewAnalytics(metrics, avgPct);
      const idxTimes = Object.values(indices).map((i) => i.time).filter((t): t is string => t !== null).sort();
      const asOf = idxTimes.length ? idxTimes[idxTimes.length - 1] : M.dailyAsOf(tradeDate);

      const data: M.OverviewData = {
        tradeDate,
        indices,
        totalAmountWan,
        totalAmountYi,
        totalAmountTrillion,
        resonance,
        metrics,
        pools: { zt, zb, dt },
        leader: M.pickLeader(zt),
        themes: M.buildThemes(zt),
        analytics,
      };
      return { data, meta: okMeta(source, asOf, fetchedAt, errors) };
    }, 300, 'history');
    if (envelope.data === null) return jsonResponse(502, null, envelope.meta);
    return jsonResponse(200, envelope.data, envelope.meta);
  } catch (err) {
    return failFromError(err, source);
  }
});

/* ------------------------------------------------------------------ */
/* /intraday 与 /replay                                                 */
/* ------------------------------------------------------------------ */

async function replayResponse(c: MarketContext): Promise<Response> {
  const source = 'proxy.finance.qq.com';
  const parsed = M.parseSecurityCode(c.req.query('code') ?? '');
  if (!parsed.ok) return badRequest(parsed.error);
  const dateRaw = c.req.query('date');
  let date: string | undefined;
  if (dateRaw !== undefined && dateRaw.trim() !== '') {
    if (!M.isValidDateOnly(dateRaw.trim())) return badRequest('date 需为 YYYY-MM-DD 的有效日期');
    date = dateRaw.trim();
  }
  const snapshot = await snapshotGet(c.env, parsed.value.code, date);
  if (!snapshot) {
    return jsonResponse(404, null, unavailableMeta(source, [
      `${parsed.value.code}${date ? ` 在 ${date}` : ''} 没有已采集的分时快照；/replay 与带 date 的 /intraday 只查询已采集数据，不会实时抓取或补造历史分时`,
    ]));
  }
  const data = { ...snapshot, origin: 'stored', coverage: coverage(snapshot.points) };
  return jsonResponse(200, data, {
    source,
    asOf: intradayAsOf(snapshot),
    fetchedAt: snapshot.collectedAt,
    status: 'ok',
    errors: [],
  });
}

marketRoutes.get('/replay/dates', async (c) => {
  const source = 'Durable Object SQLite 已采集分时快照';
  try {
    const parsed = M.parseSecurityCode(c.req.query('code') ?? '');
    if (!parsed.ok) return badRequest(parsed.error);
    const dates = await snapshotDates(c.env, parsed.value.code);
    if (dates === null) return jsonResponse(502, null, unavailableMeta(source, ['无法读取已采集分时日期记录'], M.nowIso()));
    const fetchedAt = M.nowIso();
    return jsonResponse(200, { code: parsed.value.code, dates, count: dates.length }, {
      source,
      // 日期索引只有“交易日”信息，不能据此声称为当日 15:00 的完整行情时间。
      asOf: null,
      fetchedAt,
      status: 'ok',
      errors: [],
    });
  } catch (err) {
    return failFromError(err, source);
  }
});

marketRoutes.get('/replay', async (c) => {
  try {
    return await replayResponse(c);
  } catch (err) {
    return failFromError(err, 'proxy.finance.qq.com');
  }
});

marketRoutes.get('/intraday', async (c) => {
  const source = 'proxy.finance.qq.com';
  try {
    const parsed = M.parseSecurityCode(c.req.query('code') ?? '');
    if (!parsed.ok) return badRequest(parsed.error);
    const ref = parsed.value;
    const dateRaw = c.req.query('date');
    if (dateRaw !== undefined && dateRaw.trim() !== '') {
      if (!M.isValidDateOnly(dateRaw.trim())) return badRequest('date 需为 YYYY-MM-DD 的有效日期');
      if (dateRaw.trim() > M.chinaToday()) return badRequest('date 不能晚于今天');
      return await replayResponse(c);
    }

    // 不带 date：优先抓取实时分时并回填 SQLite；实时失败才回退已采集快照并标记 partial。
    let live: M.IntradaySnapshot | null = null;
    let liveError: string | null = null;
    try {
      live = await fetchTencentMinuteSnapshot(ref);
    } catch (err) {
      liveError = safeErrorText(err, '腾讯分时请求失败');
    }
    if (live) {
      const data: M.IntradayData = { ...live, origin: 'live' };
      await snapshotPut(c.env, live);
      await snapshotWatch(c.env, ref.code);
      return jsonResponse(200, data, {
        source,
        asOf: intradayAsOf(live),
        fetchedAt: live.collectedAt,
        status: 'ok',
        errors: [],
      });
    }

    const stored = await snapshotGet(c.env, ref.code);
    if (stored) {
      const data: M.IntradayData = { ...stored, origin: 'stored' };
      return jsonResponse(200, data, {
        source,
        asOf: intradayAsOf(stored),
        fetchedAt: stored.collectedAt,
        status: 'partial',
        errors: [`实时分时获取失败，返回已采集快照（采集于 ${stored.collectedAt}）：${liveError ?? '上游不可用'}`],
      });
    }
    return jsonResponse(502, null, unavailableMeta(source, [liveError ?? '腾讯分时未返回数据']));
  } catch (err) {
    return failFromError(err, source);
  }
});

/* ------------------------------------------------------------------ */
/* /stats 与 /stats.csv 及 CSV 导出                                     */
/* ------------------------------------------------------------------ */

function statsFailure(errors: string[], fetchedAt: string): M.MarketEnvelope<M.StatsData> {
  return { data: null, meta: { source: STATS_SOURCE, asOf: null, fetchedAt, status: 'unavailable', errors: uniqueErrors(errors) } };
}

async function loadStatsEnvelope(env: MarketBindings, days: number): Promise<M.MarketEnvelope<M.StatsData>> {
  const fetchedAt = M.nowIso();
  const fail = (errors: string[]) => statsFailure(errors, fetchedAt);
  const count = days + 10;

  const [shSettled, szSettled] = await Promise.allSettled([
    fetchTencentKline(INDEX_DEFS[0].ref, count, 'none'),
    fetchTencentKline(INDEX_DEFS[1].ref, count, 'none'),
  ]);
  if (shSettled.status === 'rejected') {
    return fail([safeErrorText(shSettled.reason, '上证指数日K请求失败，无法确定交易日历')]);
  }
  const errors: string[] = [];
  const shBars = shSettled.value.bars;
  if (shBars.length === 0) return fail(['上证指数日K未返回交易日数据，无法生成统计']);
  if (shSettled.value.invalidRows > 0) errors.push(`上证指数日K跳过 ${shSettled.value.invalidRows} 条无效记录`);
  let szBars: M.KlineBar[] = [];
  if (szSettled.status === 'fulfilled') {
    szBars = szSettled.value.bars;
    if (szSettled.value.invalidRows > 0) errors.push(`深证成指日K跳过 ${szSettled.value.invalidRows} 条无效记录`);
  } else {
    errors.push(safeErrorText(szSettled.reason, '深证成指日K请求失败，两市成交额列将为 null'));
  }

  const shDates = shBars.map((b) => b.date);
  const szAmount = new Map(szBars.map((b) => [b.date, b.amountWan] as const));
  const amounts = new Map<string, number | null>();
  for (const bar of shBars) {
    const szVal = szAmount.get(bar.date);
    amounts.set(
      bar.date,
      bar.amountWan !== null && szVal !== undefined && szVal !== null ? M.roundTo((bar.amountWan + szVal) / 1e4, 2) : null,
    );
  }

  const targetDates = shDates.slice(-days);
  const allDates = shDates.slice(-(days + 1));
  if (targetDates.length === 0) return fail(['没有可统计的交易日']);
  if (targetDates.length < days) errors.push(`交易日历仅取得 ${targetDates.length} 个交易日，少于请求的 ${days} 日`);
  const targetSet = new Set(targetDates);
  const latestDate = targetDates[targetDates.length - 1];
  const latestDate8 = latestDate.replace(/-/g, '');
  const today8 = M.chinaToday().replace(/-/g, '');

  const poolRequests: Array<{ kind: M.PoolKind; date: string }> = [];
  for (const d of allDates) {
    for (const kind of ['zt', 'zb', 'dt'] as const) poolRequests.push({ kind, date: d.replace(/-/g, '') });
  }
  for (const d of targetDates) poolRequests.push({ kind: 'prevZt', date: d.replace(/-/g, '') });
  // 并行加载 D1 已持久化历史（涨跌家数 + 昨日炸板表现）与 DO 池缓存
  const [poolMap, persistedMap, kvBreadthValues] = await Promise.all([
    fetchPoolsViaStore(env, poolRequests),
    loadPersistedDailyStats(env, targetDates),
    kvBatchGet<unknown>(env, targetDates.filter((d) => d !== latestDate).map((d) => `breadth:v1:${d.replace(/-/g, '')}`)),
  ]);

  const toPersist: Array<{
    tradeDate: string;
    upCount?: number | null;
    downCount?: number | null;
    breadthSource?: string | null;
    prevZbPerf?: number | null;
    prevZbSource?: string | null;
  }> = [];

  // 上涨/下跌家数：最新交易日优先财联社（回退东财）并永久写入 D1；历史日期优先读 D1（兼容 DO kv）。
  let latestBreadth: { upCount: number; downCount: number } | null = null;
  try {
    const fresh = await fetchBreadth();
    latestBreadth = { upCount: fresh.upCount, downCount: fresh.downCount };
    await kvPutJson(env, `breadth:v1:${latestDate8}`, latestBreadth, latestDate8 === today8 ? 30 : 12 * 3600);
    toPersist.push({
      tradeDate: latestDate,
      upCount: fresh.upCount,
      downCount: fresh.downCount,
      breadthSource: fresh.source,
    });
  } catch (err) {
    errors.push(safeErrorText(err, '涨跌家数请求失败'));
    const fromDb = persistedMap.get(latestDate);
    if (fromDb && fromDb.up_count !== null && fromDb.down_count !== null) {
      latestBreadth = { upCount: Number(fromDb.up_count), downCount: Number(fromDb.down_count) };
    } else {
      const cached = await kvGetJson<unknown>(env, `breadth:v1:${latestDate8}`);
      latestBreadth = isBreadth(cached) ? cached : null;
    }
  }

  const olderBreadth = new Map<string, { upCount: number; downCount: number }>();
  for (const d of targetDates) {
    if (d === latestDate) continue;
    const fromDb = persistedMap.get(d);
    if (fromDb && fromDb.up_count !== null && fromDb.down_count !== null) {
      olderBreadth.set(d, { upCount: Number(fromDb.up_count), downCount: Number(fromDb.down_count) });
      continue;
    }
    const fromKv = kvBreadthValues[`breadth:v1:${d.replace(/-/g, '')}`];
    if (isBreadth(fromKv)) {
      olderBreadth.set(d, fromKv);
      toPersist.push({ tradeDate: d, upCount: fromKv.upCount, downCount: fromKv.downCount, breadthSource: 'kv_migrated' });
    }
  }

  // 昨日炸板表现：
  // - 已写入 D1 的历史日期直接复用；
  // - 缺失的历史日期优先用开盘啦 `ZhangTingExpression`（单次 ~50ms）补齐并永久写入 D1；
  // - 最新交易日优先用东财昨日炸板池 + 腾讯批量报价核验，失败时回退开盘啦 `ZhangTingExpression`。
  const prevZbPerfByDate = new Map<string, number>();
  let usedKplPrevZb = false;
  const kplMissingDates: string[] = [];
  for (const d of targetDates) {
    if (d === latestDate) continue;
    const fromDb = persistedMap.get(d);
    if (fromDb && fromDb.prev_zb_perf !== null && Number.isFinite(Number(fromDb.prev_zb_perf))) {
      prevZbPerfByDate.set(d, Number(fromDb.prev_zb_perf));
      if (fromDb.prev_zb_source === 'kpl_zte') usedKplPrevZb = true;
    } else {
      kplMissingDates.push(d);
    }
  }

  const prevZbLatestTask = async (): Promise<void> => {
    const prevDate = allDates.length >= 2 ? allDates[allDates.length - 2] : null;
    if (prevDate) {
      const prevZb = poolItems<'zb'>(poolMap, 'zb', prevDate.replace(/-/g, ''), errors);
      if (prevZb && prevZb.length > 0) {
        const refs: M.SecurityRef[] = [];
        for (const stock of prevZb) {
          const p = M.parseSecurityCode(stock.code);
          if (p.ok) refs.push(p.value);
        }
        if (refs.length > 0) {
          try {
            const qr = await fetchTencentQuotes(refs);
            errors.push(...qr.errors);
            const valid = qr.quotes.filter((q) => q.pct !== null && q.time !== null && M.chinaDateOfIso(q.time) === latestDate);
            if (valid.length > 0) {
              const avg = M.roundTo(valid.reduce((sum, q) => sum + (q.pct as number), 0) / valid.length, 2);
              prevZbPerfByDate.set(latestDate, avg);
              toPersist.push({ tradeDate: latestDate, prevZbPerf: avg, prevZbSource: 'em_qq_quote' });
            }
            if (valid.length < prevZb.length) {
              errors.push(`昨日炸板表现仅核验 ${valid.length}/${prevZb.length} 只（缺少最新交易日有效报价），其余不计入均值`);
            }
          } catch (err) {
            errors.push(safeErrorText(err, '腾讯报价请求失败，尝试使用开盘啦回退'));
          }
        }
      }
    }
    if (!prevZbPerfByDate.has(latestDate)) {
      try {
        const zte = await fetchKaipanlaZte(latestDate);
        if (zte && zte.prevZbPerf !== null) {
          prevZbPerfByDate.set(latestDate, zte.prevZbPerf);
          usedKplPrevZb = true;
          toPersist.push({ tradeDate: latestDate, prevZbPerf: zte.prevZbPerf, prevZbSource: 'kpl_zte' });
        }
      } catch {
        // 保持 null，不补零
      }
    }
  };

  const kplBackfillTask = async (): Promise<void> => {
    if (kplMissingDates.length === 0) return;
    await mapLimit(kplMissingDates, 4, async (d) => {
      try {
        const zte = await fetchKaipanlaZte(d);
        if (zte && zte.prevZbPerf !== null) {
          prevZbPerfByDate.set(d, zte.prevZbPerf);
          usedKplPrevZb = true;
          toPersist.push({ tradeDate: d, prevZbPerf: zte.prevZbPerf, prevZbSource: 'kpl_zte' });
        }
      } catch {
        // 单个历史日失败保持 null，不阻塞其它日期
      }
    });
  };

  await Promise.all([prevZbLatestTask(), kplBackfillTask()]);
  await savePersistedDailyStats(env, toPersist);

  const inputs: M.StatsDayInput[] = allDates.map((date) => {
    const date8 = date.replace(/-/g, '');
    const zt = poolItems<'zt'>(poolMap, 'zt', date8, errors);
    const zb = poolItems<'zb'>(poolMap, 'zb', date8, errors);
    const dt = poolItems<'dt'>(poolMap, 'dt', date8, errors);
    const prevZt = targetSet.has(date) ? poolItems<'prevZt'>(poolMap, 'prevZt', date8, errors) : null;
    const breadth = date === latestDate ? latestBreadth : olderBreadth.get(date) ?? null;
    return {
      date,
      zt,
      zb,
      dt,
      prevZt,
      amountYi: amounts.get(date) ?? null,
      prevZbPerf: prevZbPerfByDate.get(date) ?? null,
      upCount: breadth?.upCount ?? null,
      downCount: breadth?.downCount ?? null,
    };
  });
  const allRows = M.buildStatsRows(inputs);
  const rows = allRows.filter((r) => targetSet.has(r.date));

  if (rows.every((r) => r.ztCount === null)) {
    return fail(['近 ' + days + ' 个交易日涨停池均不可用，无法生成统计', ...errors]);
  }

  const notes: string[] = [];
  if (usedKplPrevZb) {
    notes.push('历史「昨日炸板表现%」来自开盘啦 ZhangTingExpression（与东财非 ST 池可能有 ±0.1% 口径差异），已持久化至 D1');
  }
  if (rows.some((r) => r.upCount === null || r.downCount === null)) {
    notes.push('上涨/下跌家数最新交易日取自财联社（失败回退东财）并永久存入 D1；更早未采集的日期保持为 —');
  }
  if (rows.some((r) => r.prevZbPerf === null)) {
    notes.push('部分日期的昨日炸板表现（prevZbPerf）上游未返回，保持为 —');
  }
  if (rows.some((r) => r.ztCount === null || r.zbCount === null || r.dtCount === null)) {
    notes.push('部分日期的东财池未取到，对应指标为 null，原因见 meta.errors');
  }
  if (rows.some((r) => r.prevZtPerf === null || r.prevLbPerf === null)) {
    notes.push('昨日涨停/连板表现依赖东财昨日涨停池；取不到时为 null，原因见 meta.errors');
  }

  const data: M.StatsData = {
    days: rows.length,
    requestedDays: days,
    rows,
    startDate: rows[0]?.date ?? null,
    endDate: rows[rows.length - 1]?.date ?? null,
    notes,
  };
  return {
    data,
    meta: {
      source: STATS_SOURCE,
      asOf: M.dailyAsOf(latestDate),
      fetchedAt,
      status: errors.length ? 'partial' : 'ok',
      errors: uniqueErrors(errors),
    },
  };
}

async function handleStats(c: MarketContext, forceCsv: boolean): Promise<Response> {
  try {
    const daysRaw = c.req.query('days');
    let days = 5;
    if (daysRaw !== undefined && daysRaw.trim() !== '') {
      if (!/^\d+$/.test(daysRaw.trim())) return badRequest('days 仅支持 5、10、15');
      days = Number(daysRaw.trim());
      if (days !== 5 && days !== 10 && days !== 15) return badRequest('days 仅支持 5、10、15');
    }
    const formatRaw = c.req.query('format');
    let csv = forceCsv;
    if (formatRaw !== undefined && formatRaw.trim() !== '') {
      const format = formatRaw.trim().toLowerCase();
      if (format !== 'json' && format !== 'csv') return badRequest('format 仅支持 json 或 csv');
      csv = csv || format === 'csv';
    }
    // 给统计整包加 45s 共享缓存，避免切换页签与 60s 轮询反复触发 40+ 次上游请求
    const cacheKey = `stats:v2:${days}`;
    const envelope = await withCache<M.StatsData>(c.env, cacheKey, 45, () => loadStatsEnvelope(c.env, days), 7 * 86400, 'history');
    if (envelope.data === null) return jsonResponse(502, null, envelope.meta);
    if (csv) {
      const body = M.statsToCsv(envelope.data.rows);
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="market-stats-${days}d-${envelope.data.endDate ?? 'unknown'}.csv"`,
          'x-market-status': envelope.meta.status,
          'x-market-as-of': envelope.meta.asOf ?? '',
          'x-market-fetched-at': envelope.meta.fetchedAt,
          'x-market-errors': encodeURIComponent(envelope.meta.errors.join(' | ').slice(0, 1200)),
        },
      });
    }
    return jsonResponse(200, envelope.data, envelope.meta);
  } catch (err) {
    return failFromError(err, STATS_SOURCE);
  }
}

marketRoutes.get('/stats', async (c) => handleStats(c, false));
marketRoutes.get('/stats.csv', async (c) => handleStats(c, true));

/* ------------------------------------------------------------------ */
/* /auction（竞价一字可核验部分 + 显式未计算说明）                        */
/* ------------------------------------------------------------------ */

marketRoutes.get('/auction', async (c) => {
  const source = AUCTION_SOURCE;
  try {
    const dateRaw = c.req.query('date');
    let requestedDate: string | null = null;
    if (dateRaw !== undefined && dateRaw.trim() !== '') {
      if (!M.isValidDateOnly(dateRaw.trim())) return badRequest('date 需为 YYYY-MM-DD 的有效日期');
      requestedDate = dateRaw.trim();
      if (requestedDate > M.chinaToday()) return badRequest('date 不能晚于今天');
    }

    // 最近约 600 个交易日（约 2.5 年）作为可验证交易日历。
    const cal = await fetchTencentKline(INDEX_DEFS[0].ref, 600, 'none');
    const calendar = cal.bars.map((b) => b.date);
    if (calendar.length === 0) throw new UpstreamError('腾讯上证指数日K未返回交易日历，无法核验竞价日期');
    const latestTradingDate = calendar[calendar.length - 1];
    const date = requestedDate ?? latestTradingDate;
    if (requestedDate && !calendar.includes(requestedDate)) {
      return badRequest(`date=${requestedDate} 不在可验证的交易日历内（不是交易日或早于可查询范围）`);
    }

    const date8 = date.replace(/-/g, '');
    const poolMap = await fetchPoolsViaStore(c.env, [
      { kind: 'zt', date: date8 },
      { kind: 'zb', date: date8 },
    ]);
    const errors: string[] = [];
    const zt = poolItems<'zt'>(poolMap, 'zt', date8, errors);
    const zb = poolItems<'zb'>(poolMap, 'zb', date8, errors);
    if (zt === null && zb === null) {
      return jsonResponse(502, null, unavailableMeta(source, ['东财涨停池与炸板池均获取失败，无法核验竞价一字板', ...errors]));
    }

    const preliminary = M.extractAuctionYiziStocks(zt, zb);
    const openPrices: Record<string, M.AuctionOpenPrice> = {};
    let asOf: string | null = M.dailyAsOf(date);

    if (preliminary.length > 0) {
      if (date === latestTradingDate) {
        // 最新交易日：腾讯实时/最新报价里 open + prevClose 即可核验开盘涨幅。
        const refs: M.SecurityRef[] = [];
        for (const stock of preliminary) {
          const p = M.parseSecurityCode(stock.code);
          if (p.ok) refs.push(p.value);
        }
        try {
          const result = await fetchTencentQuotes(refs);
          errors.push(...result.errors);
          const byCode = new Map(result.quotes.map((q) => [q.code, q]));
          for (const stock of preliminary) {
            const q = byCode.get(stock.code);
            if (q && q.open !== null && q.prevClose !== null && q.time !== null && M.chinaDateOfIso(q.time) === date) {
              openPrices[stock.code] = { open: q.open, prevClose: q.prevClose };
            }
          }
          const quoteTimes = result.quotes.map((q) => q.time).filter((t): t is string => t !== null).sort();
          if (quoteTimes.length > 0) asOf = quoteTimes[quoteTimes.length - 1];
        } catch (err) {
          errors.push(safeErrorText(err, '腾讯报价请求失败，无法核验开盘涨幅'));
        }
      } else {
        // 历史交易日：逐股取不复权日K，用目标日 open 与前一根 K 线 close 核验。
        const verifyList = preliminary.slice(0, 30);
        if (preliminary.length > 30) errors.push(`历史竞价一字板共 ${preliminary.length} 只，仅核验前 30 只开盘涨幅`);
        const calendarDays = Math.max(
          1,
          Math.ceil((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${latestTradingDate}T00:00:00Z`)) / 86400000),
        );
        const klineCount = Math.min(500, Math.max(20, Math.ceil(calendarDays * 0.8) + 15));
        const verified = await mapLimit(verifyList, 6, async (stock): Promise<{ code: string; open: number; prevClose: number } | null> => {
          const p = M.parseSecurityCode(stock.code);
          if (!p.ok) return null;
          try {
            const k = await fetchTencentKline(p.value, klineCount, 'none');
            const idx = k.bars.findIndex((b) => b.date === date);
            if (idx <= 0) return null;
            return { code: stock.code, open: k.bars[idx].open, prevClose: k.bars[idx - 1].close };
          } catch (err) {
            errors.push(safeErrorText(err, `腾讯K线核验 ${stock.code} 失败`));
            return null;
          }
        });
        for (const item of verified) {
          if (item) openPrices[item.code] = { open: item.open, prevClose: item.prevClose };
        }
      }
    }

    const data = M.buildAuctionData({ date, latestTradingDate, zt, zb, openPrices });
    if (data.isLatestTradingDay && data.auctionYiziStocks.length > 0) {
      try {
        const snapshot = await fetchCoreThemeSnapshot(data.auctionYiziStocks);
        if (snapshot.coveredStocks > 0) {
          data.candidateThemes = M.findThemeCandidates(data.auctionYiziStocks, snapshot.map, 2).slice(0, 20);
          data.themeEvidence = {
            basis: 'current-f10-precise-snapshot', queriedAt: M.nowIso(),
            coveredStocks: snapshot.coveredStocks, totalStocks: data.auctionYiziStocks.length,
            pagesFetched: snapshot.pagesFetched, truncated: snapshot.truncated,
            limitation: '当前 F10 精准概念快照，不是带生效日期的历史成分；可能遗漏/截面漂移。仅作同日候选辅助，不证明此前未发酵，未执行两条策略。',
          };
          data.notComputed = data.notComputed.filter((x) => x !== 'candidateThemes');
          data.unverified = data.unverified.filter((x) => !x.includes('candidateThemes')).concat(data.themeEvidence.limitation);
          data.summary += ` 当前题材候选 ${data.candidateThemes.length} 个（${snapshot.coveredStocks}/${data.auctionYiziStocks.length} 只有概念映射${snapshot.truncated ? '，源分页被截断' : ''}）；仅当前快照，非历史成分核验。`;
          data.provisionalThemes = await buildProvisionalThemes(c.env, date, calendar, zt, data.candidateThemes, data.auctionYiziStocks, errors);
          data.summary += ` 辅助回溯发现 ${data.provisionalThemes.strategy20cm.length + data.provisionalThemes.strategyPositionBoard.length} 条观察候选（当前成分回溯，非原版完整策略）。`;
        } else errors.push('F10 当前精准概念快照未覆盖任何竞价一字股，candidateThemes 仍未计算');
      } catch (err) {
        errors.push(safeErrorText(err, 'F10 当前题材快照请求失败，candidateThemes 未计算'));
      }
    }
    if (data.openPctMissing > 0) {
      errors.push(`${data.openPctMissing} 只竞价一字板缺少可核验的目标日开盘价/昨收，openPct 标记为 null`);
    }
    const meta: M.MarketMeta = {
      source,
      asOf,
      fetchedAt: M.nowIso(),
      status: 'partial',
      errors: uniqueErrors(errors),
    };
    return jsonResponse(200, data, meta);
  } catch (err) {
    return failFromError(err, source);
  }
});

/* 涨停监控与人气榜。按数据源分别缓存，避免可选来源故障使其他来源反复回源。 */
const HOT_HEADERS = { 'User-Agent': UA, Referer: 'https://eq.10jqka.com.cn/' };
const HOT_BASE = 'https://eq.10jqka.com.cn/open/api/hot_list/v1/';

export async function tradingDates(env: MarketBindings): Promise<string[]> {
  const key = 'monitor:calendar:' + M.chinaToday();
  const cached = await kvGetJson<string[]>(env, key);
  if (cached?.length) return cached;
  const cal = await fetchTencentKline(INDEX_DEFS[0].ref, 600, 'none');
  const dates = cal.bars.map((bar) => bar.date);
  if (!dates.length) throw new UpstreamError('上证指数日线未返回交易日历');
  await kvPutJson(env, key, dates, dates.at(-1) === M.chinaToday() ? 3600 : 30);
  return dates;
}

async function limitReasons(env: MarketBindings, date8: string) {
  const key = 'monitor:reasons:' + date8;
  const cached = await kvGetJson<Record<string, string>>(env, key);
  if (cached) return cached;
  const reasons: Record<string, string> = {};
  const url = new URL('https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool');
  url.search = new URLSearchParams({ date: date8, limit: '100', field: 'reason_type', filter: 'HS,GEM2STAR',
    order_field: '330324', order_type: '0' }).toString();
  // 逐页校验交易日，防止跨日、分页缺失或异常页数被缓存为完整快照。
  for (let page = 1; page <= 20; page++) {
    url.searchParams.set('page', String(page));
    const response = await fetchJson(url, { headers: { 'User-Agent': UA, Referer: 'https://data.10jqka.com.cn/limit_up/' }, timeoutMs: 5000 });
    const parsed = B.parseReasons(response, date8, page);
    if (!parsed) throw new UpstreamError('同花顺涨停原因日期或分页信息不符');
    Object.assign(reasons, parsed.reasons);
    if (page >= parsed.pages) {
      await kvPutJson(env, key, reasons, date8 === M.compactDate8(M.chinaToday()) ? 60 : 43200);
      return reasons;
    }
  }
  throw new UpstreamError('同花顺原因标签超出分页上限');
}

async function monitorBreadth(env: MarketBindings, date: string, errors: string[]): Promise<B.Breadth | null> {
  const date8 = M.compactDate8(date)!;
  const key = 'monitor:breadth:' + date;
  const hit = await kvGetJson<B.Breadth>(env, key);
  if (hit) return hit;
  try {
    // 演示页按日期读取东财分布，历史日也能得到平盘数和完整分档。
    const url = new URL('https://push2ex.eastmoney.com/getTopicZDFenBu');
    url.search = new URLSearchParams({
      ut: '7eea3edcaed734bea9cbfc24409ed989', dpt: 'wz.ztzt', date: date8,
    }).toString();
    const result = B.parseBreadth(await fetchJson(url, { headers: EM_HEADERS, timeoutMs: 5000 }));
    if (!result) throw new UpstreamError('东财涨跌分布未返回有效数据');
    await kvPutJson(env, key, result, date === M.chinaToday() ? 10 : 12 * 3600);
    return result;
  } catch (err) {
    errors.push(safeErrorText(err, '东财涨跌分布请求失败'));
  }
  // 上游不可用时沿用已有日统计，并明确缺失平盘数和分档，不填入猜测值。
  const stored = (await loadPersistedDailyStats(env, [date])).get(date);
  const cached = await kvGetJson<unknown>(env, 'breadth:v1:' + date8);
  const up = stored?.up_count ?? (isBreadth(cached) ? cached.upCount : null);
  const down = stored?.down_count ?? (isBreadth(cached) ? cached.downCount : null);
  return up === null && down === null ? null : { up, down, flat: null, bands: [] };
}

marketRoutes.get('/limit-up', async (c) => {
  const requested = c.req.query('date');
  if (requested !== undefined && (!M.isValidDateOnly(requested) || requested > M.chinaToday())) {
    return badRequest('交易日需为不晚于今天的有效日期');
  }
  const source = 'push2ex.eastmoney.com+data.10jqka.com.cn+proxy.finance.qq.com';
  try {
    const dates = await tradingDates(c.env);
    const date = requested ?? dates.at(-1)!;
    if (!dates.includes(date)) return jsonResponse(200, null, unavailableMeta(source, ['该日期不在最近 600 个可核验交易日内']));
    const date8 = M.compactDate8(date)!;
    const errors: string[] = [];
    const [pools, reasons, breadth] = await Promise.all([
      fetchPoolsViaStore(c.env, (['zt', 'zb', 'dt'] as const).map((kind) => ({ kind, date: date8 })), true),
      limitReasons(c.env, date8).catch((err) => {
        errors.push(safeErrorText(err, '同花顺原因标签暂不可用'));
        return {};
      }),
      monitorBreadth(c.env, date, errors),
    ]);
    const zt = poolItems(pools, 'zt', date8, errors);
    const zb = poolItems(pools, 'zb', date8, errors);
    const dt = poolItems(pools, 'dt', date8, errors);
    if (!zt && !zb && !dt) return jsonResponse(200, null, unavailableMeta(source, errors));
    const data = B.buildLimitUp(date, zt, zb, dt, reasons, breadth);
    const missing = data.stocks?.filter((stock) => !stock.reason).length;
    if (missing) errors.push(missing + ' 只涨停股缺少同花顺原因标签');
    if (!breadth || breadth.flat === null || breadth.bands.some((band) => band.count === null)) errors.push('当日涨跌分布不完整');
    if (zt?.length && Object.values(data.stats).includes(null)) errors.push('涨停池部分统计字段缺失');
    const meta = okMeta(source + (date === M.chinaToday() ? '+x-quote.cls.cn' : '+历史统计'), null,
      pools.get('zt:' + date8)?.fetchedAt ?? M.nowIso(), errors);
    const entries = [...pools.values()];
    if (entries.some(entry => entry.fallback)) {
      meta.fallback = true;
      meta.source = source + '+x-quote.cls.cn';
    }
    const delayed = entries.filter(entry => entry.stale && entry.fetchedAt);
    if (delayed.length) {
      meta.cacheStatus = 'stale';
      meta.fetchedAt = delayed.map(entry => entry.fetchedAt!).sort()[0];
    }
    return jsonResponse(200, data, meta);
  } catch (err) {
    return failFromError(err, source);
  }
});

marketRoutes.get('/limit-up/concepts', async (c) => {
  const parsed = M.parseSecurityCodes(c.req.query('codes'), { max: 12 });
  if (parsed.errors.length || !parsed.items.length) return badRequest('请提供 1 至 12 个有效股票代码');
  const date = M.chinaToday();
  const source = 'push2.eastmoney.com';
  const keys = parsed.items.map((ref) => 'monitor:concept:' + ref.code);
  const cached = await kvBatchGet<{ date: string; items: B.Concept[] }>(c.env, keys);
  const errors: string[] = [];
  const byCode: B.ConceptsData['byCode'] = {};
  await mapLimit(parsed.items, 4, async (ref, i) => {
    const hit = cached[keys[i]];
    if (hit?.date === date) {
      byCode[ref.code] = hit.items;
      return;
    }
    const url = new URL('https://push2.eastmoney.com/api/qt/slist/get?spt=3&fltt=2&invt=2&fields=f12,f13,f14,f3,f124&pn=1&pz=200&po=1&fid=f3');
    url.searchParams.set('secid', (ref.exchange === 'SH' ? '1.' : '0.') + ref.code6);
    try {
      const items = B.parseConcepts(await fetchJson(url, { headers: EM_HEADERS, timeoutMs: 5000 }), date);
      if (!items || date !== M.chinaToday()) throw new UpstreamError('概念列表不完整或日期已变化');
      byCode[ref.code] = items;
      await kvPutJson(c.env, keys[i], { date, items }, 60);
    } catch (err) {
      errors.push(ref.code + ' ' + safeErrorText(err, '概念暂不可用'));
      byCode[ref.code] = null;
    }
  });
  const failed = errors.length === parsed.items.length;
  if (Object.values(byCode).some((items) => items?.some((item) => item.pct === null))) errors.push('部分概念缺少当日涨幅');
  const meta = failed ? unavailableMeta(source, errors) : okMeta(source, null, M.nowIso(), errors);
  return jsonResponse(200, { date, byCode }, meta);
});

async function loadRanking<T>(env: MarketBindings, id: B.Source | 'plates', task: () => Promise<T[] | null>): Promise<B.Ranking<T>> {
  const result = await withCache<T[]>(env, 'popularity:v2:' + id, 300, async () => {
    try {
      const items = await task();
      if (!items?.length) throw new UpstreamError('未返回有效榜单');
      return { data: items, meta: okMeta(id, null, M.nowIso(), []) };
    } catch (err) {
      return { data: null, meta: unavailableMeta(id, [safeErrorText(err, '榜单获取失败')]) };
    }
  }, 1800);
  return { items: result.data, fetchedAt: result.meta.fetchedAt, error: result.meta.errors.join('；') || null };
}

export async function loadLists(env: MarketBindings): Promise<B.Lists> {
  const pairs = await Promise.all(B.sourceIds.map(async (id) => {
    const result = await loadRanking(env, id, async () => {
      let payload: unknown;
      if (id === 'eastmoney') {
        payload = await fetchJson(new URL('https://emappdata.eastmoney.com/stockrank/getAllCurrentList'), {
          method: 'POST', headers: { 'User-Agent': UA, Referer: 'https://guba.eastmoney.com/', 'Content-Type': 'application/json' },
          body: JSON.stringify({ appId: 'appId01', marketType: '', pageNo: 1, pageSize: 100 }),
        });
      } else if (id === 'xueqiu') {
        payload = await fetchJson(new URL('https://stock.xueqiu.com/v5/stock/hot_stock/list.json?size=8&type=10'), {
          headers: { 'User-Agent': UA, Referer: 'https://xueqiu.com/' }, timeoutMs: 5000,
        });
      } else {
        const period = id === 'ths24' ? 'day' : 'hour';
        payload = await fetchJson(new URL(HOT_BASE + 'hot_stock/a/' + period + '/data.txt'), { headers: HOT_HEADERS });
      }
      return B.parseList(id, payload);
    });
    return [id, result] as const;
  }));
  return Object.fromEntries(pairs) as B.Lists;
}

marketRoutes.get('/popularity', async (c) => {
  const source = 'eq.10jqka.com.cn+emappdata.eastmoney.com+stock.xueqiu.com+qt.gtimg.cn+push2ex.eastmoney.com';
  try {
    const errors: string[] = [];
    const [lists, plates, dates] = await Promise.all([
      loadLists(c.env),
      loadRanking(c.env, 'plates', async () => B.parsePlates(await fetchJson(new URL(HOT_BASE + 'hot_plate/concept/data.txt'), { headers: HOT_HEADERS }))),
      tradingDates(c.env).catch(() => []),
    ]);
    for (const id of B.sourceIds) {
      if (lists[id].error) errors.push(B.sources[id] + '：' + lists[id].error);
    }
    if (plates.error) errors.push('同花顺概念榜：' + plates.error);
    const date = dates.at(-1) ?? null;
    const codes = new Set(Object.values(lists).flatMap((list) => list.items?.map((item) => item.code) ?? []));
    const refs = codes.size ? M.parseSecurityCodes([...codes].join(','), { max: 400 }).items : [];
    const date8 = date && M.compactDate8(date);
    const [quoteSettled, poolsSettled] = await Promise.allSettled([
      fetchTencentQuotes(refs),
      date8 && codes.size ? fetchPoolsViaStore(c.env, [{ kind: 'zt', date: date8 }]) : Promise.resolve(null),
    ]);
    const quoteResult = quoteSettled.status === 'fulfilled' ? quoteSettled.value : { quotes: [] as M.TencentQuote[], errors: [safeErrorText(quoteSettled.reason, '榜单报价暂不可用')] };
    const pools = poolsSettled.status === 'fulfilled' ? poolsSettled.value : null;
    const quotes: B.PopularityData['quotes'] = {};
    for (const { code, name, pct, time } of quoteResult.quotes) {
      quotes[code] = { name, time, pct: date && (!time || M.chinaDateOfIso(time) !== date) ? null : pct };
    }
    if (refs.some((ref) => quotes[ref.code]?.pct == null)) errors.push('部分个股缺少当日腾讯报价');
    if (codes.size && !date) errors.push('交易日历不可用，涨停状态未核验');
    if (quoteSettled.status === 'rejected') errors.push(...quoteResult.errors);
    const zt = pools && date8 ? poolItems(pools, 'zt', date8, errors) : null;
    const data: B.PopularityData = { lists, plates, quotes, limitCodes: zt?.map((s) => s.code) ?? null, date };
    const meta = codes.size || plates.items ? okMeta(source, quoteResult.quotes.map(item => item.time).filter((time): time is string => !!time).sort().at(-1) ?? null, M.nowIso(), errors) : unavailableMeta(source, errors);
    if (quoteSettled.status === 'rejected') meta.status = 'partial';
    if (pools && [...pools.values()].some(entry => entry.fallback)) { meta.fallback = true; meta.source += '+x-quote.cls.cn'; }
    if (poolsSettled.status === 'rejected') { meta.errors.push('涨停状态未核验'); meta.status = 'partial'; }
    return jsonResponse(200, data, meta);
  } catch (err) {
    return failFromError(err, source);
  }
});
