import { useMemo, useState } from 'react';
import { Eye, Play, RotateCcw } from 'lucide-react';
import { api, errorMessage } from '../api';
import { listStrategies } from '../../shared/strategies/registry';
import { Btn, InlineAlert, useToast } from '../components/TerminalPrimitives';

type Props = { code: string };
type BacktestResult = { returnPct: number | null; maxDrawdownPct: number | null; trades: Array<{ side: string; date: string; price: number; quantity: number; reason: string }> };
type Training = { id: string; preview: { date: string | null; points: Array<{ time: string; price: number | null }>; sampleCount: number }; revealed: boolean };

export function ResearchAdvancedPanels({ code }: Props) {
  const toast = useToast();
  const strategies = useMemo(() => listStrategies(), []);
  const [strategyId, setStrategyId] = useState(strategies[0]?.id ?? '');
  const [startDate, setStartDate] = useState('2026-01-01');
  const [endDate, setEndDate] = useState(new Date().toISOString().slice(0, 10));
  const [backtest, setBacktest] = useState<BacktestResult | null>(null);
  const [backtestPending, setBacktestPending] = useState(false);
  const [trainingDate, setTrainingDate] = useState('');
  const [training, setTraining] = useState<Training | null>(null);
  const [trainingPending, setTrainingPending] = useState(false);

  const runBacktest = async () => {
    setBacktestPending(true);
    try {
      const result = await api<{ result: BacktestResult }>('/api/backtests', { method: 'POST', timeoutMs: 60_000, body: { code, strategyId, startDate, endDate } });
      setBacktest(result.result);
      toast('回测完成，成交和费用假设已记录', 'success');
    } catch (error) { toast('回测失败：' + errorMessage(error), 'error'); } finally { setBacktestPending(false); }
  };
  const startTraining = async () => {
    if (!trainingDate) { toast('请选择已采集的交易日', 'warn'); return; }
    setTrainingPending(true);
    try {
      const result = await api<Training>('/api/replay/training', { method: 'POST', body: { code, date: trainingDate, mode: 'blind' } });
      setTraining(result);
      toast('盲盒训练已开始，身份和未来分时已隐藏', 'success');
    } catch (error) { toast('训练样本不可用：' + errorMessage(error), 'error'); } finally { setTrainingPending(false); }
  };
  const revealTraining = async () => {
    if (!training) return;
    try {
      const result = await api<{ code: string; date: string; snapshot: unknown; revealed: boolean }>('/api/replay/training/' + encodeURIComponent(training.id) + '/reveal', { method: 'POST' });
      const points = (result.snapshot as { points?: Array<{ time: string; price: number | null }> } | null)?.points;
      setTraining({ ...training, revealed: result.revealed, preview: { ...training.preview, date: result.date, points: points ?? training.preview.points } });
    } catch (error) { toast('揭晓失败：' + errorMessage(error), 'error'); }
  };

  return <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
    <section className="rounded border border-terminal-border bg-terminal-panel p-3 space-y-2">
      <div className="flex items-center gap-1.5 text-[12px] font-semibold"><Play size={14} className="text-accent" />策略历史回测</div>
      <div className="grid grid-cols-2 gap-2"><select className="t-input !py-1.5" value={strategyId} onChange={(event) => setStrategyId(event.target.value)}>{strategies.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><input className="t-input !py-1.5 num" value={code} readOnly aria-label="回测股票代码" /></div>
      <div className="grid grid-cols-2 gap-2"><input type="date" className="t-input !py-1.5 num" value={startDate} onChange={(event) => setStartDate(event.target.value)} /><input type="date" className="t-input !py-1.5 num" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></div>
      <Btn loading={backtestPending} variant="primary" onClick={() => void runBacktest()}>运行回测</Btn>
      {backtest ? <div className="rounded border border-terminal-border bg-terminal-bg p-2 text-[11px] space-y-1"><div>收益率：<span className="num text-gold">{backtest.returnPct === null ? '—' : backtest.returnPct.toFixed(2) + '%'}</span> · 最大回撤：<span className="num tone-down">{backtest.maxDrawdownPct === null ? '—' : backtest.maxDrawdownPct.toFixed(2) + '%'}</span></div><div>成交 {backtest.trades.length} 笔；信号日线前复权，成交日线不复权，模拟次日开盘并遵守 T+1。</div></div> : null}
    </section>
    <section className="rounded border border-terminal-border bg-terminal-panel p-3 space-y-2">
      <div className="flex items-center gap-1.5 text-[12px] font-semibold"><Eye size={14} className="text-gold" />分时盲盒训练</div>
      <div className="flex gap-2"><input type="date" className="t-input !py-1.5 num flex-1" value={trainingDate} onChange={(event) => setTrainingDate(event.target.value)} /><Btn loading={trainingPending} variant="primary" onClick={() => void startTraining()}>开始</Btn></div>
      {training ? <div className="rounded border border-terminal-border bg-terminal-bg p-2 text-[11px] space-y-1"><div>训练编号：<span className="num">{training.id.slice(0, 8)}</span> · 样本点：<span className="num">{training.preview.sampleCount}</span></div><div>当前可见点：{training.preview.points[0]?.time ?? '—'}，身份：{training.revealed ? code + ' / ' + (training.preview.date ?? '') : '盲盒隐藏'}</div>{training.revealed ? <InlineAlert tone="success">已揭晓真实标的和完整分时样本。</InlineAlert> : <Btn size="xs" variant="secondary" onClick={() => void revealTraining()}><RotateCcw size={12} />结束并揭晓</Btn>}</div> : <div className="text-[11px] text-terminal-muted">只使用已采集的真实分时快照；创建时不返回股票身份或未来点。</div>}
    </section>
  </div>;
}
