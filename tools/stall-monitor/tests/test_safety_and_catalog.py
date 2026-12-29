"""Unit tests for the click safety fence (`geometry.py`) and canonical catalog (`catalog.py`)."""

from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock

_TOOLS_ROOT = Path(__file__).resolve().parents[1]
_SRC_DIR = str(_TOOLS_ROOT / "src")
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

from stall_monitor.catalog import (
    ALL_LEFT_CATEGORIES,
    DEFAULT_EXCLUDE_ITEMS,
    FABAO_JINGHUA_ITEMS,
    LOW_NEIDAN_ITEMS,
    LOW_SHOUJUE_ITEMS,
    all_canonical_catalog,
    get_category_display_name,
    match_left_category,
    match_subcategory_item,
    normalize_category_key,
    resolve_target_items,
    total_canonical_items,
)
from stall_monitor.config import MonitorConfig
from stall_monitor.geometry import (
    DRAG_LEFT_DOWN,
    DRAG_LEFT_NUDGE_DOWN,
    DRAG_LEFT_NUDGE_UP,
    DRAG_LEFT_UP,
    DRAG_SUB_DOWN,
    DRAG_SUB_UP,
    FORBIDDEN_ZONES,
    POINT_BENFU_TAB,
    POINT_BUY_TAB,
    POINT_HUD_SHANGCHENG,
    POINT_RIGHT_BAITAN_TAB,
    POINT_SAFE_BACKDROP,
    REF_HEIGHT,
    REF_WIDTH,
    SafetyViolationError,
    WindowBounds,
    assert_safe_dismiss_point,
    assert_safe_drag,
    assert_safe_point,
    norm_to_screen,
)
from stall_monitor.helper_client import HelperClient
from stall_monitor.scanner import StallScanner


