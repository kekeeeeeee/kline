import argparse
import json
import math
import statistics
import sys
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

import pandas as pd
import requests

CURRENT_DIR = Path(__file__).resolve().parent
if str(CURRENT_DIR) not in sys.path:
    sys.path.insert(0, str(CURRENT_DIR))

from auction_screener import (
    _EM_F10_URL,
    _HTTP_HEADERS,
    _NO_PROXY,
    _fetch_concept_constituents,
    _fetch_stock_concepts_batch,
    check_theme_fermentation,
    find_candidate_themes,
    is_20cm_stock,
    is_mainboard_stock,
    is_st_stock,
    select_20cm_arbitrage_candidates,
    select_position_board_candidates,
)

CACHE_DIR = Path(__file__).resolve().parents[3] / ".crewai-data" / "backtest_cache"


def _make_session(pool_size: int = 32) -> requests.Session:
    s = requests.Session()
    s.proxies = _NO_PROXY
    s.headers.update(_HTTP_HEADERS)
    adapter = requests.adapters.HTTPAdapter(pool_connections=pool_size, pool_maxsize=pool_size, max_retries=1)
    s.mount("https://", adapter)
    s.mount("http://", adapter)
    return s


def calc_limit_up_price(prev_close: float, ratio: float) -> float:
    return float(
        (Decimal(str(prev_close)) * Decimal(str(1.0 + ratio))).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
    )


def fetch_all_sh_sz_stocks(session: requests.Session) -> dict:
    """从东财 RPT_DMSK_TS_STOCKNEW 拉取全部沪深非 ST A 股 {code: name}。"""
    cache_file = CACHE_DIR / "stock_list.json"
    if cache_file.is_file() and (time.time() - cache_file.stat().st_mtime) < 86400:
        return json.loads(cache_file.read_text(encoding="utf-8"))

    stocks = {}
    page = 1
    while True:
        params = {
            "reportName": "RPT_DMSK_TS_STOCKNEW",
            "columns": "SECURITY_CODE,SECURITY_NAME_ABBR",
            "pageNumber": page,
            "pageSize": 500,
        }
        r = session.get(_EM_F10_URL, params=params, timeout=10).json()
        res = r.get("result") or {}
        rows = res.get("data") or []
        for x in rows:
            code = str(x.get("SECURITY_CODE", "")).strip()
            name = str(x.get("SECURITY_NAME_ABBR", "")).strip().replace(" ", "")
            if not code or len(code) != 6 or not code.isdigit():
                continue
            if not (is_mainboard_stock(code) or is_20cm_stock(code)):
                continue
            if is_st_stock(name):
                continue
            stocks[code] = name
        pages = int(res.get("pages") or 1)
        if page >= pages:
            break
        page += 1

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_file.write_text(json.dumps(stocks, ensure_ascii=False), encoding="utf-8")
    return stocks


def fetch_index_dates(session: requests.Session, limit_days: int = 300) -> list:
    url = f"https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=sh000001,day,,,{limit_days},"
    r = session.get(url, timeout=10).json()
    days = ((r.get("data") or {}).get("sh000001") or {}).get("day") or []
    return sorted({str(x[0]).replace("-", "") for x in days if len(x) >= 1})


def _fetch_kline_one(session: requests.Session, code: str, limit_days: int = 290, adjust: str = "") -> tuple:
    prefix = "sh" if code.startswith(("6", "9")) else "sz"
    sym = prefix + code
    url = f"https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param={sym},day,,,{limit_days},{adjust}"
    for _ in range(2):
        try:
            r = session.get(url, timeout=8).json()
            node = (r.get("data") or {}).get(sym) or {}
            rows = node.get("qfqday" if adjust == "qfq" else "day") or node.get("day") or []
            parsed = []
            for row in rows:
                if len(row) >= 5:
                    d = str(row[0]).replace("-", "")
                    o = float(row[1] or 0)
                    c = float(row[2] or 0)
                    h = float(row[3] or 0)
                    l = float(row[4] or 0)
                    amt_wan = float(row[8] or 0) if len(row) >= 9 and row[8] not in ("", None) else 0.0
                    turnover = float(row[7] or 0) if len(row) >= 8 and row[7] not in ("", None) else 0.0
                    if o > 0 and c > 0:
                        parsed.append((d, o, c, h, l, amt_wan, turnover))
            return code, parsed
        except Exception:
            time.sleep(0.1)
    return code, []


