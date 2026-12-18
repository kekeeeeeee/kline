import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorMessage } from './api';
import { useLive } from './hooks';
import {
  classNames,
  fmtDateTime,
  fmtFullDateTime,
  isRecord,
  safeText,
} from './format';
import type { AdminUser, AuditEvent, Invite, ListResponse, User } from './types';
import {
  Button,
  ConfirmDialog,
  CopyButton,
  EmptyState,
  ErrorState,
  Icon,
  LoadingBlock,
  Notice,
  useToast,
} from './ui';

type AdminTab = 'invites' | 'users' | 'audit';

const ROLE_LABEL: Record<string, string> = { admin: '管理员', member: '成员' };

function inviteStatusInfo(status: string): { label: string; pill: string } {
  switch (status) {
    case 'active':
      return { label: '有效', pill: 'pill-up' };
    case 'used':
      return { label: '已使用', pill: 'pill-neutral' };
    case 'revoked':
      return { label: '已撤销', pill: 'pill-neutral' };
    case 'expired':
      return { label: '已过期', pill: 'pill-warn' };
    default:
      return { label: status || '未知状态', pill: 'pill-neutral' };
  }
}

const AUDIT_ACTION_LABEL: Record<string, string> = {
  'auth.login': '登录',
  'auth.login.mfa': '双因素登录',
  'auth.register': '邀请注册',
  'auth.logout': '退出登录',
  'auth.logout_all': '退出全部会话',
  'auth.reauth': '重新验证身份',
  'auth.mfa.enable': '启用双因素验证',
  'auth.mfa.disable': '关闭双因素验证',
  'auth.password.reset': '重置密码',
  'admin.bootstrap': '初始化管理员',
  'invite.create': '创建邀请码',
  'invite.revoke': '撤销邀请码',
  'invite.reveal': '查看邀请码',
  'user.disable': '停用用户',
  'user.enable': '启用用户',
  'user.reset.issue': '生成密码重置链接',
  'report.import': '导入报告',
  'job.create': '发起研究任务',
  'job.cancel': '请求停止任务',
};

function auditResultInfo(result: string): { label: string; tone: string } {
  const lower = (result || '').toLowerCase();
  if (['ok', 'success', 'succeeded'].includes(lower)) return { label: '成功', tone: 'tone-up' };
  if (['denied', 'forbidden', 'rejected', 'blocked'].includes(lower)) return { label: '拒绝', tone: 'tone-down' };
  if (['fail', 'failed', 'error'].includes(lower)) return { label: '失败', tone: 'tone-down' };
  return { label: result || '未知', tone: '' };
}

