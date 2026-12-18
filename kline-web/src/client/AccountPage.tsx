import { useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorMessage } from './api';
import { classNames, initialOf } from './format';
import type { User } from './types';
import { Button, CopyButton, Icon, Notice, useToast } from './ui';

function roleLabel(role: string): string {
  if (role === 'admin') return '管理员';
  if (role === 'member') return '成员';
  return role || '成员';
}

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
  const [refreshing, setRefreshing] = useState(false);

  // MFA enrollment state.
  const [enrollPassword, setEnrollPassword] = useState('');
  const [enrollPending, setEnrollPending] = useState(false);
  const [enrollError, setEnrollError] = useState('');
  const [enrollData, setEnrollData] = useState<{ secret: string; uri: string } | null>(null);
  const [otp, setOtp] = useState('');
  const [confirmPending, setConfirmPending] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  // Re-authentication state.
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthOtp, setReauthOtp] = useState('');
  const [reauthPending, setReauthPending] = useState(false);
  const [reauthError, setReauthError] = useState('');
  const [reauthNotice, setReauthNotice] = useState('');

  const refreshSession = async (successMessage: string) => {
    try {
      await onRefresh();
      toast(successMessage, 'success');
    } catch (err) {
      toast(`操作已提交，但刷新账户状态失败：${errorMessage(err)}`, 'warn');
    }
  };

  const refreshProfile = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
      toast('账户状态已刷新', 'success');
    } catch (err) {
      toast(`刷新失败：${errorMessage(err)}`, 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const enroll = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (enrollPending) return;
    setEnrollError('');
    if (!enrollPassword) {
      setEnrollError('请输入当前密码以确认身份');
      return;
    }
    setEnrollPending(true);
    try {
      const res = await api<{ secret?: string; uri?: string }>('/api/auth/mfa/enroll', { method: 'POST', body: { password: enrollPassword } });
      if (!res?.secret || !res?.uri) throw new Error('绑定响应缺少密钥或 URI，无法继续');
      setEnrollData({ secret: res.secret, uri: res.uri });
      setEnrollPassword('');
      setOtp('');
      setConfirmError('');
    } catch (err) {
      setEnrollError(errorMessage(err));
    } finally {
      setEnrollPending(false);
    }
  };

  const confirm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (confirmPending) return;
    setConfirmError('');
    const code = otp.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) {
      setConfirmError('请输入身份验证器当前显示的 6 位数字动态码');
      return;
    }
    setConfirmPending(true);
    try {
      const res = await api<{ ok?: boolean; recoveryCodes?: string[] }>('/api/auth/mfa/confirm', { method: 'POST', body: { otp: code } });
      if (!Array.isArray(res?.recoveryCodes) || res.recoveryCodes.length === 0) {
        throw new Error('确认响应未返回恢复码；请刷新账户状态核对是否已启用双因素验证');
      }
      setRecoveryCodes(res.recoveryCodes);
      setEnrollData(null);
      setOtp('');
      setConfirmError('');
      await refreshSession('双因素验证已启用，请保存恢复码');
    } catch (err) {
      setConfirmError(errorMessage(err));
    } finally {
      setConfirmPending(false);
    }
  };

  const reauth = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (reauthPending) return;
    setReauthError('');
    setReauthNotice('');
    if (!reauthPassword) {
      setReauthError('请输入当前密码');
      return;
    }
    if (user.mfaEnabled && !reauthOtp.trim()) {
      setReauthError('请输入身份验证器动态码');
      return;
    }
    setReauthPending(true);
    try {
      const body: { password: string; otp?: string } = { password: reauthPassword };
      if (reauthOtp.trim()) body.otp = reauthOtp.trim();
      await api<{ ok?: boolean }>('/api/auth/reauth', { method: 'POST', body });
      setReauthPassword('');
      setReauthOtp('');
      setReauthNotice('身份验证成功。现在可以执行需要近期重新验证的敏感操作，有效期由后端会话决定。');
      toast('重新验证成功', 'success');
      try {
        await onRefresh();
      } catch {
        // The re-auth itself succeeded; session-level details may refresh on the next page load.
      }
    } catch (err) {
      setReauthError(errorMessage(err));
    } finally {
      setReauthPending(false);
    }
  };

  const adminNeedsMfa = user.role === 'admin' && !user.mfaEnabled;
  const authLevelLabel = authLevel === 'full' ? '完整验证' : authLevel === 'password' ? '密码验证' : authLevel || '由后端会话决定';

  return (
    <div className="page-body">
      <div className="page-toolbar">
        <div className="page-toolbar-copy">
          <span className="muted small">查看账户资料、启用双因素验证，或在执行敏感操作前重新验证身份。</span>
        </div>
        <div className="page-toolbar-actions">
          <Button icon="refresh" size="sm" loading={refreshing} onClick={() => void refreshProfile()}>刷新账户状态</Button>
        </div>
      </div>

      {adminNeedsMfa ? (
        <Notice tone="warn" title="管理员账户需要启用双因素验证">
          请先在下方完成身份验证器绑定；未启用前，部分管理操作与敏感操作可能被后端拒绝。
        </Notice>
      ) : null}

      <div className="account-layout">
        <div className="account-col">
          <section className="card profile-card" aria-labelledby="profile-title">
            <div className="profile-banner" aria-hidden="true" />
            <div className="profile-main">
              <div className="avatar avatar-lg" aria-hidden="true">{initialOf(user.name || user.email, 'K')}</div>
              <div className="profile-id">
                <h2 id="profile-title">{user.name || '未填写名称'}</h2>
                <p>{user.email}</p>
                <div className="profile-pills">
                  <span className={classNames('pill', user.role === 'admin' ? 'pill-gold' : 'pill-neutral')}>
                    <span className="pill-dot" />{roleLabel(user.role)}
                  </span>
                  <span className={classNames('pill', user.mfaEnabled ? 'pill-up' : 'pill-warn')}>
                    <span className="pill-dot" />{user.mfaEnabled ? '双因素已启用' : '未启用双因素'}
                  </span>
                </div>
              </div>
            </div>
            <dl className="profile-facts">
              <div><dt>用户 ID</dt><dd className="mono-id" title={user.id}>{user.id}</dd></div>
              <div><dt>当前会话级别</dt><dd>{authLevelLabel}</dd></div>
              <div><dt>登录方式</dt><dd>邮箱 + 密码{user.mfaEnabled ? ' + 动态码' : ''}</dd></div>
            </dl>
            {user.mfaRequired ? (
              <Notice tone="warn">后端标记此账户需要完成双因素验证后才具备完整会话权限。</Notice>
            ) : null}
          </section>

          <section className="card security-tips" aria-labelledby="security-tips-title">
            <div className="card-head">
              <div>
                <div className="eyebrow">SECURITY</div>
                <h2 className="card-title" id="security-tips-title">安全提示</h2>
              </div>
            </div>
            <ul className="tips-list">
              <li><Icon name="shield" size={15} /><span>使用至少 12 个字符的独立密码，不要与其他网站共用。</span></li>
              <li><Icon name="lock" size={15} /><span>恢复码只在绑定成功时显示一次，请离线保存，不要发送给任何人。</span></li>
              <li><Icon name="key" size={15} /><span>邀请码只能使用一次；管理员创建后请通过可信渠道发送。</span></li>
              <li><Icon name="clock" size={15} /><span>敏感操作可能要求近期重新验证身份，有效期由后端控制。</span></li>
            </ul>
          </section>
        </div>

        <div className="account-col">
          <section className="card mfa-card" aria-labelledby="mfa-title">
            <div className="card-head">
              <div>
                <div className="eyebrow">TWO-FACTOR AUTHENTICATION</div>
                <h2 className="card-title" id="mfa-title">双因素验证</h2>
              </div>
              <span className={classNames('pill', user.mfaEnabled ? 'pill-up' : 'pill-neutral')}>
                <span className="pill-dot" />{user.mfaEnabled ? '已启用' : '未启用'}
              </span>
            </div>

            {recoveryCodes ? (
              <div className="recovery-panel">
                <div className="recovery-head">
                  <div>
                    <h3><Icon name="alert" size={17} />请立即保存恢复码</h3>
                    <p>这些恢复码仅显示这一次。每个恢复码只能使用一次，可用于在无法使用身份验证器时登录。</p>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => setRecoveryCodes(null)}>我已保存，隐藏</Button>
                </div>
                <div className="recovery-grid">
                  {recoveryCodes.map((code) => <code key={code}>{code}</code>)}
                </div>
                <div className="recovery-actions">
                  <CopyButton text={recoveryCodes.join('\n')} label="复制全部恢复码" size="md" variant="secondary" />
                </div>
              </div>
            ) : null}

            {user.mfaEnabled ? (
              <div className="mfa-enabled-box">
                <div className="status-illustration"><Icon name="shield" size={28} /></div>
                <div>
                  <h3>账户已受双因素验证保护</h3>
                  <p>登录时除了邮箱和密码，还需要输入身份验证器生成的动态码或恢复码。</p>
                  <p className="muted small">如需更换身份验证器或重新生成恢复码，请按照后端管理流程处理。</p>
                </div>
              </div>
            ) : enrollData ? (
              <div className="mfa-setup">
                <div className="mfa-step">
                  <div className="mfa-step-num">1</div>
                  <div className="mfa-step-main">
                    <h3>在身份验证器中添加账户</h3>
                    <p>打开你信任的身份验证器（如 1Password、Microsoft Authenticator、Google Authenticator），选择手动输入密钥。</p>
                    <div className="mfa-secret-row">
                      <div className="mfa-secret-box">
                        <span className="mfa-secret-label">设置密钥</span>
                        <code className="mfa-secret">{enrollData.secret}</code>
                      </div>
                      <CopyButton text={enrollData.secret} label="复制密钥" size="sm" variant="secondary" />
                    </div>
                    <details className="mfa-uri-details">
                      <summary>使用 URI（otpauth://）手动配置</summary>
                      <div className="mfa-uri-row">
                        <code className="mfa-uri">{enrollData.uri}</code>
                        <CopyButton text={enrollData.uri} label="复制 URI" size="sm" />
                      </div>
                    </details>
                    <p className="muted small">类型：基于时间（TOTP）· 6 位数字 · 30 秒刷新。密钥仅用于本次绑定，请勿分享。</p>
                  </div>
                </div>

                <div className="mfa-step">
                  <div className="mfa-step-num">2</div>
                  <div className="mfa-step-main">
                    <h3>输入动态码完成绑定</h3>
                    <form className="mfa-confirm-form" onSubmit={(event) => void confirm(event)} noValidate>
                      <label htmlFor="mfa-otp" className="sr-only">6 位动态码</label>
                      <input
                        id="mfa-otp"
                        value={otp}
                        onChange={(event) => { setOtp(event.target.value.replace(/[^\d]/g, '').slice(0, 6)); if (confirmError) setConfirmError(''); }}
                        placeholder="6 位动态码"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        disabled={confirmPending}
                        aria-invalid={Boolean(confirmError)}
                        className="mfa-otp-input"
                      />
                      <Button type="submit" variant="primary" icon="check" loading={confirmPending}>确认并启用</Button>
                    </form>
                    {confirmError ? <div className="form-error-line" role="alert"><Icon name="alert" size={14} />{confirmError}</div> : null}
                  </div>
                </div>
              </div>
            ) : (
              <div className="mfa-enroll">
                <div className="mfa-intro">
                  <div className="status-illustration"><Icon name="lock" size={26} /></div>
                  <div>
                    <h3>为账户增加一道动态码保护</h3>
                    <p>启用后，登录时需额外输入身份验证器生成的动态码。需要先验证当前密码。</p>
                  </div>
                </div>
                <form className="mfa-enroll-form" onSubmit={(event) => void enroll(event)} noValidate>
                  <div className="field">
                    <label className="field-label" htmlFor="mfa-password">当前密码</label>
                    <input
                      id="mfa-password"
                      type="password"
                      value={enrollPassword}
                      onChange={(event) => { setEnrollPassword(event.target.value); if (enrollError) setEnrollError(''); }}
                      placeholder="输入当前登录密码"
                      autoComplete="current-password"
                      disabled={enrollPending}
                      aria-invalid={Boolean(enrollError)}
                    />
                  </div>
                  <Button type="submit" variant="primary" icon="shield" loading={enrollPending}>开始绑定身份验证器</Button>
                </form>
                {enrollError ? <div className="form-error-line" role="alert"><Icon name="alert" size={14} />{enrollError}</div> : null}
                {adminNeedsMfa ? <p className="muted small">管理员账户需要启用双因素验证后才能使用全部管理功能。</p> : null}
              </div>
            )}
          </section>

          <section className="card reauth-card" aria-labelledby="reauth-title">
            <div className="card-head">
              <div>
                <div className="eyebrow">RE-AUTHENTICATE</div>
                <h2 className="card-title" id="reauth-title">重新验证身份</h2>
              </div>
              <span className={classNames('pill', authLevel === 'full' ? 'pill-up' : 'pill-neutral')}>
                <span className="pill-dot" />{authLevelLabel}
              </span>
            </div>
            <p className="muted small reauth-desc">查看邀请码、停用用户等敏感操作可能要求近期重新验证。这里不会退出登录，只会提升当前会话的验证级别。</p>
            {reauthNotice ? <Notice tone="success">{reauthNotice}</Notice> : null}
            {reauthError ? <Notice tone="error" title="重新验证失败">{reauthError}</Notice> : null}
            <form className="reauth-form" onSubmit={(event) => void reauth(event)} noValidate>
              <div className="field">
                <label className="field-label" htmlFor="reauth-password">当前密码</label>
                <input
                  id="reauth-password"
                  type="password"
                  value={reauthPassword}
                  onChange={(event) => { setReauthPassword(event.target.value); if (reauthError) setReauthError(''); }}
                  placeholder="输入当前登录密码"
                  autoComplete="current-password"
                  disabled={reauthPending}
                />
              </div>
              {user.mfaEnabled ? (
                <div className="field">
                  <label className="field-label" htmlFor="reauth-otp">双因素验证码</label>
                  <input
                    id="reauth-otp"
                    value={reauthOtp}
                    onChange={(event) => { setReauthOtp(event.target.value); if (reauthError) setReauthError(''); }}
                    placeholder="6 位动态码"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={8}
                    disabled={reauthPending}
                  />
                </div>
              ) : null}
              <Button type="submit" variant="secondary" icon="shield" loading={reauthPending}>重新验证</Button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
