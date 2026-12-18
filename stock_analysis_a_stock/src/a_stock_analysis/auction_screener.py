import argparse
import json
import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

import akshare as ak
import pandas as pd
import requests

_SCREENER_LOCK = threading.Lock()
_SCREENER_CACHE = {}
_SCREENER_TTL = 60.0

_HISTORY_CACHE_FILE = Path(__file__).resolve().parents[3] / ".crewai-data" / "auction_history_cache.json"
_CONCEPT_CONSTITUENTS_CACHE = {}
_CONCEPT_CACHE_TTL = 3600.0

_EM_F10_URL = "https://datacenter.eastmoney.com/securities/api/data/v1/get"
_HTTP_HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
_NO_PROXY = {"http": None, "https": None}

NOISE_BOARDS = {
    "昨日涨停",
    "昨日连板",
    "昨日触板",
    "昨日涨停_含一字",
    "昨日连板_含一字",
    "沪股通",
    "深股通",
    "融资融券",
    "转融券标的",
    "标准普尔",
    "富时罗素",
    "MSCI中国",
    "中证500",
    "沪深300",
    "上证180_",
    "上证380",
    "深证100R",
    "深成500",
    "创业板综",
    "百元股",
    "低价股",
    "微盘股",
    "破净股",
    "高股息精选",
    "预盈预增",
    "预亏预减",
    "股权转让",
    "送转预期",
    "次新股",
    "注册制次新股",
    "ST股",
    "参股新三板",
    "QFII重仓",
    "基金重仓",
    "社保重仓",
    "机构重仓",
    "HS300_",
}


def is_st_stock(name: str) -> bool:
    u = str(name or "").upper()
    return "ST" in u or "退" in u


def is_20cm_stock(code: str) -> bool:
    c = str(code or "").strip()
    return c.startswith(("300", "301", "688"))


def is_mainboard_stock(code: str) -> bool:
    c = str(code or "").strip()
    return c.startswith(("000", "001", "002", "003", "600", "601", "603", "605"))


def normalize_seal_time(val) -> str:
    raw = str(val or "").strip().replace(":", "")
    if not raw or raw.lower() in ("nan", "none", "--"): 
        return ""
    if raw.endswith(".0"):
        raw = raw[:-2]
    if raw.isdigit() and len(raw) == 5:
        raw = "0" + raw
    return raw


def format_seal_time(val) -> str:
    t = normalize_seal_time(val)
    if len(t) == 6 and t.isdigit():
        return f"{t[:2]}:{t[2:4]}:{t[4:6]}"
    return t or "--"


def is_auction_yizi(first_seal_time) -> bool:
    t = normalize_seal_time(first_seal_time)
    return t.startswith("0925")


def _is_noise_board(board_name: str) -> bool:
    b = str(board_name or "").strip()
    if not b or b in NOISE_BOARDS:
        return True
    for kw in ("昨日", "股通", "重仓", "融资融券", "板块", "MSCI", "罗素", "标普", "标准普尔", "中证", "沪深300", "上证", "深证", "证金"):
        if kw in b:
            return True
    return False


def _safe_float(val, default: float = 0.0) -> float:
    try:
        if val is None or pd.isna(val):
            return default
        return float(val)
    except Exception:
        return default


def _safe_int(val, default: int = 0) -> int:
    try:
        if val is None or pd.isna(val):
            return default
        return int(float(val))
    except Exception:
        return default


