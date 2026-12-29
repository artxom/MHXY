"""Unit, CLI, notification, and real-fixture tests for 5-account inventory & vision parser."""

from __future__ import annotations

import base64
from datetime import datetime
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

_TOOLS_ROOT = Path(__file__).resolve().parents[1]
_SRC_DIR = str(_TOOLS_ROOT / "src")
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

from stall_monitor.cli import main as cli_main
from stall_monitor.config import MonitorConfig, load_config
from stall_monitor.detector import VacancyResult
from stall_monitor.inventory import (
    CustomTemplateStore,
    InventoryStore,
    SQUAD_SLOTS,
    get_catalog_payload,
    match_vacancies_with_inventory,
)
from stall_monitor.inventory_parser import (
    InventoryScreenshotParser,
    _parse_stack_quantity,
    match_fabao_ocr,
    match_shoujue_ocr,
)
from stall_monitor.notifier import format_vacancy_report
from stall_monitor.scanner import ScanOutcome

FIXTURES_DIR = _TOOLS_ROOT / "tests" / "fixtures"
SHOUJUE_SAMPLE = FIXTURES_DIR / "inventory_shoujue_sample.jpg"
NEIDAN_SAMPLE = FIXTURES_DIR / "inventory_neidan_sample.jpg"
FABAO_LIST_SAMPLE = FIXTURES_DIR / "step2_fabao_list.png"

EXPECTED_SHOUJUE_COUNTS: dict[str, int] = {
    "连击": 1,
    "强力": 1,
    "偷袭": 2,
    "法术波动": 1,
    "再生": 1,
    "反击": 1,
    "固法": 1,
    "幸运": 1,
    "驱鬼": 1,
    "隐身": 1,
    "永恒": 2,
    "精神集中": 1,
    "落岩": 2,
    "烈火": 1,
}

EXPECTED_NEIDAN_GRID: tuple[tuple[str, ...], ...] = (
    ("迅敏", "迅敏", "迅敏", "狂怒", "连环"),
    ("无畏", "愤恨", "擅咒", "灵光", "圣洁"),
    ("御法", "御法", "御法", "自然", "自然"),
    ("顺势", "顺势", "护佑", "护佑", "护佑"),
)

EXPECTED_NEIDAN_COUNTS: dict[str, int] = {
    "迅敏": 3,
    "御法": 3,
    "护佑": 3,
    "自然": 2,
    "顺势": 2,
    "狂怒": 1,
    "连环": 1,
    "无畏": 1,
    "愤恨": 1,
    "擅咒": 1,
    "灵光": 1,
    "圣洁": 1,
}


def _make_vacancy(
    category: str,
    item_name: str,
    *,
    is_vacant: bool = True,
    occupied: int = 5,
    prices: list[int] | None = None,
    page: tuple[int, int] = (1, 1),
) -> VacancyResult:
    p = list(prices or [])
    return VacancyResult(
        category=category,
        item_name=item_name,
        is_vacant=is_vacant,
        occupied_slots=occupied,
        empty_slots=max(0, 8 - occupied),
        page_current=page[0],
        page_total=page[1],
        pagination_text=f"{page[0]}/{page[1]}",
        prices=p,
        min_price=min(p) if p else None,
        max_price=max(p) if p else None,
    )


