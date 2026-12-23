-- V2 研究、预警与个人交易数据。所有私人记录均按 user_id 隔离。
CREATE TABLE IF NOT EXISTS daily_overview_series (
  trade_date TEXT PRIMARY KEY,
  temperature REAL,
  stage TEXT,
  profit_score REAL,
  loss_score REAL,
  zt_count INTEGER,
  dt_count INTEGER,
  zb_count INTEGER,
  seal_rate REAL,
  lianban_count INTEGER,
  max_board INTEGER,
  amount_yi REAL,
  up_count INTEGER,
  down_count INTEGER,
  rules_version TEXT NOT NULL,
  source TEXT NOT NULL,
  as_of TEXT,
  fetched_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok',
  errors_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_daily_overview_series_date ON daily_overview_series(trade_date DESC);

CREATE TABLE IF NOT EXISTS signal_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  rule_type TEXT NOT NULL,
  codes_json TEXT NOT NULL,
  threshold REAL,
  strategy_id TEXT,
  params_json TEXT NOT NULL DEFAULT '{}',
  cooldown_seconds INTEGER NOT NULL DEFAULT 1800,
  rearm INTEGER NOT NULL DEFAULT 0,
  channels_json TEXT NOT NULL DEFAULT '["inbox"]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signal_rules_user ON signal_rules(user_id, enabled, updated_at DESC);
CREATE TABLE IF NOT EXISTS signal_events (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES signal_rules(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  event_type TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  price REAL,
  score REAL,
  reason TEXT NOT NULL,
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signal_events_user ON signal_events(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS notification_channels (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_type TEXT NOT NULL,
  name TEXT NOT NULL,
  target_enc TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notification_channels_user ON notification_channels(user_id, enabled);

CREATE TABLE IF NOT EXISTS backtest_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  strategy_id TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  params_json TEXT NOT NULL,
  options_json TEXT NOT NULL,
  result_json TEXT,
  status TEXT NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_backtest_runs_user ON backtest_runs(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS trades (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy','sell')),
  trade_date TEXT NOT NULL,
  price REAL NOT NULL,
  quantity INTEGER NOT NULL,
  fee REAL NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  note_id TEXT,
  signal_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trades_user_date ON trades(user_id, trade_date DESC);

CREATE TABLE IF NOT EXISTS replay_training_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  trade_date TEXT NOT NULL,
  mode TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_replay_training_user ON replay_training_runs(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens(user_id, revoked_at, expires_at);
