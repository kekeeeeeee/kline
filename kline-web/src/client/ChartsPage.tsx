import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorMessage } from './api';
import { useLive } from './hooks';
import {
  classNames,
  fmtDateTime,
  fmtNumber,
  fmtPct,
  fmtPrice,
  fmtSigned,
  fmtSmart,
  isValidCode,
  normalizeCode,
  toneClass,
} from './format';
import type { MarketEnvelope, WatchItem, WatchlistResponse } from './types';
import {
  classifyStatus,
  metaErrors,
  normalizeCandles,
  normalizeIntraday,
  type Candle,
  type IntradayPoint,
} from './market';
import { buildIntradayOption, buildKlineOption } from './charts';
import {
  Button,
  EChart,
  EmptyState,
  ErrorState,
  Icon,
  LoadingBlock,
  MetaBar,
  Notice,
  RawData,
  useToast,
} from './ui';
import { ReplayPanel } from './ReplayPanel';

type ChartTab = 'kline' | 'intraday';
type Period = 'day' | 'week' | 'month';
type Adjust = 'qfq' | 'hfq' | 'none';

const PERIODS: Array<{ value: Period; label: string }> = [
  { value: 'day', label: '日 K' },
  { value: 'week', label: '周 K' },
  { value: 'month', label: '月 K' },
];
const ADJUSTS: Array<{ value: Adjust; label: string }> = [
  { value: 'qfq', label: '前复权' },
  { value: 'hfq', label: '后复权' },
  { value: 'none', label: '不复权' },
];

function periodLabel(period: Period): string {
  return PERIODS.find((item) => item.value === period)?.label ?? period;
}

function adjustLabel(adjust: Adjust): string {
  return ADJUSTS.find((item) => item.value === adjust)?.label ?? adjust;
}

function Metric({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: string;
  tone?: string;
  hint?: string;
}) {
  return (
    <div className="chart-metric">
      <div className="chart-metric-label">{label}</div>
      <div className={classNames('chart-metric-value', tone)}>{value}</div>
      {hint ? <div className="chart-metric-hint">{hint}</div> : null}
    </div>
  );
}

interface KlineSummary {
  lastClose: number | null;
  change: number | null;
  pct: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  amount: number | null;
}

function summarizeKline(candles: Candle[]): KlineSummary {
  if (candles.length === 0) {
    return { lastClose: null, change: null, pct: null, high: null, low: null, volume: null, amount: null };
  }
  const last = candles[candles.length - 1]!;
  const prev = candles.length > 1 ? candles[candles.length - 2]! : null;
  const change = prev ? last.close - prev.close : null;
  const pct = prev && prev.close !== 0 && change !== null ? (change / prev.close) * 100 : null;
  let high = -Infinity;
  let low = Infinity;
  let volume = 0;
  let amount = 0;
  let hasVolume = false;
  let hasAmount = false;
  for (const c of candles) {
    if (Number.isFinite(c.high)) high = Math.max(high, c.high);
    if (Number.isFinite(c.low)) low = Math.min(low, c.low);
    if (c.volume !== null) {
      volume += c.volume;
      hasVolume = true;
    }
    if (c.amount !== null) {
      amount += c.amount;
      hasAmount = true;
    }
  }
  return {
    lastClose: last.close,
    change,
    pct,
    high: Number.isFinite(high) ? high : null,
    low: Number.isFinite(low) ? low : null,
    volume: hasVolume ? volume : null,
    amount: hasAmount ? amount : null,
  };
}

interface IntradaySummary {
  lastPrice: number | null;
  change: number | null;
  pct: number | null;
  avg: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  amount: number | null;
}

function summarizeIntraday(points: IntradayPoint[], preClose: number | null): IntradaySummary {
  if (points.length === 0) {
    return { lastPrice: null, change: null, pct: null, avg: null, high: null, low: null, volume: null, amount: null };
  }
  const last = points[points.length - 1]!;
  let high = -Infinity;
  let low = Infinity;
  let volume = 0;
  let amount = 0;
  let hasVolume = false;
  let hasAmount = false;
  for (const p of points) {
    high = Math.max(high, p.price);
    low = Math.min(low, p.price);
    if (p.volume !== null) { volume += p.volume; hasVolume = true; }
    if (p.amount !== null) { amount += p.amount; hasAmount = true; }
  }
  let change: number | null = null;
  let pct: number | null = last.pct;
  if (preClose !== null && preClose > 0) {
    change = last.price - preClose;
    pct = (change / preClose) * 100;
  }
  return {
    lastPrice: last.price,
    change,
    pct,
    avg: last.avg,
    high: Number.isFinite(high) ? high : null,
    low: Number.isFinite(low) ? low : null,
    volume: hasVolume ? volume : null,
    amount: hasAmount ? amount : null,
  };
}

