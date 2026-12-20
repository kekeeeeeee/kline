import { useState } from 'react';
import type { FormEvent } from 'react';
import { KeyRound, LogOut, RefreshCw, ShieldCheck } from 'lucide-react';
import { api, errorMessage } from '../api';
import { initialOf } from '../format';
import type { User } from '../types';
import { Badge, Btn, CopyBtn, InlineAlert, useToast } from '../components/TerminalPrimitives';

/** 账户与安全页（#/account）：TOTP 绑定、恢复码保存、敏感操作重认证、注销全部设备。 */
export function AccountPage({
  user,
  authLevel,
  onRefresh,
}: {
  user: User;
  authLevel?: string | null;
  onRefresh: () => Promise<void> | void;
}) {
  const toast = useToast();
  const [enrollPwd, setEnrollPwd] = useState('');
  const [enrollPending, setEnrollPending] = useState(false);
  const [enrollError, setEnrollError] = useState('');
  const [enrollData, setEnrollData] = useState<{ secret: string; uri: string } | null>(null);
  const [otp, setOtp] = useState('');
  const [confirmPending, setConfirmPending] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  const [reauthPwd, setReauthPwd] = useState('');
  const [reauthOtp, setReauthOtp] = useState('');
  const [reauthPending, setReauthPending] = useState(false);
  const [reauthError, setReauthError] = useState('');
  const [reauthOk, setReauthOk] = useState(false);

  const startEnroll = async (e: FormEvent) => {
    e.preventDefault();
    if (!enrollPwd || enrollPending) return;
    setEnrollError('');
    setEnrollPending(true);
    try {
      const res = await api<{ secret: string; uri: string }>('/api/auth/mfa/enroll', {
        method: 'POST',
        body: { password: enrollPwd },
      });
      setEnrollData(res);
      setEnrollPwd('');
    } catch (err) {
      setEnrollError(errorMessage(err));
    } finally {
      setEnrollPending(false);
    }
  };

  const confirmEnroll = async (e: FormEvent) => {
    e.preventDefault();
    const clean = otp.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(clean) || confirmPending) {
      setEnrollError('请输入 6 位数字动态码');
      return;
    }
    setEnrollError('');
    setConfirmPending(true);
    try {
      const res = await api<{ recoveryCodes: string[] }>('/api/auth/mfa/confirm', {
        method: 'POST',
        body: { otp: clean },
      });
      setRecoveryCodes(res.recoveryCodes);
      setEnrollData(null);
      setOtp('');
      toast('双因素认证已启用，请立即离线保存 8 个恢复码', 'success');
      await onRefresh();
    } catch (err) {
      setEnrollError(errorMessage(err));
    } finally {
      setConfirmPending(false);
    }
  };

  const submitReauth = async (e: FormEvent) => {
    e.preventDefault();
    if (!reauthPwd || reauthPending) return;
    setReauthError('');
    setReauthOk(false);
    setReauthPending(true);
    try {
      await api('/api/auth/reauth', {
        method: 'POST',
        body: { password: reauthPwd, ...(reauthOtp.trim() ? { otp: reauthOtp.trim() } : {}) },
      });
      setReauthPwd('');
      setReauthOtp('');
      setReauthOk(true);
      toast('重新验证成功，10 分钟内可执行查看邀请码、签发重置链接等敏感操作', 'success');
      await onRefresh();
    } catch (err) {
      setReauthError(errorMessage(err));
    } finally {
      setReauthPending(false);
    }
  };

  const logoutAll = async () => {
    try {
      await api('/api/auth/logout-all', { method: 'POST' });
      window.location.reload();
    } catch (err) {
      toast(`操作失败：${errorMessage(err)}`, 'error');
    }
  };

  return (
    <div className="p-4 max-w-[1100px] mx-auto space-y-4">
      {/* 账户资料头 */}
      <div className="rounded border border-terminal-border bg-terminal-panel p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-md bg-accent/20 text-[16px] font-bold text-[#7ea4ff] border border-accent/30">
            {initialOf(user.name || user.email)}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-bold text-terminal-text">{user.name || '未命名'}</h2>
              <Badge tone={user.role === 'admin' ? 'gold' : 'neutral'}>{user.role === 'admin' ? '管理员' : '成员'}</Badge>
              <Badge tone={user.mfaEnabled ? 'down' : 'up'}>{user.mfaEnabled ? 'MFA 已启用' : 'MFA 未启用'}</Badge>
              <Badge tone="neutral">会话：{authLevel === 'full' ? '完整验证' : '密码验证'}</Badge>
            </div>
            <div className="text-[12px] text-terminal-muted mt-0.5">{user.email}</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Btn size="xs" variant="secondary" onClick={() => void onRefresh()}><RefreshCw size={12} />刷新状态</Btn>
          <Btn size="xs" variant="danger" onClick={() => void logoutAll()}><LogOut size={12} />注销全部设备</Btn>
        </div>
      </div>

      {user.role === 'admin' && !user.mfaEnabled ? (
        <InlineAlert tone="warn" title="管理员必须先绑定 TOTP 身份验证器">
          未完成双因素认证前，管理后台的邀请码生成、用户管理与审计日志接口将被服务端拒绝。
        </InlineAlert>
      ) : null}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* TOTP 双因素认证卡片 */}
        <section className="rounded border border-terminal-border bg-terminal-panel p-4 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck size={15} className="text-down" />
            <h3 className="text-[13px] font-semibold text-terminal-text">TOTP 双因素认证（身份验证器）</h3>
          </div>

          {enrollError ? <InlineAlert tone="error">{enrollError}</InlineAlert> : null}

          {recoveryCodes ? (
            <div className="space-y-2 rounded border border-gold/40 bg-gold/10 p-3">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-gold">一次性恢复码（仅展示一次，请离线保存）</span>
                <CopyBtn text={recoveryCodes.join('\n')} label="复制全部" />
              </div>
              <div className="grid grid-cols-2 gap-1.5 num text-[12px]">
                {recoveryCodes.map((c) => (
                  <code key={c} className="rounded bg-terminal-bg px-2 py-1 text-terminal-text">{c}</code>
                ))}
              </div>
            </div>
          ) : null}

          {user.mfaEnabled ? (
            <p className="text-[12px] text-terminal-text-2">
              当前账户已受 RFC-6238 TOTP 动态验证码保护。登录或敏感操作时需输入身份验证器 6 位动态码（或一次性恢复码）。
            </p>
          ) : !enrollData ? (
            <form onSubmit={(e) => void startEnroll(e)} className="space-y-2.5">
              <p className="text-[12px] text-terminal-muted">输入当前登录密码，生成专属 TOTP 密钥并绑定到 Microsoft / Google Authenticator。</p>
              <input
                type="password"
                value={enrollPwd}
                onChange={(e) => setEnrollPwd(e.target.value)}
                placeholder="当前密码"
                className="t-input w-full"
              />
              <Btn type="submit" variant="primary" size="sm" loading={enrollPending}>开始绑定身份验证器</Btn>
            </form>
          ) : (
            <form onSubmit={(e) => void confirmEnroll(e)} className="space-y-3">
              <div className="rounded bg-terminal-bg border border-terminal-border p-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-terminal-muted">
                  <span>手动输入密钥（Base32）</span>
                  <CopyBtn text={enrollData.secret} />
                </div>
                <code className="block num text-[12px] text-gold break-all">{enrollData.secret}</code>
                <div className="flex items-center justify-between text-[11px] text-terminal-muted pt-1">
                  <span>otpauth URI</span>
                  <CopyBtn text={enrollData.uri} label="复制 URI" />
                </div>
              </div>
              <input
                type="text"
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
                placeholder="输入验证器显示的 6 位数字码"
                className="t-input w-full num"
                maxLength={6}
              />
              <div className="flex gap-2">
                <Btn type="submit" variant="primary" size="sm" loading={confirmPending}>确认启用 MFA</Btn>
                <Btn variant="ghost" size="sm" onClick={() => setEnrollData(null)}>取消</Btn>
              </div>
            </form>
          )}
        </section>

        {/* 敏感操作近期重新验证 */}
        <section className="rounded border border-terminal-border bg-terminal-panel p-4 space-y-3">
          <div className="flex items-center gap-2">
            <KeyRound size={15} className="text-gold" />
            <h3 className="text-[13px] font-semibold text-terminal-text">敏感操作身份重认证（10 分钟窗口）</h3>
          </div>
          <p className="text-[12px] text-terminal-muted">
            查看历史活跃邀请码明文、为成员签发一次性密码重置链接前，需通过密码 + TOTP 二次核验。
          </p>
          {reauthError ? <InlineAlert tone="error">{reauthError}</InlineAlert> : null}
          {reauthOk ? <InlineAlert tone="success">重认证已通过，当前会话 10 分钟内可执行高敏管理操作。</InlineAlert> : null}

          <form onSubmit={(e) => void submitReauth(e)} className="space-y-2.5">
            <input
              type="password"
              value={reauthPwd}
              onChange={(e) => setReauthPwd(e.target.value)}
              placeholder="输入当前密码"
              className="t-input w-full"
            />
            {user.mfaEnabled ? (
              <input
                type="text"
                value={reauthOtp}
                onChange={(e) => setReauthOtp(e.target.value)}
                placeholder="6 位 TOTP 动态码"
                className="t-input w-full num"
                maxLength={6}
              />
            ) : null}
            <Btn type="submit" variant="secondary" size="sm" loading={reauthPending} disabled={!user.mfaEnabled}>
              执行身份重认证
            </Btn>
          </form>
        </section>
      </div>
    </div>
  );
}
