import { parseSecurityCode, type KlineBar } from '../shared/market.ts';
import { getStrategy, resolveStrategyParams, runStrategy, type StrategyParamValues } from '../shared/strategies/registry.ts';
import { fetchTencentKline, mapLimit, safeErrorText, type MarketBindings, withCache } from './market.ts';
import { ApiError } from './validation.ts';

/** 手动、定时和回测共用的前复权窗口，调用方只传入截至判定日的样本。 */
export function evaluateWindow(code: string, name: string, bars: KlineBar[], id: string, params: StrategyParamValues) {
  const candles = bars.slice(-120).map(bar => ({ ...bar, label: bar.date, amount: bar.amountWan === null ? null : bar.amountWan * 10000 }));
  const signal = runStrategy(id, { code, name, candles }, params);
  return { ...signal, metrics: { ...signal.metrics, 数据日期: candles.at(-1)?.label ?? null, 复权: '前复权' } };
}

export async function scan(env: MarketBindings, codes: string[], id: string, overrides: StrategyParamValues) {
  const plugin = getStrategy(id);
  if (!plugin || !codes.length || codes.length > 50) throw new ApiError(400, 'INVALID_INPUT', '策略或标的数量无效');
  const params = resolveStrategyParams(plugin, overrides);
  const errors: string[] = [];
  const results = await mapLimit([...new Set(codes)], 3, async code => {
    const parsed = parseSecurityCode(code);
    if (!parsed.ok) { errors.push(parsed.error); return null; }
    const ref = parsed.value;
    try {
      const result = await withCache(env, 'scan:qfq:' + ref.code, 60, async () => {
        const data = await fetchTencentKline(ref, 120, 'qfq');
        const asOf = data.bars.at(-1)?.date;
        if (data.invalidRows || !asOf) throw new Error('日线不完整');
        return { data, meta: { status: 'ok', source: 'proxy.finance.qq.com', asOf, fetchedAt: new Date().toISOString(), errors: [] } };
      });
      if (!result.data || result.meta.status !== 'ok') throw new Error('缺失有效日线');
      return evaluateWindow(ref.code, result.data.name || ref.code, result.data.bars, id, params);
    } catch (error) {
      errors.push(ref.code + '：' + safeErrorText(error, '无法取得完整前复权日线'));
      return null;
    }
  });
  return { signals: results.filter(item => item !== null), errors, version: plugin.version, params };
}
