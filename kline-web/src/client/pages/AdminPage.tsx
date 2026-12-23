import { useState } from 'react';
import type { FormEvent } from 'react';
import { Eye, KeyRound, Plus, RefreshCw, ShieldAlert, Trash2, Users } from 'lucide-react';
import { api, errorMessage } from '../api';
import { useLive } from '../hooks';
import { classNames, fmtFullDateTime } from '../format';
import type { AdminUser, AuditEvent, Invite, User } from '../types';
import {
  Badge,
  Btn,
  ConfirmModal,
  CopyBtn,
  EmptyBox,
  ErrorBox,
  InlineAlert,
  Spinner,
  useToast,
} from '../components/TerminalPrimitives';

import type { Health } from '../../shared/health';
type Tab = 'invites' | 'users' | 'audit' | 'sources';
type Sources = { items: { id: string; health: Health | null }[] };

const AUDIT_LABELS: Record<string, string> = {
  'auth.login': '登录',
  'auth.login.mfa': '双因素登录',
  'auth.register': '邀请注册',
  'auth.logout': '退出登录',
  'auth.logout_all': '注销全部会话',
  'auth.reauth': '重新验证身份',
  'auth.mfa.enable': '启用 MFA',
  'auth.password.reset': '重置密码',
  'admin.bootstrap': '初始化管理员',
  'invite.create': '生成邀请码',
  'invite.consume': '消费邀请码',
  'invite.revoke': '撤销邀请码',
  'invite.reveal': '查看邀请码',
  'user.disable': '停用用户',
  'user.enable': '启用用户',
  'user.reset.issue': '签发重置链接',
  'report.import': '导入报告',
  'job.create': '发起研报任务',
};

function inviteBadge(status: string): { label: string; tone: 'up' | 'gold' | 'neutral' } {
  if (status === 'active') return { label: '有效', tone: 'up' };
  if (status === 'expired') return { label: '已过期', tone: 'gold' };
  if (status === 'used') return { label: '已使用', tone: 'neutral' };
  if (status === 'revoked') return { label: '已撤销', tone: 'neutral' };
  return { label: status, tone: 'neutral' };
}

