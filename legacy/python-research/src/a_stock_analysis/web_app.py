import io
import json
import os
import re
import sys
import threading
import urllib.parse
import webbrowser
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

CURRENT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = CURRENT_DIR.parent.parent
REPORTS_DIR = PROJECT_ROOT / "reports"
REPORTS_DIR.mkdir(parents=True, exist_ok=True)

if str(CURRENT_DIR) not in sys.path:
    sys.path.insert(0, str(CURRENT_DIR))

from dotenv import load_dotenv

load_dotenv(PROJECT_ROOT / ".env")

from auction_screener import screen_auction_breakout
from market_dashboard import get_market_overview
from stats_table import get_daily_stats

ANSI_ESCAPE_RE = re.compile(r"\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])")

STATE_LOCK = threading.Lock()
TASK_STATE = {
    "status": "idle",
    "inputs": None,
    "started_at": None,
    "finished_at": None,
    "logs": [],
    "result": "",
    "report_file": None,
    "error": "",
}


class LogCaptureStream(io.TextIOBase):
    def __init__(self, original_stream):
        self._original = original_stream
        self._buffer = ""

    def write(self, s):
        if not s:
            return 0
        try:
            self._original.write(s)
            self._original.flush()
        except Exception:
            pass

        clean = ANSI_ESCAPE_RE.sub("", s).replace("\r\n", "\n").replace("\r", "\n")
        self._buffer += clean
        if "\n" in self._buffer:
            lines = self._buffer.split("\n")
            self._buffer = lines.pop()
            with STATE_LOCK:
                for line in lines:
                    stripped = line.rstrip()
                    if stripped:
                        TASK_STATE["logs"].append(stripped)
                if len(TASK_STATE["logs"]) > 2000:
                    TASK_STATE["logs"] = TASK_STATE["logs"][-2000:]
        return len(s)

    def flush(self):
        if self._buffer.strip():
            with STATE_LOCK:
                TASK_STATE["logs"].append(self._buffer.strip())
            self._buffer = ""
        try:
            self._original.flush()
        except Exception:
            pass


def _sanitize_filename(text: str) -> str:
    return re.sub(r'[\\/:*?"<>|\s]+', "_", text).strip("_")


