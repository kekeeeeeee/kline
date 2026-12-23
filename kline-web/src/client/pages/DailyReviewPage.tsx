import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  Copy,
  Download,
  FileText,
  Flame,
  History,
  Play,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import { api, errorMessage } from '../api';
import { chinaToday, classNames, fmtDateTime, fmtNumber, fmtPct, toneClass } from '../format';
import { downloadTextFile } from '../csv';
import type { MarketEnvelope } from '../types';
import type {
  DailyReviewReportData,
  ReviewStockBrief,
  StrictYiziStock,
  ThemeCycleDetailData,
  ThemeCycleStatus,
  ThemeDailyReviewItem,
  ThemeGainStock,
} from '../../shared/dailyReview';
import {
  Badge,
  Btn,
  EmptyBox,
  ErrorBox,
  InlineAlert,
  ModalDialog,
  Spinner,
  useToast,
} from '../components/TerminalPrimitives';

type ReviewDateEntry = {
  tradeDate: string;
  status: string;
  triggerSource: string;
  fetchedAt: string;
};

function statusBadge(status: ThemeCycleStatus): { label: string; tone: 'up' | 'accent' | 'down' } {
  if (status === 'starting') return { label: '启动日', tone: 'up' };
  if (status === 'active') return { label: '持续跟踪', tone: 'accent' };
  return { label: '已退潮', tone: 'down' };
}

function attributionSourceLabel(source: ThemeDailyReviewItem['attributionSource']) {
  if (source === 'kpl_his') return '开盘啦单股归属';
  if (source === 'em_f10_kpl_rank') return '东财 F10 按开盘啦强度择优';
  if (source === 'em_f10_tight') return '东财 F10 单股择优';
  return null;
}

function jumpToTerminal(code: string, name?: string) {
  window.location.hash = `#/terminal?code=${encodeURIComponent(code)}${name ? `&name=${encodeURIComponent(name)}` : ''}`;
}

function StockChip({
  code,
  name,
  extra,
  tone = 'neutral',
}: {
  code: string;
  name: string;
  extra?: string;
  tone?: 'up' | 'down' | 'gold' | 'accent' | 'neutral';
}) {
  const cls =
    tone === 'up'
      ? 'border-up/35 bg-up/10 text-terminal-text hover:bg-up/20'
      : tone === 'down'
        ? 'border-down/35 bg-down/10 text-terminal-text hover:bg-down/20'
        : tone === 'gold'
          ? 'border-gold/35 bg-gold/10 text-terminal-text hover:bg-gold/20'
          : tone === 'accent'
            ? 'border-accent/35 bg-accent/10 text-terminal-text hover:bg-accent/20'
            : 'border-terminal-border bg-terminal-panel-2 text-terminal-text hover:bg-terminal-panel-3';

  return (
    <button
      type="button"
      onClick={() => jumpToTerminal(code, name)}
      className={classNames(
        'inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] transition-colors cursor-pointer',
        cls,
      )}
    >
      <span className="font-medium text-[#7ea4ff]">{name}</span>
      <span className="num text-[10px] text-terminal-muted">{code.split('.')[0]}</span>
      {extra ? <span className="num text-[11px] font-medium">{extra}</span> : null}
    </button>
  );
}

function memberSourceLabel(source?: string | null): string | null {
  if (source === 'em_exact') return '东财精确成分';
  if (source === 'em_overlap') return '东财重合映射成分';
  if (source === 'kpl_core') return '开盘啦核心股池';
  if (source === 'zt_only') return '启动归属涨停股';
  return null;
}

function attributionSourcesLabel(sources?: Array<'kpl_reason' | 'em_f10'>): string | null {
  if (!sources?.length) return null;
  return sources.map((source) => source === 'kpl_reason' ? '开盘啦原因标签' : '东财 F10 概念').join(' + ');
}