def extract_auction_yizi_stocks(zt_df: Optional[pd.DataFrame], zb_df: Optional[pd.DataFrame]) -> list:
    """提取当日 09:25 竞价封板的非 ST 个股（含封死与开板炸板），按代码去重。"""
    result = []
    seen = set()

    if zt_df is not None and len(zt_df) > 0:
        for _, row in zt_df.iterrows():
            code = str(row.get("代码", "")).strip()
            name = str(row.get("名称", "")).strip()
            if not code or code in seen or is_st_stock(name):
                continue
            first_time = normalize_seal_time(row.get("首次封板时间", ""))
            if not is_auction_yizi(first_time):
                continue
            seen.add(code)
            result.append(
                {
                    "code": code,
                    "name": name,
                    "first_seal_time": first_time,
                    "first_seal_time_fmt": format_seal_time(first_time),
                    "last_seal_time": normalize_seal_time(row.get("最后封板时间", "")),
                    "open_count": _safe_int(row.get("炸板次数", 0)),
                    "boards": _safe_int(row.get("连板数", 1), 1),
                    "pct": round(_safe_float(row.get("涨跌幅", 0.0)), 2),
                    "turnover": round(_safe_float(row.get("换手率", 0.0)), 2),
                    "seal_yi": round(_safe_float(row.get("封板资金", 0.0)) / 1e8, 2),
                    "industry": str(row.get("所属行业", "未知") or "未知"),
                    "held_limit_up": True,
                }
            )

    if zb_df is not None and len(zb_df) > 0:
        for _, row in zb_df.iterrows():
            code = str(row.get("代码", "")).strip()
            name = str(row.get("名称", "")).strip()
            if not code or code in seen or is_st_stock(name):
                continue
            first_time = normalize_seal_time(row.get("首次封板时间", ""))
            if not is_auction_yizi(first_time):
                continue
            seen.add(code)
            result.append(
                {
                    "code": code,
                    "name": name,
                    "first_seal_time": first_time,
                    "first_seal_time_fmt": format_seal_time(first_time),
                    "last_seal_time": "",
                    "open_count": _safe_int(row.get("炸板次数", 1), 1),
                    "boards": 0,
                    "pct": round(_safe_float(row.get("涨跌幅", 0.0)), 2),
                    "turnover": round(_safe_float(row.get("换手率", 0.0)), 2),
                    "seal_yi": 0.0,
                    "industry": str(row.get("所属行业", "未知") or "未知"),
                    "held_limit_up": False,
                }
            )

    return result


def find_candidate_themes(
    yizi_stocks: list,
    stock_concepts: dict,
    min_yizi_count: int = 2,
) -> list:
    """按概念聚合竞价一字板，筛选同题材一字板数量 >= min_yizi_count 的候选题材。"""
    theme_map = defaultdict(list)
    for stock in yizi_stocks:
        code = stock["code"]
        seen_boards = set()
        for board in stock_concepts.get(code, []):
            b = str(board or "").strip()
            if _is_noise_board(b) or b in seen_boards:
                continue
            seen_boards.add(b)
            theme_map[b].append(stock)

    candidates = []
    for name, stocks in theme_map.items():
        if len(stocks) >= min_yizi_count:
            candidates.append(
                {
                    "name": name,
                    "yizi_count": len(stocks),
                    "yizi_stocks": stocks,
                }
            )

    candidates.sort(key=lambda x: (-x["yizi_count"], x["name"]))
    return candidates


def check_theme_fermentation(
    theme_name: str,
    constituent_codes: set,
    history_days: list,
    zt_threshold: int = 5,
    yizi_threshold: int = 2,
) -> dict:
    """
    标准 A 发酵判定：近 N 个交易日（不含今天）内，若任意交易日该题材
    单日涨停 >= zt_threshold 或 单日竞价一字板 >= yizi_threshold，则判定为已发酵。
    """
    max_zt = 0
    max_zt_date = ""
    max_yizi = 0
    max_yizi_date = ""
    events = []

    for day in history_days:
        d = str(day.get("date", ""))
        zt_codes = set(day.get("zt_codes") or ())
        yizi_codes = set(day.get("yizi_codes") or ())
        day_zt = len(constituent_codes & zt_codes)
        day_yizi = len(constituent_codes & yizi_codes)

        if day_zt > max_zt:
            max_zt = day_zt
            max_zt_date = d
        if day_yizi > max_yizi:
            max_yizi = day_yizi
            max_yizi_date = d

        if day_zt >= zt_threshold or day_yizi >= yizi_threshold:
            events.append(
                {
                    "date": d,
                    "zt_count": day_zt,
                    "yizi_count": day_yizi,
                }
            )

    return {
        "theme": theme_name,
        "fermented": len(events) > 0,
        "lookback_days": len(history_days),
        "max_zt_count": max_zt,
        "max_zt_date": max_zt_date,
        "max_yizi_count": max_yizi,
        "max_yizi_date": max_yizi_date,
        "ferment_events": events,
    }


