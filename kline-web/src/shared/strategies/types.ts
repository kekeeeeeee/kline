/**
 * 策略插件化核心类型定义。
 * 后续新增自定义选股/择时/复盘策略时，只需实现 StrategyPlugin 接口并在 registry.ts 注册即可，
 * 前端“策略实验室”会自动识别参数表单与信号结果展示，无需改动框架代码。
 */

export type StrategyCategory = 'trend' | 'momentum' | 'sentiment' | 'risk' | 'custom';

export type SignalDirection = 'bullish' | 'watch' | 'risk' | 'neutral';

export interface StrategyParamDef {
  /** 参数唯一键 */
  key: string;
  /** 中文显示名称 */
  label: string;
  /** 参数类型 */
  type: 'number' | 'boolean';
  /** 默认值 */
  defaultValue: number | boolean;
  /** 数值最小值（仅 number 有效） */
  min?: number;
  /** 数值最大值（仅 number 有效） */
  max?: number;
  /** 步进值（仅 number 有效） */
  step?: number;
  /** 参数单位或简短说明 */
  unit?: string;
  description?: string;
}

export interface StrategyCandle {
  label: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  amount: number | null;
}

export interface StrategyQuote {
  code: string;
  name: string;
  price: number | null;
  pct: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  preClose: number | null;
  volume: number | null;
  amount: number | null;
  turnoverRate: number | null;
}

export interface StrategyContext {
  code: string;
  name: string;
  quote?: StrategyQuote | null;
  candles: readonly StrategyCandle[];
}

export interface StrategySignal {
  strategyId: string;
  code: string;
  name: string;
  /** 是否触发关注/命中条件 */
  matched: boolean;
  /** 规则匹配强度分（0-100，仅代表满足规则的程度，不预测收益） */
  score: number;
  /** 信号方向分类 */
  direction: SignalDirection;
  /** 一句话核心结论 */
  summary: string;
  /** 逐条可核验的判定依据 */
  reasons: string[];
  /** 关键量化指标快照 */
  metrics: Record<string, string | number | null>;
  /** 样本数据是否完整 */
  dataSufficient: boolean;
}

export type StrategyParamValues = Record<string, number | boolean>;

export interface StrategyPlugin {
  id: string;
  name: string;
  category: StrategyCategory;
  version: string;
  description: string;
  disclaimer: string;
  params: readonly StrategyParamDef[];
  evaluate: (ctx: StrategyContext, params: StrategyParamValues) => StrategySignal;
}