def load_or_build_market_daily_index(
    session: requests.Session,
    stocks: dict,
    all_dates: list,
    force: bool = False,
) -> dict:
    """
    扫描全市场 1 年+缓冲期未复权日K，构建每日索引：
      - zt_by_date[d]: list of codes closing at limit-up
      - yizi_by_date[d]: list of codes opening at limit-up (09:25 竞价一字板)
      - open15_20cm_by_date[d]: dict {code: {open_pct, pct, open, close, high, amount_yi, turnover}}
      - raw_ohlc_for_prev_zt: stored on demand or per-stock K-line cache
    为避免内存过大且方便次日溢价计算，将精简版日线索引与每日涨停/高开表缓存到磁盘。
    """
    end_date = all_dates[-1]
    cache_file = CACHE_DIR / f"daily_scan_{end_date}.json"
    if not force and cache_file.is_file():
        print(f"[BACKTEST] 加载本地全市场日K扫描缓存：{cache_file.name}", flush=True)
        return json.loads(cache_file.read_text(encoding="utf-8"))

    t0 = time.time()
    codes = sorted(stocks.keys())
    print(f"[BACKTEST] 开始拉取 {len(codes)} 只沪深非ST个股近 290 个交易日日K...", flush=True)

    first_global_date = all_dates[0]
    zt_by_date = defaultdict(list)
    yizi_by_date = defaultdict(list)
    # 仅保存触发相关记录以控制缓存体积：
    # 1) 20cm 当日非一字且 open_pct >= 15%
    # 2) 主板昨日涨停股票在今日的开盘行情
    open15_20cm = defaultdict(dict)
    prev_zt_today_quote = defaultdict(dict)
    # 也记录每只涨停股当日连板数
    boards_by_date = defaultdict(dict)

    done = 0
    ok_cnt = 0

    def _worker(c):
        return _fetch_kline_one(session, c, limit_days=290, adjust="")

    with ThreadPoolExecutor(max_workers=28) as ex:
        for code, rows in ex.map(_worker, codes):
            done += 1
            if done % 1000 == 0 or done == len(codes):
                print(f"[BACKTEST] 日K拉取进度：{done}/{len(codes)} ({time.time() - t0:.1f}s)", flush=True)
            if len(rows) < 2:
                continue
            ok_cnt += 1
            is_20 = is_20cm_stock(code)
            is_mb = is_mainboard_stock(code)
            ratio = 0.20 if is_20 else 0.10
            max_valid_pct = (ratio + 0.008) * 100.0
            # 若股票在窗口内新上市（首日严格晚于全局首日），跳过前 5 个无涨跌幅限制交易日
            ipo_skip = 5 if rows[0][0] > first_global_date else 0

            cur_streak = 0
            prev_was_zt = False

            for idx in range(1, len(rows)):
                prev_d, _, prev_c, _, _, _, _ = rows[idx - 1]
                d, o, c, h, l, amt_wan, turnover = rows[idx]
                if idx < ipo_skip or prev_c <= 0:
                    cur_streak = 0
                    prev_was_zt = False
                    continue

                open_pct = round((o - prev_c) / prev_c * 100.0, 2)
                close_pct = round((c - prev_c) / prev_c * 100.0, 2)
                lp = calc_limit_up_price(prev_c, ratio)

                is_yizi_day = (o >= lp - 0.005) and (open_pct <= max_valid_pct)
                is_zt_day = (c >= lp - 0.005) and (close_pct <= max_valid_pct)

                if is_yizi_day:
                    yizi_by_date[d].append(code)
                if is_zt_day:
                    zt_by_date[d].append(code)
                    cur_streak = cur_streak + 1 if prev_was_zt else 1
                    boards_by_date[d][code] = cur_streak
                else:
                    cur_streak = 0

                if is_20 and (not is_yizi_day) and open_pct >= 15.0 and open_pct <= max_valid_pct:
                    open15_20cm[d][code] = {
                        "open_pct": open_pct,
                        "pct": close_pct,
                        "price": round(c, 2),
                        "open": round(o, 2),
                        "amount_yi": round(amt_wan / 1e4, 2),
                        "turnover": round(turnover, 2),
                    }

                if is_mb and prev_was_zt and (not is_yizi_day):
                    prev_zt_today_quote[d][code] = {
                        "prev_boards": boards_by_date[prev_d].get(code, 1),
                        "open_pct": open_pct,
                        "pct": close_pct,
                        "price": round(c, 2),
                        "open": round(o, 2),
                        "amount_yi": round(amt_wan / 1e4, 2),
                        "turnover": round(turnover, 2),
                    }

                prev_was_zt = is_zt_day

    payload = {
        "end_date": end_date,
        "scanned_stocks": ok_cnt,
        "zt_by_date": dict(zt_by_date),
        "yizi_by_date": dict(yizi_by_date),
        "open15_20cm": dict(open15_20cm),
        "prev_zt_today_quote": dict(prev_zt_today_quote),
    }
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"[BACKTEST] 全市场日K扫描完成：有效个股 {ok_cnt} 只，耗时 {time.time() - t0:.1f}s", flush=True)
    return payload


