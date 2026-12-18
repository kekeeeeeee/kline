import { useCallback, useEffect, useMemo, useState } from 'react';
import { AUTH_EXPIRED_EVENT, ApiError, api, clearCsrfToken, errorMessage, fetchMe, setCsrfToken } from './api';
import { AuthScreen, BrandMark } from './auth';
import { ResetPasswordScreen } from './ResetPasswordScreen';
import type { MeResponse, Session, User } from './types';
import { classNames, initialOf } from './format';
import {
  Button,
  ErrorState,
  Icon,
  Notice,
  Spinner,
  ToastProvider,
  useToast,
  type IconName,
} from './ui';
import { OverviewPage } from './OverviewPage';
import { QuotesPage } from './QuotesPage';
import { ChartsPage } from './ChartsPage';
import { StatsPage } from './StatsPage';
import { AuctionPage } from './AuctionPage';
import { NotesPage } from './NotesPage';
import { ReportsPage } from './ReportsPage';
import { AccountPage } from './AccountPage';
import { AdminPage } from './AdminPage';

type RouteName = 'overview' | 'quotes' | 'chart' | 'stats' | 'auction' | 'notes' | 'reports' | 'account' | 'admin';

interface RouteMeta {
  path: RouteName;
  label: string;
  subtitle: string;
  icon: IconName;
}

const ROUTES: Record<RouteName, RouteMeta> = {
  overview: { path: 'overview', label: '市场总览', subtitle: '指数、涨跌分布与关键指标', icon: 'overview' },
  quotes: { path: 'quotes', label: '自选报价', subtitle: '管理自选证券并查看后端返回的报价', icon: 'star' },
  chart: { path: 'chart', label: 'K 线与分时', subtitle: '日 / 周 / 月 K、复权方式与分时走势', icon: 'chart' },
  stats: { path: 'stats', label: '基础统计', subtitle: '按天数查看统计明细并导出 CSV', icon: 'stats' },
  auction: { path: 'auction', label: '竞价筛选', subtitle: '按交易日查看集合竞价筛选结果', icon: 'auction' },
  notes: { path: 'notes', label: '复盘笔记', subtitle: '按交易日记录、版本保护与回收站', icon: 'notes' },
  reports: { path: 'reports', label: '研报任务与报告', subtitle: '发起研究任务、查看进度与历史报告归档', icon: 'reports' },
  account: { path: 'account', label: '账户与安全', subtitle: '双因素验证、身份重新验证与账户状态', icon: 'shield' },
  admin: { path: 'admin', label: '管理后台', subtitle: '邀请码、用户状态与审计日志', icon: 'users' },
};

const ROUTE_ALIASES: Record<string, RouteName> = {
  overview: 'overview',
  home: 'overview',
  market: 'overview',
  quotes: 'quotes',
  watchlist: 'quotes',
  stars: 'quotes',
  chart: 'chart',
  charts: 'chart',
  kline: 'chart',
  stats: 'stats',
  statistics: 'stats',
  auction: 'auction',
  notes: 'notes',
  note: 'notes',
  reports: 'reports',
  report: 'reports',
  jobs: 'reports',
  account: 'account',
  security: 'account',
  settings: 'account',
  admin: 'admin',
};

