"""End-to-end orchestrator for CBG gold-account scanning, re-evaluation, alerting, and sync."""

from __future__ import annotations

from datetime import datetime
import json
import logging
import os
from pathlib import Path
import time
from typing import Any, Mapping

from .cbg_gold_client import (
    CbgClientError,
    CbgGoldClient,
    build_channel_plan,
    prune_desc_cache,
    read_session_status,
)
from .cbg_gold_config import (
    CbgGoldConfig,
    is_in_quiet_hours,
    load_cbg_gold_config,
    resolve_cbg_gold_paths,
)
from .cbg_gold_launchd import status_cbg_gold_launchd
from .cbg_gold_sync import (
    load_cbg_gold_sync_state,
    sanitize_cbg_gold_snapshot,
    sync_cbg_gold_to_github,
)
from .cbg_gold_valuation import (
    apply_history_and_select_alerts,
    evaluate_listing,
    load_history,
    mark_alerts_sent,
    reevaluate_snapshot,
    save_history,
)
from .config import MonitorConfig
from .notifier import (
    AlertCooldownStore,
    MultiChannelNotifier,
    dispatch_cbg_gold_session_alert,
    format_cbg_gold_listings_alert,
)

logger = logging.getLogger(__name__)


def _now_iso(now: datetime | None = None) -> str:
    dt = now if now is not None else datetime.now().astimezone()
    return dt.isoformat(timespec="seconds")


