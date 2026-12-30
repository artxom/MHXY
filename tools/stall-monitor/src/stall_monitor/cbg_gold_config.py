"""Configuration model and atomic JSON persistence for CBG gold-account monitoring (pure stdlib)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
import json
import os
from pathlib import Path
from typing import Any, Mapping
import urllib.parse

from .config import MonitorConfig

CBG_GOLD_CONFIG_VERSION = 1

DEFAULT_SERVER_ID = 213
DEFAULT_AREA_NAME = "四区"
DEFAULT_SERVER_NAME = "胭脂雪"
DEFAULT_SHENDOUDOU_GOLD = 37000
DEFAULT_BAOSHICHUI_GOLD = 27000
DEFAULT_TAX_RATE = 0.09


def _safe_int(val: Any, default: int) -> int:
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def _safe_float(val: Any, default: float) -> float:
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _safe_opt_int(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def _safe_opt_str(val: Any) -> str | None:
    if val is None:
        return None
    s = str(val).strip()
    return s or None


@dataclass
class CbgGoldServerConfig:
    server_id: int = DEFAULT_SERVER_ID
    area_name: str = DEFAULT_AREA_NAME
    server_name: str = DEFAULT_SERVER_NAME

    @property
    def display_label(self) -> str:
        if self.area_name and self.server_name:
            return f"{self.area_name}·{self.server_name}"
        return self.server_name or f"区服#{self.server_id}"

    def to_dict(self) -> dict[str, Any]:
        return {
            "server_id": int(self.server_id),
            "area_name": str(self.area_name),
            "server_name": str(self.server_name),
        }


@dataclass
class CbgGoldFiltersConfig:
    min_gold_wan: int = 300
    max_gold_wan: int = 1000
    min_shendoudou: int = 99
    min_baoshichui: int = 99
    include_fair_show: bool = True
    include_draw_period: bool = True
    max_pages_per_channel: int = 10

    def to_dict(self) -> dict[str, Any]:
        return {
            "min_gold_wan": int(self.min_gold_wan),
            "max_gold_wan": int(self.max_gold_wan),
            "min_shendoudou": int(self.min_shendoudou),
            "min_baoshichui": int(self.min_baoshichui),
            "include_fair_show": bool(self.include_fair_show),
            "include_draw_period": bool(self.include_draw_period),
            "max_pages_per_channel": int(self.max_pages_per_channel),
        }

    def to_public_dict(self) -> dict[str, Any]:
        return {
            "min_gold_wan": int(self.min_gold_wan),
            "max_gold_wan": int(self.max_gold_wan),
            "min_shendoudou": int(self.min_shendoudou),
            "min_baoshichui": int(self.min_baoshichui),
        }


@dataclass
class CbgGoldBenchmarkItemConfig:
    gold: int
    source: str = "manual"
    auto_gold: int | None = None
    updated_at: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "gold": int(self.gold),
            "source": str(self.source or "manual"),
            "auto_gold": int(self.auto_gold) if self.auto_gold is not None else None,
            "updated_at": self.updated_at,
        }


@dataclass
class CbgGoldBenchmarkPricesConfig:
    shendoudou: CbgGoldBenchmarkItemConfig = field(
        default_factory=lambda: CbgGoldBenchmarkItemConfig(gold=DEFAULT_SHENDOUDOU_GOLD)
    )
    baoshichui: CbgGoldBenchmarkItemConfig = field(
        default_factory=lambda: CbgGoldBenchmarkItemConfig(gold=DEFAULT_BAOSHICHUI_GOLD)
    )
    tax_rate: float = DEFAULT_TAX_RATE

    def to_dict(self) -> dict[str, Any]:
        return {
            "shendoudou": self.shendoudou.to_dict(),
            "baoshichui": self.baoshichui.to_dict(),
            "tax_rate": round(float(self.tax_rate), 4),
        }


@dataclass
class CbgGoldAlertsConfig:
    enabled: bool = True
    item_ratio_threshold: float = 1200.0
    gold_ratio_threshold: float = 1400.0
    price_drop_min_pct: float = 5.0
    price_drop_min_rmb: float = 50.0
    cooldown_minutes: int = 360
    session_alert_cooldown_minutes: int = 360
    notify_fair_show: bool = True

    def to_dict(self) -> dict[str, Any]:
        item_t: int | float = (
            int(self.item_ratio_threshold)
            if float(self.item_ratio_threshold).is_integer()
            else round(float(self.item_ratio_threshold), 1)
        )
        gold_t: int | float = (
            int(self.gold_ratio_threshold)
            if float(self.gold_ratio_threshold).is_integer()
            else round(float(self.gold_ratio_threshold), 1)
        )
        return {
            "enabled": bool(self.enabled),
            "item_ratio_threshold": item_t,
            "gold_ratio_threshold": gold_t,
            "price_drop_min_pct": round(float(self.price_drop_min_pct), 2),
            "price_drop_min_rmb": round(float(self.price_drop_min_rmb), 2),
            "cooldown_minutes": int(self.cooldown_minutes),
            "session_alert_cooldown_minutes": int(self.session_alert_cooldown_minutes),
            "notify_fair_show": bool(self.notify_fair_show),
        }

    def to_public_thresholds(self) -> dict[str, Any]:
        d = self.to_dict()
        return {
            "item_ratio_threshold": d["item_ratio_threshold"],
            "gold_ratio_threshold": d["gold_ratio_threshold"],
        }


@dataclass
class CbgGoldScheduleConfig:
    interval_seconds: int = 1800
    quiet_hours_enabled: bool = False
    quiet_start_hour: int = 1
    quiet_end_hour: int = 7
    request_delay_min_sec: float = 2.0
    request_delay_max_sec: float = 3.5

    def to_dict(self) -> dict[str, Any]:
        return {
            "interval_seconds": int(self.interval_seconds),
            "quiet_hours_enabled": bool(self.quiet_hours_enabled),
            "quiet_start_hour": int(self.quiet_start_hour),
            "quiet_end_hour": int(self.quiet_end_hour),
            "request_delay_min_sec": round(float(self.request_delay_min_sec), 2),
            "request_delay_max_sec": round(float(self.request_delay_max_sec), 2),
        }


@dataclass
class CbgGoldGitHubSyncConfig:
    enabled: bool = True
    branch: str = "cbg-gold-data"
    snapshot_path: str = "cbg-gold.json"

    def to_dict(self) -> dict[str, Any]:
        return {
            "enabled": bool(self.enabled),
            "branch": str(self.branch),
            "snapshot_path": str(self.snapshot_path),
        }


@dataclass
class CbgGoldConfig:
    version: int = CBG_GOLD_CONFIG_VERSION
    enabled: bool = True
    server: CbgGoldServerConfig = field(default_factory=CbgGoldServerConfig)
    filters: CbgGoldFiltersConfig = field(default_factory=CbgGoldFiltersConfig)
    benchmark_prices: CbgGoldBenchmarkPricesConfig = field(default_factory=CbgGoldBenchmarkPricesConfig)
    alerts: CbgGoldAlertsConfig = field(default_factory=CbgGoldAlertsConfig)
    schedule: CbgGoldScheduleConfig = field(default_factory=CbgGoldScheduleConfig)
    github_sync: CbgGoldGitHubSyncConfig = field(default_factory=CbgGoldGitHubSyncConfig)

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": int(self.version),
            "enabled": bool(self.enabled),
            "server": self.server.to_dict(),
            "filters": self.filters.to_dict(),
            "benchmark_prices": self.benchmark_prices.to_dict(),
            "alerts": self.alerts.to_dict(),
            "schedule": self.schedule.to_dict(),
            "github_sync": self.github_sync.to_dict(),
        }


@dataclass(frozen=True)
class CbgGoldPaths:
    state_dir: Path
    logs_dir: Path

    @property
    def config_path(self) -> Path:
        return self.state_dir / "cbg_gold_config.json"

    @property
    def session_path(self) -> Path:
        return self.state_dir / "cbg_session.json"

    @property
    def session_status_path(self) -> Path:
        return self.state_dir / "cbg_session_status.json"

    @property
    def latest_path(self) -> Path:
        return self.state_dir / "cbg_gold_latest.json"

    @property
    def history_path(self) -> Path:
        return self.state_dir / "cbg_gold_history.json"

    @property
    def sync_state_path(self) -> Path:
        return self.state_dir / "cbg_gold_sync_state.json"

    @property
    def sync_lock_path(self) -> Path:
        return self.state_dir / ".cbg_gold_sync.lock"

    @property
    def alert_state_path(self) -> Path:
        return self.state_dir / "cbg_gold_alert_state.json"

    @property
    def desc_cache_dir(self) -> Path:
        return self.state_dir / "cbg_desc_cache"

    @property
    def launchd_stdout_log(self) -> Path:
        return self.logs_dir / "cbg_gold_launchd.out.log"

    @property
    def launchd_stderr_log(self) -> Path:
        return self.logs_dir / "cbg_gold_launchd.err.log"


def resolve_cbg_gold_paths(monitor_config: MonitorConfig) -> CbgGoldPaths:
    return CbgGoldPaths(
        state_dir=monitor_config.state_dir,
        logs_dir=monitor_config.logs_dir,
    )


def build_cbg_gold_dashboard_url(base_dashboard_url: str) -> str:
    """Append `#cbg-gold` fragment to the configured dashboard URL cleanly."""
    cleaned = str(base_dashboard_url or "").strip()
    if not cleaned:
        return ""
    parts = urllib.parse.urlsplit(cleaned)
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, "cbg-gold"))


def parse_cbg_gold_config(raw: Mapping[str, Any] | None) -> CbgGoldConfig:
    """Normalize raw JSON mapping into a validated `CbgGoldConfig`."""
    data = raw if isinstance(raw, Mapping) else {}

    srv_in = data.get("server") if isinstance(data.get("server"), Mapping) else {}
    server = CbgGoldServerConfig(
        server_id=max(1, _safe_int(srv_in.get("server_id"), DEFAULT_SERVER_ID)),
        area_name=str(srv_in.get("area_name") if srv_in.get("area_name") is not None else DEFAULT_AREA_NAME).strip(),
        server_name=str(
            srv_in.get("server_name") if srv_in.get("server_name") is not None else DEFAULT_SERVER_NAME
        ).strip(),
    )

    flt_in = data.get("filters") if isinstance(data.get("filters"), Mapping) else {}
    min_gold = max(0, _safe_int(flt_in.get("min_gold_wan"), 300))
    max_gold = max(min_gold, _safe_int(flt_in.get("max_gold_wan"), 1000))
    filters = CbgGoldFiltersConfig(
        min_gold_wan=min_gold,
        max_gold_wan=max_gold,
        min_shendoudou=max(0, _safe_int(flt_in.get("min_shendoudou"), 99)),
        min_baoshichui=max(0, _safe_int(flt_in.get("min_baoshichui"), 99)),
        include_fair_show=bool(flt_in.get("include_fair_show", True)),
        include_draw_period=bool(flt_in.get("include_draw_period", True)),
        max_pages_per_channel=max(1, min(50, _safe_int(flt_in.get("max_pages_per_channel"), 10))),
    )

    bp_in = data.get("benchmark_prices") if isinstance(data.get("benchmark_prices"), Mapping) else {}
    sdd_in = bp_in.get("shendoudou") if isinstance(bp_in.get("shendoudou"), Mapping) else {}
    bsc_in = bp_in.get("baoshichui") if isinstance(bp_in.get("baoshichui"), Mapping) else {}
    tax_rate = _safe_float(bp_in.get("tax_rate"), DEFAULT_TAX_RATE)
    tax_rate = max(0.0, min(0.5, tax_rate))
    benchmark_prices = CbgGoldBenchmarkPricesConfig(
        shendoudou=CbgGoldBenchmarkItemConfig(
            gold=max(0, _safe_int(sdd_in.get("gold"), DEFAULT_SHENDOUDOU_GOLD)),
            source=str(sdd_in.get("source") or "manual").strip() or "manual",
            auto_gold=_safe_opt_int(sdd_in.get("auto_gold")),
            updated_at=_safe_opt_str(sdd_in.get("updated_at")),
        ),
        baoshichui=CbgGoldBenchmarkItemConfig(
            gold=max(0, _safe_int(bsc_in.get("gold"), DEFAULT_BAOSHICHUI_GOLD)),
            source=str(bsc_in.get("source") or "manual").strip() or "manual",
            auto_gold=_safe_opt_int(bsc_in.get("auto_gold")),
            updated_at=_safe_opt_str(bsc_in.get("updated_at")),
        ),
        tax_rate=tax_rate,
    )

    al_in = data.get("alerts") if isinstance(data.get("alerts"), Mapping) else {}
    alerts = CbgGoldAlertsConfig(
        enabled=bool(al_in.get("enabled", True)),
        item_ratio_threshold=max(0.0, _safe_float(al_in.get("item_ratio_threshold"), 1200.0)),
        gold_ratio_threshold=max(0.0, _safe_float(al_in.get("gold_ratio_threshold"), 1400.0)),
        price_drop_min_pct=max(0.0, _safe_float(al_in.get("price_drop_min_pct"), 5.0)),
        price_drop_min_rmb=max(0.0, _safe_float(al_in.get("price_drop_min_rmb"), 50.0)),
        cooldown_minutes=max(0, _safe_int(al_in.get("cooldown_minutes"), 360)),
        session_alert_cooldown_minutes=max(0, _safe_int(al_in.get("session_alert_cooldown_minutes"), 360)),
        notify_fair_show=bool(al_in.get("notify_fair_show", True)),
    )

    sch_in = data.get("schedule") if isinstance(data.get("schedule"), Mapping) else {}
    delay_min = max(0.0, _safe_float(sch_in.get("request_delay_min_sec"), 2.0))
    delay_max = max(delay_min, _safe_float(sch_in.get("request_delay_max_sec"), 3.5))
    schedule = CbgGoldScheduleConfig(
        interval_seconds=max(60, _safe_int(sch_in.get("interval_seconds"), 1800)),
        quiet_hours_enabled=bool(sch_in.get("quiet_hours_enabled", False)),
        quiet_start_hour=_safe_int(sch_in.get("quiet_start_hour"), 1) % 24,
        quiet_end_hour=_safe_int(sch_in.get("quiet_end_hour"), 7) % 24,
        request_delay_min_sec=delay_min,
        request_delay_max_sec=delay_max,
    )

    gh_in = data.get("github_sync") if isinstance(data.get("github_sync"), Mapping) else {}
    branch = str(gh_in.get("branch") or "cbg-gold-data").strip() or "cbg-gold-data"
    snap_path = str(gh_in.get("snapshot_path") or "cbg-gold.json").strip() or "cbg-gold.json"
    github_sync = CbgGoldGitHubSyncConfig(
        enabled=bool(gh_in.get("enabled", True)),
        branch=branch,
        snapshot_path=snap_path,
    )

    return CbgGoldConfig(
        version=max(1, _safe_int(data.get("version"), CBG_GOLD_CONFIG_VERSION)),
        enabled=bool(data.get("enabled", True)),
        server=server,
        filters=filters,
        benchmark_prices=benchmark_prices,
        alerts=alerts,
        schedule=schedule,
        github_sync=github_sync,
    )


def save_cbg_gold_config(path: str | Path, config: CbgGoldConfig) -> dict[str, Any]:
    """Atomically persist `cbg_gold_config.json`."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = config.to_dict()
    tmp = target.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, target)
    return payload


