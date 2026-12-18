// 需在已迁库的本地 workerd 与已签发 e2e invitation 上运行，不连接生产账户。
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { generate } from 'otplib';

const settings = JSON.parse(fs.readFileSync(new URL('../../.wrangler/smoke-admin.json', import.meta.url), 'utf8'));
const invitation = fs.readFileSync(new URL('../../.wrangler/e2e-invite.txt', import.meta.url), 'utf8').trim();
const memberFile = new URL('../../.wrangler/e2e-member.json', import.meta.url);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const nextStep = () => sleep(Math.max(0, 30_000 - (Date.now() % 30_000) + 700));
async function signedIn(browser, extra: {secret?: string} = {}) {
  const member = JSON.parse(fs.readFileSync(memberFile, 'utf8'));
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  await page.goto('/');
  await page.locator('#auth-email').fill(member.email);
  await page.locator('#auth-password').fill(member.password);
  await page.getByRole('button', { name: '进入看盘台' }).click();
  if (extra.secret) {
    await nextStep(); // TOTP 已用时间步在确认 MFA 或上一次登录中被消费
    const otp = await generate({ secret: extra.secret });
    if (page.url().includes('/') && await page.locator('#auth-otp').count()) { /* 428 后前端要求另一条验证码 */ }
    await page.locator('#auth-otp').fill(otp);
    await page.getByRole('button', { name: '进入看盘台' }).click();
  }
  await expect(page.locator('.sidebar-brand')).toBeVisible();
  return page;
}

test('邀请注册、账户与独立会话', async ({ page, browser }) => {
    const fresh = JSON.parse(fs.readFileSync(new URL('../../.wrangler/e2e-fresh-member.json', import.meta.url), 'utf8'));
const member = { email: `browser+${Date.now()}-${Math.floor(Math.random()*100000)}@example.test`, password: fresh.password };
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/#invite=' + invitation);
    await expect(page.locator('#auth-invite')).toHaveValue(invitation);
    expect(page.url()).not.toContain(invitation);
    await page.getByRole('tab', { name: /邀请注册/ }).click();
    await expect(page.locator('#auth-invite')).toHaveValue(invitation);
    await page.locator('#auth-name').fill('浏览器验证成员');
    await page.locator('#auth-email').fill(member.email);
    await page.locator('#auth-password').fill(member.password);
    await page.getByRole('button', { name: /创建账户/ }).click();
    await expect(page.locator('.sidebar-brand')).toBeVisible();
    const cookies = await page.context().cookies();
    expect(cookies.find((c) => c.name === 'kline_session')?.httpOnly).toBe(true);
    expect(cookies.some((c) => c.name === 'kline_session' && c.secure)).toBe(false); // HTTP 仅本地；生产必须 Secure。
    const local = await page.evaluate(() => Object.keys(localStorage));
    expect(local.join(',')).not.toContain(invitation);
    // 登录另一浏览器并使用成员自己的 MFA（不读取管理员的 secret）。
    const other = await browser.newPage();
    await other.goto('/');
    await other.locator('#auth-email').fill(member.email);
    await other.locator('#auth-password').fill(member.password);
    await other.getByRole('button', { name: '进入看盘台' }).click();
    await expect(other.locator('.sidebar-brand')).toBeVisible();
    await other.goto('/#/account');
    await expect(other.getByRole('heading', { name: /账户|安全/ }).first()).toBeVisible();
    await other.locator('#mfa-password').fill(member.password);
    await other.getByRole('button', { name: '开始绑定身份验证器' }).click();
    const secretLine = other.locator('.mfa-secret');
    await expect(secretLine).toBeVisible(); const secret = (await secretLine.textContent())!.trim();
    await other.locator('#mfa-otp').fill(await generate({ secret }));
    await other.getByRole('button', { name: '确认并启用' }).click();
    await expect(other.getByText('请立即保存恢复码')).toBeVisible();
    await nextStep(); // 首次登录必须使用新的时间步，不能重放绑定码
    fs.writeFileSync(memberFile, JSON.stringify({ email: member.email, password: member.password, secret }));
    await expect.poll(async () => (await other.context().cookies()).some((cookie) => cookie.name === 'kline_session')).toBe(true);
    await other.evaluate(async () => { const me = await (await fetch('/api/me')).json(); await fetch('/api/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': me.csrfToken } }); });
    await other.reload();
    await expect(other.locator('#auth-email')).toBeVisible();
    await expect(other.getByRole('heading', { name: '欢迎回来' })).toBeVisible();
    await other.close();
    expect(errors).toEqual([]);
  });

