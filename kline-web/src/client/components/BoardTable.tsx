import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, ChevronsUpDown, Download, RefreshCw } from 'lucide-react';
import { buildCsv, downloadTextFile } from '../csv';
import { Btn } from './TerminalPrimitives';
import { useNow } from '../hooks';
import { fmtTimeOnly } from '../format';

/** 表格横向滚动时仍将详情放在视口内。悬停预览，点击固定，点外部或按 Esc 关闭。 */
export function Detail({ label, children, className = '', title }: {
  label: ReactNode; children: ReactNode; className?: string; title: string;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top?: number; bottom?: number; left: number; maxHeight: number } | null>(null);
  const [pinned, setPinned] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const cancel = () => window.clearTimeout(timer.current);
  function close() {
    cancel();
    setPosition(null);
    setPinned(false);
  }
  function open() {
    cancel();
    const rect = anchor.current!.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 58;
    const flip = below < 240 && above > below;
    const maxHeight = Math.min(360, flip ? above : below);
    setPosition({ top: flip ? undefined : rect.bottom + 4, bottom: flip ? window.innerHeight - rect.top + 4 : undefined,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 392)), maxHeight });
  }
  function leave() {
    if (!pinned) timer.current = window.setTimeout(close, 160);
  }
  useEffect(() => {
    if (!position) return;
    function outside(event: Event) {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !anchor.current?.contains(event.target)) close();
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', close);
    return () => {
      cancel();
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', close);
    };
  }, [position]);
  return <>
    <button ref={anchor} type="button" aria-expanded={!!position} className={'cursor-pointer text-left ' + className}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') open(); }} onPointerLeave={leave}
      onClick={() => {
        if (pinned) close();
        else { open(); setPinned(true); }
      }}>{label}</button>
    {position && createPortal(
      <div ref={panel} role="region" aria-label={title} style={position} onPointerEnter={cancel} onPointerLeave={leave}
        className="fixed z-50 w-[384px] max-w-[calc(100vw-16px)] overflow-auto overscroll-contain rounded-md border border-terminal-border-strong bg-terminal-panel-2 p-3 text-[12px] leading-7 text-terminal-text-2 shadow-xl">
        <div className="mb-1 flex items-center justify-between border-b border-terminal-border-strong pb-1 font-semibold text-terminal-text">
          {title}<button type="button" onClick={close} className="cursor-pointer text-[11px] text-terminal-text-2">关闭</button>
        </div>
        {children}
      </div>, document.body)}
  </>;
}

/** 统一走看盘页的证券代码参数，保留沪深北交易所后缀。 */
export function StockLink({ code, name }: { code: string; name: string | null }) {
  const params = new URLSearchParams({ code });
  if (name) params.set('name', name);
  return <a className="num text-[#8cb2ff] hover:underline" href={'#/terminal?' + params}>{code}</a>;
}

export type Sort = { key: string; desc: boolean };
type Cell = string | number | null;
/** 排序与导出共享同一份过滤结果。缺值在正序、倒序均置底，同值沿用原始名次。 */
export function orderRows<T>(rows: T[], sort: Sort, get: (row: T) => Cell) {
  return rows.sort((a, b) => {
    const x = get(a);
    const y = get(b);
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    const diff = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'zh-CN');
    return sort.desc ? -diff : diff;
  });
}

export function BoardTable({ sort, onSort, columns, children, empty }: {
  sort: Sort; onSort: (value: Sort) => void; columns: Record<string, string>; children: ReactNode; empty?: string;
}) {
  return <div className="board-scroll">
    <table className="board-table">
      <thead><tr>{Object.entries(columns).map(([key, label]) => {
        const selected = sort.key === key;
        const Icon = !selected ? ChevronsUpDown : sort.desc ? ArrowDown : ArrowUp;
        return <th key={key} className={key === 'reason' || key === 'concepts' ? 'board-text' : undefined}
          aria-sort={selected ? (sort.desc ? 'descending' : 'ascending') : undefined}>
          <button type="button" onClick={() => onSort({ key, desc: selected ? !sort.desc : true })}>
            {label}<Icon size={12} aria-hidden="true" className={selected ? 'text-[#8cb2ff]' : 'opacity-50'}/>
          </button>
        </th>;
      })}</tr></thead>
      <tbody>{children}</tbody>
    </table>
    {empty && <div className="p-8 text-center text-terminal-text-2">{empty}</div>}
  </div>;
}

/** 使用终端的 CSV 公式转义和 BOM，空值保留为空单元格。 */
export function exportBoard(filename: string, rows: Record<string, Cell>[]) {
  if (!rows.length) return;
  downloadTextFile(filename + '.csv', buildCsv({ columns: Object.keys(rows[0]), rows }, false));
}

function Countdown({ next }: { next: number }) {
  const now = useNow(1000);
  const seconds = Math.max(0, Math.ceil((next - now) / 1000));
  return <span className="num text-[11px] text-terminal-text-2">自动刷新 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>;
}

/** 刷新和导出使用当前页面的加载状态及过滤结果。 */
export function BoardActions({ time, refresh, busy, onExport, disabled, next }: {
  time?: string; refresh: () => void; busy: boolean; onExport: () => void; disabled: boolean; next?: number;
}) {
  return <div className="flex flex-wrap items-center gap-2">
    {time && <span className="num text-[11px] text-terminal-text-2">获取于 {fmtTimeOnly(time)}</span>}
    {next && <Countdown key={next} next={next}/>}
    <Btn onClick={refresh} loading={busy}><RefreshCw size={13}/>刷新</Btn>
    <Btn onClick={onExport} disabled={disabled}><Download size={13}/>导出 CSV</Btn>
  </div>;
}
