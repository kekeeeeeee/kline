import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, errorMessage } from './api';
import { useLive } from './hooks';
import {
  classNames,
  fmtDateTime,
  fmtRelative,
  isRecord,
  isValidCode,
  normalizeCode,
  parseTagsInput,
  chinaToday,
} from './format';
import type { Note, NoteListResponse, NoteResponse } from './types';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Icon,
  LoadingBlock,
  Notice,
  useToast,
} from './ui';

type NoteView = 'active' | 'trash';

interface NotesPayload {
  view: NoteView;
  items: Note[];
}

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

interface Conflict {
  message: string;
  current: Note | null;
}

const BODY_MAX = 50_000;

function emptyDraft(): Draft {
  return { id: null, date: chinaToday(), code: '', title: '', tagsText: '', body: '', version: null, deleted: false };
}

function tagsToText(tags: unknown): string {
  if (!Array.isArray(tags)) return '';
  return tags.filter((tag): tag is string => typeof tag === 'string').join(', ');
}

function normalizeNote(raw: unknown): Note | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  const version = Number(raw.version);
  return {
    id: raw.id,
    date: typeof raw.date === 'string' ? raw.date : (typeof raw.trade_date === 'string' ? raw.trade_date : ''),
    code: typeof raw.code === 'string' ? raw.code : null,
    title: typeof raw.title === 'string' ? raw.title : '未命名复盘',
    body: typeof raw.body === 'string' ? raw.body : '',
    tags: Array.isArray(raw.tags) ? raw.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    version: Number.isFinite(version) && version > 0 ? version : 1,
    deleted: Boolean(raw.deleted),
    createdAt: typeof raw.createdAt === 'number' || typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === 'number' || typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  };
}

function draftFromNote(note: Note): Draft {
  return {
    id: note.id,
    date: note.date,
    code: note.code || '',
    title: note.title,
    tagsText: tagsToText(note.tags),
    body: note.body,
    version: note.version,
    deleted: note.deleted,
  };
}

function snapshotOf(draft: Draft): string {
  return JSON.stringify({
    date: draft.date,
    code: draft.code,
    title: draft.title,
    tagsText: draft.tagsText,
    body: draft.body,
  });
}

function noteExcerpt(body: string): string {
  const compact = body.replace(/\s+/g, ' ').trim();
  return compact.length > 72 ? `${compact.slice(0, 72)}…` : compact;
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  return d.toISOString().slice(0, 10) === value;
}

function extractConflictCurrent(err: ApiError): Note | null {
  const payload = err.payload;
  const candidates: unknown[] = [payload.current];
  for (const key of ['details', 'detail', 'extra', 'error', 'data']) {
    const nested = payload[key];
    if (isRecord(nested)) candidates.push(nested.current, nested.note);
  }
  candidates.push(payload.note);
  for (const candidate of candidates) {
    const note = normalizeNote(candidate);
    if (note) return note;
  }
  return null;
}

