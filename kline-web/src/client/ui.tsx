import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import * as echarts from 'echarts/core';
import type { EChartsCoreOption, EChartsType } from 'echarts/core';
import { CandlestickChart, LineChart, BarChart } from 'echarts/charts';
import {
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { ApiError, errorMessage } from './api';
import { classNames, fmtGenericNumber, toNumber, isValidCode } from './format';
import {
  asOfLabel,
  classifyStatus,
  columnLabel,
  isChangeColumn,
  metaErrors,
  statusTimeLabel,
  type DynamicTable as DynamicTableModel,
} from './market';
import type { MarketMeta } from './types';

echarts.use([
  CandlestickChart,
  LineChart,
  BarChart,
  GridComponent,
  TooltipComponent,
  DataZoomComponent,
  LegendComponent,
  AxisPointerComponent,
  MarkLineComponent,
  CanvasRenderer,
]);

/* ------------------------------------------------------------------ */
/* Icons                                                               */
/* ------------------------------------------------------------------ */

export type IconName =
  | 'overview'
  | 'star'
  | 'chart'
  | 'stats'
  | 'auction'
  | 'notes'
  | 'reports'
  | 'users'
  | 'shield'
  | 'user'
  | 'logout'
  | 'menu'
  | 'close'
  | 'plus'
  | 'trash'
  | 'refresh'
  | 'download'
  | 'search'
  | 'copy'
  | 'alert'
  | 'check'
  | 'eye'
  | 'eyeOff'
  | 'lock'
  | 'arrowUpRight'
  | 'chevronDown'
  | 'chevronRight'
  | 'sparkles'
  | 'info'
  | 'restore'
  | 'external'
  | 'clock'
  | 'edit'
  | 'play'
  | 'pause'
  | 'cancel'
  | 'filePlus'
  | 'key'
  | 'bookmark';

export function Icon({ name, size = 18, className, strokeWidth = 1.8 }: { name: IconName; size?: number; className?: string; strokeWidth?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    focusable: false,
    className: classNames('icon', className),
  };
  switch (name) {
    case 'overview':
      return <svg {...common}><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>;
    case 'star':
      return <svg {...common}><polygon points="12 2.5 14.9 8.4 21.4 9.3 16.7 13.9 17.8 20.4 12 17.3 6.2 20.4 7.3 13.9 2.6 9.3 9.1 8.4 12 2.5" /></svg>;
    case 'chart':
      return <svg {...common}><path d="M7 3v4M7 13v8M17 3v8M17 17v4M4 7h6M14 13h6" /><rect x="5.3" y="7" width="3.4" height="6" rx="0.6" /><rect x="15.3" y="11" width="3.4" height="6" rx="0.6" /></svg>;
    case 'stats':
      return <svg {...common}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>;
    case 'auction':
      return <svg {...common}><polygon points="21 3 3 3 10 11.5 10 19 14 21 14 11.5 21 3" /></svg>;
    case 'notes':
      return <svg {...common}><path d="M2 4.5h6a4 4 0 0 1 4 4V21a3 3 0 0 0-3-3H2z" /><path d="M22 4.5h-6a4 4 0 0 0-4 4V21a3 3 0 0 1 3-3h7z" /></svg>;
    case 'reports':
      return <svg {...common}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><path d="M16 13H8M16 17H8M10 9H8" /></svg>;
    case 'users':
      return <svg {...common}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></svg>;
    case 'shield':
      return <svg {...common}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><polyline points="9 12 11 14 15 10" /></svg>;
    case 'user':
      return <svg {...common}><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>;
    case 'logout':
      return <svg {...common}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" /></svg>;
    case 'menu':
      return <svg {...common}><line x1="4" y1="6" x2="20" y2="6" /><line x1="4" y1="12" x2="20" y2="12" /><line x1="4" y1="18" x2="20" y2="18" /></svg>;
    case 'close':
      return <svg {...common}><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>;
    case 'plus':
      return <svg {...common}><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>;
    case 'trash':
      return <svg {...common}><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /></svg>;
    case 'refresh':
      return <svg {...common}><polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" /></svg>;
    case 'download':
      return <svg {...common}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>;
    case 'search':
      return <svg {...common}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>;
    case 'copy':
      return <svg {...common}><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>;
    case 'alert':
      return <svg {...common}><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>;
    case 'check':
      return <svg {...common}><polyline points="20 6 9 17 4 12" /></svg>;
    case 'eye':
      return <svg {...common}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>;
    case 'eyeOff':
      return <svg {...common}><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" /><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" /><line x1="1" y1="1" x2="23" y2="23" /></svg>;
    case 'lock':
      return <svg {...common}><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>;
    case 'arrowUpRight':
      return <svg {...common}><line x1="7" y1="17" x2="17" y2="7" /><polyline points="7 7 17 7 17 17" /></svg>;
    case 'chevronDown':
      return <svg {...common}><polyline points="6 9 12 15 18 9" /></svg>;
    case 'chevronRight':
      return <svg {...common}><polyline points="9 18 15 12 9 6" /></svg>;
    case 'sparkles':
      return <svg {...common}><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" /></svg>;
    case 'info':
      return <svg {...common}><circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" /></svg>;
    case 'restore':
      return <svg {...common}><polyline points="1 4 1 10 7 10" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" /></svg>;
    case 'external':
      return <svg {...common}><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></svg>;
    case 'clock':
      return <svg {...common}><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>;
    case 'edit':
      return <svg {...common}><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>;
    case 'play':
      return <svg {...common}><polygon points="5 3 19 12 5 21 5 3" /></svg>;
    case 'pause':
      return <svg {...common}><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></svg>;
    case 'cancel':
      return <svg {...common}><circle cx="12" cy="12" r="10" /><line x1="15" y1="9" x2="9" y2="15" /><line x1="9" y1="9" x2="15" y2="15" /></svg>;
    case 'filePlus':
      return <svg {...common}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="12" y1="18" x2="12" y2="12" /><line x1="9" y1="15" x2="15" y2="15" /></svg>;
    case 'key':
      return <svg {...common}><circle cx="7.5" cy="15.5" r="5.5" /><path d="M21 2l-9.6 9.6" /><path d="M15.5 7.5l3 3L22 7l-3-3" /></svg>;
    case 'bookmark':
      return <svg {...common}><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" /></svg>;
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ */
/* Basic controls                                                      */
/* ------------------------------------------------------------------ */

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
  icon?: IconName;
  block?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  block = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      className={classNames('btn', `btn-${variant}`, `btn-${size}`, block && 'btn-block', !children && 'btn-icon-only', className)}
      disabled={disabled || loading}
    >
      {loading ? <Spinner size={14} /> : icon ? <Icon name={icon} size={size === 'sm' ? 14 : 16} /> : null}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

export function Spinner({ size = 18, label }: { size?: number; label?: string }) {
  return (
    <span className="spinner" style={{ width: size, height: size }} role={label ? 'status' : undefined} aria-label={label}>
      <span className="spinner-ring" />
    </span>
  );
}

export function CopyButton({ text, label = '复制', size = 'sm', variant = 'ghost' }: { text: string; label?: string; size?: 'sm' | 'md' | 'lg'; variant?: ButtonVariant }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);
  const onCopy = async () => {
    const ok = await copyText(text);
    setState(ok ? 'copied' : 'failed');
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 1800);
  };
  return (
    <Button size={size} variant={variant} icon={state === 'copied' ? 'check' : 'copy'} onClick={() => void onCopy()} aria-label={label}>
      {state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : label}
    </Button>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.left = '-9999px';
    el.style.top = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Feedback: Notice / Loading / Error / Empty                          */
/* ------------------------------------------------------------------ */

export function Notice({
  tone = 'info',
  title,
  children,
  action,
  className,
}: {
  tone?: 'info' | 'success' | 'warn' | 'error';
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const icon: IconName = tone === 'success' ? 'check' : tone === 'warn' || tone === 'error' ? 'alert' : tone === 'info' ? 'info' : 'info';
  return (
    <div className={classNames('notice', `notice-${tone}`, className)} role={tone === 'error' ? 'alert' : 'status'}>
      <span className="notice-icon"><Icon name={icon} size={17} /></span>
      <div className="notice-main">
        {title ? <div className="notice-title">{title}</div> : null}
        {children ? <div className="notice-body">{children}</div> : null}
      </div>
      {action ? <div className="notice-action">{action}</div> : null}
    </div>
  );
}

export function LoadingBlock({ label = '正在加载…', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div className="loading-block" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton-row" key={i}>
          <span className="skeleton skeleton-dot" />
          <span className="skeleton skeleton-line" style={{ width: `${70 - i * 10}%` }} />
        </div>
      ))}
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function ErrorState({
  error,
  title = '加载失败',
  onRetry,
  compact = false,
}: {
  error: unknown;
  title?: string;
  onRetry?: () => void;
  compact?: boolean;
}) {
  const code = error instanceof ApiError ? error.code : '';
  const message = errorMessage(error);
  return (
    <div className={classNames('error-state', compact && 'error-state-compact')} role="alert">
      <div className="error-state-icon"><Icon name="alert" size={compact ? 18 : 24} /></div>
      <div className="error-state-main">
        <div className="error-state-title">{title}</div>
        <div className="error-state-message">{message}</div>
        {code ? <div className="error-state-code">错误码：{code}</div> : null}
        {onRetry ? (
          <div className="error-state-actions">
            <Button size="sm" variant="secondary" icon="refresh" onClick={onRetry}>重试</Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function EmptyState({
  icon = 'info',
  title,
  description,
  action,
  compact = false,
}: {
  icon?: IconName;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={classNames('empty-state', compact && 'empty-state-compact')}>
      <div className="empty-state-icon"><Icon name={icon} size={compact ? 22 : 28} /></div>
      <div className="empty-state-title">{title}</div>
      {description ? <div className="empty-state-desc">{description}</div> : null}
      {action ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}

export function InlineSpinner({ label }: { label?: string }) {
  return (
    <span className="inline-spinner" role="status">
      <Spinner size={14} /> <span>{label ?? '加载中…'}</span>
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

export type ToastTone = 'success' | 'error' | 'info' | 'warn';

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

const ToastContext = createContext<((message: string, tone?: ToastTone) => void) | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const counter = useRef(0);
  const timers = useRef<Map<number, number>>(new Map());

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((item) => item.id !== id));
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const push = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = ++counter.current;
    setToasts((list) => [...list.slice(-3), { id, message, tone }]);
    const timer = window.setTimeout(() => dismiss(id), 4200);
    timers.current.set(id, timer);
  }, [dismiss]);

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const timer of map.values()) window.clearTimeout(timer);
      map.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={push}>
      {children}
      {createPortal(
        <div className="toast-viewport" aria-live="polite" aria-atomic="false">
          {toasts.map((toast) => (
            <div className={classNames('toast', `toast-${toast.tone}`)} key={toast.id} role={toast.tone === 'error' ? 'alert' : 'status'}>
              <span className="toast-icon">
                <Icon name={toast.tone === 'success' ? 'check' : toast.tone === 'error' ? 'alert' : toast.tone === 'warn' ? 'alert' : 'info'} size={16} />
              </span>
              <span className="toast-message">{toast.message}</span>
              <button type="button" className="toast-close" aria-label="关闭提示" onClick={() => dismiss(toast.id)}>
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): (message: string, tone?: ToastTone) => void {
  const ctx = useContext(ToastContext);
  if (!ctx) return () => undefined;
  return ctx;
}

/* ------------------------------------------------------------------ */
/* Modal / Confirm                                                     */
/* ------------------------------------------------------------------ */

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  closeOnBackdrop = true,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  closeOnBackdrop?: boolean;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const target = panel.querySelector<HTMLElement>('[data-autofocus], input:not([type=hidden]), textarea, select, button');
      (target || panel).focus();
    }, 20);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      }
      if (event.key === 'Tab' && panelRef.current) {
        const focusable = Array.from(panelRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previous?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget && closeOnBackdrop) onClose();
    }}>
      <div className={classNames('modal-panel', `modal-${size}`)} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={panelRef} tabIndex={-1}>
        <div className="modal-head">
          <div>
            <h2 id={titleId} className="modal-title">{title}</h2>
            {description ? <p className="modal-desc">{description}</p> : null}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭弹窗"><Icon name="close" size={18} /></button>
        </div>
        {children ? <div className="modal-body">{children}</div> : null}
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  loading = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      size="sm"
      closeOnBackdrop={!loading}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={loading}>{cancelLabel}</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} loading={loading}>{confirmLabel}</Button>
        </>
      }
    >
      <div className="confirm-message">{message}</div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* ECharts wrapper                                                     */
/* ------------------------------------------------------------------ */

export function EChart({
  option,
  height = '480px',
  className,
  ariaLabel = '行情图表',
}: {
  option: EChartsCoreOption;
  height?: string;
  className?: string;
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const style: CSSProperties = { height };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let chart: EChartsType;
    try {
      chart = echarts.getInstanceByDom(el) || echarts.init(el, undefined, { renderer: 'canvas' });
    } catch {
      return;
    }
    chartRef.current = chart;
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        try { chart.resize(); } catch { /* chart disposed */ }
      });
      observer.observe(el);
    } else {
      window.addEventListener('resize', resize);
    }
    function resize() {
      try { chart.resize(); } catch { /* chart disposed */ }
    }
    return () => {
      observer?.disconnect();
      if (!observer) window.removeEventListener('resize', resize);
      if (chartRef.current === chart) chartRef.current = null;
      try { chart.dispose(); } catch { /* noop */ }
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      chart.setOption(option, { notMerge: true, lazyUpdate: false });
    } catch {
      // A malformed response is surfaced by the surrounding data checks before plotting.
    }
  }, [option]);

  return <div ref={ref} className={classNames('echart', className)} style={style} role="img" aria-label={ariaLabel} />;
}

/* ------------------------------------------------------------------ */
/* Market metadata                                                     */
/* ------------------------------------------------------------------ */

export function MetaBar({ meta }: { meta?: MarketMeta | null }) {
  if (!meta) {
    return (
      <div className="meta-missing">
        <Icon name="info" size={14} />
        <span>响应未包含 meta 数据元信息，无法确认数据源与更新时间。</span>
      </div>
    );
  }
  const status = classifyStatus(meta.status);
  const errors = metaErrors(meta);
  const source = typeof meta.source === 'string' && meta.source.trim() ? meta.source.trim() : '未提供';
  return (
    <div className="meta-wrap">
      <div className="meta-bar" aria-label="数据元信息">
        <span className="meta-item"><span className="meta-key">数据源</span><span className="meta-value" title={source}>{source}</span></span>
        <span className="meta-sep" aria-hidden="true" />
        <span className="meta-item"><span className="meta-key">数据时间</span><span className="meta-value">{asOfLabel(meta)}</span></span>
        <span className="meta-sep" aria-hidden="true" />
        <span className="meta-item"><span className="meta-key">拉取时间</span><span className="meta-value">{statusTimeLabel(meta)}</span></span>
        <span className="meta-sep" aria-hidden="true" />
        <span className={classNames('pill', `pill-${status.tone === 'good' ? 'up' : status.tone === 'warn' ? 'warn' : status.tone === 'bad' ? 'down' : 'neutral'}`)}>
          <span className="pill-dot" />{status.label}
        </span>
      </div>
      {errors.length > 0 ? (
        <Notice tone={status.tone === 'bad' ? 'error' : 'warn'} title="后端报告了数据错误">
          <ul className="notice-list">
            {errors.map((error, i) => <li key={i}>{error}</li>)}
          </ul>
        </Notice>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Raw JSON                                                            */
/* ------------------------------------------------------------------ */

export function RawData({ data, title = '原始 JSON', defaultOpen = false, note }: { data: unknown; title?: string; defaultOpen?: boolean; note?: string }) {
  let json = '';
  try {
    json = JSON.stringify(data, null, 2) ?? 'null';
  } catch {
    json = String(data);
  }
  return (
    <details className="raw-data" open={defaultOpen}>
      <summary>
        <span className="raw-chevron"><Icon name="chevronRight" size={14} /></span>
        <span className="raw-title">{title}</span>
        {note ? <span className="raw-note">{note}</span> : <span className="raw-note">完整响应数据，字段保持后端原名</span>}
      </summary>
      <div className="raw-body">
        <pre className="json-block">{json}</pre>
      </div>
    </details>
  );
}

/* ------------------------------------------------------------------ */
/* Generic dynamic table                                               */
/* ------------------------------------------------------------------ */

function CellContent({ column, value }: { column: string; value: unknown }) {
  if (value === null || value === undefined) return <span className="cell-null">—</span>;
  if (typeof value === 'boolean') return <span>{value ? '是' : '否'}</span>;
  if (typeof value === 'number') return <span>{fmtGenericNumber(value)}</span>;
  if (typeof value === 'string') {
    const numeric = isChangeColumn(column) ? toNumber(value) : null;
    if (numeric !== null) return <span>{fmtGenericNumber(numeric)}</span>;
    return <span>{value || '—'}</span>;
  }
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return <span className="cell-object" title={text}>{text}</span>;
}

export function DynamicTable({ table, dense = false, caption }: { table: DynamicTableModel; dense?: boolean; caption?: string }) {
  if (table.columns.length === 0) return null;
  return (
    <div className="table-scroll">
      <table className={classNames('data-table', dense && 'data-table-dense')}>
        {caption ? <caption className="sr-only">{caption}</caption> : null}
        <thead>
          <tr>
            {table.columns.map((column) => (
              <th key={column} scope="col" title={column}>
                {table.flattened ? (column === 'field' ? '字段' : column === 'value' ? '值' : columnLabel(column)) : columnLabel(column)}
                {columnLabel(column) !== column ? <span className="th-key">{column}</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {table.columns.map((column) => {
                const value = row[column];
                const changeColumn = isChangeColumn(column);
                const numericValue = changeColumn ? toNumber(value) : null;
                const tone = numericValue === null ? '' : numericValue > 0 ? 'tone-up' : numericValue < 0 ? 'tone-down' : 'tone-flat';
                const isNumeric = typeof value === 'number' || numericValue !== null;
                return (
                  <td key={column} className={classNames(isNumeric && 'num', tone)} title={typeof value === 'string' ? value : undefined}>
                    {table.flattened && column === 'field' && typeof value === 'string' ? (
                      <span className="field-label"><span>{columnLabel(value)}</span><span className="th-key">{value}</span></span>
                    ) : (
                      <CellContent column={column} value={value} />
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

/* ------------------------------------------------------------------ */
/* Small form helpers                                                  */
/* ------------------------------------------------------------------ */

export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
  optional,
}: {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  optional?: boolean;
}) {
  return (
    <div className={classNames('field', Boolean(error) && 'field-invalid')}>
      <label className="field-label" htmlFor={htmlFor}>
        {label}
        {optional ? <span className="field-optional">选填</span> : null}
      </label>
      {children}
      {error ? <div className="field-error" role="alert">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
    </div>
  );
}

export function CodeTag({ code, children }: { code: string; children?: ReactNode }) {
  return <span className="code-tag"><span>{children || code}</span><small>{children ? code : null}</small></span>;
}

export function toneForNumber(value: unknown): string {
  const n = toNumber(value);
  if (n === null) return '';
  return n > 0 ? 'tone-up' : n < 0 ? 'tone-down' : 'tone-flat';
}

export function validStockCode(value: string): boolean {
  return isValidCode(value.trim());
}

export function useStableId(prefix: string): string {
  const id = useId();
  return useMemo(() => `${prefix}-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`, [prefix, id]);
}