interface KlinePayload {
  key: string;
  envelope: MarketEnvelope;
}
interface IntradayPayload {
  key: string;
  envelope: MarketEnvelope;
}

export function ChartsPage({ query }: { query: Record<string, string> }) {
  const toast = useToast();
  const queryCode = normalizeCode(query.code || '');
  const initialCode = isValidCode(queryCode) ? queryCode : '600519.SH';

  const [codeInput, setCodeInput] = useState(initialCode);
  const [activeCode, setActiveCode] = useState(initialCode);
  const [selectedName, setSelectedName] = useState(isValidCode(queryCode) ? (query.name || '') : '');
  const [tab, setTab] = useState<ChartTab>('kline');
  const [period, setPeriod] = useState<Period>('day');
  const [adjust, setAdjust] = useState<Adjust>('qfq');
  const [formError, setFormError] = useState('');

  // Follow browser back/forward changes to the hash-provided stock.
  useEffect(() => {
    if (isValidCode(queryCode) && queryCode !== activeCode) {
      setCodeInput(queryCode);
      setActiveCode(queryCode);
      setSelectedName(query.name || '');
      setFormError('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryCode, query.name]);

  const watchLive = useLive<WatchlistResponse>((signal) => api<WatchlistResponse>('/api/watchlist', { signal }), []);
  const watchItems = watchLive.data?.items ?? [];

  const klineKey = `${activeCode}|${period}|${adjust}`;
  const klineLive = useLive<KlinePayload>(
    async (signal) => ({
      key: klineKey,
      envelope: await api<MarketEnvelope>(`/api/market/kline?code=${encodeURIComponent(activeCode)}&period=${period}&adjust=${adjust}`, { signal }),
    }),
    [activeCode, period, adjust, tab],
    { enabled: tab === 'kline', pollMs: 20_000 },
  );

  const intradayKey = activeCode;
  const intradayLive = useLive<IntradayPayload>(
    async (signal) => ({
      key: intradayKey,
      envelope: await api<MarketEnvelope>(`/api/market/intraday?code=${encodeURIComponent(activeCode)}`, { signal }),
    }),
    [activeCode, tab],
    { enabled: tab === 'intraday', pollMs: 15_000 },
  );

  const klineEnvelope = klineLive.data && klineLive.data.key === klineKey ? klineLive.data.envelope : null;
  const intradayEnvelope = intradayLive.data && intradayLive.data.key === intradayKey ? intradayLive.data.envelope : null;
  const klineRaw = klineEnvelope?.data;
  const intradayRaw = intradayEnvelope?.data;
  const klineResult = useMemo(() => normalizeCandles(klineRaw), [klineRaw]);
  const intradayResult = useMemo(() => normalizeIntraday(intradayRaw), [intradayRaw]);

  const watchName = watchItems.find((item) => item.code === activeCode)?.name ?? '';
  const displayName = selectedName || watchName || (tab === 'intraday' && intradayResult.code === activeCode ? intradayResult.name : '') || '';
  const klineSourceName = displayName || (klineEnvelope ? '' : '');

  const klineSummary = useMemo(() => summarizeKline(klineResult.candles), [klineResult]);
  const intradaySummary = useMemo(() => summarizeIntraday(intradayResult.points, intradayResult.preClose), [intradayResult]);

  const klineOption = useMemo(
    () => (tab === 'kline' && klineResult.candles.length > 0 ? buildKlineOption(klineResult.candles, klineSourceName) : null),
    [tab, klineResult, klineSourceName],
  );
  const intradayOption = useMemo(
    () => (tab === 'intraday' && intradayResult.points.length > 0 ? buildIntradayOption(intradayResult.points, intradayResult.preClose, displayName) : null),
    [tab, intradayResult, displayName],
  );

  const writeHash = (code: string, name: string) => {
    const params = new URLSearchParams({ code });
    if (name) params.set('name', name);
    try {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/chart?${params.toString()}`);
    } catch {
      // History might be unavailable in an embedded webview; the page still works in memory.
    }
  };

  const applyCode = (rawCode: string, name = '') => {
    const code = normalizeCode(rawCode);
    if (!isValidCode(code)) return;
    setFormError('');
    setCodeInput(code);
    setSelectedName(name);
    if (code !== activeCode) setActiveCode(code);
    writeHash(code, name);
    if (code === activeCode) {
      if (tab === 'kline') klineLive.refresh();
      else intradayLive.refresh();
    }
  };

  const submitCode = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const code = normalizeCode(codeInput);
    if (!isValidCode(code)) {
      setFormError('请输入有效代码：6 位数字加 .SH / .SZ / .BJ，例如 600519.SH、000001.SZ');
      return;
    }
    const name = code === activeCode ? selectedName : (watchItems.find((item) => item.code === code)?.name ?? '');
    if (formError) setFormError('');
    applyCode(code, name);
  };

  const pickFromWatch = (item: WatchItem) => {
    applyCode(item.code, item.name);
    toast(`已切换到 ${item.name}（${item.code}）`, 'info');
  };

  /* -------------------------------------------------------------- */

  const activeLive = tab === 'kline' ? klineLive : intradayLive;
  const activeEnvelope = tab === 'kline' ? klineEnvelope : intradayEnvelope;
  const activeRaw = tab === 'kline' ? klineRaw : intradayRaw;
  const activeMeta = activeEnvelope?.meta;
  const activeStatus = classifyStatus(activeMeta?.status);
  const hasActiveData = activeEnvelope !== null;
  const isInitialLoading = !hasActiveData && activeLive.loading && !activeLive.error;
  const isFetchError = !hasActiveData && Boolean(activeLive.error);
  const isBadMeta = Boolean(activeMeta && activeStatus.tone === 'bad');

  const rawIsEmpty = (raw: unknown): boolean => {
    if (raw === null || raw === undefined) return true;
    if (Array.isArray(raw)) return raw.length === 0;
    if (typeof raw === 'object') return Object.keys(raw as object).length === 0;
    return false;
  };

  const tabDescription = tab === 'kline'
    ? `${periodLabel(period)} · ${adjustLabel(adjust)}${displayName ? ` · ${displayName}` : ''}`
    : `分时走势${displayName ? ` · ${displayName}` : ''}`;

  return (
    <div className="page-body">
      <section className="card chart-controls" aria-label="行情查询条件">
        <div className="chart-controls-top">
          <div className="chart-tabs" role="tablist" aria-label="图表类型">
            <button type="button" role="tab" aria-selected={tab === 'kline'} className={tab === 'kline' ? 'active' : ''} onClick={() => setTab('kline')}>
              <Icon name="chart" size={16} />K 线
            </button>
            <button type="button" role="tab" aria-selected={tab === 'intraday'} className={tab === 'intraday' ? 'active' : ''} onClick={() => setTab('intraday')}>
              <Icon name="clock" size={16} />分时
            </button>
          </div>
          <form className="chart-code-form" onSubmit={submitCode} noValidate>
            <label htmlFor="chart-code" className="sr-only">证券代码</label>
            <div className="input-wrap chart-code-wrap">
              <span className="input-leading"><Icon name="search" size={16} /></span>
              <input
                id="chart-code"
                value={codeInput}
                onChange={(event) => { setCodeInput(normalizeCode(event.target.value)); if (formError) setFormError(''); }}
                placeholder="输入证券代码，如 600519.SH"
                maxLength={10}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                aria-invalid={Boolean(formError)}
              />
            </div>
            <Button type="submit" variant="primary" icon="play">打开看盘</Button>
          </form>
        </div>

        {tab === 'kline' ? (
          <div className="chart-params">
            <div className="seg-field">
              <span className="seg-label">周期</span>
              <div className="segmented" role="group" aria-label="K 线周期">
                {PERIODS.map((item) => (
                  <button
                    type="button"
                    key={item.value}
                    className={period === item.value ? 'active' : ''}
                    aria-pressed={period === item.value}
                    onClick={() => setPeriod(item.value)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="seg-field">
              <span className="seg-label">复权</span>
              <div className="segmented" role="group" aria-label="复权方式">
                {ADJUSTS.map((item) => (
                  <button
                    type="button"
                    key={item.value}
                    className={adjust === item.value ? 'active' : ''}
                    aria-pressed={adjust === item.value}
                    onClick={() => setAdjust(item.value)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <span className="chart-param-note">切换条件后立即重新获取</span>
          </div>
        ) : (
          <div className="chart-params">
            <span className="chart-param-note">分时走势由后端 /api/market/intraday 返回；均价线与昨收虚线取决于接口是否提供对应字段。</span>
          </div>
        )}

        {watchItems.length > 0 ? (
          <div className="quick-picks" aria-label="自选快捷切换">
            <span className="quick-picks-label">自选</span>
            <div className="quick-picks-list">
              {watchItems.map((item) => (
                <button
                  type="button"
                  key={item.code}
                  className={classNames('quick-pick', item.code === activeCode && 'active')}
                  onClick={() => pickFromWatch(item)}
                  title={item.code}
                >
                  {item.name || item.code}
                  <small>{item.code}</small>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {formError ? <div className="form-error-line" role="alert"><Icon name="alert" size={14} />{formError}</div> : null}
      </section>

      {isFetchError ? (
        <div className="card">
          <ErrorState error={activeLive.error} title={tab === 'kline' ? 'K 线加载失败' : '分时数据加载失败'} onRetry={activeLive.refresh} />
        </div>
      ) : isInitialLoading ? (
        <div className="card chart-card">
          <div className="chart-head">
            <LoadingBlock rows={1} label="正在加载图表…" />
          </div>
          <div className="chart-loading"><LoadingBlock label="正在加载图表数据…" rows={5} /></div>
        </div>
      ) : hasActiveData ? (
        <>
          {activeLive.error ? (
            <Notice
              tone="warn"
              title="刷新失败，当前展示上一次成功获取的数据"
              action={<Button size="sm" variant="ghost" icon="refresh" onClick={activeLive.refresh}>重试</Button>}
            >
              {errorMessage(activeLive.error)}
            </Notice>
          ) : null}
          {isBadMeta ? (
            <Notice tone="error" title="后端报告行情数据异常，以下图表可能不完整">
              状态：{String(activeMeta?.status)}。请结合数据源与数据时间判断。
            </Notice>
          ) : null}

          <section className="card chart-card" aria-labelledby="chart-title">
            <div className="chart-head">
              <div className="chart-head-main">
                <div className="chart-title-line">
                  <h2 id="chart-title">{displayName || activeCode}</h2>
                  <span className="code-raw">{activeCode}</span>
                </div>
                <div className="chart-subline">
                  <span>{tabDescription}</span>
                  <span className="chart-subline-sep" aria-hidden="true" />
                  <span className={classNames('freshness', activeLive.refreshing && 'is-refreshing')}>
                    <span className="freshness-dot" />
                    {activeLive.refreshing ? '刷新中…' : activeLive.updatedAt ? `已刷新 ${fmtDateTime(activeLive.updatedAt)}` : '等待刷新'}
                  </span>
                </div>
              </div>
              <div className="chart-head-actions">
                <span className="auto-refresh-note">
                  <Icon name="clock" size={13} />{tab === 'kline' ? '20s' : '15s'} · 仅页面可见时轮询
                </span>
                <Button size="sm" icon="refresh" loading={activeLive.refreshing} onClick={activeLive.refresh}>刷新</Button>
              </div>
            </div>

            {tab === 'kline' ? (
              klineResult.candles.length > 0 && klineOption ? (
                <>
                  <EChart option={klineOption} height="clamp(400px, 58vh, 600px)" ariaLabel={`${displayName || activeCode} ${periodLabel(period)} K 线图`} />
                  <div className="chart-metrics">
                    <Metric label="最新收盘" value={fmtPrice(klineSummary.lastClose)} tone={toneClass(klineSummary.pct)} hint={`区间末根 · ${klineResult.candles[klineResult.candles.length - 1]?.label ?? ''}`} />
                    <Metric label="涨跌额" value={fmtSigned(klineSummary.change)} tone={toneClass(klineSummary.change)} hint="最后两根收盘价之差" />
                    <Metric label="涨跌幅" value={fmtPct(klineSummary.pct)} tone={toneClass(klineSummary.pct)} hint="按前一根收盘价计算" />
                    <Metric label="区间最高" value={fmtPrice(klineSummary.high)} tone="tone-up" hint={`共 ${klineResult.candles.length} 根 K 线`} />
                    <Metric label="区间最低" value={fmtPrice(klineSummary.low)} tone="tone-down" hint={`共 ${klineResult.candles.length} 根 K 线`} />
                    <Metric label="成交量合计" value={klineSummary.volume === null ? '—' : fmtSmart(klineSummary.volume)} hint="单位以数据源为准" />
                    <Metric label="成交额合计" value={klineSummary.amount === null ? '—' : fmtSmart(klineSummary.amount)} hint="单位以数据源为准" />
                  </div>
                  <div className="chart-footnote">
                    <Icon name="info" size={13} />
                    <span>MA5 / MA10 / MA20 由返回的收盘价计算；拖动底部滑块或滚轮可缩放区间。{klineResult.skipped > 0 ? ` 已忽略 ${klineResult.skipped} 条无法解析的 K 线记录（共 ${klineResult.totalRows} 条）。` : ''}</span>
                  </div>
                  {period !== 'day' ? (
                    <div className="chart-footnote">
                      <Icon name="info" size={13} />
                      <span>{periodLabel(period)}由后端用腾讯复权日 K 聚合：首开末收、区间最高/最低，成交量/额求和，换手率不累加；首个和当前未结束周期可能不完整，涨跌额相对上一同口径周期计算。</span>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="chart-empty">
                  <EmptyState
                    icon="chart"
                    title={rawIsEmpty(klineRaw) ? 'K 线数据为空' : 'K 线字段未识别'}
                    description={
                      rawIsEmpty(klineRaw)
                        ? '后端返回的 data 为空，暂无该证券在该周期下的 K 线数据。可以切换周期或复权方式后重试。'
                        : `已收到 ${klineResult.totalRows} 条记录，但没有解析出完整的时间与 OHLC 字段。请展开下方原始 JSON 核对。`
                    }
                    action={<Button size="sm" icon="refresh" onClick={activeLive.refresh}>重新获取</Button>}
                  />
                </div>
              )
            ) : intradayResult.points.length > 0 && intradayOption ? (
              <>
                <EChart option={intradayOption} height="clamp(390px, 56vh, 580px)" ariaLabel={`${displayName || activeCode} 分时走势图`} />
                <div className="chart-metrics">
                  <Metric label="最新价" value={fmtPrice(intradaySummary.lastPrice)} tone={toneClass(intradaySummary.pct)} hint={intradayResult.points[intradayResult.points.length - 1]?.label ?? ''} />
                  <Metric label="涨跌额" value={fmtSigned(intradaySummary.change)} tone={toneClass(intradaySummary.change)} hint={intradayResult.preClose !== null ? `昨收 ${fmtPrice(intradayResult.preClose)}` : '接口未返回昨收'} />
                  <Metric label="涨跌幅" value={fmtPct(intradaySummary.pct)} tone={toneClass(intradaySummary.pct)} hint={intradayResult.preClose !== null ? '按昨收计算' : '取值自接口分时涨跌幅'} />
                  <Metric label="分时均价" value={fmtPrice(intradaySummary.avg)} tone="tone-gold" hint="末笔均价" />
                  <Metric label="盘中最高" value={fmtPrice(intradaySummary.high)} tone="tone-up" hint="返回分时点中的最高价" />
                  <Metric label="盘中最低" value={fmtPrice(intradaySummary.low)} tone="tone-down" hint="返回分时点中的最低价" />
                  <Metric label="成交量合计" value={intradaySummary.volume === null ? '—' : fmtSmart(intradaySummary.volume)} hint="单位以数据源为准" />
                  <Metric label="成交额合计" value={intradaySummary.amount === null ? '—' : fmtSmart(intradaySummary.amount)} hint="单位以数据源为准" />
                </div>
                <div className="chart-footnote">
                  <Icon name="info" size={13} />
                  <span>
                    红涨绿跌按昨收判断，虚线为昨收{intradayResult.preClose === null ? '（本次未返回，故未绘制）' : ''}；均价线仅在接口返回均价字段时显示。
                    {intradayResult.skipped > 0 ? ` 已忽略 ${intradayResult.skipped} 条无法解析的分时点（共 ${intradayResult.totalRows} 条）。` : ''}
                  </span>
                </div>
              </>
            ) : (
              <div className="chart-empty">
                <EmptyState
                  icon="clock"
                  title={rawIsEmpty(intradayRaw) ? '分时数据为空' : '分时字段未识别'}
                  description={
                    rawIsEmpty(intradayRaw)
                      ? '后端返回的 data 为空，当前没有可展示的分时走势。非交易时段或数据源未覆盖时可能出现这种情况。'
                      : `已收到 ${intradayResult.totalRows} 条记录，但没有解析出时间与价格字段。请展开下方原始 JSON 核对。`
                  }
                  action={<Button size="sm" icon="refresh" onClick={activeLive.refresh}>重新获取</Button>}
                />
              </div>
            )}

            {activeMeta ? <MetaBar meta={activeMeta} /> : <MetaBar meta={undefined} />}
            <RawData data={activeRaw} title={tab === 'kline' ? 'K 线原始数据（data）' : '分时原始数据（data）'} defaultOpen={tab === 'kline' ? klineResult.candles.length === 0 : intradayResult.points.length === 0} />
          </section>
        </>
      ) : null}
      {tab === 'intraday' ? <ReplayPanel code={activeCode} name={displayName || selectedName} /> : null}
    </div>
  );
}
