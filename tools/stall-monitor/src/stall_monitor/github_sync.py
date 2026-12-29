"""GitHub bridge synchronization for publishing slimmed stall scan & 5-account inventory snapshots.

Publishes a sanitized, self-contained `snapshot.json` to a dedicated data branch
(default `live-data`, single-commit orphan force-push) so the static GitHub Pages
dashboard can read fresh client data without polluting `main` commit history or
triggering CI builds.
"""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
import json
import logging
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from typing import Any, Callable, Iterator, Mapping, Sequence

try:
    import fcntl
except ImportError:  # pragma: no cover - Windows fallback
    fcntl = None  # type: ignore[assignment]

from .catalog import CATEGORY_ORDER, get_category_display_name, normalize_category_key
from .config import MonitorConfig
from .inventory import InventoryStore, normalize_canonical_item

logger = logging.getLogger(__name__)

SNAPSHOT_SCHEMA_VERSION = 1
PROTECTED_FORCE_BRANCHES = frozenset({"main", "master"})

GitRunner = Callable[[Sequence[str], Path, Mapping[str, str], int], subprocess.CompletedProcess[str]]


@dataclass
class GitHubSyncResult:
    ok: bool
    synced_at: str
    source: str
    remote_url: str
    branch: str
    snapshot_path: str
    dashboard_url: str
    commit_sha: str = ""
    payload_bytes: int = 0
    vacant_count: int = 0
    sellable_match_count: int = 0
    inventory_total_items: int = 0
    total_scanned: int = 0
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
            "vacant_count": self.vacant_count,
            "sellable_match_count": self.sellable_match_count,
            "inventory_total_items": self.inventory_total_items,
            "total_scanned": self.total_scanned,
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


def _slim_item_entry(raw: Mapping[str, Any], *, new_keys: set[tuple[str, str]] | None = None) -> dict[str, Any] | None:
    raw_cat = str(raw.get("category") or "").strip()
    raw_name = str(raw.get("item_name") or "").strip()
    if not raw_cat or not raw_name:
        return None

    try:
        norm_cat, norm_name = normalize_canonical_item(raw_cat, raw_name)
    except ValueError:
        norm_cat, norm_name = raw_cat, raw_name

    raw_prices = raw.get("prices")
    prices: list[int] = []
    if isinstance(raw_prices, list):
        for p in raw_prices:
            pi = _safe_opt_int(p)
            if pi is not None and pi > 0:
                prices.append(pi)

    raw_stacks = raw.get("stack_counts")
    stack_counts: list[int] = []
    if isinstance(raw_stacks, list):
        for s in raw_stacks:
            si = _safe_opt_int(s)
            if si is not None and si > 0:
                stack_counts.append(si)

    status_tag = str(raw.get("status_tag") or "").strip()
    if isinstance(raw.get("is_new"), bool):
        is_new = bool(raw["is_new"])
    elif status_tag:
        is_new = "新增" in status_tag
    elif new_keys is not None:
        is_new = (norm_cat, norm_name) in new_keys
    else:
        is_new = False

    is_vacant = bool(raw.get("is_vacant", False))
    occupied_slots = max(0, min(8, _safe_int(raw.get("occupied_slots"), 0)))
    empty_slots = max(0, min(8, _safe_int(raw.get("empty_slots"), max(0, 8 - occupied_slots) if is_vacant else 0)))

    entry: dict[str, Any] = {
        "category": norm_cat,
        "category_display": get_category_display_name(norm_cat) if norm_cat in CATEGORY_ORDER else str(raw.get("category_display") or norm_cat),
        "item_name": norm_name,
        "is_vacant": is_vacant,
        "occupied_slots": occupied_slots,
        "empty_slots": empty_slots,
        "page_current": _safe_opt_int(raw.get("page_current")),
        "page_total": _safe_opt_int(raw.get("page_total")),
        "pagination_text": str(raw.get("pagination_text") or ""),
        "prices": prices,
        "min_price": _safe_opt_int(raw.get("min_price")),
        "max_price": _safe_opt_int(raw.get("max_price")),
        "stack_counts": stack_counts,
        "is_new": is_new,
    }
    if is_vacant:
        entry["status_tag"] = status_tag or ("[新增]" if is_new else "[持续]")
    return entry


