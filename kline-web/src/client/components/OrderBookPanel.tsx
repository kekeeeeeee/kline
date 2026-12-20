import { classNames, fmtInteger, fmtPct, fmtPrice, fmtSmart } from '../format';
import type { Quote } from '../market';

interface BookLevel {
  price?: number | null;
  lots?: number | null;
}

function priceTone(price: number | null | undefined, preClose: number | null): string {
  if (price === null || price === undefined || preClose === null || preClose <= 0) return 'text-terminal-text';
  if (price > preClose) return 'tone-up';
  if (price < preClose) return 'tone-down';
  return 'tone-flat';
}

/**
 * 机构风格五档买卖盘口面板。
 * 展示卖五至卖一、买一至买五深度条、委比与核心报价指标，缺失字段显式展示 "—"。
 */
export function OrderBookPanel({ quote }: { quote: Quote | null }) {
  const extra = (quote?.extra ?? {}) as Record<string, unknown>;
  const book = extra.book as { bids?: BookLevel[]; asks?: BookLevel[] } | undefined;
  const preClose = quote?.preClose ?? null;

  // 卖盘按 卖5 → 卖1 从上到下排列；买盘按 买1 → 买5 从上到下排列
  const rawAsks = Array.isArray(book?.asks) ? book!.asks.slice(0, 5) : [];
  const rawBids = Array.isArray(book?.bids) ? book!.bids.slice(0, 5) : [];

  const asks = [4, 3, 2, 1, 0].map((idx) => ({
    label: `卖${idx + 1}`,
    price: typeof rawAsks[idx]?.price === 'number' ? rawAsks[idx]!.price! : null,
    lots: typeof rawAsks[idx]?.lots === 'number' ? rawAsks[idx]!.lots! : null,
  }));
  const bids = [0, 1, 2, 3, 4].map((idx) => ({
    label: `买${idx + 1}`,
    price: typeof rawBids[idx]?.price === 'number' ? rawBids[idx]!.price! : null,
    lots: typeof rawBids[idx]?.lots === 'number' ? rawBids[idx]!.lots! : null,
  }));

  const maxLots = Math.max(
    1,
    ...asks.map((x) => x.lots ?? 0),
    ...bids.map((x) => x.lots ?? 0),
  );
  const totalBidLots = bids.reduce((sum, x) => sum + (x.lots ?? 0), 0);
  const totalAskLots = asks.reduce((sum, x) => sum + (x.lots ?? 0), 0);
  const totalBookLots = totalBidLots + totalAskLots;
  const weibiPct = totalBookLots > 0 ? ((totalBidLots - totalAskLots) / totalBookLots) * 100 : null;
  const bidRatio = totalBookLots > 0 ? (totalBidLots / totalBookLots) * 100 : 50;

  const limitUp = typeof extra.limitUp === 'number' ? extra.limitUp : null;
  const limitDown = typeof extra.limitDown === 'number' ? extra.limitDown : null;

  return (
    <div className="flex flex-col border-b border-terminal-border">
      <div className="flex items-center justify-between px-3 py-2 border-b border-terminal-border bg-terminal-panel-2/60">
        <span className="text-[12px] font-semibold text-terminal-text">五档盘口</span>
        {weibiPct !== null ? (
          <span className="text-[11px] num text-terminal-muted">
            委比 <strong className={weibiPct >= 0 ? 'tone-up' : 'tone-down'}>{weibiPct >= 0 ? '+' : ''}{weibiPct.toFixed(1)}%</strong>
          </span>
        ) : (
          <span className="text-[11px] text-terminal-muted">手数实时快照</span>
        )}
      </div>

      {/* 委买/委卖强弱对比条 */}
      <div className="px-3 pt-2 pb-1">
        <div className="flex h-1.5 w-full overflow-hidden rounded-sm bg-terminal-panel-3">
          <div className="bg-up/85 transition-all" style={{ width: `${bidRatio}%` }} />
          <div className="bg-down/85 transition-all flex-1" />
        </div>
        <div className="mt-1 flex justify-between text-[10px] num text-terminal-muted">
          <span>买盘 {totalBookLots > 0 ? fmtInteger(totalBidLots) : '—'}</span>
          <span>卖盘 {totalBookLots > 0 ? fmtInteger(totalAskLots) : '—'}</span>
        </div>
      </div>

      {/* 卖五 ~ 卖一 */}
      <div className="px-2 py-1 space-y-0.5">
        {asks.map((lv) => {
          const widthPct = lv.lots ? Math.min(100, (lv.lots / maxLots) * 100) : 0;
          return (
            <div key={lv.label} className="relative flex items-center justify-between px-1.5 py-0.5 text-[12px] num overflow-hidden rounded-xs">
              <span className="pointer-events-none absolute inset-y-0 right-0 bg-down/12" style={{ width: `${widthPct}%` }} />
              <span className="relative text-terminal-muted w-8">{lv.label}</span>
              <span className={classNames('relative font-medium', priceTone(lv.price, preClose))}>{fmtPrice(lv.price)}</span>
              <span className="relative text-terminal-text-2 w-16 text-right">{lv.lots === null ? '—' : fmtInteger(lv.lots)}</span>
            </div>
          );
        })}
      </div>

      <div className="mx-3 my-1 border-t border-dashed border-terminal-border" />

      {/* 买一 ~ 买五 */}
      <div className="px-2 pb-2 space-y-0.5">
        {bids.map((lv) => {
          const widthPct = lv.lots ? Math.min(100, (lv.lots / maxLots) * 100) : 0;
          return (
            <div key={lv.label} className="relative flex items-center justify-between px-1.5 py-0.5 text-[12px] num overflow-hidden rounded-xs">
              <span className="pointer-events-none absolute inset-y-0 right-0 bg-up/12" style={{ width: `${widthPct}%` }} />
              <span className="relative text-terminal-muted w-8">{lv.label}</span>
              <span className={classNames('relative font-medium', priceTone(lv.price, preClose))}>{fmtPrice(lv.price)}</span>
              <span className="relative text-terminal-text-2 w-16 text-right">{lv.lots === null ? '—' : fmtInteger(lv.lots)}</span>
            </div>
          );
        })}
      </div>

      {/* 紧凑个股核心报价矩阵 */}
      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-terminal-border bg-terminal-panel-2/30 px-3 py-2.5 text-[11px]">
        <div className="flex justify-between"><span className="text-terminal-muted">今开</span><span className={classNames('num', priceTone(quote?.open, preClose))}>{fmtPrice(quote?.open)}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">昨收</span><span className="num text-terminal-text">{fmtPrice(preClose)}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">最高</span><span className="num tone-up">{fmtPrice(quote?.high)}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">最低</span><span className="num tone-down">{fmtPrice(quote?.low)}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">涨停</span><span className="num tone-up">{fmtPrice(limitUp)}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">跌停</span><span className="num tone-down">{fmtPrice(limitDown)}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">换手</span><span className="num text-terminal-text">{fmtPct(quote?.turnoverRate, 2, false)}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">量比</span><span className="num text-terminal-text">{quote?.volumeRatio != null ? quote.volumeRatio.toFixed(2) : '—'}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">成交额</span><span className="num text-terminal-text">{fmtSmart(quote?.amount)}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">市盈(动)</span><span className="num text-terminal-text">{quote?.pe != null ? quote.pe.toFixed(1) : '—'}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">市净</span><span className="num text-terminal-text">{quote?.pb != null ? quote.pb.toFixed(2) : '—'}</span></div>
        <div className="flex justify-between"><span className="text-terminal-muted">总市值</span><span className="num text-terminal-text">{quote?.marketCap != null ? `${quote.marketCap.toFixed(1)}亿` : '—'}</span></div>
      </div>
    </div>
  );
}
