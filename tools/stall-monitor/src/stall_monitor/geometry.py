"""Normalized window geometry, ROIs, pixel regions, and strict click safety fence.

All normalized coordinates are in top-left `[0.0, 1.0]` space calibrated against the
verified `2388 x 1732` Retina (`1194 x 866` pt @ 2x) `梦幻西游` iOS-on-Mac window.
"""

from __future__ import annotations

from dataclasses import dataclass


REF_WIDTH: float = 2388.0
REF_HEIGHT: float = 1732.0


def _nx(px: float) -> float:
    return px / REF_WIDTH


def _ny(py: float) -> float:
    return py / REF_HEIGHT


@dataclass(frozen=True)
class NormPoint:
    """Normalized `[0.0, 1.0]` point relative to the game window."""

    x: float
    y: float


@dataclass(frozen=True)
class NormRect:
    """Normalized `[0.0, 1.0]` top-left rectangle `(x, y, w, h)`."""

    x: float
    y: float
    w: float
    h: float

    @property
    def x1(self) -> float:
        return self.x

    @property
    def y1(self) -> float:
        return self.y

    @property
    def x2(self) -> float:
        return self.x + self.w

    @property
    def y2(self) -> float:
        return self.y + self.h

    @property
    def cx(self) -> float:
        return self.x + self.w * 0.5

    @property
    def cy(self) -> float:
        return self.y + self.h * 0.5

    def contains(self, px: float, py: float) -> bool:
        return self.x1 <= px <= self.x2 and self.y1 <= py <= self.y2

    def to_dict(self, name: str) -> dict[str, object]:
        return {
            "name": name,
            "x": round(self.x, 6),
            "y": round(self.y, 6),
            "w": round(self.w, 6),
            "h": round(self.h, 6),
        }

    @classmethod
    def from_px(cls, x1: float, y1: float, x2: float, y2: float) -> "NormRect":
        return cls(
            x=_nx(x1),
            y=_ny(y1),
            w=_nx(x2 - x1),
            h=_ny(y2 - y1),
        )


@dataclass(frozen=True)
class WindowBounds:
    """Window bounds in macOS global screen points (top-left origin)."""

    x: float
    y: float
    w: float
    h: float

    @classmethod
    def from_dict(cls, data: dict[str, object]) -> "WindowBounds":
        return cls(
            x=float(data["x"]),
            y=float(data["y"]),
            w=float(data["w"]),
            h=float(data["h"]),
        )


@dataclass(frozen=True)
class DragVector:
    """Normalized touch-drag start and end points."""

    start: NormPoint
    end: NormPoint


class SafetyViolationError(RuntimeError):
    """Raised whenever an automation click or drag targets a forbidden UI zone."""

    def __init__(self, message: str, *, zone_name: str, point: tuple[float, float]) -> None:
        super().__init__(message)
        self.zone_name = zone_name
        self.point = point


# ---------------------------------------------------------------------------
# Hardcoded Click Safety Fence (checked before EVERY click and drag!)
# ---------------------------------------------------------------------------
# Calibrated against 2388x1732 reference screenshots (#5, #7, #10).
FORBIDDEN_ZONES: dict[str, NormRect] = {
    # Top macOS window titlebar & traffic lights (y < 0.05)
    "macos_titlebar": NormRect(0.0, 0.0, 1.0, 0.05),
    # Top tabs inside 摆摊 (我要出售, 公示物品)
    "sell_tab": NormRect(0.285, 0.210, 0.143, 0.066),
    "publicity_tab": NormRect(0.430, 0.210, 0.143, 0.066),
    # Bottom bar danger buttons: gold '+', 关注, 购买
    "gold_plus": NormRect(0.305, 0.798, 0.041, 0.052),
    "follow_button": NormRect(0.545, 0.795, 0.165, 0.085),
    "buy_button": NormRect(0.710, 0.795, 0.165, 0.085),
    # Right vertical trade tabs EXCEPT 摆摊 (y=0.401..0.517 is allowed for recovery)
    "right_shanghui_tab": NormRect(0.870, 0.280, 0.070, 0.116),
    "right_shangcheng_tab": NormRect(0.870, 0.518, 0.070, 0.109),
    "right_chongzhi_tab": NormRect(0.868, 0.627, 0.074, 0.113),
    # In-game modal close '×' button (we leave client inside 摆摊)
    "dialog_close_x": NormRect(0.842, 0.145, 0.054, 0.070),
}


