"""Warehouse & bag screenshot parser for MHXY 低级兽诀, 低级内丹, and 法宝精华 (pure stdlib + Swift helper)."""

from __future__ import annotations

from dataclasses import dataclass
import difflib
import json
from pathlib import Path
import re
import time
from typing import Any, Mapping, Sequence

from .catalog import (
    CATEGORY_ORDER,
    CATEGORY_SPECS,
    FABAO_JINGHUA_ITEMS,
    LOW_NEIDAN_ITEMS,
    LOW_SHOUJUE_ITEMS,
    match_subcategory_item,
    normalize_category_key,
    normalize_item_text,
)
from .config import MonitorConfig
from .helper_client import HelperClient, ensure_helper_built
from .inventory import CustomTemplateStore, normalize_canonical_item

# Calibrated fallback geometry for full 《梦幻西游》 macOS window (2000x1450 reference)
FULL_WINDOW_LEFT_PANEL_ROI: dict[str, Any] = {
    "name": "left_panel",
    "x": 0.105,
    "y": 0.280,
    "w": 0.375,
    "h": 0.520,
}
FULL_WINDOW_RIGHT_PANEL_ROI: dict[str, Any] = {
    "name": "right_panel",
    "x": 0.490,
    "y": 0.280,
    "w": 0.375,
    "h": 0.520,
}

FULL_WINDOW_OCR_ROIS: tuple[dict[str, Any], ...] = (
    {"name": "full_top", "x": 0.14, "y": 0.12, "w": 0.72, "h": 0.18},
    {"name": "tab_pill", "x": 0.20, "y": 0.224, "w": 0.165, "h": 0.062},
    {"name": "pagination", "x": 0.10, "y": 0.795, "w": 0.18, "h": 0.080},
    {"name": "bottom_bar", "x": 0.28, "y": 0.790, "w": 0.58, "h": 0.090},
)

