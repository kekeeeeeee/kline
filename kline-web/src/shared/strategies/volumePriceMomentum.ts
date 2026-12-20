import type { StrategyPlugin, StrategyParamValues, StrategySignal } from './types.ts';

/**
 * 示例动量与风控策略：区间动量与回撤风控观察。
 * 统计近期区间涨跌幅、相对高点回撤与价格区间位置，帮助复盘识别强势延续或高位回撤风险。
 */
export const volumePriceMomentumStrategy: StrategyPlugin = {
  id: 'range-momentum-risk',
  name: '区间动量与回撤风控观察',
  category: 'momentum',
  version: '1.0.0',
  description: '统计最近 N 个交易日区间涨幅、区间位置百分位及最高点回撤幅度，区分趋势强势与回撤风险。',
  disclaimer: '本策略仅反映历史价格区间的统计特征，不构成买卖依据。',
  params: [
    { key: 'lookbackDays', label: '回看窗口', type: 'number', defaultValue: 20, min: 5, max: 60, step: 1, unit: '日' },
    { key: 'minGainPct', label: '强势区间涨幅', type: 'number', defaultValue: 8, min: 0, max: 50, step: 1, unit: '%' },
    { key: 'maxDrawdownPct', label: '风控回撤阈值', type: 'number', defaultValue: 10, min: 3, max: 35, step: 1, unit: '%' },
  ],
  evaluate(ctx, params: StrategyParamValues): StrategySignal {
    const lookback = Number(params.lookbackDays ?? 20);
    const minGain = Number(params.minGainPct ?? 8);
    const maxDrawdown = Number(params.maxDrawdownPct ?? 10);

    if (ctx.candles.length < lookback) {
      return {
        strategyId: this.id,
        code: ctx.code,
        name: ctx.name,
        matched: false,
        score: 0,
        direction: 'neutral',
        summary: `K 线样本不足（需 ${lookback} 日，当前 ${ctx.candles.length} 日）。`,
        reasons: ['历史样本未覆盖完整回看窗口，跳过计算。'],
        metrics: { 样本数: ctx.candles.length, 回看窗口: lookback },
        dataSufficient: false,
      };
    }

    const slice = ctx.candles.slice(-lookback);
    const first = slice[0]!;
    const last = slice[slice.length - 1]!;
    let highest = -Infinity;
    let lowest = Infinity;
    let upDays = 0;
    for (let i = 0; i < slice.length; i++) {
      const c = slice[i]!;
      if (c.high > highest) highest = c.high;
      if (c.low < lowest) lowest = c.low;
      if (c.close >= c.open) upDays += 1;
    }

    const rangeGainPct = first.close > 0 ? ((last.close - first.close) / first.close) * 100 : 0;
    const drawdownFromHighPct = highest > 0 ? ((highest - last.close) / highest) * 100 : 0;
    const rangePositionPct = highest > lowest ? ((last.close - lowest) / (highest - lowest)) * 100 : 50;
    const upRatioPct = (upDays / slice.length) * 100;

    const reasons: string[] = [
      `近 ${lookback} 日区间涨跌幅 ${rangeGainPct >= 0 ? '+' : ''}${rangeGainPct.toFixed(2)}%`,
      `距离区间最高价(${highest.toFixed(2)})回撤 ${drawdownFromHighPct.toFixed(2)}%`,
      `当前位于近 ${lookback} 日价格区间的 ${rangePositionPct.toFixed(1)}% 分位（阳线占比 ${upRatioPct.toFixed(0)}%）`,
    ];

    let score = 50;
    if (rangeGainPct >= minGain) score += 25;
    else if (rangeGainPct < 0) score -= 18;

    if (drawdownFromHighPct <= maxDrawdown * 0.5) score += 15;
    else if (drawdownFromHighPct > maxDrawdown) score -= 25;

    if (rangePositionPct >= 70) score += 10;
    score = Math.max(0, Math.min(100, Math.round(score)));

    const isRisk = drawdownFromHighPct > maxDrawdown;
    const matched = !isRisk && rangeGainPct >= minGain && rangePositionPct >= 65;
    const direction = isRisk ? 'risk' : matched ? 'bullish' : score >= 50 ? 'watch' : 'neutral';

    const summary = isRisk
      ? `触发回撤风控提醒：距 ${lookback} 日高点已回撤 ${drawdownFromHighPct.toFixed(1)}%（超过阈值 ${maxDrawdown}%）。`
      : matched
        ? `动量强势且回撤受控（${score} 分）：近 ${lookback} 日涨 ${rangeGainPct.toFixed(1)}%，回撤仅 ${drawdownFromHighPct.toFixed(1)}%。`
        : `区间震荡观察（${score} 分）：涨幅或位置分位未达强势阈值。`;

    return {
      strategyId: this.id,
      code: ctx.code,
      name: ctx.name,
      matched,
      score,
      direction,
      summary,
      reasons,
      metrics: {
        区间涨幅: `${rangeGainPct >= 0 ? '+' : ''}${rangeGainPct.toFixed(2)}%`,
        高点回撤: `${drawdownFromHighPct.toFixed(2)}%`,
        区间位置: `${rangePositionPct.toFixed(1)}%`,
        区间最高: Number(highest.toFixed(2)),
        区间最低: Number(lowest.toFixed(2)),
      },
      dataSufficient: true,
    };
  },
};