function ThemeDetailCard({
  item,
  onOpenTrajectory,
}: {
  item: ThemeDailyReviewItem;
  onOpenTrajectory: (cycleId: string) => void;
}) {
  const badge = statusBadge(item.status);
  return (
    <div className="rounded border border-terminal-border bg-terminal-panel p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-terminal-border/60 pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-terminal-text">{item.themeName}</span>
          <Badge tone={badge.tone}>{badge.label}</Badge>
          <Badge tone={item.isStartDay ? 'up' : 'neutral'}>启动第 {item.dayIndex} 天</Badge>
          {item.association ? (
            <>
              <Badge tone="accent">强关联 {item.association.overlapPct}%</Badge>
              <span className="num text-[11px] text-terminal-text-2">
                主板块 {item.association.primaryName} · 启动日命中 {item.association.matchedZtCount}/{item.association.primaryZtCount} 只
              </span>
            </>
          ) : item.attributionSource ? (
            <Badge tone="accent">{attributionSourceLabel(item.attributionSource)}</Badge>
          ) : <Badge tone="neutral">原有跟踪</Badge>}
          {item.kplStrength ? <Badge tone="gold">KPL强度 {item.kplStrength}</Badge> : null}
          <span className="num text-[11px] text-terminal-muted">
            第 {item.cycleNo} 轮 · 启动日 {item.startDate} · 锁定成分 {item.membersCount} 只
            {item.memberSource && memberSourceLabel(item.memberSource) ? `（${memberSourceLabel(item.memberSource)}）` : ''}
            {attributionSourcesLabel(item.attributionSources) ? ` · 来源：${attributionSourcesLabel(item.attributionSources)}` : ''}
            {!item.membersComplete ? '（分页截断）' : ''}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-2 text-[11px] num">
            <span className="tone-up font-medium">涨停 {item.ztCount}</span>
            <span className="text-gold">未开板一字 {item.yiziCount}</span>
            <span className="text-terminal-muted">炸板 {item.zbCount}</span>
            <span className={item.dtCount > 0 ? 'tone-down font-medium' : 'text-terminal-muted'}>
              跌停 {item.dtCount}
            </span>
          </div>
          <Btn size="xs" variant="ghost" onClick={() => onOpenTrajectory(item.cycleId)}>
            <History size={12} />周期轨迹
          </Btn>
        </div>
      </div>

      {item.fadeReason ? (
        <InlineAlert tone="error" title="退潮信号触发">
          {item.fadeReason}
        </InlineAlert>
      ) : null}

      {/* 核心指标三栏：高度票 / 最高涨幅票 / 涨幅超过 40% */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5 text-[12px]">
        <div className="rounded border border-terminal-border/70 bg-terminal-panel-2/45 p-2.5 space-y-1">
          <div className="text-[11px] text-terminal-muted">板块高度票（连板最高）</div>
          {item.heightLeader ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {item.heightLeader.tied.map((s) => (
                <StockChip
                  key={s.code}
                  code={s.code}
                  name={s.name}
                  tone="up"
                  extra={`${item.heightLeader!.maxBoards}板${s.sealYi !== null ? ` · 封${s.sealYi.toFixed(2)}亿` : ''}`}
                />
              ))}
            </div>
          ) : (
            <span className="text-terminal-muted">当日板块无涨停高度票</span>
          )}
        </div>

        <div className="rounded border border-terminal-border/70 bg-terminal-panel-2/45 p-2.5 space-y-1">
          <div className="text-[11px] text-terminal-muted">最高涨幅票（按首板/启动口径）</div>
          {item.topGainer ? (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <StockChip
                  code={item.topGainer.code}
                  name={item.topGainer.name}
                  tone={item.topGainer.cumGainPct !== null && item.topGainer.cumGainPct >= 0 ? 'up' : 'down'}
                  extra={fmtPct(item.topGainer.cumGainPct, 2, true)}
                />
                <span className="num text-[11px] text-terminal-muted">
                  当日 {fmtPct(item.topGainer.dailyPct, 2, true)}
                </span>
              </div>
              <div className="text-[10px] text-terminal-muted num">
                {item.topGainer.baseKind === 'position_first_board'
                  ? `身位板(${item.topGainer.startDayBoards}板) · 从自身首板日 ${item.topGainer.originFirstBoardDate ?? '—'} 起（基准 ${item.topGainer.baseDate ?? '—'}）`
                  : `从启动日起（基准前收 ${item.topGainer.baseDate ?? '—'}）`}
                {item.topGainer.qfqVerified ? ' · 已前复权复核' : ''}
              </div>
            </div>
          ) : (
            <span className="text-terminal-muted">暂无有效累计涨幅数据</span>
          )}
        </div>

        <div className="rounded border border-terminal-border/70 bg-terminal-panel-2/45 p-2.5 space-y-1">
          <div className="flex items-center justify-between text-[11px] text-terminal-muted">
            <span>涨幅超过 40% 的个股</span>
            <span className="num font-medium text-terminal-text">{item.over40Stocks.length} 只</span>
          </div>
          {item.over40Stocks.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {item.over40Stocks.map((s: ThemeGainStock) => (
                <StockChip
                  key={s.code}
                  code={s.code}
                  name={s.name}
                  tone="gold"
                  extra={`${fmtPct(s.cumGainPct, 1, true)} (${s.baseKind === 'position_first_board' ? '身位首板起' : '启动日起'})`}
                />
              ))}
            </div>
          ) : (
            <span className="text-terminal-muted">暂无超过 40% 个股</span>
          )}
        </div>
      </div>

      {/* 启动日三项专项清单 */}
      {item.isStartDay ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5 rounded border border-up/25 bg-up/5 p-2.5 text-[12px]">
          <div className="space-y-1">
            <div className="text-[11px] font-medium text-up">
              启动日 · 涨停板数 &gt; 1（{item.startMultiBoardStocks.length} 只）
            </div>
            {item.startMultiBoardStocks.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {item.startMultiBoardStocks.map((s: ReviewStockBrief) => (
                  <StockChip
                    key={s.code}
                    code={s.code}
                    name={s.name}
                    tone="up"
                    extra={`${s.boards ?? '—'}板 · ${s.firstSealTime ?? '—'}`}
                  />
                ))}
              </div>
            ) : (
              <span className="text-terminal-muted">无（全部为首板启动）</span>
            )}
          </div>

          <div className="space-y-1">
            <div className="text-[11px] font-medium text-gold">
              启动日 · 未开板一字板（{item.startYiziStocks.length} 只）
            </div>
            {item.startYiziStocks.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {item.startYiziStocks.map((s: StrictYiziStock) => (
                  <StockChip
                    key={s.code}
                    code={s.code}
                    name={s.name}
                    tone="gold"
                    extra={`${s.boards ?? 1}板${s.sealYi !== null ? ` · 封${s.sealYi.toFixed(2)}亿` : ''}`}
                  />
                ))}
              </div>
            ) : (
              <span className="text-terminal-muted">无严格未开板一字板</span>
            )}
          </div>

          <div className="space-y-1">
            <div className="text-[11px] font-medium text-[#7ea4ff]">
              启动日 · 成交额 &gt; 30 亿且涨停（{item.startOver30YiZtStocks.length} 只）
            </div>
            {item.startOver30YiZtStocks.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {item.startOver30YiZtStocks.map((s: ReviewStockBrief) => (
                  <StockChip
                    key={s.code}
                    code={s.code}
                    name={s.name}
                    tone="accent"
                    extra={`${s.amountYi !== null ? `${s.amountYi.toFixed(1)}亿` : '—'} · ${s.boards ?? 1}板`}
                  />
                ))}
              </div>
            ) : (
              <span className="text-terminal-muted">无成交额超过 30 亿的涨停股</span>
            )}
          </div>
        </div>
      ) : null}

      {/* 当日跌停股（若有） */}
      {item.dtStocks.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
          <span className="text-down font-medium">板块跌停（{item.dtStocks.length} 只）：</span>
          {item.dtStocks.map((s) => (
            <StockChip
              key={s.code}
              code={s.code}
              name={s.name}
              tone="down"
              extra={fmtPct(s.pct, 2, true)}
            />
          ))}
        </div>
      ) : null}

      {item.notes.length > 0 ? (
        <div className="text-[11px] text-terminal-muted">口径提示：{item.notes.join('；')}</div>
      ) : null}
    </div>
  );
}

