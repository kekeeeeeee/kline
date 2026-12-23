import { useMemo } from 'react';
import { Activity, Flame, RefreshCw, ShieldAlert, Sparkles, TrendingUp } from 'lucide-react';
import { api, errorMessage } from '../api';
import { useLive } from '../hooks';
import {
  classNames,
  fmtDateTime,
  fmtGenericNumber,
  fmtNumber,
  fmtPct,
  fmtPrice,
  fmtSigned,
  fmtSmart,
  toneClass,
} from '../format';
import { columnLabel, metaErrors, shapeOverview } from '../market';
import { extractOverviewExtras, type ScoreView } from '../overviewModel';
import type { MarketEnvelope } from '../types';
import { Badge, Btn, EmptyBox, ErrorBox, InlineAlert, Spinner } from '../components/TerminalPrimitives';

function ScorePanel({ title, data, tone }: { title: string; data: ScoreView; tone: 'up' | 'down' }) {
  const barColor = tone === 'up' ? 'bg-up' : 'bg-down';
  const numColor = tone === 'up' ? 'tone-up' : 'tone-down';
  return (
    <div className="rounded border border-terminal-border bg-terminal-panel p-3.5">
      <div className="flex items-baseline justify-between mb-2.5">
        <span className="text-[13px] font-semibold text-terminal-text">{title}</span>
        <span className={classNames('num text-[22px] font-bold leading-none', numColor)}>
          {data.score === null ? '—' : Math.round(data.score)}
          <span className="text-[11px] font-normal text-terminal-muted ml-0.5">/100</span>
        </span>
      </div>
      <div className="space-y-2">
        {data.items.length === 0 ? (
          <div className="text-[12px] text-terminal-muted">暂无可用分项</div>
        ) : (
          data.items.map((item) => (
            <div key={item.label} className="grid grid-cols-[88px_1fr_58px] items-center gap-2 text-[12px]">
              <span className="truncate text-terminal-text-2">{item.label}</span>
              <div className="h-1.5 rounded-xs bg-terminal-panel-3 overflow-hidden">
                <div
                  className={classNames('h-full rounded-xs transition-all', barColor)}
                  style={{ width: `${item.pct === null ? 0 : Math.max(0, Math.min(100, item.pct))}%` }}
                />
              </div>
              <span className="num text-right font-medium text-terminal-text">{item.value}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

const SCALAR_LABELS: Record<string, string> = {
  totalAmountYi: '两市成交额',
  ztCount: '涨停家数',
  zbCount: '炸板家数',
  dtCount: '跌停家数',
  lianbanCount: '连板家数',
  maxBoards: '最高连板',
  sealRate: '封板率',
  zbRate: '炸板率',
  prevZtPerf: '昨涨停表现',
  prevLianbanPerf: '昨连板表现',
  resonance: '指数共振',
};

const HIDDEN_SCALAR_KEYS = new Set(['totalAmountWan', 'totalAmountTrillion', 'tradeDate', 'date', 'asOf']);

function formatScalarValue(key: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') {
    if (key === 'totalAmountYi') {
      return Math.abs(v) >= 10000 ? `${(v / 10000).toFixed(2)}万亿` : `${v.toFixed(0)}亿`;
    }
    if (/rate|perf|pct/i.test(key)) return fmtPct(v, 2, /perf|pct/i.test(key));
    if (/amount|turnover|成交额/i.test(key) && Math.abs(v) >= 1e4) return fmtSmart(v, 2);
    return fmtGenericNumber(v);
  }
  return String(v);
}

/**
 * 短线情绪与复盘大盘（#/overview）。
 * 高信息密度金融终端风格：指数条 + 涨跌分布 + 情绪温度八阶段 + 赚亏效应 + 龙头样本 + 涨停题材矩阵。
 */
export function ReviewDashboardPage() {
  const live = useLive<MarketEnvelope>(
    (signal) => api<MarketEnvelope>('/api/market/overview', { signal }),
    [],
    { pollMs: 30_000 },
  );

  const raw = live.data?.data;
  const meta = live.data?.meta;
  const errors = metaErrors(meta);
  const shape = useMemo(() => shapeOverview(raw), [raw]);
  const extras = useMemo(() => extractOverviewExtras(raw), [raw]);

  if (live.loading && !live.data) {
    return (
      <div className="flex h-64 items-center justify-center gap-2 text-terminal-muted">
        <Spinner />正在加载大盘与情绪复盘数据…
      </div>
    );
  }

  if (live.error && !live.data) {
    return (
      <div className="p-4">
        <div className="rounded border border-terminal-border bg-terminal-panel">
          <ErrorBox error={live.error} title="情绪复盘数据加载失败" onRetry={live.refresh} />
        </div>
      </div>
    );
  }

  const { breadth } = shape;
  const totalBreadth = (breadth.up ?? 0) + (breadth.flat ?? 0) + (breadth.down ?? 0);
  const upPct = totalBreadth > 0 && breadth.up !== null ? (breadth.up / totalBreadth) * 100 : 0;
  const flatPct = totalBreadth > 0 && breadth.flat !== null ? (breadth.flat / totalBreadth) * 100 : 0;
  const downPct = totalBreadth > 0 && breadth.down !== null ? (breadth.down / totalBreadth) * 100 : 0;

  const analytics = extras.analytics;
  const temperature = analytics?.cycle.temperature ?? null;

  return (
    <div className="p-4 space-y-3 max-w-[1600px] mx-auto">
      {/* 顶栏操作与新鲜度 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity size={15} className="text-up" />
          <h2 className="text-[14px] font-semibold text-terminal-text">大盘宽度与短线情绪复盘</h2>
          {meta?.status === 'partial' ? <Badge tone="gold">{meta.cacheStatus === 'stale' ? '数据延迟' : '部分字段缺失'}</Badge> : null}
          {live.updatedAt ? <span className="num text-[11px] text-terminal-muted">更新于 {fmtDateTime(live.updatedAt)}</span> : null}
        </div>
        <Btn size="xs" variant="secondary" loading={live.refreshing} onClick={live.refresh}>
          <RefreshCw size={12} />刷新盘面
        </Btn>
      </div>

      {live.error ? (
        <InlineAlert tone="warn" title="刷新失败，保留上次快照">
          {errorMessage(live.error)}
        </InlineAlert>
      ) : null}
      {meta?.status === 'partial' && errors.length > 0 ? (
        <InlineAlert tone="warn" title="部分上游数据源暂时缺失（缺值不补零）">
          {errors.join('；')}
        </InlineAlert>
      ) : null}

      {/* 三大指数紧凑卡片行 */}
      {shape.indices.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {shape.indices.map((q, idx) => (
            <div key={`${q.code}-${idx}`} className="rounded border border-terminal-border bg-terminal-panel px-3.5 py-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-terminal-text">{q.name || q.code}</span>
                  <span className="num text-[11px] text-terminal-muted">{q.code}</span>
                </div>
                <span className={classNames('num text-[12px] font-semibold', toneClass(q.pct))}>{fmtPct(q.pct)}</span>
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className={classNames('num text-[22px] font-bold leading-tight', toneClass(q.pct))}>
                  {fmtNumber(q.price, 2)}
                </span>
                <span className={classNames('num text-[12px]', toneClass(q.change))}>{fmtSigned(q.change)}</span>
              </div>
              <div className="mt-2 grid grid-cols-4 gap-1 border-t border-terminal-border/60 pt-1.5 text-[11px] num text-terminal-muted">
                <span>开 <b className="text-terminal-text-2">{fmtNumber(q.open, 1)}</b></span>
                <span>高 <b className="tone-up">{fmtNumber(q.high, 1)}</b></span>
                <span>低 <b className="tone-down">{fmtNumber(q.low, 1)}</b></span>
                <span>昨 <b className="text-terminal-text-2">{fmtNumber(q.preClose, 1)}</b></span>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* 涨跌分布 + 核心情绪指标紧凑网格 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5">
        {/* 市场宽度与涨跌停 */}
        <div className="lg:col-span-5 rounded border border-terminal-border bg-terminal-panel p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-terminal-text">全市场涨跌分布</span>
            <div className="flex items-center gap-2 text-[11px] num">
              {breadth.limitUp !== null ? <Badge tone="up">涨停 {fmtGenericNumber(breadth.limitUp)}</Badge> : null}
              {breadth.limitDown !== null ? <Badge tone="down">跌停 {fmtGenericNumber(breadth.limitDown)}</Badge> : null}
            </div>
          </div>
          {totalBreadth > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between text-[12px] num">
                <span className="tone-up font-semibold">上涨 {breadth.up ?? '—'} ({upPct.toFixed(1)}%)</span>
                <span className="text-terminal-muted">平 {breadth.flat ?? '—'}</span>
                <span className="tone-down font-semibold">下跌 {breadth.down ?? '—'} ({downPct.toFixed(1)}%)</span>
              </div>
              <div className="flex h-2.5 w-full overflow-hidden rounded-xs bg-terminal-panel-3">
                <div className="bg-up" style={{ width: `${upPct}%` }} />
                <div className="bg-terminal-muted/60" style={{ width: `${flatPct}%` }} />
                <div className="bg-down" style={{ width: `${downPct}%` }} />
              </div>
            </div>
          ) : (
            <div className="text-[12px] text-terminal-muted">暂无全市场涨跌家数数据</div>
          )}

          {/* 标量指标快览（成交额、连板、炸板率等，去除重复单位字段） */}
          {shape.scalars.filter(({ key }) => !HIDDEN_SCALAR_KEYS.has(key)).length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 border-t border-terminal-border/60 pt-2.5">
              {shape.scalars
                .filter(({ key }) => !HIDDEN_SCALAR_KEYS.has(key))
                .slice(0, 9)
                .map(({ key: k, value: v }) => (
                  <div key={k} className="rounded bg-terminal-panel-2/70 px-2.5 py-1.5">
                    <div className="text-[10px] text-terminal-muted truncate">{SCALAR_LABELS[k] || columnLabel(k)}</div>
                    <div className="num text-[13px] font-semibold text-terminal-text mt-0.5 truncate">
                      {formatScalarValue(k, v)}
                    </div>
                  </div>
                ))}
            </div>
          ) : null}
        </div>

        {/* 情绪周期八阶段 & 仓位风控纪律 */}
        <div className="lg:col-span-7 rounded border border-terminal-border bg-terminal-panel p-3.5 flex flex-col justify-between gap-3">
          {analytics ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Flame size={15} className="text-gold" />
                  <span className="text-[13px] font-semibold text-terminal-text">情绪周期阶段</span>
                  {analytics.cycle.current ? <Badge tone="gold">{analytics.cycle.current}</Badge> : null}
                </div>
                <div className="flex items-baseline gap-1 num">
                  <span className="text-[11px] text-terminal-muted">情绪温度</span>
                  <span className={classNames('text-[22px] font-bold leading-none', temperature !== null && temperature >= 50 ? 'tone-up' : 'tone-down')}>
                    {temperature === null ? '—' : Math.round(temperature)}
                  </span>
                  <span className="text-[11px] text-terminal-muted">/100°</span>
                </div>
              </div>

              {/* 八阶段进度条 */}
              <div className="grid grid-cols-4 sm:grid-cols-8 gap-1">
                {analytics.cycle.stages.map((stage, i) => {
                  const active = stage === analytics.cycle.current;
                  return (
                    <div
                      key={`${stage}-${i}`}
                      className={classNames(
                        'rounded border px-1.5 py-1 text-center text-[11px] transition-colors',
                        active
                          ? 'border-up bg-up/20 text-white font-semibold'
                          : 'border-terminal-border bg-terminal-panel-2/50 text-terminal-muted',
                      )}
                    >
                      {stage}
                    </div>
                  );
                })}
              </div>

              {/* 温度条 */}
              {temperature !== null ? (
                <div className="h-2 w-full rounded-xs bg-terminal-panel-3 overflow-hidden">
                  <div
                    className="h-full rounded-xs bg-gradient-to-r from-down via-gold to-up transition-all"
                    style={{ width: `${Math.max(0, Math.min(100, temperature))}%` }}
                  />
                </div>
              ) : null}

              <p className="text-[12px] text-terminal-text-2 leading-relaxed">
                {analytics.cycle.summary || '基于涨停、炸板、跌停池与指数强弱按确定性规则计算。'}
              </p>

              {/* 仓位风控与攻防判定 */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border-t border-terminal-border/60 pt-2.5">
                <div className="rounded bg-terminal-panel-2/60 px-3 py-2 flex items-center justify-between">
                  <div>
                    <div className="inline-flex items-center gap-1 text-[11px] text-terminal-muted">
                      <ShieldAlert size={12} className="text-gold" />规则仓位参考（非个性化）
                    </div>
                    <div className="text-[12px] font-medium text-terminal-text mt-0.5">{analytics.position.action || '—'}</div>
                  </div>
                  <span className="num text-[20px] font-bold text-gold">
                    {analytics.position.pct === null ? '—' : `${analytics.position.pct}%`}
                  </span>
                </div>
                <div className="rounded bg-terminal-panel-2/60 px-3 py-2 flex items-center justify-between">
                  <div>
                    <div className="text-[11px] text-terminal-muted">攻防强弱对比</div>
                    <div className="text-[12px] font-medium text-terminal-text mt-0.5">
                      {analytics.attack.verdict || '—'} {analytics.attack.tag ? `· ${analytics.attack.tag}` : ''}
                    </div>
                  </div>
                  <span className={classNames('num text-[18px] font-bold', toneClass(analytics.attack.diff))}>
                    {analytics.attack.diff === null ? '—' : `${analytics.attack.diff > 0 ? '+' : ''}${analytics.attack.diff}`}
                  </span>
                </div>
              </div>
            </>
          ) : (
            <EmptyBox title="暂无情绪周期指标" description="上游涨停池/指数数据齐备后自动计算。" />
          )}
        </div>
      </div>

      {/* 赚钱效应 vs 亏钱效应 */}
      {analytics ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <ScorePanel title="赚钱效应分项" data={analytics.profit} tone="up" />
          <ScorePanel title="亏钱效应分项" data={analytics.loss} tone="down" />
        </div>
      ) : null}

      {/* 空间龙头 + 涨停题材分布矩阵 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5">
        {/* 当前龙头样本 */}
        <div className="lg:col-span-4 rounded border border-terminal-border bg-terminal-panel p-3.5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-terminal-text">空间龙头样本</span>
            <span className="text-[11px] text-terminal-muted">按连板高度与封额排序</span>
          </div>
          {extras.leader ? (
            <>
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className={classNames('text-[18px] font-bold', toneClass(extras.leader.pct))}>{extras.leader.name}</span>
                    {extras.leader.boards !== null ? <Badge tone="up">{extras.leader.boards} 连板</Badge> : null}
                  </div>
                  <div className="num text-[11px] text-terminal-muted mt-0.5">
                    {extras.leader.code} · {extras.leader.industry}
                  </div>
                </div>
                <div className={classNames('num text-[18px] font-bold', toneClass(extras.leader.pct))}>
                  {fmtPct(extras.leader.pct)}
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 rounded bg-terminal-panel-2/60 p-2.5 text-[11px] num">
                <div><div className="text-terminal-muted">换手率</div><div className="font-semibold text-terminal-text mt-0.5">{fmtPct(extras.leader.turnover, 2, false)}</div></div>
                <div><div className="text-terminal-muted">成交额</div><div className="font-semibold text-terminal-text mt-0.5">{extras.leader.amountYi !== null ? `${fmtPrice(extras.leader.amountYi)}亿` : '—'}</div></div>
                <div><div className="text-terminal-muted">封板资金</div><div className="font-semibold text-gold mt-0.5">{extras.leader.sealYi !== null ? `${fmtPrice(extras.leader.sealYi)}亿` : '—'}</div></div>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={`#/terminal?code=${encodeURIComponent(extras.leader.code)}&name=${encodeURIComponent(extras.leader.name)}`}
                  className="inline-flex flex-1 h-7 items-center justify-center gap-1 rounded border border-accent/40 bg-accent/15 text-[12px] font-medium text-[#7ea4ff] hover:bg-accent/25"
                >
                  <TrendingUp size={12} />同屏看盘
                </a>
                <a
                  href={`#/reports?code=${encodeURIComponent(extras.leader.code)}&name=${encodeURIComponent(extras.leader.name)}`}
                  className="inline-flex flex-1 h-7 items-center justify-center gap-1 rounded border border-terminal-border bg-terminal-panel-2 text-[12px] font-medium text-terminal-text hover:bg-terminal-panel-3"
                >
                  <Sparkles size={12} className="text-gold" />AI 深度研报
                </a>
              </div>
            </>
          ) : (
            <EmptyBox title="暂无可判定龙头" />
          )}
        </div>

        {/* 涨停题材聚合矩阵 */}
        <div className="lg:col-span-8 rounded border border-terminal-border bg-terminal-panel p-3.5">
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-[13px] font-semibold text-terminal-text">涨停题材与行业梯队</span>
            <span className="text-[11px] text-terminal-muted">按当日涨停家数聚合</span>
          </div>
          {extras.themes.length === 0 ? (
            <EmptyBox title="暂无涨停题材聚合数据" />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
              {extras.themes.map((theme) => (
                <div key={theme.name} className="rounded border border-terminal-border/80 bg-terminal-panel-2/40 px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-terminal-text truncate">{theme.name}</span>
                    <Badge tone="up">{theme.count} 家</Badge>
                  </div>
                  <p className="mt-1 text-[11px] text-terminal-muted line-clamp-2">
                    {theme.samples.length ? theme.samples.join(' · ') : '—'}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 极简底部口径脚注 */}
      <p className="text-[11px] text-terminal-muted text-right">
        情绪温度、周期阶段与仓位参考均为确定性规则指标，仅供复盘观察，不构成投资建议。数据源：{meta?.source || '—'}
      </p>
    </div>
  );
}
