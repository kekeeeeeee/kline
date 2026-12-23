import { isRecord } from './market.ts';

export type Health = {
  id: string; fields: string[]; changes: string[]; lastOk: number | null; lastError: number | null;
  reason: string | null; count: number | null; hours: { hour: number; requests: number; success: number; ms: number }[];
};

/** 只保留字段名、类型和最近 24 个小时桶，不保留上游字段值。 */
export function recordHealth(previous: Health | null, id: string, payload: unknown, start: number, now: number, error?: string): Health {
  const hour = Math.floor(now / 3600000);
  const hours = previous?.hours.filter(item => item.hour > hour - 24).map(item => ({ ...item })) ?? [];
  if (hours.at(-1)?.hour !== hour) hours.push({ hour, requests: 0, success: 0, ms: 0 });
  const current = hours.at(-1)!;
  current.requests++;
  current.ms += now - start;
  if (!error) current.success++;
  const data = isRecord(payload) ? payload.data : null;
  const rows = isRecord(data) ? data.pool : data;
  const types = new Set<string>();
  if (Array.isArray(rows)) for (const row of rows) {
    if (!isRecord(row)) continue;
    for (const [field, value] of Object.entries(row)) {
      if (/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(field)) types.add(field + ':' + (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value));
    }
  }
  const before = previous?.fields ?? [];
  const fields = types.size ? [...types].sort() : before;
  const delta = before.length ? [...fields.filter(field => !before.includes(field)).map(field => '+' + field),
    ...before.filter(field => !fields.includes(field)).map(field => '-' + field)] : [];
  return { id, fields, hours, changes: delta.length ? delta : previous?.changes ?? [], count: Array.isArray(rows) ? rows.length : null,
    lastOk: error ? previous?.lastOk ?? null : now, lastError: error ? now : previous?.lastError ?? null, reason: error ?? null };
}
