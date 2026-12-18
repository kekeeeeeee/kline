import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorMessage } from './api';
import { useLive } from './hooks';
import {
  classNames,
  fmtDateTime,
  fmtNumber,
  isRecord,
  isValidCode,
  normalizeCode,
  pickField,
  pickNumber,
  safeText,
  toNumber,
} from './format';
import type {
  Job,
  JobListResponse,
  JobProgressItem,
  JobResponse,
  ReportDetail,
  ReportListResponse,
  ReportResponse,
  ReportSummary,
} from './types';
import {
  Button,
  ConfirmDialog,
  CopyButton,
  EmptyState,
  ErrorState,
  Field,
  Icon,
  LoadingBlock,
  Modal,
  Notice,
  RawData,
  useToast,
} from './ui';
import { downloadTextFile } from './csv';

const JOB_POLL_MS = 4000;
const REPORT_POLL_MS = 4000;
const REPORT_BODY_MAX = 500_000;

function isJobActive(job: Job): boolean {
  return job.status === 'queued' || job.status === 'running';
}

function jobStatusInfo(status: string): { label: string; pill: string } {
  switch (status) {
    case 'queued':
      return { label: '排队中', pill: 'pill-neutral' };
    case 'running':
      return { label: '进行中', pill: 'pill-blue' };
    case 'succeeded':
      return { label: '已完成', pill: 'pill-up' };
    case 'failed':
      return { label: '失败', pill: 'pill-down' };
    case 'cancelled':
      return { label: '已取消', pill: 'pill-neutral' };
    default:
      return { label: status || '未知状态', pill: 'pill-neutral' };
  }
}

interface ProgressEntry {
  at?: unknown;
  text: string;
  percent?: number | null;
}

function stringField(source: Record<string, unknown>, keys: readonly string[]): string {
  const value = pickField(source, keys);
  return typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : safeText(value);
}

function progressEntries(progress: unknown, depth = 0): ProgressEntry[] {
  if (progress === null || progress === undefined) return [];
  if (typeof progress === 'string') return progress.trim() ? [{ text: progress.trim() }] : [];
  if (Array.isArray(progress)) {
    const out: ProgressEntry[] = [];
    for (const item of progress) {
      if (typeof item === 'string') {
        if (item.trim()) out.push({ text: item.trim() });
      } else if (isRecord(item)) {
        const text = stringField(item, ['message', 'text', 'detail', 'label', 'stage', 'action', 'step', 'name', 'status']);
        if (!text) continue;
        out.push({
          text,
          at: pickField(item, ['at', 'time', 'timestamp', 'createdAt', 'ts', 'date']) ?? undefined,
          percent: pickNumber(item, ['percent', 'progress', 'pct']),
        });
      } else if (item !== null && item !== undefined) {
        out.push({ text: safeText(item) });
      }
    }
    return out;
  }
  if (isRecord(progress)) {
    if (depth < 2) {
      for (const key of ['steps', 'items', 'entries', 'events']) {
        const nested = progress[key];
        if (Array.isArray(nested)) {
          const out = progressEntries(nested, depth + 1);
          if (out.length > 0) return out;
        }
      }
    }
    const text = stringField(progress, ['message', 'text', 'detail', 'label', 'stage', 'action', 'step', 'status']);
    if (text) {
      return [{
        text,
        at: pickField(progress, ['at', 'time', 'timestamp', 'createdAt', 'ts', 'date']) ?? undefined,
        percent: pickNumber(progress, ['percent', 'progress', 'pct']),
      }];
    }
    // Unknown progress object shape: show its scalar entries instead of inventing a progress value.
    const entries: ProgressEntry[] = [];
    for (const [key, value] of Object.entries(progress)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        entries.push({ text: `${key}: ${safeText(value)}` });
      }
    }
    return entries;
  }
  return [{ text: safeText(progress) }];
}

function normalizeJob(job: Job | undefined | null): Job | null {
  if (!job || typeof job.id !== 'string') return null;
  return job;
}

