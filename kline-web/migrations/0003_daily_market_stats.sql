-- 日级市场基础统计持久化表：
-- 1. 永久保存每日全市场上涨/下跌家数（避免依赖会过期的 DO kv）
-- 2. 永久保存每日昨日炸板表现（含来源标记：kpl_zte=开盘啦张停表现 / em_qq_quote=东财炸板池+腾讯报价）
-- 3. 初始回填来自仓库本地历史存档（.crewai-data/daily_breadth.json，2026-12-01 至 2026-12-14）

CREATE TABLE IF NOT EXISTS daily_market_stats (
  trade_date TEXT PRIMARY KEY,
  up_count INTEGER,
  down_count INTEGER,
  breadth_source TEXT,
  prev_zb_perf REAL,
  prev_zb_source TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daily_market_stats_date ON daily_market_stats(trade_date DESC);

INSERT OR IGNORE INTO daily_market_stats (trade_date, up_count, down_count, breadth_source, updated_at) VALUES
  ('2026-12-01', 1533, 3904, 'seed_daily_breadth', 1797845000000),
  ('2026-12-02', 3803, 1598, 'seed_daily_breadth', 1797845000000),
  ('2026-12-03', 3534, 1866, 'seed_daily_breadth', 1797845000000),
  ('2026-12-04', 460, 5096, 'seed_daily_breadth', 1797845000000),
  ('2026-12-07', 1556, 3887, 'seed_daily_breadth', 1797845000000),
  ('2026-12-08', 5235, 312, 'seed_daily_breadth', 1797845000000),
  ('2026-12-09', 1024, 4463, 'seed_daily_breadth', 1797845000000),
  ('2026-12-10', 4671, 786, 'seed_daily_breadth', 1797845000000),
  ('2026-12-11', 2924, 2479, 'seed_daily_breadth', 1797845000000),
  ('2026-12-14', 3450, 1614, 'seed_daily_breadth', 1797845000000);
