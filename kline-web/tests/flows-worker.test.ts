import { expect, it, vi, afterEach } from 'vitest';
import { loadBills, loadSeats, loadStockFlow, loadBoards } from '../src/worker/flows.ts';
import type { MarketBindings } from '../src/worker/market.ts';
vi.mock('cloudflare:workers', () => ({ DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} } }));
const flowRow = { TRADE_DATE: '2026-12-23 00:00:00', SECUCODE: '000555.SZ', SECURITY_NAME_ABBR: '测试', TRADE_ID: 1, EXPLANATION: '原因一', BILLBOARD_NET_AMT: -12, BILLBOARD_BUY_AMT: 20, BILLBOARD_SELL_AMT: 32, ACCUM_AMOUNT: 60 };
afterEach(() => vi.unstubAllGlobals());
it('东财披露股票编号不是六位代码，席位分页按证券代码二次过滤', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.searchParams.get('reportName') === 'RPT_DAILYBILLBOARD_DETAILSNEW') return Response.json({ success: true, code: 0, result: { data: [flowRow], count: 1 } });
    const row = { TRADE_DATE: flowRow.TRADE_DATE, SECURITY_CODE: '000555', TRADE_ID: 4, EXPLANATION: '原因一', OPERATEDEPT_CODE: '1', OPERATEDEPT_NAME: '机构专用', BUY: 20, SELL: 32 };
    if (url.searchParams.get('reportName') === 'RPT_BILLBOARD_DAILYDETAILSBUY') return Response.json({ success: true, code: 0, result: { data: [row, { ...row, SECURITY_CODE: '000001' }], count: 2 } });
    return Response.json({ success: true, code: 0, result: { data: [row], count: 1 } });
  }));
  expect((await loadBills({} as MarketBindings, '2026-12-23')).data).toMatchObject([{ code: '000555.SZ', net: -12 }]);
  expect((await loadSeats({} as MarketBindings, '2026-12-23', { code: '000555.SZ', code6: '000555', symbol: 'sz000555', exchange: 'SZ' })).data.items).toHaveLength(1);
});
it('分页 totals 变化返回 partial，资金保留负数与明确空值', async () => {
  vi.stubGlobal('fetch', async (input: string) => {
    if (input.includes('/api/qt/clist/get')) return Response.json({ rc: 0, data: { total: 201, diff: [{ f12: 'BK1', f14: '一号行业', f62: 10, f184: 2, f3: 1, f204: '领涨', f66: 9, f72: 1, f78: 2, f84: 3 }] } });
    return Response.json({ rc: 0, data: { code: '600519', klines: ['2026-12-23 15:00,1,-,2,3,4'] } });
  });
  expect((await loadBoards({} as MarketBindings, 'industry', 'today')).meta.status).toBe('partial');
  expect((await loadStockFlow({} as MarketBindings, { code: '600519.SH', code6: '600519', symbol: 'sh600519', exchange: 'SH' }, 'minute')).meta.status).toBe('partial');
});
it('板块列表两节点均返回 502 时按东财市场和分类取实时板块资金', async () => {
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    if (url.pathname === '/api/qt/clist/get') return new Response(null, { status: 502 });
    const diff = [
      { f12: 'BK0145', f13: 90, f139: 1, f14: '上海板块', f174: -50, f62: 10 },
      { f12: 'BK0146', f13: 90, f139: 3, f14: '其他类别', f174: 20 },
    ];
    return Response.json({ rc: 0, data: { total: 2, diff } });
  });
  const result = await loadBoards({} as MarketBindings, 'region', '10d');
  expect(result.meta.status).toBe('partial');
  expect(result.meta.source).toContain('ulist.np');
  expect(result.data).toMatchObject([{ code: 'BK0145', main: -50, super: null }]);
});
it('板块资金请求失败时说明安全的连接原因', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('隐藏的网络内部细节'); }));
  const result = await loadBoards({} as MarketBindings, 'industry', 'today');
  expect(result.data).toBeNull();
  expect(result.meta.status).toBe('unavailable');
  expect(result.meta.errors).toContain('无法连接上游 push2.eastmoney.com');
  expect(result.meta.errors).toContain('无法连接上游 79.push2.eastmoney.com');
  expect(JSON.stringify(result)).not.toContain('隐藏的网络内部细节');
});
it('板块资金响应结构校验失败时明确标示校验问题', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ rc: 0, data: { total: 1, diff: null } })));
  const result = await loadBoards({} as MarketBindings, 'industry', 'today');
  expect(result.data).toBeNull();
  expect(result.meta.status).toBe('unavailable');
  expect(result.meta.errors).toEqual(['板块响应结构或字段校验未通过']);
});
it('板块资金非成功 HTTP 状态保留状态码', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403 })));
  const result = await loadBoards({} as MarketBindings, 'industry', 'today');
  expect(result.data).toBeNull();
  expect(result.meta.errors).toEqual(['上游 push2.eastmoney.com 返回 HTTP 403']);
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('板块资金第二页收到 502 后从东财另一节点重新分页，保留分类和周期', async () => {
  const requests: URL[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    requests.push(url);
    const page = url.searchParams.get('pn');
    const primary = url.hostname === 'push2.eastmoney.com';
    if (primary && page === '2') return new Response(null, { status: 502 });
    const row = { f12: 'BK' + page, f14: '概念' + page, f164: primary ? 100 : -20 };
    return Response.json({ rc: 0, data: { total: 2, diff: [row] } });
  });
  const result = await loadBoards({} as MarketBindings, 'concept', '5d');
  expect(requests.map(url => [url.hostname, url.searchParams.get('pn')])).toEqual([
    ['push2.eastmoney.com', '1'], ['push2.eastmoney.com', '2'],
    ['79.push2.eastmoney.com', '1'], ['79.push2.eastmoney.com', '2'],
  ]);
  expect(requests[2].search).toBe(requests[0].search);
  expect(requests[2].searchParams.get('fs')).toBe('m:90+t:3');
  expect(result.meta).toMatchObject({ status: 'ok', source: '79.push2.eastmoney.com', errors: [] });
  expect(result.data).toMatchObject([{ code: 'BK1', main: -20 }, { code: 'BK2', main: -20 }]);
});
it('板块资金无效 JSON 明确提示上游格式异常', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{')));
  const result = await loadBoards({} as MarketBindings, 'industry', 'today');
  expect(result.data).toBeNull();
  expect(result.meta.errors).toEqual(['上游 push2.eastmoney.com 返回的不是有效 JSON']);
});
it('板块资金完整分页返回全部数据并标记正常', async () => {
  vi.stubGlobal('fetch', vi.fn(async input => {
    const page = Number(new URL(String(input)).searchParams.get('pn'));
    const count = page === 1 ? 100 : page === 2 ? 50 : 0;
    const diff = Array.from({ length: count }, (_, index) => ({ f12: 'BK' + page + index, f14: '行业' + page + index, f62: index, f184: 1, f3: 2, f204: '领涨股' }));
    return Response.json({ rc: 0, data: { total: 150, diff } });
  }));
  const result = await loadBoards({} as MarketBindings, 'industry', 'today');
  expect(result.data).toHaveLength(150);
  expect(result.meta.status).toBe('ok');
  expect(result.meta.errors).toEqual([]);
});
