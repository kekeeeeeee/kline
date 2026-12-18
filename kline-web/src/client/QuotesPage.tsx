import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorMessage } from './api';
import { useLive } from './hooks';
import {
  classNames,
  fmtDateTime,
  fmtPct,
  fmtPrice,
  fmtSigned,
  fmtSmart,
  normalizeCode,
  toneClass,
  toNumber,
  isValidCode,
  fmtNumber,
  fmtInteger,
} from './format';
import type { MarketEnvelope, WatchItem, WatchlistResponse } from './types';
import {
  classifyStatus,
  mergeWatchlistNames,
  metaErrors,
  normalizeQuotes,
  quoteMissingCodes,
  watchlistCodes,
  type Quote,
} from './market';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Icon,
  LoadingBlock,
  MetaBar,
  Notice,
  RawData,
  useToast,
} from './ui';

export function QuotesPage() {
  const toast = useToast();
  const watch = useLive<WatchlistResponse>((signal) => api<WatchlistResponse>('/api/watchlist', { signal }), []);
  const items = watch.data?.items ?? [];
  const codes = useMemo(() => watchlistCodes(items), [items]);
  const quotesLive = useLive<MarketEnvelope>(
    (signal) => api<MarketEnvelope>(`/api/market/quotes?codes=${encodeURIComponent(codes)}`, { signal }),
    [codes],
    { enabled: Boolean(codes), pollMs: 20_000 },
  );

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [addPending, setAddPending] = useState(false);
  const [addError, setAddError] = useState('');
  const [toRemove, setToRemove] = useState<WatchItem | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const [watchActionError, setWatchActionError] = useState('');
  const [showDetails, setShowDetails] = useState(true);

  const rawQuotes = quotesLive.data?.data;
  const meta = quotesLive.data?.meta;
  const status = classifyStatus(meta?.status);
  const errors = metaErrors(meta);
  const quotes = useMemo(() => {
    const list = mergeWatchlistNames(normalizeQuotes(rawQuotes), items);
    const order = new Map(items.map((item, index) => [item.code, index]));
    return list.slice().sort((a, b) => (order.get(a.code) ?? 9999) - (order.get(b.code) ?? 9999));
  }, [rawQuotes, items]);
  const missing = useMemo(() => quoteMissingCodes(items, quotes), [items, quotes]);
  const anyCore = quotes.some((q) => q.price !== null || q.pct !== null || q.change !== null);
  const anyOpen = quotes.some((q) => q.open !== null);
  const anyHigh = quotes.some((q) => q.high !== null);
  const anyLow = quotes.some((q) => q.low !== null);
  const anyVolume = quotes.some((q) => q.volume !== null);
  const anyAmount = quotes.some((q) => q.amount !== null);
  const anyTurnover = quotes.some((q) => q.turnoverRate !== null);
  const rawIsEmpty = rawQuotes === null || rawQuotes === undefined || (Array.isArray(rawQuotes) && rawQuotes.length === 0) || (typeof rawQuotes === 'object' && !Array.isArray(rawQuotes) && Object.keys(rawQuotes as object).length === 0);
  const isBadMeta = Boolean(meta && status.tone === 'bad');

  const addWatch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (addPending) return;
    setAddError('');
    setWatchActionError('');
    const normalized = normalizeCode(code);
    if (!isValidCode(normalized)) {
      setAddError('请输入有效代码：6 位数字加交易所后缀，例如 600519.SH、000001.SZ、830799.BJ');
      return;
    }
    if (!name.trim()) {
      setAddError('请填写证券名称，用于在自选列表中识别');
      return;
    }
    if (name.trim().length > 40) {
      setAddError('证券名称不能超过 40 个字符');
      return;
    }
    if (items.some((item) => item.code === normalized)) {
      setAddError('该代码已在自选中');
      return;
    }
    if (items.length >= 50) {
      setAddError('自选上限为 50 只，请先移除不再关注的证券');
      return;
    }
    setAddPending(true);
    try {
      await api('/api/watchlist', { method: 'POST', body: { code: normalized, name: name.trim() } });
      setCode('');
      setName('');
      toast(`已将 ${normalized} 加入自选`, 'success');
      watch.refresh();
    } catch (err) {
      setAddError(errorMessage(err));
    } finally {
      setAddPending(false);
    }
  };

  const confirmRemove = async () => {
    if (!toRemove || removing) return;
    setRemoving(true);
    setRemoveError('');
    const target = toRemove;
    try {
      await api(`/api/watchlist/${encodeURIComponent(target.code)}`, { method: 'DELETE' });
      setToRemove(null);
      toast(`已从自选移除 ${target.name || target.code}`, 'success');
      watch.refresh();
    } catch (err) {
      setRemoveError(errorMessage(err));
    } finally {
      setRemoving(false);
    }
  };

  const loadingWatch = watch.loading && !watch.data;

  return (
    <div className="page-body">
      <div className="page-toolbar">
        <div className="page-toolbar-copy">
          <span className="count-chip"><Icon name="star" size={14} />自选 <strong>{items.length}</strong> 只</span>
          <span className="page-toolbar-sep" aria-hidden="true" />
          <span className="muted small">报价每 20 秒轮询一次，仅在页面可见时运行</span>
        </div>
        <div className="page-toolbar-actions">
          <Button
            icon="refresh"
            size="sm"
            loading={watch.refreshing || quotesLive.refreshing}
            onClick={() => { watch.refresh(); if (items.length > 0) quotesLive.refresh(); }}
          >
            刷新
          </Button>
        </div>
      </div>

      {watch.error && !watch.data ? (
        <div className="card"><ErrorState error={watch.error} title="自选列表加载失败" onRetry={watch.refresh} /></div>
      ) : (
        <>
          {watch.error && watch.data ? (
            <Notice tone="warn" title="自选列表刷新失败，以下为上一次成功获取的内容" action={<Button size="sm" variant="ghost" icon="refresh" onClick={watch.refresh}>重试</Button>}>
              {errorMessage(watch.error)}
            </Notice>
          ) : null}

          <section className="card watch-add-card" aria-labelledby="watch-add-title">
            <div className="watch-add-copy">
              <div className="eyebrow">WATCHLIST</div>
              <h2 id="watch-add-title" className="card-title">添加自选</h2>
              <p className="muted small">输入 6 位证券代码与交易所后缀，报价由后端统一获取。最多 50 只。</p>
            </div>
            <form className="watch-add-form" onSubmit={(event) => void addWatch(event)} noValidate>
              <div className="watch-field watch-field-code">
                <label htmlFor="watch-code">证券代码</label>
                <input
                  id="watch-code"
                  value={code}
                  onChange={(event) => { setCode(normalizeCode(event.target.value)); if (addError) setAddError(''); }}
                  placeholder="600519.SH"
                  maxLength={10}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  aria-invalid={Boolean(addError)}
                  disabled={addPending}
                />
              </div>
              <div className="watch-field watch-field-name">
                <label htmlFor="watch-name">证券名称</label>
                <input
                  id="watch-name"
                  value={name}
                  onChange={(event) => { setName(event.target.value); if (addError) setAddError(''); }}
                  placeholder="贵州茅台"
                  maxLength={40}
                  autoComplete="off"
                  disabled={addPending}
                />
              </div>
              <Button type="submit" variant="primary" icon="plus" loading={addPending}>加入自选</Button>
            </form>
            {addError ? <div className="form-error-line" role="alert"><Icon name="alert" size={14} />{addError}</div> : null}
          </section>

          {watchActionError ? <Notice tone="error" title="自选操作失败">{watchActionError}</Notice> : null}

          {loadingWatch ? (
            <div className="card"><LoadingBlock label="正在加载自选列表…" rows={4} /></div>
          ) : items.length === 0 ? (
            <div className="card">
              <EmptyState
                icon="star"
                title="自选列表还是空的"
                description="在上方填入证券代码与名称，添加后即可查看后端返回的最新报价、涨跌幅和成交数据。"
              />
            </div>
          ) : (
            <>
              {quotesLive.error ? (
                <Notice
                  tone="warn"
                  title={quotesLive.data ? '报价刷新失败，当前展示上一次成功获取的报价' : '报价加载失败'}
                  action={<Button size="sm" variant="ghost" icon="refresh" onClick={quotesLive.refresh}>重试</Button>}
                >
                  {errorMessage(quotesLive.error)}
                </Notice>
              ) : null}
              {isBadMeta ? <Notice tone="error" title="后端报告报价数据异常，下方内容可能不完整">状态：{String(meta?.status)}</Notice> : null}
              {missing.length > 0 ? (
                <Notice tone="warn" title={`${missing.length} 只自选未返回报价`}>
                  未返回：{missing.join('、')}。其余报价仍按后端返回值展示，未用占位数值补齐。
                </Notice>
              ) : null}

              {quotesLive.loading && !quotesLive.data ? (
                <div className="card"><LoadingBlock label="正在加载报价…" rows={5} /></div>
              ) : quotesLive.data && !quotesLive.error && quotes.length === 0 ? (
                <>
                  <div className="card">
                    <EmptyState
                      icon="chart"
                      title={rawIsEmpty ? '后端暂无自选报价' : '报价字段未识别'}
                      description={rawIsEmpty ? 'quotes 接口返回了空数据，自选列表本身已在；稍后刷新或检查数据源配置。' : '已收到 quotes 的 data，但没有识别到代码、名称或价格字段。请展开下方原始 JSON 核对。'}
                    />
                  </div>
                  <MetaBar meta={meta} />
                  <RawData data={rawQuotes} title="报价原始数据（data）" defaultOpen={!rawIsEmpty} />
                </>
              ) : quotes.length > 0 ? (
                <>
                  {!anyCore ? (
                    <Notice tone="info" title="报价核心字段与常见命名不一致">
                      当前响应中未识别出价格、涨跌幅或涨跌额，表格中的对应列为占位破折号。请展开原始 JSON 核对字段。
                    </Notice>
                  ) : null}
                  <section className="card quotes-card" aria-labelledby="quotes-title">
                    <div className="card-head">
                      <div>
                        <div className="eyebrow">LIVE QUOTES</div>
                        <h2 className="card-title" id="quotes-title">自选报价</h2>
                      </div>
                      <div className="row-actions">
                        <span className="card-note">
                          {quotesLive.updatedAt ? `取得时间 ${fmtDateTime(quotesLive.updatedAt)}` : '等待刷新'}
                          {quotesLive.refreshing ? ' · 刷新中…' : ''}
                        </span>
                        <Button size="sm" variant="ghost" onClick={() => setShowDetails((value) => !value)}>{showDetails ? '收起盘口' : '展开盘口'}</Button>
                      </div>
                    </div>
                    <MetaBar meta={meta} />
                    <div className="table-scroll">
                      <table className="data-table quotes-table">
                        <thead>
                          <tr>
                            <th scope="col">名称 / 代码</th>
                            <th scope="col" className="num">最新价</th>
                            <th scope="col" className="num">涨跌幅</th>
                            <th scope="col" className="num">涨跌额</th>
                            {anyOpen ? <th scope="col" className="num">今开</th> : null}
                            {anyHigh ? <th scope="col" className="num">最高</th> : null}
                            {anyLow ? <th scope="col" className="num">最低</th> : null}
                            {anyVolume ? <th scope="col" className="num">成交量</th> : null}
                            {anyAmount ? <th scope="col" className="num">成交额</th> : null}
                            {anyTurnover ? <th scope="col" className="num">换手率</th> : null}
                            <th scope="col" className="col-actions">操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {quotes.map((q: Quote, index: number) => {
                            const chartHref = `#/chart?code=${encodeURIComponent(q.code)}${q.name ? `&name=${encodeURIComponent(q.name)}` : ''}`;
                            return (
                              <tr key={`${q.code}-${index}`}>
                                <td>
                                  <div className="quote-name-cell">
                                    <span className="quote-name">{q.name || '未返回名称'}</span>
                                    <span className="code-raw">{q.code || '未返回代码'}</span>
                                  </div>
                                </td>
                                <td className={classNames('num quote-price', toneClass(q.pct ?? q.change))}>{q.price === null ? '—' : fmtPrice(q.price)}</td>
                                <td className={classNames('num', toneClass(q.pct))}>
                                  <span className="pct-chip">{fmtPct(q.pct)}</span>
                                </td>
                                <td className={classNames('num', toneClass(q.change))}>{fmtSigned(q.change)}</td>
                                {anyOpen ? <td className="num">{q.open === null ? '—' : fmtPrice(q.open)}</td> : null}
                                {anyHigh ? <td className="num tone-up">{q.high === null ? '—' : fmtPrice(q.high)}</td> : null}
                                {anyLow ? <td className="num tone-down">{q.low === null ? '—' : fmtPrice(q.low)}</td> : null}
                                {anyVolume ? <td className="num">{q.volume === null ? '—' : fmtSmart(q.volume)}</td> : null}
                                {anyAmount ? <td className="num">{q.amount === null ? '—' : fmtSmart(q.amount)}</td> : null}
                                {anyTurnover ? <td className="num">{q.turnoverRate === null ? '—' : fmtPct(q.turnoverRate, 2, false)}</td> : null}
                                <td className="col-actions">
                                  <div className="row-actions">
                                    {q.code && isValidCode(q.code) ? (
                                      <a className="row-link" href={chartHref} title="打开 K 线与分时">
                                        <Icon name="chart" size={14} />看盘
                                      </a>
                                    ) : null}
                                    <button
                                      type="button"
                                      className="row-link row-link-danger"
                                      onClick={() => { setRemoveError(''); setToRemove({ code: q.code || '', name: q.name || '' }); }}
                                      aria-label={`移除自选 ${q.name || q.code}`}
                                    >
                                      <Icon name="trash" size={14} />移除
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {showDetails && <div className="table-scroll" style={{marginTop: 12}}>
                      <table className="data-table" aria-label="五档盘口及报价详情">
                        <caption>五档盘口（手）与报价细节</caption>
                        <thead><tr><th>代码</th><th>委卖一~五（价 / 量）</th><th>委买一~五（价 / 量）</th><th>涨停</th><th>跌停</th><th>均价</th><th>量比</th><th>市盈率</th><th>市净率</th><th>总市值(亿)</th></tr></thead>
                        <tbody>{quotes.map((q) => {
                          const e = q.extra as Record<string, unknown>;
                          const book = e.book as { bids?: Array<{ price?: number | null; lots?: number | null }>; asks?: Array<{ price?: number | null; lots?: number | null }> } | undefined;
                          const pair = (price: unknown, volume: unknown) => typeof price === 'number' ? `${fmtPrice(price)} / ${fmtInteger(volume)}` : '—';
                          const side = (arr: Array<{ price?: number | null; lots?: number | null }> | undefined) => arr ? arr.map((level, i) => <div key={i}><span>{fmtPrice(level.price)} / {fmtInteger(level.lots)} 手</span></div>) : <span>—</span>;
                          const d = (v: unknown) => typeof v === 'number' ? v.toFixed(2) : '—';
                          return <tr key={q.code}>
                            <th scope="row">{q.code}</th>
                            <td>{side(book?.asks)}</td><td>{side(book?.bids)}</td>
                            <td>{d(e.limitUp)}</td><td>{d(e.limitDown)}</td><td>{d(q.avgPrice)}</td><td>{d(q.volumeRatio)}</td><td>{d(q.pe)}</td><td>{d(q.pb)}</td><td>{d(q.marketCap)}</td>
                          </tr>;
                        })}</tbody>
                      </table>
                    </div>}
                  </section>
                  <MetaBar meta={meta} />
                  <RawData data={rawQuotes} title="报价原始数据（data）" />
                </>
              ) : null}
            </>
          )}
        </>
      )}

      <ConfirmDialog
        open={Boolean(toRemove)}
        title="移除自选"
        danger
        loading={removing}
        confirmLabel="移除"
        onCancel={() => { if (!removing) { setToRemove(null); setRemoveError(''); } }}
        onConfirm={() => void confirmRemove()}
        message={
          <>
            <p>确定将 <strong>{toRemove?.name || toRemove?.code}</strong>{toRemove?.code ? `（${toRemove.code}）` : ''} 从自选列表移除吗？</p>
            <p className="muted">只影响自选列表，不会删除任何笔记或报告。</p>
            {removeError ? <Notice tone="error" title="移除失败">{removeError}</Notice> : null}
          </>
        }
      />
    </div>
  );
}
