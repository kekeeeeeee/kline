import { useMemo, useState } from 'react';
import { Code2, Play, RotateCcw, SlidersHorizontal, TrendingUp } from 'lucide-react';
import { api, errorMessage } from '../api';
import { useLive } from '../hooks';
import { classNames, isValidCode } from '../format';
import { normalizeCandles } from '../market';
import type { MarketEnvelope, WatchlistResponse } from '../types';
import {
  listStrategies,
  resolveStrategyParams,
  runStrategy,
  type StrategyParamValues,
  type StrategySignal,
} from '../../shared/strategies/registry';
import { smartNormalizeCode } from './TerminalPage';
import { Badge, Btn, EmptyBox, InlineAlert, Spinner, useToast } from '../components/TerminalPrimitives';

const CATEGORY_LABEL: Record<string, string> = {
  trend: '趋势跟踪',
  momentum: '动量风控',
  sentiment: '短线情绪',
  risk: '风险控制',
  custom: '自定义',
};

function directionMeta(dir: StrategySignal['direction']): { label: string; tone: 'up' | 'gold' | 'down' | 'neutral' } {
  if (dir === 'bullish') return { label: '规则命中', tone: 'up' };
  if (dir === 'watch') return { label: '重点观察', tone: 'gold' };
  if (dir === 'risk') return { label: '风控提醒', tone: 'down' };
  return { label: '中性', tone: 'neutral' };
}

/**
 * 策略实验室（#/strategies）。
 * 基于 src/shared/strategies/ 插件化注册中心自动渲染参数与扫描结果，为后续扩展自定义策略预留清晰底座。
 */