def summarize_metrics(trades: list) -> dict:
    if not trades:
        return {
            "count": 0,
            "win_rate_open": 0.0,
            "avg_open_prem": 0.0,
            "med_open_prem": 0.0,
            "avg_high_prem": 0.0,
            "med_high_prem": 0.0,
            "avg_close_prem": 0.0,
            "avg_buy_open_to_next_open": 0.0,
            "med_buy_open_to_next_open": 0.0,
            "win_rate_buy_open": 0.0,
            "max_open_prem": 0.0,
            "min_open_prem": 0.0,
            "t_day_zt_rate": 0.0,
        }

    open_prems = [t["next_open_prem"] for t in trades]
    high_prems = [t["next_high_prem"] for t in trades]
    close_prems = [t["next_close_prem"] for t in trades]
    buy_open_rets = [t["buy_open_next_open_ret"] for t in trades]
    t_zt_cnt = sum(1 for t in trades if t["t_day_closed_zt"])

    return {
        "count": len(trades),
        "win_rate_open": round(sum(1 for x in open_prems if x > 0) / len(open_prems) * 100.0, 2),
        "avg_open_prem": round(sum(open_prems) / len(open_prems), 2),
        "med_open_prem": round(statistics.median(open_prems), 2),
        "avg_high_prem": round(sum(high_prems) / len(high_prems), 2),
        "med_high_prem": round(statistics.median(high_prems), 2),
        "avg_close_prem": round(sum(close_prems) / len(close_prems), 2),
        "avg_buy_open_to_next_open": round(sum(buy_open_rets) / len(buy_open_rets), 2),
        "med_buy_open_to_next_open": round(statistics.median(buy_open_rets), 2),
        "win_rate_buy_open": round(sum(1 for x in buy_open_rets if x > 0) / len(buy_open_rets) * 100.0, 2),
        "max_open_prem": round(max(open_prems), 2),
        "min_open_prem": round(min(open_prems), 2),
        "t_day_zt_rate": round(t_zt_cnt / len(trades) * 100.0, 2),
    }


