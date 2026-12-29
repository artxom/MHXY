"""macOS LaunchAgent (`launchd`) installation, removal, and status management."""

from __future__ import annotations

import os
from pathlib import Path
import plistlib
import subprocess
from typing import Any

from .config import MonitorConfig

LAUNCHD_LABEL = "com.mhxy.stall-monitor"


def default_plist_path() -> Path:
    return Path.home() / "Library" / "LaunchAgents" / f"{LAUNCHD_LABEL}.plist"


def build_plist_dict(
    config: MonitorConfig,
    *,
    interval_seconds: int | None = None,
    run_at_load: bool = False,
) -> dict[str, Any]:
    """Build LaunchAgent plist dictionary for periodic `stall-monitor scan-once`."""
    launcher = config.base_dir / "stall-monitor"
    program_args = [str(launcher), "scan-once"]
    if config.config_path is not None:
        program_args.extend(["--config", str(config.config_path)])
    elif (config.base_dir / "config.json").exists():
        program_args.extend(["--config", str(config.base_dir / "config.json")])

    interval = int(interval_seconds if interval_seconds is not None else config.scan.interval_seconds)
    if interval < 60:
        raise ValueError(f"interval_seconds must be >= 60, got {interval}")

    return {
        "Label": LAUNCHD_LABEL,
        "ProgramArguments": program_args,
        "WorkingDirectory": str(config.base_dir),
        "StartInterval": interval,
        "RunAtLoad": bool(run_at_load),
        "StandardOutPath": str(config.logs_dir / "launchd.stdout.log"),
        "StandardErrorPath": str(config.logs_dir / "launchd.stderr.log"),
        "ProcessType": "Interactive",
        "EnvironmentVariables": {
            "PATH": "/Library/Frameworks/Python.framework/Versions/Current/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
            "LANG": "zh_CN.UTF-8",
            "PYTHONUNBUFFERED": "1",
        },
    }


def _gui_domain() -> str:
    return f"gui/{os.getuid()}"


def _run_launchctl(args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["/bin/launchctl", *args],
        capture_output=True,
        text=True,
        check=False,
    )


def install_launchd(
    config: MonitorConfig,
    *,
    interval_seconds: int | None = None,
    run_at_load: bool = False,
    plist_path: Path | None = None,
) -> dict[str, Any]:
    """Write LaunchAgent plist and register it via `launchctl bootstrap`."""
    config.ensure_runtime_dirs()
    target = plist_path or default_plist_path()
    target.parent.mkdir(parents=True, exist_ok=True)

    plist_data = build_plist_dict(
        config,
        interval_seconds=interval_seconds,
        run_at_load=run_at_load,
    )
    with target.open("wb") as fh:
        plistlib.dump(plist_data, fh, sort_keys=True)

    domain = _gui_domain()
    service_target = f"{domain}/{LAUNCHD_LABEL}"

    # Bootout existing job cleanly if already loaded
    _run_launchctl(["bootout", service_target])
    boot = _run_launchctl(["bootstrap", domain, str(target)])
    if boot.returncode != 0:
        raise RuntimeError(
            f"launchctl bootstrap failed (exit {boot.returncode}): {boot.stderr.strip() or boot.stdout.strip()}"
        )

    return {
        "installed": True,
        "label": LAUNCHD_LABEL,
        "plist_path": str(target),
        "interval_seconds": plist_data["StartInterval"],
        "stdout_log": plist_data["StandardOutPath"],
        "stderr_log": plist_data["StandardErrorPath"],
    }


def uninstall_launchd(*, plist_path: Path | None = None) -> dict[str, Any]:
    """Unregister LaunchAgent via `launchctl bootout` and remove the plist file."""
    target = plist_path or default_plist_path()
    service_target = f"{_gui_domain()}/{LAUNCHD_LABEL}"
    bootout = _run_launchctl(["bootout", service_target])
    removed = False
    if target.exists():
        target.unlink()
        removed = True
    return {
        "uninstalled": True,
        "label": LAUNCHD_LABEL,
        "plist_path": str(target),
        "plist_removed": removed,
        "bootout_returncode": bootout.returncode,
    }


def status_launchd(*, plist_path: Path | None = None) -> dict[str, Any]:
    """Inspect whether the LaunchAgent plist exists and is loaded in launchd."""
    target = plist_path or default_plist_path()
    service_target = f"{_gui_domain()}/{LAUNCHD_LABEL}"
    exists = target.exists()
    plist_info: dict[str, Any] = {}
    if exists:
        try:
            with target.open("rb") as fh:
                loaded_plist = plistlib.load(fh)
            plist_info = {
                "interval_seconds": loaded_plist.get("StartInterval"),
                "program_arguments": loaded_plist.get("ProgramArguments"),
                "stdout_log": loaded_plist.get("StandardOutPath"),
                "stderr_log": loaded_plist.get("StandardErrorPath"),
            }
        except Exception as exc:
            plist_info = {"parse_error": str(exc)}

    proc = _run_launchctl(["print", service_target])
    loaded = proc.returncode == 0
    return {
        "label": LAUNCHD_LABEL,
        "plist_path": str(target),
        "plist_exists": exists,
        "loaded": loaded,
        **plist_info,
    }
