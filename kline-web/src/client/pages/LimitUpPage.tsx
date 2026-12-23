import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ChartNoAxesCombined } from 'lucide-react';
import type { Concept, ConceptsData, LimitStock, LimitUpData } from '../../shared/boards';
import { chinaToday, isTradingSession, SHANGHAI_OFFSET_MS, type MarketEnvelope } from '../../shared/market';
import { api, errorMessage } from '../api';
import { fmtInteger, fmtNumber, fmtPct, safeText, toneClass } from '../format';
import { useLive, useNow } from '../hooks';
import { Btn, ErrorBox, InlineAlert, Spinner } from '../components/TerminalPrimitives';
import { BoardActions, BoardTable, Detail, exportBoard, orderRows, StockLink, type Sort } from '../components/BoardTable';

const columns = {
  code: '代码 / 名称', pct: '涨幅', boards: '连板', totalMarketCapYuan: '市值', reason: '涨停原因',
  concepts: '相关强势概念', firstSealTime: '首次涨停', lastSealTime: '最后封板', brokenCount: '炸板次数', sealFundYuan: '封单金额',
};
function money(value: number | null) {
  if (value === null) return '—';
  if (value >= 1e8) return fmtNumber(value / 1e8) + ' 亿';
  if (value >= 1e4) return fmtNumber(value / 1e4, 1) + ' 万';
  return fmtNumber(value) + ' 元';
}

function boardName(count: number | null) {
  if (count === null) return '—';
  return count === 1 ? '首板' : count + ' 连板';
}

/** 跟随最近交易日的视图可跨日，手动选定历史日期后停止轮询。 */
function interval(now: number, date: string, current: string | undefined) {
  const today = chinaToday(now);
  if (date && date !== today) return 0;
  // 开盘时日线可能仍停留在前一日，先快速确认新交易日。
  const local = new Date(now + SHANGHAI_OFFSET_MS);
  const opening = local.getUTCHours() === 9 && local.getUTCMinutes() < 35;
  return isTradingSession(now) && (!current || current === today || opening) ? 10_000 : 300_000;
}

function ConceptCell({ items, name }: { items: Concept[] | null | undefined; name: string }) {
  if (items === undefined) return <span>加载中…</span>;
  if (!items?.length) return '—';
  const top = items.filter((item) => item.pct !== null).slice(0, 3);
  const label = top.length ? top.map((item) => item.name).join(' · ') : '涨幅缺失';
  return <Detail title={name + ' · 相关概念'} label={label} className="text-[#92b4ff] hover:underline">
    {items.map((item) => <div className="flex justify-between" key={item.name}>
      {item.name}<span className={toneClass(item.pct)}>{fmtPct(item.pct)}</span>
    </div>)}
  </Detail>;
}

