import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from './api';
import { EChart, EmptyState, ErrorState, Icon, LoadingBlock, MetaBar, Notice, Button } from './ui';
import { buildIntradayOption } from './charts';
import { normalizeIntraday, type IntradayPoint } from './market';
import { fmtDateTime, fmtPrice, fmtPct, classNames } from './format';
import { replayPoints } from '../shared/market';
import type { MarketEnvelope, MarketMeta } from './types';

type DateList = { code: string; dates: string[]; count: number };
type StoredIntraday = {
  code?: string; name?: string; date?: string; prevClose?: number | null;
  points?: IntradayPoint[]; collectedAt?: string | null; origin?: string;
};

const SPEEDS = [0.5, 1, 2, 5] as const;

/**
 * 分时回放严格只使用 Durable Object SQLite 中的已采集快照。
 * 不把当前实时数据混入历史区间，不插入不存在的分钟点。
 */
export function ReplayPanel({ code, name }: { code: string; name?: string }) {
  const [dates, setDates] = useState<DateList | null>(null);
  const [dateMeta, setDateMeta] = useState<MarketMeta | null>(null);
  const [datesError, setDatesError] = useState<unknown>(null);
  const [datesLoading, setDatesLoading] = useState(true);
  const [selectedDate, setSelectedDate] = useState('');
  const [envelope, setEnvelope] = useState<MarketEnvelope<StoredIntraday> | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);

  // 刷新已采集日期。只读已存日期，不触发生成新快照。
  const loadDates = async () => {
    setDatesLoading(true); setDatesError(null);
    try {
      const res = await api<MarketEnvelope<DateList>>(`/api/market/replay/dates?code=${encodeURIComponent(code)}`);
      if (!res.data) throw new Error(res.meta?.errors?.join('；') || '没有取得已采集日期');
      setDates(res.data); setDateMeta(res.meta || null);
      setSelectedDate((current) => res.data!.dates.includes(current) ? current : (res.data!.dates[0] || ''));
    } catch (err) { setDatesError(err); }
    finally { setDatesLoading(false); }
  };

  useEffect(() => { setDates(null); setSelectedDate(''); setEnvelope(null); setLoadError(null); setPlaying(false); setCursor(0); void loadDates(); }, [code]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadSnapshot = async (date: string) => {
    if (!date) return;
    setLoading(true); setLoadError(null); setEnvelope(null); setPlaying(false); setCursor(0);
    try {
      const res = await api<MarketEnvelope<StoredIntraday>>(`/api/market/replay?code=${encodeURIComponent(code)}&date=${encodeURIComponent(date)}`);
      if (!res.data) throw new Error(res.meta?.errors?.join('；') || '没有该日期的已采集分时');
      setEnvelope(res); setCursor(Math.min(1, Array.isArray(res.data.points) ? res.data.points.length : 0));
    } catch (err) { setLoadError(err); }
    finally { setLoading(false); }
  };

  useEffect(() => { if (selectedDate) void loadSnapshot(selectedDate); }, [selectedDate, code]); // eslint-disable-line react-hooks/exhaustive-deps

  const stored = envelope?.data;
  const normalized = useMemo(() => normalizeIntraday(stored), [stored]);
  const points = normalized.points;
  const total = points.length;
  const visible = useMemo(() => replayPoints(points, cursor), [points, cursor]);
  const option = useMemo(() => (visible.length ? buildIntradayOption(visible, normalized.preClose, name || normalized.name || code) : null), [visible, normalized.preClose, normalized.name, name, code]);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setCursor((prev) => Math.min(total, prev + 1)), Math.max(40, Math.round(400 / speed)));
    return () => window.clearInterval(timer);
  }, [playing, speed, total]);
  useEffect(() => { if (playing && cursor >= total && total > 0) setPlaying(false); }, [playing, cursor, total]);

  const current = cursor > 0 ? points[cursor - 1] : undefined;
  const startPlayback = () => { if (cursor >= total) setCursor(0); setPlaying(true); };
  const originMetaText = envelope?.meta?.fetchedAt ? `取得时间 ${fmtDateTime(envelope.meta.fetchedAt)}` : '';
  const sourceLabel = envelope?.meta?.source || '已采集快照';

  return (
    <section className="card replay-card" aria-labelledby="replay-title">
      <div className="card-head">
        <div>
          <div className="eyebrow">RECORDED INTRADAY · 只读回放</div>
          <h2 className="card-title" id="replay-title">已采集分时回放</h2>
        </div>
        <Button size="sm" variant="ghost" icon="refresh" loading={datesLoading} onClick={() => void loadDates()}>刷新日期</Button>
      </div>
      <p className="muted small">
        回放区间仅来自本系统已将分时存入 Durable Object 的交易日，不会为历史日期实时抓取或补造。当前展示仅代表采集时看到的分钟轨迹，不包含历史逐笔和当时盘口；集合竞价时段不包含在连续分时内。倍速仅控制回放速度，不是行情刷新频率。
      </p>

      {datesError ? (
        <Notice tone="warn" title="无法读取已采集日期">
          {errorMessage(datesError)}
          {dateMeta?.errors?.length ? `（${dateMeta.errors.join('；')}）` : ''}
        </Notice>
      ) : null}

      {datesLoading && !dates ? <LoadingBlock label="正在读取已采集日期…" rows={2} /> : null}
      {dates && dates.dates.length === 0 ? (
        <EmptyState
          icon="clock"
          title="还没有可回放的分时"
          description="先在上方的实时分时页查看该标的，系统随后才会保存真实快照。请勿把未采集的日期当成完整历史。"
          action={datesLoading ? undefined : <Button size="sm" variant="secondary" icon="refresh" onClick={() => void loadDates()}>重新读取</Button>}
        />
      ) : null}

      {dates && dates.dates.length > 0 ? (
        <>
          <div className="replay-toolbar">
            <label htmlFor="replay-date">已采集交易日</label>
            <select id="replay-date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} aria-label="已采集分时交易日">
              {dates.dates.map((date) => <option key={date} value={date}>{date}</option>)}
            </select>
            <span className="muted small">共 {dates.dates.length} 个已保存日期 · 最多保留 45 天</span>
          </div>

          {loading ? <LoadingBlock label="正在读取已采集分时快照…" rows={4} /> : null}
          {loadError ? (
            <ErrorState error={loadError} title="该日期没有可回放快照" onRetry={() => void loadSnapshot(selectedDate)} />
          ) : null}
          {!loading && !loadError && envelope && stored ? (
            <>
              <Notice tone="warn" title={`采集回放 · ${normalized.name || name || code} · ${selectedDate}`}>
                数据源 {sourceLabel}{originMetaText ? ` · ${originMetaText}` : ''}。只播放已采集的 {total} 个分时点；缺失时间不会补齐，不推断未发生的成交，也不是投资建议。
              </Notice>
              {total === 0 ? (
                <EmptyState icon="chart" title="这份快照没有可解析的分时点" description="原始内容可在下方技术信息查看，系统不会生成模拟曲线。" />
              ) : (
                <>
                  {option ? <EChart option={option} height="clamp(310px, 42vh, 450px)" ariaLabel={`${normalized.name || name || code} ${selectedDate} 已采集分时回放图，显示前 ${visible.length} 个点`} /> : null}
                  <div className="replay-controls">
                    <div className="replay-buttons" role="group" aria-label="回放控制">
                      <Button size="sm" variant="secondary" icon="play" onClick={() => { setPlaying(false); setCursor(Math.max(0, cursor - 1)); }} disabled={cursor <= 0} aria-label="上一点">上一点</Button>
                      {playing ? (
                        <Button size="sm" variant="primary" icon="pause" onClick={() => setPlaying(false)}>暂停回放</Button>
                      ) : (
                        <Button size="sm" variant="primary" icon="play" onClick={startPlayback} disabled={total === 0}>开始回放</Button>
                      )}
                      <Button size="sm" variant="secondary" icon="play" onClick={() => { setPlaying(false); setCursor(Math.min(total, cursor + 1)); }} disabled={cursor >= total} aria-label="下一点">下一点</Button>
                      <Button size="sm" variant="ghost" icon="refresh" onClick={() => { setPlaying(false); setCursor(0); }} disabled={cursor === 0}>回到开盘</Button>
                    </div>
                    <div className="replay-speed" role="group" aria-label="回放倍速">
                      {SPEEDS.map((value) => (
                        <button type="button" key={value} value={value} aria-pressed={speed === value} className={classNames('quick-pill', speed === value && 'active')} onClick={() => setSpeed(value)}>{value}×</button>
                      ))}
                    </div>
                  </div>
                  <label className="replay-scrub">
                    <span>回放进度 {cursor} / {total}</span>
                    <input type="range" min={0} max={total} step={1} value={cursor} onChange={(event) => { setPlaying(false); setCursor(Number(event.target.value)); }} aria-label="选择回放进度" />
                  </label>
                  <div className="replay-readout" aria-live="polite">
                    {current ? (
                      <>
                        <span><small>已播至</small><strong>{current.label}</strong></span>
                        <span><small>价格</small><strong>{fmtPrice(current.price)}</strong></span>
                        <span><small>相对昨收</small><strong className={classNames((current.pct ?? 0) > 0 ? 'tone-up' : (current.pct ?? 0) < 0 ? 'tone-down' : '')}>{fmtPct(current.pct)}</strong></span>
                        <span><small>累计成交量（手）</small><strong>{current.volume === null ? '—' : current.volume.toLocaleString('zh-CN')}</strong></span>
                      </>
                    ) : <span><small>等待开始</small><strong>请按“开始回放”</strong></span>}
                  </div>
                  <p className="muted small replay-note">
                    {normalized.skipped > 0 ? `源快照有 ${normalized.skipped} 条无效点被忽略，曲线可能存在时间缺口。` : '图线只连接已保存的采样点；未保存的分钟不会补造，也不能把图线理解为逐分钟连续成交。'} 回放速度共有 0.5×、1×、2×、5×；结束时自动暂停。
                  </p>
                </>
              )}
              <details className="replay-source"><summary>技术信息与数据来源</summary><MetaBar meta={envelope.meta} /><pre className="json-block">{JSON.stringify({ code, tradeDate: selectedDate, origin: envelope.data.origin, collectedAt: envelope.data.collectedAt, points: total, prevClose: envelope.data.prevClose }, null, 2)}</pre></details>
            </>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