/** 管理后台（#/admin）：邀请码生成/查看/发放/撤销、成员启停与重置链接签发、安全审计日志。 */
export function AdminPage({ user }: { user: User }) {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('invites');
  const sources = useLive<Sources>(signal => api<Sources>('/api/admin/data-sources', { signal }), [tab],
    { enabled: tab === 'sources' && user.role === 'admin' && user.mfaEnabled });

  // 邀请码状态
  const [days, setDays] = useState('7');
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState<{ code: string; link: string } | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<Invite | null>(null);
  const [actionError, setActionError] = useState('');

  // 重置链接状态
  const [resetIssued, setResetIssued] = useState<{ email: string; link: string } | null>(null);

  const invitesLive = useLive<{ items: Invite[] }>(
    (signal) => api<{ items: Invite[] }>('/api/admin/invites', { signal }),
    [tab],
    { enabled: tab === 'invites' && user.role === 'admin' && user.mfaEnabled },
  );
  const usersLive = useLive<{ items: AdminUser[] }>(
    (signal) => api<{ items: AdminUser[] }>('/api/admin/users', { signal }),
    [tab],
    { enabled: tab === 'users' && user.role === 'admin' && user.mfaEnabled },
  );
  const auditLive = useLive<{ items: AuditEvent[] }>(
    (signal) => api<{ items: AuditEvent[] }>('/api/admin/audit', { signal }),
    [tab],
    { enabled: tab === 'audit' && user.role === 'admin' && user.mfaEnabled },
  );

  if (user.role !== 'admin') {
    return (
      <div className="p-4">
        <InlineAlert tone="error" title="无权访问管理后台">此页面仅限管理员账户访问。</InlineAlert>
      </div>
    );
  }

  if (!user.mfaEnabled) {
    return (
      <div className="p-4 max-w-2xl">
        <InlineAlert
          tone="warn"
          title="请先绑定 TOTP 身份验证器"
          action={<a href="#/account" className="text-[12px] text-[#7ea4ff] underline">前往账户安全</a>}
        >
          为保障邀请码与成员权限安全，管理员必须先启用双因素认证后才能进入管理后台。
        </InlineAlert>
      </div>
    );
  }

  const createInvite = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setActionError('');
    const d = Number(days);
    if (!Number.isInteger(d) || d < 1 || d > 30) {
      setActionError('有效期需为 1–30 天之间的整数');
      return;
    }
    setCreating(true);
    try {
      const res = await api<{ code: string; link: string }>('/api/admin/invites', {
        method: 'POST',
        body: { days: d, ...(note.trim() ? { note: note.trim() } : {}) },
      });
      setRevealed({ code: res.code, link: res.link });
      setNote('');
      toast('邀请码已生成，请复制发放链接', 'success');
      invitesLive.refresh();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const revealInvite = async (inv: Invite) => {
    setActionError('');
    try {
      const res = await api<{ code: string; link: string }>(`/api/admin/invites/${encodeURIComponent(inv.id)}/reveal`);
      setRevealed(res);
    } catch (err) {
      setActionError(errorMessage(err));
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    try {
      await api(`/api/admin/invites/${encodeURIComponent(revokeTarget.id)}/revoke`, { method: 'POST' });
      setRevokeTarget(null);
      setRevealed(null);
      toast('邀请码已撤销', 'success');
      invitesLive.refresh();
    } catch (err) {
      setActionError(errorMessage(err));
    }
  };

  const toggleUserStatus = async (u: AdminUser) => {
    setActionError('');
    const disabled = u.status === 'active';
    try {
      await api(`/api/admin/users/${encodeURIComponent(u.id)}/status`, { method: 'POST', body: { disabled } });
      toast(disabled ? `已停用 ${u.email}` : `已重新启用 ${u.email}`, 'success');
      usersLive.refresh();
    } catch (err) {
      setActionError(errorMessage(err));
    }
  };

  const issueReset = async (u: AdminUser) => {
    setActionError('');
    try {
      const res = await api<{ link: string }>(`/api/admin/users/${encodeURIComponent(u.id)}/reset`, { method: 'POST', body: {} });
      setResetIssued({ email: u.email, link: res.link });
      toast(`已为 ${u.email} 签发一次性密码重置链接`, 'success');
    } catch (err) {
      setActionError(errorMessage(err));
    }
  };

  return (
    <div className="p-4 max-w-[1400px] mx-auto space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users size={15} className="text-gold" />
          <h2 className="text-[14px] font-semibold text-terminal-text">安全管理后台</h2>
          <div className="ml-2 flex items-center rounded border border-terminal-border bg-terminal-panel p-0.5 text-[12px]">
            {(
              [
                { id: 'invites', label: '邀请码发放' },
                { id: 'users', label: '成员管理' },
                { id: 'audit', label: '安全审计日志' },
                { id: 'sources', label: '数据源健康' },
              ] as Array<{ id: Tab; label: string }>
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => { setTab(item.id); setActionError(''); }}
                className={classNames(
                  'rounded-xs px-3 py-1 cursor-pointer transition-colors',
                  tab === item.id ? 'bg-accent text-white font-medium' : 'text-terminal-text-2 hover:text-terminal-text',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <Btn
          size="xs"
          variant="secondary"
          onClick={() => {
            if (tab === 'invites') invitesLive.refresh();
            if (tab === 'users') usersLive.refresh();
            if (tab === 'audit') auditLive.refresh();
            if (tab === 'sources') sources.refresh();
          }}
        >
          <RefreshCw size={12} />刷新
        </Btn>
      </div>

      {tab === 'sources' && <section className="space-y-2 text-xs">
        <p>最近 24 个小时桶 · 仅统计实际回源，不计缓存命中。zt 涨停 / zb 炸板 / dt 跌停 / prevZt 昨日涨停。</p>
        {!!sources.error && <InlineAlert tone="error">无法读取来源监控</InlineAlert>}
        {sources.loading && <span>正在读取…</span>}
        {sources.data?.items.map(({ id, health }) => {
          const requests = health?.hours.reduce((sum, item) => sum + item.requests, 0) ?? 0;
          return <details className="rounded border border-terminal-border bg-terminal-panel p-3" key={id}>
            <summary className="cursor-pointer">{id} · {health && requests ?
              '成功率 ' + (100 * health.hours.reduce((sum, item) => sum + item.success, 0) / requests).toFixed(1) + '% · 平均 ' +
              Math.round(health.hours.reduce((sum, item) => sum + item.ms, 0) / requests) + ' ms · ' + requests + ' 次' : '暂无样本'}
              <span className="text-gold"> {health?.reason}</span></summary>
            {health && <div className="mt-2 break-words">最近成功：{health.lastOk ? new Date(health.lastOk).toLocaleString() : '—'} · 最近失败：{health.lastError ? new Date(health.lastError).toLocaleString() : '—'} · 原始条数：{health.count ?? '—'}
              <p>最近字段变化：{health.changes.join('、') || '—'}</p><p>字段：{health.fields.join('、') || '—'}</p></div>}
          </details>;
        })}
      </section>}
      {actionError ? (
        <InlineAlert
          tone="error"
          title="操作被服务端拒绝"
          action={actionError.includes('重新验证') ? <a href="#/account" className="text-[12px] text-[#7ea4ff] underline">去重认证</a> : undefined}
        >
          {actionError}
        </InlineAlert>
      ) : null}

      {/* ==================== Tab 1: 邀请码管理 ==================== */}
      {tab === 'invites' ? (
        <div className="space-y-3">
          <form onSubmit={(e) => void createInvite(e)} className="rounded border border-terminal-border bg-terminal-panel p-3.5 flex flex-wrap items-end gap-2.5">
            <label className="flex flex-col gap-1 text-[11px] text-terminal-muted">
              有效期（1–30 天）
              <input type="number" min={1} max={30} value={days} onChange={(e) => setDays(e.target.value)} className="t-input !py-1 w-24 num" />
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-terminal-muted flex-1 min-w-[200px]">
              发放对象备注（可选）
              <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：发给老王测试" className="t-input !py-1" maxLength={100} />
            </label>
            <Btn type="submit" variant="primary" size="sm" loading={creating}>
              <Plus size={12} />生成一次性邀请码
            </Btn>
          </form>

          {revealed ? (
            <div className="rounded border border-down/40 bg-down/10 p-3.5 space-y-2 text-[12px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#4cd4b8]">邀请码与直达注册链接（一次性有效）</span>
                <button type="button" onClick={() => setRevealed(null)} className="text-[11px] text-terminal-muted hover:text-terminal-text cursor-pointer">收起</button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 rounded bg-terminal-bg px-2.5 py-1.5 num text-[12px] text-terminal-text break-all">{revealed.link}</code>
                <CopyBtn text={revealed.link} label="复制邀请链接" />
                <CopyBtn text={revealed.code} label="仅复制邀请码" />
              </div>
            </div>
          ) : null}

          <div className="rounded border border-terminal-border bg-terminal-panel overflow-x-auto">
            {invitesLive.loading && !invitesLive.data ? (
              <div className="flex justify-center py-10"><Spinner /></div>
            ) : invitesLive.error ? (
              <ErrorBox error={invitesLive.error} onRetry={invitesLive.refresh} />
            ) : (invitesLive.data?.items.length ?? 0) === 0 ? (
              <EmptyBox title="暂无邀请码记录" />
            ) : (
              <table className="w-full border-collapse text-[12px]">
                <thead className="bg-terminal-panel-2 border-b border-terminal-border text-terminal-muted">
                  <tr>
                    <th className="px-3 py-2 text-left">状态</th>
                    <th className="px-3 py-2 text-left">备注</th>
                    <th className="px-3 py-2 text-left">创建时间</th>
                    <th className="px-3 py-2 text-left">过期时间</th>
                    <th className="px-3 py-2 text-left">使用时间</th>
                    <th className="px-3 py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-terminal-border/60">
                  {invitesLive.data!.items.map((inv) => {
                    const st = inviteBadge(inv.status);
                    return (
                      <tr key={inv.id} className="hover:bg-terminal-panel-2/50">
                        <td className="px-3 py-2"><Badge tone={st.tone}>{st.label}</Badge></td>
                        <td className="px-3 py-2 text-terminal-text">{inv.note || '—'}</td>
                        <td className="px-3 py-2 num text-terminal-text-2">{fmtFullDateTime(inv.createdAt)}</td>
                        <td className="px-3 py-2 num text-terminal-text-2">{fmtFullDateTime(inv.expiresAt)}</td>
                        <td className="px-3 py-2 num text-terminal-muted">{inv.usedAt ? fmtFullDateTime(inv.usedAt) : '—'}</td>
                        <td className="px-3 py-2 text-right">
                          {inv.status === 'active' ? (
                            <div className="inline-flex items-center gap-1.5">
                              <Btn size="xs" variant="secondary" onClick={() => void revealInvite(inv)}><Eye size={11} />查看</Btn>
                              <Btn size="xs" variant="danger" onClick={() => setRevokeTarget(inv)}><Trash2 size={11} />撤销</Btn>
                            </div>
                          ) : (
                            <span className="text-[11px] text-terminal-muted">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : null}

      {/* ==================== Tab 2: 成员管理 ==================== */}
      {tab === 'users' ? (
        <div className="space-y-3">
          {resetIssued ? (
            <div className="rounded border border-gold/40 bg-gold/10 p-3.5 space-y-2 text-[12px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-gold">已为 {resetIssued.email} 签发一次性密码重置链接（30 分钟有效）</span>
                <button type="button" onClick={() => setResetIssued(null)} className="text-[11px] text-terminal-muted cursor-pointer">关闭</button>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded bg-terminal-bg px-2.5 py-1.5 num text-terminal-text break-all">{resetIssued.link}</code>
                <CopyBtn text={resetIssued.link} label="复制重置链接" />
              </div>
            </div>
          ) : null}

          <div className="rounded border border-terminal-border bg-terminal-panel overflow-x-auto">
            {usersLive.loading && !usersLive.data ? (
              <div className="flex justify-center py-10"><Spinner /></div>
            ) : usersLive.error ? (
              <ErrorBox error={usersLive.error} onRetry={usersLive.refresh} />
            ) : (
              <table className="w-full border-collapse text-[12px]">
                <thead className="bg-terminal-panel-2 border-b border-terminal-border text-terminal-muted">
                  <tr>
                    <th className="px-3 py-2 text-left">名称 / 邮箱</th>
                    <th className="px-3 py-2 text-left">角色</th>
                    <th className="px-3 py-2 text-left">状态</th>
                    <th className="px-3 py-2 text-left">MFA</th>
                    <th className="px-3 py-2 text-left">注册时间</th>
                    <th className="px-3 py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-terminal-border/60">
                  {(usersLive.data?.items ?? []).map((u) => (
                    <tr key={u.id} className="hover:bg-terminal-panel-2/50">
                      <td className="px-3 py-2">
                        <div className="font-medium text-terminal-text">{u.name}</div>
                        <div className="text-[11px] text-terminal-muted">{u.email}</div>
                      </td>
                      <td className="px-3 py-2"><Badge tone={u.role === 'admin' ? 'gold' : 'neutral'}>{u.role === 'admin' ? '管理员' : '成员'}</Badge></td>
                      <td className="px-3 py-2"><Badge tone={u.status === 'active' ? 'down' : 'up'}>{u.status === 'active' ? '正常' : '已停用'}</Badge></td>
                      <td className="px-3 py-2">{u.mfaEnabled ? <Badge tone="down">已启用</Badge> : <Badge tone="neutral">未启用</Badge>}</td>
                      <td className="px-3 py-2 num text-terminal-text-2">{fmtFullDateTime(u.createdAt)}</td>
                      <td className="px-3 py-2 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Btn size="xs" variant="secondary" onClick={() => void issueReset(u)}><KeyRound size={11} />重置链接</Btn>
                          {u.id !== user.id ? (
                            <Btn size="xs" variant={u.status === 'active' ? 'danger' : 'secondary'} onClick={() => void toggleUserStatus(u)}>
                              {u.status === 'active' ? '停用' : '启用'}
                            </Btn>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : null}

      {/* ==================== Tab 3: 安全审计日志 ==================== */}
      {tab === 'audit' ? (
        <div className="rounded border border-terminal-border bg-terminal-panel overflow-x-auto">
          {auditLive.loading && !auditLive.data ? (
            <div className="flex justify-center py-10"><Spinner /></div>
          ) : auditLive.error ? (
            <ErrorBox error={auditLive.error} onRetry={auditLive.refresh} />
          ) : (
            <table className="w-full border-collapse text-[12px]">
              <thead className="bg-terminal-panel-2 border-b border-terminal-border text-terminal-muted">
                <tr>
                  <th className="px-3 py-2 text-left">时间</th>
                  <th className="px-3 py-2 text-left">动作</th>
                  <th className="px-3 py-2 text-left">结果</th>
                  <th className="px-3 py-2 text-left">对象</th>
                  <th className="px-3 py-2 text-left">操作者 ID</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-terminal-border/60">
                {(auditLive.data?.items ?? []).map((ev) => {
                  const ok = ['ok', 'success'].includes((ev.result || '').toLowerCase());
                  return (
                    <tr key={ev.id} className="hover:bg-terminal-panel-2/50">
                      <td className="px-3 py-1.5 num text-terminal-text-2 whitespace-nowrap">{fmtFullDateTime(ev.at)}</td>
                      <td className="px-3 py-1.5 text-terminal-text">{AUDIT_LABELS[ev.action] || ev.action}</td>
                      <td className="px-3 py-1.5"><Badge tone={ok ? 'down' : 'up'}>{ok ? '成功' : ev.result || '异常'}</Badge></td>
                      <td className="px-3 py-1.5 num text-terminal-muted">{ev.target_type || '—'} {ev.target_id ? String(ev.target_id).slice(0, 8) : ''}</td>
                      <td className="px-3 py-1.5 num text-terminal-muted">{ev.actor_id ? String(ev.actor_id).slice(0, 8) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : null}

      <ConfirmModal
        open={Boolean(revokeTarget)}
        title="撤销邀请码"
        danger
        confirmLabel="确认撤销"
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => void confirmRevoke()}
        message={
          <p className="flex items-start gap-2">
            <ShieldAlert size={16} className="text-up shrink-0 mt-0.5" />
            <span>撤销后该邀请码将立即失效且不可再查看或注册，确认继续？</span>
          </p>
        }
      />
    </div>
  );
}