def _run_analysis_worker(inputs: dict):
    orig_stdout, orig_stderr = sys.stdout, sys.stderr
    cap_out = LogCaptureStream(orig_stdout)
    cap_err = LogCaptureStream(orig_stderr)
    sys.stdout = cap_out
    sys.stderr = cap_err

    try:
        with STATE_LOCK:
            TASK_STATE["logs"].append(
                f"[{datetime.now().strftime('%H:%M:%S')}] 开始分析：{inputs['company_name']} ({inputs['stock_code']} / {inputs['market']})"
            )

        from crew import AStockAnalysisCrew

        crew_output = AStockAnalysisCrew().crew().kickoff(inputs=inputs)
        result_text = str(crew_output)

        ts = datetime.now().strftime("%Y%m%d_%H%M%S")
        safe_code = _sanitize_filename(inputs["stock_code"])
        safe_name = _sanitize_filename(inputs["company_name"])
        filename = f"{ts}_{safe_code}_{safe_name}.md"
        report_path = REPORTS_DIR / filename

        header = (
            f"# {inputs['company_name']}（{inputs['stock_code']}）智能分析报告\n\n"
            f"- 市场：{inputs['market']}\n"
            f"- 生成时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n\n"
            f"---\n\n"
        )
        report_path.write_text(header + result_text, encoding="utf-8")

        with STATE_LOCK:
            TASK_STATE["status"] = "done"
            TASK_STATE["finished_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            TASK_STATE["result"] = header + result_text
            TASK_STATE["report_file"] = filename
            TASK_STATE["logs"].append(
                f"[{datetime.now().strftime('%H:%M:%S')}] 分析完成，报告已保存至 reports/{filename}"
            )
    except Exception as exc:
        with STATE_LOCK:
            TASK_STATE["status"] = "error"
            TASK_STATE["finished_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            TASK_STATE["error"] = f"{type(exc).__name__}: {exc}"
            TASK_STATE["logs"].append(
                f"[{datetime.now().strftime('%H:%M:%S')}] 运行失败：{type(exc).__name__}: {exc}"
            )
    finally:
        cap_out.flush()
        cap_err.flush()
        sys.stdout = orig_stdout
        sys.stderr = orig_stderr


HTML_PAGE = r"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>情绪周期看盘台 · A股智能分析系统</title>
  <style>
    :root {
      --bg: #f4f6f9;
      --card: #ffffff;
      --border: #e5e7eb;
      --text: #111827;
      --muted: #6b7280;
      --up: #dc2626;
      --up-bg: #fef2f2;
      --down: #16a34a;
      --down-bg: #f0fdf4;
      --warn: #d97706;
      --warn-bg: #fffbeb;
      --accent: #2563eb;
      --accent-bg: #eff6ff;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      font-size: 13px;
      line-height: 1.5;
    }
    .topbar {
      background: #ffffff;
      border-bottom: 1px solid var(--border);
      padding: 10px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 14px;
      position: sticky;
      top: 0;
      z-index: 20;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .brand-tag {
      background: #111827;
      color: #fff;
      font-weight: 700;
      padding: 4px 8px;
      border-radius: 6px;
      font-size: 12px;
    }
    .brand-title { font-size: 16px; font-weight: 700; }
    .brand-sub { font-size: 11px; color: var(--muted); }
    .ticker-strip {
      display: flex;
      align-items: center;
      gap: 18px;
      flex-wrap: wrap;
    }
    .ticker-item { display: flex; flex-direction: column; }
    .ticker-label { font-size: 11px; color: var(--muted); }
    .ticker-val { font-size: 14px; font-weight: 700; }
    .up { color: var(--up); }
    .down { color: var(--down); }
    .flat { color: var(--warn); }
    .top-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .btn {
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: #fff;
      color: var(--text);
      cursor: pointer;
      font-size: 12px;
      font-weight: 500;
    }
    .btn:hover { border-color: #9ca3af; background: #f9fafb; }
    .btn-dark { background: #111827; color: #fff; border-color: #111827; }
    .btn-dark:hover { background: #1f2937; }
    .btn-primary { background: var(--accent); color: #fff; border-color: var(--accent); }
    .btn-primary:hover { background: #1d4ed8; }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }

    .nav-bar {
      background: #fff;
      border-bottom: 1px solid var(--border);
      padding: 0 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .nav-tabs { display: flex; gap: 6px; }
    .nav-tab {
      padding: 10px 14px;
      border: none;
      background: transparent;
      cursor: pointer;
      font-size: 13px;
      font-weight: 600;
      color: var(--muted);
      border-bottom: 2px solid transparent;
    }
    .nav-tab.active {
      color: var(--text);
      border-bottom-color: #111827;
    }

    .container {
      max-width: 1520px;
      margin: 0 auto;
      padding: 14px 18px 28px;
    }
    .hidden { display: none !important; }

    /* 看盘台栅格 */
    .grid-top {
      display: grid;
      grid-template-columns: 1.65fr 1fr;
      gap: 14px;
      margin-bottom: 14px;
    }
    .grid-mid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 14px;
      margin-bottom: 14px;
    }
    .grid-bot {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
    }
    @media (max-width: 1200px) {
      .grid-top, .grid-bot { grid-template-columns: 1fr; }
      .grid-mid { grid-template-columns: repeat(2, 1fr); }
    }
    @media (max-width: 680px) {
      .grid-mid { grid-template-columns: 1fr; }
    }

    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 12px;
    }
    .card-title { font-size: 14px; font-weight: 700; }
    .pill {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
    }
    .pill-up { background: var(--up-bg); color: var(--up); border: 1px solid #fecaca; }
    .pill-down { background: var(--down-bg); color: var(--down); border: 1px solid #bbf7d0; }
    .pill-warn { background: var(--warn-bg); color: var(--warn); border: 1px solid #fde68a; }

    /* 8大核心指标 */
    .kpi-row {
      display: grid;
      grid-template-columns: repeat(8, 1fr);
      gap: 8px;
      margin-bottom: 14px;
    }
    @media (max-width: 900px) { .kpi-row { grid-template-columns: repeat(4, 1fr); } }
    .kpi {
      background: #fafafa;
      border: 1px solid #f0f0f0;
      border-radius: 8px;
      padding: 8px 10px;
    }
    .kpi-label { font-size: 11px; color: var(--muted); }
    .kpi-num { font-size: 20px; font-weight: 700; margin-top: 2px; }

    /* 8阶段周期条 */
    .stage-track {
      display: grid;
      grid-template-columns: repeat(8, 1fr);
      gap: 6px;
      margin-bottom: 14px;
    }
    .stage-step {
      text-align: center;
      font-size: 11px;
      color: var(--muted);
    }
    .stage-bar {
      height: 6px;
      border-radius: 999px;
      background: #e5e7eb;
      margin-bottom: 4px;
    }
    .stage-step.active { color: var(--up); font-weight: 700; }
    .stage-step.active .stage-bar { background: var(--up); }

    .summary-banner {
      background: var(--up-bg);
      border: 1px solid #fecaca;
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 13px;
      margin-bottom: 12px;
    }
    .insight-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
    }
    @media (max-width: 900px) { .insight-grid { grid-template-columns: repeat(2, 1fr); } }
    .insight-box {
      background: #f9fafb;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px;
      font-size: 12px;
    }
    .insight-box strong { display: block; margin-bottom: 4px; color: var(--text); }

    /* 仪表盘 */
    .gauge-wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
      margin: 4px 0 10px;
    }
    .gauge-score {
      font-size: 24px;
      font-weight: 800;
      margin-top: -18px;
    }
    .mini-bars {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 8px;
    }
    .mini-bar-item { font-size: 11px; }
    .mini-bar-top { display: flex; justify-content: space-between; color: var(--muted); margin-bottom: 3px; }
    .bar-bg { height: 6px; background: #e5e7eb; border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; }

    /* 中排卡片细节 */
    .pos-big { font-size: 28px; font-weight: 800; }
    .pos-sub-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
      margin-top: 12px;
    }
    .pos-sub-box {
      background: #f9fafb;
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 8px 4px;
      text-align: center;
    }
    .kv-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 8px;
      font-size: 12px;
    }
    .kv-name { width: 68px; color: var(--muted); flex-shrink: 0; }
    .kv-track { flex: 1; height: 7px; background: #e5e7eb; border-radius: 999px; overflow: hidden; }
    .kv-val { width: 64px; text-align: right; font-weight: 600; flex-shrink: 0; }

    /* CrewAI 分析视图 */
    .crew-layout {
      display: grid;
      grid-template-columns: 330px 1fr;
      gap: 14px;
    }
    @media (max-width: 960px) { .crew-layout { grid-template-columns: 1fr; } }
    .field { margin-bottom: 10px; }
    .field label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 4px; }
    .field input, .field select {
      width: 100%;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 6px;
      font-size: 13px;
    }
    .report-list { list-style: none; padding: 0; margin: 0; max-height: 280px; overflow-y: auto; }
    .report-list li {
      padding: 7px 9px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 12px;
      border: 1px solid transparent;
      word-break: break-all;
    }
    .report-list li:hover { background: #f3f4f6; }
    .report-list li.active { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); font-weight: 600; }
    .log-box {
      background: #0f172a;
      color: #e2e8f0;
      border-radius: 8px;
      padding: 12px;
      height: 540px;
      overflow-y: auto;
      font-family: Consolas, monospace;
      font-size: 12px;
      white-space: pre-wrap;
    }
    .report-box {
      background: #fff;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 18px 22px;
      min-height: 540px;
      max-height: 75vh;
      overflow-y: auto;
    }
    .report-box h1 { font-size: 20px; border-bottom: 1px solid var(--border); padding-bottom: 6px; }
    .report-box h2 { font-size: 16px; margin-top: 1.2em; }
    .report-box h3 { font-size: 14px; color: var(--accent); }
    .report-box pre { background: #f8fafc; padding: 10px; border-radius: 6px; overflow-x: auto; border: 1px solid var(--border); }

    /* 基础数据统计表（仿 Excel 配色） */
    .stats-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
      margin-bottom: 12px;
    }
    .stats-filters {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .stats-filters input[type="date"] {
      padding: 5px 8px;
      border: 1px solid var(--border);
      border-radius: 6px;
      font-size: 12px;
    }
    .stats-table-wrap {
      overflow-x: auto;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: #fff;
    }
    table.stats-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.5px;
      white-space: nowrap;
    }
    table.stats-table th {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      padding: 8px 9px;
      font-weight: 700;
      text-align: center;
      color: #111827;
    }
    table.stats-table td {
      border: 1px solid #d1d5db;
      padding: 7px 9px;
      text-align: center;
    }
    table.stats-table tbody tr:nth-child(odd) { background: #d9ead3; }
    table.stats-table tbody tr:nth-child(even) { background: #ffffff; }
    table.stats-table tbody tr:hover { background: #fef9c3; }
    table.stats-table td.top-col {
      text-align: left;
      white-space: normal;
      min-width: 220px;
      max-width: 340px;
      font-weight: 600;
      line-height: 1.45;
    }
    .tag-high {
      display: inline-block;
      background: #fef2f2;
      color: #b91c1c;
      border: 1px solid #fecaca;
      border-radius: 4px;
      padding: 1px 6px;
      margin: 1px 3px 1px 0;
      font-size: 12px;
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <span class="brand-tag">复盘</span>
      <div>
        <div class="brand-title">情绪周期看盘台</div>
        <div class="brand-sub" id="tradeDateInfo">实时行情加载中...</div>
      </div>
    </div>

    <div class="ticker-strip">
      <div class="ticker-item">
        <span class="ticker-label">上证指数</span>
        <span class="ticker-val" id="idxSh">--</span>
      </div>
      <div class="ticker-item">
        <span class="ticker-label">深证成指</span>
        <span class="ticker-val" id="idxSz">--</span>
      </div>
      <div class="ticker-item">
        <span class="ticker-label">创业板指</span>
        <span class="ticker-val" id="idxCyb">--</span>
      </div>
      <div class="ticker-item">
        <span class="ticker-label">两市成交</span>
        <span class="ticker-val" id="idxAmt">--</span>
      </div>
      <div class="ticker-item">
        <span class="ticker-label">指数共振</span>
        <span class="ticker-val" id="idxRes">--</span>
      </div>
    </div>

    <div class="top-actions">
      <button class="btn" onclick="loadMarket(true)">刷新行情</button>
      <button id="autoBtn" class="btn btn-dark" onclick="toggleAutoRefresh()">● 实时 30s</button>
      <span id="updateTime" style="font-size:12px;color:var(--muted);">--:--:--</span>
    </div>
  </header>

  <nav class="nav-bar">
    <div class="nav-tabs">
      <button id="navMarket" class="nav-tab active" onclick="switchView('market')">📊 情绪周期看盘台（实时行情）</button>
      <button id="navStats" class="nav-tab" onclick="switchView('stats')">📋 基础数据统计（连板/上板形式）</button>
      <button id="navAuction" class="nav-tab" onclick="switchView('auction')">🎯 竞价题材爆发筛选</button>
      <button id="navCrew" class="nav-tab" onclick="switchView('crew')">🤖 CrewAI 个股深度分析</button>
    </div>
    <span id="crewBadge" class="pill pill-warn">CrewAI 空闲</span>
  </nav>

  <!-- 视图 1：情绪周期看盘台 -->
  <main id="viewMarket" class="container">
    <div class="grid-top">
      <!-- 左侧核心指标 + 周期条 + 解读 -->
      <section class="card">
        <div class="card-head">
          <span class="card-title">今日市场情绪总览</span>
          <span id="stagePill" class="pill pill-up">加载中</span>
        </div>

        <div class="kpi-row">
          <div class="kpi"><div class="kpi-label">涨停家数</div><div class="kpi-num up" id="mZt">--</div></div>
          <div class="kpi"><div class="kpi-label">炸板家数</div><div class="kpi-num flat" id="mZb">--</div></div>
          <div class="kpi"><div class="kpi-label">跌停家数</div><div class="kpi-num down" id="mDt">--</div></div>
          <div class="kpi"><div class="kpi-label">连板家数</div><div class="kpi-num up" id="mLb">--</div></div>
          <div class="kpi"><div class="kpi-label">最高板</div><div class="kpi-num up" id="mMax">--</div></div>
          <div class="kpi"><div class="kpi-label">封板率</div><div class="kpi-num" id="mSeal">--</div></div>
          <div class="kpi"><div class="kpi-label">炸板率</div><div class="kpi-num" id="mZbr">--</div></div>
          <div class="kpi"><div class="kpi-label">涨跌停比</div><div class="kpi-num" id="mRatio">--</div></div>
        </div>

        <div class="stage-track" id="stageTrack"></div>

        <div class="summary-banner" id="cycleSummary">正在拉取今日实时行情数据...</div>

        <div class="insight-grid">
          <div class="insight-box">
            <strong>📌 高度与连板</strong>
            <span id="insHeight">--</span>
          </div>
          <div class="insight-box">
            <strong>🔥 赚钱效应</strong>
            <span id="insProfit">--</span>
          </div>
          <div class="insight-box">
            <strong>⚠️ 风险监控</strong>
            <span id="insRisk">--</span>
          </div>
          <div class="insight-box">
            <strong>🎯 仓位纪律</strong>
            <span id="insAction">--</span>
          </div>
        </div>
      </section>

      <!-- 右侧双仪表盘 -->
      <div style="display:flex;flex-direction:column;gap:14px;">
        <section class="card">
          <div class="card-head">
            <span class="card-title">亏钱效应强度</span>
            <span class="pill pill-down" id="lossTag">风险监测</span>
          </div>
          <div class="gauge-wrap">
            <svg width="160" height="88" viewBox="0 0 160 88">
              <path d="M 16 78 A 64 64 0 0 1 144 78" fill="none" stroke="#e5e7eb" stroke-width="12" stroke-linecap="round" />
              <path id="lossArc" d="M 16 78 A 64 64 0 0 1 144 78" fill="none" stroke="#16a34a" stroke-width="12" stroke-linecap="round" stroke-dasharray="201" stroke-dashoffset="201" />
            </svg>
            <div class="gauge-score down"><span id="lossScore">--</span> <span style="font-size:12px;color:var(--muted);font-weight:400;">/ 100</span></div>
          </div>
          <div class="mini-bars" id="lossItems"></div>
        </section>

        <section class="card">
          <div class="card-head">
            <span class="card-title">赚钱效应强度</span>
            <span class="pill pill-up" id="profitTag">进攻信号</span>
          </div>
          <div class="gauge-wrap">
            <svg width="160" height="88" viewBox="0 0 160 88">
              <path d="M 16 78 A 64 64 0 0 1 144 78" fill="none" stroke="#e5e7eb" stroke-width="12" stroke-linecap="round" />
              <path id="profitArc" d="M 16 78 A 64 64 0 0 1 144 78" fill="none" stroke="#dc2626" stroke-width="12" stroke-linecap="round" stroke-dasharray="201" stroke-dashoffset="201" />
            </svg>
            <div class="gauge-score up"><span id="profitScore">--</span> <span style="font-size:12px;color:var(--muted);font-weight:400;">/ 100</span></div>
          </div>
          <div class="mini-bars" id="profitItems"></div>
        </section>
      </div>
    </div>

    <!-- 中排 4 卡 -->
    <div class="grid-mid">
      <section class="card">
        <div class="card-head">
          <span class="card-title">仓位裁决</span>
          <span class="pill pill-up" id="posAction">--</span>
        </div>
        <div class="pos-big"><span id="posPct">--</span>%</div>
        <div class="bar-bg" style="height:9px;margin:10px 0;">
          <div id="posBar" class="bar-fill" style="width:0%;background:linear-gradient(90deg,#16a34a,#f59e0b,#dc2626);"></div>
        </div>
        <div class="pos-sub-grid" id="posSub"></div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">龙头状态</span>
          <button id="analyzeLeaderBtn" class="btn btn-primary" style="padding:3px 8px;font-size:11px;" onclick="analyzeLeader()">AI 深度分析</button>
        </div>
        <div style="font-size:16px;font-weight:700;margin-bottom:8px;" id="leaderTitle">--</div>
        <div id="leaderRows"></div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">主线题材（今日涨停聚类）</span>
          <span class="pill pill-warn">按行业</span>
        </div>
        <div id="themeRows"></div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">市场广度</span>
          <span class="pill pill-up" id="breadthTag">涨停生态</span>
        </div>
        <div id="breadthRows"></div>
      </section>
    </div>

    <!-- 底排 2 卡 -->
    <div class="grid-bot">
      <section class="card">
        <div class="card-head">
          <span class="card-title">现在市场处在什么阶段</span>
          <span class="pill pill-up" id="tempPill">温度 --℃</span>
        </div>
        <div class="summary-banner" id="stageDetail">--</div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">现在该进攻还是防守</span>
          <span class="pill pill-up" id="attackTag">--</span>
        </div>
        <div class="summary-banner" id="attackVerdict">--</div>
        <div class="kv-row">
          <span class="kv-name">赚钱效应</span>
          <div class="kv-track"><div id="cmpProfit" class="bar-fill" style="background:var(--up);width:0%;"></div></div>
          <span class="kv-val up" id="cmpProfitVal">--</span>
        </div>
        <div class="kv-row">
          <span class="kv-name">亏钱效应</span>
          <div class="kv-track"><div id="cmpLoss" class="bar-fill" style="background:var(--down);width:0%;"></div></div>
          <span class="kv-val down" id="cmpLossVal">--</span>
        </div>
      </section>
    </div>
  </main>

  <!-- 视图 2：基础数据统计（仿 Excel 基础数据统计 Sheet） -->
  <main id="viewStats" class="container hidden">
    <section class="card">
      <div class="stats-toolbar">
        <div class="stats-filters">
          <strong style="font-size:14px;">基础数据统计</strong>
          <label style="color:var(--muted);font-size:12px;">开始日期</label>
          <input id="statsStart" type="date" />
          <label style="color:var(--muted);font-size:12px;">结束日期</label>
          <input id="statsEnd" type="date" />
          <button class="btn btn-primary" onclick="loadStatsByRange()">按日期查询</button>
          <button id="preset5" class="btn" onclick="loadStatsPreset(5)">近5日</button>
          <button id="preset10" class="btn btn-dark" onclick="loadStatsPreset(10)">近10日</button>
          <button id="preset15" class="btn" onclick="loadStatsPreset(15)">近15日</button>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span id="statsStatus" style="font-size:12px;color:var(--muted);">点击加载数据</span>
          <button class="btn" onclick="exportStatsCsv()">⬇️ 导出 CSV</button>
        </div>
      </div>

      <div class="stats-table-wrap">
        <table class="stats-table">
          <thead>
            <tr>
              <th>日期</th>
              <th>非st涨停</th>
              <th class="up">增减</th>
              <th>非st跌停</th>
              <th class="down">增减</th>
              <th>连板</th>
              <th class="up">增减</th>
              <th>二连板</th>
              <th>三连板</th>
              <th>四版</th>
              <th>更高</th>
              <th>最高板股票</th>
              <th class="up">大盘量能</th>
              <th class="up">增减</th>
              <th class="down">炸板率</th>
              <th>昨日涨停表现</th>
              <th>昨日连板表现</th>
              <th class="up">昨日炸板表现</th>
              <th class="up">上涨家数</th>
              <th class="down">下跌家数</th>
            </tr>
          </thead>
          <tbody id="statsBody">
            <tr><td colspan="20" style="padding:24px;color:var(--muted);">正在加载基础数据统计...</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  </main>

  <!-- 视图 3：竞价题材爆发筛选 -->
  <main id="viewAuction" class="container hidden">
    <section class="card" style="margin-bottom:14px;">
      <div class="stats-toolbar">
        <div class="stats-filters">
          <strong style="font-size:14px;">竞价题材爆发日筛选（9:25 竞价结束后）</strong>
          <label style="color:var(--muted);font-size:12px;">日期</label>
          <input id="auctionDate" type="date" />
          <button class="btn btn-primary" onclick="loadAuctionScreener(false)">查询</button>
          <button class="btn" onclick="loadAuctionScreener(true)">强制刷新</button>
        </div>
        <span id="auctionMeta" style="font-size:12px;color:var(--muted);">--</span>
      </div>
      <div style="font-size:12px;color:var(--muted);margin-bottom:10px;">
        触发口径（纯竞价筛选）：同题材当日 09:25 竞价一字板 ≥ 2 只，且近 20 个交易日（不含当日）从未发酵（单日涨停 &lt; 5 只且单日一字板 &lt; 2 只）。策略 1 仅选 20cm 竞价涨幅 ≥ 15%（非一字）；策略 2 仅选主板昨日已上板票（非一字）。
      </div>
      <div id="auctionYiziBox" class="summary-banner">点击「竞价题材爆发筛选」后自动加载...</div>
    </section>

    <div id="auctionBreakoutWrap"></div>

    <section class="card" style="margin-top:14px;">
      <div class="card-head">
        <span class="card-title">候选题材发酵核验明细（今日竞价一字 ≥ 2 只）</span>
        <span id="auctionCandCount" class="pill pill-warn">--</span>
      </div>
      <div class="stats-table-wrap">
        <table class="stats-table">
          <thead>
            <tr>
              <th>题材名称</th>
              <th>今日一字数</th>
              <th>今日一字个股</th>
              <th>近20日最高涨停</th>
              <th>近20日最高一字</th>
              <th>判定结果</th>
              <th>近期发酵记录</th>
            </tr>
          </thead>
          <tbody id="auctionCandTbody">
            <tr><td colspan="7" style="padding:18px;color:var(--muted);">暂无数据</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  </main>

  <!-- 视图 4：CrewAI 个股深度分析 -->
  <main id="viewCrew" class="container hidden">
    <div class="crew-layout">
      <aside style="display:flex;flex-direction:column;gap:14px;">
        <section class="card">
          <div class="card-head"><span class="card-title">新建 CrewAI 深度分析</span></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">
            <button class="btn" onclick="fillPreset('贵州茅台','600519.SH','SH')">贵州茅台</button>
            <button class="btn" onclick="fillPreset('宁德时代','300750.SZ','SZ')">宁德时代</button>
            <button class="btn" onclick="fillPreset('平安银行','000001.SZ','SZ')">平安银行</button>
            <button class="btn" onclick="fillPreset('腾讯控股','00700.HK','HK')">腾讯控股</button>
          </div>
          <div class="field">
            <label>公司名称</label>
            <input id="companyName" type="text" value="贵州茅台" />
          </div>
          <div class="field">
            <label>股票代码</label>
            <input id="stockCode" type="text" value="600519.SH" />
          </div>
          <div class="field">
            <label>所属市场</label>
            <select id="market">
              <option value="SH">SH - 上交所</option>
              <option value="SZ">SZ - 深交所</option>
              <option value="HK">HK - 港股</option>
            </select>
          </div>
          <button id="startBtn" class="btn btn-primary" style="width:100%;padding:9px;" onclick="startAnalysis()">开始多 Agent 深度分析</button>
        </section>

        <section class="card">
          <div class="card-head">
            <span class="card-title">历史报告</span>
            <button class="btn" onclick="loadReports()">刷新</button>
          </div>
          <ul id="reportList" class="report-list">
            <li style="color:var(--muted);">暂无历史报告</li>
          </ul>
        </section>
      </aside>

      <section class="card">
        <div class="card-head">
          <div style="display:flex;gap:8px;">
            <button id="tabReport" class="btn btn-dark" onclick="switchCrewTab('report')">📄 分析报告</button>
            <button id="tabLogs" class="btn" onclick="switchCrewTab('logs')">🖥️ 实时运行日志</button>
          </div>
          <a id="downloadBtn" class="btn hidden" href="#" download>⬇️ 下载 Markdown</a>
        </div>
        <div id="reportView" class="report-box">
          <p style="color:var(--muted);">点击左侧「开始多 Agent 深度分析」或在看盘台点击龙头股「AI 深度分析」。</p>
        </div>
        <div id="logView" class="log-box hidden">等待任务启动...</div>
      </section>
    </div>
  </main>

  <script>
    let autoRefresh = true;
    let marketTimer = null;
    let currentLeader = null;
    let lastCrewStatus = 'idle';
    let selectedReportFile = null;

    let statsLoaded = false;
    let auctionLoaded = false;
    let lastStatsRows = [];

    function switchView(view) {
      document.getElementById('viewMarket').classList.toggle('hidden', view !== 'market');
      document.getElementById('viewStats').classList.toggle('hidden', view !== 'stats');
      document.getElementById('viewAuction').classList.toggle('hidden', view !== 'auction');
      document.getElementById('viewCrew').classList.toggle('hidden', view !== 'crew');
      document.getElementById('navMarket').classList.toggle('active', view === 'market');
      document.getElementById('navStats').classList.toggle('active', view === 'stats');
      document.getElementById('navAuction').classList.toggle('active', view === 'auction');
      document.getElementById('navCrew').classList.toggle('active', view === 'crew');
      if (view === 'stats' && !statsLoaded) {
        loadStatsPreset(10);
      }
      if (view === 'auction' && !auctionLoaded) {
        loadAuctionScreener(false);
      }
    }

    async function loadAuctionScreener(force) {
      const yiziBox = document.getElementById('auctionYiziBox');
      const wrap = document.getElementById('auctionBreakoutWrap');
      const candTbody = document.getElementById('auctionCandTbody');
      yiziBox.textContent = '正在拉取竞价一字板、概念成分与近20日历史涨停数据，首次查询约需 10~20 秒...';
      wrap.innerHTML = '';
      try {
        const params = new URLSearchParams();
        const d = document.getElementById('auctionDate').value;
        if (d) params.set('date', d);
        if (force) params.set('force', '1');
        const resp = await fetch('/api/market/auction-screener?' + params.toString());
        const data = await resp.json();
        auctionLoaded = true;
        document.getElementById('auctionMeta').textContent = `交易日：${data.trade_date} · 更新于 ${data.updated_at}`;
        if (!d && data.trade_date) document.getElementById('auctionDate').value = data.trade_date;

        const yz = data.auction_yizi_stocks || [];
        yiziBox.innerHTML = yz.length
          ? `<strong>今日 09:25 竞价一字板（${yz.length} 只）：</strong>` + yz.map(s => `${escapeHtml(s.name)}(${escapeHtml(s.code)}${s.held_limit_up ? '' : '·炸'})`).join('、')
          : '<strong>今日 09:25 竞价一字板：</strong>无';

        const breakouts = data.breakout_themes || [];
        if (!breakouts.length) {
          wrap.innerHTML = `<section class="card"><div class="card-head"><span class="card-title">符合条件的题材爆发日与个股</span><span class="pill pill-down">无</span></div><div style="padding:12px 0;color:var(--muted);"><div>【题材爆发日】：无</div><div>【策略1 · 20cm 竞价涨幅 ≥ 15%】：无</div><div>【策略2 · 主板昨日已上板】：无</div></div></section>`;
        } else {
          wrap.innerHTML = breakouts.map(b => {
            const s1 = b.strategy_20cm || [];
            const s2 = b.strategy_position_board || [];
            const s1Html = s1.length ? `<table class="stats-table"><thead><tr><th>代码</th><th>名称</th><th>板块</th><th>状态</th><th>竞价涨幅</th><th>最新涨幅</th><th>成交额</th></tr></thead><tbody>` + s1.map(x => `<tr><td>${escapeHtml(x.code)}</td><td style="font-weight:600;">${escapeHtml(x.name)}</td><td>${escapeHtml(x.board_type)}</td><td><span class="pill pill-up">${escapeHtml(x.status)}</span></td><td>${fmtDiff(x.open_pct, '%')}</td><td>${fmtDiff(x.pct, '%')}</td><td>${x.amount_yi}亿</td></tr>`).join('') + `</tbody></table>` : '<div style="color:var(--muted);padding:8px 0;">无</div>';
            const s2Html = s2.length ? `<table class="stats-table"><thead><tr><th>代码</th><th>名称</th><th>昨日连板</th><th>昨日封板</th><th>状态</th><th>竞价涨幅</th><th>最新涨幅</th><th>成交额</th></tr></thead><tbody>` + s2.map(x => `<tr><td>${escapeHtml(x.code)}</td><td style="font-weight:600;">${escapeHtml(x.name)}</td><td>${x.prev_boards}板</td><td>${escapeHtml(x.prev_seal_time || '--')}</td><td><span class="pill pill-up">${escapeHtml(x.status)}</span></td><td>${fmtDiff(x.open_pct, '%')}</td><td>${fmtDiff(x.pct, '%')}</td><td>${x.amount_yi}亿</td></tr>`).join('') + `</tbody></table>` : '<div style="color:var(--muted);padding:8px 0;">无</div>';
            return `<section class="card" style="margin-bottom:14px;"><div class="card-head"><span class="card-title">🔥 爆发题材：${escapeHtml(b.name)}（竞价一字 ${b.yizi_count} 只）</span><span class="pill pill-up">近20日未发酵</span></div><div style="font-size:12px;color:var(--muted);margin-bottom:10px;">一字板：${b.yizi_stocks.map(s => escapeHtml(s.name) + '(' + escapeHtml(s.code) + ')').join('、')}</div><div style="font-weight:600;margin:8px 0 6px;">策略 1：20cm 竞价涨幅 ≥ 15%（非一字）</div><div class="stats-table-wrap">${s1Html}</div><div style="font-weight:600;margin:12px 0 6px;">策略 2：主板昨日已上板（非一字）</div><div class="stats-table-wrap">${s2Html}</div></section>`;
          }).join('');
        }

        const cands = data.candidate_themes || [];
        document.getElementById('auctionCandCount').textContent = `共 ${cands.length} 个候选题材`;
        candTbody.innerHTML = cands.length ? cands.map(c => {
          const f = c.fermentation || {};
          const ev = (f.ferment_events || []).slice(0, 3).map(e => `${e.date}(涨停${e.zt_count}/一字${e.yizi_count})`).join('、') || '无';
          const badge = f.fermented ? '<span class="pill pill-down">已发酵(过滤)</span>' : '<span class="pill pill-up">题材爆发日</span>';
          return `<tr><td style="font-weight:600;">${escapeHtml(c.name)}</td><td>${c.yizi_count}</td><td>${c.yizi_stocks.map(s => escapeHtml(s.name)).join('、')}</td><td>${f.max_zt_count ?? 0}${f.max_zt_date ? ' (' + f.max_zt_date + ')' : ''}</td><td>${f.max_yizi_count ?? 0}${f.max_yizi_date ? ' (' + f.max_yizi_date + ')' : ''}</td><td>${badge}</td><td style="text-align:left;">${escapeHtml(ev)}</td></tr>`;
        }).join('') : '<tr><td colspan="7" style="padding:18px;color:var(--muted);">今日无同题材 ≥ 2 只竞价一字板的候选题材</td></tr>';
      } catch (e) {
        yiziBox.textContent = '加载失败：' + e;
      }
    }

    function fmtDiff(val, suffix = '') {
      if (val === null || val === undefined) return '<span style="color:var(--muted);">--</span>';
      if (val > 0) return `<span class="up">+${val}${suffix}</span>`;
      if (val < 0) return `<span class="down">${val}${suffix}</span>`;
      return `<span>0${suffix}</span>`;
    }

    function fmtNum(val) {
      if (val === null || val === undefined) return '<span style="color:var(--muted);">--</span>';
      return String(val);
    }

    function renderTopCol(text) {
      if (!text || /^\d+$/.test(text)) return text || '0';
      return text.split('，').map(s => `<span class="tag-high">${escapeHtml(s)}</span>`).join('');
    }

    async function fetchStats(url) {
      const statusEl = document.getElementById('statsStatus');
      const tbody = document.getElementById('statsBody');
      statusEl.textContent = '正在拉取交易日统计数据...';
      tbody.innerHTML = '<tr><td colspan="20" style="padding:24px;color:var(--muted);">正在拉取数据，请稍候...</td></tr>';
      try {
        const res = await fetch(url);
        const d = await res.json();
        statsLoaded = true;
        lastStatsRows = d.rows || [];
        if (d.start_date) document.getElementById('statsStart').value = d.start_date;
        if (d.end_date) document.getElementById('statsEnd').value = d.end_date;
        statusEl.textContent = `共 ${lastStatsRows.length} 个交易日 · 更新于 ${d.updated_at}`;
        if (!lastStatsRows.length) {
          tbody.innerHTML = '<tr><td colspan="20" style="padding:24px;color:var(--muted);">所选日期范围内无交易日数据</td></tr>';
          return;
        }
        tbody.innerHTML = lastStatsRows.map(r => `
          <tr>
            <td><strong>${r.date}</strong></td>
            <td><strong>${r.zt_count}</strong></td>
            <td>${fmtDiff(r.zt_diff)}</td>
            <td>${r.dt_count}</td>
            <td>${fmtDiff(r.dt_diff)}</td>
            <td><strong>${r.lianban}</strong></td>
            <td>${fmtDiff(r.lianban_diff)}</td>
            <td>${r.lb_2}</td>
            <td>${r.lb_3}</td>
            <td>${r.lb_4}</td>
            <td><strong>${r.lb_5_plus}</strong></td>
            <td class="top-col">${renderTopCol(r.max_board_text)}</td>
            <td class="down"><strong>${r.amount_yi}</strong></td>
            <td>${fmtDiff(r.amount_diff_pct, '%')}</td>
            <td><strong>${r.zb_rate.toFixed(2)}%</strong></td>
            <td>${fmtDiff(r.prev_zt_perf, '%')}</td>
            <td>${fmtDiff(r.prev_lb_perf, '%')}</td>
            <td>${fmtDiff(r.prev_zb_perf, '%')}</td>
            <td class="up"><strong>${fmtNum(r.up_count)}</strong></td>
            <td class="down"><strong>${fmtNum(r.down_count)}</strong></td>
          </tr>
        `).join('');
      } catch (e) {
        statusEl.textContent = '加载失败';
        tbody.innerHTML = '<tr><td colspan="20" style="padding:24px;color:var(--up);">数据拉取失败，请点击重试</td></tr>';
      }
    }

    function setPresetHighlight(activeDays) {
      [5, 10, 15].forEach(d => {
        const el = document.getElementById('preset' + d);
        if (el) el.className = (d === activeDays) ? 'btn btn-dark' : 'btn';
      });
    }

    function loadStatsPreset(days) {
      setPresetHighlight(days);
      fetchStats(`/api/market/stats?days=${days}`);
    }

    function loadStatsByRange() {
      setPresetHighlight(null);
      const s = document.getElementById('statsStart').value;
      const e = document.getElementById('statsEnd').value;
      fetchStats(`/api/market/stats?start_date=${encodeURIComponent(s)}&end_date=${encodeURIComponent(e)}`);
    }

    function exportStatsCsv() {
      if (!lastStatsRows.length) { alert('暂无数据可导出'); return; }
      const headers = ['日期','非st涨停','增减','非st跌停','增减','连板','增减','二连板','三连板','四版','更高','最高板股票','大盘量能','增减(%)','炸板率(%)','昨日涨停表现(%)','昨日连板表现(%)','昨日炸板表现(%)','上涨家数','下跌家数'];
      const lines = [headers.join(',')];
      lastStatsRows.forEach(r => {
        lines.push([
          r.date, r.zt_count, r.zt_diff, r.dt_count, r.dt_diff,
          r.lianban, r.lianban_diff, r.lb_2, r.lb_3, r.lb_4, r.lb_5_plus,
          `"${String(r.max_board_text).replace(/"/g, '""')}"`,
          r.amount_yi, r.amount_diff_pct, r.zb_rate,
          r.prev_zt_perf ?? '', r.prev_lb_perf ?? '', r.prev_zb_perf ?? '',
          r.up_count ?? '', r.down_count ?? ''
        ].join(','));
      });
      const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `基础数据统计_${new Date().toISOString().slice(0,10)}.csv`;
      a.click();
    }

    function fmtIdx(obj) {
      const cls = obj.pct > 0 ? 'up' : (obj.pct < 0 ? 'down' : '');
      const sign = obj.pct > 0 ? '+' : '';
      return `<span class="${cls}">${obj.price.toFixed(2)} ${sign}${obj.pct.toFixed(2)}%</span>`;
    }

    function setGauge(arcId, score) {
      const maxLen = 201;
      const offset = maxLen - (Math.max(0, Math.min(100, score)) / 100) * maxLen;
      document.getElementById(arcId).setAttribute('stroke-dashoffset', offset.toFixed(1));
    }

    function renderMiniBars(containerId, items, color) {
      document.getElementById(containerId).innerHTML = items.map(it => `
        <div class="mini-bar-item">
          <div class="mini-bar-top"><span>${it.label}</span><strong>${it.value}</strong></div>
          <div class="bar-bg"><div class="bar-fill" style="width:${it.pct}%;background:${color};"></div></div>
        </div>
      `).join('');
    }

    async function loadMarket(force = false) {
      try {
        const res = await fetch('/api/market/overview' + (force ? '?force=1' : ''));
        const d = await res.json();

        document.getElementById('tradeDateInfo').textContent = `交易日 ${d.trade_date} · 实时情绪监测`;
        document.getElementById('updateTime').textContent = d.updated_at;

        document.getElementById('idxSh').innerHTML = fmtIdx(d.indices.sh);
        document.getElementById('idxSz').innerHTML = fmtIdx(d.indices.sz);
        document.getElementById('idxCyb').innerHTML = fmtIdx(d.indices.cyb);
        document.getElementById('idxAmt').textContent = d.indices.total_amount_trillion + ' 万亿';
        const resEl = document.getElementById('idxRes');
        resEl.textContent = d.indices.resonance.label;
        resEl.className = 'ticker-val ' + d.indices.resonance.tone;

        const m = d.metrics;
        document.getElementById('mZt').textContent = m.zt_count;
        document.getElementById('mZb').textContent = m.zb_count;
        document.getElementById('mDt').textContent = m.dt_count;
        document.getElementById('mLb').textContent = m.lianban_count;
        document.getElementById('mMax').textContent = m.max_board + '板';
        document.getElementById('mSeal').textContent = m.seal_rate + '%';
        document.getElementById('mZbr').textContent = m.zb_rate + '%';
        document.getElementById('mRatio').textContent = m.zt_dt_ratio + 'x';

        document.getElementById('stagePill').textContent = `当前阶段：${d.cycle.current}`;
        document.getElementById('stageTrack').innerHTML = d.cycle.stages.map(s => `
          <div class="stage-step ${s === d.cycle.current ? 'active' : ''}">
            <div class="stage-bar"></div>
            <div>${s}</div>
          </div>
        `).join('');

        document.getElementById('cycleSummary').textContent = d.cycle.summary;
        document.getElementById('insHeight').textContent = `最高连板 ${m.max_board} 板，连板家数 ${m.lianban_count} 家，短线接力情绪${m.lianban_count >= 10 ? '活跃' : '偏谨慎'}。`;
        document.getElementById('insProfit').textContent = `今日涨停 ${m.zt_count} 家，封板成功率 ${m.seal_rate}%，赚钱效应得分 ${d.profit.score}。`;
        document.getElementById('insRisk').textContent = `今日跌停 ${m.dt_count} 家，炸板 ${m.zb_count} 家（炸板率 ${m.zb_rate}%），注意规避高位放量分歧。`;
        document.getElementById('insAction').textContent = `建议仓位 ${d.position.pct}%（${d.position.action}），聚焦前排核心。`;

        document.getElementById('lossScore').textContent = d.loss.score;
        setGauge('lossArc', d.loss.score);
        renderMiniBars('lossItems', d.loss.items, '#16a34a');

        document.getElementById('profitScore').textContent = d.profit.score;
        setGauge('profitArc', d.profit.score);
        renderMiniBars('profitItems', d.profit.items, '#dc2626');

        document.getElementById('posPct').textContent = d.position.pct;
        document.getElementById('posAction').textContent = d.position.action;
        document.getElementById('posBar').style.width = d.position.pct + '%';
        document.getElementById('posSub').innerHTML = d.position.sub.map(s => `
          <div class="pos-sub-box"><div style="font-size:11px;color:var(--muted);">${s.label}</div><strong>${s.val}</strong></div>
        `).join('');

        currentLeader = d.leader;
        if (d.leader) {
          const l = d.leader;
          document.getElementById('leaderTitle').innerHTML = `${l.name} <span class="pill pill-up">${l.boards}板</span> <span style="font-size:12px;color:var(--muted);font-weight:400;">${l.industry} · ${l.code}</span>`;
          const rows = [
            ['最新价', `${l.price} 元`, Math.min(100, l.price)],
            ['涨跌幅', `+${l.pct}%`, Math.min(100, l.pct * 5)],
            ['换手率', `${l.turnover}%`, Math.min(100, l.turnover * 2.5)],
            ['成交额', `${l.amount_yi} 亿`, Math.min(100, l.amount_yi * 4)],
            ['封板资金', `${l.seal_yi} 亿`, Math.min(100, l.seal_yi * 15)],
          ];
          document.getElementById('leaderRows').innerHTML = rows.map(r => `
            <div class="kv-row">
              <span class="kv-name">${r[0]}</span>
              <div class="kv-track"><div class="bar-fill" style="width:${r[2]}%;background:#2563eb;"></div></div>
              <span class="kv-val">${r[1]}</span>
            </div>
          `).join('');
        } else {
          document.getElementById('leaderTitle').textContent = '暂无连板龙头';
          document.getElementById('leaderRows').innerHTML = '';
        }

        const maxTheme = d.themes.length ? d.themes[0].count : 1;
        document.getElementById('themeRows').innerHTML = d.themes.slice(0, 6).map(t => `
          <div class="kv-row" title="${t.samples.join('、')}">
            <span class="kv-name" style="width:76px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${t.name}</span>
            <div class="kv-track"><div class="bar-fill" style="width:${(t.count / maxTheme * 100).toFixed(0)}%;background:#d97706;"></div></div>
            <span class="kv-val">${t.count} 家</span>
          </div>
        `).join('') || '<div style="color:var(--muted);">暂无涨停题材数据</div>';

        const maxB = Math.max(m.zt_count, m.zb_count, m.dt_count, m.lianban_count, 1);
        const bRows = [
          ['涨停家数', m.zt_count, '#dc2626'],
          ['连板家数', m.lianban_count, '#ea580c'],
          ['炸板家数', m.zb_count, '#d97706'],
          ['跌停家数', m.dt_count, '#16a34a'],
        ];
        document.getElementById('breadthRows').innerHTML = bRows.map(r => `
          <div class="kv-row">
            <span class="kv-name">${r[0]}</span>
            <div class="kv-track"><div class="bar-fill" style="width:${(r[1] / maxB * 100).toFixed(0)}%;background:${r[2]};"></div></div>
            <span class="kv-val">${r[1]} 家</span>
          </div>
        `).join('');

        document.getElementById('tempPill').textContent = `市场温度 ${d.cycle.temperature}℃`;
        document.getElementById('stageDetail').textContent = d.cycle.summary;
        document.getElementById('attackTag').textContent = d.attack.tag;
        document.getElementById('attackVerdict').textContent = d.attack.verdict;
        document.getElementById('cmpProfit').style.width = d.profit.score + '%';
        document.getElementById('cmpProfitVal').textContent = d.profit.score;
        document.getElementById('cmpLoss').style.width = d.loss.score + '%';
        document.getElementById('cmpLossVal').textContent = d.loss.score;
      } catch (e) {
        console.error(e);
      }
    }

    function toggleAutoRefresh() {
      autoRefresh = !autoRefresh;
      const btn = document.getElementById('autoBtn');
      btn.textContent = autoRefresh ? '● 实时 30s' : '○ 已暂停';
      btn.className = autoRefresh ? 'btn btn-dark' : 'btn';
    }

    function analyzeLeader() {
      if (!currentLeader) return;
      fillPreset(currentLeader.name, currentLeader.code, currentLeader.market);
      switchView('crew');
    }

    function fillPreset(name, code, market) {
      document.getElementById('companyName').value = name;
      document.getElementById('stockCode').value = code;
      document.getElementById('market').value = market;
    }

    function switchCrewTab(tab) {
      document.getElementById('tabReport').className = tab === 'report' ? 'btn btn-dark' : 'btn';
      document.getElementById('tabLogs').className = tab === 'logs' ? 'btn btn-dark' : 'btn';
      document.getElementById('reportView').classList.toggle('hidden', tab !== 'report');
      document.getElementById('logView').classList.toggle('hidden', tab !== 'logs');
    }

    function escapeHtml(str) {
      return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function renderMarkdown(md) {
      if (!md) return '<p style="color:var(--muted);">暂无内容</p>';
      let html = escapeHtml(md);
      html = html.replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>');
      html = html.replace(/^### (.*)$/gm, '<h3>$1</h3>');
      html = html.replace(/^## (.*)$/gm, '<h2>$1</h2>');
      html = html.replace(/^# (.*)$/gm, '<h1>$1</h1>');
      html = html.replace(/^---$/gm, '<hr />');
      html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
      html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
      html = html.replace(/^- (.*)$/gm, '<li>$1</li>');
      html = html.replace(/(<li>.*<\/li>\n?)+/g, m => '<ul>' + m + '</ul>');
      html = html.replace(/\n\n+/g, '</p><p>');
      return '<p>' + html + '</p>';
    }

    async function startAnalysis() {
      const company_name = document.getElementById('companyName').value.trim();
      const stock_code = document.getElementById('stockCode').value.trim();
      const market = document.getElementById('market').value;
      if (!company_name || !stock_code) { alert('请填写公司名称和股票代码'); return; }
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ company_name, stock_code, market })
      });
      const data = await res.json();
      if (!res.ok) { alert(data.error || '启动失败'); return; }
      switchCrewTab('logs');
      pollCrewStatus();
    }

    async function loadReports() {
      const res = await fetch('/api/reports');
      const data = await res.json();
      const list = document.getElementById('reportList');
      list.innerHTML = '';
      if (!data.reports || !data.reports.length) {
        list.innerHTML = '<li style="color:var(--muted);">暂无历史报告</li>';
        return;
      }
      data.reports.forEach(name => {
        const li = document.createElement('li');
        li.textContent = name;
        if (name === selectedReportFile) li.classList.add('active');
        li.onclick = () => openReport(name);
        list.appendChild(li);
      });
    }

    async function openReport(filename) {
      selectedReportFile = filename;
      const res = await fetch('/api/reports/' + encodeURIComponent(filename));
      if (!res.ok) return;
      const text = await res.text();
      document.getElementById('reportView').innerHTML = renderMarkdown(text);
      const btn = document.getElementById('downloadBtn');
      btn.href = '/api/reports/' + encodeURIComponent(filename) + '?download=1';
      btn.classList.remove('hidden');
      switchCrewTab('report');
      loadReports();
    }

    async function pollCrewStatus() {
      try {
        const res = await fetch('/api/status');
        const data = await res.json();
        const badge = document.getElementById('crewBadge');
        const mapText = { idle: 'CrewAI 空闲', running: 'CrewAI 分析中...', done: 'CrewAI 已完成', error: 'CrewAI 出错' };
        badge.textContent = mapText[data.status] || data.status;
        document.getElementById('startBtn').disabled = data.status === 'running';

        const logView = document.getElementById('logView');
        if (data.logs && data.logs.length) {
          logView.textContent = data.logs.join('\n');
          logView.scrollTop = logView.scrollHeight;
        }
        if (lastCrewStatus === 'running' && data.status === 'done') {
          document.getElementById('reportView').innerHTML = renderMarkdown(data.result);
          selectedReportFile = data.report_file;
          const btn = document.getElementById('downloadBtn');
          btn.href = '/api/reports/' + encodeURIComponent(data.report_file) + '?download=1';
          btn.classList.remove('hidden');
          switchCrewTab('report');
          loadReports();
        }
        lastCrewStatus = data.status;
      } catch (e) {}
    }

    loadMarket(false);
    loadReports();
    pollCrewStatus();
    setInterval(() => { if (autoRefresh) loadMarket(false); }, 30000);
    setInterval(pollCrewStatus, 2500);
  </script>
</body>
</html>
"""


class WebHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        ts = datetime.now().strftime("%H:%M:%S")
        msg = format % args
        print(f"[API {ts}] {self.address_string()} {msg}", flush=True)

    def _send_json(self, payload: dict, status=HTTPStatus.OK):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_text(self, text: str, content_type="text/plain; charset=utf-8", status=HTTPStatus.OK, extra_headers=None):
        body = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if path == "/":
            self._send_text(HTML_PAGE, content_type="text/html; charset=utf-8")
            return

        if path == "/api/market/overview":
            force = query.get("force") == ["1"]
            data = get_market_overview(force=force)
            self._send_json(data)
            return

        if path == "/api/market/stats":
            days = int(query.get("days", ["10"])[0] or 10)
            start_date = query.get("start_date", [""])[0]
            end_date = query.get("end_date", [""])[0]
            force = query.get("force") == ["1"]
            data = get_daily_stats(days=days, start_date=start_date, end_date=end_date, force=force)
            self._send_json(data)
            return

        if path == "/api/market/auction-screener":
            date_str = query.get("date", [""])[0]
            lookback = int(query.get("lookback", ["20"])[0] or 20)
            min_yizi = int(query.get("min_yizi", ["2"])[0] or 2)
            min_20cm_open_pct = float(query.get("min_20cm_open_pct", ["15"])[0] or 15.0)
            force = query.get("force") == ["1"]
            data = screen_auction_breakout(
                trade_date=date_str,
                lookback_days=lookback,
                min_yizi=min_yizi,
                min_20cm_open_pct=min_20cm_open_pct,
                force=force,
            )
            self._send_json(data)
            return

        if path == "/api/status":
            with STATE_LOCK:
                snapshot = dict(TASK_STATE)
                snapshot["logs"] = list(TASK_STATE["logs"])
            self._send_json(snapshot)
            return

        if path == "/api/reports":
            files = sorted([p.name for p in REPORTS_DIR.glob("*.md") if p.is_file()], reverse=True)
            self._send_json({"reports": files})
            return

        if path.startswith("/api/reports/"):
            filename = urllib.parse.unquote(path[len("/api/reports/"):])
            if "/" in filename or "\\" in filename or ".." in filename:
                self._send_json({"error": "非法文件名"}, status=HTTPStatus.BAD_REQUEST)
                return
            target = REPORTS_DIR / filename
            if not target.is_file():
                self._send_json({"error": "报告不存在"}, status=HTTPStatus.NOT_FOUND)
                return
            content = target.read_text(encoding="utf-8")
            headers = None
            if query.get("download") == ["1"]:
                quoted = urllib.parse.quote(filename)
                headers = {"Content-Disposition": f"attachment; filename*=UTF-8''{quoted}"}
            self._send_text(content, content_type="text/markdown; charset=utf-8", extra_headers=headers)
            return

        self._send_json({"error": "Not Found"}, status=HTTPStatus.NOT_FOUND)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/analyze":
            self._send_json({"error": "Not Found"}, status=HTTPStatus.NOT_FOUND)
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8")
            body = json.loads(raw)
        except Exception:
            self._send_json({"error": "请求体不是合法 JSON"}, status=HTTPStatus.BAD_REQUEST)
            return

        company_name = str(body.get("company_name", "")).strip()
        stock_code = str(body.get("stock_code", "")).strip()
        market = str(body.get("market", "SH")).strip().upper()

        if not company_name or not stock_code:
            self._send_json({"error": "company_name 和 stock_code 不能为空"}, status=HTTPStatus.BAD_REQUEST)
            return

        inputs = {"company_name": company_name, "stock_code": stock_code, "market": market}

        with STATE_LOCK:
            if TASK_STATE["status"] == "running":
                self._send_json({"error": "当前已有分析任务正在运行，请等待完成"}, status=HTTPStatus.CONFLICT)
                return
            TASK_STATE.update(
                {
                    "status": "running",
                    "inputs": inputs,
                    "started_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                    "finished_at": None,
                    "logs": [],
                    "result": "",
                    "report_file": None,
                    "error": "",
                }
            )

        t = threading.Thread(target=_run_analysis_worker, args=(inputs,), daemon=True)
        t.start()
        self._send_json({"ok": True, "inputs": inputs})


def main():
    host = os.getenv("WEB_HOST", "127.0.0.1")
    port = int(os.getenv("WEB_PORT", "8501"))
    no_browser = "--no-browser" in sys.argv

    server = ThreadingHTTPServer((host, port), WebHandler)
    url = f"http://{host}:{port}"
    print(f"情绪周期看盘台 & A股智能分析系统已启动：{url}")
    print(f"报告保存目录：{REPORTS_DIR}")
    print("按 Ctrl+C 停止服务。")

    if not no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n正在关闭服务...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
