"""Sanitized GitHub data-branch synchronization for CBG gold-account snapshots.

Publishes strictly allowlisted `cbg-gold.json` to an independent orphan branch
(default `cbg-gold-data`, single-commit force-push) so the Cloudflare Worker
(`GET /api/cbg-gold`) and mobile GitHub Pages dashboard can read fresh listings
without ever exposing private local CBG cookies, paths, or notification secrets.
"""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from typing import Any, Callable, Iterator, Mapping, Sequence

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX fallback
    fcntl = None  # type: ignore[assignment]

from .cbg_gold_config import CbgGoldConfig, load_cbg_gold_config, resolve_cbg_gold_paths
from .config import MonitorConfig

logger = logging.getLogger(__name__)

CBG_GOLD_SCHEMA_VERSION = 1
PROTECTED_FORCE_BRANCHES = frozenset({"main", "master", "live-data", "inventory-data"})

GitRunner = Callable[[Sequence[str], Path, Mapping[str, str], int], subprocess.CompletedProcess[str]]

_FORBIDDEN_SUBSTRINGS: tuple[str, ...] = (
    "cookie_header",
    "cbg_session.json",
    "NTES_SESS",
    "S_INFO=",
    "P_INFO=",
    "device_key",
    "webhook_url",
    "sendkey",
    "app_token",
)
_LOCAL_PATH_RE = re.compile(r"(?:/Users/[^\s\"']+|/home/[^\s\"']+|[A-Za-z]:\\\\[^\s\"']+)")


@dataclass
class CbgGoldSyncResult:
    ok: bool
    synced_at: str
    source: str
    remote_url: str
    branch: str
    snapshot_path: str
    dashboard_url: str
    commit_sha: str = ""
    payload_bytes: int = 0
    listing_count: int = 0
    qualified_count: int = 0
    scan_status: str = "never_run"
    dry_run: bool = False
    error: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "synced_at": self.synced_at,
            "source": self.source,
            "remote_url": self.remote_url,
            "branch": self.branch,
            "snapshot_path": self.snapshot_path,
            "dashboard_url": self.dashboard_url,
            "commit_sha": self.commit_sha,
            "payload_bytes": self.payload_bytes,
            "listing_count": self.listing_count,
            "qualified_count": self.qualified_count,
            "scan_status": self.scan_status,
            "dry_run": self.dry_run,
            "error": self.error,
        }


