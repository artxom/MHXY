"""Canonical MHXY stall target catalog (102 items across 3 categories) and name normalization."""

from __future__ import annotations

from dataclasses import dataclass
import re
from typing import Iterable, Mapping, Sequence


@dataclass(frozen=True)
class CategorySpec:
    """Metadata for a monitored top-level stall category under 本服."""

    key: str  # Exact left-column label in game UI ("低级兽诀", "低级内丹", "法宝")
    display_name: str  # Friendly display name for reports ("低级兽诀", "低级内丹", "法宝精华")
    left_tab_label: str  # Left category label in game UI
    is_stackable: bool  # True for 法宝精华 (cards display 单价 and icon stack quantity)
    items: tuple[str, ...]
    aliases: tuple[str, ...] = ()
    non_target_subitems: tuple[str, ...] = ()


# Complete left category order under 本服 (23 entries, top-to-bottom, verified in #7)
ALL_LEFT_CATEGORIES: tuple[str, ...] = (
    "关注",
    "珍品召唤灵",
    "珍品装备",
    "器灵",
    "装备打造",
    "星印",
    "轮回令",
    "召唤灵装备",
    "高级兽诀",
    "低级兽诀",
    "药品",
    "烹饪",
    "临时符",
    "制造符",
    "任务道具",
    "奇珍异宝",
    "变身卡",
    "法宝",
    "星辰晶石",
    "坐骑纹饰",
    "高级内丹",
    "低级内丹",
    "子女相关",
)

LEFT_CATEGORY_INDEX: dict[str, int] = {
    name: idx for idx, name in enumerate(ALL_LEFT_CATEGORIES)
}

# Exact 45 低级兽诀 sub-categories (verified in #7)
LOW_SHOUJUE_ITEMS: tuple[str, ...] = (
    "必杀",
    "连击",
    "强力",
    "突进",
    "偷袭",
    "法术暴击",
    "法术连击",
    "法术波动",
    "魔之心",
    "会心",
    "冥思",
    "吸血",
    "再生",
    "神佑复生",
    "招架",
    "反震",
    "神迹",
    "反击",
    "敏捷",
    "防御",
    "固法",
    "幸运",
    "迟钝",
    "雷属性吸收",
    "土属性吸收",
    "水属性吸收",
    "火属性吸收",
    "鬼魂",
    "驱鬼",
    "永恒",
    "精神集中",
    "雷击",
    "落岩",
    "水攻",
    "烈火",
    "隐身",
    "感知",
    "强壮",
    "毒",
    "协力",
    "跃进",
    "法术跃进",
    "先发",
    "法术招架",
    "协防",
)

# Exact 23 低级内丹 sub-categories (verified in #7)
LOW_NEIDAN_ITEMS: tuple[str, ...] = (
    "迅敏",
    "狂怒",
    "阴伤",
    "连环",
    "勘破",
    "无畏",
    "愤恨",
    "奇袭",
    "焦渴",
    "静岳",
    "擅咒",
    "灵光",
    "灵身",
    "狙刺",
    "圣洁",
    "顺势",
    "矫健",
    "御法",
    "坚甲",
    "慧心",
    "自然",
    "护佑",
    "了然",
)

# Exact 34 法宝精华 sub-categories under 法宝 (法宝碎片 explicitly excluded by default, verified in #7)
FABAO_JINGHUA_ITEMS: tuple[str, ...] = (
    "碧玉葫芦·精华",
    "飞剑·精华",
    "风袋·精华",
    "附灵玉·精华",
    "九黎战鼓·精华",
    "盘龙壁·精华",
    "神行飞剑·精华",
    "汇灵盏·精华",
    "八阵旗·精华",
    "琉璃罩·精华",
    "九梵清莲·精华",
    "金甲仙衣·精华",
    "无相灵印·精华",
    "落雨金钱·精华",
    "招魂幡·精华",
    "醒神笔·精华",
    "两仪灵鼓·精华",
    "降魔斗篷·精华",
    "七宝玲珑灯·精华",
    "乾坤玄火塔·精华",
    "苍白纸人·精华",
    "无尘扇·精华",
    "无魂傀儡·精华",
    "番天印·精华",
    "惊魂铃·精华",
    "混元伞·精华",
    "捆仙绳·精华",
    "暴雨梨花·精华",
    "通灵号·精华",
    "无量经·精华",
    "安魂咒·精华",
    "玄武甲·精华",
    "朱雀盾·精华",
    "清心咒·精华",
)

DEFAULT_EXCLUDE_ITEMS: tuple[str, ...] = ("法宝碎片",)
DEFAULT_ENABLED_CATEGORIES: tuple[str, ...] = ("低级兽诀", "低级内丹", "法宝")

