import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { assertWriteOrigin, str, readJson, ApiError, type Env } from './validation.ts';
import { requireSession, logAudit, rateAllowed } from './auth.ts';
import { syncCollection } from './market.ts';
import { scan } from './scan.ts';
import { isRecord } from '../shared/market.ts';
import type { StrategyParamValues } from '../shared/strategies/types.ts';

type Vars = { Bindings: Env; Variables: { session: import('./auth.ts').Session } };
type Row = Record<string, unknown>;
const now = () => Date.now();
export const CODE_RE = /^\d{6}\.(SH|SZ|BJ)$/;

function dateOnly(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(v + 'T00:00:00Z'); return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === v ? v : null;
}
function parseTags(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) { const s = str(item, 24)?.replace(/^#+/, ''); if (s && !out.includes(s)) out.push(s); }
  return out.slice(0, 10);
}
function noteDto(r: Row) { return { id: r.id, date: r.trade_date, code: r.code, title: r.title, body: r.body, tags: JSON.parse((r.tags_json as string) || '[]'), version: r.version, deleted: !!r.deleted_at, createdAt: r.created_at, updatedAt: r.updated_at }; }
function reportDto(r: Row, body = false) { const d: Row = { id: r.id, title: r.title, source: r.source, jobId: r.job_id ?? null, createdAt: r.created_at, provenance: JSON.parse((r.provenance_json as string) || '{}') }; if (body) d.body = r.body; return d; }
function jobDto(r: Row) { return { id: r.id, code: r.code, name: r.name, status: r.status, stage: r.stage ?? null, progress: JSON.parse((r.progress_json as string) || '[]'), error: r.error ?? null, model: r.model ?? null, createdAt: r.created_at, updatedAt: r.updated_at, startedAt: r.started_at ?? null, finishedAt: r.finished_at ?? null, cancelRequested: !!r.cancel_requested }; }

export const contentRoutes = new Hono<Vars>();

contentRoutes.post('/strategies/scan', async context => {
  const session = await requireSession(context, { csrf: true });
  const { codes, id, params } = await readJson(context.req.raw);
  if (!Array.isArray(codes) || !codes.every(code => typeof code === 'string' && CODE_RE.test(code)) || typeof id !== 'string' ||
      !isRecord(params) || !Object.values(params).every(value => typeof value === 'boolean' || typeof value === 'number')) {
    throw new ApiError(400, 'INVALID_INPUT', '策略参数或标的无效');
  }
  if (!await rateAllowed(context.env, 'strategy-scan', session.userId, 18, 60)) throw new ApiError(429, 'RATE_LIMITED', '扫描过于频繁');
  return context.json(await scan(context.env, codes, id, params as StrategyParamValues));
});

contentRoutes.get('/watchlist', async (c) => {
  const s = await requireSession(c);
  const r = await c.env.DB.prepare('SELECT code,name,created_at FROM watchlist WHERE user_id=? ORDER BY created_at DESC LIMIT 50').bind(s.userId).all();
  return c.json({ items: r.results.map((x) => ({ code: x.code, name: x.name })) });
});
contentRoutes.post('/watchlist', async (c) => {
  const s = await requireSession(c, { csrf: true }); const b = await readJson(c.req.raw);
  const code = str(b.code, 10)?.toUpperCase(), name = str(b.name, 40);
  if (!code || !CODE_RE.test(code) || !name) throw new ApiError(400, 'INVALID_INPUT', '需要有效的 A 股代码和名称');
  const count = await c.env.DB.prepare('SELECT COUNT(*) n FROM watchlist WHERE user_id=?').bind(s.userId).first<{ n: number }>();
  if ((count?.n ?? 0) >= 50) throw new ApiError(409, 'WATCHLIST_LIMIT', '自选上限为 50 只');
  await c.env.DB.prepare('INSERT INTO watchlist (user_id,code,name,created_at) VALUES (?,?,?,?) ON CONFLICT(user_id,code) DO UPDATE SET name=excluded.name').bind(s.userId, code, name, now()).run();
  await syncCollection(c.env);
  return c.json({ ok: true, code, name }, 201);
});
contentRoutes.delete('/watchlist/:code', async (c) => {
  const s = await requireSession(c, { csrf: true }); assertWriteOrigin(c.req.raw, c.env);
  const code = c.req.param('code').toUpperCase(); if (!CODE_RE.test(code)) throw new ApiError(400, 'INVALID_INPUT');
  await c.env.DB.prepare('DELETE FROM watchlist WHERE user_id=? AND code=?').bind(s.userId, code).run();
  await syncCollection(c.env);
  return c.json({ ok: true });
});

contentRoutes.get('/notes', async (c) => {
  const s = await requireSession(c); const deleted = c.req.query('deleted') === '1';
  const q = c.req.query('q')?.trim().slice(0, 80), tag = c.req.query('tag')?.trim();
  let sql = 'SELECT * FROM notes WHERE user_id=? AND ' + (deleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'); const args: unknown[] = [s.userId];
  if (q) { sql += ' AND (title LIKE ? ESCAPE ? OR body LIKE ? ESCAPE ?)'; const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`; args.push(like, '\\', like, '\\'); }
  if (tag) { sql += ' AND EXISTS (SELECT 1 FROM json_each(notes.tags_json) WHERE json_each.value=?)'; args.push(tag); }
  sql += ' ORDER BY trade_date DESC, updated_at DESC LIMIT 300';
  const r = await c.env.DB.prepare(sql).bind(...args).all<Row>(); return c.json({ items: r.results.map(noteDto) });
});
contentRoutes.post('/notes', async (c) => {
  const s = await requireSession(c, { csrf: true }); const b = await readJson(c.req.raw);
  const dt = dateOnly(b.date), code = b.code ? str(b.code, 10)?.toUpperCase() : null, title = str(b.title, 120) ?? '未命名复盘';
  const body = typeof b.body === 'string' && b.body.length <= 50_000 ? b.body : null;
  if (!dt || body === null || (code && !CODE_RE.test(code))) throw new ApiError(400, 'INVALID_INPUT', '请检查日期、证券代码和正文');
  const id = randomUUID(), t = now(), tags = parseTags(b.tags);
  await c.env.DB.prepare('INSERT INTO notes (id,user_id,trade_date,code,title,body,tags_json,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,1,?,?)').bind(id, s.userId, dt, code, title, body, JSON.stringify(tags), t, t).run();
  const r = await c.env.DB.prepare('SELECT * FROM notes WHERE user_id=? AND id=?').bind(s.userId, id).first<Row>(); return c.json({ note: noteDto(r!) }, 201);
});
contentRoutes.put('/notes/:id', async (c) => {
  const s = await requireSession(c, { csrf: true }); const b = await readJson(c.req.raw); const id = c.req.param('id'); const version = Number(b.version);
  if (!Number.isInteger(version) || version < 1) throw new ApiError(400, 'VERSION_REQUIRED', '保存请求需要版本号');
  const cur = await c.env.DB.prepare('SELECT * FROM notes WHERE user_id=? AND id=?').bind(s.userId, id).first<Row>(); if (!cur) throw new ApiError(404, 'NOT_FOUND');
  const dt = b.date === undefined ? cur.trade_date : dateOnly(b.date), code = b.code === undefined ? cur.code : (b.code ? str(b.code, 10)?.toUpperCase() : null), title = b.title === undefined ? cur.title : str(b.title, 120) ?? '未命名复盘';
  const body = b.body === undefined ? cur.body : (typeof b.body === 'string' && b.body.length <= 50_000 ? b.body : null); const tags = b.tags === undefined ? JSON.parse((cur.tags_json as string) || '[]') : parseTags(b.tags);
  if (!dt || body === null || (code && !CODE_RE.test(code as string))) throw new ApiError(400, 'INVALID_INPUT', '请检查日期、证券代码和正文');
  if (cur.deleted_at) throw new ApiError(409, 'NOTE_DELETED', '笔记在回收站中，请先恢复'); const t = now();
  const r = await c.env.DB.prepare('UPDATE notes SET trade_date=?,code=?,title=?,body=?,tags_json=?,version=version+1,updated_at=? WHERE user_id=? AND id=? AND version=? AND deleted_at IS NULL RETURNING *').bind(dt, code, title, body, JSON.stringify(tags), t, s.userId, id, version).first<Row>();
  if (!r) { const latest = await c.env.DB.prepare('SELECT * FROM notes WHERE user_id=? AND id=?').bind(s.userId, id).first<Row>(); throw new ApiError(409, 'VERSION_CONFLICT', '笔记已在其他设备修改，请核对后选择', { current: latest ? noteDto(latest) : null }); }
  return c.json({ note: noteDto(r) });
});
contentRoutes.delete('/notes/:id', async (c) => {
  const s = await requireSession(c, { csrf: true }); const id = c.req.param('id'); const r = await c.env.DB.prepare('UPDATE notes SET deleted_at=?,updated_at=?,version=version+1 WHERE user_id=? AND id=? AND deleted_at IS NULL RETURNING *').bind(now(), now(), s.userId, id).first<Row>(); if (!r) throw new ApiError(404, 'NOT_FOUND');
  return c.json({ note: noteDto(r) });
});
contentRoutes.post('/notes/:id/restore', async (c) => {
  const s = await requireSession(c, { csrf: true }); const id = c.req.param('id'); const r = await c.env.DB.prepare('UPDATE notes SET deleted_at=NULL,updated_at=?,version=version+1 WHERE user_id=? AND id=? AND deleted_at IS NOT NULL RETURNING *').bind(now(), s.userId, id).first<Row>(); if (!r) throw new ApiError(404, 'NOT_FOUND'); return c.json({ note: noteDto(r) });
});

contentRoutes.get('/reports', async (c) => {
  const s = await requireSession(c); const r = await c.env.DB.prepare('SELECT id,title,source,job_id,created_at,provenance_json FROM reports WHERE user_id=? ORDER BY created_at DESC LIMIT 200').bind(s.userId).all<Row>(); return c.json({ items: r.results.map((x) => reportDto(x)) });
});
contentRoutes.get('/reports/:id', async (c) => {
  const s = await requireSession(c); const r = await c.env.DB.prepare('SELECT * FROM reports WHERE user_id=? AND id=?').bind(s.userId, c.req.param('id')).first<Row>(); if (!r) throw new ApiError(404, 'NOT_FOUND'); return c.json({ report: reportDto(r, true) });
});
contentRoutes.post('/reports/import', async (c) => {
  const s = await requireSession(c, { csrf: true }); assertWriteOrigin(c.req.raw, c.env); if (!(await rateAllowed(c.env, 'report-import', s.userId, 30, 3600))) throw new ApiError(429, 'RATE_LIMITED', '导入过于频繁');
  const b = await readJson(c.req.raw); const title = str(b.title, 160), body = typeof b.body === 'string' ? b.body : null; if (!title || !body || body.length > 500_000 || !body.trim()) throw new ApiError(400, 'INVALID_INPUT', '需要报告标题和正文，且不超过 500000 字符');
  const id = randomUUID(), t = now(), source = str(b.source, 40) ?? 'manual-import';
  await c.env.DB.prepare('INSERT INTO reports (id,user_id,title,body,source,created_at,provenance_json) VALUES (?,?,?,?,?,?,?)').bind(id, s.userId, title, body, source, t, JSON.stringify({ importedAt: t, importedBy: s.userId, originalTime: typeof b.originalTime === 'string' ? b.originalTime.slice(0, 40) : null, verified: false })).run();
  await logAudit(c.env, c.req.raw, s.userId, 'report.import', 'report', id); const r = await c.env.DB.prepare('SELECT * FROM reports WHERE user_id=? AND id=?').bind(s.userId, id).first<Row>(); return c.json({ report: reportDto(r!, true) }, 201);
});
contentRoutes.get('/reports/:id/download', async (c) => {
  const s = await requireSession(c); const r = await c.env.DB.prepare('SELECT title,body FROM reports WHERE user_id=? AND id=?').bind(s.userId, c.req.param('id')).first<{ title: string; body: string }>(); if (!r) throw new ApiError(404, 'NOT_FOUND');
  const safe = r.title.replace(/[\r\n"\\]/g, '_').slice(0, 100);
  return new Response(r.body, { headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safe + '.md')}`, 'Cache-Control': 'private, no-store' } });
});

