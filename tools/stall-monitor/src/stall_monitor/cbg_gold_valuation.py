"""CBG gold-account item extraction, valuation, classification, history diff, and re-evaluation."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, ROUND_FLOOR
import json
import os
from pathlib import Path
import time
from typing import Any, Mapping, Sequence

from .cbg_gold_client import CHANNEL_ORDER, resolve_school_name
from .cbg_gold_config import CbgGoldConfig

ITEM_ID_SHENDOUDOU = 34022
ITEM_ID_BAOSHICHUI = 35012
PERMANENT_BOUND_FUTURE_WINDOW_SEC = 62_208_000  # 720 days, matches NetEase `chunk_79.js` (`62208e3`)
HISTORY_RETENTION_DAYS = 30

CATEGORY_LABELS: dict[str, str] = {
    "item": "道具号",
    "gold": "金币号",
    "hybrid": "混合号",
}

STAGE_LABELS: dict[str, str] = {
    "onsale": "在售",
    "fair_show": "公示期",
    "draw": "抽签中",
}

_BAD_CREDIT_KEYWORDS: tuple[str, ...] = ("较差", "极差", "差", "低", "不良")


def _now_iso(now: datetime | None = None) -> str:
    dt = now if now is not None else datetime.now().astimezone()
    return dt.isoformat(timespec="seconds")


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _truthy_flag(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return val != 0
    if isinstance(val, str):
        s = val.strip().lower()
        return s not in ("", "0", "false", "no", "none")
    return bool(val)


def _format_ts_date(ts: int) -> str:
    try:
        return datetime.fromtimestamp(ts).strftime("%Y-%m-%d")
    except (OSError, OverflowError, ValueError):
        return str(ts)


def unwrap_equip_desc(raw_desc: Mapping[str, Any] | str) -> dict[str, Any]:
    """Unwrap either `{version, equip_desc}` or an already-parsed `{basic, item_equip}` dict."""
    if isinstance(raw_desc, str):
        parsed = json.loads(raw_desc)
        if not isinstance(parsed, Mapping):
            raise ValueError("equip_desc string did not decode to a JSON object")
        raw_desc = parsed

    if "equip_desc" in raw_desc:
        inner = raw_desc["equip_desc"]
        if isinstance(inner, str):
            decoded = json.loads(inner)
            if not isinstance(decoded, dict):
                raise ValueError("equip_desc inner JSON must be an object")
            return decoded
        if isinstance(inner, Mapping):
            return dict(inner)
        raise ValueError("equip_desc field has unsupported type")

    if "basic" in raw_desc:
        return dict(raw_desc)

    raise ValueError("Payload missing both 'equip_desc' and 'basic'")


def classify_item_trade_state(
    exinfo: Mapping[str, Any] | None,
    *,
    now_sec: float | None = None,
) -> tuple[str, int | None]:
    """Classify an item as `'tradable'`, `'temp_locked'`, or `'bound'` per NetEase `chunk_79.js`.

    Returns `(state, unlock_ts_or_none)`.
    """
    now = time.time() if now_sec is None else float(now_sec)
    ex = exinfo if isinstance(exinfo, Mapping) else {}

    i_bind = _truthy_flag(ex.get("iBind"))
    i_sys_bind = _truthy_flag(ex.get("iSystemBind"))
    i_auction_mask = _safe_int(ex.get("iAllowAuctionMask"), 0)
    i_cbg_bound = _safe_int(ex.get("iCbgShowBound"), 0) == 1
    i_trade = _safe_int(ex.get("iTrade"), 0)

    is_bound = bool(
        i_bind
        or i_sys_bind
        or i_auction_mask == 1
        or i_cbg_bound
        or (i_trade > 0 and i_trade > now + PERMANENT_BOUND_FUTURE_WINDOW_SEC)
    )
    if is_bound:
        return "bound", None

    if i_trade > 0 and i_trade > now:
        return "temp_locked", i_trade

    return "tradable", None


def extract_assets(
    equip_desc: Mapping[str, Any],
    *,
    now_sec: float | None = None,
) -> dict[str, Any]:
    """Extract currency and 神兜兜(34022)/宝石锤(35012) tradable/locked/bound/timebag counts."""
    now = time.time() if now_sec is None else float(now_sec)
    basic = equip_desc.get("basic") if isinstance(equip_desc.get("basic"), Mapping) else {}
    item_equip = equip_desc.get("item_equip") if isinstance(equip_desc.get("item_equip"), Mapping) else {}

    raw_gold = _safe_int(basic.get("iGold"), 0)
    silver = 1_000_000_000 * _safe_int(basic.get("iSilverHi"), 0) + _safe_int(basic.get("iSilver"), 0)
    xianyu = _safe_int(basic.get("iXianYu"), 0)

    counts = {
        "shendoudou_tradable": 0,
        "shendoudou_temp_locked": 0,
        "shendoudou_bound": 0,
        "shendoudou_timebag": 0,
        "baoshichui_tradable": 0,
        "baoshichui_temp_locked": 0,
        "baoshichui_bound": 0,
        "baoshichui_timebag": 0,
    }
    earliest_unlock_ts: int | None = None

    # Scan ONLY backpack (`item_list`) and warehouse (`ware_item_list`) for active assets;
    # NEVER include `recycle_item_list`.
    for container_key in ("item_list", "ware_item_list"):
        items = item_equip.get(container_key)
        if not isinstance(items, list):
            continue
        for entry in items:
            if not isinstance(entry, Mapping):
                continue
            item_type = _safe_int(entry.get("iType"), 0)
            if item_type == ITEM_ID_SHENDOUDOU:
                prefix = "shendoudou"
            elif item_type == ITEM_ID_BAOSHICHUI:
                prefix = "baoshichui"
            else:
                continue

            ex = entry.get("exinfo") if isinstance(entry.get("exinfo"), Mapping) else {}
            raw_amt = entry.get("iAmount")
            if raw_amt is None:
                raw_amt = ex.get("iAmount", 1)
            amt = max(0, _safe_int(raw_amt, 0))
            if amt <= 0:
                continue

            state, unlock_ts = classify_item_trade_state(ex, now_sec=now)
            counts[f"{prefix}_{state}"] += amt
            if state == "temp_locked" and unlock_ts is not None:
                if earliest_unlock_ts is None or unlock_ts < earliest_unlock_ts:
                    earliest_unlock_ts = unlock_ts

    # Track `timebag_item_list` separately (excluded from tradable valuation)
    timebag_items = item_equip.get("timebag_item_list")
    if isinstance(timebag_items, list):
        for entry in timebag_items:
            if not isinstance(entry, Mapping):
                continue
            item_type = _safe_int(entry.get("iType"), 0)
            ex = entry.get("exinfo") if isinstance(entry.get("exinfo"), Mapping) else {}
            raw_amt = entry.get("iAmount")
            if raw_amt is None:
                raw_amt = ex.get("iAmount", 1)
            amt = max(0, _safe_int(raw_amt, 0))
            if amt <= 0:
                continue
            if item_type == ITEM_ID_SHENDOUDOU:
                counts["shendoudou_timebag"] += amt
            elif item_type == ITEM_ID_BAOSHICHUI:
                counts["baoshichui_timebag"] += amt

    return {
        "raw_gold": raw_gold,
        "silver": silver,
        "xianyu": xianyu,
        **counts,
        "earliest_unlock_ts": earliest_unlock_ts,
    }


def extract_risks(
    equip_desc: Mapping[str, Any],
    *,
    now_sec: float | None = None,
) -> dict[str, Any]:
    """Extract account risk warnings (`ban_biding_expire`, `iLoanTotalBreakEndTS`, `trade_credit`, negative gold)."""
    now = time.time() if now_sec is None else float(now_sec)
    basic = equip_desc.get("basic") if isinstance(equip_desc.get("basic"), Mapping) else {}
    other = equip_desc.get("other") if isinstance(equip_desc.get("other"), Mapping) else {}

    warnings: list[str] = []

    raw_credit = basic.get("trade_credit")
    if isinstance(raw_credit, Mapping):
        trade_credit_desc = str(raw_credit.get("level_desc") or "").strip()
    elif raw_credit is not None:
        trade_credit_desc = str(raw_credit).strip()
    else:
        trade_credit_desc = ""

    if trade_credit_desc and any(kw in trade_credit_desc for kw in _BAD_CREDIT_KEYWORDS):
        warnings.append(f"交易信誉偏低（{trade_credit_desc}）")

    raw_ban = _safe_int(basic.get("ban_biding_expire"), 0)
    if raw_ban > now:
        ban_biding = True
        ban_biding_expire: int | None = raw_ban
        warnings.append(f"禁止指定交易竞拍（至 {_format_ts_date(raw_ban)}）")
    else:
        ban_biding = False
        ban_biding_expire = None

    raw_loan = _safe_int(basic.get("iLoanTotalBreakEndTS"), 0)
    if raw_loan > now:
        loan_break = True
        warnings.append(f"存在借贷违约限制（至 {_format_ts_date(raw_loan)}）")
    else:
        loan_break = False

    if _safe_int(basic.get("iGold"), 0) < 0:
        warnings.append("角色金币存量为负")

    match_block = _safe_int(other.get("match_block_expire"), 0)
    if match_block > now:
        warnings.append(f"禁止竞赛状态（至 {_format_ts_date(match_block)}）")

    return {
        "trade_credit_desc": trade_credit_desc,
        "ban_biding": ban_biding,
        "ban_biding_expire": ban_biding_expire,
        "loan_break": loan_break,
        "has_warning": bool(warnings),
        "warnings": warnings,
    }


def compute_valuation_and_category(
    assets: Mapping[str, Any],
    *,
    level: int,
    price_rmb: float,
    config: CbgGoldConfig,
) -> tuple[dict[str, Any], str | None, str | None, bool]:
    """Compute exact gold valuation, frozen gold, ratios, category, and keep-filter verdict.

    Returns `(valuation_dict, category, category_label, should_keep)`.
    """
    raw_gold = _safe_int(assets.get("raw_gold"), 0)
    sdd_trad = max(0, _safe_int(assets.get("shendoudou_tradable"), 0))
    bsc_trad = max(0, _safe_int(assets.get("baoshichui_tradable"), 0))

    p_sdd = max(0, int(config.benchmark_prices.shendoudou.gold))
    p_bsc = max(0, int(config.benchmark_prices.baoshichui.gold))
    tax_rate = Decimal(str(config.benchmark_prices.tax_rate))
    net_factor = Decimal("1") - tax_rate

    sdd_gross = Decimal(sdd_trad) * Decimal(p_sdd)
    bsc_gross = Decimal(bsc_trad) * Decimal(p_bsc)
    shendoudou_gold_after_tax = int((sdd_gross * net_factor).to_integral_value(rounding=ROUND_FLOOR))
    baoshichui_gold_after_tax = int((bsc_gross * net_factor).to_integral_value(rounding=ROUND_FLOOR))
    item_gold_after_tax = int(((sdd_gross + bsc_gross) * net_factor).to_integral_value(rounding=ROUND_FLOOR))

    total_effective_gold = raw_gold + item_gold_after_tax

    # Official NetEase formula (`pdetail-role.js`): max(0, gold - (grade^2 * 100 + 10 * price_fen))
    unfrozen_cap = int(level) * int(level) * 100 + int(round(float(price_rmb) * 1000))
    frozen_gold = max(0, raw_gold - unfrozen_cap)
    unfrozen_raw_gold = max(0, raw_gold - frozen_gold)
    immediately_usable_gold = total_effective_gold - frozen_gold

    if price_rmb > 0:
        total_ratio = round(total_effective_gold / float(price_rmb), 1)
        usable_ratio = round(immediately_usable_gold / float(price_rmb), 1)
    else:
        total_ratio = 0.0
        usable_ratio = 0.0

    flt = config.filters
    hit_item = (flt.min_shendoudou > 0 and sdd_trad >= flt.min_shendoudou) or (
        flt.min_baoshichui > 0 and bsc_trad >= flt.min_baoshichui
    )
    min_gold_raw = flt.min_gold_wan * 10_000
    max_gold_raw = flt.max_gold_wan * 10_000
    hit_gold = flt.min_gold_wan > 0 and min_gold_raw <= raw_gold <= max_gold_raw

    should_keep = bool(hit_item or hit_gold)
    if hit_item and hit_gold:
        category: str | None = "hybrid"
        applied_threshold = float(config.alerts.item_ratio_threshold)
    elif hit_item:
        category = "item"
        applied_threshold = float(config.alerts.item_ratio_threshold)
    elif hit_gold:
        category = "gold"
        applied_threshold = float(config.alerts.gold_ratio_threshold)
    else:
        category = None
        applied_threshold = float(config.alerts.gold_ratio_threshold)

    category_label = CATEGORY_LABELS.get(category) if category else None
    applied_threshold_out: int | float = (
        int(applied_threshold) if applied_threshold.is_integer() else round(applied_threshold, 1)
    )
    meets_threshold = bool(should_keep and price_rmb > 0 and total_ratio >= applied_threshold)

    valuation = {
        "shendoudou_gold_after_tax": shendoudou_gold_after_tax,
        "baoshichui_gold_after_tax": baoshichui_gold_after_tax,
        "item_gold_after_tax": item_gold_after_tax,
        "total_effective_gold": total_effective_gold,
        "unfrozen_raw_gold": unfrozen_raw_gold,
        "frozen_gold": frozen_gold,
        "immediately_usable_gold": immediately_usable_gold,
        "total_ratio": total_ratio,
        "usable_ratio": usable_ratio,
        "meets_threshold": meets_threshold,
        "applied_threshold": applied_threshold_out,
    }
    return valuation, category, category_label, should_keep


def evaluate_listing(
    raw_item: Mapping[str, Any],
    raw_desc: Mapping[str, Any],
    *,
    matched_channels: Sequence[str],
    config: CbgGoldConfig,
    now_sec: float | None = None,
) -> dict[str, Any] | None:
    """Evaluate a CBG list item + `equip_desc` into a canonical `CbgGoldListing` dict, or `None` if filtered out."""
    now = time.time() if now_sec is None else float(now_sec)
    equip_desc = unwrap_equip_desc(raw_desc)
    basic = equip_desc.get("basic") if isinstance(equip_desc.get("basic"), Mapping) else {}
    other_info = raw_item.get("other_info") if isinstance(raw_item.get("other_info"), Mapping) else {}

    game_ordersn = str(raw_item.get("game_ordersn") or raw_item.get("ordersn") or "").strip()
    eid = str(raw_item.get("eid") or game_ordersn).strip()
    server_id = _safe_int(raw_item.get("serverid") or raw_item.get("server_id"), config.server.server_id)
    server_name = str(raw_item.get("server_name") or config.server.server_name).strip()
    area_name = str(raw_item.get("area_name") or config.server.area_name).strip()

    role_name = str(
        basic.get("cName")
        or other_info.get("format_equip_name")
        or raw_item.get("equip_name")
        or ""
    ).strip()
    level = _safe_int(basic.get("iGrade"), _safe_int(raw_item.get("equip_level"), 0))
    school_id = _safe_int(basic.get("iSchool"), _safe_int(raw_item.get("school"), 0))
    school_name = resolve_school_name(school_id, fallback=str(raw_item.get("school_name") or ""))

    price_fen = _safe_int(raw_item.get("price"), 0)
    price_rmb = round(price_fen / 100.0, 2)

    assets = extract_assets(equip_desc, now_sec=now)
    valuation, category, category_label, should_keep = compute_valuation_and_category(
        assets,
        level=level,
        price_rmb=price_rmb,
        config=config,
    )
    if not should_keep or category is None or category_label is None:
        return None

    risks = extract_risks(equip_desc, now_sec=now)

    status_code = _safe_int(raw_item.get("status"), 2)
    pass_fair_show = _safe_int(raw_item.get("pass_fair_show"), 1) != 0
    is_draw_period = bool(raw_item.get("is_random_draw_period")) or (
        _safe_int(raw_item.get("random_draw_status"), 0) == 1
    )
    if is_draw_period:
        listing_stage = "draw"
    elif not pass_fair_show:
        listing_stage = "fair_show"
    else:
        listing_stage = "onsale"
    listing_stage_label = STAGE_LABELS[listing_stage]

    fair_show_end_raw = raw_item.get("fair_show_end_time")
    fair_show_end_time = str(fair_show_end_raw).strip() if fair_show_end_raw not in (None, "", 0) else None

    allow_bargain = bool(
        raw_item.get("allow_bargain")
        or raw_item.get("allow_urs_bargain")
        or raw_item.get("accept_bargain")
    )
    collect_num = max(0, _safe_int(raw_item.get("collect_num"), 0))
    create_time_raw = raw_item.get("create_time") or raw_item.get("selling_time")
    create_time = str(create_time_raw).strip() if create_time_raw not in (None, "", 0) else None

    cbg_url = f"https://my.cbg.163.com/cgi/mweb/equip/{server_id}/{game_ordersn}"
    ordered_channels = [ch for ch in CHANNEL_ORDER if ch in matched_channels]

    return {
        "game_ordersn": game_ordersn,
        "eid": eid,
        "server_id": server_id,
        "server_name": server_name,
        "area_name": area_name,
        "role_name": role_name,
        "level": level,
        "school_id": school_id,
        "school_name": school_name,
        "price_fen": price_fen,
        "price_rmb": price_rmb,
        "category": category,
        "category_label": category_label,
        "matched_channels": ordered_channels,
        "status_code": status_code,
        "listing_stage": listing_stage,
        "listing_stage_label": listing_stage_label,
        "pass_fair_show": pass_fair_show,
        "fair_show_end_time": fair_show_end_time,
        "is_draw_period": is_draw_period,
        "allow_bargain": allow_bargain,
        "collect_num": collect_num,
        "create_time": create_time,
        "cbg_url": cbg_url,
        "assets": assets,
        "valuation": valuation,
        "risks": risks,
        "tracking": {
            "is_new": True,
            "is_price_drop": False,
            "first_seen_at": "",
            "previous_price_rmb": None,
            "price_delta_rmb": 0.0,
            "min_seen_price_rmb": price_rmb,
        },
    }


def sort_listings(listings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Sort listings by `valuation.total_ratio` desc (tie-break `usable_ratio` desc, `price_rmb` asc)."""
    return sorted(
        listings,
        key=lambda x: (
            -float((x.get("valuation") or {}).get("total_ratio", 0.0)),
            -float((x.get("valuation") or {}).get("usable_ratio", 0.0)),
            float(x.get("price_rmb", 0.0)),
            str(x.get("game_ordersn", "")),
        ),
    )