/** 按代码集分批读取，池的排序变化不重启请求。失败批次独立标缺，下一轮再试。 */
function useConcepts(date: string | undefined, stocks: LimitStock[] | null | undefined, today: string) {
  const codes = date === today ? stocks?.map((s) => s.code).sort().join(',') ?? '' : '';
  const [values, setValues] = useState<ConceptsData>({ date: '', byCode: {} });
  useEffect(() => {
    if (!codes) return;
    const controller = new AbortController();
    const { signal } = controller;
    const list = codes.split(',');
    let timer: number;
    let loading = false;
    async function read() {
      if (loading || document.hidden) return;
      loading = true;
      for (let i = 0; i < list.length && !signal.aborted && !document.hidden; i += 12) {
        const batch = list.slice(i, i + 12);
        let results: ConceptsData['byCode'];
        try {
          const response = await api<MarketEnvelope<ConceptsData>>('/api/market/limit-up/concepts?codes=' + batch.join(','), { signal });
          if (response.data?.date !== today) throw new Error('概念日期已变化');
          results = response.data.byCode;
        } catch {
          results = Object.fromEntries(batch.map((code) => [code, null]));
        }
        if (!signal.aborted) setValues((prev) => ({ date: today, byCode: { ...(prev.date === today ? prev.byCode : {}), ...results } }));
      }
      loading = false;
      if (!signal.aborted && !document.hidden) timer = window.setTimeout(read, isTradingSession() ? 60_000 : 300_000);
    }
    function resume() {
      window.clearTimeout(timer);
      if (!document.hidden) void read();
    }
    void read();
    document.addEventListener('visibilitychange', resume);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [codes, today]);
  return date === today && values.date === today ? values.byCode : {};
}

function Metrics({ data }: { data: LimitUpData }) {
  const { stocks, stats, downStocks, brokenStocks, breadth } = data;
  const ladder = new Map<number, string[]>();
  const industries = new Map<string, string[]>();
  for (const stock of stocks ?? []) {
    if (stock.boards !== null && stock.boards >= 2) ladder.set(stock.boards, [...(ladder.get(stock.boards) ?? []), stock.name]);
    if (stock.industry) industries.set(stock.industry, [...(industries.get(stock.industry) ?? []), stock.name]);
  }
  const sectors = [...industries].sort((a, b) => b[1].length - a[1].length);
  const fundOrder = orderRows([...(stocks ?? [])], { key: 'sealFundYuan', desc: true }, (s) => s.sealFundYuan);
  function card(title: string, value: ReactNode, info: ReactNode) {
    return <Detail title={title} className="board-card" label={<>
      <span className="block text-[11px] text-terminal-text-2">{title}</span>
      <span className="mt-1 block text-[15px] font-semibold tabular-nums">{value}</span>
    </>}>{info || '暂无明细'}</Detail>;
  }
  return <section className="grid grid-cols-2 gap-2 sm:grid-cols-4 2xl:grid-cols-8" aria-label="市场统计">
    {card('涨停 / 跌停', <><span className="tone-up">{fmtInteger(stocks?.length)}</span> / <span className="tone-down">{fmtInteger(downStocks?.length)}</span></>,
      <><div>涨停　{stocks?.map((s) => s.name).join('、') ?? '—'}</div><div>跌停　{downStocks?.map((s) => s.name).join('、') ?? '—'}</div></>)}
    {card('封板率', fmtPct(stats.sealRate, 2, false), '涨停 ' + safeText(stocks?.length) + ' ÷（涨停 ' + safeText(stocks?.length) + ' + 炸板 ' + safeText(brokenStocks?.length) + '）')}
    {card('连板家数 / 最高板', safeText(stats.lianban) + ' / ' + safeText(stats.maxBoards),
      ladder.size ? [...ladder].sort((a, b) => b[0] - a[0]).map(([n, names]) => <div key={n}>{n} 板 · {names.length} 只　{names.join('、')}</div>) : null)}
    {card('上涨 / 平盘 / 下跌', <><span className="tone-up">{safeText(breadth?.up)}</span> / {safeText(breadth?.flat)} / <span className="tone-down">{safeText(breadth?.down)}</span></>,
      breadth?.bands.length ? breadth.bands.map((band) => <div key={band.label} className="flex justify-between">{band.label}<span>{fmtInteger(band.count)}</span></div>) : '当日分档数据缺失')}
    {card('一字板', fmtInteger(stats.yizi), stocks?.filter((s) => s.yizi).map((s) => [s.name, boardName(s.boards), money(s.sealFundYuan)].join(' ')).join('、'))}
    {card('炸板', fmtInteger(brokenStocks?.length), brokenStocks?.length ? brokenStocks.map((s) =>
      <div key={s.code} className="flex justify-between"><span>{s.name}</span>首封 {safeText(s.firstSealTime)}<span>开板 {safeText(s.brokenCount)} 次</span></div>) : null)}
    {card('封单总额', money(stats.sealFundYuan), fundOrder.length ? fundOrder.map((s) => <div key={s.code} className="flex justify-between">{s.name}<span>{money(s.sealFundYuan)}</span></div>) : null)}
    {card('板块涨停', sectors.length ? sectors[0][0] + ' ' + sectors[0][1].length : '—',
      sectors.length ? sectors.map(([name, names]) => <div key={name}>{name} · {names.length} 只　{names.join('、')}</div>) : null)}
  </section>;
}

/** 涨停监控使用原始交易日作为数据边界，切换日期时卸载上一日请求。 */
export function LimitUpPage() {
  const [date, setDate] = useState('');
  return <LimitView key={date} date={date} selectDate={setDate}/>;
}

function LimitView({ date, selectDate }: { date: string; selectDate: (value: string) => void }) {
  const now = useNow(10_000);
  const today = chinaToday(now);
  const [dateInput, setDateInput] = useState(date);
  const [keyword, setKeyword] = useState('');
  const [onlyBoards, setOnlyBoards] = useState(false);
  const [onlyYizi, setOnlyYizi] = useState(false);
  const [sort, setSort] = useState<Sort>({ key: 'sealFundYuan', desc: true });
  const [current, setCurrent] = useState<string>();
  const pollMs = interval(now, date, current);
  const live = useLive(async (signal) => {
    const response = await api<MarketEnvelope<LimitUpData>>('/api/market/limit-up' + (date ? '?date=' + date : ''), { signal });
    if (!signal.aborted) setCurrent(response.data?.date);
    return response;
  }, [date], { pollMs, afterCompletion: true });
  const data = live.data?.data;
  const concepts = useConcepts(data?.date, data?.stocks, today);
  const incomplete = data?.date === today && data.stocks?.some((stock) => concepts[stock.code] === null);
  const term = keyword.trim().toLowerCase();
  const rows = orderRows((data?.stocks ?? []).filter((s) =>
    (!term || (s.code + s.name).toLowerCase().includes(term)) && (!onlyBoards || (s.boards ?? 0) >= 2) && (!onlyYizi || s.yizi)),
    sort, (stock) => sort.key === 'concepts' ? concepts[stock.code]?.[0]?.pct ?? null : stock[sort.key as Exclude<keyof typeof columns, 'concepts'>]);
  function download() {
    if (!data) return;
    exportBoard('涨停监控-' + data.date, rows.map((s) => ({
      交易日: data.date, 代码: s.code, 名称: s.name, '涨幅(%)': s.pct, 连板: s.boards, 统计天数: s.statDays, 统计板数: s.statCount,
      '总市值(元)': s.totalMarketCapYuan, '流通市值(元)': s.floatMarketCapYuan, 同花顺涨停原因: s.reason,
      相关强势概念: concepts[s.code]?.filter((x) => x.pct !== null).slice(0, 3).map((x) => x.name + fmtPct(x.pct)).join(' / ') ?? null,
      首次涨停: s.firstSealTime, 最后封板: s.lastSealTime, 炸板次数: s.brokenCount, '封单金额(元)': s.sealFundYuan, '封单占流通市值(%)': s.sealPct,
    })));
  }
  return <div className="board-page">
    <header className="board-strip justify-between">
      <form className="board-strip" onSubmit={(event) => {
        event.preventDefault();
        if (dateInput === date) live.refresh();
        else selectDate(dateInput);
      }}>
        <ChartNoAxesCombined size={18} className="text-up"/><h1>涨停监控</h1>
        <input aria-label="涨停交易日" className="t-input" type="date" max={today} value={dateInput || current || today} onChange={(e) => setDateInput(e.target.value)}/>
        <Btn type="submit">查询</Btn><Btn variant="ghost" onClick={() => { setDateInput(''); selectDate(''); if (!date) live.refresh(); }}>最新交易日</Btn>
      </form>
      <BoardActions time={live.data?.meta.fetchedAt} refresh={live.refresh} busy={live.loading || live.refreshing} onExport={download} disabled={!rows.length}/>
    </header>
    {live.loading && <div><Spinner/> 正在读取涨停池…</div>}
    {!!live.error && <InlineAlert tone="warn">{errorMessage(live.error)}{data && '，显示上次获取的数据'}</InlineAlert>}
    {live.data && !data && <ErrorBox error={new Error(live.data.meta.errors.join('；'))} title="涨停数据暂不可用" onRetry={live.refresh}/>}
    {data && <>
      <Metrics data={data}/>
      {!!live.data?.meta.errors.length && <InlineAlert tone="warn">{live.data.meta.errors.join('；')}</InlineAlert>}
      {incomplete && <InlineAlert tone="warn">部分股票的概念暂不可用，下次更新时重试。</InlineAlert>}
      <div className="board-strip justify-between">
        <div className="board-strip">
          <input className="t-input" aria-label="搜索涨停股" placeholder="搜索代码或名称" value={keyword} onChange={(e) => setKeyword(e.target.value)}/>
          <Btn aria-pressed={onlyBoards} variant={onlyBoards ? 'primary' : 'secondary'} onClick={() => setOnlyBoards(!onlyBoards)}>仅看连板</Btn>
          <Btn aria-pressed={onlyYizi} variant={onlyYizi ? 'primary' : 'secondary'} onClick={() => setOnlyYizi(!onlyYizi)}>仅看一字板</Btn>
          {data.stocks && <span>{rows.length} / {data.stocks.length} 只</span>}
        </div>
        <span className="text-[11px] text-terminal-text-2">{data.date} · 非 ST 去重 · 原因来自同花顺 · {data.date !== today ? '历史概念未核验' : '概念来自东财'} · {pollMs ? (pollMs === 10000 ? '10 秒刷新' : '5 分钟刷新') : '历史查询'}</span>
      </div>
      <BoardTable columns={columns} sort={sort} onSort={setSort} empty={!data.stocks ? '涨停池暂不可用' : !rows.length ? '当前条件下没有股票' : undefined}>
        {rows.map((s) => <tr key={s.code}>
          <td><StockLink code={s.code} name={s.name}/><div className="font-semibold">{s.name} {s.yizi && <span className="text-gold">一字</span>}</div></td>
          <td className={toneClass(s.pct)}>{fmtPct(s.pct)}</td>
          <td>{boardName(s.boards)}{s.statDays !== null && s.statCount !== null && <small>{s.statDays} 天 {s.statCount} 板</small>}</td>
          <td>{money(s.totalMarketCapYuan)}<small>流通 {money(s.floatMarketCapYuan)}</small></td>
          <td className="board-text">{s.reason ?? '—'}{s.clsReason && <div className="text-gold">财联社：{s.clsReason}</div>}</td>
          <td className="board-text">{data.date === today ? <ConceptCell items={concepts[s.code]} name={s.name}/> : '—'}</td>
          <td>{s.firstSealTime ?? '—'}</td><td>{s.lastSealTime ?? '—'}</td><td>{s.brokenCount ?? '—'}</td>
          <td>{money(s.sealFundYuan)}<small>占流通 {fmtPct(s.sealPct, 3, false)}</small></td>
        </tr>)}
      </BoardTable>
    </>}
  </div>;
}