def find_forbidden_zone(norm_x: float, norm_y: float) -> str | None:
    """Return the name of the forbidden zone containing `(norm_x, norm_y)`, or None."""
    if not (0.0 <= norm_x <= 1.0 and 0.0 <= norm_y <= 1.0):
        return "out_of_window_bounds"
    for name, rect in FORBIDDEN_ZONES.items():
        if rect.contains(norm_x, norm_y):
            return name
    return None


def assert_safe_point(norm_x: float, norm_y: float, context: str = "") -> None:
    """Raise `SafetyViolationError` if `(norm_x, norm_y)` falls inside any forbidden zone."""
    hit = find_forbidden_zone(norm_x, norm_y)
    if hit is not None:
        ctx = f" [{context}]" if context else ""
        raise SafetyViolationError(
            f"Safety fence blocked action{ctx}: normalized point ({norm_x:.4f}, {norm_y:.4f}) "
            f"is inside forbidden zone '{hit}'",
            zone_name=hit,
            point=(norm_x, norm_y),
        )


def assert_safe_dismiss_point(norm_x: float, norm_y: float, context: str = "") -> None:
    """Validate a popup-dismissal click target (used ONLY outside active stall browsing).

    Still strictly blocks out-of-window coordinates and the macOS titlebar/traffic lights,
    while allowing verified modal close buttons (`×`, `关闭`, `取消`, etc.) positioned
    anywhere inside the game content viewport.
    """
    if not (0.0 <= norm_x <= 1.0 and 0.0 <= norm_y <= 1.0):
        ctx = f" [{context}]" if context else ""
        raise SafetyViolationError(
            f"Safety fence blocked dismiss action{ctx}: normalized point ({norm_x:.4f}, {norm_y:.4f}) "
            "is outside window bounds",
            zone_name="out_of_window_bounds",
            point=(norm_x, norm_y),
        )
    if FORBIDDEN_ZONES["macos_titlebar"].contains(norm_x, norm_y):
        ctx = f" [{context}]" if context else ""
        raise SafetyViolationError(
            f"Safety fence blocked dismiss action{ctx}: normalized point ({norm_x:.4f}, {norm_y:.4f}) "
            "is inside forbidden zone 'macos_titlebar'",
            zone_name="macos_titlebar",
            point=(norm_x, norm_y),
        )


def assert_safe_drag(
    norm_x1: float,
    norm_y1: float,
    norm_x2: float,
    norm_y2: float,
    context: str = "",
) -> None:
    """Verify start, midpoint, and end of a drag vector are outside all forbidden zones."""
    assert_safe_point(norm_x1, norm_y1, context=f"{context}:drag_start" if context else "drag_start")
    assert_safe_point(
        (norm_x1 + norm_x2) * 0.5,
        (norm_y1 + norm_y2) * 0.5,
        context=f"{context}:drag_mid" if context else "drag_mid",
    )
    assert_safe_point(norm_x2, norm_y2, context=f"{context}:drag_end" if context else "drag_end")


def norm_to_screen(
    bounds: WindowBounds,
    norm_x: float,
    norm_y: float,
    *,
    check_safety: bool = True,
    context: str = "",
) -> tuple[float, float]:
    """Convert normalized `[0, 1]` window coordinates to global screen points."""
    if check_safety:
        assert_safe_point(norm_x, norm_y, context=context)
    return (
        bounds.x + norm_x * bounds.w,
        bounds.y + norm_y * bounds.h,
    )


