// 仅针对本地 workerd + 本地 D1。运行：node scripts/smoke-auth.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { generate } from 'otplib';

const BASE = process.env.KLINE_BASE || 'http://127.0.0.1:8787';
const ORIGIN = BASE;
const vars = Object.fromEntries(fs.readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const adminPath = new URL('../.wrangler/smoke-admin.json', import.meta.url);
const admin = JSON.parse(fs.readFileSync(adminPath, 'utf8'));
const results = [];
const check = (name) => { results.push(name); console.log('  ok', name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitNextTotpStep() { await sleep(30_000 - (Date.now() % 30_000) + 800); }
class Jar {
  cookie = '';
  csrf = '';
  async call(path, { method = 'GET', body, csrf = true, headers = {} } = {}) {
    const h = { ...headers, Origin: ORIGIN };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (this.cookie) h.Cookie = this.cookie;
    if (csrf && this.csrf && method !== 'GET') h['X-CSRF-Token'] = this.csrf;
    const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const set = res.headers.get('set-cookie'); if (set) this.cookie = set.split(';')[0];
    const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = { text }; }
    return { status: res.status, json, headers: res.headers };
  }
  async me() { const r = await this.call('/api/auth/me'); if (r.status === 200) this.csrf = r.json.csrfToken; return r; }
  async login(email, password, otp) { const r = await this.call('/api/auth/login', { method: 'POST', body: { email, password, ...(otp ? { otp } : {}) }, csrf: false }); if (r.status === 200) this.csrf = r.json.csrfToken; return r; }
}
const owner = new Jar();
let setup = await owner.call('/api/auth/setup', { method: 'POST', body: admin, headers: { 'X-Setup-Token': vars.SETUP_TOKEN }, csrf: false });
assert.ok([201, 409].includes(setup.status), 'bootstrap status ' + setup.status);
if (setup.status === 201) check('首次管理员通过一次性部署 token 创建');
if (admin.mfaSecret) await sleep(Math.max(0, 30_000 - (Date.now() % 30_000) + 700)); // 独立验收入口等待上一时间步不被复用
let pw = await owner.login(admin.email, admin.password);
if (!admin.mfaSecret) {
  assert.equal(pw.status, 200); assert.equal(pw.json.mfaRequired, true); check('未绑定 MFA 的管理员获得受限会话');
  let r = await owner.call('/api/admin/invites'); assert.equal(r.status, 403); assert.equal(r.json.code, 'MFA_SETUP_REQUIRED'); check('未绑定 MFA 时管理员 API 拒绝访问');
  r = await owner.call('/api/auth/mfa/enroll', { method: 'POST', body: { password: admin.password } }); assert.equal(r.status, 200);
  admin.mfaSecret = r.json.secret; fs.writeFileSync(adminPath, JSON.stringify(admin));
  const otp = await generate({ secret: admin.mfaSecret });
  r = await owner.call('/api/auth/mfa/confirm', { method: 'POST', body: { otp } }); assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.recoveryCodes.length, 8); check('TOTP 绑定并返回一次性恢复码');
} else {
  if (pw.status === 428) { pw = await owner.login(admin.email, admin.password, await generate({ secret: admin.mfaSecret })); }
  assert.equal(pw.status, 200, 'admin login after MFA ' + JSON.stringify(pw.json));
  if (pw.json.mfaRequired) assert.ok(false, '管理员会话需要完成 MFA 设置');
}
let me = await owner.me(); assert.equal(me.status, 200); assert.equal(me.json.user.role, 'admin'); assert.equal(me.json.authLevel, 'full'); assert.ok(owner.csrf); check('会话 Cookie + /me 返回绑定 CSRF token');
let r = await owner.call('/api/auth/reauth', { method: 'POST', body: { password: admin.password, otp: '000000' }, csrf: false }); assert.equal(r.status, 403); check('缺失 CSRF header 的已认证写请求被拒绝');
r = await owner.call('/api/admin/invites', { method: 'POST', body: { days: 1, note: 'smoke-member' } }); assert.equal(r.status, 201, JSON.stringify(r.json)); const invite = r.json.code; assert.ok(invite.length >= 32 && r.json.link.includes('#invite=')); check('管理员生成高熵邀请码与 fragment 链接');
let rList = await owner.call('/api/admin/invites'); assert.equal(rList.status, 200); assert.ok(!JSON.stringify(rList.json).includes(invite)); assert.equal(rList.json.items[0].code, undefined); check('邀请列表不回传明文');
r = await owner.call(`/api/admin/invites/${rList.json.items[0].id}/reveal`);
if (r.status === 428) check('查看邀请码前要求近期重认证');
else { assert.equal(r.status, 200); assert.equal(r.json.code, invite); check('近期已验证的管理员可查看仍有效的邀请码'); }
// 下一次 TOTP 时间步做敏感管理操作的近期重认证。
await waitNextTotpStep();
r = await owner.call('/api/auth/reauth', { method: 'POST', body: { password: admin.password, otp: await generate({ secret: admin.mfaSecret }) } });
assert.equal(r.status, 200, JSON.stringify(r.json)); check('密码 + TOTP 重新认证管理员');
r = await owner.call(`/api/admin/invites/${rList.json.items[0].id}/reveal`); assert.equal(r.status, 200); assert.equal(r.json.code, invite); check('重认证后可解密查看仍有效的邀请码');

const memberEmail = `member+${Date.now()}@example.test`, memberPassword = 'local-smoke-member-passphrase-01';
const member = new Jar();
let m = await member.call('/api/auth/register', { method: 'POST', body: { invite, email: memberEmail, name: '内测成员', password: memberPassword }, csrf: false });
assert.equal(m.status, 201, JSON.stringify(m.json)); member.csrf = m.json.csrfToken; check('使用邀请码注册普通成员并建立会话');
me = await member.me(); assert.equal(me.status, 200); assert.equal(me.json.user.role, 'member');
const beforeReuse = (await owner.call('/api/admin/users')).json.items.length;
m = await new Jar().call('/api/auth/register', { method: 'POST', body: { invite, email: `reuse+${Date.now()}@example.test`, name: '重复', password: memberPassword }, csrf: false });
assert.equal(m.status, 400); assert.equal(m.json.code, 'INVITE_INVALID');
assert.equal((await owner.call('/api/admin/users')).json.items.length, beforeReuse); check('已用邀请码不能二次注册');
r = await member.call('/api/admin/users'); assert.equal(r.status, 403); check('普通成员不能访问管理员列表');

// 同码并发只能成功一个。用原生 fetch，避免两个请求共享 cookie jar。
const ci = await owner.call('/api/admin/invites', { method: 'POST', body: { days: 1 } }); assert.equal(ci.status, 201);
const stamp = Date.now();
const reg = (i) => fetch(BASE + '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ invite: ci.json.code, email: `race${i}+${stamp}@example.test`, name: '并发测试', password: memberPassword }) });
const [ra, rb] = await Promise.all([reg(1), reg(2)]);
assert.deepEqual([ra.status, rb.status].sort(), [201, 400]); check('同一邀请码并发注册：一成功、一失败');
const winnerJar = new Jar(); const raceResp = ra.status === 201 ? ra : rb; winnerJar.cookie = (raceResp.headers.get('set-cookie') || '').split(';')[0]; await winnerJar.me(); assert.equal(winnerJar.cookie.startsWith('kline_session='), true);
r = await owner.call('/api/admin/invites', { method: 'POST', body: { days: 1, note: 'will revoke' } }); const revId = r.json.invite.id, revCode = r.json.code;
r = await owner.call(`/api/admin/invites/${revId}/revoke`, { method: 'POST', body: {} }); assert.equal(r.status, 200);
m = await new Jar().call('/api/auth/register', { method: 'POST', body: { invite: revCode, email: `revoked+${Date.now()}@example.test`, name: '撤销', password: memberPassword }, csrf: false }); assert.equal(m.status, 400); check('撤销邀请码后不能注册');
r = await owner.call(`/api/admin/invites/${revId}/reveal`); assert.equal(r.status, 409); check('撤销的邀请码不再解密');

// 笔记归属、CSRF、版本冲突、回收站。
r = await member.call('/api/notes', { method: 'POST', csrf: false, body: { date: '2026-12-18', title: 'x', body: 'x' } }); assert.equal(r.status, 403);
r = await member.call('/api/notes', { method: 'POST', body: { date: '2026-12-18', code: '600519.SH', title: '测试复盘', body: '第一版', tags: ['测试'] } }); assert.equal(r.status, 201); const nid = r.json.note.id;
r = await member.call(`/api/notes/${nid}`, { method: 'PUT', body: { body: '第二版', version: 1 } }); assert.equal(r.status, 200); assert.equal(r.json.note.version, 2);
r = await member.call(`/api/notes/${nid}`, { method: 'PUT', body: { body: '旧设备写入', version: 1 } }); assert.equal(r.status, 409); assert.equal(r.json.code, 'VERSION_CONFLICT'); assert.equal(r.json.current.version, 2); check('笔记乐观版本冲突保留最新内容');
r = await winnerJar.call(`/api/notes/${nid}`, { method: 'PUT', body: { body: '越权修改', version: 2 } }); assert.equal(r.status, 404); check('不同成员不能修改他人笔记');
r = await member.call(`/api/notes/${nid}`, { method: 'DELETE' }); assert.equal(r.status, 200); assert.equal(r.json.note.deleted, true);
r = await member.call(`/api/notes/${nid}/restore`, { method: 'POST', body: {} }); assert.equal(r.status, 200); assert.equal(r.json.note.deleted, false); check('笔记进入回收站并可恢复');

// 自选和报告库的属主隔离与下载。
r = await member.call('/api/watchlist', { method: 'POST', body: { code: '600519.SH', name: '贵州茅台' } }); assert.equal(r.status, 201);
r = await member.call('/api/watchlist'); assert.equal(r.json.items.length, 1);
assert.equal((await winnerJar.call('/api/watchlist')).json.items.length, 0); check('自选列表仅本人可见');
r = await member.call('/api/reports/import', { method: 'POST', body: { title: '导入的历史报告', body: '# 原报告\n\n仅用户显式导入。', source: 'local-smoke' } }); assert.equal(r.status, 201); const rid = r.json.report.id; assert.equal(r.json.report.provenance.verified, false);
r = await member.call(`/api/reports/${rid}`); assert.equal(r.json.report.body.includes('原报告'), true);
r = await winnerJar.call(`/api/reports/${rid}`); assert.equal(r.status, 404);
let raw = await fetch(BASE + `/api/reports/${rid}/download`, { headers: { Cookie: member.cookie } }); assert.equal(raw.status, 200); assert.ok(raw.headers.get('content-type').includes('markdown')); check('显式导入旧报告并按属主授权下载');
r = await member.call('/api/jobs', { method: 'POST', body: { code: '600519.SH', name: '贵州茅台' } }); assert.equal(r.status, 503); assert.equal(r.json.code, 'MODEL_NOT_CONFIGURED'); check('未配置模型时不伪造研报成功');

// 重置由管理员签发，用户自行设置新密码；旧会话全部失效。
const members = (await owner.call('/api/admin/users')).json.items; const memberId = members.find((u) => u.email === memberEmail).id; assert.ok(!JSON.stringify(members).includes('password_hash'));
r = await owner.call(`/api/admin/users/${memberId}/reset`, { method: 'POST', body: {} }); assert.equal(r.status, 200); const resetToken = r.json.token;
const newPassword = 'local-smoke-reset-passphrase-02';
r = await new Jar().call('/api/auth/reset', { method: 'POST', body: { token: resetToken, password: newPassword }, csrf: false }); assert.equal(r.status, 200);
r = await member.me(); assert.equal(r.status, 401); check('重置密码后旧会话立即失效');
r = await new Jar().login(memberEmail, memberPassword); assert.equal(r.status, 401);
const relog = new Jar(); r = await relog.login(memberEmail, newPassword); assert.equal(r.status, 200);
r = await new Jar().call('/api/auth/reset', { method: 'POST', body: { token: resetToken, password: 'local-smoke-unused-passphrase-03' }, csrf: false }); assert.equal(r.status, 400); check('一次性重置凭据不可复用');
r = await owner.call(`/api/admin/users/${memberId}/status`, { method: 'POST', body: { disabled: true } }); assert.equal(r.status, 200);
r = await relog.me(); assert.equal(r.status, 401); check('停用成员后现有会话立即失效');
r = await new Jar().login(memberEmail, newPassword); assert.equal(r.status, 401);
r = await owner.call('/api/auth/logout', { method: 'POST', body: {} }); assert.equal(r.status, 200); assert.equal((await owner.me()).status, 401); check('注销后会话失效');
r = await new Jar().call('/api/auth/setup', { method: 'POST', body: admin, headers: { 'X-Setup-Token': vars.SETUP_TOKEN }, csrf: false }); assert.equal(r.status, 409); check('管理员初始化不可重放');
console.log(`\nPASS ${results.length} 项本地集成检查（${BASE}）`);
