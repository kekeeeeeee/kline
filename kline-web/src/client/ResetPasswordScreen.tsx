import { useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorMessage } from './api';
import { BrandMark } from './auth';
import { Button, Icon, Notice } from './ui';

/** 一次性重置链接的令牌只从 URL fragment 进入内存，不写日志或持久存储。 */
export function ResetPasswordScreen({ token, onDone, onCancel }: { token: string; onDone: () => void; onCancel: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    if (password.length < 12 || password.length > 128) { setError('新密码需为至少 12 个字符，且不超过 128 个字符'); return; }
    if (password !== confirm) { setError('两次输入的新密码不一致'); return; }
    setPending(true); setError('');
    try {
      await api('/api/auth/reset', { method: 'POST', body: { token, password }, skipAuthEvent: true });
      setPassword(''); setConfirm(''); onDone();
    } catch (err) { setError(errorMessage(err)); }
    finally { setPending(false); }
  };

  return (
    <div className="reset-shell">
      <main className="reset-card" aria-labelledby="reset-title">
        <div className="reset-brand"><BrandMark size={36} /><div><div className="brand-word">KLINE</div><div className="brand-cn">私有看盘台</div></div></div>
        <div className="eyebrow">RESET PASSWORD · 一次性链接</div>
        <h1 id="reset-title">设置新密码</h1>
        <p className="muted">重置链接有效期为签发后 30 分钟，且只能使用一次。保存后旧会话立即失效，原有身份验证器设置保留。</p>
        {error ? <Notice tone="error" title="密码未重置">{error}</Notice> : null}
        <form onSubmit={(event) => void submit(event)} noValidate autoComplete="off">
          <div className="field">
            <label className="field-label" htmlFor="reset-password">新密码</label>
            <input id="reset-password" type="password" value={password} onChange={(event) => { setPassword(event.target.value); if (error) setError(''); }} autoComplete="new-password" minLength={12} maxLength={128} disabled={pending} placeholder="至少 12 个字符" aria-describedby="reset-password-hint" />
            <span id="reset-password-hint" className="muted small">建议使用密码管理器生成的长密码，不强制特殊字符规则。</span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="reset-confirm">确认新密码</label>
            <input id="reset-confirm" type="password" value={confirm} onChange={(event) => { setConfirm(event.target.value); if (error) setError(''); }} autoComplete="new-password" maxLength={128} disabled={pending} placeholder="再次输入新密码" />
          </div>
          <Button type="submit" variant="primary" icon="shield" loading={pending}>保存新密码</Button>
        </form>
        <div className="reset-foot"><span><Icon name="info" size={13} />重置链接失效或已使用时，请联系管理员重新签发。</span><button type="button" className="link-btn" onClick={onCancel} disabled={pending}>返回登录</button></div>
      </main>
    </div>
  );
}
