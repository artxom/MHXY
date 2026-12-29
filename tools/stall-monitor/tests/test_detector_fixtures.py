"""Integration and unit tests for StallDetector against real MHXY PNG fixtures and mhxy_helper."""

from __future__ import annotations

from pathlib import Path
import sys
import unittest

_TOOLS_ROOT = Path(__file__).resolve().parents[1]
_SRC_DIR = str(_TOOLS_ROOT / "src")
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

from stall_monitor.config import ScanConfig
from stall_monitor.detector import (
    ScreenState,
    StallDetector,
    _match_other_trade_banner,
    classify_unsafe_screen,
    evaluate_vacancy,
    find_safe_dismiss_targets,
    parse_listing_cards,
    parse_pagination,
)
from stall_monitor.helper_client import HelperClient, ensure_helper_built

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"


class TestDetectorRealFixtures(unittest.TestCase):
    """Runs the REAL compiled Swift `mhxy_helper` + Python `StallDetector` on all 7 real PNGs."""

    helper: HelperClient
    detector: StallDetector

    @classmethod
    def setUpClass(cls) -> None:
        binary = ensure_helper_built(_TOOLS_ROOT)
        cls.helper = HelperClient(binary)
        cls.helper.start()
        ping = cls.helper.ping()
        if not ping.get("ok"):
            raise RuntimeError(f"mhxy_helper ping failed: {ping}")
        cls.detector = StallDetector(cls.helper, ScanConfig())

    @classmethod
    def tearDownClass(cls) -> None:
        cls.helper.close()

    def _fixture(self, name: str) -> Path:
        path = FIXTURES_DIR / name
        self.assertTrue(path.exists(), f"Missing fixture PNG: {path}")
        return path

    def test_shoujue_vacant_chidun(self) -> None:
        """step2_shoujue_vacant.png: 迟钝, 1/1, 4/8 occupied (4 empty), prices 4365..6060 -> VACANT."""
        img = self._fixture("step2_shoujue_vacant.png")
        diag = self.detector.diagnose_screen(img)
        self.assertEqual(diag.state, ScreenState.STALL_READY)
        self.assertTrue(diag.is_benfu)
        self.assertIsNotNone(diag.benfu_blue_delta)
        self.assertGreater(diag.benfu_blue_delta or 0.0, 20.0)
        self.assertEqual(diag.pagination, (1, 1))

        res = self.detector.analyze_listing_image(img, "低级兽诀", "迟钝")
        self.assertTrue(res.is_vacant, f"Expected vacant, got: {res}")
        self.assertEqual(res.occupied_slots, 4)
        self.assertEqual(res.empty_slots, 4)
        self.assertEqual((res.page_current, res.page_total), (1, 1))
        self.assertEqual(res.pagination_text, "1/1")
        self.assertTrue(res.matched_item_name)
        self.assertEqual(res.min_price, 4365)
        self.assertEqual(res.max_price, 6060)
        self.assertEqual(len(res.prices), 4)
        # Slots 0..3 occupied, slots 4..7 empty
        self.assertEqual([s.occupied for s in res.slots], [True, True, True, True, False, False, False, False])

    def test_shoujue_full_mozhixin(self) -> None:
        """step2_shoujue_full.png: 魔之心, 1/4, 8/8 occupied -> NOT VACANT."""
        img = self._fixture("step2_shoujue_full.png")
        diag = self.detector.diagnose_screen(img)
        self.assertEqual(diag.state, ScreenState.STALL_READY)
        self.assertTrue(diag.is_benfu)
        self.assertEqual(diag.pagination, (1, 4))

        res = self.detector.analyze_listing_image(img, "低级兽诀", "魔之心")
        self.assertFalse(res.is_vacant, f"Expected full (not vacant), got: {res}")
        self.assertEqual(res.occupied_slots, 8)
        self.assertEqual(res.empty_slots, 0)
        self.assertEqual((res.page_current, res.page_total), (1, 4))
        self.assertEqual(res.pagination_text, "1/4")
        self.assertTrue(res.matched_item_name)
        self.assertTrue(all(s.occupied for s in res.slots))
        self.assertIn(4200, res.prices)

    def test_neidan_vacant_fenhen_immune_to_caidan_popup(self) -> None:
        """step2_neidan_list.png: 愤恨, 1/1, 7/8 occupied (1 empty) with 家园彩蛋 on Slot 7 -> VACANT."""
        img = self._fixture("step2_neidan_list.png")
        diag = self.detector.diagnose_screen(img)
        self.assertEqual(diag.state, ScreenState.STALL_READY)
        self.assertTrue(diag.is_benfu)
        self.assertEqual(diag.pagination, (1, 1))

        res = self.detector.analyze_listing_image(img, "低级内丹", "愤恨")
        self.assertTrue(res.is_vacant, f"Expected vacant 7/8 despite 家园彩蛋, got: {res}")
        self.assertEqual(res.occupied_slots, 7)
        self.assertEqual(res.empty_slots, 1)
        self.assertEqual((res.page_current, res.page_total), (1, 1))
        self.assertTrue(res.matched_item_name)
        # Slot 7 (8th card) MUST be detected as empty despite 家园彩蛋 popup clipping its right edge
        self.assertEqual([s.occupied for s in res.slots], [True, True, True, True, True, True, True, False])
        self.assertIsNone(res.slots[7].name)
        self.assertIsNone(res.slots[7].price)
        self.assertEqual(res.min_price, 4341)
        self.assertEqual(res.max_price, 4678)
        self.assertEqual(len(res.prices), 7)
        # Non-blocking popup detected cleanly without marking as blocking
        self.assertEqual(res.blocking_popups, [])
        self.assertTrue(
            any(k in res.non_blocking_popups for k in ("家园彩蛋", "拾取")),
            f"Expected 家园彩蛋/拾取 non-blocking popup tag, got {res.non_blocking_popups}",
        )

    def test_fabao_vacant_qingxinzhou_unit_prices(self) -> None:
        """step2_fabao_list.png: 清心咒·精华, 1/1, 7/8 occupied (1 empty), unit prices parsed -> VACANT."""
        img = self._fixture("step2_fabao_list.png")
        diag = self.detector.diagnose_screen(img)
        self.assertEqual(diag.state, ScreenState.STALL_READY)
        self.assertTrue(diag.is_benfu)
        self.assertEqual(diag.pagination, (1, 1))

        res = self.detector.analyze_listing_image(img, "法宝", "清心咒·精华")
        self.assertTrue(res.is_vacant, f"Expected vacant 7/8, got: {res}")
        self.assertEqual(res.occupied_slots, 7)
        self.assertEqual(res.empty_slots, 1)
        self.assertEqual((res.page_current, res.page_total), (1, 1))
        self.assertTrue(res.matched_item_name)
        self.assertEqual([s.occupied for s in res.slots], [True, True, True, True, True, True, True, False])
        # Unit prices must be parsed cleanly (11,519 ~ 15,274) and NEVER confused with stack quantities (1..11)
        self.assertGreaterEqual(len(res.prices), 6)
        self.assertEqual(res.min_price, 11519)
        self.assertEqual(res.max_price, 15274)
        self.assertTrue(all(p >= 10000 for p in res.prices), f"Unexpected non-unit price in {res.prices}")

    def test_kuafu_wrong_scope_detected(self) -> None:
        """step2_kuafu.png: 跨服 tab active -> STALL_WRONG_SCOPE (is_benfu=False, negative dB)."""
        img = self._fixture("step2_kuafu.png")
        diag = self.detector.diagnose_screen(img)
        self.assertEqual(diag.state, ScreenState.STALL_WRONG_SCOPE)
        self.assertFalse(diag.is_benfu)
        self.assertIsNotNone(diag.benfu_blue_delta)
        self.assertLess(diag.benfu_blue_delta or 0.0, -20.0)

    def test_main_hud_detected(self) -> None:
        """step3_main_hud.png: Main game HUD -> ScreenState.MAIN_HUD."""
        img = self._fixture("step3_main_hud.png")
        diag = self.detector.diagnose_screen(img)
        self.assertEqual(diag.state, ScreenState.MAIN_HUD)
        self.assertIn("hud_left:商城", diag.anchors_found)

    def test_reentered_stall_ready_and_zero_zero_pagination(self) -> None:
        """step3_reentered_stall.png: 关注 0/0 on 本服 -> STALL_READY + 0/0 pagination -> vacant 0/8."""
        img = self._fixture("step3_reentered_stall.png")
        diag = self.detector.diagnose_screen(img)
        self.assertEqual(diag.state, ScreenState.STALL_READY)
        self.assertTrue(diag.is_benfu)
        self.assertIsNotNone(diag.benfu_blue_delta)
        self.assertGreater(diag.benfu_blue_delta or 0.0, 20.0)
        self.assertEqual(diag.pagination, (0, 0))
        self.assertEqual(diag.pagination_raw, "0/0")

        # Listing inspection on a 0/0 empty stall must report vacant with 0/8 occupied and 8 empty
        res = self.detector.analyze_listing_image(img, "低级兽诀", "迟钝")
        self.assertTrue(res.is_vacant)
        self.assertEqual(res.occupied_slots, 0)
        self.assertEqual(res.empty_slots, 8)
        self.assertEqual((res.page_current, res.page_total), (0, 0))
        self.assertEqual(res.prices, [])

        # Left category OCR also recognizes top categories under 本服
        left_cats = self.detector.detect_left_categories(img)
        names = [c.name for c in left_cats]
        self.assertIn("关注", names)
        self.assertIn("珍品召唤灵", names)

    def test_close_button_detector_accuracy_on_real_fixtures(self) -> None:
        """Swift visual close-button detector finds real × icons with zero false positives on HUD."""
        hud_res = self.helper.detect_close_buttons(self._fixture("step3_main_hud.png"))
        self.assertEqual(hud_res.get("close_buttons"), [])

        stall_res = self.helper.detect_close_buttons(self._fixture("step3_reentered_stall.png"))
        stall_btns = stall_res.get("close_buttons", [])
        self.assertEqual(len(stall_btns), 1)
        self.assertEqual(stall_btns[0]["style"], "red_x")
        self.assertAlmostEqual(stall_btns[0]["cx"], 2072 / 2388.0, delta=0.012)
        self.assertAlmostEqual(stall_btns[0]["cy"], 306 / 1732.0, delta=0.012)

        neidan_res = self.helper.detect_close_buttons(self._fixture("step2_neidan_list.png"))
        styles = {b["style"] for b in neidan_res.get("close_buttons", [])}
        self.assertEqual(styles, {"red_x", "light_x_on_dark"})

    def test_x9_league_bright_close_x_detected_as_obstructing_popup(self) -> None:
        """popup_x9_bright_x.jpg: glowing cream/white X on colorful event splash -> OBSTRUCTING_POPUP."""
        img = self._fixture("popup_x9_bright_x.jpg")
        btns = self.helper.detect_close_buttons(img).get("close_buttons", [])
        self.assertEqual(len(btns), 1, f"Expected 1 bright_x close button, got {btns}")
        self.assertEqual(btns[0]["style"], "bright_x")
        self.assertAlmostEqual(btns[0]["cx"], 0.844, delta=0.015)
        self.assertAlmostEqual(btns[0]["cy"], 0.221, delta=0.015)
        self.assertGreaterEqual(btns[0]["score"], 0.75)

        diag = self.detector.diagnose_screen(img)
        self.assertEqual(diag.state, ScreenState.OBSTRUCTING_POPUP)
        self.assertGreaterEqual(len(diag.dismiss_targets), 1)
        self.assertEqual(diag.dismiss_targets[0].kind, "close_x")
        self.assertTrue(diag.dismiss_targets[0].label.startswith("bright_x"))
        self.assertAlmostEqual(diag.dismiss_targets[0].norm_x, 0.844, delta=0.015)
        self.assertAlmostEqual(diag.dismiss_targets[0].norm_y, 0.221, delta=0.015)

    def test_shangcheng_trade_modal_detected_for_baitan_switch(self) -> None:
        """trade_modal_shangcheng.jpg: opening trade modal on 商城 -> TRADE_MODAL_OTHER_TAB."""
        img = self._fixture("trade_modal_shangcheng.jpg")
        for force_overlay in (False, True):
            with self.subTest(force_overlay_check=force_overlay):
                diag = self.detector.diagnose_screen(img, force_overlay_check=force_overlay)
                self.assertEqual(diag.state, ScreenState.TRADE_MODAL_OTHER_TAB)
                self.assertIn("banner:商城", diag.anchors_found)
                self.assertIn("trade_modal:other_tab", diag.anchors_found)


