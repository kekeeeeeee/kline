import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, ApiError, errorMessage, setCsrfToken } from './api';
import type { MeResponse } from './types';
import { Button, Field, Icon, Notice } from './ui';

interface AuthResponse {
  ok: boolean;
  user: MeResponse['user'];
  csrfToken: string;
  mfaRequired?: boolean;
  authLevel?: string;
}

type Mode = 'login' | 'register';

export function AuthScreen({
  initialInvite,
  notice,
  onAuthenticated,
}: {
  initialInvite: string;
  notice: string;
  onAuthenticated: (auth: AuthResponse) => void;
}) {
  const [mode, setMode] = useState<Mode>(initialInvite ? 'register' : 'login');
  useEffect(() => {
    if (!initialInvite) return;
    setInvite(initialInvite); setMode('register'); setError('');
  }, [initialInvite]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [invite, setInvite] = useState(initialInvite);
  const [otp, setOtp] = useState('');
  const [needsOtp, setNeedsOtp] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [errorField, setErrorField] = useState<'email' | 'password' | 'name' | 'invite' | 'otp' | ''>('');
  const otpRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (needsOtp) {
      const timer = window.setTimeout(() => otpRef.current?.focus(), 40);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [needsOtp]);

  const switchMode = (next: Mode) => {
    if (pending || next === mode) return;
    setMode(next);
    setError('');
    setInfo('');
    setErrorField('');
    setNeedsOtp(false);
    setOtp('');
  };

  const validate = (): string => {
    setErrorField('');
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      setErrorField('email');
      return '请输入邮箱地址';
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setErrorField('email');
      return '邮箱格式不正确';
    }
    if (mode === 'register') {
      if (!name.trim()) {
        setErrorField('name');
        return '请填写显示名称';
      }
      if (Array.from(name.trim()).length > 60) {
        setErrorField('name');
        return '显示名称不能超过 60 个字符';
      }
      if (!invite.trim()) {
        setErrorField('invite');
        return '注册需要邀请码，请通过邀请链接进入或向管理员索取';
      }
      const passwordBytes = new TextEncoder().encode(password).length;
      if (password.length < 12) {
        setErrorField('password');
        return '密码至少需要 12 个字符';
      }
      if (password.length > 128 || passwordBytes > 512) {
        setErrorField('password');
        return '密码过长，请控制在 128 个字符以内';
      }
    } else {
      if (!password) {
        setErrorField('password');
        return '请输入密码';
      }
      if (needsOtp && !otp.trim()) {
        setErrorField('otp');
        return '请输入身份验证器中的动态码，或使用恢复码';
      }
    }
    return '';
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    setError('');
    setInfo('');
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setPending(true);
    try {
      let result: AuthResponse;
      if (mode === 'login') {
        const body: { email: string; password: string; otp?: string } = {
          email: email.trim().toLowerCase(),
          password,
        };
        if (otp.trim()) body.otp = otp.trim();
        result = await api<AuthResponse>('/api/auth/login', { method: 'POST', body, skipAuthEvent: true });
      } else {
        result = await api<AuthResponse>('/api/auth/register', {
          method: 'POST',
          body: {
            email: email.trim().toLowerCase(),
            password,
            name: name.trim(),
            invite: invite.trim(),
          },
          skipAuthEvent: true,
        });
      }
      setCsrfToken(result.csrfToken);
      setPassword('');
      setOtp('');
      onAuthenticated(result);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 428 || err.code === 'MFA_REQUIRED') {
          setNeedsOtp(true);
          setInfo(err.message || '该账户已启用双因素验证，请输入身份验证器中的 6 位动态码。');
          setError('');
          window.setTimeout(() => otpRef.current?.focus(), 40);
        } else {
          setError(errorMessage(err));
          if (err.code.includes('INVITE')) setErrorField('invite');
          else if (err.status === 401 || err.code === 'INVALID_OTP' || err.code === 'INVALID_CREDENTIALS') setErrorField('password');
        }
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="auth-shell">
      <section className="auth-hero" aria-label="产品介绍">
        <div className="auth-hero-glow" aria-hidden="true" />
        <div className="auth-brand">
          <BrandMark size={38} />
          <div>
            <div className="brand-word">KLINE</div>
            <div className="brand-cn">私有看盘台</div>
          </div>
        </div>

        <div className="auth-hero-content">
          <div className="eyebrow"><span className="eyebrow-line" />PRIVATE A-SHARE TERMINAL</div>
          <h1>把盘面，<br />收进<span>一块屏幕。</span></h1>
          <p className="auth-lead">
            为小团队打造的 A 股私有看盘与复盘工作台。实时数据、技术图表、复盘笔记与研究归档，都在一个安静、克制的深色界面里。
          </p>
          <ul className="auth-feature-list">
            <li>
              <span className="feature-icon"><Icon name="chart" size={18} /></span>
              <span><strong>K 线与分时</strong><small>日 / 周 / 月 K、前复权与后复权、均价与成交量</small></span>
            </li>
            <li>
              <span className="feature-icon"><Icon name="star" size={18} /></span>
              <span><strong>自选与盘面概览</strong><small>指数、涨跌家数与自选报价，一屏快速扫读</small></span>
            </li>
            <li>
              <span className="feature-icon"><Icon name="notes" size={18} /></span>
              <span><strong>复盘与版本保护</strong><small>按交易日记录，冲突可见，误删可恢复</small></span>
            </li>
            <li>
              <span className="feature-icon"><Icon name="sparkles" size={18} /></span>
              <span><strong>研报任务与归档</strong><small>发起研究任务、回看进度，积累历史报告</small></span>
            </li>
          </ul>
        </div>

        <div className="auth-hero-art" aria-hidden="true">
          <svg viewBox="0 0 620 240" preserveAspectRatio="none">
            <defs>
              <linearGradient id="authLine" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#5b8cff" stopOpacity="0" />
                <stop offset="0.45" stopColor="#6b9aff" stopOpacity="0.55" />
                <stop offset="1" stopColor="#77d4ff" stopOpacity="0.05" />
              </linearGradient>
              <linearGradient id="authArea" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#5b8cff" stopOpacity="0.22" />
                <stop offset="1" stopColor="#5b8cff" stopOpacity="0" />
              </linearGradient>
            </defs>
            <g stroke="rgba(148,163,184,.10)" strokeWidth="1">
              <path d="M0 50H620M0 110H620M0 170H620M0 230H620" />
              <path d="M80 0V240M220 0V240M360 0V240M500 0V240" />
            </g>
            <path d="M0 182 C60 174 80 150 132 158 S220 130 266 134 S350 92 404 104 S492 70 540 52 S600 38 620 28 L620 240 L0 240Z" fill="url(#authArea)" />
            <path d="M0 182 C60 174 80 150 132 158 S220 130 266 134 S350 92 404 104 S492 70 540 52 S600 38 620 28" fill="none" stroke="url(#authLine)" strokeWidth="2" />
            <g opacity=".42">
              <line x1="164" y1="170" x2="164" y2="134" stroke="#f25f6b" /><rect x="159" y="142" width="10" height="20" fill="#f25f6b" />
              <line x1="206" y1="168" x2="206" y2="126" stroke="#18c596" /><rect x="201" y="135" width="10" height="22" fill="#18c596" />
              <line x1="248" y1="150" x2="248" y2="112" stroke="#f25f6b" /><rect x="243" y="119" width="10" height="22" fill="#f25f6b" />
              <line x1="290" y1="140" x2="290" y2="98" stroke="#18c596" /><rect x="285" y="106" width="10" height="24" fill="#18c596" />
              <line x1="332" y1="126" x2="332" y2="82" stroke="#f25f6b" /><rect x="327" y="92" width="10" height="23" fill="#f25f6b" />
              <line x1="374" y1="118" x2="374" y2="74" stroke="#18c596" /><rect x="369" y="82" width="10" height="21" fill="#18c596" />
              <line x1="416" y1="104" x2="416" y2="66" stroke="#f25f6b" /><rect x="411" y="73" width="10" height="21" fill="#f25f6b" />
              <line x1="458" y1="94" x2="458" y2="48" stroke="#f25f6b" /><rect x="453" y="58" width="10" height="26" fill="#f25f6b" />
              <line x1="500" y1="80" x2="500" y2="38" stroke="#18c596" /><rect x="495" y="48" width="10" height="21" fill="#18c596" />
            </g>
          </svg>
        </div>

        <div className="auth-hero-footer">
          <span className="secure-dot" />
          仅呈现后端返回的数据，不生成模拟行情 · 邀请制内测
        </div>
      </section>

      <main className="auth-panel">
        <div className="auth-card">
          <div className="auth-mobile-brand">
            <BrandMark size={30} />
            <span className="brand-word">KLINE</span>
            <span className="brand-cn">私有看盘台</span>
          </div>

          <div className="auth-card-head">
            <div className="eyebrow">MEMBERS ONLY</div>
            <h2>{mode === 'login' ? '欢迎回来' : '加入你的看盘台'}</h2>
            <p>{mode === 'login' ? '使用邮箱和密码登录，继续今天的复盘。' : '注册采用邀请制，邀请码仅能使用一次。'}</p>
          </div>

          <div className="auth-tabs" role="tablist" aria-label="登录或注册">
            <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} onClick={() => switchMode('login')}>登录</button>
            <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} onClick={() => switchMode('register')}>
              邀请注册{initialInvite ? <span className="tab-dot" aria-label="已带入邀请码" /> : null}
            </button>
          </div>

          {notice && !error ? <Notice tone="info" title="会话提示">{notice}</Notice> : null}
          {info ? <Notice tone="info">{info}</Notice> : null}
          {error ? <Notice tone="error" title="无法继续"><span>{error}</span></Notice> : null}

          <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
            {mode === 'register' ? (
              <Field label="显示名称" htmlFor="auth-name" error={errorField === 'name' ? ' ' : undefined}>
                <div className="input-wrap">
                  <span className="input-leading"><Icon name="user" size={16} /></span>
                  <input
                    id="auth-name"
                    className={errorField === 'name' ? 'invalid' : ''}
                    value={name}
                    onChange={(event) => { setName(event.target.value); if (errorField === 'name') setErrorField(''); }}
                    placeholder="例如：林舟"
                    autoComplete="name"
                    maxLength={60}
                    disabled={pending}
                  />
                </div>
              </Field>
            ) : null}

            <Field label="邮箱" htmlFor="auth-email" error={errorField === 'email' ? ' ' : undefined}>
              <div className="input-wrap">
                <span className="input-leading"><Icon name="user" size={16} /></span>
                <input
                  id="auth-email"
                  className={errorField === 'email' ? 'invalid' : ''}
                  type="email"
                  value={email}
                  onChange={(event) => { setEmail(event.target.value); if (errorField === 'email') setErrorField(''); }}
                  placeholder="you@example.com"
                  autoComplete="email"
                  inputMode="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={pending}
                />
              </div>
            </Field>

            <Field
              label="密码"
              htmlFor="auth-password"
              error={errorField === 'password' ? ' ' : undefined}
              hint={mode === 'register' ? '至少 12 个字符，建议使用密码管理器生成的随机密码' : undefined}
            >
              <div className="input-wrap">
                <span className="input-leading"><Icon name="lock" size={16} /></span>
                <input
                  id="auth-password"
                  className={errorField === 'password' ? 'invalid' : ''}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => { setPassword(event.target.value); if (errorField === 'password') setErrorField(''); }}
                  placeholder={mode === 'register' ? '至少 12 个字符' : '输入登录密码'}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  maxLength={128}
                  disabled={pending}
                />
                <button
                  type="button"
                  className="input-action"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  tabIndex={-1}
                >
                  <Icon name={showPassword ? 'eyeOff' : 'eye'} size={16} />
                </button>
              </div>
            </Field>

            {mode === 'login' && needsOtp ? (
              <Field label="双因素验证码" htmlFor="auth-otp" error={errorField === 'otp' ? ' ' : undefined} hint="输入身份验证器中的 6 位动态码；无法使用时请输入恢复码">
                <div className="input-wrap">
                  <span className="input-leading"><Icon name="shield" size={16} /></span>
                  <input
                    id="auth-otp"
                    ref={otpRef}
                    className={errorField === 'otp' ? 'invalid' : ''}
                    value={otp}
                    onChange={(event) => { setOtp(event.target.value); if (errorField === 'otp') setErrorField(''); }}
                    placeholder="6 位动态码或恢复码"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={32}
                    disabled={pending}
                  />
                </div>
              </Field>
            ) : null}

            {mode === 'register' ? (
              <Field
                label="邀请码"
                htmlFor="auth-invite"
                error={errorField === 'invite' ? ' ' : undefined}
                hint={initialInvite ? '已从邀请链接自动填入，可直接注册' : '邀请码由管理员在管理后台生成'}
              >
                <div className="input-wrap">
                  <span className="input-leading"><Icon name="key" size={16} /></span>
                  <input
                    id="auth-invite"
                    className={errorField === 'invite' ? 'invalid' : ''}
                    value={invite}
                    onChange={(event) => { setInvite(event.target.value); if (errorField === 'invite') setErrorField(''); }}
                    placeholder="粘贴邀请码"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={300}
                    disabled={pending}
                  />
                </div>
              </Field>
            ) : null}

            <Button type="submit" variant="primary" size="lg" block loading={pending}>
              {pending ? (mode === 'login' ? '正在验证…' : '正在创建账户…') : mode === 'login' ? '进入看盘台' : '创建账户并进入'}
            </Button>
          </form>

          <div className="auth-switch-line">
            {mode === 'login' ? (
              <>还没有账户？<button type="button" className="link-btn" onClick={() => switchMode('register')}>使用邀请码注册</button></>
            ) : (
              <>已有账户？<button type="button" className="link-btn" onClick={() => switchMode('login')}>返回登录</button></>
            )}
          </div>

          <div className="auth-card-foot">
            <Icon name="shield" size={14} />
            <span>会话 Cookie 仅用于身份验证；内容与报告仅供研究参考，不构成投资建议。</span>
          </div>
        </div>
      </main>
    </div>
  );
}

export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <span className="brand-mark" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 40 40" width={size} height={size}>
        <defs>
          <linearGradient id="brandGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#7ba5ff" />
            <stop offset="1" stopColor="#3f74f5" />
          </linearGradient>
        </defs>
        <rect x="1" y="1" width="38" height="38" rx="11" fill="url(#brandGrad)" />
        <rect x="2" y="2" width="36" height="36" rx="10" fill="none" stroke="rgba(255,255,255,.16)" />
        <g stroke="#fff" strokeWidth="2.1" strokeLinecap="round">
          <line x1="13" y1="9" x2="13" y2="28" />
          <line x1="20" y1="7" x2="20" y2="22" />
          <line x1="27" y1="12" x2="27" y2="31" />
        </g>
        <rect x="10" y="14" width="6" height="9" rx="1.3" fill="#fff" />
        <rect x="17" y="10" width="6" height="7" rx="1.3" fill="#fff" fillOpacity=".86" />
        <rect x="24" y="18" width="6" height="8" rx="1.3" fill="#ffd6a3" />
      </svg>
    </span>
  );
}
