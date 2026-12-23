import { Hono, type Context } from 'hono';
import { hashPassword, verifyPassword } from '@better-auth/utils/password';
import { generateSecret, generateURI, verify as verifyOtp } from 'otplib';
import { randomUUID } from 'node:crypto';
import { equalStr, mac, open, randomToken, requireSecret, seal, sha256 } from './crypto.ts';
import { ApiError, assertWriteOrigin, cookieValue, isStrongPassword, normalizeEmail, originFrom, readJson, str, type Env, type Role, type User } from './validation.ts';

export const SESSION_COOKIE = 'kline_session';
const IDLE = 7 * 24 * 3600_000;
const ABS = 30 * 24 * 3600_000;
const MFA_FRESH = 10 * 60_000;

export type Session = { sessionId: string; userId: string; email: string; name: string; role: Role; mfaEnabled: boolean; authLevel: 'password' | 'full'; csrfHash: string; reauthAt: number | null; createdAt: number; expiresAt: number };
type Ctx = Context<{ Bindings: Env; Variables: { session: Session } }>;
type SessionRow = { session_id: string; token_hash: string; csrf_hash: string; user_id: string; auth_level: 'password' | 'full'; created_at: number; idle_expires_at: number; expires_at: number; last_seen_at: number; reauth_at: number | null; source_hash: string; email: string; name: string; role: Role; status: string; mfa_enabled: number };

export const ROLE_LABEL: Record<string, string> = { admin: '管理员', member: '成员' };

function secret(env: Env): string { return requireSecret(env.APP_SECRET); }
function now(): number { return Date.now(); }
function uid(): string { return randomUUID(); }
function deniedError(): ApiError { return new ApiError(401, 'INVALID_CREDENTIALS', '邮箱或密码不正确'); }

export function publicUser(s: { userId: string; email: string; name: string; role: Role; mfaEnabled: boolean }, authLevel: Session['authLevel'] = 'full') {
  return { id: s.userId, email: s.email, name: s.name, role: s.role, mfaEnabled: s.mfaEnabled, mfaRequired: s.role === 'admin' && (!s.mfaEnabled || authLevel !== 'full') };
}