/** 盘后板块复盘与周期跟踪页（#/review）。 */
export function DailyReviewPage() {
  const toast = useToast();
  const today = chinaToday();
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [dateInput, setDateInput] = useState<string>(today);
  const [dates, setDates] = useState<ReviewDateEntry[]>([]);
  const [report, setReport] = useState<DailyReviewReportData | null>(null);
  const [metaErrors, setMetaErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [tab, setTab] = useState<'themes' | 'markdown'>('themes');
  const [trajectoryOpen, setTrajectoryOpen] = useState(false);
  const [trajectoryLoading, setTrajectoryLoading] = useState(false);
  const [trajectory, setTrajectory] = useState<ThemeCycleDetailData | null>(null);

  const loadDates = useCallback(async () => {
    try {
      const res = await api<{ dates: ReviewDateEntry[] }>('/api/market/review/dates');
      setDates(res.dates ?? []);
    } catch {
      // 日期索引加载失败不阻塞主报表展示
    }
  }, []);

  const loadReport = useCallback(async (targetDate?: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = targetDate ? `?date=${encodeURIComponent(targetDate)}` : '';
      const res = await api<MarketEnvelope<DailyReviewReportData>>(`/api/market/review${qs}`, { timeoutMs: 45_000 });
      setReport(res.data);
      const errs = Array.isArray(res.meta?.errors) ? res.meta!.errors.map(String) : [];
      setMetaErrors(errs);
      if (res.data?.tradeDate) {
        setSelectedDate(res.data.tradeDate);
        setDateInput(res.data.tradeDate);
      }
      await loadDates();
    } catch (err) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, [loadDates]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const handleQueryDate = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
      toast('请选择有效日期（YYYY-MM-DD）', 'warn');
      return;
    }
    void loadReport(dateInput);
  };

  const handleGenerate = async (dateToRun?: string) => {
    if (running) return;
    setRunning(true);
    try {
      const res = await api<MarketEnvelope<DailyReviewReportData>>('/api/market/review/run', {
        method: 'POST',
        body: dateToRun ? { date: dateToRun } : {},
        timeoutMs: 60_000,
      });
      setReport(res.data);
      const errs = Array.isArray(res.meta?.errors) ? res.meta!.errors.map(String) : [];
      setMetaErrors(errs);
      if (res.data?.tradeDate) {
        setSelectedDate(res.data.tradeDate);
        setDateInput(res.data.tradeDate);
      }
      await loadDates();
      toast(`已生成 ${res.data.tradeDate} 盘后板块复盘统计`, 'success');
    } catch (err) {
      toast(`生成复盘失败：${errorMessage(err)}`, 'error');
    } finally {
      setRunning(false);
    }
  };

  const openTrajectory = async (cycleId: string) => {
    setTrajectoryOpen(true);
    setTrajectoryLoading(true);
    setTrajectory(null);
    try {
      const res = await api<{ data: ThemeCycleDetailData }>(`/api/market/review/cycles/${encodeURIComponent(cycleId)}`);
      setTrajectory(res.data);
    } catch (err) {
      toast(`读取周期轨迹失败：${errorMessage(err)}`, 'error');
      setTrajectoryOpen(false);
    } finally {
      setTrajectoryLoading(false);
    }
  };

  const copyMarkdown = async () => {
    if (!report?.markdown) return;
    try {
      await navigator.clipboard.writeText(report.markdown);
      toast('Markdown 复盘简报已复制', 'success');
    } catch {
      toast('复制失败，请手动在 Markdown 视图全选复制', 'warn');
    }
  };

  const downloadMarkdown = () => {
    if (!report?.markdown) return;
    downloadTextFile(`a-share-review-${report.tradeDate}.md`, report.markdown, 'text/markdown;charset=utf-8');
  };

  const downloadCsv = () => {
    if (!report) return;
    window.open(`/api/market/review.csv?date=${encodeURIComponent(report.tradeDate)}`, '_blank', 'noopener');
  };

  const sortedSummaryRows = useMemo(() => report?.fermentedToday ?? [], [report]);

  return (
    <div className="p-4 space-y-3 max-w-[1600px] mx-auto">
      {/* 顶栏操作 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Flame size={15} className="text-up" />
          <h2 className="text-[14px] font-semibold text-terminal-text">盘后板块复盘与周期跟踪</h2>
          <Badge tone="up">唯一归属涨停 &gt; 8 家 · 每日新增最多 {report?.summary.maxNewThemesPerDay ?? 3} 个</Badge>
          <Badge tone="neutral">活跃跟踪上限 5 个</Badge>
          {report?.summary.attributionSource ? (
            <>
              <Badge tone="accent">{report.summary.attributionLabel ?? '单股唯一概念归属'}</Badge>
            </>
          ) : null}
          <Badge tone="gold">每个交易日 15:15 自动生成</Badge>
          {report?.fetchedAt ? (
            <span className="num text-[11px] text-terminal-muted">更新于 {fmtDateTime(report.fetchedAt)}</span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <form onSubmit={handleQueryDate} className="flex items-center gap-1.5">
            {dates.length > 0 ? (
              <select
                value={selectedDate}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val) {
                    setDateInput(val);
                    void loadReport(val);
                  }
                }}
                aria-label="已归档复盘日期"
                className="t-input !py-1 text-[12px] num"
              >
                {dates.map((d) => (
                  <option key={d.tradeDate} value={d.tradeDate}>
                    {d.tradeDate}
                  </option>
                ))}
                {selectedDate && !dates.some((d) => d.tradeDate === selectedDate) ? (
                  <option value={selectedDate}>{selectedDate}</option>
                ) : null}
              </select>
            ) : null}
            <input
              type="date"
              value={dateInput}
              max={today}
              onChange={(e) => setDateInput(e.target.value)}
              aria-label="复盘日期"
              className="t-input !py-1 text-[12px] num"
            />
            <Btn type="submit" size="xs" variant="secondary">
              <Calendar size={12} />查询
            </Btn>
          </form>

          <Btn size="xs" variant="primary" loading={running} onClick={() => void handleGenerate(dateInput)}>
            <Play size={12} />生成/重算当日
          </Btn>
          <Btn size="xs" variant="secondary" loading={loading} onClick={() => void loadReport(selectedDate || undefined)}>
            <RefreshCw size={12} />刷新
          </Btn>
          {report ? (
            <>
              <Btn size="xs" variant="secondary" onClick={downloadCsv}>
                <Download size={12} />CSV
              </Btn>
              <Btn size="xs" variant="secondary" onClick={downloadMarkdown}>
                <FileText size={12} />MD
              </Btn>
            </>
          ) : null}
        </div>
      </div>

      {metaErrors.length > 0 ? (
        <InlineAlert tone="warn" title="部分数据源或成分存在缺失（缺值不补零）">
          {metaErrors.join('；')}
        </InlineAlert>
      ) : null}

      {loading && !report ? (
        <div className="flex h-64 items-center justify-center gap-2 rounded border border-terminal-border bg-terminal-panel text-terminal-muted">
          <Spinner />正在加载盘后复盘统计…
        </div>
      ) : loadError && !report ? (
        <div className="rounded border border-terminal-border bg-terminal-panel">
          <ErrorBox
            error={loadError}
            title="未加载到该交易日复盘统计"
            onRetry={() => void loadReport(dateInput)}
          />
          <div className="flex justify-center pb-5">
            <Btn size="sm" variant="primary" loading={running} onClick={() => void handleGenerate(dateInput)}>
              <Play size={12} />立即生成 {dateInput} 盘后复盘
            </Btn>
          </div>
        </div>
      ) : !report ? (
        <div className="rounded border border-terminal-border bg-terminal-panel">
          <EmptyBox
            title="尚无盘后复盘记录"
            action={
              <Btn size="sm" variant="primary" loading={running} onClick={() => void handleGenerate()}>
                <Play size={12} />立即生成最新交易日复盘
              </Btn>
            }
          />
        </div>
      ) : (
        <>
          {/* 汇总指标卡 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
            <div className="rounded border border-terminal-border bg-terminal-panel p-2.5">
              <div className="text-[11px] text-terminal-muted">交易日</div>
              <div className="num text-[16px] font-bold text-terminal-text mt-0.5">{report.tradeDate}</div>
            </div>
            <div className="rounded border border-terminal-border bg-terminal-panel p-2.5">
              <div className="text-[11px] text-terminal-muted">全市场涨/炸/跌停</div>
              <div className="num text-[14px] font-semibold mt-0.5">
                <span className="tone-up">{report.summary.marketZtCount ?? '—'}</span>
                <span className="text-terminal-muted"> / {report.summary.marketZbCount ?? '—'} / </span>
                <span className="tone-down">{report.summary.marketDtCount ?? '—'}</span>
              </div>
            </div>
            <div className="rounded border border-terminal-border bg-terminal-panel p-2.5">
              <div className="text-[11px] text-terminal-muted">今日发酵（涨停 &gt; 8 家）</div>
              <div className="num text-[18px] font-bold tone-up mt-0.5">{report.summary.fermentedCount}</div>
            </div>
            <div className="rounded border border-terminal-border bg-terminal-panel p-2.5">
              <div className="text-[11px] text-terminal-muted">今日新启动</div>
              <div className="num text-[18px] font-bold text-gold mt-0.5">{report.summary.newStartedCount}</div>
            </div>
            <div className="rounded border border-terminal-border bg-terminal-panel p-2.5">
              <div className="text-[11px] text-terminal-muted">持续跟踪中</div>
              <div className="num text-[18px] font-bold text-[#7ea4ff] mt-0.5">{report.summary.activeTrackedCount}</div>
            </div>
            <div className="rounded border border-terminal-border bg-terminal-panel p-2.5">
              <div className="text-[11px] text-terminal-muted">今日退潮或数量归档</div>
              <div className="num text-[18px] font-bold tone-down mt-0.5">{report.summary.fadedTodayCount}</div>
            </div>
            <div className="rounded border border-terminal-border bg-terminal-panel p-2.5">
              <div className="text-[11px] text-terminal-muted">
                {report.summary.attributionSource === 'kpl_his' ? '开盘啦归因覆盖' : '主板块归属状态'}
              </div>
              <div className="num text-[14px] font-semibold text-terminal-text mt-0.5">
                {report.summary.conceptCoveredZt ?? '—'}/{report.summary.conceptTotalZt}
                {report.summary.conceptTruncated ? ' (截断)' : ''}
              </div>
            </div>
          </div>

          {/* 开盘啦强弱榜参考 & 宽泛板块过滤透明度 */}
          {(report.summary.kplTopPlates && report.summary.kplTopPlates.length > 0) ||
          (report.summary.filteredBroadThemes && report.summary.filteredBroadThemes.length > 0) ? (
            <div className="rounded border border-terminal-border bg-terminal-panel px-3 py-2.5 space-y-1.5 text-[11px]">
              {report.summary.kplTopPlates && report.summary.kplTopPlates.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-terminal-muted shrink-0">开盘啦强弱榜参考（不等同涨停启动）：</span>
                  {report.summary.kplTopPlates.slice(0, 6).map((p) => (
                    <span
                      key={p.plateId}
                      className="inline-flex items-center gap-1 rounded border border-terminal-border bg-terminal-panel-2 px-1.5 py-0.5 num"
                    >
                      <span className="text-terminal-text font-medium">{p.name}</span>
                      <span className="text-gold">{p.strength}</span>
                      {p.pct !== null ? (
                        <span className={toneClass(p.pct)}>{fmtPct(p.pct, 2, true)}</span>
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : null}
              {report.summary.filteredBroadThemes && report.summary.filteredBroadThemes.length > 0 ? (
                <div className="text-terminal-muted">
                  已自动过滤宽泛/噪声板块（{report.summary.filteredBroadThemes.length} 个）：
                  {report.summary.filteredBroadThemes
                    .slice(0, 8)
                    .map((f) => `${f.themeName}(${f.rawZtCount}板${f.memberTotalCount ? `/${f.memberTotalCount}只` : ''})`)
                    .join('、')}
                  {report.summary.filteredBroadThemes.length > 8 ? ' 等' : ''}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 视图切换 + 今日发酵概览表 */}
          <div className="rounded border border-terminal-border bg-terminal-panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-terminal-border bg-terminal-panel-2/60 px-3 py-2">
              <div className="flex items-center gap-2">
                <TrendingUp size={14} className="text-up" />
                <span className="text-[13px] font-semibold text-terminal-text">
                  今日最发酵板块（涨停 &gt; 8 家，Top {report.summary.maxNewThemesPerDay ?? 5}）
                </span>
                <span className="text-[11px] text-terminal-muted">
                  共 {sortedSummaryRows.length} 个
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="flex items-center rounded border border-terminal-border bg-terminal-bg overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setTab('themes')}
                    className={classNames(
                      'px-2.5 py-1 text-[11px] cursor-pointer',
                      tab === 'themes' ? 'bg-accent text-white font-medium' : 'text-terminal-text-2 hover:bg-terminal-panel-2',
                    )}
                  >
                    结构化卡片
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('markdown')}
                    className={classNames(
                      'px-2.5 py-1 text-[11px] cursor-pointer',
                      tab === 'markdown' ? 'bg-accent text-white font-medium' : 'text-terminal-text-2 hover:bg-terminal-panel-2',
                    )}
                  >
                    复盘简报 (Markdown)
                  </button>
                </div>
                {tab === 'markdown' ? (
                  <Btn size="xs" variant="secondary" onClick={() => void copyMarkdown()}>
                    <Copy size={12} />复制简报
                  </Btn>
                ) : null}
              </div>
            </div>

            {tab === 'markdown' ? (
              <pre className="p-4 text-[12px] leading-relaxed text-terminal-text whitespace-pre-wrap font-mono overflow-x-auto max-h-[70vh]">
                {report.markdown || '暂无 Markdown 简报'}
              </pre>
            ) : sortedSummaryRows.length === 0 ? (
              <div className="px-4 py-6 text-center text-[12px] text-terminal-muted">
                {report.tradeDate} 暂无涨停家数严格大于 8 的新发酵或再发酵板块。
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead className="bg-terminal-panel-2/40 text-[11px] text-terminal-muted border-b border-terminal-border">
                    <tr>
                      <th className="px-3 py-2">板块</th>
                      <th className="px-2 py-2">状态</th>
                      <th className="px-2 py-2 text-right">启动天数</th>
                      <th className="px-2 py-2 text-right">涨停</th>
                      <th className="px-2 py-2 text-right">未开板一字</th>
                      <th className="px-2 py-2 text-right">炸板 / 跌停</th>
                      <th className="px-2 py-2">高度票</th>
                      <th className="px-2 py-2">最高涨幅票</th>
                      <th className="px-2 py-2 text-right">超40%家数</th>
                      <th className="px-3 py-2 text-right">周期轨迹</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-terminal-border/50">
                    {sortedSummaryRows.map((item) => {
                      const badge = statusBadge(item.status);
                      return (
                        <tr key={item.cycleId} className="hover:bg-terminal-panel-2/40">
                          <td className="px-3 py-2 font-semibold text-terminal-text">{item.themeName}</td>
                          <td className="px-2 py-2">
                            <Badge tone={badge.tone}>{badge.label}</Badge>
                          </td>
                          <td className="px-2 py-2 text-right num">D{item.dayIndex}</td>
                          <td className="px-2 py-2 text-right num font-semibold tone-up">{item.ztCount}</td>
                          <td className="px-2 py-2 text-right num text-gold">{item.yiziCount}</td>
                          <td className="px-2 py-2 text-right num">
                            <span className="text-terminal-muted">{item.zbCount}</span>
                            <span className="text-terminal-muted"> / </span>
                            <span className={item.dtCount > 0 ? 'tone-down font-semibold' : 'text-terminal-muted'}>
                              {item.dtCount}
                            </span>
                          </td>
                          <td className="px-2 py-2">
                            {item.heightLeader ? (
                              <span className="text-terminal-text">
                                {item.heightLeader.primary.name}
                                <span className="num text-[11px] tone-up ml-1">
                                  ({item.heightLeader.maxBoards}板)
                                </span>
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-2 py-2">
                            {item.topGainer ? (
                              <span className="inline-flex items-center gap-1">
                                <span>{item.topGainer.name}</span>
                                <span className={classNames('num font-medium', toneClass(item.topGainer.cumGainPct))}>
                                  {fmtPct(item.topGainer.cumGainPct, 2, true)}
                                </span>
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-2 py-2 text-right num font-medium text-gold">
                            {item.over40Stocks.length}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => void openTrajectory(item.cycleId)}
                              className="text-[11px] text-[#7ea4ff] hover:underline cursor-pointer"
                            >
                              查看 D1→D{item.dayIndex}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 跟踪板块详单（含启动日专项、持续跟踪及当日退潮） */}
          {tab === 'themes' ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Activity size={14} className="text-accent" />
                  <h3 className="text-[13px] font-semibold text-terminal-text">
                    板块跟踪明细（新启动 + 持续跟踪至退潮，共 {report.trackedThemes.length} 个）
                  </h3>
                </div>
                <span className="text-[11px] text-terminal-muted">
                  点击个股标签可直达 K 线终端
                </span>
              </div>

              {report.trackedThemes.length === 0 ? (
                <div className="rounded border border-terminal-border bg-terminal-panel p-6 text-center text-[12px] text-terminal-muted">
                  当日暂无跟踪板块。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {report.trackedThemes.map((item) => (
                    <ThemeDetailCard key={item.cycleId} item={item} onOpenTrajectory={(id) => void openTrajectory(id)} />
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {/* 已退潮归档板块台账 */}
          {report.fadedCycles.length > 0 ? (
            <div className="rounded border border-terminal-border bg-terminal-panel p-3.5 space-y-2">
              <div className="flex items-center gap-2">
                <AlertTriangle size={14} className="text-down" />
                <span className="text-[13px] font-semibold text-terminal-text">近期已确认退潮归档台账</span>
                <span className="text-[11px] text-terminal-muted">（自然退潮或数量收紧归档）</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead className="text-[11px] text-terminal-muted border-b border-terminal-border">
                    <tr>
                      <th className="py-1.5 pr-3">板块</th>
                      <th className="py-1.5 px-2">启动 → 退潮</th>
                      <th className="py-1.5 px-2 text-right">持续天数</th>
                      <th className="py-1.5 px-2 text-right">启动涨停</th>
                      <th className="py-1.5 px-2">退潮触发原因</th>
                      <th className="py-1.5 pl-2 text-right">轨迹</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-terminal-border/40">
                    {report.fadedCycles.slice(0, 15).map((c) => (
                      <tr key={c.id}>
                        <td className="py-1.5 pr-3 font-medium text-terminal-text">
                          {c.themeName} <span className="num text-[11px] text-terminal-muted">#{c.cycleNo}</span>
                        </td>
                        <td className="py-1.5 px-2 num text-terminal-text-2">
                          {c.startDate} → {c.endDate ?? c.lastTradeDate}
                        </td>
                        <td className="py-1.5 px-2 text-right num">D{c.dayIndex}</td>
                        <td className="py-1.5 px-2 text-right num">{c.startZtCount}</td>
                        <td className="py-1.5 px-2 text-down text-[11px]">{c.fadeReason || '—'}</td>
                        <td className="py-1.5 pl-2 text-right">
                          <button
                            type="button"
                            onClick={() => void openTrajectory(c.id)}
                            className="text-[11px] text-[#7ea4ff] hover:underline cursor-pointer"
                          >
                            回看
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      )}

      {/* 周期每日轨迹弹窗 */}
      <ModalDialog
        open={trajectoryOpen}
        onClose={() => setTrajectoryOpen(false)}
        title={
          trajectory
            ? `${trajectory.cycle.themeName} · 第 ${trajectory.cycle.cycleNo} 轮生命周期轨迹`
            : '板块生命周期轨迹'
        }
        widthClass="max-w-4xl"
      >
        {trajectoryLoading ? (
          <div className="flex h-36 items-center justify-center gap-2 text-terminal-muted">
            <Spinner />正在加载周期每日快照…
          </div>
        ) : trajectory ? (
          <div className="space-y-3 text-[12px]">
            <div className="flex flex-wrap items-center gap-2 text-terminal-text-2">
              <Badge tone={statusBadge(trajectory.cycle.status).tone}>
                {statusBadge(trajectory.cycle.status).label}
              </Badge>
              <span className="num">启动日：{trajectory.cycle.startDate}</span>
              <span className="num">最近跟踪：{trajectory.cycle.lastTradeDate}</span>
              <span className="num">共 {trajectory.history.length} 个交易日</span>
              {trajectory.history[0]?.memberSource ? <Badge tone="accent">{memberSourceLabel(trajectory.history[0].memberSource)} · {trajectory.history[0].membersCount} 只</Badge> : null}
              {attributionSourcesLabel(trajectory.history[0]?.attributionSources) ? <span className="text-terminal-muted">来源：{attributionSourcesLabel(trajectory.history[0]?.attributionSources)}</span> : null}
              {trajectory.cycle.fadeReason ? (
                <span className="text-down">退潮原因：{trajectory.cycle.fadeReason}</span>
              ) : null}
            </div>
            <div className="overflow-x-auto max-h-[55vh]">
              <table className="w-full text-left text-[12px]">
                <thead className="bg-terminal-panel-2/60 text-[11px] text-terminal-muted border-b border-terminal-border">
                  <tr>
                    <th className="px-2 py-1.5">日期</th>
                    <th className="px-2 py-1.5">天数</th>
                    <th className="px-2 py-1.5">状态</th>
                    <th className="px-2 py-1.5 text-right">涨停</th>
                    <th className="px-2 py-1.5 text-right">一字</th>
                    <th className="px-2 py-1.5 text-right">炸板</th>
                    <th className="px-2 py-1.5 text-right">跌停</th>
                    <th className="px-2 py-1.5">高度票</th>
                    <th className="px-2 py-1.5">最高涨幅票</th>
                    <th className="px-2 py-1.5 text-right">&gt;40%</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-terminal-border/40">
                  {trajectory.history.map((h) => {
                    const b = statusBadge(h.status);
                    return (
                      <tr key={h.tradeDate}>
                        <td className="px-2 py-1.5 num">{h.tradeDate}</td>
                        <td className="px-2 py-1.5 num">D{h.dayIndex}</td>
                        <td className="px-2 py-1.5">
                          <Badge tone={b.tone}>{b.label}</Badge>
                        </td>
                        <td className="px-2 py-1.5 text-right num tone-up">{h.ztCount}</td>
                        <td className="px-2 py-1.5 text-right num text-gold">{h.yiziCount}</td>
                        <td className="px-2 py-1.5 text-right num">{h.zbCount}</td>
                        <td className="px-2 py-1.5 text-right num tone-down">{h.dtCount}</td>
                        <td className="px-2 py-1.5">
                          {h.heightLeader
                            ? `${h.heightLeader.primary.name}(${h.heightLeader.maxBoards}板)`
                            : '—'}
                        </td>
                        <td className="px-2 py-1.5">
                          {h.topGainer
                            ? `${h.topGainer.name} (${fmtPct(h.topGainer.cumGainPct, 1, true)})`
                            : '—'}
                        </td>
                        <td className="px-2 py-1.5 text-right num">{fmtNumber(h.over40Stocks.length, 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </ModalDialog>
    </div>
  );
}
