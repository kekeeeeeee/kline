// 生成本机隔离开发用的随机密钥与管理员凭据；不写入仓库，不用于生产。
import fs from 'node:fs';
import crypto from 'node:crypto';
const vars = new URL('../.dev.vars', import.meta.url);
const cred = new URL('../.wrangler/smoke-admin.json', import.meta.url);
fs.mkdirSync(new URL('../.wrangler/', import.meta.url), { recursive: true });
if (!fs.existsSync(vars)) {
  fs.writeFileSync(vars, `APP_SECRET=${crypto.randomBytes(48).toString('base64url')}\nSETUP_TOKEN=${crypto.randomBytes(32).toString('base64url')}\nAPP_ORIGIN=http://127.0.0.1:8787\n`);
  console.log('已生成本地 .dev.vars（随机值未显示）');
} else console.log('保留现有 .dev.vars');
if (!fs.existsSync(cred)) {
  fs.writeFileSync(cred, JSON.stringify({ email: 'owner@kline.local', password: crypto.randomBytes(24).toString('base64url'), name: '看盘管理员' }));
  fs.writeFileSync(new URL('../.wrangler/smoke-admin.json', import.meta.url), fs.readFileSync(cred));
  console.log('已生成本地管理员凭据：.wrangler/smoke-admin.json（不要提交）');
} else console.log('保留现有 .wrangler/smoke-admin.json');
console.log('下一步：npm run db:migrate:local；npm run preview；另开终端 npm run bootstrap:local');