# ---------------------------------------------------------------------------
# Verified Safe Navigation Click Targets & Scroll Drags
# ---------------------------------------------------------------------------
POINT_BUY_TAB = NormPoint(_nx(502), _ny(422))  # 我要购买
POINT_BENFU_TAB = NormPoint(_nx(235), _ny(780))  # 本服
POINT_RIGHT_BAITAN_TAB = NormPoint(_nx(2155), _ny(795))  # Right vertical 摆摊 tab
POINT_HUD_SHANGCHENG = NormPoint(_nx(75), _ny(465))  # Main HUD left green-coin 商城 icon
# Neutral open margin below macOS titlebar, outside modal dialogs and all HUD/trade danger zones
POINT_SAFE_BACKDROP = NormPoint(_nx(1528), _ny(165))

# Left category column touch drags (card interior x=478)
DRAG_LEFT_DOWN = DragVector(
    start=NormPoint(_nx(478), _ny(1220)),
    end=NormPoint(_nx(478), _ny(720)),
)
DRAG_LEFT_UP = DragVector(
    start=NormPoint(_nx(478), _ny(720)),
    end=NormPoint(_nx(478), _ny(1220)),
)
DRAG_LEFT_NUDGE_DOWN = DragVector(
    start=NormPoint(_nx(478), _ny(1080)),
    end=NormPoint(_nx(478), _ny(820)),
)
DRAG_LEFT_NUDGE_UP = DragVector(
    start=NormPoint(_nx(478), _ny(820)),
    end=NormPoint(_nx(478), _ny(1080)),
)

# Sub-category 2-column grid touch drags (~2.5 rows = 525px @ 210px pitch -> >=1 row overlap!)
# Starts inside card interior (x=1150, y in [720, 1245]), never on the gutter (x=1380).
DRAG_SUB_DOWN = DragVector(
    start=NormPoint(_nx(1150), _ny(1245)),
    end=NormPoint(_nx(1150), _ny(720)),
)
DRAG_SUB_UP = DragVector(
    start=NormPoint(_nx(1150), _ny(720)),
    end=NormPoint(_nx(1150), _ny(1245)),
)

# Safe vertical click bounds (avoiding clipped top/bottom cards in scrollable viewports)
LEFT_CAT_SAFE_X: tuple[float, float] = (_nx(325), _nx(665))
LEFT_CAT_SAFE_Y: tuple[float, float] = (_ny(645), _ny(1320))

SUB_GRID_SAFE_X: tuple[float, float] = (_nx(740), _nx(2025))
SUB_GRID_SAFE_Y: tuple[float, float] = (_ny(635), _ny(1325))


# ---------------------------------------------------------------------------
# Named Vision OCR ROIs
# ---------------------------------------------------------------------------
# Extra padding around the ornate gold banner keeps Vision OCR reliable across resolutions & JPEG/PNG.
ROI_HEADER_BANNER = NormRect.from_px(840, 200, 1548, 395)  # · 摆摊 · / 商会 / 商城 / 充值
ROI_TOP_TABS = NormRect.from_px(330, 365, 1390, 480)  # 我要购买 / 我要出售 / 公示物品
ROI_RIGHT_TABS = NormRect.from_px(2080, 480, 2240, 1270)  # Legacy combined strip (商会 / 摆摊 / 商城 / 充值)
# Individual vertical right-tab ROIs (Vision fails to read 4 stacked vertical lanterns in one strip)
ROI_RIGHT_TAB_SHANGHUI = NormRect(0.879, 0.297, 0.044, 0.088)
ROI_RIGHT_TAB_BAITAN = NormRect(0.879, 0.411, 0.044, 0.088)
ROI_RIGHT_TAB_SHANGCHENG = NormRect(0.879, 0.525, 0.044, 0.088)
ROI_LEFT_SEARCH = NormRect.from_px(310, 500, 680, 610)  # 搜索
ROI_LEFT_CATEGORIES = NormRect.from_px(310, 610, 685, 1370)  # Scrollable left categories
ROI_SUB_HEADER = NormRect.from_px(720, 495, 2050, 615)  # 选择<分类>商品分类
ROI_SUB_GRID = NormRect.from_px(720, 610, 2050, 1365)  # 2-col sub-category overlay
ROI_LISTING_GRID = NormRect.from_px(715, 505, 2055, 1370)  # 4x2 stall listings
ROI_LOAD_CHECK = NormRect.from_px(720, 510, 2050, 1140)  # Slot 0 + center loading toast
ROI_PAGINATION = NormRect.from_px(940, 1405, 1145, 1505)  # 1/1, 0/0, 1/4
ROI_TRANSIENT_POPUP = NormRect.from_px(720, 1100, 2160, 1530)  # 天命之弈 / 家园彩蛋

