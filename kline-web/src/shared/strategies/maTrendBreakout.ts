import type { StrategyCandle, StrategyPlugin, StrategyParamValues, StrategySignal } from './types.ts';

/** 计算最近 n 根 K 线的收盘简单均线，样本不足时返回 null。 */
function calcSma(candles: readonly StrategyCandle[], period: number, endIndex: number): number | null {
  if (period <= 0 || endIndex + 1 < period) return null;
  let sum = 0;
  for (let i = endIndex - period + 1; i <= endIndex; i++) {
    sum += candles[i]!.close;
  }
  return sum / period;
}

/** 计算指定区间内的有效成交量均值，缺失量能时返回 null。 */
function calcAvgVolume(candles: readonly StrategyCandle[], period: number, endIndex: number): number | null {
  if (period <= 0 || endIndex + 1 < period) return null;
  let sum = 0;
  let count = 0;
  for (let i = endIndex - period + 1; i <= endIndex; i++) {
    const v = candles[i]!.volume;
    if (v !== null && Number.isFinite(v) && v >= 0) {
      sum += v;
      count += 1;
    }
  }
  return count >= Math.ceil(period * 0.6) ? sum / count : null;
}

/**
 * 示例趋势策略：均线多头与放量突破观察。
 * 通过真实历史日 K 计算短期/中期/长期均线多头排列及量能放大倍数，供后续扩展参考。
 */
export const maTrendBreakoutStrategy: StrategyPlugin = {
  id: 'ma-trend-breakout',
  name: '均线多头与放量观察',
  category: 'trend',
  version: '1.0.0',
  description: '基于日 K 线检验短/中/长期均线多头排列、收盘站上均线及成交量相对均量放大情况。',
  disclaimer: '本策略为规则化技术形态观察，仅供复盘研究参考，不构成投资建议。',
  params: [
    { key: 'shortPeriod', label: '短期均线', type: 'number', defaultValue: 5, min: 3, max: 20, step: 1, unit: '日' },
    { key: 'midPeriod', label: '中期均线', type: 'number', defaultValue: 10, min: 5, max: 60, step: 1, unit: '日' },
    { key: 'longPeriod', label: '长期均线', type: 'number', defaultValue: 20, min: 10, max: 120, step: 1, unit: '日' },
    { key: 'minVolumeRatio', label: '放量倍数阈值', type: 'number', defaultValue: 1.3, min: 0.8, max: 5, step: 0.1, unit: '倍' },
  ],
  evaluate(ctx, params: StrategyParamValues): StrategySignal {
    const shortP = Number(params.shortPeriod ?? 5);
    const midP = Number(params.midPeriod ?? 10);
    const longP = Number(params.longPeriod ?? 20);
    const minVolRatio = Number(params.minVolumeRatio ?? 1.3);
    const required = Math.max(shortP, midP, longP, 6);

    if (ctx.candles.length < required) {
      return {
        strategyId: this.id,
        code: ctx.code,
        name: ctx.name,
        matched: false,
        score: 0,
        direction: 'neutral',
        summary: `有效 K 线不足（需至少 ${required} 根，当前 ${ctx.candles.length} 根），无法评估。`,
        reasons: [`当前样本仅 ${ctx.candles.length} 根，按“缺数据不补造”原则跳过判定。`],
        metrics: { 样本数: ctx.candles.length, 需样本数: required },
        dataSufficient: false,
      };
    }

    const lastIdx = ctx.candles.length - 1;
    const last = ctx.candles[lastIdx]!;
    const prev = ctx.candles[lastIdx - 1]!;
    const maShort = calcSma(ctx.candles, shortP, lastIdx)!;
    const maMid = calcSma(ctx.candles, midP, lastIdx)!;
    const maLong = calcSma(ctx.candles, longP, lastIdx)!;
    const prevMaShort = calcSma(ctx.candles, shortP, lastIdx - 1);
    const avgVol5 = calcAvgVolume(ctx.candles, 5, lastIdx - 1);
    const volRatio = avgVol5 && avgVol5 > 0 && last.volume !== null ? last.volume / avgVol5 : null;
    const dayPct = prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : null;

    const reasons: string[] = [];
    let score = 0;

    const bullishAligned = maShort > maMid && maMid > maLong;
    if (bullishAligned) {
      score += 40;
      reasons.push(`MA${shortP}(${maShort.toFixed(2)}) > MA${midP}(${maMid.toFixed(2)}) > MA${longP}(${maLong.toFixed(2)})，呈多头排列`);
    } else if (maShort > maLong) {
      score += 18;
      reasons.push(`短期均线 MA${shortP} 位于 MA${longP} 上方，但尚未完全多头排列`);
    } else {
      reasons.push(`均线未形成多头排列（MA${shortP}=${maShort.toFixed(2)}, MA${longP}=${maLong.toFixed(2)}）`);
    }

    const aboveShort = last.close >= maShort;
    if (aboveShort) {
      score += 20;
      reasons.push(`最新收盘 ${last.close.toFixed(2)} 站稳 MA${shortP} 上方`);
    } else {
      reasons.push(`最新收盘 ${last.close.toFixed(2)} 位于 MA${shortP} 下方`);
    }

    const risingShort = prevMaShort !== null && maShort > prevMaShort;
    if (risingShort) {
      score += 15;
      reasons.push(`MA${shortP} 较前一日上行`);
    }

    const volumeBreakout = volRatio !== null && volRatio >= minVolRatio;
    if (volumeBreakout) {
      score += 25;
      reasons.push(`量比相对前 5 日均量放大 ${volRatio.toFixed(2)} 倍（阈值 ${minVolRatio} 倍）`);
    } else if (volRatio !== null) {
      score += Math.round(Math.min(12, volRatio * 8));
      reasons.push(`量能为前 5 日均量的 ${volRatio.toFixed(2)} 倍，未达放量阈值 ${minVolRatio} 倍`);
    } else {
      reasons.push('成交量字段缺失，未计入放量加分');
    }

    const matched = bullishAligned && aboveShort && (volumeBreakout || score >= 70);
    const direction = matched ? 'bullish' : score >= 45 ? 'watch' : last.close < maLong ? 'risk' : 'neutral';
    const summary = matched
      ? `命中多头趋势规则（${score} 分）：均线多头且站稳 MA${shortP}${volumeBreakout ? '并伴随放量' : ''}。`
      : score >= 45
        ? `趋势观察中（${score} 分）：部分条件满足，等待量能或均线进一步确认。`
        : `未命中多头趋势规则（${score} 分）。`;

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
        最新收盘: Number(last.close.toFixed(2)),
        日涨跌幅: dayPct !== null ? `${dayPct >= 0 ? '+' : ''}${dayPct.toFixed(2)}%` : null,
        [`MA${shortP}`]: Number(maShort.toFixed(2)),
        [`MA${midP}`]: Number(maMid.toFixed(2)),
        [`MA${longP}`]: Number(maLong.toFixed(2)),
        量能倍数: volRatio !== null ? Number(volRatio.toFixed(2)) : null,
      },
      dataSufficient: true,
    };
  },
};