CATEGORY_SPECS: dict[str, CategorySpec] = {
    "低级兽诀": CategorySpec(
        key="低级兽诀",
        display_name="低级兽诀",
        left_tab_label="低级兽诀",
        is_stackable=False,
        items=LOW_SHOUJUE_ITEMS,
        aliases=("低级兽诀", "低级兽决", "兽诀", "兽决", "shoujue"),
    ),
    "低级内丹": CategorySpec(
        key="低级内丹",
        display_name="低级内丹",
        left_tab_label="低级内丹",
        is_stackable=False,
        items=LOW_NEIDAN_ITEMS,
        aliases=("低级内丹", "内丹", "neidan"),
    ),
    "法宝": CategorySpec(
        key="法宝",
        display_name="法宝精华",
        left_tab_label="法宝",
        is_stackable=True,
        items=FABAO_JINGHUA_ITEMS,
        aliases=("法宝", "法宝精华", "fabao"),
        non_target_subitems=("法宝碎片",),
    ),
}

# Ordered list for reports and scanning
CATEGORY_ORDER: tuple[str, ...] = ("低级兽诀", "低级内丹", "法宝")

_DOT_CHARS_RE = re.compile(r"[\s·•・‧\.。\-_]+")
_CLEAN_LABEL_RE = re.compile(r"[\s>〉》›»]+")

_CATEGORY_ALIAS_MAP: dict[str, str] = {}
for _spec in CATEGORY_SPECS.values():
    _CATEGORY_ALIAS_MAP[_spec.key.lower()] = _spec.key
    _CATEGORY_ALIAS_MAP[_spec.display_name.lower()] = _spec.key
    for _alias in _spec.aliases:
        _CATEGORY_ALIAS_MAP[_alias.lower()] = _spec.key


def normalize_category_key(name: str) -> str:
    """Resolve user/OCR category alias (e.g. '法宝精华', '低级兽决') to canonical key."""
    cleaned = _CLEAN_LABEL_RE.sub("", name).replace("兽决", "兽诀").strip()
    key = _CATEGORY_ALIAS_MAP.get(cleaned.lower())
    if key is None:
        raise ValueError(f"Unknown category: {name!r} (expected one of {CATEGORY_ORDER} or aliases)")
    return key


def normalize_item_text(text: str) -> str:
    """Normalize OCR/user item text for robust comparison."""
    cleaned = text.strip()
    cleaned = cleaned.replace("兽决", "兽诀")
    cleaned = _DOT_CHARS_RE.sub("·", cleaned).strip("·")
    return cleaned


def _compact_key(text: str) -> str:
    """Strip middle-dots and whitespace for fuzzy-free exact Chinese character matching."""
    return normalize_item_text(text).replace("·", "")


# Precomputed lookup tables per category
_ITEM_COMPACT_MAP: dict[str, dict[str, str]] = {}
_ITEM_BASE_MAP: dict[str, dict[str, str]] = {}
_ALL_CANONICAL_COMPACT: dict[str, tuple[str, str]] = {}

for _cat_key, _spec in CATEGORY_SPECS.items():
    compact_tbl: dict[str, str] = {}
    base_tbl: dict[str, str] = {}
    for _item in _spec.items:
        ck = _compact_key(_item)
        compact_tbl[ck] = _item
        _ALL_CANONICAL_COMPACT[ck] = (_cat_key, _item)
        if _item.endswith("·精华"):
            base_ck = _compact_key(_item[:-3])
            base_tbl[base_ck] = _item
    for _extra in _spec.non_target_subitems:
        compact_tbl[_compact_key(_extra)] = _extra
    _ITEM_COMPACT_MAP[_cat_key] = compact_tbl
    _ITEM_BASE_MAP[_cat_key] = base_tbl


def match_left_category(ocr_text: str) -> str | None:
    """Match an OCR label in the left category bar to one of ALL_LEFT_CATEGORIES."""
    cleaned = _CLEAN_LABEL_RE.sub("", ocr_text).replace("兽决", "兽诀").strip()
    if not cleaned:
        return None
    for cat in ALL_LEFT_CATEGORIES:
        if cleaned == cat:
            return cat
    # Handle slight trailing arrow OCR artifacts (e.g. '低级兽诀>' or '法宝1')
    for cat in ALL_LEFT_CATEGORIES:
        if len(cat) >= 2 and cleaned.startswith(cat) and len(cleaned) <= len(cat) + 2:
            return cat
    return None