export async function logAudit(env: Env, req: Request, actorId: string | null, action: string, targetType: string | null = null, targetId: string | null = null, result = 'ok', detail?: string): Promise<void> {
  try {
    // 审计日志与限流共用同一客户端来源提取口径，避免代理场景下来源哈希不一致。
    const source = sourceId(req);
    const sourceHash = await mac(secret(env), 'source', source);
    await env.DB.prepare('INSERT INTO audit_events (id,at,actor_id,action,target_type,target_id,result,request_source_hash,detail) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(uid(), now(), actorId, action, targetType, targetId, result, sourceHash, detail?.slice(0, 500) ?? null).run();
  } catch { /* 审计失败不回显敏感输入；请求仍由业务结果约束。 */ }
}

export function sourceId(req: Request): string {
  return req.headers.get('CF-Connecting-IP') || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
}
export async function rateAllowed(env: Env, scope: string, subject: string, max: number, windowSec: number): Promise<boolean> {
  const nowSec = Math.floor(now() / 1000);
  const starts = Math.floor(nowSec / windowSec) * windowSec;
  const key = await mac(secret(env), `rate:${scope}`, subject);
  const row = await env.DB.prepare('INSERT INTO rate_limits (scope,subject_hmac,window_start,attempts) VALUES (?,?,?,1) ON CONFLICT(scope,subject_hmac,window_start) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind(scope, key, starts).first<{ attempts: number }>();
  // 新时间窗口首次写入时顺带清理 24 小时前的过期限流记录，防止 D1 长期累积膨胀。
  if ((row?.attempts ?? 1) === 1) {
    try {
      await env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(nowSec - 86_400).run();
    } catch { /* 清理失败不影响本次限流判定。 */ }
  }
  return (row?.attempts ?? 1) <= max;
}
function tooMany(): ApiError { return new ApiError(429, 'RATE_LIMITED', '尝试次数过多，请稍后再试'); }

export async function createSession(env: Env, req: Request, user: { id: string; email: string; name: string; role: Role; mfaEnabled: boolean }, authLevel: Session['authLevel'], reauth = false): Promise<{ token: string; csrf: string; id: string; row: Session }> {
  const token = randomToken(32);
  const csrf = await mac(secret(env), 'csrf', token);
  const tokenHash = await sha256(token), csrfHash = await sha256(csrf);
  const id = uid(), t = now(), sourceHash = await mac(secret(env), 'source', sourceId(req));
  await env.DB.prepare('INSERT INTO sessions (id,token_hash,csrf_hash,user_id,auth_level,created_at,idle_expires_at,expires_at,last_seen_at,reauth_at,source_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(id, tokenHash, csrfHash, user.id, authLevel, t, t + IDLE, t + ABS, t, reauth ? t : null, sourceHash).run();
  return { token, csrf, id, row: { sessionId: id, userId: user.id, email: user.email, name: user.name, role: user.role, mfaEnabled: user.mfaEnabled, authLevel, csrfHash, reauthAt: reauth ? t : null, createdAt: t, expiresAt: t + ABS } };
}
function cookie(req: Request, token: string, maxAge: number): string {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
function setSessionCookie(c: Ctx, token: string): void {
  c.header('Set-Cookie', cookie(c.req.raw, token, Math.floor(ABS / 1000)), { append: true });
}
function clearSessionCookie(c: Ctx): void {
  c.header('Set-Cookie', cookie(c.req.raw, '', 0), { append: true });
}

export async function getSession(req: Request, env: Env): Promise<Session | null> {
  const token = cookieValue(req, SESSION_COOKIE);
  if (!token || token.length > 100) return null;
  const tokenHash = await sha256(token), t = now();
  const row = await env.DB.prepare(`SELECT s.id session_id,s.token_hash,s.csrf_hash,s.user_id,s.auth_level,s.created_at,s.idle_expires_at,s.expires_at,s.last_seen_at,s.reauth_at,s.source_hash,u.email,u.name,u.role,u.status,u.mfa_enabled
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND s.idle_expires_at>?`).bind(tokenHash, t, t).first<SessionRow>();
  // 被停用的账号不能继续使用已存在的会话。
  if (!row || row.status !== 'active') return null;
  if (t - row.last_seen_at > 60_000) {
    await env.DB.prepare('UPDATE sessions SET last_seen_at=?, idle_expires_at=min(?,idle_expires_at+?) WHERE id=?').bind(t, t + IDLE, IDLE, row.session_id).run();
  }
  return { sessionId: row.session_id, userId: row.user_id, email: row.email, name: row.name, role: row.role, mfaEnabled: !!row.mfa_enabled, authLevel: row.auth_level, csrfHash: row.csrf_hash, reauthAt: row.reauth_at, createdAt: row.created_at, expiresAt: row.expires_at };
}

export async function requireSession(c: Ctx, opts: { csrf?: boolean; full?: boolean } = {}): Promise<Session> {
  const s = await getSession(c.req.raw, c.env); if (!s) throw new ApiError(401, 'UNAUTHENTICATED', '请先登录');
  if (opts.csrf && !['GET', 'HEAD'].includes(c.req.method)) {
    assertWriteOrigin(c.req.raw, c.env);
    const provided = c.req.header('X-CSRF-Token') || '';
    if (!provided || !equalStr(await sha256(provided), s.csrfHash)) throw new ApiError(403, 'CSRF_FAILED', '会话校验失败，请刷新后重试');
  }
  if (opts.full && s.authLevel !== 'full') throw new ApiError(428, 'MFA_REQUIRED', '需要完成双因素验证');
  return s;
}
async function requireAdmin(c: Ctx): Promise<Session> {
  const s = await requireSession(c, { csrf: true });
  if (s.role !== 'admin') throw new ApiError(403, 'ADMIN_REQUIRED', '需要管理员权限');
  if (!s.mfaEnabled) throw new ApiError(403, 'MFA_SETUP_REQUIRED', '管理员必须先启用身份验证器');
  if (s.authLevel !== 'full') throw new ApiError(428, 'MFA_REQUIRED', '需要完成双因素验证');
  return s;
}
function requireFresh(s: Session): void {
  if (!s.reauthAt || now() - s.reauthAt > MFA_FRESH) throw new ApiError(428, 'REAUTH_REQUIRED', '请重新验证密码和验证码');
}

async function getTotpUser(env: Env, userId: string): Promise<User> {
  const r = await env.DB.prepare('SELECT id,email,name,password_hash,role,status,mfa_enabled,mfa_secret_enc,pending_mfa_secret_enc,last_totp_step,created_at,updated_at FROM users WHERE id=?').bind(userId).first<Record<string, unknown>>();
  if (!r) throw new ApiError(404, 'NOT_FOUND', '账户不存在');
  return { id: r.id as string, email: r.email as string, name: r.name as string, passwordHash: r.password_hash as string, role: r.role as Role, status: r.status as 'active', mfaEnabled: !!r.mfa_enabled, mfaSecretEnc: r.mfa_secret_enc as string | null, pendingMfaSecretEnc: r.pending_mfa_secret_enc as string | null, lastTotpStep: r.last_totp_step as number | null, createdAt: r.created_at as number, updatedAt: r.updated_at as number };
}
async function verifyTotp(env: Env, userId: string, otp: unknown, secretEnc: string, lastStep: number | null, consume = true): Promise<boolean> {
  if (typeof otp !== 'string' || !/^\d{6}$/.test(otp)) return false;
  try {
    const plain = await open(secret(env), 'totp', secretEnc);
    const current = Math.floor(now() / 30_000);
    // 30 秒窗口（前一步或当前步，可吸收短暂传输延迟）；拒绝重放及接受的未来步。
    const result = await verifyOtp({ secret: plain, token: otp, epochTolerance: 30, ...(lastStep ? { afterTimeStep: lastStep } : {}) }).catch(() => ({ valid: false } as any));
    if (!result.valid) return false;
    const step = current + result.delta;
    if (step > current) return false;
    if (!consume) return true;
    // 条件更新防重放：并发两个请求最多一个成功。
    const updated = await env.DB.prepare('UPDATE users SET last_totp_step=?,updated_at=? WHERE id=? AND (last_totp_step IS NULL OR last_totp_step<?)').bind(step, now(), userId, step).run();
    return Number(updated.meta.changes) === 1;
  } catch { return false; }
}
async function verifyRecovery(env: Env, userId: string, otp: unknown): Promise<boolean> {
  if (typeof otp !== 'string') return false; const normalized = otp.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (normalized.length !== 20) return false;
  const hashes = await env.DB.prepare('SELECT code_hmac FROM recovery_codes WHERE user_id=? AND used_at IS NULL').bind(userId).all<{ code_hmac: string }>();
  for (const r of hashes.results) {
    if (await mac(secret(env), 'recovery', normalized) === r.code_hmac) {
      const updated = await env.DB.prepare('UPDATE recovery_codes SET used_at=? WHERE user_id=? AND code_hmac=? AND used_at IS NULL').bind(now(), userId, r.code_hmac).run();
      return Number(updated.meta.changes) === 1;
    }
  }
  return false;
}

export const authRoutes = new Hono<{ Bindings: Env; Variables: { session: Session } }>();

authRoutes.get('/me', async (c) => {
  const s = await getSession(c.req.raw, c.env);
  if (!s) return c.json({ user: null }, 401);
  const csrf = await mac(secret(c.env), 'csrf', cookieValue(c.req.raw, SESSION_COOKIE)!);
  return c.json({ user: publicUser(s, s.authLevel), csrfToken: csrf, authLevel: s.authLevel });
});

authRoutes.post('/setup', async (c) => {
  assertWriteOrigin(c.req.raw, c.env);
  if (!c.env.SETUP_TOKEN) throw new ApiError(404, 'NOT_FOUND');
  const provided = c.req.header('X-Setup-Token') || '';
  if (!equalStr(await sha256(provided), await sha256(c.env.SETUP_TOKEN))) throw new ApiError(403, 'FORBIDDEN');
  if (!(await rateAllowed(c.env, 'setup', sourceId(c.req.raw), 5, 3600))) throw tooMany();
  const existing = await c.env.DB.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").first();
  if (existing) throw new ApiError(409, 'ALREADY_INITIALIZED', '管理员已经初始化');
  const b = await readJson(c.req.raw); const email = normalizeEmail(b.email), name = str(b.name, 60), password = b.password;
  if (!email || !name || !isStrongPassword(password)) throw new ApiError(400, 'INVALID_INPUT', '请填写有效邮箱、姓名与至少 12 个字符的密码');
  const t = now(), id = uid(); const hash = await hashPassword(password);
  try {
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO users (id,email,name,password_hash,role,status,created_at,updated_at) SELECT ?,?,?,?,'admin','active',?,? WHERE NOT EXISTS (SELECT 1 FROM users WHERE role='admin')").bind(id, email, name, hash, t, t),
      c.env.DB.prepare("INSERT INTO audit_events (id,at,actor_id,action,target_type,target_id,result) SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin')").bind(uid(), t, id, 'admin.bootstrap', 'user', id, 'ok', id),
    ]);
  } catch { throw new ApiError(409, 'ALREADY_INITIALIZED', '管理员已经初始化'); }
  const exists = await c.env.DB.prepare('SELECT id FROM users WHERE id=?').bind(id).first(); if (!exists) throw new ApiError(409, 'ALREADY_INITIALIZED');
  return c.json({ ok: true, user: { id, email, name, role: 'admin' } }, 201);
});

authRoutes.post('/register', async (c) => {
  assertWriteOrigin(c.req.raw, c.env);
  if (!(await rateAllowed(c.env, 'register-ip', sourceId(c.req.raw), 20, 900))) throw tooMany();
  const b = await readJson(c.req.raw);
  const code = str(b.invite ?? b.inviteCode, 300), email = normalizeEmail(b.email), name = str(b.name, 60), password = b.password;
  if (!code) throw new ApiError(400, 'INVITE_REQUIRED', '邀请码无效、已使用或已过期');
  if (!email || !name || !isStrongPassword(password)) throw new ApiError(400, 'INVALID_INPUT', '请检查邮箱、姓名和密码（至少 12 个字符）');
  if (!(await rateAllowed(c.env, 'register', email, 10, 900))) throw tooMany();
  const sct = secret(c.env), codeHmac = await mac(sct, 'invite-index', code);
  const inv = await c.env.DB.prepare("SELECT id,status,expires_at FROM invites WHERE code_hmac=?").bind(codeHmac).first<{ id: string; status: string; expires_at: number }>();
  const t = now();
  if (!inv || inv.status !== 'active' || inv.expires_at <= t) throw new ApiError(400, 'INVITE_INVALID', '邀请码无效、已使用或已过期');
  const userId = uid(), sessionToken = randomToken(32), sid = uid(), csrf = await mac(sct, 'csrf', sessionToken), sourceHash = await mac(sct, 'source', sourceId(c.req.raw));
  let passwordHash: string; try { passwordHash = await hashPassword(password); } catch { throw new ApiError(500, 'HASH_FAILED', '暂时无法创建账户'); }
  const tokenHash = await sha256(sessionToken), csrfHash = await sha256(csrf);
  const auditId = uid();
  // D1 batch 是单一事务。先按仍有效的邀请建用户，再消费邀请；
  // 若邀请未能被本次 userId 消费，审计行的 CASE 返回 NULL 触发 NOT NULL，整个 batch 回滚。
  const statements = [
    c.env.DB.prepare("INSERT INTO users (id,email,name,password_hash,role,status,created_at,updated_at) SELECT ?,?,?,?, 'member','active',?,? WHERE EXISTS (SELECT 1 FROM invites WHERE id=? AND code_hmac=? AND status='active' AND expires_at>?)").bind(userId, email, name, passwordHash, t, t, inv.id, codeHmac, t),
    c.env.DB.prepare("UPDATE invites SET status='used',used_by=?,used_at=? WHERE id=? AND status='active' AND expires_at>? RETURNING id").bind(userId, t, inv.id, t),
    c.env.DB.prepare("INSERT INTO audit_events (id,at,actor_id,action,target_type,target_id,result,request_source_hash) SELECT CASE WHEN EXISTS (SELECT 1 FROM invites WHERE id=? AND status='used' AND used_by=?) THEN ? ELSE NULL END,?,?,?,?,?,?,? ").bind(inv.id, userId, auditId, t, userId, 'auth.register', 'user', userId, 'ok', sourceHash),
    c.env.DB.prepare("INSERT INTO sessions (id,token_hash,csrf_hash,user_id,auth_level,created_at,idle_expires_at,expires_at,last_seen_at,source_hash) SELECT ?,?,?,?, 'password',?,?,?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=?)").bind(sid, tokenHash, csrfHash, userId, t, t + IDLE, t + ABS, t, sourceHash, userId),
  ];
  try {
    const results = await c.env.DB.batch(statements);
    const updated = results[1]?.results as Array<{ id?: string }> | undefined;
    if (!updated || updated.length === 0) throw new ApiError(400, 'INVITE_INVALID', '邀请码无效、已使用或已过期');
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const msg = String(e);
    if (/audit_events\.id/.test(msg)) throw new ApiError(400, 'INVITE_INVALID', '邀请码无效、已使用或已过期');
    if (/UNIQUE|constraint/i.test(msg)) throw new ApiError(409, 'REGISTRATION_CONFLICT', '邀请码或邮箱无法用于注册，请联系管理员');
    throw e;
  }
  setSessionCookie(c, sessionToken);
  await logAudit(c.env, c.req.raw, userId, 'invite.consume', 'invite', inv.id);
  return c.json({ ok: true, user: publicUser({ userId, email, name, role: 'member', mfaEnabled: false }, 'password'), csrfToken: csrf, authLevel: 'password' }, 201);
});

authRoutes.post('/login', async (c) => {
  assertWriteOrigin(c.req.raw, c.env);
  if (!(await rateAllowed(c.env, 'login-ip', sourceId(c.req.raw), 50, 900))) throw tooMany();
  const b = await readJson(c.req.raw); const email = normalizeEmail(b.email), password = b.password, otp = b.otp ?? b.code;
  if (!email || typeof password !== 'string' || password.length > 512) throw deniedError();
  if (!(await rateAllowed(c.env, 'login-id', email, 12, 900))) throw tooMany();
  const r = await c.env.DB.prepare('SELECT id,email,name,password_hash,role,status,mfa_enabled,mfa_secret_enc,last_totp_step FROM users WHERE email=?').bind(email).first<Record<string, unknown>>();
  // 不存在账号也消耗同类型哈希时间，响应保持单一错误。
  if (!r || !r.password_hash) { await hashPassword(password); throw deniedError(); }
  const user = { id: r.id as string, email: r.email as string, name: r.name as string, role: r.role as Role, status: r.status as string, mfaEnabled: !!r.mfa_enabled, passwordHash: r.password_hash as string, secretEnc: r.mfa_secret_enc as string | null, lastStep: r.last_totp_step as number | null };
  let valid = false; try { valid = await verifyPassword(user.passwordHash, password); } catch { valid = false; }
  if (!valid || user.status !== 'active') { await logAudit(c.env, c.req.raw, user.id, 'auth.login', 'user', user.id, 'denied'); throw deniedError(); }
  let authed = true, reauth = false;
  if (user.mfaEnabled) {
    if (otp === undefined || otp === '') throw new ApiError(428, 'MFA_REQUIRED', '请输入身份验证器验证码', { mfaRequired: true });
    let otpOk = typeof otp === 'string' && /^\d{6}$/.test(otp) ? await verifyTotp(c.env, user.id, otp, user.secretEnc!, user.lastStep) : await verifyRecovery(c.env, user.id, otp);
    if (!otpOk) { await logAudit(c.env, c.req.raw, user.id, 'auth.login.mfa', 'user', user.id, 'denied'); throw new ApiError(401, 'INVALID_OTP', '验证码不正确或已使用'); }
    authed = true; reauth = true;
  }
  const sess = await createSession(c.env, c.req.raw, { id: user.id, email: user.email, name: user.name, role: user.role, mfaEnabled: user.mfaEnabled }, user.mfaEnabled ? 'full' : 'password', reauth);
  setSessionCookie(c, sess.token);
  await logAudit(c.env, c.req.raw, user.id, 'auth.login', 'user', user.id, 'ok');
  return c.json({ ok: true, user: publicUser({ userId: user.id, email: user.email, name: user.name, role: user.role, mfaEnabled: user.mfaEnabled }, sess.row.authLevel), csrfToken: sess.csrf, mfaRequired: user.role === 'admin' && !user.mfaEnabled });
});

authRoutes.post('/logout', async (c) => {
  const s = await requireSession(c, { csrf: true }); await assertSessionCsrf(c, s);
  await c.env.DB.prepare('DELETE FROM sessions WHERE id=?').bind(s.sessionId).run(); clearSessionCookie(c); await logAudit(c.env, c.req.raw, s.userId, 'auth.logout'); return c.json({ ok: true });
});
authRoutes.post('/logout-all', async (c) => {
  const s = await requireSession(c, { csrf: true }); await assertSessionCsrf(c, s);
  await c.env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(s.userId).run(); clearSessionCookie(c); await logAudit(c.env, c.req.raw, s.userId, 'auth.logout_all'); return c.json({ ok: true });
});
async function assertSessionCsrf(c: Ctx, s: Session): Promise<void> {
  const provided = c.req.header('X-CSRF-Token') || '';
  if (!provided || !equalStr(await sha256(provided), s.csrfHash)) throw new ApiError(403, 'CSRF_FAILED', '会话校验失败');
}

authRoutes.post('/reauth', async (c) => {
  const s = await requireSession(c, { csrf: true, full: true }); await assertSessionCsrf(c, s);
  if (!(await rateAllowed(c.env, 'reauth', s.userId, 10, 900))) throw tooMany();
  const b = await readJson(c.req.raw); const u = await getTotpUser(c.env, s.userId);
  if (typeof b.password !== 'string' || !(await verifyPassword(u.passwordHash, b.password))) throw deniedError();
  if (u.mfaEnabled) { if (!(await verifyTotp(c.env, s.userId, b.otp, u.mfaSecretEnc!, u.lastTotpStep))) throw new ApiError(401, 'INVALID_OTP', '验证码不正确或已使用'); }
  await c.env.DB.prepare('UPDATE sessions SET reauth_at=? WHERE id=?').bind(now(), s.sessionId).run();
  await logAudit(c.env, c.req.raw, s.userId, 'auth.reauth'); return c.json({ ok: true });
});

authRoutes.get('/mfa/status', async (c) => { const s = await requireSession(c); return c.json({ enabled: s.mfaEnabled, setupRequired: s.role === 'admin' && !s.mfaEnabled }); });
authRoutes.post('/mfa/enroll', async (c) => {
  const s = await requireSession(c, { csrf: true }); const b = await readJson(c.req.raw);
  if (!(await rateAllowed(c.env, 'mfa-enroll', s.userId, 8, 900))) throw tooMany();
  const u = await getTotpUser(c.env, s.userId);
  if (u.mfaEnabled) throw new ApiError(409, 'MFA_ALREADY_ENABLED', '已启用双因素验证');
  if (typeof b.password !== 'string' || !(await verifyPassword(u.passwordHash, b.password))) throw deniedError();
  const totp = generateSecret();
  await c.env.DB.prepare('UPDATE users SET pending_mfa_secret_enc=?,updated_at=? WHERE id=?').bind(await seal(secret(c.env), 'totp', totp), now(), s.userId).run();
  return c.json({ secret: totp, uri: generateURI({ issuer: 'Kline', label: u.email, secret: totp }) });
});
authRoutes.post('/mfa/confirm', async (c) => {
  const s = await requireSession(c, { csrf: true }); const b = await readJson(c.req.raw); const u = await getTotpUser(c.env, s.userId);
  if (!u.pendingMfaSecretEnc) throw new ApiError(409, 'MFA_NOT_STARTED', '请先开始绑定身份验证器');
  if (!(await verifyTotp(c.env, s.userId, b.otp, u.pendingMfaSecretEnc, u.lastTotpStep, false))) throw new ApiError(401, 'INVALID_OTP', '验证码不正确或已使用');
  const recovery: string[] = []; const stmts = [];
  for (let i = 0; i < 8; i++) {
    const raw = Array.from(crypto.getRandomValues(new Uint8Array(10))).map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
    const code = raw.replace(/(.{5})(?=.{5})/g, '$1-'); recovery.push(code);
    stmts.push(c.env.DB.prepare('INSERT INTO recovery_codes (user_id,code_hmac) VALUES (?,?)').bind(s.userId, await mac(secret(c.env), 'recovery', raw)));
  }
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET mfa_enabled=1,mfa_secret_enc=pending_mfa_secret_enc,pending_mfa_secret_enc=NULL,last_totp_step=?,updated_at=? WHERE id=?').bind(Math.floor(now() / 30_000), now(), s.userId),
    c.env.DB.prepare('DELETE FROM recovery_codes WHERE user_id=?').bind(s.userId), ...stmts,
    c.env.DB.prepare("UPDATE sessions SET auth_level='full' WHERE id=?").bind(s.sessionId),
  ]);
  await logAudit(c.env, c.req.raw, s.userId, 'auth.mfa.enable'); return c.json({ ok: true, recoveryCodes: recovery });
});
authRoutes.post('/mfa/disable', async (c) => {
  const s = await requireSession(c, { csrf: true, full: true }); const b = await readJson(c.req.raw); const u = await getTotpUser(c.env, s.userId);
  if (s.role === 'admin') throw new ApiError(409, 'ADMIN_MFA_REQUIRED', '管理员不能关闭双因素验证');
  if (typeof b.password !== 'string' || !(await verifyPassword(u.passwordHash, b.password)) || !(await verifyTotp(c.env, s.userId, b.otp, u.mfaSecretEnc!, u.lastTotpStep))) throw deniedError();
  await c.env.DB.batch([c.env.DB.prepare('UPDATE users SET mfa_enabled=0,mfa_secret_enc=NULL,pending_mfa_secret_enc=NULL,last_totp_step=NULL WHERE id=?').bind(s.userId), c.env.DB.prepare('DELETE FROM recovery_codes WHERE user_id=?').bind(s.userId)]);
  await logAudit(c.env, c.req.raw, s.userId, 'auth.mfa.disable'); return c.json({ ok: true });
});
authRoutes.post('/reset', async (c) => {
  assertWriteOrigin(c.req.raw, c.env);
  if (!(await rateAllowed(c.env, 'reset', sourceId(c.req.raw), 10, 900))) throw tooMany();
  const b = await readJson(c.req.raw); const token = str(b.token, 200), password = b.password;
  if (!token || !isStrongPassword(password)) throw new ApiError(400, 'INVALID_INPUT', '重置链接无效或已过期');
  const tokenHmac = await mac(secret(c.env), 'reset', token); const t = now();
  const r = await c.env.DB.prepare('SELECT id,user_id FROM password_resets WHERE token_hmac=? AND used_at IS NULL AND expires_at>?').bind(tokenHmac, t).first<{ id: string; user_id: string }>();
  if (!r) throw new ApiError(400, 'RESET_INVALID', '重置链接无效或已过期');
  const hash = await hashPassword(password);
  const resetAuditId = uid();
  // D1 单事务原子守卫：仅当重置单据仍未消费且未过期时才更新口令与清理旧会话；
  // 并发重放时 audit_events.id 命中 NOT NULL 约束导致整批回滚，避免覆盖有效口令。
  try {
    const results = await c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET password_hash=?,updated_at=? WHERE id=? AND EXISTS (SELECT 1 FROM password_resets WHERE id=? AND used_at IS NULL AND expires_at>?)').bind(hash, t, r.user_id, r.id, t),
      c.env.DB.prepare('DELETE FROM sessions WHERE user_id=? AND EXISTS (SELECT 1 FROM password_resets WHERE id=? AND used_at IS NULL AND expires_at>?)').bind(r.user_id, r.id, t),
      c.env.DB.prepare("INSERT INTO audit_events (id,at,actor_id,action,target_type,target_id,result) SELECT CASE WHEN EXISTS (SELECT 1 FROM password_resets WHERE id=? AND used_at IS NULL AND expires_at>?) THEN ? ELSE NULL END, ?, ?, 'auth.password.reset', 'user', ?, 'ok'").bind(r.id, t, resetAuditId, t, r.user_id, r.user_id),
      c.env.DB.prepare('UPDATE password_resets SET used_at=? WHERE id=? AND used_at IS NULL AND expires_at>? RETURNING id').bind(t, r.id, t),
    ]);
    const consumed = results[3]?.results as Array<{ id?: string }> | undefined;
    if (!consumed || consumed.length === 0) throw new ApiError(400, 'RESET_INVALID', '重置链接无效或已过期');
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(400, 'RESET_INVALID', '重置链接无效或已过期');
  }
  return c.json({ ok: true });
});

