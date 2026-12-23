/**
 * 盘后板块复盘与生命周期跟踪服务（Worker + D1 + 定时任务）。
 *
 * - 支持收盘后 Cron 自动生成（北京时间 15:15 / 15:35）；
 * - 支持已登录成员手动查询指定交易日/最新复盘报告、查看板块周期轨迹、导出 CSV/Markdown；
 * - 支持管理员触发重算或补跑指定交易日；
 * - 在同一天首次启动板块时锁定单股唯一归属概念下的启动涨停股与基准前收价，后续交易日持续跟踪直至确认退潮。
 */
import { Hono, type Context } from 'hono';
import { randomUUID } from 'node:crypto';
import * as M from '../shared/market.ts';
import * as R from '../shared/dailyReview.ts';
import { requireSession, logAudit, type Session } from './auth.ts';
import {
  INDEX_DEFS,
  fetchKaipanlaHisDaBanList,
  fetchKaipanlaZhiShuRanking,
  fetchCoreThemeSnapshot,
  fetchThemeMemberCounts,
  fetchPoolsViaStore,
  fetchTencentKline,
  fetchTencentQuotes,
  mapLimit,
  poolItems,
  safeErrorText,
  uniqueErrors,
  type MarketBindings,
} from './market.ts';
import { ApiError, readJson, type Env } from './validation.ts';

type ReviewBindings = MarketBindings & Env;
type ReviewEnv = { Bindings: ReviewBindings; Variables: { session: Session } };
type ReviewCtx = Context<ReviewEnv>;

export const reviewRoutes = new Hono<ReviewEnv>();

const REVIEW_SOURCE = 'apphis.longhuvip.com+apphq.longhuvip.com+push2ex.eastmoney.com+qt.gtimg.cn+proxy.finance.qq.com';
const MAX_ACTIVE_THEMES_PER_RUN = 5;
const MAX_NEW_START_THEMES_PER_DAY = R.REVIEW_THRESHOLDS.maxNewStartThemesPerDay;
const MAX_FERMENTED_DISPLAY = R.REVIEW_THRESHOLDS.maxFermentedDisplay;
// 与原 F10 精准成分口径一致，避免超大概念成为跟踪候选。
const MAX_F10_THEME_MEMBERS = 250;
const MAX_KLINE_VERIFICATIONS = 40;
const TRACKING_LIMIT_ARCHIVE_REASON = '跟踪数量收紧，按启动涨停家数归档低优先级周期';

type RunRow = {
  trade_date: string;
  status: R.ReviewRunStatus;
  trigger_source: string;
  summary_json: string;
  markdown: string;
  errors_json: string;
  as_of: string | null;
  fetched_at: string;
  created_at: number;
  updated_at: number;
};

type CycleRow = {
  id: string;
  theme_name: string;
  cycle_no: number;
  start_date: string;
  start_prev_date: string | null;
  start_zt_count: number;
  day_index: number;
  status: R.ThemeCycleStatus;
  last_trade_date: string;
  end_date: string | null;
  fade_reason: string | null;
  members_complete: number;
  members_count: number;
  created_at: number;
  updated_at: number;
};

type MemberRow = {
  cycle_id: string;
  code: string;
  name: string;
  base_kind: R.MemberBaseKind;
  start_day_boards: number | null;
  origin_first_board_date: string | null;
  base_date: string | null;
  base_price: number | null;
};

type DailyStatRow = {
  cycle_id: string;
  trade_date: string;
  day_index: number;
  is_start_day: number;
  status: R.ThemeCycleStatus;
  zt_count: number;
  yizi_count: number;
  zb_count: number;
  dt_count: number;
  height_leader_json: string | null;
  top_gainer_json: string | null;
  over_40_json: string;
  start_multi_board_json: string;
  start_yizi_json: string;
  start_over_30yi_zt_json: string;
  dt_stocks_json: string;
  fade_reason: string | null;
  notes_json: string;
  created_at: number;
};

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function cycleRowToSummary(row: CycleRow): R.ThemeCycleSummary {
  return {
    id: row.id,
    themeName: row.theme_name,
    cycleNo: Number(row.cycle_no),
    startDate: row.start_date,
    startPrevDate: row.start_prev_date ?? null,
    startZtCount: Number(row.start_zt_count),
    dayIndex: Number(row.day_index),
    status: row.status,
    lastTradeDate: row.last_trade_date,
    endDate: row.end_date ?? null,
    fadeReason: row.fade_reason ?? null,
    membersComplete: Boolean(row.members_complete),
    membersCount: Number(row.members_count),
  };
}

function dailyRowToItem(row: DailyStatRow, cycle: CycleRow): R.ThemeDailyReviewItem {
  const ztCount = Number(row.zt_count);
  return {
    cycleId: row.cycle_id,
    themeName: cycle.theme_name,
    cycleNo: Number(cycle.cycle_no),
    startDate: cycle.start_date,
    startPrevDate: cycle.start_prev_date ?? null,
    tradeDate: row.trade_date,
    dayIndex: Number(row.day_index),
    isStartDay: Boolean(row.is_start_day),
    status: row.status,
    ztCount,
    yiziCount: Number(row.yizi_count),
    zbCount: Number(row.zb_count),
    dtCount: Number(row.dt_count),
    isFermentedToday: ztCount > R.REVIEW_THRESHOLDS.startZtExclusive,
    membersCount: Number(cycle.members_count),
    membersComplete: Boolean(cycle.members_complete),
    heightLeader: parseJsonSafe<R.HeightLeaderInfo | null>(row.height_leader_json, null),
    topGainer: parseJsonSafe<R.ThemeGainStock | null>(row.top_gainer_json, null),
    over40Stocks: parseJsonSafe<R.ThemeGainStock[]>(row.over_40_json, []),
    startMultiBoardStocks: parseJsonSafe<R.ReviewStockBrief[]>(row.start_multi_board_json, []),
    startYiziStocks: parseJsonSafe<R.StrictYiziStock[]>(row.start_yizi_json, []),
    startOver30YiZtStocks: parseJsonSafe<R.ReviewStockBrief[]>(row.start_over_30yi_zt_json, []),
    dtStocks: parseJsonSafe<R.ThemeDtStock[]>(row.dt_stocks_json, []),
    fadeReason: row.fade_reason ?? null,
    notes: parseJsonSafe<string[]>(row.notes_json, []),
  };
}

function memberRowToBaseline(row: MemberRow): R.ThemeMemberBaseline {
  return {
    code: row.code,
    name: row.name,
    baseKind: row.base_kind,
    startDayBoards: row.start_day_boards === null || row.start_day_boards === undefined ? null : Number(row.start_day_boards),
    originFirstBoardDate: row.origin_first_board_date ?? null,
    baseDate: row.base_date ?? null,
    basePrice: row.base_price === null || row.base_price === undefined ? null : Number(row.base_price),
  };
}

/** 启动日锁定的主板块证据在落库前和历史回读时保持相同口径。 */
function withAttribution(item: R.ThemeDailyReviewItem, meta?: R.ThemeAttributionMeta): R.ThemeDailyReviewItem {
  if (!meta) return item;
  return {
    ...item,
    membersCount: meta.membersCount ?? item.membersCount,
    notes: meta.tightenedAt ? [...item.notes,
      '旧周期已按启动日单股归属收紧，累计涨幅沿用原成员基准价',
    ] : item.notes,
    attributionSource: meta.source,
    association: meta.association,
    kplStrength: meta.kplStrength ?? null,
    memberTotalCount: meta.memberTotalCount ?? null,
    rawZtCount: meta.rawZtCount ?? null,
    memberSource: meta.memberSource ?? null,
    attributionSources: meta.sources,
  };
}

