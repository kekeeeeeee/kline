import { useMemo, useState } from 'react';
import { BookOpen, Plus, RotateCcw, Save, Search, Trash2 } from 'lucide-react';
import { api, ApiError, errorMessage } from '../api';
import { useLive } from '../hooks';
import {
  chinaToday,
  classNames,
  fmtRelative,
  isRecord,
  isValidCode,
  parseTagsInput,
} from '../format';
import { smartNormalizeCode } from './TerminalPage';
import type { Note, NoteListResponse, NoteResponse } from '../types';
import {
  Badge,
  Btn,
  ConfirmModal,
  EmptyBox,
  ErrorBox,
  InlineAlert,
  ModalDialog,
  Spinner,
  useToast,
} from '../components/TerminalPrimitives';

interface Draft {
  id: string | null;
  date: string;
  code: string;
  title: string;
  tagsText: string;
  body: string;
  version: number | null;
  deleted: boolean;
}

function emptyDraft(): Draft {
  return { id: null, date: chinaToday(), code: '', title: '', tagsText: '', body: '', version: null, deleted: false };
}

function toDraft(n: Note): Draft {
  return {
    id: n.id,
    date: n.date,
    code: n.code || '',
    title: n.title,
    tagsText: (n.tags || []).join(', '),
    body: n.body,
    version: n.version,
    deleted: n.deleted,
  };
}

