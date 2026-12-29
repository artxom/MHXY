"""Unattended MHXY stall scanner with state recovery, safety fence, and scroll-efficient traversal."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
import json
import logging
import os
from pathlib import Path
import random
import shutil
import tempfile
import time
from typing import Any, Sequence

from .catalog import (
    CATEGORY_SPECS,
    LEFT_CATEGORY_INDEX,
    resolve_target_items,
)
from .config import MonitorConfig
from .detector import (
    UNSAFE_ABORT_STATES,
    DismissTarget,
    ScreenDiagnosis,
    ScreenState,
    StallDetector,
    SubCategoryOverlayState,
    VacancyResult,
    VisibleUIItem,
)
from .geometry import (
    DRAG_LEFT_DOWN,
    DRAG_LEFT_NUDGE_DOWN,
    DRAG_LEFT_NUDGE_UP,
    DRAG_LEFT_UP,
    DRAG_SUB_DOWN,
    DRAG_SUB_UP,
    LEFT_CAT_SAFE_Y,
    POINT_BENFU_TAB,
    POINT_BUY_TAB,
    POINT_HUD_SHANGCHENG,
    POINT_RIGHT_BAITAN_TAB,
    SUB_GRID_SAFE_Y,
    DragVector,
    NormPoint,
    SafetyViolationError,
    WindowBounds,
)
from .github_sync import pull_cloud_inventory, sync_to_github
from .helper_client import HelperClient, ensure_helper_built
from .inventory import InventoryStore, SellableMatch, match_vacancies_with_inventory
from .notifier import (
    ChannelDeliveryResult,
    FormattedAlert,
    MultiChannelNotifier,
    build_notifier,
    format_vacancy_report,
    load_previous_vacant_keys,
)

logger = logging.getLogger(__name__)


@dataclass
class ScanOutcome:
    status: str  # "ok", "dry_run", "skipped_locked", "error"
    started_at: str
    finished_at: str
    duration_seconds: float
    results: list[VacancyResult] = field(default_factory=list)
    vacancies: list[VacancyResult] = field(default_factory=list)
    sellable_matches: list[SellableMatch] = field(default_factory=list)
    skipped_items: list[str] = field(default_factory=list)
    error_code: str = ""
    error_message: str = ""
    screen_diagnosis: ScreenDiagnosis | None = None
    alert: FormattedAlert | None = None
    notification_results: list[ChannelDeliveryResult] = field(default_factory=list)
    exception_alert_sent: bool = False
    state_file: str = ""
    github_sync: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "duration_seconds": round(self.duration_seconds, 2),
            "total_scanned": len(self.results),
            "vacant_count": len(self.vacancies),
            "new_vacant_count": self.alert.new_count if self.alert else 0,
            "continued_vacant_count": self.alert.continued_count if self.alert else 0,
            "sellable_match_count": len(self.sellable_matches),
            "skipped_items": list(self.skipped_items),
            "error_code": self.error_code,
            "error_message": self.error_message,
            "screen_state": self.screen_diagnosis.state.value if self.screen_diagnosis else None,
            "vacancies": [v.to_dict() for v in self.vacancies],
            "sellable_matches": [m.to_dict() for m in self.sellable_matches],
            "all_results": [r.to_dict() for r in self.results],
            "notifications": [n.to_dict() for n in self.notification_results],
            "exception_alert_sent": self.exception_alert_sent,
            "state_file": self.state_file,
            "github_sync": self.github_sync,
        }


class FocusLostError(RuntimeError):
    """Raised when `梦幻西游` loses foreground focus mid-scan so we never click another app."""


class UnsafeScreenError(RuntimeError):
    """Raised when recovery or mid-scan inspection hits an unsafe or unrecoverable screen."""

    def __init__(
        self,
        error_code: str,
        message: str,
        *,
        diagnosis: ScreenDiagnosis | None = None,
    ) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.diagnosis = diagnosis


class StallScanner:
    """Orchestrates end-to-end unattended MHXY 本服摆摊 scans."""

    def __init__(
        self,
        config: MonitorConfig,
        *,
        helper: HelperClient | None = None,
        notifier: MultiChannelNotifier | None = None,
    ) -> None:
        self.config = config
        self._external_helper = helper
        self._external_notifier = notifier
        self._shot_counter = 0
        self._expected_game_pid: int | None = None

    def _sleep_ms(self, ms: int, *, jitter: bool = False) -> None:
        eff_ms = float(ms)
        if jitter and self.config.scan.jitter_ms > 0:
            eff_ms += random.uniform(-self.config.scan.jitter_ms, self.config.scan.jitter_ms)
        if eff_ms > 0:
            time.sleep(eff_ms / 1000.0)

    def _capture(
        self,
        helper: HelperClient,
        window_id: int,
        shot_dir: Path,
        label: str,
        *,
        keep_debug: bool,
    ) -> Path:
        self._shot_counter += 1
        safe_label = "".join(ch if ch.isalnum() or ch in ("-", "_") else "_" for ch in label)
        if keep_debug:
            path = shot_dir / f"{self._shot_counter:04d}_{safe_label}.png"
        else:
            path = shot_dir / "current_frame.png"
        helper.capture(window_id, path)
        return path

    def _assert_game_frontmost(self, helper: HelperClient, *, context: str) -> None:
        """Verify `梦幻西游` is still the frontmost unlocked app right before any click/drag."""
        if self._expected_game_pid is None:
            return
        sess = helper.session_state()
        if sess.get("screen_locked"):
            raise FocusLostError(f"屏幕在操作前已锁定（{context}），已安全中止")
        front_pid = int(sess.get("frontmost_pid") or 0)
        if front_pid != self._expected_game_pid:
            front_name = str(sess.get("frontmost_name") or "unknown")
            raise FocusLostError(
                f"《梦幻西游》已失去前台焦点（操作={context}，当前前台={front_name} pid={front_pid}，"
                f"预期 pid={self._expected_game_pid}），已安全中止以避免误点其他应用"
            )

    def _safe_click_point(
        self,
        helper: HelperClient,
        bounds: WindowBounds,
        point: NormPoint | tuple[float, float],
        *,
        context: str,
    ) -> None:
        nx, ny = (point.x, point.y) if isinstance(point, NormPoint) else point
        self._assert_game_frontmost(helper, context=context)
        helper.safe_click(
            bounds,
            nx,
            ny,
            hold_ms=self.config.scan.click_hold_ms,
            context=context,
        )

    def _safe_click_dismiss_target(
        self,
        helper: HelperClient,
        bounds: WindowBounds,
        target: DismissTarget,
        *,
        context: str,
    ) -> None:
        self._assert_game_frontmost(helper, context=context)
        helper.safe_click_dismiss(
            bounds,
            target.norm_x,
            target.norm_y,
            hold_ms=self.config.scan.click_hold_ms,
            context=context,
        )

    def _save_diagnostic_screenshot(self, shot: Path | None) -> Path | None:
        if shot is None:
            return None
        try:
            if not shot.exists():
                return None
            self.config.ensure_runtime_dirs()
            dst = self.config.state_dir / "last_unknown_screen.png"
            tmp = dst.with_suffix(".tmp.png")
            shutil.copy2(shot, tmp)
            os.replace(tmp, dst)
            return dst
        except Exception as exc:
            logger.debug("Failed to save diagnostic screenshot: %s", exc)
            return None

    def _format_diag_context(self, diag: ScreenDiagnosis, saved_path: Path | None) -> str:
        parts: list[str] = []
        if diag.anchors_found:
            parts.append(f"anchors={diag.anchors_found}")
        if diag.screen_text_preview:
            snippet = " / ".join(diag.screen_text_preview[:6])
            parts.append(f"画面文字=[{snippet}]")
        if saved_path is not None:
            parts.append(f"诊断截图={saved_path}")
        return f"（{'，'.join(parts)}）" if parts else ""

    def _safe_drag_vec(
        self,
        helper: HelperClient,
        bounds: WindowBounds,
        vec: DragVector,
        *,
        context: str,
    ) -> None:
        self._assert_game_frontmost(helper, context=context)
        helper.safe_drag(
            bounds,
            vec.start.x,
            vec.start.y,
            vec.end.x,
            vec.end.y,
            steps=self.config.scan.drag_steps,
            duration_ms=self.config.scan.drag_duration_ms,
            hold_end_ms=self.config.scan.drag_hold_end_ms,
            context=context,
        )

    def _recover_to_stall_ready(
        self,
        helper: HelperClient,
        detector: StallDetector,
        window_id: int,
        bounds: WindowBounds,
        shot_dir: Path,
        *,
        keep_debug: bool,
    ) -> tuple[bool, ScreenDiagnosis, str, str]:
        """Step-by-step verified recovery into `摆摊 -> 我要购买 -> 本服`.

        Safely dismisses benign obstructing popups/panels (via verified `×` buttons or
        explicit non-destructive dismiss labels like `关闭`/`取消`/`暂不`) while strictly
        aborting with zero clicks on verification/CAPTCHA, login/disconnect, combat, or
        payment/destructive confirmation screens.
        """
        cfg = self.config.scan
        max_steps = max(6, int(cfg.max_recovery_steps))
        max_dismissals = max(1, int(cfg.max_popup_dismissals))

        last_diag: ScreenDiagnosis | None = None
        last_shot: Path | None = None
        dismissals_used = 0
        consecutive_main_hud = 0
        consecutive_other_trade_tab = 0
        last_popup_sig: tuple[tuple[str, ...], int] | None = None
        tried_on_same_screen: set[tuple[int, int]] = set()
        stagnant_dismiss_clicks = 0

        for step in range(1, max_steps + 1):
            shot = self._capture(helper, window_id, shot_dir, f"recover_{step}", keep_debug=keep_debug)
            last_shot = shot
            diag = detector.diagnose_screen(
                shot,
                force_overlay_check=(consecutive_main_hud >= 1 or consecutive_other_trade_tab >= 2),
            )
            last_diag = diag
            logger.info(
                "Recovery step %d/%d: state=%s benfu_delta=%s buy_delta=%s sub_open=%s close_btns=%d anchors=%s",
                step,
                max_steps,
                diag.state.value,
                f"{diag.benfu_blue_delta:.1f}" if diag.benfu_blue_delta is not None else "n/a",
                f"{diag.buy_tab_blue_delta:.1f}" if diag.buy_tab_blue_delta is not None else "n/a",
                diag.sub_overlay_open,
                diag.close_buttons_found,
                diag.anchors_found,
            )

            if diag.state == ScreenState.STALL_READY:
                return True, diag, "", ""

            # HARD ABORT on verification/CAPTCHA, login/disconnect, combat, or payment/confirm dialogs!
            if diag.state in UNSAFE_ABORT_STATES:
                saved = self._save_diagnostic_screenshot(shot)
                ctx = self._format_diag_context(diag, saved)
                reason = diag.unsafe_reason or f"检测到不可自动操作界面（{diag.state.value}），已安全中止"
                return False, diag, diag.state.value, f"{reason}{ctx}"

            if diag.state == ScreenState.OBSTRUCTING_POPUP:
                consecutive_main_hud = 0
                consecutive_other_trade_tab = 0
                if not cfg.auto_dismiss_popups:
                    saved = self._save_diagnostic_screenshot(shot)
                    ctx = self._format_diag_context(diag, saved)
                    return (
                        False,
                        diag,
                        "unrecognized_screen",
                        f"检测到遮挡弹窗但已关闭自动清理（auto_dismiss_popups=false），已安全中止{ctx}",
                    )
                if dismissals_used >= max_dismissals:
                    saved = self._save_diagnostic_screenshot(shot)
                    ctx = self._format_diag_context(diag, saved)
                    return (
                        False,
                        diag,
                        "unrecognized_screen",
                        f"已连续关闭 {dismissals_used} 层遮挡界面仍未清除，已安全中止{ctx}",
                    )

                popup_sig = (tuple(diag.screen_text_preview[:6]), diag.close_buttons_found)
                if popup_sig != last_popup_sig:
                    last_popup_sig = popup_sig
                    tried_on_same_screen.clear()
                    stagnant_dismiss_clicks = 0
                else:
                    stagnant_dismiss_clicks += 1

                chosen: DismissTarget | None = None
                for cand in diag.dismiss_targets:
                    key = (int(round(cand.norm_x * 40)), int(round(cand.norm_y * 40)))
                    if key not in tried_on_same_screen:
                        chosen = cand
                        tried_on_same_screen.add(key)
                        break

                if chosen is None or stagnant_dismiss_clicks >= 3:
                    saved = self._save_diagnostic_screenshot(shot)
                    ctx = self._format_diag_context(diag, saved)
                    return (
                        False,
                        diag,
                        "unrecognized_screen",
                        f"尝试关闭遮挡弹窗后界面无变化（已尝试 {dismissals_used} 次），已安全中止{ctx}",
                    )

                dismissals_used += 1
                logger.info(
                    "Dismissing obstructing popup (%d/%d) via %s '%s' at (%.3f, %.3f)",
                    dismissals_used,
                    max_dismissals,
                    chosen.kind,
                    chosen.label,
                    chosen.norm_x,
                    chosen.norm_y,
                )
                self._safe_click_dismiss_target(
                    helper,
                    bounds,
                    chosen,
                    context=f"dismiss_popup:{chosen.kind}:{chosen.label}",
                )
                self._sleep_ms(cfg.popup_dismiss_wait_ms)
                continue

            # Reset popup anti-stuck tracking whenever we've progressed to a known game screen
            last_popup_sig = None
            tried_on_same_screen.clear()
            stagnant_dismiss_clicks = 0

            if diag.state == ScreenState.STALL_WRONG_SCOPE:
                consecutive_main_hud = 0
                consecutive_other_trade_tab = 0
                self._safe_click_point(helper, bounds, POINT_BENFU_TAB, context="recover_benfu")
                self._sleep_ms(550, jitter=True)
                continue
            if diag.state == ScreenState.STALL_WRONG_TOP_TAB:
                consecutive_main_hud = 0
                consecutive_other_trade_tab = 0
                self._safe_click_point(helper, bounds, POINT_BUY_TAB, context="recover_buy_tab")
                self._sleep_ms(550, jitter=True)
                continue
            if diag.state == ScreenState.TRADE_MODAL_OTHER_TAB:
                consecutive_main_hud = 0
                consecutive_other_trade_tab += 1
                if consecutive_other_trade_tab >= 3:
                    saved = self._save_diagnostic_screenshot(shot)
                    ctx = self._format_diag_context(diag, saved)
                    return (
                        False,
                        diag,
                        "unrecognized_screen",
                        f"在交易弹窗多次点击「摆摊」标签仍未切换到摆摊界面，已安全中止{ctx}",
                    )
                self._safe_click_point(helper, bounds, POINT_RIGHT_BAITAN_TAB, context="recover_baitan_tab")
                self._sleep_ms(750, jitter=True)
                continue
            if diag.state == ScreenState.MAIN_HUD_NPC_OVERLAY:
                consecutive_main_hud = 0
                consecutive_other_trade_tab = 0
                # 1st click on left 商城 icon dismisses NPC dialogue without triggering NPC choices (#10)
                self._safe_click_point(helper, bounds, POINT_HUD_SHANGCHENG, context="dismiss_npc_overlay")
                self._sleep_ms(550, jitter=True)
                continue
            if diag.state == ScreenState.MAIN_HUD:
                consecutive_other_trade_tab = 0
                consecutive_main_hud += 1
                if consecutive_main_hud >= 3:
                    saved = self._save_diagnostic_screenshot(shot)
                    ctx = self._format_diag_context(diag, saved)
                    return (
                        False,
                        diag,
                        "unrecognized_screen",
                        f"在主界面多次点击商城入口仍未打开交易界面，已安全中止{ctx}",
                    )
                # Click unified left green-coin 商城 HUD icon to open trade modal (#10)
                self._safe_click_point(helper, bounds, POINT_HUD_SHANGCHENG, context="open_trade_from_hud")
                self._sleep_ms(850, jitter=True)
                continue

            # Truly UNKNOWN (no known anchors AND no verified safe dismiss target) -> ABORT without blind clicks!
            saved = self._save_diagnostic_screenshot(shot)
            ctx = self._format_diag_context(diag, saved)
            return (
                False,
                diag,
                "unrecognized_screen",
                f"无法识别当前游戏界面（anchors={diag.anchors_found}），且未检测到安全关闭按钮，已安全中止{ctx}",
            )

        assert last_diag is not None
        saved = self._save_diagnostic_screenshot(last_shot)
        ctx = self._format_diag_context(last_diag, saved)
        return (
            False,
            last_diag,
            "unrecognized_screen",
            f"连续 {max_steps} 步恢复后仍未进入 本服->摆摊->我要购买（最终状态：{last_diag.state.value}）{ctx}",
        )

    def _refresh_category_click_pt(
        self,
        detector: StallDetector,
        shot: Path,
        category: str,
        fallback_pt: tuple[float, float],
    ) -> tuple[float, float]:
        """Re-locate `category` in the left sidebar after clicks (game UI may auto-scroll)."""
        left_after = detector.detect_left_categories(shot)
        for it in left_after:
            if it.name == category and it.safe_to_click:
                new_pt = (it.norm_cx, it.norm_cy)
                if abs(new_pt[1] - fallback_pt[1]) > 0.01:
                    logger.debug(
                        "Left category '%s' shifted after click: y=%.3f -> y=%.3f",
                        category,
                        fallback_pt[1],
                        new_pt[1],
                    )
                return new_pt
        return fallback_pt

    def _open_category_overlay(
        self,
        helper: HelperClient,
        detector: StallDetector,
        window_id: int,
        bounds: WindowBounds,
        category: str,
        shot_dir: Path,
        *,
        keep_debug: bool,
    ) -> tuple[tuple[float, float] | None, SubCategoryOverlayState | None]:
        """Scroll left category bar to `category`, click it, and confirm sub-category overlay opens."""
        target_idx = LEFT_CATEGORY_INDEX[category]
        cfg = self.config.scan

        for attempt in range(1, cfg.max_left_scroll_attempts + 1):
            shot = self._capture(
                helper, window_id, shot_dir, f"leftcat_{category}_{attempt}", keep_debug=keep_debug
            )
            left_items = detector.detect_left_categories(shot)
            by_name = {it.name: it for it in left_items}
            logger.debug(
                "Left categories attempt %d for %s: %s",
                attempt,
                category,
                [(it.name, round(it.norm_cy, 3), it.safe_to_click) for it in left_items],
            )

            target_item = by_name.get(category)
            if target_item is not None:
                if not target_item.safe_to_click:
                    if target_item.norm_cy < LEFT_CAT_SAFE_Y[0]:
                        self._safe_drag_vec(
                            helper, bounds, DRAG_LEFT_NUDGE_UP, context=f"left_nudge_up:{category}"
                        )
                    else:
                        self._safe_drag_vec(
                            helper, bounds, DRAG_LEFT_NUDGE_DOWN, context=f"left_nudge_down:{category}"
                        )
                    self._sleep_ms(cfg.scroll_settle_ms, jitter=True)
                    continue

                click_pt = (target_item.norm_cx, target_item.norm_cy)
                # Check if sub-category overlay for this exact category is already open!
                overlay = detector.detect_sub_categories(shot, category)
                if overlay.is_open and overlay.detected_category == category:
                    return click_pt, overlay

                # Click category to open overlay (retry once if clicking toggled it closed)
                for click_try in range(2):
                    self._safe_click_point(
                        helper, bounds, click_pt, context=f"open_category:{category}:{click_try}"
                    )
                    self._sleep_ms(cfg.reopen_picker_wait_ms + 120, jitter=True)
                    shot_after = self._capture(
                        helper,
                        window_id,
                        shot_dir,
                        f"subopen_{category}_{click_try}",
                        keep_debug=keep_debug,
                    )
                    # Always refresh click_pt from post-click screenshot in case left sidebar auto-scrolled!
                    click_pt = self._refresh_category_click_pt(
                        detector, shot_after, category, click_pt
                    )
                    overlay_after = detector.detect_sub_categories(shot_after, category)
                    if overlay_after.is_open and (
                        overlay_after.detected_category in (category, None)
                    ):
                        return click_pt, overlay_after

                # Re-loop if overlay still didn't appear
                continue

            # Determine scroll direction from visible left categories' canonical indices
            visible_indices = [
                LEFT_CATEGORY_INDEX[it.name]
                for it in left_items
                if it.name in LEFT_CATEGORY_INDEX
            ]
            if visible_indices:
                avg_idx = sum(visible_indices) / len(visible_indices)
                drag_vec = DRAG_LEFT_DOWN if avg_idx < target_idx else DRAG_LEFT_UP
            else:
                drag_vec = DRAG_LEFT_DOWN if attempt % 2 == 1 else DRAG_LEFT_UP

            self._safe_drag_vec(helper, bounds, drag_vec, context=f"scroll_left:{category}:{attempt}")
            self._sleep_ms(cfg.scroll_settle_ms, jitter=True)

        return None, None

    def _ensure_sub_overlay_open(
        self,
        helper: HelperClient,
        detector: StallDetector,
        window_id: int,
        bounds: WindowBounds,
        category: str,
        cat_click_pt: tuple[float, float],
        shot_dir: Path,
        *,
        keep_debug: bool,
    ) -> tuple[SubCategoryOverlayState | None, tuple[float, float]]:
        """Ensure sub-category overlay is open for `category`, refreshing sidebar coords if needed."""
        cfg = self.config.scan
        current_pt = cat_click_pt
        for attempt in range(3):
            shot = self._capture(
                helper, window_id, shot_dir, f"reopen_check_{category}_{attempt}", keep_debug=keep_debug
            )
            overlay = detector.detect_sub_categories(shot, category)
            if overlay.is_open and overlay.detected_category in (category, None):
                if attempt > 0:
                    current_pt = self._refresh_category_click_pt(detector, shot, category, current_pt)
                return overlay, current_pt
            if attempt < 2:
                # Re-locate category in the left sidebar before retrying (handles auto-scroll / wrong cat)
                left_items = detector.detect_left_categories(shot)
                matched_left = next((it for it in left_items if it.name == category), None)
                if matched_left is not None and matched_left.safe_to_click:
                    current_pt = (matched_left.norm_cx, matched_left.norm_cy)
                elif matched_left is None:
                    # Check whether a mid-scan popup or unsafe screen interrupted stall browsing
                    if not left_items:
                        mid_diag = detector.diagnose_screen(shot, force_overlay_check=True)
                        if mid_diag.state in UNSAFE_ABORT_STATES:
                            saved = self._save_diagnostic_screenshot(shot)
                            ctx = self._format_diag_context(mid_diag, saved)
                            raise UnsafeScreenError(
                                mid_diag.state.value,
                                f"{mid_diag.unsafe_reason}{ctx}",
                                diagnosis=mid_diag,
                            )
                        if mid_diag.state != ScreenState.STALL_READY:
                            logger.info(
                                "Mid-scan interruption detected (%s); attempting safe recovery back to stall",
                                mid_diag.state.value,
                            )
                            ok_ready, rec_diag, err_code, err_msg = self._recover_to_stall_ready(
                                helper,
                                detector,
                                window_id,
                                bounds,
                                shot_dir,
                                keep_debug=keep_debug,
                            )
                            if not ok_ready:
                                raise UnsafeScreenError(err_code, err_msg, diagnosis=rec_diag)
                    # Category scrolled off-screen (or recovered back to stall) — re-open from left bar
                    new_pt, reopened_ov = self._open_category_overlay(
                        helper, detector, window_id, bounds, category, shot_dir, keep_debug=keep_debug
                    )
                    return reopened_ov, (new_pt or current_pt)
                self._safe_click_point(
                    helper, bounds, current_pt, context=f"reopen_overlay:{category}:{attempt}"
                )
                self._sleep_ms(cfg.reopen_picker_wait_ms, jitter=True)
        return None, current_pt

    def _wait_and_inspect_listing(
        self,
        helper: HelperClient,
        detector: StallDetector,
        window_id: int,
        category: str,
        item_name: str,
        shot_dir: Path,
        *,
        keep_debug: bool,
    ) -> VacancyResult:
        """Wait for async `逛摊中，请稍候…` fetch and transient popups, then return `VacancyResult`."""
        cfg = self.config.scan
        self._sleep_ms(cfg.load_initial_wait_ms, jitter=True)

        start_mono = time.monotonic()
        timeout_sec = cfg.load_timeout_ms / 1000.0
        last_res: VacancyResult | None = None
        zero_zero_confirmations = 0
        poll_idx = 0

        while True:
            poll_idx += 1
            shot = self._capture(
                helper, window_id, shot_dir, f"list_{item_name}_{poll_idx}", keep_debug=keep_debug
            )
            res = detector.inspect_listing_page(shot, category, item_name, force_full_ocr=False)
            last_res = res

            # Handle blocking transient banners (e.g., 天命之弈 / 前往参与 covering Row 4 + pagination)
            if res.blocking_popups:
                popup_deadline = time.monotonic() + (cfg.transient_wait_timeout_ms / 1000.0)
                logger.info(
                    "Detected blocking popup %s on %s; waiting cleanly up to %.1fs",
                    res.blocking_popups,
                    item_name,
                    cfg.transient_wait_timeout_ms / 1000.0,
                )
                while res.blocking_popups and time.monotonic() < popup_deadline:
                    self._sleep_ms(2000)
                    poll_idx += 1
                    shot = self._capture(
                        helper,
                        window_id,
                        shot_dir,
                        f"list_{item_name}_popupwait_{poll_idx}",
                        keep_debug=keep_debug,
                    )
                    res = detector.inspect_listing_page(shot, category, item_name, force_full_ocr=False)
                    last_res = res

            elapsed = time.monotonic() - start_mono

            if res.loading_visible:
                if elapsed >= timeout_sec:
                    break
                self._sleep_ms(cfg.load_poll_interval_ms)
                continue

            if res.matched_item_name:
                break

            if res.pagination_text == "0/0" or res.empty_state_text_visible:
                zero_zero_confirmations += 1
                # Confirm once after a short wait if 0/0 appeared immediately, preventing stale flashes
                if zero_zero_confirmations >= 2 or elapsed >= 1.2:
                    break
                self._sleep_ms(350)
                continue

            if elapsed >= max(1.6, timeout_sec):
                break

            self._sleep_ms(cfg.load_poll_interval_ms)

        assert last_res is not None
        # Guarantee full grid OCR (prices / stack counts) on any vacant, 1/1, or 0/0 hit
        if (
            (last_res.is_vacant or last_res.pagination_text in ("1/1", "0/0") or last_res.occupied_slots < 8)
            and last_res.occupied_slots > 0
            and not last_res.prices
        ):
            shot_final = self._capture(
                helper, window_id, shot_dir, f"list_{item_name}_detail", keep_debug=keep_debug
            )
            last_res = detector.analyze_listing_image(shot_final, category, item_name)

        return last_res

    def _scan_category(
        self,
        helper: HelperClient,
        detector: StallDetector,
        window_id: int,
        bounds: WindowBounds,
        category: str,
        target_items: Sequence[str],
        shot_dir: Path,
        *,
        max_items_for_category: int | None,
        remaining_global_budget: int | None,
        keep_debug: bool,
    ) -> tuple[list[VacancyResult], list[str]]:
        """Scroll-efficiently scan all requested items inside `category`."""
        cfg = self.config.scan
        cat_click_pt, overlay = self._open_category_overlay(
            helper, detector, window_id, bounds, category, shot_dir, keep_debug=keep_debug
        )
        if cat_click_pt is None or overlay is None:
            logger.error("Could not locate or open left category '%s'", category)
            return [], list(target_items)

        spec = CATEGORY_SPECS[category]
        canonical_idx: dict[str, int] = {name: i for i, name in enumerate(spec.items)}
        for extra_idx, extra_name in enumerate(spec.non_target_subitems, start=-len(spec.non_target_subitems)):
            canonical_idx[extra_name] = extra_idx

        remaining = set(target_items)
        visited: set[str] = set()
        results: list[VacancyResult] = []

        # Rewind to top only if current overlay scroll position is below our earliest needed target!
        min_needed_idx = min(canonical_idx.get(t, 0) for t in remaining)
        prev_top_sig: tuple[str, ...] = ()
        for up_try in range(8):
            vis_indices = [
                canonical_idx[it.name] for it in overlay.items if it.name in canonical_idx
            ]
            if not vis_indices or min(vis_indices) <= min_needed_idx:
                break
            cur_sig = tuple(it.name for it in overlay.items)
            if cur_sig == prev_top_sig:
                break
            prev_top_sig = cur_sig
            self._safe_drag_vec(helper, bounds, DRAG_SUB_UP, context=f"sub_rewind_up:{category}:{up_try}")
            self._sleep_ms(cfg.scroll_settle_ms, jitter=True)
            shot_up = self._capture(
                helper, window_id, shot_dir, f"sub_up_{category}_{up_try}", keep_debug=keep_debug
            )
            overlay = detector.detect_sub_categories(shot_up, category)
            if not overlay.is_open:
                reopened, cat_click_pt = self._ensure_sub_overlay_open(
                    helper, detector, window_id, bounds, category, cat_click_pt, shot_dir, keep_debug=keep_debug
                )
                if reopened is None:
                    break
                overlay = reopened

        def _budget_exhausted() -> bool:
            if max_items_for_category is not None and len(results) >= max_items_for_category:
                return True
            if remaining_global_budget is not None and len(results) >= remaining_global_budget:
                return True
            return False

        # Top-to-bottom scroll sweep (~2.5 rows per drag => guaranteed >=1 row overlap!)
        stagnant_drags = 0
        prev_vis_names: tuple[str, ...] = ()

        for scroll_step in range(cfg.max_scroll_attempts_per_category + 1):
            if not (remaining - visited) or _budget_exhausted():
                break

            # Scan all currently visible safe unvisited targets before scrolling
            while True:
                if not (remaining - visited) or _budget_exhausted():
                    break
                candidates: list[VisibleUIItem] = [
                    it
                    for it in overlay.items
                    if it.name in remaining and it.name not in visited and it.safe_to_click
                ]
                if not candidates:
                    break

                item_ui = candidates[0]
                logger.info("Scanning [%s] %s ...", category, item_ui.name)
                self._safe_click_point(
                    helper,
                    bounds,
                    (item_ui.norm_cx, item_ui.norm_cy),
                    context=f"click_item:{category}:{item_ui.name}",
                )

                res = self._wait_and_inspect_listing(
                    helper,
                    detector,
                    window_id,
                    category,
                    item_ui.name,
                    shot_dir,
                    keep_debug=keep_debug,
                )
                results.append(res)
                visited.add(item_ui.name)
                logger.info(
                    "Result [%s] %s: vacant=%s slots=%d/8 pag=%s prices=%s (%s)",
                    category,
                    item_ui.name,
                    res.is_vacant,
                    res.occupied_slots,
                    res.pagination_text or "?",
                    f"{res.min_price}~{res.max_price}" if res.prices else "-",
                    res.reason,
                )

                if not (remaining - visited) or _budget_exhausted():
                    break

                # Click left category button to immediately reopen overlay preserving scroll position
                self._safe_click_point(
                    helper, bounds, cat_click_pt, context=f"reopen_sub:{category}"
                )
                self._sleep_ms(cfg.reopen_picker_wait_ms, jitter=True)
                reopened, cat_click_pt = self._ensure_sub_overlay_open(
                    helper, detector, window_id, bounds, category, cat_click_pt, shot_dir, keep_debug=keep_debug
                )
                if reopened is None:
                    logger.warning("Failed to reopen sub-category overlay for %s", category)
                    break
                overlay = reopened

            if not (remaining - visited) or _budget_exhausted():
                break

            # Check if an unvisited target is visible but clipped at the top edge
            clipped_top = [
                it
                for it in overlay.items
                if it.name in remaining
                and it.name not in visited
                and not it.safe_to_click
                and it.norm_cy < SUB_GRID_SAFE_Y[0]
            ]
            vis_names = tuple(it.name for it in overlay.items)
            if not clipped_top and vis_names and vis_names == prev_vis_names:
                stagnant_drags += 1
                if stagnant_drags >= 2:
                    logger.info("Reached end of '%s' sub-category list.", category)
                    break
            else:
                stagnant_drags = 0
            prev_vis_names = vis_names

            if scroll_step >= cfg.max_scroll_attempts_per_category:
                break

            drag_vec = DRAG_SUB_UP if clipped_top else DRAG_SUB_DOWN
            self._safe_drag_vec(
                helper, bounds, drag_vec, context=f"scroll_sub:{category}:{scroll_step}"
            )
            self._sleep_ms(cfg.scroll_settle_ms, jitter=True)
            shot_scroll = self._capture(
                helper, window_id, shot_dir, f"sub_scroll_{category}_{scroll_step}", keep_debug=keep_debug
            )
            overlay = detector.detect_sub_categories(shot_scroll, category)
            if not overlay.is_open:
                reopened, cat_click_pt = self._ensure_sub_overlay_open(
                    helper, detector, window_id, bounds, category, cat_click_pt, shot_dir, keep_debug=keep_debug
                )
                if reopened is None:
                    break
                overlay = reopened

        # Unvisited items if we didn't stop early due to max_items cap
        skipped = []
        if not _budget_exhausted():
            skipped = [it for it in target_items if it not in visited]
        return results, skipped

    def _persist_latest_state(
        self,
        outcome: ScanOutcome,
        previous_vacant_keys: set[tuple[str, str]],
    ) -> Path:
        self.config.ensure_runtime_dirs()
        out_path = self.config.latest_state_path
        payload = outcome.to_dict()
        # Annotate each vacancy with [新增] / [持续] for readability
        for entry in payload.get("vacancies", []):
            key = (entry.get("category"), entry.get("item_name"))
            entry["status_tag"] = "[持续]" if key in previous_vacant_keys else "[新增]"
        tmp = out_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, out_path)
        return out_path

    def _emit_exception_alert(
        self,
        notifier: MultiChannelNotifier,
        error_code: str,
        message: str,
        *,
        no_notify: bool,
    ) -> tuple[bool, list[ChannelDeliveryResult]]:
        if no_notify:
            return False, []
        return notifier.send_exception_alert(
            error_code,
            message,
            cooldown_minutes=self.config.scan.exception_alert_cooldown_minutes,
        )

    def run_scan(
        self,
        *,
        categories: Sequence[str] | None = None,
        items: Sequence[str] | None = None,
        max_items_per_category: int | None = None,
        max_total_items: int | None = None,
        dry_run: bool = False,
        no_notify: bool = False,
        no_sync: bool = False,
        debug_dir: str | Path | None = None,
    ) -> ScanOutcome:
        """Execute a single full (or filtered) stall-vacancy scan."""
        started_dt = datetime.now()
        started_iso = started_dt.isoformat(timespec="seconds")
        t0 = time.monotonic()

        self.config.ensure_runtime_dirs()
        target_map = resolve_target_items(
            enabled_categories=categories if categories is not None else self.config.scan.enabled_categories,
            include_items=items if items is not None else self.config.scan.include_items,
            exclude_items=self.config.scan.exclude_items,
        )
        # Order categories top-to-bottom by left-column position to minimize left-bar scrolling
        ordered_categories = sorted(
            target_map.keys(),
            key=lambda c: LEFT_CATEGORY_INDEX.get(c, 999),
        )

        # Build / attach persistent helper
        own_helper = self._external_helper is None
        helper: HelperClient
        if own_helper:
            binary = ensure_helper_built(
                self.config.base_dir,
                helper_binary=self.config.helper_binary,
                helper_source=self.config.helper_source,
                build_script=self.config.build_script,
            )
            helper = HelperClient(binary)
            helper.start()
        else:
            assert self._external_helper is not None
            helper = self._external_helper

        notifier = self._external_notifier or build_notifier(self.config, helper=helper)
        detector = StallDetector(helper, self.config.scan)

        keep_debug = debug_dir is not None
        temp_ctx: tempfile.TemporaryDirectory[str] | None = None
        if debug_dir is not None:
            shot_dir = Path(debug_dir).expanduser().resolve()
            shot_dir.mkdir(parents=True, exist_ok=True)
        else:
            temp_ctx = tempfile.TemporaryDirectory(prefix="mhxy_stall_")
            shot_dir = Path(temp_ctx.name)

        previous_frontmost_pid: int | None = None
        activated_game = False
        focus_lost = False

        def _finish(
            status: str,
            *,
            results: list[VacancyResult] | None = None,
            sellable_matches: list[SellableMatch] | None = None,
            skipped: list[str] | None = None,
            error_code: str = "",
            error_message: str = "",
            diag: ScreenDiagnosis | None = None,
            alert: FormattedAlert | None = None,
            notif_results: list[ChannelDeliveryResult] | None = None,
            exc_alert_sent: bool = False,
            state_file: str = "",
            github_sync: dict[str, Any] | None = None,
        ) -> ScanOutcome:
            res_list = results or []
            vac_list = [r for r in res_list if r.is_vacant]
            return ScanOutcome(
                status=status,
                started_at=started_iso,
                finished_at=datetime.now().isoformat(timespec="seconds"),
                duration_seconds=time.monotonic() - t0,
                results=res_list,
                vacancies=vac_list,
                sellable_matches=list(sellable_matches or []),
                skipped_items=skipped or [],
                error_code=error_code,
                error_message=error_message,
                screen_diagnosis=diag,
                alert=alert,
                notification_results=notif_results or [],
                exception_alert_sent=exc_alert_sent,
                state_file=state_file,
                github_sync=github_sync,
            )

        try:
            # 1. Pre-flight session & permission check
            session = helper.session_state()
            if session.get("screen_locked"):
                logger.info("macOS screen is locked; skipping scheduled scan cleanly.")
                return _finish("skipped_locked")

            if not session.get("screen_recording") or not session.get("accessibility"):
                missing = []
                if not session.get("screen_recording"):
                    missing.append("屏幕录制(Screen Recording)")
                if not session.get("accessibility"):
                    missing.append("辅助功能(Accessibility)")
                msg = f"缺少 macOS 系统权限：{', '.join(missing)}"
                sent, nres = self._emit_exception_alert(
                    notifier, "missing_permissions", msg, no_notify=no_notify or dry_run
                )
                return _finish(
                    "error",
                    error_code="missing_permissions",
                    error_message=msg,
                    notif_results=nres,
                    exc_alert_sent=sent,
                )

            front_pid = int(session.get("frontmost_pid") or 0)

            # 2. Locate MHXY game window
            win_info = helper.find_window(
                bundle_id=self.config.window.bundle_id,
                owner_fallback=self.config.window.owner_fallback,
            )
            if not win_info.get("found"):
                msg = (
                    f"未检测到运行中的《梦幻西游》客户端窗口"
                    f"（bundle_id={self.config.window.bundle_id}, owner={self.config.window.owner_fallback}）。"
                )
                sent, nres = self._emit_exception_alert(
                    notifier, "client_not_running", msg, no_notify=no_notify or dry_run
                )
                return _finish(
                    "error",
                    error_code="client_not_running",
                    error_message=msg,
                    notif_results=nres,
                    exc_alert_sent=sent,
                )

            game_pid = int(win_info["pid"])
            window_id = int(win_info["window_id"])
            bounds = WindowBounds.from_dict(win_info["bounds"])
            self._expected_game_pid = game_pid

            if front_pid > 0 and front_pid != game_pid:
                previous_frontmost_pid = front_pid

            # Dry-run: read-only screenshot + diagnosis without activating or clicking!
            if dry_run:
                diag: ScreenDiagnosis | None = None
                if win_info.get("is_onscreen"):
                    shot = self._capture(helper, window_id, shot_dir, "dry_run", keep_debug=keep_debug)
                    diag = detector.diagnose_screen(shot)
                return _finish("dry_run", diag=diag)

            # 3. Activate MHXY window (unminimizing if needed) and verify frontmost + visible bounds
            act = helper.activate_app(game_pid, wait_ms=self.config.window.activate_wait_ms)
            if act.get("bounds"):
                bounds = WindowBounds.from_dict(act["bounds"])
            is_frontmost = bool(act.get("is_frontmost"))
            is_onscreen = bool(act.get("is_onscreen"))

            if not is_frontmost or not is_onscreen or bounds.w < 200 or bounds.h < 200:
                # Retry once after a short settle
                self._sleep_ms(400)
                act = helper.activate_app(game_pid, wait_ms=self.config.window.activate_wait_ms)
                if act.get("bounds"):
                    bounds = WindowBounds.from_dict(act["bounds"])
                is_frontmost = bool(act.get("is_frontmost"))
                is_onscreen = bool(act.get("is_onscreen"))

            if not is_frontmost:
                msg = (
                    f"无法将《梦幻西游》窗口切到前台焦点（pid={game_pid}, is_frontmost=False），"
                    "已安全中止且未执行任何点击。"
                )
                sent, nres = self._emit_exception_alert(
                    notifier, "window_not_frontmost", msg, no_notify=no_notify
                )
                return _finish(
                    "error",
                    error_code="window_not_frontmost",
                    error_message=msg,
                    notif_results=nres,
                    exc_alert_sent=sent,
                )

            activated_game = True

            if not is_onscreen or bounds.w < 200 or bounds.h < 200:
                msg = f"无法将《梦幻西游》窗口切到前台可见状态（bounds={bounds}）。"
                sent, nres = self._emit_exception_alert(
                    notifier, "window_not_visible", msg, no_notify=no_notify
                )
                return _finish(
                    "error",
                    error_code="window_not_visible",
                    error_message=msg,
                    notif_results=nres,
                    exc_alert_sent=sent,
                )

            # Refresh window_id in case unminimizing recreated or updated window info
            win_refreshed = helper.find_window(
                bundle_id=self.config.window.bundle_id,
                owner_fallback=self.config.window.owner_fallback,
            )
            if win_refreshed.get("found"):
                window_id = int(win_refreshed["window_id"])
                bounds = WindowBounds.from_dict(win_refreshed["bounds"])

            # 4. Recover into 本服 -> 摆摊 -> 我要购买
            ok_ready, diag, recover_code, recover_err = self._recover_to_stall_ready(
                helper, detector, window_id, bounds, shot_dir, keep_debug=keep_debug
            )
            if not ok_ready:
                err_code = recover_code or "unrecognized_screen"
                sent, nres = self._emit_exception_alert(
                    notifier, err_code, recover_err, no_notify=no_notify
                )
                return _finish(
                    "error",
                    error_code=err_code,
                    error_message=recover_err,
                    diag=diag,
                    notif_results=nres,
                    exc_alert_sent=sent,
                )

            # 5. Scan all enabled categories
            all_results: list[VacancyResult] = []
            all_skipped: list[str] = []

            for cat_key in ordered_categories:
                cat_items = target_map[cat_key]
                rem_global: int | None = None
                if max_total_items is not None:
                    rem_global = max_total_items - len(all_results)
                    if rem_global <= 0:
                        break

                cat_res, cat_skipped = self._scan_category(
                    helper,
                    detector,
                    window_id,
                    bounds,
                    cat_key,
                    cat_items,
                    shot_dir,
                    max_items_for_category=max_items_per_category,
                    remaining_global_budget=rem_global,
                    keep_debug=keep_debug,
                )
                all_results.extend(cat_res)
                all_skipped.extend(cat_skipped)

            # 6. Pull authoritative cloud inventory (if configured), then diff, cross-match, persist, and notify
            if (
                not no_sync
                and self.config.github_sync.enabled
                and self.config.github_sync.pull_inventory_before_scan
            ):
                try:
                    pull_res = pull_cloud_inventory(self.config)
                    if pull_res.ok:
                        logger.info(
                            "Cloud inventory refreshed before matching (%s, %d items)",
                            pull_res.channel,
                            pull_res.inventory_total_items,
                        )
                    elif not pull_res.not_initialized:
                        logger.warning(
                            "Cloud inventory pull failed (using cached local inventory): %s",
                            pull_res.error,
                        )
                except Exception as exc:
                    logger.warning("Cloud inventory pull raised error (using local fallback): %s", exc)

            previous_vacant_keys = load_previous_vacant_keys(self.config.latest_state_path)
            inventory_state = InventoryStore(self.config.inventory_state_path).load()
            vacant_hits = [r for r in all_results if r.is_vacant]
            sellable_matches = match_vacancies_with_inventory(
                vacant_hits,
                inventory_state,
                previous_vacant_keys=previous_vacant_keys,
            )
            alert = format_vacancy_report(
                all_results,
                previous_vacant_keys=previous_vacant_keys,
                notify_on_empty=self.config.scan.notify_on_empty,
                title_prefix=self.config.notifications.title_prefix,
                sellable_matches=sellable_matches,
                notify_only_when_inventory_matches=self.config.scan.notify_only_when_inventory_matches,
            )

            outcome = _finish(
                "ok",
                results=all_results,
                sellable_matches=sellable_matches,
                skipped=all_skipped,
                diag=diag,
                alert=alert,
            )
            state_path = self._persist_latest_state(outcome, previous_vacant_keys)
            outcome.state_file = str(state_path)

            # 6b. Sync sanitized snapshot to GitHub BEFORE sending Bark push so tapping
            # the phone notification immediately displays fresh results on the web page.
            if (
                not no_sync
                and self.config.github_sync.enabled
                and self.config.github_sync.auto_sync_after_scan
            ):
                try:
                    gh_res = sync_to_github(self.config, source="scan_once")
                    outcome.github_sync = gh_res.to_dict()
                except Exception as exc:
                    logger.warning("Auto GitHub sync after scan failed: %s", exc)
                    outcome.github_sync = {"ok": False, "error": str(exc)}

            notif_results: list[ChannelDeliveryResult] = []
            if not no_notify and alert.should_send:
                notif_results = notifier.send(
                    alert.title,
                    alert.body,
                    subtitle=alert.subtitle,
                    event="vacancy_alert",
                    extra_data={
                        "vacant_count": alert.vacant_count,
                        "new_count": alert.new_count,
                        "continued_count": alert.continued_count,
                        "sellable_match_count": len(sellable_matches),
                        "sellable_matches": [m.to_dict() for m in sellable_matches],
                        "vacancies": [r.to_dict() for r in vacant_hits],
                    },
                )
            outcome.notification_results = notif_results
            state_path = self._persist_latest_state(outcome, previous_vacant_keys)
            outcome.state_file = str(state_path)
            if keep_debug:
                (shot_dir / "scan_outcome.json").write_text(
                    json.dumps(outcome.to_dict(), ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
            return outcome

        except FocusLostError as exc:
            focus_lost = True
            logger.warning("FOCUS LOST ABORT: %s", exc)
            sent, nres = self._emit_exception_alert(
                notifier, "focus_lost", str(exc), no_notify=no_notify or dry_run
            )
            return _finish(
                "error",
                error_code="focus_lost",
                error_message=str(exc),
                notif_results=nres,
                exc_alert_sent=sent,
            )
        except UnsafeScreenError as exc:
            logger.warning("UNSAFE/UNRECOVERABLE SCREEN ABORT [%s]: %s", exc.error_code, exc)
            sent, nres = self._emit_exception_alert(
                notifier, exc.error_code, str(exc), no_notify=no_notify or dry_run
            )
            return _finish(
                "error",
                error_code=exc.error_code,
                error_message=str(exc),
                diag=exc.diagnosis,
                notif_results=nres,
                exc_alert_sent=sent,
            )
        except SafetyViolationError as exc:
            logger.error("SAFETY FENCE ABORT: %s", exc)
            sent, nres = self._emit_exception_alert(
                notifier, "safety_violation", str(exc), no_notify=no_notify or dry_run
            )
            return _finish(
                "error",
                error_code="safety_violation",
                error_message=str(exc),
                notif_results=nres,
                exc_alert_sent=sent,
            )
        except Exception as exc:
            logger.exception("Unexpected scan error")
            sent, nres = self._emit_exception_alert(
                notifier, "scan_exception", str(exc), no_notify=no_notify or dry_run
            )
            return _finish(
                "error",
                error_code="scan_exception",
                error_message=str(exc),
                notif_results=nres,
                exc_alert_sent=sent,
            )
        finally:
            self._expected_game_pid = None
            # Restore previous frontmost app only if we activated MHXY and user did not steal focus
            if (
                activated_game
                and not focus_lost
                and self.config.window.restore_previous_app
                and previous_frontmost_pid is not None
            ):
                try:
                    helper.restore_app(previous_frontmost_pid)
                except Exception as exc:
                    logger.warning("Failed to restore previous app pid=%s: %s", previous_frontmost_pid, exc)
            if own_helper:
                helper.close()
            if temp_ctx is not None:
                temp_ctx.cleanup()
