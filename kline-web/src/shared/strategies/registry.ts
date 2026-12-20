import { maTrendBreakoutStrategy } from './maTrendBreakout.ts';
import { volumePriceMomentumStrategy } from './volumePriceMomentum.ts';
import type { StrategyContext, StrategyParamValues, StrategyPlugin, StrategySignal } from './types.ts';

export * from './types.ts';

/**
 * 策略注册表：后续新增自有策略时，只需新建模块并加入 BUILTIN_STRATEGIES 或调用 registerStrategy。
 */
const BUILTIN_STRATEGIES: StrategyPlugin[] = [
  maTrendBreakoutStrategy,
  volumePriceMomentumStrategy,
];

const strategyMap = new Map<string, StrategyPlugin>(
  BUILTIN_STRATEGIES.map((plugin) => [plugin.id, plugin]),
);

export function listStrategies(): StrategyPlugin[] {
  return Array.from(strategyMap.values());
}

export function getStrategy(id: string): StrategyPlugin | undefined {
  return strategyMap.get(id);
}

/** 运行时注册外部或用户自定义策略插件（相同 id 将替换原定义）。 */
export function registerStrategy(plugin: StrategyPlugin): void {
  strategyMap.set(plugin.id, plugin);
}

/** 合并并校验策略参数，越界数值钳制到合法区间，非法值回落到默认值。 */
export function resolveStrategyParams(
  plugin: StrategyPlugin,
  overrides: Partial<StrategyParamValues> = {},
): StrategyParamValues {
  const resolved: StrategyParamValues = {};
  for (const def of plugin.params) {
    const raw = overrides[def.key];
    if (def.type === 'boolean') {
      resolved[def.key] = typeof raw === 'boolean' ? raw : Boolean(def.defaultValue);
      continue;
    }
    let val = typeof raw === 'number' && Number.isFinite(raw) ? raw : Number(def.defaultValue);
    if (def.min !== undefined && val < def.min) val = def.min;
    if (def.max !== undefined && val > def.max) val = def.max;
    resolved[def.key] = val;
  }
  return resolved;
}

/** 按策略 ID 执行单标的分析。 */
export function runStrategy(
  strategyId: string,
  ctx: StrategyContext,
  overrides: Partial<StrategyParamValues> = {},
): StrategySignal {
  const plugin = strategyMap.get(strategyId);
  if (!plugin) {
    throw new Error(`未找到策略插件：${strategyId}`);
  }
  const params = resolveStrategyParams(plugin, overrides);
  return plugin.evaluate(ctx, params);
}