def _compute_sellable_matches_from_slim(
    vacancies: Sequence[Mapping[str, Any]],
    inventory_state: Mapping[str, Any],
) -> list[dict[str, Any]]:
    raw_accounts = inventory_state.get("accounts")
    if not isinstance(raw_accounts, Mapping):
        return []

    matches: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()

    for vac in vacancies:
        if not vac.get("is_vacant", True):
            continue
        cat = str(vac.get("category") or "")
        item_name = str(vac.get("item_name") or "")
        if not cat or not item_name:
            continue
        key = (cat, item_name)
        if key in seen:
            continue
        seen.add(key)

        holders: list[dict[str, Any]] = []
        for slot_num in range(1, 6):
            acc = raw_accounts.get(str(slot_num))
            if not isinstance(acc, Mapping):
                continue
            items_by_cat = acc.get("items")
            if not isinstance(items_by_cat, Mapping):
                continue
            bucket = items_by_cat.get(cat)
            if not isinstance(bucket, Mapping):
                continue
            qty = _safe_int(bucket.get(item_name), 0)
            if qty <= 0:
                continue
            holders.append(
                {
                    "slot": slot_num,
                    "speed_label": str(acc.get("speed_label") or ""),
                    "role_label": str(acc.get("role_label") or ""),
                    "sect": str(acc.get("sect") or ""),
                    "short_sect": str(acc.get("short_sect") or ""),
                    "character_name": str(acc.get("character_name") or ""),
                    "short_label": str(acc.get("short_label") or ""),
                    "quantity": qty,
                }
            )

        if holders:
            matches.append(
                {
                    "category": cat,
                    "category_display": str(vac.get("category_display") or cat),
                    "item_name": item_name,
                    "is_new": bool(vac.get("is_new", False)),
                    "occupied_slots": _safe_int(vac.get("occupied_slots"), 0),
                    "empty_slots": _safe_int(vac.get("empty_slots"), 0),
                    "pagination_text": str(vac.get("pagination_text") or ""),
                    "min_price": _safe_opt_int(vac.get("min_price")),
                    "max_price": _safe_opt_int(vac.get("max_price")),
                    "total_owned": sum(int(h["quantity"]) for h in holders),
                    "holders": holders,
                }
            )

    matches.sort(key=lambda m: (not m["is_new"], -int(m["empty_slots"]), str(m["category"]), str(m["item_name"])))
    return matches


def _build_public_inventory_payload(config: MonitorConfig) -> dict[str, Any]:
    store = InventoryStore(config.inventory_state_path)
    state = store.load()
    raw_accounts = state.get("accounts") if isinstance(state.get("accounts"), Mapping) else {}

    accounts_out: dict[str, Any] = {}
    total_items = 0
    for slot_num in range(1, 6):
        slot_key = str(slot_num)
        acc = raw_accounts.get(slot_key) if isinstance(raw_accounts, Mapping) else None
        if not isinstance(acc, Mapping):
            continue
        items_in = acc.get("items") if isinstance(acc.get("items"), Mapping) else {}
        cleaned_items: dict[str, dict[str, int]] = {}
        acc_total = 0
        acc_distinct = 0
        for cat in CATEGORY_ORDER:
            bucket_in = items_in.get(cat) if isinstance(items_in, Mapping) else None
            bucket_out: dict[str, int] = {}
            if isinstance(bucket_in, Mapping):
                for raw_name, raw_qty in bucket_in.items():
                    qty = _safe_int(raw_qty, 0)
                    if qty <= 0:
                        continue
                    try:
                        _, norm_name = normalize_canonical_item(cat, str(raw_name))
                    except ValueError:
                        norm_name = str(raw_name).strip()
                    if not norm_name:
                        continue
                    bucket_out[norm_name] = bucket_out.get(norm_name, 0) + qty
            for qty in bucket_out.values():
                acc_total += qty
                acc_distinct += 1
            cleaned_items[cat] = bucket_out

        total_items += acc_total
        accounts_out[slot_key] = {
            "slot": slot_num,
            "speed_label": str(acc.get("speed_label") or ""),
            "role_label": str(acc.get("role_label") or ""),
            "sect": str(acc.get("sect") or ""),
            "short_sect": str(acc.get("short_sect") or ""),
            "character_name": str(acc.get("character_name") or ""),
            "short_label": str(acc.get("short_label") or ""),
            "display_name": str(acc.get("display_name") or ""),
            "updated_at": acc.get("updated_at"),
            "total_count": acc_total,
            "distinct_item_count": acc_distinct,
            "items": cleaned_items,
        }

    return {
        "version": _safe_int(state.get("version"), 1),
        "updated_at": state.get("updated_at"),
        "total_items": total_items,
        "accounts": accounts_out,
    }