class TestSafetyFence(unittest.TestCase):
    """Proves every forbidden UI zone triggers SafetyViolationError before any click/drag."""

    def setUp(self) -> None:
        self.bounds = WindowBounds(x=0.0, y=40.0, w=1194.0, h=866.0)

    def test_all_required_forbidden_zones_are_defined(self) -> None:
        required_zones = {
            "macos_titlebar",
            "sell_tab",
            "publicity_tab",
            "gold_plus",
            "follow_button",
            "buy_button",
            "right_shanghui_tab",
            "right_shangcheng_tab",
            "right_chongzhi_tab",
            "dialog_close_x",
        }
        self.assertTrue(
            required_zones.issubset(set(FORBIDDEN_ZONES.keys())),
            f"Missing forbidden zones: {required_zones - set(FORBIDDEN_ZONES.keys())}",
        )

    def test_every_forbidden_zone_center_raises_safety_violation(self) -> None:
        for zone_name, rect in FORBIDDEN_ZONES.items():
            with self.subTest(zone=zone_name):
                with self.assertRaises(SafetyViolationError) as ctx:
                    assert_safe_point(rect.cx, rect.cy, context=f"test_{zone_name}")
                self.assertEqual(ctx.exception.zone_name, zone_name)

                with self.assertRaises(SafetyViolationError) as ctx2:
                    norm_to_screen(self.bounds, rect.cx, rect.cy, context=f"screen_{zone_name}")
                self.assertEqual(ctx2.exception.zone_name, zone_name)

    def test_real_pixel_danger_buttons_blocked(self) -> None:
        """Verify calibrated 2388x1732 pixel positions of dangerous buttons are blocked."""
        danger_px_points = {
            "购买": (1870, 1455, "buy_button"),
            "关注": (1490, 1455, "follow_button"),
            "我要出售": (850, 422, "sell_tab"),
            "公示物品": (1200, 422, "publicity_tab"),
            "充值": (2155, 1170, "right_chongzhi_tab"),
            "商会右标签": (2155, 580, "right_shanghui_tab"),
            "商城右标签": (2155, 990, "right_shangcheng_tab"),
            "金币加号": (775, 1425, "gold_plus"),
            "关闭叉号": (2072, 306, "dialog_close_x"),
            "顶部红绿灯标题栏": (40, 34, "macos_titlebar"),
        }
        for label, (px, py, expected_zone) in danger_px_points.items():
            nx, ny = px / REF_WIDTH, py / REF_HEIGHT
            with self.subTest(button=label):
                with self.assertRaises(SafetyViolationError) as ctx:
                    assert_safe_point(nx, ny, context=label)
                self.assertEqual(ctx.exception.zone_name, expected_zone)

    def test_out_of_bounds_points_blocked(self) -> None:
        for pt in ((-0.01, 0.5), (1.01, 0.5), (0.5, -0.05), (0.5, 1.05)):
            with self.subTest(point=pt):
                with self.assertRaises(SafetyViolationError) as ctx:
                    assert_safe_point(pt[0], pt[1])
                self.assertEqual(ctx.exception.zone_name, "out_of_window_bounds")

    def test_safe_click_and_safe_drag_block_before_invoking_helper(self) -> None:
        client = HelperClient("/nonexistent/mhxy_helper")
        client.click = MagicMock()  # type: ignore[method-assign]
        client.drag = MagicMock()  # type: ignore[method-assign]

        buy_rect = FORBIDDEN_ZONES["buy_button"]
        with self.assertRaises(SafetyViolationError):
            client.safe_click(self.bounds, buy_rect.cx, buy_rect.cy, context="buy_attempt")
        client.click.assert_not_called()

        # Drag ending inside buy_button
        with self.assertRaises(SafetyViolationError):
            client.safe_drag(self.bounds, 0.5, 0.5, buy_rect.cx, buy_rect.cy, context="drag_to_buy")
        client.drag.assert_not_called()

        # Drag whose midpoint passes through sell_tab
        sell_rect = FORBIDDEN_ZONES["sell_tab"]
        with self.assertRaises(SafetyViolationError):
            assert_safe_drag(sell_rect.cx, sell_rect.cy - 0.08, sell_rect.cx, sell_rect.cy + 0.08)

    def test_builtin_navigation_points_and_drags_are_safe(self) -> None:
        for name, pt in (
            ("POINT_BUY_TAB", POINT_BUY_TAB),
            ("POINT_BENFU_TAB", POINT_BENFU_TAB),
            ("POINT_RIGHT_BAITAN_TAB", POINT_RIGHT_BAITAN_TAB),
            ("POINT_HUD_SHANGCHENG", POINT_HUD_SHANGCHENG),
            ("POINT_SAFE_BACKDROP", POINT_SAFE_BACKDROP),
        ):
            with self.subTest(point=name):
                sx, sy = norm_to_screen(self.bounds, pt.x, pt.y, context=name)
                self.assertGreaterEqual(sx, self.bounds.x)
                self.assertLessEqual(sx, self.bounds.x + self.bounds.w)
                self.assertGreaterEqual(sy, self.bounds.y)
                self.assertLessEqual(sy, self.bounds.y + self.bounds.h)

        for name, vec in (
            ("DRAG_LEFT_DOWN", DRAG_LEFT_DOWN),
            ("DRAG_LEFT_UP", DRAG_LEFT_UP),
            ("DRAG_LEFT_NUDGE_DOWN", DRAG_LEFT_NUDGE_DOWN),
            ("DRAG_LEFT_NUDGE_UP", DRAG_LEFT_NUDGE_UP),
            ("DRAG_SUB_DOWN", DRAG_SUB_DOWN),
            ("DRAG_SUB_UP", DRAG_SUB_UP),
        ):
            with self.subTest(drag=name):
                assert_safe_drag(vec.start.x, vec.start.y, vec.end.x, vec.end.y, context=name)

    def test_dismiss_safety_guard_blocks_titlebar_and_out_of_bounds(self) -> None:
        with self.assertRaises(SafetyViolationError) as ctx:
            assert_safe_dismiss_point(0.5, 0.02, context="titlebar_dismiss")
        self.assertEqual(ctx.exception.zone_name, "macos_titlebar")

        with self.assertRaises(SafetyViolationError) as ctx2:
            assert_safe_dismiss_point(1.05, 0.5, context="oob_dismiss")
        self.assertEqual(ctx2.exception.zone_name, "out_of_window_bounds")

        # Valid content-area popup close button is allowed for dismiss path
        assert_safe_dismiss_point(0.869, 0.179, context="popup_close_x")


