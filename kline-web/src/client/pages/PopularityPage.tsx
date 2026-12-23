import { useMemo, useState } from 'react';
import { ChartNoAxesColumn, Settings2 } from 'lucide-react';
import * as B from '../../shared/boards';
import { chinaToday, isRecord, type MarketEnvelope } from '../../shared/market';
import { api, errorMessage } from '../api';
import { fmtNumber, fmtPct, fmtTimeOnly, toneClass } from '../format';
import { useLive } from '../hooks';
import { Btn, InlineAlert, Spinner } from '../components/TerminalPrimitives';
import { BoardActions, BoardTable, Detail, exportBoard, orderRows, StockLink, type Sort } from '../components/BoardTable';

const tabs = { composite: '综合热度榜', resonance: '多榜共振', divergence: '榜单分歧', plates: '概念板块', detail: '分榜明细' };
type Tab = keyof typeof tabs;
const filters = ['全部', '涨停', '上涨', '下跌', '多榜共振'];
const plateColumns = { rank: '排名', name: '概念板块', heat: '热度值', change: '排名变化', tag: '上榜标签' };
const stockColumns = {
  rank: '排名 / 代码', name: '名称', score: '热度分', appear: '上榜数', best: '最佳名次', average: '平均名次',
  deviation: '名次标准差', consensus: '共识度', pct: '涨跌幅', concepts: '概念',
};

function readWeights(key: string): B.Weights {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (isRecord(saved) && B.sourceIds.every((id) => {
      const value = saved[id];
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
    })) return saved as B.Weights;
  } catch { /* 存储被浏览器禁用或旧值损坏，首次使用默认配置。 */ }
  return B.defaultWeights;
}

/** 分榜保留原始名次，停用权重只影响综合指标，仍可查分榜。 */
function stockRows(data: B.PopularityData, weights: B.Weights, source: B.Source | null) {
  const ranking = B.calculatePopularity(data.lists, weights);
  const summary = new Map(ranking.rows.map((s) => [s.code, s]));
  const entries = new Map<string, Partial<Record<B.Source, B.Entry>>>();
  for (const id of B.sourceIds) {
    for (const entry of data.lists[id].items ?? []) {
      entries.set(entry.code, { ...entries.get(entry.code), [id]: entry });
    }
  }
  const selected = source ? data.lists[source].items ?? [] : ranking.rows.map((s, i) => ({ code: s.code, rank: i + 1 }));
  const limits = data.limitCodes && new Set(data.limitCodes);
  const rows = selected.map(({ code, rank }) => {
    const stats = summary.get(code);
    const records = entries.get(code)!;
    const sources = Object.values(records);
    const quote = data.quotes[code];
    return {
      code, rank, records, name: quote?.name ?? sources.find((s) => s.name)?.name ?? null,
      score: stats?.score ?? null, appear: stats?.appear ?? null, best: stats?.best ?? null,
      average: stats?.average ?? null, deviation: stats?.deviation ?? null, consensus: stats?.consensus ?? null,
      concepts: [...new Set(sources.flatMap((s) => s.concepts))].join(' · ') || null,
      pct: quote?.pct ?? null, limit: limits?.has(code) ?? null,
    };
  });
  return { ...ranking, rows };
}

type Stock = ReturnType<typeof stockRows>['rows'][number];
function rankText(stock: Stock, lists: B.Lists, id: B.Source) {
  if (!lists[id].items) return '来源不可用';
  return stock.records[id]?.rank ?? '未上榜';
}

function StockDetails({ stock, lists, open }: { stock: Stock; lists: B.Lists; open: (id: B.Source) => void }) {
  const ranks = Object.values(stock.records).map((record) => record.rank);
  return <>
    {B.sourceIds.map((id) => <button type="button" key={id} disabled={!lists[id].items} onClick={() => open(id)}
      className="flex w-full cursor-pointer items-center justify-between gap-2 py-1 enabled:hover:text-[#96b7ff] disabled:cursor-default disabled:text-terminal-muted">
      <span>{B.sources[id]}</span><span className="text-gold">{stock.records[id]?.tag}</span><span>{rankText(stock, lists, id)}</span>
    </button>)}
    {ranks.length > 1 && <div className="border-t border-terminal-border-strong pt-1">各榜最高与最低相差 {Math.max(...ranks) - Math.min(...ranks)} 名</div>}
    {stock.concepts && <div>{stock.concepts}</div>}
  </>;
}

