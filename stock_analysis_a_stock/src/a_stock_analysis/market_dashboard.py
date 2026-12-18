import threading
import time
from collections import Counter
from datetime import datetime, timedelta

import akshare as ak
import requests

_CACHE_LOCK = threading.Lock()
_CACHE = {"ts": 0.0, "data": None}
_CACHE_TTL = 15.0  # 秒


def _fetch_indices():
    """从腾讯行情接口实时获取三大指数与两市成交额（毫秒级响应）。"""
    url = "https://qt.gtimg.cn/q=sh000001,sz399001,sz399006"
    indices = {
        "sh": {"name": "上证指数", "price": 0.0, "pct": 0.0, "amount_wan": 0.0},
        "sz": {"name": "深证成指", "price": 0.0, "pct": 0.0, "amount_wan": 0.0},
        "cyb": {"name": "创业板指", "price": 0.0, "pct": 0.0, "amount_wan": 0.0},
    }
    try:
        resp = requests.get(url, timeout=5, proxies={"http": None, "https": None})
        resp.encoding = "gbk"
        key_map = {"sh000001": "sh", "sz399001": "sz", "sz399006": "cyb"}
        for line in resp.text.strip().splitlines():
            for code, key in key_map.items():
                if code in line:
                    parts = line.split("~")
                    if len(parts) > 37:
                        indices[key]["price"] = float(parts[3] or 0)
                        indices[key]["pct"] = float(parts[32] or 0)
                        indices[key]["amount_wan"] = float(parts[37] or 0)
    except Exception:
        pass

    # 两市成交额 = 上证 + 深证（单位：万元 -> 万亿元）
    total_wan = indices["sh"]["amount_wan"] + indices["sz"]["amount_wan"]
    total_trillion = round(total_wan / 1e8, 2)

    pcts = [indices["sh"]["pct"], indices["sz"]["pct"], indices["cyb"]["pct"]]
    if all(p > 0.15 for p in pcts):
        resonance = {"label": "共振向上", "tone": "up"}
    elif all(p < -0.15 for p in pcts):
        resonance = {"label": "共振向下", "tone": "down"}
    else:
        resonance = {"label": "分化震荡", "tone": "flat"}

    return {
        "sh": indices["sh"],
        "sz": indices["sz"],
        "cyb": indices["cyb"],
        "total_amount_trillion": total_trillion,
        "resonance": resonance,
    }


def _fetch_pools_for_latest_trading_day():
    """拉取今日（或最近交易日）的涨停池、炸板池、跌停池。"""
    now = datetime.now()
    for offset in range(7):
        dt = now - timedelta(days=offset)
        date_str = dt.strftime("%Y%m%d")
        try:
            zt_df = ak.stock_zt_pool_em(date=date_str)
            if zt_df is not None and len(zt_df) > 0:
                try:
                    zb_df = ak.stock_zt_pool_zbgc_em(date=date_str)
                except Exception:
                    zb_df = None
                try:
                    dt_df = ak.stock_zt_pool_dtgc_em(date=date_str)
                except Exception:
                    dt_df = None
                return date_str, zt_df, zb_df, dt_df
        except Exception:
            continue
    return now.strftime("%Y%m%d"), None, None, None


def _clean_pool(df):
    if df is None or len(df) == 0:
        return None
    out = df.copy()
    if "名称" in out.columns:
        out = out[~out["名称"].astype(str).str.upper().str.contains("ST|退", regex=True)]
    if "代码" in out.columns:
        out = out.drop_duplicates(subset=["代码"], keep="first")
    return out


def _clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, val))


