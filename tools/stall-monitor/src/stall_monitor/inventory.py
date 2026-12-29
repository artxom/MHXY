"""5-account warehouse inventory persistence, cross-matching, and custom template store."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path
import shutil
import time
from typing import Any, Mapping, Sequence

from .catalog import (
    CATEGORY_ORDER,
    CATEGORY_SPECS,
    get_category_display_name,
    match_subcategory_item,
    normalize_category_key,
    total_canonical_items,
)

INVENTORY_SCHEMA_VERSION = 1


@dataclass(frozen=True)
class SquadSlotMeta:
    slot: int
    speed_label: str
    role_label: str
    sect: str
    short_sect: str
    character_name: str
    short_label: str
    display_name: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "slot": self.slot,
            "speed_label": self.speed_label,
            "role_label": self.role_label,
            "sect": self.sect,
            "short_sect": self.short_sect,
            "character_name": self.character_name,
            "short_label": self.short_label,
            "display_name": self.display_name,
        }


SQUAD_SLOTS: tuple[SquadSlotMeta, ...] = (
    SquadSlotMeta(
        slot=1,
        speed_label="一速",
        role_label="封系",
        sect="女儿村",
        short_sect="女儿村",
        character_name="长孙静",
        short_label="1速女儿",
        display_name="一速（封系）· 女儿村 长孙静",
    ),
    SquadSlotMeta(
        slot=2,
        speed_label="二速",
        role_label="辅助",
        sect="阴曹地府",
        short_sect="地府",
        character_name="喵千岁",
        short_label="2速地府",
        display_name="二速（辅助）· 地府 喵千岁",
    ),
    SquadSlotMeta(
        slot=3,
        speed_label="三速",
        role_label="治疗",
        sect="普陀山",
        short_sect="普陀山",
        character_name="神天兵",
        short_label="3速普陀",
        display_name="三速（治疗）· 普陀山 神天兵",
    ),
    SquadSlotMeta(
        slot=4,
        speed_label="四速",
        role_label="物理",
        sect="花果山",
        short_sect="花果山",
        character_name="龙太子",
        short_label="4速花果",
        display_name="四速（物理）· 花果山 龙太子",
    ),
    SquadSlotMeta(
        slot=5,
        speed_label="五速",
        role_label="法系",
        sect="魔王寨",
        short_sect="魔王",
        character_name="巨魔王",
        short_label="5速魔王",
        display_name="五速（法系）· 魔王 巨魔王",
    ),
)

SQUAD_SLOT_MAP: dict[int, SquadSlotMeta] = {m.slot: m for m in SQUAD_SLOTS}


def _now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


def normalize_slot(slot: int | str) -> int:
    try:
        num = int(slot)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid slot: {slot!r} (expected integer 1..5)") from exc
    if num not in SQUAD_SLOT_MAP:
        raise ValueError(f"Invalid slot: {num} (expected integer 1..5)")
    return num


def normalize_canonical_item(category: str, item_name: str) -> tuple[str, str]:
    """Normalize `(category, item_name)` to exact canonical keys from `catalog.py`."""
    cat_key = normalize_category_key(category)
    raw_name = str(item_name or "").strip()
    if not raw_name:
        raise ValueError("Item name must not be empty")
    spec = CATEGORY_SPECS[cat_key]
    if raw_name in spec.items:
        return cat_key, raw_name
    matched = match_subcategory_item(raw_name, cat_key, include_non_targets=False)
    if matched is not None and matched in spec.items:
        return cat_key, matched
    raise ValueError(
        f"Unknown canonical item {item_name!r} in category {cat_key!r}"
    )


def _empty_category_items() -> dict[str, dict[str, int]]:
    return {cat: {} for cat in CATEGORY_ORDER}


def default_account_dict(meta: SquadSlotMeta) -> dict[str, Any]:
    out = meta.to_dict()
    out["updated_at"] = None
    out["items"] = _empty_category_items()
    return out


def default_inventory_dict() -> dict[str, Any]:
    return {
        "version": INVENTORY_SCHEMA_VERSION,
        "updated_at": None,
        "accounts": {
            str(meta.slot): default_account_dict(meta) for meta in SQUAD_SLOTS
        },
    }


def normalize_inventory_dict(raw: Mapping[str, Any] | None) -> dict[str, Any]:
    """Normalize a raw JSON object into canonical `state/inventory.json` shape."""
    base = default_inventory_dict()
    if not isinstance(raw, Mapping):
        return base

    updated_at = raw.get("updated_at")
    base["updated_at"] = str(updated_at) if isinstance(updated_at, str) and updated_at.strip() else None

    raw_accounts = raw.get("accounts")
    if not isinstance(raw_accounts, Mapping):
        return base

    for meta in SQUAD_SLOTS:
        slot_key = str(meta.slot)
        src_acc = raw_accounts.get(slot_key)
        if not isinstance(src_acc, Mapping):
            continue
        acc = base["accounts"][slot_key]
        acc_updated = src_acc.get("updated_at")
        acc["updated_at"] = (
            str(acc_updated) if isinstance(acc_updated, str) and acc_updated.strip() else None
        )
        raw_items = src_acc.get("items")
        if not isinstance(raw_items, Mapping):
            continue
        for raw_cat, cat_entries in raw_items.items():
            if not isinstance(cat_entries, Mapping):
                continue
            try:
                cat_key = normalize_category_key(str(raw_cat))
            except ValueError:
                continue
            target_cat_map = acc["items"][cat_key]
            for raw_item, raw_qty in cat_entries.items():
                try:
                    qty = int(raw_qty)
                except (TypeError, ValueError):
                    continue
                if qty <= 0:
                    continue
                try:
                    _, canonical_item = normalize_canonical_item(cat_key, str(raw_item))
                except ValueError:
                    # Keep unrecognized legacy string safely if somehow hand-edited, skipping non-targets
                    cand = str(raw_item).strip()
                    if not cand or cand in CATEGORY_SPECS[cat_key].non_target_subitems:
                        continue
                    canonical_item = cand
                target_cat_map[canonical_item] = target_cat_map.get(canonical_item, 0) + qty

    return base


def count_total_items(state: Mapping[str, Any]) -> int:
    total = 0
    accounts = state.get("accounts")
    if not isinstance(accounts, Mapping):
        return 0
    for acc in accounts.values():
        if not isinstance(acc, Mapping):
            continue
        items = acc.get("items")
        if not isinstance(items, Mapping):
            continue
        for cat_map in items.values():
            if not isinstance(cat_map, Mapping):
                continue
            for qty in cat_map.values():
                try:
                    q = int(qty)
                    if q > 0:
                        total += q
                except (TypeError, ValueError):
                    pass
    return total


def _atomic_write_json(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".tmp.{os.getpid()}.{int(time.time() * 1000)}")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


class InventoryStore:
    """Atomic reader/writer for `tools/stall-monitor/state/inventory.json`."""

    def __init__(self, inventory_path: str | Path) -> None:
        self.path = Path(inventory_path)

    def load(self) -> dict[str, Any]:
        if not self.path.exists():
            return default_inventory_dict()
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return default_inventory_dict()
        return normalize_inventory_dict(raw)

    def save(self, state: Mapping[str, Any]) -> dict[str, Any]:
        normalized = normalize_inventory_dict(state)
        _atomic_write_json(self.path, normalized)
        return normalized

    def format_response(self, state: Mapping[str, Any]) -> dict[str, Any]:
        normalized = normalize_inventory_dict(state)
        return {
            "ok": True,
            "inventory_path": str(self.path),
            "version": normalized["version"],
            "updated_at": normalized["updated_at"],
            "total_items": count_total_items(normalized),
            "accounts": normalized["accounts"],
        }

    def get_response_payload(self) -> dict[str, Any]:
        return self.format_response(self.load())

    def apply_items(
        self,
        slot: int | str,
        mode: str,
        items: Sequence[Mapping[str, Any]],
        *,
        category: str | None = None,
    ) -> dict[str, Any]:
        slot_num = normalize_slot(slot)
        if mode not in ("merge", "replace_category", "replace_slot"):
            raise ValueError(
                f"Invalid mode: {mode!r} (expected 'merge', 'replace_category', or 'replace_slot')"
            )

        explicit_cat = normalize_category_key(category) if category else None
        normalized_entries: list[tuple[str, str, int]] = []
        seen_cats: set[str] = set()

        for entry in items:
            if not isinstance(entry, Mapping):
                continue
            raw_cat = entry.get("category") or explicit_cat
            raw_item = entry.get("item_name") if "item_name" in entry else entry.get("itemName")
            raw_qty = entry.get("quantity", 1)
            if not raw_cat or not raw_item:
                continue
            try:
                qty = int(raw_qty)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Invalid quantity {raw_qty!r} for item {raw_item!r}") from exc
            cat_key, canonical_item = normalize_canonical_item(str(raw_cat), str(raw_item))
            if qty > 0:
                normalized_entries.append((cat_key, canonical_item, qty))
            seen_cats.add(cat_key)

        state = self.load()
        acc = state["accounts"][str(slot_num)]

        if mode == "replace_slot":
            acc["items"] = _empty_category_items()
        elif mode == "replace_category":
            cats_to_clear: set[str] = set()
            if explicit_cat is not None:
                cats_to_clear.add(explicit_cat)
            elif seen_cats:
                cats_to_clear.update(seen_cats)
            for ck in cats_to_clear:
                acc["items"][ck] = {}

        for cat_key, canonical_item, qty in normalized_entries:
            cat_map = acc["items"][cat_key]
            cat_map[canonical_item] = cat_map.get(canonical_item, 0) + qty

        now_ts = _now_iso()
        acc["updated_at"] = now_ts
        state["updated_at"] = now_ts
        return self.save(state)

    def adjust_item(
        self,
        slot: int | str,
        category: str,
        item_name: str,
        *,
        delta: int | None = None,
        quantity: int | None = None,
    ) -> dict[str, Any]:
        if (delta is None) == (quantity is None):
            raise ValueError("Provide exactly one of 'delta' or 'quantity'")
        slot_num = normalize_slot(slot)
        cat_key, canonical_item = normalize_canonical_item(category, item_name)

        state = self.load()
        acc = state["accounts"][str(slot_num)]
        cat_map = acc["items"][cat_key]
        cur = int(cat_map.get(canonical_item, 0))
        new_qty = max(0, cur + int(delta)) if delta is not None else max(0, int(quantity))  # type: ignore[arg-type]

        if new_qty <= 0:
            cat_map.pop(canonical_item, None)
        else:
            cat_map[canonical_item] = new_qty

        now_ts = _now_iso()
        acc["updated_at"] = now_ts
        state["updated_at"] = now_ts
        return self.save(state)

    def clear(self, slot: int | str, *, category: str | None = None) -> dict[str, Any]:
        slot_num = normalize_slot(slot)
        explicit_cat = normalize_category_key(category) if category else None

        state = self.load()
        acc = state["accounts"][str(slot_num)]
        if explicit_cat is not None:
            acc["items"][explicit_cat] = {}
        else:
            acc["items"] = _empty_category_items()

        now_ts = _now_iso()
        acc["updated_at"] = now_ts
        state["updated_at"] = now_ts
        return self.save(state)


def get_catalog_payload() -> dict[str, Any]:
    """Return canonical 102-item catalog and 5-slot squad metadata."""
    categories = []
    for cat_key in CATEGORY_ORDER:
        spec = CATEGORY_SPECS[cat_key]
        categories.append(
            {
                "key": spec.key,
                "display_name": spec.display_name,
                "is_stackable": spec.is_stackable,
                "items": list(spec.items),
            }
        )
    return {
        "ok": True,
        "total_items": total_canonical_items(),
        "categories": categories,
        "slots": [m.to_dict() for m in SQUAD_SLOTS],
    }


# ---------------------------------------------------------------------------
# Vacancy <-> Inventory Cross-Matching ("可出货提醒")
# ---------------------------------------------------------------------------


@dataclass
class SellableHolder:
    slot: int
    short_label: str
    character_name: str
    sect: str
    quantity: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "slot": self.slot,
            "short_label": self.short_label,
            "character_name": self.character_name,
            "sect": self.sect,
            "quantity": self.quantity,
        }


@dataclass
class SellableMatch:
    category: str
    category_display_name: str
    item_name: str
    is_new: bool
    occupied_slots: int
    empty_slots: int
    pagination_text: str
    min_price: int | None
    max_price: int | None
    total_owned: int
    holders: list[SellableHolder]

    def holders_summary(self) -> str:
        return "、".join(f"{h.short_label}×{h.quantity}" for h in self.holders)

    def to_dict(self) -> dict[str, Any]:
        return {
            "category": self.category,
            "category_display_name": self.category_display_name,
            "item_name": self.item_name,
            "is_new": self.is_new,
            "occupied_slots": self.occupied_slots,
            "empty_slots": self.empty_slots,
            "pagination_text": self.pagination_text,
            "min_price": self.min_price,
            "max_price": self.max_price,
            "total_owned": self.total_owned,
            "holders": [h.to_dict() for h in self.holders],
        }


def _extract_vacancy_fields(entry: Any) -> dict[str, Any] | None:
    if isinstance(entry, Mapping):
        is_vacant = bool(entry.get("is_vacant", True))
        if not is_vacant:
            return None
        raw_cat = entry.get("category")
        raw_item = entry.get("item_name") if "item_name" in entry else entry.get("itemName")
        if not raw_cat or not raw_item:
            return None
        occupied = int(entry.get("occupied_slots", 0))
        empty = int(entry.get("empty_slots", max(0, 8 - occupied)))
        pag = str(entry.get("pagination_text", "") or "")
        min_p = entry.get("min_price")
        max_p = entry.get("max_price")
        status_tag = str(entry.get("status_tag", "") or "")
        is_new_hint = entry.get("is_new")
        return {
            "category": str(raw_cat),
            "item_name": str(raw_item),
            "occupied_slots": occupied,
            "empty_slots": empty,
            "pagination_text": pag,
            "min_price": int(min_p) if min_p is not None else None,
            "max_price": int(max_p) if max_p is not None else None,
            "is_new_hint": bool(is_new_hint) if is_new_hint is not None else (status_tag == "[新增]" if status_tag else None),
        }

    # VacancyResult dataclass or duck-typed object
    if not getattr(entry, "is_vacant", False):
        return None
    raw_cat = getattr(entry, "category", "")
    raw_item = getattr(entry, "item_name", "")
    if not raw_cat or not raw_item:
        return None
    occupied = int(getattr(entry, "occupied_slots", 0))
    empty = int(getattr(entry, "empty_slots", max(0, 8 - occupied)))
    return {
        "category": str(raw_cat),
        "item_name": str(raw_item),
        "occupied_slots": occupied,
        "empty_slots": empty,
        "pagination_text": str(getattr(entry, "pagination_text", "") or ""),
        "min_price": getattr(entry, "min_price", None),
        "max_price": getattr(entry, "max_price", None),
        "is_new_hint": None,
    }


def match_vacancies_with_inventory(
    vacancies: Sequence[Any],
    inventory_state: Mapping[str, Any] | None,
    *,
    previous_vacant_keys: set[tuple[str, str]] | None = None,
) -> list[SellableMatch]:
    """Cross-match live stall vacancies against the 5-account inventory."""
    inv = normalize_inventory_dict(inventory_state)
    accounts = inv["accounts"]
    prev_keys = previous_vacant_keys or set()
    cat_rank = {c: i for i, c in enumerate(CATEGORY_ORDER)}

    # Index inventory by (cat_key, item_name) -> list[SellableHolder]
    stock_index: dict[tuple[str, str], list[SellableHolder]] = {}
    for meta in SQUAD_SLOTS:
        acc = accounts.get(str(meta.slot))
        if not isinstance(acc, Mapping):
            continue
        items_by_cat = acc.get("items")
        if not isinstance(items_by_cat, Mapping):
            continue
        for cat_key in CATEGORY_ORDER:
            cat_map = items_by_cat.get(cat_key)
            if not isinstance(cat_map, Mapping):
                continue
            for item_name, qty in cat_map.items():
                if int(qty) <= 0:
                    continue
                holder = SellableHolder(
                    slot=meta.slot,
                    short_label=meta.short_label,
                    character_name=meta.character_name,
                    sect=meta.sect,
                    quantity=int(qty),
                )
                stock_index.setdefault((cat_key, str(item_name)), []).append(holder)

    if not stock_index:
        return []

    matches: list[SellableMatch] = []
    seen_pairs: set[tuple[str, str]] = set()

    for raw_vac in vacancies:
        info = _extract_vacancy_fields(raw_vac)
        if info is None:
            continue
        try:
            cat_key, canonical_item = normalize_canonical_item(info["category"], info["item_name"])
        except ValueError:
            try:
                cat_key = normalize_category_key(info["category"])
            except ValueError:
                continue
            canonical_item = info["item_name"].strip()

        pair = (cat_key, canonical_item)
        if pair in seen_pairs:
            continue
        holders = stock_index.get(pair)
        if not holders:
            continue
        seen_pairs.add(pair)

        if info["is_new_hint"] is not None:
            is_new = bool(info["is_new_hint"])
        else:
            is_new = pair not in prev_keys

        sorted_holders = sorted(holders, key=lambda h: h.slot)
        total_owned = sum(h.quantity for h in sorted_holders)

        matches.append(
            SellableMatch(
                category=cat_key,
                category_display_name=get_category_display_name(cat_key),
                item_name=canonical_item,
                is_new=is_new,
                occupied_slots=info["occupied_slots"],
                empty_slots=info["empty_slots"],
                pagination_text=info["pagination_text"],
                min_price=info["min_price"],
                max_price=info["max_price"],
                total_owned=total_owned,
                holders=sorted_holders,
            )
        )

    matches.sort(
        key=lambda m: (
            cat_rank.get(m.category, 99),
            0 if m.is_new else 1,
            -m.empty_slots,
            -m.total_owned,
            m.item_name,
        )
    )
    return matches


# ---------------------------------------------------------------------------
# Learned Custom Templates Store (`state/custom_templates/`)
# ---------------------------------------------------------------------------


class CustomTemplateStore:
    """Manages user-learned custom icon templates under `state/custom_templates/`."""

    VALID_EXTS = {".png", ".jpg", ".jpeg", ".webp"}

    def __init__(self, root_dir: str | Path) -> None:
        self.root_dir = Path(root_dir)

    @property
    def manifest_path(self) -> Path:
        return self.root_dir / "manifest.json"

    def _load_manifest(self) -> dict[str, Any]:
        if not self.manifest_path.exists():
            return {"version": 1, "templates": []}
        try:
            data = json.loads(self.manifest_path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("templates"), list):
                return data
        except (OSError, json.JSONDecodeError):
            pass
        return {"version": 1, "templates": []}

    def _save_manifest(self, manifest: Mapping[str, Any]) -> None:
        _atomic_write_json(self.manifest_path, manifest)

    def learn_template(
        self,
        category: str,
        item_name: str,
        image_path: str | Path,
    ) -> dict[str, Any]:
        cat_key, canonical_item = normalize_canonical_item(category, item_name)
        src = Path(image_path).expanduser().resolve()
        if not src.exists() or not src.is_file() or src.stat().st_size == 0:
            raise FileNotFoundError(f"Template image not found or empty: {src}")

        ext = src.suffix.lower()
        if ext not in self.VALID_EXTS:
            ext = ".png"

        cat_dir = self.root_dir / cat_key
        cat_dir.mkdir(parents=True, exist_ok=True)
        safe_item = canonical_item.replace("/", "_").replace("\\", "_")
        ts_ms = int(time.time() * 1000)
        dst = cat_dir / f"{safe_item}__{ts_ms}{ext}"
        while dst.exists():
            ts_ms += 1
            dst = cat_dir / f"{safe_item}__{ts_ms}{ext}"
        shutil.copy2(src, dst)

        rel_path = str(dst.relative_to(self.root_dir))
        manifest = self._load_manifest()
        entries: list[dict[str, Any]] = [
            e
            for e in manifest.get("templates", [])
            if isinstance(e, dict)
            and (self.root_dir / str(e.get("file", ""))).exists()
        ]
        entries.append(
            {
                "category": cat_key,
                "item_name": canonical_item,
                "file": rel_path,
                "created_at": _now_iso(),
            }
        )
        manifest["templates"] = entries
        manifest["updated_at"] = _now_iso()
        self._save_manifest(manifest)

        item_count = sum(
            1
            for e in entries
            if e.get("category") == cat_key and e.get("item_name") == canonical_item
        )
        return {
            "ok": True,
            "category": cat_key,
            "item_name": canonical_item,
            "saved_path": str(dst),
            "template_count": item_count,
        }

    def list_templates(self, category: str | None = None) -> list[dict[str, Any]]:
        target_cat = normalize_category_key(category) if category else None
        out: list[dict[str, Any]] = []
        seen_paths: set[str] = set()

        manifest = self._load_manifest()
        for entry in manifest.get("templates", []):
            if not isinstance(entry, Mapping):
                continue
            raw_cat = entry.get("category")
            raw_item = entry.get("item_name")
            rel_file = entry.get("file")
            if not raw_cat or not raw_item or not rel_file:
                continue
            try:
                cat_key, canonical_item = normalize_canonical_item(str(raw_cat), str(raw_item))
            except ValueError:
                continue
            if target_cat is not None and cat_key != target_cat:
                continue
            full_path = (self.root_dir / str(rel_file)).resolve()
            if not full_path.exists():
                continue
            sp = str(full_path)
            if sp in seen_paths:
                continue
            seen_paths.add(sp)
            out.append(
                {
                    "category": cat_key,
                    "item_name": canonical_item,
                    "path": sp,
                    "source": "custom",
                }
            )

        # Also pick up manually dropped files under `custom_templates/<cat>/<item>.png`
        cats_to_scan = (target_cat,) if target_cat is not None else CATEGORY_ORDER
        for cat_key in cats_to_scan:
            cat_dir = self.root_dir / cat_key
            if not cat_dir.is_dir():
                continue
            for fp in sorted(cat_dir.iterdir()):
                if not fp.is_file() or fp.suffix.lower() not in self.VALID_EXTS:
                    continue
                sp = str(fp.resolve())
                if sp in seen_paths:
                    continue
                stem = fp.stem.split("__", 1)[0]
                try:
                    _, canonical_item = normalize_canonical_item(cat_key, stem)
                except ValueError:
                    continue
                seen_paths.add(sp)
                out.append(
                    {
                        "category": cat_key,
                        "item_name": canonical_item,
                        "path": sp,
                        "source": "custom",
                    }
                )

        return out