def load_cbg_gold_config(
    monitor_config: MonitorConfig,
    *,
    create_if_missing: bool = False,
) -> CbgGoldConfig:
    """Load `state/cbg_gold_config.json`, falling back cleanly to canonical defaults."""
    paths = resolve_cbg_gold_paths(monitor_config)
    cfg_path = paths.config_path
    if cfg_path.exists():
        raw = json.loads(cfg_path.read_text(encoding="utf-8"))
        if not isinstance(raw, Mapping):
            raise ValueError(f"CBG gold config root must be a JSON object: {cfg_path}")
        return parse_cbg_gold_config(raw)

    default_cfg = CbgGoldConfig()
    if create_if_missing:
        save_cbg_gold_config(cfg_path, default_cfg)
    return default_cfg


def is_in_quiet_hours(schedule: CbgGoldScheduleConfig, now: datetime | None = None) -> bool:
    """Return True when quiet hours are enabled and current local hour is within [start, end)."""
    if not schedule.quiet_hours_enabled:
        return False
    start = int(schedule.quiet_start_hour) % 24
    end = int(schedule.quiet_end_hour) % 24
    if start == end:
        return False
    hour = (now if now is not None else datetime.now()).hour
    if start < end:
        return start <= hour < end
    return hour >= start or hour < end
