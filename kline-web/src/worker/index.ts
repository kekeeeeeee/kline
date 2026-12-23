import { Hono } from 'hono';
import { authRoutes, adminRoutes, getSession, publicUser, SESSION_COOKIE, type Session } from './auth.ts';
import { mac, requireSecret } from './crypto.ts';
import { cookieValue } from './validation.ts';
import { contentRoutes } from './content.ts';
import { flowRoutes } from './flows.ts';
import { marketRoutes, syncCollection, type MarketBindings } from './market.ts';
import { reviewRoutes, runDailyReviewJob } from './daily-review.ts';
import { stripAliasPrefix } from './market-alias.ts';
import { ApiError, str, type Env } from './validation.ts';
import { archiveTemperature, handleMcp, v2Routes } from './v2.ts';
export { MarketFeed } from './market.ts';
export { ResearchRunner } from './research-runner.ts';

type AppEnv = { Bindings: Env; Variables: { session: Session } };
const app = new Hono<AppEnv>();

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  c.header('Cross-Origin-Resource-Policy', 'same-origin');
  if (c.req.path.startsWith('/api/')) {
    c.header('Cache-Control', 'private, no-store');
    c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    c.header('X-Robots-Tag', 'noindex, nofollow');
  }
});
app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

app.get('/api/health', (c) => c.json({ ok: true, service: 'kline-web', time: new Date().toISOString() }));
app.post('/api/mcp', async (c) => handleMcp(c.req.raw, c.env));
// 与前端契约一致的会话入口；/api/auth/me 保留为同一响应的别名。
app.get('/api/me', async (c) => {
  const s = await getSession(c.req.raw, c.env);
  if (!s) return c.json({ user: null }, 401);
  const csrfToken = await mac(requireSecret(c.env.APP_SECRET), 'csrf', cookieValue(c.req.raw, SESSION_COOKIE)!);
  return c.json({ user: publicUser(s, s.authLevel), csrfToken, authLevel: s.authLevel });
});

// 行情数据只对已登录成员开放；具体行情处理不读取其他用户的数据。
app.use('/api/market/*', async (c, next) => {
  const session = await getSession(c.req.raw, c.env);
  if (!session) throw new ApiError(401, 'UNAUTHENTICATED', '请先登录');
  c.set('session', session);
  await next();
});

app.route('/api/auth', authRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api', contentRoutes);
app.route('/api/market', marketRoutes);
app.route('/api/market', flowRoutes);
app.route('/api/market', reviewRoutes);
app.route('/api', v2Routes);
app.route('/api/market', v2Routes);
// 统计、竞价与盘后复盘是行情接口的子路径。保留旧页面的 /api 路径作为有登录保护的兼容别名。
for (const name of ['stats', 'stats.csv', 'auction', 'review', 'review.csv']) {
  app.on(['GET', 'POST'], `/api/${name}`, async (c) => {
    const session = await getSession(c.req.raw, c.env);
    if (!session) throw new ApiError(401, 'UNAUTHENTICATED', '请先登录');
    const target = name.startsWith('review') ? reviewRoutes : marketRoutes;
    return target.fetch(stripAliasPrefix(c.req.raw, name), c.env, c.executionCtx);
  });
}

app.use('/api/*', async (c) => c.json({ error: '接口不存在', code: 'NOT_FOUND' }, 404));
app.onError((err, c) => {
  if (err instanceof ApiError) {
    return c.json({ error: err.message, code: err.code, ...(err.extra || {}) }, err.status as any);
  }
  // 不将上游响应体、模型密钥或用户输入写进普通日志。
  console.error(JSON.stringify({ event: 'unhandled_error', path: new URL(c.req.url).pathname, at: new Date().toISOString() }));
  return c.json({ error: '服务暂时不可用，请稍后重试', code: 'INTERNAL_ERROR' }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledEvent, env: Env & MarketBindings, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(syncCollection(env));
    ctx.waitUntil(archiveTemperature(env).catch(() => undefined));
    ctx.waitUntil(
      runDailyReviewJob(env, {
        triggerSource: 'cron',
        requireTodayTrading: true,
      }).catch((err) => {
        console.error(
          JSON.stringify({
            event: 'daily_review_cron_failed',
            cron: event.cron,
            at: new Date().toISOString(),
            error: err instanceof Error ? err.message : 'unknown',
          }),
        );
      }),
    );
  },
};
