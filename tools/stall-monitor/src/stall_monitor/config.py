"""Configuration loading and defaults for stall-monitor (pure stdlib)."""

from __future__ import annotations

from dataclasses import dataclass, field
import json
from pathlib import Path
from typing import Any

from .catalog import DEFAULT_ENABLED_CATEGORIES, DEFAULT_EXCLUDE_ITEMS


def default_base_dir() -> Path:
    """Return `tools/stall-monitor` directory inferred from package location."""
    return Path(__file__).resolve().parents[2]


@dataclass
class WindowConfig:
    bundle_id: str = "com.netease.my"
    owner_fallback: str = "梦幻西游"
    activate_wait_ms: int = 450
    restore_previous_app: bool = True


@dataclass
class ScanConfig:
    interval_seconds: int = 1800
    enabled_categories: list[str] = field(default_factory=lambda: list(DEFAULT_ENABLED_CATEGORIES))
    include_items: list[str] = field(default_factory=list)
    exclude_items: list[str] = field(default_factory=lambda: list(DEFAULT_EXCLUDE_ITEMS))
    jitter_ms: int = 120
    click_hold_ms: int = 70
    drag_steps: int = 18
    drag_duration_ms: int = 320
    drag_hold_end_ms: int = 120
    load_initial_wait_ms: int = 700
    load_poll_interval_ms: int = 250
    load_timeout_ms: int = 3200
    transient_wait_timeout_ms: int = 22000
    reopen_picker_wait_ms: int = 400
    scroll_settle_ms: int = 450
    slot_std_rgb_threshold: float = 22.0
    slot_std_luma_threshold: float = 18.0
    benfu_blue_delta_threshold: float = 15.0
    buy_tab_blue_delta_threshold: float = 15.0
    exception_alert_cooldown_minutes: int = 120
    notify_on_empty: bool = False
    notify_only_when_inventory_matches: bool = False
    auto_dismiss_popups: bool = True
    max_recovery_steps: int = 12
    max_popup_dismissals: int = 6
    popup_dismiss_wait_ms: int = 650
    max_scroll_attempts_per_category: int = 16
    max_left_scroll_attempts: int = 14


@dataclass
class NotificationsConfig:
    timeout_seconds: int = 12
    title_prefix: str = "梦幻摆摊空位提醒"
    macos: dict[str, Any] = field(
        default_factory=lambda: {
            "enabled": True,
            "sound": "Glass",
        }
    )
    bark: dict[str, Any] = field(
        default_factory=lambda: {
            "enabled": False,
            "server_url": "https://api.day.app",
            "device_key": "",
            "device_keys": [],
            "push_url": "",
            "sound": "",
            "group": "梦幻摆摊",
            "level": "active",
            "url": "",
            "attach_dashboard_url": True,
        }
    )
    pushplus: dict[str, Any] = field(
        default_factory=lambda: {
            "enabled": False,
            "token": "",
            "template": "txt",
            "topic": "",
            "channel": "wechat",
        }
    )
    serverchan: dict[str, Any] = field(
        default_factory=lambda: {
            "enabled": False,
            "sendkey": "",
            "url": "",
        }
    )
    wxpusher: dict[str, Any] = field(
        default_factory=lambda: {
            "enabled": False,
            "app_token": "",
            "uids": [],
        }
    )
    wecom_webhook: dict[str, Any] = field(
        default_factory=lambda: {
            "enabled": False,
            "webhook_url": "",
            "msgtype": "text",
        }
    )
    custom_webhook: dict[str, Any] = field(
        default_factory=lambda: {
            "enabled": False,
            "url": "",
            "headers": {},
        }
    )

    def enabled_channel_names(self) -> list[str]:
        names = (
            "macos",
            "bark",
            "pushplus",
            "serverchan",
            "wxpusher",
            "wecom_webhook",
            "custom_webhook",
        )
        return [name for name in names if bool(getattr(self, name).get("enabled", False))]


@dataclass
class GitHubSyncConfig:
    enabled: bool = False
    remote_url: str = ""
    branch: str = "live-data"
    snapshot_path: str = "snapshot.json"
    inventory_branch: str = "inventory-data"
    inventory_path: str = "inventory.json"
    bridge_url: str = ""
    pull_inventory_before_scan: bool = True
    dashboard_url: str = ""
    auto_sync_after_scan: bool = True
    auto_sync_on_inventory_change: bool = True
    keep_history: bool = False
    timeout_seconds: int = 30