def _load_json_dict(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def _save_json_atomic(path: Path, data: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _build_cbg_gold_notifier(monitor_config: MonitorConfig) -> MultiChannelNotifier:
    paths = resolve_cbg_gold_paths(monitor_config)
    return MultiChannelNotifier(
        monitor_config.notifications,
        helper=None,
        alert_store=AlertCooldownStore(paths.alert_state_path),
        default_bark_url=monitor_config.github_sync.dashboard_url,
    )


def run_cbg_gold_scan(
    monitor_config: MonitorConfig,
    *,
    cbg_config: CbgGoldConfig | None = None,
    dry_run: bool = False,
    no_notify: bool = False,
    no_sync: bool = False,
    force: bool = False,
    sync_source: str = "scheduled",
    client: CbgGoldClient | None = None,
    notifier: MultiChannelNotifier | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Execute one full CBG gold-account scan cycle (search -> desc -> valuate -> alert -> sync)."""
    cfg = cbg_config if cbg_config is not None else load_cbg_gold_config(monitor_config, create_if_missing=not dry_run)
    paths = resolve_cbg_gold_paths(monitor_config)
    dt_start = now if now is not None else datetime.now().astimezone()
    started_at = _now_iso(dt_start)
    t0 = time.monotonic()

    if dry_run:
        plan = build_channel_plan(cfg)
        sess_status = read_session_status(paths.session_status_path, paths.session_path)
        return {
            "ok": True,
            "status": "dry_run",
            "server": cfg.server.to_dict(),
            "session_status": sess_status,
            "planned_channels": [{"channel": name, "params": params} for name, params in plan],
            "filters": cfg.filters.to_dict(),
            "benchmark_prices": cfg.benchmark_prices.to_dict(),
            "alerts": cfg.alerts.to_dict(),
            "quiet_hours_active": is_in_quiet_hours(cfg.schedule, dt_start),
        }

    if not force and is_in_quiet_hours(cfg.schedule, dt_start):
        logger.info("CBG gold scan skipped due to quiet hours (%02d:00-%02d:00)", cfg.schedule.quiet_start_hour, cfg.schedule.quiet_end_hour)
        return {
            "ok": True,
            "status": "skipped_quiet_hours",
            "started_at": started_at,
            "finished_at": started_at,
            "server": cfg.server.to_dict(),
            "quiet_hours": {
                "start_hour": cfg.schedule.quiet_start_hour,
                "end_hour": cfg.schedule.quiet_end_hour,
            },
        }

    monitor_config.ensure_runtime_dirs()
    active_client = client if client is not None else CbgGoldClient(
        paths,
        timeout_seconds=max(10, min(30, monitor_config.github_sync.timeout_seconds)),
    )
    active_notifier = notifier if notifier is not None else _build_cbg_gold_notifier(monitor_config)
    dashboard_url = monitor_config.github_sync.dashboard_url.strip()

    # Prune old cached role descriptions (> 14 days)
    prune_desc_cache(paths.desc_cache_dir, now=dt_start.timestamp())

    batch = active_client.search_all_channels(cfg, now=dt_start)

    if batch.status != "ok":
        dt_end = now if now is not None else datetime.now().astimezone()
        duration = round(max(0.0, time.monotonic() - t0), 2)
        prev_snapshot = _load_json_dict(paths.latest_path)
        preserved_listings = (
            list(prev_snapshot.get("listings") or [])
            if prev_snapshot and isinstance(prev_snapshot.get("listings"), list)
            else []
        )
        raw_fail_snapshot: dict[str, Any] = {
            "schema_version": 1,
            "generated_at": _now_iso(dt_end),
            "sync_source": sync_source,
            "dashboard_url": dashboard_url,
            "server": cfg.server.to_dict(),
            "benchmark_prices": cfg.benchmark_prices.to_dict(),
            "filters": cfg.filters.to_public_dict(),
            "alert_thresholds": cfg.alerts.to_public_thresholds(),
            "scan": {
                "status": batch.status,
                "error_code": batch.error_code,
                "error_message": batch.error_message,
                "session_status": batch.session_status,
                "started_at": started_at,
                "finished_at": _now_iso(dt_end),
                "duration_seconds": duration,
                "channel_counts": dict(batch.channel_counts),
                "raw_unique_count": len(preserved_listings),
                "filtered_out_count": 0,
                "qualified_count": sum(
                    1
                    for x in preserved_listings
                    if isinstance(x, Mapping) and bool((x.get("valuation") or {}).get("meets_threshold"))
                ),
                "new_count": 0,
                "price_drop_count": 0,
                "desc_cache_hits": 0,
                "desc_fetched": 0,
            },
            "listings": preserved_listings,
        }
        sanitized = sanitize_cbg_gold_snapshot(
            raw_fail_snapshot,
            cfg,
            sync_source=sync_source,
            dashboard_url=dashboard_url,
            now=dt_end,
        )
        _save_json_atomic(paths.latest_path, sanitized)

        notif_results: list[dict[str, Any]] = []
        session_alert_sent = False
        if (
            not no_notify
            and cfg.alerts.enabled
            and batch.status in ("session_missing", "session_expired", "captcha_required")
        ):
            session_alert_sent, deliveries = dispatch_cbg_gold_session_alert(
                active_notifier,
                batch.error_code or batch.status.upper(),
                batch.error_message,
                cooldown_minutes=cfg.alerts.session_alert_cooldown_minutes,
                server_label=cfg.server.display_label,
                dashboard_url=dashboard_url,
                now=dt_end.timestamp(),
            )
            notif_results = [r.to_dict() for r in deliveries]

        gh_sync_dict: dict[str, Any] | None = None
        if not no_sync and cfg.github_sync.enabled and monitor_config.github_sync.remote_url.strip():
            gh_sync_dict = sync_cbg_gold_to_github(
                monitor_config,
                cbg_config=cfg,
                snapshot=sanitized,
                source=sync_source,
                now=dt_end,
            ).to_dict()

        return {
            "ok": False,
            "status": batch.status,
            "error_code": batch.error_code,
            "error_message": batch.error_message,
            "session_status": batch.session_status,
            "session_alert_sent": session_alert_sent,
            "notifications": notif_results,
            "github_sync": gh_sync_dict,
            "snapshot": sanitized,
        }

    # Fetch public role descriptions (cached on disk) and evaluate every unique candidate
    desc_cache_hits = 0
    desc_fetched = 0
    filtered_out_count = 0
    desc_errors = 0
    evaluated: list[dict[str, Any]] = []
    eval_now_sec = dt_start.timestamp()

    for cand in batch.candidates:
        server_id = cand.raw_item.get("serverid") or cand.raw_item.get("server_id") or cfg.server.server_id
        try:
            raw_desc, from_cache = active_client.fetch_equip_desc(server_id, cand.game_ordersn)
            if from_cache:
                desc_cache_hits += 1
            else:
                desc_fetched += 1
        except (CbgClientError, OSError, ValueError) as exc:
            desc_errors += 1
            logger.warning("Skipping %s because equip_desc fetch failed: %s", cand.game_ordersn, exc)
            continue

        listing = evaluate_listing(
            cand.raw_item,
            raw_desc,
            matched_channels=cand.matched_channels,
            config=cfg,
            now_sec=eval_now_sec,
        )
        if listing is None:
            filtered_out_count += 1
        else:
            evaluated.append(listing)

    dt_end = now if now is not None else datetime.now().astimezone()
    duration = round(max(0.0, time.monotonic() - t0), 2)

    history = load_history(paths.history_path)
    sorted_listings, triggered_alerts, next_history, new_count, price_drop_count = (
        apply_history_and_select_alerts(
            evaluated,
            history,
            cfg,
            now=dt_end,
        )
    )

    qualified_count = sum(1 for x in sorted_listings if bool((x.get("valuation") or {}).get("meets_threshold")))

    raw_snapshot: dict[str, Any] = {
        "schema_version": 1,
        "generated_at": _now_iso(dt_end),
        "sync_source": sync_source,
        "dashboard_url": dashboard_url,
        "server": cfg.server.to_dict(),
        "benchmark_prices": cfg.benchmark_prices.to_dict(),
        "filters": cfg.filters.to_public_dict(),
        "alert_thresholds": cfg.alerts.to_public_thresholds(),
        "scan": {
            "status": "ok",
            "error_code": "",
            "error_message": f"{desc_errors} 个角色详情拉取失败已跳过" if desc_errors > 0 else "",
            "session_status": "valid",
            "started_at": started_at,
            "finished_at": _now_iso(dt_end),
            "duration_seconds": duration,
            "channel_counts": dict(batch.channel_counts),
            "raw_unique_count": len(batch.candidates),
            "filtered_out_count": filtered_out_count,
            "qualified_count": qualified_count,
            "new_count": new_count,
            "price_drop_count": price_drop_count,
            "desc_cache_hits": desc_cache_hits,
            "desc_fetched": desc_fetched,
        },
        "listings": sorted_listings,
    }
    sanitized = sanitize_cbg_gold_snapshot(
        raw_snapshot,
        cfg,
        sync_source=sync_source,
        dashboard_url=dashboard_url,
        now=dt_end,
    )
    _save_json_atomic(paths.latest_path, sanitized)

    notif_results_ok: list[dict[str, Any]] = []
    alert_sent = False
    if triggered_alerts and not no_notify and cfg.alerts.enabled:
        formatted = format_cbg_gold_listings_alert(
            [{"listing": t.listing, "reason": t.reason} for t in triggered_alerts],
            server_label=cfg.server.display_label,
            benchmark_prices=cfg.benchmark_prices.to_dict(),
            dashboard_url=dashboard_url,
            scanned_at=dt_end,
        )
        if formatted.should_send:
            deliveries = active_notifier.send(
                formatted.title,
                formatted.body,
                subtitle=formatted.subtitle,
                event=formatted.event,
                extra_data={
                    "server": cfg.server.to_dict(),
                    "triggered_count": len(triggered_alerts),
                    "top_ordersn": triggered_alerts[0].listing.get("game_ordersn"),
                    "bark_url": formatted.bark_url,
                },
                bark_url=formatted.bark_url or None,
            )
            notif_results_ok = [r.to_dict() for r in deliveries]
            if not deliveries or any(r.ok for r in deliveries):
                alert_sent = True
                mark_alerts_sent(next_history, triggered_alerts, now=dt_end)

    save_history(paths.history_path, next_history)

    gh_sync_dict_ok: dict[str, Any] | None = None
    if not no_sync and cfg.github_sync.enabled and monitor_config.github_sync.remote_url.strip():
        gh_sync_dict_ok = sync_cbg_gold_to_github(
            monitor_config,
            cbg_config=cfg,
            snapshot=sanitized,
            source=sync_source,
            now=dt_end,
        ).to_dict()

    return {
        "ok": True,
        "status": "ok",
        "state_file": str(paths.latest_path),
        "triggered_alerts_count": len(triggered_alerts),
        "alert_sent": alert_sent,
        "notifications": notif_results_ok,
        "github_sync": gh_sync_dict_ok,
        "snapshot": sanitized,
    }


def get_cbg_gold_status(monitor_config: MonitorConfig) -> dict[str, Any]:
    """Return consolidated redacted status for CBG gold monitor (zero cookie values)."""
    paths = resolve_cbg_gold_paths(monitor_config)
    cfg = load_cbg_gold_config(monitor_config)
    sess_status = read_session_status(paths.session_status_path, paths.session_path)
    latest = _load_json_dict(paths.latest_path)
    sync_state = load_cbg_gold_sync_state(paths.sync_state_path)
    launchd_info = status_cbg_gold_launchd()

    latest_scan = latest.get("scan") if isinstance(latest, Mapping) else None
    listing_count = len(latest.get("listings") or []) if isinstance(latest, Mapping) else 0
    return {
        "ok": True,
        "config": cfg.to_dict(),
        "session_status": sess_status,
        "latest_exists": latest is not None,
        "latest_generated_at": latest.get("generated_at") if isinstance(latest, Mapping) else None,
        "listing_count": listing_count,
        "latest_scan": latest_scan,
        "sync_state": sync_state,
        "launchd": launchd_info,
    }


def reevaluate_cbg_gold(
    monitor_config: MonitorConfig,
    *,
    cbg_config: CbgGoldConfig | None = None,
    no_sync: bool = False,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Recompute cached `cbg_gold_latest.json` with current config without hitting CBG."""
    paths = resolve_cbg_gold_paths(monitor_config)
    cfg = cbg_config if cbg_config is not None else load_cbg_gold_config(monitor_config)
    latest = _load_json_dict(paths.latest_path)
    if latest is None:
        return {
            "ok": True,
            "initialized": False,
            "snapshot": None,
            "github_sync": None,
            "message": "尚未有本地扫描快照，无需重算。",
        }

    dt = now if now is not None else datetime.now().astimezone()
    recomputed = reevaluate_snapshot(latest, cfg, now=dt)
    sanitized = sanitize_cbg_gold_snapshot(
        recomputed,
        cfg,
        sync_source="config_change",
        dashboard_url=monitor_config.github_sync.dashboard_url.strip(),
        now=dt,
    )
    _save_json_atomic(paths.latest_path, sanitized)

    gh_sync_dict: dict[str, Any] | None = None
    if not no_sync and cfg.github_sync.enabled and monitor_config.github_sync.remote_url.strip():
        gh_sync_dict = sync_cbg_gold_to_github(
            monitor_config,
            cbg_config=cfg,
            snapshot=sanitized,
            source="config_change",
            now=dt,
        ).to_dict()

    return {
        "ok": True,
        "initialized": True,
        "snapshot": sanitized,
        "github_sync": gh_sync_dict,
    }
