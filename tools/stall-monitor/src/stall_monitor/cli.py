"""Command-line interface for `stall-monitor`."""

from __future__ import annotations

import argparse
from datetime import datetime
import json
import logging
from pathlib import Path
import platform
import signal
import sys
import tempfile
import time
from typing import Any, Sequence

from . import __version__
from .catalog import resolve_target_items, total_canonical_items
from .cbg_gold_launchd import (
    install_cbg_gold_launchd,
    status_cbg_gold_launchd,
    uninstall_cbg_gold_launchd,
)
from .cbg_gold_runner import get_cbg_gold_status, reevaluate_cbg_gold, run_cbg_gold_scan
from .cbg_gold_sync import sync_cbg_gold_to_github
from .config import MonitorConfig, load_config
from .detector import StallDetector
from .github_sync import (
    migrate_inventory_to_cloud,
    pull_cloud_inventory,
    sync_to_github,
)
from .helper_client import HelperClient, ensure_helper_built
from .inventory import CustomTemplateStore, InventoryStore, get_catalog_payload
from .inventory_parser import InventoryScreenshotParser
from .launchd import install_launchd, status_launchd, uninstall_launchd
from .notifier import build_notifier
from .scanner import StallScanner


def _setup_logging(verbose: bool) -> None:
    level = logging.DEBUG if verbose else logging.INFO
    logging.basicConfig(
        level=level,
        format="%(asctime)s [%(levelname)s] %(message)s",
        datefmt="%H:%M:%S",
        stream=sys.stderr,
    )


def _split_csv(values: Sequence[str] | None) -> list[str] | None:
    if not values:
        return None
    out: list[str] = []
    for raw in values:
        for part in str(raw).split(","):
            s = part.strip()
            if s:
                out.append(s)
    return out or None


def _cmd_doctor(args: argparse.Namespace, config: MonitorConfig) -> int:
    report: dict[str, Any] = {
        "version": __version__,
        "python": platform.python_version(),
        "platform": platform.platform(),
        "config_path": str(config.config_path) if config.config_path else "(default built-in)",
        "catalog_total_items": total_canonical_items(),
        "enabled_categories": config.scan.enabled_categories,
        "enabled_channels": config.notifications.enabled_channel_names(),
        "helper": {},
        "permissions": {},
        "window": {},
        "screen": {},
    }

    ok_overall = True
    try:
        if args.no_build:
            binary = config.helper_binary
            if not binary.exists():
                raise FileNotFoundError(f"Helper binary not found: {binary}")
        else:
            binary = ensure_helper_built(
                config.base_dir,
                helper_binary=config.helper_binary,
                helper_source=config.helper_source,
                build_script=config.build_script,
            )
        report["helper"]["binary"] = str(binary)
        with HelperClient(binary) as helper:
            ping = helper.ping()
            report["helper"]["ping"] = ping
            session = helper.session_state()
            report["permissions"] = {
                "screen_recording": bool(session.get("screen_recording")),
                "accessibility": bool(session.get("accessibility")),
                "screen_locked": bool(session.get("screen_locked")),
                "frontmost_app": session.get("frontmost_name"),
            }
            if not report["permissions"]["screen_recording"] or not report["permissions"]["accessibility"]:
                ok_overall = False

            win = helper.find_window(
                bundle_id=config.window.bundle_id,
                owner_fallback=config.window.owner_fallback,
            )
            report["window"] = win

            if win.get("found") and win.get("is_onscreen") and report["permissions"]["screen_recording"]:
                detector = StallDetector(helper, config.scan)
                with tempfile.TemporaryDirectory(prefix="mhxy_doctor_") as tmpdir:
                    shot = Path(tmpdir) / "doctor.png"
                    cap = helper.capture(int(win["window_id"]), shot)
                    diag = detector.diagnose_screen(shot)
                    report["screen"] = {
                        "capture_size": f"{cap.get('width')}x{cap.get('height')}",
                        "state": diag.state.value,
                        "is_benfu": diag.is_benfu,
                        "benfu_blue_delta": round(diag.benfu_blue_delta, 1)
                        if diag.benfu_blue_delta is not None
                        else None,
                        "is_buy_tab": diag.is_buy_tab,
                        "sub_overlay_open": diag.sub_overlay_open,
                        "sub_overlay_category": diag.sub_overlay_category,
                        "pagination": diag.pagination_raw,
                        "anchors": diag.anchors_found,
                        "close_buttons_found": diag.close_buttons_found,
                        "dismiss_targets": [
                            {
                                "kind": t.kind,
                                "label": t.label,
                                "x": round(t.norm_x, 4),
                                "y": round(t.norm_y, 4),
                            }
                            for t in diag.dismiss_targets
                        ],
                        "unsafe_reason": diag.unsafe_reason,
                        "text_preview": diag.screen_text_preview,
                    }
    except Exception as exc:
        ok_overall = False
        report["error"] = str(exc)

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(f"=== MHXY Stall Monitor Doctor v{__version__} ===")
        print(f"Python       : {report['python']} ({report['platform']})")
        print(f"Config       : {report['config_path']}")
        print(f"Catalog      : {report['catalog_total_items']} items ({', '.join(report['enabled_categories'])})")
        print(f"Channels     : {', '.join(report['enabled_channels']) or '(none)'}")
        if "error" in report:
            print(f"[ERROR]      : {report['error']}")
        else:
            print(f"Helper       : {report['helper'].get('binary')} (version={report['helper'].get('ping', {}).get('version')})")
            perms = report["permissions"]
            print(
                f"Permissions  : ScreenRecording={'OK' if perms.get('screen_recording') else 'MISSING'} | "
                f"Accessibility={'OK' if perms.get('accessibility') else 'MISSING'} | "
                f"Locked={perms.get('screen_locked')}"
            )
            win = report["window"]
            if win.get("found"):
                b = win.get("bounds", {})
                print(
                    f"MHXY Window  : FOUND pid={win.get('pid')} wid={win.get('window_id')} "
                    f"bounds=({b.get('x')},{b.get('y')},{b.get('w')}x{b.get('h')}) "
                    f"onscreen={win.get('is_onscreen')} scale={win.get('scale')}"
                )
            else:
                print("MHXY Window  : NOT RUNNING (未检测到《梦幻西游》客户端)")
            scr = report["screen"]
            if scr:
                print(
                    f"Screen State : {scr.get('state')} ({scr.get('capture_size')}, "
                    f"benfu={scr.get('is_benfu')}, delta={scr.get('benfu_blue_delta')}, "
                    f"sub_open={scr.get('sub_overlay_open')}, pag={scr.get('pagination') or '-'}, "
                    f"close_btns={scr.get('close_buttons_found', 0)})"
                )
                if scr.get("unsafe_reason"):
                    print(f"Safety Notice: {scr.get('unsafe_reason')}")
                elif scr.get("dismiss_targets"):
                    labels = [t.get("label", "") for t in scr.get("dismiss_targets", [])[:3]]
                    print(f"Dismiss Plan : {', '.join(labels)}")
                if scr.get("text_preview"):
                    print(f"Screen Text  : {' / '.join(scr.get('text_preview', [])[:6])}")
    return 0 if ok_overall else 1