def run_backtest(
    start_date: str = "20251215",
    end_date: str = "20261214",
    lookback_days: int = 20,
    min_yizi: int = 2,
    ferment_zt_threshold: int = 5,
    ferment_yizi_threshold: int = 2,
    min_20cm_open_pct: float = 15.0,
    force_scan: bool = False,
) -> dict:
    session = _make_session(32)
    all_dates = fetch_index_dates(session, limit_days=300)
    stocks = fetch_all_sh_sz_stocks(session)
    scan = load_or_build_market_daily_index(session, stocks, all_dates, force=force_scan)

    zt_by_date = {d: set(v) for d, v in scan["zt_by_date"].items()}
    yizi_by_date = {d: set(v) for d, v in scan["yizi_by_date"].items()}
    open15_20cm = scan["open15_20cm"]
    prev_zt_today_quote = scan["prev_zt_today_quote"]

    # 需要 T+1 日行情，故 T 日最多到倒数第二个交易日（且 >= start_date）
    eval_dates = [d for d in all_dates[:-1] if start_date <= d <= end_date]
    print(f"[BACKTEST] 回测区间：{eval_dates[0]} ~ {eval_dates[-1]}（共 {len(eval_dates)} 个交易日）", flush=True)

    # 1) 收集所有在回测区间内出现过竞价一字板的股票，一次性查概念
    all_yizi_codes = sorted({c for d in eval_dates for c in yizi_by_date.get(d, ())})
    concepts_cache_file = CACHE_DIR / "stock_concepts_cache.json"
    stock_concepts = {}
    if concepts_cache_file.is_file():
        stock_concepts = json.loads(concepts_cache_file.read_text(encoding="utf-8"))
    missing_concept_codes = [c for c in all_yizi_codes if c not in stock_concepts]
    if missing_concept_codes:
        print(f"[BACKTEST] 拉取 {len(missing_concept_codes)} 只历史一字板股票的东财 F10 精准概念...", flush=True)
        fetched = _fetch_stock_concepts_batch(missing_concept_codes)
        for c in missing_concept_codes:
            stock_concepts[c] = fetched.get(c, [])
        concepts_cache_file.write_text(json.dumps(stock_concepts, ensure_ascii=False), encoding="utf-8")

    # 2) 先找出所有回测日里出现过的候选题材，批量并发拉取成分股
    daily_candidates = {}
    all_candidate_theme_names = set()
    for d in eval_dates:
        yz_codes = sorted(yizi_by_date.get(d, ()))
        if len(yz_codes) < min_yizi:
            continue
        yz_objs = [{"code": c, "name": stocks.get(c, c), "held_limit_up": c in zt_by_date.get(d, ())} for c in yz_codes]
        cands = find_candidate_themes(yz_objs, stock_concepts, min_yizi_count=min_yizi)
        if cands:
            daily_candidates[d] = cands
            for c in cands:
                all_candidate_theme_names.add(c["name"])

    const_cache_file = CACHE_DIR / "theme_constituents_cache.json"
    theme_constituents = {}
    if const_cache_file.is_file():
        theme_constituents = json.loads(const_cache_file.read_text(encoding="utf-8"))
    missing_themes = sorted(t for t in all_candidate_theme_names if t not in theme_constituents)
    if missing_themes:
        print(f"[BACKTEST] 拉取 {len(missing_themes)} 个候选题材成分股...", flush=True)
        with ThreadPoolExecutor(max_workers=8) as ex:
            res_list = list(ex.map(_fetch_concept_constituents, missing_themes))
        for t_name, items in zip(missing_themes, res_list):
            theme_constituents[t_name] = items
        const_cache_file.write_text(json.dumps(theme_constituents, ensure_ascii=False), encoding="utf-8")

    # 3) 逐日执行严格策略筛选
    date_to_idx = {d: i for i, d in enumerate(all_dates)}
    breakout_day_records = []
    raw_signals = []

    for d in eval_dates:
        cands = daily_candidates.get(d)
        if not cands:
            continue
        di = date_to_idx[d]
        past_dates = all_dates[max(0, di - lookback_days) : di]
        history_days = [
            {
                "date": pd_str,
                "zt_codes": zt_by_date.get(pd_str, set()),
                "yizi_codes": yizi_by_date.get(pd_str, set()),
            }
            for pd_str in past_dates
        ]

        today_yizi_codes = yizi_by_date.get(d, set())
        today_zt_codes = zt_by_date.get(d, set())
        today_zt_map = {
            c: {
                "code": c,
                "name": stocks.get(c, c),
                "first_seal_time": "092500" if c in today_yizi_codes else "093500",
            }
            for c in today_zt_codes
        }

        # 构造昨日涨停 DataFrame（仅需昨日主板涨停且今日非一字的股票）
        prev_day_quotes = prev_zt_today_quote.get(d, {})
        prev_rows = []
        for c, q in prev_day_quotes.items():
            prev_rows.append(
                {
                    "代码": c,
                    "名称": stocks.get(c, c),
                    "昨日连板数": q["prev_boards"],
                    "昨日封板时间": "",
                    "涨跌幅": q["pct"],
                    "成交额": q["amount_yi"] * 1e8,
                    "最新价": q["price"],
                    "换手率": q["turnover"],
                }
            )
        prev_zt_df = pd.DataFrame(prev_rows) if prev_rows else pd.DataFrame()
        today_20cm_quotes = open15_20cm.get(d, {})
        merged_quotes = {}
        merged_quotes.update(today_20cm_quotes)
        merged_quotes.update(prev_day_quotes)

        day_breakouts = []
        for cand in cands:
            t_name = cand["name"]
            constituents = theme_constituents.get(t_name, [])
            const_codes = {x["code"] for x in constituents}
            ferm = check_theme_fermentation(
                t_name,
                const_codes,
                history_days,
                zt_threshold=ferment_zt_threshold,
                yizi_threshold=ferment_yizi_threshold,
            )
            if ferm["fermented"]:
                continue

            s1 = select_20cm_arbitrage_candidates(
                constituents,
                today_zt_map,
                today_yizi_codes,
                merged_quotes,
                min_open_pct=min_20cm_open_pct,
            )
            s2 = select_position_board_candidates(
                const_codes,
                prev_zt_df,
                today_zt_map,
                today_yizi_codes,
                merged_quotes,
            )
            day_breakouts.append({"theme": t_name, "yizi_count": cand["yizi_count"], "s1": len(s1), "s2": len(s2)})

            next_d = all_dates[di + 1]
            for item in s1:
                raw_signals.append(
                    {
                        "date": d,
                        "next_date": next_d,
                        "strategy": "策略1:20cm竞价≥15%",
                        "theme": t_name,
                        "yizi_count": cand["yizi_count"],
                        "code": item["code"],
                        "name": item["name"],
                        "prev_boards": 0,
                        "open_pct": item["open_pct"],
                        "t_close_pct": item["pct"],
                        "t_day_closed_zt": item["code"] in today_zt_codes,
                    }
                )
            for item in s2:
                raw_signals.append(
                    {
                        "date": d,
                        "next_date": next_d,
                        "strategy": "策略2:主板昨日已上板",
                        "theme": t_name,
                        "yizi_count": cand["yizi_count"],
                        "code": item["code"],
                        "name": item["name"],
                        "prev_boards": item["prev_boards"],
                        "open_pct": item["open_pct"],
                        "t_close_pct": item["pct"],
                        "t_day_closed_zt": item["code"] in today_zt_codes,
                    }
                )

        if day_breakouts:
            breakout_day_records.append({"date": d, "themes": day_breakouts})

    # 4) 按 (date, strategy, code) 去重并合并命中题材，避免同日多题材重复计数
    dedup_map = {}
    for sig in raw_signals:
        key = (sig["date"], sig["strategy"], sig["code"])
        if key not in dedup_map:
            entry = dict(sig)
            entry["themes"] = [sig["theme"]]
            dedup_map[key] = entry
        else:
            if sig["theme"] not in dedup_map[key]["themes"]:
                dedup_map[key]["themes"].append(sig["theme"])
            dedup_map[key]["yizi_count"] = max(dedup_map[key]["yizi_count"], sig["yizi_count"])

    unique_signals = sorted(dedup_map.values(), key=lambda x: (x["date"], x["strategy"], -x["open_pct"], x["code"]))
    print(f"[BACKTEST] 题材爆发日：{len(breakout_day_records)} 天，去重后命中信号：{len(unique_signals)} 笔", flush=True)

    # 5) 对所有命中股票拉取前复权 qfq 日K 计算精确次日溢价率（防止除权日失真）
    sig_codes = sorted({s["code"] for s in unique_signals})
    qfq_map = {}
    if sig_codes:
        print(f"[BACKTEST] 拉取 {len(sig_codes)} 只命中个股的前复权日K核验次日溢价...", flush=True)
        with ThreadPoolExecutor(max_workers=16) as ex:
            for c, rows in ex.map(lambda cc: _fetch_kline_one(session, cc, limit_days=290, adjust="qfq"), sig_codes):
                qfq_map[c] = {r[0]: r for r in rows}

    trades = []
    skipped_suspended = 0
    for sig in unique_signals:
        c = sig["code"]
        d = sig["date"]
        nd = sig["next_date"]
        kmap = qfq_map.get(c) or {}
        t_row = kmap.get(d)
        n_row = kmap.get(nd)
        if not t_row or not n_row:
            skipped_suspended += 1
            continue
        _, t_o, t_c, t_h, t_l, _, _ = t_row
        _, n_o, n_c, n_h, n_l, _, _ = n_row
        if t_c <= 0 or t_o <= 0:
            skipped_suspended += 1
            continue

        sig["next_open_prem"] = round((n_o - t_c) / t_c * 100.0, 2)
        sig["next_high_prem"] = round((n_h - t_c) / t_c * 100.0, 2)
        sig["next_close_prem"] = round((n_c - t_c) / t_c * 100.0, 2)
        sig["buy_open_next_open_ret"] = round((n_o - t_o) / t_o * 100.0, 2)
        sig["buy_open_next_high_ret"] = round((n_h - t_o) / t_o * 100.0, 2)
        sig["theme_str"] = "、".join(sig["themes"][:3]) + (f"等{len(sig['themes'])}个" if len(sig["themes"]) > 3 else "")
        trades.append(sig)

    s1_trades = [t for t in trades if t["strategy"].startswith("策略1")]
    s2_trades = [t for t in trades if t["strategy"].startswith("策略2")]
    s2_zt_trades = [t for t in s2_trades if t["t_day_closed_zt"]]
    s1_zt_trades = [t for t in s1_trades if t["t_day_closed_zt"]]

    monthly = defaultdict(list)
    for t in trades:
        monthly[t["date"][:6]].append(t)
    monthly_summary = {m: summarize_metrics(v) for m, v in sorted(monthly.items())}

    result = {
        "range": {"start": eval_dates[0], "end": eval_dates[-1], "trading_days": len(eval_dates)},
        "breakout_days_count": len(breakout_day_records),
        "skipped_suspended": skipped_suspended,
        "summary_all": summarize_metrics(trades),
        "summary_s1": summarize_metrics(s1_trades),
        "summary_s1_closed_zt": summarize_metrics(s1_zt_trades),
        "summary_s2": summarize_metrics(s2_trades),
        "summary_s2_closed_zt": summarize_metrics(s2_zt_trades),
        "monthly": monthly_summary,
        "trades": trades,
    }
    out_file = CACHE_DIR / f"backtest_result_{eval_dates[0]}_{eval_dates[-1]}.json"
    out_file.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[BACKTEST] 结果已保存：{out_file}", flush=True)
    return result


