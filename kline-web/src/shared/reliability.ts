import * as market from './market.ts';

export const clsTypes = { zt: 'up_pool', streak: 'continuous_up_pool', zb: 'up_open_pool', dt: 'down_pool' } as const;

/** 无日期参数的池必须逐条核对交易日。time 是事件时间，不能代替首次封板时间。 */
export function clsPool(payload: unknown, kind: keyof typeof clsTypes, date: string) {
  if (!market.isRecord(payload) || payload.code !== 200 || !Array.isArray(payload.data) || !payload.data.length) {
    throw new Error('财联社未返回可核验日期的行情池');
  }
  const items: (market.ZtPoolStock | market.ZbPoolStock | market.DtPoolStock)[] = [];
  const seen = new Set<string>();
  for (const row of payload.data) {
    if (!market.isRecord(row) || market.toFiniteNumber(row.num_stocks) !== payload.data.length) throw new Error('财联社池条数异常');
    if (typeof row.time !== 'string' || row.time.slice(0, 10) !== date || !market.isValidTimeOnly(row.time.slice(11))) throw new Error('财联社池日期或时间不匹配');
    const ref = market.parseSecurityCode(row.secu_code);
    const price = market.toFiniteNumber(row.last_px);
    const change = market.toFiniteNumber(row.change);
    if (!ref.ok || seen.has(ref.value.code) || typeof row.secu_name !== 'string' || !row.secu_name.trim() ||
        ![0, 1, '0', '1'].includes(row.is_st as string) || price === null || price <= 0 || change === null) throw new Error('财联社池字段缺失或标的重复');
    seen.add(ref.value.code);
    if (Number(row.is_st) === 1 || market.isStName(row.secu_name)) continue;
    const base = { code: ref.value.code, name: row.secu_name.trim(), exchange: ref.value.exchange, price, pct: Number((change * 100).toFixed(4)),
      amountYuan: null, floatMarketCapYuan: null, totalMarketCapYuan: null, turnover: null, industry: null };
    if (kind === 'dt') items.push({ ...base, pe: null, sealFundYuan: null, lastSealTime: null, boardAmountYuan: null, consecutiveDownDays: null, openCount: null });
    else if (kind === 'zb') items.push({ ...base, limitUpPrice: null, firstSealTime: null, brokenCount: null, amplitude: null, statDays: null, statCount: null });
    else {
      const boards = market.toFiniteNumber(row.limit_up_days);
      if (kind === 'streak' && (!boards || boards < 2 || !Number.isInteger(boards))) throw new Error('财联社连板数异常');
      items.push({ ...base, boards: boards && boards > 0 && Number.isInteger(boards) ? boards : null,
        clsReason: typeof row.up_reason === 'string' ? row.up_reason.trim() || null : null,
        firstSealTime: null, lastSealTime: null, sealFundYuan: null, brokenCount: null, statDays: null, statCount: null });
    }
  }
  return items;
}

/** 补采只合并同一证券同一交易日，重复分钟采用较晚采集值。 */
export function mergeSnapshot(previous: market.IntradaySnapshot | null, incoming: market.IntradaySnapshot) {
  if (!previous) return incoming;
  if (previous.code !== incoming.code || previous.date !== incoming.date) throw new Error('分时标的或日期不一致');
  const [older, newer] = previous.collectedAt > incoming.collectedAt ? [incoming, previous] : [previous, incoming];
  const points = new Map([...older.points, ...newer.points].map(point => [point.time, point]));
  return { ...newer, prevClose: newer.prevClose ?? older.prevClose, points: [...points.values()].sort((left, right) => left.time.localeCompare(right.time)) };
}

/** 覆盖率按两段各 120 个分钟结束点统计，集合竞价等额外点保留但不抵消缺口。 */
export function coverage(points: market.IntradayPoint[], through = 900) {
  const times = new Set(points.map(point => point.time));
  const gaps: string[] = [];
  let expected = 0, actual = 0;
  for (const start of [570, 780]) {
    let first = '', last = '';
    const flush = () => {
      if (first) gaps.push(first === last ? first : first + '–' + last);
      first = '';
    };
    for (let minute = start + 1; minute <= Math.min(through, start + 120); minute++) {
      const label = String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
      expected++;
      if (times.has(label)) { actual++; flush(); }
      else { first ||= label; last = label; }
    }
    flush();
  }
  return { actual, expected, gaps, first: points[0]?.time ?? null, last: points.at(-1)?.time ?? null };
}

export function rotate(codes: string[], cursor: string, budget: number) {
  const sorted = [...new Set(codes)].sort();
  const start = Math.max(0, sorted.findIndex(code => code > cursor));
  return [...sorted.slice(start), ...sorted.slice(0, start)].slice(0, budget);
}

/** 仅排北京时间工作日候选时刻；实际采集还需确认指数交易日。 */
export function nextRun(now: number) {
  const local = new Date(now + market.SHANGHAI_OFFSET_MS);
  const midnight = Date.parse(market.isoAt(market.chinaToday(now), '00:00:00')!);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (local.getUTCDay() % 6 !== 0) {
    if (market.isTradingSession(now)) return midnight + (minute + 1) * 60000;
    const next = [555, 570, 695, 780, 905, 920].find(slot => slot > minute);
    if (next) return midnight + next * 60000;
  }
  let days = 1;
  while (((local.getUTCDay() + days) % 7) % 6 === 0) days++;
  return midnight + days * 86400000 + 555 * 60000;
}