function prevLeadersFromItem(item: R.ThemeDailyReviewItem | null): R.PrevLeaderRef[] {
  if (!item) return [];
  const refs: R.PrevLeaderRef[] = [];
  const seen = new Set<string>();
  if (item.heightLeader) {
    for (const s of item.heightLeader.tied) {
      if (seen.has(s.code)) continue;
      seen.add(s.code);
      refs.push({ code: s.code, name: s.name, role: '高度龙头' });
    }
  }
  if (item.topGainer && !seen.has(item.topGainer.code)) {
    seen.add(item.topGainer.code);
    refs.push({ code: item.topGainer.code, name: item.topGainer.name, role: '涨幅龙头' });
  }
  return refs;
}

/** 按日期读取最近一次收紧证据，历史补跑只能使用当日及更早的名单。 */
async function loadTightenedMeta(env: ReviewBindings, date: string): Promise<Record<string, R.ThemeAttributionMeta>> {
  const rows = await env.DB.prepare(
    `SELECT j.key AS id, j.value AS meta FROM daily_review_runs r,
     json_each(r.summary_json, '$.themeMetaByCycle') j
     WHERE r.trade_date <= ? AND json_type(j.value, '$.lockedCodes') = 'array'
     ORDER BY r.trade_date ASC`,
  ).bind(date).all<{ id: string; meta: string }>();
  return Object.fromEntries(rows.results.map((row) => [row.id, JSON.parse(row.meta) as R.ThemeAttributionMeta]));
}

function cycleWithAttribution(row: CycleRow, meta?: R.ThemeAttributionMeta): R.ThemeCycleSummary {
  return { ...cycleRowToSummary(row), membersCount: meta?.membersCount ?? Number(row.members_count) };
}

/**
 * 读取某个交易日的已生成复盘报告（不主动抓取上游）。
 */
export async function loadSavedDailyReview(
  env: ReviewBindings,
  requestedDate?: string | null,
): Promise<R.DailyReviewReportData | null> {
  const run = requestedDate
    ? await env.DB.prepare('SELECT * FROM daily_review_runs WHERE trade_date = ?').bind(requestedDate).first<RunRow>()
    : await env.DB.prepare("SELECT * FROM daily_review_runs WHERE status IN ('ok','partial') ORDER BY trade_date DESC LIMIT 1").first<RunRow>();

  if (!run) return null;

  const tradeDate = run.trade_date;
  const statRows = await env.DB.prepare(
    `SELECT s.*, c.id AS c_id, c.theme_name AS c_theme_name, c.cycle_no AS c_cycle_no,
            c.start_date AS c_start_date, c.start_prev_date AS c_start_prev_date,
            c.start_zt_count AS c_start_zt_count, c.day_index AS c_day_index,
            c.status AS c_status, c.last_trade_date AS c_last_trade_date,
            c.end_date AS c_end_date, c.fade_reason AS c_fade_reason,
            c.members_complete AS c_members_complete, c.members_count AS c_members_count,
            c.created_at AS c_created_at, c.updated_at AS c_updated_at
     FROM theme_daily_stats s
     JOIN theme_cycles c ON c.id = s.cycle_id
     WHERE s.trade_date = ?`,
  )
    .bind(tradeDate)
    .all<DailyStatRow & Record<string, unknown>>();

  const trackedUnsorted: R.ThemeDailyReviewItem[] = statRows.results
    .filter((row) => !(row.c_fade_reason === TRACKING_LIMIT_ARCHIVE_REASON && row.c_end_date === tradeDate))
    .map((row) => {
    const cycle: CycleRow = {
      id: String(row.c_id),
      theme_name: String(row.c_theme_name),
      cycle_no: Number(row.c_cycle_no),
      start_date: String(row.c_start_date),
      start_prev_date: row.c_start_prev_date ? String(row.c_start_prev_date) : null,
      start_zt_count: Number(row.c_start_zt_count),
      day_index: Number(row.c_day_index),
      status: row.c_status as R.ThemeCycleStatus,
      last_trade_date: String(row.c_last_trade_date),
      end_date: row.c_end_date ? String(row.c_end_date) : null,
      fade_reason: row.c_fade_reason ? String(row.c_fade_reason) : null,
      members_complete: Number(row.c_members_complete),
      members_count: Number(row.c_members_count),
      created_at: Number(row.c_created_at),
      updated_at: Number(row.c_updated_at),
    };
    return dailyRowToItem(row, cycle);
    });

  const trackedThemes = R.sortThemeDailyItems(trackedUnsorted);
  const activeRows = await env.DB.prepare(
    "SELECT * FROM theme_cycles WHERE status IN ('starting','active') ORDER BY day_index ASC, start_zt_count DESC",
  ).all<CycleRow>();
  const fadedRows = await env.DB.prepare(
    "SELECT * FROM theme_cycles WHERE status = 'faded' ORDER BY COALESCE(end_date, last_trade_date) DESC, updated_at DESC LIMIT 30",
  ).all<CycleRow>();

  const summaryFallback: R.DailyReviewSummary = {
    tradeDate,
    marketZtCount: null,
    marketZbCount: null,
    marketDtCount: null,
    fermentedCount: 0,
    newStartedCount: 0,
    activeTrackedCount: activeRows.results.length,
    fadedTodayCount: 0,
    conceptCoveredZt: 0,
    conceptTotalZt: 0,
    conceptTruncated: false,
  };
  const parsedSummary = parseJsonSafe<Partial<R.DailyReviewSummary>>(run.summary_json, {});
  const metaByCycle = parsedSummary.themeMetaByCycle ?? {};

  const hydratedTracked = trackedThemes.map((item) => withAttribution(item, metaByCycle[item.cycleId]));
  const fermentedToday = hydratedTracked
    .filter((item) => item.ztCount > R.REVIEW_THRESHOLDS.startZtExclusive)
    .sort(
      (a, b) =>
        b.ztCount - a.ztCount ||
        (b.kplStrength ?? -1) - (a.kplStrength ?? -1) ||
        b.yiziCount - a.yiziCount ||
        b.over40Stocks.length - a.over40Stocks.length,
    )
    .slice(0, MAX_FERMENTED_DISPLAY);

  const summary: R.DailyReviewSummary = {
    ...summaryFallback,
    ...parsedSummary,
    fermentedCount: parsedSummary.fermentedCount ?? fermentedToday.length,
    newStartedCount: parsedSummary.newStartedCount ?? hydratedTracked.filter((x) => x.isStartDay).length,
    activeTrackedCount: parsedSummary.activeTrackedCount ?? activeRows.results.length,
    fadedTodayCount: parsedSummary.fadedTodayCount ?? hydratedTracked.filter((x) => x.status === 'faded').length,
  };
  const errors = parseJsonSafe<string[]>(run.errors_json, []);
  const currentMeta = await loadTightenedMeta(env, M.chinaToday());

  return {
    tradeDate,
    runStatus: run.status,
    triggerSource: run.trigger_source,
    asOf: run.as_of ?? null,
    fetchedAt: run.fetched_at,
    summary,
    fermentedToday,
    trackedThemes: hydratedTracked,
    activeCycles: activeRows.results.slice(0, MAX_ACTIVE_THEMES_PER_RUN)
      .map((row) => cycleWithAttribution(row, currentMeta[row.id])),
    fadedCycles: fadedRows.results.map((row) => cycleWithAttribution(row, currentMeta[row.id])),
    markdown: run.markdown,
    errors,
  };
}

/**
 * 执行指定交易日（默认最新交易日）的收盘复盘采集、状态机推进与 D1 落库。
 * - `requireTodayTrading` 为 true 时（用于 Cron 自动触发）：若当天并非最新交易日（节假日/周末），
 *   记录 `skipped_holiday` 并跳过，不把前一个交易日重复当作今天跑一次。
 */