class TestInventoryStoreAndCatalog(unittest.TestCase):
    """Tests 5-account inventory atomic CRUD, aliases, and 102-item catalog."""

    def test_catalog_payload_has_exact_102_items_and_5_slots(self) -> None:
        cat = get_catalog_payload()
        self.assertTrue(cat["ok"])
        self.assertEqual(cat["total_items"], 102)
        by_key = {c["key"]: c for c in cat["categories"]}
        self.assertEqual(len(by_key["低级兽诀"]["items"]), 45)
        self.assertEqual(len(by_key["低级内丹"]["items"]), 23)
        self.assertEqual(len(by_key["法宝"]["items"]), 34)
        self.assertFalse(by_key["低级兽诀"]["is_stackable"])
        self.assertFalse(by_key["低级内丹"]["is_stackable"])
        self.assertTrue(by_key["法宝"]["is_stackable"])
        self.assertEqual(len(cat["slots"]), 5)
        self.assertEqual(cat["slots"][0]["short_label"], "1速女儿")
        self.assertEqual(cat["slots"][4]["short_label"], "5速魔王")

    def test_apply_merge_replace_adjust_and_clear(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            inv_path = Path(td) / "state" / "inventory.json"
            store = InventoryStore(inv_path)

            # Empty default load has all 5 canonical slots
            init = store.load()
            self.assertEqual(init["version"], 1)
            self.assertEqual(sorted(init["accounts"].keys()), ["1", "2", "3", "4", "5"])

            # Apply merge on slot 1 (accepts both snake_case and camelCase + category alias)
            store.apply_items(
                1,
                "merge",
                [
                    {"category": "低级兽决", "item_name": "偷袭", "quantity": 2},
                    {"category": "低级兽诀", "itemName": "偷袭", "quantity": 1},
                    {"category": "法宝精华", "item_name": "清心咒", "quantity": 5},
                ],
            )
            st = store.load()
            self.assertEqual(st["accounts"]["1"]["items"]["低级兽诀"], {"偷袭": 3})
            self.assertEqual(st["accounts"]["1"]["items"]["法宝"], {"清心咒·精华": 5})

            # replace_category only replaces 低级兽诀, preserving 法宝
            store.apply_items(
                1,
                "replace_category",
                [{"category": "低级兽诀", "item_name": "必杀", "quantity": 2}],
            )
            st = store.load()
            self.assertEqual(st["accounts"]["1"]["items"]["低级兽诀"], {"必杀": 2})
            self.assertEqual(st["accounts"]["1"]["items"]["法宝"], {"清心咒·精华": 5})

            # adjust delta -1, then -5 -> pruned cleanly
            store.adjust_item(1, "低级兽诀", "必杀", delta=-1)
            self.assertEqual(store.load()["accounts"]["1"]["items"]["低级兽诀"], {"必杀": 1})
            store.adjust_item(1, "低级兽诀", "必杀", delta=-5)
            self.assertEqual(store.load()["accounts"]["1"]["items"]["低级兽诀"], {})

            # adjust exact quantity
            store.adjust_item(4, "低级内丹", "迅敏", quantity=4)
            self.assertEqual(store.load()["accounts"]["4"]["items"]["低级内丹"], {"迅敏": 4})

            # replace_slot replaces all categories in slot 1
            store.apply_items(
                1,
                "replace_slot",
                [{"category": "低级内丹", "item_name": "迅敏", "quantity": 2}],
            )
            st = store.load()
            self.assertEqual(st["accounts"]["1"]["items"]["法宝"], {})
            self.assertEqual(st["accounts"]["1"]["items"]["低级内丹"], {"迅敏": 2})

            # clear category vs clear whole slot
            store.adjust_item(1, "低级兽诀", "固法", quantity=1)
            store.clear(1, category="低级内丹")
            self.assertEqual(store.load()["accounts"]["1"]["items"]["低级内丹"], {})
            self.assertEqual(store.load()["accounts"]["1"]["items"]["低级兽诀"], {"固法": 1})
            store.clear(1)
            self.assertEqual(store.load()["accounts"]["1"]["items"]["低级兽诀"], {})


class TestCrossMatchAndNotifications(unittest.TestCase):
    """Tests vacancy <-> 5-account inventory cross-matching and enhanced notifications."""

    def test_match_vacancies_and_format_sellable_alert(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            store = InventoryStore(Path(td) / "inventory.json")
            store.adjust_item(1, "低级兽诀", "迟钝", quantity=2)
            store.adjust_item(4, "低级兽诀", "迟钝", quantity=1)
            store.adjust_item(3, "法宝", "清心咒·精华", quantity=5)
            inv = store.load()

            vacancies = [
                _make_vacancy("低级兽诀", "迟钝", occupied=4, prices=[4365, 6060]),
                _make_vacancy("低级兽诀", "魔之心", is_vacant=False, occupied=8, prices=[4200], page=(1, 4)),
                _make_vacancy("低级内丹", "愤恨", occupied=7, prices=[4341, 4678]),
                _make_vacancy("法宝", "清心咒·精华", occupied=7, prices=[11519, 15274]),
            ]
            prev_keys = {("法宝", "清心咒·精华")}
            matches = match_vacancies_with_inventory(vacancies, inv, previous_vacant_keys=prev_keys)

            self.assertEqual(len(matches), 2)
            self.assertEqual(matches[0].item_name, "迟钝")
            self.assertTrue(matches[0].is_new)
            self.assertEqual(matches[0].total_owned, 3)
            self.assertEqual(matches[0].holders_summary(), "1速女儿×2、4速花果×1")

            self.assertEqual(matches[1].item_name, "清心咒·精华")
            self.assertFalse(matches[1].is_new)
            self.assertEqual(matches[1].holders_summary(), "3速普陀×5")

            alert = format_vacancy_report(
                vacancies,
                previous_vacant_keys=prev_keys,
                sellable_matches=matches,
                scanned_at=datetime(2026, 12, 29, 10, 0),
            )
            self.assertTrue(alert.should_send)
            self.assertEqual(alert.sellable_match_count, 2)
            self.assertEqual(alert.title, "梦幻摆摊可卖提醒：2项有货可卖 / 共3个空位")
            self.assertTrue(alert.body.startswith("🔥【可出货提醒】你手里有 2 项空缺货可上架："))
            self.assertIn("1速女儿×2、4速花果×1", alert.body)
            self.assertIn("3速普陀×5", alert.body)
            # Full system vacancy breakdown remains below sellable section
            self.assertIn("【低级兽诀】", alert.body)
            self.assertIn("【低级内丹】", alert.body)
            self.assertIn("【法宝精华】", alert.body)
            self.assertLess(alert.body.index("🔥【可出货提醒】"), alert.body.index("【低级兽诀】"))

    def test_notify_only_when_inventory_matches_policy_and_config(self) -> None:
        vacancies = [
            _make_vacancy("低级兽诀", "迟钝", occupied=4, prices=[4365, 6060]),
        ]
        # No inventory match + flag True -> silent (unless notify_on_empty True)
        silent_alert = format_vacancy_report(
            vacancies,
            sellable_matches=[],
            notify_only_when_inventory_matches=True,
            notify_on_empty=False,
        )
        self.assertFalse(silent_alert.should_send)

        # notify_on_empty True overrides silence
        override_alert = format_vacancy_report(
            vacancies,
            sellable_matches=[],
            notify_only_when_inventory_matches=True,
            notify_on_empty=True,
        )
        self.assertTrue(override_alert.should_send)

        # Config loading round-trip for scan.notify_only_when_inventory_matches
        with tempfile.TemporaryDirectory() as td:
            cfg_path = Path(td) / "config.json"
            cfg_path.write_text(
                json.dumps({"scan": {"notify_only_when_inventory_matches": True}}),
                encoding="utf-8",
            )
            loaded = load_config(cfg_path, base_dir=td)
            self.assertTrue(loaded.scan.notify_only_when_inventory_matches)

        # ScanOutcome.to_dict includes sellable_match_count and sellable_matches
        outcome = ScanOutcome(
            status="ok",
            started_at="2026-12-29T10:00:00",
            finished_at="2026-12-29T10:01:00",
            duration_seconds=60.0,
            results=vacancies,
            vacancies=vacancies,
            sellable_matches=[],
        )
        d = outcome.to_dict()
        self.assertEqual(d["sellable_match_count"], 0)
        self.assertEqual(d["sellable_matches"], [])

    def test_scanner_persists_sellable_matches_and_notifies(self) -> None:
        from unittest.mock import MagicMock, patch
        from stall_monitor.detector import ScreenDiagnosis, ScreenState
        from stall_monitor.notifier import ChannelDeliveryResult
        from stall_monitor.scanner import StallScanner

        with tempfile.TemporaryDirectory() as td:
            cfg = MonitorConfig(base_dir=Path(td))
            cfg.scan.enabled_categories = ["低级兽诀"]
            cfg.scan.include_items = ["迟钝", "魔之心"]
            cfg.window.restore_previous_app = False

            inv_store = InventoryStore(cfg.inventory_state_path)
            inv_store.adjust_item(1, "低级兽诀", "迟钝", quantity=2)
            inv_store.adjust_item(4, "低级兽诀", "迟钝", quantity=1)

            fake_helper = MagicMock()
            fake_helper.session_state.return_value = {
                "screen_locked": False,
                "screen_recording": True,
                "accessibility": True,
                "frontmost_pid": 100,
            }
            fake_helper.find_window.return_value = {
                "found": True,
                "pid": 200,
                "window_id": 999,
                "is_onscreen": True,
                "bounds": {"x": 0, "y": 0, "w": 1200, "h": 900},
            }
            fake_helper.activate_app.return_value = {
                "is_frontmost": True,
                "is_onscreen": True,
                "bounds": {"x": 0, "y": 0, "w": 1200, "h": 900},
            }

            sent_calls: list[dict[str, object]] = []
            fake_notifier = MagicMock()

            def _fake_send(title: str, body: str, **kwargs: object) -> list[ChannelDeliveryResult]:
                sent_calls.append({"title": title, "body": body, "kwargs": kwargs})
                return [ChannelDeliveryResult(channel="macos", ok=True, detail="mock")]

            fake_notifier.send.side_effect = _fake_send

            scanner = StallScanner(cfg, helper=fake_helper, notifier=fake_notifier)
            scan_res = [
                _make_vacancy("低级兽诀", "迟钝", is_vacant=True, occupied=4, prices=[4365, 6060]),
                _make_vacancy("低级兽诀", "魔之心", is_vacant=False, occupied=8, prices=[4200], page=(1, 4)),
            ]
            ready_diag = ScreenDiagnosis(state=ScreenState.STALL_READY)

            with (
                patch.object(scanner, "_recover_to_stall_ready", return_value=(True, ready_diag, "", "")),
                patch.object(scanner, "_scan_category", return_value=(scan_res, [])),
            ):
                outcome = scanner.run_scan()

            self.assertEqual(outcome.status, "ok")
            self.assertEqual(len(outcome.sellable_matches), 1)
            self.assertEqual(outcome.sellable_matches[0].item_name, "迟钝")
            self.assertEqual(outcome.sellable_matches[0].holders_summary(), "1速女儿×2、4速花果×1")

            # Verify persisted state/latest.json
            saved = json.loads(cfg.latest_state_path.read_text(encoding="utf-8"))
            self.assertEqual(saved["sellable_match_count"], 1)
            self.assertEqual(saved["sellable_matches"][0]["item_name"], "迟钝")
            self.assertEqual(saved["sellable_matches"][0]["total_owned"], 3)
            self.assertEqual(len(saved["sellable_matches"][0]["holders"]), 2)

            # Verify notification payload
            self.assertEqual(len(sent_calls), 1)
            self.assertIn("梦幻摆摊可卖提醒：1项有货可卖", str(sent_calls[0]["title"]))
            self.assertIn("🔥【可出货提醒】", str(sent_calls[0]["body"]))
            self.assertIn("1速女儿×2、4速花果×1", str(sent_calls[0]["body"]))

            # Now test notify_only_when_inventory_matches=True when inventory has NO matching vacant item
            inv_store.clear(1)
            inv_store.clear(4)
            cfg.scan.notify_only_when_inventory_matches = True
            sent_calls.clear()
            with (
                patch.object(scanner, "_recover_to_stall_ready", return_value=(True, ready_diag, "", "")),
                patch.object(scanner, "_scan_category", return_value=(scan_res, [])),
            ):
                outcome2 = scanner.run_scan()
            self.assertEqual(outcome2.status, "ok")
            self.assertEqual(len(outcome2.sellable_matches), 0)
            self.assertEqual(len(sent_calls), 0)


class TestParserHelpersUnit(unittest.TestCase):
    """Tests OCR fuzzy matching, confusion correction, 法宝碎片 exclusion, and quantity parsing."""

    def test_shoujue_ocr_confusion_and_fuzzy_matching(self) -> None:
        cands1, _ = match_shoujue_ocr([{"text": "偷袋"}], [])
        self.assertEqual(cands1[0]["item_name"], "偷袭")
        self.assertGreaterEqual(cands1[0]["confidence"], 0.90)

        cands2, _ = match_shoujue_ocr([{"text": "国法"}], [])
        self.assertEqual(cands2[0]["item_name"], "固法")
        self.assertGreaterEqual(cands2[0]["confidence"], 0.90)

        cands3, _ = match_shoujue_ocr([{"text": "法术"}, {"text": "波动"}], [])
        self.assertEqual(cands3[0]["item_name"], "法术波动")
        self.assertGreaterEqual(cands3[0]["confidence"], 0.95)

    def test_fabao_ocr_and_suipian_rejection(self) -> None:
        cands, _, is_sp = match_fabao_ocr([{"text": "法宝碎片"}], [])
        self.assertTrue(is_sp)
        self.assertEqual(cands, [])

        cands2, _, is_sp2 = match_fabao_ocr([{"text": "清心咒"}], [])
        self.assertFalse(is_sp2)
        self.assertEqual(cands2[0]["item_name"], "清心咒·精华")

    def test_parse_stack_quantity_prefers_anchored_upright_ocr(self) -> None:
        # Even if primary flipped 9 -> 6, anchored alt 'QTY 9' wins!
        val, _ = _parse_stack_quantity([{"text": "QTY 9"}], [{"text": "6"}])
        self.assertEqual(val, 9)

        val2, _ = _parse_stack_quantity([{"text": "QTY10"}], [{"text": "1-0"}])
        self.assertEqual(val2, 10)

        val3, _ = _parse_stack_quantity([{"text": "QTY"}, {"text": "155"}], [])
        self.assertEqual(val3, 155)

        val4, _ = _parse_stack_quantity([{"text": "QTY 18|"}], [])
        self.assertEqual(val4, 18)

        val_none, _ = _parse_stack_quantity([{"text": "QTY"}], [])
        self.assertIsNone(val_none)


class TestRealFixtureScreenshotParsing(unittest.TestCase):
    """End-to-end tests against real 《梦幻西游》 warehouse screenshots using Swift helper."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.config = MonitorConfig(base_dir=_TOOLS_ROOT)
        cls.parser = InventoryScreenshotParser(cls.config)

    def test_shoujue_full_window_fixture_17_of_17_exact(self) -> None:
        self.assertTrue(SHOUJUE_SAMPLE.exists(), f"Missing fixture: {SHOUJUE_SAMPLE}")
        res = self.parser.parse(SHOUJUE_SAMPLE, category_hint="auto", include_bag=False)

        self.assertTrue(res["ok"])
        self.assertEqual(res["layout_mode"], "full_window")
        self.assertEqual(res["detected_category"], "低级兽诀")
        self.assertEqual(res["warehouse_tab_text"], "兽·决")
        self.assertEqual(res["pagination_text"], "5/19")
        self.assertEqual(res["stats"]["total_cells_scanned"], 25)
        self.assertEqual(res["stats"]["occupied_cells"], 17)
        self.assertEqual(res["stats"]["matched_cells"], 17)
        self.assertEqual(res["stats"]["unrecognized_cells"], 0)

        got_counts = {s["item_name"]: s["quantity"] for s in res["summary"]}
        self.assertEqual(got_counts, EXPECTED_SHOUJUE_COUNTS)

        # Every occupied cell includes a PNG base64 thumbnail
        for cell in res["cells"]:
            self.assertTrue(cell["crop_data_url"].startswith("data:image/png;base64,"))

    def test_shoujue_cropped_5x5_grid_and_include_bag_filtering(self) -> None:
        # 1. Cropped 5x5 grid screenshot (no window frame, no tab pill)
        with tempfile.TemporaryDirectory() as td:
            crop5 = Path(td) / "crop_5x5.jpg"
            subprocess.run(
                [
                    "sips",
                    "--cropOffset",
                    "420",
                    "220",
                    "-c",
                    "720",
                    "720",
                    str(SHOUJUE_SAMPLE),
                    "--out",
                    str(crop5),
                ],
                check=True,
                capture_output=True,
            )
            res_crop = self.parser.parse(crop5, category_hint="auto", include_thumbnails=False)
            self.assertEqual(res_crop["layout_mode"], "cropped_grid")
            self.assertEqual(res_crop["detected_category"], "低级兽诀")
            self.assertEqual(res_crop["stats"]["matched_cells"], 17)
            got_counts = {s["item_name"]: s["quantity"] for s in res_crop["summary"]}
            self.assertEqual(got_counts, EXPECTED_SHOUJUE_COUNTS)

        # 2. --include-bag filters out all 24 unrelated bag items cleanly
        res_bag = self.parser.parse(SHOUJUE_SAMPLE, include_bag=True, include_thumbnails=False)
        self.assertEqual(res_bag["stats"]["total_cells_scanned"], 50)
        self.assertEqual(res_bag["stats"]["matched_cells"], 17)
        self.assertEqual(res_bag["stats"]["unrecognized_cells"], 0)
        bag_summary = {s["item_name"]: s["quantity"] for s in res_bag["summary"]}
        self.assertEqual(bag_summary, EXPECTED_SHOUJUE_COUNTS)

    def test_neidan_full_window_and_cropped_20_of_20_exact(self) -> None:
        self.assertTrue(NEIDAN_SAMPLE.exists(), f"Missing fixture: {NEIDAN_SAMPLE}")
        res = self.parser.parse(NEIDAN_SAMPLE, category_hint="auto", include_thumbnails=True)

        self.assertTrue(res["ok"])
        self.assertEqual(res["layout_mode"], "full_window")
        self.assertEqual(res["detected_category"], "低级内丹")
        self.assertEqual(res["warehouse_tab_text"], "内·丹")
        self.assertEqual(res["pagination_text"], "6/19")
        self.assertEqual(res["stats"]["total_cells_scanned"], 25)
        self.assertEqual(res["stats"]["occupied_cells"], 21)
        self.assertEqual(res["stats"]["matched_cells"], 20)
        self.assertEqual(res["stats"]["low_confidence_cells"], 0)
        self.assertEqual(res["stats"]["unrecognized_cells"], 0)
        self.assertEqual(res["stats"]["ignored_cells"], 1)

        # Verify every single one of the 20 低级内丹 cells matches exact ground truth!
        by_rc = {(c["row"], c["col"]): c for c in res["cells"]}
        for r, row_names in enumerate(EXPECTED_NEIDAN_GRID):
            for col, exp_name in enumerate(row_names):
                cell = by_rc[(r, col)]
                self.assertEqual(cell["status"], "matched", f"cell ({r},{col}) expected {exp_name}")
                self.assertEqual(cell["item_name"], exp_name, f"cell ({r},{col}) mismatch")
                self.assertEqual(cell["quantity"], 1)
                self.assertGreaterEqual(cell["confidence"], 0.75)
                self.assertGreaterEqual(len(cell["candidates"]), 3)
                self.assertTrue(cell["crop_data_url"].startswith("data:image/png;base64,"))

        got_counts = {s["item_name"]: s["quantity"] for s in res["summary"]}
        self.assertEqual(got_counts, EXPECTED_NEIDAN_COUNTS)

        # Row 4 col 0 (1-indexed row 5 col 1, stacked '10') MUST be cleanly rejected as ignored_non_target!
        r4c0 = by_rc[(4, 0)]
        self.assertEqual(r4c0["status"], "ignored_non_target")
        self.assertEqual(r4c0["raw_quantity_text"], "10")
        self.assertIsNone(r4c0["item_name"])

        # Cropped 5x5 grid from neidan fixture also achieves 20/20 + 1 ignored
        with tempfile.TemporaryDirectory() as td:
            crop5 = Path(td) / "neidan_5x5.jpg"
            subprocess.run(
                [
                    "sips",
                    "--cropOffset",
                    "420",
                    "220",
                    "-c",
                    "720",
                    "720",
                    str(NEIDAN_SAMPLE),
                    "--out",
                    str(crop5),
                ],
                check=True,
                capture_output=True,
            )
            res_crop = self.parser.parse(crop5, category_hint="auto", include_thumbnails=False)
            self.assertEqual(res_crop["layout_mode"], "cropped_grid")
            self.assertEqual(res_crop["detected_category"], "低级内丹")
            self.assertEqual(res_crop["stats"]["matched_cells"], 20)
            self.assertEqual(res_crop["stats"]["ignored_cells"], 1)
            self.assertEqual({s["item_name"]: s["quantity"] for s in res_crop["summary"]}, EXPECTED_NEIDAN_COUNTS)

    def test_fabao_official_template_matching_and_stack_quantity(self) -> None:
        from stall_monitor.helper_client import HelperClient
        from stall_monitor.inventory_parser import load_templates_for_category

        self.assertTrue(FABAO_LIST_SAMPLE.exists(), f"Missing fixture: {FABAO_LIST_SAMPLE}")
        fabao_tmpls = load_templates_for_category(
            "法宝",
            icon_templates_dir=self.config.icon_templates_dir,
            custom_templates_dir=self.config.custom_templates_dir,
        )
        self.assertEqual(len(fabao_tmpls), 34)

        with HelperClient(self.config.helper_binary) as helper:
            res = helper.parse_inventory_cells(
                FABAO_LIST_SAMPLE,
                [
                    {"id": "slot0_qty1", "x": 0.312, "y": 0.310, "w": 0.064, "h": 0.089},
                    {"id": "slot5_qty11", "x": 0.590, "y": 0.558, "w": 0.064, "h": 0.089},
                ],
                templates=fabao_tmpls,
                match_mode="fabao_icon",
                run_qty_ocr=True,
                qty_subrect={"x": 0.38, "y": 0.62, "w": 0.60, "h": 0.38},
                include_thumbnails=False,
            )

        by_id = {c["id"]: c for c in res["cells"]}
        s0 = by_id["slot0_qty1"]
        self.assertEqual(s0["template_matches"][0]["item_name"], "清心咒·精华")
        self.assertGreaterEqual(s0["template_matches"][0]["confidence"], 0.80)
        q0, _ = _parse_stack_quantity(s0.get("qty_ocr_alt"), s0.get("qty_ocr"))
        self.assertEqual(q0, 1)

        s5 = by_id["slot5_qty11"]
        self.assertEqual(s5["template_matches"][0]["item_name"], "清心咒·精华")
        self.assertGreaterEqual(s5["template_matches"][0]["confidence"], 0.80)
        q5, _ = _parse_stack_quantity(s5.get("qty_ocr_alt"), s5.get("qty_ocr"))
        self.assertEqual(q5, 11)

    def test_custom_template_learning_workflow_from_scratch(self) -> None:
        """Verify learn-template enables immediate recognition even without official templates."""
        with tempfile.TemporaryDirectory() as td:
            temp_base = Path(td)
            cfg = MonitorConfig(base_dir=temp_base)
            (temp_base / "bin").mkdir(parents=True, exist_ok=True)
            (temp_base / "bin" / "mhxy_helper").symlink_to(_TOOLS_ROOT / "bin" / "mhxy_helper")
            # Intentionally empty assets/icon_templates to test pure user-learned custom templates
            (temp_base / "assets" / "icon_templates").mkdir(parents=True, exist_ok=True)

            parser = InventoryScreenshotParser(cfg)
            res = parser.parse(NEIDAN_SAMPLE, category_hint="auto", include_thumbnails=True)
            r0c0 = next(c for c in res["cells"] if c["row"] == 0 and c["col"] == 0)
            self.assertEqual(r0c0["status"], "unrecognized")

            crop_file = temp_base / "learned_xunmin.png"
            crop_file.write_bytes(base64.b64decode(r0c0["crop_data_url"].split(",", 1)[1]))

            tmpl_store = CustomTemplateStore(cfg.custom_templates_dir)
            learn_res = tmpl_store.learn_template("低级内丹", "迅敏", crop_file)
            self.assertTrue(learn_res["ok"])
            self.assertEqual(learn_res["template_count"], 1)

            res2 = parser.parse(NEIDAN_SAMPLE, category_hint="auto", include_thumbnails=False)
            for col in (0, 1, 2):
                cell = next(c for c in res2["cells"] if c["row"] == 0 and c["col"] == col)
                self.assertEqual(cell["item_name"], "迅敏")
                self.assertEqual(cell["status"], "matched")
                self.assertGreaterEqual(cell["confidence"], 0.90)


class TestInventoryCLI(unittest.TestCase):
    """End-to-end tests for all `stall-monitor inventory ...` CLI subcommands."""

    def _run_cli(self, argv: list[str]) -> tuple[int, dict[str, object]]:
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main(argv)
        data = json.loads(buf.getvalue())
        return rc, data

    def test_cli_full_crud_and_catalog_flow(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            cfg_file = Path(td) / "config.json"
            cfg_file.write_text(json.dumps({"base_dir": td}), encoding="utf-8")

            rc, cat = self._run_cli(["inventory", "catalog", "--config", str(cfg_file)])
            self.assertEqual(rc, 0)
            self.assertEqual(cat["total_items"], 102)

            rc, inv0 = self._run_cli(["inventory", "get", "--config", str(cfg_file)])
            self.assertEqual(rc, 0)
            self.assertEqual(inv0["total_items"], 0)

            items_file = Path(td) / "items.json"
            items_file.write_text(
                json.dumps(
                    [
                        {"category": "低级兽诀", "item_name": "偷袭", "quantity": 2},
                        {"category": "法宝", "item_name": "清心咒·精华", "quantity": 3},
                    ],
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            rc, inv1 = self._run_cli(
                [
                    "inventory",
                    "apply",
                    "--config",
                    str(cfg_file),
                    "--slot",
                    "2",
                    "--mode",
                    "merge",
                    "--items-json",
                    str(items_file),
                ]
            )
            self.assertEqual(rc, 0)
            self.assertEqual(inv1["total_items"], 5)

            rc, inv2 = self._run_cli(
                [
                    "inventory",
                    "adjust",
                    "--config",
                    str(cfg_file),
                    "--slot",
                    "2",
                    "--category",
                    "低级兽诀",
                    "--item",
                    "偷袭",
                    "--delta",
                    "-1",
                ]
            )
            self.assertEqual(rc, 0)
            self.assertEqual(inv2["total_items"], 4)

            rc, inv3 = self._run_cli(
                [
                    "inventory",
                    "clear",
                    "--config",
                    str(cfg_file),
                    "--slot",
                    "2",
                    "--category",
                    "法宝",
                ]
            )
            self.assertEqual(rc, 0)
            self.assertEqual(inv3["total_items"], 1)


if __name__ == "__main__":
    unittest.main()
