import { Hono } from 'hono';
import * as market from '../shared/market.ts';
import * as flow from '../shared/flows.ts';
import { fetchJson, mapLimit, safeErrorText, TransientUpstreamError, withCache, type MarketBindings } from './market.ts';

const headers = { Referer: 'https://quote.eastmoney.com/', Origin: 'https://quote.eastmoney.com' };
const center = 'datacenter-web.eastmoney.com';
const push = 'push2.eastmoney.com';
const batchSource = push + '/api/qt/ulist.np/get';
export const flowRoutes = new Hono<{ Bindings: MarketBindings }>();

async function query(host: string, path: string, params: Record<string, string>) {
  const url = new URL('https://' + host + path);
  url.search = new URLSearchParams(params).toString();
  return fetchJson(url, { headers, timeoutMs: 6000 });
}

/** 分页总数发生变化、空洞或截断时不宣称全量。 */
async function pages(get: (page: number) => Promise<{ rows: unknown; total: unknown }>) {
  const rows: Record<string, unknown>[] = [];
  let expected: number | null = null;
  for (let page = 1; page <= 20; page++) {
    const part = await get(page);
    const total = market.toFiniteNumber(part.total);
    if (!Array.isArray(part.rows) || !part.rows.every(market.isRecord) || total === null || !Number.isInteger(total) || total < 0) throw new Error('分页结构异常');
    expected ??= total;
    if (expected !== total) break;
    rows.push(...part.rows);
    if (rows.length === expected) return { rows, complete: true };
    if (!part.rows.length || rows.length > expected) break;
  }
  return { rows, complete: false };
}

function report(reportName: string, date: string, digits?: string) {
  const filter = "(TRADE_DATE='" + date + "')" + (digits ? '(SECURITY_CODE="' + digits + '")' : '');
  return pages(async page => {
    const response = await query(center, '/api/data/v1/get', { reportName, filter, columns: 'ALL', pageNumber: String(page),
      pageSize: '100', sortTypes: '1', sortColumns: 'TRADE_ID', source: 'WEB', client: 'WEB' });
    if (!market.isRecord(response) || response.success !== true || response.code !== 0 || !market.isRecord(response.result)) throw new Error('披露查询未确认');
    return { rows: response.result.data, total: response.result.count };
  });
}

function load<T>(env: MarketBindings, sources: readonly string[], key: string, seconds: number,
  task: (host: string) => Promise<{ data: T; asOf: string | null; errors: string[] }>, stale = seconds,
  failureMessage = '上游不可用或字段校验未通过，不能据此判定无记录') {
  return withCache<T>(env, key, seconds, async () => {
    const failures: string[] = [];
    for (const source of sources) {
      try {
        // 换节点时重启整个分页任务，避免混用不同时间的排名。
        const { data, asOf, errors } = await task(source);
        return { data, meta: { source, asOf, fetchedAt: market.nowIso(), errors,
          status: data === null || (Array.isArray(data) && data.length === 0) ? 'unavailable' : errors.length ? 'partial' : 'ok' } };
      } catch (error) {
        failures.push(safeErrorText(error, failureMessage));
        if (!(error instanceof TransientUpstreamError)) break;
      }
    }
    return { data: null, meta: { source: sources.slice(0, failures.length).join('+'), asOf: null,
      fetchedAt: market.nowIso(), status: 'unavailable', errors: failures } };
  }, stale);
}

export function loadBills(env: MarketBindings, date: string) {
  return load(env, [center], 'lhb:' + date, 300, async () => {
    const { rows, complete } = await report('RPT_DAILYBILLBOARD_DETAILSNEW', date);
    const data = flow.bills(rows, date);
    const errors = !complete ? ['龙虎榜分页不完整'] : !data.length ? ['尚无可核验的披露记录'] : [];
    if (data.some(item => item.net === null || item.buy === null || item.sell === null)) errors.push('部分披露金额缺失');
    return { data, asOf: data.length ? date : null, errors };
  });
}