# Main HUD & NPC overlay anchors (verified in #10)
ROI_HUD_TOP = NormRect.from_px(420, 65, 1340, 230)  # 指引 / 活动 / 排行 / 挂机 / 社群
ROI_HUD_LEFT = NormRect.from_px(0, 240, 360, 570)  # 福利 / 商城 / 节日活动
ROI_HUD_RIGHT = NormRect.from_px(1900, 250, 2388, 1550)  # 任务 / 队伍 / 包裹
ROI_NPC_DIALOG = NormRect.from_px(100, 1180, 1950, 1710)  # 请选择要做的事
# Full in-game content area excluding macOS window titlebar (for unknown-screen/popup diagnosis)
ROI_FULL_CONTENT = NormRect(0.0, 0.05, 1.0, 0.95)


# ---------------------------------------------------------------------------
# 8 Fixed Stall Listing Slots (4 rows x 2 columns) & Icon Pixel Regions
# ---------------------------------------------------------------------------
_SLOT_COLS_PX: tuple[tuple[int, int], ...] = ((725, 1375), (1388, 2038))
_SLOT_ROWS_PX: tuple[tuple[int, int], ...] = (
    (515, 718),
    (728, 932),
    (942, 1146),
    (1156, 1360),
)

LISTING_SLOT_RECTS: tuple[NormRect, ...] = tuple(
    NormRect.from_px(x1, y1, x2, y2)
    for (y1, y2) in _SLOT_ROWS_PX
    for (x1, x2) in _SLOT_COLS_PX
)

# Icon box [x1+25:x1+165, y1+30:y1+170] — immune to 家园彩蛋 clipping right side of Slot 7!
LISTING_ICON_REGIONS: tuple[NormRect, ...] = tuple(
    NormRect.from_px(x1 + 25, y1 + 30, x1 + 165, y1 + 170)
    for (y1, y2) in _SLOT_ROWS_PX
    for (x1, x2) in _SLOT_COLS_PX
)

# Deterministic tab-highlight pixel patches (clean parchment above tab text)
REGION_BENFU_BG = NormRect.from_px(215, 650, 265, 700)  # 本服 tab top parchment
REGION_KUAFU_BG = NormRect.from_px(215, 960, 265, 1020)  # 跨服 tab top parchment
REGION_BUY_TAB_BG = NormRect.from_px(375, 405, 420, 440)  # 我要购买 left parchment
REGION_SELL_TAB_BG = NormRect.from_px(720, 405, 765, 440)  # 我要出售 left parchment


def listing_icon_region_dicts() -> list[dict[str, object]]:
    """Build `mhxy_helper` region list for all 8 slot icon boxes."""
    return [rect.to_dict(f"slot_icon_{idx}") for idx, rect in enumerate(LISTING_ICON_REGIONS)]


def tab_state_region_dicts() -> list[dict[str, object]]:
    """Build `mhxy_helper` region list for 本服/跨服 and 我要购买 highlight checks."""
    return [
        REGION_BENFU_BG.to_dict("benfu_bg"),
        REGION_KUAFU_BG.to_dict("kuafu_bg"),
        REGION_BUY_TAB_BG.to_dict("buy_tab_bg"),
        REGION_SELL_TAB_BG.to_dict("sell_tab_bg"),
    ]