function normalizeReportSummary(raw: unknown): ReportSummary | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  return {
    ...(raw as Record<string, unknown>),
    id: raw.id,
    title: typeof raw.title === 'string' ? raw.title : '未命名报告',
    createdAt: typeof raw.createdAt === 'number' || typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
  } as ReportSummary;
}

function normalizeReportDetail(raw: unknown): ReportDetail | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.body !== 'string') return null;
  return {
    ...(raw as Record<string, unknown>),
    id: raw.id,
    title: typeof raw.title === 'string' ? raw.title : '未命名报告',
    body: raw.body,
    createdAt: typeof raw.createdAt === 'number' || typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
  } as ReportDetail;
}

function sourceLabel(report: ReportSummary): string {
  if (report.source === 'manual-import') return '手动导入';
  if (typeof report.source === 'string' && report.source.trim()) return report.source;
  if (report.jobId) return '研究任务';
  return '来源未注明';
}

function safeFilename(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80);
  return cleaned || 'kline-report';
}

function ReportViewer({
  report,
  loading,
  error,
  onRetry,
  downloading,
  onDownload,
}: {
  report: ReportDetail | null;
  loading: boolean;
  error: unknown | null;
  onRetry: () => void;
  downloading: boolean;
  onDownload: (report: ReportDetail) => void;
}) {
  if (loading && !report) {
    return (
      <div className="report-viewer-body">
        <LoadingBlock label="正在加载报告正文…" rows={6} />
      </div>
    );
  }
  if (error && !report) {
    return (
      <div className="report-viewer-body">
        <ErrorState error={error} title="报告正文加载失败" onRetry={onRetry} />
      </div>
    );
  }
  if (!report) {
    return (
      <div className="report-viewer-body">
        <EmptyState
          icon="reports"
          title="选择一份报告查看正文"
          description="历史报告以 Markdown 原文按纯文本展示，不解析 HTML；可选择报告后复制全文或下载 .md 文件。"
        />
      </div>
    );
  }
  return (
    <div className="report-viewer-body">
      {error ? (
        <Notice tone="warn" title="正文刷新失败，当前展示已加载的内容" action={<Button size="sm" variant="ghost" icon="refresh" onClick={onRetry}>重试</Button>}>
          {errorMessage(error)}
        </Notice>
      ) : null}
      <div className="report-meta-row">
        <span className="pill pill-neutral"><span className="pill-dot" />{sourceLabel(report)}</span>
        {report.jobId ? <span className="report-job-id" title={report.jobId}>任务 {report.jobId.slice(0, 8)}</span> : null}
        <span className="muted small"><Icon name="clock" size={13} />{report.createdAt ? fmtDateTime(report.createdAt) : '创建时间未提供'}</span>
        <span className="report-meta-spacer" />
        <CopyButton text={report.body} label="复制全文" />
        <Button size="sm" variant="secondary" icon="download" loading={downloading} onClick={() => onDownload(report)}>下载 .md</Button>
      </div>
      <div className="report-plain-note">
        <Icon name="shield" size={13} />
        <span>以下为 Markdown 原文纯文本，未渲染为 HTML，防止脚本注入。</span>
      </div>
      <pre className="report-body" tabIndex={0} aria-label={`${report.title} 报告正文（纯文本）`}>{report.body}</pre>
    </div>
  );
}

