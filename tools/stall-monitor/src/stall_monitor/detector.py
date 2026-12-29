"""Visual state classification, category parsing, and stall vacancy detection."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
import re
from typing import Any, Mapping, Sequence

from .catalog import (
    CATEGORY_SPECS,
    get_category_display_name,
    match_item_name_in_listing,
    match_left_category,
    match_subcategory_item,
    normalize_category_key,
)
from .config import ScanConfig
from .geometry import (
    FORBIDDEN_ZONES,
    LEFT_CAT_SAFE_X,
    LEFT_CAT_SAFE_Y,
    LISTING_SLOT_RECTS,
    POINT_SAFE_BACKDROP,
    ROI_FULL_CONTENT,
    ROI_HEADER_BANNER,
    ROI_HUD_LEFT,
    ROI_HUD_RIGHT,
    ROI_HUD_TOP,
    ROI_LEFT_CATEGORIES,
    ROI_LEFT_SEARCH,
    ROI_LISTING_GRID,
    ROI_LOAD_CHECK,
    ROI_NPC_DIALOG,
    ROI_PAGINATION,
    ROI_RIGHT_TAB_BAITAN,
    ROI_RIGHT_TAB_SHANGCHENG,
    ROI_RIGHT_TAB_SHANGHUI,
    ROI_RIGHT_TABS,
    ROI_SUB_GRID,
    ROI_SUB_HEADER,
    ROI_TOP_TABS,
    ROI_TRANSIENT_POPUP,
    SUB_GRID_SAFE_X,
    SUB_GRID_SAFE_Y,
    listing_icon_region_dicts,
    tab_state_region_dicts,
)


class ScreenState(str, Enum):
    STALL_READY = "stall_ready"  # 摆摊 -> 我要购买 -> 本服
    STALL_WRONG_SCOPE = "stall_wrong_scope"  # 摆摊 -> 我要购买 -> 跨服 (or non-本服)
    STALL_WRONG_TOP_TAB = "stall_wrong_top_tab"  # 摆摊 -> 我要出售 / 公示物品
    TRADE_MODAL_OTHER_TAB = "trade_modal_other_tab"  # 商会 / 商城 / 充值
    MAIN_HUD = "main_hud"  # Game world HUD (商城 icon visible)
    MAIN_HUD_NPC_OVERLAY = "main_hud_npc_overlay"  # Main HUD obscured by NPC dialogue
    OBSTRUCTING_POPUP = "obstructing_popup"  # Benign modal/announcement/panel with safe dismiss target
    UNSAFE_VERIFICATION = "unsafe_verification"  # Verification / CAPTCHA / security check -> HARD ABORT
    UNSAFE_LOGIN_DISCONNECT = "unsafe_login_disconnect"  # Login / disconnect / server maintenance -> HARD ABORT
    UNSAFE_COMBAT = "unsafe_combat"  # Active battle -> HARD ABORT
    UNSAFE_CONFIRM_PAYMENT = "unsafe_confirm_payment"  # Payment / purchase / destructive confirm -> HARD ABORT
    UNKNOWN = "unknown"  # Truly unrecognized screen -> ABORT with diagnostic text & screenshot


UNSAFE_ABORT_STATES: frozenset[ScreenState] = frozenset(
    {
        ScreenState.UNSAFE_VERIFICATION,
        ScreenState.UNSAFE_LOGIN_DISCONNECT,
        ScreenState.UNSAFE_COMBAT,
        ScreenState.UNSAFE_CONFIRM_PAYMENT,
    }
)


@dataclass(frozen=True)
class DismissTarget:
    """Verified non-destructive UI target for closing a benign obstructing overlay."""

    kind: str  # "text_button", "close_x", "backdrop"
    label: str
    norm_x: float
    norm_y: float
    score: float = 1.0


@dataclass
class ScreenDiagnosis:
    state: ScreenState
    is_benfu: bool | None = None
    benfu_blue_delta: float | None = None
    is_buy_tab: bool | None = None
    buy_tab_blue_delta: float | None = None
    sub_overlay_open: bool = False
    sub_overlay_category: str | None = None
    pagination: tuple[int, int] | None = None
    pagination_raw: str = ""
    transient_popups: list[str] = field(default_factory=list)
    anchors_found: list[str] = field(default_factory=list)
    dismiss_targets: list[DismissTarget] = field(default_factory=list)
    unsafe_reason: str = ""
    unsafe_keywords: list[str] = field(default_factory=list)
    screen_text_preview: list[str] = field(default_factory=list)
    close_buttons_found: int = 0


@dataclass
class VisibleUIItem:
    name: str
    norm_cx: float
    norm_cy: float
    confidence: float
    box: dict[str, float]
    safe_to_click: bool


@dataclass
class SubCategoryOverlayState:
    is_open: bool
    header_text: str
    detected_category: str | None
    items: list[VisibleUIItem]


@dataclass
class SlotCard:
    slot_index: int
    occupied: bool
    std_rgb: float
    std_luma: float
    name: str | None = None
    price: int | None = None
    stack_count: int | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "slot_index": self.slot_index,
            "occupied": self.occupied,
            "std_rgb": round(self.std_rgb, 2),
            "std_luma": round(self.std_luma, 2),
            "name": self.name,
            "price": self.price,
            "stack_count": self.stack_count,
        }


@dataclass
class VacancyResult:
    category: str
    item_name: str
    is_vacant: bool
    occupied_slots: int
    empty_slots: int
    page_current: int | None
    page_total: int | None
    pagination_text: str
    prices: list[int] = field(default_factory=list)
    min_price: int | None = None
    max_price: int | None = None
    stack_counts: list[int] = field(default_factory=list)
    slots: list[SlotCard] = field(default_factory=list)
    loading_visible: bool = False
    blocking_popups: list[str] = field(default_factory=list)
    non_blocking_popups: list[str] = field(default_factory=list)
    matched_item_name: bool = False
    empty_state_text_visible: bool = False
    reason: str = ""

    @property
    def category_display(self) -> str:
        return get_category_display_name(self.category)

    def to_dict(self) -> dict[str, Any]:
        return {
            "category": self.category,
            "category_display": self.category_display,
            "item_name": self.item_name,
            "is_vacant": self.is_vacant,
            "occupied_slots": self.occupied_slots,
            "empty_slots": self.empty_slots,
            "page_current": self.page_current,
            "page_total": self.page_total,
            "pagination_text": self.pagination_text,
            "prices": list(self.prices),
            "min_price": self.min_price,
            "max_price": self.max_price,
            "stack_counts": list(self.stack_counts),
            "matched_item_name": self.matched_item_name,
            "reason": self.reason,
            "slots": [s.to_dict() for s in self.slots],
        }


# ---------------------------------------------------------------------------
# Pure OCR & Vacancy Parsing Helpers (directly unit-testable without macOS)
# ---------------------------------------------------------------------------
_PAGINATION_RE = re.compile(r"([0-9oO]{1,3})\s*[/／|]\s*([0-9oO]{1,3})")
# MHXY gold prices are always integers; Vision zh-Hans OCR sometimes reads the thousands comma
# as ',', '，', '.', '.，', or '、' (e.g. '4.341', '4.，200').
_GROUPED_PRICE_RE = re.compile(r"(?<!\d)(\d{1,3}(?:[,，\.、']+\d{3})+)(?!\d)")
_PRICE_SEP_RE = re.compile(r"[,，\.、']+")
_PLAIN_PRICE_RE = re.compile(r"(?<!\d)(\d{3,8})(?!\d)")
_STACK_COUNT_RE = re.compile(r"^\s*(\d{1,3})\s*$")

_LOADING_KEYWORDS = ("逛摊中", "请稍候", "请稍后", "加载中")
_BLOCKING_POPUP_KEYWORDS = ("天命之弈", "前往参与")
_NON_BLOCKING_POPUP_KEYWORDS = ("家园彩蛋", "拾取")
_EMPTY_LISTING_KEYWORDS = ("暂无", "没有相关", "还没有关注")
_IGNORED_CARD_TEXTS = {"单价", "珍品", "家园彩蛋", "拾取", "天命之弈", "前往参与"}

# Strict hard-abort screen classification keywords (NEVER clicked or dismissed!)
_UNSAFE_VERIFICATION_KEYWORDS = (
    "验证码",
    "安全验证",
    "安全校验",
    "人机验证",
    "行为验证",
    "图形验证",
    "滑动验证",
    "滑块验证",
    "拼图验证",
    "点选验证",
    "依次点击",
    "按顺序点击",
    "点击下方",
    "请输入验证",
    "身份验证",
    "验证身份",
    "验证失败",
    "请完成验证",
    "拖动滑块",
    "安全锁",
    "将军令",
    "密保",
    "防沉迷",
    "异常检测",
    "答题验证",
    "防外挂",
)

_UNSAFE_LOGIN_DISCONNECT_KEYWORDS = (
    "进入游戏",
    "开始游戏",
    "切换账号",
    "切换帐号",
    "扫码登录",
    "账号登录",
    "帐号登录",
    "用户登录",
    "选择服务器",
    "断线",
    "已断开",
    "连接已断开",
    "网络连接已断开",
    "重新连接",
    "正在重连",
    "网络异常",
    "网络中断",
    "连接服务器失败",
    "服务器正在维护",
    "停服维护中",
    "被挤下线",
    "异地登录",
    "在其他设备登录",
    "登录已过期",
    "实名认证",
)

_UNSAFE_COMBAT_DIRECT_KEYWORDS = (
    "取消自动",
    "自动战斗",
    "当前回合",
    "等待其他玩家",
    "战斗中无法",
)
_UNSAFE_COMBAT_STRICT_ANCHORS = ("逃跑", "捕捉", "保护", "召唤")
_UNSAFE_COMBAT_ALL_ANCHORS = (
    "逃跑",
    "捕捉",
    "保护",
    "召唤",
    "防御",
    "法术",
    "特技",
    "法宝",
    "药品",
    "自动",
)
_TRADE_STALL_EXCLUSION_KEYWORDS = ("摆摊", "我要购买", "低级兽诀", "低级内丹")

_UNSAFE_CONFIRM_PAYMENT_KEYWORDS = (
    "确认购买",
    "确认支付",
    "支付密码",
    "立即支付",
    "微信支付",
    "支付宝",
    "购买确认",
    "确认充值",
    "确认出售",
    "确认丢弃",
    "确认删除",
    "确认分解",
    "确认放生",
    "是否购买",
    "是否花费",
    "是否消耗",
    "消费确认",
    "解锁安全锁",
)

# Strictly non-destructive dismiss text labels (NEVER includes 确定/确认/前往/购买/充值/领取)
_PRIMARY_DISMISS_BUTTON_TEXTS = frozenset(
    {
        "关闭",
        "取消",
        "暂不",
        "暂不开启",
        "暂不参与",
        "暂不需要",
        "暂不领取",
        "稍后再说",
        "下次再说",
        "以后再说",
        "不感兴趣",
        "残忍离开",
    }
)
_SECONDARY_DISMISS_BUTTON_TEXTS = frozenset({"我知道了", "知道了", "返回"})
_BACKDROP_DISMISS_CUES = (
    "点击空白处关闭",
    "点击任意位置关闭",
    "点击任意处关闭",
    "点击空白区域关闭",
    "点击任意区域关闭",
    "点击屏幕关闭",
    "点击屏幕继续",
    "点击空白处继续",
    "轻触屏幕继续",
)
_DANGER_OVERLAP_TEXTS = ("购买", "充值", "出售", "支付", "确认", "确定", "仙玉", "丢弃", "删除")
_BUTTON_TEXT_STRIP_RE = re.compile(r"[\s\[\]【】()（）<>《》「」·•.,。!！?？:：]+")
_HANZI_ONLY_RE = re.compile(r"[^\u4e00-\u9fff]+")
_OTHER_TRADE_BANNER_LABELS = ("商会", "商城", "充值")


def _clean_button_label(text: str) -> str:
    return _BUTTON_TEXT_STRIP_RE.sub("", text).strip()


def _match_other_trade_banner(ocr_items: Sequence[Mapping[str, Any]] | None) -> str | None:
    """Match a concise trade-modal header (`· 商会 ·`, `· 商城 ·`, `· 充值 ·`), rejecting long promo titles."""
    if not ocr_items:
        return None
    obs_hanzi: list[str] = []
    for obs in ocr_items:
        hz = _HANZI_ONLY_RE.sub("", str(obs.get("text", "")))
        if not hz:
            continue
        obs_hanzi.append(hz)
        # Trade modal title is 2 chars (occasionally +1 adjacent red seal char misread as Hanzi)
        if len(hz) <= 3:
            for label in _OTHER_TRADE_BANNER_LABELS:
                if label in hz:
                    return label
    joined_hz = "".join(obs_hanzi)
    if 2 <= len(joined_hz) <= 4:
        for label in _OTHER_TRADE_BANNER_LABELS:
            if label in joined_hz:
                return label
    return None


def extract_text_preview(
    ocr_items: Sequence[Mapping[str, Any]] | None,
    *,
    limit: int = 12,
) -> list[str]:
    """Extract concise, deduplicated OCR text snippets for diagnostics and alerts."""
    preview: list[str] = []
    seen: set[str] = set()
    for obs in ocr_items or ():
        txt = str(obs.get("text", "")).strip()
        if not txt or txt in seen:
            continue
        seen.add(txt)
        preview.append(txt[:32])
        if len(preview) >= limit:
            break
    return preview


def classify_unsafe_screen(
    ocr_items: Sequence[Mapping[str, Any]] | None,
) -> tuple[ScreenState, list[str], str] | None:
    """Detect screens that MUST hard-abort immediately without clicking anything.

    Priority:
      1. Anti-bot / CAPTCHA / security verification (`UNSAFE_VERIFICATION`)
      2. Login / disconnect / server maintenance (`UNSAFE_LOGIN_DISCONNECT`)
      3. Payment / purchase / destructive confirmation (`UNSAFE_CONFIRM_PAYMENT`)
      4. Active combat / battle (`UNSAFE_COMBAT`)
    """
    if not ocr_items:
        return None

    raw_texts = [str(obs.get("text", "")).strip() for obs in ocr_items if str(obs.get("text", "")).strip()]
    if not raw_texts:
        return None
    joined = " ".join(raw_texts)
    compact = "".join(raw_texts)

    verif_hits = [kw for kw in _UNSAFE_VERIFICATION_KEYWORDS if kw in joined or kw in compact]
    if verif_hits:
        return (
            ScreenState.UNSAFE_VERIFICATION,
            verif_hits,
            f"检测到验证/安全校验界面（关键词: {', '.join(verif_hits[:4])}），禁止自动操作，已安全中止",
        )

    login_hits = [kw for kw in _UNSAFE_LOGIN_DISCONNECT_KEYWORDS if kw in joined or kw in compact]
    if login_hits:
        return (
            ScreenState.UNSAFE_LOGIN_DISCONNECT,
            login_hits,
            f"检测到登录/断线/维护界面（关键词: {', '.join(login_hits[:4])}），已安全中止",
        )

    pay_hits = [kw for kw in _UNSAFE_CONFIRM_PAYMENT_KEYWORDS if kw in joined or kw in compact]
    if pay_hits:
        return (
            ScreenState.UNSAFE_CONFIRM_PAYMENT,
            pay_hits,
            f"检测到消费/确认弹窗（关键词: {', '.join(pay_hits[:4])}），为避免误操作已安全中止",
        )

    combat_direct = [kw for kw in _UNSAFE_COMBAT_DIRECT_KEYWORDS if kw in joined or kw in compact]
    if combat_direct:
        return (
            ScreenState.UNSAFE_COMBAT,
            combat_direct,
            f"检测到战斗界面（关键词: {', '.join(combat_direct[:4])}），已安全中止",
        )

    if not any(ex in joined for ex in _TRADE_STALL_EXCLUSION_KEYWORDS):
        # Match short standalone combat HUD labels to avoid prose mentions inside announcements
        short_labels = {_clean_button_label(t) for t in raw_texts if len(_clean_button_label(t)) <= 4}
        strict_hits = [kw for kw in _UNSAFE_COMBAT_STRICT_ANCHORS if kw in short_labels]
        all_hits = [kw for kw in _UNSAFE_COMBAT_ALL_ANCHORS if kw in short_labels]
        if (len(strict_hits) >= 2 and len(all_hits) >= 2) or (
            len(strict_hits) >= 1 and len(all_hits) >= 3
        ):
            return (
                ScreenState.UNSAFE_COMBAT,
                all_hits,
                f"检测到战斗操作栏（关键词: {', '.join(all_hits[:4])}），已安全中止",
            )

    return None


def find_safe_dismiss_targets(
    ocr_items: Sequence[Mapping[str, Any]] | None,
    close_buttons: Sequence[Mapping[str, Any]] | None,
    *,
    exclude_stall_close_x: bool = False,
) -> list[DismissTarget]:
    """Collect ordered, strictly non-destructive dismiss targets for benign overlays.

    Priority:
      1. Explicit refusal/dismiss text buttons (`关闭`, `取消`, `暂不*`, `稍后再说`, ...)
      2. Visually verified MHXY red `×` close buttons (`style == "red_x"`)
      3. Visually verified light `×` on dark badge (`style == "light_x_on_dark"`)
      4. Secondary safe acknowledge/back text buttons (`我知道了`, `知道了`, `返回`)
      5. Explicit backdrop-dismiss cue (`点击空白处关闭` / `点击屏幕继续` -> `POINT_SAFE_BACKDROP`)
    """
    primary_text_targets: list[DismissTarget] = []
    secondary_text_targets: list[DismissTarget] = []
    backdrop_targets: list[DismissTarget] = []
    danger_boxes: list[tuple[float, float, float, float]] = []

    for obs in ocr_items or ():
        text = str(obs.get("text", "")).strip()
        if not text:
            continue
        box = obs.get("box")
        cleaned = _clean_button_label(text)

        if isinstance(box, Mapping):
            bx = float(box.get("x", 0.0))
            by = float(box.get("y", 0.0))
            bw = float(box.get("w", 0.0))
            bh = float(box.get("h", 0.0))
            cx, cy = bx + bw * 0.5, by + bh * 0.5
            conf = float(obs.get("confidence", 0.8))

            if any(dk in cleaned for dk in _DANGER_OVERLAP_TEXTS) and len(cleaned) <= 8:
                danger_boxes.append((bx - 0.005, by - 0.005, bx + bw + 0.005, by + bh + 0.005))

            if 0.06 <= cy <= 0.94 and 0.02 <= cx <= 0.98 and len(cleaned) <= 6:
                if cleaned in _PRIMARY_DISMISS_BUTTON_TEXTS:
                    primary_text_targets.append(
                        DismissTarget(
                            kind="text_button",
                            label=cleaned,
                            norm_x=cx,
                            norm_y=cy,
                            score=min(1.0, max(0.5, conf)),
                        )
                    )
                elif cleaned in _SECONDARY_DISMISS_BUTTON_TEXTS:
                    secondary_text_targets.append(
                        DismissTarget(
                            kind="text_button",
                            label=cleaned,
                            norm_x=cx,
                            norm_y=cy,
                            score=min(1.0, max(0.5, conf)),
                        )
                    )

        for cue in _BACKDROP_DISMISS_CUES:
            if cue in text or cue in cleaned:
                if not backdrop_targets:
                    backdrop_targets.append(
                        DismissTarget(
                            kind="backdrop",
                            label=cue,
                            norm_x=POINT_SAFE_BACKDROP.x,
                            norm_y=POINT_SAFE_BACKDROP.y,
                            score=0.80,
                        )
                    )
                break

    def _overlaps_danger(px: float, py: float) -> bool:
        return any(x1 <= px <= x2 and y1 <= py <= y2 for (x1, y1, x2, y2) in danger_boxes)

    red_x_targets: list[DismissTarget] = []
    bright_x_targets: list[DismissTarget] = []
    light_x_targets: list[DismissTarget] = []
    for btn in close_buttons or ():
        cx = float(btn.get("cx", 0.0))
        cy = float(btn.get("cy", 0.0))
        score = float(btn.get("score", 0.0))
        style = str(btn.get("style", "close_x"))
        if not (0.055 <= cy <= 0.92 and 0.02 <= cx <= 0.98):
            continue
        if exclude_stall_close_x and FORBIDDEN_ZONES["dialog_close_x"].contains(cx, cy):
            continue
        if _overlaps_danger(cx, cy):
            continue
        target = DismissTarget(
            kind="close_x",
            label=f"{style}({cx:.2f},{cy:.2f})",
            norm_x=cx,
            norm_y=cy,
            score=score,
        )
        if style == "red_x":
            red_x_targets.append(target)
        elif style == "bright_x":
            bright_x_targets.append(target)
        else:
            light_x_targets.append(target)

    red_x_targets.sort(key=lambda t: t.score, reverse=True)
    bright_x_targets.sort(key=lambda t: t.score, reverse=True)
    light_x_targets.sort(key=lambda t: t.score, reverse=True)
    primary_text_targets.sort(key=lambda t: t.score, reverse=True)
    secondary_text_targets.sort(key=lambda t: t.score, reverse=True)

    ordered = (
        primary_text_targets
        + red_x_targets
        + bright_x_targets
        + light_x_targets
        + secondary_text_targets
        + backdrop_targets
    )

    # Deduplicate overlapping targets within 0.03 normalized distance
    deduped: list[DismissTarget] = []
    for cand in ordered:
        if any(
            ((cand.norm_x - prev.norm_x) ** 2 + (cand.norm_y - prev.norm_y) ** 2) ** 0.5 < 0.03
            for prev in deduped
        ):
            continue
        deduped.append(cand)
    return deduped


def _join_ocr_text(items: Sequence[Mapping[str, Any]] | None) -> str:
    if not items:
        return ""
    return " ".join(str(x.get("text", "")).strip() for x in items if str(x.get("text", "")).strip())


def parse_pagination(ocr_items: Sequence[Mapping[str, Any]] | None) -> tuple[tuple[int, int] | None, str]:
    """Parse pagination label like `1/1`, `0/0`, `1/4` from pagination ROI OCR items."""
    if not ocr_items:
        return None, ""
    raw_texts = [str(x.get("text", "")).strip() for x in ocr_items if str(x.get("text", "")).strip()]
    joined = " ".join(raw_texts)
    for candidate in (*raw_texts, joined):
        m = _PAGINATION_RE.search(candidate)
        if not m:
            continue
        left_s = m.group(1).replace("O", "0").replace("o", "0")
        right_s = m.group(2).replace("O", "0").replace("o", "0")
        if left_s.isdigit() and right_s.isdigit():
            cur, total = int(left_s), int(right_s)
            if 0 <= cur <= 999 and 0 <= total <= 999:
                return (cur, total), f"{cur}/{total}"
    return None, joined


def evaluate_vacancy(
    pagination: tuple[int, int] | None,
    occupied_slots: int,
) -> tuple[bool, int, int, str]:
    """Apply locked-in MHXY vacancy rule (#7, #10, #13).

    Returns `(is_vacant, normalized_occupied_slots, empty_slots, reason)`.
    - Vacant (`可转金`) iff:
        `(pagination == (0, 0))` OR `(pagination == (1, 1) and occupied_slots < 8)`
        (0..7 occupied slots; even 1 empty slot like 7/8 counts as vacant!).
    - Not Vacant iff:
        `pagination == (1, N)` with `N >= 2` OR `occupied_slots >= 8` (including `1/1` with 8/8!).
    """
    clamped = max(0, min(8, int(occupied_slots)))

    if pagination == (0, 0):
        return True, 0, 8, "pagination 0/0 (0/8 occupied, 8 empty)"

    if pagination is not None:
        cur, total = pagination
        if total == 0:
            return True, 0, 8, f"pagination {cur}/{total} (empty)"
        if total >= 2:
            # Multi-page stall means Page 1 is completely full (8/8).
            return False, max(clamped, 8), 0, f"multi-page {cur}/{total} (full)"
        if cur == 1 and total == 1:
            if clamped < 8:
                return True, clamped, 8 - clamped, f"1/1 with {clamped}/8 occupied ({8 - clamped} empty)"
            return False, 8, 0, "1/1 with 8/8 full (no empty slots)"
        # Any other unexpected single-page state
        if clamped < 8:
            return True, clamped, 8 - clamped, f"pagination {cur}/{total} with {clamped}/8 occupied"
        return False, 8, 0, f"pagination {cur}/{total} with 8/8 full"

    # Fallback when pagination text could not be OCR'd
    if clamped < 8:
        return True, clamped, 8 - clamped, f"pagination unreadable, {clamped}/8 occupied"
    return False, 8, 0, "pagination unreadable, 8/8 occupied"


def detect_popups_and_loading(
    *ocr_groups: Sequence[Mapping[str, Any]] | None,
) -> tuple[bool, list[str], list[str], bool]:
    """Detect loading toast, blocking popups, non-blocking popups, and empty-state text."""
    combined = " ".join(_join_ocr_text(g) for g in ocr_groups)
    loading = any(kw in combined for kw in _LOADING_KEYWORDS)
    blocking = [kw for kw in _BLOCKING_POPUP_KEYWORDS if kw in combined]
    non_blocking = [kw for kw in _NON_BLOCKING_POPUP_KEYWORDS if kw in combined]
    empty_text = any(kw in combined for kw in _EMPTY_LISTING_KEYWORDS)
    return loading, blocking, non_blocking, empty_text


def _extract_price_from_text(text: str, *, rel_x: float) -> int | None:
    """Extract integer gold price from a card OCR string, never confusing icon stack counts."""
    m_grouped = _GROUPED_PRICE_RE.search(text)
    if m_grouped:
        return int(_PRICE_SEP_RE.sub("", m_grouped.group(1)))
    # Without thousands separator, require text to sit right of the icon box (or carry '单价')
    if rel_x >= 0.28 or "单价" in text:
        m_plain = _PLAIN_PRICE_RE.search(text)
        if m_plain:
            val = int(m_plain.group(1))
            if val >= 100:
                return val
    return None


def _box_center(box: Mapping[str, Any]) -> tuple[float, float]:
    x = float(box.get("x", 0.0))
    y = float(box.get("y", 0.0))
    w = float(box.get("w", 0.0))
    h = float(box.get("h", 0.0))
    return (x + w * 0.5, y + h * 0.5)


def parse_listing_cards(
    grid_ocr: Sequence[Mapping[str, Any]] | None,
    slot_stats: Mapping[int, tuple[float, float]],
    *,
    category: str,
    expected_item: str,
    std_rgb_threshold: float = 22.0,
    std_luma_threshold: float = 18.0,
    force_empty: bool = False,
) -> tuple[list[SlotCard], bool]:
    """Combine 8-slot icon pixel stats with listing-grid OCR to build structured `SlotCard`s.

    Returns `(slots_0_to_7, any_title_matched_expected_item)`.
    """
    cat_key = normalize_category_key(category)
    is_stackable = CATEGORY_SPECS[cat_key].is_stackable

    # Assign OCR observations to slots 0..7 based on box center
    per_slot_obs: dict[int, list[tuple[str, float, float]]] = {i: [] for i in range(8)}
    for obs in grid_ocr or ():
        text = str(obs.get("text", "")).strip()
        if not text or any(ign in text for ign in _IGNORED_CARD_TEXTS if ign != "单价"):
            continue
        box = obs.get("box")
        if not isinstance(box, Mapping):
            continue
        cx, cy = _box_center(box)
        for idx, rect in enumerate(LISTING_SLOT_RECTS):
            if rect.contains(cx, cy):
                rel_x = (cx - rect.x1) / rect.w if rect.w > 0 else 0.0
                rel_y = (cy - rect.y1) / rect.h if rect.h > 0 else 0.0
                per_slot_obs[idx].append((text, rel_x, rel_y))
                break

    slots: list[SlotCard] = []
    any_matched = False

    for idx in range(8):
        std_rgb, std_luma = slot_stats.get(idx, (0.0, 0.0))
        if force_empty:
            slots.append(
                SlotCard(slot_index=idx, occupied=False, std_rgb=std_rgb, std_luma=std_luma)
            )
            continue

        pixel_occupied = (std_rgb >= std_rgb_threshold) and (std_luma >= std_luma_threshold)

        card_name: str | None = None
        card_price: int | None = None
        card_stack: int | None = None
        title_matches = False

        for text, rel_x, rel_y in per_slot_obs[idx]:
            # Check stack quantity badge at bottom-right corner of the icon (法宝精华)
            if is_stackable and rel_x < 0.28 and rel_y >= 0.42:
                m_stack = _STACK_COUNT_RE.match(text)
                if m_stack:
                    val = int(m_stack.group(1))
                    if 1 <= val <= 999:
                        card_stack = val
                        continue

            # Check price (lower half or contains grouped digits/单价 right of icon)
            parsed_price = _extract_price_from_text(text, rel_x=rel_x)
            if parsed_price is not None and (
                rel_y >= 0.38 or "单价" in text or _GROUPED_PRICE_RE.search(text) is not None
            ):
                if card_price is None:
                    card_price = parsed_price
                # If the same OCR box contains both title and price, still allow title check below

            # Check item title (upper half, right of icon, non-numeric)
            if rel_x >= 0.22 and rel_y <= 0.65:
                stripped = text.replace("单价", "").strip()
                if stripped and not re.fullmatch(r"[\d,，\.、'\s]+", stripped):
                    if match_item_name_in_listing(stripped, expected_item, cat_key):
                        card_name = expected_item
                        title_matches = True
                    elif card_name is None and stripped not in _IGNORED_CARD_TEXTS:
                        card_name = stripped

        # Cross-verify occupancy:
        # Primary signal is icon pixel variance (immune to 家园彩蛋 on Slot 7 right edge).
        # Safety net: if a very low-contrast icon is slightly below threshold (>=12) AND OCR found
        # BOTH matching item title AND valid price inside the card, count it occupied.
        occupied = pixel_occupied or (
            std_rgb >= 12.0 and title_matches and card_price is not None
        )

        if not occupied:
            # Never emit stray popup text/numbers from empty slots
            card_name = None
            card_price = None
            card_stack = None
        elif title_matches:
            any_matched = True

        slots.append(
            SlotCard(
                slot_index=idx,
                occupied=occupied,
                std_rgb=std_rgb,
                std_luma=std_luma,
                name=card_name,
                price=card_price,
                stack_count=card_stack,
            )
        )

    return slots, any_matched


def _extract_sub_overlay_category(header_text: str) -> str | None:
    cleaned = header_text.replace("兽决", "兽诀")
    if "低级兽诀" in cleaned:
        return "低级兽诀"
    if "低级内丹" in cleaned:
        return "低级内丹"
    if "法宝" in cleaned:
        return "法宝"
    return None


class StallDetector:
    """High-level visual analyzer using a persistent `HelperClient`."""

    def __init__(self, helper: Any, scan_config: ScanConfig | None = None) -> None:
        self.helper = helper
        self.cfg = scan_config or ScanConfig()

    def _inspect_full_screen_overlay(
        self,
        image_path: str | Path,
        *,
        close_buttons: Sequence[Mapping[str, Any]] | None,
        anchors: list[str],
        exclude_stall_close_x: bool = False,
    ) -> ScreenDiagnosis:
        """Full-screen OCR + visual close-button analysis for unknown/obstructed screens."""
        full_ocr: list[Mapping[str, Any]] = []
        detected_buttons = list(close_buttons or ())
        try:
            resp = self.helper.ocr(
                str(image_path),
                rois=[ROI_FULL_CONTENT.to_dict("full_content")],
            )
            full_ocr = list(((resp.get("results", {}) or {}).get("full_content", []) or ()))
        except Exception:
            full_ocr = []

        preview = extract_text_preview(full_ocr)
        unsafe = classify_unsafe_screen(full_ocr)
        if unsafe is not None:
            unsafe_state, keywords, reason = unsafe
            return ScreenDiagnosis(
                state=unsafe_state,
                anchors_found=list(anchors),
                unsafe_reason=reason,
                unsafe_keywords=keywords,
                screen_text_preview=preview,
                close_buttons_found=len(detected_buttons),
            )

        dismiss_targets = find_safe_dismiss_targets(
            full_ocr,
            detected_buttons,
            exclude_stall_close_x=exclude_stall_close_x,
        )
        if dismiss_targets:
            popup_anchors = list(anchors) + [f"dismiss:{t.label}" for t in dismiss_targets[:3]]
            return ScreenDiagnosis(
                state=ScreenState.OBSTRUCTING_POPUP,
                anchors_found=popup_anchors,
                dismiss_targets=dismiss_targets,
                screen_text_preview=preview,
                close_buttons_found=len(detected_buttons),
            )

        return ScreenDiagnosis(
            state=ScreenState.UNKNOWN,
            anchors_found=list(anchors),
            screen_text_preview=preview,
            close_buttons_found=len(detected_buttons),
        )

    def diagnose_screen(
        self,
        image_path: str | Path,
        *,
        force_overlay_check: bool = False,
    ) -> ScreenDiagnosis:
        """Classify the current MHXY window state (including obstructing popups & unsafe screens)."""
        rois = [
            ROI_HEADER_BANNER.to_dict("header_banner"),
            ROI_TOP_TABS.to_dict("top_tabs"),
            ROI_RIGHT_TABS.to_dict("right_tabs"),
            ROI_RIGHT_TAB_SHANGHUI.to_dict("right_tab_shanghui"),
            ROI_RIGHT_TAB_BAITAN.to_dict("right_tab_baitan"),
            ROI_RIGHT_TAB_SHANGCHENG.to_dict("right_tab_shangcheng"),
            ROI_LEFT_SEARCH.to_dict("left_search"),
            ROI_SUB_HEADER.to_dict("sub_header"),
            ROI_PAGINATION.to_dict("pagination"),
            ROI_HUD_TOP.to_dict("hud_top"),
            ROI_HUD_LEFT.to_dict("hud_left"),
            ROI_HUD_RIGHT.to_dict("hud_right"),
            ROI_NPC_DIALOG.to_dict("npc_dialog"),
        ]
        regions = tab_state_region_dicts()
        resp = self.helper.inspect_image(
            str(image_path),
            rois=rois,
            regions=regions,
            detect_close_buttons=True,
        )
        ocr_map = resp.get("ocr", {}) or {}
        reg_map = resp.get("regions", {}) or {}
        close_buttons = resp.get("close_buttons", []) or []

        header_obs = ocr_map.get("header_banner")
        header_txt = _join_ocr_text(header_obs)
        top_tabs_txt = _join_ocr_text(ocr_map.get("top_tabs"))
        right_tab_parts = [
            _join_ocr_text(ocr_map.get(k))
            for k in (
                "right_tabs",
                "right_tab_shanghui",
                "right_tab_baitan",
                "right_tab_shangcheng",
            )
        ]
        right_tabs_compact = "".join(p.replace(" ", "") for p in right_tab_parts if p)
        search_txt = _join_ocr_text(ocr_map.get("left_search"))
        sub_header_txt = _join_ocr_text(ocr_map.get("sub_header"))
        hud_top_txt = _join_ocr_text(ocr_map.get("hud_top"))
        hud_left_txt = _join_ocr_text(ocr_map.get("hud_left"))
        hud_right_txt = _join_ocr_text(ocr_map.get("hud_right"))
        npc_txt = _join_ocr_text(ocr_map.get("npc_dialog"))

        pagination, pagination_raw = parse_pagination(ocr_map.get("pagination"))
        _, blocking_popups, non_blocking_popups, _ = detect_popups_and_loading(
            ocr_map.get("npc_dialog")
        )

        # Compute deterministic Benfu/Kuafu and Buy-tab blue channel deltas
        benfu_reg = reg_map.get("benfu_bg")
        kuafu_reg = reg_map.get("kuafu_bg")
        benfu_delta: float | None = None
        is_benfu: bool | None = None
        if isinstance(benfu_reg, Mapping) and isinstance(kuafu_reg, Mapping):
            benfu_delta = float(benfu_reg["mean_b"]) - float(kuafu_reg["mean_b"])
            is_benfu = benfu_delta >= self.cfg.benfu_blue_delta_threshold

        buy_reg = reg_map.get("buy_tab_bg")
        sell_reg = reg_map.get("sell_tab_bg")
        buy_delta: float | None = None
        is_buy_tab: bool | None = None
        if isinstance(buy_reg, Mapping) and isinstance(sell_reg, Mapping):
            buy_delta = float(buy_reg["mean_b"]) - float(sell_reg["mean_b"])
            is_buy_tab = buy_delta >= self.cfg.buy_tab_blue_delta_threshold

        # Detect dark modal scrim covering the 摆摊 window (empirically bright parchment has mean_r >= 220)
        stall_dimmed = (
            isinstance(benfu_reg, Mapping)
            and isinstance(buy_reg, Mapping)
            and max(float(benfu_reg.get("mean_r", 255.0)), float(buy_reg.get("mean_r", 255.0))) < 150.0
        )

        anchors: list[str] = []
        sub_overlay_open = ("选择" in sub_header_txt and "分类" in sub_header_txt) or (
            "商品分类" in sub_header_txt
        )
        sub_overlay_cat = _extract_sub_overlay_category(sub_header_txt) if sub_overlay_open else None

        # 1. Check Trade Modal FIRST (because NPC dialogue may sit behind an open 摆摊 modal!)
        has_baitan_banner = "摆摊" in header_txt
        has_stall_top_tabs = any(k in top_tabs_txt for k in ("我要购买", "我要出售", "公示物品"))
        has_search = "搜索" in search_txt
        right_tab_hits = sum(1 for k in ("商会", "摆摊", "商城", "充值") if k in right_tabs_compact)
        has_trade_modal_close_x = any(
            str(b.get("style", "")) == "red_x"
            and FORBIDDEN_ZONES["dialog_close_x"].contains(
                float(b.get("cx", 0.0)), float(b.get("cy", 0.0))
            )
            for b in close_buttons
        )

        if has_baitan_banner:
            anchors.append("banner:摆摊")
        if has_stall_top_tabs:
            anchors.append("top_tabs:摆摊")
        if has_search:
            anchors.append("left:搜索")
        if right_tab_hits >= 2:
            anchors.append(f"right_tabs:{right_tab_hits}")

        is_stall_modal = (
            has_baitan_banner
            or has_stall_top_tabs
            or (has_search and right_tab_hits >= 2 and pagination is not None)
        )
        if is_stall_modal:
            # If dimmed by a modal scrim or explicitly requested, check for an overlay on top of 摆摊
            if stall_dimmed or force_overlay_check:
                overlay_diag = self._inspect_full_screen_overlay(
                    image_path,
                    close_buttons=close_buttons,
                    anchors=anchors,
                    exclude_stall_close_x=True,
                )
                if overlay_diag.state in UNSAFE_ABORT_STATES or (
                    overlay_diag.state == ScreenState.OBSTRUCTING_POPUP and stall_dimmed
                ):
                    return overlay_diag

            if is_buy_tab is False and "我要购买" in top_tabs_txt:
                return ScreenDiagnosis(
                    state=ScreenState.STALL_WRONG_TOP_TAB,
                    is_benfu=is_benfu,
                    benfu_blue_delta=benfu_delta,
                    is_buy_tab=is_buy_tab,
                    buy_tab_blue_delta=buy_delta,
                    sub_overlay_open=sub_overlay_open,
                    sub_overlay_category=sub_overlay_cat,
                    pagination=pagination,
                    pagination_raw=pagination_raw,
                    transient_popups=blocking_popups + non_blocking_popups,
                    anchors_found=anchors,
                    close_buttons_found=len(close_buttons),
                )
            if is_benfu is False:
                return ScreenDiagnosis(
                    state=ScreenState.STALL_WRONG_SCOPE,
                    is_benfu=False,
                    benfu_blue_delta=benfu_delta,
                    is_buy_tab=is_buy_tab,
                    buy_tab_blue_delta=buy_delta,
                    sub_overlay_open=sub_overlay_open,
                    sub_overlay_category=sub_overlay_cat,
                    pagination=pagination,
                    pagination_raw=pagination_raw,
                    transient_popups=blocking_popups + non_blocking_popups,
                    anchors_found=anchors,
                    close_buttons_found=len(close_buttons),
                )
            return ScreenDiagnosis(
                state=ScreenState.STALL_READY,
                is_benfu=is_benfu,
                benfu_blue_delta=benfu_delta,
                is_buy_tab=is_buy_tab,
                buy_tab_blue_delta=buy_delta,
                sub_overlay_open=sub_overlay_open,
                sub_overlay_category=sub_overlay_cat,
                pagination=pagination,
                pagination_raw=pagination_raw,
                transient_popups=blocking_popups + non_blocking_popups,
                anchors_found=anchors,
                close_buttons_found=len(close_buttons),
            )

        # Other trade modal tab (商会 / 商城 / 充值) with right vertical 摆摊 tab visible
        other_trade_banner = _match_other_trade_banner(header_obs)
        is_other_trade_modal = (
            other_trade_banner is not None
            and (right_tab_hits >= 1 or has_trade_modal_close_x)
        ) or (right_tab_hits >= 2 and "摆摊" in right_tabs_compact)
        if is_other_trade_modal:
            if other_trade_banner is not None:
                anchors.append(f"banner:{other_trade_banner}")
            anchors.append("trade_modal:other_tab")
            if stall_dimmed or force_overlay_check:
                overlay_diag = self._inspect_full_screen_overlay(
                    image_path,
                    close_buttons=close_buttons,
                    anchors=anchors,
                    exclude_stall_close_x=True,
                )
                if overlay_diag.state in UNSAFE_ABORT_STATES or (
                    overlay_diag.state == ScreenState.OBSTRUCTING_POPUP and stall_dimmed
                ):
                    return overlay_diag
            return ScreenDiagnosis(
                state=ScreenState.TRADE_MODAL_OTHER_TAB,
                anchors_found=anchors,
                close_buttons_found=len(close_buttons),
            )

        # 2. Check Main HUD (and centered popup / NPC overlay on top of Main HUD)
        hud_anchors: list[str] = []
        for kw in ("指引", "活动", "排行", "挂机", "社群"):
            if kw in hud_top_txt:
                hud_anchors.append(f"hud_top:{kw}")
        for kw in ("福利", "商城", "节日活动"):
            if kw in hud_left_txt:
                hud_anchors.append(f"hud_left:{kw}")
        for kw in ("任务", "队伍", "包裹", "日常", "挑战"):
            if kw in hud_right_txt:
                hud_anchors.append(f"hud_right:{kw}")

        has_npc_overlay = any(kw in npc_txt for kw in ("请选择要做的事", "请选择"))

        if len(hud_anchors) >= 2 or ("hud_left:商城" in hud_anchors and len(hud_anchors) >= 1):
            # If a modal close button is visible over HUD (or forced after a failed HUD click), inspect it!
            if close_buttons or force_overlay_check:
                overlay_diag = self._inspect_full_screen_overlay(
                    image_path,
                    close_buttons=close_buttons,
                    anchors=hud_anchors,
                    exclude_stall_close_x=False,
                )
                if overlay_diag.state in UNSAFE_ABORT_STATES:
                    return overlay_diag
                if overlay_diag.state == ScreenState.OBSTRUCTING_POPUP:
                    # Ignore standalone non-blocking 家园彩蛋 corner widget unless overlay check was forced
                    is_only_egg_widget = (
                        not force_overlay_check
                        and len(overlay_diag.dismiss_targets) == 1
                        and overlay_diag.dismiss_targets[0].kind == "close_x"
                        and overlay_diag.dismiss_targets[0].label.startswith("light_x_on_dark")
                        and any("家园彩蛋" in s for s in overlay_diag.screen_text_preview)
                    )
                    if not is_only_egg_widget:
                        return overlay_diag

            state = ScreenState.MAIN_HUD_NPC_OVERLAY if has_npc_overlay else ScreenState.MAIN_HUD
            if has_npc_overlay:
                hud_anchors.append("npc_overlay")
            return ScreenDiagnosis(
                state=state,
                anchors_found=hud_anchors,
                close_buttons_found=len(close_buttons),
            )

        if has_npc_overlay and len(hud_anchors) >= 1:
            hud_anchors.append("npc_overlay")
            return ScreenDiagnosis(
                state=ScreenState.MAIN_HUD_NPC_OVERLAY,
                anchors_found=hud_anchors,
                close_buttons_found=len(close_buttons),
            )

        # 3. Unrecognized by narrow ROIs -> run full-screen OCR + visual close-button inspector!
        return self._inspect_full_screen_overlay(
            image_path,
            close_buttons=close_buttons,
            anchors=anchors + hud_anchors,
            exclude_stall_close_x=False,
        )

    def detect_left_categories(self, image_path: str | Path) -> list[VisibleUIItem]:
        """OCR the left scrollable category bar and return matched visible categories."""
        resp = self.helper.ocr(str(image_path), rois=[ROI_LEFT_CATEGORIES.to_dict("left_cats")])
        obs_list = (resp.get("results", {}) or {}).get("left_cats", []) or []

        best_by_name: dict[str, VisibleUIItem] = {}
        for obs in obs_list:
            text = str(obs.get("text", "")).strip()
            matched = match_left_category(text)
            if not matched:
                continue
            box = obs.get("box")
            if not isinstance(box, Mapping):
                continue
            cx, cy = _box_center(box)
            # Center X of the left category button (~495/2388 = 0.2073) is safer than text edge
            click_x = max(LEFT_CAT_SAFE_X[0], min(LEFT_CAT_SAFE_X[1], cx))
            safe = LEFT_CAT_SAFE_Y[0] <= cy <= LEFT_CAT_SAFE_Y[1]
            conf = float(obs.get("confidence", 0.0))
            item = VisibleUIItem(
                name=matched,
                norm_cx=click_x,
                norm_cy=cy,
                confidence=conf,
                box={k: float(box[k]) for k in ("x", "y", "w", "h")},
                safe_to_click=safe,
            )
            prev = best_by_name.get(matched)
            if prev is None or (item.safe_to_click and not prev.safe_to_click) or conf > prev.confidence:
                best_by_name[matched] = item

        return sorted(best_by_name.values(), key=lambda x: x.norm_cy)

    def detect_sub_categories(self, image_path: str | Path, category: str) -> SubCategoryOverlayState:
        """OCR the 2-column sub-category overlay and return visible matched items."""
        cat_key = normalize_category_key(category)
        rois = [
            ROI_SUB_HEADER.to_dict("sub_header"),
            ROI_SUB_GRID.to_dict("sub_grid"),
        ]
        resp = self.helper.ocr(str(image_path), rois=rois)
        results = resp.get("results", {}) or {}
        header_txt = _join_ocr_text(results.get("sub_header"))
        grid_obs = results.get("sub_grid", []) or []

        is_open = ("选择" in header_txt and "分类" in header_txt) or ("商品分类" in header_txt)
        detected_cat = _extract_sub_overlay_category(header_txt)

        best_by_name: dict[str, VisibleUIItem] = {}
        for obs in grid_obs:
            text = str(obs.get("text", "")).strip()
            matched = match_subcategory_item(text, cat_key, include_non_targets=True)
            if not matched:
                continue
            box = obs.get("box")
            if not isinstance(box, Mapping):
                continue
            cx, cy = _box_center(box)
            safe = (
                SUB_GRID_SAFE_X[0] <= cx <= SUB_GRID_SAFE_X[1]
                and SUB_GRID_SAFE_Y[0] <= cy <= SUB_GRID_SAFE_Y[1]
            )
            conf = float(obs.get("confidence", 0.0))
            item = VisibleUIItem(
                name=matched,
                norm_cx=cx,
                norm_cy=cy,
                confidence=conf,
                box={k: float(box[k]) for k in ("x", "y", "w", "h")},
                safe_to_click=safe,
            )
            prev = best_by_name.get(matched)
            if prev is None or (item.safe_to_click and not prev.safe_to_click) or conf > prev.confidence:
                best_by_name[matched] = item

        # Order row-by-row (bucket y by ~0.04 normalized height), left-to-right
        ordered = sorted(best_by_name.values(), key=lambda it: (round(it.norm_cy / 0.05), it.norm_cx))
        return SubCategoryOverlayState(
            is_open=is_open,
            header_text=header_txt,
            detected_category=detected_cat,
            items=ordered,
        )

    def inspect_listing_page(
        self,
        image_path: str | Path,
        category: str,
        expected_item: str,
        *,
        force_full_ocr: bool = False,
    ) -> VacancyResult:
        """Inspect a stall listing screenshot for loading state, occupancy, vacancy, and prices."""
        cat_key = normalize_category_key(category)
        fast_rois = [
            ROI_PAGINATION.to_dict("pagination"),
            ROI_LOAD_CHECK.to_dict("load_check"),
            ROI_TRANSIENT_POPUP.to_dict("transient_popup"),
        ]
        if force_full_ocr:
            fast_rois.append(ROI_LISTING_GRID.to_dict("listing_grid"))

        icon_regions = listing_icon_region_dicts()
        resp = self.helper.inspect_image(str(image_path), rois=fast_rois, regions=icon_regions)
        ocr_map = resp.get("ocr", {}) or {}
        reg_map = resp.get("regions", {}) or {}

        pagination, pagination_raw = parse_pagination(ocr_map.get("pagination"))
        loading_visible, blocking_popups, non_blocking_popups, empty_text_visible = (
            detect_popups_and_loading(
                ocr_map.get("load_check"),
                ocr_map.get("transient_popup"),
                ocr_map.get("listing_grid"),
            )
        )

        # Extract per-slot icon std stats
        slot_stats: dict[int, tuple[float, float]] = {}
        pixel_occupied_count = 0
        for idx in range(8):
            reg = reg_map.get(f"slot_icon_{idx}", {}) or {}
            std_rgb = float(reg.get("std_rgb", 0.0))
            std_luma = float(reg.get("std_luma", 0.0))
            slot_stats[idx] = (std_rgb, std_luma)
            if (
                std_rgb >= self.cfg.slot_std_rgb_threshold
                and std_luma >= self.cfg.slot_std_luma_threshold
            ):
                pixel_occupied_count += 1

        force_empty = pagination == (0, 0) or (empty_text_visible and pixel_occupied_count == 0)
        prelim_occupied = 0 if force_empty else pixel_occupied_count
        prelim_vacant, _, _, _ = evaluate_vacancy(pagination, prelim_occupied)

        # Check if expected item name already appears in fast load_check ROI
        load_check_obs = ocr_map.get("load_check", []) or []
        fast_matched = any(
            match_item_name_in_listing(str(o.get("text", "")), expected_item, cat_key)
            for o in load_check_obs
        )

        # Run full listing-grid OCR when needed (always on vacant, 1/1, 0/0, <8 slots, or force_full_ocr)
        grid_obs = ocr_map.get("listing_grid")
        need_grid_ocr = (
            grid_obs is None
            and not loading_visible
            and (
                force_full_ocr
                or prelim_vacant
                or pagination in ((1, 1), (0, 0), None)
                or pixel_occupied_count < 8
            )
        )
        if need_grid_ocr:
            grid_resp = self.helper.ocr(
                str(image_path),
                rois=[ROI_LISTING_GRID.to_dict("listing_grid")],
            )
            grid_obs = (grid_resp.get("results", {}) or {}).get("listing_grid", []) or []

        slots, grid_matched = parse_listing_cards(
            grid_obs if grid_obs is not None else load_check_obs,
            slot_stats,
            category=cat_key,
            expected_item=expected_item,
            std_rgb_threshold=self.cfg.slot_std_rgb_threshold,
            std_luma_threshold=self.cfg.slot_std_luma_threshold,
            force_empty=force_empty,
        )

        occupied_slots = 0 if force_empty else sum(1 for s in slots if s.occupied)
        is_vacant, norm_occupied, empty_slots, reason = evaluate_vacancy(pagination, occupied_slots)

        prices = [s.price for s in slots if s.occupied and s.price is not None]
        stack_counts = [s.stack_count for s in slots if s.occupied and s.stack_count is not None]

        return VacancyResult(
            category=cat_key,
            item_name=expected_item,
            is_vacant=is_vacant,
            occupied_slots=norm_occupied,
            empty_slots=empty_slots,
            page_current=pagination[0] if pagination is not None else None,
            page_total=pagination[1] if pagination is not None else None,
            pagination_text=pagination_raw,
            prices=prices,
            min_price=min(prices) if prices else None,
            max_price=max(prices) if prices else None,
            stack_counts=stack_counts,
            slots=slots,
            loading_visible=loading_visible,
            blocking_popups=blocking_popups,
            non_blocking_popups=non_blocking_popups,
            matched_item_name=fast_matched or grid_matched,
            empty_state_text_visible=empty_text_visible,
            reason=reason,
        )

    def analyze_listing_image(
        self,
        image_path: str | Path,
        category: str,
        expected_item: str,
    ) -> VacancyResult:
        """Full-detail listing inspection (always parses listing grid prices & stack counts)."""
        return self.inspect_listing_page(
            image_path,
            category,
            expected_item,
            force_full_ocr=True,
        )
