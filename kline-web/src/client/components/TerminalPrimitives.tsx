import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { AlertTriangle, Check, Copy, Loader2, RefreshCw, X } from 'lucide-react';
import { classNames, fmtGenericNumber, fmtPct, safeText, toneClass, toNumber } from '../format';
import { columnLabel, extractTable } from '../market';
type TableData = ReturnType<typeof extractTable>;
import { errorMessage } from '../api';

/* ------------------------------ BrandMark ------------------------------ */

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true" className="shrink-0">
      <rect width="36" height="36" rx="7" fill="#131A27" stroke="#29354B" strokeWidth="1.2" />
      <line x1="11" y1="8" x2="11" y2="28" stroke="#089981" strokeWidth="1.6" />
      <rect x="8.5" y="13" width="5" height="9" rx="1" fill="#089981" />
      <line x1="18" y1="7" x2="18" y2="27" stroke="#F23645" strokeWidth="1.6" />
      <rect x="15.5" y="10" width="5" height="11" rx="1" fill="#F23645" />
      <line x1="25" y1="10" x2="25" y2="29" stroke="#F23645" strokeWidth="1.6" />
      <rect x="22.5" y="14" width="5" height="10" rx="1" fill="#F23645" />
    </svg>
  );
}

/* ------------------------------ Spinner & Button ------------------------------ */

export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return <Loader2 size={size} className={classNames('animate-spin text-terminal-muted', className)} aria-hidden="true" />;
}

export interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'xs' | 'sm' | 'md';
  loading?: boolean;
}

export function Btn({
  variant = 'secondary',
  size = 'sm',
  loading = false,
  disabled,
  className,
  children,
  type = 'button',
  ...rest
}: BtnProps) {
  const variantCls =
    variant === 'primary'
      ? 'bg-accent hover:bg-[#3a70ff] text-white border-accent'
      : variant === 'danger'
        ? 'bg-up/15 hover:bg-up/25 text-[#ff6b76] border-up/40'
        : variant === 'ghost'
          ? 'bg-transparent hover:bg-terminal-panel-2 text-terminal-text-2 hover:text-terminal-text border-transparent'
          : 'bg-terminal-panel-2 hover:bg-terminal-panel-3 text-terminal-text border-terminal-border';

  const sizeCls =
    size === 'xs'
      ? 'h-6 px-2 text-[11px] gap-1'
      : size === 'md'
        ? 'h-9 px-4 text-[13px] gap-1.5'
        : 'h-7 px-2.5 text-[12px] gap-1.5';

  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={classNames(
        'inline-flex items-center justify-center rounded border font-medium whitespace-nowrap transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed',
        variantCls,
        sizeCls,
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner size={12} className="text-current" /> : null}
      {children}
    </button>
  );
}

/* ------------------------------ Badge & Notice ------------------------------ */

export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: 'up' | 'down' | 'accent' | 'gold' | 'neutral';
  children: ReactNode;
  className?: string;
}) {
  const map = {
    up: 'bg-up-soft text-up border-up/30',
    down: 'bg-down-soft text-down border-down/30',
    accent: 'bg-accent-soft text-[#6d98ff] border-accent/30',
    gold: 'bg-gold-soft text-gold border-gold/30',
    neutral: 'bg-terminal-panel-2 text-terminal-text-2 border-terminal-border',
  };
  return (
    <span className={classNames('inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium leading-none', map[tone], className)}>
      {children}
    </span>
  );
}

