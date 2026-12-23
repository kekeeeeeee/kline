import { expect, it } from 'vitest';
import { bills, stockRows, seats, boardRows } from '../src/shared/flows.ts';

const day = '2026-12-23';
const base = { TRADE_DATE: day + ' 00:00:00', SECUCODE: '000555.SZ', SECURITY_NAME_ABBR: '测试', TRADE_ID: 1, EXPLANATION: '原因一', BILLBOARD_NET_AMT: -12 };
it('龙虎榜按披露保留多原因，拒绝跨日及重复记录', () => {
  expect(bills([base, { ...base, TRADE_ID: 2, EXPLANATION: '原因二' }], day)).toMatchObject([{ net: -12, buy: null }, { reason: '原因二' }]);
  expect(() => bills([base, base], day)).toThrow();
  expect(() => bills([base], '2026-12-22')).toThrow();
});
it('机构专用同席位两榜只合并一次，不完整时不汇总', () => {
  const row = { ...base, OPERATEDEPT_NAME: '机构专用', OPERATEDEPT_CODE: '1', BUY: 100, SELL: 50 };
  expect(seats([row], [row], day, '000555.SZ')).toMatchObject({ items: [{ buy: 100 }], institutionNet: 50 });
  expect(seats([{ ...row, SELL: null }], [], day, '000555.SZ').institutionNet).toBeNull();
  expect(seats([row], [{ ...row, BUY: 90 }], day, '000555.SZ').institutionNet).toBeNull();
});
it('分钟与日级资金不混用，原始元、空值和负数不变', () => {
  const payload = { rc: 0, data: { code: '600519', klines: [day + ' 15:00,263015746,-302148,-,265207476,-2191730'] } };
  expect(stockRows(payload, '600519', 'minute')).toMatchObject([{ main: 263015746, small: -302148, medium: null, large: 265207476, super: -2191730 }]);
  expect(() => stockRows(payload, '600519', 'day')).toThrow();
  expect(() => stockRows(payload, '600520', 'minute')).toThrow();
  expect(boardRows([{ f12: 'BK1505', f14: '其他农产品加工', f62: 1, f164: -2, f66: 3 }], '5d')).toMatchObject([{ main: -2, super: null }]);
});
