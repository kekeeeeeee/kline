import { useMemo } from 'react';
import { api, errorMessage } from './api';
import { useLive } from './hooks';
import {
  classNames,
  fmtDateTime,
  fmtNumber,
  fmtPct,
  fmtSigned,
  fmtSmart,
  fmtGenericNumber,
  toneClass,
  toneOf,
} from './format';
import type { MarketEnvelope } from './types';
import {
  classifyStatus,
  columnLabel,
  metaErrors,
  shapeOverview,
  type Breadth,
  type Quote,
} from './market';
import { Button, EmptyState, ErrorState, Icon, LoadingBlock, MetaBar, Notice, RawData } from './ui';
import { extractOverviewExtras } from './overviewModel';
import { EmotionCyclePanel } from './EmotionCyclePanel';

function metricDisplay(key: string, value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'number') {
    if (/amount|turnover|marketcap|market_cap|市值|成交额|volume|成交量/i.test(key) && Math.abs(value) >= 1e4) return fmtSmart(value, 2);
    return Number.isInteger(value) ? value.toLocaleString('zh-CN') : fmtGenericNumber(value);
  }
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function IndexCard({ quote }: { quote: Quote }) {
  const tone = quote.pct !== null ? toneOf(quote.pct) : 'flat';
  const title = quote.name || quote.code || '未命名指数';
  const hasOhlc = quote.open !== null || quote.high !== null || quote.low !== null || quote.preClose !== null;
  return (
    <article className={classNames('index-card', `tone-edge-${tone}`)}>
      <div className="index-head">
        <div className="index-id">
          <h3>{title}</h3>
          {quote.code ? <span className="code-raw">{quote.code}</span> : null}
        </div>
        <span className={classNames('index-move-icon', `tone-bg-${tone}`)} aria-hidden="true">
          <Icon name="arrowUpRight" size={14} className={tone === 'down' ? 'flip-y' : undefined} />
        </span>
      </div>
      <div className={classNames('index-price', toneClass(quote.pct))}>{fmtNumber(quote.price, 2)}</div>
      <div className="index-change">
        <span className={classNames('num', toneClass(quote.pct))}>{fmtSigned(quote.change)}</span>
        <span className={classNames('index-pct', toneClass(quote.pct))}>{fmtPct(quote.pct)}</span>
      </div>
      {hasOhlc ? (
        <dl className="index-ohlc">
          {quote.open !== null ? <div><dt>今开</dt><dd>{fmtNumber(quote.open, 2)}</dd></div> : null}
          {quote.high !== null ? <div><dt>最高</dt><dd className="tone-up">{fmtNumber(quote.high, 2)}</dd></div> : null}
          {quote.low !== null ? <div><dt>最低</dt><dd className="tone-down">{fmtNumber(quote.low, 2)}</dd></div> : null}
          {quote.preClose !== null ? <div><dt>昨收</dt><dd>{fmtNumber(quote.preClose, 2)}</dd></div> : null}
          {quote.open === null && quote.high === null && quote.low === null && quote.preClose !== null ? <div><dt>昨收</dt><dd>{fmtNumber(quote.preClose, 2)}</dd></div> : null}
        </dl>
      ) : null}
    </article>
  );
}

