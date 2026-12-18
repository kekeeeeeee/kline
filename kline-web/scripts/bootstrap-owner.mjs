// 首位管理员只能通过部署环境的一次性 SETUP_TOKEN 初始化。不显示口令/令牌。
// 生产（建议由受控终端临时导出环境变量，结束后 unset）：
//   KLINE_URL=https://kline.loc.cc ADMIN_EMAIL=... ADMIN_NAME=... ADMIN_PASSWORD=... SETUP_TOKEN=... node scripts/bootstrap-owner.mjs
// 本地：node scripts/bootstrap-owner.mjs --local
import fs from 'node:fs';
const local = process.argv.includes('--local');
let env = {};
if (local) {
  env = Object.fromEntries(fs.readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]).map(([k, v]) => [k.startsWith('SETUP_') ? 'SETUP_TOKEN' : k, v]));
  const cred = JSON.parse(fs.readFileSync(new URL('../.wrangler/smoke-admin.json', import.meta.url), 'utf8'));
  Object.assign(env, { ADMIN_EMAIL: cred.email, ADMIN_PASSWORD: cred.password, ADMIN_NAME: cred.name });
}
const base = (local ? 'http://127.0.0.1:8787' : process.env.KLINE_URL || '').replace(/\/+$/, '');
if (!base || !/^https?:\/\//.test(base)) { console.error('缺少 KLINE_URL'); process.exit(2); }
const body = { email: env.ADMIN_EMAIL, name: env.ADMIN_NAME || '管理员', password: env.ADMIN_PASSWORD };
const token = env.SETUP_TOKEN;
if (!body.email || !body.password || !token) { console.error('需要 ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_NAME / SETUP_TOKEN；本命令不接受位置参数中的密码'); process.exit(2); }
try {
  const res = await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json', Origin: base, 'x-setup-token': token }, body: JSON.stringify(body) });
  if (res.status === 201) console.log('管理员已创建。请手动登录并立即绑定身份验证器；随后移除 SETUP_TOKEN 环境密钥。');
  else if (res.status === 409) console.log('管理员已初始化。本命令不会覆盖账户或重置密码。');
  else console.error('初始化失败，HTTP', res.status, '（未输出令牌或口令）');
  process.exit(res.status === 201 || res.status === 409 ? 0 : 1);
} catch { console.error('无法连接应用；请先确认地址和网络。'); process.exit(1); }