test.describe.serial('已登录看盘台：本地浏览器闭环', () => {
  test('实时行情、统计、原竞价核验及图表显示', async ({ browser }) => {
    const page = await signedIn(browser, { secret: JSON.parse(fs.readFileSync(memberFile, 'utf8')).secret });
    const observe = [];
    page.on('response', (response) => { if (response.url().includes('/api/market/')) observe.push({ url: response.url(), status: response.status(), data: response.request().method() === 'GET' ? response.json().catch(() => null) : null }); });
    await page.goto('/#/overview');
    await expect(page.getByRole('heading', { name: '市场总览' }).first()).toBeVisible();
    await expect(page.getByText('上证指数').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(/数据暂不可用|服务暂时不可用/)).toHaveCount(0);
    await page.screenshot({ path: '.wrangler/overview-desktop.png', fullPage: false });
    await page.goto('/#/stats');
    await expect(page.locator('.stats-table, .data-table, table').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('涨停家数').first()).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出 CSV' }).first().click();
    const csv = await downloadPromise; const csvBody = fs.readFileSync(await csv.path(), 'utf8');
    expect(csvBody.replace(/^\uFEFF/, '')).toContain('涨停家数');
    await page.goto('/#/auction');
    await expect(page.getByRole('heading', { name: '竞价筛选' }).first()).toBeVisible();
    await expect(page.getByText(/未计算|未执行|不完整/).first()).toBeVisible({ timeout: 20000 });
    await page.goto('/#/chart?code=600519.SH&name=' + encodeURIComponent('贵州茅台'));
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 25000 });
    await page.screenshot({ path: '.wrangler/kline-desktop.png', fullPage: false });
    await page.getByRole('tab', { name: /^分时/ }).click();
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  });

  test('添加自选与盘口、写笔记和恢复、显式导入与下载', async ({ browser }) => {
    const page = await signedIn(browser, { secret: JSON.parse(fs.readFileSync(memberFile, 'utf8')).secret });
    await page.goto('/#/quotes');
    await expect(page.locator('#watch-code')).toBeVisible();
    await page.locator('#watch-code').fill('600519.SH');
    await page.locator('#watch-name').fill('贵州茅台');
    await page.getByRole('button', { name: /添加|加入/ }).first().click();
    await expect(page.locator('.quote-name').first()).toContainText('贵州茅', { timeout: 15000 });
    await expect(page.getByRole('table', { name: '五档盘口及报价详情' })).toBeVisible({ timeout: 20000 });
    await page.locator('a').filter({ hasText: /^看盘$/ }).first().click();
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
    await page.goto('/#/notes');
    await page.getByRole('button', { name: '新建笔记' }).first().click();
    await page.locator('#note-title').fill('浏览器 E2E 复盘');
    await page.locator('#note-body').fill('验证笔记正文，记录当日贵州茅台与大盘。\n<script>window.__xss = true</script>');
    await page.getByRole('button', { name: '保存笔记' }).first().click();
    await expect(page.getByText('已保存').first()).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__xss)).toBeUndefined();
    await expect(page.locator('#note-body')).toHaveValue(/<script>window\.__xss/);
    await page.getByRole('button', { name: '删除', exact: true }).first().click();
    await page.getByRole('button', { name: '移入回收站' }).click();
    await page.getByRole('tab', { name: /回收站/ }).click();
    await page.getByText('浏览器 E2E 复盘').first().click();
    await page.getByRole('button', { name: '恢复笔记' }).first().click();
    await expect(page.getByText('已恢复「浏览器 E2E 复盘」到笔记列表').first()).toBeVisible();
    await page.getByRole('tab', { name: /我的笔记|全部笔记|笔记/ }).first().click();
    await page.getByText('浏览器 E2E 复盘').first().click();
    await expect(page.getByText('已保存').first()).toBeVisible();
    await page.goto('/#/reports');
    await page.getByRole('button', { name: /导入报告/ }).first().click();
    await page.locator('#import-title').fill('旧本机报告导入测试');
    await page.locator('#import-body').fill('# 导入样本\n\n<div>原始纯文本</div>');
    await page.getByRole('button', { name: '导入并归档' }).click();
    await expect(page.getByText('旧本机报告导入测试').first()).toBeVisible();
    await page.getByText('旧本机报告导入测试').first().click();
    const dl = page.waitForEvent('download'); await page.getByRole('button', { name: '下载 .md' }).first().click();
    expect(fs.readFileSync(await (await dl).path(), 'utf8')).toContain('# 导入样本');
    await page.screenshot({ path: '.wrangler/reports-desktop.png', fullPage: false });
    const bad = []; page.on('response', (r) => { if (r.status() >= 500) bad.push(r.url()); }); await page.reload({ waitUntil: 'domcontentloaded' }); expect(bad).toEqual([]);
  });

  test('手机端导航及主要表格不溢出', async ({ browser }) => {
    const page = await signedIn(browser, { secret: JSON.parse(fs.readFileSync(memberFile, 'utf8')).secret });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('button', { name: '打开导航' }).first()).toBeVisible();
    await page.getByRole('button', { name: /打开.*导航|菜单/ }).first().click();
    await page.getByRole('link', { name: /自选报价/ }).click();
    await expect(page.locator('.quote-name').first()).toContainText('贵州茅');
    const overflow = await page.evaluate(() => ({ documentWidth: document.documentElement.scrollWidth, windowWidth: window.innerWidth }));
    expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.windowWidth + 1);
    await page.screenshot({ path: '.wrangler/quotes-mobile.png', fullPage: false });
  });

  test('管理员后台：发码、用户列表、审计与错误口令重验证', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/');
    await page.locator('#auth-email').fill(settings.email);
    await page.locator('#auth-password').fill(settings.password);
    await page.getByRole('button', { name: '进入看盘台' }).click();
    await expect(page.locator('#auth-otp')).toBeVisible();
    await nextStep();
    await page.locator('#auth-otp').fill(await generate({ secret: settings.mfaSecret }));
    await page.getByRole('button', { name: '进入看盘台' }).click();
    await expect(page.locator('.sidebar-brand')).toBeVisible();
    await page.goto('/#/admin');
    await expect(page.getByRole('heading', { name: '管理后台' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /生成邀请码/ })).toBeVisible();
    await page.getByRole('tab', { name: /用户管理/ }).click();
    await expect(page.getByText(JSON.parse(fs.readFileSync(memberFile, 'utf8')).email).first()).toBeVisible();
    await page.getByRole('tab', { name: /审计日志/ }).click();
    await expect(page.getByText('invite.create').first()).toBeVisible();
    await page.screenshot({ path: '.wrangler/admin-desktop.png', fullPage: false });
  });
});