function BreadthSection({ breadth }: { breadth: Breadth }) {
  const up = breadth.up;
  const down = breadth.down;
  const flat = breadth.flat;
  const hasBar = up !== null || down !== null || flat !== null;
  const total = (up ?? 0) + (down ?? 0) + (flat ?? 0);
  const hasLimits = breadth.limitUp !== null || breadth.limitDown !== null;
  if (!hasBar && !hasLimits) return null;
  const pctOf = (value: number | null) => (value !== null && total > 0 ? (value / total) * 100 : 0);
  return (
    <section className="card breadth-card" aria-labelledby="breadth-title">
      <div className="card-head">
        <div>
          <div className="eyebrow">MARKET BREADTH</div>
          <h2 className="card-title" id="breadth-title">涨跌分布</h2>
        </div>
        <span className="card-note">由后端概览数据提供</span>
      </div>
      {hasBar ? (
        <>
          <div className="breadth-numbers">
            <div className="breadth-num tone-up">
              <span className="breadth-num-label"><i className="dot dot-up" />上涨</span>
              <strong>{up === null ? '—' : fmtSigned(up, 0).replace(/^\+/, '')}</strong>
            </div>
            <div className="breadth-num tone-flat">
              <span className="breadth-num-label"><i className="dot dot-flat" />平盘</span>
              <strong>{flat === null ? '—' : flat.toLocaleString('zh-CN')}</strong>
            </div>
            <div className="breadth-num tone-down">
              <span className="breadth-num-label"><i className="dot dot-down" />下跌</span>
              <strong>{down === null ? '—' : fmtSigned(down, 0).replace(/^-/, '')}</strong>
            </div>
          </div>
          {total > 0 ? (
            <>
              <div className="breadth-bar" role="img" aria-label={`上涨 ${up ?? 0} 家，平盘 ${flat ?? 0} 家，下跌 ${down ?? 0} 家`}>
                {up !== null && up > 0 ? <span className="breadth-seg seg-up" style={{ width: `${pctOf(up)}%` }} /> : null}
                {flat !== null && flat > 0 ? <span className="breadth-seg seg-flat" style={{ width: `${pctOf(flat)}%` }} /> : null}
                {down !== null && down > 0 ? <span className="breadth-seg seg-down" style={{ width: `${pctOf(down)}%` }} /> : null}
              </div>
              <div className="breadth-foot">
                {up !== null ? <span className="tone-up">上涨占比 {pctOf(up).toFixed(1)}%</span> : <span />}
                {down !== null ? <span className="tone-down">下跌占比 {pctOf(down).toFixed(1)}%</span> : <span />}
              </div>
            </>
          ) : null}
        </>
      ) : null}
      {hasLimits ? (
        <div className="limit-row">
          {breadth.limitUp !== null ? (
            <div className="limit-chip limit-up"><span>涨停</span><strong>{fmtGenericNumber(breadth.limitUp)}</strong></div>
          ) : null}
          {breadth.limitDown !== null ? (
            <div className="limit-chip limit-down"><span>跌停</span><strong>{fmtGenericNumber(breadth.limitDown)}</strong></div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function OverviewPage() {
  const live = useLive<MarketEnvelope>(
    (signal) => api<MarketEnvelope>('/api/market/overview', { signal }),
    [],
    { pollMs: 30_000 },
  );

  const envelope = live.data;
  const raw = envelope?.data;
  const meta = envelope?.meta;
  const status = classifyStatus(meta?.status);
  const errors = metaErrors(meta);
  const shape = useMemo(() => shapeOverview(raw), [raw]);
  const extras = useMemo(() => extractOverviewExtras(raw), [raw]);
  const hasRawObject = raw !== null && raw !== undefined && !(typeof raw === 'object' && Object.keys(raw as object).length === 0);
  const hasShape = shape.indices.length > 0 || shape.scalars.length > 0 || shape.breadth.up !== null || shape.breadth.down !== null || shape.breadth.flat !== null || shape.breadth.limitUp !== null || shape.breadth.limitDown !== null;
  const isBadStatus = Boolean(meta && status.tone === 'bad');
  const hasData = Boolean(envelope && hasRawObject);

  const refreshButton = (
    <Button icon="refresh" variant="secondary" size="sm" loading={live.refreshing} onClick={live.refresh}>刷新</Button>
  );

  if (live.loading && !envelope) {
    return (
      <div className="page-body">
        <div className="page-toolbar"><div className="page-toolbar-copy"><span className="skeleton skeleton-line" style={{ width: 180, height: 14 }} /></div></div>
        <div className="index-grid">
          {[0, 1, 2, 3].map((i) => <div className="index-card skeleton-card" key={i}><LoadingBlock rows={2} /></div>)}
        </div>
        <div className="overview-grid">
          <div className="card skeleton-card"><LoadingBlock rows={4} /></div>
          <div className="card skeleton-card"><LoadingBlock rows={4} /></div>
        </div>
      </div>
    );
  }

  if (live.error && !envelope) {
    return (
      <div className="page-body">
        <div className="page-toolbar"><div className="page-toolbar-copy" /><div className="page-toolbar-actions">{refreshButton}</div></div>
        <div className="card"><ErrorState error={live.error} title="市场概览加载失败" onRetry={live.refresh} /></div>
      </div>
    );
  }

  if (!hasData) {
    return (
      <div className="page-body">
        <div className="page-toolbar">
          <div className="page-toolbar-copy"><span className="muted">后端尚未返回可展示的概览数据。</span></div>
          <div className="page-toolbar-actions">{refreshButton}</div>
        </div>
        {live.error ? <Notice tone="warn" title="刷新失败">{errorMessage(live.error)}</Notice> : null}
        <div className="card">
          <EmptyState
            icon="overview"
            title={isBadStatus || errors.length > 0 ? '市场概览数据获取异常' : '暂无市场概览数据'}
            description={
              isBadStatus || errors.length > 0
                ? '后端报告数据状态异常。请查看下方元信息与错误详情，稍后重试。'
                : '接口已成功返回，但 data 中没有可展示的内容。下方保留完整响应，便于核对字段。'
            }
            action={refreshButton}
          />
        </div>
        <MetaBar meta={meta} />
        <RawData data={envelope} title="完整响应（data 与 meta）" defaultOpen />
      </div>
    );
  }

  return (
    <div className="page-body">
      <div className="page-toolbar">
        <div className="page-toolbar-copy">
          <span className={classNames('freshness', live.refreshing && 'is-refreshing')}>
            <span className="freshness-dot" />
            {live.refreshing ? '正在刷新…' : live.updatedAt ? `已刷新 ${fmtDateTime(live.updatedAt)}` : '尚未刷新'}
          </span>
          <span className="page-toolbar-sep" aria-hidden="true" />
          <span className="muted small">页面可见时每 30 秒静默刷新，后台标签页暂停</span>
        </div>
        <div className="page-toolbar-actions">{refreshButton}</div>
      </div>

      {live.error ? (
        <Notice
          tone="warn"
          title="刷新失败，当前展示上一次成功获取的数据"
          action={<Button size="sm" variant="ghost" icon="refresh" onClick={live.refresh}>重试</Button>}
        >
          {errorMessage(live.error)}
        </Notice>
      ) : null}
      {String(meta?.status || '').toLowerCase() === 'partial' ? (
        <Notice tone="warn" title="部分数据不可用：以下只展示本次成功取得的字段">
          {errors.length ? errors.join('；') : '可点击页面上的重试。缺失的源不会用其他时点的值替代；指标依赖缺失字段时仍显示 —。'}
        </Notice>
      ) : null}
      {isBadStatus ? (
        <Notice tone="error" title="后端报告数据异常，以下内容可能不完整">
          状态：{String(meta?.status)}。请以数据源为准，谨慎参考。
        </Notice>
      ) : null}

      {shape.indices.length > 0 ? (
        <section aria-labelledby="indices-title">
          <div className="section-heading">
            <div>
              <div className="eyebrow">INDICES</div>
              <h2 id="indices-title">指数概览</h2>
            </div>
            <span className="section-note">共识别 {shape.indices.length} 个指数</span>
          </div>
          <div className="index-grid">
            {shape.indices.map((quote, i) => <IndexCard quote={quote} key={`${quote.code || quote.name}-${i}`} />)}
          </div>
        </section>
      ) : null}

      <EmotionCyclePanel extras={extras} />

      {(shape.breadth.up !== null || shape.breadth.down !== null || shape.breadth.flat !== null || shape.breadth.limitUp !== null || shape.breadth.limitDown !== null || shape.scalars.length > 0) ? (
        <div className="overview-grid">
          <BreadthSection breadth={shape.breadth} />
          {shape.scalars.length > 0 ? (
            <section className="card metrics-card" aria-labelledby="overview-metrics-title">
              <div className="card-head">
                <div>
                  <div className="eyebrow">KEY METRICS</div>
                  <h2 className="card-title" id="overview-metrics-title">关键指标</h2>
                </div>
                <span className="card-note">字段原样呈现 · {shape.scalars.length} 项</span>
              </div>
              <div className="metric-grid">
                {shape.scalars.map(({ key, value }) => {
                  const display = metricDisplay(key, value);
                  return (
                    <div className="metric-tile" key={key} title={typeof value === 'string' || typeof value === 'number' ? String(value) : undefined}>
                      <div className="metric-label">{columnLabel(key)}</div>
                      <div className="metric-value">{display}</div>
                      <div className="metric-key">{key}</div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {!hasShape ? (
        <div className="card">
          <EmptyState
            icon="info"
            title="已收到数据，但未识别出指数、涨跌家数或指标字段"
            description="已自动尝试常见字段名，仍无法归类。下方原始 JSON 保留了完整字段，可据此扩展展示。"
          />
        </div>
      ) : null}

      <MetaBar meta={meta} />
      <RawData data={raw} title="概览原始数据（data）" defaultOpen={!hasShape} />
    </div>
  );
}
