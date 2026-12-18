// 仅本地：用已配置的本地管理员签发 E2E 测试邀请码；令牌不显示在输出里。
import fs from 'node:fs';
import { generate } from 'otplib';
const base = process.env.KLINE_BASE || 'http://127.0.0.1:8787';
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
await sleep(Math.max(0, 30_000 - (Date.now() % 30_000) + 700));
const admin = JSON.parse(fs.readFileSync(new URL('../.wrangler/smoke-admin.json', import.meta.url), 'utf8'));
if (!admin.mfaSecret) throw new Error('mfaSecret missing');
const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', Origin: base }, body: JSON.stringify({ email: admin.email, password: admin.password, otp: await generate({ secret: admin.mfaSecret }) }) });
if (!login.ok) throw new Error('local test admin login HTTP ' + login.status);
const { csrfToken } = await login.json();
const cookie = login.headers.get('set-cookie')?.split(';')[0];
const auth = { Origin: base, Cookie: cookie || '', 'X-CSRF-Token': csrfToken };
// 登录与重新认证不能在同一个 TOTP 时间步复用已验收的验证码。
await sleep(30_000 - (Date.now() % 30_000) + 700);
let res = await fetch(base + '/api/auth/reauth', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ password: admin.password, otp: await generate({ secret: admin.mfaSecret }) }) });
if (res.status === 401) { console.error('测试管理员验证码时间步已使用，请等待至下一个 30 秒窗口后重试'); process.exit(2); }
if (res.status !== 200) { console.error('reauth HTTP ' + res.status); process.exit(1); }
res = await fetch(base + '/api/admin/invites', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ days: 1, note: 'browser-e2e-local' }) });
if (!res.ok) { console.error('issue HTTP ' + res.status); process.exit(1); }
const code = (await res.json()).code;
fs.mkdirSync(new URL('../.wrangler/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../.wrangler/e2e-invite.txt', import.meta.url), code, { mode: 0o600 });
console.log('本地 E2E 邀请码已写入 .wrangler/e2e-invite.txt（只限本地测试）');
