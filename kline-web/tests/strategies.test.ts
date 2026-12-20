import { describe, expect, it } from 'vitest';
import {
  getStrategy,
  listStrategies,
  registerStrategy,
  resolveStrategyParams,
  runStrategy,
  type StrategyCandle,
} from '../src/shared/strategies/registry.ts';

function makeTrendCandles(count: number, start = 10, step = 0.25, lastVolBoost = 2.0): StrategyCandle[] {
  const list: StrategyCandle[] = [];
  for (let i = 0; i < count; i++) {
    const close = Number((start + i * step).toFixed(2));
    const open = Number((close - step * 0.4).toFixed(2));
    const high = Number((close + 0.15).toFixed(2));
    const low = Number((open - 0.1).toFixed(2));
    const isLast = i === count - 1;
    list.push({
      label: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
      open,
      high,
      low,
      close,
      volume: isLast ? 10000 * lastVolBoost : 10000,
      amount: null,
    });
  }
  return list;
}

describe('策略插件化扩展框架', () => {
  it('默认注册内置示例策略并支持参数钳制', () => {
    const all = listStrategies();
    expect(all.length).toBeGreaterThanOrEqual(2);
    const ma = getStrategy('ma-trend-breakout')!;
    expect(ma).toBeDefined();
    const resolved = resolveStrategyParams(ma, { shortPeriod: 1, minVolumeRatio: 99 });
    expect(resolved.shortPeriod).toBe(3);
    expect(resolved.minVolumeRatio).toBe(5);
  });

  it('均线多头放量策略在上升趋势放量样本中命中', () => {
    const candles = makeTrendCandles(25, 10, 0.3, 2.1);
    const signal = runStrategy('ma-trend-breakout', { code: '600519.SH', name: '样例标的', candles });
    expect(signal.dataSufficient).toBe(true);
    expect(signal.matched).toBe(true);
    expect(signal.direction).toBe('bullish');
    expect(signal.score).toBeGreaterThanOrEqual(80);
  });

  it('样本不足时诚实返回不命中且不伪造指标', () => {
    const candles = makeTrendCandles(5);
    const signal = runStrategy('ma-trend-breakout', { code: '000001.SZ', name: '短样本', candles });
    expect(signal.dataSufficient).toBe(false);
    expect(signal.matched).toBe(false);
    expect(signal.score).toBe(0);
  });

  it('区间动量风控策略能识别高位大幅回撤风险', () => {
    const candles = makeTrendCandles(20, 20, 0.5, 1);
    // 最后两根明显回撤超过 10%
    const peak = candles[17]!.high;
    candles[18] = { ...candles[18]!, close: Number((peak * 0.91).toFixed(2)), low: Number((peak * 0.9).toFixed(2)) };
    candles[19] = { ...candles[19]!, close: Number((peak * 0.85).toFixed(2)), low: Number((peak * 0.84).toFixed(2)) };
    const signal = runStrategy('range-momentum-risk', { code: '300750.SZ', name: '回撤样本', candles }, { maxDrawdownPct: 10 });
    expect(signal.dataSufficient).toBe(true);
    expect(signal.direction).toBe('risk');
    expect(signal.matched).toBe(false);
  });

  it('支持动态注册自定义策略插件', () => {
    registerStrategy({
      id: 'custom-test-plugin',
      name: '测试自定义策略',
      category: 'custom',
      version: '0.1.0',
      description: '验证插件扩展接口',
      disclaimer: '仅用于单元测试',
      params: [],
      evaluate: (ctx) => ({
        strategyId: 'custom-test-plugin',
        code: ctx.code,
        name: ctx.name,
        matched: ctx.candles.length > 0,
        score: 66,
        direction: 'watch',
        summary: '自定义策略运行正常',
        reasons: ['已通过插件接口调用'],
        metrics: {},
        dataSufficient: true,
      }),
    });
    const out = runStrategy('custom-test-plugin', { code: '000001.SZ', name: '测试', candles: makeTrendCandles(3) });
    expect(out.matched).toBe(true);
    expect(out.score).toBe(66);
  });
});