class TestCanonicalCatalog(unittest.TestCase):
    """Proves exact 102-item canonical catalog, default exclusions, aliases, and filters."""

    def test_exact_canonical_counts_and_no_duplicates(self) -> None:
        self.assertEqual(len(LOW_SHOUJUE_ITEMS), 45)
        self.assertEqual(len(LOW_NEIDAN_ITEMS), 23)
        self.assertEqual(len(FABAO_JINGHUA_ITEMS), 34)
        self.assertEqual(total_canonical_items(), 102)

        # Uniqueness within each category
        self.assertEqual(len(set(LOW_SHOUJUE_ITEMS)), 45)
        self.assertEqual(len(set(LOW_NEIDAN_ITEMS)), 23)
        self.assertEqual(len(set(FABAO_JINGHUA_ITEMS)), 34)

        # Boundary items verified in #7
        self.assertEqual(LOW_SHOUJUE_ITEMS[0], "必杀")
        self.assertEqual(LOW_SHOUJUE_ITEMS[-1], "协防")
        self.assertIn("迟钝", LOW_SHOUJUE_ITEMS)
        self.assertIn("魔之心", LOW_SHOUJUE_ITEMS)

        self.assertEqual(LOW_NEIDAN_ITEMS[0], "迅敏")
        self.assertEqual(LOW_NEIDAN_ITEMS[-1], "了然")
        self.assertIn("愤恨", LOW_NEIDAN_ITEMS)

        self.assertEqual(FABAO_JINGHUA_ITEMS[0], "碧玉葫芦·精华")
        self.assertEqual(FABAO_JINGHUA_ITEMS[-1], "清心咒·精华")
        self.assertTrue(all(it.endswith("·精华") for it in FABAO_JINGHUA_ITEMS))
        self.assertNotIn("法宝碎片", FABAO_JINGHUA_ITEMS)
        self.assertIn("法宝碎片", DEFAULT_EXCLUDE_ITEMS)

        # All 23 left categories verified in #7
        self.assertEqual(len(ALL_LEFT_CATEGORIES), 23)
        self.assertEqual(ALL_LEFT_CATEGORIES[0], "关注")
        self.assertEqual(ALL_LEFT_CATEGORIES[9], "低级兽诀")
        self.assertEqual(ALL_LEFT_CATEGORIES[17], "法宝")
        self.assertEqual(ALL_LEFT_CATEGORIES[21], "低级内丹")

    def test_default_resolve_returns_all_102_excluding_fabao_suipian(self) -> None:
        resolved = resolve_target_items()
        self.assertEqual(list(resolved.keys()), ["低级兽诀", "低级内丹", "法宝"])
        self.assertEqual(len(resolved["低级兽诀"]), 45)
        self.assertEqual(len(resolved["低级内丹"]), 23)
        self.assertEqual(len(resolved["法宝"]), 34)
        self.assertEqual(sum(len(v) for v in resolved.values()), 102)
        self.assertNotIn("法宝碎片", resolved["法宝"])

        # Canonical catalog mapping matches
        canon = all_canonical_catalog()
        self.assertEqual(sum(len(v) for v in canon.values()), 102)

    def test_category_aliases_and_display_names(self) -> None:
        self.assertEqual(normalize_category_key("低级兽决"), "低级兽诀")
        self.assertEqual(normalize_category_key("法宝精华"), "法宝")
        self.assertEqual(normalize_category_key("neidan"), "低级内丹")
        self.assertEqual(get_category_display_name("法宝"), "法宝精华")
        self.assertEqual(get_category_display_name("低级兽诀"), "低级兽诀")
        with self.assertRaises(ValueError):
            normalize_category_key("不存在的分类")

    def test_allowlist_and_blocklist_filtering(self) -> None:
        # Allowlist supporting both full name and 法宝精华 base name
        allow = resolve_target_items(
            enabled_categories=["低级兽决", "法宝精华", "低级内丹"],
            include_items=["迟钝", "愤恨", "清心咒"],
        )
        self.assertEqual(
            allow,
            {
                "低级兽诀": ["迟钝"],
                "法宝": ["清心咒·精华"],
                "低级内丹": ["愤恨"],
            },
        )

        # Blocklist removes excluded items (even when also listed in allowlist)
        blocked = resolve_target_items(
            enabled_categories=["低级兽诀", "法宝"],
            include_items=["迟钝", "魔之心", "清心咒·精华", "飞剑·精华"],
            exclude_items=["法宝碎片", "魔之心", "飞剑"],
        )
        self.assertEqual(
            blocked,
            {
                "低级兽诀": ["迟钝"],
                "法宝": ["清心咒·精华"],
            },
        )

    def test_ocr_category_and_subcategory_matching(self) -> None:
        self.assertEqual(match_left_category("低级兽诀 >"), "低级兽诀")
        self.assertEqual(match_left_category("低级兽决>"), "低级兽诀")
        self.assertEqual(match_left_category("法宝 >"), "法宝")
        self.assertEqual(match_subcategory_item("清心咒•精华", "法宝"), "清心咒·精华")
        self.assertEqual(match_subcategory_item("清心咒", "法宝"), "清心咒·精华")
        self.assertEqual(match_subcategory_item("法宝碎片", "法宝", include_non_targets=True), "法宝碎片")
        self.assertIsNone(match_subcategory_item("法宝碎片", "法宝", include_non_targets=False))


