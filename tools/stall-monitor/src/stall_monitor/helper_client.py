"""Persistent JSON-lines client for the compiled Swift `mhxy_helper` binary."""

from __future__ import annotations

import json
import os
from pathlib import Path
import select
import subprocess
import threading
import time
from typing import Any, Sequence

from .geometry import WindowBounds, assert_safe_dismiss_point, assert_safe_drag, norm_to_screen


class HelperError(RuntimeError):
    """Base error for `mhxy_helper` lifecycle or IPC failures."""


class HelperBuildError(HelperError):
    """Raised when auto-building `mhxy_helper` via `scripts/build-helper.sh` fails."""


class HelperCommandError(HelperError):
    """Raised when `mhxy_helper` returns `{"ok": false, ...}`."""

    def __init__(self, message: str, *, code: str = "helper_error", payload: dict[str, Any] | None = None) -> None:
        super().__init__(f"[{code}] {message}")
        self.code = code
        self.raw_message = message
        self.payload = payload or {}


def ensure_helper_built(
    base_dir: Path,
    *,
    helper_binary: Path | None = None,
    helper_source: Path | None = None,
    build_script: Path | None = None,
) -> Path:
    """Ensure `bin/mhxy_helper` exists and is newer than `native/mhxy_helper.swift`."""
    binary = helper_binary or (base_dir / "bin" / "mhxy_helper")
    source = helper_source or (base_dir / "native" / "mhxy_helper.swift")
    script = build_script or (base_dir / "scripts" / "build-helper.sh")

    needs_build = not binary.exists() or not os.access(binary, os.X_OK)
    if not needs_build and source.exists():
        if source.stat().st_mtime > binary.stat().st_mtime:
            needs_build = True

    if not needs_build:
        return binary

    if not script.exists():
        raise HelperBuildError(
            f"mhxy_helper binary missing/outdated at {binary} and build script not found: {script}"
        )

    proc = subprocess.run(
        ["/bin/bash", str(script)],
        cwd=str(base_dir),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise HelperBuildError(
            f"Failed to build mhxy_helper (exit {proc.returncode}):\n"
            f"stdout: {proc.stdout.strip()}\nstderr: {proc.stderr.strip()}"
        )
    if not binary.exists():
        raise HelperBuildError(f"Build script succeeded but helper binary not found at {binary}")
    return binary


class HelperClient:
    """Persistent stdio JSON-lines client wrapping `mhxy_helper --serve`."""

    def __init__(
        self,
        binary_path: str | Path,
        *,
        default_timeout: float = 20.0,
    ) -> None:
        self.binary_path = Path(binary_path)
        self.default_timeout = default_timeout
        self._proc: subprocess.Popen[str] | None = None
        self._lock = threading.Lock()

    def start(self) -> None:
        if self._proc is not None and self._proc.poll() is None:
            return
        if not self.binary_path.exists():
            raise HelperError(f"mhxy_helper binary does not exist: {self.binary_path}")
        self._proc = subprocess.Popen(
            [str(self.binary_path), "--serve"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )

    def close(self) -> None:
        proc = self._proc
        self._proc = None
        if proc is None:
            return
        try:
            if proc.stdin is not None and not proc.stdin.closed:
                proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=1.5)
        except subprocess.TimeoutExpired:
            proc.terminate()
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=1.0)
        for stream in (proc.stdout, proc.stderr):
            if stream is not None and not stream.closed:
                try:
                    stream.close()
                except OSError:
                    pass

    def __enter__(self) -> "HelperClient":
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def _read_stderr_tail(self, proc: subprocess.Popen[str]) -> str:
        if proc.stderr is None:
            return ""
        try:
            ready, _, _ = select.select([proc.stderr], [], [], 0.05)
            if ready:
                return os.read(proc.stderr.fileno(), 4096).decode("utf-8", errors="replace").strip()
        except (OSError, ValueError):
            pass
        return ""

    def request(self, payload: dict[str, Any], *, timeout: float | None = None) -> dict[str, Any]:
        """Send one JSON command line to `mhxy_helper --serve` and return parsed response."""
        eff_timeout = self.default_timeout if timeout is None else timeout
        with self._lock:
            if self._proc is None or self._proc.poll() is not None:
                self.start()
            assert self._proc is not None
            assert self._proc.stdin is not None and self._proc.stdout is not None

            line = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
            try:
                self._proc.stdin.write(line + "\n")
                self._proc.stdin.flush()
            except BrokenPipeError as exc:
                stderr_tail = self._read_stderr_tail(self._proc)
                self.close()
                raise HelperError(f"mhxy_helper pipe closed while sending {payload.get('cmd')}: {stderr_tail}") from exc

            deadline = time.monotonic() + eff_timeout
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    stderr_tail = self._read_stderr_tail(self._proc)
                    self.close()
                    raise HelperError(
                        f"Timed out after {eff_timeout:.1f}s waiting for mhxy_helper cmd={payload.get('cmd')!r}. "
                        f"stderr={stderr_tail}"
                    )
                ready, _, _ = select.select([self._proc.stdout], [], [], min(remaining, 0.5))
                if not ready:
                    if self._proc.poll() is not None:
                        stderr_tail = self._read_stderr_tail(self._proc)
                        code = self._proc.returncode
                        self.close()
                        raise HelperError(
                            f"mhxy_helper exited unexpectedly (code={code}) during cmd={payload.get('cmd')!r}: {stderr_tail}"
                        )
                    continue

                raw_line = self._proc.stdout.readline()
                if not raw_line:
                    stderr_tail = self._read_stderr_tail(self._proc)
                    code = self._proc.poll()
                    self.close()
                    raise HelperError(
                        f"mhxy_helper EOF (code={code}) during cmd={payload.get('cmd')!r}: {stderr_tail}"
                    )
                raw_line = raw_line.strip()
                if not raw_line:
                    continue
                try:
                    resp = json.loads(raw_line)
                except json.JSONDecodeError as exc:
                    raise HelperError(f"Invalid JSON from mhxy_helper: {raw_line!r}") from exc
                if not isinstance(resp, dict):
                    raise HelperError(f"Unexpected non-object JSON from mhxy_helper: {resp!r}")
                if not resp.get("ok", False):
                    raise HelperCommandError(
                        str(resp.get("error", "unknown helper error")),
                        code=str(resp.get("code", "helper_error")),
                        payload=resp,
                    )
                return resp

    # ------------------------------------------------------------------
    # Typed wrappers for all 12 mhxy_helper protocol commands (#12)
    # ------------------------------------------------------------------

    def ping(self) -> dict[str, Any]:
        return self.request({"cmd": "ping"})

    def session_state(self) -> dict[str, Any]:
        return self.request({"cmd": "session_state"})

    def find_window(
        self,
        *,
        bundle_id: str = "com.netease.my",
        owner_fallback: str = "梦幻西游",
    ) -> dict[str, Any]:
        return self.request(
            {
                "cmd": "find_window",
                "bundle_id": bundle_id,
                "owner_fallback": owner_fallback,
            }
        )

    def activate_app(self, pid: int, *, wait_ms: int = 400) -> dict[str, Any]:
        return self.request({"cmd": "activate_app", "pid": int(pid), "wait_ms": int(wait_ms)})

    def restore_app(self, pid: int) -> dict[str, Any]:
        return self.request({"cmd": "restore_app", "pid": int(pid)})

    def capture(self, window_id: int, output_path: str | Path) -> dict[str, Any]:
        return self.request(
            {
                "cmd": "capture",
                "window_id": int(window_id),
                "output_path": str(output_path),
            }
        )

    def click(self, x: float, y: float, *, hold_ms: int = 70) -> dict[str, Any]:
        return self.request(
            {
                "cmd": "click",
                "x": round(float(x), 2),
                "y": round(float(y), 2),
                "hold_ms": int(hold_ms),
            }
        )

    def safe_click(
        self,
        bounds: WindowBounds,
        norm_x: float,
        norm_y: float,
        *,
        hold_ms: int = 70,
        context: str = "",
    ) -> dict[str, Any]:
        """Enforce `FORBIDDEN_ZONES` safety fence and click normalized window point."""
        sx, sy = norm_to_screen(bounds, norm_x, norm_y, check_safety=True, context=context)
        return self.click(sx, sy, hold_ms=hold_ms)

    def safe_click_dismiss(
        self,
        bounds: WindowBounds,
        norm_x: float,
        norm_y: float,
        *,
        hold_ms: int = 70,
        context: str = "",
    ) -> dict[str, Any]:
        """Click a verified benign popup dismiss target (outside stall browsing; titlebar still blocked)."""
        assert_safe_dismiss_point(norm_x, norm_y, context=context)
        sx, sy = norm_to_screen(bounds, norm_x, norm_y, check_safety=False)
        return self.click(sx, sy, hold_ms=hold_ms)

    def drag(
        self,
        x1: float,
        y1: float,
        x2: float,
        y2: float,
        *,
        steps: int = 18,
        duration_ms: int = 320,
        hold_end_ms: int = 120,
    ) -> dict[str, Any]:
        return self.request(
            {
                "cmd": "drag",
                "x1": round(float(x1), 2),
                "y1": round(float(y1), 2),
                "x2": round(float(x2), 2),
                "y2": round(float(y2), 2),
                "steps": int(steps),
                "duration_ms": int(duration_ms),
                "hold_end_ms": int(hold_end_ms),
            }
        )

    def safe_drag(
        self,
        bounds: WindowBounds,
        norm_x1: float,
        norm_y1: float,
        norm_x2: float,
        norm_y2: float,
        *,
        steps: int = 18,
        duration_ms: int = 320,
        hold_end_ms: int = 120,
        context: str = "",
    ) -> dict[str, Any]:
        """Enforce `FORBIDDEN_ZONES` safety fence across drag vector and execute drag."""
        assert_safe_drag(norm_x1, norm_y1, norm_x2, norm_y2, context=context)
        sx1, sy1 = norm_to_screen(bounds, norm_x1, norm_y1, check_safety=False)
        sx2, sy2 = norm_to_screen(bounds, norm_x2, norm_y2, check_safety=False)
        return self.drag(
            sx1,
            sy1,
            sx2,
            sy2,
            steps=steps,
            duration_ms=duration_ms,
            hold_end_ms=hold_end_ms,
        )

    def ocr(
        self,
        image_path: str | Path,
        rois: Sequence[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"cmd": "ocr", "image_path": str(image_path)}
        if rois is not None:
            payload["rois"] = list(rois)
        return self.request(payload)

    def sample_pixels(
        self,
        image_path: str | Path,
        regions: Sequence[dict[str, Any]],
    ) -> dict[str, Any]:
        return self.request(
            {
                "cmd": "sample_pixels",
                "image_path": str(image_path),
                "regions": list(regions),
            }
        )

    def detect_close_buttons(self, image_path: str | Path) -> dict[str, Any]:
        return self.request({"cmd": "detect_close_buttons", "image_path": str(image_path)})

    def inspect_image(
        self,
        image_path: str | Path,
        *,
        rois: Sequence[dict[str, Any]] | None = None,
        regions: Sequence[dict[str, Any]] | None = None,
        detect_close_buttons: bool = False,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "cmd": "inspect_image",
            "image_path": str(image_path),
            "rois": list(rois or []),
            "regions": list(regions or []),
        }
        if detect_close_buttons:
            payload["detect_close_buttons"] = True
        return self.request(payload)

    def detect_grid_layout(
        self,
        image_path: str | Path,
        *,
        regions: Sequence[dict[str, Any]] | None = None,
        rois: Sequence[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "cmd": "detect_grid_layout",
            "image_path": str(image_path),
            "regions": list(regions or []),
            "rois": list(rois or []),
        }
        return self.request(payload)

    def parse_inventory_cells(
        self,
        image_path: str | Path,
        cells: Sequence[dict[str, Any]],
        *,
        thumb_size: int = 72,
        include_thumbnails: bool = True,
        empty_std_rgb_threshold: float = 15.0,
        empty_std_luma_threshold: float = 12.0,
        run_label_ocr: bool = False,
        label_subrect: dict[str, float] | None = None,
        label_ocr_scale: float = 3.0,
        run_qty_ocr: bool = False,
        always_run_qty_ocr: bool = False,
        qty_subrect: dict[str, float] | None = None,
        qty_ocr_scale: float = 4.0,
        templates: Sequence[dict[str, Any]] | None = None,
        match_mode: str = "none",
        top_k: int = 5,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "cmd": "parse_inventory_cells",
            "image_path": str(image_path),
            "cells": list(cells),
            "thumb_size": int(thumb_size),
            "include_thumbnails": bool(include_thumbnails),
            "empty_std_rgb_threshold": float(empty_std_rgb_threshold),
            "empty_std_luma_threshold": float(empty_std_luma_threshold),
            "run_label_ocr": bool(run_label_ocr),
            "label_ocr_scale": float(label_ocr_scale),
            "run_qty_ocr": bool(run_qty_ocr),
            "always_run_qty_ocr": bool(always_run_qty_ocr),
            "qty_ocr_scale": float(qty_ocr_scale),
            "match_mode": str(match_mode),
            "top_k": int(top_k),
        }
        if label_subrect is not None:
            payload["label_subrect"] = dict(label_subrect)
        if qty_subrect is not None:
            payload["qty_subrect"] = dict(qty_subrect)
        if templates:
            payload["templates"] = list(templates)
        return self.request(payload, timeout=30.0)

    def notify_macos(
        self,
        title: str,
        *,
        subtitle: str = "",
        body: str = "",
        sound: str = "Glass",
    ) -> dict[str, Any]:
        return self.request(
            {
                "cmd": "notify_macos",
                "title": title,
                "subtitle": subtitle,
                "body": body,
                "sound": sound,
            }
        )