@dataclass
class MonitorConfig:
    base_dir: Path = field(default_factory=default_base_dir)
    config_path: Path | None = None
    window: WindowConfig = field(default_factory=WindowConfig)
    scan: ScanConfig = field(default_factory=ScanConfig)
    notifications: NotificationsConfig = field(default_factory=NotificationsConfig)
    github_sync: GitHubSyncConfig = field(default_factory=GitHubSyncConfig)

    @property
    def helper_binary(self) -> Path:
        return self.base_dir / "bin" / "mhxy_helper"

    @property
    def helper_source(self) -> Path:
        return self.base_dir / "native" / "mhxy_helper.swift"

    @property
    def build_script(self) -> Path:
        return self.base_dir / "scripts" / "build-helper.sh"

    @property
    def state_dir(self) -> Path:
        return self.base_dir / "state"

    @property
    def logs_dir(self) -> Path:
        return self.base_dir / "logs"

    @property
    def latest_state_path(self) -> Path:
        return self.state_dir / "latest.json"

    @property
    def alert_state_path(self) -> Path:
        return self.state_dir / "alert_state.json"

    @property
    def inventory_state_path(self) -> Path:
        return self.state_dir / "inventory.json"

    @property
    def github_sync_state_path(self) -> Path:
        return self.state_dir / "github_sync_state.json"

    @property
    def custom_templates_dir(self) -> Path:
        return self.state_dir / "custom_templates"

    @property
    def icon_templates_dir(self) -> Path:
        return self.base_dir / "assets" / "icon_templates"

    def ensure_runtime_dirs(self) -> None:
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.logs_dir.mkdir(parents=True, exist_ok=True)


def _merge_dict(defaults: dict[str, Any], override: dict[str, Any] | None) -> dict[str, Any]:
    merged = dict(defaults)
    if not override:
        return merged
    for key, val in override.items():
        if isinstance(val, dict) and isinstance(merged.get(key), dict):
            merged[key] = _merge_dict(merged[key], val)
        else:
            merged[key] = val
    return merged


def _build_window_config(raw: dict[str, Any] | None) -> WindowConfig:
    cfg = WindowConfig()
    if not raw:
        return cfg
    if "bundle_id" in raw:
        cfg.bundle_id = str(raw["bundle_id"])
    if "owner_fallback" in raw:
        cfg.owner_fallback = str(raw["owner_fallback"])
    if "activate_wait_ms" in raw:
        cfg.activate_wait_ms = int(raw["activate_wait_ms"])
    if "restore_previous_app" in raw:
        cfg.restore_previous_app = bool(raw["restore_previous_app"])
    return cfg


def _build_scan_config(raw: dict[str, Any] | None) -> ScanConfig:
    cfg = ScanConfig()
    if not raw:
        return cfg
    int_fields = (
        "interval_seconds",
        "jitter_ms",
        "click_hold_ms",
        "drag_steps",
        "drag_duration_ms",
        "drag_hold_end_ms",
        "load_initial_wait_ms",
        "load_poll_interval_ms",
        "load_timeout_ms",
        "transient_wait_timeout_ms",
        "reopen_picker_wait_ms",
        "scroll_settle_ms",
        "exception_alert_cooldown_minutes",
        "max_recovery_steps",
        "max_popup_dismissals",
        "popup_dismiss_wait_ms",
        "max_scroll_attempts_per_category",
        "max_left_scroll_attempts",
    )
    float_fields = (
        "slot_std_rgb_threshold",
        "slot_std_luma_threshold",
        "benfu_blue_delta_threshold",
        "buy_tab_blue_delta_threshold",
    )
    for field_name in int_fields:
        if field_name in raw and raw[field_name] is not None:
            setattr(cfg, field_name, int(raw[field_name]))
    for field_name in float_fields:
        if field_name in raw and raw[field_name] is not None:
            setattr(cfg, field_name, float(raw[field_name]))
    if "enabled_categories" in raw and raw["enabled_categories"] is not None:
        cfg.enabled_categories = [str(x) for x in raw["enabled_categories"]]
    if "include_items" in raw and raw["include_items"] is not None:
        cfg.include_items = [str(x) for x in raw["include_items"]]
    if "exclude_items" in raw and raw["exclude_items"] is not None:
        cfg.exclude_items = [str(x) for x in raw["exclude_items"]]
    if "notify_on_empty" in raw and raw["notify_on_empty"] is not None:
        cfg.notify_on_empty = bool(raw["notify_on_empty"])
    if (
        "notify_only_when_inventory_matches" in raw
        and raw["notify_only_when_inventory_matches"] is not None
    ):
        cfg.notify_only_when_inventory_matches = bool(raw["notify_only_when_inventory_matches"])
    if "auto_dismiss_popups" in raw and raw["auto_dismiss_popups"] is not None:
        cfg.auto_dismiss_popups = bool(raw["auto_dismiss_popups"])
    return cfg


