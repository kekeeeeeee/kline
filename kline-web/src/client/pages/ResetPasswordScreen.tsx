import { useState } from 'react';
import type { FormEvent } from 'react';
import { Shield } from 'lucide-react';
import { api, errorMessage } from '../api';
import { BrandMark, Btn, InlineAlert } from '../components/TerminalPrimitives';

/** 一次性密码重置界面（/#reset=<token>）。 */
export function ResetPasswordScreen({
  token,
  onDone,
  onCancel,
}: {
  token: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    if (password.length < 12 || password.length > 128) {
      setError('新密码需为 12–128 个字符');
      return;
    }
    if (password !== confirm) {
      setError('两次输入的新密码不一致');
      return;
    }
    setPending(true);
    setError('');
    try {
      await api('/api/auth/reset', { method: 'POST', body: { token, password }, skipAuthEvent: true });
      setPassword('');
      setConfirm('');
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="min-h-screen bg-terminal-bg flex items-center justify-center p-6">
      <main className="w-full max-w-[400px] rounded-md border border-terminal-border bg-terminal-panel p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <BrandMark size={30} />
          <div>
            <div className="text-[14px] font-bold">KLINE · 设置新密码</div>
            <div className="text-[11px] text-terminal-muted">一次性重置链接（30 分钟有效）</div>
          </div>
        </div>

        <p className="text-[12px] text-terminal-text-2">
          保存新密码后旧会话将立即全部注销，原有 TOTP 身份验证器设置保持不变。
        </p>

        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

        <form onSubmit={(e) => void submit(e)} className="space-y-3" noValidate autoComplete="off">
          <label className="flex flex-col gap-1 text-[12px] text-terminal-text-2">
            新密码（至少 12 位）
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="t-input"
              autoComplete="new-password"
              minLength={12}
              maxLength={128}
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-terminal-text-2">
            确认新密码
            <input
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="t-input"
              autoComplete="new-password"
              maxLength={128}
            />
          </label>
          <Btn type="submit" variant="primary" size="md" loading={pending} className="w-full">
            <Shield size={14} />保存新密码
          </Btn>
        </form>

        <div className="text-right">
          <button type="button" onClick={onCancel} className="text-[12px] text-[#7ea4ff] hover:underline cursor-pointer">
            返回登录
          </button>
        </div>
      </main>
    </div>
  );
}