def _now_iso(now: datetime | None = None) -> str:
    dt = now if now is not None else datetime.now().astimezone()
    return dt.isoformat(timespec="seconds")


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def _safe_opt_int(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _safe_opt_float(val: Any) -> float | None:
    if val is None or val == "":
        return None
    try:
        return round(float(val), 2)
    except (TypeError, ValueError):
        return None


def _safe_opt_str(val: Any) -> str | None:
    if val is None:
        return None
    s = str(val).strip()
    return s or None


def _redact_local_paths(text: str) -> str:
    return _LOCAL_PATH_RE.sub("<redacted-path>", text)


def _sanitize_listing(raw: Mapping[str, Any]) -> dict[str, Any] | None:
    ordersn = str(raw.get("game_ordersn") or "").strip()
    if not ordersn:
        return None

    assets_in = raw.get("assets") if isinstance(raw.get("assets"), Mapping) else {}
    val_in = raw.get("valuation") if isinstance(raw.get("valuation"), Mapping) else {}
    risks_in = raw.get("risks") if isinstance(raw.get("risks"), Mapping) else {}
    track_in = raw.get("tracking") if isinstance(raw.get("tracking"), Mapping) else {}

    matched_raw = raw.get("matched_channels") if isinstance(raw.get("matched_channels"), list) else []
    matched = [str(ch) for ch in matched_raw if str(ch) in ("shendoudou", "baoshichui", "gold")]

    warnings_raw = risks_in.get("warnings") if isinstance(risks_in.get("warnings"), list) else []
    warnings = [_redact_local_paths(str(w).strip()) for w in warnings_raw if str(w).strip()]

    applied_raw = _safe_float(val_in.get("applied_threshold"), 0.0)
    applied_threshold: int | float = int(applied_raw) if applied_raw.is_integer() else round(applied_raw, 1)

    return {
        "game_ordersn": ordersn,
        "eid": str(raw.get("eid") or ordersn).strip(),
        "server_id": _safe_int(raw.get("server_id"), 0),
        "server_name": str(raw.get("server_name") or "").strip(),
        "area_name": str(raw.get("area_name") or "").strip(),
        "role_name": str(raw.get("role_name") or "").strip(),
        "level": _safe_int(raw.get("level"), 0),
        "school_id": _safe_int(raw.get("school_id"), 0),
        "school_name": str(raw.get("school_name") or "").strip(),
        "price_fen": _safe_int(raw.get("price_fen"), 0),
        "price_rmb": round(_safe_float(raw.get("price_rmb"), 0.0), 2),
        "category": str(raw.get("category") or "gold"),
        "category_label": str(raw.get("category_label") or "金币号"),
        "matched_channels": matched,
        "status_code": _safe_int(raw.get("status_code"), 2),
        "listing_stage": str(raw.get("listing_stage") or "onsale"),
        "listing_stage_label": str(raw.get("listing_stage_label") or "在售"),
        "pass_fair_show": bool(raw.get("pass_fair_show", True)),
        "fair_show_end_time": _safe_opt_str(raw.get("fair_show_end_time")),
        "is_draw_period": bool(raw.get("is_draw_period", False)),
        "allow_bargain": bool(raw.get("allow_bargain", False)),
        "collect_num": max(0, _safe_int(raw.get("collect_num"), 0)),
        "create_time": _safe_opt_str(raw.get("create_time")),
        "cbg_url": str(raw.get("cbg_url") or "").strip(),
        "assets": {
            "raw_gold": _safe_int(assets_in.get("raw_gold"), 0),
            "silver": _safe_int(assets_in.get("silver"), 0),
            "xianyu": _safe_int(assets_in.get("xianyu"), 0),
            "shendoudou_tradable": max(0, _safe_int(assets_in.get("shendoudou_tradable"), 0)),
            "shendoudou_temp_locked": max(0, _safe_int(assets_in.get("shendoudou_temp_locked"), 0)),
            "shendoudou_bound": max(0, _safe_int(assets_in.get("shendoudou_bound"), 0)),
            "shendoudou_timebag": max(0, _safe_int(assets_in.get("shendoudou_timebag"), 0)),
            "baoshichui_tradable": max(0, _safe_int(assets_in.get("baoshichui_tradable"), 0)),
            "baoshichui_temp_locked": max(0, _safe_int(assets_in.get("baoshichui_temp_locked"), 0)),
            "baoshichui_bound": max(0, _safe_int(assets_in.get("baoshichui_bound"), 0)),
            "baoshichui_timebag": max(0, _safe_int(assets_in.get("baoshichui_timebag"), 0)),
            "earliest_unlock_ts": _safe_opt_int(assets_in.get("earliest_unlock_ts")),
        },
        "valuation": {
            "shendoudou_gold_after_tax": _safe_int(val_in.get("shendoudou_gold_after_tax"), 0),
            "baoshichui_gold_after_tax": _safe_int(val_in.get("baoshichui_gold_after_tax"), 0),
            "item_gold_after_tax": _safe_int(val_in.get("item_gold_after_tax"), 0),
            "total_effective_gold": _safe_int(val_in.get("total_effective_gold"), 0),
            "unfrozen_raw_gold": _safe_int(val_in.get("unfrozen_raw_gold"), 0),
            "frozen_gold": _safe_int(val_in.get("frozen_gold"), 0),
            "immediately_usable_gold": _safe_int(val_in.get("immediately_usable_gold"), 0),
            "total_ratio": round(_safe_float(val_in.get("total_ratio"), 0.0), 1),
            "usable_ratio": round(_safe_float(val_in.get("usable_ratio"), 0.0), 1),
            "meets_threshold": bool(val_in.get("meets_threshold", False)),
            "applied_threshold": applied_threshold,
        },
        "risks": {
            "trade_credit_desc": str(risks_in.get("trade_credit_desc") or "").strip(),
            "ban_biding": bool(risks_in.get("ban_biding", False)),
            "ban_biding_expire": _safe_opt_int(risks_in.get("ban_biding_expire")),
            "loan_break": bool(risks_in.get("loan_break", False)),
            "has_warning": bool(risks_in.get("has_warning", bool(warnings))),
            "warnings": warnings,
        },
        "tracking": {
            "is_new": bool(track_in.get("is_new", False)),
            "is_price_drop": bool(track_in.get("is_price_drop", False)),
            "first_seen_at": str(track_in.get("first_seen_at") or ""),
            "previous_price_rmb": _safe_opt_float(track_in.get("previous_price_rmb")),
            "price_delta_rmb": round(_safe_float(track_in.get("price_delta_rmb"), 0.0), 2),
            "min_seen_price_rmb": round(_safe_float(track_in.get("min_seen_price_rmb"), _safe_float(raw.get("price_rmb"), 0.0)), 2),
        },
    }


def assert_no_secrets_in_payload(serialized: str) -> None:
    """Defense-in-depth assertion that serialized public JSON contains zero secrets or local paths."""
    lower = serialized.lower()
    for token in _FORBIDDEN_SUBSTRINGS:
        if token.lower() in lower:
            raise ValueError(f"Security guard blocked public snapshot containing forbidden token: {token!r}")
    if _LOCAL_PATH_RE.search(serialized):
        raise ValueError("Security guard blocked public snapshot containing a local filesystem path")


def sanitize_cbg_gold_snapshot(
    raw_snapshot: Mapping[str, Any] | None,
    config: CbgGoldConfig,
    *,
    sync_source: str = "manual",
    dashboard_url: str = "",
    now: datetime | None = None,
) -> dict[str, Any]:
    """Build a strictly allowlisted public `cbg-gold.json` snapshot matching Canonical Contract v1."""
    snap = raw_snapshot if isinstance(raw_snapshot, Mapping) else {}
    generated_at = _safe_opt_str(snap.get("generated_at")) or _now_iso(now)

    srv_in = snap.get("server") if isinstance(snap.get("server"), Mapping) else {}
    server_out = {
        "server_id": _safe_int(srv_in.get("server_id"), config.server.server_id),
        "area_name": str(srv_in.get("area_name") if srv_in.get("area_name") is not None else config.server.area_name).strip(),
        "server_name": str(srv_in.get("server_name") if srv_in.get("server_name") is not None else config.server.server_name).strip(),
    }

    bp_in = snap.get("benchmark_prices") if isinstance(snap.get("benchmark_prices"), Mapping) else {}
    sdd_in = bp_in.get("shendoudou") if isinstance(bp_in.get("shendoudou"), Mapping) else {}
    bsc_in = bp_in.get("baoshichui") if isinstance(bp_in.get("baoshichui"), Mapping) else {}
    benchmark_out = {
        "shendoudou": {
            "gold": _safe_int(sdd_in.get("gold"), config.benchmark_prices.shendoudou.gold),
            "source": str(sdd_in.get("source") or config.benchmark_prices.shendoudou.source),
            "auto_gold": _safe_opt_int(sdd_in.get("auto_gold"))
            if "auto_gold" in sdd_in
            else config.benchmark_prices.shendoudou.auto_gold,
            "updated_at": _safe_opt_str(sdd_in.get("updated_at"))
            if "updated_at" in sdd_in
            else config.benchmark_prices.shendoudou.updated_at,
        },
        "baoshichui": {
            "gold": _safe_int(bsc_in.get("gold"), config.benchmark_prices.baoshichui.gold),
            "source": str(bsc_in.get("source") or config.benchmark_prices.baoshichui.source),
            "auto_gold": _safe_opt_int(bsc_in.get("auto_gold"))
            if "auto_gold" in bsc_in
            else config.benchmark_prices.baoshichui.auto_gold,
            "updated_at": _safe_opt_str(bsc_in.get("updated_at"))
            if "updated_at" in bsc_in
            else config.benchmark_prices.baoshichui.updated_at,
        },
        "tax_rate": round(_safe_float(bp_in.get("tax_rate"), config.benchmark_prices.tax_rate), 4),
    }

    flt_in = snap.get("filters") if isinstance(snap.get("filters"), Mapping) else {}
    filters_out = {
        "min_gold_wan": _safe_int(flt_in.get("min_gold_wan"), config.filters.min_gold_wan),
        "max_gold_wan": _safe_int(flt_in.get("max_gold_wan"), config.filters.max_gold_wan),
        "min_shendoudou": _safe_int(flt_in.get("min_shendoudou"), config.filters.min_shendoudou),
        "min_baoshichui": _safe_int(flt_in.get("min_baoshichui"), config.filters.min_baoshichui),
    }

    at_in = snap.get("alert_thresholds") if isinstance(snap.get("alert_thresholds"), Mapping) else {}
    default_at = config.alerts.to_public_thresholds()
    item_th = _safe_float(at_in.get("item_ratio_threshold"), float(default_at["item_ratio_threshold"]))
    gold_th = _safe_float(at_in.get("gold_ratio_threshold"), float(default_at["gold_ratio_threshold"]))
    alert_thresholds_out = {
        "item_ratio_threshold": int(item_th) if item_th.is_integer() else round(item_th, 1),
        "gold_ratio_threshold": int(gold_th) if gold_th.is_integer() else round(gold_th, 1),
    }

    raw_listings = snap.get("listings") if isinstance(snap.get("listings"), list) else []
    listings_out: list[dict[str, Any]] = []
    for entry in raw_listings:
        if not isinstance(entry, Mapping):
            continue
        cleaned = _sanitize_listing(entry)
        if cleaned is not None:
            listings_out.append(cleaned)

    scan_in = snap.get("scan") if isinstance(snap.get("scan"), Mapping) else {}
    ch_in = scan_in.get("channel_counts") if isinstance(scan_in.get("channel_counts"), Mapping) else {}
    scan_out = {
        "status": str(scan_in.get("status") or ("ok" if listings_out else "never_run")),
        "error_code": str(scan_in.get("error_code") or "").strip(),
        "error_message": _redact_local_paths(str(scan_in.get("error_message") or "").strip()),
        "session_status": str(scan_in.get("session_status") or "unknown").strip(),
        "started_at": _safe_opt_str(scan_in.get("started_at")),
        "finished_at": _safe_opt_str(scan_in.get("finished_at")),
        "duration_seconds": round(_safe_float(scan_in.get("duration_seconds"), 0.0), 2),
        "channel_counts": {
            "shendoudou": max(0, _safe_int(ch_in.get("shendoudou"), 0)),
            "baoshichui": max(0, _safe_int(ch_in.get("baoshichui"), 0)),
            "gold": max(0, _safe_int(ch_in.get("gold"), 0)),
        },
        "raw_unique_count": max(0, _safe_int(scan_in.get("raw_unique_count"), len(listings_out))),
        "filtered_out_count": max(0, _safe_int(scan_in.get("filtered_out_count"), 0)),
        "qualified_count": max(
            0,
            _safe_int(
                scan_in.get("qualified_count"),
                sum(1 for x in listings_out if x["valuation"]["meets_threshold"]),
            ),
        ),
        "new_count": max(
            0,
            _safe_int(scan_in.get("new_count"), sum(1 for x in listings_out if x["tracking"]["is_new"])),
        ),
        "price_drop_count": max(
            0,
            _safe_int(
                scan_in.get("price_drop_count"),
                sum(1 for x in listings_out if x["tracking"]["is_price_drop"]),
            ),
        ),
        "desc_cache_hits": max(0, _safe_int(scan_in.get("desc_cache_hits"), 0)),
        "desc_fetched": max(0, _safe_int(scan_in.get("desc_fetched"), 0)),
    }

    resolved_dashboard_url = str(dashboard_url or snap.get("dashboard_url") or "").strip()
    return {
        "schema_version": CBG_GOLD_SCHEMA_VERSION,
        "generated_at": generated_at,
        "sync_source": str(sync_source or snap.get("sync_source") or "manual"),
        "dashboard_url": resolved_dashboard_url,
        "server": server_out,
        "benchmark_prices": benchmark_out,
        "filters": filters_out,
        "alert_thresholds": alert_thresholds_out,
        "scan": scan_out,
        "listings": listings_out,
    }


def load_cbg_gold_sync_state(state_path: str | Path) -> dict[str, Any] | None:
    path = Path(state_path)
    if not path.exists():
        return None
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        return parsed if isinstance(parsed, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def save_cbg_gold_sync_state(state_path: str | Path, result: CbgGoldSyncResult) -> None:
    path = Path(state_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(result.to_dict(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


@contextmanager
def _sync_lock(lock_path: Path) -> Iterator[None]:
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fh = lock_path.open("a+", encoding="utf-8")
    try:
        if fcntl is not None:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        yield
    finally:
        try:
            if fcntl is not None:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        finally:
            fh.close()


def _default_run_git(
    args: Sequence[str],
    cwd: Path,
    env: Mapping[str, str],
    timeout: int,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        env=dict(env),
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


def _validate_snapshot_relpath(raw_path: str) -> str:
    cleaned = raw_path.strip().lstrip("/").replace("\\", "/")
    if not cleaned or ".." in cleaned.split("/"):
        raise ValueError(f"Invalid snapshot_path: {raw_path!r}")
    return cleaned


def _git_env() -> dict[str, str]:
    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"
    if "GIT_SSH_COMMAND" not in env:
        env["GIT_SSH_COMMAND"] = "ssh -o BatchMode=yes -o ConnectTimeout=15"
    return env


def sync_cbg_gold_to_github(
    monitor_config: MonitorConfig,
    *,
    cbg_config: CbgGoldConfig | None = None,
    snapshot: Mapping[str, Any] | None = None,
    source: str = "manual",
    dry_run: bool = False,
    now: datetime | None = None,
    run_git: GitRunner | None = None,
) -> CbgGoldSyncResult:
    """Sanitize `cbg_gold_latest.json` (or passed snapshot) and force-push orphan `cbg-gold-data`."""
    cfg = cbg_config if cbg_config is not None else load_cbg_gold_config(monitor_config)
    paths = resolve_cbg_gold_paths(monitor_config)

    synced_at = _now_iso(now)
    remote_url = monitor_config.github_sync.remote_url.strip()
    dashboard_url = monitor_config.github_sync.dashboard_url.strip()
    timeout = max(5, int(monitor_config.github_sync.timeout_seconds or 30))
    branch = (cfg.github_sync.branch or "cbg-gold-data").strip()

    try:
        snapshot_relpath = _validate_snapshot_relpath(cfg.github_sync.snapshot_path or "cbg-gold.json")
    except ValueError as exc:
        res = CbgGoldSyncResult(
            ok=False,
            synced_at=synced_at,
            source=source,
            remote_url=remote_url,
            branch=branch,
            snapshot_path=cfg.github_sync.snapshot_path,
            dashboard_url=dashboard_url,
            dry_run=dry_run,
            error=str(exc),
        )
        if not dry_run:
            save_cbg_gold_sync_state(paths.sync_state_path, res)
        return res

    raw_snapshot: Mapping[str, Any] | None = snapshot
    if raw_snapshot is None and paths.latest_path.exists():
        try:
            loaded = json.loads(paths.latest_path.read_text(encoding="utf-8"))
            if isinstance(loaded, Mapping):
                raw_snapshot = loaded
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("Failed to read cbg_gold_latest.json during sync: %s", exc)

    sanitized = sanitize_cbg_gold_snapshot(
        raw_snapshot,
        cfg,
        sync_source=source,
        dashboard_url=dashboard_url,
        now=now,
    )
    serialized = json.dumps(sanitized, ensure_ascii=False, indent=2) + "\n"
    payload_bytes = len(serialized.encode("utf-8"))

    listing_count = len(sanitized["listings"])
    qualified_count = int(sanitized["scan"]["qualified_count"])
    scan_status = str(sanitized["scan"]["status"])

    def _make_result(*, ok: bool, commit_sha: str = "", error: str = "") -> CbgGoldSyncResult:
        return CbgGoldSyncResult(
            ok=ok,
            synced_at=synced_at,
            source=source,
            remote_url=remote_url,
            branch=branch,
            snapshot_path=snapshot_relpath,
            dashboard_url=dashboard_url,
            commit_sha=commit_sha,
            payload_bytes=payload_bytes,
            listing_count=listing_count,
            qualified_count=qualified_count,
            scan_status=scan_status,
            dry_run=dry_run,
            error=error,
        )

    try:
        assert_no_secrets_in_payload(serialized)
    except ValueError as exc:
        res = _make_result(ok=False, error=str(exc))
        if not dry_run:
            save_cbg_gold_sync_state(paths.sync_state_path, res)
        return res

    if dry_run:
        return _make_result(ok=True)

    if not remote_url:
        res = _make_result(ok=False, error="未配置 github_sync.remote_url（继承自 tools/stall-monitor/config.json）")
        save_cbg_gold_sync_state(paths.sync_state_path, res)
        return res

    if not branch:
        res = _make_result(ok=False, error="未配置 cbg_gold_config.github_sync.branch")
        save_cbg_gold_sync_state(paths.sync_state_path, res)
        return res

    protected_branches = set(PROTECTED_FORCE_BRANCHES)
    for reserved in (
        monitor_config.github_sync.branch,
        monitor_config.github_sync.inventory_branch,
    ):
        cleaned_reserved = str(reserved or "").strip().lower()
        if cleaned_reserved:
            protected_branches.add(cleaned_reserved)

    if branch.lower() in protected_branches:
        res = _make_result(
            ok=False,
            error=f"安全拦截：禁止对受保护分支 '{branch}' 执行单提交覆盖推送，请使用独立数据分支（如 cbg-gold-data）",
        )
        save_cbg_gold_sync_state(paths.sync_state_path, res)
        return res

    runner = run_git or _default_run_git
    if run_git is None and shutil.which("git") is None:
        res = _make_result(ok=False, error="未找到 git 命令，请确认已安装 Git")
        save_cbg_gold_sync_state(paths.sync_state_path, res)
        return res

    monitor_config.ensure_runtime_dirs()
    env = _git_env()

    with _sync_lock(paths.sync_lock_path):
        try:
            with tempfile.TemporaryDirectory(prefix="mhxy_cbggold_sync_") as tmp:
                repo_dir = Path(tmp)

                def _must_git(git_args: Sequence[str], step: str) -> subprocess.CompletedProcess[str]:
                    proc = runner(git_args, repo_dir, env, timeout)
                    if proc.returncode != 0:
                        err_detail = (proc.stderr or proc.stdout or "").strip()
                        raise RuntimeError(f"git {step} failed (code={proc.returncode}): {err_detail}")
                    return proc

                init_proc = runner(["init", "-b", branch], repo_dir, env, timeout)
                if init_proc.returncode != 0:
                    _must_git(["init"], "init")
                    _must_git(["checkout", "-b", branch], "checkout")

                _must_git(["config", "user.name", "MHXY CBG Gold Monitor"], "config user.name")
                _must_git(
                    ["config", "user.email", "cbg-gold-monitor@users.noreply.github.com"],
                    "config user.email",
                )

                target_file = repo_dir / snapshot_relpath
                target_file.parent.mkdir(parents=True, exist_ok=True)
                target_file.write_text(serialized, encoding="utf-8")

                readme_path = repo_dir / "README.md"
                readme_path.write_text(
                    "# MHXY CBG Gold Data Branch\n\n"
                    "This orphan branch stores the latest strictly sanitized CBG gold-account scan snapshot "
                    f"(`{snapshot_relpath}`) synced for the mobile web dashboard. No cookies or credentials are stored here.\n",
                    encoding="utf-8",
                )

                _must_git(["add", snapshot_relpath, "README.md"], "add")
                commit_msg = (
                    f"chore(cbg-gold-data): sync {source} {synced_at} "
                    f"({listing_count}条/{qualified_count}达标/{scan_status})"
                )
                _must_git(["commit", "-m", commit_msg], "commit")

                sha_proc = _must_git(["rev-parse", "--short", "HEAD"], "rev-parse")
                commit_sha = sha_proc.stdout.strip()

                _must_git(["push", "--force", remote_url, f"HEAD:refs/heads/{branch}"], "push")

                res = _make_result(ok=True, commit_sha=commit_sha)
                save_cbg_gold_sync_state(paths.sync_state_path, res)
                logger.info(
                    "CBG gold GitHub sync ok: branch=%s sha=%s bytes=%d (%d条/%d达标)",
                    branch,
                    commit_sha,
                    payload_bytes,
                    listing_count,
                    qualified_count,
                )
                return res
        except subprocess.TimeoutExpired:
            res = _make_result(ok=False, error=f"推送 GitHub 超时（>{timeout}s），请检查网络或 SSH 连接")
            save_cbg_gold_sync_state(paths.sync_state_path, res)
            return res
        except Exception as exc:
            res = _make_result(ok=False, error=str(exc))
            save_cbg_gold_sync_state(paths.sync_state_path, res)
            return res
