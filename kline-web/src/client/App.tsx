import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  CandlestickChart,
  Cpu,
  Filter,
  Flame,
  LogOut,
  ListOrdered,
  ChartNoAxesCombined,
  LineChart,
  Menu,
  Search,
  Shield,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { AUTH_EXPIRED_EVENT, ApiError, api, clearCsrfToken, errorMessage, fetchMe, setCsrfToken } from './api';
import { classNames, fmtNumber, fmtPct, initialOf, isValidCode, toneClass } from './format';
import { useLive } from './hooks';
import { shapeOverview } from './market';
import { extractOverviewExtras } from './overviewModel';
import type { MarketEnvelope, MeResponse, Session, User } from './types';
import { BrandMark, ErrorBox, InlineAlert, Spinner, ToastProvider, useToast } from './components/TerminalPrimitives';
import { AuthScreen, type AuthResponse } from './pages/AuthScreen';
import { ResetPasswordScreen } from './pages/ResetPasswordScreen';
import { TerminalPage, smartNormalizeCode } from './pages/TerminalPage';
import { ReviewDashboardPage } from './pages/ReviewDashboardPage';
import { DailyReviewPage } from './pages/DailyReviewPage';
import { StatsPage } from './pages/StatsPage';
import { AuctionPage } from './pages/AuctionPage';
import { LimitUpPage } from './pages/LimitUpPage';
import { FlowsPage, LhbPage } from './pages/FlowsPage';
import { PopularityPage } from './pages/PopularityPage';
import { StrategiesPage } from './pages/StrategiesPage';
import { NotesPage } from './pages/NotesPage';
import { ReportsPage } from './pages/ReportsPage';
import { AccountPage } from './pages/AccountPage';
import { AdminPage } from './pages/AdminPage';
import { ResearchHubPage } from './pages/ResearchHubPage';

export type RouteName =
  | 'terminal'
  | 'overview'
  | 'review'
  | 'stats'
  | 'auction'
  | 'limit-up'
  | 'lhb'
  | 'flow'
  | 'popularity'
  | 'strategies'
  | 'notes'
  | 'reports'
  | 'admin'
  | 'account'
  | 'research';

interface NavMeta {
  path: RouteName;
  label: string;
  icon: ReactNode;
}

const ROUTE_ALIASES: Record<string, RouteName> = {
  terminal: 'terminal',
  chart: 'terminal',
  charts: 'terminal',
  kline: 'terminal',
  quotes: 'terminal',
  watchlist: 'terminal',
  overview: 'overview',
  home: 'overview',
  market: 'overview',
  review: 'review',
  'daily-review': 'review',
  stats: 'stats',
  statistics: 'stats',
  auction: 'auction',
  'limit-up': 'limit-up',
  lhb: 'lhb',
  flow: 'flow',
  popularity: 'popularity',
  strategies: 'strategies',
  strategy: 'strategies',
  notes: 'notes',
  note: 'notes',
  reports: 'reports',
  report: 'reports',
  jobs: 'reports',
  admin: 'admin',
  account: 'account',
  security: 'account',
  research: 'research',
  'research-hub': 'research',
};