def build_public_snapshot(
    config: MonitorConfig,
    *,
    source: str = "manual",
    now: datetime | None = None,
) -> dict[str, Any]:
    """Assemble a strictly allowlisted, compact public JSON snapshot from local state files."""
    synced_at = _now_iso(now)
    inventory_payload = _build_public_inventory_payload(config)

    latest_raw: dict[str, Any] = {}
    if config.latest_state_path.exists():
        try:
            loaded = json.loads(config.latest_state_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                latest_raw = loaded
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("Failed to read latest.json during snapshot build: %s", exc)

    if not latest_raw:
        scan_payload: dict[str, Any] = {
            "status": "never_run",
            "started_at": None,
            "finished_at": None,
            "duration_seconds": 0.0,
            "total_scanned": 0,
            "vacant_count": 0,
            "new_vacant_count": 0,
            "continued_vacant_count": 0,
            "skipped_items": [],
            "error_code": "",
            "error_message": "",
            "vacancies": [],
            "all_results": [],
        }
        sellable_matches: list[dict[str, Any]] = []
    else:
        raw_vacancies = latest_raw.get("vacancies") if isinstance(latest_raw.get("vacancies"), list) else []
        vacancies: list[dict[str, Any]] = []
        new_keys: set[tuple[str, str]] = set()
        for entry in raw_vacancies:
            if not isinstance(entry, Mapping):
                continue
            slim = _slim_item_entry(entry)
            if slim is None:
                continue
            vacancies.append(slim)
            if slim["is_new"]:
                new_keys.add((slim["category"], slim["item_name"]))

        raw_all = latest_raw.get("all_results") if isinstance(latest_raw.get("all_results"), list) else []
        all_results: list[dict[str, Any]] = []
        for entry in raw_all:
            if not isinstance(entry, Mapping):
                continue
            slim = _slim_item_entry(entry, new_keys=new_keys)
            if slim is not None:
                all_results.append(slim)
        if not all_results and vacancies:
            all_results = list(vacancies)

        skipped_items = [
            str(x).strip()
            for x in (latest_raw.get("skipped_items") or [])
            if str(x).strip()
        ] if isinstance(latest_raw.get("skipped_items"), list) else []

        sellable_matches = _compute_sellable_matches_from_slim(vacancies, inventory_payload)
        new_count = sum(1 for v in vacancies if v["is_new"])
        continued_count = len(vacancies) - new_count

        scan_payload = {
            "status": str(latest_raw.get("status") or "ok"),
            "started_at": latest_raw.get("started_at"),
            "finished_at": latest_raw.get("finished_at"),
            "duration_seconds": round(_safe_float(latest_raw.get("duration_seconds"), 0.0), 2),
            "total_scanned": _safe_int(latest_raw.get("total_scanned"), len(all_results)),
            "vacant_count": len(vacancies),
            "new_vacant_count": _safe_int(latest_raw.get("new_vacant_count"), new_count),
            "continued_vacant_count": _safe_int(latest_raw.get("continued_vacant_count"), continued_count),
            "skipped_items": skipped_items,
            "error_code": str(latest_raw.get("error_code") or ""),
            "error_message": str(latest_raw.get("error_message") or ""),
            "vacancies": vacancies,
            "all_results": all_results,
        }

    return {
        "schema_version": SNAPSHOT_SCHEMA_VERSION,
        "synced_at": synced_at,
        "sync_source": source,
        "dashboard_url": config.github_sync.dashboard_url,
        "scan": scan_payload,
        "sellable_matches": sellable_matches,
        "inventory": inventory_payload,
    }


def load_github_sync_state(state_path: str | Path) -> dict[str, Any] | None:
    path = Path(state_path)
    if not path.exists():
        return None
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        return parsed if isinstance(parsed, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def save_github_sync_state(state_path: str | Path, result: GitHubSyncResult) -> None:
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


def sync_to_github(
    config: MonitorConfig,
    *,
    source: str = "manual",
    dry_run: bool = False,
    now: datetime | None = None,
    run_git: GitRunner | None = None,
) -> GitHubSyncResult:
    """Build sanitized snapshot and publish it to the configured GitHub data branch."""
    gh = config.github_sync
    synced_at = _now_iso(now)
    remote_url = gh.remote_url.strip()
    branch = (gh.branch or "live-data").strip()
    dashboard_url = gh.dashboard_url.strip()
    timeout = max(5, int(gh.timeout_seconds or 30))

    try:
        snapshot_relpath = _validate_snapshot_relpath(gh.snapshot_path or "snapshot.json")
    except ValueError as exc:
        res = GitHubSyncResult(
            ok=False,
            synced_at=synced_at,
            source=source,
            remote_url=remote_url,
            branch=branch,
            snapshot_path=gh.snapshot_path,
            dashboard_url=dashboard_url,
            dry_run=dry_run,
            error=str(exc),
        )
        if not dry_run:
            save_github_sync_state(config.github_sync_state_path, res)
        return res

    snapshot = build_public_snapshot(config, source=source, now=now)
    serialized = json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n"
    payload_bytes = len(serialized.encode("utf-8"))

    scan_section = snapshot["scan"]
    inv_section = snapshot["inventory"]
    vacant_count = int(scan_section.get("vacant_count", 0))
    total_scanned = int(scan_section.get("total_scanned", 0))
    sellable_count = len(snapshot.get("sellable_matches", []))
    inv_total = int(inv_section.get("total_items", 0))

    def _make_result(*, ok: bool, commit_sha: str = "", error: str = "") -> GitHubSyncResult:
        return GitHubSyncResult(
            ok=ok,
            synced_at=synced_at,
            source=source,
            remote_url=remote_url,
            branch=branch,
            snapshot_path=snapshot_relpath,
            dashboard_url=dashboard_url,
            commit_sha=commit_sha,
            payload_bytes=payload_bytes,
            vacant_count=vacant_count,
            sellable_match_count=sellable_count,
            inventory_total_items=inv_total,
            total_scanned=total_scanned,
            dry_run=dry_run,
            error=error,
        )

    if dry_run:
        return _make_result(ok=True)

    if not remote_url:
        res = _make_result(ok=False, error="未配置 github_sync.remote_url（Git 仓库推送地址）")
        save_github_sync_state(config.github_sync_state_path, res)
        return res

    if not branch:
        res = _make_result(ok=False, error="未配置 github_sync.branch（数据同步分支名）")
        save_github_sync_state(config.github_sync_state_path, res)
        return res

    if not gh.keep_history and branch.lower() in PROTECTED_FORCE_BRANCHES:
        res = _make_result(
            ok=False,
            error=f"安全拦截：禁止对主分支 '{branch}' 执行单提交覆盖推送，请使用独立数据分支（如 live-data）",
        )
        save_github_sync_state(config.github_sync_state_path, res)
        return res

    runner = run_git or _default_run_git
    if run_git is None and shutil.which("git") is None:
        res = _make_result(ok=False, error="未找到 git 命令，请确认已安装 Git")
        save_github_sync_state(config.github_sync_state_path, res)
        return res

    config.ensure_runtime_dirs()
    lock_path = config.state_dir / ".github_sync.lock"
    env = _git_env()

    with _sync_lock(lock_path):
        try:
            with tempfile.TemporaryDirectory(prefix="mhxy_ghsync_") as tmp:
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

                _must_git(["config", "user.name", "MHXY Stall Monitor"], "config user.name")
                _must_git(
                    ["config", "user.email", "stall-monitor@users.noreply.github.com"],
                    "config user.email",
                )

                if gh.keep_history:
                    fetch_proc = runner(
                        ["fetch", "--depth", "1", remote_url, f"refs/heads/{branch}"],
                        repo_dir,
                        env,
                        timeout,
                    )
                    if fetch_proc.returncode == 0:
                        _must_git(["reset", "--soft", "FETCH_HEAD"], "reset")

                target_file = repo_dir / snapshot_relpath
                target_file.parent.mkdir(parents=True, exist_ok=True)
                target_file.write_text(serialized, encoding="utf-8")

                readme_path = repo_dir / "README.md"
                readme_path.write_text(
                    "# MHXY Live Data Branch\n\n"
                    "This orphan branch stores the latest sanitized stall-monitor & 5-account inventory snapshot "
                    f"(`{snapshot_relpath}`) synced from the local desktop client for the GitHub Pages live dashboard.\n",
                    encoding="utf-8",
                )

                _must_git(["add", snapshot_relpath, "README.md"], "add")

                # When keep_history=True and content didn't change, still allow clean commit or skip
                status_proc = _must_git(["status", "--porcelain"], "status")
                if status_proc.stdout.strip():
                    commit_msg = (
                        f"chore(live-data): sync {source} {synced_at} "
                        f"({vacant_count}空位/{sellable_count}可出货/{inv_total}库存)"
                    )
                    _must_git(["commit", "-m", commit_msg], "commit")

                sha_proc = _must_git(["rev-parse", "--short", "HEAD"], "rev-parse")
                commit_sha = sha_proc.stdout.strip()

                push_args = ["push"]
                if not gh.keep_history:
                    push_args.append("--force")
                push_args.extend([remote_url, f"HEAD:refs/heads/{branch}"])
                _must_git(push_args, "push")

                res = _make_result(ok=True, commit_sha=commit_sha)
                save_github_sync_state(config.github_sync_state_path, res)
                logger.info(
                    "GitHub sync ok: branch=%s sha=%s bytes=%d (%d空位/%d可出货/%d库存)",
                    branch,
                    commit_sha,
                    payload_bytes,
                    vacant_count,
                    sellable_count,
                    inv_total,
                )
                return res
        except subprocess.TimeoutExpired:
            res = _make_result(ok=False, error=f"推送 GitHub 超时（>{timeout}s），请检查网络或 SSH 连接")
            save_github_sync_state(config.github_sync_state_path, res)
            logger.warning("GitHub sync timed out after %ds", timeout)
            return res
        except Exception as exc:
            res = _make_result(ok=False, error=str(exc))
            save_github_sync_state(config.github_sync_state_path, res)
            logger.warning("GitHub sync failed: %s", exc)
            return res
