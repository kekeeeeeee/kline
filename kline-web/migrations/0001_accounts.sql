CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  mfa_enabled INTEGER NOT NULL DEFAULT 0 CHECK (mfa_enabled IN (0,1)),
  mfa_secret_enc TEXT,
  pending_mfa_secret_enc TEXT,
  last_totp_step INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_hash TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  auth_level TEXT NOT NULL CHECK (auth_level IN ('password','full')),
  created_at INTEGER NOT NULL,
  idle_expires_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  reauth_at INTEGER,
  source_hash TEXT NOT NULL
);
CREATE INDEX sessions_by_user ON sessions(user_id);
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  code_hmac TEXT NOT NULL UNIQUE,
  code_enc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','used','revoked')),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_by TEXT REFERENCES users(id),
  used_at INTEGER,
  revoked_at INTEGER,
  note TEXT
);
CREATE INDEX invites_by_status ON invites(status, expires_at);
CREATE TABLE audit_events (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, actor_id TEXT, action TEXT NOT NULL,
  target_type TEXT, target_id TEXT, result TEXT NOT NULL,
  request_source_hash TEXT, detail TEXT
);
CREATE INDEX audit_by_time ON audit_events(at DESC);
CREATE TABLE rate_limits (
  scope TEXT NOT NULL, subject_hmac TEXT NOT NULL,
  window_start INTEGER NOT NULL, attempts INTEGER NOT NULL,
  PRIMARY KEY(scope, subject_hmac, window_start)
);
CREATE TABLE recovery_codes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hmac TEXT NOT NULL, used_at INTEGER, PRIMARY KEY(user_id, code_hmac)
);
CREATE TABLE password_resets (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hmac TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, used_at INTEGER,
  created_by TEXT NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL
);
CREATE TABLE watchlist (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(user_id, code)
);
CREATE TABLE notes (
  id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trade_date TEXT NOT NULL, code TEXT, title TEXT NOT NULL, body TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]', version INTEGER NOT NULL DEFAULT 1,
  deleted_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, id)
);
CREATE INDEX notes_by_user_date ON notes(user_id, trade_date DESC);
CREATE TABLE reports (
  id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, body TEXT NOT NULL, source TEXT NOT NULL, job_id TEXT,
  created_at INTEGER NOT NULL, provenance_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY(user_id, id)
);
CREATE INDEX reports_by_user_time ON reports(user_id, created_at DESC);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL, name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
  stage TEXT, progress_json TEXT NOT NULL DEFAULT '[]', error TEXT, model TEXT,
  started_at INTEGER, finished_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  cancel_requested INTEGER NOT NULL DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX jobs_by_user_time ON jobs(user_id, created_at DESC);