export const adminRoutes = new Hono<{ Bindings: Env; Variables: { session: Session } }>();

adminRoutes.get('/data-sources', async context => {
  await requireAdmin(context);
  const { sourceHealth } = await import('./market.ts');
  return context.json({ items: await sourceHealth(context.env) });
});
function inviteDto(r: Record<string, unknown>, t = now()) { const status = r.status === 'active' && Number(r.expires_at) <= t ? 'expired' : r.status; return { id: r.id, status, createdAt: r.created_at, expiresAt: r.expires_at, usedAt: r.used_at ?? null, revokedAt: r.revoked_at ?? null, usedBy: r.used_by ?? null, note: r.note ?? null }; }
adminRoutes.get('/invites', async (c) => { await requireAdmin(c); const rows = await c.env.DB.prepare('SELECT id,status,created_at,expires_at,used_by,used_at,revoked_at,note FROM invites ORDER BY created_at DESC LIMIT 200').all(); return c.json({ items: rows.results.map((r) => inviteDto(r)) }); });
adminRoutes.post('/invites', async (c) => {
  const s = await requireAdmin(c); await assertSessionCsrf(c, s);
  if (!(await rateAllowed(c.env, 'invite-create', s.userId, 40, 3600))) throw tooMany();
  const b = await readJson(c.req.raw); const days = b.days === undefined ? 7 : Number(b.days);
  if (!Number.isFinite(days) || days < 1 / 24 || days > 30) throw new ApiError(400, 'INVALID_INPUT', '有效期需在 1 小时至 30 天之间');
  const note = str(b.note, 100) ?? null, t = now(), id = uid(); const code = randomToken(24);
  const codeHmac = await mac(secret(c.env), 'invite-index', code), codeEnc = await seal(secret(c.env), 'invite-code', code);
  const expires = t + Math.round(days * 86400_000);
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO invites (id,code_hmac,code_enc,status,created_by,created_at,expires_at,note) VALUES (?,?,?,?,?,?,?,?)').bind(id, codeHmac, codeEnc, 'active', s.userId, t, expires, note),
    c.env.DB.prepare("INSERT INTO audit_events (id,at,actor_id,action,target_type,target_id,result) VALUES (?,?,?,?,?,?,?)").bind(uid(), t, s.userId, 'invite.create', 'invite', id, 'ok'),
  ]);
  const invite = inviteDto({ id, status: 'active', created_at: t, expires_at: expires, note });
  return c.json({ invite, code, link: `${originFrom(c.req.raw, c.env)}/#invite=${code}` }, 201);
});
adminRoutes.post('/invites/:id/revoke', async (c) => {
  const s = await requireAdmin(c); await assertSessionCsrf(c, s); const id = c.req.param('id'); const t = now();
  const r = await c.env.DB.prepare("UPDATE invites SET status='revoked',revoked_at=? WHERE id=? AND status='active' RETURNING id").bind(t, id).run();
  if (!Number(r.meta.changes)) throw new ApiError(409, 'INVITE_NOT_ACTIVE', '邀请码已使用、过期或撤销');
  await logAudit(c.env, c.req.raw, s.userId, 'invite.revoke', 'invite', id); return c.json({ ok: true });
});
adminRoutes.get('/invites/:id/reveal', async (c) => {
  const s = await requireAdmin(c); requireFresh(s); const id = c.req.param('id');
  const r = await c.env.DB.prepare('SELECT code_enc,status,expires_at FROM invites WHERE id=?').bind(id).first<{ code_enc: string; status: string; expires_at: number }>();
  if (!r || r.status !== 'active' || r.expires_at <= now()) throw new ApiError(409, 'INVITE_NOT_ACTIVE', '邀请码已使用、过期或撤销');
  let code: string; try { code = await open(secret(c.env), 'invite-code', r.code_enc); } catch { throw new ApiError(500, 'DECRYPT_FAILED', '无法解密邀请码'); }
  await logAudit(c.env, c.req.raw, s.userId, 'invite.reveal', 'invite', id);
  return c.json({ code, link: `${originFrom(c.req.raw, c.env)}/#invite=${code}` });
});
adminRoutes.get('/users', async (c) => { await requireAdmin(c); const r = await c.env.DB.prepare('SELECT id,email,name,role,status,mfa_enabled,created_at,updated_at FROM users ORDER BY created_at DESC LIMIT 500').all(); return c.json({ items: r.results.map((x) => ({ id: x.id, email: x.email, name: x.name, role: x.role, status: x.status, mfaEnabled: !!x.mfa_enabled, createdAt: x.created_at, updatedAt: x.updated_at })) }); });
adminRoutes.post('/users/:id/status', async (c) => {
  const s = await requireAdmin(c); await assertSessionCsrf(c, s); const b = await readJson(c.req.raw); if (typeof b.disabled !== 'boolean') throw new ApiError(400, 'INVALID_INPUT'); const id = c.req.param('id');
  if (id === s.userId && b.disabled) throw new ApiError(409, 'LAST_ADMIN', '不能停用当前管理员');
  if (b.disabled) { const target = await c.env.DB.prepare('SELECT role,status FROM users WHERE id=?').bind(id).first<{ role: string; status: string }>(); if (!target) throw new ApiError(404, 'NOT_FOUND'); if (target.role === 'admin' && target.status === 'active') { const admins = await c.env.DB.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND status='active'").first<{ n: number }>(); if ((admins?.n ?? 0) <= 1) throw new ApiError(409, 'LAST_ADMIN', '不能停用最后一个管理员'); } }
  const r = await c.env.DB.prepare('UPDATE users SET status=?,updated_at=? WHERE id=?').bind(b.disabled ? 'disabled' : 'active', now(), id).run(); if (!Number(r.meta.changes)) throw new ApiError(404, 'NOT_FOUND');
  if (b.disabled) await c.env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(id).run();
  await logAudit(c.env, c.req.raw, s.userId, b.disabled ? 'user.disable' : 'user.enable', 'user', id); return c.json({ ok: true });
});
adminRoutes.post('/users/:id/reset', async (c) => {
  const s = await requireAdmin(c); await assertSessionCsrf(c, s); requireFresh(s); const id = c.req.param('id');
  const target = await c.env.DB.prepare('SELECT id FROM users WHERE id=?').bind(id).first(); if (!target) throw new ApiError(404, 'NOT_FOUND');
  const token = randomToken(32), t = now();
  await c.env.DB.prepare('DELETE FROM password_resets WHERE user_id=?').bind(id).run();
  await c.env.DB.prepare('INSERT INTO password_resets (id,user_id,token_hmac,expires_at,created_by,created_at) VALUES (?,?,?,?,?,?)').bind(uid(), id, await mac(secret(c.env), 'reset', token), t + 30 * 60_000, s.userId, t).run();
  await logAudit(c.env, c.req.raw, s.userId, 'user.reset.issue', 'user', id); return c.json({ token, link: `${originFrom(c.req.raw, c.env)}/#reset=${token}`, expiresAt: t + 30 * 60_000 });
});
adminRoutes.get('/audit', async (c) => { await requireAdmin(c); const r = await c.env.DB.prepare('SELECT id,at,actor_id,action,target_type,target_id,result,detail FROM audit_events ORDER BY at DESC LIMIT 200').all(); return c.json({ items: r.results }); });
