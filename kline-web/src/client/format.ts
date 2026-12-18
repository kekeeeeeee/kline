/** Locale + numeric formatting helpers shared by every page. All market data is supplied by the API. */

export type Tone = 'up' | 'down' | 'flat' | 'neutral' | 'gold';

export const CODE_PATTERN = /^\d{6}\.(SH|SZ|BJ)$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function classNames(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/[,，\s]/g, '').replace(/%$/, '');
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Return the first non-empty own field among several backend naming conventions. */
export function pickField(source: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

export function pickNumber(source: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const n = toNumber(source[key]);
    if (n !== null) return n;
  }
  return null;
}

export function fmtNumber(value: unknown, digits = 2): string {
  const n = toNumber(value);
  if (n === null) return '—';
  return n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtInteger(value: unknown): string {
  const n = toNumber(value);
  if (n === null) return '—';
  return Math.round(n).toLocaleString('zh-CN');
}

/** Generic number: keep up to four decimals, grouping thousands. Used for unknown table columns. */
export function fmtGenericNumber(value: unknown): string {
  const n = toNumber(value);
  if (n === null) return '—';
  const digits = Math.abs(n) >= 1 || Number.isInteger(n) ? 2 : 4;
  return n.toLocaleString('zh-CN', { maximumFractionDigits: digits });
}

export function fmtPrice(value: unknown): string {
  const n = toNumber(value);
  if (n === null) return '—';
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Signed price change, e.g. +1.20 / -0.35. */
export function fmtSigned(value: unknown, digits = 2): string {
  const n = toNumber(value);
  if (n === null) return '—';
  const abs = Math.abs(n).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${abs}`;
}

/** API percentages are percentage points (1.25 means 1.25%). */
export function fmtPct(value: unknown, digits = 2, withSign = true): string {
  const n = toNumber(value);
  if (n === null) return '—';
  const sign = withSign && n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}${Math.abs(n).toFixed(digits)}%`;
}

export function fmtSmart(value: unknown, digits = 2): string {
  const n = toNumber(value);
  if (n === null) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${(n / 1e12).toFixed(digits)}万亿`;
  if (abs >= 1e8) return `${(n / 1e8).toFixed(digits)}亿`;
  if (abs >= 1e4) return `${(n / 1e4).toFixed(digits)}万`;
  return n.toLocaleString('zh-CN', { maximumFractionDigits: digits });
}

export function toneOf(value: unknown): Tone {
  const n = toNumber(value);
  if (n === null || n === 0) return 'flat';
  return n > 0 ? 'up' : 'down';
}

/** A-share convention: red for up, green for down. */
export function toneClass(value: unknown): string {
  const tone = toneOf(value);
  return tone === 'up' ? 'tone-up' : tone === 'down' ? 'tone-down' : tone === 'flat' ? 'tone-flat' : tone === 'gold' ? 'tone-gold' : '';
}

export function signedTone(value: unknown): Tone {
  return toneOf(value);
}

export function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
}

export function isValidCode(value: string): boolean {
  return CODE_PATTERN.test(normalizeCode(value));
}

/** Asia/Shanghai timezone helpers for A-share dates regardless of the browser locale. */
const TZ = 'Asia/Shanghai';

function partsOf(date: Date): Record<string, string> {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const out: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') out[part.type] = part.value;
  }
  return out;
}

export function chinaToday(): string {
  const p = partsOf(new Date());
  return `${p.year}-${p.month}-${p.day}`;
}

export function toDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value > 1e9 ? value * 1000 : value > 1e8 ? value * 1000 : NaN;
    if (Number.isNaN(ms)) return null;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return null;
    if (/^\d{13}$/.test(s)) return toDate(Number(s));
    if (/^\d{10}$/.test(s)) return toDate(Number(s));
    if (/^\d{8}$/.test(s)) {
      const d = new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00+08:00`);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    // Date-only strings are displayed as trading dates; parsing them as local midnight is enough here.
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const d = new Date(`${s}T00:00:00+08:00`);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function fmtDateTime(value: unknown): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim();
  const d = toDate(value);
  if (!d) return typeof value === 'string' && value ? value : '—';
  const p = partsOf(d);
  return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export function fmtFullDateTime(value: unknown): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim();
  const d = toDate(value);
  if (!d) return typeof value === 'string' && value ? value : '—';
  const p = partsOf(d);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export function fmtTimeOnly(value: unknown): string {
  const d = toDate(value);
  if (!d) return typeof value === 'string' && value ? value : '—';
  const p = partsOf(d);
  return `${p.hour}:${p.minute}:${p.second}`;
}

export function fmtDate(value: unknown): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim();
  const d = toDate(value);
  if (!d) return typeof value === 'string' && value ? value : '—';
  const p = partsOf(d);
  return `${p.year}-${p.month}-${p.day}`;
}

export function fmtRelative(value: unknown): string {
  const d = toDate(value);
  if (!d) return fmtDateTime(value);
  const diff = Date.now() - d.getTime();
  if (!Number.isFinite(diff)) return fmtDateTime(value);
  const abs = Math.abs(diff);
  if (abs < 60_000) return diff >= 0 ? '刚刚' : '片刻后';
  if (abs < 3_600_000) return `${Math.floor(abs / 60_000)} 分钟${diff >= 0 ? '前' : '后'}`;
  if (abs < 86_400_000) return `${Math.floor(abs / 3_600_000)} 小时${diff >= 0 ? '前' : '后'}`;
  return fmtDateTime(value);
}

export function initialOf(name: string | null | undefined, fallback = 'K'): string {
  const text = (name || '').trim();
  return text ? Array.from(text)[0]!.toUpperCase() : fallback;
}

/** Try to split input into a numeric part and a suffix such as 万/亿/% so cells stay readable. */
export function safeText(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? '是' : '否';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Parse tags typed in the editor: comma / Chinese comma / whitespace separated, `#` optional. */
export function parseTagsInput(input: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const piece of input.split(/[,，;；\n]+/)) {
    for (const word of piece.split(/\s+/)) {
      const tag = word.trim().replace(/^#+/, '').slice(0, 24);
      if (tag && !seen.has(tag)) {
        seen.add(tag);
        result.push(tag);
      }
    }
  }
  return result.slice(0, 10);
}
