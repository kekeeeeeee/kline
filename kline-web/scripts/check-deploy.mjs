// 只读的部署前检查；不登录、不输出密钥、不部署。
import fs from 'node:fs';
const config = fs.readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
const issues = [];
if (config.includes('00000000-0000-0000-0000-000000000000')) issues.push('wrangler.jsonc 仍使用本地占位 D1 database_id；须替换为 wrangler d1 create 的真实 id');
if (!config.includes('"pattern": "kline.loc.cc"')) issues.push('尚未绑定自定义域名 kline.loc.cc（由部署人确认 DNS 区域所有权后添加）');
if (!fs.existsSync(new URL('../dist/client/index.html', import.meta.url))) issues.push('尚未构建前端 dist/client');
if (issues.length) { console.log('待完成的外部/部署步骤：'); for (const x of issues) console.log(' - ' + x); process.exitCode = 1; }
else console.log('配置文件检查通过；仍须实测 Worker 数据源、远程 D1 迁移、身份与 HTTPS。未执行部署。');