CROPPED_TOP_OCR_ROIS: tuple[dict[str, Any], ...] = (
    {"name": "top_band", "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.24},
    {"name": "bottom_band", "x": 0.0, "y": 0.78, "w": 1.0, "h": 0.22},
)

DEFAULT_LABEL_SUBRECT: dict[str, float] = {"x": 0.0, "y": 0.60, "w": 1.0, "h": 0.40}
DEFAULT_QTY_SUBRECT: dict[str, float] = {"x": 0.38, "y": 0.62, "w": 0.60, "h": 0.38}

_CJK_ONLY_RE = re.compile(r"[^\u4e00-\u9fff]+")
_PAGINATION_RE = re.compile(r"(\d{1,2})\s*/\s*(\d{1,2})")
_QTY_AFTER_ANCHOR_RE = re.compile(r"(?:QTY|OTY|GTY|QTV|Q1Y)[^0-9]{0,3}([0-9][0-9\s\-·•:.,|]{0,6})", re.IGNORECASE)
_DIGITS_GROUP_RE = re.compile(r"[0-9][0-9\s\-·•:.]{0,6}")

# Common Vision OCR single-char confusions on tiny white-stroked 兽诀 labels
_SHOUJUE_OCR_CONFUSIONS: dict[str, str] = {
    "偷袋": "偷袭",
    "偷爽": "偷袭",
    "偷装": "偷袭",
    "国法": "固法",
    "因法": "固法",
    "同法": "固法",
    "团法": "固法",
    "回法": "固法",
    "必茶": "必杀",
    "连缶": "连击",
    "连市": "连击",
    "反市": "反击",
    "反辰": "反震",
    "反展": "反震",
    "招驾": "招架",
    "法术招驾": "法术招架",
    "迟纯": "迟钝",
    "驱免": "驱鬼",
    "落石": "落岩",
    "落岸": "落岩",
    "水功": "水攻",
    "水政": "水攻",
    "烈人": "烈火",
    "跃讲": "跃进",
    "法术跃讲": "法术跃进",
    "协仿": "协防",
    "先友": "先发",
    "魔之必": "魔之心",
    "神佑复主": "神佑复生",
    "精神集申": "精神集中",
    "法术波功": "法术波动",
    "法术连市": "法术连击",
    "法术暴市": "法术暴击",
    "幸运": "幸运",
    "隐身": "隐身",
    "永恒": "永恒",
    "鬼魂": "鬼魂",
    "神迹": "神迹",
    "敏捷": "敏捷",
    "防御": "防御",
    "感知": "感知",
    "强壮": "强壮",
    "冥思": "冥思",
    "吸血": "吸血",
    "再生": "再生",
    "突进": "突进",
    "强力": "强力",
    "会心": "会心",
    "协力": "协力",
    "雷击": "雷击",
}

_OFFICIAL_CATEGORY_SUBDIR: dict[str, str] = {
    "低级内丹": "neidan",
    "法宝": "fabao",
    "低级兽诀": "shoujue",
}


def _fallback_grid_cells(
    *,
    x0: float,
    y0: float,
    cell_w: float,
    cell_h: float,
    step_x: float,
    step_y: float,
    rows: int = 5,
    cols: int = 5,
) -> list[dict[str, Any]]:
    cells: list[dict[str, Any]] = []
    for r in range(rows):
        for c in range(cols):
            cells.append(
                {
                    "row": r,
                    "col": c,
                    "x": round(x0 + c * step_x, 4),
                    "y": round(y0 + r * step_y, 4),
                    "w": round(cell_w, 4),
                    "h": round(cell_h, 4),
                }
            )
    return cells


def _default_warehouse_cells() -> list[dict[str, Any]]:
    return _fallback_grid_cells(
        x0=0.1215,
        y0=0.3028,
        cell_w=0.0635,
        cell_h=0.0883,
        step_x=0.070375,
        step_y=0.097241,
    )


def _default_bag_cells() -> list[dict[str, Any]]:
    return _fallback_grid_cells(
        x0=0.5030,
        y0=0.3055,
        cell_w=0.0635,
        cell_h=0.0883,
        step_x=0.0705,
        step_y=0.097241,
    )


def _uniform_grid_cells(rows: int, cols: int, *, margin: float = 0.01) -> list[dict[str, Any]]:
    usable_w = max(0.1, 1.0 - 2.0 * margin)
    usable_h = max(0.1, 1.0 - 2.0 * margin)
    cw = usable_w / max(1, cols)
    ch = usable_h / max(1, rows)
    cells: list[dict[str, Any]] = []
    for r in range(rows):
        for c in range(cols):
            cells.append(
                {
                    "row": r,
                    "col": c,
                    "x": round(margin + c * cw, 4),
                    "y": round(margin + r * ch, 4),
                    "w": round(cw, 4),
                    "h": round(ch, 4),
                }
            )
    return cells


def load_templates_for_category(
    category: str,
    *,
    icon_templates_dir: Path,
    custom_templates_dir: Path,
) -> list[dict[str, Any]]:
    """Load official reference templates + user-learned custom templates for `category`."""
    cat_key = normalize_category_key(category)
    valid_exts = {".png", ".jpg", ".jpeg", ".webp"}
    templates: list[dict[str, Any]] = []
    seen_paths: set[str] = set()

    # 1. Official manifest (if present)
    manifest_path = icon_templates_dir / "manifest.json"
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            manifest = {}
        if isinstance(manifest, Mapping):
            # Support both {"categories": {"低级内丹": {item: {...}}}} and {"neidan": {...}} and {"templates": [...]}
            candidates_raw: list[tuple[str, str, str]] = []

            cats_block = manifest.get("categories")
            if isinstance(cats_block, Mapping):
                for raw_c, items_obj in cats_block.items():
                    try:
                        ck = normalize_category_key(str(raw_c))
                    except ValueError:
                        continue
                    if ck != cat_key:
                        continue
                    if isinstance(items_obj, Mapping):
                        for item_k, meta in items_obj.items():
                            rel = meta.get("file") or meta.get("path") if isinstance(meta, Mapping) else str(meta)
                            if rel:
                                candidates_raw.append((ck, str(item_k), str(rel)))
                    elif isinstance(items_obj, list):
                        for meta in items_obj:
                            if isinstance(meta, Mapping):
                                nm = meta.get("item_name") or meta.get("name")
                                rel = meta.get("file") or meta.get("path")
                                if nm and rel:
                                    candidates_raw.append((ck, str(nm), str(rel)))

            for alias_key in (cat_key, _OFFICIAL_CATEGORY_SUBDIR.get(cat_key, "")):
                sub_block = manifest.get(alias_key) if alias_key else None
                if isinstance(sub_block, Mapping):
                    for item_k, meta in sub_block.items():
                        rel = meta.get("file") or meta.get("path") if isinstance(meta, Mapping) else str(meta)
                        if rel:
                            candidates_raw.append((cat_key, str(item_k), str(rel)))
                elif isinstance(sub_block, list):
                    for meta in sub_block:
                        if isinstance(meta, Mapping):
                            nm = meta.get("item_name") or meta.get("name")
                            rel = meta.get("file") or meta.get("path")
                            if nm and rel:
                                candidates_raw.append((cat_key, str(nm), str(rel)))

            if isinstance(manifest.get("templates"), list):
                for meta in manifest["templates"]:
                    if not isinstance(meta, Mapping):
                        continue
                    raw_c = meta.get("category")
                    nm = meta.get("item_name") or meta.get("name")
                    rel = meta.get("file") or meta.get("path")
                    if not raw_c or not nm or not rel:
                        continue
                    try:
                        ck = normalize_category_key(str(raw_c))
                    except ValueError:
                        continue
                    if ck == cat_key:
                        candidates_raw.append((ck, str(nm), str(rel)))

            for ck, raw_item, rel in candidates_raw:
                p = Path(rel)
                if not p.is_absolute():
                    p = (icon_templates_dir / rel).resolve()
                if not p.exists():
                    sub_dir = _OFFICIAL_CATEGORY_SUBDIR.get(ck, "")
                    if sub_dir:
                        alt_p = (icon_templates_dir / sub_dir / rel).resolve()
                        if alt_p.exists():
                            p = alt_p
                if not p.exists() or not p.is_file():
                    continue
                sp = str(p)
                if sp in seen_paths:
                    continue
                # Allow 法宝碎片 template if present so we can explicitly detect & reject it
                if raw_item == "法宝碎片" and ck == "法宝":
                    canonical_item = "法宝碎片"
                else:
                    try:
                        _, canonical_item = normalize_canonical_item(ck, raw_item)
                    except ValueError:
                        continue
                seen_paths.add(sp)
                templates.append(
                    {
                        "item_name": canonical_item,
                        "category": ck,
                        "path": sp,
                        "source": "official",
                    }
                )

    # 2. Direct directory scan under `assets/icon_templates/<subdir>/` (also picks up non-manifested files)
    sub_name = _OFFICIAL_CATEGORY_SUBDIR.get(cat_key)
    if sub_name:
        sub_dir = icon_templates_dir / sub_name
        if sub_dir.is_dir():
            for fp in sorted(sub_dir.iterdir()):
                if not fp.is_file() or fp.suffix.lower() not in valid_exts:
                    continue
                sp = str(fp.resolve())
                if sp in seen_paths:
                    continue
                stem = fp.stem.split("__", 1)[0]
                if stem == "法宝碎片" and cat_key == "法宝":
                    canonical_item = "法宝碎片"
                else:
                    try:
                        _, canonical_item = normalize_canonical_item(cat_key, stem)
                    except ValueError:
                        continue
                seen_paths.add(sp)
                templates.append(
                    {
                        "item_name": canonical_item,
                        "category": cat_key,
                        "path": sp,
                        "source": "official",
                    }
                )

    # 3. User-learned custom templates under `state/custom_templates/`
    custom_store = CustomTemplateStore(custom_templates_dir)
    for entry in custom_store.list_templates(cat_key):
        sp = entry["path"]
        if sp in seen_paths:
            continue
        seen_paths.add(sp)
        templates.append(entry)

    return templates


def _clean_tab_pill_text(raw_texts: Sequence[str]) -> str:
    joined = " ".join(t.strip() for t in raw_texts if t and t.strip()).strip()
    if not joined:
        return ""
    # Strip trailing dropdown chevron artifacts like 'V', 'v', '∨', 'ˇ', '>'
    cleaned = re.sub(r"[\s]*[Vv∨ˇ>]+$", "", joined).strip()
    cleaned = re.sub(r"\s*[·•・‧\.]+\s*", "·", cleaned)
    cleaned = re.sub(r"\s+", "·", cleaned)
    return cleaned


def _infer_category_from_tab_text(tab_text: str) -> str | None:
    if not tab_text:
        return None
    compact = _CJK_ONLY_RE.sub("", tab_text)
    if not compact:
        return None
    # Never mistake an actual item label (e.g. '法术波动', '固法', '御法') for a warehouse tab pill!
    if compact in LOW_SHOUJUE_ITEMS or compact in LOW_NEIDAN_ITEMS:
        return None
    if "法术" in compact or compact in ("固法", "御法"):
        return None
    if any(tok in compact for tok in ("兽诀", "兽决", "要诀", "魔兽")) or compact == "兽":
        return "低级兽诀"
    if any(tok in compact for tok in ("内丹",)) or compact in ("内", "丹"):
        return "低级内丹"
    if any(tok in compact for tok in ("法宝", "精华")) or compact in ("法", "宝"):
        return "法宝"
    return None


def _extract_pagination(ocr_items: Sequence[Mapping[str, Any]]) -> str:
    for it in ocr_items:
        txt = str(it.get("text", "") or "").strip()
        m = _PAGINATION_RE.search(txt)
        if m:
            return f"{int(m.group(1))}/{int(m.group(2))}"
    return ""


def _parse_stack_quantity(
    qty_ocr_alt: Sequence[Mapping[str, Any]] | None,
    qty_ocr_prim: Sequence[Mapping[str, Any]] | None,
) -> tuple[int | None, str]:
    """Parse stack-count badge integer from Swift OCR output.

    Strictly prefers `qty_ocr_alt` (upright `"QTY "` anchored binary mask that avoids 6<->9 flips).
    Returns `(parsed_int_or_None, raw_text)`.
    """

    def _extract_from_anchored(items: Sequence[Mapping[str, Any]]) -> tuple[int | None, str]:
        if not items:
            return None, ""
        texts = [str(it.get("text", "") or "").strip() for it in items if str(it.get("text", "") or "").strip()]
        if not texts:
            return None, ""
        joined = " ".join(texts)

        # Case 1: "QTY 9", "QTY10", "QTY 18|", "QTY 49,"
        for txt in (joined, *texts):
            m = _QTY_AFTER_ANCHOR_RE.search(txt)
            if m:
                digits = re.sub(r"\D+", "", m.group(1))
                if digits:
                    val = int(digits)
                    if 1 <= val <= 9999:
                        return val, txt

        # Case 2: Vision split into ['QTY', '9'] or ['QTY.', '3'] (two observations, anchor present!)
        has_anchor = any(re.search(r"(?:QTY|OTY|GTY|QTV)", t, re.IGNORECASE) for t in texts)
        if has_anchor:
            for t in texts:
                if re.search(r"(?:QTY|OTY|GTY|QTV)", t, re.IGNORECASE):
                    continue
                digits = re.sub(r"\D+", "", t)
                if digits:
                    val = int(digits)
                    if 1 <= val <= 9999:
                        return val, t
        return None, joined

    def _extract_from_plain(items: Sequence[Mapping[str, Any]]) -> tuple[int | None, str]:
        if not items:
            return None, ""
        texts = [str(it.get("text", "") or "").strip() for it in items if str(it.get("text", "") or "").strip()]
        for t in texts:
            # Skip obvious Chinese/English non-digit words
            if re.search(r"[A-Za-z\u4e00-\u9fff]{2,}", t):
                continue
            m = _DIGITS_GROUP_RE.search(t)
            if m:
                digits = re.sub(r"\D+", "", m.group(0))
                if digits:
                    val = int(digits)
                    if 1 <= val <= 9999:
                        return val, t
        return None, " ".join(texts)

    val, raw = _extract_from_anchored(qty_ocr_alt or [])
    if val is not None:
        return val, raw

    val2, raw2 = _extract_from_plain(qty_ocr_prim or [])
    if val2 is not None:
        return val2, raw2

    return None, raw or raw2


def _collect_label_strings(
    prim_ocr: Sequence[Mapping[str, Any]] | None,
    alt_ocr: Sequence[Mapping[str, Any]] | None,
) -> tuple[list[tuple[str, float]], str]:
    """Collect candidate Chinese strings with source weight (1.0 primary, 0.92 alt)."""
    out: list[tuple[str, float]] = []
    seen: set[str] = set()
    primary_raw = ""

    def _add(text: str, weight: float) -> None:
        cjk = _CJK_ONLY_RE.sub("", text)
        if cjk and cjk not in seen:
            seen.add(cjk)
            out.append((cjk, weight))

    for is_alt, source in ((False, prim_ocr or []), (True, alt_ocr or [])):
        w = 0.94 if is_alt else 1.0
        line_texts: list[str] = []
        for obs in source:
            t = str(obs.get("text", "") or "").strip()
            if t:
                line_texts.append(t)
                _add(t, w)
                if not is_alt and not primary_raw:
                    primary_raw = t
            for cand in obs.get("candidates") or []:
                cs = str(cand or "").strip()
                if cs:
                    _add(cs, w * 0.97)
        if len(line_texts) >= 2:
            combined = "".join(line_texts)
            _add(combined, w * 0.99)
            if not is_alt:
                primary_raw = combined

    if not primary_raw and alt_ocr:
        primary_raw = "".join(str(x.get("text", "") or "").strip() for x in alt_ocr)

    return out, primary_raw


def match_shoujue_ocr(
    prim_ocr: Sequence[Mapping[str, Any]] | None,
    alt_ocr: Sequence[Mapping[str, Any]] | None,
) -> tuple[list[dict[str, Any]], str]:
    """Match cell bottom-label OCR to top-3 canonical `LOW_SHOUJUE_ITEMS` candidates."""
    strings, raw_text = _collect_label_strings(prim_ocr, alt_ocr)
    if not strings:
        return [], raw_text

    best_by_item: dict[str, float] = {}

    def _record(item: str, score: float) -> None:
        s = round(min(0.999, max(0.0, score)), 4)
        if s > best_by_item.get(item, 0.0):
            best_by_item[item] = s

    for cjk, src_w in strings:
        # 1. Exact match
        if cjk in LOW_SHOUJUE_ITEMS:
            _record(cjk, 0.99 * src_w)
            continue

        # 2. Known OCR confusion dictionary
        mapped = _SHOUJUE_OCR_CONFUSIONS.get(cjk)
        if mapped and mapped in LOW_SHOUJUE_ITEMS:
            _record(mapped, 0.93 * src_w)

        # 3. Direct substring / fuzzy scoring across all 45 canonical items
        for item in LOW_SHOUJUE_ITEMS:
            if item == cjk:
                _record(item, 0.99 * src_w)
            elif len(item) >= 2 and item in cjk and len(cjk) <= len(item) + 2:
                _record(item, 0.90 * src_w)
            elif len(cjk) >= 2 and cjk in item and len(item) <= len(cjk) + 2:
                ratio = len(cjk) / len(item)
                _record(item, (0.68 + 0.20 * ratio) * src_w)
            else:
                seq_ratio = difflib.SequenceMatcher(None, cjk, item).ratio()
                shared = len(set(cjk) & set(item))
                if shared == 0:
                    continue
                len_bonus = 0.08 if len(cjk) == len(item) else 0.0
                # Extra care for 1-char item '毒' so random 1-char noise doesn't falsely match
                if len(item) == 1:
                    score = 0.99 * src_w if cjk == item else 0.0
                else:
                    score = (seq_ratio * 0.84 + len_bonus) * src_w
                if score >= 0.42:
                    _record(item, score)

    ranked = sorted(best_by_item.items(), key=lambda kv: (-kv[1], kv[0]))[:3]
    candidates = [
        {"item_name": name, "category": "低级兽诀", "confidence": score}
        for name, score in ranked
    ]
    return candidates, raw_text


def match_fabao_ocr(
    prim_ocr: Sequence[Mapping[str, Any]] | None,
    alt_ocr: Sequence[Mapping[str, Any]] | None,
) -> tuple[list[dict[str, Any]], str, bool]:
    """Match optional text label on a 法宝 cell; also detect `法宝碎片` explicitly."""
    strings, raw_text = _collect_label_strings(prim_ocr, alt_ocr)
    if not strings:
        return [], raw_text, False

    for cjk, _ in strings:
        if "碎片" in cjk:
            return [], raw_text, True

    best_by_item: dict[str, float] = {}
    for cjk, src_w in strings:
        matched = match_subcategory_item(cjk, "法宝", include_non_targets=True)
        if matched == "法宝碎片":
            return [], raw_text, True
        if matched and matched in FABAO_JINGHUA_ITEMS:
            best_by_item[matched] = max(best_by_item.get(matched, 0.0), round(0.96 * src_w, 4))
            continue
        for item in FABAO_JINGHUA_ITEMS:
            base = item[:-3] if item.endswith("·精华") else item
            if len(base) >= 2 and (base == cjk or base in cjk):
                best_by_item[item] = max(best_by_item.get(item, 0.0), round(0.92 * src_w, 4))
            else:
                ratio = difflib.SequenceMatcher(None, cjk, base).ratio()
                if ratio >= 0.65 and len(set(cjk) & set(base)) >= 2:
                    best_by_item[item] = max(best_by_item.get(item, 0.0), round(ratio * 0.85 * src_w, 4))

    ranked = sorted(best_by_item.items(), key=lambda kv: (-kv[1], kv[0]))[:3]
    candidates = [
        {"item_name": name, "category": "法宝", "confidence": score}
        for name, score in ranked
    ]
    return candidates, raw_text, False


def _is_neidan_orb_profile(stats: Mapping[str, Any]) -> bool:
    """Return True if pixel color profile matches a glowing blue 低级内丹 orb."""
    blue = float(stats.get("blue_orb_ratio", 0.0))
    deep_blue = float(stats.get("deep_blue_ratio", 0.0))
    warm = float(stats.get("warm_ratio", 0.0))
    white = float(stats.get("white_glyph_ratio", 0.0))
    # Calibrated from real sample: all 20 real 内丹 have blue>=0.78, deep_blue>=0.67, warm<=0.12
    # while non-内丹 cyan-ringed orb w_4_0 has blue=0.68, deep_blue=0.57
    return blue >= 0.73 and deep_blue >= 0.61 and warm <= 0.22 and white >= 0.10


def _is_shoujue_scroll_profile(stats: Mapping[str, Any]) -> bool:
    """Return True if pixel color profile matches a warm parchment+jade 低级兽诀 scroll."""
    scroll = float(stats.get("scroll_paper_ratio", 0.0))
    green = float(stats.get("green_ribbon_ratio", 0.0))
    blue = float(stats.get("blue_orb_ratio", 0.0))
    # Calibrated from real fixture: all 17 scrolls have scroll ~0.425..0.443, green ~0.068..0.077
    return scroll >= 0.34 and green >= 0.048 and blue <= 0.08


@dataclass
class _GridCellSpec:
    grid: str  # "warehouse" | "bag" | "cropped"
    row: int
    col: int
    slot_index: int
    x: float
    y: float
    w: float
    h: float

    @property
    def cell_id(self) -> str:
        return f"{self.grid}_{self.row}_{self.col}"

    def to_helper_dict(self) -> dict[str, Any]:
        return {
            "id": self.cell_id,
            "x": self.x,
            "y": self.y,
            "w": self.w,
            "h": self.h,
        }


class InventoryScreenshotParser:
    """Parses full-window or cropped MHXY warehouse/bag screenshots into structured inventory items."""

    # Calibrated score thresholds (can be refined after real-template benchmark)
    SHOUJUE_MATCH_THRESHOLD = 0.80
    SHOUJUE_LOW_THRESHOLD = 0.52

    NEIDAN_MATCH_THRESHOLD = 0.68
    NEIDAN_LOW_THRESHOLD = 0.45

    FABAO_MATCH_THRESHOLD = 0.66
    FABAO_LOW_THRESHOLD = 0.44

    def __init__(
        self,
        config: MonitorConfig,
        *,
        helper: HelperClient | None = None,
    ) -> None:
        self.config = config
        self._external_helper = helper

    def _detect_layout(
        self,
        helper: HelperClient,
        image_path: Path,
        *,
        include_bag: bool,
    ) -> dict[str, Any]:
        # First probe as potential full-window layout (also probes full-image grid simultaneously!)
        probe = helper.detect_grid_layout(
            image_path,
            regions=[
                FULL_WINDOW_LEFT_PANEL_ROI,
                FULL_WINDOW_RIGHT_PANEL_ROI,
                {"name": "full", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0},
            ],
            rois=list(FULL_WINDOW_OCR_ROIS),
        )
        img_w = int(probe.get("width", 0))
        img_h = int(probe.get("height", 0))
        ocr_map = probe.get("ocr") or {}
        grids = probe.get("grids") or {}

        all_top_texts = [str(x.get("text", "") or "") for x in (ocr_map.get("full_top") or [])]
        all_bot_texts = [str(x.get("text", "") or "") for x in (ocr_map.get("bottom_bar") or [])]
        joined_anchors = " ".join(all_top_texts + all_bot_texts)

        left_g = grids.get("left_panel") or {}
        right_g = grids.get("right_panel") or {}
        full_g = grids.get("full") or {}

        has_window_anchors = any(
            kw in joined_anchors for kw in ("仓库", "我的包裹", "整理仓库", "整理包裹", "时空行囊")
        )
        both_5x5 = (
            bool(left_g.get("found"))
            and int(left_g.get("rows", 0)) == 5
            and int(left_g.get("cols", 0)) == 5
            and bool(right_g.get("found"))
            and int(right_g.get("rows", 0)) == 5
            and int(right_g.get("cols", 0)) == 5
        )
        aspect = (img_w / float(max(1, img_h))) if img_h > 0 else 1.0

        is_full_window = has_window_anchors or (both_5x5 and 1.15 <= aspect <= 1.95)

        if is_full_window:
            # Extract warehouse tab pill text
            tab_obs = ocr_map.get("tab_pill") or []
            tab_texts = [str(x.get("text", "") or "") for x in tab_obs]
            if not tab_texts:
                # Fallback: check full_top items positioned inside the tab pill box
                for obs in ocr_map.get("full_top") or []:
                    box = obs.get("box") or {}
                    bx = float(box.get("x", 0.0))
                    by = float(box.get("y", 0.0))
                    if 0.18 <= bx <= 0.36 and 0.21 <= by <= 0.29:
                        tab_texts.append(str(obs.get("text", "") or ""))
            tab_text = _clean_tab_pill_text(tab_texts)
            pagination = _extract_pagination(ocr_map.get("pagination") or [])

            wh_raw = (
                left_g.get("cells")
                if (left_g.get("found") and int(left_g.get("rows", 0)) == 5 and int(left_g.get("cols", 0)) == 5)
                else _default_warehouse_cells()
            )
            cell_specs: list[_GridCellSpec] = []
            for idx, c in enumerate(wh_raw):
                cell_specs.append(
                    _GridCellSpec(
                        grid="warehouse",
                        row=int(c["row"]),
                        col=int(c["col"]),
                        slot_index=idx,
                        x=float(c["x"]),
                        y=float(c["y"]),
                        w=float(c["w"]),
                        h=float(c["h"]),
                    )
                )

            if include_bag:
                bag_raw = (
                    right_g.get("cells")
                    if (
                        right_g.get("found")
                        and int(right_g.get("rows", 0)) == 5
                        and int(right_g.get("cols", 0)) == 5
                    )
                    else _default_bag_cells()
                )
                for idx, c in enumerate(bag_raw):
                    cell_specs.append(
                        _GridCellSpec(
                            grid="bag",
                            row=int(c["row"]),
                            col=int(c["col"]),
                            slot_index=idx,
                            x=float(c["x"]),
                            y=float(c["y"]),
                            w=float(c["w"]),
                            h=float(c["h"]),
                        )
                    )

            return {
                "width": img_w,
                "height": img_h,
                "layout_mode": "full_window",
                "warehouse_tab_text": tab_text,
                "pagination_text": pagination,
                "cells": cell_specs,
            }

        # Cropped grid mode (arbitrary M×N grid, or cropped warehouse panel!)
        if full_g.get("found") and full_g.get("cells"):
            raw_cells = full_g["cells"]
        else:
            # Fallback for ultra-tight edge-to-edge crops without outer beige gaps
            if img_w <= 180 and img_h <= 180 and 0.72 <= aspect <= 1.38:
                raw_cells = _uniform_grid_cells(1, 1, margin=0.0)
            else:
                cols = 5
                rows = max(1, min(5, int(round(cols / max(0.2, aspect)))))
                if 0.85 <= aspect <= 1.18:
                    rows, cols = 5, 5
                raw_cells = _uniform_grid_cells(rows, cols, margin=0.005)

        min_cell_y = min((float(c["y"]) for c in raw_cells), default=0.0)
        max_cell_bottom = max((float(c["y"]) + float(c["h"]) for c in raw_cells), default=1.0)
        tab_text = ""
        pagination = ""
        # Only look for header tab pill / bottom pagination if there is space outside the grid
        crop_rois: list[dict[str, Any]] = []
        if min_cell_y >= 0.10:
            crop_rois.append({"name": "top_band", "x": 0.0, "y": 0.0, "w": 1.0, "h": min_cell_y})
        if max_cell_bottom <= 0.90:
            crop_rois.append(
                {"name": "bottom_band", "x": 0.0, "y": max_cell_bottom, "w": 1.0, "h": 1.0 - max_cell_bottom}
            )
        if crop_rois:
            crop_ocr = helper.ocr(image_path, crop_rois).get("results") or {}
            for obs in crop_ocr.get("top_band") or []:
                t = str(obs.get("text", "") or "")
                if _infer_category_from_tab_text(t) is not None:
                    tab_text = _clean_tab_pill_text([t])
                    break
            pagination = _extract_pagination(crop_ocr.get("bottom_band") or [])

        cell_specs = [
            _GridCellSpec(
                grid="cropped",
                row=int(c["row"]),
                col=int(c["col"]),
                slot_index=idx,
                x=float(c["x"]),
                y=float(c["y"]),
                w=float(c["w"]),
                h=float(c["h"]),
            )
            for idx, c in enumerate(raw_cells)
        ]

        return {
            "width": img_w,
            "height": img_h,
            "layout_mode": "cropped_grid",
            "warehouse_tab_text": tab_text,
            "pagination_text": pagination,
            "cells": cell_specs,
        }

    def _infer_category_from_cells(
        self,
        helper: HelperClient,
        image_path: Path,
        primary_specs: Sequence[_GridCellSpec],
    ) -> str | None:
        if not primary_specs:
            return None
        probe = helper.parse_inventory_cells(
            image_path,
            [c.to_helper_dict() for c in primary_specs],
            include_thumbnails=False,
            run_label_ocr=True,
            label_subrect=DEFAULT_LABEL_SUBRECT,
            run_qty_ocr=False,
            match_mode="none",
        )
        occupied = [c for c in (probe.get("cells") or []) if c.get("occupied")]
        if not occupied:
            return None

        shoujue_votes = 0
        neidan_votes = 0
        fabao_votes = 0

        for c in occupied:
            st = c.get("stats") or {}
            sj_cands, _ = match_shoujue_ocr(c.get("label_ocr"), c.get("label_ocr_alt"))
            if (sj_cands and sj_cands[0]["confidence"] >= 0.78) or _is_shoujue_scroll_profile(st):
                shoujue_votes += 1
            elif _is_neidan_orb_profile(st):
                neidan_votes += 1
            else:
                fb_cands, _, is_suipian = match_fabao_ocr(c.get("label_ocr"), c.get("label_ocr_alt"))
                if fb_cands or is_suipian:
                    fabao_votes += 2
                else:
                    fabao_votes += 1

        scores = [
            ("低级兽诀", shoujue_votes),
            ("低级内丹", neidan_votes),
            ("法宝", fabao_votes),
        ]
        scores.sort(key=lambda kv: -kv[1])
        return scores[0][0] if scores[0][1] > 0 else None

    def _classify_shoujue_cell(
        self,
        spec: _GridCellSpec,
        raw_cell: Mapping[str, Any],
        *,
        strict_bag_filter: bool = False,
    ) -> dict[str, Any]:
        stats = raw_cell.get("stats") or {}
        cands, raw_ocr = match_shoujue_ocr(raw_cell.get("label_ocr"), raw_cell.get("label_ocr_alt"))
        is_scroll = _is_shoujue_scroll_profile(stats)

        if (not is_scroll and (not cands or cands[0]["confidence"] < 0.85)) or (
            strict_bag_filter and (not cands or cands[0]["confidence"] < 0.78)
        ):
            return {
                "grid": spec.grid,
                "row": spec.row,
                "col": spec.col,
                "slot_index": spec.slot_index,
                "occupied": True,
                "category": "低级兽诀",
                "item_name": None,
                "quantity": 0,
                "confidence": 0.0,
                "status": "ignored_non_target",
                "needs_review": False,
                "raw_ocr_text": raw_ocr,
                "raw_quantity_text": "",
                "ignore_reason": "包裹内非目标摆摊物品" if strict_bag_filter else "图标与文字特征非低级兽诀",
                "candidates": [],
                "crop_data_url": raw_cell.get("crop_data_url", ""),
            }

        top_name = cands[0]["item_name"] if cands else None
        top_conf = float(cands[0]["confidence"]) if cands else 0.0

        if top_name and top_conf >= self.SHOUJUE_MATCH_THRESHOLD:
            status = "matched"
            needs_review = False
        elif top_name and top_conf >= self.SHOUJUE_LOW_THRESHOLD:
            status = "low_confidence"
            needs_review = True
        else:
            status = "unrecognized"
            needs_review = True
            top_name = None

        return {
            "grid": spec.grid,
            "row": spec.row,
            "col": spec.col,
            "slot_index": spec.slot_index,
            "occupied": True,
            "category": "低级兽诀",
            "item_name": top_name,
            "quantity": 1 if top_name else 0,
            "confidence": round(top_conf, 4),
            "status": status,
            "needs_review": needs_review,
            "raw_ocr_text": raw_ocr,
            "raw_quantity_text": "",
            "ignore_reason": "",
            "candidates": cands[:3],
            "crop_data_url": raw_cell.get("crop_data_url", ""),
        }

    def _classify_neidan_cell(
        self,
        spec: _GridCellSpec,
        raw_cell: Mapping[str, Any],
    ) -> dict[str, Any]:
        stats = raw_cell.get("stats") or {}
        qty_val, qty_raw = _parse_stack_quantity(
            raw_cell.get("qty_ocr_alt"),
            raw_cell.get("qty_ocr"),
        )

        # Reject stacked items (低级内丹 are NEVER stackable and never have bottom-right count digits)
        if qty_val is not None:
            return {
                "grid": spec.grid,
                "row": spec.row,
                "col": spec.col,
                "slot_index": spec.slot_index,
                "occupied": True,
                "category": "低级内丹",
                "item_name": None,
                "quantity": 0,
                "confidence": 0.0,
                "status": "ignored_non_target",
                "needs_review": False,
                "raw_ocr_text": "",
                "raw_quantity_text": str(qty_val),
                "ignore_reason": f"检测到堆叠角标({qty_val})，非低级内丹",
                "candidates": [],
                "crop_data_url": raw_cell.get("crop_data_url", ""),
            }

        # Reject non-blue-orb items (scrolls, cyan ringed orbs, misc bag items)
        if not _is_neidan_orb_profile(stats):
            return {
                "grid": spec.grid,
                "row": spec.row,
                "col": spec.col,
                "slot_index": spec.slot_index,
                "occupied": True,
                "category": "低级内丹",
                "item_name": None,
                "quantity": 0,
                "confidence": 0.0,
                "status": "ignored_non_target",
                "needs_review": False,
                "raw_ocr_text": "",
                "raw_quantity_text": "",
                "ignore_reason": "颜色特征非低级内丹蓝色灵珠",
                "candidates": [],
                "crop_data_url": raw_cell.get("crop_data_url", ""),
            }

        matches = list(raw_cell.get("template_matches") or [])
        cands = [
            {
                "item_name": str(m["item_name"]),
                "category": "低级内丹",
                "confidence": round(float(m["confidence"]), 4),
            }
            for m in matches[:3]
            if m.get("item_name") in LOW_NEIDAN_ITEMS
        ]

        top_name = cands[0]["item_name"] if cands else None
        top_conf = float(cands[0]["confidence"]) if cands else 0.0
        second_conf = float(cands[1]["confidence"]) if len(cands) >= 2 else 0.0
        margin = top_conf - second_conf

        if top_name and (top_conf >= self.NEIDAN_MATCH_THRESHOLD or (top_conf >= 0.60 and margin >= 0.08)):
            status = "matched"
            needs_review = False
        elif top_name and top_conf >= self.NEIDAN_LOW_THRESHOLD:
            status = "low_confidence"
            needs_review = True
        else:
            status = "unrecognized"
            needs_review = True
            top_name = None

        return {
            "grid": spec.grid,
            "row": spec.row,
            "col": spec.col,
            "slot_index": spec.slot_index,
            "occupied": True,
            "category": "低级内丹",
            "item_name": top_name,
            "quantity": 1 if top_name else 0,
            "confidence": round(top_conf, 4),
            "status": status,
            "needs_review": needs_review,
            "raw_ocr_text": "",
            "raw_quantity_text": "",
            "ignore_reason": "",
            "candidates": cands,
            "crop_data_url": raw_cell.get("crop_data_url", ""),
        }

    def _classify_fabao_cell(
        self,
        spec: _GridCellSpec,
        raw_cell: Mapping[str, Any],
        *,
        strict_bag_filter: bool = False,
    ) -> dict[str, Any]:
        ocr_cands, raw_ocr, is_suipian_ocr = match_fabao_ocr(
            raw_cell.get("label_ocr"),
            raw_cell.get("label_ocr_alt"),
        )
        qty_val, qty_raw = _parse_stack_quantity(
            raw_cell.get("qty_ocr_alt"),
            raw_cell.get("qty_ocr"),
        )
        quantity = qty_val if qty_val is not None else 1

        # Explicit 法宝碎片 exclusion via OCR or template match
        tmpl_matches = list(raw_cell.get("template_matches") or [])
        top_tmpl_is_suipian = (
            bool(tmpl_matches)
            and str(tmpl_matches[0].get("item_name")) == "法宝碎片"
            and float(tmpl_matches[0].get("confidence", 0.0)) >= 0.65
        )
        if is_suipian_ocr or top_tmpl_is_suipian:
            return {
                "grid": spec.grid,
                "row": spec.row,
                "col": spec.col,
                "slot_index": spec.slot_index,
                "occupied": True,
                "category": "法宝",
                "item_name": None,
                "quantity": 0,
                "confidence": 0.0,
                "status": "ignored_non_target",
                "needs_review": False,
                "raw_ocr_text": raw_ocr or "法宝碎片",
                "raw_quantity_text": str(qty_val) if qty_val is not None else "",
                "ignore_reason": "法宝碎片（默认排除，非目标法宝精华）",
                "candidates": [],
                "crop_data_url": raw_cell.get("crop_data_url", ""),
            }

        # Merge OCR candidates + template candidates
        merged: dict[str, float] = {}
        for c in ocr_cands:
            nm = c["item_name"]
            if nm in FABAO_JINGHUA_ITEMS:
                merged[nm] = max(merged.get(nm, 0.0), float(c["confidence"]))
        for m in tmpl_matches:
            nm = str(m.get("item_name", ""))
            if nm not in FABAO_JINGHUA_ITEMS:
                continue
            sc = float(m.get("confidence", 0.0))
            if nm in merged:
                # Agreement between OCR and template gives a strong boost
                merged[nm] = min(0.995, max(merged[nm], sc) + 0.04)
            else:
                merged[nm] = sc

        ranked = sorted(merged.items(), key=lambda kv: (-kv[1], kv[0]))[:3]
        cands = [
            {"item_name": nm, "category": "法宝", "confidence": round(sc, 4)}
            for nm, sc in ranked
        ]

        top_name = cands[0]["item_name"] if cands else None
        top_conf = float(cands[0]["confidence"]) if cands else 0.0

        # In `我的包裹`, ignore unrelated bag items (keys, beans, gems) unless match is very strong
        if strict_bag_filter and top_conf < 0.78:
            return {
                "grid": spec.grid,
                "row": spec.row,
                "col": spec.col,
                "slot_index": spec.slot_index,
                "occupied": True,
                "category": "法宝",
                "item_name": None,
                "quantity": 0,
                "confidence": round(top_conf, 4),
                "status": "ignored_non_target",
                "needs_review": False,
                "raw_ocr_text": raw_ocr,
                "raw_quantity_text": str(qty_val) if qty_val is not None else "",
                "ignore_reason": "包裹内非目标摆摊物品",
                "candidates": [],
                "crop_data_url": raw_cell.get("crop_data_url", ""),
            }

        if top_name and top_conf >= self.FABAO_MATCH_THRESHOLD:
            status = "matched"
            needs_review = False
        elif top_name and top_conf >= self.FABAO_LOW_THRESHOLD:
            status = "low_confidence"
            needs_review = True
        else:
            status = "unrecognized"
            needs_review = True
            top_name = None

        return {
            "grid": spec.grid,
            "row": spec.row,
            "col": spec.col,
            "slot_index": spec.slot_index,
            "occupied": True,
            "category": "法宝",
            "item_name": top_name,
            "quantity": quantity if top_name else 0,
            "confidence": round(top_conf, 4),
            "status": status,
            "needs_review": needs_review,
            "raw_ocr_text": raw_ocr,
            "raw_quantity_text": str(qty_val) if qty_val is not None else qty_raw,
            "ignore_reason": "",
            "candidates": cands,
            "crop_data_url": raw_cell.get("crop_data_url", ""),
        }

    def parse(
        self,
        image_path: str | Path,
        *,
        category_hint: str = "auto",
        include_bag: bool = False,
        include_thumbnails: bool = True,
    ) -> dict[str, Any]:
        """Parse an MHXY warehouse/bag screenshot and return structured JSON payload."""
        t0 = time.monotonic()
        src = Path(image_path).expanduser().resolve()
        if not src.exists() or not src.is_file():
            raise FileNotFoundError(f"Screenshot file not found: {src}")

        explicit_category: str | None = None
        if category_hint and str(category_hint).strip().lower() != "auto":
            explicit_category = normalize_category_key(str(category_hint))

        own_helper = self._external_helper is None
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

        warnings: list[str] = []
        try:
            layout = self._detect_layout(helper, src, include_bag=include_bag)
            all_specs: list[_GridCellSpec] = layout["cells"]
            primary_specs = [c for c in all_specs if c.grid != "bag"]
            bag_specs = [c for c in all_specs if c.grid == "bag"]

            detected_category = explicit_category
            if detected_category is None:
                detected_category = _infer_category_from_tab_text(layout["warehouse_tab_text"])
            if detected_category is None:
                detected_category = self._infer_category_from_cells(helper, src, primary_specs)

            parsed_cells: list[dict[str, Any]] = []

            # 1. Parse primary warehouse / cropped grid cells
            if primary_specs:
                eff_cat = detected_category or "法宝"
                if eff_cat == "低级兽诀":
                    raw_res = helper.parse_inventory_cells(
                        src,
                        [c.to_helper_dict() for c in primary_specs],
                        include_thumbnails=include_thumbnails,
                        run_label_ocr=True,
                        label_subrect=DEFAULT_LABEL_SUBRECT,
                        label_ocr_scale=3.0,
                        run_qty_ocr=False,
                        match_mode="none",
                    )
                    by_id = {c["id"]: c for c in (raw_res.get("cells") or [])}
                    for spec in primary_specs:
                        rc = by_id.get(spec.cell_id)
                        if not rc or not rc.get("occupied"):
                            continue
                        parsed_cells.append(self._classify_shoujue_cell(spec, rc))

                elif eff_cat == "低级内丹":
                    neidan_templates = load_templates_for_category(
                        "低级内丹",
                        icon_templates_dir=self.config.icon_templates_dir,
                        custom_templates_dir=self.config.custom_templates_dir,
                    )
                    if not neidan_templates:
                        warnings.append("未找到低级内丹图标模板（assets/icon_templates/neidan），请先添加或学习模板。")
                    raw_res = helper.parse_inventory_cells(
                        src,
                        [c.to_helper_dict() for c in primary_specs],
                        include_thumbnails=include_thumbnails,
                        run_label_ocr=False,
                        run_qty_ocr=True,
                        qty_subrect=DEFAULT_QTY_SUBRECT,
                        qty_ocr_scale=4.0,
                        templates=neidan_templates,
                        match_mode="neidan_orb",
                        top_k=5,
                    )
                    by_id = {c["id"]: c for c in (raw_res.get("cells") or [])}
                    for spec in primary_specs:
                        rc = by_id.get(spec.cell_id)
                        if not rc or not rc.get("occupied"):
                            continue
                        parsed_cells.append(self._classify_neidan_cell(spec, rc))

                else:  # 法宝 (法宝精华)
                    fabao_templates = load_templates_for_category(
                        "法宝",
                        icon_templates_dir=self.config.icon_templates_dir,
                        custom_templates_dir=self.config.custom_templates_dir,
                    )
                    if not fabao_templates:
                        warnings.append("未找到法宝精华图标模板（assets/icon_templates/fabao），当前仅依赖文字与自定义模板。")
                    raw_res = helper.parse_inventory_cells(
                        src,
                        [c.to_helper_dict() for c in primary_specs],
                        include_thumbnails=include_thumbnails,
                        run_label_ocr=True,
                        label_subrect=DEFAULT_LABEL_SUBRECT,
                        label_ocr_scale=3.0,
                        run_qty_ocr=True,
                        qty_subrect=DEFAULT_QTY_SUBRECT,
                        qty_ocr_scale=4.0,
                        templates=fabao_templates,
                        match_mode="fabao_icon",
                        top_k=5,
                    )
                    by_id = {c["id"]: c for c in (raw_res.get("cells") or [])}
                    for spec in primary_specs:
                        rc = by_id.get(spec.cell_id)
                        if not rc or not rc.get("occupied"):
                            continue
                        parsed_cells.append(self._classify_fabao_cell(spec, rc, strict_bag_filter=False))

            # 2. Optionally parse right 5x5 `我的包裹` grid (mixed items; filter out non-targets strictly!)
            if include_bag and bag_specs:
                neidan_templates = load_templates_for_category(
                    "低级内丹",
                    icon_templates_dir=self.config.icon_templates_dir,
                    custom_templates_dir=self.config.custom_templates_dir,
                )
                fabao_templates = load_templates_for_category(
                    "法宝",
                    icon_templates_dir=self.config.icon_templates_dir,
                    custom_templates_dir=self.config.custom_templates_dir,
                )
                bag_probe = helper.parse_inventory_cells(
                    src,
                    [c.to_helper_dict() for c in bag_specs],
                    include_thumbnails=include_thumbnails,
                    run_label_ocr=True,
                    label_subrect=DEFAULT_LABEL_SUBRECT,
                    label_ocr_scale=3.0,
                    run_qty_ocr=True,
                    qty_subrect=DEFAULT_QTY_SUBRECT,
                    qty_ocr_scale=4.0,
                    templates=fabao_templates,
                    match_mode="fabao_icon" if fabao_templates else "none",
                    top_k=5,
                )
                bag_by_id = {c["id"]: c for c in (bag_probe.get("cells") or [])}

                # Check if any bag cell looks like a 低级内丹 orb and match against neidan templates
                neidan_bag_specs = [
                    spec
                    for spec in bag_specs
                    if bag_by_id.get(spec.cell_id, {}).get("occupied")
                    and _is_neidan_orb_profile(bag_by_id[spec.cell_id].get("stats") or {})
                ]
                neidan_bag_by_id: dict[str, Any] = {}
                if neidan_bag_specs and neidan_templates:
                    nd_res = helper.parse_inventory_cells(
                        src,
                        [c.to_helper_dict() for c in neidan_bag_specs],
                        include_thumbnails=False,
                        run_label_ocr=False,
                        run_qty_ocr=False,
                        templates=neidan_templates,
                        match_mode="neidan_orb",
                        top_k=5,
                    )
                    neidan_bag_by_id = {c["id"]: c for c in (nd_res.get("cells") or [])}

                for spec in bag_specs:
                    rc = bag_by_id.get(spec.cell_id)
                    if not rc or not rc.get("occupied"):
                        continue
                    st = rc.get("stats") or {}
                    if _is_shoujue_scroll_profile(st):
                        parsed_cells.append(self._classify_shoujue_cell(spec, rc, strict_bag_filter=True))
                    elif _is_neidan_orb_profile(st):
                        merged_rc = dict(rc)
                        if spec.cell_id in neidan_bag_by_id:
                            merged_rc["template_matches"] = neidan_bag_by_id[spec.cell_id].get("template_matches", [])
                        parsed_cells.append(self._classify_neidan_cell(spec, merged_rc))
                    else:
                        parsed_cells.append(self._classify_fabao_cell(spec, rc, strict_bag_filter=True))

            # 3. Aggregate summary & stats
            agg: dict[tuple[str, str], dict[str, Any]] = {}
            matched_cells = 0
            low_conf_cells = 0
            unrecognized_cells = 0
            ignored_cells = 0

            for cell in parsed_cells:
                st_str = cell["status"]
                if st_str == "matched":
                    matched_cells += 1
                elif st_str == "low_confidence":
                    low_conf_cells += 1
                elif st_str == "unrecognized":
                    unrecognized_cells += 1
                elif st_str == "ignored_non_target":
                    ignored_cells += 1

                if cell.get("item_name") and st_str in ("matched", "low_confidence") and int(cell.get("quantity", 0)) > 0:
                    key = (str(cell["category"]), str(cell["item_name"]))
                    bucket = agg.get(key)
                    conf = float(cell.get("confidence", 0.0))
                    qty = int(cell["quantity"])
                    if bucket is None:
                        agg[key] = {
                            "category": key[0],
                            "item_name": key[1],
                            "quantity": qty,
                            "slot_count": 1,
                            "min_confidence": conf,
                            "_sum_conf": conf,
                        }
                    else:
                        bucket["quantity"] += qty
                        bucket["slot_count"] += 1
                        if conf < bucket["min_confidence"]:
                            bucket["min_confidence"] = conf
                        bucket["_sum_conf"] += conf

            cat_rank = {c: i for i, c in enumerate(CATEGORY_ORDER)}
            summary = []
            for bucket in sorted(
                agg.values(),
                key=lambda b: (cat_rank.get(b["category"], 99), b["item_name"]),
            ):
                sc = bucket["slot_count"]
                summary.append(
                    {
                        "category": bucket["category"],
                        "item_name": bucket["item_name"],
                        "quantity": bucket["quantity"],
                        "slot_count": sc,
                        "min_confidence": round(bucket["min_confidence"], 4),
                        "avg_confidence": round(bucket["_sum_conf"] / max(1, sc), 4),
                    }
                )

            elapsed_ms = int(round((time.monotonic() - t0) * 1000))
            return {
                "ok": True,
                "image_path": str(src),
                "image_width": layout["width"],
                "image_height": layout["height"],
                "layout_mode": layout["layout_mode"],
                "detected_category": detected_category,
                "warehouse_tab_text": layout["warehouse_tab_text"],
                "pagination_text": layout["pagination_text"],
                "include_bag": bool(include_bag),
                "elapsed_ms": elapsed_ms,
                "cells": parsed_cells,
                "summary": summary,
                "stats": {
                    "total_cells_scanned": len(all_specs),
                    "occupied_cells": len(parsed_cells),
                    "matched_cells": matched_cells,
                    "low_confidence_cells": low_conf_cells,
                    "unrecognized_cells": unrecognized_cells,
                    "ignored_cells": ignored_cells,
                },
                "warnings": warnings,
            }
        finally:
            if own_helper:
                helper.close()
