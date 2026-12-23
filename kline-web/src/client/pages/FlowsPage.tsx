import { useState } from 'react';
import type { Bill, BoardFlow, Seats, StockFlow } from '../../shared/flows';
import { chinaToday, type MarketEnvelope } from '../../shared/market';
import { api, errorMessage } from '../api';
import { fmtDateTime, fmtNumber, fmtPct, toneClass } from '../format';
import { useLive } from '../hooks';
import { BoardTable, exportBoard, orderRows, StockLink, type Sort } from '../components/BoardTable';
import { Btn, InlineAlert, useToast } from '../components/TerminalPrimitives';

function money(value: number | null) {
  return value === null ? '—' : fmtNumber(value / 10000);
}
function useMarket<T>(path: string) {
  const live = useLive<MarketEnvelope<T>>(signal => api('/api/market/' + path, { signal, timeoutMs: 45000 }), [path]);
  const meta = live.data?.meta;
  const status = <div className="board-strip text-xs text-terminal-muted">
    <Btn size="xs" onClick={live.refresh} loading={live.refreshing || live.loading}>刷新</Btn>
    {meta && <span>{meta.source} · 抓取 {fmtDateTime(meta.fetchedAt)}</span>}
    {!!live.error && <InlineAlert tone="warn">{errorMessage(live.error)}</InlineAlert>}
    {!!meta?.errors.length && <span className="text-gold">{meta.errors.join('；')}</span>}
  </div>;
  return { data: live.data?.data, status };
}

function SeatPanel({ bill }: { bill: Bill }) {
  const { data, status } = useMarket<Seats>('lhb/stock?code=' + bill.code + '&date=' + bill.date);
  return <section className="rounded border border-terminal-border bg-terminal-panel p-3 space-y-2 text-xs">
    <h2>{bill.name} · 当日全部披露席位 · 机构净额 {data ? money(data.institutionNet) : '—'} 万元（多原因或无法核验不合计）</h2>
    {status}
    {data?.items.map((item, index) => <div className="board-strip" key={index}>
      <span>{item.side} · {item.name}</span><span>买 {money(item.buy)} / 卖 {money(item.sell)} 万元</span><span className="text-terminal-muted">{item.reason}</span>
    </div>)}
  </section>;
}

function BillList({ date }: { date: string }) {
  const { data, status } = useMarket<Bill[]>('lhb?date=' + date);
  const [sort, setSort] = useState<Sort>({ key: 'net', desc: true });
  const [filter, setFilter] = useState('');
  const [selected, select] = useState<Bill | null>(null);
  const toast = useToast();
  const rows = orderRows((data ?? []).filter(row => [row.code, row.name, row.reason].some(value => value.includes(filter.trim()))), sort, row => row[sort.key as keyof Bill]);
  const follow = async ({ code, name }: Bill) => {
    try { await api('/api/watchlist', { method: 'POST', body: { code, name } }); toast('已加入自选', 'success'); }
    catch (error) { toast(errorMessage(error), 'warn'); }
  };
  return <>
    <div className="board-strip justify-between">{status}<input className="t-input" aria-label="搜索龙虎榜" placeholder="代码、名称或上榜原因" value={filter} onChange={event => setFilter(event.target.value)}/>
      <Btn disabled={!rows.length} onClick={() => exportBoard('龙虎榜-' + date, rows.map(row => ({ 日期: date, 代码: row.code, 名称: row.name, 原因: row.reason, 收盘价: row.close, 涨跌幅: row.pct, 换手率: row.turnover, 买入元: row.buy, 卖出元: row.sell, 净额元: row.net, 成交元: row.amount })))}>导出 CSV</Btn>
    </div>
    {selected && <SeatPanel key={selected.code} bill={selected}/>}
    <BoardTable columns={{ code: '股票 / 操作', close: '收盘', pct: '涨跌幅', turnover: '换手率', net: '净买入', buy: '买入', sell: '卖出', amount: '成交额', reason: '披露原因' }} sort={sort} onSort={setSort} empty={!rows.length && data ? '无匹配披露记录' : undefined}>
      {rows.map(row => <tr key={row.id}><td><StockLink code={row.code} name={row.name}/> {row.name}
        <div className="flex gap-2 text-[#8cb2ff]"><button onClick={() => select(selected?.id === row.id ? null : row)}>席位</button>
          <button onClick={() => void follow(row)}>+ 自选</button><a href={'#/notes?code=' + row.code + '&date=' + date}>笔记</a>
          <a href={'#/reports?' + new URLSearchParams({ code: row.code, name: row.name })}>研报</a></div></td>
        <td>{fmtNumber(row.close)}</td><td className={toneClass(row.pct)}>{fmtPct(row.pct)}</td><td>{fmtPct(row.turnover, 2, false)}</td>
        <td className={toneClass(row.net)}>{money(row.net)}</td><td>{money(row.buy)}</td><td>{money(row.sell)}</td><td>{money(row.amount)}</td><td className="board-text">{row.reason}</td></tr>)}
    </BoardTable>
  </>;
}