export function StrategiesPage() {
  const toast = useToast();
  const strategies = useMemo(() => listStrategies(), []);
  const [activeId, setActiveId] = useState(strategies[0]?.id ?? '');
  const activePlugin = useMemo(() => strategies.find((s) => s.id === activeId) ?? strategies[0]!, [strategies, activeId]);

  const [paramState, setParamState] = useState<Record<string, StrategyParamValues>>({});
  const [singleCode, setSingleCode] = useState('600519.SH');
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState('');
  const [results, setResults] = useState<StrategySignal[]>([]);
  const [expandedCode, setExpandedCode] = useState<string | null>(null);

  const watchLive = useLive<WatchlistResponse>((signal) => api<WatchlistResponse>('/api/watchlist', { signal }), []);
  const watchItems = watchLive.data?.items ?? [];

  const currentParams = useMemo(
    () => resolveStrategyParams(activePlugin, paramState[activePlugin.id]),
    [activePlugin, paramState],
  );

  const updateParam = (key: string, value: number | boolean) => {
    setParamState((prev) => ({
      ...prev,
      [activePlugin.id]: { ...(prev[activePlugin.id] ?? {}), [key]: value },
    }));
  };

  const resetParams = () => {
    setParamState((prev) => {
      const next = { ...prev };
      delete next[activePlugin.id];
      return next;
    });
  };

  const executeTargets = async (targets: Array<{ code: string; name: string }>) => {
    if (running || targets.length === 0) return;
    setRunning(true);
    setRunError('');
    setResults([]);
    const out: StrategySignal[] = [];
    const errors: string[] = [];

    try {
      // 控制并发为 3，避免瞬间打爆上游行情限流
      let cursor = 0;
      const worker = async () => {
        while (cursor < targets.length) {
          const item = targets[cursor++]!;
          try {
            const env = await api<MarketEnvelope>(
              `/api/market/kline?code=${encodeURIComponent(item.code)}&period=day&adjust=qfq&limit=120`,
            );
            const normalized = normalizeCandles(env.data);
            const rawObj = env.data && typeof env.data === 'object' ? (env.data as Record<string, unknown>) : null;
            const resolvedName =
              item.name && item.name !== item.code
                ? item.name
                : typeof rawObj?.name === 'string' && rawObj.name.trim()
                  ? rawObj.name.trim()
                  : item.code;
            const signal = runStrategy(
              activePlugin.id,
              { code: item.code, name: resolvedName, candles: normalized.candles },
              currentParams,
            );
            out.push(signal);
          } catch (err) {
            errors.push(`${item.code}: ${errorMessage(err)}`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, targets.length) }, () => worker()));
      out.sort((a, b) => Number(b.matched) - Number(a.matched) || b.score - a.score);
      setResults(out);
      if (errors.length > 0) setRunError(`部分标的数据拉取失败：${errors.slice(0, 3).join('；')}`);
      toast(`策略执行完成：共评估 ${out.length} 只标的`, 'success');
    } finally {
      setRunning(false);
    }
  };

  const runOnWatchlist = () => {
    if (watchItems.length === 0) {
      toast('请先在实时看盘台添加自选股，或使用下方单股检测', 'warn');
      return;
    }
    void executeTargets(watchItems.slice(0, 20));
  };

  const runOnSingle = () => {
    const code = smartNormalizeCode(singleCode);
    if (!isValidCode(code)) {
      setRunError('请输入有效的 6 位股票代码（如 600519 或 300750.SZ）');
      return;
    }
    setSingleCode(code);
    void executeTargets([{ code, name: code }]);
  };

  return (
    <div className="p-4 max-w-[1520px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-3">
      {/* 左侧：已注册策略插件列表 + 扩展接口说明 */}
      <aside className="lg:col-span-4 space-y-3">
        <div className="rounded border border-terminal-border bg-terminal-panel overflow-hidden">
          <div className="flex items-center justify-between border-b border-terminal-border bg-terminal-panel-2/60 px-3.5 py-2.5">
            <span className="text-[13px] font-semibold text-terminal-text">已注册策略插件</span>
            <Badge tone="accent">{strategies.length} 个</Badge>
          </div>
          <div className="divide-y divide-terminal-border/60">
            {strategies.map((plugin) => {
              const selected = plugin.id === activePlugin.id;
              return (
                <button
                  key={plugin.id}
                  type="button"
                  onClick={() => { setActiveId(plugin.id); setResults([]); setRunError(''); }}
                  className={classNames(
                    'w-full text-left px-3.5 py-3 transition-colors cursor-pointer border-l-2',
                    selected ? 'bg-accent/12 border-l-accent' : 'border-l-transparent hover:bg-terminal-panel-2/60',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-terminal-text">{plugin.name}</span>
                    <Badge tone="neutral">{CATEGORY_LABEL[plugin.category] || plugin.category}</Badge>
                  </div>
                  <p className="mt-1 text-[11px] text-terminal-muted leading-relaxed">{plugin.description}</p>
                  <div className="mt-1.5 flex items-center gap-2 text-[10px] num text-terminal-muted">
                    <span>ID: {plugin.id}</span>
                    <span>v{plugin.version}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 后续接入个人策略的扩展规范说明 */}
        <div className="rounded border border-terminal-border bg-terminal-panel p-3.5 space-y-2">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-terminal-text">
            <Code2 size={14} className="text-accent" />
            自定义策略扩展入口（已预留）
          </div>
          <p className="text-[11px] text-terminal-text-2 leading-relaxed">
            后续新增个人交易想法时，无需修改前端界面或路由：
          </p>
          <ol className="list-decimal list-inside space-y-1 text-[11px] text-terminal-muted leading-relaxed">
            <li>在 <code className="text-terminal-text-2">src/shared/strategies/</code> 新建策略文件并实现 <code className="text-terminal-text-2">StrategyPlugin</code>。</li>
            <li>在 <code className="text-terminal-text-2">registry.ts</code> 加入 <code className="text-terminal-text-2">BUILTIN_STRATEGIES</code>。</li>
            <li>本页自动生成参数调节面板、自选批量扫描与逐条信号依据。</li>
          </ol>
        </div>
      </aside>

      {/* 右侧：参数面板 + 运行控制 + 扫描结果表 */}
      <section className="lg:col-span-8 space-y-3">
        <div className="rounded border border-terminal-border bg-terminal-panel p-4 space-y-3.5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[15px] font-bold text-terminal-text">{activePlugin.name}</h2>
                <Badge tone="neutral">v{activePlugin.version}</Badge>
              </div>
              <p className="mt-1 text-[12px] text-terminal-text-2">{activePlugin.description}</p>
            </div>
            <Btn size="xs" variant="ghost" onClick={resetParams}>
              <RotateCcw size={12} />恢复默认参数
            </Btn>
          </div>

          {/* 动态渲染策略参数 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 border-t border-b border-terminal-border/70 py-3">
            {activePlugin.params.map((def) => {
              const val = currentParams[def.key];
              return (
                <label key={def.key} className="flex flex-col gap-1 text-[11px]">
                  <span className="flex items-center justify-between text-terminal-muted">
                    <span className="inline-flex items-center gap-1"><SlidersHorizontal size={10} />{def.label}</span>
                    {def.unit ? <span>{def.unit}</span> : null}
                  </span>
                  {def.type === 'boolean' ? (
                    <input
                      type="checkbox"
                      checked={Boolean(val)}
                      onChange={(e) => updateParam(def.key, e.target.checked)}
                      className="h-4 w-4 accent-accent"
                    />
                  ) : (
                    <input
                      type="number"
                      min={def.min}
                      max={def.max}
                      step={def.step ?? 1}
                      value={Number(val)}
                      onChange={(e) => updateParam(def.key, Number(e.target.value))}
                      className="t-input !py-1 num text-[12px]"
                    />
                  )}
                </label>
              );
            })}
          </div>

          {/* 执行按钮区 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <Btn variant="primary" size="sm" loading={running} onClick={runOnWatchlist}>
                <Play size={12} />扫描自选股（{Math.min(watchItems.length, 20)} 只）
              </Btn>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={singleCode}
                onChange={(e) => setSingleCode(e.target.value)}
                placeholder="输入代码如 600519"
                className="t-input !py-1 w-36 num text-[12px]"
              />
              <Btn variant="secondary" size="sm" loading={running} onClick={runOnSingle}>
                单股检测
              </Btn>
            </div>
          </div>

          {runError ? <InlineAlert tone="warn">{runError}</InlineAlert> : null}
        </div>

        {/* 策略扫描信号结果 */}
        <div className="rounded border border-terminal-border bg-terminal-panel overflow-hidden">
          <div className="flex items-center justify-between border-b border-terminal-border bg-terminal-panel-2/60 px-3.5 py-2">
            <span className="text-[12px] font-semibold text-terminal-text">策略运行信号（真实日 K 计算）</span>
            <span className="text-[11px] text-terminal-muted">{activePlugin.disclaimer}</span>
          </div>

          {running ? (
            <div className="flex items-center justify-center gap-2 py-12 text-terminal-muted">
              <Spinner />正在拉取真实 K 线并评估规则…
            </div>
          ) : results.length === 0 ? (
            <EmptyBox title="尚未运行策略" description="点击上方“扫描自选股”或输入代码执行“单股检测”。" />
          ) : (
            <div className="divide-y divide-terminal-border/60">
              {results.map((sig) => {
                const dm = directionMeta(sig.direction);
                const open = expandedCode === sig.code;
                return (
                  <div key={sig.code} className="px-3.5 py-3 hover:bg-terminal-panel-2/40 transition-colors">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className="text-[13px] font-semibold text-terminal-text">{sig.name}</span>
                        {sig.name !== sig.code ? <span className="num text-[11px] text-terminal-muted">{sig.code}</span> : null}
                        <Badge tone={dm.tone}>{dm.label}</Badge>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] text-terminal-muted">匹配度</span>
                          <div className="w-16 h-1.5 rounded-xs bg-terminal-panel-3 overflow-hidden">
                            <div
                              className={classNames('h-full', sig.matched ? 'bg-up' : sig.direction === 'risk' ? 'bg-down' : 'bg-gold')}
                              style={{ width: `${sig.score}%` }}
                            />
                          </div>
                          <span className="num text-[12px] font-semibold text-terminal-text w-7 text-right">{sig.score}</span>
                        </div>
                        <a
                          href={`#/terminal?code=${encodeURIComponent(sig.code)}&name=${encodeURIComponent(sig.name)}`}
                          className="inline-flex items-center gap-1 text-[11px] text-[#7ea4ff] hover:underline"
                        >
                          <TrendingUp size={11} />看盘
                        </a>
                        <button
                          type="button"
                          onClick={() => setExpandedCode(open ? null : sig.code)}
                          className="text-[11px] text-terminal-muted hover:text-terminal-text cursor-pointer"
                        >
                          {open ? '收起依据' : '判定依据'}
                        </button>
                      </div>
                    </div>

                    <p className="mt-1.5 text-[12px] text-terminal-text-2">{sig.summary}</p>

                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {Object.entries(sig.metrics).map(([k, v]) => (
                        <span key={k} className="rounded bg-terminal-panel-2 border border-terminal-border/70 px-2 py-0.5 text-[11px] num text-terminal-text-2">
                          {k}: <strong className="text-terminal-text">{v === null ? '—' : String(v)}</strong>
                        </span>
                      ))}
                    </div>

                    {open ? (
                      <ul className="mt-2.5 space-y-1 border-t border-terminal-border/60 pt-2 text-[11px] text-terminal-muted list-disc list-inside">
                        {sig.reasons.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