export function loadSeats(env: MarketBindings, date: string, ref: market.SecurityRef) {
  return load(env, [center], 'seats:' + date + ':' + ref.code, 300, async () => {
    const querySeats = (side: string) => pages(async page => {
      const url = new URL('https://' + center + '/api/data/v1/get');
      url.search = new URLSearchParams({ reportName: 'RPT_BILLBOARD_DAILYDETAILS' + side, columns: 'ALL',
        filter: '(TRADE_DATE=' + String.fromCharCode(39) + date + String.fromCharCode(39) + ')(SECURITY_CODE=' + String.fromCharCode(34) + ref.code6 + String.fromCharCode(34) + ')', pageNumber: String(page), pageSize: '100',
        sortTypes: '-1', sortColumns: side, source: 'WEB', client: 'WEB' }).toString();
      const payload = await fetchJson(url, { headers, timeoutMs: 6000 });
      if (!market.isRecord(payload) || payload.success !== true || payload.code !== 0 || !market.isRecord(payload.result)) throw new Error('席位查询未确认');
      return { rows: payload.result.data, total: payload.result.count };
    });
    const [buy, sell] = await Promise.all(['BUY', 'SELL'].map(querySeats));
    const buyRows = buy.rows.filter(row => row.SECURITY_CODE === ref.code6 && String(row.TRADE_DATE).slice(0, 10) === date);
    const sellRows = sell.rows.filter(row => row.SECURITY_CODE === ref.code6 && String(row.TRADE_DATE).slice(0, 10) === date);
    const withCode = (rows: Record<string, unknown>[]) => rows.map(row => ({ ...row, SECUCODE: ref.code }));
    const data = flow.seats(withCode(buyRows), withCode(sellRows), date, ref.code);
    if (!buy.complete || !sell.complete || !buyRows.length || !sellRows.length) { data.complete = false; data.institutionNet = null; }
    return { data, asOf: data.items.length ? date : null, errors: data.complete ? [] : ['席位不完整或身份金额冲突，不汇总机构金额'] };
  });
}

export function loadStockFlow(env: MarketBindings, ref: market.SecurityRef, period: 'minute' | 'day') {
  const daily = period === 'day';
  const host = daily ? 'push2his.eastmoney.com' : push;
  return load(env, [host], 'stockflow:' + ref.code + ':' + period, daily ? 300 : 60, async () => {
    const fields = 'f51,f52,f53,f54,f55,f56,f57';
    const payload = await query(host, '/api/qt/stock/fflow/' + (daily ? 'daykline' : 'kline') + '/get', {
      secid: (ref.exchange === 'SH' ? '1.' : '0.') + ref.code6, fields1: 'f1,f2,f3,f7',
      ...(daily ? { lmt: '20', fields2: fields + ',f58,f59,f60,f61,f62,f63,f64,f65' } : { klt: '1', fields2: fields }),
    });
    const data = flow.stockRows(payload, ref.code6, period);
    const latest = data.at(-1)!.time;
    const errors = data.some(row => [row.main, row.medium, row.small, row.large, row.super].includes(null)) ? ['部分资金数据缺失'] : [];
    if (latest.slice(0, 10) > market.chinaToday()) throw new Error('日期错位');
    if (!daily && latest.slice(0, 10) !== market.chinaToday()) errors.push('非今日分钟数据');
    return { data, asOf: daily ? latest : market.isoAt(latest.slice(0, 10), latest.slice(11) + ':00'), errors };
  });
}