def match_subcategory_item(
    ocr_text: str,
    category: str,
    *,
    include_non_targets: bool = True,
) -> str | None:
    """Match an OCR label inside a category's sub-category overlay to a canonical item name."""
    cat_key = normalize_category_key(category)
    spec = CATEGORY_SPECS[cat_key]
    ck = _compact_key(ocr_text)
    if not ck:
        return None

    compact_tbl = _ITEM_COMPACT_MAP[cat_key]
    if ck in compact_tbl:
        matched = compact_tbl[ck]
        if not include_non_targets and matched in spec.non_target_subitems:
            return None
        return matched

    # For 法宝精华, OCR occasionally drops the trailing '精华' or middle dot, or adds noise
    if cat_key == "法宝":
        base_tbl = _ITEM_BASE_MAP[cat_key]
        if ck in base_tbl:
            return base_tbl[ck]
        # Handle slight OCR prefix/suffix noise around a >=4-char name
        for item_ck, canonical in compact_tbl.items():
            if not include_non_targets and canonical in spec.non_target_subitems:
                continue
            if len(item_ck) >= 4 and (item_ck in ck or (len(ck) >= 4 and ck in item_ck)):
                return canonical

    # For 低级兽诀 / 低级内丹, handle minor OCR trailing characters on multi-char names
    for item_ck, canonical in compact_tbl.items():
        if len(item_ck) >= 3 and item_ck in ck and len(ck) <= len(item_ck) + 2:
            return canonical

    return None


def match_item_name_in_listing(ocr_text: str, expected_item: str, category: str) -> bool:
    """Return True if an OCR line on a listing card matches `expected_item`."""
    expected_ck = _compact_key(expected_item)
    got_ck = _compact_key(ocr_text)
    if not got_ck:
        return False
    if got_ck == expected_ck:
        return True
    if expected_ck in got_ck and len(got_ck) <= len(expected_ck) + 3:
        return True
    # For 法宝精华, e.g. '清心咒·精华' -> allow matching base name '清心咒' if '精华' got cut
    if category == "法宝" and expected_item.endswith("·精华"):
        base_ck = _compact_key(expected_item[:-3])
        if len(base_ck) >= 2 and base_ck in got_ck and "碎片" not in got_ck:
            return True
    return False


def total_canonical_items() -> int:
    """Return the total number of canonical monitored items (45 + 23 + 34 = 102)."""
    return sum(len(spec.items) for spec in CATEGORY_SPECS.values())


def get_category_display_name(category: str) -> str:
    """Return friendly report display name ('低级兽诀', '低级内丹', '法宝精华')."""
    return CATEGORY_SPECS[normalize_category_key(category)].display_name


def resolve_target_items(
    enabled_categories: Sequence[str] | None = None,
    include_items: Iterable[str] | None = None,
    exclude_items: Iterable[str] | None = None,
) -> dict[str, list[str]]:
    """Build ordered `{canonical_category: [item_name, ...]}` applying config filters.

    Rules:
    - `enabled_categories` defaults to all 3 canonical categories (`低级兽诀`, `低级内丹`, `法宝`).
      Aliases such as `法宝精华` and `低级兽决` are accepted.
    - `exclude_items` defaults to `["法宝碎片"]` when `None`.
    - `include_items`, when non-empty, restricts the output to matching items (also matching
      `法宝精华` base names such as `清心咒` -> `清心咒·精华`).
    """
    if enabled_categories is None:
        cat_keys = list(DEFAULT_ENABLED_CATEGORIES)
    else:
        cat_keys = []
        for raw_cat in enabled_categories:
            ck = normalize_category_key(raw_cat)
            if ck not in cat_keys:
                cat_keys.append(ck)

    raw_excludes = DEFAULT_EXCLUDE_ITEMS if exclude_items is None else tuple(exclude_items)
    exclude_compacts = {_compact_key(x) for x in raw_excludes if str(x).strip()}

    raw_includes = list(include_items) if include_items else []
    include_compacts = {_compact_key(x) for x in raw_includes if str(x).strip()}

    resolved: dict[str, list[str]] = {}
    for cat_key in cat_keys:
        spec = CATEGORY_SPECS[cat_key]
        selected: list[str] = []
        for item in spec.items:
            item_ck = _compact_key(item)
            base_ck = _compact_key(item[:-3]) if item.endswith("·精华") else item_ck
            if item_ck in exclude_compacts or base_ck in exclude_compacts:
                continue
            if include_compacts:
                if item_ck not in include_compacts and base_ck not in include_compacts:
                    continue
            selected.append(item)
        if selected:
            resolved[cat_key] = selected
    return resolved


def all_canonical_catalog() -> Mapping[str, tuple[str, ...]]:
    """Return read-only mapping of canonical category key to its canonical items tuple."""
    return {k: spec.items for k, spec in CATEGORY_SPECS.items()}
