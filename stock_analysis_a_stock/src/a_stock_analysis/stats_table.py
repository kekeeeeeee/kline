import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import akshare as ak
import pandas as pd
import requests

_STATS_LOCK = threading.Lock()
_STATS_CACHE = {}
_STATS_TTL = 60.0  # 秒
_BREADTH_FILE = Path(__file__).resolve().parents[3] / ".crewai-data" / "daily_breadth.json"


def _load_breadth_history() -> dict:
    try:
        if _BREADTH_FILE.is_file():
            return json.loads(_BREADTH_FILE.read_text(encoding="utf-8"))
    except Exception:
        pass
    return {}


def _save_breadth_history(date_str: str, up_cnt: int, down_cnt: int):
    try:
        _BREADTH_FILE.parent.mkdir(parents=True, exist_ok=True)
        hist = _load_breadth_history()
        hist[date_str] = {"up": up_cnt, "down": down_cnt}
        _BREADTH_FILE.write_text(json.dumps(hist, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def _fetch_today_breadth() -> tuple:
    """优先从财联社接口获取当日全A上涨家数与下跌家数，失败时降级东方财富。"""
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    try:
        r = requests.get(
            "https://x-quote.cls.cn/quote/index/home?app=CailianpressWeb&os=web&sv=7.7.5",
            timeout=5,
            proxies={"http": None, "https": None},
            headers=headers,
        ).json()
        dis = (r.get("data") or {}).get("up_down_dis") or {}
        up_cnt = int(dis.get("rise_num") or 0)
        down_cnt = int(dis.get("fall_num") or 0)
        if up_cnt > 0 or down_cnt > 0:
            return up_cnt, down_cnt
    except Exception:
        pass

    url = "https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&secids=1.000001,0.399001&fields=f104,f105"
    for _ in range(2):
        try:
            r = requests.get(url, timeout=5, proxies={"http": None, "https": None}, headers=headers).json()
            diffs = (r.get("data") or {}).get("diff") or []
            up_cnt = sum(int(item.get("f104") or 0) for item in diffs)
            down_cnt = sum(int(item.get("f105") or 0) for item in diffs)
            if up_cnt > 0 or down_cnt > 0:
                return up_cnt, down_cnt
        except Exception:
            time.sleep(0.2)
    return None, None


_STOCK_KLINE_CACHE = {}


def _fetch_stock_pct_map(code: str, limit_days: int = 35) -> dict:
    """从腾讯 newfqkline 获取个股近期每日涨跌幅 { 'YYYYMMDD': pct } 并缓存。"""
    code = str(code).strip()
    if not code:
        return {}
    if code in _STOCK_KLINE_CACHE:
        return _STOCK_KLINE_CACHE[code]
    prefix = "sh" if code.startswith(("6", "9")) else "sz"
    symbol = f"{prefix}{code}"
    out = {}
    try:
        url = f"https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param={symbol},day,,,{limit_days},qfq"
        r = requests.get(url, timeout=5, proxies={"http": None, "https": None}, headers={"User-Agent": "Mozilla/5.0"}).json()
        node = (r.get("data") or {}).get(symbol) or {}
        days_list = node.get("qfqday") or node.get("day") or []
        prev_close = None
        for row in days_list:
            if len(row) >= 3:
                d = str(row[0]).replace("-", "")
                close = float(row[2] or 0)
                if prev_close and prev_close > 0 and close > 0:
                    out[d] = round((close - prev_close) / prev_close * 100.0, 2)
                if close > 0:
                    prev_close = close
    except Exception:
        pass
    _STOCK_KLINE_CACHE[code] = out
    return out


def _compute_zb_perf_for_day(date_str: str, prev_zb_codes: list) -> float:
    """并发计算前一日炸板股在 date_str 当日的平均涨跌幅（%）。"""
    if not prev_zb_codes:
        return None
    codes = list(dict.fromkeys(str(c).strip() for c in prev_zb_codes if str(c).strip()))[:50]
    if not codes:
        return None
    with ThreadPoolExecutor(max_workers=10) as ex:
        maps = list(ex.map(_fetch_stock_pct_map, codes))
    pcts = [m[date_str] for m in maps if date_str in m]
    if pcts:
        return round(sum(pcts) / len(pcts), 2)
    return None


def _clean_pool(df):
    """过滤 ST/退市股并按股票代码去重，保证家数统计精准。"""
    if df is None or len(df) == 0:
        return pd.DataFrame()
    out = df.copy()
    if "名称" in out.columns:
        out = out[~out["名称"].astype(str).apply(_is_st)]
    if "代码" in out.columns:
        out = out.drop_duplicates(subset=["代码"], keep="first")
    return out


def _is_st(name: str) -> bool:
    u = str(name or "").upper()
    return "ST" in u or "退" in u


_AMOUNTS_CACHE = {}


def _fetch_index_amounts(limit_days: int = 180) -> dict:
    """从腾讯 newfqkline 接口获取最近若干交易日两市总成交额（亿元），稳定不限流。"""
    def _one(symbol: str) -> dict:
        url = (
            "https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get"
            f"?param={symbol},day,,,{limit_days},qfq"
        )
        r = requests.get(
            url,
            timeout=8,
            proxies={"http": None, "https": None},
            headers={"User-Agent": "Mozilla/5.0"},
        ).json()
        days_list = ((r.get("data") or {}).get(symbol) or {}).get("day") or []
        out = {}
        for row in days_list:
            # row[0] = 'YYYY-MM-DD', row[8] = 成交额（万元）
            if len(row) >= 9:
                d = str(row[0]).replace("-", "")
                out[d] = float(row[8] or 0)
        return out

    amounts = {}
    try:
        sh_map = _one("sh000001")
        sz_map = _one("sz399001")
        for d in sorted(set(sh_map.keys()) & set(sz_map.keys())):
            # 万元 -> 亿元
            amounts[d] = round((sh_map[d] + sz_map[d]) / 1e4, 0)
        if amounts:
            _AMOUNTS_CACHE.update(amounts)
            print(f"[STATS] 大盘量能拉取成功（腾讯源）：共 {len(amounts)} 个交易日", flush=True)
            return amounts
    except Exception as exc:
        print(f"[STATS] 大盘量能拉取失败：{type(exc).__name__}: {exc}", flush=True)

    if _AMOUNTS_CACHE:
        print(f"[STATS] 使用历史缓存的大盘量能：共 {len(_AMOUNTS_CACHE)} 个交易日", flush=True)
        return dict(_AMOUNTS_CACHE)
    return amounts


def _build_board_pattern(code: str, day_idx: int, zt_sets: list, today_lb: int) -> tuple:
    """
    计算某只股票在 day_idx 当天的上板形式，如 '5'、'4+1'、'4+1+1'、'5+1'。
    返回 (total_boards, pattern_str, is_qualified)
    严格规则：
      1. 往前逐交易日回溯，中间未涨停间隔 <= 2 天视为同一波；间隔 >= 3 天立即截断。
      2. 入选「最高板股票」条件：总板数 >= 5，且至少有一段连板 >= 4（即 5板及以上，或 4+1 及以上反包形态），
         过滤掉如 1+1+2+2、2+1+2 这类从未走出 4 连板的零散涨停。
    """
    segments = []
    cur_run = 0
    gap = 0
    i = day_idx
    while i >= 0 and (day_idx - i) < 16:
        if code in zt_sets[i]:
            cur_run += 1
            gap = 0
        else:
            if cur_run > 0:
                segments.append(cur_run)
                cur_run = 0
            gap += 1
            if gap >= 3:  # 中间间隔 >= 3 天，严格截断
                break
        i -= 1
    if cur_run > 0:
        segments.append(cur_run)

    segments.reverse()

    # 只保留首段 >= 4 连板起步的 x+X 形态（剔除 1+x / 2+x / 3+x 前缀）
    while len(segments) > 1 and segments[0] < 4:
        segments.pop(0)

    # 若当天实际连板数大于回溯窗口边缘（比如首日跨出窗口），用 today_lb 补齐
    if not segments:
        segments = [max(1, today_lb)]
    elif len(segments) == 1 and today_lb > segments[0]:
        segments[0] = today_lb

    total_boards = sum(segments)
    pattern = "+".join(str(x) for x in segments)
    # 5板及以上纯连板，或 首段>=4 且 后续>=1 的 x+X 反包形态（如 4+1、4+1+1、5+1）
    qualified = (len(segments) == 1 and segments[0] >= 5) or (
        len(segments) >= 2 and segments[0] >= 4 and all(x >= 1 for x in segments[1:])
    )
    return total_boards, pattern, qualified


def get_daily_stats(
    days: int = 10,
    start_date: str = "",
    end_date: str = "",
    force: bool = False,
) -> dict:
    start_clean = str(start_date or "").replace("-", "").replace(".", "").strip()
    end_clean = str(end_date or "").replace("-", "").replace(".", "").strip()
    cache_key = f"{days}|{start_clean}|{end_clean}"
    now_ts = time.time()
    with _STATS_LOCK:
        cached = _STATS_CACHE.get(cache_key)
        if not force and cached is not None and (now_ts - cached["ts"]) < _STATS_TTL:
            print(f"[STATS] 命中缓存 key={cache_key} rows={len(cached['data']['rows'])}", flush=True)
            return cached["data"]

    t0 = time.time()
    print(f"[STATS] 开始查询基础数据统计 days={days} start={start_clean or '-'} end={end_clean or '-'} force={force}", flush=True)

    # 按需计算需要拉取的天数，不再固定拉 180 天
    if start_clean:
        try:
            delta_days = (datetime.now() - datetime.strptime(start_clean, "%Y%m%d")).days
            req_limit = max(20, min(180, int(delta_days * 0.75) + 15))
        except Exception:
            req_limit = 60
    else:
        req_limit = max(20, days + 10)

    amounts_map = _fetch_index_amounts(limit_days=req_limit)
    all_dates = sorted(amounts_map.keys()) if amounts_map else []

    if start_clean or end_clean:
        if all_dates:
            filtered = [
                d for d in all_dates
                if (not start_clean or d >= start_clean) and (not end_clean or d <= end_clean)
            ]
            # 限制单次最多查 30 个交易日，防止接口拉取过慢
            filtered = filtered[-30:]
            if filtered:
                first_idx = all_dates.index(filtered[0])
                buf_start = max(0, first_idx - 5)
                trade_dates = all_dates[buf_start : all_dates.index(filtered[-1]) + 1]
                target_set = set(filtered)
            else:
                trade_dates = []
                target_set = set()
        else:
            trade_dates = []
            target_set = set()
    else:
        need_days = days + 5
        if all_dates:
            trade_dates = all_dates[-need_days:]
            target_set = set(all_dates[-days:])
        else:
            today = datetime.now()
            trade_dates = [(today - timedelta(days=i)).strftime("%Y%m%d") for i in range(need_days * 2)]
            trade_dates.reverse()
            target_set = None

    # 拉取每日涨停、炸板、跌停池
    raw_days = []
    for d in trade_dates:
        try:
            zt_df = ak.stock_zt_pool_em(date=d)
        except Exception:
            zt_df = None
        if zt_df is None or len(zt_df) == 0:
            continue
        try:
            zb_df = ak.stock_zt_pool_zbgc_em(date=d)
        except Exception:
            zb_df = None
        try:
            dt_df = ak.stock_zt_pool_dtgc_em(date=d)
        except Exception:
            dt_df = None
        try:
            prev_zt_df = ak.stock_zt_pool_previous_em(date=d)
        except Exception:
            prev_zt_df = None

        raw_days.append({"date": d, "zt": zt_df, "zb": zb_df, "dt": dt_df, "prev_zt": prev_zt_df})

    # 构造每日非 ST 涨停代码集合，用于回溯 4+1 / 4+1+1 形态
    zt_sets = []
    for item in raw_days:
        df = item["zt"]
        codes = set()
        for _, r in df.iterrows():
            if not _is_st(r.get("名称", "")):
                codes.add(str(r.get("代码", "")))
        zt_sets.append(codes)

    latest_trade_date = all_dates[-1] if all_dates else datetime.now().strftime("%Y%m%d")
    today_str = datetime.now().strftime("%Y%m%d")
    breadth_hist = _load_breadth_history()
    if latest_trade_date == today_str or latest_trade_date not in breadth_hist:
        today_up, today_down = _fetch_today_breadth()
        if today_up is not None and today_down is not None:
            breadth_hist[latest_trade_date] = {"up": today_up, "down": today_down}
            _save_breadth_history(latest_trade_date, today_up, today_down)

    rows = []
    prev_zb_codes = []
    for idx, item in enumerate(raw_days):
        d = item["date"]
        zt_df = item["zt"]
        zb_df = item["zb"]
        dt_df = item["dt"]
        prev_zt_df = item.get("prev_zt")

        # 过滤非 ST 并按代码去重
        zt_non_st = _clean_pool(zt_df)
        dt_non_st = _clean_pool(dt_df)
        zb_non_st = _clean_pool(zb_df)
        prev_zt_clean = _clean_pool(prev_zt_df)
        zb_count = int(len(zb_non_st))

        # 昨日涨停表现 & 昨日连板表现
        prev_zt_perf = None
        prev_lb_perf = None
        if len(prev_zt_clean) > 0 and "涨跌幅" in prev_zt_clean.columns:
            pct_series = pd.to_numeric(prev_zt_clean["涨跌幅"], errors="coerce").dropna()
            if len(pct_series) > 0:
                prev_zt_perf = round(float(pct_series.mean()), 2)
            if "昨日连板数" in prev_zt_clean.columns:
                lb_mask = pd.to_numeric(prev_zt_clean["昨日连板数"], errors="coerce").fillna(1) >= 2
                lb_series = pd.to_numeric(prev_zt_clean.loc[lb_mask, "涨跌幅"], errors="coerce").dropna()
                if len(lb_series) > 0:
                    prev_lb_perf = round(float(lb_series.mean()), 2)

        # 昨日炸板表现（仅对目标展示日期区间计算，避免缓冲日浪费请求）
        in_target = (target_set is None) or (d in target_set)
        prev_zb_perf = _compute_zb_perf_for_day(d, prev_zb_codes) if (in_target and prev_zb_codes) else None
        b_item = breadth_hist.get(d) or {}
        up_count = b_item.get("up")
        down_count = b_item.get("down")

        # 记录当日炸板代码供下一日使用
        prev_zb_codes = zb_non_st["代码"].astype(str).tolist() if (len(zb_non_st) > 0 and "代码" in zb_non_st.columns) else []

        zt_count = int(len(zt_non_st))
        dt_count = int(len(dt_non_st))

        lb_2 = lb_3 = lb_4 = lb_5_plus = 0
        max_board = 0
        high_stocks = []
        all_board_stocks = []

        if len(zt_non_st) > 0:
            for _, r in zt_non_st.iterrows():
                code = str(r.get("代码", ""))
                name = str(r.get("名称", ""))
                lb = int(r.get("连板数", 1) or 1)

                if lb > max_board:
                    max_board = lb

                total_b, pattern, qualified = _build_board_pattern(code, idx, zt_sets, lb)
                all_board_stocks.append((lb, total_b, f"{name}{pattern}"))

                if lb == 2:
                    lb_2 += 1
                elif lb == 3:
                    lb_3 += 1
                elif lb == 4:
                    lb_4 += 1
                elif lb >= 5:
                    lb_5_plus += 1

                if qualified:
                    high_stocks.append((total_b, lb, f"{name}{pattern}"))

        # 排序：总板数降序、连板数降序；若无5板及以上，则展示当日最高连板股票名称
        if high_stocks:
            high_stocks.sort(key=lambda x: (x[0], x[1]), reverse=True)
            labels = list(dict.fromkeys(lbl for _, _, lbl in high_stocks))
            max_board_text = "，".join(labels)
        elif max_board > 0 and all_board_stocks:
            top_only = [item for item in all_board_stocks if item[0] == max_board]
            top_only.sort(key=lambda x: x[1], reverse=True)
            labels = list(dict.fromkeys(lbl for _, _, lbl in top_only))
            max_board_text = "，".join(labels)
        else:
            max_board_text = "0"

        lianban_total = lb_2 + lb_3 + lb_4 + lb_5_plus
        touch_zt = zt_count + zb_count
        zb_rate = round(zb_count / touch_zt * 100.0, 2) if touch_zt > 0 else 0.0
        amt_yi = int(amounts_map.get(d, 0))

        rows.append(
            {
                "date": f"{d[:4]}.{d[4:6]}.{d[6:]}",
                "zt_count": zt_count,
                "zt_diff": 0,
                "dt_count": dt_count,
                "dt_diff": 0,
                "lianban": lianban_total,
                "lianban_diff": 0,
                "lb_2": lb_2,
                "lb_3": lb_3,
                "lb_4": lb_4,
                "lb_5_plus": lb_5_plus,
                "max_board_text": max_board_text,
                "amount_yi": amt_yi,
                "amount_diff_pct": 0.0,
                "zb_rate": zb_rate,
                "prev_zt_perf": prev_zt_perf,
                "prev_lb_perf": prev_lb_perf,
                "prev_zb_perf": prev_zb_perf,
                "up_count": up_count,
                "down_count": down_count,
            }
        )

    # 计算相对前一日的增减
    for i in range(1, len(rows)):
        prev = rows[i - 1]
        curr = rows[i]
        curr["zt_diff"] = curr["zt_count"] - prev["zt_count"]
        curr["dt_diff"] = curr["dt_count"] - prev["dt_count"]
        curr["lianban_diff"] = curr["lianban"] - prev["lianban"]
        if prev["amount_yi"] > 0 and curr["amount_yi"] > 0:
            curr["amount_diff_pct"] = round(
                (curr["amount_yi"] - prev["amount_yi"]) / prev["amount_yi"] * 100.0, 2
            )

    # 只返回目标日期范围内的数据，按日期正序（最新在最下面，与 Excel 习惯一致）
    if target_set is not None:
        result_rows = [r for r in rows if r["date"].replace(".", "") in target_set]
    else:
        result_rows = rows[-days:]

    data = {
        "updated_at": datetime.now().strftime("%H:%M:%S"),
        "days": len(result_rows),
        "start_date": result_rows[0]["date"].replace(".", "-") if result_rows else start_date,
        "end_date": result_rows[-1]["date"].replace(".", "-") if result_rows else end_date,
        "rows": result_rows,
    }

    with _STATS_LOCK:
        _STATS_CACHE[cache_key] = {"ts": now_ts, "data": data}
    print(f"[STATS] 查询完成 rows={len(result_rows)} 耗时={time.time() - t0:.2f}s", flush=True)
    return data