# ---------------------------------------------------------------------------
# History Tracking & Alert Trigger Diffing (`state/cbg_gold_history.json`)
# ---------------------------------------------------------------------------


@dataclass
class TriggeredListingAlert:
    listing: dict[str, Any]
    reason: str  # "new" | "crossed_threshold" | "price_drop"


def load_history(history_path: str | Path) -> dict[str, Any]:
    path = Path(history_path)
    if not path.exists():
        return {"version": 1, "items": {}}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("items"), dict):
            return data
    except (OSError, json.JSONDecodeError):
        pass
    return {"version": 1, "items": {}}


def save_history(history_path: str | Path, history: Mapping[str, Any]) -> None:
    path = Path(history_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(history, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def apply_history_and_select_alerts(
    listings: list[dict[str, Any]],
    history: Mapping[str, Any],
    config: CbgGoldConfig,
    *,
    now: datetime | None = None,
) -> tuple[list[dict[str, Any]], list[TriggeredListingAlert], dict[str, Any], int, int]:
    """Attach `tracking` fields, select qualifying alerts, and produce updated history state.

    Returns `(updated_listings, triggered_alerts, next_history, new_count, price_drop_count)`.
    Note: Caller should invoke `mark_alerts_sent(next_history, triggered_alerts, now=now)`
    once notifications are dispatched (or skipped with `--no-notify`? Keep untouched when `--no-notify`).
    """
    dt = now if now is not None else datetime.now().astimezone()
    now_iso = _now_iso(dt)
    now_ts = dt.timestamp()

    old_items = history.get("items") if isinstance(history.get("items"), Mapping) else {}
    next_items: dict[str, Any] = {}

    # Retain recently-seen records not present in current scan for HISTORY_RETENTION_DAYS
    retention_cutoff = now_ts - HISTORY_RETENTION_DAYS * 86400.0
    for sn, rec in old_items.items():
        if not isinstance(rec, Mapping):
            continue
        last_seen_ts = _safe_float(rec.get("last_seen_ts"), now_ts)
        if last_seen_ts >= retention_cutoff:
            next_items[str(sn)] = dict(rec)

    new_count = 0
    price_drop_count = 0
    triggered: list[TriggeredListingAlert] = []
    out_listings: list[dict[str, Any]] = []

    alerts_cfg = config.alerts
    cooldown_sec = max(0, int(alerts_cfg.cooldown_minutes)) * 60.0

    for item in listings:
        listing = dict(item)
        sn = str(listing.get("game_ordersn") or "")
        price_rmb = round(_safe_float(listing.get("price_rmb"), 0.0), 2)
        meets_threshold = bool((listing.get("valuation") or {}).get("meets_threshold", False))
        stage = str(listing.get("listing_stage") or "onsale")

        prev = old_items.get(sn) if isinstance(old_items.get(sn), Mapping) else None
        if prev is None:
            is_new = True
            is_price_drop = False
            first_seen_at = now_iso
            previous_price_rmb: float | None = None
            price_delta_rmb = 0.0
            min_seen_price_rmb = price_rmb
            prev_meets = False
            last_alerted_ts: float | None = None
            last_alerted_price: float | None = None
            prev_alert_count = 0
            new_count += 1
        else:
            is_new = False
            prev_price = round(_safe_float(prev.get("last_price_rmb"), price_rmb), 2)
            previous_price_rmb = prev_price
            price_delta_rmb = round(price_rmb - prev_price, 2)
            is_price_drop = price_rmb < prev_price - 1e-6
            if is_price_drop:
                price_drop_count += 1
            first_seen_at = str(prev.get("first_seen_at") or now_iso)
            prev_min = round(_safe_float(prev.get("min_seen_price_rmb"), prev_price), 2)
            min_seen_price_rmb = min(prev_min, price_rmb)
            prev_meets = bool(prev.get("last_meets_threshold", False))
            raw_alert_ts = prev.get("last_alerted_ts")
            last_alerted_ts = _safe_float(raw_alert_ts, 0.0) if raw_alert_ts is not None else None
            raw_alert_price = prev.get("last_alerted_price_rmb")
            last_alerted_price = _safe_float(raw_alert_price, 0.0) if raw_alert_price is not None else None
            prev_alert_count = _safe_int(prev.get("alert_count"), 0)

        listing["tracking"] = {
            "is_new": is_new,
            "is_price_drop": is_price_drop,
            "first_seen_at": first_seen_at,
            "previous_price_rmb": previous_price_rmb,
            "price_delta_rmb": price_delta_rmb,
            "min_seen_price_rmb": min_seen_price_rmb,
        }
        out_listings.append(listing)

        next_items[sn] = {
            "first_seen_at": first_seen_at,
            "last_seen_at": now_iso,
            "last_seen_ts": now_ts,
            "last_price_rmb": price_rmb,
            "min_seen_price_rmb": min_seen_price_rmb,
            "last_meets_threshold": meets_threshold,
            "last_alerted_at": prev.get("last_alerted_at") if prev else None,
            "last_alerted_ts": last_alerted_ts,
            "last_alerted_price_rmb": last_alerted_price,
            "alert_count": prev_alert_count,
        }

        stage_allowed = alerts_cfg.notify_fair_show or stage != "fair_show"
        if alerts_cfg.enabled and meets_threshold and stage_allowed:
            reason: str | None = None
            if is_new:
                reason = "new"
            elif not prev_meets and is_price_drop:
                reason = "crossed_threshold"
            elif is_price_drop:
                ref_price = last_alerted_price if last_alerted_price is not None else (previous_price_rmb or price_rmb)
                drop_rmb = round(ref_price - price_rmb, 2)
                drop_pct = (drop_rmb / ref_price * 100.0) if ref_price > 0 else 0.0
                significant = (drop_rmb >= alerts_cfg.price_drop_min_rmb) or (
                    drop_pct >= alerts_cfg.price_drop_min_pct
                )
                cooldown_ok = (last_alerted_ts is None) or ((now_ts - last_alerted_ts) >= cooldown_sec)
                if significant and cooldown_ok:
                    reason = "price_drop"

            if reason is not None:
                triggered.append(TriggeredListingAlert(listing=listing, reason=reason))

    sorted_listings = sort_listings(out_listings)
    # Also sort triggered alerts in descending total_ratio order so top deal is first
    triggered.sort(
        key=lambda t: (
            -float((t.listing.get("valuation") or {}).get("total_ratio", 0.0)),
            float(t.listing.get("price_rmb", 0.0)),
        )
    )
    next_history = {"version": 1, "updated_at": now_iso, "items": next_items}
    return sorted_listings, triggered, next_history, new_count, price_drop_count


def mark_alerts_sent(
    history: dict[str, Any],
    triggered: Sequence[TriggeredListingAlert],
    *,
    now: datetime | None = None,
) -> None:
    """Update per-listing `last_alerted_*` markers in history after notification delivery."""
    dt = now if now is not None else datetime.now().astimezone()
    now_iso = _now_iso(dt)
    now_ts = dt.timestamp()
    items = history.setdefault("items", {})
    for trig in triggered:
        sn = str(trig.listing.get("game_ordersn") or "")
        if not sn or sn not in items:
            continue
        rec = items[sn]
        rec["last_alerted_at"] = now_iso
        rec["last_alerted_ts"] = now_ts
        rec["last_alerted_price_rmb"] = round(_safe_float(trig.listing.get("price_rmb"), 0.0), 2)
        rec["alert_count"] = _safe_int(rec.get("alert_count"), 0) + 1


# ---------------------------------------------------------------------------
# Pure In-Memory Re-evaluation (zero network calls)
# ---------------------------------------------------------------------------


def reevaluate_snapshot(
    snapshot: Mapping[str, Any],
    config: CbgGoldConfig,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Recompute all valuations, categories, threshold flags, and sorting from a cached snapshot."""
    generated_at = _now_iso(now)
    raw_listings = snapshot.get("listings") if isinstance(snapshot.get("listings"), list) else []

    recomputed: list[dict[str, Any]] = []
    dropped_count = 0

    for item in raw_listings:
        if not isinstance(item, Mapping):
            continue
        listing = dict(item)
        if not config.filters.include_fair_show and (
            not bool(listing.get("pass_fair_show", True)) or listing.get("listing_stage") == "fair_show"
        ):
            dropped_count += 1
            continue
        if not config.filters.include_draw_period and (
            bool(listing.get("is_draw_period", False)) or listing.get("listing_stage") == "draw"
        ):
            dropped_count += 1
            continue

        assets = listing.get("assets") if isinstance(listing.get("assets"), Mapping) else {}
        level = _safe_int(listing.get("level"), 0)
        price_fen = _safe_int(listing.get("price_fen"), 0)
        price_rmb = round(_safe_float(listing.get("price_rmb"), price_fen / 100.0), 2)
        if price_fen <= 0 and price_rmb > 0:
            price_fen = int(round(price_rmb * 100))

        valuation, category, category_label, should_keep = compute_valuation_and_category(
            assets,
            level=level,
            price_rmb=price_rmb,
            config=config,
        )
        if not should_keep or category is None or category_label is None:
            dropped_count += 1
            continue

        listing["price_fen"] = price_fen
        listing["price_rmb"] = price_rmb
        listing["category"] = category
        listing["category_label"] = category_label
        listing["valuation"] = valuation
        recomputed.append(listing)

    sorted_listings = sort_listings(recomputed)
    qualified_count = sum(1 for x in sorted_listings if bool((x.get("valuation") or {}).get("meets_threshold")))

    prev_scan = dict(snapshot.get("scan") or {}) if isinstance(snapshot.get("scan"), Mapping) else {}
    raw_unique = _safe_int(prev_scan.get("raw_unique_count"), len(raw_listings))
    prev_filtered_out = _safe_int(prev_scan.get("filtered_out_count"), 0)
    next_filtered_out = max(prev_filtered_out + dropped_count, max(0, raw_unique - len(sorted_listings)))

    scan_out = {
        "status": str(prev_scan.get("status") or "ok"),
        "error_code": str(prev_scan.get("error_code") or ""),
        "error_message": str(prev_scan.get("error_message") or ""),
        "session_status": str(prev_scan.get("session_status") or "unknown"),
        "started_at": prev_scan.get("started_at"),
        "finished_at": prev_scan.get("finished_at"),
        "duration_seconds": round(_safe_float(prev_scan.get("duration_seconds"), 0.0), 2),
        "channel_counts": {
            "shendoudou": _safe_int((prev_scan.get("channel_counts") or {}).get("shendoudou"), 0),
            "baoshichui": _safe_int((prev_scan.get("channel_counts") or {}).get("baoshichui"), 0),
            "gold": _safe_int((prev_scan.get("channel_counts") or {}).get("gold"), 0),
        },
        "raw_unique_count": raw_unique,
        "filtered_out_count": next_filtered_out,
        "qualified_count": qualified_count,
        "new_count": sum(1 for x in sorted_listings if bool((x.get("tracking") or {}).get("is_new"))),
        "price_drop_count": sum(1 for x in sorted_listings if bool((x.get("tracking") or {}).get("is_price_drop"))),
        "desc_cache_hits": _safe_int(prev_scan.get("desc_cache_hits"), 0),
        "desc_fetched": _safe_int(prev_scan.get("desc_fetched"), 0),
    }

    return {
        "schema_version": 1,
        "generated_at": generated_at,
        "sync_source": "config_change",
        "dashboard_url": str(snapshot.get("dashboard_url") or ""),
        "server": dict(snapshot.get("server") or config.server.to_dict()),
        "benchmark_prices": config.benchmark_prices.to_dict(),
        "filters": config.filters.to_public_dict(),
        "alert_thresholds": config.alerts.to_public_thresholds(),
        "scan": scan_out,
        "listings": sorted_listings,
    }
