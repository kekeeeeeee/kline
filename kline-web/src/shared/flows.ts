import { isRecord, isValidDateOnly, isValidTimeOnly, parseSecurityCode, toFiniteNumber as number } from './market.ts';

type Row = Record<string, unknown>;
function text(value: unknown) {
  return typeof value === 'string' && value.trim() && value !== '-' ? value.trim() : null;
}

function identity(row: Row, date: string) {
  const ref = parseSecurityCode(row.SECUCODE);
  const id = String(row.TRADE_ID ?? '');
  const reason = text(row.EXPLANATION);
  if (!ref.ok || !reason || !/^[0-9]+$/.test(id) || String(row.TRADE_DATE).slice(0, 10) !== date) throw new Error('龙虎榜标的、原因、编号或日期异常');
  return { date, code: ref.value.code, id, reason };
}

/** 每个披露编号一条记录，不按股票合并不同上榜原因。 */
export function bills(rows: Row[], date: string) {
  const seen = new Set<string>();
  return rows.map(row => {
    const detail = identity(row, date);
    const name = text(row.SECURITY_NAME_ABBR);
    if (seen.has(detail.id) || !name) throw new Error('龙虎榜重复或名称缺失');
    seen.add(detail.id);
    return { ...detail, name, close: number(row.CLOSE_PRICE), pct: number(row.CHANGE_RATE), turnover: number(row.TURNOVERRATE),
      buy: number(row.BILLBOARD_BUY_AMT), sell: number(row.BILLBOARD_SELL_AMT), net: number(row.BILLBOARD_NET_AMT), amount: number(row.ACCUM_AMOUNT) };
  });
}

/** 仅对同一披露、同一席位且双边金额一致的跨榜记录去重；身份冲突或金额缺漏不出机构合计。 */
export function seats(buys: Row[], sells: Row[], date: string, code: string) {
  const items: { id: string; name: string; reason: string; buy: number | null; sell: number | null; side: string }[] = [];
  const seen = new Map<string, typeof items[number]>();
  let complete = true;
  for (const [side, rows] of [['买榜', buys], ['卖榜', sells]] as const) for (const row of rows) {
    const { id, code: actual, reason } = identity(row, date);
    const name = text(row.OPERATEDEPT_NAME);
    if (code !== actual || !name) throw new Error('席位标的或名称异常');
    const key = id + ':' + row.OPERATEDEPT_CODE;
    const buy = number(row.BUY), sell = number(row.SELL);
    const previous = seen.get(key);
    if (!row.OPERATEDEPT_CODE || buy === null || sell === null) complete = false;
    if (previous && row.OPERATEDEPT_CODE) {
      if (previous.name === name && previous.reason === reason && previous.buy === buy && previous.sell === sell && previous.side === '买榜' && side === '卖榜') {
        previous.side = '买卖榜';
        continue;
      }
      complete = false;
    }
    const item = { id, name, buy, sell, reason, side };
    items.push(item);
    seen.set(key, item);
  }
  const institutions = items.filter(item => item.name === '机构专用');
  const institutionNet = complete && institutions.length && new Set(items.map(item => item.id)).size === 1
    ? institutions.reduce((sum, item) => sum + Math.round(item.buy! * 100) - Math.round(item.sell! * 100), 0) / 100 : null;
  return { items, institutionNet, complete };
}

export const periods = { today: ['f62', 'f184', 'f3', 'f204'], '5d': ['f164', 'f165', 'f109', 'f257'], '10d': ['f174', 'f175', 'f160', ''] } as const;
export const categories = { industry: 'm:90+t:2', concept: 'm:90+t:3', region: 'm:90+t:1' };
export function boardRows(rows: Row[], period: keyof typeof periods) {
  const [main, ratio, pct, leader] = periods[period];
  const today = (value: unknown) => period === 'today' ? number(value) : null;
  return rows.map(row => {
    const name = text(row.f14), code = text(row.f12);
    if (!name || !code) throw new Error('板块标识缺失');
    return { name, code, main: number(row[main]), ratio: number(row[ratio]), pct: number(row[pct]), leader: leader ? text(row[leader]) : null,
      small: today(row.f84), medium: today(row.f78), large: today(row.f72), super: today(row.f66) };
  });
}

/** 东财资金单位元；分钟序列原样展示，不对累计值重复加总。 */
export function stockRows(payload: unknown, digits: string, period: 'minute' | 'day') {
  if (!isRecord(payload) || payload.rc !== 0 || !isRecord(payload.data) || payload.data.code !== digits ||
    !Array.isArray(payload.data.klines) || !payload.data.klines.length) throw new Error('未取得对应个股资金数据');
  let last = '';
  const rows = payload.data.klines.map((line: unknown) => {
    const fields = String(line).split(',');
    const time = fields[0];
    if (fields.length < 6 || time <= last || !isValidDateOnly(time.slice(0, 10)) || (period === 'day' ? time.length !== 10 :
      time.length !== 16 || time[10] !== ' ' || !isValidTimeOnly(time.slice(11) + ':00') || (!!last && time.slice(0, 10) !== last.slice(0, 10)))) throw new Error('资金日期或粒度异常');
    last = time;
    return { time, main: number(fields[1]), small: number(fields[2]), medium: number(fields[3]), large: number(fields[4]), super: number(fields[5]),
      pct: period === 'day' ? number(fields[12]) : null };
  });
  return rows;
}
export type Bill = ReturnType<typeof bills>[number];
export type Seats = ReturnType<typeof seats>;
export type BoardFlow = ReturnType<typeof boardRows>[number];
export type StockFlow = ReturnType<typeof stockRows>[number];