def _cmd_test_notify(args: argparse.Namespace, config: MonitorConfig) -> int:
    helper: HelperClient | None = None
    try:
        if config.helper_binary.exists():
            helper = HelperClient(config.helper_binary)
            helper.start()
    except Exception:
        helper = None

    try:
        notifier = build_notifier(config, helper=helper)
        now_str = datetime.now().strftime("%m-%d %H:%M:%S")
        title = args.title or f"{config.notifications.title_prefix}（测试通知）"
        body = args.body or (
            f"[{now_str}] 这是一条测试推送，表示通知通道配置正常。\n\n"
            "【低级兽诀】(示例)\n"
            "[新增] 迟钝 | 4/8 (空4位) | 4,365~6,060"
        )
        only = _split_csv(args.channel) if args.channel else None
        results = notifier.send(
            title,
            body,
            subtitle=f"测试时间 {now_str}",
            event="test_notify",
            only_channels=only,
        )
    finally:
        if helper is not None:
            helper.close()

    if args.json:
        print(json.dumps([r.to_dict() for r in results], ensure_ascii=False, indent=2))
    else:
        if not results:
            print("未启用任何通知渠道，请检查 config.json 或传入 --channel。")
            return 1
        for r in results:
            status_tag = "OK" if r.ok else "FAIL"
            msg = r.detail if r.ok else r.error
            print(f"[{status_tag}] {r.channel}: {msg}")

    return 0 if results and all(r.ok for r in results) else 1