class TestVacancySyntheticEdgeCases(unittest.TestCase):
    """Pure unit tests for critical vacancy edge cases and OCR parsers."""

    def test_one_of_one_with_8_of_8_occupied_is_not_vacant(self) -> None:
        """CRITICAL RULE: 1/1 with all 8 slots full (e.g., 水属性吸收/雷属性吸收) is NOT vacant."""
        is_vacant, occupied, empty, reason = evaluate_vacancy((1, 1), 8)
        self.assertFalse(is_vacant)
        self.assertEqual(occupied, 8)
        self.assertEqual(empty, 0)
        self.assertIn("8/8", reason)

    def test_one_of_one_with_0_to_7_occupied_is_vacant(self) -> None:
        """1/1 with 0..7 occupied slots (including 7/8 with 1 empty slot) IS vacant."""
        for occ in range(0, 8):
            with self.subTest(occupied=occ):
                is_vacant, norm_occ, empty, _ = evaluate_vacancy((1, 1), occ)
                self.assertTrue(is_vacant)
                self.assertEqual(norm_occ, occ)
                self.assertEqual(empty, 8 - occ)

    def test_zero_of_zero_with_0_of_8_is_vacant(self) -> None:
        """0/0 pagination with 0/8 occupied is VACANT (8 empty slots)."""
        is_vacant, occupied, empty, _ = evaluate_vacancy((0, 0), 0)
        self.assertTrue(is_vacant)
        self.assertEqual(occupied, 0)
        self.assertEqual(empty, 8)

    def test_multipage_is_never_vacant(self) -> None:
        """1/2, 1/3, 1/4 are always FULL (NOT vacant), even if a slot stat dipped."""
        for total in (2, 3, 4, 12):
            is_vacant, occupied, empty, _ = evaluate_vacancy((1, total), 8)
            self.assertFalse(is_vacant)
            self.assertEqual(occupied, 8)
            self.assertEqual(empty, 0)

    def test_parse_pagination_ocr_variants(self) -> None:
        self.assertEqual(parse_pagination([{"text": "1/1"}]), ((1, 1), "1/1"))
        self.assertEqual(parse_pagination([{"text": "0/0"}]), ((0, 0), "0/0"))
        self.assertEqual(parse_pagination([{"text": "O/O"}]), ((0, 0), "0/0"))
        self.assertEqual(parse_pagination([{"text": "1／4"}]), ((1, 4), "1/4"))
        self.assertEqual(parse_pagination([{"text": "1 | 3"}]), ((1, 3), "1/3"))
        self.assertEqual(parse_pagination([]), (None, ""))

    def test_parse_listing_cards_ignores_empty_slot_popup_noise(self) -> None:
        """Even if a popup OCR string lands in Slot 7, empty pixel variance keeps Slot 7 unoccupied."""
        # Slots 0..6 occupied (high std), Slot 7 empty (low std)
        slot_stats = {i: (50.0, 45.0) for i in range(7)}
        slot_stats[7] = (0.2, 0.15)
        fake_ocr = [
            # Inside slot 7 rect (x in 0.581..0.853, y in 0.667..0.785)
            {"text": "家园彩蛋", "box": {"x": 0.72, "y": 0.70, "w": 0.08, "h": 0.03}},
            {"text": "9,999", "box": {"x": 0.72, "y": 0.74, "w": 0.05, "h": 0.03}},
            # Valid card inside slot 0 rect (x in 0.304..0.576, y in 0.297..0.415)
            {"text": "愤恨", "box": {"x": 0.42, "y": 0.32, "w": 0.06, "h": 0.03}},
            {"text": "4.341", "box": {"x": 0.42, "y": 0.38, "w": 0.06, "h": 0.03}},
        ]
        slots, matched = parse_listing_cards(
            fake_ocr,
            slot_stats,
            category="低级内丹",
            expected_item="愤恨",
        )
        self.assertTrue(matched)
        self.assertEqual(sum(1 for s in slots if s.occupied), 7)
        self.assertFalse(slots[7].occupied)
        self.assertIsNone(slots[7].price)
        self.assertEqual(slots[0].price, 4341)


