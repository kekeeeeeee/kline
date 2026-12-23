import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowDownUp,
  Eraser,
  Minus,
  Pause,
  Play,
  Plus,
  RefreshCw,
  SkipBack,
  SkipForward,
  Sparkles,
  Star,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { api, errorMessage } from '../api';
import { useLive } from '../hooks';
import {
  classNames,
  fmtDateTime,
  fmtPct,
  fmtPrice,
  fmtSigned,
  fmtSmart,
  isValidCode,
  normalizeCode,
  toneClass,
} from '../format';
import {
  mergeWatchlistNames,
  normalizeCandles,
  normalizeIntraday,
  normalizeQuotes,
  watchlistCodes,
  type IntradayPoint,
  type Quote,
} from '../market';
import { replayPoints } from '../../shared/market';
import type { MarketEnvelope, WatchItem, WatchlistResponse } from '../types';
import {
  IntradayProChart,
  KLineProChart,
  type DrawTool,
  type MainIndicator,
  type SubIndicator,
} from '../components/KLineProChart';
import { OrderBookPanel } from '../components/OrderBookPanel';
import { QuickNoteDrawer } from '../components/QuickNoteDrawer';
import { Badge, Btn, ConfirmModal, EmptyBox, ErrorBox, InlineAlert, Spinner, useToast } from '../components/TerminalPrimitives';

import { StockFunds } from './FlowsPage';
type ChartMode = 'intraday' | 'day' | 'week' | 'month' | 'replay';
type Adjust = 'qfq' | 'hfq' | 'none';
type SortMode = 'custom' | 'pctDesc' | 'pctAsc';

const MAIN_INDICATORS: Array<{ id: MainIndicator; label: string }> = [
  { id: 'MA', label: 'MA' },
  { id: 'EMA', label: 'EMA' },
  { id: 'BOLL', label: 'BOLL' },
  { id: 'NONE', label: '无主图' },
];

const SUB_INDICATORS: Array<{ id: SubIndicator; label: string }> = [
  { id: 'VOL', label: 'VOL' },
  { id: 'MACD', label: 'MACD' },
  { id: 'KDJ', label: 'KDJ' },
  { id: 'RSI', label: 'RSI' },
  { id: 'WR', label: 'WR' },
];

const REPLAY_SPEEDS = [0.5, 1, 2, 5] as const;

/** 支持输入 6 位纯数字自动补全沪/深/北交易所后缀。 */
export function smartNormalizeCode(raw: string): string {
  const s = normalizeCode(raw);
  if (isValidCode(s)) return s;
  if (/^\d{6}$/.test(s)) {
    if (/^(6|5|900)/.test(s)) return `${s}.SH`;
    if (/^(4|8|92)/.test(s)) return `${s}.BJ`;
    return `${s}.SZ`;
  }
  return s;
}

