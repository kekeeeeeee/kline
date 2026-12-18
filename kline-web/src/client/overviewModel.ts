/** 旧版情绪周期与题材数据的严格适配；显示层不为缺字段补造分数。 */
import { isRecord, toNumber, type Tone } from './format';

export type CycleView = { stages: string[]; current: string | null; temperature: number | null; summary: string | null };
export type ScoreView = { score: number | null; items: Array<{ label: string; value: string; pct: number | null }> };
export type PositionView = { pct: number | null; action: string | null; sub: Array<{ label: string; val: string }> };
export type OverviewAnalyticsView = {
  cycle: CycleView;
  profit: ScoreView;
  loss: ScoreView;
  position: PositionView;
  attack: { verdict: string | null; tag: string | null; diff: number | null };
};
export type OverviewExtras = {
  analytics: OverviewAnalyticsView | null;
  leader: { code: string; name: string; market: string; boards: number | null; industry: string; pct: number | null; turnover: number | null; amountYi: number | null; sealYi: number | null; price: number | null; tone: Tone } | null;
  themes: Array<{ name: string; count: number; samples: string[] }>;
};
function text(value: unknown): string | null { return typeof value === 'string' && value.trim() ? value.trim() : null; }
function finite(value: unknown): number | null { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
function nonnegative(value: unknown): number | null { const n = finite(value); return n !== null && n >= 0 ? n : null; }
function items(value: unknown): Array<Record<string, unknown>> { return Array.isArray(value) ? value.filter(isRecord) : []; }
function score(value: unknown): ScoreView {
  if (!isRecord(value)) return { score: null, items: [] };
  return {
    score: finite(value.score),
    items: items(value.items).map((x) => ({ label: text(x.label) ?? '未标注', value: text(x.value) ?? '—', pct: finite(x.pct) })).slice(0, 12),
  };
}

export function extractOverviewExtras(data: unknown): OverviewExtras {
  const empty: OverviewExtras = { analytics: null, leader: null, themes: [] };
  if (!isRecord(data)) return empty;
  let analytics: OverviewAnalyticsView | null = null;
  if (isRecord(data.analytics)) {
    const a = data.analytics;
    const cycle = isRecord(a.cycle) ? a.cycle : {};
    const pos = isRecord(a.position) ? a.position : {};
    const attack = isRecord(a.attack) ? a.attack : {};
    analytics = {
      cycle: { stages: Array.isArray(cycle.stages) ? cycle.stages.map(text).filter((x): x is string => x !== null).slice(0, 12) : [], current: text(cycle.current), temperature: finite(cycle.temperature), summary: text(cycle.summary) },
      profit: score(a.profit), loss: score(a.loss),
      position: { pct: finite(pos.pct), action: text(pos.action), sub: items(pos.sub).map((x) => ({ label: text(x.label) ?? '—', val: text(x.val) ?? '—' })).slice(0, 12) },
      attack: { verdict: text(attack.verdict), tag: text(attack.tag), diff: finite(attack.diff) },
    };
  }
  let leader: OverviewExtras['leader'] = null;
  if (isRecord(data.leader) && text(data.leader.name) && text(data.leader.code)) {
    const signed = finite(data.leader.pct);
    const boards = finite(data.leader.boards);
    leader = { code: text(data.leader.code)!, name: text(data.leader.name)!, market: text(data.leader.market) ?? '', boards: boards !== null && boards >= 0 ? boards : null, industry: text(data.leader.industry) ?? '—', pct: signed, turnover: nonnegative(data.leader.turnover), amountYi: nonnegative(data.leader.amountYi), sealYi: nonnegative(data.leader.sealYi), price: nonnegative(data.leader.price), tone: signed === null || signed === 0 ? 'flat' : signed > 0 ? 'up' : 'down' };
  }
  const themes = items(data.themes).map((x) => ({ name: text(x.name), count: nonnegative(x.count) ?? 0, samples: Array.isArray(x.samples) ? x.samples.map(text).filter((s): s is string => s !== null).slice(0, 8) : [] })).filter((x): x is { name: string; count: number; samples: string[] } => x.name !== null && x.count > 0).slice(0, 12);
  return { analytics, leader, themes };
}