class TestFocusSafetyGuards(unittest.TestCase):
    """Proves StallScanner never clicks into another app when MHXY fails to activate or loses focus."""

    def test_aborts_with_zero_clicks_when_activate_not_frontmost(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            cfg = MonitorConfig(base_dir=Path(tmpdir))
            cfg.window.activate_wait_ms = 0

            helper = MagicMock()
            helper.session_state.return_value = {
                "screen_locked": False,
                "screen_recording": True,
                "accessibility": True,
                "frontmost_pid": 493,
                "frontmost_name": "WeChat",
            }
            helper.find_window.return_value = {
                "found": True,
                "pid": 10517,
                "window_id": 37421,
                "bounds": {"x": 0.0, "y": 40.0, "w": 1194.0, "h": 866.0},
                "is_onscreen": True,
                "is_minimized": False,
                "scale": 2.0,
            }
            # Simulate cooperative activation refusal: window onscreen, but NOT frontmost!
            helper.activate_app.return_value = {
                "is_frontmost": False,
                "is_onscreen": True,
                "bounds": {"x": 0.0, "y": 40.0, "w": 1194.0, "h": 866.0},
            }

            scanner = StallScanner(cfg, helper=helper)
            outcome = scanner.run_scan(max_items_per_category=1, no_notify=True)

            self.assertEqual(outcome.status, "error")
            self.assertEqual(outcome.error_code, "window_not_frontmost")
            self.assertEqual(helper.activate_app.call_count, 2)
            helper.safe_click.assert_not_called()
            helper.click.assert_not_called()
            helper.safe_drag.assert_not_called()
            helper.drag.assert_not_called()
            helper.restore_app.assert_not_called()

    def test_aborts_mid_scan_on_focus_lost_with_zero_clicks_and_no_restore(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            cfg = MonitorConfig(base_dir=Path(tmpdir))
            cfg.window.activate_wait_ms = 0

            helper = MagicMock()
            # 1st session_state: WeChat frontmost before scan; 2nd (right before click): user switched to Safari
            helper.session_state.side_effect = [
                {
                    "screen_locked": False,
                    "screen_recording": True,
                    "accessibility": True,
                    "frontmost_pid": 493,
                    "frontmost_name": "WeChat",
                },
                {
                    "screen_locked": False,
                    "screen_recording": True,
                    "accessibility": True,
                    "frontmost_pid": 8888,
                    "frontmost_name": "Safari",
                },
            ]
            helper.find_window.return_value = {
                "found": True,
                "pid": 10517,
                "window_id": 37421,
                "bounds": {"x": 0.0, "y": 40.0, "w": 1194.0, "h": 866.0},
                "is_onscreen": True,
                "is_minimized": False,
                "scale": 2.0,
            }
            helper.activate_app.return_value = {
                "is_frontmost": True,
                "is_onscreen": True,
                "bounds": {"x": 0.0, "y": 40.0, "w": 1194.0, "h": 866.0},
            }
            # Diagnose returns MAIN_HUD so scanner tries to click POINT_HUD_SHANGCHENG
            helper.inspect_image.return_value = {
                "ok": True,
                "width": 2388,
                "height": 1732,
                "ocr": {
                    "hud_top": [{"text": "指引"}, {"text": "活动"}],
                    "hud_left": [{"text": "商城"}, {"text": "福利"}],
                    "hud_right": [{"text": "任务"}, {"text": "包裹"}],
                },
                "regions": {},
            }

            scanner = StallScanner(cfg, helper=helper)
            outcome = scanner.run_scan(max_items_per_category=1, no_notify=True)

            self.assertEqual(outcome.status, "error")
            self.assertEqual(outcome.error_code, "focus_lost")
            helper.safe_click.assert_not_called()
            helper.click.assert_not_called()
            helper.safe_drag.assert_not_called()
            # Must NOT steal focus back from Safari when user intentionally switched away!
            helper.restore_app.assert_not_called()


class TestPopupRecoveryStateMachine(unittest.TestCase):
    """Proves multi-layer benign popup dismissal, anti-stuck abort, and zero-click unsafe aborts."""

    def _make_scanner_and_helper(self, tmpdir: str) -> tuple[StallScanner, MagicMock, WindowBounds]:
        cfg = MonitorConfig(base_dir=Path(tmpdir))
        cfg.window.activate_wait_ms = 0
        cfg.scan.popup_dismiss_wait_ms = 0
        cfg.scan.jitter_ms = 0
        helper = MagicMock()
        helper.session_state.return_value = {
            "screen_locked": False,
            "screen_recording": True,
            "accessibility": True,
            "frontmost_pid": 10517,
            "frontmost_name": "梦幻西游",
        }
        bounds = WindowBounds(x=0.0, y=40.0, w=1194.0, h=866.0)
        scanner = StallScanner(cfg, helper=helper)
        scanner._expected_game_pid = 10517
        return scanner, helper, bounds

    def test_recovers_through_multi_layer_popups_to_stall_ready(self) -> None:
        from stall_monitor.detector import StallDetector

        with tempfile.TemporaryDirectory() as tmpdir:
            scanner, helper, bounds = self._make_scanner_and_helper(tmpdir)
            # Step 1: Full-screen event popup with red_x (narrow ROIs empty)
            # Step 2: Secondary promo popup with '暂不参与' text button
            # Step 3: Main HUD -> click 商城
            # Step 4: Trade modal on 商城 tab -> click 摆摊
            # Step 5: 摆摊 on 跨服 -> click 本服
            # Step 6: STALL_READY!
            helper.inspect_image.side_effect = [
                {
                    "ok": True,
                    "ocr": {},
                    "regions": {},
                    "close_buttons": [{"cx": 0.84, "cy": 0.19, "score": 0.89, "style": "red_x"}],
                },
                {"ok": True, "ocr": {}, "regions": {}, "close_buttons": []},
                {
                    "ok": True,
                    "ocr": {
                        "hud_top": [{"text": "指引"}, {"text": "活动"}],
                        "hud_left": [{"text": "商城"}, {"text": "福利"}],
                        "hud_right": [{"text": "任务"}, {"text": "包裹"}],
                    },
                    "regions": {},
                    "close_buttons": [],
                },
                {
                    "ok": True,
                    "ocr": {
                        "header_banner": [{"text": "商城"}],
                        "right_tabs": [{"text": "商会"}, {"text": "摆摊"}, {"text": "商城"}],
                    },
                    "regions": {},
                    "close_buttons": [],
                },
                {
                    "ok": True,
                    "ocr": {
                        "header_banner": [{"text": "摆摊"}],
                        "top_tabs": [{"text": "我要购买"}, {"text": "我要出售"}],
                    },
                    "regions": {
                        "benfu_bg": {"mean_r": 227.0, "mean_g": 191.0, "mean_b": 146.0},
                        "kuafu_bg": {"mean_r": 240.0, "mean_g": 219.0, "mean_b": 191.0},
                        "buy_tab_bg": {"mean_r": 231.0, "mean_g": 195.0, "mean_b": 140.0},
                        "sell_tab_bg": {"mean_r": 210.0, "mean_g": 170.0, "mean_b": 110.0},
                    },
                    "close_buttons": [],
                },
                {
                    "ok": True,
                    "ocr": {
                        "header_banner": [{"text": "摆摊"}],
                        "top_tabs": [{"text": "我要购买"}, {"text": "我要出售"}],
                    },
                    "regions": {
                        "benfu_bg": {"mean_r": 240.0, "mean_g": 219.0, "mean_b": 191.0},
                        "kuafu_bg": {"mean_r": 227.0, "mean_g": 191.0, "mean_b": 146.0},
                        "buy_tab_bg": {"mean_r": 231.0, "mean_g": 195.0, "mean_b": 140.0},
                        "sell_tab_bg": {"mean_r": 210.0, "mean_g": 170.0, "mean_b": 110.0},
                    },
                    "close_buttons": [],
                },
            ]
            helper.ocr.side_effect = [
                {
                    "ok": True,
                    "results": {"full_content": [{"text": "周年庆活动公告", "box": {"x": 0.4, "y": 0.2, "w": 0.2, "h": 0.05}}]},
                },
                {
                    "ok": True,
                    "results": {
                        "full_content": [
                            {"text": "今日福利提醒", "box": {"x": 0.4, "y": 0.3, "w": 0.2, "h": 0.05}},
                            {"text": "暂不参与", "box": {"x": 0.32, "y": 0.68, "w": 0.12, "h": 0.05}, "confidence": 0.96},
                        ]
                    },
                },
            ]

            detector = StallDetector(helper, scanner.config.scan)
            ok, diag, err_code, err_msg = scanner._recover_to_stall_ready(
                helper, detector, 123, bounds, Path(tmpdir), keep_debug=False
            )
            self.assertTrue(ok, f"Expected recovery success, got ({err_code}, {err_msg})")
            self.assertEqual(diag.state.value, "stall_ready")
            # 2 dismiss clicks (red_x + 暂不参与) + 3 navigation clicks (商城 -> 摆摊 -> 本服)
            self.assertEqual(helper.safe_click_dismiss.call_count, 2)
            self.assertEqual(helper.safe_click.call_count, 3)

    def test_verification_popup_aborts_immediately_with_zero_clicks(self) -> None:
        from stall_monitor.detector import StallDetector

        with tempfile.TemporaryDirectory() as tmpdir:
            scanner, helper, bounds = self._make_scanner_and_helper(tmpdir)
            helper.inspect_image.return_value = {
                "ok": True,
                "ocr": {},
                "regions": {},
                "close_buttons": [{"cx": 0.80, "cy": 0.22, "score": 0.92, "style": "red_x"}],
            }
            helper.ocr.return_value = {
                "ok": True,
                "results": {
                    "full_content": [
                        {"text": "安全验证", "box": {"x": 0.42, "y": 0.25, "w": 0.16, "h": 0.05}},
                        {"text": "请依次点击下方文字完成验证", "box": {"x": 0.30, "y": 0.35, "w": 0.40, "h": 0.05}},
                        {"text": "关闭", "box": {"x": 0.78, "y": 0.20, "w": 0.05, "h": 0.05}},
                    ]
                },
            }

            detector = StallDetector(helper, scanner.config.scan)
            ok, diag, err_code, err_msg = scanner._recover_to_stall_ready(
                helper, detector, 123, bounds, Path(tmpdir), keep_debug=False
            )
            self.assertFalse(ok)
            self.assertEqual(err_code, "unsafe_verification")
            self.assertIn("验证", err_msg)
            self.assertEqual(diag.state.value, "unsafe_verification")
            helper.safe_click_dismiss.assert_not_called()
            helper.safe_click.assert_not_called()

    def test_stuck_popup_rotates_targets_then_aborts_safely(self) -> None:
        from stall_monitor.detector import StallDetector

        with tempfile.TemporaryDirectory() as tmpdir:
            scanner, helper, bounds = self._make_scanner_and_helper(tmpdir)
            # Same popup stays unchanged on screen even after clicking both candidates
            helper.inspect_image.return_value = {
                "ok": True,
                "ocr": {},
                "regions": {},
                "close_buttons": [{"cx": 0.84, "cy": 0.20, "score": 0.88, "style": "red_x"}],
            }
            helper.ocr.return_value = {
                "ok": True,
                "results": {
                    "full_content": [
                        {"text": "未知活动弹窗", "box": {"x": 0.4, "y": 0.3, "w": 0.2, "h": 0.05}},
                        {"text": "关闭", "box": {"x": 0.45, "y": 0.75, "w": 0.10, "h": 0.05}, "confidence": 0.95},
                    ]
                },
            }

            detector = StallDetector(helper, scanner.config.scan)
            ok, _diag, err_code, err_msg = scanner._recover_to_stall_ready(
                helper, detector, 123, bounds, Path(tmpdir), keep_debug=False
            )
            self.assertFalse(ok)
            self.assertEqual(err_code, "unrecognized_screen")
            self.assertIn("界面无变化", err_msg)
            # Tried both distinct targets once ('关闭' and 'red_x'), then aborted without looping
            self.assertEqual(helper.safe_click_dismiss.call_count, 2)

    def test_recovers_bright_x_and_shangcheng_with_modal_red_x_to_baitan(self) -> None:
        from stall_monitor.detector import StallDetector

        with tempfile.TemporaryDirectory() as tmpdir:
            scanner, helper, bounds = self._make_scanner_and_helper(tmpdir)
            # Step 1: X9-style splash popup with bright_x
            # Step 2: Main HUD -> click 商城
            # Step 3: 商城 modal where right_tabs OCR is empty, recognized via banner:商城 + modal red_x
            # Step 4: STALL_READY after clicking POINT_RIGHT_BAITAN_TAB!
            helper.inspect_image.side_effect = [
                {
                    "ok": True,
                    "ocr": {},
                    "regions": {},
                    "close_buttons": [{"cx": 0.844, "cy": 0.221, "score": 0.88, "style": "bright_x"}],
                },
                {
                    "ok": True,
                    "ocr": {
                        "hud_top": [{"text": "指引"}, {"text": "活动"}],
                        "hud_left": [{"text": "商城"}, {"text": "福利"}],
                        "hud_right": [{"text": "任务"}, {"text": "包裹"}],
                    },
                    "regions": {},
                    "close_buttons": [],
                },
                {
                    "ok": True,
                    "ocr": {"header_banner": [{"text": "•商城•（3"}]},
                    "regions": {
                        "benfu_bg": {"mean_r": 228.0, "mean_g": 175.0, "mean_b": 84.0},
                        "kuafu_bg": {"mean_r": 95.0, "mean_g": 87.0, "mean_b": 68.0},
                        "buy_tab_bg": {"mean_r": 193.0, "mean_g": 202.0, "mean_b": 148.0},
                        "sell_tab_bg": {"mean_r": 218.0, "mean_g": 191.0, "mean_b": 158.0},
                    },
                    "close_buttons": [{"cx": 0.869, "cy": 0.179, "score": 0.90, "style": "red_x"}],
                },
                {
                    "ok": True,
                    "ocr": {
                        "header_banner": [{"text": "摆摊"}],
                        "top_tabs": [{"text": "我要购买"}, {"text": "我要出售"}],
                    },
                    "regions": {
                        "benfu_bg": {"mean_r": 240.0, "mean_g": 219.0, "mean_b": 191.0},
                        "kuafu_bg": {"mean_r": 227.0, "mean_g": 191.0, "mean_b": 146.0},
                        "buy_tab_bg": {"mean_r": 231.0, "mean_g": 195.0, "mean_b": 140.0},
                        "sell_tab_bg": {"mean_r": 210.0, "mean_g": 170.0, "mean_b": 110.0},
                    },
                    "close_buttons": [{"cx": 0.869, "cy": 0.179, "score": 0.85, "style": "red_x"}],
                },
            ]
            helper.ocr.side_effect = [
                {"ok": True, "results": {"full_content": [{"text": "X9联赛"}]}},
                {"ok": True, "results": {"full_content": [{"text": "• 商城•"}, {"text": "银钥匙"}]}},
            ]

            detector = StallDetector(helper, scanner.config.scan)
            ok, diag, err_code, err_msg = scanner._recover_to_stall_ready(
                helper, detector, 123, bounds, Path(tmpdir), keep_debug=False
            )
            self.assertTrue(ok, f"Expected recovery success, got ({err_code}, {err_msg})")
            self.assertEqual(diag.state.value, "stall_ready")
            self.assertEqual(helper.safe_click_dismiss.call_count, 1)
            self.assertEqual(helper.safe_click.call_count, 2)
            # 2nd safe_click must be POINT_RIGHT_BAITAN_TAB
            second_click_args = helper.safe_click.call_args_list[1]
            self.assertAlmostEqual(second_click_args.args[1], POINT_RIGHT_BAITAN_TAB.x, places=4)
            self.assertAlmostEqual(second_click_args.args[2], POINT_RIGHT_BAITAN_TAB.y, places=4)

    def test_stuck_other_trade_tab_aborts_safely_after_retries(self) -> None:
        from stall_monitor.detector import StallDetector

        with tempfile.TemporaryDirectory() as tmpdir:
            scanner, helper, bounds = self._make_scanner_and_helper(tmpdir)
            helper.inspect_image.return_value = {
                "ok": True,
                "ocr": {"header_banner": [{"text": "•商城•"}]},
                "regions": {
                    "benfu_bg": {"mean_r": 228.0, "mean_g": 175.0, "mean_b": 84.0},
                    "kuafu_bg": {"mean_r": 95.0, "mean_g": 87.0, "mean_b": 68.0},
                    "buy_tab_bg": {"mean_r": 193.0, "mean_g": 202.0, "mean_b": 148.0},
                    "sell_tab_bg": {"mean_r": 218.0, "mean_g": 191.0, "mean_b": 158.0},
                },
                "close_buttons": [{"cx": 0.869, "cy": 0.179, "score": 0.90, "style": "red_x"}],
            }
            helper.ocr.return_value = {
                "ok": True,
                "results": {"full_content": [{"text": "• 商城•"}]},
            }

            detector = StallDetector(helper, scanner.config.scan)
            ok, _diag, err_code, err_msg = scanner._recover_to_stall_ready(
                helper, detector, 123, bounds, Path(tmpdir), keep_debug=False
            )
            self.assertFalse(ok)
            self.assertEqual(err_code, "unrecognized_screen")
            self.assertIn("摆摊", err_msg)
            self.assertEqual(helper.safe_click.call_count, 2)


if __name__ == "__main__":
    unittest.main()