export function LhbPage() {
  const [date, setDate] = useState(chinaToday());
  return <div className="board-page"><header className="board-strip"><h1>龙虎榜</h1>
    <input type="date" aria-label="龙虎榜交易日" value={date} max={chinaToday()} className="t-input" onChange={event => setDate(event.target.value)}/>
    <span>金额单位：万元 · 按披露原因分别列示，包含多日累计</span></header>
    {date && <BillList key={date} date={date}/>}</div>;
}

function BoardList({ path }: { path: string }) {
  const { data, status } = useMarket<BoardFlow[]>(path);
  const [sort, setSort] = useState<Sort>({ key: 'main', desc: true });
  const rows = orderRows([...(data ?? [])], sort, row => row[sort.key as keyof BoardFlow]);
  const peak = Math.max(...rows.map(row => Math.abs(row.main ?? 0)));
  return <>{status}
    <BoardTable columns={{ name: '板块', pct: '涨跌幅', main: '主力净流入', ratio: '主力占比', super: '超大单', large: '大单', medium: '中单', small: '小单', leader: '领涨股' }} sort={sort} onSort={setSort}>
      {rows.map(row => <tr key={row.code}><td>{row.name}</td><td className={toneClass(row.pct)}>{fmtPct(row.pct)}</td>
        <td className={'relative ' + toneClass(row.main)}>{row.main !== null && peak > 0 && <span aria-hidden className="absolute inset-y-1 opacity-20 bg-current" style={{ width: Math.abs(row.main) / peak * 50 + '%', [row.main < 0 ? 'right' : 'left']: '50%' }}/>}{money(row.main)}</td>
        <td>{fmtPct(row.ratio)}</td>{[row.super, row.large, row.medium, row.small].map((value, index) => <td key={index} className={toneClass(value)}>{money(value)}</td>)}<td>{row.leader ?? '—'}</td></tr>)}
    </BoardTable></>;
}

export function FlowsPage() {
  const [category, setCategory] = useState('industry');
  const [period, setPeriod] = useState('today');
  const path = 'flow/board?category=' + category + '&period=' + period;
  return <div className="board-page"><header className="board-strip"><h1>板块资金流向</h1>
    <select className="t-input" aria-label="板块分类" value={category} onChange={event => setCategory(event.target.value)}><option value="industry">行业</option><option value="concept">概念</option><option value="region">地域</option></select>
    <select className="t-input" aria-label="资金周期" value={period} onChange={event => setPeriod(event.target.value)}><option value="today">今日</option><option value="5d">5 日</option><option value="10d">10 日</option></select>
    <span>东财口径 · 万元 · 四档净额仅当日 · 上游未提供业务时间</span></header>
    <BoardList key={path} path={path}/></div>;
}

function StockSeries({ path, count }: { path: string; count: number }) {
  const { data, status } = useMarket<StockFlow[]>(path);
  const rows = data?.slice(-count) ?? [];
  const peak = Math.max(...rows.map(row => Math.abs(row.main ?? 0)));
  const last = rows.at(-1);
  return <>{status}{last && <>
    <div>{last.time} · 主力净额（万元）</div>
    <div className="flex h-20 relative border-y border-terminal-border" aria-label="主力净流入走势">
      {rows.map(row => <div key={row.time} title={row.time + '：' + money(row.main)} className={'relative flex-1 ' + toneClass(row.main)}>
        {row.main !== null && peak > 0 && <span className="absolute inset-x-0 bg-current" style={{ height: Math.abs(row.main) / peak * 50 + '%', [row.main < 0 ? 'top' : 'bottom']: '50%' }}/>}
      </div>)}
    </div>
    <p>超大 {money(last.super)} · 大 {money(last.large)}<br/>中 {money(last.medium)} · 小 {money(last.small)}</p>
    <div className="max-h-44 overflow-auto num">{rows.reverse().map(row => <div key={row.time} className="flex justify-between"><span>{row.time}</span><span className={toneClass(row.main)}>{money(row.main)}</span>{count <= 20 && <span>{fmtPct(row.pct)}</span>}</div>)}</div>
  </>}</>;
}

export function StockFunds({ code }: { code: string }) {
  const [count, setCount] = useState(5);
  const path = 'flow/stock?code=' + code + '&period=' + (count > 20 ? 'minute' : 'day');
  return <section className="space-y-2 p-2 text-xs"><div className="flex gap-1">{[300, 5, 10, 20].map(value => <Btn key={value} size="xs" variant={value === count ? 'primary' : 'secondary'} onClick={() => setCount(value)}>{value === 300 ? '分钟' : value + '日'}</Btn>)}</div>
    <StockSeries key={path} path={path} count={count}/></section>;
}