export function InlineAlert({
  tone = 'warn',
  title,
  children,
  action,
}: {
  tone?: 'warn' | 'error' | 'info' | 'success';
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const styles = {
    warn: 'bg-gold/10 border-gold/30 text-[#f3cd7a]',
    error: 'bg-up/10 border-up/35 text-[#ff8790]',
    info: 'bg-accent/10 border-accent/30 text-[#8bb0ff]',
    success: 'bg-down/10 border-down/35 text-[#4cd4b8]',
  };
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={classNames('flex items-start justify-between gap-3 rounded border px-3 py-2 text-[12px]', styles[tone])}>
      <div className="min-w-0 flex-1 space-y-0.5">
        {title ? <div className="font-semibold">{title}</div> : null}
        {children ? <div className="text-terminal-text-2 leading-relaxed">{children}</div> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

/* ------------------------------ Copy Button ------------------------------ */

export function CopyBtn({ text, label = '复制', className }: { text: string; label?: string; className?: string }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast('已复制到剪贴板', 'success');
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast('浏览器限制剪贴板访问，请手动复制', 'warn');
    }
  };

  return (
    <Btn size="xs" variant="secondary" onClick={() => void handleCopy()} className={className}>
      {copied ? <Check size={12} className="text-down" /> : <Copy size={12} />}
      {copied ? '已复制' : label}
    </Btn>
  );
}

/* ------------------------------ Toast ------------------------------ */

type ToastTone = 'info' | 'success' | 'warn' | 'error';
interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

const ToastContext = createContext<(message: string, tone?: ToastTone) => void>(() => {});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seq = useRef(1);

  const push = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = seq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3200);
  }, []);

  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="fixed right-4 bottom-4 z-50 flex flex-col gap-2 pointer-events-none" aria-live="polite">
        {toasts.map((item) => {
          const border =
            item.tone === 'success'
              ? 'border-down/50'
              : item.tone === 'error'
                ? 'border-up/50'
                : item.tone === 'warn'
                  ? 'border-gold/50'
                  : 'border-accent/50';
          return (
            <div
              key={item.id}
              className={classNames(
                'pointer-events-auto flex items-center gap-2 rounded border bg-terminal-panel-2 px-3 py-2 text-[12px] text-terminal-text shadow-lg max-w-sm',
                border,
              )}
            >
              <span className="flex-1">{item.message}</span>
              <button
                type="button"
                aria-label="关闭提示"
                className="text-terminal-muted hover:text-terminal-text cursor-pointer"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== item.id))}
              >
                <X size={13} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

/* ------------------------------ Modals ------------------------------ */

export function ModalDialog({
  open,
  title,
  onClose,
  children,
  footer,
  widthClass = 'max-w-lg',
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  widthClass?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className={classNames('w-full rounded-md border border-terminal-border-strong bg-terminal-panel shadow-2xl overflow-hidden', widthClass)}>
        <div className="flex items-center justify-between border-b border-terminal-border px-4 py-2.5 bg-terminal-panel-2">
          <h3 className="text-[13px] font-semibold text-terminal-text">{title}</h3>
          <button type="button" onClick={onClose} aria-label="关闭" className="text-terminal-muted hover:text-terminal-text cursor-pointer">
            <X size={15} />
          </button>
        </div>
        <div className="p-4 text-[13px] text-terminal-text-2 max-h-[75vh] overflow-y-auto">{children}</div>
        {footer ? <div className="flex items-center justify-end gap-2 border-t border-terminal-border px-4 py-2.5 bg-terminal-panel-2/60">{footer}</div> : null}
      </div>
    </div>
  );
}

export function ConfirmModal({
  open,
  title,
  message,
  confirmLabel = '确认',
  danger = false,
  loading = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ModalDialog
      open={open}
      title={title}
      onClose={onCancel}
      widthClass="max-w-md"
      footer={
        <>
          <Btn variant="ghost" onClick={onCancel} disabled={loading}>取消</Btn>
          <Btn variant={danger ? 'danger' : 'primary'} onClick={onConfirm} loading={loading}>{confirmLabel}</Btn>
        </>
      }
    >
      <div className="space-y-2">{message}</div>
    </ModalDialog>
  );
}

/* ------------------------------ Empty / Error / Loading ------------------------------ */

export function EmptyBox({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-10 px-4 text-center">
      <div className="text-[13px] font-medium text-terminal-text">{title}</div>
      {description ? <p className="max-w-md text-[12px] text-terminal-muted">{description}</p> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}

export function ErrorBox({ error, title = '加载失败', onRetry }: { error: unknown; title?: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-8 px-4 text-center">
      <AlertTriangle size={20} className="text-up" />
      <div className="text-[13px] font-medium text-terminal-text">{title}</div>
      <p className="max-w-md text-[12px] text-terminal-muted">{errorMessage(error)}</p>
      {onRetry ? (
        <Btn size="sm" variant="secondary" onClick={onRetry} className="mt-1">
          <RefreshCw size={12} />重试
        </Btn>
      ) : null}
    </div>
  );
}

/* ------------------------------ Compact Financial Table ------------------------------ */

function isPctKey(key: string): boolean {
  return /pct|rate|ratio|perf|幅|率|表现/i.test(key);
}

function isSignedKey(key: string): boolean {
  return /pct|change|chg|diff|perf|幅|涨跌|表现/i.test(key);
}

function isCodeKey(key: string): boolean {
  return /code|symbol|ticker|代码/i.test(key);
}

/** 高密度金融数据表格，保留完整后端字段，支持点击代码直接跳转看盘台。 */
export function CompactDynamicTable({
  table,
  onSelectCode,
  maxHeightClass = 'max-h-[62vh]',
}: {
  table: TableData;
  onSelectCode?: (code: string, name?: string) => void;
  maxHeightClass?: string;
}) {
  const columns = useMemo(() => table.columns, [table.columns]);
  if (!columns.length || !table.rows.length) {
    return <EmptyBox title="暂无明细数据" />;
  }

  return (
    <div className={classNames('overflow-auto border border-terminal-border rounded bg-terminal-panel', maxHeightClass)}>
      <table className="w-full border-collapse text-[12px]">
        <thead className="sticky top-0 z-10 bg-terminal-panel-2 border-b border-terminal-border">
          <tr>
            {columns.map((col, idx) => (
              <th
                key={col}
                scope="col"
                className={classNames(
                  'px-2.5 py-2 font-medium text-terminal-muted whitespace-nowrap select-none',
                  idx === 0 ? 'text-left sticky left-0 z-20 bg-terminal-panel-2' : 'text-right',
                )}
                title={col}
              >
                {columnLabel(col)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-terminal-border/60">
          {table.rows.map((row, rowIdx) => (
            <tr key={rowIdx} className="hover:bg-terminal-panel-2/70 transition-colors">
              {columns.map((col, colIdx) => {
                const raw = row[col];
                const num = toNumber(raw);
                const pct = isPctKey(col);
                const signed = isSignedKey(col);
                const isCode = isCodeKey(col);
                const text =
                  raw === null || raw === undefined || raw === ''
                    ? '—'
                    : num !== null && typeof raw === 'number'
                      ? pct
                        ? fmtPct(num, 2, signed)
                        : fmtGenericNumber(num)
                      : safeText(raw);

                const codeStr = isCode && typeof raw === 'string' ? raw.trim() : '';
                const nameStr = typeof row.name === 'string' ? row.name : undefined;

                return (
                  <td
                    key={col}
                    className={classNames(
                      'px-2.5 py-1.5 whitespace-nowrap',
                      colIdx === 0
                        ? 'text-left font-medium text-terminal-text sticky left-0 bg-terminal-panel'
                        : 'text-right num',
                      signed && num !== null ? toneClass(num) : 'text-terminal-text',
                    )}
                  >
                    {isCode && onSelectCode && /^\d{6}\.(SH|SZ|BJ)$/i.test(codeStr) ? (
                      <button
                        type="button"
                        onClick={() => onSelectCode(codeStr.toUpperCase(), nameStr)}
                        className="num text-[#6d98ff] hover:underline cursor-pointer"
                      >
                        {codeStr}
                      </button>
                    ) : (
                      text
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