/** 嵌入式分时回放视图（只读 DO SQLite 真实采集快照，不补造缺失分钟）。 */
function InlineReplayView({ code, name }: { code: string; name?: string }) {
  const [dates, setDates] = useState<string[]>([]);
  const [datesLoading, setDatesLoading] = useState(true);
  const [datesError, setDatesError] = useState<unknown>(null);
  const [selectedDate, setSelectedDate] = useState('');
  const [envelope, setEnvelope] = useState<MarketEnvelope<{ points?: IntradayPoint[]; prevClose?: number | null; name?: string; coverage?: { actual: number; expected: number; gaps: string[] } }> | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof REPLAY_SPEEDS)[number]>(1);

  const loadDates = async () => {
    setDatesLoading(true);
    setDatesError(null);
    try {
      const res = await api<MarketEnvelope<{ dates: string[] }>>(`/api/market/replay/dates?code=${encodeURIComponent(code)}`);
      const list = Array.isArray(res.data?.dates) ? res.data.dates : [];
      setDates(list);
      setSelectedDate((cur) => (list.includes(cur) ? cur : list[0] || ''));
    } catch (err) {
      setDatesError(err);
    } finally {
      setDatesLoading(false);
    }
  };

  useEffect(() => {
    setDates([]);
    setSelectedDate('');
    setEnvelope(null);
    setPlaying(false);
    setCursor(0);
    void loadDates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  useEffect(() => {
    if (!selectedDate) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setPlaying(false);
    setCursor(0);
    void api<MarketEnvelope<{ points?: IntradayPoint[]; prevClose?: number | null; name?: string }>>(
      `/api/market/replay?code=${encodeURIComponent(code)}&date=${encodeURIComponent(selectedDate)}`,
    )
      .then((res) => {
        if (cancelled) return;
        setEnvelope(res);
        const len = Array.isArray(res.data?.points) ? res.data.points.length : 0;
        setCursor(Math.min(1, len));
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [code, selectedDate]);

  const normalized = useMemo(() => normalizeIntraday(envelope?.data), [envelope]);
  const total = normalized.points.length;
  const visible = useMemo(() => replayPoints(normalized.points, cursor), [normalized.points, cursor]);
  const current = cursor > 0 ? normalized.points[cursor - 1] : undefined;

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setCursor((prev) => Math.min(total, prev + 1));
    }, Math.max(40, Math.round(400 / speed)));
    return () => window.clearInterval(timer);
  }, [playing, speed, total]);

  useEffect(() => {
    if (playing && total > 0 && cursor >= total) setPlaying(false);
  }, [playing, cursor, total]);

  if (datesLoading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-terminal-muted">
        <Spinner />正在读取已采集交易日…
      </div>
    );
  }
  if (datesError) return <ErrorBox error={datesError} title="无法读取已采集日期" onRetry={() => void loadDates()} />;
  if (dates.length === 0) {
    return (
      <EmptyBox
        title="该标的暂无可回放分时快照"
        description="在交易时段切换到“分时”查看该标的后，后端 Durable Object 会自动采集并保留最多 45 个交易日的真实分时。"
        action={<Btn size="sm" onClick={() => void loadDates()}><RefreshCw size={12} />刷新日期</Btn>}
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-terminal-border bg-terminal-panel px-3 py-1.5 text-[12px]">
        <div className="flex items-center gap-2">
          <span className="text-terminal-muted">回放交易日</span>
          <select
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            aria-label="已采集分时交易日"
            className="t-input !py-0.5 text-[12px]"
          >
            {dates.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <span className="text-[11px] text-terminal-muted">仅播放已保存真实采样点，不补造缺失分钟</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Btn size="xs" onClick={() => { setPlaying(false); setCursor(Math.max(0, cursor - 1)); }} disabled={cursor <= 0} aria-label="上一点">
            <SkipBack size={11} />
          </Btn>
          <Btn
            size="xs"
            variant="primary"
            onClick={() => {
              if (!playing && cursor >= total) setCursor(0);
              setPlaying((p) => !p);
            }}
            disabled={total === 0}
          >
            {playing ? <><Pause size={11} />暂停</> : <><Play size={11} />回放</>}
          </Btn>
          <Btn size="xs" onClick={() => { setPlaying(false); setCursor(Math.min(total, cursor + 1)); }} disabled={cursor >= total} aria-label="下一点">
            <SkipForward size={11} />
          </Btn>
          <div className="ml-1 flex items-center rounded border border-terminal-border overflow-hidden">
            {REPLAY_SPEEDS.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => setSpeed(sp)}
                className={classNames(
                  'px-1.5 py-0.5 text-[11px] num cursor-pointer transition-colors',
                  speed === sp ? 'bg-accent text-white' : 'bg-terminal-panel-2 text-terminal-muted hover:text-terminal-text',
                )}
              >
                {sp}×
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-0">
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-terminal-muted"><Spinner />正在加载快照…</div>
        ) : loadError ? (
          <ErrorBox error={loadError} title="读取回放快照失败" />
        ) : total === 0 ? (
          <EmptyBox title="该日快照没有可解析的分时点" />
        ) : (
          <IntradayProChart points={visible} preClose={normalized.preClose} title={`${name || code} ${selectedDate}`} />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-terminal-border bg-terminal-panel px-3 py-1.5 text-[11px]">
        <span className="num text-terminal-muted">进度 {cursor}/{total}</span>
        {!loading && !loadError && envelope?.data?.coverage && <span className="num text-terminal-muted" title={envelope.data.coverage.gaps.join('、')}>
          全天覆盖 {envelope.data.coverage.actual}/{envelope.data.coverage.expected} 分钟 · 缺口 {envelope.data.coverage.gaps.length} 段
        </span>}
        <input
          type="range"
          min={0}
          max={total}
          step={1}
          value={cursor}
          onChange={(e) => { setPlaying(false); setCursor(Number(e.target.value)); }}
          aria-label="选择回放进度"
          className="flex-1 min-w-[140px] accent-accent"
        />
        {current ? (
          <div className="flex items-center gap-3 num">
            <span className="text-terminal-text-2">{current.label}</span>
            <span className="font-semibold text-terminal-text">{fmtPrice(current.price)}</span>
            <span className={toneClass(current.pct)}>{fmtPct(current.pct)}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 旗舰三栏同屏实时看盘台（左：自选行情；中：KLineChart 专业主副图；右：五档盘口 + 盘中复盘速记）。
 */
export function TerminalPage({ query }: { query: Record<string, string> }) {
  const toast = useToast();
  const queryCode = smartNormalizeCode(query.code || '');
  const initialCode = isValidCode(queryCode) ? queryCode : '600519.SH';

  const [activeCode, setActiveCode] = useState(initialCode);
  const [activeName, setActiveName] = useState(isValidCode(queryCode) ? query.name || '' : '贵州茅台');
  const [mode, setMode] = useState<ChartMode>('day');
  const [showFunds, setShowFunds] = useState(false);
  const [adjust, setAdjust] = useState<Adjust>('qfq');
  const [mainInd, setMainInd] = useState<MainIndicator>('MA');
  const [subInd, setSubInd] = useState<SubIndicator>('VOL');
  const [drawRequest, setDrawRequest] = useState<{ tool: DrawTool; seq: number } | null>(null);
  const [clearDrawSeq, setClearDrawSeq] = useState(0);
  const [sortMode, setSortMode] = useState<SortMode>('custom');

  // 添加自选表单状态
  const [showAddForm, setShowAddForm] = useState(false);
  const [addCode, setAddCode] = useState('');
  const [addName, setAddName] = useState('');
  const [addPending, setAddPending] = useState(false);
  const [addError, setAddError] = useState('');
  const [removeTarget, setRemoveTarget] = useState<WatchItem | null>(null);
  const [removing, setRemoving] = useState(false);

  // 跟随 URL Hash 参数切换标的
  useEffect(() => {
    if (isValidCode(queryCode) && queryCode !== activeCode) {
      setActiveCode(queryCode);
      if (query.name) setActiveName(query.name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryCode, query.name]);

  // 1. 拉取自选列表
  const watchLive = useLive<WatchlistResponse>((signal) => api<WatchlistResponse>('/api/watchlist', { signal }), []);
  const watchItems = watchLive.data?.items ?? [];

  // 2. 合并自选股 + 当前正在查看标的，一次性拉取实时报价和五档盘口（每 15 秒刷新）
  const quoteCodesParam = useMemo(() => {
    const base = watchlistCodes(watchItems);
    const set = new Set(base ? base.split(',') : []);
    if (isValidCode(activeCode)) set.add(activeCode);
    return Array.from(set).join(',');
  }, [watchItems, activeCode]);

  const quotesLive = useLive<MarketEnvelope>(
    (signal) => api<MarketEnvelope>(`/api/market/quotes?codes=${encodeURIComponent(quoteCodesParam)}`, { signal }),
    [quoteCodesParam],
    { enabled: Boolean(quoteCodesParam), pollMs: 15_000 },
  );

  const allQuotes = useMemo(() => {
    return mergeWatchlistNames(normalizeQuotes(quotesLive.data?.data), watchItems);
  }, [quotesLive.data, watchItems]);

  const quoteMap = useMemo(() => {
    const map = new Map<string, Quote>();
    for (const q of allQuotes) {
      if (q.code) map.set(q.code, q);
    }
    return map;
  }, [allQuotes]);

  const activeQuote = quoteMap.get(activeCode) ?? null;
  const displayName = activeQuote?.name || activeName || activeCode;
  const isWatched = watchItems.some((item) => item.code === activeCode);

  const watchRows = useMemo(() => {
    const list = watchItems.map((item, idx) => ({
      item,
      idx,
      quote: quoteMap.get(item.code) ?? null,
    }));
    if (sortMode === 'pctDesc') {
      list.sort((a, b) => (b.quote?.pct ?? -999) - (a.quote?.pct ?? -999));
    } else if (sortMode === 'pctAsc') {
      list.sort((a, b) => (a.quote?.pct ?? 999) - (b.quote?.pct ?? 999));
    }
    return list;
  }, [watchItems, quoteMap, sortMode]);

  // 键盘上下方向键快速切换自选股（不在输入框内时生效）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || watchRows.length === 0) return;
      const curIdx = watchRows.findIndex((r) => r.item.code === activeCode);
      if (curIdx === -1 && e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveCode(watchRows[0]!.item.code);
        setActiveName(watchRows[0]!.item.name);
        return;
      }
      if (curIdx >= 0) {
        e.preventDefault();
        const nextIdx = e.key === 'ArrowDown' ? (curIdx + 1) % watchRows.length : (curIdx - 1 + watchRows.length) % watchRows.length;
        const target = watchRows[nextIdx]!;
        setActiveCode(target.item.code);
        setActiveName(target.quote?.name || target.item.name);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [watchRows, activeCode]);

  // 3. 拉取 K 线数据（日/周/月）
  const isKlineMode = mode === 'day' || mode === 'week' || mode === 'month';
  const klineLive = useLive<MarketEnvelope>(
    (signal) =>
      api<MarketEnvelope>(
        `/api/market/kline?code=${encodeURIComponent(activeCode)}&period=${isKlineMode ? mode : 'day'}&adjust=${adjust}&limit=240`,
        { signal },
      ),
    [activeCode, mode, adjust],
    { enabled: isKlineMode, pollMs: 30_000 },
  );

  // 4. 拉取分时数据
  const intradayLive = useLive<MarketEnvelope>(
    (signal) => api<MarketEnvelope>(`/api/market/intraday?code=${encodeURIComponent(activeCode)}`, { signal }),
    [activeCode, mode],
    { enabled: mode === 'intraday', pollMs: 15_000 },
  );

  const candlesResult = useMemo(() => normalizeCandles(klineLive.data?.data), [klineLive.data]);
  const intradayResult = useMemo(() => normalizeIntraday(intradayLive.data?.data), [intradayLive.data]);

  const handleAddWatch = async (e: FormEvent) => {
    e.preventDefault();
    if (addPending) return;
    setAddError('');
    const normalized = smartNormalizeCode(addCode);
    if (!isValidCode(normalized)) {
      setAddError('请输入 6 位代码（如 600519 或 600519.SH）');
      return;
    }
    const cleanName = addName.trim() || normalized;
    if (watchItems.some((item) => item.code === normalized)) {
      setAddError('该标的已在自选中');
      return;
    }
    setAddPending(true);
    try {
      await api('/api/watchlist', { method: 'POST', body: { code: normalized, name: cleanName } });
      setAddCode('');
      setAddName('');
      setShowAddForm(false);
      setActiveCode(normalized);
      setActiveName(cleanName);
      toast(`已加入自选 ${normalized}`, 'success');
      watchLive.refresh();
    } catch (err) {
      setAddError(errorMessage(err));
    } finally {
      setAddPending(false);
    }
  };

  const toggleStarCurrent = async () => {
    if (isWatched) {
      setRemoveTarget({ code: activeCode, name: displayName });
      return;
    }
    try {
      await api('/api/watchlist', { method: 'POST', body: { code: activeCode, name: displayName.slice(0, 40) } });
      toast(`已收藏 ${displayName}`, 'success');
      watchLive.refresh();
    } catch (err) {
      toast(`加入自选失败：${errorMessage(err)}`, 'error');
    }
  };

  const confirmRemove = async () => {
    if (!removeTarget || removing) return;
    setRemoving(true);
    try {
      await api(`/api/watchlist/${encodeURIComponent(removeTarget.code)}`, { method: 'DELETE' });
      toast(`已移除自选 ${removeTarget.name || removeTarget.code}`, 'success');
      setRemoveTarget(null);
      watchLive.refresh();
    } catch (err) {
      toast(`移除失败：${errorMessage(err)}`, 'error');
    } finally {
      setRemoving(false);
    }
  };

  const refreshAll = () => {
    watchLive.refresh();
    quotesLive.refresh();
    if (isKlineMode) klineLive.refresh();
    if (mode === 'intraday') intradayLive.refresh();
  };

  return (
    <div className="flex h-[calc(100vh-44px)] min-h-[600px] flex-col lg:flex-row overflow-hidden bg-terminal-bg">
      {/* ==================== 左栏：自选股实时盯盘列表 ==================== */}
      <aside className="flex w-full lg:w-[252px] shrink-0 flex-col border-b lg:border-b-0 lg:border-r border-terminal-border bg-terminal-panel max-h-[220px] lg:max-h-none">
        <div className="flex items-center justify-between border-b border-terminal-border px-3 py-2 bg-terminal-panel-2/60">
          <div className="flex items-center gap-1.5">
            <Star size={13} className="text-gold" />
            <span className="text-[12px] font-semibold">自选盯盘</span>
            <span className="num text-[11px] text-terminal-muted">({watchItems.length})</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setSortMode((m) => (m === 'custom' ? 'pctDesc' : m === 'pctDesc' ? 'pctAsc' : 'custom'))}
              title="切换排序（自选/涨幅降序/涨幅升序）"
              className="rounded p-1 text-terminal-muted hover:bg-terminal-panel-3 hover:text-terminal-text cursor-pointer"
            >
              <ArrowDownUp size={13} />
            </button>
            <button
              type="button"
              onClick={() => { setShowAddForm((v) => !v); setAddError(''); }}
              title="添加自选股"
              className="rounded p-1 text-terminal-muted hover:bg-terminal-panel-3 hover:text-terminal-text cursor-pointer"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        {showAddForm ? (
          <form onSubmit={(e) => void handleAddWatch(e)} className="border-b border-terminal-border bg-terminal-panel-2/40 p-2.5 space-y-1.5">
            <input
              type="text"
              value={addCode}
              onChange={(e) => setAddCode(e.target.value)}
              placeholder="代码，如 600519 或 300750.SZ"
              className="t-input w-full !py-1 text-[12px] num"
              autoFocus
            />
            <div className="flex gap-1.5">
              <input
                type="text"
                value={addName}
                onChange={(e) => setAddName(e.target.value)}
                placeholder="名称（可选）"
                className="t-input flex-1 min-w-0 !py-1 text-[12px]"
              />
              <Btn type="submit" size="xs" variant="primary" loading={addPending}>添加</Btn>
            </div>
            {addError ? <div className="text-[11px] text-up">{addError}</div> : null}
          </form>
        ) : null}

        {/* 表头 */}
        <div className="grid grid-cols-[1fr_62px_62px] border-b border-terminal-border/70 px-3 py-1 text-[11px] text-terminal-muted">
          <span>名称 / 代码</span>
          <span className="text-right">最新价</span>
          <span className="text-right">
            {sortMode === 'pctDesc' ? '涨幅↓' : sortMode === 'pctAsc' ? '涨幅↑' : '涨跌幅'}
          </span>
        </div>

        {/* 列表 */}
        <div className="flex-1 overflow-y-auto divide-y divide-terminal-border/40">
          {watchLive.loading && watchItems.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-terminal-muted">
              <Spinner />加载自选…
            </div>
          ) : watchRows.length === 0 ? (
            <div className="p-4 text-center text-[12px] text-terminal-muted space-y-2">
              <p>暂无自选标的</p>
              <Btn size="xs" variant="secondary" onClick={() => setShowAddForm(true)}>
                <Plus size={12} />添加第一只自选
              </Btn>
            </div>
          ) : (
            watchRows.map(({ item, quote }) => {
              const selected = item.code === activeCode;
              const pct = quote?.pct ?? null;
              return (
                <div
                  key={item.code}
                  onClick={() => {
                    setActiveCode(item.code);
                    setActiveName(quote?.name || item.name);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setActiveCode(item.code);
                      setActiveName(quote?.name || item.name);
                    }
                  }}
                  className={classNames(
                    'group grid grid-cols-[1fr_62px_62px] items-center px-3 py-1.5 cursor-pointer transition-colors border-l-2',
                    selected
                      ? 'bg-accent/12 border-l-accent'
                      : 'border-l-transparent hover:bg-terminal-panel-2/70',
                  )}
                >
                  <div className="min-w-0 pr-1">
                    <div className="flex items-center gap-1">
                      <span className="truncate text-[12px] font-medium text-terminal-text">{quote?.name || item.name}</span>
                      <button
                        type="button"
                        aria-label={`移除自选 ${item.name || item.code}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setRemoveTarget(item);
                        }}
                        className="opacity-0 group-hover:opacity-100 text-terminal-muted hover:text-up transition-opacity cursor-pointer"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                    <div className="num text-[10px] text-terminal-muted">{item.code}</div>
                  </div>
                  <div className={classNames('text-right num text-[12px] font-medium', toneClass(pct))}>
                    {quote?.price != null ? fmtPrice(quote.price) : '—'}
                  </div>
                  <div className="text-right">
                    <span
                      className={classNames(
                        'inline-block min-w-[54px] rounded-xs px-1 py-0.5 text-right num text-[11px] font-medium',
                        pct === null
                          ? 'text-terminal-muted'
                          : pct > 0
                            ? 'bg-up-soft text-up'
                            : pct < 0
                              ? 'bg-down-soft text-down'
                              : 'bg-terminal-panel-2 text-terminal-muted',
                      )}
                    >
                      {fmtPct(pct)}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="border-t border-terminal-border px-3 py-1.5 text-[10px] text-terminal-muted flex items-center justify-between">
          <span>↑/↓ 键盘切股</span>
          <span className={quotesLive.data?.meta?.cacheStatus === 'stale' ? 'text-gold' : ''}>
            {quotesLive.data?.meta?.cacheStatus === 'stale' && '数据延迟 · '}
            {quotesLive.data?.meta?.fetchedAt ? fmtDateTime(quotesLive.data.meta.fetchedAt) : '等待刷新'}
          </span>
        </div>
      </aside>

      {/* ==================== 中栏：主图与工具条 ==================== */}
      <section className="flex flex-1 min-w-0 flex-col bg-terminal-bg overflow-hidden">
        {/* 个股核心行情顶条 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-terminal-border bg-terminal-panel px-4 py-2">
          <div className="flex items-baseline gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <h2 className="text-[16px] font-bold text-terminal-text tracking-tight">{displayName}</h2>
              <span className="num rounded bg-terminal-panel-2 border border-terminal-border px-1.5 py-0.5 text-[11px] text-terminal-text-2">
                {activeCode}
              </span>
            </div>
            <div className={classNames('num text-[20px] font-bold leading-none', toneClass(activeQuote?.pct ?? activeQuote?.change))}>
              {fmtPrice(activeQuote?.price)}
            </div>
            <div className="flex items-center gap-2 num text-[12px]">
              <span className={toneClass(activeQuote?.change)}>{fmtSigned(activeQuote?.change)}</span>
              <span className={classNames('font-semibold', toneClass(activeQuote?.pct))}>{fmtPct(activeQuote?.pct)}</span>
            </div>
            <div className="hidden xl:flex items-center gap-3 pl-2 border-l border-terminal-border text-[11px] text-terminal-muted num">
              <span>开 <strong className="text-terminal-text">{fmtPrice(activeQuote?.open)}</strong></span>
              <span>高 <strong className="tone-up">{fmtPrice(activeQuote?.high)}</strong></span>
              <span>低 <strong className="tone-down">{fmtPrice(activeQuote?.low)}</strong></span>
              <span>额 <strong className="text-terminal-text">{fmtSmart(activeQuote?.amount)}</strong></span>
              <span>换手 <strong className="text-terminal-text">{fmtPct(activeQuote?.turnoverRate, 2, false)}</strong></span>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Btn size="xs" variant={isWatched ? 'secondary' : 'primary'} onClick={() => void toggleStarCurrent()}>
              <Star size={12} className={isWatched ? 'fill-gold text-gold' : ''} />
              {isWatched ? '已自选' : '加自选'}
            </Btn>
            <a
              href={`#/reports?code=${encodeURIComponent(activeCode)}&name=${encodeURIComponent(displayName)}`}
              className="inline-flex h-6 items-center gap-1 rounded border border-terminal-border bg-terminal-panel-2 px-2 text-[11px] font-medium text-terminal-text-2 hover:bg-terminal-panel-3 hover:text-terminal-text"
            >
              <Sparkles size={11} className="text-gold" />AI 研报
            </a>
            <Btn size="xs" variant="ghost" onClick={refreshAll} loading={klineLive.refreshing || intradayLive.refreshing || quotesLive.refreshing} aria-label="刷新行情">
              <RefreshCw size={12} />
            </Btn>
          </div>
        </div>

        {/* 周期、复权、指标与画线工具栏 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-terminal-border bg-terminal-panel-2/40 px-3 py-1.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-1">
            {/* 周期切换 */}
            <div className="flex items-center rounded border border-terminal-border bg-terminal-panel overflow-hidden">
              {(
                [
                  { id: 'intraday', label: '分时' },
                  { id: 'day', label: '日K' },
                  { id: 'week', label: '周K' },
                  { id: 'month', label: '月K' },
                  { id: 'replay', label: '回放' },
                ] as Array<{ id: ChartMode; label: string }>
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setMode(item.id)}
                  className={classNames(
                    'px-2.5 py-1 font-medium cursor-pointer transition-colors',
                    mode === item.id ? 'bg-accent text-white' : 'text-terminal-text-2 hover:bg-terminal-panel-2 hover:text-terminal-text',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {isKlineMode ? (
              <>
                {/* 复权方式 */}
                <div className="ml-1 flex items-center rounded border border-terminal-border bg-terminal-panel overflow-hidden">
                  {(
                    [
                      { id: 'qfq', label: '前复权' },
                      { id: 'hfq', label: '后复权' },
                      { id: 'none', label: '不复权' },
                    ] as Array<{ id: Adjust; label: string }>
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setAdjust(item.id)}
                      className={classNames(
                        'px-2 py-1 cursor-pointer transition-colors',
                        adjust === item.id ? 'bg-terminal-panel-3 text-terminal-text font-medium' : 'text-terminal-muted hover:text-terminal-text',
                      )}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {/* 主图指标 */}
                <div className="ml-1 flex items-center gap-0.5 rounded border border-terminal-border bg-terminal-panel px-1 py-0.5">
                  <span className="px-1 text-terminal-muted">主图</span>
                  {MAIN_INDICATORS.map((ind) => (
                    <button
                      key={ind.id}
                      type="button"
                      onClick={() => setMainInd(ind.id)}
                      className={classNames(
                        'rounded-xs px-1.5 py-0.5 cursor-pointer transition-colors',
                        mainInd === ind.id ? 'bg-accent/20 text-[#7ea4ff] font-medium' : 'text-terminal-muted hover:text-terminal-text',
                      )}
                    >
                      {ind.label}
                    </button>
                  ))}
                </div>

                {/* 副图指标 */}
                <div className="flex items-center gap-0.5 rounded border border-terminal-border bg-terminal-panel px-1 py-0.5">
                  <span className="px-1 text-terminal-muted">副图</span>
                  {SUB_INDICATORS.map((ind) => (
                    <button
                      key={ind.id}
                      type="button"
                      onClick={() => setSubInd(ind.id)}
                      className={classNames(
                        'rounded-xs px-1.5 py-0.5 cursor-pointer transition-colors',
                        subInd === ind.id ? 'bg-accent/20 text-[#7ea4ff] font-medium' : 'text-terminal-muted hover:text-terminal-text',
                      )}
                    >
                      {ind.label}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
          </div>

          {/* 专业画线工具 */}
          {isKlineMode ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setDrawRequest((prev) => ({ tool: 'straightLine', seq: (prev?.seq ?? 0) + 1 }))}
                className="inline-flex items-center gap-1 rounded border border-terminal-border bg-terminal-panel px-2 py-0.5 text-terminal-text-2 hover:bg-terminal-panel-2 hover:text-terminal-text cursor-pointer"
                title="绘制趋势线（在图上点击两点）"
              >
                <TrendingUp size={11} />趋势线
              </button>
              <button
                type="button"
                onClick={() => setDrawRequest((prev) => ({ tool: 'horizontalRayLine', seq: (prev?.seq ?? 0) + 1 }))}
                className="inline-flex items-center gap-1 rounded border border-terminal-border bg-terminal-panel px-2 py-0.5 text-terminal-text-2 hover:bg-terminal-panel-2 hover:text-terminal-text cursor-pointer"
                title="绘制水平支撑/压力线"
              >
                <Minus size={11} />水平线
              </button>
              <button
                type="button"
                onClick={() => setDrawRequest((prev) => ({ tool: 'fibonacciLine', seq: (prev?.seq ?? 0) + 1 }))}
                className="inline-flex items-center gap-1 rounded border border-terminal-border bg-terminal-panel px-2 py-0.5 text-terminal-text-2 hover:bg-terminal-panel-2 hover:text-terminal-text cursor-pointer"
                title="绘制黄金分割线"
              >
                黄金分割
              </button>
              <button
                type="button"
                onClick={() => setClearDrawSeq((n) => n + 1)}
                className="inline-flex items-center gap-1 rounded border border-terminal-border bg-terminal-panel px-1.5 py-0.5 text-terminal-muted hover:text-up cursor-pointer"
                title="清除所有画线"
              >
                <Eraser size={11} />
              </button>
            </div>
          ) : null}
        </div>

        {/* 仅在确实异常时显示的紧凑提示条 */}
        {(isKlineMode && klineLive.error && klineLive.data) || (mode === 'intraday' && intradayLive.error && intradayLive.data) ? (
          <div className="px-3 pt-2">
            <InlineAlert tone="warn" title="行情刷新失败，当前保留上一次成功快照">
              {errorMessage(isKlineMode ? klineLive.error : intradayLive.error)}
            </InlineAlert>
          </div>
        ) : null}

        {/* 主图表画布 */}
        <div className="flex-1 min-h-0 relative">
          {mode === 'replay' ? (
            <InlineReplayView code={activeCode} name={displayName} />
          ) : isKlineMode ? (
            klineLive.loading && !klineLive.data ? (
              <div className="flex h-full items-center justify-center gap-2 text-terminal-muted">
                <Spinner />正在加载 {activeCode} K 线…
              </div>
            ) : klineLive.error && !klineLive.data ? (
              <ErrorBox error={klineLive.error} title="K 线加载失败" onRetry={klineLive.refresh} />
            ) : candlesResult.candles.length === 0 ? (
              <EmptyBox title="暂无可展示的 K 线数据" description="请核对证券代码是否正确，或稍后重试。" />
            ) : (
              <KLineProChart
                code={activeCode}
                period={mode}
                candles={candlesResult.candles}
                mainIndicator={mainInd}
                subIndicator={subInd}
                drawRequest={drawRequest}
                clearDrawSeq={clearDrawSeq}
              />
            )
          ) : intradayLive.loading && !intradayLive.data ? (
            <div className="flex h-full items-center justify-center gap-2 text-terminal-muted">
              <Spinner />正在加载 {activeCode} 分时…
            </div>
          ) : intradayLive.error && !intradayLive.data ? (
            <ErrorBox error={intradayLive.error} title="分时数据加载失败" onRetry={intradayLive.refresh} />
          ) : intradayResult.points.length === 0 ? (
            <EmptyBox title="暂无分时走势点" description="非交易时段或数据源暂不可用时分时为空，可切换至日 K 或回放。" />
          ) : (
            <IntradayProChart
              points={intradayResult.points}
              preClose={intradayResult.preClose ?? activeQuote?.preClose ?? null}
              title={`${displayName} (${activeCode})`}
            />
          )}
        </div>

        {/* 底部极简状态条 */}
        <div className="flex items-center justify-between border-t border-terminal-border bg-terminal-panel px-3 py-1 text-[11px] text-terminal-muted">
          <div className="flex items-center gap-2">
            <span>{isKlineMode ? `共 ${candlesResult.candles.length} 根 K 线 · 滚轮缩放 / 拖拽平移` : mode === 'intraday' ? `分时 ${intradayResult.points.length} 点` : '只读分时回放'}</span>
            {(mode === 'week' || mode === 'month') ? <Badge tone="neutral">由真实复权日 K 聚合</Badge> : null}
          </div>
          <span className="num">
            {klineLive.data?.meta?.source || intradayLive.data?.meta?.source || quotesLive.data?.meta?.source || '实时行情源'}
          </span>
        </div>
      </section>

      {/* ==================== 右栏：五档盘口 + 个股复盘速记 ==================== */}
      <aside className="hidden xl:flex w-[276px] shrink-0 flex-col border-l border-terminal-border bg-terminal-panel overflow-y-auto">
        <div className="flex gap-1 p-2">
          <Btn size="xs" variant={showFunds ? 'secondary' : 'primary'} onClick={() => setShowFunds(false)}>盘口</Btn>
          <Btn size="xs" variant={showFunds ? 'primary' : 'secondary'} onClick={() => setShowFunds(true)}>资金</Btn>
        </div>
        {showFunds ? <StockFunds key={activeCode} code={activeCode}/> : <OrderBookPanel quote={activeQuote} />}
        <QuickNoteDrawer code={activeCode} name={displayName} />
      </aside>

      <ConfirmModal
        open={Boolean(removeTarget)}
        title="移除自选"
        danger
        loading={removing}
        confirmLabel="移除"
        onCancel={() => { if (!removing) setRemoveTarget(null); }}
        onConfirm={() => void confirmRemove()}
        message={
          <p>
            确定将 <strong className="text-terminal-text">{removeTarget?.name || removeTarget?.code}</strong>（{removeTarget?.code}）移出自选列表？笔记与报告不会受影响。
          </p>
        }
      />
    </div>
  );
}
