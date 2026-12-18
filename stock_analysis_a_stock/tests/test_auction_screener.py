import sys
import unittest
from pathlib import Path

import pandas as pd

SRC_DIR = Path(__file__).resolve().parents[1] / "src" / "a_stock_analysis"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from auction_screener import (
    check_theme_fermentation,
    extract_auction_yizi_stocks,
    find_candidate_themes,
    format_screener_report,
    is_20cm_stock,
    is_auction_yizi,
    is_mainboard_stock,
    select_20cm_arbitrage_candidates,
    select_position_board_candidates,
)


class TestAuctionScreenerCore(unittest.TestCase):
    def test_board_and_time_classifiers(self):
        self.assertTrue(is_20cm_stock("300059"))
        self.assertTrue(is_20cm_stock("301234"))
        self.assertTrue(is_20cm_stock("688111"))
        self.assertFalse(is_20cm_stock("000818"))
        self.assertFalse(is_20cm_stock("600126"))

        self.assertTrue(is_mainboard_stock("000818"))
        self.assertTrue(is_mainboard_stock("002364"))
        self.assertTrue(is_mainboard_stock("600126"))
        self.assertTrue(is_mainboard_stock("603001"))
        self.assertFalse(is_mainboard_stock("300059"))
        self.assertFalse(is_mainboard_stock("688111"))
        self.assertFalse(is_mainboard_stock("830799"))

        self.assertTrue(is_auction_yizi("092500"))
        self.assertTrue(is_auction_yizi("92501"))
        self.assertTrue(is_auction_yizi("09:25:00"))
        self.assertFalse(is_auction_yizi("093000"))
        self.assertFalse(is_auction_yizi(""))

    def test_extract_auction_yizi_stocks_filters_st_and_deduplicates(self):
        zt_df = pd.DataFrame([
            {"代码": "000818", "名称": "航锦科技", "首次封板时间": "092500", "最后封板时间": "092500", "炸板次数": 0, "连板数": 2, "涨跌幅": 9.98, "换手率": 2.24, "封板资金": 1.2e8, "所属行业": "化学原料"},
            {"代码": "000001", "名称": "ST测试", "首次封板时间": "092500", "最后封板时间": "092500", "炸板次数": 0, "连板数": 1, "涨跌幅": 5.0, "换手率": 1.0, "封板资金": 1e7, "所属行业": "综合"},
            {"代码": "600100", "名称": "换手股", "首次封板时间": "093512", "最后封板时间": "093512", "炸板次数": 0, "连板数": 1, "涨跌幅": 10.0, "换手率": 8.5, "封板资金": 5e7, "所属行业": "软件"},
        ])
        zb_df = pd.DataFrame([
            {"代码": "600571", "名称": "信雅达", "首次封板时间": "092500", "炸板次数": 1, "涨跌幅": -2.5, "所属行业": "IT服务"},
            {"代码": "000818", "名称": "航锦科技", "首次封板时间": "092500", "炸板次数": 1, "涨跌幅": 9.98, "所属行业": "化学原料"},
        ])

        res = extract_auction_yizi_stocks(zt_df, zb_df)
        codes = [x["code"] for x in res]
        self.assertEqual(codes, ["000818", "600571"])
        self.assertTrue(res[0]["held_limit_up"])
        self.assertFalse(res[1]["held_limit_up"])

    def test_find_candidate_themes_filters_noise_and_threshold(self):
        yizi = [
            {"code": "000818", "name": "航锦科技", "held_limit_up": True},
            {"code": "002364", "name": "中恒电气", "held_limit_up": True},
            {"code": "600126", "name": "杭钢股份", "held_limit_up": True},
        ]
        concepts = {
            "000818": ["数据中心", "昨日涨停", "沪股通", "独有概念A"],
            "002364": ["数据中心", "昨日涨停", "虚拟电厂"],
            "600126": ["数据中心", "沪股通"],
        }
        themes = find_candidate_themes(yizi, concepts, min_yizi_count=2)
        self.assertEqual(len(themes), 1)
        self.assertEqual(themes[0]["name"], "数据中心")
        self.assertEqual(themes[0]["yizi_count"], 3)

    def test_check_theme_fermentation_standard_a(self):
        constituents = {"000001", "000002", "000003", "000004", "000005", "000006"}

        clean_history = [
            {"date": "20261210", "zt_codes": {"000001", "000002", "000003", "000004"}, "yizi_codes": {"000001"}},
            {"date": "20261211", "zt_codes": {"000001"}, "yizi_codes": set()},
        ]
        res_clean = check_theme_fermentation("新题材", constituents, clean_history)
        self.assertFalse(res_clean["fermented"])
        self.assertEqual(res_clean["max_zt_count"], 4)
        self.assertEqual(res_clean["max_yizi_count"], 1)

        ferment_by_zt = [
            {"date": "20261209", "zt_codes": {"000001", "000002", "000003", "000004", "000005"}, "yizi_codes": set()},
        ]
        res_zt = check_theme_fermentation("老题材1", constituents, ferment_by_zt)
        self.assertTrue(res_zt["fermented"])
        self.assertEqual(res_zt["ferment_events"][0]["date"], "20261209")

        ferment_by_yizi = [
            {"date": "20261208", "zt_codes": {"000001", "000002"}, "yizi_codes": {"000001", "000002"}},
        ]
        res_yz = check_theme_fermentation("老题材2", constituents, ferment_by_yizi)
        self.assertTrue(res_yz["fermented"])
        self.assertEqual(res_yz["ferment_events"][0]["yizi_count"], 2)

    def test_select_20cm_arbitrage_candidates(self):
        constituents = [
            {"code": "300100", "name": "创一字"},
            {"code": "300200", "name": "创高开达标"},
            {"code": "688300", "name": "科刚好15"},
            {"code": "300400", "name": "创盘中涨停但竞价不足"},
            {"code": "300450", "name": "创低开候选"},
            {"code": "300500", "name": "ST创股"},
            {"code": "000600", "name": "主板股"},
        ]
        today_zt_map = {
            "300100": {"code": "300100", "name": "创一字", "first_seal_time": "092500", "pct": 20.0, "turnover": 1.2, "amount_yi": 0.5, "price": 12.0},
            "300400": {"code": "300400", "name": "创盘中涨停但竞价不足", "first_seal_time": "093310", "pct": 20.0, "turnover": 12.5, "amount_yi": 4.2, "price": 18.0},
        }
        today_yizi_codes = {"300100"}
        quote_map = {
            "300200": {"pct": 18.5, "open_pct": 16.2, "amount_yi": 4.2, "price": 18.0, "turnover": 12.5},
            "688300": {"pct": 16.0, "open_pct": 15.0, "amount_yi": 3.1, "price": 25.0, "turnover": 9.1},
            "300400": {"pct": 20.0, "open_pct": 14.99, "amount_yi": 4.2, "price": 18.0, "turnover": 12.5},
            "300450": {"pct": 8.2, "open_pct": 5.1, "amount_yi": 2.8, "price": 15.0, "turnover": 6.3},
        }

        picks = select_20cm_arbitrage_candidates(
            constituents, today_zt_map, today_yizi_codes, quote_map, min_open_pct=15.0
        )
        codes = [x["code"] for x in picks]
        self.assertEqual(codes, ["300200", "688300"])
        self.assertEqual(picks[0]["status"], "竞价符合")
        self.assertEqual(picks[0]["open_pct"], 16.2)
        self.assertEqual(picks[1]["open_pct"], 15.0)

    def test_select_position_board_candidates(self):
        constituent_codes = {"000100", "600200", "002300", "300999", "600400"}
        prev_zt_df = pd.DataFrame([
            {"代码": "000100", "名称": "主板一字", "昨日连板数": 3, "昨日封板时间": "093000", "涨跌幅": 10.0, "成交额": 5e7, "最新价": 11.0, "换手率": 1.0},
            {"代码": "600200", "名称": "身位高开", "昨日连板数": 2, "昨日封板时间": "094000", "涨跌幅": 6.0, "成交额": 3e8, "最新价": 15.0, "换手率": 8.0},
            {"代码": "002300", "名称": "昨日首板盘中封板", "昨日连板数": 1, "昨日封板时间": "100000", "涨跌幅": 10.0, "成交额": 2e8, "最新价": 9.5, "换手率": 6.0},
            {"代码": "600400", "名称": "身位低开", "昨日连板数": 2, "昨日封板时间": "101500", "涨跌幅": 4.5, "成交额": 1.8e8, "最新价": 8.2, "换手率": 5.2},
            {"代码": "300999", "名称": "创业昨板", "昨日连板数": 1, "昨日封板时间": "093500", "涨跌幅": 12.0, "成交额": 4e8, "最新价": 20.0, "换手率": 10.0},
        ])
        today_zt_map = {
            "000100": {"code": "000100", "name": "主板一字", "first_seal_time": "092500", "pct": 10.0, "turnover": 1.0, "amount_yi": 0.5, "price": 11.0},
            "002300": {"code": "002300", "name": "昨日首板盘中封板", "first_seal_time": "093105", "pct": 10.0, "turnover": 6.0, "amount_yi": 2.0, "price": 9.5},
        }
        today_yizi_codes = {"000100"}
        quote_map = {
            "600200": {"pct": 6.0, "open_pct": 5.2, "amount_yi": 3.0, "price": 15.0, "turnover": 8.0},
            "002300": {"pct": 10.0, "open_pct": 3.1, "amount_yi": 2.0, "price": 9.5, "turnover": 6.0},
            "600400": {"pct": 4.5, "open_pct": 2.5, "amount_yi": 1.8, "price": 8.2, "turnover": 5.2},
        }

        picks = select_position_board_candidates(
            constituent_codes, prev_zt_df, today_zt_map, today_yizi_codes, quote_map
        )
        codes = [x["code"] for x in picks]
        # 纯竞价口径：按昨日连板身位降序、竞价涨幅降序，不因盘中封板改变排序
        self.assertEqual(codes, ["600200", "600400", "002300"])
        self.assertEqual(picks[0]["prev_boards"], 2)
        self.assertEqual(picks[0]["status"], "竞价符合")
        self.assertEqual(picks[2]["status"], "竞价符合")

    def test_format_screener_report_empty_outputs_wu(self):
        text = format_screener_report({
            "trade_date": "2026-12-14",
            "auction_yizi_stocks": [],
            "candidate_themes": [],
            "breakout_themes": [],
        })
        self.assertIn("无", text)


if __name__ == "__main__":
    unittest.main()
