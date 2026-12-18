// 本地 workerd + 本机 OpenAI-compatible 桩：验证异步任务/阶段持久化/报告落库/取消。
// 这不是付费真实模型调用。先用 STUB_DELAY_MS=1600 启动 scripts/stub-model.mjs，
// 并在本地 .dev.vars 配置 MODEL_BASE_URL=http://127.0.0.1:8999/v1 等，仅用于 local。
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { generate } from 'otplib';
const base = process.env.KLINE_BASE || 'http://127.0.0.1:8787';
const stub = 'http://127.0.0.1:8999';
const admin = JSON.parse(fs.readFileSync(new URL('../.wrangler/smoke-admin.json', import.meta.url), 'utf8'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
await sleep(Math.max(0, 30_000 - (Date.now() % 30_000) + 700));
const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', Origin: base }, body: JSON.stringify({ email: admin.email, password: admin.password, otp: await generate({ secret: admin.mfaSecret }) }) });
assert.equal(login.status, 200, 'local admin login'); const { csrfToken } = await login.json(); const cookie = login.headers.get('set-cookie').split(';')[0];
const headers = { Origin: base, Cookie: cookie, 'content-type': 'application/json', 'X-CSRF-Token': csrfToken };
const call = async (path, method = 'GET', body) => { const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); const j = await r.json(); return { status: r.status, json: j }; };
const waitJob = async (id, until) => { const seen = new Set(); for (let i = 0; i < 180; i++) { const r = await call('/api/jobs/' + id); assert.equal(r.status, 200); seen.add(r.json.job.status + ':' + (r.json.job.stage || '')); if (until(r.json.job)) return { job: r.json.job, seen: [...seen] }; await sleep(250); } throw new Error('job timeout'); };
const calls = async () => (await (await fetch(stub + '/__calls')).json()).calls;
const c0 = await calls();
let r = await call('/api/jobs', 'POST', { code: '600519.SH', name: '贵州茅台' });
assert.equal(r.status, 202, JSON.stringify(r.json)); const id = r.json.job.id;
assert.equal(r.json.job.status, 'queued'); // 响应返回时不一定仍是 queued，若极快已失败也不能当成功；下面轮询
const done = await waitJob(id, (j) => ['succeeded', 'failed', 'cancelled'].includes(j.status));
assert.equal(done.job.status, 'succeeded', JSON.stringify(done.job));
assert.equal(done.job.stage, '完成');
assert.ok(done.job.progress.some((x) => x.stage === 'technical' && x.status === 'done'));
assert.ok(done.job.progress.some((x) => x.stage === 'synthesis' && x.status === 'done'));
assert.equal(await calls() - c0, 4);
const list = await call('/api/reports');
assert.equal(list.status, 200); const item = list.json.items.find((x) => x.jobId === id); assert.ok(item, 'archived report exists');
assert.equal(item.source, 'ai-worker-workflow');
const report = await call('/api/reports/' + id); assert.equal(report.status, 200); assert.match(report.json.report.body, /不是 Python CrewAI/); assert.match(report.json.report.body, /技术与行情/);
assert.equal(report.json.report.provenance.kind, 'worker-ai-workflow');
console.log('ok 成功任务：4 阶段进度、4 次模型请求、报告、来源和 AI 标识');

// 取消：等待任务 running 后，在途请求返回，再于进入下一模型阶段前取消。
r = await call('/api/jobs', 'POST', { code: '000001.SZ', name: '平安银行' }); assert.equal(r.status, 202, JSON.stringify(r.json)); const id2 = r.json.job.id;
const running = await waitJob(id2, (j) => j.status === 'running');
const c1 = await calls();
r = await call('/api/jobs/' + id2 + '/cancel', 'POST', {}); assert.equal(r.status, 200);
const cancelled = await waitJob(id2, (j) => ['cancelled', 'failed', 'succeeded'].includes(j.status));
assert.equal(cancelled.job.status, 'cancelled', JSON.stringify(cancelled.job));
assert.ok((await calls()) - c1 <= 2, '取消不得继续全部分析'); // 可能已发出首个阶段请求；不会自动重发或进入余下阶段
console.log('ok 取消任务：状态 cancelled，已发生的请求数', (await calls()) - c1);
const summary = (await call('/api/jobs')).json.items; assert.ok(summary.some((x) => x.id === id && x.status === 'succeeded'));
console.log('PASS 本地桩模型异步任务流程（不是质量或真实模型验证）');
