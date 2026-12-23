import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Download, FileText, Play, RefreshCw, Sparkles, Square, Upload } from 'lucide-react';
import { api, errorMessage } from '../api';
import { useLive } from '../hooks';
import { classNames, fmtDateTime, isValidCode } from '../format';
import { smartNormalizeCode } from './TerminalPage';
import { downloadTextFile } from '../csv';
import type { Job, JobListResponse, ReportDetail, ReportListResponse, ReportResponse, ReportSummary } from '../types';
import {
  Badge,
  Btn,
  EmptyBox,
  ErrorBox,
  InlineAlert,
  ModalDialog,
  Spinner,
  useToast,
} from '../components/TerminalPrimitives';

function jobTone(status: string): { label: string; tone: 'up' | 'down' | 'accent' | 'gold' | 'neutral' } {
  if (status === 'succeeded') return { label: '已完成', tone: 'up' };
  if (status === 'running') return { label: '运行中', tone: 'accent' };
  if (status === 'queued') return { label: '排队中', tone: 'gold' };
  if (status === 'failed') return { label: '失败', tone: 'down' };
  if (status === 'cancelled') return { label: '已取消', tone: 'neutral' };
  return { label: status, tone: 'neutral' };
}

/** AI 研报任务与历史报告归档（#/reports）。 */
export function ReportsPage({ query }: { query: Record<string, string> }) {
  const toast = useToast();
  const [code, setCode] = useState(query.code || '600519.SH');
  const [name, setName] = useState(query.name || '贵州茅台');
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ReportDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importTitle, setImportTitle] = useState('');
  const [importBody, setImportBody] = useState('');
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (query.code) setCode(query.code);
    if (query.name) setName(query.name);
  }, [query.code, query.name]);

  const jobsLive = useLive<JobListResponse>((signal) => api<JobListResponse>('/api/jobs', { signal }), [], { pollMs: 5_000 });
  const reportsLive = useLive<ReportListResponse>((signal) => api<ReportListResponse>('/api/reports', { signal }), [], { pollMs: 10_000 });

  const jobs: Job[] = jobsLive.data?.items ?? [];
  const reports: ReportSummary[] = reportsLive.data?.items ?? [];

  const openReport = async (id: string) => {
    setSelectedId(id);
    setDetailLoading(true);
    try {
      const res = await api<ReportResponse>(`/api/reports/${encodeURIComponent(id)}`);
      setDetail(res.report);
    } catch (err) {
      toast(`读取报告失败：${errorMessage(err)}`, 'error');
    } finally {
      setDetailLoading(false);
    }
  };

  const launchJob = async (e: FormEvent) => {
    e.preventDefault();
    if (launching) return;
    setLaunchError('');
    const normalized = smartNormalizeCode(code);
    if (!isValidCode(normalized)) {
      setLaunchError('请输入有效的 6 位股票代码（如 600519 或 600519.SH）');
      return;
    }
    setLaunching(true);
    try {
      await api('/api/jobs', { method: 'POST', body: { code: normalized, name: name.trim() || normalized } });
      toast(`已发起 ${normalized} AI 研报任务`, 'success');
      jobsLive.refresh();
    } catch (err) {
      setLaunchError(errorMessage(err));
    } finally {
      setLaunching(false);
    }
  };

  const cancelJob = async (id: string) => {
    try {
      await api(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
      toast('已请求取消任务（当前阶段结束后停止）', 'info');
      jobsLive.refresh();
    } catch (err) {
      toast(`取消失败：${errorMessage(err)}`, 'error');
    }
  };

  const submitImport = async (e: FormEvent) => {
    e.preventDefault();
    if (importing || !importTitle.trim() || !importBody.trim()) return;
    setImporting(true);
    try {
      const res = await api<ReportResponse>('/api/reports/import', {
        method: 'POST',
        body: { title: importTitle.trim(), body: importBody, source: 'manual-import' },
      });
      setImportOpen(false);
      setImportTitle('');
      setImportBody('');
      setDetail(res.report);
      setSelectedId(res.report.id);
      toast('报告已导入归档', 'success');
      reportsLive.refresh();
    } catch (err) {
      toast(`导入失败：${errorMessage(err)}`, 'error');
    } finally {
      setImporting(false);
    }
  };

  const downloadReport = (r: ReportDetail) => {
    downloadTextFile(`${r.title.replace(/[\\/:*?"<>|]/g, '_')}.md`, r.body, 'text/markdown;charset=utf-8');
  };

  return (
    <div className="p-4 max-w-[1600px] mx-auto space-y-3">
      {/* 发起 AI 研究任务条 */}
      <form onSubmit={(e) => void launchJob(e)} className="rounded border border-terminal-border bg-terminal-panel p-3.5 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex items-center gap-1.5 mr-2 self-center">
            <Sparkles size={15} className="text-gold" />
            <span className="text-[13px] font-semibold text-terminal-text">AI 深度研究</span>
          </div>
          <label className="flex flex-col gap-1 text-[11px] text-terminal-muted">
            证券代码
            <input type="text" value={code} onChange={(e) => setCode(e.target.value)} className="t-input !py-1 w-32 num text-[12px]" />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-terminal-muted">
            标的简称
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} className="t-input !py-1 w-36 text-[12px]" />
          </label>
          <Btn type="submit" size="sm" variant="primary" loading={launching}>
            <Play size={12} />发起四阶段研报
          </Btn>
        </div>

        <div className="flex items-center gap-1.5">
          <Btn size="sm" variant="secondary" onClick={() => setImportOpen(true)}>
            <Upload size={12} />导入 Markdown 报告
          </Btn>
          <Btn size="sm" variant="ghost" onClick={() => { jobsLive.refresh(); reportsLive.refresh(); }}>
            <RefreshCw size={12} />
          </Btn>
        </div>
      </form>

      {launchError ? <InlineAlert tone="warn" title="任务未发起">{launchError}</InlineAlert> : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* 左栏：任务队列 + 报告归档列表 */}
        <div className="lg:col-span-4 space-y-3">
          {/* 任务队列 */}
          <div className="rounded border border-terminal-border bg-terminal-panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-terminal-border bg-terminal-panel-2/60 px-3 py-2">
              <span className="text-[12px] font-semibold text-terminal-text">研究任务队列</span>
              <span className="num text-[11px] text-terminal-muted">{jobs.length} 条</span>
            </div>
            <div className="max-h-56 overflow-y-auto divide-y divide-terminal-border/50">
              {jobs.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-terminal-muted">暂无研究任务</div>
              ) : (
                jobs.slice(0, 12).map((j) => {
                  const st = jobTone(j.status);
                  const active = j.status === 'queued' || j.status === 'running';
                  return (
                    <div key={j.id} className="px-3 py-2 text-[12px] space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-terminal-text truncate">{j.name} <span className="num text-[11px] text-terminal-muted">{j.code}</span></span>
                        <div className="flex items-center gap-1.5">
                          <Badge tone={st.tone}>{st.label}</Badge>
                          {active ? (
                            <Btn size="xs" variant="danger" onClick={() => void cancelJob(j.id)} aria-label="取消任务">
                              <Square size={10} />
                            </Btn>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-terminal-muted">
                        <span>{j.stage || j.error || '—'}</span>
                        <span className="num">{fmtDateTime(j.createdAt)}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* 报告列表 */}
          <div className="rounded border border-terminal-border bg-terminal-panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-terminal-border bg-terminal-panel-2/60 px-3 py-2">
              <span className="text-[12px] font-semibold text-terminal-text">研报归档</span>
              <span className="num text-[11px] text-terminal-muted">{reports.length} 份</span>
            </div>
            <div className="max-h-[420px] overflow-y-auto divide-y divide-terminal-border/50">
              {reportsLive.loading && !reportsLive.data ? (
                <div className="flex justify-center py-8"><Spinner /></div>
              ) : reportsLive.error && !reportsLive.data ? (
                <ErrorBox error={reportsLive.error} onRetry={reportsLive.refresh} />
              ) : reports.length === 0 ? (
                <EmptyBox title="暂无归档报告" description="配置模型后发起研报，或点击右上角手动导入旧报告。" />
              ) : (
                reports.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => void openReport(r.id)}
                    className={classNames(
                      'w-full text-left px-3 py-2.5 cursor-pointer border-l-2 transition-colors',
                      selectedId === r.id ? 'bg-accent/12 border-l-accent' : 'border-l-transparent hover:bg-terminal-panel-2/60',
                    )}
                  >
                    <div className="text-[12px] font-medium text-terminal-text truncate">{r.title}</div>
                    <div className="mt-1 flex items-center justify-between text-[10px] text-terminal-muted">
                      <span>{r.source || '归档'}</span>
                      <span className="num">{fmtDateTime(r.createdAt)}</span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>

        {/* 右栏：报告正文阅读器 */}
        <div className="lg:col-span-8 rounded border border-terminal-border bg-terminal-panel flex flex-col min-h-[520px]">
          {detailLoading ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-terminal-muted"><Spinner />正在读取正文…</div>
          ) : !detail ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-terminal-muted">
              <FileText size={26} className="text-terminal-border-strong" />
              <span className="text-[12px]">点击左侧任意一份研报查看正文与下载</span>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-terminal-border bg-terminal-panel-2/60 px-4 py-2.5">
                <div className="min-w-0">
                  <h3 className="text-[14px] font-semibold text-terminal-text truncate">{detail.title}</h3>
                  <div className="text-[11px] text-terminal-muted num">
                    来源：{detail.source || '—'} · 创建于 {fmtDateTime(detail.createdAt)}
                  </div>
                </div>
                <Btn size="xs" variant="secondary" onClick={() => downloadReport(detail)}>
                  <Download size={12} />下载 .md
                </Btn>
              </div>
              {!!detail.provenance?.snapshot && <details className="px-4 py-2 border-b border-terminal-border text-xs">
                <summary className="cursor-pointer text-gold">数据依据 · 生成时快照与缺失维度</summary>
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap">{JSON.stringify(detail.provenance.snapshot, null, 2)}</pre>
              </details>}
              <pre className="flex-1 overflow-auto p-4 text-[13px] leading-relaxed text-terminal-text-2 whitespace-pre-wrap font-sans">
                {detail.body}
              </pre>
            </>
          )}
        </div>
      </div>

      {/* 手动导入报告弹窗 */}
      <ModalDialog
        open={importOpen}
        title="导入历史 Markdown 报告"
        onClose={() => setImportOpen(false)}
        footer={
          <>
            <Btn variant="ghost" onClick={() => setImportOpen(false)}>取消</Btn>
            <Btn variant="primary" loading={importing} onClick={(e) => void submitImport(e as unknown as FormEvent)}>导入归档</Btn>
          </>
        }
      >
        <form onSubmit={(e) => void submitImport(e)} className="space-y-3">
          <label className="flex flex-col gap-1 text-[12px]">
            报告标题
            <input type="text" value={importTitle} onChange={(e) => setImportTitle(e.target.value)} placeholder="如：贵州茅台深度复盘" className="t-input" maxLength={160} />
          </label>
          <label className="flex flex-col gap-1 text-[12px]">
            报告正文（纯文本 / Markdown，最大 50 万字）
            <textarea value={importBody} onChange={(e) => setImportBody(e.target.value)} className="t-input min-h-[200px]" maxLength={500_000} />
          </label>
        </form>
      </ModalDialog>
    </div>
  );
}
