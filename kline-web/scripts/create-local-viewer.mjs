// 仅本地预览：创建一个无 TOTP 的普通成员，方便在回环地址直接看界面。
// 凭据只存 .wrangler（已忽略），不会进入浏览器 URL、日志或 Git。生产环境不要运行。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { generate } from 'otplib';

const root = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const base = process.env.KLINE_BASE || 'http://127.0.0.1:8787';
const viewerPath = path.join(root, '.wrangler', 'local-viewer.json');
const desktopPath = path.join(os.homedir(), 'Desktop', 'Kline本地预览账号.txt');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
if (fs.existsSync(viewerPath)) {
  const viewer = JSON.parse(fs.readFileSync(viewerPath, 'utf8'));
  console.log('本地预览账号已存在：' + viewer.email + '（凭据见 .wrangler/local-viewer.json）');
  process.exit(0);
}
const admin = JSON.parse(fs.readFileSync(path.join(root, '.wrangler', 'smoke-admin.json'), 'utf8'));
if (!admin.mfaSecret) throw new Error('缺少本地管理员 MFA 测试配置');
// 不复用刚消费过的 TOTP 时间步。
await sleep(Math.max(0, 30_000 - (Date.now() % 30_000) + 700));
const login = await fetch(base + '/api/auth/login', {
  method: 'POST', headers: { 'content-type': 'application/json', Origin: base },
  body: JSON.stringify({ email: admin.email, password: admin.password, otp: await generate({ secret: admin.mfaSecret }) }),
});
if (!login.ok) { console.error('本地管理员登录失败 HTTP ' + login.status + '；请稍后再运行'); process.exit(1); }
const { csrfToken } = await login.json();
const adminHeaders = { Origin: base, 'content-type': 'application/json', 'X-CSRF-Token': csrfToken, Cookie: (login.headers.get('set-cookie') || '').split(';')[0] };
let res = await fetch(base + '/api/admin/invites', { method: 'POST', headers: adminHeaders, body: JSON.stringify({ days: 1, note: 'local viewer no-MFA' }) });
if (!res.ok) { console.error('创建本地预览邀请失败 HTTP ' + res.status); process.exit(1); }
const invite = (await res.json()).code;
const viewer = { email: 'preview@kline.local', password: crypto.randomBytes(24).toString('base64url'), name: '本地预览' };
res = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json', Origin: base }, body: JSON.stringify({ ...viewer, invite }) });
if (res.status !== 201) {
  console.error('创建本地预览账号失败 HTTP ' + res.status + '（可能已存在旧预览账号；请先检查 .wrangler/local-viewer.json）');
  process.exit(1);
}
fs.mkdirSync(path.dirname(viewerPath), { recursive: true, mode: 0o700 });
fs.writeFileSync(viewerPath, JSON.stringify({ ...viewer, localOnly: true, note: '仅用于 127.0.0.1 本地预览，无 MFA，非生产账号；请勿分享或发布到线上。' }, null, 2), { mode: 0o600 });
fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
fs.writeFileSync(desktopPath, ['Kline 本地预览登录信息（仅本机，请勿分享）', '', '地址：' + base + '/', '邮箱：' + viewer.email, '密码：' + viewer.password, '', '这是仅绑定 127.0.0.1 的本地预览普通成员，没有 TOTP。', '生产环境应使用邀请码注册并启用 MFA；本地预览不需要修改生产配置。'].join('\r\n'), { encoding: 'utf8' });
console.log('本地预览账号已创建：preview@kline.local（密码仅在 .wrangler/local-viewer.json 与桌面登录说明）');