function shortId(id: unknown): string {
  if (typeof id !== 'string') return '—';
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

/* ------------------------------------------------------------------ */
/* Invites                                                             */
/* ------------------------------------------------------------------ */

interface GeneratedInvite {
  code: string;
  link: string;
  expiresAt?: number | string;
}

function InvitesTab() {
  const toast = useToast();
  const live = useLive<{ items: Invite[] }>(
    async (signal) => {
      const res = await api<{ items?: Invite[] }>('/api/admin/invites', { signal });
      return { items: Array.isArray(res?.items) ? res.items : [] };
    },
    [],
    { pollMs: 0 },
  );
  const items = live.data?.items ?? [];

  const [daysInput, setDaysInput] = useState('7');
  const [note, setNote] = useState('');
  const [createPending, setCreatePending] = useState(false);
  const [createError, setCreateError] = useState('');
  const [dayError, setDayError] = useState('');
  const [generated, setGenerated] = useState<GeneratedInvite | null>(null);
  const [revealError, setRevealError] = useState('');
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<Invite | null>(null);
  const [revokePending, setRevokePending] = useState(false);
  const [revokeError, setRevokeError] = useState('');

  const activeCount = items.filter((invite) => invite.status === 'active').length;

  const createInvite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (createPending) return;
    setCreateError('');
    setRevealError('');
    const trimmed = daysInput.trim();
    const days = Number(trimmed);
    if (!trimmed || !Number.isFinite(days) || days < 1 || days > 30) {
      setDayError('有效期需为 1 到 30 之间的整数天数');
      return;
    }
    if (!Number.isInteger(days)) {
      setDayError('请输入整数天数（1–30）');
      return;
    }
    setDayError('');
    if (note.trim().length > 100) {
      setCreateError('备注不能超过 100 个字符');
      return;
    }
    setCreatePending(true);
    try {
      const res = await api<{ invite?: Invite; code?: string; link?: string }>('/api/admin/invites', {
        method: 'POST',
        body: { days, ...(note.trim() ? { note: note.trim() } : {}) },
      });
      if (!res?.code || !res?.link) throw new Error('创建响应缺少邀请码或邀请链接，无法确认结果');
      setGenerated({ code: res.code, link: res.link, expiresAt: res.invite?.expiresAt });
      setNote('');
      toast('邀请码已创建，请立即复制保存', 'success');
      live.refresh();
    } catch (err) {
      setCreateError(errorMessage(err));
    } finally {
      setCreatePending(false);
    }
  };

  const revealInvite = async (invite: Invite) => {
    if (revealingId) return;
    setRevealError('');
    setRevealingId(invite.id);
    try {
      const res = await api<{ code?: string; link?: string }>(`/api/admin/invites/${encodeURIComponent(invite.id)}/reveal`);
      if (!res?.code || !res?.link) throw new Error('响应缺少邀请码或邀请链接');
      setGenerated({ code: res.code, link: res.link, expiresAt: invite.expiresAt });
      toast('已显示邀请码，请立即复制', 'success');
    } catch (err) {
      setRevealError(errorMessage(err));
    } finally {
      setRevealingId(null);
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget || revokePending) return;
    setRevokePending(true);
    setRevokeError('');
    try {
      await api(`/api/admin/invites/${encodeURIComponent(revokeTarget.id)}/revoke`, { method: 'POST' });
      setGenerated(null);
      setRevokeTarget(null);
      toast('邀请码已撤销', 'success');
      live.refresh();
    } catch (err) {
      setRevokeError(errorMessage(err));
    } finally {
      setRevokePending(false);
    }
  };

  return (
    <div className="admin-tab-body">
      <section className="card admin-create-card" aria-labelledby="invite-create-title">
        <div className="card-head">
          <div>
            <div className="eyebrow">NEW INVITE</div>
            <h2 className="card-title" id="invite-create-title">创建邀请码</h2>
          </div>
          <span className="card-note">有效邀请 <strong>{activeCount}</strong> 个</span>
        </div>
        <form className="invite-create-form" onSubmit={(event) => void createInvite(event)} noValidate>
          <div className="invite-field invite-field-days">
            <label htmlFor="invite-days">有效期（天）</label>
            <input
              id="invite-days"
              type="number"
              inputMode="numeric"
              min={1}
              max={30}
              step={1}
              value={daysInput}
              onChange={(event) => { setDaysInput(event.target.value); if (dayError) setDayError(''); }}
              disabled={createPending}
              aria-invalid={Boolean(dayError)}
              className={dayError ? 'invalid' : ''}
            />
          </div>
          <div className="invite-field invite-field-note">
            <label htmlFor="invite-note">备注 <span className="field-optional">选填</span></label>
            <input
              id="invite-note"
              value={note}
              onChange={(event) => { setNote(event.target.value); if (createError) setCreateError(''); }}
              placeholder="例如：发给研究组同事"
              maxLength={100}
              autoComplete="off"
              disabled={createPending}
            />
          </div>
          <Button type="submit" variant="primary" icon="key" loading={createPending}>生成邀请码</Button>
        </form>
        {dayError ? <div className="form-error-line" role="alert"><Icon name="alert" size={14} />{dayError}</div> : null}
        {createError ? <Notice tone="error" title="创建邀请码失败">{createError}</Notice> : null}
        <p className="muted small">邀请码自创建起在有效期内可用一次，使用或撤销后立即失效。有效期为 1–30 天。</p>

        {generated ? (
          <div className="generated-invite" role="status">
            <div className="generated-head">
              <div>
                <div className="generated-title"><Icon name="check" size={16} />邀请码已生成，请立即复制</div>
                <p className="muted small">为保护邀请码，关闭或刷新页面后不会再次自动显示；可在下方列表中对仍有效的邀请码点击“查看邀请码”。</p>
              </div>
              <Button size="sm" variant="ghost" icon="close" onClick={() => setGenerated(null)} aria-label="关闭邀请码提示" />
            </div>
            <div className="generated-grid">
              <div className="generated-block">
                <span className="generated-label">邀请码</span>
                <code className="generated-code">{generated.code}</code>
                <CopyButton text={generated.code} label="复制邀请码" size="sm" variant="secondary" />
              </div>
              <div className="generated-block generated-link-block">
                <span className="generated-label">邀请链接</span>
                <code className="generated-link">{generated.link}</code>
                <CopyButton text={generated.link} label="复制邀请链接" size="sm" variant="secondary" />
              </div>
            </div>
            {generated.expiresAt ? <div className="generated-expiry">有效期至 {fmtFullDateTime(generated.expiresAt)}</div> : null}
          </div>
        ) : null}
        {revealError ? (
          <Notice tone="error" title="无法查看邀请码">
            {revealError}。如果后端要求重新验证身份，请前往<a className="inline-link" href="#/account">账户与安全</a>完成“重新验证身份”后重试。
          </Notice>
        ) : null}
      </section>

      <section className="card admin-table-card" aria-labelledby="invite-list-title">
        <div className="card-head">
          <div>
            <div className="eyebrow">INVITES</div>
            <h2 className="card-title" id="invite-list-title">邀请码列表</h2>
          </div>
          <div className="card-head-actions">
            <span className="card-note">{items.length} 条</span>
            <Button size="sm" icon="refresh" loading={live.refreshing} onClick={live.refresh}>刷新</Button>
          </div>
        </div>
        {live.error && !live.data ? (
          <ErrorState error={live.error} title="邀请码列表加载失败" onRetry={live.refresh} />
        ) : live.loading && !live.data ? (
          <LoadingBlock label="正在加载邀请码…" rows={4} />
        ) : (
          <>
            {live.error ? <Notice tone="warn" title="邀请码列表刷新失败，当前为上一次成功获取的数据" action={<Button size="sm" variant="ghost" icon="refresh" onClick={live.refresh}>重试</Button>}>{errorMessage(live.error)}</Notice> : null}
            {items.length === 0 ? (
              <EmptyState icon="key" title="还没有邀请码" description="在上方设置有效期后生成第一个邀请码，邀请成员加入看盘台。" />
            ) : (
              <div className="table-scroll">
                <table className="data-table admin-table">
                  <thead>
                    <tr>
                      <th scope="col">状态</th>
                      <th scope="col">创建时间</th>
                      <th scope="col">有效期至</th>
                      <th scope="col">使用情况</th>
                      <th scope="col">备注</th>
                      <th scope="col" className="col-actions">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((invite) => {
                      const info = inviteStatusInfo(invite.status);
                      return (
                        <tr key={invite.id}>
                          <td><span className={classNames('pill', info.pill)}><span className="pill-dot" />{info.label}</span></td>
                          <td>{fmtDateTime(invite.createdAt)}</td>
                          <td>{fmtDateTime(invite.expiresAt)}</td>
                          <td>
                            {invite.usedAt ? (
                              <span className="cell-stack"><span>已使用 · {fmtDateTime(invite.usedAt)}</span>{invite.usedBy ? <small title={invite.usedBy}>用户 {shortId(invite.usedBy)}</small> : null}</span>
                            ) : invite.revokedAt ? (
                              <span className="cell-stack"><span>已撤销</span><small>{fmtDateTime(invite.revokedAt)}</small></span>
                            ) : (
                              <span className="cell-null">尚未使用</span>
                            )}
                          </td>
                          <td className="cell-wrap">{invite.note || <span className="cell-null">—</span>}</td>
                          <td className="col-actions">
                            {invite.status === 'active' ? (
                              <div className="row-actions">
                                <Button size="sm" variant="ghost" icon="eye" loading={revealingId === invite.id} disabled={revealingId !== null && revealingId !== invite.id} onClick={() => void revealInvite(invite)}>查看邀请码</Button>
                                <Button size="sm" variant="ghost" icon="cancel" onClick={() => { setRevokeError(''); setRevokeTarget(invite); }}>撤销</Button>
                              </div>
                            ) : (
                              <span className="cell-null">无可用操作</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="撤销邀请码"
        confirmLabel="撤销邀请"
        danger
        loading={revokePending}
        onCancel={() => { if (!revokePending) { setRevokeTarget(null); setRevokeError(''); } }}
        onConfirm={() => void confirmRevoke()}
        message={
          <>
            <p>确定撤销这个邀请码吗？撤销后其他人将无法再使用它注册。</p>
            {revokeTarget?.note ? <p className="muted">备注：{revokeTarget.note}</p> : null}
            <p className="muted">此操作不可恢复；已使用该邀请码注册的用户不受影响。</p>
            {revokeError ? <Notice tone="error" title="撤销失败">{revokeError}</Notice> : null}
          </>
        }
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Users                                                               */
/* ------------------------------------------------------------------ */

function UsersTab({ currentUser }: { currentUser: User }) {
  const toast = useToast();
  const live = useLive<{ items: AdminUser[] }>(
    async (signal) => {
      const res = await api<{ items?: AdminUser[] }>('/api/admin/users', { signal });
      return { items: Array.isArray(res?.items) ? res.items : [] };
    },
    [],
    { pollMs: 0 },
  );
  const users = live.data?.items ?? [];
  const [search, setSearch] = useState('');
  const [target, setTarget] = useState<{ user: AdminUser; disable: boolean } | null>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState('');
  const [resetBusyId, setResetBusyId] = useState<string | null>(null);
  const [resetResult, setResetResult] = useState<{ name: string; link: string; expiresAt: number } | null>(null);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return users;
    return users.filter((user) => `${user.name} ${user.email} ${user.role} ${user.status}`.toLowerCase().includes(term));
  }, [users, search]);

  const confirmStatus = async () => {
    if (!target || pending) return;
    setPending(true);
    setActionError('');
    try {
      await api(`/api/admin/users/${encodeURIComponent(target.user.id)}/status`, {
        method: 'POST',
        body: { disabled: target.disable },
      });
      setTarget(null);
      toast(target.disable ? `已停用 ${target.user.name || target.user.email}` : `已启用 ${target.user.name || target.user.email}`, 'success');
      live.refresh();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  const issueReset = async (user: AdminUser) => {
    if (resetBusyId) return;
    setResetBusyId(user.id); setResetResult(null);
    try {
      const res = await api<{ token?: string; link?: string; expiresAt?: number }>(`/api/admin/users/${encodeURIComponent(user.id)}/reset`, { method: 'POST', body: {} });
      if (!res.link) throw new Error('服务未返回重置链接');
      setResetResult({ name: user.name || user.email, link: res.link, expiresAt: res.expiresAt || 0 });
      toast(`已为 ${user.name || user.email} 生成一次性重置链接`, 'success');
    } catch (err) { toast(`生成重置链接失败：${errorMessage(err)}`, 'error'); }
    finally { setResetBusyId(null); }
  };

  return (
    <div className="admin-tab-body">
      <section className="card admin-table-card" aria-labelledby="users-title">
        <div className="card-head">
          <div>
            <div className="eyebrow">USERS</div>
            <h2 className="card-title" id="users-title">用户管理</h2>
          </div>
          <div className="card-head-actions admin-search">
            <div className="input-wrap input-wrap-sm">
              <span className="input-leading"><Icon name="search" size={15} /></span>
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索姓名、邮箱或角色…" aria-label="搜索用户" />
            </div>
            <Button size="sm" icon="refresh" loading={live.refreshing} onClick={live.refresh}>刷新</Button>
          </div>
        </div>
        <p className="muted small admin-desc">停用用户会立即删除其全部会话，用户无法再登录；再次启用后恢复登录。不能停用当前登录管理员或最后一个管理员。</p>
        {resetResult ? (
          <div className="generated-block reset-link-block" role="status">
            <div className="generated-label">一次性重置链接 · {resetResult.name} · {resetResult.expiresAt ? `${fmtDateTime(resetResult.expiresAt)} 到期` : '30 分钟内有效'}</div>
            <div className="generated-link">{resetResult.link}</div>
            <div className="row-actions"><CopyButton text={resetResult.link} label="复制重置链接" size="sm" variant="primary" /><Button size="sm" variant="ghost" onClick={() => setResetResult(null)}>关闭</Button></div>
            <span className="muted small">仅通过你信任的方式发给本人；不要贴进公开群聊。链接使用一次后失效，管理员也看不到成员自行设置的新密码。</span>
          </div>
        ) : null}
        {live.error && !live.data ? (
          <ErrorState error={live.error} title="用户列表加载失败" onRetry={live.refresh} />
        ) : live.loading && !live.data ? (
          <LoadingBlock label="正在加载用户…" rows={5} />
        ) : (
          <>
            {live.error ? <Notice tone="warn" title="用户列表刷新失败，当前为上一次成功获取的数据" action={<Button size="sm" variant="ghost" icon="refresh" onClick={live.refresh}>重试</Button>}>{errorMessage(live.error)}</Notice> : null}
            {users.length === 0 ? (
              <EmptyState icon="users" title="暂无用户" description="邀请成员注册后，用户会出现在这里。" />
            ) : filtered.length === 0 ? (
              <EmptyState compact icon="search" title="没有匹配的用户" description={`没有找到包含“${search.trim()}”的用户。`} action={<Button size="sm" variant="secondary" onClick={() => setSearch('')}>清除搜索</Button>} />
            ) : (
              <div className="table-scroll">
                <table className="data-table admin-table users-table">
                  <thead>
                    <tr>
                      <th scope="col">用户</th>
                      <th scope="col">角色</th>
                      <th scope="col">状态</th>
                      <th scope="col">双因素</th>
                      <th scope="col">创建时间</th>
                      <th scope="col" className="col-actions">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((user) => {
                      const disabled = user.status === 'disabled';
                      const isSelf = user.id === currentUser.id;
                      return (
                        <tr key={user.id}>
                          <td>
                            <div className="admin-user-cell">
                              <span className="avatar avatar-sm" aria-hidden="true">{(user.name || user.email || '?').slice(0, 1).toUpperCase()}</span>
                              <span className="cell-stack">
                                <span className="admin-user-name">{user.name || '未填写名称'}{isSelf ? <span className="self-tag">当前账户</span> : null}</span>
                                <small>{user.email}</small>
                              </span>
                            </div>
                          </td>
                          <td><span className={classNames('pill', user.role === 'admin' ? 'pill-gold' : 'pill-neutral')}><span className="pill-dot" />{ROLE_LABEL[user.role] || user.role}</span></td>
                          <td><span className={classNames('pill', disabled ? 'pill-down' : 'pill-up')}><span className="pill-dot" />{disabled ? '已停用' : '正常'}</span></td>
                          <td>{user.mfaEnabled ? <span className="tone-up">已启用</span> : <span className="cell-null">未启用</span>}</td>
                          <td>{fmtDateTime(user.createdAt)}</td>
                          <td className="col-actions">
                            <Button
                              size="sm"
                              variant={disabled ? 'secondary' : 'ghost'}
                              icon={disabled ? 'restore' : 'cancel'}
                              disabled={isSelf && !disabled}
                              title={isSelf && !disabled ? '不能停用当前登录的管理员' : undefined}
                              onClick={() => { setActionError(''); setTarget({ user, disable: !disabled }); }}
                            >
                              {disabled ? '启用' : '停用'}
                            </Button>
                            <Button size="sm" variant="ghost" icon="key" loading={resetBusyId === user.id} disabled={resetBusyId !== null && resetBusyId !== user.id} onClick={() => { void issueReset(user); }}>重置链接</Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(target)}
        title={target?.disable ? '停用用户' : '启用用户'}
        confirmLabel={target?.disable ? '停用用户' : '启用用户'}
        danger={Boolean(target?.disable)}
        loading={pending}
        onCancel={() => { if (!pending) { setTarget(null); setActionError(''); } }}
        onConfirm={() => void confirmStatus()}
        message={
          target ? (
            <>
              <p>{target.disable ? '确定停用' : '确定启用'} <strong>{target.user.name || target.user.email}</strong>（{target.user.email}）吗？</p>
              {target.disable ? <p className="muted">停用后该用户的全部会话会立即失效，无法再登录；之后可以在此处重新启用。</p> : <p className="muted">启用后该用户可以再次使用邮箱和密码登录。</p>}
              {actionError ? <Notice tone="error" title="操作失败">{actionError}</Notice> : null}
            </>
          ) : ''
        }
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Audit                                                               */
/* ------------------------------------------------------------------ */

function auditDetailText(detail: unknown): string {
  if (detail === null || detail === undefined || detail === '') return '—';
  if (typeof detail === 'string') return detail;
  return safeText(detail);
}

function AuditTab() {
  const live = useLive<{ items: AuditEvent[] }>(
    async (signal) => {
      const res = await api<{ items?: AuditEvent[] }>('/api/admin/audit', { signal });
      return { items: Array.isArray(res?.items) ? res.items : [] };
    },
    [],
    { pollMs: 0 },
  );
  const items = live.data?.items ?? [];
  const [search, setSearch] = useState('');
  const [resultFilter, setResultFilter] = useState('');
  const resultOptions = useMemo(() => Array.from(new Set(items.map((event) => event.result || '').filter(Boolean))), [items]);
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items.filter((event) => {
      if (resultFilter && (event.result || '') !== resultFilter) return false;
      if (!term) return true;
      const haystack = `${event.action} ${AUDIT_ACTION_LABEL[event.action] || ''} ${event.actor_id || event.actorId || ''} ${event.target_type || event.targetType || ''} ${event.target_id || event.targetId || ''} ${event.result || ''} ${auditDetailText(event.detail)}`.toLowerCase();
      return haystack.includes(term);
    });
  }, [items, search, resultFilter]);

  return (
    <div className="admin-tab-body">
      <section className="card admin-table-card" aria-labelledby="audit-title">
        <div className="card-head">
          <div>
            <div className="eyebrow">AUDIT LOG</div>
            <h2 className="card-title" id="audit-title">审计日志</h2>
          </div>
          <div className="card-head-actions admin-search">
            <div className="input-wrap input-wrap-sm">
              <span className="input-leading"><Icon name="search" size={15} /></span>
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索操作、用户或详情…" aria-label="搜索审计日志" />
            </div>
            <select className="filter-select" value={resultFilter} onChange={(event) => setResultFilter(event.target.value)} aria-label="按结果筛选">
              <option value="">全部结果</option>
              {resultOptions.map((result) => <option key={result} value={result}>{auditResultInfo(result).label}</option>)}
            </select>
            <Button size="sm" icon="refresh" loading={live.refreshing} onClick={live.refresh}>刷新</Button>
          </div>
        </div>
        <p className="muted small admin-desc">显示后端保留的最近审计事件，最多 200 条；操作名称与详情均为后端记录，未知操作保留原始标识。</p>
        {live.error && !live.data ? (
          <ErrorState error={live.error} title="审计日志加载失败" onRetry={live.refresh} />
        ) : live.loading && !live.data ? (
          <LoadingBlock label="正在加载审计日志…" rows={6} />
        ) : (
          <>
            {live.error ? <Notice tone="warn" title="审计日志刷新失败，当前为上一次成功获取的数据" action={<Button size="sm" variant="ghost" icon="refresh" onClick={live.refresh}>重试</Button>}>{errorMessage(live.error)}</Notice> : null}
            {items.length === 0 ? (
              <EmptyState icon="reports" title="暂无审计日志" description="登录、邀请码与用户管理等操作会记录在这里。" />
            ) : filtered.length === 0 ? (
              <EmptyState compact icon="search" title="没有匹配的审计事件" description="请调整关键词或结果筛选条件。" action={<Button size="sm" variant="secondary" onClick={() => { setSearch(''); setResultFilter(''); }}>清除筛选</Button>} />
            ) : (
              <>
                <div className="audit-filter-line">显示 {filtered.length} / {items.length} 条</div>
                <div className="table-scroll">
                  <table className="data-table admin-table audit-table">
                    <thead>
                      <tr>
                        <th scope="col">时间</th>
                        <th scope="col">操作</th>
                        <th scope="col">执行者</th>
                        <th scope="col">对象</th>
                        <th scope="col">结果</th>
                        <th scope="col">详情</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((event) => {
                        const result = auditResultInfo(event.result || '');
                        const actorId = event.actor_id ?? event.actorId ?? null;
                        const targetType = event.target_type ?? event.targetType ?? null;
                        const targetId = event.target_id ?? event.targetId ?? null;
                        return (
                          <tr key={event.id}>
                            <td className="nowrap">{fmtDateTime(event.at)}</td>
                            <td>
                              <span className="cell-stack">
                                <span className="audit-action">{AUDIT_ACTION_LABEL[event.action] || event.action}</span>
                                <small className="mono-small" title={event.action}>{event.action}</small>
                              </span>
                            </td>
                            <td>{actorId ? <span className="mono-small" title={String(actorId)}>{shortId(actorId)}</span> : <span className="cell-null">系统 / 未记录</span>}</td>
                            <td>
                              {targetType || targetId ? (
                                <span className="cell-stack">
                                  {targetType ? <span>{targetType}</span> : null}
                                  {targetId ? <small className="mono-small" title={String(targetId)}>{shortId(targetId)}</small> : null}
                                </span>
                              ) : <span className="cell-null">—</span>}
                            </td>
                            <td><span className={classNames('audit-result', result.tone)}>{result.label}</span></td>
                            <td className="cell-wrap audit-detail">{auditDetailText(event.detail)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shell                                                               */
/* ------------------------------------------------------------------ */

export function AdminPage({ user }: { user: User }) {
  const [tab, setTab] = useState<AdminTab>('invites');

  if (user.role !== 'admin') {
    return (
      <div className="page-body">
        <div className="card">
          <EmptyState
            icon="shield"
            title="需要管理员权限"
            description="当前账户没有访问管理后台的权限。若你认为这是错误，请联系管理员确认账户角色。"
            action={<a className="btn btn-secondary btn-md" href="#/overview">返回市场总览</a>}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="page-body">
      {!user.mfaEnabled || user.mfaRequired ? (
        <Notice tone="warn" title="管理员账户的双因素验证尚未完成" action={<a className="btn btn-secondary btn-sm" href="#/account">前往账户与安全</a>}>
          {!user.mfaEnabled ? '启用双因素验证前，部分敏感管理操作可能被后端拒绝。' : '当前会话尚未达到完整验证级别，敏感管理操作可能被后端拒绝。'}
        </Notice>
      ) : null}

      <div className="admin-head">
        <div className="admin-tabs" role="tablist" aria-label="管理后台">
          <button type="button" role="tab" aria-selected={tab === 'invites'} className={tab === 'invites' ? 'active' : ''} onClick={() => setTab('invites')}><Icon name="key" size={16} />邀请码</button>
          <button type="button" role="tab" aria-selected={tab === 'users'} className={tab === 'users' ? 'active' : ''} onClick={() => setTab('users')}><Icon name="users" size={16} />用户管理</button>
          <button type="button" role="tab" aria-selected={tab === 'audit'} className={tab === 'audit' ? 'active' : ''} onClick={() => setTab('audit')}><Icon name="reports" size={16} />审计日志</button>
        </div>
        <span className="muted small">管理员后台 · 所有更改均需要有效 CSRF 令牌</span>
      </div>

      {tab === 'invites' ? <InvitesTab key="invites" /> : tab === 'users' ? <UsersTab key="users" currentUser={user} /> : <AuditTab key="audit" />}
    </div>
  );
}