def select_20cm_arbitrage_candidates(
    constituents: list,
    today_zt_map: dict,
    today_yizi_codes: set,
    quote_map: dict,
    min_open_pct: float = 15.0,
) -> list:
    """策略 1（纯竞价口径）：同题材 20cm 非一字板，且竞价涨幅 >= min_open_pct（默认 15%）。"""
    qualified = []
    seen = set()

    for item in constituents:
        code = str(item.get("code", "")).strip()
        name = str(item.get("name", "")).strip()
        if not code or code in seen or not is_20cm_stock(code) or is_st_stock(name):
            continue
        if code in today_yizi_codes:
            continue
        seen.add(code)

        zt_info = today_zt_map.get(code)
        if zt_info is not None and is_auction_yizi(zt_info.get("first_seal_time", "")):
            continue

        q = quote_map.get(code)
        if not q or q.get("open_pct") is None:
            continue
        open_pct = round(_safe_float(q.get("open_pct"), -999.0), 2)
        if open_pct < min_open_pct:
            continue

        qualified.append(
            {
                "code": code,
                "name": (zt_info.get("name") if zt_info else None) or name,
                "board_type": "科创板" if code.startswith("688") else "创业板",
                "status": "竞价符合",
                "is_first_board": False,
                "first_seal_time": "",
                "first_seal_time_fmt": "--",
                "open_pct": open_pct,
                "pct": round(_safe_float(q.get("pct", open_pct)), 2),
                "price": round(_safe_float(q.get("price", 0.0)), 2),
                "turnover": round(_safe_float(q.get("turnover", 0.0)), 2),
                "amount_yi": round(_safe_float(q.get("amount_yi", 0.0)), 2),
            }
        )

    qualified.sort(key=lambda x: (-x["open_pct"], -x["amount_yi"], x["code"]))
    return qualified


def select_position_board_candidates(
    constituent_codes: set,
    prev_zt_df: Optional[pd.DataFrame],
    today_zt_map: dict,
    today_yizi_codes: set,
    quote_map: dict,
) -> list:
    """策略 2（纯竞价口径）：同题材昨日已上板的主板票（排除今日竞价一字板）。"""
    if prev_zt_df is None or len(prev_zt_df) == 0:
        return []

    qualified = []
    seen = set()

    for _, row in prev_zt_df.iterrows():
        code = str(row.get("代码", "")).strip()
        name = str(row.get("名称", "")).strip()
        if not code or code in seen or code not in constituent_codes:
            continue
        if not is_mainboard_stock(code) or is_st_stock(name):
            continue
        if code in today_yizi_codes:
            continue
        seen.add(code)

        zt_info = today_zt_map.get(code)
        if zt_info is not None and is_auction_yizi(zt_info.get("first_seal_time", "")):
            continue

        prev_boards = _safe_int(row.get("昨日连板数", 1), 1)
        prev_seal = format_seal_time(row.get("昨日封板时间", ""))
        q = quote_map.get(code) or {}

        qualified.append(
            {
                "code": code,
                "name": (zt_info.get("name") if zt_info else None) or name,
                "prev_boards": prev_boards,
                "prev_seal_time": prev_seal,
                "status": "竞价符合",
                "is_first_board": False,
                "first_seal_time": "",
                "first_seal_time_fmt": "--",
                "open_pct": round(_safe_float(q.get("open_pct", 0.0)), 2),
                "pct": round(_safe_float(q.get("pct", row.get("涨跌幅", 0.0))), 2),
                "price": round(_safe_float(q.get("price", row.get("最新价", 0.0))), 2),
                "turnover": round(_safe_float(q.get("turnover", row.get("换手率", 0.0))), 2),
                "amount_yi": round(_safe_float(q.get("amount_yi", _safe_float(row.get("成交额", 0.0)) / 1e8)), 2),
            }
        )

    qualified.sort(key=lambda x: (-x["prev_boards"], -x["open_pct"], -x["amount_yi"], x["code"]))
    return qualified