/** 东财列表网关异常时按已核对的板块代码段取行情。每批 200 个候选代码，归属以返回的市场和板块类型为准。 */
async function boardBatches(category: keyof typeof flow.categories, fields: string) {
  const { type, starts } = {
    industry: { type: 2, starts: [400, 600, 800, 1000, 1200, 1400, 1600] },
    concept: { type: 3, starts: [400, 600, 800, 1000, 1200, 1400, 1600] },
    region: { type: 1, starts: [0] },
  }[category];
  const batches = await mapLimit(starts, 3, async start => {
    const codes = new Set(Array.from({ length: 200 }, (_, i) => 'BK' + String(start + i).padStart(4, '0')));
    const secids = [...codes].map(code => '90.' + code).join(',');
    const payload = await query(push, '/api/qt/ulist.np/get', { secids, np: '1', fltt: '2', invt: '2', fields: fields + ',f13,f139' });
    if (!market.isRecord(payload) || payload.rc !== 0 || !market.isRecord(payload.data)) throw new Error('板块批量响应异常');
    const { diff, total } = payload.data;
    if (!Array.isArray(diff) || !diff.every(market.isRecord) || diff.length !== total) throw new Error('板块批量记录异常');
    return diff.filter(row => row.f13 === 90 && row.f139 === type && typeof row.f12 === 'string' && codes.has(row.f12));
  });
  return batches.flat();
}

export function loadBoards(env: MarketBindings, category: keyof typeof flow.categories, period: keyof typeof flow.periods) {
  return load(env, [push, '79.push2.eastmoney.com', batchSource], 'boards:' + category + ':' + period, 900, async host => {
    const fields = flow.periods[period];
    const selected = ['f12', 'f14', ...fields, 'f66', 'f72', 'f78', 'f84'].filter(Boolean).join(',');
    const batch = host === batchSource;
    const result = batch ? { rows: await boardBatches(category, selected), complete: false } : await pages(async page => {
      const payload = await query(host, '/api/qt/clist/get', { pn: String(page), pz: '100', po: '1', np: '1', fltt: '2', invt: '2',
        fid: fields[0], fs: flow.categories[category], fields: selected });
      if (!market.isRecord(payload) || payload.rc !== 0 || !market.isRecord(payload.data)) throw new Error('板块不可用');
      return { rows: payload.data.diff, total: payload.data.total };
    });
    const rows = flow.boardRows(result.rows, period);
    const data = [...new Map(rows.map(row => [row.code, row])).values()];
    if (!data.length) throw new Error('没有板块');
    const errors: string[] = [];
    if (batch) errors.push('东财列表暂不可用，按代码查询，可能缺少新增板块');
    else if (!result.complete || rows.length !== data.length) errors.push('板块分页截断或排名变动，未取得完整排名');
    if (data.some(row => row.main === null)) errors.push('部分板块主力净额缺失');
    return { data, asOf: null, errors };
  }, 1800, '板块响应结构或字段校验未通过');
}

const invalid = { error: '请检查日期、股票代码、板块或周期', code: 'INVALID_INPUT' };
flowRoutes.get('/lhb', async context => {
  const date = context.req.query('date') ?? market.chinaToday();
  if (!market.isValidDateOnly(date) || date > market.chinaToday()) return context.json(invalid, 400);
  return context.json(await loadBills(context.env, date));
});
flowRoutes.get('/lhb/stock', async context => {
  const date = context.req.query('date') ?? market.chinaToday();
  const ref = market.parseSecurityCode(context.req.query('code'));
  if (!ref.ok || !market.isValidDateOnly(date) || date > market.chinaToday()) return context.json(invalid, 400);
  return context.json(await loadSeats(context.env, date, ref.value));
});
flowRoutes.get('/flow/stock', async context => {
  const ref = market.parseSecurityCode(context.req.query('code'));
  const period = context.req.query('period') ?? 'day';
  if (!ref.ok || (period !== 'minute' && period !== 'day')) return context.json(invalid, 400);
  return context.json(await loadStockFlow(context.env, ref.value, period));
});
flowRoutes.get('/flow/board', async context => {
  const period = context.req.query('period') ?? 'today';
  const category = context.req.query('category') ?? 'industry';
  if (!Object.hasOwn(flow.periods, period) || !Object.hasOwn(flow.categories, category)) return context.json(invalid, 400);
  return context.json(await loadBoards(context.env, category as keyof typeof flow.categories, period as keyof typeof flow.periods));
});