def get_market_overview(force: bool = False) -> dict:
    now_ts = time.time()
    with _CACHE_LOCK:
        if not force and _CACHE["data"] is not None and (now_ts - _CACHE["ts"]) < _CACHE_TTL:
            return _CACHE["data"]

    indices = _fetch_indices()
    trade_date, zt_df, zb_df, dt_df = _fetch_pools_for_latest_trading_day()
    zt_df = _clean_pool(zt_df)
    zb_df = _clean_pool(zb_df)
    dt_df = _clean_pool(dt_df)

    zt_count = int(len(zt_df)) if zt_df is not None else 0
    zb_count = int(len(zb_df)) if zb_df is not None else 0
    dt_count = int(len(dt_df)) if dt_df is not None else 0

    # 连板与最高板统计
    lianban_count = 0
    max_board = 0
    leader = None
    themes = []

    if zt_df is not None and len(zt_df) > 0:
        if "连板数" in zt_df.columns:
            boards = zt_df["连板数"].fillna(1).astype(int)
            lianban_count = int((boards >= 2).sum())
            max_board = int(boards.max())

            # 龙头股：连板数最高，同连板按封板资金/成交额排序
            sorted_df = zt_df.copy()
            sorted_df["_lb"] = boards
            sort_cols = ["_lb"]
            if "封板资金" in sorted_df.columns:
                sort_cols.append("封板资金")
            elif "成交额" in sorted_df.columns:
                sort_cols.append("成交额")
            top = sorted_df.sort_values(by=sort_cols, ascending=False).iloc[0]

            code = str(top.get("代码", ""))
            market = "SH" if code.startswith(("6", "9")) else "SZ"
            leader = {
                "name": str(top.get("名称", "--")),
                "code": f"{code}.{market}" if code else "--",
                "market": market,
                "boards": int(top["_lb"]),
                "industry": str(top.get("所属行业", "未知")),
                "pct": round(float(top.get("涨跌幅", 0) or 0), 2),
                "turnover": round(float(top.get("换手率", 0) or 0), 2),
                "amount_yi": round(float(top.get("成交额", 0) or 0) / 1e8, 2),
                "seal_yi": round(float(top.get("封板资金", 0) or 0) / 1e8, 2),
                "price": round(float(top.get("最新价", 0) or 0), 2),
            }

        # 主线题材（按所属行业统计）
        if "所属行业" in zt_df.columns:
            counts = Counter(
                str(x).strip()
                for x in zt_df["所属行业"].dropna().tolist()
                if str(x).strip() and str(x).strip() != "nan"
            )
            for ind, cnt in counts.most_common(8):
                sub = zt_df[zt_df["所属行业"] == ind]
                top_names = sub["名称"].head(3).tolist() if "名称" in sub.columns else []
                themes.append(
                    {
                        "name": ind,
                        "count": int(cnt),
                        "samples": top_names,
                    }
                )

    # 衍生比率
    touch_zt = zt_count + zb_count
    zb_rate = round((zb_count / touch_zt * 100.0), 1) if touch_zt > 0 else 0.0
    seal_rate = round((zt_count / touch_zt * 100.0), 1) if touch_zt > 0 else 0.0
    promo_rate = round((lianban_count / zt_count * 100.0), 1) if zt_count > 0 else 0.0
    zt_dt_ratio = round(zt_count / max(dt_count, 1), 1)

    # 赚钱效应强度（0~100）
    score_zt = _clamp(zt_count / 90.0 * 100.0)
    score_lb = _clamp(lianban_count / 20.0 * 100.0)
    score_height = _clamp(max_board / 8.0 * 100.0)
    score_seal = _clamp(seal_rate)
    profit_score = round(score_zt * 0.35 + score_lb * 0.25 + score_height * 0.20 + score_seal * 0.20, 1)

    # 亏钱效应强度（0~100）
    loss_dt = _clamp(dt_count / 30.0 * 100.0)
    loss_zb = _clamp(zb_count / 35.0 * 100.0)
    loss_zbr = _clamp(zb_rate / 45.0 * 100.0)
    idx_avg_pct = (indices["sh"]["pct"] + indices["sz"]["pct"] + indices["cyb"]["pct"]) / 3.0
    loss_idx = _clamp(max(0.0, -idx_avg_pct) / 2.5 * 100.0)
    loss_score = round(loss_dt * 0.35 + loss_zb * 0.25 + loss_zbr * 0.25 + loss_idx * 0.15, 1)

    # 情绪温度（0~100）
    temp = round(_clamp(profit_score * 0.65 + (100.0 - loss_score) * 0.35), 1)

    # 8阶段周期判定
    stages = ["退潮", "冰点", "试错", "启动", "确认", "主升", "高潮", "分歧"]
    if loss_score >= 65 and zt_count < 35:
        stage = "退潮"
    elif zt_count < 30 and max_board <= 3:
        stage = "冰点"
    elif temp < 42:
        stage = "试错"
    elif temp < 55:
        stage = "启动"
    elif temp < 65:
        stage = "确认"
    elif temp < 78 and zb_rate < 32:
        stage = "主升"
    elif zt_count >= 85 and zb_rate < 28:
        stage = "高潮"
    else:
        stage = "分歧"

    # 仓位裁决
    if stage in ("主升", "高潮"):
        pos_pct, pos_action = 80, "可开仓 · 积极做多"
    elif stage in ("确认", "启动"):
        pos_pct, pos_action = 60, "可开仓 · 顺势参与"
    elif stage == "分歧":
        pos_pct, pos_action = 40, "控仓博弈 · 去弱留强"
    elif stage == "试错":
        pos_pct, pos_action = 20, "轻仓试错 · 严控回撤"
    else:
        pos_pct, pos_action = 10, "防守观望 · 少动多看"

    diff_score = round(profit_score - loss_score, 1)
    if diff_score >= 25:
        attack_verdict = f"赚钱效应 {profit_score} 明显强于亏钱效应 {loss_score}，两者差 +{diff_score} —— 市场在发钱不在杀人"
        attack_tag = "偏进攻"
    elif diff_score <= -15:
        attack_verdict = f"亏钱效应 {loss_score} 压制赚钱效应 {profit_score}，两者差 {diff_score} —— 优先保住本金"
        attack_tag = "偏防守"
    else:
        attack_verdict = f"赚钱效应 {profit_score} 与亏钱效应 {loss_score} 接近（差值 {diff_score:+.1f}）—— 结构性分化行情"
        attack_tag = "均衡博弈"

    data = {
        "updated_at": datetime.now().strftime("%H:%M:%S"),
        "trade_date": f"{trade_date[:4]}-{trade_date[4:6]}-{trade_date[6:]}",
        "indices": indices,
        "metrics": {
            "zt_count": zt_count,
            "zb_count": zb_count,
            "dt_count": dt_count,
            "lianban_count": lianban_count,
            "max_board": max_board,
            "promo_rate": promo_rate,
            "zb_rate": zb_rate,
            "seal_rate": seal_rate,
            "zt_dt_ratio": zt_dt_ratio,
        },
        "cycle": {
            "stages": stages,
            "current": stage,
            "temperature": temp,
            "summary": f"当前处于「{stage}」阶段，市场温度 {temp}℃，最高连板 {max_board} 板，涨停 {zt_count} 家 / 跌停 {dt_count} 家，建议仓位 {pos_pct}%。",
        },
        "profit": {
            "score": profit_score,
            "items": [
                {"label": "涨停家数", "value": f"{zt_count} 家", "pct": round(score_zt, 1)},
                {"label": "连板家数", "value": f"{lianban_count} 家", "pct": round(score_lb, 1)},
                {"label": "最高连板", "value": f"{max_board} 板", "pct": round(score_height, 1)},
                {"label": "封板成功率", "value": f"{seal_rate}%", "pct": round(score_seal, 1)},
            ],
        },
        "loss": {
            "score": loss_score,
            "items": [
                {"label": "跌停家数", "value": f"{dt_count} 家", "pct": round(loss_dt, 1)},
                {"label": "炸板家数", "value": f"{zb_count} 家", "pct": round(loss_zb, 1)},
                {"label": "炸板率", "value": f"{zb_rate}%", "pct": round(loss_zbr, 1)},
                {"label": "指数回撤压力", "value": f"{idx_avg_pct:+.2f}%", "pct": round(loss_idx, 1)},
            ],
        },
        "position": {
            "pct": pos_pct,
            "action": pos_action,
            "sub": [
                {"label": "趋势仓", "val": f"{pos_pct}%"},
                {"label": "短线仓", "val": f"{max(0, pos_pct - 10)}%"},
                {"label": "风控", "val": "开" if pos_pct >= 40 else "严"},
                {"label": "上限", "val": f"{min(90, pos_pct + 10)}%"},
            ],
        },
        "leader": leader,
        "themes": themes,
        "attack": {
            "verdict": attack_verdict,
            "tag": attack_tag,
            "diff": diff_score,
        },
    }

    with _CACHE_LOCK:
        _CACHE["ts"] = now_ts
        _CACHE["data"] = data
    return data