/** 复盘笔记工作台（#/notes）：双栏编辑 + 版本冲突防静默覆盖 + 回收站恢复 + 纯文本安全渲染。 */
export function NotesPage({ initialCode, initialDate }: { initialCode?: string; initialDate?: string }) {
  const toast = useToast();
  const [view, setView] = useState<'active' | 'trash'>('active');
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState<Draft | null>(() => initialCode && isValidCode(initialCode)
    ? { ...emptyDraft(), code: initialCode, date: initialDate || chinaToday() } : null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [conflictNote, setConflictNote] = useState<Note | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Note | null>(null);
  const [deleting, setDeleting] = useState(false);

  const live = useLive<NoteListResponse>(
    (signal) => api<NoteListResponse>(`/api/notes${view === 'trash' ? '?deleted=1' : ''}`, { signal }),
    [view],
  );

  const items = live.data?.items ?? [];
  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    if (!kw) return items;
    return items.filter(
      (n) =>
        n.title.toLowerCase().includes(kw) ||
        n.body.toLowerCase().includes(kw) ||
        (n.code || '').toLowerCase().includes(kw) ||
        n.tags.some((t) => t.toLowerCase().includes(kw)),
    );
  }, [items, q]);

  const handleSave = async (forceVersion?: number) => {
    if (!draft || saving) return;
    setSaveError('');
    const normalizedCode = draft.code.trim() ? smartNormalizeCode(draft.code) : '';
    if (normalizedCode && !isValidCode(normalizedCode)) {
      setSaveError('证券代码格式无效（如 600519 或 600519.SH）');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) {
      setSaveError('请选择有效的交易日期');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        date: draft.date,
        code: normalizedCode || null,
        title: draft.title.trim() || '未命名复盘',
        body: draft.body,
        tags: parseTagsInput(draft.tagsText),
      };
      let res: NoteResponse;
      if (draft.id) {
        res = await api<NoteResponse>(`/api/notes/${encodeURIComponent(draft.id)}`, {
          method: 'PUT',
          body: { ...payload, version: forceVersion ?? draft.version ?? 1 },
        });
      } else {
        res = await api<NoteResponse>('/api/notes', { method: 'POST', body: payload });
      }
      setDraft(toDraft(res.note));
      setConflictNote(null);
      toast('复盘笔记已保存', 'success');
      live.refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'VERSION_CONFLICT') {
        const cur = isRecord(err.payload.current) ? (err.payload.current as unknown as Note) : null;
        setConflictNote(cur);
        setSaveError('该笔记已在其他设备修改，请选择保留最新远端版本或强制覆盖。');
      } else {
        setSaveError(errorMessage(err));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await api(`/api/notes/${encodeURIComponent(deleteTarget.id)}`, { method: 'DELETE' });
      if (draft?.id === deleteTarget.id) setDraft(null);
      setDeleteTarget(null);
      toast('笔记已移入回收站', 'success');
      live.refresh();
    } catch (err) {
      toast(`移入回收站失败：${errorMessage(err)}`, 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleRestore = async (note: Note) => {
    try {
      await api(`/api/notes/${encodeURIComponent(note.id)}/restore`, { method: 'POST' });
      if (draft?.id === note.id) setDraft(null);
      toast('笔记已从回收站恢复', 'success');
      live.refresh();
    } catch (err) {
      toast(`恢复失败：${errorMessage(err)}`, 'error');
    }
  };

  return (
    <div className="flex h-[calc(100vh-44px)] min-h-[560px] flex-col md:flex-row overflow-hidden bg-terminal-bg">
      {/* 左栏：笔记索引列表 */}
      <aside className="flex w-full md:w-[310px] shrink-0 flex-col border-b md:border-b-0 md:border-r border-terminal-border bg-terminal-panel max-h-[260px] md:max-h-none">
        <div className="flex items-center justify-between border-b border-terminal-border bg-terminal-panel-2/60 px-3 py-2">
          <div className="flex items-center gap-1 rounded border border-terminal-border bg-terminal-panel p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => { setView('active'); setDraft(null); }}
              className={classNames('rounded-xs px-2 py-0.5 cursor-pointer', view === 'active' ? 'bg-accent text-white font-medium' : 'text-terminal-muted')}
            >
              全部笔记
            </button>
            <button
              type="button"
              onClick={() => { setView('trash'); setDraft(null); }}
              className={classNames('rounded-xs px-2 py-0.5 cursor-pointer', view === 'trash' ? 'bg-accent text-white font-medium' : 'text-terminal-muted')}
            >
              回收站
            </button>
          </div>
          {view === 'active' ? (
            <Btn size="xs" variant="primary" onClick={() => { setDraft(emptyDraft()); setSaveError(''); }}>
              <Plus size={12} />新建
            </Btn>
          ) : null}
        </div>

        <div className="border-b border-terminal-border p-2">
          <div className="relative">
            <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-terminal-muted" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索标题、正文、代码或标签…"
              className="t-input w-full !py-1 !pl-7 text-[12px]"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-terminal-border/50">
          {live.loading && !live.data ? (
            <div className="flex items-center justify-center gap-2 py-8 text-terminal-muted"><Spinner />加载中…</div>
          ) : live.error && !live.data ? (
            <ErrorBox error={live.error} onRetry={live.refresh} />
          ) : filtered.length === 0 ? (
            <EmptyBox title={view === 'trash' ? '回收站为空' : '暂无复盘笔记'} />
          ) : (
            filtered.map((n) => {
              const active = draft?.id === n.id;
              return (
                <div
                  key={n.id}
                  onClick={() => { setDraft(toDraft(n)); setSaveError(''); setConflictNote(null); }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter') setDraft(toDraft(n)); }}
                  className={classNames(
                    'px-3 py-2.5 cursor-pointer border-l-2 transition-colors',
                    active ? 'bg-accent/12 border-l-accent' : 'border-l-transparent hover:bg-terminal-panel-2/60',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12px] font-semibold text-terminal-text">{n.title}</span>
                    <span className="num text-[10px] text-terminal-muted shrink-0">{n.date}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-terminal-muted line-clamp-2 whitespace-pre-wrap">{n.body || '（空白正文）'}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    {n.code ? <Badge tone="accent">{n.code}</Badge> : null}
                    {n.tags.slice(0, 3).map((t) => <Badge key={t} tone="neutral">#{t}</Badge>)}
                    <span className="ml-auto text-[10px] text-terminal-muted">{fmtRelative(n.updatedAt)}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* 右栏：专注编辑器 */}
      <section className="flex flex-1 flex-col min-w-0 bg-terminal-bg overflow-y-auto p-4">
        {!draft ? (
          <div className="flex flex-1 flex-col items-center justify-center text-center gap-2 text-terminal-muted">
            <BookOpen size={28} className="text-terminal-border-strong" />
            <div className="text-[13px] font-medium text-terminal-text">选择左侧一篇笔记，或新建今日交易复盘</div>
            <Btn size="sm" variant="primary" onClick={() => setDraft(emptyDraft())}><Plus size={13} />新建复盘笔记</Btn>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-terminal-border pb-2.5">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold text-terminal-text">{draft.id ? '编辑复盘' : '新建复盘'}</span>
                {draft.version ? <Badge tone="neutral">v{draft.version}</Badge> : null}
                {draft.deleted ? <Badge tone="gold">回收站中（只读）</Badge> : null}
              </div>
              <div className="flex items-center gap-1.5">
                {draft.deleted && draft.id ? (
                  <Btn
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      const found = items.find((x) => x.id === draft.id);
                      if (found) void handleRestore(found);
                    }}
                  >
                    <RotateCcw size={12} />恢复笔记
                  </Btn>
                ) : (
                  <>
                    {draft.id ? (
                      <Btn
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          const found = items.find((x) => x.id === draft.id);
                          if (found) setDeleteTarget(found);
                        }}
                      >
                        <Trash2 size={12} />移入回收站
                      </Btn>
                    ) : null}
                    <Btn size="sm" variant="primary" loading={saving} onClick={() => void handleSave()}>
                      <Save size={12} />保存
                    </Btn>
                  </>
                )}
              </div>
            </div>

            {saveError ? <InlineAlert tone="error">{saveError}</InlineAlert> : null}

            <input
              type="text"
              value={draft.title}
              disabled={draft.deleted}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              placeholder="复盘标题，例如：2026-12-20 情绪修复与核心龙头复盘"
              className="t-input text-[15px] font-semibold !py-2"
              maxLength={120}
            />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-terminal-muted">
                交易日
                <input
                  type="date"
                  value={draft.date}
                  disabled={draft.deleted}
                  onChange={(e) => setDraft({ ...draft, date: e.target.value })}
                  className="t-input num text-[12px]"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-terminal-muted">
                关联代码（可选）
                <input
                  type="text"
                  value={draft.code}
                  disabled={draft.deleted}
                  onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                  placeholder="600519 或 600519.SH"
                  className="t-input num text-[12px]"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-terminal-muted">
                标签（逗号/空格分隔）
                <input
                  type="text"
                  value={draft.tagsText}
                  disabled={draft.deleted}
                  onChange={(e) => setDraft({ ...draft, tagsText: e.target.value })}
                  placeholder="主线, 龙头, 纪律"
                  className="t-input text-[12px]"
                />
              </label>
            </div>

            <textarea
              value={draft.body}
              disabled={draft.deleted}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              placeholder="记录当日盘面主线、买卖理由、错题反思与明日预案…（纯文本存储，防脚本注入）"
              className="t-input flex-1 min-h-[300px] resize-y text-[13px] leading-relaxed font-sans"
              maxLength={50_000}
            />
          </div>
        )}
      </section>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="移入回收站"
        danger
        loading={deleting}
        confirmLabel="移入回收站"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
        message={<p>确定将「<strong className="text-terminal-text">{deleteTarget?.title}</strong>」移入回收站？随时可恢复。</p>}
      />

      <ModalDialog
        open={Boolean(conflictNote)}
        title="检测到版本冲突"
        onClose={() => setConflictNote(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => { if (conflictNote) { setDraft(toDraft(conflictNote)); setConflictNote(null); setSaveError(''); } }}>
              放弃本地并加载远端 v{conflictNote?.version}
            </Btn>
            <Btn variant="primary" loading={saving} onClick={() => { if (conflictNote) void handleSave(conflictNote.version); }}>
              用当前内容覆盖保存
            </Btn>
          </>
        }
      >
        <p className="mb-2">远端最新版本（v{conflictNote?.version}）内容预览：</p>
        <pre className="rounded border border-terminal-border bg-terminal-bg p-3 text-[12px] whitespace-pre-wrap max-h-48 overflow-y-auto text-terminal-text-2">
          {conflictNote?.body || '（空）'}
        </pre>
      </ModalDialog>
    </div>
  );
}