export async function runDailyReviewJob(
  env: ReviewBindings,
  options: {
    targetDate?: string | null;
    triggerSource: 'cron' | 'manual' | 'auto_catchup';
    requireTodayTrading?: boolean;
  },
): Promise<{ ok: boolean; skippedHoliday?: boolean; tradeDate: string; report: R.DailyReviewReportData | null; errors: string[] }> {
  const fetchedAt = M.nowIso();
  const errors: string[] = [];

  // 1. 拉取上证指数日 K 作为交易日历（约 120 个交易日足够覆盖长周期与 20 连板回溯）
  let calendar: string[] = [];
  let indexQuoteTime: string | null = null;
  try {
    const [kline, idxQuotes] = await Promise.all([
      fetchTencentKline(INDEX_DEFS[0].ref, 120, 'none'),
      fetchTencentQuotes([INDEX_DEFS[0].ref]).catch(() => ({ quotes: [], errors: [] })),
    ]);
    calendar = kline.bars.map((b) => b.date);
    if (kline.invalidRows > 0) errors.push(`上证指数日K跳过 ${kline.invalidRows} 条无效记录`);
    const qTime = idxQuotes.quotes[0]?.time ?? null;
    if (qTime) indexQuoteTime = qTime;
  } catch (err) {
    const msg = safeErrorText(err, '上证指数日K获取失败，无法确认交易日历');
    return { ok: false, tradeDate: options.targetDate ?? M.chinaToday(), report: null, errors: [msg] };
  }

  if (calendar.length === 0) {
    return { ok: false, tradeDate: options.targetDate ?? M.chinaToday(), report: null, errors: ['上证指数交易日历为空'] };
  }

  const latestTradingDate = calendar[calendar.length - 1]!;
  const todayChina = M.chinaToday();
  if (options.requireTodayTrading && latestTradingDate !== todayChina) {
    const nowMs = Date.now();
    await env.DB.prepare(
      `INSERT INTO daily_review_runs (trade_date, status, trigger_source, summary_json, markdown, errors_json, as_of, fetched_at, created_at, updated_at)
       VALUES (?, 'skipped_holiday', ?, '{}', '', ?, NULL, ?, ?, ?)
       ON CONFLICT(trade_date) DO UPDATE SET
         status = CASE WHEN daily_review_runs.status IN ('ok','partial') THEN daily_review_runs.status ELSE excluded.status END,
         updated_at = excluded.updated_at`,
    )
      .bind(
        todayChina,
        options.triggerSource,
        JSON.stringify([`${todayChina} 非 A 股交易日（最近交易日为 ${latestTradingDate}），定时任务跳过`]),
        fetchedAt,
        nowMs,
        nowMs,
      )
      .run();
    return {
      ok: true,
      skippedHoliday: true,
      tradeDate: todayChina,
      report: null,
      errors: [`${todayChina} 非交易日，已跳过`],
    };
  }

  const tradeDate = options.targetDate ?? latestTradingDate;
  if (!calendar.includes(tradeDate)) {
    return {
      ok: false,
      tradeDate,
      report: null,
      errors: [`目标日期 ${tradeDate} 不在可核验交易日历内（可能休市或超出近 120 个交易日范围）`],
    };
  }
  const isLatestTradingDay = tradeDate === latestTradingDate;
  const date8 = tradeDate.replace(/-/g, '');
  const tradeIdx = calendar.indexOf(tradeDate);
  const tradePrevDate = tradeIdx > 0 ? calendar[tradeIdx - 1]! : null;

  // 2. 抓取目标交易日涨停/炸板/跌停池（统一经 MarketFeed DO 缓存复用）
  const poolMap = await fetchPoolsViaStore(env, [
    { kind: 'zt', date: date8 },
    { kind: 'zb', date: date8 },
    { kind: 'dt', date: date8 },
  ]);
  const ztRaw = poolItems<'zt'>(poolMap, 'zt', date8, errors);
  const zbRaw = poolItems<'zb'>(poolMap, 'zb', date8, errors);
  const dtRaw = poolItems<'dt'>(poolMap, 'dt', date8, errors);

  if (ztRaw === null) {
    return { ok: false, tradeDate, report: null, errors: uniqueErrors([`${tradeDate} 涨停池不可用，无法生成复盘`, ...errors]) };
  }
  const ztPool = M.cleanPool(ztRaw);
  const zbPool = zbRaw ? M.cleanPool(zbRaw) : [];
  const dtPool = dtRaw ? M.cleanPool(dtRaw) : [];

  // 3. 主板块归因只能来自当日开盘啦涨停池，强弱榜仅作排序及参考。
  const [kplDabanSettled, kplHisRankSettled] = await Promise.allSettled([
    fetchKaipanlaHisDaBanList(tradeDate),
    fetchKaipanlaZhiShuRanking(tradeDate),
  ]);
  const kplDaban =
    kplDabanSettled.status === 'fulfilled' ? kplDabanSettled.value : { items: [], ok: false };
  let kplRankings: M.KaipanlaPlateRankItem[] =
    kplHisRankSettled.status === 'fulfilled' && kplHisRankSettled.value ? kplHisRankSettled.value : [];

  if (kplRankings.length === 0 && isLatestTradingDay) {
    try {
      const hqRank = await fetchKaipanlaZhiShuRanking(null);
      if (hqRank && hqRank.length > 0) kplRankings = hqRank;
    } catch {
      // 实时强弱榜失败不阻塞主流程
    }
  }

  const primaryResult = kplDaban.ok && kplDaban.items.length > 0
    ? R.aggregateKplPrimaryThemes(ztPool, kplDaban.items, kplRankings)
    : null;
  const reasonResult = kplDaban.ok && kplDaban.items.length > 0
    ? R.aggregateReviewThemes(ztPool, kplDaban.items, {}, kplRankings)
    : null;
  let f10Candidates: R.FermentedThemeCandidate[] = [];
  if (isLatestTradingDay && kplDaban.ok && kplDaban.items.length > 0) {
    try {
      const snapshot = await fetchCoreThemeSnapshot(ztPool);
      if (snapshot.truncated) errors.push('东财 F10 精准概念分页截断，暂停新增 F10 归因');
      else {
        const aggregate = R.aggregateReviewThemes(ztPool, kplDaban.items, snapshot.map, kplRankings);
        const em = aggregate.candidates.filter((candidate) => candidate.sources?.includes('em_f10'));
        const totals = await fetchThemeMemberCounts(em.map((candidate) => candidate.themeName));
        f10Candidates = em.filter((candidate) => {
          const total = totals[candidate.themeName];
          if (total == null || total < candidate.ztCount || total > MAX_F10_THEME_MEMBERS) {
            errors.push(`「${candidate.themeName}」F10 总成分数无法确认或超过上限，已跳过 F10 归因`);
            return candidate.sources?.includes('kpl_reason') ?? false;
          }
          return true;
        }).map((candidate) => ({ ...candidate, memberTotalCount: totals[candidate.themeName] ?? null }));
      }
    } catch {
      errors.push('东财 F10 精准概念获取失败，原因标签候选仍可独立跟踪');
    }
  }
  let candidates = primaryResult?.candidates ?? [];
  let conceptCovered: number | null = primaryResult?.coveredZt ?? null;
  let attributionSource: R.AttributionSource | undefined = primaryResult && primaryResult.coveredZt > 0 ? 'kpl_his' : undefined;
  const filteredBroadThemes = [...(primaryResult?.filteredBroadThemes ?? []), ...(reasonResult?.filteredBroadThemes ?? [])];
  let attributionLabel = '开盘啦单股主板块唯一归属';
  if ((!primaryResult || primaryResult.coveredZt === 0) && !reasonResult?.candidates.length) {
    candidates = [];
    conceptCovered = null;
    attributionLabel = '开盘啦单股主板块归属不可用，本轮不新增跟踪';
    errors.push('开盘啦单股主板块归属不可用，未使用其他概念快照替代，本轮不新增板块');
  } else if (primaryResult && primaryResult.coveredZt < ztPool.length) {
    errors.push(`开盘啦单股主板块仅覆盖 ${primaryResult.coveredZt}/${ztPool.length} 只涨停股，未归属个股不纳入新周期`);
  }
  if (reasonResult?.candidates.length || f10Candidates.length) {
    const byName = new Map(candidates.map((candidate) => [candidate.themeName, candidate]));
    for (const tagged of [...(reasonResult?.candidates ?? []), ...f10Candidates]) {
      const existing = byName.get(tagged.themeName);
      const stocks = new Map([...(existing?.ztStocks ?? []), ...tagged.ztStocks].map((stock) => [stock.code, stock]));
      byName.set(tagged.themeName, { ...existing, ...tagged, ztCount: stocks.size, ztStocks: [...stocks.values()],
        sources: [...new Set([...(existing?.sources ?? []), ...(tagged.sources ?? [])])] });
    }
    candidates = [...byName.values()].sort((a, b) => b.ztCount - a.ztCount || a.themeName.localeCompare(b.themeName));
    attributionLabel = '开盘啦主板块 + 历史涨停原因标签' + (isLatestTradingDay ? ' + 东财 F10 精准概念' : '（历史日不使用当前 F10 判定成员）');
    attributionSource = 'kpl_his';
  }

  // 历史重算包含当日退潮的周期，后续已推进的周期只重算当日明细。
  const cycleRows = await env.DB.prepare(
    `SELECT * FROM theme_cycles WHERE start_date <= ? AND (status IN ('starting','active') OR end_date >= ?)
     ORDER BY start_date ASC`,
  ).bind(tradeDate, tradeDate).all<CycleRow>();
  const currentZtByTheme = new Map(candidates.map((candidate) => [candidate.themeName, candidate.ztCount]));
  const rankedActiveRows = cycleRows.results
    .filter((row) => row.status === 'starting' || row.status === 'active' || (row.end_date !== null && row.end_date > tradeDate))
    .sort((a, b) =>
      (currentZtByTheme.get(b.theme_name) ?? 0) - (currentZtByTheme.get(a.theme_name) ?? 0) ||
      b.start_zt_count - a.start_zt_count ||
      a.start_date.localeCompare(b.start_date) ||
      a.id.localeCompare(b.id),
    );
  // 历史补跑只重建当天统计，不能提前结束已经推进到后续交易日的周期。
  const canApplyCycleCap = isLatestTradingDay && cycleRows.results.every((row) => row.last_trade_date <= tradeDate);
  const cycleCapArchiveRows = canApplyCycleCap
    ? rankedActiveRows.slice(MAX_ACTIVE_THEMES_PER_RUN).filter((row) => row.status === 'starting' || row.status === 'active')
    : [];
  const activeCyclesRows = { results: [
    ...rankedActiveRows.slice(0, MAX_ACTIVE_THEMES_PER_RUN),
    ...cycleRows.results.filter((row) => row.status === 'faded' && row.end_date === tradeDate &&
      row.fade_reason !== TRACKING_LIMIT_ARCHIVE_REASON),
  ] };
  if (cycleCapArchiveRows.length > 0) {
    errors.push(`活跃跟踪超过 ${MAX_ACTIVE_THEMES_PER_RUN} 个上限，已按当日主板块涨停数及启动涨停数归档 ${cycleCapArchiveRows.length} 个低优先级周期`);
  }
  const alreadyCapArchivedCount = cycleRows.results.filter((row) =>
    row.status === 'faded' && row.end_date === tradeDate && row.fade_reason === TRACKING_LIMIT_ARCHIVE_REASON,
  ).length;
  // 从各自启动日读取锁定证据。补跑的周期可能从未出现在上一份摘要中。
  const themeMetaByCycle: Record<string, R.ThemeAttributionMeta> = {};
  const startDates = [...new Set(activeCyclesRows.results.map((row) => row.start_date))];
  if (startDates.length) {
    const runs = await env.DB.prepare(
      `SELECT trade_date, summary_json FROM daily_review_runs WHERE trade_date IN (${startDates.map(() => '?').join(',')})`,
    ).bind(...startDates).all<{ trade_date: string; summary_json: string }>();
    const byDate = new Map(runs.results.map((run) => [run.trade_date,
      parseJsonSafe<Partial<R.DailyReviewSummary>>(run.summary_json, {}).themeMetaByCycle]));
    for (const row of activeCyclesRows.results) {
      const meta = byDate.get(row.start_date)?.[row.id];
      if (meta) themeMetaByCycle[row.id] = meta;
    }
  }
  const existingCyclesByName = new Set(cycleRows.results.map((row) => row.theme_name));
  Object.assign(themeMetaByCycle, await loadTightenedMeta(env, tradeDate));
  // 启动日数据按日期复用，多个旧周期不会逐周期重复抓取相同的归属和涨停池。
  const oldCandidatesByDate = new Map<string, R.FermentedThemeCandidate[] | null>();
  const nowMs = Date.now();
  const cyclesToProcess: Array<{
    cycle: CycleRow;
    isNewStart: boolean;
    members: R.ThemeMemberBaseline[];
    prevLeaders: R.PrevLeaderRef[];
  }> = [];

  for (const row of activeCyclesRows.results) {
    const memberRows = await env.DB.prepare('SELECT * FROM theme_cycle_members WHERE cycle_id = ?').bind(row.id).all<MemberRow>();
    let members = memberRows.results.map(memberRowToBaseline);
    let meta = themeMetaByCycle[row.id];
    if (meta?.lockedCodes && meta.source === 'kpl_his') {
      const codes = new Set(meta.lockedCodes);
      members = members.filter((member) => codes.has(member.code));
    } else if (members.length > 0 && row.status !== 'faded') {
      if (!oldCandidatesByDate.has(row.start_date)) {
        let oldCandidates: R.FermentedThemeCandidate[] | null = null;
        try {
          const oldDate8 = row.start_date.replace(/-/g, '');
          const oldPools = row.start_date === tradeDate ? poolMap
            : await fetchPoolsViaStore(env, [{ kind: 'zt', date: oldDate8 }]);
          const oldZt = poolItems<'zt'>(oldPools, 'zt', oldDate8, errors);
          const oldKpl = row.start_date === tradeDate ? kplDaban : await fetchKaipanlaHisDaBanList(row.start_date);
          if (oldZt !== null) {
            const primary = oldKpl.ok ? R.aggregateKplPrimaryThemes(oldZt, oldKpl.items, [], 0) : null;
            if (primary && primary.coveredZt > 0) oldCandidates = primary.candidates;
            // 历史主板块不可核验时保留旧成员，不从东财 F10 当前快照补造历史归属。
          }
        } catch (err) {
          errors.push(safeErrorText(err, `启动日 ${row.start_date} 旧周期归属获取失败`));
        }
        oldCandidatesByDate.set(row.start_date, oldCandidates);
      }
      const oldCandidates = oldCandidatesByDate.get(row.start_date);
      const candidate = oldCandidates?.find((item) => item.themeName === meta?.association?.primaryName)
        ?? oldCandidates?.find((item) => item.themeName === row.theme_name);
      if (candidate) {
        const codes = new Set(candidate.ztStocks.map((stock) => stock.code));
        // 启动日多个旧周期之间按先启动顺序仲裁，确保每只股票只归属一个周期。
        const claimed = new Set(cyclesToProcess.filter((entry) => entry.cycle.start_date === row.start_date)
          .flatMap((entry) => entry.members.map((member) => member.code)));
        const narrowed = members.filter((member) => codes.has(member.code) && !claimed.has(member.code));
        if (narrowed.length > 0) {
          members = narrowed;
          meta = { source: candidate.attributionSource ?? 'kpl_his', memberSource: 'zt_only', tightenedAt: tradeDate,
            lockedCodes: members.map((member) => member.code), membersCount: members.length,
            plateId: candidate.plateId, rawZtCount: candidate.ztCount };
          themeMetaByCycle[row.id] = meta;
        } else errors.push(`「${row.theme_name}」启动日归属与原成员无交集，保留原跟踪并等待核验`);
      } else errors.push(`「${row.theme_name}」启动日细分归属无法核实，保留原跟踪并等待核验`);
    }
    const isStartDay = row.start_date === tradeDate;

    let prevLeaders: R.PrevLeaderRef[] = [];
    if (!isStartDay) {
      const prevStat = await env.DB.prepare(
        'SELECT * FROM theme_daily_stats WHERE cycle_id = ? AND trade_date < ? ORDER BY trade_date DESC LIMIT 1',
      )
        .bind(row.id, tradeDate)
        .first<DailyStatRow>();
      if (prevStat) {
        prevLeaders = prevLeadersFromItem(dailyRowToItem(prevStat, row));
      }
    }
    // 收紧前的龙头只有仍在有效成员中时才参与退潮判断。
    const memberCodes = new Set(members.map((member) => member.code));
    prevLeaders = prevLeaders.filter((leader) => memberCodes.has(leader.code));
    cyclesToProcess.push({ cycle: row, isNewStart: false, members, prevLeaders });
  }

  // 按细分概念去重后才占名额。同日已启动的周期计入当日上限，数据不全的候选顺延。
  const startedToday = activeCyclesRows.results.filter((row) => row.start_date === tradeDate);
  const lockedThemes = new Set(startedToday.map((row) => row.theme_name));
  // 同日重跑来源恢复或主归属改变时，已经锁定的启动股不能再进入另一个新周期。
  const lockedCodes = new Set(cyclesToProcess.filter((entry) => entry.cycle.start_date === tradeDate)
    .flatMap((entry) => entry.members.map((member) => member.code)));
  candidates = candidates.filter((candidate) => !lockedThemes.has(candidate.themeName));
  // 补跑新周期会延续到当前，为后续已启动的周期保留容量并避免同名重叠。
  let occupied = cyclesToProcess.length;
  if (!isLatestTradingDay && candidates.length) {
    const later = await env.DB.prepare(
      'SELECT theme_name, start_date, end_date FROM theme_cycles WHERE start_date > ? ORDER BY start_date',
    ).bind(tradeDate).all<Pick<CycleRow, 'theme_name' | 'start_date' | 'end_date'>>();
    let ends = activeCyclesRows.results.map((row) => row.end_date);
    for (const row of later.results) {
      existingCyclesByName.add(row.theme_name);
      ends = ends.filter((end) => !end || end >= row.start_date);
      ends.push(row.end_date);
      occupied = Math.max(occupied, ends.length);
    }
  }
  const startLimit = Math.max(0, Math.min(
    MAX_NEW_START_THEMES_PER_DAY - startedToday.length,
    MAX_ACTIVE_THEMES_PER_RUN - occupied,
  ));
  let added = 0;
  for (const cand of candidates) {
    if (existingCyclesByName.has(cand.themeName)) continue;
    if (added >= startLimit) {
      errors.push(`达到单日新增或活跃跟踪上限，本轮新增 ${added} 个强关联概念`);
      break;
    }
    const memberNameByCode = new Map<string, string>();
    const allowCrossThemeTagMembers = cand.sources?.includes('kpl_reason') ?? false;
    for (const stock of cand.ztStocks) {
      const parsed = M.parseSecurityCode(stock.code);
      if (parsed.ok && !M.isStName(stock.name) && (allowCrossThemeTagMembers || !lockedCodes.has(parsed.value.code))) {
        memberNameByCode.set(parsed.value.code, stock.name);
      }
    }
    if (memberNameByCode.size < R.REVIEW_THRESHOLDS.startZtExclusive + 1) {
      errors.push(`「${cand.themeName}」唯一归属的启动涨停股不足 ${R.REVIEW_THRESHOLDS.startZtExclusive + 1} 只，已跳过新增`);
      continue;
    }
    const maxCycleRow = await env.DB.prepare('SELECT MAX(cycle_no) AS max_no FROM theme_cycles WHERE theme_name = ?')
      .bind(cand.themeName)
      .first<{ max_no: number | null }>();
    const cycleNo = Number(maxCycleRow?.max_no ?? 0) + 1;
    const cycleId = randomUUID();
    themeMetaByCycle[cycleId] = {
      source: cand.attributionSource ?? 'kpl_his',
      plateId: cand.plateId ?? null,
      kplStrength: cand.kplStrength ?? null,
      memberTotalCount: cand.memberTotalCount ?? null,
      rawZtCount: cand.rawZtCount ?? cand.ztCount,
      memberSource: cand.sources?.includes('kpl_reason') ? 'zt_only' : cand.memberSource ?? 'zt_only',
      sources: cand.sources,
      lockedCodes: [...memberNameByCode.keys()],
      membersCount: memberNameByCode.size,
    };
    added++;
    for (const code of memberNameByCode.keys()) lockedCodes.add(code);

    // 周期只保存被唯一归属到该概念的启动涨停股，后续统计沿用此锁定名单。
    const ztByCode = new Map(ztPool.filter((s) => memberNameByCode.has(s.code)).map((s) => [s.code, s]));
    const allMemberCodes = [...memberNameByCode.keys()];
    const multiBoardRefs: Array<{ code: string; ref: M.SecurityRef; boards: number }> = [];
    for (const code of allMemberCodes) {
      const z = ztByCode.get(code);
      if (z && z.boards !== null && z.boards >= 2) {
        const p = M.parseSecurityCode(code);
        if (p.ok) multiBoardRefs.push({ code, ref: p.value, boards: Math.trunc(z.boards) });
      }
    }

    const qfqBarsByCode = new Map<string, M.KlineBar[]>();
    // 身位板必定拉取 qfq 日K以确定自身首板日前收价
    if (multiBoardRefs.length > 0) {
      await mapLimit(multiBoardRefs, 4, async (item) => {
        try {
          const k = await fetchTencentKline(item.ref, Math.min(80, item.boards + 25), 'qfq');
          qfqBarsByCode.set(item.code, k.bars);
        } catch (err) {
          errors.push(safeErrorText(err, `身位板 ${item.code} 前复权K线获取失败`));
        }
      });
    }

    // 普通成分股基准前收价：最新日优先用腾讯实时报价中的 prevClose（单次最多60只，几乎不耗子请求），否则用K线
    const quotePrevCloseByCode = new Map<string, number>();
    if (isLatestTradingDay) {
      const normalRefs: M.SecurityRef[] = [];
      for (const code of allMemberCodes) {
        if (qfqBarsByCode.has(code)) continue;
        const p = M.parseSecurityCode(code);
        if (p.ok) normalRefs.push(p.value);
      }
      if (normalRefs.length > 0) {
        try {
          const qr = await fetchTencentQuotes(normalRefs);
          errors.push(...qr.errors);
          for (const q of qr.quotes) {
            if (q.prevClose !== null && q.prevClose > 0 && q.time && M.chinaDateOfIso(q.time) === tradeDate) {
              quotePrevCloseByCode.set(q.code, q.prevClose);
            }
          }
        } catch (err) {
          errors.push(safeErrorText(err, `板块「${cand.themeName}」启动基准报价获取失败`));
        }
      }
    } else {
      // 历史日补跑启动：仅对前 40 只成分拉取日K取启动日前收价
      const histRefs: M.SecurityRef[] = [];
      for (const code of allMemberCodes.slice(0, 40)) {
        if (qfqBarsByCode.has(code)) continue;
        const p = M.parseSecurityCode(code);
        if (p.ok) histRefs.push(p.value);
      }
      const distFromLatest = Math.max(0, calendar.length - 1 - tradeIdx);
      await mapLimit(histRefs, 4, async (ref) => {
        try {
          const k = await fetchTencentKline(ref, Math.min(160, distFromLatest + 20), 'qfq');
          qfqBarsByCode.set(ref.code, k.bars);
        } catch {
          // 缺失时基准置 null
        }
      });
    }

    const baselines: R.ThemeMemberBaseline[] = allMemberCodes.map((code) => {
      const z = ztByCode.get(code);
      return R.resolveMemberBaseline({
        code,
        name: memberNameByCode.get(code) ?? code,
        startDate: tradeDate,
        calendar,
        startDayBoards: z?.boards ?? null,
        qfqBars: qfqBarsByCode.get(code) ?? null,
        startDayPrevClose: quotePrevCloseByCode.get(code) ?? null,
      });
    });

    const cycle: CycleRow = {
      id: cycleId,
      theme_name: cand.themeName,
      cycle_no: cycleNo,
      start_date: tradeDate,
      start_prev_date: tradePrevDate,
      start_zt_count: ztByCode.size,
      day_index: 1,
      status: 'starting',
      last_trade_date: tradeDate,
      end_date: null,
      fade_reason: null,
      members_complete: 1,
      members_count: baselines.length,
      created_at: nowMs,
      updated_at: nowMs,
    };

    cyclesToProcess.push({ cycle, isNewStart: true, members: baselines, prevLeaders: [] });
  }

  // 5. 收集全部待查成分股代码（跨板块去重），一次性批量抓取当日行情
  const allTrackedCodes = new Set<string>();
  for (const item of cyclesToProcess) {
    for (const m of item.members) allTrackedCodes.add(m.code);
  }
  const trackedRefs: M.SecurityRef[] = [];
  for (const code of allTrackedCodes) {
    const p = M.parseSecurityCode(code);
    if (p.ok) trackedRefs.push(p.value);
  }

  const marketByCode: Record<string, R.MemberDayMarketData> = {};
  if (trackedRefs.length > 0) {
    if (isLatestTradingDay) {
      try {
        const qr = await fetchTencentQuotes(trackedRefs);
        errors.push(...qr.errors);
        for (const q of qr.quotes) {
          const md = R.quoteToMemberDayMarket(q, tradeDate, M.chinaDateOfIso);
          if (md) marketByCode[q.code] = md;
        }
      } catch (err) {
        errors.push(safeErrorText(err, '批量获取成分股收盘报价失败'));
      }
    } else {
      // 历史指定交易日重跑：受子请求限制只补拉前 MAX_KLINE_VERIFICATIONS 只，优先涨停/跌停/龙头股
      const priorityCodes = new Set<string>([
        ...ztPool.map((x) => x.code),
        ...dtPool.map((x) => x.code),
        ...cyclesToProcess.flatMap((c) => c.prevLeaders.map((l) => l.code)),
      ]);
      const sortedRefs = [
        ...trackedRefs.filter((r) => priorityCodes.has(r.code)),
        ...trackedRefs.filter((r) => !priorityCodes.has(r.code)),
      ].slice(0, MAX_KLINE_VERIFICATIONS);
      const distFromLatest = Math.max(0, calendar.length - 1 - tradeIdx);
      await mapLimit(sortedRefs, 4, async (ref) => {
        try {
          const k = await fetchTencentKline(ref, Math.min(160, distFromLatest + 15), 'qfq');
          const bar = k.bars.find((b) => b.date === tradeDate);
          if (bar) {
            marketByCode[ref.code] = {
              price: bar.close,
              dailyPct: bar.pct,
              amountYi: bar.amountWan === null ? null : M.roundTo(bar.amountWan / 1e4, 2),
              turnover: bar.turnoverPct,
              open: bar.open,
              high: bar.high,
              low: bar.low,
            };
          }
        } catch {
          // 缺失不补零
        }
      });
    }
  }

  // 对跨日持续跟踪且按报价初算涨幅 > 25% 或处于头部的标的，用前复权日K做一次除权复核，防止分红送转失真
  if (isLatestTradingDay) {
    const verifyCandidates = new Map<string, { ref: M.SecurityRef; baseDate: string }>();
    for (const entry of cyclesToProcess) {
      if (entry.cycle.start_date === tradeDate) continue;
      for (const m of entry.members) {
        if (!m.baseDate || m.basePrice === null) continue;
        const md = marketByCode[m.code];
        if (!md || md.price === null) continue;
        const roughGain = R.computeCumulativeGainPct(md.price, m.basePrice);
        if (roughGain !== null && roughGain >= 25) {
          const p = M.parseSecurityCode(m.code);
          if (p.ok && !verifyCandidates.has(m.code)) {
            verifyCandidates.set(m.code, { ref: p.value, baseDate: m.baseDate });
          }
        }
      }
    }
    const verifyList = [...verifyCandidates.entries()].slice(0, 15);
    await mapLimit(verifyList, 3, async ([code, info]) => {
      try {
        const k = await fetchTencentKline(info.ref, 60, 'qfq');
        const baseBar = k.bars.find((b) => b.date === info.baseDate);
        const currBar = k.bars.find((b) => b.date === tradeDate);
        if (baseBar && currBar && baseBar.close > 0 && currBar.close > 0) {
          const cum = R.computeCumulativeGainPct(currBar.close, baseBar.close);
          if (cum !== null && marketByCode[code]) {
            marketByCode[code] = {
              ...marketByCode[code],
              qfqOverride: { basePrice: baseBar.close, baseDate: baseBar.date, cumGainPct: cum },
            };
          }
        }
      } catch {
        // 复核失败保留原报价计算结果
      }
    });
  }

  // 6. 为每个周期构建当日复盘对象，并批量写入 D1
  const builtItems: R.ThemeDailyReviewItem[] = [];
  const dbStatements: D1PreparedStatement[] = [];
  for (const row of cycleCapArchiveRows) {
    dbStatements.push(env.DB.prepare(
      `UPDATE theme_cycles SET status = 'faded', last_trade_date = ?, end_date = ?, fade_reason = ?, updated_at = ?
       WHERE id = ? AND status IN ('starting','active')`,
    ).bind(tradeDate, tradeDate, TRACKING_LIMIT_ARCHIVE_REASON, nowMs, row.id));
  }

  for (const entry of cyclesToProcess) {
    // 复用已确认的退潮日统计，防止行情缺失导致重新激活或覆盖已核实的跌停数。
    if (entry.cycle.end_date === tradeDate && entry.cycle.status === 'faded') {
      const archived = await env.DB.prepare('SELECT * FROM theme_daily_stats WHERE cycle_id = ? AND trade_date = ?')
        .bind(entry.cycle.id, tradeDate).first<DailyStatRow>();
      if (archived) {
        builtItems.push(dailyRowToItem(archived, entry.cycle));
        continue;
      }
    }
    const dayIndex = R.computeCycleDayIndex(entry.cycle.start_date, tradeDate, calendar, entry.cycle.day_index);
    const item = R.buildThemeDailyReview({
      cycleId: entry.cycle.id,
      themeName: entry.cycle.theme_name,
      cycleNo: entry.cycle.cycle_no,
      startDate: entry.cycle.start_date,
      startPrevDate: entry.cycle.start_prev_date,
      tradeDate,
      dayIndex,
      members: entry.members,
      membersComplete: Boolean(entry.cycle.members_complete),
      ztPool,
      zbPool,
      dtPool,
      marketByCode,
      prevLeaders: entry.prevLeaders,
    });
    builtItems.push(item);

    if (entry.isNewStart) {
      dbStatements.push(
        env.DB.prepare(
          `INSERT INTO theme_cycles (id, theme_name, cycle_no, start_date, start_prev_date, start_zt_count, day_index, status, last_trade_date, end_date, fade_reason, members_complete, members_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          entry.cycle.id,
          entry.cycle.theme_name,
          entry.cycle.cycle_no,
          entry.cycle.start_date,
          entry.cycle.start_prev_date,
          entry.cycle.start_zt_count,
          dayIndex,
          item.status,
          tradeDate,
          item.status === 'faded' ? tradeDate : null,
          item.fadeReason,
          entry.cycle.members_complete,
          entry.members.length,
          nowMs,
          nowMs,
        ),
      );
      // 一个周期最多 250 只成分用一条语句写入，和周期、统计、启动证据合并成一次 D1 原子批处理。
      dbStatements.push(env.DB.prepare(
        `INSERT INTO theme_cycle_members (cycle_id, code, name, base_kind, start_day_boards, origin_first_board_date, base_date, base_price)
         SELECT ?, json_extract(value, '$.code'), json_extract(value, '$.name'), json_extract(value, '$.baseKind'),
                json_extract(value, '$.startDayBoards'), json_extract(value, '$.originFirstBoardDate'),
                json_extract(value, '$.baseDate'), json_extract(value, '$.basePrice')
         FROM json_each(?)`,
      ).bind(entry.cycle.id, JSON.stringify(entry.members)));
    } else if (entry.cycle.last_trade_date <= tradeDate) {
      dbStatements.push(
        env.DB.prepare(
          `UPDATE theme_cycles
           SET day_index = ?, status = ?, last_trade_date = ?, end_date = ?, fade_reason = ?, updated_at = ?
           WHERE id = ?`,
        ).bind(
          dayIndex,
          item.status,
          tradeDate,
          item.status === 'faded' ? tradeDate : null,
          item.fadeReason,
          nowMs,
          entry.cycle.id,
        ),
      );
    }

    dbStatements.push(
      env.DB.prepare(
        `INSERT INTO theme_daily_stats (
           cycle_id, trade_date, day_index, is_start_day, status,
           zt_count, yizi_count, zb_count, dt_count,
           height_leader_json, top_gainer_json, over_40_json,
           start_multi_board_json, start_yizi_json, start_over_30yi_zt_json,
           dt_stocks_json, fade_reason, notes_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(cycle_id, trade_date) DO UPDATE SET
           day_index = excluded.day_index,
           is_start_day = excluded.is_start_day,
           status = excluded.status,
           zt_count = excluded.zt_count,
           yizi_count = excluded.yizi_count,
           zb_count = excluded.zb_count,
           dt_count = excluded.dt_count,
           height_leader_json = excluded.height_leader_json,
           top_gainer_json = excluded.top_gainer_json,
           over_40_json = excluded.over_40_json,
           start_multi_board_json = excluded.start_multi_board_json,
           start_yizi_json = excluded.start_yizi_json,
           start_over_30yi_zt_json = excluded.start_over_30yi_zt_json,
           dt_stocks_json = excluded.dt_stocks_json,
           fade_reason = excluded.fade_reason,
           notes_json = excluded.notes_json`,
      ).bind(
        entry.cycle.id,
        tradeDate,
        dayIndex,
        item.isStartDay ? 1 : 0,
        item.status,
        item.ztCount,
        item.yiziCount,
        item.zbCount,
        item.dtCount,
        item.heightLeader ? JSON.stringify(item.heightLeader) : null,
        item.topGainer ? JSON.stringify(item.topGainer) : null,
        JSON.stringify(item.over40Stocks),
        JSON.stringify(item.startMultiBoardStocks),
        JSON.stringify(item.startYiziStocks),
        JSON.stringify(item.startOver30YiZtStocks),
        JSON.stringify(item.dtStocks),
        item.fadeReason,
        JSON.stringify(item.notes),
        nowMs,
      ),
    );
  }

  const hydratedBuilt = builtItems.map((item) => withAttribution(item, themeMetaByCycle[item.cycleId]));
  const sortedTracked = R.sortThemeDailyItems(hydratedBuilt);
  const fermentedToday = sortedTracked
    .filter((item) => item.ztCount > R.REVIEW_THRESHOLDS.startZtExclusive)
    .sort(
      (a, b) =>
        b.ztCount - a.ztCount ||
        (b.kplStrength ?? -1) - (a.kplStrength ?? -1) ||
        b.yiziCount - a.yiziCount ||
        b.over40Stocks.length - a.over40Stocks.length,
    )
    .slice(0, MAX_FERMENTED_DISPLAY);

  const summary: R.DailyReviewSummary = {
    rulesVersion: R.REVIEW_RULES_VERSION,
    tradeDate,
    marketZtCount: ztPool.length,
    marketZbCount: zbRaw ? zbPool.length : null,
    marketDtCount: dtRaw ? dtPool.length : null,
    fermentedCount: fermentedToday.length,
    newStartedCount: sortedTracked.filter((x) => x.isStartDay).length,
    activeTrackedCount: sortedTracked.filter((x) => x.status === 'starting' || x.status === 'active').length,
    fadedTodayCount: sortedTracked.filter((x) => x.status === 'faded').length + cycleCapArchiveRows.length + alreadyCapArchivedCount,
    conceptCoveredZt: conceptCovered,
    conceptTotalZt: ztPool.length,
    conceptTruncated: false,
    attributionSource,
    attributionLabel,
    kplTopPlates: kplRankings.slice(0, 8),
    filteredBroadThemes: filteredBroadThemes.slice(0, 15),
    maxNewThemesPerDay: MAX_NEW_START_THEMES_PER_DAY,
    themeMetaByCycle,
  };

  const uniqueErrs = uniqueErrors(errors);
  const markdown = R.renderDailyReviewMarkdown({
    tradeDate,
    summary,
    fermentedToday,
    trackedThemes: sortedTracked,
    errors: uniqueErrs,
  });

  const runStatus: R.ReviewRunStatus = uniqueErrs.length > 0 ? 'partial' : 'ok';
  const asOf = indexQuoteTime ?? M.dailyAsOf(tradeDate);

  const saveRun = env.DB.prepare(
    `INSERT INTO daily_review_runs (trade_date, status, trigger_source, summary_json, markdown, errors_json, as_of, fetched_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(trade_date) DO UPDATE SET
       status = excluded.status,
       trigger_source = excluded.trigger_source,
       summary_json = excluded.summary_json,
       markdown = excluded.markdown,
       errors_json = excluded.errors_json,
       as_of = excluded.as_of,
       fetched_at = excluded.fetched_at,
       updated_at = excluded.updated_at`,
  )
    .bind(
      tradeDate,
      runStatus,
      options.triggerSource,
      JSON.stringify(summary),
      markdown,
      JSON.stringify(uniqueErrs),
      asOf,
      fetchedAt,
      nowMs,
      nowMs,
    );
  await env.DB.batch([...dbStatements, saveRun]);

  const saved = await loadSavedDailyReview(env, tradeDate);
  return { ok: true, tradeDate, report: saved, errors: uniqueErrs };
}

/* ------------------------------------------------------------------ */
/* HTTP 路由（需登录；/run 需 CSRF；/cycles 等全体登录成员只读共享）        */
/* ------------------------------------------------------------------ */

const pendingReviewUpgrades = new WeakMap<ReviewBindings['DB'], Map<string, ReturnType<typeof runDailyReviewJob>>>();

/** 旧日报首次读取时按新规则重算，同一 Worker 内合并同库同日的并发请求。 */
export async function loadCurrentDailyReview(env: ReviewBindings, date?: string | null): Promise<R.DailyReviewReportData | null> {
  const report = await loadSavedDailyReview(env, date);
  if (!report || report.summary.rulesVersion === R.REVIEW_RULES_VERSION) return report;
  let byDate = pendingReviewUpgrades.get(env.DB);
  if (!byDate) {
    byDate = new Map();
    pendingReviewUpgrades.set(env.DB, byDate);
  }
  let pending = byDate.get(report.tradeDate);
  if (!pending) {
    pending = runDailyReviewJob(env, { targetDate: date ? report.tradeDate : undefined, triggerSource: 'auto_catchup' });
    byDate.set(report.tradeDate, pending);
  }
  try {
    const result = await pending;
    if (result.ok && result.report) return result.report;
    return { ...report, runStatus: 'partial', errors: uniqueErrors([
      ...report.errors, '旧版报告更新失败，当前仍显示旧口径，请稍后重算', ...result.errors,
    ]) };
  } catch (err) {
    return { ...report, runStatus: 'partial', errors: uniqueErrors([
      ...report.errors, safeErrorText(err, '旧版报告更新失败，当前仍显示旧口径，请稍后重算'),
    ]) };
  } finally {
    if (byDate.get(report.tradeDate) === pending) byDate.delete(report.tradeDate);
  }
}

function reviewJson(status: number, data: unknown, meta: M.MarketMeta): Response {
  return new Response(JSON.stringify({ data, meta }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

reviewRoutes.get('/review/dates', async (c: ReviewCtx) => {
  await requireSession(c);
  const rows = await c.env.DB.prepare(
    "SELECT trade_date, status, trigger_source, fetched_at FROM daily_review_runs WHERE status IN ('ok','partial') ORDER BY trade_date DESC LIMIT 60",
  ).all<{ trade_date: string; status: string; trigger_source: string; fetched_at: string }>();

  return c.json({
    dates: rows.results.map((r) => ({
      tradeDate: r.trade_date,
      status: r.status,
      triggerSource: r.trigger_source,
      fetchedAt: r.fetched_at,
    })),
  });
});

reviewRoutes.get('/review', async (c: ReviewCtx) => {
  await requireSession(c);
  const dateRaw = c.req.query('date');
  let requestedDate: string | null = null;
  if (dateRaw !== undefined && dateRaw.trim() !== '') {
    if (!M.isValidDateOnly(dateRaw.trim())) {
      throw new ApiError(400, 'INVALID_DATE', 'date 需为 YYYY-MM-DD 的有效日期');
    }
    requestedDate = dateRaw.trim();
  }

  let report = await loadCurrentDailyReview(c.env, requestedDate);

  // 若数据库尚无任何复盘且当前在收盘后（或请求无指定日期），可按需自动补跑一次当前最新交易日
  if (!report && !requestedDate) {
    const auto = await runDailyReviewJob(c.env, { triggerSource: 'auto_catchup', requireTodayTrading: false });
    if (auto.report) report = auto.report;
    else if (!auto.ok) {
      return reviewJson(502, null, {
        source: REVIEW_SOURCE,
        asOf: null,
        fetchedAt: M.nowIso(),
        status: 'unavailable',
        errors: auto.errors,
      });
    }
  }

  if (!report) {
    return reviewJson(404, null, {
      source: 'D1 daily_review_runs',
      asOf: null,
      fetchedAt: M.nowIso(),
      status: 'unavailable',
      errors: [requestedDate ? `${requestedDate} 尚未生成盘后复盘统计，可点击「立即生成」采集该交易日` : '尚无复盘记录，请点击「立即生成」'],
    });
  }

  return reviewJson(200, report, {
    source: REVIEW_SOURCE,
    asOf: report.asOf,
    fetchedAt: report.fetchedAt,
    status: report.errors.length > 0 ? 'partial' : 'ok',
    errors: report.errors,
  });
});

reviewRoutes.get('/review.csv', async (c: ReviewCtx) => {
  await requireSession(c);
  const dateRaw = c.req.query('date');
  const requestedDate = dateRaw && M.isValidDateOnly(dateRaw.trim()) ? dateRaw.trim() : null;
  const report = await loadCurrentDailyReview(c.env, requestedDate);
  if (!report) {
    throw new ApiError(404, 'NOT_FOUND', '目标交易日尚未生成盘后复盘统计');
  }
  const csv = R.dailyReviewToCsv(report.trackedThemes);
  return new Response(csv, {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="daily-theme-review-${report.tradeDate}.csv"`,
      'cache-control': 'private, no-store',
    },
  });
});

reviewRoutes.get('/review/cycles', async (c: ReviewCtx) => {
  await requireSession(c);
  const statusFilter = (c.req.query('status') ?? 'all').trim();
  const sql =
    statusFilter === 'active'
      ? "SELECT * FROM theme_cycles WHERE status IN ('starting','active') ORDER BY day_index ASC, start_zt_count DESC"
      : statusFilter === 'faded'
        ? "SELECT * FROM theme_cycles WHERE status = 'faded' ORDER BY COALESCE(end_date, last_trade_date) DESC LIMIT 60"
        : 'SELECT * FROM theme_cycles ORDER BY last_trade_date DESC, start_zt_count DESC LIMIT 80';

  const rows = await c.env.DB.prepare(sql).all<CycleRow>();
  const meta = await loadTightenedMeta(c.env, M.chinaToday());
  return c.json({ cycles: rows.results.map((row) => cycleWithAttribution(row, meta[row.id])) });
});

reviewRoutes.get('/review/cycles/:id', async (c: ReviewCtx) => {
  await requireSession(c);
  const cycleId = c.req.param('id');
  if (!cycleId) throw new ApiError(400, 'INVALID_CYCLE', '缺少板块周期编号');
  const cycle = await c.env.DB.prepare('SELECT * FROM theme_cycles WHERE id = ?').bind(cycleId).first<CycleRow>();
  if (!cycle) throw new ApiError(404, 'NOT_FOUND', '板块周期不存在');

  const stats = await c.env.DB.prepare(
    'SELECT * FROM theme_daily_stats WHERE cycle_id = ? ORDER BY trade_date ASC',
  )
    .bind(cycleId)
    .all<DailyStatRow>();

  const runs = await c.env.DB.prepare(
    'SELECT trade_date, summary_json FROM daily_review_runs WHERE trade_date >= ? ORDER BY trade_date',
  ).bind(cycle.start_date).all<{ trade_date: string; summary_json: string }>();
  const byDate = new Map(runs.results.map((run) => [run.trade_date,
    parseJsonSafe<Partial<R.DailyReviewSummary>>(run.summary_json, {}).themeMetaByCycle?.[cycleId]]));
  const currentMeta = await loadTightenedMeta(c.env, M.chinaToday());
  const detail: R.ThemeCycleDetailData = {
    cycle: cycleWithAttribution(cycle, currentMeta[cycleId]),
    history: stats.results.map((r) => withAttribution(dailyRowToItem(r, cycle), byDate.get(r.trade_date))),
  };
  return c.json({ data: detail });
});

reviewRoutes.post('/review/run', async (c: ReviewCtx) => {
  const session = await requireSession(c, { csrf: true });
  let targetDate: string | null = null;
  try {
    const body = await readJson(c.req.raw);
    if (typeof body.date === 'string' && body.date.trim() !== '') {
      if (!M.isValidDateOnly(body.date.trim())) {
        throw new ApiError(400, 'INVALID_DATE', 'date 需为 YYYY-MM-DD 的有效日期');
      }
      if (body.date.trim() > M.chinaToday()) {
        throw new ApiError(400, 'INVALID_DATE', 'date 不能晚于今天');
      }
      targetDate = body.date.trim();
    }
  } catch (err) {
    if (err instanceof ApiError && err.code === 'JSON_REQUIRED') {
      // 允许空 body 调用直接跑最新交易日
    } else if (err instanceof ApiError) {
      throw err;
    }
  }

  const res = await runDailyReviewJob(c.env, { targetDate, triggerSource: 'manual', requireTodayTrading: false });
  await logAudit(c.env, c.req.raw, session.userId, 'review.run', 'daily_review', res.tradeDate, res.ok ? 'ok' : 'failed');

  if (!res.ok || !res.report) {
    return reviewJson(502, null, {
      source: REVIEW_SOURCE,
      asOf: null,
      fetchedAt: M.nowIso(),
      status: 'unavailable',
      errors: res.errors,
    });
  }

  return reviewJson(200, res.report, {
    source: REVIEW_SOURCE,
    asOf: res.report.asOf,
    fetchedAt: res.report.fetchedAt,
    status: res.errors.length > 0 ? 'partial' : 'ok',
    errors: res.errors,
  });
});