class TestOverlayAndSafetyClassification(unittest.TestCase):
    """Pure unit tests for unsafe-screen hard aborts and benign popup dismiss targeting."""

    def test_verification_and_captcha_screens_hard_abort(self) -> None:
        for text in ("请完成安全验证", "图形验证码", "拖动滑块完成验证", "防沉迷提示", "安全锁验证"):
            with self.subTest(text=text):
                res = classify_unsafe_screen([{"text": text}, {"text": "关闭"}])
                self.assertIsNotNone(res)
                assert res is not None
                self.assertEqual(res[0], ScreenState.UNSAFE_VERIFICATION)

    def test_login_disconnect_screens_hard_abort_but_benign_update_notice_does_not(self) -> None:
        for text in ("进入游戏", "网络连接已断开，请重新连接", "服务器正在维护中", "您的账号在其他设备登录"):
            with self.subTest(text=text):
                res = classify_unsafe_screen([{"text": text}])
                self.assertIsNotNone(res)
                assert res is not None
                self.assertEqual(res[0], ScreenState.UNSAFE_LOGIN_DISCONNECT)

        # Routine in-game weekly update announcement is safe to dismiss, not a disconnect screen
        benign = classify_unsafe_screen(
            [{"text": "更新公告"}, {"text": "本周三例行维护公告内容"}, {"text": "我知道了"}]
        )
        self.assertIsNone(benign)

    def test_combat_detection_avoids_stall_item_false_positives(self) -> None:
        combat = classify_unsafe_screen(
            [{"text": "逃跑"}, {"text": "防御"}, {"text": "法术"}, {"text": "特技"}]
        )
        self.assertIsNotNone(combat)
        assert combat is not None
        self.assertEqual(combat[0], ScreenState.UNSAFE_COMBAT)

        combat_auto = classify_unsafe_screen([{"text": "取消自动"}, {"text": "第3回合"}])
        self.assertIsNotNone(combat_auto)
        assert combat_auto is not None
        self.assertEqual(combat_auto[0], ScreenState.UNSAFE_COMBAT)

        # Stall listing showing 防御 + 法宝 must NEVER be misclassified as combat
        stall_like = classify_unsafe_screen(
            [{"text": "摆摊"}, {"text": "低级兽诀"}, {"text": "防御"}, {"text": "法宝"}]
        )
        self.assertIsNone(stall_like)

    def test_payment_and_destructive_confirm_hard_abort(self) -> None:
        for text in ("确认购买该商品吗？", "请输入支付密码", "确认丢弃该物品"):
            with self.subTest(text=text):
                res = classify_unsafe_screen([{"text": text}, {"text": "取消"}, {"text": "确定"}])
                self.assertIsNotNone(res)
                assert res is not None
                self.assertEqual(res[0], ScreenState.UNSAFE_CONFIRM_PAYMENT)

    def test_find_safe_dismiss_targets_priority_and_never_clicks_positive_actions(self) -> None:
        ocr = [
            {"text": "节日特惠礼包", "box": {"x": 0.35, "y": 0.25, "w": 0.30, "h": 0.05}},
            {"text": "立即购买", "box": {"x": 0.55, "y": 0.72, "w": 0.14, "h": 0.06}},
            {"text": "确定", "box": {"x": 0.55, "y": 0.62, "w": 0.10, "h": 0.05}},
            {"text": "暂不参与", "box": {"x": 0.32, "y": 0.72, "w": 0.14, "h": 0.06}, "confidence": 0.95},
            {"text": "点击空白处关闭", "box": {"x": 0.40, "y": 0.88, "w": 0.20, "h": 0.03}},
        ]
        close_btns = [
            {"cx": 0.82, "cy": 0.19, "score": 0.88, "style": "red_x"},
            # Overlap with 立即购买 center -> must be filtered out!
            {"cx": 0.62, "cy": 0.75, "score": 0.90, "style": "light_x_on_dark"},
        ]
        targets = find_safe_dismiss_targets(ocr, close_btns)
        labels = [t.label for t in targets]
        self.assertEqual(targets[0].kind, "text_button")
        self.assertEqual(targets[0].label, "暂不参与")
        self.assertEqual(targets[1].kind, "close_x")
        self.assertTrue(targets[1].label.startswith("red_x"))
        self.assertEqual(targets[2].kind, "backdrop")
        self.assertEqual(len(targets), 3)
        self.assertFalse(any("购买" in l or "确定" in l for l in labels))

    def test_exclude_stall_close_x_ignores_underlying_stall_close_button(self) -> None:
        close_btns = [
            {"cx": 0.869, "cy": 0.179, "score": 0.86, "style": "red_x"},
            {"cx": 0.720, "cy": 0.280, "score": 0.84, "style": "red_x"},
        ]
        targets = find_safe_dismiss_targets([], close_btns, exclude_stall_close_x=True)
        self.assertEqual(len(targets), 1)
        self.assertAlmostEqual(targets[0].norm_x, 0.720, places=3)

    def test_bright_x_prioritized_before_light_x_on_dark(self) -> None:
        close_btns = [
            {"cx": 0.880, "cy": 0.690, "score": 0.94, "style": "light_x_on_dark"},
            {"cx": 0.844, "cy": 0.221, "score": 0.87, "style": "bright_x"},
        ]
        targets = find_safe_dismiss_targets([], close_btns)
        self.assertEqual(len(targets), 2)
        self.assertTrue(targets[0].label.startswith("bright_x"))
        self.assertTrue(targets[1].label.startswith("light_x_on_dark"))

    def test_other_trade_banner_matcher_accepts_trade_headers_and_rejects_promo_titles(self) -> None:
        self.assertEqual(_match_other_trade_banner([{"text": "•商城•（3"}, {"text": "刘"}]), "商城")
        self.assertEqual(_match_other_trade_banner([{"text": "· 商会 ·"}]), "商会")
        self.assertEqual(_match_other_trade_banner([{"text": "充值"}]), "充值")
        self.assertIsNone(_match_other_trade_banner([{"text": "商城特惠活动"}]))
        self.assertIsNone(_match_other_trade_banner([{"text": "周年庆商城大促"}]))
        self.assertIsNone(_match_other_trade_banner([{"text": "• 摆摊 •"}]))


if __name__ == "__main__":
    unittest.main()