def _build_notifications_config(raw: dict[str, Any] | None) -> NotificationsConfig:
    cfg = NotificationsConfig()
    if not raw:
        return cfg
    if "timeout_seconds" in raw and raw["timeout_seconds"] is not None:
        cfg.timeout_seconds = int(raw["timeout_seconds"])
    if "title_prefix" in raw and raw["title_prefix"] is not None:
        cfg.title_prefix = str(raw["title_prefix"])
    for channel_name in (
        "macos",
        "bark",
        "pushplus",
        "serverchan",
        "wxpusher",
        "wecom_webhook",
        "custom_webhook",
    ):
        if channel_name in raw and isinstance(raw[channel_name], dict):
            setattr(cfg, channel_name, _merge_dict(getattr(cfg, channel_name), raw[channel_name]))
    return cfg


def _build_github_sync_config(raw: dict[str, Any] | None) -> GitHubSyncConfig:
    cfg = GitHubSyncConfig()
    if not raw or not isinstance(raw, dict):
        return cfg
    if "enabled" in raw and raw["enabled"] is not None:
        cfg.enabled = bool(raw["enabled"])
    if "remote_url" in raw and raw["remote_url"] is not None:
        cfg.remote_url = str(raw["remote_url"]).strip()
    if "branch" in raw and raw["branch"] is not None:
        branch_val = str(raw["branch"]).strip()
        if branch_val:
            cfg.branch = branch_val
    if "snapshot_path" in raw and raw["snapshot_path"] is not None:
        snap_val = str(raw["snapshot_path"]).strip()
        if snap_val:
            cfg.snapshot_path = snap_val
    if "inventory_branch" in raw and raw["inventory_branch"] is not None:
        inv_branch = str(raw["inventory_branch"]).strip()
        if inv_branch:
            cfg.inventory_branch = inv_branch
    if "inventory_path" in raw and raw["inventory_path"] is not None:
        inv_path = str(raw["inventory_path"]).strip()
        if inv_path:
            cfg.inventory_path = inv_path
    if "bridge_url" in raw and raw["bridge_url"] is not None:
        cfg.bridge_url = str(raw["bridge_url"]).strip().rstrip("/")
    if "pull_inventory_before_scan" in raw and raw["pull_inventory_before_scan"] is not None:
        cfg.pull_inventory_before_scan = bool(raw["pull_inventory_before_scan"])
    if "dashboard_url" in raw and raw["dashboard_url"] is not None:
        cfg.dashboard_url = str(raw["dashboard_url"]).strip()
    if "auto_sync_after_scan" in raw and raw["auto_sync_after_scan"] is not None:
        cfg.auto_sync_after_scan = bool(raw["auto_sync_after_scan"])
    if "auto_sync_on_inventory_change" in raw and raw["auto_sync_on_inventory_change"] is not None:
        cfg.auto_sync_on_inventory_change = bool(raw["auto_sync_on_inventory_change"])
    if "keep_history" in raw and raw["keep_history"] is not None:
        cfg.keep_history = bool(raw["keep_history"])
    if "timeout_seconds" in raw and raw["timeout_seconds"] is not None:
        cfg.timeout_seconds = max(5, int(raw["timeout_seconds"]))
    return cfg


def load_config(
    config_path: str | Path | None = None,
    *,
    base_dir: str | Path | None = None,
) -> MonitorConfig:
    """Load `MonitorConfig` from JSON file, falling back cleanly to defaults if absent."""
    resolved_base = Path(base_dir).resolve() if base_dir else default_base_dir()
    explicit_path = Path(config_path).expanduser().resolve() if config_path else None
    default_cfg_path = resolved_base / "config.json"

    target_path = explicit_path or (default_cfg_path if default_cfg_path.exists() else None)
    raw: dict[str, Any] = {}
    if target_path is not None:
        if not target_path.exists():
            raise FileNotFoundError(f"Config file not found: {target_path}")
        with target_path.open("r", encoding="utf-8") as fh:
            loaded = json.load(fh)
        if not isinstance(loaded, dict):
            raise ValueError(f"Config JSON root must be an object: {target_path}")
        raw = loaded

    if "base_dir" in raw and raw["base_dir"]:
        resolved_base = Path(str(raw["base_dir"])).expanduser().resolve()

    return MonitorConfig(
        base_dir=resolved_base,
        config_path=target_path,
        window=_build_window_config(raw.get("window")),
        scan=_build_scan_config(raw.get("scan")),
        notifications=_build_notifications_config(raw.get("notifications")),
        github_sync=_build_github_sync_config(raw.get("github_sync")),
    )