function parseHash(hash: string): { route: RouteName; query: Record<string, string> } {
  const raw = (hash || '').replace(/^#\/?/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  const first = (pathPart.split('/')[0] || 'terminal').toLowerCase();
  const route = ROUTE_ALIASES[first] || 'terminal';
  const query: Record<string, string> = {};
  try {
    new URLSearchParams(queryPart).forEach((v, k) => {
      query[k] = v;
    });
  } catch {
    // 忽略非法查询串
  }
  return { route, query };
}

function takeFragmentParam(key: 'invite' | 'reset'): string {
  try {
    const hash = window.location.hash || '';
    const match = hash.match(new RegExp(`(?:^#|[?&])${key}=([^&]+)`));
    if (!match) return '';
    const decoded = decodeURIComponent(match[1] || '');
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    return decoded;
  } catch {
    return '';
  }
}

const INITIAL_RESET = takeFragmentParam('reset');
const INITIAL_INVITE = takeFragmentParam('invite');

function sessionFromMe(me: MeResponse): Session {
  return { user: me.user, csrfToken: me.csrfToken, authLevel: me.authLevel };
}

/** 顶部全局指数与大盘情绪实时行情条（44px 紧凑金融风格）。 */
function GlobalTickerBar({
  user,
  onOpenNav,
  onLogout,
  logoutPending,
}: {
  user: User;
  onOpenNav: () => void;
  onLogout: () => void;
  logoutPending: boolean;
}) {
  const toast = useToast();
  const [jumpInput, setJumpInput] = useState('');
  const overviewLive = useLive<MarketEnvelope>(
    (signal) => api<MarketEnvelope>('/api/market/overview', { signal }),
    [],
    { pollMs: 30_000 },
  );

  const shape = useMemo(() => shapeOverview(overviewLive.data?.data), [overviewLive.data]);
  const extras = useMemo(() => extractOverviewExtras(overviewLive.data?.data), [overviewLive.data]);
  const temp = extras.analytics?.cycle.temperature ?? null;

  const submitJump = (e: FormEvent) => {
    e.preventDefault();
    const code = smartNormalizeCode(jumpInput);
    if (!isValidCode(code)) {
      toast('请输入 6 位股票代码（如 600519 或 300750.SZ）', 'warn');
      return;
    }
    setJumpInput('');
    window.location.hash = `#/terminal?code=${encodeURIComponent(code)}`;
  };

  return (
    <header className="sticky top-0 z-30 flex h-11 items-center justify-between gap-3 border-b border-terminal-border bg-terminal-panel px-3">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenNav}
          aria-label="打开导航菜单"
          className="md:hidden rounded p-1 text-terminal-muted hover:bg-terminal-panel-2 hover:text-terminal-text cursor-pointer"
        >
          <Menu size={18} />
        </button>

        {/* 全局三大指数与情绪温度条 */}
        <div className="hidden sm:flex items-center gap-4 overflow-x-auto text-[12px] num whitespace-nowrap">
          {shape.indices.slice(0, 3).map((idx) => (
            <a
              key={idx.code}
              href="#/overview"
              className="inline-flex items-baseline gap-1.5 hover:opacity-90"
            >
              <span className="text-terminal-text-2 font-sans text-[11px]">{idx.name?.replace('指数', '').replace('成指', '') || idx.code}</span>
              <span className={classNames('font-semibold', toneClass(idx.pct))}>{fmtNumber(idx.price, 2)}</span>
              <span className={classNames('text-[11px]', toneClass(idx.pct))}>{fmtPct(idx.pct)}</span>
            </a>
          ))}
          {shape.breadth.limitUp !== null ? (
            <a href="#/overview" className="hidden xl:inline-flex items-center gap-2 border-l border-terminal-border pl-3 text-[11px]">
              <span className="tone-up">涨停 {shape.breadth.limitUp}</span>
              <span className="tone-down">跌停 {shape.breadth.limitDown ?? '—'}</span>
              {temp !== null ? <span className="text-gold">温度 {Math.round(temp)}°</span> : null}
            </a>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        {/* 快捷切股框 */}
        <form onSubmit={submitJump} className="relative">
          <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-terminal-muted" />
          <input
            type="text"
            value={jumpInput}
            onChange={(e) => setJumpInput(e.target.value)}
            placeholder="切股：600519 回车"
            aria-label="快捷切换股票代码"
            className="t-input !py-1 !pl-7 w-36 sm:w-44 text-[12px] num"
          />
        </form>

        <a
          href="#/account"
          className="hidden sm:inline-flex items-center gap-1.5 rounded border border-terminal-border bg-terminal-panel-2 px-2 py-1 text-[11px] text-terminal-text-2 hover:text-terminal-text"
        >
          <span className="flex h-4 w-4 items-center justify-center rounded bg-accent/25 text-[10px] font-bold text-[#7ea4ff]">
            {initialOf(user.name || user.email)}
          </span>
          <span className="max-w-[84px] truncate">{user.name || '成员'}</span>
        </a>

        <button
          type="button"
          onClick={onLogout}
          disabled={logoutPending}
          title="退出登录"
          aria-label="退出登录"
          className="rounded p-1.5 text-terminal-muted hover:bg-terminal-panel-2 hover:text-up cursor-pointer disabled:opacity-45"
        >
          {logoutPending ? <Spinner size={14} /> : <LogOut size={14} />}
        </button>
      </div>
    </header>
  );
}

function AppInner() {
  const toast = useToast();
  const [session, setSession] = useState<Session | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<unknown>(null);
  const [authNotice, setAuthNotice] = useState('');
  const [inviteForAuth, setInviteForAuth] = useState(INITIAL_INVITE);
  const [resetToken, setResetToken] = useState(INITIAL_RESET);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [logoutPending, setLogoutPending] = useState(false);

  const [location, setLocation] = useState(() => parseHash(window.location.hash));

  useEffect(() => {
    const onHash = () => {
      setLocation(parseHash(window.location.hash));
      setMobileNavOpen(false);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const bootstrap = useCallback(async () => {
    setBooting(true);
    setBootError(null);
    try {
      const me = await fetchMe();
      if (me) setSession(sessionFromMe(me));
      else {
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
      const msg = (event as CustomEvent<{ message?: string }>).detail?.message;
      clearCsrfToken();
      setSession(null);
      setAuthNotice(msg || '登录状态已失效，请重新登录');
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
  }, []);

  const refreshMe = useCallback(async () => {
    const me = await fetchMe();
    if (me) setSession(sessionFromMe(me));
    else {
      clearCsrfToken();
      setSession(null);
      setAuthNotice('登录状态已失效，请重新登录');
    }
  }, []);

  const handleAuthenticated = useCallback((auth: AuthResponse) => {
    setCsrfToken(auth.csrfToken);
    setAuthNotice('');
    setInviteForAuth('');
    setSession({ user: auth.user, csrfToken: auth.csrfToken, authLevel: auth.authLevel });
    void fetchMe().then((me) => { if (me) setSession(sessionFromMe(me)); }).catch(() => {});
  }, []);

  const handleLogout = useCallback(async () => {
    if (logoutPending) return;
    setLogoutPending(true);
    try {
      await api('/api/auth/logout', { method: 'POST' });
      clearCsrfToken();
      setSession(null);
      setAuthNotice('你已安全退出');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearCsrfToken();
        setSession(null);
      } else {
        toast(`退出失败：${errorMessage(err)}`, 'error');
      }
    } finally {
      setLogoutPending(false);
    }
  }, [logoutPending, toast]);

  if (booting) {
    return (
      <div className="min-h-screen bg-terminal-bg flex flex-col items-center justify-center gap-3">
        <BrandMark size={38} />
        <div className="flex items-center gap-2 text-[12px] text-terminal-muted">
          <Spinner />正在校验安全会话…
        </div>
      </div>
    );
  }

  if (bootError) {
    return (
      <div className="min-h-screen bg-terminal-bg flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded border border-terminal-border bg-terminal-panel">
          <ErrorBox error={bootError} title="无法连接到 Kline 看盘服务" onRetry={() => void bootstrap()} />
        </div>
      </div>
    );
  }

  if (resetToken) {
    return (
      <ResetPasswordScreen
        token={resetToken}
        onCancel={() => setResetToken('')}
        onDone={() => {
          setResetToken('');
          setSession(null);
          clearCsrfToken();
          setAuthNotice('密码已重置，请使用新密码登录');
        }}
      />
    );
  }

  if (!session) {
    return <AuthScreen initialInvite={inviteForAuth} notice={authNotice} onAuthenticated={handleAuthenticated} />;
  }

  const user = session.user;
  const isAdmin = user.role === 'admin';
  const { route, query } = location;

  const navGroups: Array<{ label: string; items: NavMeta[] }> = [
    {
      label: '盯盘与复盘',
      items: [
        { path: 'terminal', label: '实时看盘', icon: <CandlestickChart size={15} /> },
        { path: 'limit-up', label: '涨停监控', icon: <ChartNoAxesCombined size={15} /> },
        { path: 'popularity', label: '人气榜', icon: <ListOrdered size={15} /> },
        { path: 'flow', label: '资金流向', icon: <Activity size={15} /> },
        { path: 'lhb', label: '龙虎榜', icon: <BarChart3 size={15} /> },
        { path: 'overview', label: '情绪复盘', icon: <Activity size={15} /> },
        { path: 'review', label: '板块复盘', icon: <Flame size={15} /> },
        { path: 'stats', label: '基础统计', icon: <BarChart3 size={15} /> },
        { path: 'auction', label: '竞价筛选', icon: <Filter size={15} /> },
      ],
    },
    {
      label: '策略与研究',
      items: [
        { path: 'strategies', label: '策略实验室', icon: <Cpu size={15} /> },
        { path: 'research', label: '研究工作台', icon: <LineChart size={15} /> },
        { path: 'notes', label: '复盘笔记', icon: <BookOpen size={15} /> },
        { path: 'reports', label: 'AI 研报', icon: <Sparkles size={15} /> },
      ],
    },
    {
      label: '安全与系统',
      items: [
        ...(isAdmin ? [{ path: 'admin' as const, label: '管理后台', icon: <Users size={15} /> }] : []),
        { path: 'account', label: '账户安全', icon: <Shield size={15} /> },
      ],
    },
  ];

  const renderPage = () => {
    switch (route) {
      case 'terminal': return <TerminalPage query={query} />;
      case 'overview': return <ReviewDashboardPage />;
      case 'review': return <DailyReviewPage />;
      case 'stats': return <StatsPage />;
      case 'auction': return <AuctionPage />;
      case 'limit-up': return <LimitUpPage />;
      case 'flow': return <FlowsPage />;
      case 'lhb': return <LhbPage />;
      case 'popularity': return <PopularityPage key={user.id} userId={user.id} />;
      case 'strategies': return <StrategiesPage />;
      case 'research': return <ResearchHubPage />;
      case 'notes': return <NotesPage initialCode={query.code} initialDate={query.date} />;
      case 'reports': return <ReportsPage query={query} />;
      case 'admin': return <AdminPage user={user} />;
      case 'account': return <AccountPage user={user} authLevel={session.authLevel} onRefresh={refreshMe} />;
      default: return <TerminalPage query={query} />;
    }
  };

  return (
    <div className="min-h-screen flex bg-terminal-bg text-terminal-text">
      {/* 移动端遮罩 */}
      {mobileNavOpen ? (
        <div className="fixed inset-0 z-40 bg-black/60 md:hidden" onClick={() => setMobileNavOpen(false)} />
      ) : null}

      {/* 左侧精简导航栏 */}
      <aside
        className={classNames(
          'fixed md:sticky top-0 left-0 z-50 md:z-20 flex h-screen w-[176px] shrink-0 flex-col border-r border-terminal-border bg-terminal-panel transition-transform md:translate-x-0',
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-11 items-center justify-between border-b border-terminal-border px-3">
          <a href="#/terminal" className="flex items-center gap-2">
            <BrandMark size={24} />
            <span className="text-[13px] font-bold tracking-wider text-terminal-text">KLINE</span>
          </a>
          <button type="button" onClick={() => setMobileNavOpen(false)} className="md:hidden text-terminal-muted cursor-pointer" aria-label="关闭导航">
            <X size={16} />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-2 py-2.5 space-y-4" aria-label="主导航">
          {navGroups.map((group) => (
            <div key={group.label}>
              <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-terminal-muted">
                {group.label}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const active = route === item.path;
                  return (
                    <a
                      key={item.path}
                      href={`#/${item.path}`}
                      aria-current={active ? 'page' : undefined}
                      className={classNames(
                        'flex items-center gap-2 rounded px-2.5 py-1.5 text-[12px] font-medium transition-colors',
                        active
                          ? 'bg-accent/18 text-white border border-accent/35'
                          : 'text-terminal-text-2 border border-transparent hover:bg-terminal-panel-2 hover:text-terminal-text',
                      )}
                    >
                      <span className={active ? 'text-[#6d98ff]' : 'text-terminal-muted'}>{item.icon}</span>
                      <span>{item.label}</span>
                    </a>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-terminal-border px-3 py-2 text-[10px] text-terminal-muted flex items-center justify-between">
          <span>红涨绿跌</span>
          <span className="num">CF Workers</span>
        </div>
      </aside>

      {/* 主内容区 */}
      <div className="flex flex-1 min-w-0 flex-col">
        <GlobalTickerBar
          user={user}
          onOpenNav={() => setMobileNavOpen(true)}
          onLogout={() => void handleLogout()}
          logoutPending={logoutPending}
        />

        {user.mfaRequired && route !== 'account' && route !== 'admin' ? (
          <div className="px-4 pt-3">
            <InlineAlert
              tone="warn"
              title="管理员账户需完成双因素验证"
              action={<a href="#/account" className="text-[12px] text-[#7ea4ff] underline">前往绑定</a>}
            >
              请尽快在「账户安全」启用 TOTP 身份验证器，否则无法访问管理后台。
            </InlineAlert>
          </div>
        ) : null}

        <main className="flex-1 min-w-0" id="main-content">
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