contentRoutes.get('/jobs', async (c) => {
  const s = await requireSession(c); const r = await c.env.DB.prepare('SELECT * FROM jobs WHERE user_id=? ORDER BY created_at DESC LIMIT 60').bind(s.userId).all<Row>(); return c.json({ items: r.results.map(jobDto) });
});
contentRoutes.get('/jobs/:id', async (c) => {
  const s = await requireSession(c); const r = await c.env.DB.prepare('SELECT * FROM jobs WHERE user_id=? AND id=?').bind(s.userId, c.req.param('id')).first<Row>(); if (!r) throw new ApiError(404, 'NOT_FOUND'); return c.json({ job: jobDto(r) });
});
contentRoutes.post('/jobs', async (c) => {
  const s = await requireSession(c, { csrf: true });
  const backend = c.env.RESEARCH_BACKEND === 'python-crewai' ? 'python-crewai' : 'worker-ai';
  if (backend === 'worker-ai' && (!c.env.MODEL_BASE_URL || !c.env.MODEL_API_KEY || !c.env.MODEL_NAME)) throw new ApiError(503, 'MODEL_NOT_CONFIGURED', '尚未配置 AI 模型；历史报告仍可查看和导入');
  if (backend === 'python-crewai' && (!c.env.CREW_SERVICE_URL || !c.env.CREW_SERVICE_TOKEN)) throw new ApiError(503, 'CREW_SERVICE_NOT_CONFIGURED', '尚未配置 Python CrewAI 运行服务');
  if (!(await rateAllowed(c.env, 'job-create', s.userId, 6, 3600))) throw new ApiError(429, 'RATE_LIMITED', '研究任务发起过于频繁，请稍后再试');
  const b = await readJson(c.req.raw); const code = str(b.code, 10)?.toUpperCase(), name = str(b.name, 40);
  if (!code || !CODE_RE.test(code) || !name) throw new ApiError(400, 'INVALID_INPUT', '需要有效的 A 股代码和名称');
  const running = await c.env.DB.prepare("SELECT COUNT(*) n FROM jobs WHERE user_id=? AND status IN ('queued','running')").bind(s.userId).first<{ n: number }>();
  if ((running?.n ?? 0) >= 1) throw new ApiError(409, 'JOB_ACTIVE', '已有研究任务正在进行');
  // 保证其他用户也无法用脚本拖垮有限模型预算。
  const all = await c.env.DB.prepare("SELECT COUNT(*) n FROM jobs WHERE status IN ('queued','running')").first<{ n: number }>();
  if ((all?.n ?? 0) >= 2) throw new ApiError(429, 'JOB_CAPACITY', '研究队列已满，请稍后再试');
  const id = randomUUID(), t = now(); const modelName = backend === 'python-crewai' ? 'python-crewai（由服务记录实际模型）' : c.env.MODEL_NAME;
  await c.env.DB.prepare("INSERT INTO jobs (id,user_id,code,name,status,created_at,updated_at,model,payload_json) VALUES (?,?,?,?,'queued',?,?,?,?)").bind(id, s.userId, code, name, t, t, modelName, JSON.stringify({ requestedAt: t, backend })).run();
  if (!c.env.RESEARCH) throw new ApiError(503, 'RUNNER_UNAVAILABLE', '研究服务尚未部署');
  try {
    if (backend === 'python-crewai') {
      let url: URL; try { url = new URL(c.env.CREW_SERVICE_URL!.replace(/\/+$/, '') + '/v1/jobs'); } catch { throw new Error('invalid crew service url'); }
      if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('insecure crew service url');
      const remote = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${c.env.CREW_SERVICE_TOKEN}` }, body: JSON.stringify({ id, code, name }), signal: AbortSignal.timeout(10_000) });
      if (!remote.ok) throw new Error(`crew service HTTP ${remote.status}`);
    }
    await c.env.RESEARCH.get(c.env.RESEARCH.idFromName(id)).fetch('https://internal/job/start', { method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-job': id }, body: JSON.stringify({ id, userId: s.userId, code, name, backend }) });
  }
  catch { await c.env.DB.prepare("UPDATE jobs SET status='failed',error=?,updated_at=? WHERE id=? AND status='queued'").bind('研究服务启动失败，可在队列管理中重新发起。', now(), id).run(); }
  await logAudit(c.env, c.req.raw, s.userId, 'job.create', 'job', id); const r = await c.env.DB.prepare('SELECT * FROM jobs WHERE id=?').bind(id).first<Row>(); return c.json({ job: jobDto(r!) }, 202);
});
contentRoutes.post('/jobs/:id/cancel', async (c) => {
  const s = await requireSession(c, { csrf: true }); const id = c.req.param('id'); const r = await c.env.DB.prepare('SELECT status FROM jobs WHERE id=? AND user_id=?').bind(id, s.userId).first<{ status: string }>(); if (!r) throw new ApiError(404, 'NOT_FOUND');
  if (['succeeded', 'failed', 'cancelled'].includes(r.status)) return c.json({ ok: true });
  await c.env.DB.prepare('UPDATE jobs SET cancel_requested=1,updated_at=? WHERE id=? AND user_id=?').bind(now(), id, s.userId).run();
  return c.json({ ok: true, willStop: '当前模型请求结束后停止，不会自动重发。' });
});