export function NotesPage() {
  const toast = useToast();
  const [view, setView] = useState<NoteView>('active');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [snapshot, setSnapshot] = useState('');
  const [savePending, setSavePending] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Note | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState('');
  const editorRef = useRef<HTMLElement | null>(null);
  const draftRef = useRef<Draft | null>(draft);
  draftRef.current = draft;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const live = useLive<NotesPayload>(
    async (signal) => {
      const res = await api<NoteListResponse>(`/api/notes${view === 'trash' ? '?deleted=1' : ''}`, { signal });
      const items = Array.isArray(res?.items) ? res.items.map(normalizeNote).filter((note): note is Note => note !== null) : [];
      return { view, items };
    },
    [view],
    { pollMs: 30_000 },
  );

  const listData = live.data && live.data.view === view ? live.data.items : null;
  const currentSnapshot = draft ? snapshotOf(draft) : '';
  const dirty = draft !== null && currentSnapshot !== snapshot;

  const visibleItems = useMemo(() => {
    if (!listData) return [];
    const term = query.trim().toLowerCase();
    if (!term) return listData;
    return listData.filter((note) => {
      const haystack = [note.title, note.body, note.code || '', note.date, ...(note.tags || [])].join(' ').toLowerCase();
      return haystack.includes(term);
    });
  }, [listData, query]);

  /* Warn before a full page unload while edits are unsaved. */
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const openNote = useCallback((note: Note, skipGuard = false) => {
    const current = draftRef.current;
    const currentlyDirty = current !== null && snapshotOf(current) !== snapshotRef.current;
    if (!skipGuard && current && currentlyDirty && current.id !== note.id) {
      if (!window.confirm('当前笔记有未保存的修改，切换会丢失这些修改。是否继续？')) return;
    }
    const next = draftFromNote(note);
    setDraft(next);
    setSnapshot(snapshotOf(next));
    setSaveError('');
    setSaveNotice('');
    setConflict(null);
    setRestoreError('');
    if (typeof window !== 'undefined' && window.innerWidth < 960) {
      window.requestAnimationFrame(() => editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  }, []);

  /* Auto-open the first note when the list arrives and nothing is open. */
  useEffect(() => {
    if (listData === null) return;
    if (draftRef.current !== null) return;
    if (listData.length > 0) {
      const first = listData[0]!;
      const next = draftFromNote(first);
      setDraft(next);
      setSnapshot(snapshotOf(next));
    }
  }, [listData]);

  const changeView = (next: NoteView) => {
    if (next === view) return;
    if (dirty) {
      if (!window.confirm('当前有未保存的修改，切换笔记/回收站会丢失这些修改。是否继续？')) return;
    }
    setView(next);
    setQuery('');
    setDraft(null);
    setSnapshot('');
    setSaveError('');
    setSaveNotice('');
    setConflict(null);
    setRestoreError('');
    setDeleteTarget(null);
  };

  const startNew = () => {
    if (dirty) {
      if (!window.confirm('当前笔记有未保存的修改，新建笔记会丢失这些修改。是否继续？')) return;
    }
    const next = emptyDraft();
    if (view !== 'active') {
      setView('active');
      setQuery('');
    }
    setDraft(next);
    setSnapshot(snapshotOf(next));
    setSaveError('');
    setSaveNotice('');
    setConflict(null);
    setRestoreError('');
    if (typeof window !== 'undefined' && window.innerWidth < 960) {
      window.requestAnimationFrame(() => editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  };

  const editDraft = (patch: Partial<Draft>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    if (saveNotice) setSaveNotice('');
    if (saveError) setSaveError('');
  };

  const tags = draft ? parseTagsInput(draft.tagsText) : [];

  const updateListWithNote = (note: Note) => {
    live.setData((prev) => {
      if (!prev || prev.view !== view) return prev;
      if (view === 'active' && note.deleted) return { ...prev, items: prev.items.filter((item) => item.id !== note.id) };
      if (view === 'trash' && !note.deleted) return { ...prev, items: prev.items.filter((item) => item.id !== note.id) };
      const exists = prev.items.some((item) => item.id === note.id);
      if (!exists) return { ...prev, items: [note, ...prev.items] };
      return { ...prev, items: prev.items.map((item) => (item.id === note.id ? note : item)) };
    });
  };

  const fetchLatestNote = async (id: string): Promise<Note | null> => {
    try {
      const res = await api<NoteListResponse>('/api/notes');
      const list = Array.isArray(res?.items) ? res.items : [];
      for (const raw of list) {
        const note = normalizeNote(raw);
        if (note && note.id === id) return note;
      }
    } catch {
      // The caller surfaces the original conflict; not being able to load the latest note is not fatal.
    }
    return null;
  };

  const submitSave = async (versionOverride?: number, isOverwrite = false) => {
    if (savePending || resolvingConflict) return;
    const current = draftRef.current;
    if (!current) return;
    setSaveError('');
    setSaveNotice('');
    if (!current.deleted) {
      if (!isRealDate(current.date)) {
        setSaveError('请选择有效的复盘日期（YYYY-MM-DD）');
        return;
      }
      const code = normalizeCode(current.code);
      if (code && !isValidCode(code)) {
        setSaveError('证券代码格式应为 6 位数字加 .SH / .SZ / .BJ，留空表示不关联个股');
        return;
      }
      if (current.title.trim().length > 120) {
        setSaveError('标题不能超过 120 个字符');
        return;
      }
      if (current.body.length > BODY_MAX) {
        setSaveError(`正文不能超过 ${BODY_MAX.toLocaleString('zh-CN')} 个字符`);
        return;
      }
    }
    if (current.id && current.version === null && versionOverride === undefined) {
      setSaveError('缺少笔记版本号，请刷新列表后重试');
      return;
    }

    setSavePending(true);
    const payload = {
      date: current.date,
      code: normalizeCode(current.code) || null,
      title: current.title.trim() || '未命名复盘',
      body: current.body,
      tags: parseTagsInput(current.tagsText),
    };
    try {
      let response: NoteResponse;
      if (current.id) {
        const version = versionOverride ?? current.version!;
        response = await api<NoteResponse>(`/api/notes/${encodeURIComponent(current.id)}`, {
          method: 'PUT',
          body: { ...payload, version },
        });
      } else {
        response = await api<NoteResponse>('/api/notes', { method: 'POST', body: payload });
      }
      const saved = normalizeNote(response?.note);
      if (!saved) throw new Error('保存响应中没有可识别的笔记，无法确认保存结果');
      const next = draftFromNote(saved);
      setDraft(next);
      setSnapshot(snapshotOf(next));
      setConflict(null);
      setSaveError('');
      setSaveNotice(`已保存 · v${saved.version}${saved.updatedAt ? ` · ${fmtDateTime(saved.updatedAt)}` : ''}`);
      updateListWithNote(saved);
      if (saved.id !== current.id) setQuery('');
      toast(isOverwrite ? '已用本地内容覆盖并保存' : current.id ? `笔记已保存（v${saved.version}）` : '复盘笔记已创建', 'success');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && (err.code === 'VERSION_CONFLICT' || err.code === 'NOTE_VERSION_CONFLICT' || !current.id)) {
        let latest = extractConflictCurrent(err);
        if (!latest && current.id) latest = await fetchLatestNote(current.id);
        setConflict({ message: err.message, current: latest });
        setSaveError('');
      } else if (err instanceof ApiError && err.status === 409 && err.code === 'NOTE_DELETED') {
        setSaveError('笔记已在回收站中，请到回收站恢复后再编辑。');
      } else {
        setSaveError(errorMessage(err));
      }
    } finally {
      setSavePending(false);
    }
  };

  const loadLatestIntoDraft = () => {
    if (!conflict?.current) return;
    const next = draftFromNote(conflict.current);
    setDraft(next);
    setSnapshot(snapshotOf(next));
    setConflict(null);
    setSaveError('');
    setSaveNotice(`已载入服务器最新版本 v${next.version}`);
    toast('已载入最新版本，本地未保存的修改已放弃', 'info');
  };

  const overwriteLatest = async () => {
    if (!conflict) return;
    setResolvingConflict(true);
    let latest = conflict.current;
    if (!latest && draftRef.current?.id) latest = await fetchLatestNote(draftRef.current.id);
    if (!latest) {
      setConflict({ ...conflict, current: null });
      setResolvingConflict(false);
      setSaveError('未能取得服务器最新版本，暂时无法覆盖。请稍后重试。');
      return;
    }
    if (latest.version !== conflict.current?.version) setConflict({ ...conflict, current: latest });
    setResolvingConflict(false);
    await submitSave(latest.version, true);
  };

  const askDelete = (note: Note) => {
    setDeleteError('');
    setDeleteTarget(note);
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError('');
    const target = deleteTarget;
    try {
      const res = await api<NoteResponse>(`/api/notes/${encodeURIComponent(target.id)}`, { method: 'DELETE' });
      const deleted = normalizeNote(res?.note) || { ...target, deleted: true, version: target.version + 1 };
      updateListWithNote(deleted);
      if (draftRef.current?.id === target.id) {
        setDraft(null);
        setSnapshot('');
        setConflict(null);
        setSaveError('');
        setSaveNotice('');
      }
      setDeleteTarget(null);
      toast('已移入回收站，可在回收站中恢复', 'success');
    } catch (err) {
      setDeleteError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  const restoreNote = async (note: Note) => {
    if (restoringId) return;
    setRestoringId(note.id);
    setRestoreError('');
    try {
      const res = await api<NoteResponse>(`/api/notes/${encodeURIComponent(note.id)}/restore`, { method: 'POST' });
      const restored = normalizeNote(res?.note) || { ...note, deleted: false, version: note.version + 1 };
      updateListWithNote(restored);
      if (draftRef.current?.id === note.id) {
        setDraft(null);
        setSnapshot('');
        setConflict(null);
      }
      toast(`已恢复「${restored.title}」到笔记列表`, 'success');
    } catch (err) {
      setRestoreError(errorMessage(err));
    } finally {
      setRestoringId(null);
    }
  };

  const handleRefresh = () => {
    live.refresh();
  };

  const canSave = Boolean(draft && !draft.deleted && dirty && !savePending && !conflict && !resolvingConflict);

  return (
    <div className="page-body">
      <div className="page-toolbar">
        <div className="page-toolbar-copy">
          <span className="count-chip"><Icon name="notes" size={14} />{view === 'trash' ? '回收站' : '复盘笔记'} <strong>{listData ? listData.length : '…'}</strong> 条</span>
          <span className="page-toolbar-sep" aria-hidden="true" />
          <span className="muted small">页面可见时每 30 秒检查列表更新；正在编辑的内容不会被自动覆盖</span>
        </div>
        <div className="page-toolbar-actions">
          <Button icon="refresh" size="sm" loading={live.refreshing} onClick={handleRefresh}>刷新列表</Button>
          {view === 'active' ? <Button icon="plus" size="sm" variant="primary" onClick={startNew}>新建笔记</Button> : null}
        </div>
      </div>

      {live.error && !live.data ? (
        <div className="card"><ErrorState error={live.error} title="笔记列表加载失败" onRetry={live.refresh} /></div>
      ) : (
        <>
          {live.error && live.data ? (
            <Notice tone="warn" title="笔记列表刷新失败，当前展示上一次成功获取的内容" action={<Button size="sm" variant="ghost" icon="refresh" onClick={live.refresh}>重试</Button>}>
              {errorMessage(live.error)}
            </Notice>
          ) : null}
          <div className="notes-layout">
            <aside className="card notes-side" aria-label="笔记列表">
              <div className="notes-side-head">
                <div>
                  <div className="eyebrow">REVIEW NOTES</div>
                  <h2 className="notes-side-title">复盘笔记</h2>
                </div>
                <Button icon="plus" size="sm" variant="primary" onClick={startNew} disabled={view === 'trash'}>新建</Button>
              </div>
              <div className="notes-view-tabs" role="tablist" aria-label="笔记视图">
                <button type="button" role="tab" aria-selected={view === 'active'} className={view === 'active' ? 'active' : ''} onClick={() => changeView('active')}>
                  <Icon name="notes" size={14} />笔记
                </button>
                <button type="button" role="tab" aria-selected={view === 'trash'} className={view === 'trash' ? 'active' : ''} onClick={() => changeView('trash')}>
                  <Icon name="trash" size={14} />回收站
                </button>
              </div>
              <div className="notes-search">
                <div className="input-wrap input-wrap-sm">
                  <span className="input-leading"><Icon name="search" size={15} /></span>
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜索标题、正文、代码或标签…"
                    aria-label="搜索笔记"
                  />
                </div>
              </div>

              {listData === null ? (
                <LoadingBlock label="正在加载笔记列表…" rows={4} />
              ) : listData.length === 0 ? (
                <EmptyState
                  compact
                  icon={view === 'trash' ? 'trash' : 'notes'}
                  title={view === 'trash' ? '回收站是空的' : '还没有复盘笔记'}
                  description={view === 'trash' ? '删除的笔记会先进入这里，可随时恢复。' : '新建一条复盘，按交易日记录盘面与计划。'}
                  action={view === 'active' ? <Button size="sm" variant="secondary" icon="plus" onClick={startNew}>新建第一条复盘</Button> : undefined}
                />
              ) : visibleItems.length === 0 ? (
                <EmptyState
                  compact
                  icon="search"
                  title="没有匹配的笔记"
                  description={`没有找到包含“${query.trim()}”的笔记。`}
                  action={<Button size="sm" variant="secondary" onClick={() => setQuery('')}>清除搜索</Button>}
                />
              ) : (
                <>
                  {query.trim() ? <div className="notes-result-line">找到 {visibleItems.length} / {listData.length} 条</div> : null}
                  <div className="notes-list">
                    {visibleItems.map((note) => (
                      <div key={note.id} className={classNames('note-item', draft?.id === note.id && 'active', note.deleted && 'deleted')}>
                        <button type="button" className="note-item-main" onClick={() => openNote(note)} aria-current={draft?.id === note.id ? 'true' : undefined}>
                          <span className="note-item-top">
                            <span className="note-item-date"><Icon name="clock" size={12} />{note.date || '未填日期'}</span>
                            {note.code ? <span className="code-raw">{note.code}</span> : null}
                            <span className="note-version">v{note.version}</span>
                          </span>
                          <span className="note-item-title">{note.title || '未命名复盘'}</span>
                          {note.body ? <span className="note-item-excerpt">{noteExcerpt(note.body)}</span> : <span className="note-item-excerpt empty">（无正文）</span>}
                          <span className="note-item-foot">
                            <span className="tag-list">
                              {(note.tags || []).slice(0, 3).map((tag) => <span className="tag" key={tag}>#{tag}</span>)}
                              {(note.tags || []).length > 3 ? <span className="tag-more">+{(note.tags || []).length - 3}</span> : null}
                            </span>
                            <span className="note-item-time">{note.updatedAt ? fmtRelative(note.updatedAt) : ''}</span>
                          </span>
                        </button>
                        {view === 'trash' ? (
                          <div className="note-item-actions">
                            <Button
                              size="sm"
                              variant="secondary"
                              icon="restore"
                              loading={restoringId === note.id}
                              disabled={restoringId !== null && restoringId !== note.id}
                              onClick={() => void restoreNote(note)}
                            >
                              恢复
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </aside>

            <section className="card note-editor" ref={editorRef} aria-label="笔记编辑器">
              {restoreError ? <Notice tone="error" title="恢复失败">{restoreError}</Notice> : null}
              {!draft ? (
                <EmptyState
                  icon="notes"
                  title={view === 'trash' ? '选择一条回收站笔记查看' : '选择一条笔记，或新建复盘'}
                  description={view === 'trash' ? '回收站中的笔记可查看但不可编辑，恢复后才能继续修改。' : '笔记以纯文本保存，支持标签、关联证券与版本保护。'}
                  action={view === 'active' ? <Button variant="primary" icon="plus" onClick={startNew}>新建复盘笔记</Button> : undefined}
                />
              ) : (
                <>
                  <div className="note-editor-head">
                    <div className="note-editor-title-wrap">
                      <div className="eyebrow">{draft.id ? 'EDIT NOTE' : 'NEW NOTE'}</div>
                      <h2 className="note-editor-title">
                        {draft.title.trim() || (draft.id ? '未命名复盘' : '新建复盘笔记')}
                      </h2>
                      <div className="note-editor-meta">
                        <span className={classNames('pill', draft.deleted ? 'pill-down' : dirty ? 'pill-warn' : 'pill-neutral')}>
                          <span className="pill-dot" />
                          {draft.deleted ? '回收站中' : dirty ? '有未保存的修改' : draft.id ? '已保存' : '尚未保存'}
                        </span>
                        <span className="note-version">v{draft.version ?? '—'}</span>
                        {draft.deleted ? <span className="muted small">只读预览</span> : null}
                        {draft.id && draft.version !== null && !dirty ? <span className="muted small">最后保存于本页 v{draft.version}</span> : null}
                      </div>
                    </div>
                    <div className="note-editor-actions">
                      {draft.deleted && draft.id ? (
                        <Button variant="primary" icon="restore" loading={restoringId === draft.id} onClick={() => void restoreNote({ id: draft.id!, date: draft.date, code: draft.code || null, title: draft.title, body: draft.body, tags, version: draft.version ?? 1, deleted: true })}>
                          恢复笔记
                        </Button>
                      ) : (
                        <>
                          {draft.id ? (
                            <Button variant="ghost" icon="trash" size="sm" onClick={() => askDelete({ id: draft.id!, date: draft.date, code: draft.code || null, title: draft.title, body: draft.body, tags, version: draft.version ?? 1, deleted: false })}>
                              删除
                            </Button>
                          ) : null}
                          <Button variant="primary" icon="check" loading={savePending} disabled={!canSave} onClick={() => void submitSave()}>
                            {savePending ? '正在保存…' : draft.id ? '保存修改' : '保存笔记'}
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  {draft.deleted ? (
                    <Notice tone="info" title="这条笔记在回收站中">
                      回收站中的笔记为只读状态，恢复后才能继续编辑。恢复后会回到笔记列表。
                    </Notice>
                  ) : null}

                  {conflict ? (
                    <div className="conflict-panel" role="alert">
                      <div className="conflict-icon"><Icon name="alert" size={20} /></div>
                      <div className="conflict-main">
                        <div className="conflict-title">版本冲突：笔记已在其他会话中被修改</div>
                        <p className="conflict-desc">
                          {conflict.message}。本地编辑基于 <strong>v{draft.version ?? '?'}</strong>，你的未保存内容仍保留在下方编辑器中，尚未写入服务器。
                        </p>
                        {conflict.current ? (
                          <div className="conflict-server">
                            <span>服务器最新版本 <strong>v{conflict.current.version}</strong></span>
                            <span>更新于 {conflict.current.updatedAt ? fmtDateTime(conflict.current.updatedAt) : '未知时间'}</span>
                            <span>标题：{conflict.current.title || '未命名复盘'}</span>
                          </div>
                        ) : (
                          <p className="conflict-desc">尚未取得服务器最新版本。你可以先尝试重新保存或刷新列表。</p>
                        )}
                        <div className="conflict-actions">
                          <Button
                            size="sm"
                            variant="secondary"
                            icon="download"
                            disabled={!conflict.current || savePending || resolvingConflict}
                            onClick={loadLatestIntoDraft}
                          >
                            载入最新版本（放弃本地修改）
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            icon="edit"
                            loading={resolvingConflict || savePending}
                            disabled={!conflict.current}
                            onClick={() => void overwriteLatest()}
                          >
                            用本地内容覆盖最新版
                          </Button>
                        </div>
                        <p className="conflict-tip">覆盖会以服务器最新版本号为基准再次提交；若期间又发生变化，会再次提示冲突，不会静默覆盖。</p>
                      </div>
                    </div>
                  ) : null}

                  {saveError ? <Notice tone="error" title="保存失败，修改尚未写入">{saveError}</Notice> : null}
                  {saveNotice ? <Notice tone="success" title="保存成功">{saveNotice}</Notice> : null}

                  <fieldset className="note-form" disabled={savePending || resolvingConflict || draft.deleted}>
                    <div className="note-form-grid">
                      <Field label="复盘日期" htmlFor="note-date">
                        <input
                          id="note-date"
                          type="date"
                          value={draft.date}
                          onChange={(event) => editDraft({ date: event.target.value })}
                          required
                        />
                      </Field>
                      <Field label="关联证券代码" htmlFor="note-code" optional hint="格式：600519.SH，留空表示不关联个股">
                        <input
                          id="note-code"
                          value={draft.code}
                          onChange={(event) => editDraft({ code: normalizeCode(event.target.value) })}
                          placeholder="例如 600519.SH"
                          maxLength={10}
                          autoComplete="off"
                          autoCapitalize="characters"
                          spellCheck={false}
                        />
                      </Field>
                    </div>
                    <Field label="标题" htmlFor="note-title" hint={`${draft.title.length} / 120 字符 · 留空保存为“未命名复盘”`}>
                      <input
                        id="note-title"
                        value={draft.title}
                        onChange={(event) => editDraft({ title: event.target.value })}
                        placeholder="例如：缩量回踩，等待确认"
                        maxLength={120}
                        autoComplete="off"
                      />
                    </Field>
                    <Field label="标签" htmlFor="note-tags" hint="用逗号或空格分隔，最多 10 个；可带 # 号">
                      <input
                        id="note-tags"
                        value={draft.tagsText}
                        onChange={(event) => editDraft({ tagsText: event.target.value })}
                        placeholder="例如：复盘, 消费, 等待确认"
                        maxLength={300}
                        autoComplete="off"
                      />
                      {tags.length > 0 ? (
                        <div className="tag-list note-tags-preview">
                          {tags.map((tag) => <span className="tag" key={tag}>#{tag}</span>)}
                        </div>
                      ) : null}
                    </Field>
                    <Field label="复盘正文" htmlFor="note-body" hint={`纯文本保存与展示 · ${draft.body.length.toLocaleString('zh-CN')} / ${BODY_MAX.toLocaleString('zh-CN')} 字符`}>
                      <textarea
                        id="note-body"
                        className="note-body-input"
                        value={draft.body}
                        onChange={(event) => editDraft({ body: event.target.value })}
                        placeholder="记录今日盘面、交易逻辑、情绪观察与明日计划…"
                        maxLength={BODY_MAX}
                        rows={15}
                        spellCheck={false}
                      />
                    </Field>
                  </fieldset>

                  {!draft.deleted ? (
                    <div className="note-editor-foot">
                      <span><Icon name="shield" size={13} />笔记正文按纯文本存储；Markdown 符号不会被渲染为 HTML。</span>
                      <Button variant="primary" icon="check" loading={savePending} disabled={!canSave} onClick={() => void submitSave()}>
                        {savePending ? '正在保存…' : draft.id ? '保存修改' : '保存笔记'}
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </section>
          </div>
        </>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="移入回收站"
        confirmLabel="移入回收站"
        danger
        loading={deleting}
        onCancel={() => { if (!deleting) { setDeleteTarget(null); setDeleteError(''); } }}
        onConfirm={() => void confirmDelete()}
        message={
          <>
            <p>确定将 <strong>「{deleteTarget?.title || '未命名复盘'}」</strong>移入回收站吗？</p>
            <p className="muted">笔记不会被立即永久删除，可在“回收站”中恢复。</p>
            {deleteError ? <Notice tone="error" title="删除失败">{deleteError}</Notice> : null}
          </>
        }
      />
    </div>
  );
}