def main():
    parser = argparse.ArgumentParser(description="竞价题材爆发策略一年期次日溢价回测")
    parser.add_argument("--start", default="20251215", help="起始日期 YYYYMMDD")
    parser.add_argument("--end", default="20261214", help="结束日期 YYYYMMDD")
    parser.add_argument("--force-scan", action="store_true", help="强制重拉全市场日K")
    args = parser.parse_args()

    res = run_backtest(start_date=args.start, end_date=args.end, force_scan=args.force_scan)
    print("\n=== 汇总指标 ===")
    for label, key in [
        ("全部命中标的", "summary_all"),
        ("策略1(20cm竞价≥15%)", "summary_s1"),
        ("策略1(且T日封板)", "summary_s1_closed_zt"),
        ("策略2(主板昨日已上板)", "summary_s2"),
        ("策略2(且T日封板)", "summary_s2_closed_zt"),
    ]:
        m = res[key]
        print(
            f"{label}: 笔数={m['count']}, 次日开盘正溢价率={m['win_rate_open']}%, "
            f"次日开盘均值={m['avg_open_prem']:+.2f}%(中位{m['med_open_prem']:+.2f}%), "
            f"次日最高均值={m['avg_high_prem']:+.2f}%, 次日收盘均值={m['avg_close_prem']:+.2f}%, "
            f"T竞价买->次日开盘均值={m['avg_buy_open_to_next_open']:+.2f}%(胜率{m['win_rate_buy_open']}%), "
            f"T日封板率={m['t_day_zt_rate']}%"
        )

    print("\n=== 月度分布 ===")
    for ym, m in res["monthly"].items():
        print(
            f"{ym}: 笔数={m['count']}, 次日开盘均值={m['avg_open_prem']:+.2f}% (正溢价率{m['win_rate_open']}%), "
            f"次日最高均值={m['avg_high_prem']:+.2f}%, T竞价买->次日开盘={m['avg_buy_open_to_next_open']:+.2f}%"
        )

    print(f"\n=== 全部明细（共 {len(res['trades'])} 笔）===")
    for t in res["trades"]:
        print(
            f"{t['date']} | {t['strategy']} | {t['code']} {t['name']} | 题材:{t['theme_str']} | "
            f"昨{t['prev_boards']}板 | T竞价:{t['open_pct']:+.2f}% T收:{t['t_close_pct']:+.2f}%({'板' if t['t_day_closed_zt'] else '未'}) | "
            f"次日开:{t['next_open_prem']:+.2f}% 次日高:{t['next_high_prem']:+.2f}% 次日收:{t['next_close_prem']:+.2f}% | "
            f"竞价买次日开:{t['buy_open_next_open_ret']:+.2f}%"
        )


if __name__ == "__main__":
    main()
