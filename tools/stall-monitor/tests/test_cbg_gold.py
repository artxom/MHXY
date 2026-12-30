"""Comprehensive unit & integration tests for CBG gold-account monitoring backend."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import urllib.parse

_TOOLS_ROOT = Path(__file__).resolve().parents[1]
_REPO_ROOT = _TOOLS_ROOT.parent.parent
_SRC_DIR = str(_TOOLS_ROOT / "src")
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

from stall_monitor.cbg_gold_client import (
    CBG_EQUIP_DESC_URL,
    CBG_RECOMMEND_URL,
    CbgGoldClient,
    load_cbg_session,
    prune_desc_cache,
    read_session_status,
)
from stall_monitor.cbg_gold_config import (
    CbgGoldConfig,
    CbgGoldScheduleConfig,
    build_cbg_gold_dashboard_url,
    is_in_quiet_hours,
    load_cbg_gold_config,
    resolve_cbg_gold_paths,
    save_cbg_gold_config,
)
from stall_monitor.cbg_gold_launchd import (
    CBG_GOLD_LAUNCHD_LABEL,
    build_cbg_gold_plist_dict,
)
from stall_monitor.cbg_gold_runner import (
    get_cbg_gold_status,
    reevaluate_cbg_gold,
    run_cbg_gold_scan,
)
from stall_monitor.cbg_gold_sync import (
    assert_no_secrets_in_payload,
    load_cbg_gold_sync_state,
    sanitize_cbg_gold_snapshot,
    sync_cbg_gold_to_github,
)
from stall_monitor.cbg_gold_valuation import (
    ITEM_ID_BAOSHICHUI,
    ITEM_ID_SHENDOUDOU,
    PERMANENT_BOUND_FUTURE_WINDOW_SEC,
    apply_history_and_select_alerts,
    classify_item_trade_state,
    compute_valuation_and_category,
    evaluate_listing,
    extract_assets,
    extract_risks,
    mark_alerts_sent,
    reevaluate_snapshot,
    unwrap_equip_desc,
)
from stall_monitor.cli import main as cli_main
from stall_monitor.config import GitHubSyncConfig, MonitorConfig, NotificationsConfig
from stall_monitor.notifier import (
    AlertCooldownStore,
    MultiChannelNotifier,
    dispatch_cbg_gold_session_alert,
    format_cbg_gold_listings_alert,
)


def _make_monitor_config(base_dir: Path, *, remote_url: str = "", dashboard_url: str = "https://artxom.github.io/MHXY/") -> MonitorConfig:
    cfg = MonitorConfig(
        base_dir=base_dir,
        notifications=NotificationsConfig(
            macos={"enabled": False, "sound": ""},
            bark={
                "enabled": True,
                "server_url": "https://api.day.app",
                "device_key": "TEST_BARK_KEY",
                "device_keys": [],
                "push_url": "",
                "sound": "",
                "group": "藏宝阁金币号",
                "level": "active",
                "url": "",
                "attach_dashboard_url": True,
            },
        ),
        github_sync=GitHubSyncConfig(
            enabled=True,
            remote_url=remote_url,
            dashboard_url=dashboard_url,
            timeout_seconds=15,
        ),
    )
    cfg.ensure_runtime_dirs()
    return cfg


def _write_session_file(base_dir: Path, *, cookie_header: str = "NTES_SESS=abc123; S_INFO=xyz") -> Path:
    paths = resolve_cbg_gold_paths(_make_monitor_config(base_dir))
    paths.session_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "version": 1,
        "updated_at": "2026-12-29T20:00:00+08:00",
        "source": "electron_persist_cbg",
        "user_agent": "Mozilla/5.0 TestAgent",
        "cookie_header": cookie_header,
        "cookies": [
            {"name": "NTES_SESS", "value": "abc123", "domain": ".163.com", "path": "/"},
            {"name": "S_INFO", "value": "xyz", "domain": ".163.com", "path": "/"},
        ],
        "verified_at": None,
        "status": "unknown",
    }
    paths.session_path.write_text(json.dumps(payload), encoding="utf-8")
    return paths.session_path


def _make_equip_desc(
    *,
    name: str = "测试号",
    grade: int = 89,
    school: int = 11,
    gold: int = 500_000,
    silver: int = 12_345_678,
    silver_hi: int = 1,
    xianyu: int = 200,
    item_list: list | None = None,
    ware_item_list: list | None = None,
    timebag_item_list: list | None = None,
    recycle_item_list: list | None = None,
    ban_biding_expire: int = 0,
    loan_break_ts: int = 0,
    trade_credit: dict | None = None,
) -> dict:
    inner = {
        "basic": {
            "cName": name,
            "iGrade": grade,
            "iSchool": school,
            "iGold": gold,
            "iSilver": silver,
            "iSilverHi": silver_hi,
            "iXianYu": xianyu,
            "ban_biding_expire": ban_biding_expire,
            "iLoanTotalBreakEndTS": loan_break_ts,
            "trade_credit": trade_credit if trade_credit is not None else {"level_desc": "一般", "trade_hour": 20},
        },
        "item_equip": {
            "item_list": item_list or [],
            "ware_item_list": ware_item_list or [],
            "timebag_item_list": timebag_item_list or [],
            "recycle_item_list": recycle_item_list or [],
        },
        "other": {},
    }
    return {"version": "1", "equip_desc": json.dumps(inner, ensure_ascii=False)}


def _make_list_item(
    ordersn: str,
    *,
    price_fen: int = 200_000,
    serverid: int = 213,
    pass_fair_show: int = 1,
    is_random_draw: bool = False,
    allow_bargain: bool = True,
    collect_num: int = 7,
    level: int = 89,
    school: int = 11,
) -> dict:
    return {
        "game_ordersn": ordersn,
        "eid": f"eid-{ordersn}",
        "serverid": serverid,
        "server_name": "胭脂雪",
        "area_name": "四区",
        "price": price_fen,
        "status": 2,
        "pass_fair_show": pass_fair_show,
        "fair_show_end_time": "2026-12-30 12:00:00" if pass_fair_show == 0 else None,
        "is_random_draw_period": is_random_draw,
        "allow_bargain": allow_bargain,
        "collect_num": collect_num,
        "create_time": "2026-12-29 19:00:00",
        "equip_level": level,
        "school": school,
    }


class TestCbgGoldConfig(unittest.TestCase):
    def test_defaults_and_atomic_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mcfg = _make_monitor_config(Path(tmp))
            cfg = load_cbg_gold_config(mcfg, create_if_missing=True)
            self.assertEqual(cfg.server.server_id, 213)
            self.assertEqual(cfg.server.area_name, "四区")
            self.assertEqual(cfg.server.server_name, "胭脂雪")
            self.assertEqual(cfg.benchmark_prices.shendoudou.gold, 37000)
            self.assertEqual(cfg.benchmark_prices.baoshichui.gold, 27000)
            self.assertAlmostEqual(cfg.benchmark_prices.tax_rate, 0.09)
            self.assertEqual(cfg.filters.min_gold_wan, 300)
            self.assertEqual(cfg.filters.max_gold_wan, 1000)
            self.assertEqual(cfg.filters.min_shendoudou, 99)
            self.assertEqual(cfg.filters.min_baoshichui, 99)
            self.assertEqual(cfg.alerts.item_ratio_threshold, 1200)
            self.assertEqual(cfg.alerts.gold_ratio_threshold, 1400)
            self.assertEqual(cfg.schedule.interval_seconds, 1800)
            self.assertEqual(cfg.github_sync.branch, "cbg-gold-data")
            self.assertEqual(cfg.github_sync.snapshot_path, "cbg-gold.json")

            cfg.benchmark_prices.shendoudou.gold = 39000
            paths = resolve_cbg_gold_paths(mcfg)
            save_cbg_gold_config(paths.config_path, cfg)
            reloaded = load_cbg_gold_config(mcfg)
            self.assertEqual(reloaded.benchmark_prices.shendoudou.gold, 39000)

    def test_quiet_hours_and_dashboard_hash_url(self) -> None:
        sch = CbgGoldScheduleConfig(quiet_hours_enabled=True, quiet_start_hour=1, quiet_end_hour=7)
        self.assertTrue(is_in_quiet_hours(sch, datetime(2026, 12, 29, 3, 30)))
        self.assertFalse(is_in_quiet_hours(sch, datetime(2026, 12, 29, 7, 0)))

        sch_wrap = CbgGoldScheduleConfig(quiet_hours_enabled=True, quiet_start_hour=23, quiet_end_hour=6)
        self.assertTrue(is_in_quiet_hours(sch_wrap, datetime(2026, 12, 29, 23, 15)))
        self.assertTrue(is_in_quiet_hours(sch_wrap, datetime(2026, 12, 29, 5, 59)))
        self.assertFalse(is_in_quiet_hours(sch_wrap, datetime(2026, 12, 29, 12, 0)))

        self.assertEqual(
            build_cbg_gold_dashboard_url("https://artxom.github.io/MHXY/"),
            "https://artxom.github.io/MHXY/#cbg-gold",
        )
        self.assertEqual(
            build_cbg_gold_dashboard_url("https://artxom.github.io/MHXY/#vacancies"),
            "https://artxom.github.io/MHXY/#cbg-gold",
        )


class TestCbgGoldValuationAndFixtures(unittest.TestCase):
    def test_real_repo_fixtures_extraction(self) -> None:
        f166 = _REPO_ROOT / "fixtures" / "cbg-166-raw.json"
        if f166.exists():
            raw166 = json.loads(f166.read_text(encoding="utf-8"))
            ed166 = unwrap_equip_desc(raw166)
            assets = extract_assets(ed166, now_sec=1_798_500_000)
            # Verified real fixture has 2 tradable 宝石锤 (iType=35012) in ware_item_list
            self.assertEqual(assets["baoshichui_tradable"], 2)
            self.assertEqual(assets["shendoudou_tradable"], 0)
            self.assertEqual(assets["raw_gold"], 140746)
            self.assertEqual(assets["xianyu"], 26)

        fsample = _REPO_ROOT / "fixtures" / "cbg-sample-raw.json"
        if fsample.exists():
            raw_s = json.loads(fsample.read_text(encoding="utf-8"))
            ed_s = unwrap_equip_desc(raw_s)
            assets_s = extract_assets(ed_s, now_sec=1_798_500_000)
            self.assertEqual(assets_s["raw_gold"], 697554)
            self.assertEqual(assets_s["silver"], 73319379)
            risks_s = extract_risks(ed_s, now_sec=1_798_500_000)
            self.assertEqual(risks_s["trade_credit_desc"], "一般")
            self.assertFalse(risks_s["has_warning"])

    def test_bound_temp_locked_timebag_and_recycle_rules(self) -> None:
        now_sec = 1_800_000_000.0
        # Direct classifier checks matching chunk_79.js
        self.assertEqual(classify_item_trade_state({"iBind": 1}, now_sec=now_sec), ("bound", None))
        self.assertEqual(classify_item_trade_state({"iSystemBind": 1}, now_sec=now_sec), ("bound", None))
        self.assertEqual(classify_item_trade_state({"iAllowAuctionMask": 1}, now_sec=now_sec), ("bound", None))
        self.assertEqual(classify_item_trade_state({"iCbgShowBound": 1}, now_sec=now_sec), ("bound", None))
        self.assertEqual(
            classify_item_trade_state({"iTrade": int(now_sec + PERMANENT_BOUND_FUTURE_WINDOW_SEC + 100)}, now_sec=now_sec),
            ("bound", None),
        )
        unlock_early = int(now_sec + 86400 * 10)
        unlock_late = int(now_sec + 86400 * 30)
        self.assertEqual(
            classify_item_trade_state({"iTrade": unlock_early}, now_sec=now_sec),
            ("temp_locked", unlock_early),
        )
        self.assertEqual(classify_item_trade_state({"iTrade": 0}, now_sec=now_sec), ("tradable", None))
        self.assertEqual(
            classify_item_trade_state({"iTrade": int(now_sec - 10)}, now_sec=now_sec),
            ("tradable", None),
        )

        desc = _make_equip_desc(
            gold=200_000,
            item_list=[
                {"iType": ITEM_ID_SHENDOUDOU, "iAmount": 50, "exinfo": {"iTrade": 0}},
                {"iType": ITEM_ID_SHENDOUDOU, "iAmount": 12, "exinfo": {"iTrade": unlock_late}},
                {"iType": ITEM_ID_SHENDOUDOU, "iAmount": 8, "exinfo": {"iSystemBind": 1, "iTrade": 2147483632}},
            ],
            ware_item_list=[
                {"iType": ITEM_ID_SHENDOUDOU, "iAmount": 60, "exinfo": {"iAllowAuctionMask": 0}},
                {"iType": ITEM_ID_BAOSHICHUI, "iAmount": 15, "exinfo": {"iTrade": unlock_early}},
                {"iType": ITEM_ID_BAOSHICHUI, "iAmount": 5, "exinfo": {"iCbgShowBound": 1}},
                {"iType": ITEM_ID_BAOSHICHUI, "iAmount": 100, "exinfo": {}},
            ],
            timebag_item_list=[
                {"iType": ITEM_ID_SHENDOUDOU, "iAmount": 9, "exinfo": {}},
                {"iType": ITEM_ID_BAOSHICHUI, "iAmount": 4, "exinfo": {}},
            ],
            recycle_item_list=[
                # Must be completely ignored!
                {"iType": ITEM_ID_SHENDOUDOU, "iAmount": 500, "exinfo": {}},
                {"iType": ITEM_ID_BAOSHICHUI, "iAmount": 500, "exinfo": {}},
            ],
        )
        assets = extract_assets(unwrap_equip_desc(desc), now_sec=now_sec)
        self.assertEqual(assets["shendoudou_tradable"], 110)
        self.assertEqual(assets["shendoudou_temp_locked"], 12)
        self.assertEqual(assets["shendoudou_bound"], 8)
        self.assertEqual(assets["shendoudou_timebag"], 9)
        self.assertEqual(assets["baoshichui_tradable"], 100)
        self.assertEqual(assets["baoshichui_temp_locked"], 15)
        self.assertEqual(assets["baoshichui_bound"], 5)
        self.assertEqual(assets["baoshichui_timebag"], 4)
        self.assertEqual(assets["earliest_unlock_ts"], unlock_early)
        self.assertEqual(assets["silver"], 1_012_345_678)

    def test_exact_valuation_formulas_frozen_gold_and_categories(self) -> None:
        cfg = CbgGoldConfig()

        # 1. Item account (道具号): 100 神兜兜 @ 37000, raw_gold=500_000, lv=89, ¥2000
        val_item, cat, label, keep = compute_valuation_and_category(
            {"raw_gold": 500_000, "shendoudou_tradable": 100, "baoshichui_tradable": 0},
            level=89,
            price_rmb=2000.0,
            config=cfg,
        )
        self.assertTrue(keep)
        self.assertEqual((cat, label), ("item", "道具号"))
        self.assertEqual(val_item["shendoudou_gold_after_tax"], 3_367_000)
        self.assertEqual(val_item["item_gold_after_tax"], 3_367_000)
        self.assertEqual(val_item["total_effective_gold"], 3_867_000)
        self.assertEqual(val_item["frozen_gold"], 0)
        self.assertEqual(val_item["immediately_usable_gold"], 3_867_000)
        self.assertEqual(val_item["total_ratio"], 1933.5)
        self.assertEqual(val_item["usable_ratio"], 1933.5)
        self.assertEqual(val_item["applied_threshold"], 1200)
        self.assertTrue(val_item["meets_threshold"])

        # 2. Pure raw-gold account (金币号) with post-purchase frozen gold:
        #    500万 gold, lv=89, ¥2000 -> unfrozen cap = 89^2*100 + 2000*1000 = 2_792_100
        val_gold, cat_g, label_g, keep_g = compute_valuation_and_category(
            {"raw_gold": 5_000_000, "shendoudou_tradable": 0, "baoshichui_tradable": 0},
            level=89,
            price_rmb=2000.0,
            config=cfg,
        )
        self.assertTrue(keep_g)
        self.assertEqual((cat_g, label_g), ("gold", "金币号"))
        self.assertEqual(val_gold["frozen_gold"], 2_207_900)
        self.assertEqual(val_gold["unfrozen_raw_gold"], 2_792_100)
        self.assertEqual(val_gold["immediately_usable_gold"], 2_792_100)
        self.assertEqual(val_gold["total_ratio"], 2500.0)
        self.assertEqual(val_gold["usable_ratio"], round(2_792_100 / 2000.0, 1))
        self.assertEqual(val_gold["applied_threshold"], 1400)
        self.assertTrue(val_gold["meets_threshold"])

        # 3. Hybrid account (混合号): both >=99 宝石锤 AND 300万..1000万 raw gold -> uses item_ratio_threshold
        val_hyb, cat_h, label_h, keep_h = compute_valuation_and_category(
            {"raw_gold": 4_000_000, "shendoudou_tradable": 0, "baoshichui_tradable": 100},
            level=89,
            price_rmb=5000.0,
            config=cfg,
        )
        self.assertTrue(keep_h)
        self.assertEqual((cat_h, label_h), ("hybrid", "混合号"))
        self.assertEqual(val_hyb["baoshichui_gold_after_tax"], 2_457_000)
        self.assertEqual(val_hyb["total_effective_gold"], 6_457_000)
        self.assertEqual(val_hyb["applied_threshold"], 1200)
        self.assertTrue(val_hyb["meets_threshold"])

        # 4. Pure gold ABOVE max_gold_wan (1200万 > 1000万) with no qualifying items -> FILTERED OUT
        _, cat_over, _, keep_over = compute_valuation_and_category(
            {"raw_gold": 12_000_000, "shendoudou_tradable": 10, "baoshichui_tradable": 0},
            level=115,
            price_rmb=8000.0,
            config=cfg,
        )
        self.assertFalse(keep_over)
        self.assertIsNone(cat_over)

        # 5. Gold ABOVE max_gold_wan (1200万) BUT has >=99 tradable 神兜兜 -> KEPT as "item" (道具号)
        _, cat_keep_item, _, keep_item = compute_valuation_and_category(
            {"raw_gold": 12_000_000, "shendoudou_tradable": 100, "baoshichui_tradable": 0},
            level=115,
            price_rmb=8000.0,
            config=cfg,
        )
        self.assertTrue(keep_item)
        self.assertEqual(cat_keep_item, "item")

        # 6. Decimal tax precision check: 29 * 100 * 0.91 = 2639 exactly (avoid float 2638.99999 -> 2638)
        cfg_prec = CbgGoldConfig()
        cfg_prec.benchmark_prices.shendoudou.gold = 100
        cfg_prec.filters.min_shendoudou = 1
        val_prec, _, _, _ = compute_valuation_and_category(
            {"raw_gold": 0, "shendoudou_tradable": 29, "baoshichui_tradable": 0},
            level=69,
            price_rmb=100.0,
            config=cfg_prec,
        )
        self.assertEqual(val_prec["shendoudou_gold_after_tax"], 2639)

        # 7. min_gold_wan=0 disables gold channel: item account stays "item" (not "hybrid"),
        #    and bound-only / low-item account with gold<=max is filtered out!
        cfg_no_gold = CbgGoldConfig()
        cfg_no_gold.filters.min_gold_wan = 0
        _, cat_ng_item, _, keep_ng_item = compute_valuation_and_category(
            {"raw_gold": 500_000, "shendoudou_tradable": 100, "baoshichui_tradable": 0},
            level=89,
            price_rmb=2000.0,
            config=cfg_no_gold,
        )
        self.assertTrue(keep_ng_item)
        self.assertEqual(cat_ng_item, "item")

        _, cat_ng_drop, _, keep_ng_drop = compute_valuation_and_category(
            {"raw_gold": 500_000, "shendoudou_tradable": 0, "baoshichui_tradable": 0},
            level=89,
            price_rmb=2000.0,
            config=cfg_no_gold,
        )
        self.assertFalse(keep_ng_drop)
        self.assertIsNone(cat_ng_drop)

    def test_all_bound_items_filtered_out_and_risk_warnings(self) -> None:
        cfg = CbgGoldConfig()
        now_sec = 1_800_000_000.0
        # 120 神兜兜 all bound, raw_gold below 300万 -> filtered out
        desc_bound_only = _make_equip_desc(
            gold=500_000,
            item_list=[{"iType": ITEM_ID_SHENDOUDOU, "iAmount": 120, "exinfo": {"iBind": 1}}],
        )
        self.assertIsNone(
            evaluate_listing(
                _make_list_item("20261229-213-BOUND1"),
                desc_bound_only,
                matched_channels=["shendoudou"],
                config=cfg,
                now_sec=now_sec,
            )
        )

        # Account with ban_biding, loan_break, low credit
        desc_risk = _make_equip_desc(
            gold=5_000_000,
            ban_biding_expire=int(now_sec + 86400 * 5),
            loan_break_ts=int(now_sec + 86400 * 10),
            trade_credit={"level_desc": "较差", "trade_hour": 72},
        )
        listing = evaluate_listing(
            _make_list_item("20261229-213-RISK1", price_fen=250_000, pass_fair_show=0),
            desc_risk,
            matched_channels=["gold"],
            config=cfg,
            now_sec=now_sec,
        )
        self.assertIsNotNone(listing)
        assert listing is not None
        self.assertEqual(listing["listing_stage"], "fair_show")
        self.assertEqual(listing["listing_stage_label"], "公示期")
        self.assertTrue(listing["risks"]["ban_biding"])
        self.assertTrue(listing["risks"]["loan_break"])
        self.assertTrue(listing["risks"]["has_warning"])
        self.assertGreaterEqual(len(listing["risks"]["warnings"]), 3)


class TestHistoryAlertDiffAndReevaluate(unittest.TestCase):
    def test_history_diff_cooldown_and_price_drop_alerts(self) -> None:
        cfg = CbgGoldConfig()
        t0 = datetime(2026, 12, 29, 10, 0, tzinfo=timezone(timedelta(hours=8)))
        desc_a = _make_equip_desc(
            name="道具大户",
            gold=100_000,
            item_list=[{"iType": ITEM_ID_SHENDOUDOU, "iAmount": 100, "exinfo": {}}],
        )
        # Total gold = 3_467_000. At ¥2500 -> ratio 1386.8 (>=1200, qualifying)
        l_a1 = evaluate_listing(_make_list_item("SN-A", price_fen=250_000), desc_a, matched_channels=["shendoudou"], config=cfg, now_sec=t0.timestamp())
        # At ¥3500 -> ratio 990.6 (<1200, NOT qualifying initially)
        l_b1 = evaluate_listing(_make_list_item("SN-B", price_fen=350_000), desc_a, matched_channels=["shendoudou"], config=cfg, now_sec=t0.timestamp())
        assert l_a1 and l_b1

        # Scan 1: SN-A new qualifying -> triggers "new"; SN-B below threshold -> no alert
        out1, trig1, hist1, new1, drop1 = apply_history_and_select_alerts([l_a1, l_b1], {"version": 1, "items": {}}, cfg, now=t0)
        self.assertEqual(new1, 2)
        self.assertEqual(drop1, 0)
        self.assertEqual([(t.listing["game_ordersn"], t.reason) for t in trig1], [("SN-A", "new")])
        mark_alerts_sent(hist1, trig1, now=t0)

        # Scan 2 (30 min later): SN-A drops slightly by ¥20 (inside cooldown AND below min drop) -> NO alert;
        # SN-B drops from ¥3500 -> ¥2600 crossing threshold -> triggers "crossed_threshold"!
        t1 = t0 + timedelta(minutes=30)
        l_a2 = evaluate_listing(_make_list_item("SN-A", price_fen=248_000), desc_a, matched_channels=["shendoudou"], config=cfg, now_sec=t1.timestamp())
        l_b2 = evaluate_listing(_make_list_item("SN-B", price_fen=260_000), desc_a, matched_channels=["shendoudou"], config=cfg, now_sec=t1.timestamp())
        assert l_a2 and l_b2
        out2, trig2, hist2, new2, drop2 = apply_history_and_select_alerts([l_a2, l_b2], hist1, cfg, now=t1)
        self.assertEqual(new2, 0)
        self.assertEqual(drop2, 2)
        self.assertEqual([(t.listing["game_ordersn"], t.reason) for t in trig2], [("SN-B", "crossed_threshold")])
        mark_alerts_sent(hist2, trig2, now=t1)

        # Scan 3 (7 hours later, outside 360m cooldown): SN-A drops ¥200 (>= ¥50 & >= 5%) -> triggers "price_drop"
        t2 = t0 + timedelta(hours=7)
        l_a3 = evaluate_listing(_make_list_item("SN-A", price_fen=228_000), desc_a, matched_channels=["shendoudou"], config=cfg, now_sec=t2.timestamp())
        assert l_a3
        out3, trig3, _, _, _ = apply_history_and_select_alerts([l_a3], hist2, cfg, now=t2)
        self.assertEqual([(t.listing["game_ordersn"], t.reason) for t in trig3], [("SN-A", "price_drop")])
        self.assertEqual(out3[0]["tracking"]["min_seen_price_rmb"], 2280.0)
        self.assertEqual(out3[0]["tracking"]["previous_price_rmb"], 2480.0)
        self.assertEqual(out3[0]["tracking"]["price_delta_rmb"], -200.0)

    def test_reevaluate_snapshot_pure_in_memory(self) -> None:
        cfg = CbgGoldConfig()
        desc = _make_equip_desc(
            gold=100_000,
            item_list=[{"iType": ITEM_ID_SHENDOUDOU, "iAmount": 100, "exinfo": {}}],
        )
        # At 37000 -> total=3_467_000, at ¥3000 -> ratio=1155.7 (<1200)
        listing = evaluate_listing(_make_list_item("SN-RE", price_fen=300_000), desc, matched_channels=["shendoudou"], config=cfg)
        assert listing is not None
        self.assertFalse(listing["valuation"]["meets_threshold"])

        snap = {
            "schema_version": 1,
            "generated_at": "2026-12-29T10:00:00+08:00",
            "sync_source": "scheduled",
            "dashboard_url": "https://artxom.github.io/MHXY/",
            "server": cfg.server.to_dict(),
            "benchmark_prices": cfg.benchmark_prices.to_dict(),
            "filters": cfg.filters.to_public_dict(),
            "alert_thresholds": cfg.alerts.to_public_thresholds(),
            "scan": {"status": "ok", "raw_unique_count": 1, "filtered_out_count": 0, "qualified_count": 0},
            "listings": [listing],
        }

        # Update benchmark price to 42000 -> 100*42000*0.91 + 100_000 = 3_922_000 -> ratio 1307.3 (>=1200!)
        cfg.benchmark_prices.shendoudou.gold = 42000
        re = reevaluate_snapshot(snap, cfg)
        self.assertEqual(re["scan"]["qualified_count"], 1)
        self.assertEqual(re["listings"][0]["valuation"]["total_effective_gold"], 3_922_000)
        self.assertEqual(re["listings"][0]["valuation"]["total_ratio"], 1307.3)
        self.assertTrue(re["listings"][0]["valuation"]["meets_threshold"])
        self.assertEqual(re["benchmark_prices"]["shendoudou"]["gold"], 42000)

        # Stage filtering in reevaluate_snapshot: include_fair_show=False & include_draw_period=False
        l_onsale = evaluate_listing(_make_list_item("SN-ON", price_fen=200_000, pass_fair_show=1), desc, matched_channels=["shendoudou"], config=cfg)
        l_fair = evaluate_listing(_make_list_item("SN-FAIR", price_fen=200_000, pass_fair_show=0), desc, matched_channels=["shendoudou"], config=cfg)
        l_draw = evaluate_listing(_make_list_item("SN-DRAW", price_fen=200_000, is_random_draw=True), desc, matched_channels=["shendoudou"], config=cfg)
        assert l_onsale and l_fair and l_draw
        snap_stages = {
            **snap,
            "scan": {"status": "ok", "raw_unique_count": 3, "filtered_out_count": 0, "qualified_count": 3},
            "listings": [l_onsale, l_fair, l_draw],
        }
        cfg_no_fair = CbgGoldConfig()
        cfg_no_fair.filters.include_fair_show = False
        re_no_fair = reevaluate_snapshot(snap_stages, cfg_no_fair)
        self.assertEqual([x["game_ordersn"] for x in re_no_fair["listings"]], ["SN-DRAW", "SN-ON"])
        self.assertEqual(re_no_fair["scan"]["filtered_out_count"], 1)

        cfg_only_onsale = CbgGoldConfig()
        cfg_only_onsale.filters.include_fair_show = False
        cfg_only_onsale.filters.include_draw_period = False
        re_only_onsale = reevaluate_snapshot(snap_stages, cfg_only_onsale)
        self.assertEqual([x["game_ordersn"] for x in re_only_onsale["listings"]], ["SN-ON"])
        self.assertEqual(re_only_onsale["scan"]["filtered_out_count"], 2)


class TestCbgGoldClientAndSecurity(unittest.TestCase):
    def test_missing_session_makes_zero_http_calls(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mcfg = _make_monitor_config(Path(tmp))
            paths = resolve_cbg_gold_paths(mcfg)
            calls: list[str] = []

            def fake_fetch(method, url, headers, body, timeout):
                calls.append(url)
                return 200, {}, b"{}"

            client = CbgGoldClient(paths, http_fetch=fake_fetch, sleep_fn=lambda _: None)
            res = client.search_all_channels(CbgGoldConfig())
            self.assertEqual(res.status, "session_missing")
            self.assertEqual(res.session_status, "missing")
            self.assertEqual(calls, [])
            st = read_session_status(paths.session_status_path)
            self.assertEqual(st["status"], "missing")

    def test_captcha_and_session_timeout_abort_immediately_never_bypass(self) -> None:
        for case_name, resp_headers, resp_body, expected_status, expected_sess in [
            (
                "captcha_header",
                {"cbg-robot-block": "1"},
                {"status": 3, "status_code": "CAPTCHA_AUTH", "msg": "请输入验证码！"},
                "captcha_required",
                "captcha_required",
            ),
            (
                "session_timeout",
                {},
                {"status": 2, "status_code": "SESSION_TIMEOUT", "msg": "登录超时(e12)"},
                "session_expired",
                "expired",
            ),
        ]:
            with self.subTest(case=case_name), tempfile.TemporaryDirectory() as tmp:
                base = Path(tmp)
                mcfg = _make_monitor_config(base)
                _write_session_file(base, cookie_header="NTES_SESS=SUPER_SECRET_COOKIE_VAL")
                paths = resolve_cbg_gold_paths(mcfg)
                calls: list[str] = []

                def fake_fetch(method, url, headers, body, timeout):
                    calls.append(url)
                    return 200, resp_headers, json.dumps(resp_body).encode("utf-8")

                client = CbgGoldClient(paths, http_fetch=fake_fetch, sleep_fn=lambda _: None)
                res = client.search_all_channels(CbgGoldConfig())
                self.assertEqual(res.status, expected_status)
                self.assertEqual(res.session_status, expected_sess)
                # MUST abort on first request — never retry, never probe channel 2/3 or /cgi/api/query!
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0], CBG_RECOMMEND_URL)

                # Redacted status file must contain ZERO cookie secrets
                raw_status_text = paths.session_status_path.read_text(encoding="utf-8")
                self.assertNotIn("SUPER_SECRET_COOKIE_VAL", raw_status_text)
                self.assertNotIn("NTES_SESS", raw_status_text)
                parsed_status = json.loads(raw_status_text)
                self.assertEqual(parsed_status["status"], expected_sess)

    def test_three_channel_dedup_desc_cache_no_cookie_and_pruning(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            mcfg = _make_monitor_config(base)
            _write_session_file(base, cookie_header="NTES_SESS=SECRET_SESS")
            paths = resolve_cbg_gold_paths(mcfg)
            sleeps: list[float] = []
            desc_headers_seen: list[dict[str, str]] = []
            desc_call_count = 0

            def fake_fetch(method, url, headers, body, timeout):
                nonlocal desc_call_count
                if url == CBG_RECOMMEND_URL:
                    self.assertIn("Cookie", headers)
                    form = urllib.parse.parse_qs((body or b"").decode("utf-8"))
                    page = int(form["page"][0])
                    if "property_item__shendoudou" in form:
                        if page == 1:
                            return 200, {}, json.dumps({
                                "status": 1,
                                "result": [_make_list_item("SN-SHARED"), _make_list_item("SN-SDD")],
                                "paging": {"is_last_page": False, "total_pages": 2},
                            }).encode("utf-8")
                        return 200, {}, json.dumps({
                            "status": 1,
                            "result": [_make_list_item("SN-SDD-P2")],
                            "paging": {"is_last_page": True, "total_pages": 2},
                        }).encode("utf-8")
                    if "property_item__baoshichui" in form:
                        return 200, {}, json.dumps({
                            "status": 1,
                            "result": [_make_list_item("SN-SHARED")],
                            "paging": {"is_last_page": True, "total_pages": 1},
                        }).encode("utf-8")
                    if "gold" in form:
                        return 200, {}, json.dumps({
                            "status": 1,
                            "result": [_make_list_item("SN-GOLD")],
                            "paging": {"is_last_page": True, "total_pages": 1},
                        }).encode("utf-8")
                if url.startswith(CBG_EQUIP_DESC_URL):
                    desc_call_count += 1
                    desc_headers_seen.append(dict(headers))
                    return 200, {}, json.dumps(_make_equip_desc(gold=4_000_000)).encode("utf-8")
                raise AssertionError(f"Unexpected URL: {url}")

            client = CbgGoldClient(paths, http_fetch=fake_fetch, sleep_fn=sleeps.append)
            batch = client.search_all_channels(CbgGoldConfig())
            self.assertEqual(batch.status, "ok")
            self.assertEqual(batch.channel_counts, {"shendoudou": 3, "baoshichui": 1, "gold": 1})
            self.assertEqual(len(batch.candidates), 4)
            # 4 search requests -> 3 polite inter-request sleeps
            self.assertEqual(len(sleeps), 3)
            shared = next(c for c in batch.candidates if c.game_ordersn == "SN-SHARED")
            self.assertEqual(shared.matched_channels, ["shendoudou", "baoshichui"])

            # First equip_desc fetch hits network (without Cookie!), second hits disk cache
            _, cached1 = client.fetch_equip_desc(213, "SN-SHARED")
            _, cached2 = client.fetch_equip_desc(213, "SN-SHARED")
            self.assertFalse(cached1)
            self.assertTrue(cached2)
            self.assertEqual(desc_call_count, 1)
            self.assertNotIn("Cookie", desc_headers_seen[0])
            self.assertNotIn("cookie", {k.lower() for k in desc_headers_seen[0]})

            # Stale cache pruning (>14 days)
            old_file = paths.desc_cache_dir / "OLD-SN.json"
            old_file.write_text("{}", encoding="utf-8")
            old_ts = 1_700_000_000.0
            os.utime(old_file, (old_ts, old_ts))
            removed = prune_desc_cache(paths.desc_cache_dir, max_age_days=14, now=old_ts + 15 * 86400)
            self.assertEqual(removed, 1)
            self.assertFalse(old_file.exists())
            self.assertTrue((paths.desc_cache_dir / "SN-SHARED.json").exists())

    def test_5xx_falls_back_to_query_endpoint(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            mcfg = _make_monitor_config(base)
            _write_session_file(base)
            paths = resolve_cbg_gold_paths(mcfg)
            urls_called: list[str] = []

            def fake_fetch(method, url, headers, body, timeout):
                urls_called.append(f"{method} {url.split('?')[0]}")
                if url == CBG_RECOMMEND_URL:
                    return 503, {}, b"service unavailable"
                return 200, {}, json.dumps({
                    "status": 1,
                    "equip_list": [_make_list_item("SN-Q1")],
                    "paging": {"is_last_page": True, "total_pages": 1},
                }).encode("utf-8")

            cfg = CbgGoldConfig()
            cfg.filters.min_baoshichui = 0
            cfg.filters.min_gold_wan = 0
            client = CbgGoldClient(paths, http_fetch=fake_fetch, sleep_fn=lambda _: None)
            res = client.search_all_channels(cfg)
            self.assertEqual(res.status, "ok")
            self.assertEqual(len(res.candidates), 1)
            self.assertEqual(
                urls_called,
                [
                    "POST https://my.cbg.163.com/cgi-bin/recommend.py",
                    "GET https://my.cbg.163.com/cgi/api/query",
                ],
            )


class TestNotifierAndSyncSanitization(unittest.TestCase):
    def test_bark_single_vs_multi_alert_urls_and_session_cooldown(self) -> None:
        cfg = CbgGoldConfig()
        desc = _make_equip_desc(gold=100_000, item_list=[{"iType": ITEM_ID_SHENDOUDOU, "iAmount": 100, "exinfo": {}}])
        l1 = evaluate_listing(_make_list_item("SN-1", price_fen=200_000), desc, matched_channels=["shendoudou"], config=cfg)
        l2 = evaluate_listing(_make_list_item("SN-2", price_fen=220_000), desc, matched_channels=["shendoudou"], config=cfg)
        assert l1 and l2

        single_fmt = format_cbg_gold_listings_alert(
            [{"listing": l1, "reason": "new"}],
            server_label="四区·胭脂雪",
            dashboard_url="https://artxom.github.io/MHXY/",
        )
        self.assertEqual(single_fmt.bark_url, l1["cbg_url"])

        multi_fmt = format_cbg_gold_listings_alert(
            [{"listing": l1, "reason": "new"}, {"listing": l2, "reason": "price_drop"}],
            server_label="四区·胭脂雪",
            benchmark_prices={
                "shendoudou": {"gold": 37000},
                "baoshichui": {"gold": 27000},
                "tax_rate": 0.075,
            },
            dashboard_url="https://artxom.github.io/MHXY/",
        )
        self.assertEqual(multi_fmt.bark_url, "https://artxom.github.io/MHXY/#cbg-gold")
        self.assertIn("扣7.5%税", multi_fmt.body)

        # Verify MultiChannelNotifier passes exact bark_url override to Bark payload
        with tempfile.TemporaryDirectory() as tmp:
            mcfg = _make_monitor_config(Path(tmp))
            notifier = MultiChannelNotifier(
                mcfg.notifications,
                alert_store=AlertCooldownStore(resolve_cbg_gold_paths(mcfg).alert_state_path),
                default_bark_url=mcfg.github_sync.dashboard_url,
            )
            posted: list[tuple[str, dict]] = []

            def fake_post(url, payload, **kwargs):
                posted.append((url, dict(payload)))
                return 200, json.dumps({"code": 200, "message": "success"})

            with patch("stall_monitor.notifier._http_post_json", side_effect=fake_post):
                res = notifier.send(single_fmt.title, single_fmt.body, bark_url=single_fmt.bark_url)
                self.assertEqual(len(res), 1)
                self.assertTrue(res[0].ok)
                self.assertEqual(posted[0][1]["url"], l1["cbg_url"])

                # Session alert cooldown: 1st sent, 2nd suppressed inside cooldown, 3rd sent after cooldown
                t0 = 1_800_000_000.0
                sent1, _ = dispatch_cbg_gold_session_alert(
                    notifier, "SESSION_TIMEOUT", "登录超时", cooldown_minutes=360, dashboard_url=mcfg.github_sync.dashboard_url, now=t0
                )
                sent2, _ = dispatch_cbg_gold_session_alert(
                    notifier, "SESSION_TIMEOUT", "登录超时", cooldown_minutes=360, dashboard_url=mcfg.github_sync.dashboard_url, now=t0 + 600
                )
                sent3, _ = dispatch_cbg_gold_session_alert(
                    notifier, "SESSION_TIMEOUT", "登录超时", cooldown_minutes=360, dashboard_url=mcfg.github_sync.dashboard_url, now=t0 + 360 * 60 + 1
                )
                self.assertTrue(sent1)
                self.assertFalse(sent2)
                self.assertTrue(sent3)
                self.assertEqual(posted[-1][1]["url"], "https://artxom.github.io/MHXY/#cbg-gold")

    def test_snapshot_sanitization_zero_cookie_leak_and_bare_repo_sync(self) -> None:
        cfg = CbgGoldConfig()
        dirty = {
            "schema_version": 1,
            "cookie_header": "NTES_SESS=MUST_NEVER_LEAK; S_INFO=SECRET",
            "cookies": [{"name": "NTES_SESS", "value": "MUST_NEVER_LEAK"}],
            "local_secret_path": "/Users/artxom/code/MHXY/tools/stall-monitor/state/cbg_session.json",
            "scan": {
                "status": "error",
                "error_code": "ERR",
                "error_message": "failed reading /Users/artxom/private/file.json",
                "session_status": "valid",
                "extra_secret": "device_key=XYZ",
            },
            "listings": [
                {
                    "game_ordersn": "20261229-213-CLEAN1",
                    "server_id": 213,
                    "price_fen": 200_000,
                    "price_rmb": 2000.0,
                    "cbg_url": "https://my.cbg.163.com/cgi/mweb/equip/213/20261229-213-CLEAN1",
                    "cookie_header": "SHOULD_BE_STRIPPED",
                    "assets": {"raw_gold": 4_000_000, "extra_field": "drop_me"},
                    "valuation": {"total_effective_gold": 4_000_000, "total_ratio": 2000.0, "meets_threshold": True},
                    "risks": {"warnings": []},
                    "tracking": {"is_new": True, "first_seen_at": "2026-12-29T10:00:00+08:00"},
                }
            ],
        }
        sanitized = sanitize_cbg_gold_snapshot(dirty, cfg, sync_source="manual", dashboard_url="https://artxom.github.io/MHXY/")
        serialized = json.dumps(sanitized, ensure_ascii=False)
        assert_no_secrets_in_payload(serialized)
        self.assertNotIn("MUST_NEVER_LEAK", serialized)
        self.assertNotIn("SHOULD_BE_STRIPPED", serialized)
        self.assertNotIn("/Users/artxom", serialized)
        self.assertNotIn("extra_field", serialized)
        self.assertIn("<redacted-path>", sanitized["scan"]["error_message"])

        with self.assertRaises(ValueError):
            assert_no_secrets_in_payload('{"oops": "NTES_SESS=123"}')
        with self.assertRaises(ValueError):
            assert_no_secrets_in_payload('{"oops": "/Users/artxom/secret"}')

        # Real bare git repository sync test + protected branch guard
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bare_repo = root / "remote.git"
            subprocess.run(["git", "init", "--bare", str(bare_repo)], check=True, capture_output=True)

            base_dir = root / "stall"
            mcfg = _make_monitor_config(base_dir, remote_url=str(bare_repo))
            paths = resolve_cbg_gold_paths(mcfg)
            paths.latest_path.write_text(json.dumps(sanitized, ensure_ascii=False), encoding="utf-8")

            # Block protected branches (`main`, `live-data`, `inventory-data`, and configured stall/inv branches)
            mcfg.github_sync.branch = "custom-stall-branch"
            mcfg.github_sync.inventory_branch = "custom-inv-branch"
            for forbidden_branch in ("main", "master", "live-data", "inventory-data", "custom-stall-branch", "custom-inv-branch"):
                bad_cfg = CbgGoldConfig()
                bad_cfg.github_sync.branch = forbidden_branch
                bad_res = sync_cbg_gold_to_github(mcfg, cbg_config=bad_cfg, source="manual")
                self.assertFalse(bad_res.ok, f"Should have blocked force-push to {forbidden_branch}")
                self.assertIn("安全拦截", bad_res.error)

            # Successful orphan single-commit push to `cbg-gold-data`
            ok_res = sync_cbg_gold_to_github(mcfg, cbg_config=cfg, source="manual")
            self.assertTrue(ok_res.ok, ok_res.error)
            self.assertEqual(ok_res.branch, "cbg-gold-data")
            self.assertTrue(bool(ok_res.commit_sha))

            show_proc = subprocess.run(
                ["git", "--git-dir", str(bare_repo), "show", "cbg-gold-data:cbg-gold.json"],
                check=True,
                capture_output=True,
                text=True,
            )
            pushed_json = json.loads(show_proc.stdout)
            self.assertEqual(pushed_json["schema_version"], 1)
            self.assertEqual(len(pushed_json["listings"]), 1)
            self.assertNotIn("NTES_SESS", show_proc.stdout)

            state = load_cbg_gold_sync_state(paths.sync_state_path)
            self.assertIsNotNone(state)
            assert state is not None
            self.assertTrue(state["ok"])


class TestRunnerLaunchdAndCli(unittest.TestCase):
    def test_launchd_plist_structure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mcfg = _make_monitor_config(Path(tmp))
            plist = build_cbg_gold_plist_dict(mcfg, interval_seconds=900)
            self.assertEqual(plist["Label"], CBG_GOLD_LAUNCHD_LABEL)
            self.assertEqual(plist["StartInterval"], 900)
            self.assertIn("cbg-gold", plist["ProgramArguments"])
            self.assertIn("scan", plist["ProgramArguments"])
            self.assertIn("--scheduled", plist["ProgramArguments"])
            self.assertTrue(plist["StandardOutPath"].endswith("cbg_gold_launchd.out.log"))
            self.assertTrue(plist["StandardErrorPath"].endswith("cbg_gold_launchd.err.log"))

    def test_runner_end_to_end_quiet_hours_and_cli_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            mcfg = _make_monitor_config(base)
            cfg_file = base / "config.json"
            cfg_file.write_text(
                json.dumps(
                    {
                        "base_dir": str(base),
                        "notifications": {"macos": {"enabled": False}, "bark": {"enabled": False}},
                        "github_sync": {"enabled": False, "dashboard_url": "https://artxom.github.io/MHXY/"},
                    }
                ),
                encoding="utf-8",
            )
            _write_session_file(base)
            paths = resolve_cbg_gold_paths(mcfg)

            # Quiet hours skip when force=False, execute when force=True
            q_cfg = CbgGoldConfig()
            q_cfg.schedule.quiet_hours_enabled = True
            q_cfg.schedule.quiet_start_hour = 1
            q_cfg.schedule.quiet_end_hour = 7
            skip_res = run_cbg_gold_scan(
                mcfg,
                cbg_config=q_cfg,
                force=False,
                no_notify=True,
                no_sync=True,
                now=datetime(2026, 12, 29, 3, 0, tzinfo=timezone(timedelta(hours=8))),
            )
            self.assertTrue(skip_res["ok"])
            self.assertEqual(skip_res["status"], "skipped_quiet_hours")

            # Full mocked scan
            desc_map = {
                "SN-TOP": _make_equip_desc(
                    name="神兜兜号",
                    grade=89,
                    school=11,
                    gold=300_000,
                    item_list=[{"iType": ITEM_ID_SHENDOUDOU, "iAmount": 100, "exinfo": {}}],
                ),
                "SN-OVER": _make_equip_desc(name="超高金号", grade=115, school=4, gold=15_000_000),
            }

            def fake_fetch(method, url, headers, body, timeout):
                if url == CBG_RECOMMEND_URL:
                    form = urllib.parse.parse_qs((body or b"").decode("utf-8"))
                    if "property_item__shendoudou" in form:
                        return 200, {}, json.dumps({
                            "status": 1,
                            "result": [_make_list_item("SN-TOP", price_fen=200_000)],
                            "paging": {"is_last_page": True, "total_pages": 1},
                        }).encode("utf-8")
                    if "gold" in form:
                        return 200, {}, json.dumps({
                            "status": 1,
                            "result": [_make_list_item("SN-OVER", price_fen=800_000)],
                            "paging": {"is_last_page": True, "total_pages": 1},
                        }).encode("utf-8")
                    return 200, {}, json.dumps({"status": 1, "result": [], "paging": {"is_last_page": True}}).encode("utf-8")
                if url.startswith(CBG_EQUIP_DESC_URL):
                    qs = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
                    sn = qs["ordersn"][0]
                    return 200, {}, json.dumps(desc_map[sn]).encode("utf-8")
                raise AssertionError(url)

            client = CbgGoldClient(paths, http_fetch=fake_fetch, sleep_fn=lambda _: None)
            scan_out = run_cbg_gold_scan(
                mcfg,
                cbg_config=CbgGoldConfig(),
                force=True,
                no_notify=True,
                no_sync=True,
                client=client,
            )
            self.assertTrue(scan_out["ok"])
            snap = scan_out["snapshot"]
            self.assertEqual(len(snap["listings"]), 1)
            self.assertEqual(snap["listings"][0]["game_ordersn"], "SN-TOP")
            self.assertEqual(snap["scan"]["raw_unique_count"], 2)
            self.assertEqual(snap["scan"]["filtered_out_count"], 1)
            self.assertEqual(snap["scan"]["qualified_count"], 1)
            self.assertEqual(snap["scan"]["new_count"], 1)

            # Status + reevaluate via runner
            st = get_cbg_gold_status(mcfg)
            self.assertTrue(st["ok"])
            self.assertEqual(st["listing_count"], 1)
            self.assertEqual(st["session_status"]["status"], "valid")

            re_out = reevaluate_cbg_gold(mcfg, no_sync=True)
            self.assertTrue(re_out["ok"])
            self.assertTrue(re_out["initialized"])

            # Subsequent session-expired scan preserves previous listings and dispatches session alert
            def expired_fetch(method, url, headers, body, timeout):
                return 200, {}, json.dumps({
                    "status": 2,
                    "status_code": "SESSION_TIMEOUT",
                    "msg": "登录超时(e12)",
                }).encode("utf-8")

            expired_client = CbgGoldClient(paths, http_fetch=expired_fetch, sleep_fn=lambda _: None)
            posted_alerts: list[dict] = []

            def fake_post(url, payload, **kwargs):
                posted_alerts.append(dict(payload))
                return 200, json.dumps({"code": 200})

            with patch("stall_monitor.notifier._http_post_json", side_effect=fake_post):
                exp_out = run_cbg_gold_scan(
                    mcfg,
                    cbg_config=CbgGoldConfig(),
                    force=True,
                    no_notify=False,
                    no_sync=True,
                    client=expired_client,
                )
            self.assertFalse(exp_out["ok"])
            self.assertEqual(exp_out["status"], "session_expired")
            self.assertTrue(exp_out["session_alert_sent"])
            self.assertEqual(len(exp_out["snapshot"]["listings"]), 1)
            self.assertEqual(exp_out["snapshot"]["scan"]["status"], "session_expired")
            self.assertEqual(len(posted_alerts), 1)
            self.assertEqual(posted_alerts[0]["url"], "https://artxom.github.io/MHXY/#cbg-gold")

            # CLI --json purity tests (including `--config` before and after action)
            for argv in [
                ["cbg-gold", "status", "--config", str(cfg_file), "--json"],
                ["cbg-gold", "--config", str(cfg_file), "scan", "--dry-run", "--json"],
                ["cbg-gold", "reevaluate", "--config", str(cfg_file), "--no-sync", "--json"],
                ["cbg-gold", "sync", "--config", str(cfg_file), "--dry-run", "--json"],
            ]:
                buf = io.StringIO()
                with patch("sys.stdout", buf):
                    rc = cli_main(argv)
                self.assertEqual(rc, 0, f"CLI failed for {argv}: {buf.getvalue()}")
                parsed = json.loads(buf.getvalue())
                self.assertTrue(parsed.get("ok"), f"Unexpected JSON for {argv}: {parsed}")


if __name__ == "__main__":
    unittest.main()
