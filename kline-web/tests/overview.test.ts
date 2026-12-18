import { describe, expect, it } from 'vitest';
import { extractOverviewExtras } from '../src/client/overviewModel.ts';

const valid = {
  analytics: {
    cycle: { stages: ['冰点', '修复', '发酵', '高潮'], current: '修复', temperature: 42, summary: '规则示例' },
    profit: { score: 51, items: [{ label: '涨停家数', value: '60 家', pct: 67 }] },
    loss: { score: 24, items: [{ label: '炸板率', value: '20%', pct: 40 }] },
    position: { pct: 40, action: '轻仓试探', sub: [{ label: '高度', val: '一般' }] },
    attack: { verdict: '略偏多', tag: '观察', diff: 27 },
  },
  leader: { code: '000001.SZ', name: '样例', market: 'SZ', boards: 4, industry: '软件开发', pct: 9.99, turnover: 20.1, amountYi: 30.2, sealYi: 1.3, price: 12.5 },
  themes: [{ name: '人工智能', count: 5, samples: ['样例一', '样例二'] }],
};

describe('旧版情绪周期概览的数据适配', () => {
  it('保留完整可用的周期、赚钱/亏钱、风险纪律、龙头和题材', () => {
    const out = extractOverviewExtras(valid);
    expect(out.analytics?.cycle.stages).toEqual(['冰点', '修复', '发酵', '高潮']);
    expect(out.analytics?.profit.score).toBe(51);
    expect(out.analytics?.position.pct).toBe(40);
    expect(out.leader?.boards).toBe(4);
    expect(out.themes[0].samples).toEqual(['样例一', '样例二']);
  });
  it('不把缺字段、空串和非法数值补成看似真实的 0', () => {
    const out = extractOverviewExtras({ analytics: { cycle: { temperature: 'x' }, profit: { score: null }, position: { pct: NaN } }, leader: { name: '', boards: -1 }, themes: [{ name: '', count: 0 }, null] });
    expect(out.analytics?.cycle.temperature).toBeNull();
    expect(out.analytics?.profit.score).toBeNull();
    expect(out.analytics?.position.pct).toBeNull();
    expect(out.leader).toBeNull();
    expect(out.themes).toEqual([]);
  });
  it('全部缺失时返回可判定的空值', () => {
    expect(extractOverviewExtras(null)).toEqual({ analytics: null, leader: null, themes: [] });
  });
});
