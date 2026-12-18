import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorMessage } from './api';
import { useLive } from './hooks';
import { chinaToday, classNames, fmtDateTime, safeText } from './format';
import type { MarketEnvelope } from './types';
import { classifyStatus, columnLabel, extractTable } from './market';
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

function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00+08:00`);
  if (Number.isNaN(d.getTime())) return false;
  return d.toISOString().slice(0, 10) === value;
}

function rowMatches(row: Record<string, unknown>, columns: string[], keyword: string): boolean {
  const needle = keyword.toLowerCase();
  for (const column of columns) {
    const value = row[column];
    if (value === null || value === undefined) continue;
    const text = `${columnLabel(column)} ${safeText(value)} ${column}`.toLowerCase();
    if (text.includes(needle)) return true;
  }
  return false;
}

export function AuctionPage() {
  const toast = useToast();
  const today = chinaToday();
  const [date, setDate] = useState(today);
  const [dateInput, setDateInput] = useState(today);
  const [dateError, setDateError] = useState('');
  const [keyword, setKeyword] = useState('');

  const live = useLive<MarketEnvelope>(
    (signal) => api<MarketEnvelope>(`/api/auction?date=${encodeURIComponent(date)}`, { signal }),
    [date],
    { pollMs: 60_000 },
  );

  const raw = live.data?.data;
  const meta = live.data?.meta;
  const auctionSummary = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as { summary?: unknown; unverified?: unknown; notComputed?: unknown; complete?: boolean; candidateThemes?: unknown; themeEvidence?: unknown; provisionalThemes?: unknown }
    : null;
  const candidates = Array.isArray(auctionSummary?.candidateThemes)
    ? auctionSummary.candidateThemes.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : [];
  const themeEvidence = auctionSummary?.themeEvidence && typeof auctionSummary.themeEvidence === 'object'
    ? auctionSummary.themeEvidence as Record<string, unknown>
    : null;
  const provisional = auctionSummary?.provisionalThemes && typeof auctionSummary.provisionalThemes === 'object'
    ? auctionSummary.provisionalThemes as Record<string, unknown>
    : null;
  const fermentation = Array.isArray(provisional?.fermentation) ? provisional.fermentation.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object') : [];
  const provisional20 = Array.isArray(provisional?.strategy20cm) ? provisional.strategy20cm.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object') : [];
  const provisionalMain = Array.isArray(provisional?.strategyPositionBoard) ? provisional.strategyPositionBoard.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object') : [];
  const skippedThemes = Array.isArray(provisional?.skippedThemes) ? provisional.skippedThemes.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object') : [];
  const status = classifyStatus(meta?.status);
  const table = useMemo(() => extractTable(raw), [raw]);
  const hasTable = table.columns.length > 0 && table.rows.length > 0;
  const filteredRows = useMemo(() => {
    const term = keyword.trim();
    if (!term || !hasTable) return table.rows;
    return table.rows.filter((row) => rowMatches(row, table.columns, term));
  }, [keyword, table, hasTable]);
  const filteredTable = useMemo(() => ({ ...table, rows: filteredRows }), [table, filteredRows]);
  const isBadMeta = Boolean(meta && status.tone === 'bad');
  const rawIsEmpty = raw === null || raw === undefined || (Array.isArray(raw) && raw.length === 0) || (typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw as object).length === 0);

  const applyDate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = dateInput.trim();
    if (!isValidDateString(value)) {
      setDateError('请输入有效日期，格式为 YYYY-MM-DD');
      return;
    }
    setDateError('');
    if (value === date) live.refresh();
    else setDate(value);
  };

  const jumpToToday = () => {
    const now = chinaToday();
    setDateInput(now);
    setDateError('');
    setKeyword('');
    if (now !== date) setDate(now);
    else live.refresh();
  };

  const exportCsv = () => {
    if (!hasTable || filteredRows.length === 0) {
      toast('当前没有可导出的竞价筛选结果', 'warn');
      return;
    }
    const csv = buildCsv(filteredTable);
    if (!csv) {
      toast('当前没有可导出的竞价筛选结果', 'warn');
      return;
    }
    try {
      const filename = csvFilename('kline-auction', date);
      downloadTextFile(filename, csv, 'text/csv;charset=utf-8');
      toast(`已生成 ${filename}（${filteredRows.length} 行）`, 'success');
    } catch (err) {
      toast(`CSV 导出失败：${errorMessage(err)}`, 'error');
    }
  };

  return (
    <div className="page-body">
      <div className="page-toolbar">
        <div className="page-toolbar-copy">
          <span className="count-chip"><Icon name="auction" size={14} />交易日 <strong>{date}</strong></span>
          <span className="page-toolbar-sep" aria-hidden="true" />
          <span className="muted small">集合竞价筛选结果由后端按日期返回，页面可见时每 60 秒静默刷新</span>
        </div>
        <div className="page-toolbar-actions">
          <Button icon="refresh" size="sm" loading={live.refreshing} onClick={live.refresh}>刷新</Button>
          <Button icon="download" size="sm" variant="primary" disabled={!hasTable || filteredRows.length === 0 || live.loading} onClick={exportCsv}>导出 CSV</Button>
        </div>
      </div>

      <section className="card auction-controls" aria-label="竞价筛选条件">
        <form className="auction-date-form" onSubmit={applyDate} noValidate>
          <label htmlFor="auction-date" className="seg-label">交易日</label>
          <div className="date-input-group">
            <input
              id="auction-date"
              type="date"
              value={dateInput}
              max={today}
              onChange={(event) => { setDateInput(event.target.value); if (dateError) setDateError(''); }}
              className={dateError ? 'invalid' : ''}
              aria-invalid={Boolean(dateError)}
            />
            <Button type="submit" size="sm" variant="primary" icon="search">查询竞价</Button>
            <Button type="button" size="sm" variant="ghost" onClick={jumpToToday}>回到今天</Button>
          </div>
          <span className="muted small">日期按 A 股交易日（Asia/Shanghai）选择</span>
        </form>
        <div className="auction-search">
          <label htmlFor="auction-keyword" className="sr-only">在结果中筛选</label>
          <div className="input-wrap input-wrap-sm">
            <span className="input-leading"><Icon name="search" size={15} /></span>
            <input
              id="auction-keyword"
              type="search"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="在结果中筛选代码、名称或原因…"
              disabled={!hasTable}
            />
          </div>
          {keyword ? <button type="button" className="chip-clear" onClick={() => setKeyword('')} aria-label="清除筛选关键词">清除</button> : null}
        </div>
        {dateError ? <div className="form-error-line" role="alert"><Icon name="alert" size={14} />{dateError}</div> : null}
      </section>

      {live.error ? (
        <Notice
          tone="warn"
          title={live.data ? '竞价数据刷新失败，当前展示上一次成功获取的数据' : '竞价数据加载失败'}
          action={<Button size="sm" variant="ghost" icon="refresh" onClick={live.refresh}>重试</Button>}
        >
          {errorMessage(live.error)}
        </Notice>
      ) : null}
      {isBadMeta ? (
        <Notice tone="error" title="后端报告竞价数据异常，以下内容可能不完整">状态：{String(meta?.status)}</Notice>
      ) : null}
      {auctionSummary ? (
        <Notice tone="warn" title={auctionSummary.complete === true ? '竞价结果' : '本页只展示可验证的竞价一字板，原版题材爆发策略尚未计算'}>
          {typeof auctionSummary.summary === 'string' ? auctionSummary.summary : ''}
          {auctionSummary.unverified ? <ul className="table-footnote">{Array.isArray(auctionSummary.unverified) ? auctionSummary.unverified.map((x) => <li key={String(x)}>{String(x)}</li>) : <li>{String(auctionSummary.unverified)}</li>}</ul> : null}
          <p className="muted small">未计算的题材发酵和两条交易策略不表示“没有符合条件的标的”。历史覆盘仅使用该日可核验的数据，缺少 09:25 或概念成分时标注缺口。此页不构成买卖建议。</p>
        </Notice>
      ) : null}
      {candidates.length > 0 ? (
        <section className="card auction-themes-card" aria-labelledby="auction-themes-title">
          <div className="card-head">
            <div>
              <div className="eyebrow">CURRENT THEME SNAPSHOT · 仅当日概念快照</div>
              <h2 className="card-title" id="auction-themes-title">同题材竞价一字候选</h2>
            </div>
            <span className="pill pill-warn">当前时点 · 非历史成分</span>
          </div>
          <Notice tone="warn" title="只是按当前精准概念分组，不是原版题材发酵策略的完成品">
            同题材至少两只 09:25 竞价一字仅是可核验候选。概念来自当前 F10 快照，不是目标日当时的历史成分库
            {themeEvidence ? `；本次覆盖 ${String(themeEvidence.coveredStocks)} / ${String(themeEvidence.totalStocks)} 只一字股${themeEvidence.truncated ? '，上游分页被截断' : ''}` : ''}
            。不能据此判定此前 20 日“从未发酵”，也没有执行题材发酵与两个买入条件；结果不构成买卖建议。
          </Notice>
          <div className="auction-theme-grid">
            {candidates.map((theme) => {
              const members = Array.isArray(theme.yiziStocks) ? theme.yiziStocks.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
              return (
                <article key={String(theme.name)} className="auction-theme-item">
                  <div className="auction-theme-head"><h3>{String(theme.name || '未命名概念')}</h3><strong>{String(theme.yiziCount ?? members.length)} 只一字</strong></div>
                  <ul>
                    {members.map((member) => (
                      <li key={String(member.code)}>
                        <span>{String(member.name || member.code)} <code>{String(member.code)}</code></span>
                        <span className={classNames(typeof member.openPct === 'number' && member.openPct > 0 ? 'tone-up' : typeof member.openPct === 'number' && member.openPct < 0 ? 'tone-down' : '')}>{typeof member.openPct === 'number' ? `${member.openPct > 0 ? '+' : ''}${member.openPct.toFixed(2)}%` : '开盘—'}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              );
            })}
          </div>
          <p className="muted small">覆盖不足、源截断或未映射的概念不能视为不存在；原策略字段仍见未计算说明。</p>
          {provisional ? (
            <div className="auction-provisional">
              <h3>辅助回溯：仅当前成分，非历史时点复现</h3>
              <p className="muted small">系统用当前 F10 成分回看此前 20 个交易日涨停池。它既不是当时成分，也不是历史策略回测，只供观察；原有完整策略仍标为未计算。</p>
              {fermentation.map((f) => {
                const result = f.result && typeof f.result === 'object' ? f.result as Record<string, unknown> : {};
                const state = result.fermented === true ? '当前成分回溯曾达到发酵阈值' : result.fermented === false ? '完整20日窗口内未达到阈值' : '窗口不完整，无法判定未发酵';
                return <div className="auction-ferment-row" key={String(f.name)}><strong>{String(f.name)}</strong><span>{state}</span><small>{String(result.observedDays ?? '—')}/{String(result.requestedDays ?? '—')} 日 · 最高涨停交集 {String(result.maxZtCount ?? '—')} 只 · 最高一字交集 {String(result.maxYiziCount ?? '—')} 只</small></div>;
              })}
              {skippedThemes.length > 0 ? <ul className="auction-skip-list">{skippedThemes.map((t) => <li key={String(t.name)}>{String(t.name)}：{String(t.reason)}</li>)}</ul> : null}
              {provisional20.length + provisionalMain.length > 0 ? (
                <div className="auction-provisional-results">
                  <strong>当前成分回溯候选</strong>
                  <ul>{([...provisional20.map((x) => ({ ...x, source: '20cm竞价条件' })), ...provisionalMain.map((x) => ({ ...x, source: '主板昨日上板' }))] as Array<Record<string, unknown>>).map((x) => <li key={`${String(x.source)}-${String(x.code)}`}>{String(x.name)} <code>{String(x.code)}</code> · {String(x.source)} · 题材 {Array.isArray(x.themes) ? x.themes.map(String).join('、') : '—'} · 竞价 {typeof x.openPct === 'number' ? `${x.openPct > 0 ? '+' : ''}${x.openPct.toFixed(2)}%` : '—'}</li>)}</ul>
                </div>
              ) : <p className="muted small">本次没有通过辅助回溯条件的结果；不表示原版完整策略也没有结果。</p>}
              {Array.isArray(provisional.notes) ? <p className="muted small">{provisional.notes.map(String).join(' ')}</p> : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {live.loading && !live.data ? (
        <div className="card"><LoadingBlock label="正在加载竞价筛选结果…" rows={6} /></div>
      ) : live.error && !live.data ? (
        <div className="card"><ErrorState error={live.error} title="竞价数据加载失败" onRetry={live.refresh} /></div>
      ) : live.data && !hasTable ? (
        <>
          <div className="card">
            <EmptyState
              icon="auction"
              title={rawIsEmpty ? `${date} 暂无竞价筛选数据` : '竞价筛选字段未识别'}
              description={
                rawIsEmpty
                  ? '后端返回了空的 data。该日期可能不是交易日，或数据源尚未生成该日的竞价筛选结果。可以更换日期后重试。'
                  : '已收到竞价响应，但未能解析出可展示的记录。请展开下方原始 JSON 核对字段。'
              }
              action={<Button size="sm" icon="refresh" onClick={live.refresh}>重新获取</Button>}
            />
          </div>
          <MetaBar meta={meta} />
          <RawData data={raw} title="竞价原始数据（data）" defaultOpen />
        </>
      ) : live.data ? (
        <>
          <section className="card auction-card" aria-labelledby="auction-table-title">
            <div className="card-head">
              <div>
                <div className="eyebrow">AUCTION SCREENER</div>
                <h2 className="card-title" id="auction-table-title">竞价筛选结果</h2>
              </div>
              <span className="card-note">
                {keyword.trim()
                  ? `筛选出 ${filteredRows.length} / ${table.rows.length} 条`
                  : `共 ${table.rows.length} 条`}
                {live.updatedAt ? ` · 上次刷新 ${fmtDateTime(live.updatedAt)}` : ''}
              </span>
            </div>

            {filteredRows.length === 0 ? (
              <EmptyState
                icon="search"
                compact
                title={`没有匹配“${keyword.trim()}”的记录`}
                description="筛选只作用于本次接口返回的结果，不会改变后端查询条件。"
                action={<Button size="sm" variant="secondary" onClick={() => setKeyword('')}>清除关键词</Button>}
              />
            ) : (
              <DynamicTable table={filteredTable} dense caption={`${date} 竞价筛选结果`} />
            )}
            <div className="table-footnote">
              <Icon name="info" size={13} />
              <span>
                {table.flattened ? '该响应的 data 不是数组结构，已按“字段 / 值”展开。' : '表头优先使用常见中文字段名，原文键名保留在表头下方；关键词筛选仅作用于当前已返回的数据。'}
                导出为 UTF-8 CSV，并已对公式注入字符做转义防护。
              </span>
            </div>
          </section>

          <MetaBar meta={meta} />
          <RawData data={raw} title="竞价原始数据（data）" />
        </>
      ) : null}
    </div>
  );
}
