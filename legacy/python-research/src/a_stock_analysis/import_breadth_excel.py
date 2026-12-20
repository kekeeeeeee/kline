"""从 Excel（基础数据统计 sheet）导入历史每日「上涨家数 / 下跌家数」到本地缓存。"""
import argparse
import json
import re
from pathlib import Path

import pandas as pd

BREADTH_FILE = Path(__file__).resolve().parents[3] / ".crewai-data" / "daily_breadth.json"


def _normalize_date(val) -> str:
    if pd.isna(val):
        return ""
    if hasattr(val, "strftime"):
        return val.strftime("%Y%m%d")
    s = str(val).strip()
    m = re.match(r"^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})", s)
    if m:
        return f"{int(m.group(1)):04d}{int(m.group(2)):02d}{int(m.group(3)):02d}"
    digits = re.sub(r"\D", "", s)
    return digits[:8] if len(digits) >= 8 else ""


def import_from_excel(excel_path: str, sheet_name: str = "基础数据统计", month_prefix: str = "") -> int:
    df = pd.read_excel(excel_path, sheet_name=sheet_name)
    for col in ("日期", "上涨家数", "下跌家数"):
        if col not in df.columns:
            raise ValueError(f"Excel sheet '{sheet_name}' 缺少列：{col}")

    hist = {}
    if BREADTH_FILE.is_file():
        try:
            hist = json.loads(BREADTH_FILE.read_text(encoding="utf-8"))
        except Exception:
            hist = {}

    imported = 0
    for _, row in df.iterrows():
        d = _normalize_date(row["日期"])
        if not d:
            continue
        if month_prefix and not d.startswith(month_prefix):
            continue
        up_val = pd.to_numeric(row["上涨家数"], errors="coerce")
        down_val = pd.to_numeric(row["下跌家数"], errors="coerce")
        if pd.isna(up_val) or pd.isna(down_val):
            continue
        hist[d] = {"up": int(round(float(up_val))), "down": int(round(float(down_val)))}
        imported += 1

    # 按日期排序保存
    sorted_hist = dict(sorted(hist.items()))
    BREADTH_FILE.parent.mkdir(parents=True, exist_ok=True)
    BREADTH_FILE.write_text(json.dumps(sorted_hist, ensure_ascii=False, indent=2), encoding="utf-8")
    return imported


def main():
    parser = argparse.ArgumentParser(description="导入 Excel 中的历史每日上涨/下跌家数")
    parser.add_argument("excel_path", help="Excel 文件路径（.xls / .xlsx）")
    parser.add_argument("--sheet", default="基础数据统计", help="工作表名，默认：基础数据统计")
    parser.add_argument("--month", default="", help="只导入指定月份前缀，如 202612；留空导入全部")
    args = parser.parse_args()

    cnt = import_from_excel(args.excel_path, sheet_name=args.sheet, month_prefix=args.month)
    print(f"导入完成：共写入 {cnt} 个交易日 -> {BREADTH_FILE}")


if __name__ == "__main__":
    main()