/** 人气榜只存储当前账号的偏好，所有用户共享原始榜单。 */
export function PopularityPage({ userId }: { userId: string }) {
  const key = 'kline:popularity-weights:' + userId;
  const [weights, setWeights] = useState(() => readWeights(key));
  const [storageError, setStorageError] = useState(false);
  const [settings, setSettings] = useState(false);
  const [tab, setTab] = useState<Tab>('composite');
  const [source, setSource] = useState<B.Source>('ths24');
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState('全部');
  const [sort, setSort] = useState<Sort>({ key: 'rank', desc: false });
  const live = useLive((signal) => api<MarketEnvelope<B.PopularityData>>('/api/market/popularity', { signal, timeoutMs: 60_000 }), [], { pollMs: 300_000, afterCompletion: true });
  const data = live.data?.data;
  const detail = tab === 'detail' ? source : null;
  const ranking = useMemo(() => data && stockRows(data, weights, detail), [data, weights, detail]);
  const term = keyword.trim().toLowerCase();
  const isPlate = tab === 'plates';
  const rows = orderRows((isPlate ? [] : ranking?.rows ?? []).filter((stock) => {
    if (term && ![stock.code, stock.name, stock.concepts].join(' ').toLowerCase().includes(term)) return false;
    if (tab === 'divergence' && stock.deviation === null) return false;
    if ((tab === 'resonance' || filter === '多榜共振') && (!stock.appear || stock.appear < ranking!.threshold)) return false;
    if (filter === '涨停') return !!stock.limit;
    if (filter === '上涨') return stock.pct !== null && stock.pct > 0;
    if (filter === '下跌') return stock.pct !== null && stock.pct < 0;
    return true;
  }), sort, (stock) => stock[sort.key as keyof typeof stockColumns]);
  const plates = orderRows((isPlate ? data?.plates.items ?? [] : []).filter((plate) => (plate.code + plate.name).toLowerCase().includes(term)),
    sort, (plate) => plate[sort.key as keyof typeof plateColumns]);
  const count = isPlate ? plates.length : rows.length;
  function switchTab(next: Tab, id?: B.Source) {
    setTab(next);
    if (next === 'detail') setSource(id ?? B.sourceIds.find((item) => data?.lists[item].items) ?? 'ths24');
    setKeyword('');
    setFilter('全部');
    setSort(next === 'divergence' ? { key: 'deviation', desc: true } : { key: 'rank', desc: false });
  }
  function updateWeights(next: B.Weights) {
    setWeights(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setStorageError(false);
    } catch { setStorageError(true); }
  }
  function download() {
    if (!data) return;
    const label = detail ? B.sources[detail] : tabs[tab];
    const filename = '人气榜-' + label + '-' + chinaToday();
    if (isPlate) {
      exportBoard(filename, plates.map((p) => ({ 排名: p.rank, 概念: p.name, 热度值: p.heat, 排名变化: p.change, 上榜标签: p.tag })));
      return;
    }
    exportBoard(filename, rows.map((s) => ({
      排名: s.rank, 代码: s.code, 名称: s.name, 热度分: s.score, 上榜数: s.appear, 最佳名次: s.best, 平均名次: s.average,
      名次标准差: s.deviation, 共识度: s.consensus, '涨跌幅(%)': s.pct, 概念: s.concepts,
      ...Object.fromEntries(B.sourceIds.map((id) => [B.sources[id], rankText(s, data.lists, id)])),
    })));
  }
  const statuses = data && { ...data.lists, plates: data.plates };
  const quoteMissing = data && B.sourceIds.some((id) => data.lists[id].items?.some((item) => data.quotes[item.code]?.pct == null));
  let missing = '当前条件下没有股票';
  if (detail && !data?.lists[detail].items) missing = '该分榜暂不可用';
  if (!ranking?.active.length && !detail) missing = '暂无参与计分的榜单';
  return <div className="board-page">
    <header className="board-strip justify-between">
      <div className="board-strip"><ChartNoAxesColumn size={18} className="text-gold"/><h1>多平台人气榜</h1>
        <Btn aria-expanded={settings} onClick={() => setSettings(!settings)}><Settings2 size={13}/>权重</Btn>
      </div>
      <BoardActions time={live.data?.meta.fetchedAt} next={live.nextRefreshAt} refresh={live.refresh}
        busy={live.refreshing || live.loading} onExport={download} disabled={!count}/>
    </header>
    {settings && <section className="board-card space-y-2">
      <div className="board-strip">{B.sourceIds.map((id) => <label className="board-strip" key={id}>{B.sources[id]}
        <input className="t-input w-[68px] text-right" aria-label={B.sources[id] + '权重'} type="number" min="0" max="100" value={weights[id]}
          onChange={(event) => updateWeights({ ...weights, [id]: Math.max(0, Math.min(100, Number(event.target.value))) })}/>%
      </label>)}<Btn onClick={() => updateWeights(B.defaultWeights)}>恢复默认权重</Btn></div>
      <div className="text-terminal-text-2">设为 0 停用该榜。有效权重按比例分配，名次越靠前贡献越大，最高热度为 100 分。</div>
      {storageError && <InlineAlert tone="warn">浏览器无法保存权重，本次调整仅在当前页生效。</InlineAlert>}
    </section>}
    {live.loading && <div><Spinner/> 正在读取各平台榜单…</div>}
    {!!live.error && <InlineAlert tone="warn">{errorMessage(live.error)}{data && '，显示上次获取的数据'}</InlineAlert>}
    {data && ranking && statuses && <>
      <section className="grid grid-cols-2 gap-2 lg:grid-cols-5" aria-label="榜单来源">
        {([...B.sourceIds, 'plates'] as const).map((id) => {
          const info = statuses[id];
          const label = id === 'plates' ? '同花顺概念榜' : B.sources[id];
          const active = id !== 'plates' && ranking.active.includes(id);
          return <button key={id} type="button" className="board-card cursor-pointer text-left" title={info.error ?? label}
            onClick={() => id === 'plates' ? switchTab('plates') : switchTab('detail', id)}>
            <span className="flex justify-between gap-1">{label}<span className="num text-[11px] text-terminal-text-2">{fmtTimeOnly(info.fetchedAt)}</span></span>
            {info.items && info.error && <span className="text-gold">数据延迟 · 上次有效榜单</span>}
            <span className="mt-1 flex items-baseline justify-between">
              {info.items ? <strong className="text-[15px]">{info.items.length} {id === 'plates' ? '个' : '只'}</strong> : <span className="text-gold">来源不可用</span>}
              {active ? <span className="text-[#96b7ff]">计分 {fmtPct(weights[id] / ranking.total * 100, 1, false)}</span> : id !== 'plates' && !weights[id] ? '已停用' : null}
            </span>
          </button>;
        })}
      </section>
      {live.data?.meta.status === 'unavailable' && <InlineAlert tone="warn">全部榜单暂不可用，请稍后刷新。</InlineAlert>}
      {quoteMissing && <InlineAlert tone="warn">部分个股缺少当日腾讯报价</InlineAlert>}
      <nav className="board-tabs" aria-label="人气榜视图">
        {(Object.keys(tabs) as Tab[]).map((id) => <button key={id} aria-pressed={tab === id} onClick={() => switchTab(id)}>{tabs[id]}</button>)}
      </nav>
      {detail && <div className="board-strip">{B.sourceIds.map((id) => <Btn key={id} aria-pressed={detail === id}
        variant={detail === id ? 'primary' : 'secondary'} onClick={() => switchTab('detail', id)}>{B.sources[id]}</Btn>)}
        {data.lists[detail].error && <span className="text-gold">{data.lists[detail].error}</span>}
      </div>}
      <div className="board-strip">
        <input aria-label="搜索人气榜" className="t-input" placeholder={isPlate ? '搜索板块' : '代码、名称或概念'} value={keyword} onChange={(e) => setKeyword(e.target.value)}/>
        {!isPlate && filters.map((value) => <Btn key={value} aria-pressed={filter === value} disabled={value === '涨停' && !data.limitCodes}
          variant={filter === value ? 'primary' : 'secondary'} onClick={() => setFilter(value)}>{value}</Btn>)}
        <span className="text-terminal-text-2">{count} {isPlate ? '个板块' : '只 · 共振至少 ' + ranking.threshold + ' 榜'}</span>
        {!isPlate && <span className="text-terminal-text-2">{data.limitCodes ? data.date + ' 非 ST 涨停池' : '涨停状态未核验'} · 腾讯行情</span>}
      </div>
      {isPlate ? <BoardTable columns={plateColumns} sort={sort} onSort={setSort} empty={!count ? data.plates.error ?? '未找到匹配板块' : undefined}>
        {plates.map((p) => <tr key={p.code}>
          <td>{p.rank}</td><td>{p.name}</td><td>{fmtNumber(p.heat, 0)}</td>
          <td className={toneClass(p.change)}>{p.change !== null && p.change > 0 ? '+' : ''}{p.change ?? '—'}</td><td>{p.tag ?? '—'}</td>
        </tr>)}
      </BoardTable> : <BoardTable columns={stockColumns} sort={sort} onSort={setSort} empty={!count ? missing : undefined}>
        {rows.map((s) => <tr key={tab + source + s.code}>
          <td><span className="num mr-2 inline-block w-6 text-terminal-text-2">{s.rank}</span><StockLink code={s.code} name={s.name}/></td>
          <td><Detail title={(s.name ?? s.code) + ' · 各榜名次'} className="font-semibold hover:underline" label={s.name ?? '查看名次'}>
            <StockDetails stock={s} lists={data.lists} open={(id) => switchTab('detail', id)}/>
          </Detail>{s.limit && <span className="ml-1 text-[10px] tone-up">涨停</span>}</td>
          <td className="text-gold"><div className="flex items-center justify-end gap-2">
            {s.score !== null && <span className="h-1 w-14 rounded bg-terminal-panel-3"><span className="block h-1 rounded bg-gold" style={{ width: s.score + '%' }}/></span>}
            {fmtNumber(s.score, 1)}</div></td>
          <td>{s.appear === null ? '—' : s.appear + '/' + ranking.active.length}</td>
          <td>{s.best ?? '—'}</td><td>{fmtNumber(s.average, 1)}</td><td>{fmtNumber(s.deviation, 1)}</td><td>{fmtNumber(s.consensus, 1)}</td>
          <td className={toneClass(s.pct)}>{fmtPct(s.pct)}</td><td className="board-text">{s.concepts ?? '—'}</td>
        </tr>)}
      </BoardTable>}
    </>}
  </div>;
}
