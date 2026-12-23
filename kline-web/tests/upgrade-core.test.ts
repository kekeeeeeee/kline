import { describe, expect, it } from 'vitest';
import { rateIndicators } from '../src/shared/indicators.ts';
import { backtestCandles } from '../src/shared/backtest.ts';
import { rebuildPortfolio } from '../src/shared/portfolio.ts';
import { evaluateSignal, shouldEmitSignal } from '../src/shared/signals.ts';

const bars = [
  { label: '2026-01-01', open: 10, high: 10.5, low: 9.8, close: 10, volume: 100, amount: 1000 },
  { label: '2026-01-02', open: 10, high: 11, low: 9.9, close: 10.8, volume: 110, amount: 1100 },
  { label: '2026-01-03', open: 10.8, high: 12, low: 10.7, close: 11.8, volume: 140, amount: 1400 },
  { label: '2026-01-04', open: 11.8, high: 12.4, low: 11.6, close: 12.2, volume: 180, amount: 1800 },
  { label: '2026-01-05', open: 12.2, high: 12.6, low: 12, close: 12.5, volume: 220, amount: 2200 },
  { label: '2026-01-06', open: 12.5, high: 12.8, low: 12.1, close: 12.3, volume: 260, amount: 2600 },
];

describe('V2 核心量化口径', () => {
  it('指标评级在样本不足时明确返回样本不足', () => {
    const result = rateIndicators(bars.slice(0, 2), { period: 'day', isForming: true });
    expect(result.overall).toBe('insufficient');
    expect(result.items.some((item) => item.status === 'insufficient')).toBe(true);
  });

  it('指标评级同时区分方向与超买超卖状态', () => {
    const result = rateIndicators(bars, { period: 'day', isForming: false });
    expect(result.items.map((item) => item.key)).toEqual(expect.arrayContaining(['ma', 'ema', 'macd', 'kdj', 'rsi', 'wr', 'boll', 'volume']));
    expect(result.overall).not.toBe('insufficient');
    expect(result.items.every((item) => typeof item.value === 'number' || item.value === null)).toBe(true);
  });

  it('RSI14 在缺少前一收盘时不访问不存在的价格', () => {
    expect(() => rateIndicators(bars.concat(bars, bars).slice(0, 14), { period: 'day' })).not.toThrow();
    expect(rateIndicators(bars.concat(bars, bars).slice(0, 14), { period: 'day' }).items.find((item) => item.key === 'rsi')?.status).toBe('insufficient');
  });

  it('回测信号次日开盘成交且当天买入批次不可卖出', () => {
    const signals = [
      { date: '2026-01-01', buy: true, sell: false },
      { date: '2026-01-02', buy: false, sell: true },
      { date: '2026-01-03', buy: false, sell: true },
    ];
    const result = backtestCandles(bars.slice(0, 2), signals, { initialCash: 10_000, buyRatio: 1, commissionRate: 0, minCommission: 0, stampTaxRate: 0, slippageRate: 0 });
    expect(result.trades[0]?.date).toBe('2026-01-02');
    expect(result.trades[0]?.side).toBe('buy');
    expect(result.trades.some((trade) => trade.side === 'sell')).toBe(false);
  });

  it('持仓按移动加权成本计算部分卖出后的已实现盈亏', () => {
    const result = rebuildPortfolio([
      { side: 'buy', code: '600519.SH', date: '2026-01-01', price: 10, quantity: 100, fee: 5 },
      { side: 'buy', code: '600519.SH', date: '2026-01-02', price: 12, quantity: 100, fee: 5 },
      { side: 'sell', code: '600519.SH', date: '2026-01-03', price: 15, quantity: 100, fee: 5 },
    ]);
    expect(result.positions[0]?.quantity).toBe(100);
    expect(result.positions[0]?.costPerShare).toBeCloseTo(11.05, 2);
    expect(result.realizedPnl).toBeCloseTo(389.999999, 2);
  });

  it('信号冷却期内不重复发送，重新满足条件后允许发送', () => {
    expect(shouldEmitSignal({ now: 10_000, lastAt: 8_000, cooldownMs: 3_000, rearm: false, wasSatisfied: true, satisfied: true })).toBe(false);
    expect(shouldEmitSignal({ now: 12_000, lastAt: 8_000, cooldownMs: 3_000, rearm: false, wasSatisfied: true, satisfied: true })).toBe(true);
    expect(shouldEmitSignal({ now: 10_000, lastAt: 8_000, cooldownMs: 60_000, rearm: true, wasSatisfied: true, satisfied: true })).toBe(false);
    expect(shouldEmitSignal({ now: 10_000, lastAt: 8_000, cooldownMs: 60_000, rearm: true, wasSatisfied: false, satisfied: true })).toBe(true);
  });

  it('风险预警按 risk 方向判断，不要求策略 matched 为 true', () => {
    expect(evaluateSignal('risk', { price: 10, pct: -5, volumeRatio: null, strategyMatched: false, strategyRisk: true })).toBe(true);
    expect(evaluateSignal('strategy', { price: 10, pct: -5, volumeRatio: null, strategyMatched: false, strategyRisk: true })).toBe(false);
  });
});