def _cmd_scan_once(args: argparse.Namespace, config: MonitorConfig) -> int:
    cats = _split_csv(args.categories)
    items = _split_csv(args.items)

    if args.dry_run:
        target_map = resolve_target_items(
            enabled_categories=cats if cats is not None else config.scan.enabled_categories,
            include_items=items if items is not None else config.scan.include_items,
            exclude_items=config.scan.exclude_items,
        )
        if not args.json:
            total = sum(len(v) for v in target_map.values())
            print(f"[DRY-RUN] Planned targets: {total} items across {list(target_map.keys())}")

    scanner = StallScanner(config)
    outcome = scanner.run_scan(
        categories=cats,
        items=items,
        max_items_per_category=args.max_items,
        max_total_items=args.max_total_items,
        dry_run=args.dry_run,
        no_notify=args.no_notify,
        no_sync=bool(getattr(args, "no_sync", False)),
        debug_dir=args.debug_dir,
    )

    if args.json:
        print(json.dumps(outcome.to_dict(), ensure_ascii=False, indent=2))
    else:
        if outcome.status == "skipped_locked":
            print("屏幕已锁定，跳过本轮扫描。")
            return 0
        if outcome.status == "dry_run":
            state_str = outcome.screen_diagnosis.state.value if outcome.screen_diagnosis else "unknown"
            print(f"[DRY-RUN] 当前窗口状态: {state_str}（未执行任何点击操作）")
            return 0
        if outcome.status == "error":
            print(f"[ERROR:{outcome.error_code}] {outcome.error_message}")
            return 1

        print(
            f"扫描完成：{len(outcome.results)} 项，耗时 {outcome.duration_seconds:.1f}s，"
            f"发现空位 {len(outcome.vacancies)} 项。"
        )
        if outcome.alert and outcome.vacancies:
            print(outcome.alert.body)
        if outcome.notification_results:
            for nr in outcome.notification_results:
                tag = "OK" if nr.ok else "FAIL"
                print(f"通知 [{tag}] {nr.channel}: {nr.detail or nr.error}")
        if outcome.state_file:
            print(f"状态已保存: {outcome.state_file}")
        if outcome.github_sync:
            gh_tag = "OK" if outcome.github_sync.get("ok") else "FAIL"
            gh_detail = (
                f"branch={outcome.github_sync.get('branch')} sha={outcome.github_sync.get('commit_sha')}"
                if outcome.github_sync.get("ok")
                else outcome.github_sync.get("error", "")
            )
            print(f"GitHub 同步 [{gh_tag}]: {gh_detail}")

    return 0 if outcome.status in ("ok", "dry_run", "skipped_locked") else 1


def _cmd_daemon(args: argparse.Namespace, config: MonitorConfig) -> int:
    interval = int(args.interval if args.interval is not None else config.scan.interval_seconds)
    if interval < 30:
        print("interval must be >= 30 seconds", file=sys.stderr)
        return 2

    stop_flag = {"stop": False}

    def _handle_signal(signum: int, _frame: Any) -> None:
        logging.getLogger(__name__).info("Received signal %d; stopping daemon after current step...", signum)
        stop_flag["stop"] = True

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    cats = _split_csv(args.categories)
    items = _split_csv(args.items)
    scanner = StallScanner(config)
    print(f"Stall monitor daemon started (interval={interval}s). Press Ctrl+C to stop.")

    while not stop_flag["stop"]:
        outcome = scanner.run_scan(
            categories=cats,
            items=items,
            max_items_per_category=args.max_items,
            max_total_items=args.max_total_items,
            dry_run=False,
            no_notify=args.no_notify,
            debug_dir=args.debug_dir,
        )
        print(
            f"[{outcome.finished_at}] status={outcome.status} scanned={len(outcome.results)} "
            f"vacancies={len(outcome.vacancies)} duration={outcome.duration_seconds:.1f}s",
            flush=True,
        )
        if stop_flag["stop"]:
            break
        sleep_until = time.monotonic() + interval
        while not stop_flag["stop"] and time.monotonic() < sleep_until:
            time.sleep(min(1.0, max(0.1, sleep_until - time.monotonic())))

    print("Stall monitor daemon stopped cleanly.")
    return 0


def _cmd_launchd(args: argparse.Namespace, config: MonitorConfig) -> int:
    action = args.launchd_action
    if action == "install":
        info = install_launchd(
            config,
            interval_seconds=args.interval,
            run_at_load=args.run_at_load,
        )
    elif action == "uninstall":
        info = uninstall_launchd()
    elif action == "status":
        info = status_launchd()
    else:
        print(f"Unknown launchd action: {action}", file=sys.stderr)
        return 2

    print(json.dumps(info, ensure_ascii=False, indent=2))
    return 0


def _cmd_sync_github(args: argparse.Namespace, config: MonitorConfig) -> int:
    result = sync_to_github(
        config,
        source=args.source,
        dry_run=bool(args.dry_run),
    )
    if args.json:
        print(json.dumps(result.to_dict(), ensure_ascii=False, indent=2))
    else:
        if result.ok:
            prefix = "[DRY-RUN] " if result.dry_run else ""
            print(
                f"{prefix}GitHub 同步成功: {result.branch} ({result.commit_sha or 'dry-run'}) · "
                f"{result.payload_bytes} bytes · {result.vacant_count} 空位 / "
                f"{result.sellable_match_count} 可出货 / {result.inventory_total_items} 库存"
            )
            if result.dashboard_url:
                print(f"在线看板: {result.dashboard_url}")
        else:
            print(f"[ERROR] GitHub 同步失败: {result.error}", file=sys.stderr)
    return 0 if result.ok else 1


