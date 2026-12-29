"""Unit & local bare-repo integration tests for GitHub live-data sync and Bark dashboard URL."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

_TOOLS_ROOT = Path(__file__).resolve().parents[1]
_SRC_DIR = str(_TOOLS_ROOT / "src")
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

from stall_monitor.config import GitHubSyncConfig, MonitorConfig, NotificationsConfig, load_config
from stall_monitor.github_sync import (
    build_public_snapshot,
    load_github_sync_state,
    migrate_inventory_to_cloud,
    pull_cloud_inventory,
    sync_to_github,
)
from stall_monitor.inventory import CustomTemplateStore, InventoryStore
from stall_monitor.notifier import build_notifier


class _FakeHTTPResponse:
    def __init__(self, status: int, body: dict) -> None:
        self.status = status
        self._raw = json.dumps(body).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> "_FakeHTTPResponse":
        return self

    def __exit__(self, *args) -> None:
        return None


def _seed_sample_state(base_dir: Path) -> MonitorConfig:
    cfg = MonitorConfig(
        base_dir=base_dir,
        github_sync=GitHubSyncConfig(
            enabled=True,
            remote_url="",
            branch="live-data",
            snapshot_path="snapshot.json",
            dashboard_url="https://artxom.github.io/MHXY/",
            auto_sync_after_scan=True,
            auto_sync_on_inventory_change=True,
            keep_history=False,
        ),
    )
    cfg.ensure_runtime_dirs()

    latest_payload = {
        "status": "ok",
        "started_at": "2026-12-29T08:30:00",
        "finished_at": "2026-12-29T08:34:15",
        "duration_seconds": 255.12,
        "total_scanned": 2,
        "vacant_count": 1,
        "new_vacant_count": 1,
        "continued_vacant_count": 0,
        "skipped_items": ["固法"],
        "vacancies": [
            {
                "category": "法宝",
                "category_display": "法宝精华",
                "item_name": "飞剑·精华",
                "is_vacant": True,
                "occupied_slots": 6,
                "empty_slots": 2,
                "page_current": 1,
                "page_total": 1,
                "pagination_text": "1/1",
                "prices": [12695, 13560],
                "min_price": 12695,
                "max_price": 13560,
                "stack_counts": [6, 2],
                "slots": [{"slot_index": 0, "std_rgb": 40.1, "std_luma": 34.2}],
                "status_tag": "[新增]",
            }
        ],
        "all_results": [
            {
                "category": "法宝",
                "category_display": "法宝精华",
                "item_name": "飞剑·精华",
                "is_vacant": True,
                "occupied_slots": 6,
                "empty_slots": 2,
                "page_current": 1,
                "page_total": 1,
                "pagination_text": "1/1",
                "prices": [12695, 13560],
                "min_price": 12695,
                "max_price": 13560,
                "stack_counts": [6, 2],
                "slots": [{"slot_index": 0, "std_rgb": 40.1, "std_luma": 34.2}],
            },
            {
                "category": "低级兽诀",
                "category_display": "低级兽诀",
                "item_name": "魔之心",
                "is_vacant": False,
                "occupied_slots": 8,
                "empty_slots": 0,
                "page_current": 1,
                "page_total": 4,
                "pagination_text": "1/4",
                "prices": [4200, 4500],
                "min_price": 4200,
                "max_price": 4500,
                "stack_counts": [],
                "slots": [{"slot_index": 0, "std_rgb": 55.0, "std_luma": 44.0}],
            },
        ],
        "notifications": [
            {"channel": "bark", "ok": True, "detail": "SECRET_DEBUG_SHOULD_NOT_LEAK"}
        ],
    }
    cfg.latest_state_path.write_text(
        json.dumps(latest_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    store = InventoryStore(cfg.inventory_state_path)
    store.apply_items(
        2,
        "replace_slot",
        [
            {"category": "法宝", "item_name": "飞剑·精华", "quantity": 3},
            {"category": "低级兽诀", "item_name": "魔之心", "quantity": 2},
        ],
    )
    return cfg


class TestGitHubSync(unittest.TestCase):
    def test_build_public_snapshot_sanitizes_and_computes_sellable_matches(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = _seed_sample_state(Path(tmp))
            snap = build_public_snapshot(
                cfg,
                source="inventory_update",
                now=datetime(2026, 12, 29, 9, 0, 0, tzinfo=timezone.utc),
            )

            raw_json = json.dumps(snap, ensure_ascii=False)
            self.assertNotIn("std_rgb", raw_json)
            self.assertNotIn("std_luma", raw_json)
            self.assertNotIn("SECRET_DEBUG_SHOULD_NOT_LEAK", raw_json)
            self.assertEqual(snap["schema_version"], 1)
            self.assertEqual(snap["sync_source"], "inventory_update")
            self.assertEqual(snap["dashboard_url"], "https://artxom.github.io/MHXY/")

            scan = snap["scan"]
            self.assertEqual(scan["status"], "ok")
            self.assertEqual(scan["vacant_count"], 1)
            self.assertEqual(len(scan["all_results"]), 2)
            self.assertTrue(scan["all_results"][0]["is_new"])
            self.assertFalse(scan["all_results"][1]["is_new"])

            matches = snap["sellable_matches"]
            self.assertEqual(len(matches), 1)
            self.assertEqual(matches[0]["item_name"], "飞剑·精华")
            self.assertEqual(matches[0]["total_owned"], 3)
            self.assertEqual(matches[0]["holders"][0]["slot"], 2)
            self.assertEqual(snap["inventory"]["total_items"], 5)

    def test_refuses_force_push_to_main_branch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = _seed_sample_state(Path(tmp))
            cfg.github_sync.remote_url = "git@github.com:artxom/MHXY.git"
            cfg.github_sync.branch = "main"
            cfg.github_sync.keep_history = False

            res = sync_to_github(cfg, source="manual")
            self.assertFalse(res.ok)
            self.assertIn("安全拦截", res.error)

    def test_push_orphan_single_commit_to_bare_repo(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bare_repo = root / "remote.git"
            subprocess.run(["git", "init", "--bare", str(bare_repo)], check=True, capture_output=True)

            cfg = _seed_sample_state(root / "app")
            cfg.github_sync.remote_url = str(bare_repo)
            cfg.github_sync.branch = "live-data"
            cfg.github_sync.keep_history = False

            res1 = sync_to_github(
                cfg,
                source="scan_once",
                now=datetime(2026, 12, 29, 9, 0, 0, tzinfo=timezone.utc),
            )
            self.assertTrue(res1.ok, res1.error)
            self.assertTrue(res1.commit_sha)
            self.assertEqual(res1.sellable_match_count, 1)

            # Mutate inventory and sync again -> single commit overwritten cleanly
            InventoryStore(cfg.inventory_state_path).adjust_item(2, "法宝", "飞剑·精华", delta=-1)
            res2 = sync_to_github(
                cfg,
                source="inventory_update",
                now=datetime(2026, 12, 29, 9, 5, 0, tzinfo=timezone.utc),
            )
            self.assertTrue(res2.ok, res2.error)
            self.assertNotEqual(res1.commit_sha, res2.commit_sha)

            # Verify bare repo has exactly 1 commit on live-data (no history bloat)
            cnt = subprocess.run(
                ["git", "--git-dir", str(bare_repo), "rev-list", "--count", "refs/heads/live-data"],
                check=True,
                capture_output=True,
                text=True,
            ).stdout.strip()
            self.assertEqual(cnt, "1")

            # Verify pushed snapshot.json has updated quantity = 2
            blob = subprocess.run(
                ["git", "--git-dir", str(bare_repo), "show", "refs/heads/live-data:snapshot.json"],
                check=True,
                capture_output=True,
                text=True,
            ).stdout
            pushed = json.loads(blob)
            self.assertEqual(pushed["sellable_matches"][0]["total_owned"], 2)

            # Verify local state persisted
            saved_state = load_github_sync_state(cfg.github_sync_state_path)
            self.assertIsNotNone(saved_state)
            assert saved_state is not None
            self.assertTrue(saved_state["ok"])
            self.assertEqual(saved_state["commit_sha"], res2.commit_sha)

    def test_push_keep_history_appends_commits(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bare_repo = root / "remote.git"
            subprocess.run(["git", "init", "--bare", str(bare_repo)], check=True, capture_output=True)

            cfg = _seed_sample_state(root / "app")
            cfg.github_sync.remote_url = str(bare_repo)
            cfg.github_sync.branch = "live-data"
            cfg.github_sync.keep_history = True

            res1 = sync_to_github(cfg, source="scan_once", now=datetime(2026, 12, 29, 9, 0, 0, tzinfo=timezone.utc))
            self.assertTrue(res1.ok, res1.error)
            res2 = sync_to_github(cfg, source="manual", now=datetime(2026, 12, 29, 9, 1, 0, tzinfo=timezone.utc))
            self.assertTrue(res2.ok, res2.error)

            cnt = subprocess.run(
                ["git", "--git-dir", str(bare_repo), "rev-list", "--count", "refs/heads/live-data"],
                check=True,
                capture_output=True,
                text=True,
            ).stdout.strip()
            self.assertEqual(cnt, "2")

    def test_config_loading_and_bark_dashboard_url_attachment(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg_path = Path(tmp) / "config.json"
            cfg_path.write_text(
                json.dumps(
                    {
                        "notifications": {
                            "macos": {"enabled": False},
                            "bark": {
                                "enabled": True,
                                "server_url": "https://api.day.app",
                                "device_key": "TestKey999",
                                "attach_dashboard_url": True,
                            },
                        },
                        "github_sync": {
                            "enabled": True,
                            "remote_url": "git@github.com:artxom/MHXY.git",
                            "branch": "live-data",
                            "dashboard_url": "https://artxom.github.io/MHXY/",
                        },
                    }
                ),
                encoding="utf-8",
            )
            cfg = load_config(cfg_path, base_dir=tmp)
            self.assertTrue(cfg.github_sync.enabled)
            self.assertEqual(cfg.github_sync.dashboard_url, "https://artxom.github.io/MHXY/")

            captured_payloads: list[dict] = []

            def _fake_open(req, timeout=12, context=None):
                captured_payloads.append(json.loads(req.data.decode("utf-8")))
                return _FakeHTTPResponse(200, {"code": 200, "message": "success"})

            notifier = build_notifier(cfg)
            with patch("urllib.request.urlopen", side_effect=_fake_open):
                results = notifier.send("空位提醒", "飞剑·精华 空2位")

            self.assertTrue(results[0].ok)
            self.assertEqual(captured_payloads[0].get("url"), "https://artxom.github.io/MHXY/")

            # Disable attach_dashboard_url -> no url attached
            cfg.notifications.bark["attach_dashboard_url"] = False
            captured_payloads.clear()
            notifier2 = build_notifier(cfg)
            with patch("urllib.request.urlopen", side_effect=_fake_open):
                notifier2.send("空位提醒", "无链接")
            self.assertNotIn("url", captured_payloads[0])

            # Explicit bark.url overrides dashboard_url
            cfg.notifications.bark["url"] = "https://custom.example.com/mhxy"
            captured_payloads.clear()
            notifier3 = build_notifier(cfg)
            with patch("urllib.request.urlopen", side_effect=_fake_open):
                notifier3.send("空位提醒", "自定义链接")
            self.assertEqual(captured_payloads[0].get("url"), "https://custom.example.com/mhxy")

    def test_migrate_and_pull_cloud_inventory_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bare_repo = root / "remote.git"
            subprocess.run(["git", "init", "--bare", str(bare_repo)], check=True, capture_output=True)

            cfg = _seed_sample_state(root / "mac_app")
            cfg.github_sync.remote_url = str(bare_repo)
            cfg.github_sync.inventory_branch = "inventory-data"

            # Seed one local custom template PNG
            fake_png = root / "sample.png"
            fake_png.write_bytes(b"\x89PNG\r\n\x1a\nFAKE_TEMPLATE_BYTES")
            CustomTemplateStore(cfg.custom_templates_dir).learn_template("法宝", "风袋·精华", fake_png)

            # Pull before branch exists -> must report not_initialized and preserve local inventory!
            pre_pull = pull_cloud_inventory(cfg)
            self.assertFalse(pre_pull.ok)
            self.assertTrue(pre_pull.not_initialized)
            self.assertEqual(InventoryStore(cfg.inventory_state_path).load()["accounts"]["2"]["items"]["法宝"]["飞剑·精华"], 3)

            # Dry-run migration reports accurate counts
            dry = migrate_inventory_to_cloud(cfg, dry_run=True)
            self.assertTrue(dry.ok)
            self.assertEqual(dry.inventory_total_items, 5)
            self.assertEqual(dry.templates_migrated, 1)

            # Real migration pushes inventory.json + custom_templates/manifest.json to inventory-data
            mig = migrate_inventory_to_cloud(cfg, dry_run=False)
            self.assertTrue(mig.ok, mig.error)
            self.assertEqual(mig.inventory_total_items, 5)
            self.assertEqual(mig.templates_migrated, 1)
            self.assertTrue(mig.commit_sha)

            # Pull into a fresh Mac state dir -> recovers all 5 items cleanly from git branch
            cfg2 = MonitorConfig(
                base_dir=root / "mac_app_2",
                github_sync=GitHubSyncConfig(
                    enabled=True,
                    remote_url=str(bare_repo),
                    inventory_branch="inventory-data",
                ),
            )
            cfg2.ensure_runtime_dirs()
            pull_res = pull_cloud_inventory(cfg2)
            self.assertTrue(pull_res.ok, pull_res.error)
            self.assertEqual(pull_res.channel, "git_branch")
            self.assertEqual(pull_res.inventory_total_items, 5)
            restored = InventoryStore(cfg2.inventory_state_path).load()
            self.assertEqual(restored["accounts"]["2"]["items"]["法宝"]["飞剑·精华"], 3)
            self.assertEqual(restored["accounts"]["2"]["items"]["低级兽诀"]["魔之心"], 2)

            # Bridge Worker HTTP pull overrides local inventory cleanly
            cfg2.github_sync.bridge_url = "https://mhxy-api.example.com"
            worker_payload = {
                "ok": True,
                "initialized": True,
                "inventory": {
                    "version": 1,
                    "updated_at": "2026-12-29T12:00:00Z",
                    "accounts": {
                        "1": {
                            "items": {
                                "低级兽诀": {"偷袭": 4},
                                "低级内丹": {},
                                "法宝": {},
                            }
                        }
                    },
                },
            }
            with patch(
                "urllib.request.urlopen",
                return_value=_FakeHTTPResponse(200, worker_payload),
            ):
                worker_pull = pull_cloud_inventory(cfg2)
            self.assertTrue(worker_pull.ok, worker_pull.error)
            self.assertEqual(worker_pull.channel, "bridge_worker")
            self.assertEqual(worker_pull.inventory_total_items, 4)
            updated_local = InventoryStore(cfg2.inventory_state_path).load()
            self.assertEqual(updated_local["accounts"]["1"]["items"]["低级兽诀"]["偷袭"], 4)


if __name__ == "__main__":
    unittest.main()
