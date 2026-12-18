/** Shared client-side API types. The backend may add fields; list/detail views keep them. */

export type Role = 'admin' | 'member' | string;

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  mfaEnabled: boolean;
  mfaRequired?: boolean;
  authLevel?: string | null;
}

export interface MeResponse {
  user: User;
  csrfToken: string;
  authLevel?: string;
}

export interface Session {
  user: User;
  csrfToken: string;
  authLevel?: string | null;
}

export interface MarketMeta {
  source?: string | null;
  asOf?: string | number | null;
  fetchedAt?: string | number | null;
  status?: string | null;
  errors?: unknown[];
  [key: string]: unknown;
}

export interface MarketEnvelope<T = unknown> {
  data: T;
  meta?: MarketMeta;
}

export interface WatchItem {
  code: string;
  name: string;
}

export interface WatchlistResponse {
  items: WatchItem[];
}

export type NoteTag = string;

export interface Note {
  id: string;
  date: string;
  code: string | null;
  title: string;
  body: string;
  tags: NoteTag[];
  version: number;
  deleted: boolean;
  createdAt?: number | string;
  updatedAt?: number | string;
}

export interface NoteListResponse {
  items: Note[];
}

export interface NoteResponse {
  note: Note;
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | string;

export interface JobProgressItem {
  at?: number | string;
  time?: number | string;
  stage?: string;
  message?: string;
  text?: string;
  detail?: string;
  percent?: number;
  [key: string]: unknown;
}

export interface Job {
  id: string;
  code: string;
  name: string;
  status: JobStatus;
  stage?: string | null;
  progress?: JobProgressItem[] | unknown;
  error?: string | null;
  model?: string | null;
  createdAt?: number | string;
  updatedAt?: number | string;
  startedAt?: number | string | null;
  finishedAt?: number | string | null;
  cancelRequested?: boolean;
  [key: string]: unknown;
}

export interface JobListResponse {
  items: Job[];
}

export interface JobResponse {
  job: Job;
}

export interface ReportSummary {
  id: string;
  title: string;
  source?: string | null;
  jobId?: string | null;
  createdAt?: number | string;
  provenance?: Record<string, unknown>;
  body?: string;
  [key: string]: unknown;
}

export interface ReportDetail extends ReportSummary {
  body: string;
}

export interface ReportListResponse {
  items: ReportSummary[];
}

export interface ReportResponse {
  report: ReportDetail;
}

export type InviteStatus = 'active' | 'used' | 'revoked' | 'expired' | string;

export interface Invite {
  id: string;
  status: InviteStatus;
  createdAt?: number | string;
  expiresAt?: number | string;
  usedAt?: number | string | null;
  revokedAt?: number | string | null;
  usedBy?: string | null;
  note?: string | null;
}

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: 'active' | 'disabled' | string;
  mfaEnabled: boolean;
  createdAt?: number | string;
  updatedAt?: number | string;
}

export interface AuditEvent {
  id: string;
  at?: number | string;
  actor_id?: string | null;
  actorId?: string | null;
  action: string;
  target_type?: string | null;
  targetType?: string | null;
  target_id?: string | null;
  targetId?: string | null;
  result?: string | null;
  detail?: string | null;
  [key: string]: unknown;
}

export interface ListResponse<T> {
  items: T[];
}
