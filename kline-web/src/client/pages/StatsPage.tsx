import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { BarChart3, Download, RefreshCw } from 'lucide-react';
import { api, errorMessage } from '../api';
import { useLive } from '../hooks';
import { chinaToday, classNames, fmtDateTime } from '../format';
import { extractTable } from '../market';
import { buildCsv, csvFilename, downloadTextFile } from '../csv';
import type { MarketEnvelope } from '../types';
import {
  Btn,
  CompactDynamicTable,
  EmptyBox,
  ErrorBox,
  InlineAlert,
  Spinner,
  useToast,
} from '../components/TerminalPrimitives';

const QUICK_DAYS = [5, 10, 15];
const MAX_DAYS = 15;

/** 基础统计页（#/stats）：紧凑金融明细表 + UTF-8 防公式注入 CSV 导出。 */
export function StatsPage() {
  const toast = useToast();
  const [days, setDays] = useState(10);
  const [daysInput, setDaysInput] = useState('10');
  const [daysError, setDaysError] = useState('');

  const live = useLive<MarketEnvelope>(
    (signal) => api<MarketEnvelope>(`/api/stats?days=${days}`, { signal }),
    [days],
    { pollMs: 60_000 },
  );

  const raw = live.data?.data;
  const statsObj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { notes?: unknown[] }) : null;
  const notes = Array.isArray(statsObj?.notes) ? statsObj!.notes.map(String).filter(Boolean) : [];
  const metaErrors = Array.isArray(live.data?.meta?.errors) ? live.data!.meta!.errors.map(String).filter(Boolean) : [];
  const table = useMemo(() => extractTable(raw), [raw]);
  const hasTable = table.columns.length > 0 && table.rows.length > 0;

  const applyDays = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(daysInput.trim());
    if (!Number.isInteger(n) || n < 1 || n > MAX_DAYS) {
      setDaysError(`天数需为 1–${MAX_DAYS} 之间的整数`);
      return;
    }
    setDaysError('');
    if (n !== days) setDays(n);
    else live.refresh();
  };

  const handleExport = () => {
    if (!hasTable) return;
    const csv = buildCsv(table);
    if (!csv) return;
    const filename = csvFilename('kline-stats', `${days}d-${chinaToday()}`);
    downloadTextFile(filename, csv, 'text/csv;charset=utf-8');
    toast(`已导出 ${filename}（${table.rows.length} 行）`, 'success');
  };

  return (
    <div className="p-4 space-y-3 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 size={15} className="text-accent" />
          <h2 className="text-[14px] font-semibold text-terminal-text">市场基础统计</h2>
          <span className="num text-[11px] text-terminal-muted">
            最近 {days} 个交易日 {live.updatedAt ? `· 更新于 ${fmtDateTime(live.updatedAt)}` : ''}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded border border-terminal-border bg-terminal-panel overflow-hidden">
            {QUICK_DAYS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => { setDays(d); setDaysInput(String(d)); setDaysError(''); }}
                className={classNames(
                  'px-2.5 py-1 text-[11px] num cursor-pointer transition-colors',
                  days === d ? 'bg-accent text-white font-medium' : 'text-terminal-text-2 hover:bg-terminal-panel-2',
                )}
              >
                {d} 天
              </button>
            ))}
          </div>

          <form onSubmit={applyDays} className="flex items-center gap-1">
            <input
              type="number"
              min={1}
              max={MAX_DAYS}
              value={daysInput}
              onChange={(e) => setDaysInput(e.target.value)}
              aria-label="统计天数"
              className="t-input !py-1 w-14 num text-[12px]"
            />
            <Btn type="submit" size="xs" variant="secondary">查询</Btn>
          </form>

          <Btn size="xs" variant="secondary" loading={live.refreshing} onClick={live.refresh}>
            <RefreshCw size={12} />刷新
          </Btn>
          <Btn size="xs" variant="primary" disabled={!hasTable || live.loading} onClick={handleExport}>
            <Download size={12} />导出 CSV
          </Btn>
        </div>
      </div>

      {daysError ? <InlineAlert tone="error">{daysError}</InlineAlert> : null}
      {live.error && live.data ? (
        <InlineAlert tone="warn" title="统计刷新失败，保留上次快照">{errorMessage(live.error)}</InlineAlert>
      ) : null}

      {live.loading && !live.data ? (
        <div className="flex h-64 items-center justify-center gap-2 rounded border border-terminal-border bg-terminal-panel text-terminal-muted">
          <Spinner />正在加载基础统计…
        </div>
      ) : live.error && !live.data ? (
        <div className="rounded border border-terminal-border bg-terminal-panel">
          <ErrorBox error={live.error} title="基础统计加载失败" onRetry={live.refresh} />
        </div>
      ) : !hasTable ? (
        <div className="rounded border border-terminal-border bg-terminal-panel">
          <EmptyBox title={`最近 ${days} 天暂无统计数据`} action={<Btn size="sm" onClick={live.refresh}>重新获取</Btn>} />
        </div>
      ) : (
        <>
          <CompactDynamicTable table={table} maxHeightClass="max-h-[72vh]" />
          <div className="space-y-1 text-[11px] text-terminal-muted">
            <p>
              口径：非 ST 去重；成交额单位亿元；上游缺失历史字段标示为 “—” 不补零。CSV 导出含 UTF-8 BOM 及公式注入转义。
            </p>
            {notes.length > 0 ? <p>说明：{notes.join('；')}</p> : null}
            {metaErrors.length > 0 ? (
              <p className="text-gold">数据源提示：{metaErrors.slice(0, 3).join('；')}{metaErrors.length > 3 ? ` 等 ${metaErrors.length} 项` : ''}</p>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
