-- 盘后板块复盘与生命周期跟踪表（面向全体已登录成员只读共享，由每日收盘后定时任务或成员手动触发写入）

CREATE TABLE IF NOT EXISTS daily_review_runs (
  trade_date TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('ok','partial','failed','skipped_holiday')),
  trigger_source TEXT NOT NULL,
  summary_json TEXT NOT NULL DEFAULT '{}',
  markdown TEXT NOT NULL DEFAULT '',
  errors_json TEXT NOT NULL DEFAULT '[]',
  as_of TEXT,
  fetched_at TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daily_review_runs_date ON daily_review_runs(trade_date DESC);

CREATE TABLE IF NOT EXISTS theme_cycles (
  id TEXT PRIMARY KEY,
  theme_name TEXT NOT NULL,
  cycle_no INTEGER NOT NULL DEFAULT 1,
  start_date TEXT NOT NULL,
  start_prev_date TEXT,
  start_zt_count INTEGER NOT NULL,
  day_index INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('starting','active','faded')),
  last_trade_date TEXT NOT NULL,
  end_date TEXT,
  fade_reason TEXT,
  members_complete INTEGER NOT NULL DEFAULT 0 CHECK (members_complete IN (0,1)),
  members_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(theme_name, cycle_no)
);
CREATE INDEX IF NOT EXISTS idx_theme_cycles_status_date ON theme_cycles(status, last_trade_date DESC);
CREATE INDEX IF NOT EXISTS idx_theme_cycles_name ON theme_cycles(theme_name, cycle_no DESC);

CREATE TABLE IF NOT EXISTS theme_cycle_members (
  cycle_id TEXT NOT NULL REFERENCES theme_cycles(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  base_kind TEXT NOT NULL CHECK (base_kind IN ('start_day','position_first_board')),
  start_day_boards INTEGER,
  origin_first_board_date TEXT,
  base_date TEXT,
  base_price REAL,
  PRIMARY KEY(cycle_id, code)
);
CREATE INDEX IF NOT EXISTS idx_theme_cycle_members_cycle ON theme_cycle_members(cycle_id);

CREATE TABLE IF NOT EXISTS theme_daily_stats (
  cycle_id TEXT NOT NULL REFERENCES theme_cycles(id) ON DELETE CASCADE,
  trade_date TEXT NOT NULL,
  day_index INTEGER NOT NULL,
  is_start_day INTEGER NOT NULL CHECK (is_start_day IN (0,1)),
  status TEXT NOT NULL CHECK (status IN ('starting','active','faded')),
  zt_count INTEGER NOT NULL,
  yizi_count INTEGER NOT NULL,
  zb_count INTEGER NOT NULL,
  dt_count INTEGER NOT NULL,
  height_leader_json TEXT,
  top_gainer_json TEXT,
  over_40_json TEXT NOT NULL DEFAULT '[]',
  start_multi_board_json TEXT NOT NULL DEFAULT '[]',
  start_yizi_json TEXT NOT NULL DEFAULT '[]',
  start_over_30yi_zt_json TEXT NOT NULL DEFAULT '[]',
  dt_stocks_json TEXT NOT NULL DEFAULT '[]',
  fade_reason TEXT,
  notes_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  PRIMARY KEY(cycle_id, trade_date)
);
CREATE INDEX IF NOT EXISTS idx_theme_daily_stats_date ON theme_daily_stats(trade_date DESC, zt_count DESC);