def _fetch_trading_dates(limit_days: int = 80) -> list:
    """从腾讯上证指数日K获取最近交易日列表（YYYYMMDD 正序）。"""
    try:
        url = (
            "https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get"
            f"?param=sh000001,day,,,{limit_days},qfq"
        )
        r = requests.get(url, timeout=8, proxies=_NO_PROXY, headers=_HTTP_HEADERS).json()
        days_list = ((r.get("data") or {}).get("sh000001") or {}).get("day") or []
        dates = [str(row[0]).replace("-", "") for row in days_list if len(row) >= 1]
        if dates:
            return sorted(set(dates))
    except Exception:
        pass
    today = datetime.now()
    out = [(today - timedelta(days=i)).strftime("%Y%m%d") for i in range(limit_days)]
    out.reverse()
    return out


def _fetch_stock_concepts_batch(codes: list) -> dict:
    """批量从东财 F10 题材接口获取个股精准概念（IS_PRECISE=1）。"""
    mapping = defaultdict(list)
    clean_codes = [str(c).strip() for c in codes if str(c).strip()]
    if not clean_codes:
        return {}

    for i in range(0, 20 * ((len(clean_codes) + 19) // 20), 20):
        chunk = clean_codes[i : i + 20]
        in_expr = ",".join(f'"{c}"' for c in chunk)
        page = 1
        while True:
            params = {
                "reportName": "RPT_F10_CORETHEME_BOARDTYPE",
                "columns": "SECURITY_CODE,SECURITY_NAME_ABBR,BOARD_CODE,BOARD_NAME,IS_PRECISE",
                "filter": f'(SECURITY_CODE in ({in_expr}))(IS_PRECISE="1")',
                "pageNumber": page,
                "pageSize": 500,
            }
            try:
                r = requests.get(_EM_F10_URL, params=params, timeout=10, proxies=_NO_PROXY, headers=_HTTP_HEADERS).json()
                res = r.get("result") or {}
                rows = res.get("data") or []
                for x in rows:
                    sc = str(x.get("SECURITY_CODE", "")).strip()
                    bn = str(x.get("BOARD_NAME", "")).strip()
                    if sc and bn and not _is_noise_board(bn):
                        mapping[sc].append(bn)
                pages = int(res.get("pages") or 1)
                if page >= pages:
                    break
                page += 1
            except Exception:
                break
    return dict(mapping)


def _fetch_concept_constituents(board_name: str) -> list:
    """获取指定概念题材的精准成分股列表 [{'code': ..., 'name': ...}]（带内存缓存）。"""
    now_ts = time.time()
    cached = _CONCEPT_CONSTITUENTS_CACHE.get(board_name)
    if cached and (now_ts - cached["ts"]) < _CONCEPT_CACHE_TTL:
        return cached["items"]

    items = []
    seen = set()
    page = 1
    while True:
        params = {
            "reportName": "RPT_F10_CORETHEME_BOARDTYPE",
            "columns": "SECURITY_CODE,SECURITY_NAME_ABBR,BOARD_NAME,IS_PRECISE",
            "filter": f'(BOARD_NAME="{board_name}")(IS_PRECISE="1")',
            "pageNumber": page,
            "pageSize": 500,
        }
        try:
            r = requests.get(_EM_F10_URL, params=params, timeout=10, proxies=_NO_PROXY, headers=_HTTP_HEADERS).json()
            res = r.get("result") or {}
            rows = res.get("data") or []
            for x in rows:
                code = str(x.get("SECURITY_CODE", "")).strip()
                name = str(x.get("SECURITY_NAME_ABBR", "")).strip()
                if code and code not in seen:
                    seen.add(code)
                    items.append({"code": code, "name": name})
            pages = int(res.get("pages") or 1)
            if page >= pages:
                break
            page += 1
        except Exception:
            break

    if items:
        _CONCEPT_CONSTITUENTS_CACHE[board_name] = {"ts": now_ts, "items": items}
    return items


def _load_history_disk_cache() -> dict:
    try:
        if _HISTORY_CACHE_FILE.is_file():
            return json.loads(_HISTORY_CACHE_FILE.read_text(encoding="utf-8"))
    except Exception:
        pass
    return {}


def _save_history_disk_cache(cache: dict):
    try:
        _HISTORY_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        # 仅保留最近 60 天，避免文件无限增长
        keys = sorted(cache.keys())[-60:]
        trimmed = {k: cache[k] for k in keys}
        _HISTORY_CACHE_FILE.write_text(json.dumps(trimmed, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def _fetch_single_day_zt_yizi(date_str: str) -> dict:
    zt_codes = set()
    yizi_codes = set()
    try:
        zt_df = ak.stock_zt_pool_em(date=date_str)
    except Exception:
        zt_df = None
    if zt_df is not None and len(zt_df) > 0:
        for _, r in zt_df.iterrows():
            code = str(r.get("代码", "")).strip()
            name = str(r.get("名称", "")).strip()
            if not code or is_st_stock(name):
                continue
            zt_codes.add(code)
            if is_auction_yizi(r.get("首次封板时间", "")):
                yizi_codes.add(code)
    try:
        zb_df = ak.stock_zt_pool_zbgc_em(date=date_str)
    except Exception:
        zb_df = None
    if zb_df is not None and len(zb_df) > 0:
        for _, r in zb_df.iterrows():
            code = str(r.get("代码", "")).strip()
            name = str(r.get("名称", "")).strip()
            if not code or is_st_stock(name):
                continue
            if is_auction_yizi(r.get("首次封板时间", "")):
                yizi_codes.add(code)
    return {"date": date_str, "zt_codes": sorted(zt_codes), "yizi_codes": sorted(yizi_codes)}


def _load_history_days(past_dates: list, today_str: str) -> list:
    """并发加载过去 N 个交易日的涨停与一字板代码集合，已收盘历史日持久化缓存。"""
    disk_cache = _load_history_disk_cache()
    missing = [d for d in past_dates if d not in disk_cache or d == today_str]

    if missing:
        with ThreadPoolExecutor(max_workers=6) as ex:
            fetched = list(ex.map(_fetch_single_day_zt_yizi, missing))
        updated = False
        for item in fetched:
            d = item["date"]
            if item["zt_codes"] or item["yizi_codes"]:
                disk_cache[d] = item
                updated = True
        if updated:
            _save_history_disk_cache(disk_cache)

    result = []
    for d in past_dates:
        item = disk_cache.get(d)
        if item:
            result.append(
                {
                    "date": d,
                    "zt_codes": set(item.get("zt_codes") or []),
                    "yizi_codes": set(item.get("yizi_codes") or []),
                }
            )
    return result


def _fetch_tencent_quotes(codes: list) -> dict:
    """批量从腾讯行情获取实时/竞价开盘涨幅、当前涨幅、成交额与换手率。"""
    clean_codes = list(dict.fromkeys(str(c).strip() for c in codes if str(c).strip()))
    out = {}
    for i in range(0, len(clean_codes), 60):
        chunk = clean_codes[i : i + 60]
        symbols = [("sh" if c.startswith(("6", "9")) else "sz") + c for c in chunk]
        url = "https://qt.gtimg.cn/q=" + ",".join(symbols)
        try:
            resp = requests.get(url, timeout=6, proxies=_NO_PROXY, headers=_HTTP_HEADERS)
            resp.encoding = "gbk"
            for line in resp.text.strip().splitlines():
                parts = line.split("~")
                if len(parts) < 39:
                    continue
                code = str(parts[2]).strip()
                price = _safe_float(parts[3])
                prev_close = _safe_float(parts[4])
                open_price = _safe_float(parts[5])
                pct = _safe_float(parts[32])
                amt_wan = _safe_float(parts[37])
                turnover = _safe_float(parts[38])
                open_pct = round((open_price - prev_close) / prev_close * 100.0, 2) if (prev_close > 0 and open_price > 0) else 0.0
                out[code] = {
                    "price": round(price, 2),
                    "prev_close": round(prev_close, 2),
                    "open_price": round(open_price, 2),
                    "open_pct": open_pct,
                    "pct": round(pct, 2),
                    "amount_yi": round(amt_wan / 1e4, 2),
                    "turnover": round(turnover, 2),
                }
        except Exception:
            continue
    return out


def _build_today_zt_map(zt_df: Optional[pd.DataFrame]) -> dict:
    out = {}
    if zt_df is None or len(zt_df) == 0:
        return out
    for _, r in zt_df.iterrows():
        code = str(r.get("代码", "")).strip()
        name = str(r.get("名称", "")).strip()
        if not code or is_st_stock(name):
            continue
        out[code] = {
            "code": code,
            "name": name,
            "first_seal_time": normalize_seal_time(r.get("首次封板时间", "")),
            "last_seal_time": normalize_seal_time(r.get("最后封板时间", "")),
            "pct": round(_safe_float(r.get("涨跌幅", 0.0)), 2),
            "price": round(_safe_float(r.get("最新价", 0.0)), 2),
            "turnover": round(_safe_float(r.get("换手率", 0.0)), 2),
            "amount_yi": round(_safe_float(r.get("成交额", 0.0)) / 1e8, 2),
            "boards": _safe_int(r.get("连板数", 1), 1),
        }
    return out


def format_screener_report(data: dict) -> str:
    """格式化文本输出；无符合条件标的时明确输出「无」。"""
    td = data.get("trade_date", "--")
    yizi = data.get("auction_yizi_stocks") or []
    candidates = data.get("candidate_themes") or []
    breakouts = data.get("breakout_themes") or []

    lines = [
        f"【竞价题材爆发筛选】日期：{td}",
        f"今日 09:25 竞价一字板（非ST）：{len(yizi)} 只",
    ]
    if yizi:
        lines.append("  " + "、".join(f"{s['name']}({s['code']})" for s in yizi))

    params = data.get("params") or {}
    min_20cm_open = params.get("min_20cm_open_pct", 15.0)

    if not breakouts:
        lines.append("\n【符合条件的题材爆发日】：无")
        lines.append(f"【策略1：20cm竞价涨幅≥{min_20cm_open:g}%（非一字）】：无")
        lines.append("【策略2：主板昨日已上板（非一字）】：无")
        if candidates:
            lines.append("\n（注：今日出现 ≥2 只竞价一字板的候选题材均在近 20 个交易日内发酵过，已过滤：）")
            for c in candidates[:10]:
                f = c.get("fermentation") or {}
                ev = f.get("ferment_events") or []
                ev_str = "、".join(f"{e['date']}(涨停{e['zt_count']}/一字{e['yizi_count']})" for e in ev[:3])
                lines.append(f"  - {c['name']}（今日一字 {c['yizi_count']} 只）| 近期发酵：{ev_str}")
        return "\n".join(lines)

    lines.append(f"\n【符合条件的题材爆发日】：共 {len(breakouts)} 个")
    for b in breakouts:
        yz_names = "、".join(f"{s['name']}({s['code']})" for s in b["yizi_stocks"])
        f = b.get("fermentation") or {}
        lines.append(
            f"\n▶ 题材：{b['name']}（今日竞价一字 {b['yizi_count']} 只：{yz_names}；近{f.get('lookback_days', 20)}日最高单日涨停 {f.get('max_zt_count', 0)} 只、最高一字 {f.get('max_yizi_count', 0)} 只）"
        )
        s1 = b.get("strategy_20cm") or []
        if not s1:
            lines.append(f"  [策略1 · 20cm竞价涨幅≥{min_20cm_open:g}%]：无")
        else:
            lines.append(f"  [策略1 · 20cm竞价涨幅≥{min_20cm_open:g}%]：")
            for x in s1:
                lines.append(
                    f"    - {x['name']}({x['code']}, {x['board_type']}) [{x.get('status', '竞价符合')}] 竞价:{x['open_pct']:+.2f}% 现涨:{x['pct']:+.2f}% 成交:{x['amount_yi']}亿"
                )
        s2 = b.get("strategy_position_board") or []
        if not s2:
            lines.append("  [策略2 · 主板昨日已上板]：无")
        else:
            lines.append("  [策略2 · 主板昨日已上板]：")
            for x in s2:
                lines.append(
                    f"    - {x['name']}({x['code']}) [{x.get('status', '竞价符合')}] 昨{x['prev_boards']}板(昨封:{x['prev_seal_time']}) 竞价:{x['open_pct']:+.2f}% 现涨:{x['pct']:+.2f}% 成交:{x['amount_yi']}亿"
                )
    return "\n".join(lines)


def screen_auction_breakout(
    trade_date: str = "",
    lookback_days: int = 20,
    min_yizi: int = 2,
    ferment_zt_threshold: int = 5,
    ferment_yizi_threshold: int = 2,
    min_20cm_open_pct: float = 15.0,
    force: bool = False,
) -> dict:
    """执行竞价题材爆发日筛选（纯竞价口径：策略1 20cm竞价涨幅≥15%；策略2 主板昨日已上板）。"""
    date_clean = str(trade_date or "").replace("-", "").replace(".", "").strip()
    cache_key = f"{date_clean}|{lookback_days}|{min_yizi}|{ferment_zt_threshold}|{ferment_yizi_threshold}|{min_20cm_open_pct}"
    now_ts = time.time()
    with _SCREENER_LOCK:
        cached = _SCREENER_CACHE.get(cache_key)
        if not force and cached is not None and (now_ts - cached["ts"]) < _SCREENER_TTL:
            return cached["data"]

    all_dates = _fetch_trading_dates(limit_days=max(60, lookback_days + 25))
    if date_clean:
        target_date = date_clean
    else:
        target_date = all_dates[-1] if all_dates else datetime.now().strftime("%Y%m%d")

    # 拉取目标日涨停池、炸板池、昨日涨停池
    try:
        zt_df = ak.stock_zt_pool_em(date=target_date)
    except Exception:
        zt_df = None
    try:
        zb_df = ak.stock_zt_pool_zbgc_em(date=target_date)
    except Exception:
        zb_df = None
    try:
        prev_zt_df = ak.stock_zt_pool_previous_em(date=target_date)
    except Exception:
        prev_zt_df = None

    yizi_stocks = extract_auction_yizi_stocks(zt_df, zb_df)
    today_zt_map = _build_today_zt_map(zt_df)
    today_yizi_codes = {s["code"] for s in yizi_stocks}

    stock_concepts = _fetch_stock_concepts_batch([s["code"] for s in yizi_stocks]) if yizi_stocks else {}
    candidate_themes = find_candidate_themes(yizi_stocks, stock_concepts, min_yizi_count=min_yizi)

    # 确定过去 lookback_days 个交易日（严格不含 target_date）
    past_dates = [d for d in all_dates if d < target_date][-lookback_days:]
    today_str = datetime.now().strftime("%Y%m%d")

    breakout_themes = []
    if candidate_themes:
        history_days = _load_history_days(past_dates, today_str=today_str)
        with ThreadPoolExecutor(max_workers=6) as ex:
            constituents_list = list(ex.map(_fetch_concept_constituents, [c["name"] for c in candidate_themes]))

        for cand, constituents in zip(candidate_themes, constituents_list):
            const_codes = {x["code"] for x in constituents}
            ferm = check_theme_fermentation(
                cand["name"],
                const_codes,
                history_days,
                zt_threshold=ferment_zt_threshold,
                yizi_threshold=ferment_yizi_threshold,
            )
            cand["constituent_count"] = len(constituents)
            cand["fermentation"] = ferm

            if not ferm["fermented"]:
                # 仅对爆发题材拉取 20cm 与昨日主板涨停交集的实时/竞价行情
                codes_20cm = [x["code"] for x in constituents if is_20cm_stock(x["code"]) and not is_st_stock(x["name"])]
                prev_main_codes = []
                if prev_zt_df is not None and len(prev_zt_df) > 0:
                    for _, r in prev_zt_df.iterrows():
                        c = str(r.get("代码", "")).strip()
                        if c in const_codes and is_mainboard_stock(c):
                            prev_main_codes.append(c)
                quote_map = _fetch_tencent_quotes(codes_20cm + prev_main_codes)

                s1 = select_20cm_arbitrage_candidates(
                    constituents,
                    today_zt_map,
                    today_yizi_codes,
                    quote_map,
                    min_open_pct=min_20cm_open_pct,
                )
                s2 = select_position_board_candidates(const_codes, prev_zt_df, today_zt_map, today_yizi_codes, quote_map)
                breakout_themes.append(
                    {
                        "name": cand["name"],
                        "yizi_count": cand["yizi_count"],
                        "yizi_stocks": cand["yizi_stocks"],
                        "constituent_count": len(constituents),
                        "fermentation": ferm,
                        "strategy_20cm": s1,
                        "strategy_position_board": s2,
                    }
                )

    formatted_date = f"{target_date[:4]}-{target_date[4:6]}-{target_date[6:]}" if len(target_date) == 8 else target_date
    data = {
        "trade_date": formatted_date,
        "updated_at": datetime.now().strftime("%H:%M:%S"),
        "params": {
            "lookback_days": lookback_days,
            "min_yizi": min_yizi,
            "ferment_zt_threshold": ferment_zt_threshold,
            "ferment_yizi_threshold": ferment_yizi_threshold,
            "min_20cm_open_pct": min_20cm_open_pct,
            "auction_only": True,
        },
        "auction_yizi_stocks": yizi_stocks,
        "candidate_themes": candidate_themes,
        "breakout_themes": breakout_themes,
    }
    data["summary_text"] = format_screener_report(data)

    with _SCREENER_LOCK:
        _SCREENER_CACHE[cache_key] = {"ts": now_ts, "data": data}
    return data


def main():
    parser = argparse.ArgumentParser(description="A股竞价题材爆发日筛选工具")
    parser.add_argument("--date", default="", help="交易日期，格式 YYYYMMDD 或 YYYY-MM-DD，默认最新交易日")
    parser.add_argument("--lookback", type=int, default=20, help="近一个月回溯交易日数，默认 20")
    parser.add_argument("--min-yizi", type=int, default=2, help="同题材最少竞价一字板数量，默认 2")
    parser.add_argument("--min-20cm-open-pct", type=float, default=15.0, help="20cm 竞价最小涨幅（%），默认 15.0")
    parser.add_argument("--force", action="store_true", help="忽略内存缓存强制刷新")
    args = parser.parse_args()

    result = screen_auction_breakout(
        trade_date=args.date,
        lookback_days=args.lookback,
        min_yizi=args.min_yizi,
        min_20cm_open_pct=args.min_20cm_open_pct,
        force=args.force,
    )
    print(result["summary_text"])


if __name__ == "__main__":
    main()
