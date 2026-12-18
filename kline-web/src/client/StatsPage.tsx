import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorMessage } from './api';
import { useLive } from './hooks';
import { classNames, chinaToday, fmtDateTime } from './format';
import type { MarketEnvelope } from './types';
import { classifyStatus, extractTable } from './market';
import { buildCsv, csvFilename, downloadTextFile } from './csv';
import {
  Button,
  DynamicTable,
  EmptyState,
  ErrorState,
  Icon,
  LoadingBlock,
  MetaBar,
  Notice,
  RawData,
  useToast,
} from './ui';

const QUICK_DAYS = [5, 10, 15];
const MAX_DAYS = 15;

export function StatsPage() {
  const toast = useToast();
  const [days, setDays] = useState(10);
  const [daysInput, setDaysInput] = useState('10');
  const [daysError, setDaysError] = useState('');
  const [exportedNote, setExportedNote] = useState('');

  const live = useLive<MarketEnvelope>(
    (signal) => api<MarketEnvelope>(`/api/stats?days=${days}`, { signal }),
    [days],
    { pollMs: 60_000 },
  );

  const raw = live.data?.data;
  const statsNotes = useMemo(() => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const rows = (raw as Record<string, unknown>).rows;
    return Array.isArray(rows) ? ['统计口径：非 ST 去重；历史缺口不填零。成交额单位为亿元，昨炸板表现依赖逐只日线核验。'] : [];
  }, [raw]);
  const meta = live.data?.meta;
  const status = classifyStatus(meta?.status);
  const table = useMemo(() => extractTable(raw), [raw]);
  const hasTable = table.columns.length > 0 && table.rows.length > 0;
  const isBadMeta = Boolean(meta && status.tone === 'bad');
  const rawIsEmpty = raw === null || raw === undefined || (Array.isArray(raw) && raw.length === 0) || (typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw as object).length === 0);

  const applyDays = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = daysInput.trim();
    if (!/^\d+$/.test(trimmed)) {
      setDaysError('请输入 1 到 120 之间的整数天数');
      return;
    }
    const next = Number(trimmed);
    if (!Number.isInteger(next) || next < 1 || next > MAX_DAYS) {
      setDaysError(`天数需在 1 到 ${MAX_DAYS} 之间`);
      return;
    }
    setDaysError('');
    if (next !== days) setDays(next);
    else live.refresh();
  };

  const chooseQuickDays = (value: number) => {
    setDaysError('');
    setDaysInput(String(value));
    if (value !== days) setDays(value);
    else live.refresh();
  };

  const handleExport = () => {
    if (!hasTable) {
      toast('当前没有可导出的统计数据', 'warn');
      return;
    }
    const csv = buildCsv(table);
    if (!csv) {
      toast('当前没有可导出的统计数据', 'warn');
      return;
    }
    const filename = csvFilename('kline-stats', `${days}d-${chinaToday()}`);
    try {
      downloadTextFile(filename, csv, 'text/csv;charset=utf-8');
      const note = `已生成 ${filename}（${table.rows.length} 行 × ${table.columns.length} 列）`;
      setExportedNote(note);
      toast(note, 'success');
    } catch (err) {
      toast(`CSV 导出失败：${errorMessage(err)}`, 'error');
    }
  };

  return (
    <div className="page-body">
      <div className="page-toolbar">
        <div className="page-toolbar-copy">
          <span className="count-chip"><Icon name="stats" size={14} />最近 <strong>{days}</strong> 天</span>
          <span className="page-toolbar-sep" aria-hidden="true" />
          <span className="muted small">基础统计来自后端 /api/stats，字段随后端返回；页面可见时每 60 秒轮询</span>
        </div>
        <div className="page-toolbar-actions">
          <Button icon="refresh" size="sm" loading={live.refreshing} onClick={live.refresh}>刷新</Button>
          <Button icon="download" size="sm" variant="primary" disabled={!hasTable || live.loading} onClick={handleExport}>导出 CSV</Button>
        </div>
      </div>

      <section className="card stats-controls" aria-label="统计条件">
        <form className="stats-days-form" onSubmit={applyDays} noValidate>
          <label htmlFor="stats-days" className="seg-label">统计天数</label>
          <div className="days-input-group">
            <input
              id="stats-days"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_DAYS}
              step={1}
              value={daysInput}
              onChange={(event) => { setDaysInput(event.target.value); if (daysError) setDaysError(''); }}
              aria-invalid={Boolean(daysError)}
              className={daysError ? 'invalid' : ''}
            />
            <Button type="submit" size="sm" variant="secondary">应用</Button>
          </div>
          <div className="quick-days">
            {QUICK_DAYS.map((value) => (
              <button
                type="button"
                key={value}
                className={classNames('quick-pill', days === value && 'active')}
                aria-pressed={days === value}
                onClick={() => chooseQuickDays(value)}
              >
                {value} 天
              </button>
            ))}
          </div>
              <span className="muted small">最近 1–{MAX_DAYS} 个交易日</span>
        </form>
        {daysError ? <div className="form-error-line" role="alert"><Icon name="alert" size={14} />{daysError}</div> : null}
      </section>

      {live.error ? (
        <Notice
          tone="warn"
          title={live.data ? '统计刷新失败，当前展示上一次成功获取的数据' : '统计数据加载失败'}
          action={<Button size="sm" variant="ghost" icon="refresh" onClick={live.refresh}>重试</Button>}
        >
          {errorMessage(live.error)}
        </Notice>
      ) : null}
      {isBadMeta ? (
        <Notice tone="error" title="后端报告统计数据异常，以下内容可能不完整">状态：{String(meta?.status)}</Notice>
      ) : null}

      {live.loading && !live.data ? (
        <div className="card"><LoadingBlock label="正在加载基础统计…" rows={6} /></div>
      ) : live.error && !live.data ? (
        <div className="card"><ErrorState error={live.error} title="基础统计加载失败" onRetry={live.refresh} /></div>
      ) : live.data && !hasTable ? (
        <>
          <div className="card">
            <EmptyState
              icon="stats"
              title={rawIsEmpty ? `最近 ${days} 天暂无统计数据` : '统计字段未识别'}
              description={
                rawIsEmpty
                  ? '后端返回了空的 data，当前区间没有可展示的统计数据。可尝试调整天数后重新获取。'
                  : '已收到统计响应，但未能解析出表格字段或标量字段。请展开下方原始 JSON 核对。'
              }
              action={<Button size="sm" icon="refresh" onClick={live.refresh}>重新获取</Button>}
            />
          </div>
          <MetaBar meta={meta} />
          <RawData data={raw} title="统计原始数据（data）" defaultOpen />
        </>
      ) : live.data ? (
        <>
          <section className="card stats-card" aria-labelledby="stats-table-title">
            <div className="card-head">
              <div>
                <div className="eyebrow">BASIC STATISTICS</div>
                <h2 className="card-title" id="stats-table-title">统计明细</h2>
              </div>
              <span className="card-note">
                {table.rows.length} 行 × {table.columns.length} 列
                {live.updatedAt ? ` · 上次刷新 ${fmtDateTime(live.updatedAt)}` : ''}
              </span>
            </div>
            {statsNotes.map((note) => <p className="card-note" key={note}>{note}</p>)}
            <DynamicTable table={table} caption={`最近 ${days} 天基础统计`} />
            <div className="table-footnote">
              <Icon name="info" size={13} />
              <span>
                {table.flattened
                  ? '该响应的 data 不是数组结构，已按“字段 / 值”展开。'
                  : `列名优先使用常见中文字段名，原文键名保留在表头下方。`}
                CSV 导出为 UTF-8，并对以 = + - @ 等开头的文本单元格做了公式注入防护。
              </span>
            </div>
          </section>

          <div className="export-strip">
            <div>
              <strong>需要离线分析？</strong>
              <span className="muted small">{exportedNote || '导出当前表格为 CSV（含表头，使用中文字段名与原始值）。'}</span>
            </div>
            <Button icon="download" variant="secondary" disabled={!hasTable || live.loading} onClick={handleExport}>导出 CSV</Button>
          </div>

          <MetaBar meta={meta} />
          <RawData data={raw} title="统计原始数据（data）" />
        </>
      ) : null}
    </div>
  );
}
