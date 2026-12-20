import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { api, ApiError, errorMessage, setCsrfToken } from '../api';
import type { MeResponse } from '../types';
import { BrandMark, Btn, InlineAlert } from '../components/TerminalPrimitives';

export interface AuthResponse {
  ok: boolean;
  user: MeResponse['user'];
  csrfToken: string;
  mfaRequired?: boolean;
  authLevel?: string;
}

/** 邀请制登录与注册入口页。 */
export function AuthScreen({
  initialInvite,
  notice,
  onAuthenticated,
}: {
  initialInvite: string;
  notice: string;
  onAuthenticated: (auth: AuthResponse) => void;
}) {
  const [mode, setMode] = useState<'login' | 'register'>(initialInvite ? 'register' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [invite, setInvite] = useState(initialInvite);
  const [otp, setOtp] = useState('');
  const [needsOtp, setNeedsOtp] = useState(false);
  const [showPwd, setShowPwd] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const otpRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!initialInvite) return;
    setInvite(initialInvite);
    setMode('register');
    setError('');
  }, [initialInvite]);

  const switchMode = (next: 'login' | 'register') => {
    if (pending || next === mode) return;
    setMode(next);
    setError('');
    setInfo('');
    setNeedsOtp(false);
    setOtp('');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setError('');
    setInfo('');

    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('请输入有效的邮箱地址');
      return;
    }
    if (mode === 'register') {
      if (!name.trim()) { setError('请填写显示名称'); return; }
      if (!invite.trim()) { setError('当前为邀请制注册，请输入有效邀请码'); return; }
      if (password.length < 12 || password.length > 128) { setError('密码长度须在 12–128 个字符之间'); return; }
    } else {
      if (!password) { setError('请输入密码'); return; }
      if (needsOtp && !otp.trim()) { setError('请输入 6 位动态验证码或恢复码'); return; }
    }

    setPending(true);
    try {
      let res: AuthResponse;
      if (mode === 'login') {
        res = await api<AuthResponse>('/api/auth/login', {
          method: 'POST',
          body: { email: cleanEmail, password, ...(otp.trim() ? { otp: otp.trim() } : {}) },
          skipAuthEvent: true,
        });
      } else {
        res = await api<AuthResponse>('/api/auth/register', {
          method: 'POST',
          body: { email: cleanEmail, password, name: name.trim(), invite: invite.trim() },
          skipAuthEvent: true,
        });
      }
      setCsrfToken(res.csrfToken);
      setPassword('');
      setOtp('');
      onAuthenticated(res);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 428 || err.code === 'MFA_REQUIRED')) {
        setNeedsOtp(true);
        setInfo(err.message || '该账户已开启双因素认证，请输入 6 位动态码或恢复码。');
        window.setTimeout(() => otpRef.current?.focus(), 40);
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="min-h-screen bg-terminal-bg flex flex-col lg:flex-row">
      {/* 左侧品牌与终端特征 */}
      <div className="hidden lg:flex lg:w-[46%] flex-col justify-between border-r border-terminal-border bg-terminal-panel p-12">
        <div className="flex items-center gap-3">
          <BrandMark size={34} />
          <div>
            <div className="text-[16px] font-bold tracking-wider text-terminal-text">KLINE</div>
            <div className="text-[11px] text-terminal-muted">A 股私有实时看盘与复盘终端</div>
          </div>
        </div>

        <div className="space-y-6 max-w-md">
          <h1 className="text-[30px] font-bold leading-snug text-terminal-text tracking-tight">
            专注盘面细节，<br />
            <span className="tone-up">实时看盘</span> 与 <span className="text-[#6d98ff]">系统复盘</span> 同屏一体。
          </h1>
          <div className="space-y-3 text-[13px] text-terminal-text-2">
            <div className="flex items-start gap-2.5">
              <span className="mt-1 h-1.5 w-1.5 rounded-full bg-up shrink-0" />
              <span>专业 KLineChart 多周期主副图、画线工具与实时五档盘口同屏联动</span>
            </div>
            <div className="flex items-start gap-2.5">
              <span className="mt-1 h-1.5 w-1.5 rounded-full bg-gold shrink-0" />
              <span>情绪周期八阶段、涨停题材梯队、集合竞价核验与个人复盘速记</span>
            </div>
            <div className="flex items-start gap-2.5">
              <span className="mt-1 h-1.5 w-1.5 rounded-full bg-down shrink-0" />
              <span>邀请码准入、TOTP 双因素认证、全链路会话与数据按用户强隔离</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4 text-[11px] text-terminal-muted">
          <span className="inline-flex items-center gap-1"><ShieldCheck size={13} className="text-down" />仅限受邀成员访问</span>
          <span>红涨绿跌 · 严禁造假行情</span>
        </div>
      </div>

      {/* 右侧表单 */}
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-[400px] space-y-5">
          <div className="flex lg:hidden items-center gap-2.5 mb-2">
            <BrandMark size={30} />
            <div>
              <div className="text-[15px] font-bold tracking-wider">KLINE</div>
              <div className="text-[11px] text-terminal-muted">A 股私有看盘与复盘终端</div>
            </div>
          </div>

          <div className="rounded-md border border-terminal-border bg-terminal-panel p-6 space-y-4">
            <div className="grid grid-cols-2 rounded border border-terminal-border bg-terminal-bg p-0.5 text-[12px]">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`rounded-xs py-1.5 font-medium cursor-pointer transition-colors ${mode === 'login' ? 'bg-terminal-panel-2 text-terminal-text' : 'text-terminal-muted hover:text-terminal-text'}`}
              >
                成员登录
              </button>
              <button
                type="button"
                onClick={() => switchMode('register')}
                className={`rounded-xs py-1.5 font-medium cursor-pointer transition-colors ${mode === 'register' ? 'bg-terminal-panel-2 text-terminal-text' : 'text-terminal-muted hover:text-terminal-text'}`}
              >
                邀请码注册
              </button>
            </div>

            {notice ? <InlineAlert tone="info">{notice}</InlineAlert> : null}
            {info ? <InlineAlert tone="info">{info}</InlineAlert> : null}
            {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

            <form onSubmit={(e) => void submit(e)} className="space-y-3" noValidate>
              {mode === 'register' ? (
                <>
                  <label className="flex flex-col gap-1 text-[12px] text-terminal-text-2">
                    <span className="inline-flex items-center gap-1"><KeyRound size={12} className="text-gold" />邀请码</span>
                    <input
                      type="text"
                      value={invite}
                      onChange={(e) => setInvite(e.target.value)}
                      placeholder="粘贴管理员发放的一次性邀请码"
                      className="t-input num"
                      autoComplete="off"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-[12px] text-terminal-text-2">
                    显示名称
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="你的昵称或姓名"
                      className="t-input"
                      maxLength={60}
                    />
                  </label>
                </>
              ) : null}

              <label className="flex flex-col gap-1 text-[12px] text-terminal-text-2">
                邮箱
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="t-input"
                  autoComplete="username"
                />
              </label>

              <label className="flex flex-col gap-1 text-[12px] text-terminal-text-2">
                <span className="inline-flex items-center justify-between">
                  <span className="inline-flex items-center gap-1"><Lock size={12} />密码</span>
                  {mode === 'register' ? <span className="text-[11px] text-terminal-muted">至少 12 位</span> : null}
                </span>
                <div className="relative">
                  <input
                    type={showPwd ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'register' ? '至少 12 个字符的强口令' : '输入账户密码'}
                    className="t-input w-full !pr-9"
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  />
                  <button
                    type="button"
                    aria-label={showPwd ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowPwd((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-terminal-muted hover:text-terminal-text cursor-pointer"
                  >
                    {showPwd ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </label>

              {mode === 'login' && needsOtp ? (
                <label className="flex flex-col gap-1 text-[12px] text-terminal-text-2">
                  动态验证码 / 恢复码
                  <input
                    ref={otpRef}
                    type="text"
                    value={otp}
                    onChange={(e) => setOtp(e.target.value)}
                    placeholder="6 位 TOTP 数字码或 20 位恢复码"
                    className="t-input num"
                    autoComplete="one-time-code"
                  />
                </label>
              ) : null}

              <Btn type="submit" variant="primary" size="md" loading={pending} className="w-full mt-2">
                {mode === 'login' ? (needsOtp ? '验证并登录' : '登录看盘台') : '验证邀请码并创建账户'}
              </Btn>
            </form>
          </div>

          <p className="text-center text-[11px] text-terminal-muted">
            无公开注册入口；如需重置密码请联系管理员签发一次性重置链接。
          </p>
        </div>
      </main>
    </div>
  );
}
