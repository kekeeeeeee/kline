// 针对本轮补齐的周/月 K、情绪周期、已采集分时回放的本地浏览器验收。
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { generate } from 'otplib';

const base = process.env.KLINE_BASE || 'http://127.0.0.1:8787';
const admin = JSON.parse(fs.readFileSync(new URL('../../.wrangler/smoke-admin.json', import.meta.url), 'utf8'));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('原版情绪周期可见、周月 K 走真实聚合、分时可播放并暂停', async ({ page }) => {
  await page.goto('/');
  await page.locator('#auth-email').fill(admin.email);
  await page.locator('#auth-password').fill(admin.password);
  await page.getByRole('button', { name: '进入看盘台' }).click();
  await expect(page.locator('#auth-otp')).toBeVisible();
  // 同一 TOTP 时间步不可复用；确保使用未消费的新码。
  await sleep(Math.max(0, 30_000 - (Date.now() % 30_000) + 700));
  await page.locator('#auth-otp').fill(await generate({ secret: admin.mfaSecret }));
  await page.getByRole('button', { name: '进入看盘台' }).click();
  await expect(page.locator('.sidebar-brand')).toBeVisible();

  await page.goto('/#/overview');
  await expect(page.getByRole('heading', { name: '情绪周期与龙头' })).toBeVisible({ timeout: 25000 });
  await expect(page.getByRole('heading', { name: '周期阶段' })).toBeVisible();
  await expect(page.getByText('规则化指标，不是收益预测')).toBeVisible();
  await expect(page.getByText('非个性化')).toBeVisible();
  await expect(page.locator('.cycle-score-card')).toHaveCount(2);
  await expect(page.getByRole('heading', { name: '赚钱效应' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '亏钱效应' })).toBeVisible();
  await page.screenshot({ path: '.wrangler/overview-cycle-desktop.png', fullPage: false });

  await page.goto('/#/chart?code=600519.SH');
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 25000 });
  const weekly = page.waitForResponse((r) => r.url().includes('/api/market/kline') && r.url().includes('period=week'));
  await page.getByRole('button', { name: '周 K' }).click();
  const wr = await weekly;
  expect(wr.status()).toBe(200);
  const wj = await wr.json();
  expect(wj.data.period).toBe('week');
  expect(wj.data.bars.length).toBeGreaterThan(0);
  expect(wj.data.bars.every((b: { date: string }) => /^\d{4}-W\d{2}$/.test(b.date))).toBe(true);
  await expect(page.getByText(/由后端用腾讯复权日 K 聚合/)).toBeVisible();
  const monthly = page.waitForResponse((r) => r.url().includes('/api/market/kline') && r.url().includes('period=month'));
  await page.getByRole('button', { name: '月 K' }).click();
  const mr = await monthly;
  expect(mr.status()).toBe(200);
  const mj = await mr.json();
  expect(mj.data.period).toBe('month');
  expect(mj.data.bars.every((b: { date: string }) => /^\d{4}-\d{2}$/.test(b.date))).toBe(true);
  await page.screenshot({ path: '.wrangler/monthly-k-desktop.png', fullPage: false });

  await page.getByRole('tab', { name: /^分时/ }).click();
  await expect(page.locator('.chart-card canvas').first()).toBeVisible({ timeout: 25000 });
  await expect(page.getByRole('heading', { name: '已采集分时回放' })).toBeVisible();
  await expect(page.locator('#replay-date')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('.replay-card')).toContainText('采集回放 ·');
  await expect(page.locator('.replay-card')).toContainText('只播放已采集的');
  const before = await page.locator('.replay-scrub').innerText();
  await page.getByRole('button', { name: '开始回放' }).click();
  await expect.poll(async () => await page.locator('.replay-scrub').innerText()).not.toBe(before);
  await page.getByRole('button', { name: '暂停回放' }).click();
  const paused = await page.locator('.replay-scrub').innerText();
  await sleep(650);
  expect(await page.locator('.replay-scrub').innerText()).toBe(paused);
  await page.getByRole('button', { name: '下一点' }).click();
  await expect(page.locator('.replay-scrub')).not.toHaveText(paused);
  await expect(page.locator('.replay-readout')).toBeVisible();
  await page.screenshot({ path: '.wrangler/replay-desktop.png', fullPage: false });
});

test('一次性重置链接界面：令牌不留在地址栏，校验一致后返回登录', async ({ page }) => {
  // 后端一次性令牌消费已由 smoke:auth 用真实 workerd/D1 验证；此处只验证真实浏览器内表单与跳转。
  let submitted: { token?: string; password?: string } = {};
  await page.route('**/api/auth/reset', async (route) => {
    submitted = JSON.parse(route.request().postData() || '{}');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.goto('/#reset=ui-only-token-for-browser-test');
  await expect(page.getByRole('heading', { name: '设置新密码' })).toBeVisible();
  await expect(page.locator('#reset-password')).toBeVisible();
  expect(page.url()).not.toContain('ui-only-token');
  await page.locator('#reset-password').fill('new-long-passphrase-for-ui-test');
  await page.locator('#reset-confirm').fill('different-long-passphrase-for-ui');
  await page.getByRole('button', { name: '保存新密码' }).click();
  await expect(page.getByText('两次输入的新密码不一致')).toBeVisible();
  expect(submitted.token).toBeUndefined();
  await page.locator('#reset-confirm').fill('new-long-passphrase-for-ui-test');
  await page.getByRole('button', { name: '保存新密码' }).click();
  await expect(page.locator('#auth-email')).toBeVisible();
  await expect(page.getByText('密码已重置，请使用新密码登录')).toBeVisible();
  expect(submitted).toEqual({ token: 'ui-only-token-for-browser-test', password: 'new-long-passphrase-for-ui-test' });
});