export function ReportsPage({ query = {} }: { query?: Record<string, string> }) {
  const toast = useToast();
  const queryCode = normalizeCode(typeof query.code === 'string' ? query.code : '');
  const queryName = typeof query.name === 'string' ? query.name.trim().slice(0, 40) : '';
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [jobOverride, setJobOverride] = useState<Job | null>(null);

  const [jobCode, setJobCode] = useState(isValidCode(queryCode) ? queryCode : '');
  const [jobName, setJobName] = useState(isValidCode(queryCode) ? queryName : '');
  const [jobPending, setJobPending] = useState(false);
  const [jobFormError, setJobFormError] = useState('');
  const [jobActionError, setJobActionError] = useState('');
  const [cancelTarget, setCancelTarget] = useState<Job | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');

  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importTitle, setImportTitle] = useState('');
  const [importBody, setImportBody] = useState('');
  const [importError, setImportError] = useState('');
  useEffect(() => {
    if (!isValidCode(queryCode)) return;
    setJobCode(queryCode); setJobName(queryName);
  }, [queryCode, queryName]);
  const [importing, setImporting] = useState(false);
  const reportViewerRef = useRef<HTMLElement | null>(null);

  const jobsLive = useLive<{ items: Job[] }>(
    async (signal) => {
      const res = await api<JobListResponse>('/api/jobs', { signal });
      const items = Array.isArray(res?.items) ? res.items.map((job) => normalizeJob(job)).filter((job): job is Job => job !== null) : [];
      return { items };
    },
    [],
    { pollMs: JOB_POLL_MS },
  );
  const jobs = jobsLive.data?.items ?? [];
  const hasActiveJobs = jobs.some(isJobActive);

  const reportsLive = useLive<{ items: ReportSummary[] }>(
    async (signal) => {
      const res = await api<ReportListResponse>('/api/reports', { signal });
      const items = Array.isArray(res?.items) ? res.items.map(normalizeReportSummary).filter((r): r is ReportSummary => r !== null) : [];
      return { items };
    },
    [],
    { pollMs: hasActiveJobs ? REPORT_POLL_MS : 0 },
  );
  const reports = reportsLive.data?.items ?? [];

  const reportLive = useLive<{ report: ReportDetail } | null>(
    async (signal) => {
      if (!selectedReportId) return null;
      const res = await api<ReportResponse>(`/api/reports/${encodeURIComponent(selectedReportId)}`, { signal });
      const report = normalizeReportDetail(res?.report);
      if (!report) throw new Error('报告响应缺少正文，无法展示');
      return { report };
    },
    [selectedReportId],
    { enabled: Boolean(selectedReportId) },
  );
  const selectedReport = reportLive.data?.report && reportLive.data.report.id === selectedReportId ? reportLive.data.report : null;

  useEffect(() => {
    if (jobs.length > 0 && selectedJobId === null) setSelectedJobId(jobs[0]!.id);
  }, [jobs, selectedJobId]);

  useEffect(() => {
    if (reports.length > 0 && selectedReportId === null) setSelectedReportId(reports[0]!.id);
  }, [reports, selectedReportId]);

  const selectedJob = useMemo(() => {
    const fromList = selectedJobId ? jobs.find((job) => job.id === selectedJobId) : undefined;
    if (fromList) return fromList;
    if (jobOverride && jobOverride.id === selectedJobId) return jobOverride;
    return null;
  }, [jobs, selectedJobId, jobOverride]);

  const selectedJobEntries = useMemo(() => (selectedJob ? progressEntries(selectedJob.progress) : []), [selectedJob]);

  /* When the set of succeeded jobs changes, refresh reports once (the report may be inserted right after the status flips). */
  const succeededSignature = jobs.filter((job) => job.status === 'succeeded').map((job) => `${job.id}:${String(job.updatedAt ?? '')}`).join('|');
  const previousSucceededSignature = useRef('');
  useEffect(() => {
    if (previousSucceededSignature.current && previousSucceededSignature.current !== succeededSignature) {
      reportsLive.refresh();
    }
    previousSucceededSignature.current = succeededSignature;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [succeededSignature]);

  const activeJobCount = jobs.filter(isJobActive).length;
  const activeJob = jobs.find(isJobActive) ?? null;

  /* ----------------------------- actions ----------------------------- */

  const submitJob = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (jobPending) return;
    setJobFormError('');
    setJobActionError('');
    const code = normalizeCode(jobCode);
    const name = jobName.trim();
    if (!isValidCode(code)) {
      setJobFormError('请输入有效代码：6 位数字加 .SH / .SZ / .BJ，例如 600519.SH');
      return;
    }
    if (!name) {
      setJobFormError('请填写证券名称，便于在任务历史中识别');
      return;
    }
    if (name.length > 40) {
      setJobFormError('证券名称不能超过 40 个字符');
      return;
    }
    setJobPending(true);
    try {
      const res = await api<JobResponse>('/api/jobs', { method: 'POST', body: { code, name } });
      const job = normalizeJob(res?.job);
      if (!job) throw new Error('任务创建响应缺少任务 ID，无法确认是否已提交');
      setJobOverride(job);
      setSelectedJobId(job.id);
      setJobCode('');
      setJobName('');
      setJobFormError('');
      toast('研究任务已提交，等待后端执行', 'success');
      jobsLive.refresh();
    } catch (err) {
      setJobFormError(errorMessage(err));
    } finally {
      setJobPending(false);
    }
  };

  const askCancel = (job: Job) => {
    setCancelError('');
    setCancelTarget(job);
  };

  const confirmCancel = async () => {
    if (!cancelTarget || cancelling) return;
    setCancelling(true);
    setCancelError('');
    const target = cancelTarget;
    try {
      const res = await api<{ ok?: boolean; willStop?: string }>(`/api/jobs/${encodeURIComponent(target.id)}/cancel`, { method: 'POST' });
      setJobOverride((prev) => (prev && prev.id === target.id ? { ...prev, cancelRequested: true } : prev));
      setCancelTarget(null);
      toast(res?.willStop ? `已请求停止：${res.willStop}` : '已请求停止任务', 'info');
      jobsLive.refresh();
    } catch (err) {
      setCancelError(errorMessage(err));
    } finally {
      setCancelling(false);
    }
  };

  const selectReport = (id: string) => {
    if (id !== selectedReportId) {
      setSelectedReportId(id);
      if (window.innerWidth < 1100) {
        window.requestAnimationFrame(() => reportViewerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      }
    }
  };

  const downloadReport = async (report: ReportDetail) => {
    if (downloadingId) return;
    setDownloadingId(report.id);
    try {
      const text = await api<string>(`/api/reports/${encodeURIComponent(report.id)}/download`);
      if (typeof text !== 'string') throw new Error('下载接口未返回文本内容');
      const filename = `${safeFilename(report.title)}.md`;
      downloadTextFile(filename, text, 'text/markdown;charset=utf-8');
      toast(`已下载 ${filename}`, 'success');
    } catch (err) {
      toast(`下载失败：${errorMessage(err)}`, 'error');
    } finally {
      setDownloadingId(null);
    }
  };

  const openImport = () => {
    setImportTitle('');
    setImportBody('');
    setImportError('');
    setImportOpen(true);
  };

  const submitImport = async () => {
    if (importing) return;
    setImportError('');
    const title = importTitle.trim();
    const body = importBody;
    if (!title) {
      setImportError('请填写报告标题');
      return;
    }
    if (title.length > 160) {
      setImportError('报告标题不能超过 160 个字符');
      return;
    }
    if (!body.trim()) {
      setImportError('请粘贴报告正文（Markdown 或纯文本）');
      return;
    }
    if (body.length > REPORT_BODY_MAX) {
      setImportError(`报告正文不能超过 ${REPORT_BODY_MAX.toLocaleString('zh-CN')} 个字符`);
      return;
    }
    setImporting(true);
    try {
      const res = await api<ReportResponse>('/api/reports/import', { method: 'POST', body: { title, body } });
      const saved = normalizeReportDetail(res?.report);
      if (!saved) throw new Error('导入响应缺少报告内容，无法确认归档结果');
      reportsLive.setData((prev) => {
        const existing = prev?.items ?? [];
        const item: ReportSummary = { ...saved };
        return { items: [item, ...existing.filter((report) => report.id !== saved.id)] };
      });
      setSelectedReportId(saved.id);
      setImportOpen(false);
      setImportTitle('');
      setImportBody('');
      toast('报告已导入并归档', 'success');
      reportsLive.refresh();
    } catch (err) {
      setImportError(errorMessage(err));
    } finally {
      setImporting(false);
    }
  };

  const refreshAll = () => {
    jobsLive.refresh();
    reportsLive.refresh();
    reportLive.refresh();
  };

  /* ----------------------------- render ------------------------------ */

  return (
    <div className="page-body">
      <div className="page-toolbar">
        <div className="page-toolbar-copy">
          <span className="count-chip"><Icon name="sparkles" size={14} />任务 <strong>{jobs.length}</strong> · 进行中 <strong>{activeJobCount}</strong></span>
          <span className="page-toolbar-sep" aria-hidden="true" />
          <span className="muted small">
            {hasActiveJobs ? '任务进行中：每 4 秒轮询任务进度与报告列表，仅在页面可见时运行' : '无进行中任务 · 页面可见时每 4 秒检查任务列表，后台标签页暂停'}
          </span>
        </div>
        <div className="page-toolbar-actions">
          <Button icon="refresh" size="sm" loading={jobsLive.refreshing || reportsLive.refreshing} onClick={refreshAll}>刷新</Button>
          <Button icon="filePlus" size="sm" variant="primary" onClick={openImport}>导入报告</Button>
        </div>
      </div>

      <div className="research-layout">
        <div className="research-col">
          <section className="card job-create-card" aria-labelledby="job-create-title">
            <div className="card-head">
              <div>
                <div className="eyebrow">RESEARCH JOB</div>
                <h2 className="card-title" id="job-create-title">发起研究任务</h2>
              </div>
              <span className="card-note">由后端模型服务执行</span>
            </div>
            <form className="job-create-form" onSubmit={(event) => void submitJob(event)} noValidate>
              <div className="job-form-fields">
                <Field label="证券代码" htmlFor="job-code">
                  <input
                    id="job-code"
                    value={jobCode}
                    onChange={(event) => { setJobCode(normalizeCode(event.target.value)); if (jobFormError) setJobFormError(''); }}
                    placeholder="600519.SH"
                    maxLength={10}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    disabled={jobPending}
                  />
                </Field>
                <Field label="证券名称" htmlFor="job-name">
                  <input
                    id="job-name"
                    value={jobName}
                    onChange={(event) => { setJobName(event.target.value); if (jobFormError) setJobFormError(''); }}
                    placeholder="贵州茅台"
                    maxLength={40}
                    autoComplete="off"
                    disabled={jobPending}
                  />
                </Field>
                <Button type="submit" variant="primary" icon="sparkles" loading={jobPending} disabled={Boolean(activeJob)}>
                  {jobPending ? '正在提交…' : '发起研究'}
                </Button>
              </div>
            </form>
            {jobFormError ? <div className="form-error-line" role="alert"><Icon name="alert" size={14} />{jobFormError}</div> : null}
            {activeJob ? (
              <Notice tone="info" title="已有研究任务正在进行">
                {activeJob.name || activeJob.code}（{activeJob.code}）当前状态：{jobStatusInfo(activeJob.status).label}。完成后才能发起下一个任务。
              </Notice>
            ) : (
              <p className="job-create-hint muted small">提交成功只代表任务已进入后端队列；进度与结果以任务详情、报告列表中的后端数据为准，不会在本地伪造完成状态。</p>
            )}
          </section>

          {jobActionError ? <Notice tone="error" title="任务操作失败">{jobActionError}</Notice> : null}

          <section className="card job-detail-card" aria-labelledby="job-detail-title">
            <div className="card-head">
              <div>
                <div className="eyebrow">TASK DETAIL</div>
                <h2 className="card-title" id="job-detail-title">任务详情</h2>
              </div>
              {selectedJob ? (
                <span className={classNames('pill', jobStatusInfo(selectedJob.status).pill)}>
                  <span className="pill-dot" />{jobStatusInfo(selectedJob.status).label}
                </span>
              ) : null}
            </div>

            {jobsLive.error && !jobsLive.data ? (
              <ErrorState error={jobsLive.error} title="任务列表加载失败" onRetry={jobsLive.refresh} />
            ) : !selectedJob ? (
              jobsLive.loading && !jobsLive.data ? (
                <LoadingBlock label="正在加载任务列表…" rows={3} />
              ) : (
                <EmptyState
                  compact
                  icon="sparkles"
                  title="还没有研究任务"
                  description="在上方填写证券代码与名称后发起任务；已有报告可通过“导入报告”归档。"
                />
              )
            ) : (
              <>
                {jobsLive.error ? (
                  <Notice tone="warn" title="任务刷新失败，当前展示上一次成功获取的数据" action={<Button size="sm" variant="ghost" icon="refresh" onClick={jobsLive.refresh}>重试</Button>}>
                    {errorMessage(jobsLive.error)}
                  </Notice>
                ) : null}
                <div className="job-detail-head">
                  <div>
                    <div className="job-title-line">
                      <h3>{selectedJob.name || '未命名证券'}</h3>
                      <span className="code-raw">{selectedJob.code}</span>
                    </div>
                    <div className="job-subline">
                      {selectedJob.model ? <span className="job-model"><Icon name="sparkles" size={13} />模型：{selectedJob.model}</span> : null}
                      {selectedJob.createdAt ? <span className="muted small">创建 {fmtDateTime(selectedJob.createdAt)}</span> : null}
                    </div>
                  </div>
                  {isJobActive(selectedJob) ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon="cancel"
                      disabled={Boolean(selectedJob.cancelRequested)}
                      onClick={() => askCancel(selectedJob)}
                    >
                      {selectedJob.cancelRequested ? '已请求停止' : '停止任务'}
                    </Button>
                  ) : null}
                </div>

                {selectedJob.cancelRequested && isJobActive(selectedJob) ? (
                  <Notice tone="info" title="已请求停止，等待后端结束当前步骤">
                    当前模型请求结束后停止，不会自动重发。任务状态仍以后端返回为准。
                  </Notice>
                ) : null}

                {selectedJob.error ? (
                  <Notice tone="error" title="任务执行失败">
                    {typeof selectedJob.error === 'string' ? selectedJob.error : safeText(selectedJob.error)}
                  </Notice>
                ) : null}

                {selectedJob.status === 'failed' && !selectedJob.error ? (
                  <Notice tone="error" title="任务执行失败">后端未返回具体错误信息，请稍后重试或查看原始任务 JSON。</Notice>
                ) : null}

                {selectedJob.stage ? (
                  <div className="job-stage-line"><span className="job-stage-label">当前阶段</span><span>{selectedJob.stage}</span></div>
                ) : null}

                <div className="job-timeline-wrap">
                  <div className="job-timeline-title">阶段进度</div>
                  {selectedJobEntries.length > 0 ? (
                    <ol className="job-timeline">
                      {selectedJobEntries.map((entry, index) => (
                        <li key={`${index}-${entry.text.slice(0, 20)}`} className={index === selectedJobEntries.length - 1 ? 'current' : ''}>
                          <span className="job-timeline-dot" aria-hidden="true" />
                          <div className="job-timeline-main">
                            <div className="job-timeline-text">{entry.text}</div>
                            <div className="job-timeline-meta">
                              {entry.at ? <span><Icon name="clock" size={12} />{fmtDateTime(entry.at)}</span> : null}
                              {entry.percent !== null && entry.percent !== undefined ? <span>{fmtNumber(entry.percent, 0)}%</span> : null}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="muted small">{isJobActive(selectedJob) ? '后端尚未返回阶段记录，任务可能仍在排队。' : '后端未返回阶段记录。'}</p>
                  )}
                </div>

                <dl className="job-times">
                  {selectedJob.createdAt ? <div><dt>创建</dt><dd>{fmtDateTime(selectedJob.createdAt)}</dd></div> : null}
                  {selectedJob.startedAt ? <div><dt>开始</dt><dd>{fmtDateTime(selectedJob.startedAt)}</dd></div> : null}
                  {selectedJob.finishedAt ? <div><dt>结束</dt><dd>{fmtDateTime(selectedJob.finishedAt)}</dd></div> : null}
                  {selectedJob.updatedAt ? <div><dt>更新</dt><dd>{fmtDateTime(selectedJob.updatedAt)}</dd></div> : null}
                </dl>

                <RawData data={selectedJob} title="任务原始 JSON" note="后端返回的完整任务对象" />
              </>
            )}
          </section>

          <section className="card job-history-card" aria-labelledby="job-history-title">
            <div className="card-head">
              <div>
                <div className="eyebrow">JOB HISTORY</div>
                <h2 className="card-title" id="job-history-title">任务历史</h2>
              </div>
              <span className="card-note">{jobs.length} 条</span>
            </div>
            {!jobsLive.data ? (
              jobsLive.loading ? <LoadingBlock label="正在加载任务历史…" rows={3} /> : null
            ) : jobs.length === 0 ? (
              <EmptyState compact icon="sparkles" title="暂无任务历史" description="发起的研究任务会出现在这里，可点击切换查看详情。" />
            ) : (
              <div className="job-history-list">
                {jobs.map((job) => {
                  const info = jobStatusInfo(job.status);
                  return (
                    <button
                      type="button"
                      key={job.id}
                      className={classNames('job-history-item', selectedJobId === job.id && 'active')}
                      onClick={() => setSelectedJobId(job.id)}
                      aria-current={selectedJobId === job.id ? 'true' : undefined}
                    >
                      <span className="job-history-main">
                        <span className="job-history-name">{job.name || '未命名证券'}<span className="code-raw">{job.code}</span></span>
                        <span className="job-history-sub">
                          <span className={classNames('pill', info.pill, 'pill-sm')}><span className="pill-dot" />{info.label}</span>
                          {job.stage ? <span className="job-history-stage">{job.stage}</span> : null}
                        </span>
                      </span>
                      <span className="job-history-side">
                        <span className="muted small">{job.createdAt ? fmtDateTime(job.createdAt) : '—'}</span>
                        <Icon name="chevronRight" size={15} />
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <div className="research-col">
          <section className="card reports-list-card" aria-labelledby="reports-list-title">
            <div className="card-head">
              <div>
                <div className="eyebrow">REPORT ARCHIVE</div>
                <h2 className="card-title" id="reports-list-title">历史报告</h2>
              </div>
              <span className="card-note">
                {reports.length} 份{hasActiveJobs ? ' · 任务进行中，自动刷新' : ''}
              </span>
            </div>

            {reportsLive.error && !reportsLive.data ? (
              <ErrorState error={reportsLive.error} title="历史报告加载失败" onRetry={reportsLive.refresh} />
            ) : reportsLive.loading && !reportsLive.data ? (
              <LoadingBlock label="正在加载历史报告…" rows={4} />
            ) : reports.length === 0 ? (
              <EmptyState
                icon="reports"
                title="还没有历史报告"
                description="研究任务完成后，报告会出现在这里；已有的 Markdown 报告也可以通过“导入报告”归档。"
                action={<Button size="sm" variant="secondary" icon="filePlus" onClick={openImport}>导入报告</Button>}
              />
            ) : (
              <>
                {reportsLive.error ? (
                  <Notice tone="warn" title="报告列表刷新失败，当前展示上一次成功获取的内容" action={<Button size="sm" variant="ghost" icon="refresh" onClick={reportsLive.refresh}>重试</Button>}>
                    {errorMessage(reportsLive.error)}
                  </Notice>
                ) : null}
                <div className="reports-list">
                  {reports.map((report) => (
                    <button
                      type="button"
                      key={report.id}
                      className={classNames('report-list-item', selectedReportId === report.id && 'active')}
                      onClick={() => selectReport(report.id)}
                      aria-current={selectedReportId === report.id ? 'true' : undefined}
                    >
                      <span className="report-list-icon"><Icon name="reports" size={17} /></span>
                      <span className="report-list-main">
                        <span className="report-list-title">{report.title || '未命名报告'}</span>
                        <span className="report-list-meta">
                          <span>{sourceLabel(report)}</span>
                          {report.createdAt ? <><span className="meta-dot" aria-hidden="true" />{fmtDateTime(report.createdAt)}</> : null}
                        </span>
                      </span>
                      <Icon name="chevronRight" size={15} />
                    </button>
                  ))}
                </div>
              </>
            )}
          </section>

          <section className="card report-viewer-card" aria-labelledby="report-viewer-title" ref={reportViewerRef}>
            <div className="card-head">
              <div className="report-heading-main">
                <div className="eyebrow">REPORT</div>
                <h2 className="card-title" id="report-viewer-title">{selectedReport?.title || '报告正文'}</h2>
              </div>
            </div>
            <ReportViewer
              report={selectedReport}
              loading={Boolean(selectedReportId) && reportLive.loading}
              error={reportLive.error}
              onRetry={reportLive.refresh}
              downloading={Boolean(selectedReport && downloadingId === selectedReport.id)}
              onDownload={(report) => void downloadReport(report)}
            />
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title="停止研究任务"
        confirmLabel="请求停止"
        danger
        loading={cancelling}
        onCancel={() => { if (!cancelling) { setCancelTarget(null); setCancelError(''); } }}
        onConfirm={() => void confirmCancel()}
        message={
          <>
            <p>确定停止 <strong>{cancelTarget?.name || cancelTarget?.code}</strong> 的研究任务吗？</p>
            <p className="muted">任务会在当前模型请求结束后停止，不会自动重发；最终状态以后端返回为准。</p>
            {cancelError ? <Notice tone="error" title="停止请求失败">{cancelError}</Notice> : null}
          </>
        }
      />

      <Modal
        open={importOpen}
        onClose={() => { if (!importing) setImportOpen(false); }}
        title="导入历史报告"
        description="将已有的 Markdown 研究底稿归档到报告库；导入时不会重新生成内容。"
        size="lg"
        closeOnBackdrop={!importing}
        footer={
          <>
            <Button variant="ghost" onClick={() => setImportOpen(false)} disabled={importing}>取消</Button>
            <Button variant="primary" icon="filePlus" loading={importing} onClick={() => void submitImport()}>导入并归档</Button>
          </>
        }
      >
        <div className="import-form">
          {importError ? <Notice tone="error" title="导入失败">{importError}</Notice> : null}
          <Field label="报告标题" htmlFor="import-title" hint={`${importTitle.length} / 160 字符`}>
            <input
              id="import-title"
              value={importTitle}
              onChange={(event) => { setImportTitle(event.target.value); if (importError) setImportError(''); }}
              placeholder="例如：贵州茅台 2026 年三季报复盘"
              maxLength={160}
              autoComplete="off"
              disabled={importing}
              data-autofocus
            />
          </Field>
          <Field label="报告正文（Markdown / 纯文本）" htmlFor="import-body" hint={`${importBody.length.toLocaleString('zh-CN')} / ${REPORT_BODY_MAX.toLocaleString('zh-CN')} 字符 · 原样保存，展示时按纯文本呈现`}>
            <textarea
              id="import-body"
              className="import-body-input"
              value={importBody}
              onChange={(event) => { setImportBody(event.target.value); if (importError) setImportError(''); }}
              placeholder="# 标题&#10;&#10;粘贴已有报告的 Markdown 原文…"
              rows={14}
              spellCheck={false}
              disabled={importing}
            />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
