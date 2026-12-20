import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Download, Filter, RefreshCw, Search } from 'lucide-react';
import { api, errorMessage } from '../api';
import { useLive } from '../hooks';
import { chinaToday, fmtDateTime, safeText } from '../format';
import { columnLabel, extractTable } from '../market';
import { buildCsv, csvFilename, downloadTextFile } from '../csv';
import type { MarketEnvelope } from '../types';
import {
  Badge,
  Btn,
  CompactDynamicTable,
  EmptyBox,
  ErrorBox,
  InlineAlert,
  Spinner,
  useToast,
} from '../components/TerminalPrimitives';

function rowMatches(row: Record<string, unknown>, columns: string[], keyword: string): boolean {
  const needle = keyword.toLowerCase();
  for (const col of columns) {
    const val = row[col];
    if (val === null || val === undefined) continue;
    if (`${columnLabel(col)} ${safeText(val)} ${col}`.toLowerCase().includes(needle)) return true;
  }
  return false;
}

/** 集合竞价筛选页（#/auction）：09:25 一字板核验表 + 同题材候选 + 当前成分回溯。 */
export function AuctionPage() {
  const toast = useToast();
  const today = chinaToday();
  const [date, setDate] = useState(today);
  const [dateInput, setDateInput] = useState(today);
  const [keyword, setKeyword] = useState('');

  const live = useLive<MarketEnvelope>(
    (signal) => api<MarketEnvelope>(`/api/auction?date=${encodeURIComponent(date)}`, { signal }),
    [date],
    { pollMs: 60_000 },
  );

  const raw = live.data?.data;
  const auctionObj =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as {
          summary?: string;
          complete?: boolean;
          candidateThemes?: Array<Record<string, unknown>>;
          provisionalThemes?: Record<string, unknown>;
        })
      : null;

  const candidates = Array.isArray(auctionObj?.candidateThemes) ? auctionObj!.candidateThemes : [];
  const provisional = auctionObj?.provisionalThemes ?? null;
  const fermentation = Array.isArray(provisional?.fermentation) ? (provisional!.fermentation as Array<Record<string, unknown>>) : [];

  const table = useMemo(() => extractTable(raw), [raw]);
  const hasTable = table.columns.length > 0 && table.rows.length > 0;
  const filteredRows = useMemo(() => {
    const term = keyword.trim();
    if (!term || !hasTable) return table.rows;
    return table.rows.filter((r) => rowMatches(r, table.columns, term));
  }, [keyword, table, hasTable]);
  const filteredTable = useMemo(() => ({ ...table, rows: filteredRows }), [table, filteredRows]);

  const applyDate = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
      toast('请选择有效日期（YYYY-MM-DD）', 'warn');
      return;
    }
    if (dateInput === date) live.refresh();
    else setDate(dateInput);
  };

  const handleExport = () => {
    if (!hasTable || filteredRows.length === 0) return;
    const csv = buildCsv(filteredTable);
    if (!csv) return;
    const filename = csvFilename('kline-auction', date);
    downloadTextFile(filename, csv, 'text/csv;charset=utf-8');
    toast(`已导出 ${filename}（${filteredRows.length} 行）`, 'success');
  };

  const jumpToTerminal = (code: string, name?: string) => {
    window.location.hash = `#/terminal?code=${encodeURIComponent(code)}${name ? `&name=${encodeURIComponent(name)}` : ''}`;
  };

  return (
    <div className="p-4 space-y-3 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Filter size={15} className="text-gold" />
          <h2 className="text-[14px] font-semibold text-terminal-text">集合竞价筛选（09:25 一字板）</h2>
          <Badge tone="gold">仅核验事实层 · 非投资建议</Badge>
          {live.updatedAt ? <span className="num text-[11px] text-terminal-muted">{fmtDateTime(live.updatedAt)}</span> : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <form onSubmit={applyDate} className="flex items-center gap-1.5">
            <input
              type="date"
              value={dateInput}
              max={today}
              onChange={(e) => setDateInput(e.target.value)}
              aria-label="竞价交易日"
              className="t-input !py-1 text-[12px] num"
            />
            <Btn type="submit" size="xs" variant="secondary">查询</Btn>
            <Btn
              size="xs"
              variant="ghost"
              onClick={() => {
                setDateInput(today);
                setDate(today);
              }}
            >
              今日
            </Btn>
          </form>

          <div className="relative">
            <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-terminal-muted" />
            <input
              type="search"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="筛选代码/名称…"
              className="t-input !py-1 !pl-6 w-36 text-[12px]"
            />
          </div>

          <Btn size="xs" variant="secondary" loading={live.refreshing} onClick={live.refresh}>
            <RefreshCw size={12} />刷新
          </Btn>
          <Btn size="xs" variant="primary" disabled={!hasTable || filteredRows.length === 0} onClick={handleExport}>
            <Download size={12} />导出 CSV
          </Btn>
        </div>
      </div>

      {live.error ? <InlineAlert tone="warn" title="竞价数据刷新异常">{errorMessage(live.error)}</InlineAlert> : null}

      {/* 同题材一字候选卡片（仅最新交易日快照） */}
      {candidates.length > 0 ? (
        <div className="rounded border border-terminal-border bg-terminal-panel p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-terminal-text">同题材竞价一字候选（≥2 只一字）</span>
            <Badge tone="gold">当日 F10 概念快照 · 非历史成分</Badge>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
            {candidates.map((item, idx) => {
              const name = safeText(item.theme ?? item.name);
              const count = safeText(item.count ?? item.boardCount);
              const stocks = Array.isArray(item.stocks) ? item.stocks : [];
              return (
                <div key={`${name}-${idx}`} className="rounded border border-terminal-border/80 bg-terminal-panel-2/50 px-3 py-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-terminal-text">{name}</span>
                    <Badge tone="up">{count} 只一字</Badge>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {stocks.map((st, sIdx) => {
                      const s = st as Record<string, unknown>;
                      const code = typeof s.code === 'string' ? s.code : '';
                      const sname = typeof s.name === 'string' ? s.name : code;
                      return (
                        <button
                          key={`${code}-${sIdx}`}
                          type="button"
                          onClick={() => code && jumpToTerminal(code, sname)}
                          className="rounded bg-terminal-panel px-1.5 py-0.5 text-[11px] text-[#7ea4ff] hover:underline cursor-pointer"
                        >
                          {sname}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 当前成分 20 日回溯发酵证据 */}
      {fermentation.length > 0 ? (
        <div className="rounded border border-terminal-border bg-terminal-panel p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-terminal-text">候选题材近 20 日发酵回溯（当前成分）</span>
            <span className="text-[11px] text-terminal-muted">单日涨停≥5 或一字≥2 判为已发酵</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[12px]">
            {fermentation.map((f, idx) => (
              <div key={idx} className="flex items-center justify-between rounded bg-terminal-panel-2/50 px-3 py-1.5">
                <span className="font-medium text-terminal-text">{safeText(f.theme)}</span>
                <span className="num text-[11px] text-terminal-text-2">
                  最高涨停 {safeText(f.maxZt)} · 一字 {safeText(f.maxOneWord)} ·{' '}
                  <strong className={f.fermented ? 'text-gold' : 'tone-up'}>{f.fermented ? '已发酵' : '未触发发酵阈值'}</strong>
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* 主表 */}
      {live.loading && !live.data ? (
        <div className="flex h-64 items-center justify-center gap-2 rounded border border-terminal-border bg-terminal-panel text-terminal-muted">
          <Spinner />正在加载 {date} 竞价筛选数据…
        </div>
      ) : live.error && !live.data ? (
        <div className="rounded border border-terminal-border bg-terminal-panel">
          <ErrorBox error={live.error} title="竞价筛选加载失败" onRetry={live.refresh} />
        </div>
      ) : !hasTable ? (
        <div className="rounded border border-terminal-border bg-terminal-panel">
          <EmptyBox title={`${date} 暂无符合 09:25 一字板核验条件的标的`} description={auctionObj?.summary || '非交易日或当日无一字板样本。'} />
        </div>
      ) : (
        <CompactDynamicTable table={filteredTable} onSelectCode={jumpToTerminal} maxHeightClass="max-h-[60vh]" />
      )}

      {auctionObj?.summary ? (
        <p className="text-[11px] text-terminal-muted">{auctionObj.summary}</p>
      ) : null}
    </div>
  );
}