def _cmd_inventory(args: argparse.Namespace, config: MonitorConfig) -> int:
    action = args.inventory_action
    store = InventoryStore(config.inventory_state_path)

    try:
        if action == "get":
            payload = store.get_response_payload()
        elif action == "catalog":
            payload = get_catalog_payload()
        elif action == "parse":
            parser = InventoryScreenshotParser(config)
            payload = parser.parse(
                args.image,
                category_hint=args.category,
                include_bag=bool(args.include_bag),
                include_thumbnails=not bool(args.no_thumbnails),
            )
        elif action == "apply":
            items_path = Path(args.items_json).expanduser().resolve()
            if not items_path.exists():
                raise FileNotFoundError(f"Items JSON file not found: {items_path}")
            raw_data = json.loads(items_path.read_text(encoding="utf-8"))
            category_override = args.category
            if isinstance(raw_data, list):
                items_list = raw_data
            elif isinstance(raw_data, dict) and isinstance(raw_data.get("items"), list):
                items_list = raw_data["items"]
                if not category_override and raw_data.get("category"):
                    category_override = str(raw_data["category"])
            else:
                raise ValueError("items-json must contain a JSON array or an object with an 'items' array")
            updated = store.apply_items(
                args.slot,
                args.mode,
                items_list,
                category=category_override,
            )
            payload = store.format_response(updated)
            if (
                not bool(getattr(args, "no_sync", False))
                and config.github_sync.enabled
                and config.github_sync.auto_sync_on_inventory_change
            ):
                payload["github_sync"] = sync_to_github(config, source="inventory_update").to_dict()
        elif action == "adjust":
            updated = store.adjust_item(
                args.slot,
                args.category,
                args.item,
                delta=args.delta,
                quantity=args.quantity,
            )
            payload = store.format_response(updated)
            if (
                not bool(getattr(args, "no_sync", False))
                and config.github_sync.enabled
                and config.github_sync.auto_sync_on_inventory_change
            ):
                payload["github_sync"] = sync_to_github(config, source="inventory_update").to_dict()
        elif action == "clear":
            updated = store.clear(args.slot, category=args.category)
            payload = store.format_response(updated)
            if (
                not bool(getattr(args, "no_sync", False))
                and config.github_sync.enabled
                and config.github_sync.auto_sync_on_inventory_change
            ):
                payload["github_sync"] = sync_to_github(config, source="inventory_update").to_dict()
        elif action == "learn-template":
            tmpl_store = CustomTemplateStore(config.custom_templates_dir)
            payload = tmpl_store.learn_template(args.category, args.item, args.image)
        else:
            raise ValueError(f"Unknown inventory action: {action}")
    except Exception as exc:
        err_payload = {"ok": False, "error": str(exc)}
        print(json.dumps(err_payload, ensure_ascii=False, indent=2))
        return 1

    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def _cmd_cbg_gold(args: argparse.Namespace, config: MonitorConfig) -> int:
    action = args.cbg_gold_action
    as_json = bool(getattr(args, "json", False))

    try:
        if action == "scan":
            is_scheduled = bool(getattr(args, "scheduled", False))
            force_scan = bool(getattr(args, "force", False)) or not is_scheduled
            outcome = run_cbg_gold_scan(
                config,
                dry_run=bool(args.dry_run),
                no_notify=bool(args.no_notify),
                no_sync=bool(args.no_sync),
                force=force_scan,
                sync_source="scheduled" if is_scheduled else "manual",
            )
            if as_json:
                print(json.dumps(outcome, ensure_ascii=False, indent=2))
            else:
                st = outcome.get("status")
                if st == "dry_run":
                    srv = outcome.get("server") or {}
                    sess = outcome.get("session_status") or {}
                    print(
                        f"[DRY-RUN] 区服 {srv.get('area_name')}·{srv.get('server_name')} "
                        f"(server_id={srv.get('server_id')}) | 会话={sess.get('status')} | "
                        f"计划通道={len(outcome.get('planned_channels') or [])}"
                    )
                elif st == "skipped_quiet_hours":
                    print("当前处于静默时段，已跳过本轮藏宝阁金币号扫描（可加 --force 强制执行）。")
                elif outcome.get("ok"):
                    snap = outcome.get("snapshot") or {}
                    scan_info = snap.get("scan") or {}
                    listings = snap.get("listings") or []
                    print(
                        f"藏宝阁金币号扫描完成：保留 {len(listings)} 条，"
                        f"达标 {scan_info.get('qualified_count', 0)} 条，"
                        f"新增 {scan_info.get('new_count', 0)} 条，"
                        f"降价 {scan_info.get('price_drop_count', 0)} 条。"
                    )
                else:
                    print(
                        f"[{st}:{outcome.get('error_code')}] {outcome.get('error_message')}",
                        file=sys.stderr,
                    )
            return 0 if outcome.get("ok") else 1

        if action == "status":
            info = get_cbg_gold_status(config)
            if as_json:
                print(json.dumps(info, ensure_ascii=False, indent=2))
            else:
                cfg_d = info.get("config") or {}
                srv = cfg_d.get("server") or {}
                sess = info.get("session_status") or {}
                ld = info.get("launchd") or {}
                print(f"=== CBG Gold Monitor Status ===")
                print(f"区服     : {srv.get('area_name')}·{srv.get('server_name')} (server_id={srv.get('server_id')})")
                print(f"登录态   : {sess.get('status')} (cookies={sess.get('cookie_count', 0)})")
                print(f"本地快照 : {info.get('listing_count', 0)} 条 (generated_at={info.get('latest_generated_at') or '-'})")
                print(f"后台任务 : loaded={ld.get('loaded')} interval={ld.get('interval_seconds') or '-'}s")
            return 0

        if action == "sync":
            res = sync_cbg_gold_to_github(
                config,
                source=args.source,
                dry_run=bool(args.dry_run),
            )
            if as_json:
                print(json.dumps(res.to_dict(), ensure_ascii=False, indent=2))
            else:
                if res.ok:
                    prefix = "[DRY-RUN] " if res.dry_run else ""
                    print(
                        f"{prefix}CBG 金币号同步成功: {res.branch} ({res.commit_sha or 'dry-run'}) · "
                        f"{res.payload_bytes} bytes · {res.listing_count} 条 ({res.qualified_count} 达标)"
                    )
                else:
                    print(f"[ERROR] CBG 金币号同步失败: {res.error}", file=sys.stderr)
            return 0 if res.ok else 1

        if action == "reevaluate":
            res_dict = reevaluate_cbg_gold(config, no_sync=bool(args.no_sync))
            if as_json:
                print(json.dumps(res_dict, ensure_ascii=False, indent=2))
            else:
                if not res_dict.get("initialized"):
                    print(res_dict.get("message") or "尚未有本地扫描快照。")
                else:
                    snap = res_dict.get("snapshot") or {}
                    print(
                        f"本地重算完成：{len(snap.get('listings') or [])} 条，"
                        f"达标 {(snap.get('scan') or {}).get('qualified_count', 0)} 条。"
                    )
            return 0 if res_dict.get("ok") else 1

        if action == "install-launchd":
            info = install_cbg_gold_launchd(
                config,
                interval_seconds=args.interval,
                run_at_load=bool(getattr(args, "run_at_load", False)),
            )
            print(json.dumps(info, ensure_ascii=False, indent=2))
            return 0

        if action == "uninstall-launchd":
            info = uninstall_cbg_gold_launchd()
            print(json.dumps(info, ensure_ascii=False, indent=2))
            return 0

        if action == "launchd-status":
            info = status_cbg_gold_launchd()
            print(json.dumps(info, ensure_ascii=False, indent=2))
            return 0

        raise ValueError(f"Unknown cbg-gold action: {action}")
    except Exception as exc:
        if as_json:
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, indent=2))
        else:
            print(f"[ERROR] cbg-gold {action}: {exc}", file=sys.stderr)
        return 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="stall-monitor",
        description="梦幻西游手游 macOS 本服摆摊空位监控工具（低级兽诀 / 低级内丹 / 法宝精华）",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    parser.add_argument("-v", "--verbose", action="store_true", help="输出详细调试日志")
    parser.add_argument("--config", default=None, help="配置文件路径（默认 tools/stall-monitor/config.json）")

    sub = parser.add_subparsers(dest="command", required=True)

    # scan-once
    p_scan = sub.add_parser("scan-once", help="执行一次摆摊空位扫描")
    p_scan.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_scan.add_argument("--categories", action="append", help="仅扫描指定分类（逗号分隔，如 低级兽诀,法宝精华）")
    p_scan.add_argument("--items", action="append", help="仅扫描指定品名（逗号分隔，如 迟钝,愤恨,清心咒·精华）")
    p_scan.add_argument(
        "--max-items",
        type=int,
        default=None,
        help="每个分类最多扫描 N 个品名（用于快速验证，例如 --max-items 3）",
    )
    p_scan.add_argument(
        "--max-total-items",
        type=int,
        default=None,
        help="整轮全局最多扫描 N 个品名",
    )
    p_scan.add_argument("--dry-run", action="store_true", help="只读预检，不激活窗口也不点击")
    p_scan.add_argument("--no-notify", action="store_true", help="跳过发送通知（仍保存 state/latest.json）")
    p_scan.add_argument("--no-sync", action="store_true", help="跳过扫描完成后的 GitHub 自动同步")
    p_scan.add_argument("--debug-dir", default=None, help="保存扫描过程截图与 JSON 调试数据的目录")
    p_scan.add_argument("--json", action="store_true", help="以 JSON 格式输出扫描结果")

    # daemon
    p_daemon = sub.add_parser("daemon", help="前台常驻定时循环扫描（默认每 1800 秒）")
    p_daemon.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_daemon.add_argument("--interval", type=int, default=None, help="扫描间隔秒数（默认读取配置或 1800）")
    p_daemon.add_argument("--categories", action="append", help="仅扫描指定分类")
    p_daemon.add_argument("--items", action="append", help="仅扫描指定品名")
    p_daemon.add_argument("--max-items", type=int, default=None, help="每分类最多扫描 N 项")
    p_daemon.add_argument("--max-total-items", type=int, default=None, help="整轮全局最多扫描 N 项")
    p_daemon.add_argument("--no-notify", action="store_true", help="跳过发送通知")
    p_daemon.add_argument("--debug-dir", default=None, help="调试截图输出目录")

    # doctor
    p_doc = sub.add_parser("doctor", help="只读环境健康检查（权限、Swift Helper、游戏窗口与当前画面）")
    p_doc.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_doc.add_argument("--no-build", action="store_true", help="不自动编译缺失的 mhxy_helper")
    p_doc.add_argument("--json", action="store_true", help="以 JSON 格式输出诊断信息")

    # test-notify
    p_tn = sub.add_parser("test-notify", help="向已启用通知渠道发送测试消息")
    p_tn.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_tn.add_argument("--channel", action="append", help="仅测试指定渠道（如 macos,bark,pushplus）")
    p_tn.add_argument("--title", default=None, help="自定义测试标题")
    p_tn.add_argument("--body", default=None, help="自定义测试正文")
    p_tn.add_argument("--json", action="store_true", help="以 JSON 格式输出投递结果")

    # launchd
    p_ld = sub.add_parser("launchd", help="管理 macOS LaunchAgent 定时任务（默认每 30 分钟）")
    p_ld.add_argument("launchd_action", choices=["install", "uninstall", "status"])
    p_ld.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_ld.add_argument("--interval", type=int, default=None, help="StartInterval 秒数（默认 1800）")
    p_ld.add_argument("--run-at-load", action="store_true", help="安装/登录时立即触发一次")

    # sync-github
    p_sync = sub.add_parser("sync-github", help="将最新摆摊采集结果与五开库存脱敏同步到 GitHub 数据分支")
    p_sync.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_sync.add_argument(
        "--source",
        default="manual",
        choices=["manual", "scan_once", "inventory_update"],
        help="同步触发来源标记（默认 manual）",
    )
    p_sync.add_argument("--dry-run", action="store_true", help="仅构建并校检快照体积，不执行 git push")
    p_sync.add_argument("--json", action="store_true", help="以 JSON 格式输出同步结果")

    # pull-inventory
    p_pull = sub.add_parser("pull-inventory", help="从云端 inventory-data 分支或 Worker 拉取最新五开库存至本地缓存")
    p_pull.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_pull.add_argument("--json", action="store_true", help="以 JSON 格式输出拉取结果")

    # migrate-cloud-inventory
    p_mig = sub.add_parser(
        "migrate-cloud-inventory",
        help="一次性将 Mac 本地五开库存与自定义图标模板迁移至云端 inventory-data 分支",
    )
    p_mig.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_mig.add_argument("--no-templates", action="store_true", help="仅迁移库存 JSON，不迁移自定义图标模板")
    p_mig.add_argument("--dry-run", action="store_true", help="仅预览待迁移数量，不执行推送")
    p_mig.add_argument("--json", action="store_true", help="以 JSON 格式输出迁移结果")

    # inventory
    p_inv = sub.add_parser("inventory", help="五开仓库库存管理、截图解析与自定义图标模板学习")
    p_inv.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    inv_sub = p_inv.add_subparsers(dest="inventory_action", required=True)

    p_inv_get = inv_sub.add_parser("get", help="获取 5 个账号当前库存 JSON")
    p_inv_get.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_inv_get.add_argument("--json", action="store_true", help="以 JSON 格式输出（默认即为 JSON）")

    p_inv_cat = inv_sub.add_parser("catalog", help="获取 102 项标准摆摊物品目录与 5 个账号元数据")
    p_inv_cat.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_inv_cat.add_argument("--json", action="store_true", help="以 JSON 格式输出（默认即为 JSON）")

    p_inv_parse = inv_sub.add_parser("parse", help="解析仓库/包裹截图（支持全窗口截图与裁剪网格截图）")
    p_inv_parse.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_inv_parse.add_argument("--image", required=True, help="截图文件路径（PNG/JPG）")
    p_inv_parse.add_argument(
        "--category",
        default="auto",
        help="分类提示（auto | 低级兽诀 | 低级内丹 | 法宝 | 法宝精华，默认 auto）",
    )
    p_inv_parse.add_argument("--include-bag", action="store_true", help="同时解析右侧 5×5 我的包裹")
    p_inv_parse.add_argument("--no-thumbnails", action="store_true", help="不返回单元格 PNG 缩略图")
    p_inv_parse.add_argument("--json", action="store_true", help="以 JSON 格式输出（默认即为 JSON）")

    p_inv_apply = inv_sub.add_parser("apply", help="将解析结果写入指定账号槽位（1-5）")
    p_inv_apply.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_inv_apply.add_argument("--slot", type=int, required=True, choices=[1, 2, 3, 4, 5], help="账号槽位 1..5")
    p_inv_apply.add_argument(
        "--mode",
        required=True,
        choices=["merge", "replace_category", "replace_slot"],
        help="写入模式：merge（叠加）| replace_category（覆盖分类）| replace_slot（覆盖整个账号）",
    )
    p_inv_apply.add_argument("--category", default=None, help="replace_category 时可选指定分类")
    p_inv_apply.add_argument("--items-json", required=True, help="待写入物品 JSON 文件路径")
    p_inv_apply.add_argument("--no-sync", action="store_true", help="跳过同步到 GitHub")
    p_inv_apply.add_argument("--json", action="store_true", help="以 JSON 格式输出（默认即为 JSON）")

    p_inv_adj = inv_sub.add_parser("adjust", help="增减或设置单个物品库存数量")
    p_inv_adj.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_inv_adj.add_argument("--slot", type=int, required=True, choices=[1, 2, 3, 4, 5], help="账号槽位 1..5")
    p_inv_adj.add_argument("--category", required=True, help="分类名称（低级兽诀 / 低级内丹 / 法宝）")
    p_inv_adj.add_argument("--item", required=True, help="标准物品名称")
    adj_group = p_inv_adj.add_mutually_exclusive_group(required=True)
    adj_group.add_argument("--delta", type=int, default=None, help="相对增减量（如 -1 或 +2）")
    adj_group.add_argument("--quantity", type=int, default=None, help="直接设置目标数量（<=0 将移除）")
    p_inv_adj.add_argument("--no-sync", action="store_true", help="跳过同步到 GitHub")
    p_inv_adj.add_argument("--json", action="store_true", help="以 JSON 格式输出（默认即为 JSON）")

    p_inv_clr = inv_sub.add_parser("clear", help="清空指定账号（或指定分类）的库存")
    p_inv_clr.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_inv_clr.add_argument("--slot", type=int, required=True, choices=[1, 2, 3, 4, 5], help="账号槽位 1..5")
    p_inv_clr.add_argument("--category", default=None, help="仅清空指定分类；省略则清空该账号全部库存")
    p_inv_clr.add_argument("--no-sync", action="store_true", help="跳过同步到 GitHub")
    p_inv_clr.add_argument("--json", action="store_true", help="以 JSON 格式输出（默认即为 JSON）")

    p_inv_learn = inv_sub.add_parser("learn-template", help="保存自定义物品图标模板供后续识别使用")
    p_inv_learn.add_argument("--config", dest="sub_config", default=None, help="配置文件路径")
    p_inv_learn.add_argument("--category", required=True, help="分类名称（低级兽诀 / 低级内丹 / 法宝）")
    p_inv_learn.add_argument("--item", required=True, help="标准物品名称")
    p_inv_learn.add_argument("--image", required=True, help="单元格裁剪图片路径（PNG/JPG）")
    p_inv_learn.add_argument("--json", action="store_true", help="以 JSON 格式输出（默认即为 JSON）")

    # cbg-gold
    p_cbg = sub.add_parser("cbg-gold", help="藏宝阁金币号/道具号定时扫描、估值重算、脱敏同步与后台任务管理")
    p_cbg.add_argument("--config", dest="group_config", default=None, help="主配置文件路径")
    cbg_sub = p_cbg.add_subparsers(dest="cbg_gold_action", required=True)

    p_cbg_scan = cbg_sub.add_parser("scan", help="执行一次藏宝阁金币号/道具号三通道扫描")
    p_cbg_scan.add_argument("--config", dest="sub_config", default=None, help="主配置文件路径")
    p_cbg_scan.add_argument("--dry-run", action="store_true", help="仅检查配置与会话状态，不发起任何网络请求")
    p_cbg_scan.add_argument("--no-notify", action="store_true", help="跳过发送多渠道通知")
    p_cbg_scan.add_argument("--no-sync", action="store_true", help="跳过扫描完成后的 GitHub 同步")
    p_cbg_scan.add_argument("--scheduled", action="store_true", help="标记为后台定时扫描（启用静默时段跳过）")
    p_cbg_scan.add_argument("--force", action="store_true", help="忽略静默时段强制扫描")
    p_cbg_scan.add_argument("--json", action="store_true", help="以 JSON 格式输出扫描结果")

    p_cbg_status = cbg_sub.add_parser("status", help="查看金币号监控配置、脱敏登录态、快照与后台任务状态")
    p_cbg_status.add_argument("--config", dest="sub_config", default=None, help="主配置文件路径")
    p_cbg_status.add_argument("--json", action="store_true", help="以 JSON 格式输出状态")

    p_cbg_sync = cbg_sub.add_parser("sync", help="将脱敏后的金币号快照同步到 GitHub cbg-gold-data 分支")
    p_cbg_sync.add_argument("--config", dest="sub_config", default=None, help="主配置文件路径")
    p_cbg_sync.add_argument("--dry-run", action="store_true", help="仅校验脱敏快照与体积，不执行 git push")
    p_cbg_sync.add_argument(
        "--source",
        default="manual",
        choices=["manual", "scheduled", "config_change"],
        help="同步触发来源标记（默认 manual）",
    )
    p_cbg_sync.add_argument("--json", action="store_true", help="以 JSON 格式输出同步结果")

    p_cbg_reeval = cbg_sub.add_parser("reevaluate", help="按最新基准价与阈值重算本地快照（不请求藏宝阁）")
    p_cbg_reeval.add_argument("--config", dest="sub_config", default=None, help="主配置文件路径")
    p_cbg_reeval.add_argument("--no-sync", action="store_true", help="跳过重算后的 GitHub 同步")
    p_cbg_reeval.add_argument("--json", action="store_true", help="以 JSON 格式输出重算结果")

    p_cbg_inst = cbg_sub.add_parser("install-launchd", help="安装独立 macOS LaunchAgent (com.mhxy.cbg-gold-monitor)")
    p_cbg_inst.add_argument("--config", dest="sub_config", default=None, help="主配置文件路径")
    p_cbg_inst.add_argument("--interval", type=int, default=None, help="StartInterval 秒数（默认读取配置或 1800）")
    p_cbg_inst.add_argument("--run-at-load", action="store_true", help="安装/登录时立即触发一次")
    p_cbg_inst.add_argument("--json", action="store_true", help="以 JSON 格式输出")

    p_cbg_uninst = cbg_sub.add_parser("uninstall-launchd", help="卸载独立 macOS LaunchAgent (com.mhxy.cbg-gold-monitor)")
    p_cbg_uninst.add_argument("--config", dest="sub_config", default=None, help="主配置文件路径")
    p_cbg_uninst.add_argument("--json", action="store_true", help="以 JSON 格式输出")

    p_cbg_lstat = cbg_sub.add_parser("launchd-status", help="查看 com.mhxy.cbg-gold-monitor 后台任务状态")
    p_cbg_lstat.add_argument("--config", dest="sub_config", default=None, help="主配置文件路径")
    p_cbg_lstat.add_argument("--json", action="store_true", help="以 JSON 格式输出")

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    _setup_logging(args.verbose)

    cfg_path = getattr(args, "sub_config", None) or getattr(args, "group_config", None) or args.config
    try:
        config = load_config(cfg_path)
    except Exception as exc:
        print(f"配置加载失败: {exc}", file=sys.stderr)
        return 2

    if args.command == "doctor":
        return _cmd_doctor(args, config)
    if args.command == "test-notify":
        return _cmd_test_notify(args, config)
    if args.command == "scan-once":
        return _cmd_scan_once(args, config)
    if args.command == "daemon":
        return _cmd_daemon(args, config)
    if args.command == "launchd":
        return _cmd_launchd(args, config)
    if args.command == "sync-github":
        return _cmd_sync_github(args, config)
    if args.command == "pull-inventory":
        res = pull_cloud_inventory(config)
        if args.json:
            print(json.dumps(res.to_dict(), ensure_ascii=False, indent=2))
        else:
            if res.ok:
                print(
                    f"云端库存拉取成功（通道: {res.channel}，分支: {res.branch}，共 {res.inventory_total_items} 件）"
                )
            else:
                print(f"云端库存拉取未执行/失败: {res.error}")
        return 0 if res.ok else 1
    if args.command == "migrate-cloud-inventory":
        res = migrate_inventory_to_cloud(
            config,
            include_templates=not bool(args.no_templates),
            dry_run=bool(args.dry_run),
        )
        if args.json:
            print(json.dumps(res.to_dict(), ensure_ascii=False, indent=2))
        else:
            if res.ok:
                prefix = "[演练] " if res.dry_run else ""
                print(
                    f"{prefix}迁移完成 → {res.branch} ({res.commit_sha or 'dry-run'}): "
                    f"库存 {res.inventory_total_items} 件，自定义模板 {res.templates_migrated} 个"
                )
            else:
                print(f"迁移失败: {res.error}", file=sys.stderr)
        return 0 if res.ok else 1
    if args.command == "inventory":
        return _cmd_inventory(args, config)
    if args.command == "cbg-gold":
        return _cmd_cbg_gold(args, config)

    parser.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