function parseHash(hash: string): { route: RouteName; query: Record<string, string> } {
  const raw = (hash || '').replace(/^#\/?/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  const first = (pathPart.split('/')[0] || 'overview').toLowerCase();
  const route = ROUTE_ALIASES[first] || 'overview';
  const query: Record<string, string> = {};
  try {
    new URLSearchParams(queryPart).forEach((value, key) => {
      query[key] = value;
    });
  } catch {
    // An unparseable query string simply means no query parameters.
  }
  return { route, query };
}

function useHashLocation(): { route: RouteName; query: Record<string, string> } {
  const [location, setLocation] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => setLocation(parseHash(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return location;
}

/**
 * Invite links look like `/#invite=<code>`. Read it before the app renders, then
 * immediately remove it from the address bar and history so it is not copied or leaked.
 */
function takeInviteFromHash(): string {
  try {
    const hash = window.location.hash || '';
    const match = hash.match(/(?:^#|[?&])invite=([^&]+)/);
    if (!match) return '';
    const decoded = decodeURIComponent(match[1] || '');
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    return decoded;
  } catch {
    return '';
  }
}

function takeResetFromHash(): string {
  try {
    const hash = window.location.hash || '';
    const match = hash.match(/(?:^#|[?&])reset=([^&]+)/);
    if (!match) return '';
    const decoded = decodeURIComponent(match[1] || '');
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    return decoded;
  } catch { return ''; }
}

const RESET_FROM_HASH = takeResetFromHash();
const INVITE_FROM_HASH = takeInviteFromHash();

function BootScreen({ label }: { label: string }) {
  return (
    <div className="boot-screen" role="status" aria-live="polite">
      <div className="boot-logo">
        <BrandMark size={46} />
      </div>
      <div className="boot-word">KLINE</div>
      <div className="boot-label"><Spinner size={15} />{label}</div>
    </div>
  );
}

function BootErrorScreen({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="boot-screen boot-error">
      <div className="boot-logo"><BrandMark size={46} /></div>
      <div className="boot-word">KLINE</div>
      <div className="boot-error-card">
        <ErrorState error={error} title="无法连接到看盘台服务" onRetry={onRetry} />
        <p className="muted small">请确认后端服务已启动、网络可用，然后重试。会话状态尚未加载，因此没有展示登录页。</p>
      </div>
    </div>
  );
}

function sessionFromMe(me: MeResponse): Session {
  return { user: me.user, csrfToken: me.csrfToken, authLevel: me.authLevel };
}

function AppInner() {
  const toast = useToast();
  const [session, setSession] = useState<Session | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<unknown | null>(null);
  const [authNotice, setAuthNotice] = useState('');
  const [inviteForAuth, setInviteForAuth] = useState(INVITE_FROM_HASH);
  const [resetTokenForScreen, setResetTokenForScreen] = useState(RESET_FROM_HASH);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [logoutPending, setLogoutPending] = useState(false);
  const { route, query } = useHashLocation();

  const bootstrap = useCallback(async () => {
    setBooting(true);
    setBootError(null);
    try {
      const me = await fetchMe();
      if (me) {
        setSession(sessionFromMe(me));
      } else {
        setSession(null);
        clearCsrfToken();
      }
    } catch (err) {
      setBootError(err);
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const onExpired = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      clearCsrfToken();
      setSession(null);
      setMobileNavOpen(false);
      setAuthNotice(detail?.message || '登录状态已失效，请重新登录');
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
  }, []);

  // Close the mobile drawer when the route changes, while the page is visible.
  useEffect(() => {
    setMobileNavOpen(false);
  }, [route]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileNavOpen]);

  useEffect(() => {
    document.title = session ? `${ROUTES[route].label} · Kline 私有看盘台` : 'Kline · 私有看盘与复盘';
  }, [session, route]);

  const refreshMe = useCallback(async (): Promise<void> => {
    const me = await fetchMe();
    if (me) {
      setSession((previous) => (previous ? { user: me.user, csrfToken: me.csrfToken, authLevel: me.authLevel } : previous));
    } else {
      clearCsrfToken();
      setSession(null);
      setAuthNotice('登录状态已失效，请重新登录');
    }
  }, []);

  const handleAuthenticated = useCallback((auth: { user: User; csrfToken: string; authLevel?: string }) => {
    setCsrfToken(auth.csrfToken);
    setAuthNotice('');
    setInviteForAuth('');
    setSession({ user: auth.user, csrfToken: auth.csrfToken, authLevel: auth.authLevel });
    // Hydrate authLevel and canonical user state from /api/me in the background.
    void fetchMe()
      .then((me) => {
        if (me) setSession(sessionFromMe(me));
      })
      .catch(() => {
        // The login response is already authoritative for the session; /api/me hydration is best-effort.
      });
  }, []);

  const handleLogout = useCallback(async () => {
    if (logoutPending) return;
    setLogoutPending(true);
    try {
      await api('/api/auth/logout', { method: 'POST' });
      clearCsrfToken();
      setSession(null);
      setMobileNavOpen(false);
      setAuthNotice('你已安全退出，请重新登录');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearCsrfToken();
        setSession(null);
        setAuthNotice('登录状态已失效，请重新登录');
      } else {
        toast(`退出失败：${errorMessage(err)}`, 'error');
      }
    } finally {
      setLogoutPending(false);
    }
  }, [logoutPending, toast]);

  if (booting) return <BootScreen label="正在验证会话…" />;
  if (bootError) return <BootErrorScreen error={bootError} onRetry={() => void bootstrap()} />;
  if (resetTokenForScreen) {
    return (
      <ResetPasswordScreen
        token={resetTokenForScreen}
        onCancel={() => { setResetTokenForScreen(''); setAuthNotice(''); }}
        onDone={() => { setResetTokenForScreen(''); setSession(null); clearCsrfToken(); setAuthNotice('密码已重置，请使用新密码登录'); }}
      />
    );
  }
  if (!session) {
    return (
      <AuthScreen
        initialInvite={inviteForAuth}
        notice={authNotice}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const user = session.user;
  const isAdmin = user.role === 'admin';
  const meta = ROUTES[route];

  const navGroups: Array<{ label: string; items: RouteMeta[] }> = [
    { label: '市场', items: [ROUTES.overview, ROUTES.quotes, ROUTES.chart, ROUTES.stats, ROUTES.auction] },
    { label: '研究', items: [ROUTES.notes, ROUTES.reports] },
    { label: '系统', items: [...(isAdmin ? [ROUTES.admin] : []), ROUTES.account] },
  ];

  const renderPage = () => {
    switch (route) {
      case 'overview':
        return <OverviewPage />;
      case 'quotes':
        return <QuotesPage />;
      case 'chart':
        return <ChartsPage query={query} />;
      case 'stats':
        return <StatsPage />;
      case 'auction':
        return <AuctionPage />;
      case 'notes':
        return <NotesPage />;
      case 'reports':
        return <ReportsPage query={query} />;
      case 'account':
        return <AccountPage user={user} authLevel={session.authLevel} onRefresh={refreshMe} />;
      case 'admin':
        return <AdminPage user={user} />;
      default:
        return <OverviewPage />;
    }
  };

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          const main = document.getElementById('main-content');
          main?.focus();
          main?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }}
      >
        跳到主要内容
      </a>

      {mobileNavOpen ? <div className="sidebar-backdrop" role="presentation" onClick={() => setMobileNavOpen(false)} /> : null}
      <aside className={classNames('sidebar', mobileNavOpen && 'open')} aria-label="侧边导航">
        <div className="sidebar-head">
          <a className="sidebar-brand" href="#/overview" onClick={() => setMobileNavOpen(false)} aria-label="Kline 首页">
            <BrandMark size={34} />
            <span className="sidebar-brand-text">
              <span className="brand-word">KLINE</span>
              <span className="brand-cn">私有看盘台</span>
            </span>
          </a>
          <button type="button" className="icon-btn sidebar-close" onClick={() => setMobileNavOpen(false)} aria-label="关闭导航">
            <Icon name="close" size={19} />
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="主要导航">
          {navGroups.map((group) => (
            <div className="nav-group" key={group.label}>
              <div className="nav-group-label">{group.label}</div>
              <div className="nav-group-items">
                {group.items.map((item) => (
                  <a
                    key={item.path}
                    href={`#/${item.path}`}
                    className={classNames('nav-item', route === item.path && 'active')}
                    aria-current={route === item.path ? 'page' : undefined}
                    onClick={() => setMobileNavOpen(false)}
                  >
                    <span className="nav-icon"><Icon name={item.icon} size={18} /></span>
                    <span className="nav-label">{item.label}</span>
                    {item.path === 'admin' ? <span className="nav-badge">ADMIN</span> : null}
                  </a>
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="sidebar-desk-note">
            <span className="desk-note-dot" />
            <span>红涨绿跌 · 数据来自你的后端</span>
          </div>
          <div className="sidebar-user">
            <a className="sidebar-user-main" href="#/account" aria-label="打开账户与安全">
              <span className="avatar avatar-sm" aria-hidden="true">{initialOf(user.name || user.email, 'K')}</span>
              <span className="sidebar-user-text">
                <span className="sidebar-user-name">{user.name || '未填写名称'}</span>
                <span className="sidebar-user-email">{user.email}</span>
              </span>
            </a>
            <button
              type="button"
              className="icon-btn sidebar-logout"
              onClick={() => void handleLogout()}
              disabled={logoutPending}
              aria-label="退出登录"
              title="退出登录"
            >
              {logoutPending ? <Spinner size={15} /> : <Icon name="logout" size={18} />}
            </button>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button
            type="button"
            className="icon-btn mobile-menu-btn"
            onClick={() => setMobileNavOpen(true)}
            aria-label="打开导航"
            aria-expanded={mobileNavOpen}
          >
            <Icon name="menu" size={21} />
          </button>
          <div className="topbar-title">
            <h1>{meta.label}</h1>
            <p>{meta.subtitle}</p>
          </div>
          <div className="topbar-right">
            <span className="topbar-legend" title="A 股惯例：红涨绿跌">
              <span className="legend-item tone-up"><i className="legend-dot" />涨</span>
              <span className="legend-item tone-down"><i className="legend-dot" />跌</span>
            </span>
            <a className="topbar-user" href="#/account" aria-label="账户与安全">
              <span className="avatar avatar-sm" aria-hidden="true">{initialOf(user.name || user.email, 'K')}</span>
              <span className="topbar-user-text">
                <span className="topbar-user-name">{user.name || '成员'}</span>
                <span className="topbar-user-role">{isAdmin ? '管理员' : '成员'}</span>
              </span>
            </a>
          </div>
        </header>

        <main className="page" id="main-content" tabIndex={-1}>
          {user.mfaRequired && route !== 'admin' && route !== 'account' ? (
            <Notice
              tone="warn"
              title="管理员账户需要完成双因素验证"
              action={<a className="btn btn-secondary btn-sm" href="#/account">前往安全设置</a>}
            >
              当前会话未达到完整验证级别，部分敏感操作可能被后端拒绝。请在“账户与安全”中启用或重新验证双因素认证。
            </Notice>
          ) : null}
          {logoutPending ? (
            <div className="logout-overlay" role="status"><Spinner size={15} />正在退出登录…</div>
          ) : null}
          {renderPage()}
        </main>
      </div>
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <AppInner />
    </ToastProvider>
  );
}

export default App;

/* Keep the imported helper referenced for consumers that want route metadata later. */
export { ROUTES as appRoutes };
export type { RouteName };
