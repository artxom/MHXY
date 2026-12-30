"""Multi-channel notification formatting, state diffing, delivery, and exception cooldown."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import time
from typing import Any, Iterable, Mapping, Sequence
import urllib.error
import urllib.parse
import urllib.request

from .catalog import CATEGORY_ORDER, get_category_display_name, normalize_category_key
from .config import MonitorConfig, NotificationsConfig
from .detector import VacancyResult
from .inventory import SellableMatch


@dataclass
class ChannelDeliveryResult:
    channel: str
    ok: bool
    status_code: int | None = None
    detail: str = ""
    error: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "channel": self.channel,
            "ok": self.ok,
            "status_code": self.status_code,
            "detail": self.detail,
            "error": self.error,
        }


@dataclass
class FormattedAlert:
    title: str
    subtitle: str
    body: str
    vacant_count: int
    new_count: int
    continued_count: int
    should_send: bool
    sellable_match_count: int = 0


def _format_price(val: int) -> str:
    return f"{val:,}"


def _format_price_values(
    category: str,
    occupied_slots: int,
    min_price: int | None,
    max_price: int | None,
) -> str:
    prefix = "单价 " if category == "法宝" else ""
    if occupied_slots == 0 or (min_price is None and max_price is None):
        return "暂无上架"
    if min_price is not None and max_price is not None:
        if min_price == max_price:
            return f"{prefix}{_format_price(min_price)}"
        return f"{prefix}{_format_price(min_price)}~{_format_price(max_price)}"
    price = min_price if min_price is not None else max_price
    assert price is not None
    return f"{prefix}{_format_price(price)}"


def _format_price_range(item: VacancyResult) -> str:
    return _format_price_values(
        item.category,
        item.occupied_slots,
        item.min_price,
        item.max_price,
    )


def load_previous_vacant_keys(latest_state_path: str | Path) -> set[tuple[str, str]]:
    """Read `(category, item_name)` pairs that were vacant in the previous scan snapshot."""
    path = Path(latest_state_path)
    if not path.exists():
        return set()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return set()
    keys: set[tuple[str, str]] = set()
    for entry in data.get("vacancies", []) or []:
        if not isinstance(entry, Mapping):
            continue
        raw_cat = entry.get("category")
        raw_name = entry.get("item_name")
        if raw_cat and raw_name:
            try:
                cat = normalize_category_key(str(raw_cat))
            except ValueError:
                cat = str(raw_cat)
            keys.add((cat, str(raw_name)))
    return keys


def format_vacancy_report(
    results: Sequence[VacancyResult],
    *,
    previous_vacant_keys: set[tuple[str, str]] | None = None,
    notify_on_empty: bool = False,
    title_prefix: str = "梦幻摆摊空位提醒",
    scanned_at: datetime | None = None,
    sellable_matches: Sequence[SellableMatch] | None = None,
    notify_only_when_inventory_matches: bool = False,
) -> FormattedAlert:
    """Group vacant items by category, prepend actionable sellable stock alerts, and tag `[新增]`/`[持续]`."""
    prev_keys = previous_vacant_keys or set()
    now_str = (scanned_at or datetime.now()).strftime("%m-%d %H:%M")
    vacancies = [r for r in results if r.is_vacant]
    matches = list(sellable_matches or [])

    if not vacancies:
        title = f"{title_prefix} (0个空位)"
        subtitle = f"本服摆摊扫描完成 · {now_str}"
        body = f"[{now_str}] 本轮共扫描 {len(results)} 项，当前暂无第一页空位。"
        return FormattedAlert(
            title=title,
            subtitle=subtitle,
            body=body,
            vacant_count=0,
            new_count=0,
            continued_count=0,
            should_send=bool(notify_on_empty),
            sellable_match_count=0,
        )

    grouped: dict[str, list[tuple[str, VacancyResult]]] = {cat: [] for cat in CATEGORY_ORDER}
    new_count = 0
    continued_count = 0

    for hit in vacancies:
        key = (hit.category, hit.item_name)
        tag = "[持续]" if key in prev_keys else "[新增]"
        if tag == "[新增]":
            new_count += 1
        else:
            continued_count += 1
        grouped.setdefault(hit.category, []).append((tag, hit))

    lines: list[str] = []

    if matches:
        lines.append(f"🔥【可出货提醒】你手里有 {len(matches)} 项空缺货可上架：")
        for m in matches:
            m_tag = "[新增]" if m.is_new else "[持续]"
            m_price = _format_price_values(
                m.category,
                m.occupied_slots,
                m.min_price,
                m.max_price,
            )
            holders_str = m.holders_summary()
            lines.append(
                f"• {m_tag} {m.item_name} ({m.category_display_name}) | "
                f"空{m.empty_slots}位 | {m_price} | 持仓：{holders_str}"
            )
        lines.append("")

    lines.append(
        f"本服摆摊发现 {len(vacancies)} 个空位（新增 {new_count} / 持续 {continued_count}）· {now_str}"
    )

    for cat_key in CATEGORY_ORDER:
        entries = grouped.get(cat_key, [])
        if not entries:
            continue
        display_cat = get_category_display_name(cat_key)
        lines.append(f"\n【{display_cat}】({len(entries)}项)")
        for tag, hit in entries:
            price_str = _format_price_range(hit)
            lines.append(
                f"{tag} {hit.item_name} | {hit.occupied_slots}/8 (空{hit.empty_slots}位) | {price_str}"
            )

    # Any non-standard category key fallback
    for cat_key, entries in grouped.items():
        if cat_key in CATEGORY_ORDER or not entries:
            continue
        lines.append(f"\n【{cat_key}】({len(entries)}项)")
        for tag, hit in entries:
            price_str = _format_price_range(hit)
            lines.append(
                f"{tag} {hit.item_name} | {hit.occupied_slots}/8 (空{hit.empty_slots}位) | {price_str}"
            )

    if matches:
        sellable_prefix = (
            title_prefix.replace("空位提醒", "可卖提醒")
            if "空位提醒" in title_prefix
            else f"{title_prefix}·可卖"
        )
        title = f"{sellable_prefix}：{len(matches)}项有货可卖 / 共{len(vacancies)}个空位"
        subtitle = f"可出货{len(matches)}项 · 本服摆摊扫描{len(results)}项 · {now_str}"
    else:
        title = f"{title_prefix}：{len(vacancies)}个空位"
        if new_count > 0:
            title += f"（新增{new_count}）"
        subtitle = f"本服摆摊 · 扫描{len(results)}项 · {now_str}"

    should_send = True
    if notify_only_when_inventory_matches and not matches:
        should_send = bool(notify_on_empty)

    body = "\n".join(lines)
    return FormattedAlert(
        title=title,
        subtitle=subtitle,
        body=body,
        vacant_count=len(vacancies),
        new_count=new_count,
        continued_count=continued_count,
        should_send=should_send,
        sellable_match_count=len(matches),
    )


# ---------------------------------------------------------------------------
# Exception Alert Cooldown Store (`state/alert_state.json`)
# ---------------------------------------------------------------------------
class AlertCooldownStore:
    """Persists per-error-type alert timestamps to prevent alert spam."""

    def __init__(self, state_path: str | Path) -> None:
        self.state_path = Path(state_path)

    def _load(self) -> dict[str, Any]:
        if not self.state_path.exists():
            return {}
        try:
            data = json.loads(self.state_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, json.JSONDecodeError):
            return {}

    def _save(self, data: dict[str, Any]) -> None:
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.state_path)

    def should_send(
        self,
        error_code: str,
        *,
        cooldown_minutes: int = 120,
        now: float | None = None,
    ) -> bool:
        ts = time.time() if now is None else float(now)
        data = self._load()
        entry = data.get(error_code)
        if not isinstance(entry, Mapping):
            return True
        last_ts = float(entry.get("last_sent_ts", 0.0))
        return (ts - last_ts) >= max(0, cooldown_minutes) * 60.0

    def record_sent(
        self,
        error_code: str,
        message: str,
        *,
        now: float | None = None,
    ) -> None:
        ts = time.time() if now is None else float(now)
        data = self._load()
        prev = data.get(error_code)
        prev_count = int(prev.get("count", 0)) if isinstance(prev, Mapping) else 0
        data[error_code] = {
            "last_sent_ts": ts,
            "last_sent_iso": datetime.fromtimestamp(ts).isoformat(timespec="seconds"),
            "last_message": message,
            "count": prev_count + 1,
        }
        self._save(data)


# ---------------------------------------------------------------------------
# HTTP & macOS Channel Implementations (100% Python stdlib)
# ---------------------------------------------------------------------------
_SCTP_RE = re.compile(r"^sctp(\d+)t", re.IGNORECASE)
_URL_IN_TEXT_RE = re.compile(r"https?://[^\s'\"`<>]+", re.IGNORECASE)
_BARK_JSON_DEVICE_KEY_RE = re.compile(r"""["']device_key["']\s*:\s*["']([^"']+)["']""")
_FALLBACK_CA_FILES: tuple[str, ...] = (
    "/etc/ssl/cert.pem",
    "/opt/homebrew/etc/ca-certificates/cert.pem",
    "/usr/local/etc/ca-certificates/cert.pem",
)


def _build_ssl_context() -> ssl.SSLContext | None:
    """Return a verified SSLContext, falling back to macOS/Homebrew CA bundles when needed."""
    paths = ssl.get_default_verify_paths()
    if (paths.cafile and os.path.isfile(paths.cafile)) or (
        paths.openssl_cafile and os.path.isfile(paths.openssl_cafile)
    ):
        return ssl.create_default_context()
    for candidate in _FALLBACK_CA_FILES:
        if os.path.isfile(candidate):
            return ssl.create_default_context(cafile=candidate)
    return None


def _http_post_json(
    url: str,
    payload: Mapping[str, Any],
    *,
    headers: Mapping[str, str] | None = None,
    timeout: int = 12,
) -> tuple[int, str]:
    raw_body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req_headers = {"Content-Type": "application/json; charset=utf-8", "User-Agent": "mhxy-stall-monitor/1.0"}
    if headers:
        for k, v in headers.items():
            req_headers[str(k)] = str(v)

    req = urllib.request.Request(url, data=raw_body, headers=req_headers, method="POST")
    open_kwargs: dict[str, Any] = {"timeout": timeout}
    if url.lower().startswith("https://"):
        ctx = _build_ssl_context()
        if ctx is not None:
            open_kwargs["context"] = ctx

    with urllib.request.urlopen(req, **open_kwargs) as resp:
        status = getattr(resp, "status", None)
        if status is None:
            status = resp.getcode()
        raw_resp = resp.read()
        resp_text = raw_resp.decode("utf-8", errors="replace") if isinstance(raw_resp, (bytes, bytearray)) else str(raw_resp)
        return int(status or 200), resp_text


def _try_parse_json(text: str) -> dict[str, Any] | None:
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        return None


def _send_macos(
    cfg: Mapping[str, Any],
    title: str,
    subtitle: str,
    body: str,
    *,
    helper: Any | None = None,
) -> ChannelDeliveryResult:
    sound = str(cfg.get("sound", "Glass") or "")
    # macOS banners truncate very long multi-line text, keep clean summary if lengthy
    banner_body = body if len(body) <= 400 else body[:397] + "..."
    if helper is not None:
        try:
            helper.notify_macos(title, subtitle=subtitle, body=banner_body, sound=sound)
            return ChannelDeliveryResult(channel="macos", ok=True, status_code=0, detail="sent via mhxy_helper")
        except Exception as exc:
            # Fall back to direct osascript so alerts still deliver
            fallback = _send_macos_osascript(title, subtitle, banner_body, sound)
            if fallback.ok:
                fallback.detail = f"sent via osascript fallback (helper error: {exc})"
            return fallback
    return _send_macos_osascript(title, subtitle, banner_body, sound)


def _send_macos_osascript(title: str, subtitle: str, body: str, sound: str) -> ChannelDeliveryResult:
    script = (
        "on run argv\n"
        "  set msgBody to item 1 of argv\n"
        "  set msgTitle to item 2 of argv\n"
        "  set msgSub to item 3 of argv\n"
        "  set msgSound to item 4 of argv\n"
        "  if msgSound is not \"\" then\n"
        "    display notification msgBody with title msgTitle subtitle msgSub sound name msgSound\n"
        "  else\n"
        "    display notification msgBody with title msgTitle subtitle msgSub\n"
        "  end if\n"
        "end run\n"
    )
    proc = subprocess.run(
        ["/usr/bin/osascript", "-e", script, body, title, subtitle, sound],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode == 0:
        return ChannelDeliveryResult(channel="macos", ok=True, status_code=0, detail="sent via osascript")
    return ChannelDeliveryResult(
        channel="macos",
        ok=False,
        status_code=proc.returncode,
        error=proc.stderr.strip() or f"osascript exit {proc.returncode}",
    )


def _normalize_bark_key(raw: str) -> str:
    """Extract a clean Bark device key from a bare key, full Bark URL, or curl snippet."""
    text = str(raw or "").strip()
    if not text:
        return ""

    url_match = _URL_IN_TEXT_RE.search(text)
    if url_match:
        url_str = url_match.group(0).rstrip("'\"),;\\")
        parsed = urllib.parse.urlsplit(url_str)
        segments = [seg.strip() for seg in parsed.path.split("/") if seg.strip()]
        if not segments:
            return ""
        if segments[0].lower() == "push":
            key_match = _BARK_JSON_DEVICE_KEY_RE.search(text)
            if key_match:
                return key_match.group(1).strip()
        return segments[0]

    cleaned = text.strip().strip("'\"`")
    cleaned = cleaned.split("?", 1)[0].split("#", 1)[0]
    segments = [seg.strip() for seg in cleaned.split("/") if seg.strip()]
    if not segments:
        return ""
    if len(segments) >= 2 and "." in segments[0]:
        return segments[1]
    return segments[0]


def _mask_bark_key(key: str) -> str:
    if len(key) <= 4:
        return "***"
    if len(key) <= 8:
        return f"{key[:2]}...{key[-2:]}"
    return f"{key[:4]}...{key[-4:]}"


def _send_bark_target(
    url: str,
    payload: Mapping[str, Any],
    *,
    timeout: int,
) -> tuple[bool, int | None, str]:
    try:
        status, resp_text = _http_post_json(url, payload, timeout=timeout)
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="replace")[:200]
        except Exception:
            pass
        return False, exc.code, f"HTTP {exc.code}: {err_body or exc.reason}"
    except Exception as exc:
        return False, None, str(exc)

    parsed = _try_parse_json(resp_text)
    if not (200 <= status < 300):
        return False, status, resp_text[:200]
    if parsed is not None and "code" in parsed and int(parsed["code"]) != 200:
        return False, status, str(parsed.get("message", resp_text[:200]))
    return True, status, "ok"


def _send_bark(
    cfg: Mapping[str, Any],
    title: str,
    subtitle: str,
    body: str,
    *,
    timeout: int,
    default_url: str = "",
    override_url: str = "",
) -> ChannelDeliveryResult:
    push_url = str(cfg.get("push_url", "") or "").strip()
    server_url = str(cfg.get("server_url", "https://api.day.app") or "https://api.day.app").strip().rstrip("/")
    device_key = str(cfg.get("device_key", "") or "").strip()

    targets: list[tuple[str, str]] = []
    seen_urls: set[str] = set()

    if push_url:
        targets.append(("push_url", push_url))
        seen_urls.add(push_url)

    raw_keys: list[str] = []
    if not push_url and device_key:
        raw_keys.append(device_key)

    raw_device_keys = cfg.get("device_keys")
    if isinstance(raw_device_keys, str):
        stripped = raw_device_keys.strip()
        if stripped:
            if "://" in stripped or stripped.lower().startswith("curl "):
                raw_keys.append(stripped)
            else:
                raw_keys.extend(stripped.split(","))
    elif isinstance(raw_device_keys, (list, tuple, set)):
        for item in raw_device_keys:
            if item is not None:
                raw_keys.append(str(item))

    seen_keys: set[str] = set()
    for raw_k in raw_keys:
        key = _normalize_bark_key(raw_k)
        if not key or key in seen_keys:
            continue
        seen_keys.add(key)
        target_url = f"{server_url}/{urllib.parse.quote(key, safe='')}"
        if target_url not in seen_urls:
            seen_urls.add(target_url)
            targets.append((_mask_bark_key(key), target_url))

    if not targets:
        return ChannelDeliveryResult(
            channel="bark",
            ok=False,
            error="bark requires 'device_key', 'device_keys', or 'push_url'",
        )

    payload: dict[str, Any] = {"title": title, "body": body}
    if subtitle:
        payload["subtitle"] = subtitle
    for opt in ("sound", "group", "level"):
        val = str(cfg.get(opt, "") or "").strip()
        if val:
            payload[opt] = val

    explicit_bark_url = str(cfg.get("url", "") or "").strip()
    attach_dashboard = cfg.get("attach_dashboard_url", True)
    resolved_bark_url = (
        override_url.strip()
        or explicit_bark_url
        or (default_url.strip() if attach_dashboard and default_url else "")
    )
    if resolved_bark_url:
        payload["url"] = resolved_bark_url

    if len(targets) == 1:
        _, url = targets[0]
        ok, status, msg = _send_bark_target(url, payload, timeout=timeout)
        if ok:
            return ChannelDeliveryResult(channel="bark", ok=True, status_code=status, detail="ok")
        return ChannelDeliveryResult(channel="bark", ok=False, status_code=status, error=msg)

    total = len(targets)
    ok_count = 0
    last_ok_status: int | None = None
    first_fail_status: int | None = None
    failures: list[str] = []

    for idx, (label, url) in enumerate(targets, start=1):
        ok, status, msg = _send_bark_target(url, payload, timeout=timeout)
        if ok:
            ok_count += 1
            last_ok_status = status
        else:
            if first_fail_status is None:
                first_fail_status = status
            failures.append(f"#{idx}({label}): {msg}")

    if ok_count == total:
        return ChannelDeliveryResult(
            channel="bark",
            ok=True,
            status_code=last_ok_status,
            detail=f"ok ({ok_count}/{total})",
        )
    return ChannelDeliveryResult(
        channel="bark",
        ok=False,
        status_code=first_fail_status,
        error=f"{ok_count}/{total} ok; " + "; ".join(failures),
    )


def _send_pushplus(
    cfg: Mapping[str, Any],
    title: str,
    body: str,
    *,
    timeout: int,
) -> ChannelDeliveryResult:
    token = str(cfg.get("token", "") or "").strip()
    if not token:
        return ChannelDeliveryResult(channel="pushplus", ok=False, error="pushplus requires 'token'")

    payload: dict[str, Any] = {
        "token": token,
        "title": title,
        "content": body,
        "template": str(cfg.get("template", "txt") or "txt"),
        "channel": str(cfg.get("channel", "wechat") or "wechat"),
    }
    topic = str(cfg.get("topic", "") or "").strip()
    if topic:
        payload["topic"] = topic

    status, resp_text = _http_post_json("https://www.pushplus.plus/send", payload, timeout=timeout)
    parsed = _try_parse_json(resp_text)
    if not (200 <= status < 300):
        return ChannelDeliveryResult(channel="pushplus", ok=False, status_code=status, error=resp_text[:200])
    if parsed is not None and "code" in parsed and int(parsed["code"]) != 200:
        return ChannelDeliveryResult(
            channel="pushplus",
            ok=False,
            status_code=status,
            error=str(parsed.get("msg", resp_text[:200])),
        )
    return ChannelDeliveryResult(channel="pushplus", ok=True, status_code=status, detail="ok")


def resolve_serverchan_url(sendkey: str, explicit_url: str = "") -> str:
    """Resolve Server酱 Turbo or Server酱³ push endpoint URL."""
    if explicit_url.strip():
        return explicit_url.strip()
    sk = sendkey.strip()
    m = _SCTP_RE.match(sk)
    if m:
        uid = m.group(1)
        return f"https://{uid}.push.ft07.com/send/{sk}.send"
    return f"https://sctapi.ftqq.com/{sk}.send"


def _send_serverchan(
    cfg: Mapping[str, Any],
    title: str,
    body: str,
    *,
    timeout: int,
) -> ChannelDeliveryResult:
    sendkey = str(cfg.get("sendkey", "") or "").strip()
    explicit_url = str(cfg.get("url", "") or "").strip()
    if not sendkey and not explicit_url:
        return ChannelDeliveryResult(channel="serverchan", ok=False, error="serverchan requires 'sendkey' or 'url'")

    url = resolve_serverchan_url(sendkey, explicit_url)
    payload = {"title": title, "desp": body}
    status, resp_text = _http_post_json(url, payload, timeout=timeout)
    parsed = _try_parse_json(resp_text)
    if not (200 <= status < 300):
        return ChannelDeliveryResult(channel="serverchan", ok=False, status_code=status, error=resp_text[:200])
    if parsed is not None and "code" in parsed and int(parsed["code"]) != 0:
        return ChannelDeliveryResult(
            channel="serverchan",
            ok=False,
            status_code=status,
            error=str(parsed.get("message", resp_text[:200])),
        )
    return ChannelDeliveryResult(channel="serverchan", ok=True, status_code=status, detail="ok")


def _send_wxpusher(
    cfg: Mapping[str, Any],
    title: str,
    body: str,
    *,
    timeout: int,
) -> ChannelDeliveryResult:
    app_token = str(cfg.get("app_token", "") or "").strip()
    raw_uids = cfg.get("uids") or []
    uids = [str(u).strip() for u in raw_uids if str(u).strip()]
    if not app_token or not uids:
        return ChannelDeliveryResult(
            channel="wxpusher",
            ok=False,
            error="wxpusher requires 'app_token' and non-empty 'uids'",
        )

    payload = {
        "appToken": app_token,
        "content": body,
        "summary": title,
        "contentType": 1,
        "uids": uids,
    }
    status, resp_text = _http_post_json(
        "https://wxpusher.zjiecode.com/api/send/message",
        payload,
        timeout=timeout,
    )
    parsed = _try_parse_json(resp_text)
    if not (200 <= status < 300):
        return ChannelDeliveryResult(channel="wxpusher", ok=False, status_code=status, error=resp_text[:200])
    if parsed is not None and "code" in parsed and int(parsed["code"]) != 1000:
        return ChannelDeliveryResult(
            channel="wxpusher",
            ok=False,
            status_code=status,
            error=str(parsed.get("msg", resp_text[:200])),
        )
    return ChannelDeliveryResult(channel="wxpusher", ok=True, status_code=status, detail="ok")


def _send_wecom_webhook(
    cfg: Mapping[str, Any],
    title: str,
    body: str,
    *,
    timeout: int,
) -> ChannelDeliveryResult:
    webhook_url = str(cfg.get("webhook_url", "") or "").strip()
    if not webhook_url:
        return ChannelDeliveryResult(channel="wecom_webhook", ok=False, error="wecom_webhook requires 'webhook_url'")

    msgtype = str(cfg.get("msgtype", "text") or "text").strip().lower()
    content = f"{title}\n{body}"
    if msgtype == "markdown":
        payload: dict[str, Any] = {"msgtype": "markdown", "markdown": {"content": content}}
    else:
        payload = {"msgtype": "text", "text": {"content": content}}

    status, resp_text = _http_post_json(webhook_url, payload, timeout=timeout)
    parsed = _try_parse_json(resp_text)
    if not (200 <= status < 300):
        return ChannelDeliveryResult(channel="wecom_webhook", ok=False, status_code=status, error=resp_text[:200])
    if parsed is not None and "errcode" in parsed and int(parsed["errcode"]) != 0:
        return ChannelDeliveryResult(
            channel="wecom_webhook",
            ok=False,
            status_code=status,
            error=str(parsed.get("errmsg", resp_text[:200])),
        )
    return ChannelDeliveryResult(channel="wecom_webhook", ok=True, status_code=status, detail="ok")


def _send_custom_webhook(
    cfg: Mapping[str, Any],
    title: str,
    subtitle: str,
    body: str,
    *,
    event: str,
    extra_data: Mapping[str, Any] | None,
    timeout: int,
) -> ChannelDeliveryResult:
    url = str(cfg.get("url", "") or "").strip()
    if not url:
        return ChannelDeliveryResult(channel="custom_webhook", ok=False, error="custom_webhook requires 'url'")

    raw_headers = cfg.get("headers")
    headers = {str(k): str(v) for k, v in raw_headers.items()} if isinstance(raw_headers, Mapping) else {}
    payload: dict[str, Any] = {
        "event": event,
        "title": title,
        "subtitle": subtitle,
        "body": body,
        "timestamp": datetime.now().isoformat(timespec="seconds"),
    }
    if extra_data is not None:
        payload["data"] = dict(extra_data)

    status, resp_text = _http_post_json(url, payload, headers=headers, timeout=timeout)
    if not (200 <= status < 300):
        return ChannelDeliveryResult(channel="custom_webhook", ok=False, status_code=status, error=resp_text[:200])
    return ChannelDeliveryResult(channel="custom_webhook", ok=True, status_code=status, detail="ok")


class MultiChannelNotifier:
    """Dispatches alerts independently and concurrently to all enabled channels."""

    ALL_CHANNELS: tuple[str, ...] = (
        "macos",
        "bark",
        "pushplus",
        "serverchan",
        "wxpusher",
        "wecom_webhook",
        "custom_webhook",
    )

    def __init__(
        self,
        notifications_config: NotificationsConfig,
        *,
        helper: Any | None = None,
        alert_store: AlertCooldownStore | None = None,
        default_bark_url: str = "",
    ) -> None:
        self.cfg = notifications_config
        self.helper = helper
        self.alert_store = alert_store
        self.default_bark_url = default_bark_url.strip()

    def _dispatch_single(
        self,
        channel: str,
        title: str,
        subtitle: str,
        body: str,
        *,
        event: str,
        extra_data: Mapping[str, Any] | None,
        bark_url: str | None = None,
    ) -> ChannelDeliveryResult:
        ch_cfg: Mapping[str, Any] = getattr(self.cfg, channel)
        timeout = self.cfg.timeout_seconds
        try:
            if channel == "macos":
                return _send_macos(ch_cfg, title, subtitle, body, helper=self.helper)
            if channel == "bark":
                return _send_bark(
                    ch_cfg,
                    title,
                    subtitle,
                    body,
                    timeout=timeout,
                    default_url=self.default_bark_url,
                    override_url=(bark_url or ""),
                )
            if channel == "pushplus":
                return _send_pushplus(ch_cfg, title, body, timeout=timeout)
            if channel == "serverchan":
                return _send_serverchan(ch_cfg, title, body, timeout=timeout)
            if channel == "wxpusher":
                return _send_wxpusher(ch_cfg, title, body, timeout=timeout)
            if channel == "wecom_webhook":
                return _send_wecom_webhook(ch_cfg, title, body, timeout=timeout)
            if channel == "custom_webhook":
                return _send_custom_webhook(
                    ch_cfg,
                    title,
                    subtitle,
                    body,
                    event=event,
                    extra_data=extra_data,
                    timeout=timeout,
                )
            return ChannelDeliveryResult(channel=channel, ok=False, error=f"Unsupported channel: {channel}")
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read().decode("utf-8", errors="replace")[:200]
            except Exception:
                pass
            return ChannelDeliveryResult(
                channel=channel,
                ok=False,
                status_code=exc.code,
                error=f"HTTP {exc.code}: {err_body or exc.reason}",
            )
        except Exception as exc:
            return ChannelDeliveryResult(channel=channel, ok=False, error=str(exc))

    def send(
        self,
        title: str,
        body: str,
        *,
        subtitle: str = "",
        event: str = "vacancy_alert",
        extra_data: Mapping[str, Any] | None = None,
        only_channels: Iterable[str] | None = None,
        bark_url: str | None = None,
    ) -> list[ChannelDeliveryResult]:
        """Deliver alert concurrently across enabled (or explicitly chosen) channels."""
        if only_channels is not None:
            targets = [ch for ch in only_channels if ch in self.ALL_CHANNELS]
        else:
            targets = self.cfg.enabled_channel_names()

        if not targets:
            return []

        if len(targets) == 1:
            return [
                self._dispatch_single(
                    targets[0],
                    title,
                    subtitle,
                    body,
                    event=event,
                    extra_data=extra_data,
                    bark_url=bark_url,
                )
            ]

        results_map: dict[str, ChannelDeliveryResult] = {}
        with ThreadPoolExecutor(max_workers=min(len(targets), 7)) as pool:
            futures = {
                pool.submit(
                    self._dispatch_single,
                    ch,
                    title,
                    subtitle,
                    body,
                    event=event,
                    extra_data=extra_data,
                    bark_url=bark_url,
                ): ch
                for ch in targets
            }
            for fut in as_completed(futures):
                ch = futures[fut]
                try:
                    results_map[ch] = fut.result()
                except Exception as exc:
                    results_map[ch] = ChannelDeliveryResult(channel=ch, ok=False, error=str(exc))

        return [results_map[ch] for ch in targets]

    def send_exception_alert(
        self,
        error_code: str,
        message: str,
        *,
        cooldown_minutes: int = 120,
        now: float | None = None,
    ) -> tuple[bool, list[ChannelDeliveryResult]]:
        """Send an exception alert subject to per-error-type cooldown deduplication.

        Returns `(was_sent, delivery_results)`.
        """
        if self.alert_store is not None:
            if not self.alert_store.should_send(error_code, cooldown_minutes=cooldown_minutes, now=now):
                return False, []

        ts_str = datetime.fromtimestamp(now if now is not None else time.time()).strftime("%m-%d %H:%M")
        title = f"{self.cfg.title_prefix} - 运行异常 ({error_code})"
        subtitle = f"告警冷却 {cooldown_minutes} 分钟 · {ts_str}"
        body = f"[{ts_str}] 梦幻西游摆摊监控遇到异常，已安全中止（未盲点操作）：\n原因码：{error_code}\n详情：{message}"

        results = self.send(
            title,
            body,
            subtitle=subtitle,
            event="exception_alert",
            extra_data={"error_code": error_code, "message": message},
        )
        if self.alert_store is not None and (not results or any(r.ok for r in results)):
            self.alert_store.record_sent(error_code, message, now=now)
        return True, results


def build_notifier(config: MonitorConfig, *, helper: Any | None = None) -> MultiChannelNotifier:
    """Convenience constructor wired to `config.alert_state_path`."""
    default_bark_url = (
        config.github_sync.dashboard_url
        if config.github_sync.enabled and config.github_sync.dashboard_url
        else ""
    )
    return MultiChannelNotifier(
        config.notifications,
        helper=helper,
        alert_store=AlertCooldownStore(config.alert_state_path),
        default_bark_url=default_bark_url,
    )


# ---------------------------------------------------------------------------
# CBG Gold-Account Alert Formatting & Dispatch Helpers
# ---------------------------------------------------------------------------


@dataclass
class FormattedCbgGoldAlert:
    title: str
    subtitle: str
    body: str
    bark_url: str
    listing_count: int
    should_send: bool
    event: str = "cbg_gold_alert"


def _fmt_gold_wan(gold: int) -> str:
    if abs(gold) >= 10_000:
        return f"{gold / 10_000:.1f}万"
    return f"{gold:,}"


def _fmt_rmb(rmb: float) -> str:
    return f"{int(rmb):,}" if float(rmb).is_integer() else f"{rmb:,.2f}"


def _build_cbg_gold_hash_url(dashboard_url: str) -> str:
    cleaned = str(dashboard_url or "").strip()
    if not cleaned:
        return ""
    parts = urllib.parse.urlsplit(cleaned)
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, "cbg-gold"))


def format_cbg_gold_listings_alert(
    triggered_entries: Sequence[Mapping[str, Any]],
    *,
    server_label: str = "",
    benchmark_prices: Mapping[str, Any] | None = None,
    dashboard_url: str = "",
    scanned_at: datetime | None = None,
) -> FormattedCbgGoldAlert:
    """Format qualifying/price-drop CBG gold-account listings for multi-channel dispatch.

    Each element in `triggered_entries` may be either a `CbgGoldListing` dict or
    `{"listing": CbgGoldListing, "reason": "new"|"crossed_threshold"|"price_drop"}`.
    Bark URL rule:
      - 1 listing  -> `listing["cbg_url"]`
      - 2+ listings -> `{dashboard_url}#cbg-gold` (falls back to top listing `cbg_url` if no dashboard_url)
    """
    entries: list[tuple[Mapping[str, Any], str]] = []
    for raw in triggered_entries:
        if not isinstance(raw, Mapping):
            continue
        if isinstance(raw.get("listing"), Mapping):
            entries.append((raw["listing"], str(raw.get("reason") or "new")))
        else:
            tr = raw.get("tracking") if isinstance(raw.get("tracking"), Mapping) else {}
            reason = "price_drop" if tr.get("is_price_drop") else "new"
            entries.append((raw, reason))

    if not entries:
        return FormattedCbgGoldAlert(
            title="",
            subtitle="",
            body="",
            bark_url="",
            listing_count=0,
            should_send=False,
        )

    now_str = (scanned_at or datetime.now()).strftime("%m-%d %H:%M")
    srv_tag = f"[{server_label}] " if server_label else ""

    def _reason_tag(listing: Mapping[str, Any], reason: str) -> str:
        tr = listing.get("tracking") if isinstance(listing.get("tracking"), Mapping) else {}
        delta = float(tr.get("price_delta_rmb") or 0.0)
        if reason in ("price_drop", "crossed_threshold") and delta < 0:
            return f"降价-¥{_fmt_rmb(abs(delta))}"
        if tr.get("is_new") or reason == "new":
            return "新上架"
        return "达标"

    def _asset_summary(listing: Mapping[str, Any]) -> str:
        assets = listing.get("assets") if isinstance(listing.get("assets"), Mapping) else {}
        parts: list[str] = []
        sdd = int(assets.get("shendoudou_tradable") or 0)
        bsc = int(assets.get("baoshichui_tradable") or 0)
        raw_gold = int(assets.get("raw_gold") or 0)
        if sdd > 0:
            parts.append(f"神兜兜×{sdd}")
        if bsc > 0:
            parts.append(f"宝石锤×{bsc}")
        if raw_gold > 0:
            parts.append(f"金币{_fmt_gold_wan(raw_gold)}")
        return " + ".join(parts) or "无明细"

    if len(entries) == 1:
        item, reason = entries[0]
        val = item.get("valuation") if isinstance(item.get("valuation"), Mapping) else {}
        risks = item.get("risks") if isinstance(item.get("risks"), Mapping) else {}
        cat_label = str(item.get("category_label") or "金币号")
        stage_label = str(item.get("listing_stage_label") or "在售")
        price_rmb = float(item.get("price_rmb") or 0.0)
        total_ratio = float(val.get("total_ratio") or 0.0)
        usable_ratio = float(val.get("usable_ratio") or 0.0)
        frozen_gold = int(val.get("frozen_gold") or 0)
        total_eff = int(val.get("total_effective_gold") or 0)
        tag = _reason_tag(item, reason)

        title = f"藏宝阁{cat_label}达标：{total_ratio:.1f}金/元（¥{_fmt_rmb(price_rmb)}）"
        subtitle = f"{srv_tag}{tag} · {stage_label} · {now_str}"
        lines = [
            f"[{tag}] {cat_label} | {item.get('level', 0)}级 {item.get('school_name', '')} · {item.get('role_name', '')}",
            f"售价：¥{_fmt_rmb(price_rmb)} | 状态：{stage_label}"
            + (" · 可还价" if item.get("allow_bargain") else ""),
            f"综合比例：{total_ratio:.1f} 金/元（免解锁 {usable_ratio:.1f} 金/元）",
            f"资产：{_asset_summary(item)}（税后折算 {_fmt_gold_wan(total_eff)}）",
        ]
        if frozen_gold > 0:
            lines.append(f"预计成交冻结：{_fmt_gold_wan(frozen_gold)} 金币")
        if risks.get("has_warning") and risks.get("warnings"):
            lines.append("⚠️ 风险：" + "；".join(str(w) for w in risks["warnings"]))
        if item.get("cbg_url"):
            lines.append(f"直达：{item['cbg_url']}")

        bark_url = str(item.get("cbg_url") or "")
        return FormattedCbgGoldAlert(
            title=title,
            subtitle=subtitle,
            body="\n".join(lines),
            bark_url=bark_url,
            listing_count=1,
            should_send=True,
            event="cbg_gold_alert",
        )

    top_item = entries[0][0]
    top_ratio = float((top_item.get("valuation") or {}).get("total_ratio") or 0.0)
    title = f"藏宝阁发现 {len(entries)} 个达标金币/道具号（最高 {top_ratio:.1f}金/元）"
    subtitle = f"{srv_tag}本轮命中 {len(entries)} 条 · {now_str}"

    lines = [f"{srv_tag}本轮发现 {len(entries)} 个达标高性价比账号（{now_str}）："]
    if isinstance(benchmark_prices, Mapping):
        sdd_p = (benchmark_prices.get("shendoudou") or {}).get("gold")
        bsc_p = (benchmark_prices.get("baoshichui") or {}).get("gold")
        if sdd_p and bsc_p:
            try:
                tax_rate_val = float(benchmark_prices.get("tax_rate", 0.09))
            except (TypeError, ValueError):
                tax_rate_val = 0.09
            tax_pct = round(tax_rate_val * 100.0, 2)
            tax_pct_str = str(int(tax_pct)) if tax_pct.is_integer() else f"{tax_pct:g}"
            lines.append(f"基准价：神兜兜 {int(sdd_p):,} / 宝石锤 {int(bsc_p):,}（扣{tax_pct_str}%税）")
    lines.append("")

    for idx, (item, reason) in enumerate(entries[:8], start=1):
        val = item.get("valuation") if isinstance(item.get("valuation"), Mapping) else {}
        cat_label = str(item.get("category_label") or "金币号")
        stage_label = str(item.get("listing_stage_label") or "在售")
        price_rmb = float(item.get("price_rmb") or 0.0)
        total_ratio = float(val.get("total_ratio") or 0.0)
        usable_ratio = float(val.get("usable_ratio") or 0.0)
        tag = _reason_tag(item, reason)
        lines.append(
            f"{idx}. [{tag}][{cat_label}|{stage_label}] ¥{_fmt_rmb(price_rmb)} · "
            f"{total_ratio:.1f}金/元(免锁{usable_ratio:.1f}) · {_asset_summary(item)}"
        )
    if len(entries) > 8:
        lines.append(f"…其余 {len(entries) - 8} 个账号请打开看板查看。")

    dash_hash_url = _build_cbg_gold_hash_url(dashboard_url)
    bark_url = dash_hash_url or str(top_item.get("cbg_url") or "")
    if dash_hash_url:
        lines.append(f"\n在线看板：{dash_hash_url}")

    return FormattedCbgGoldAlert(
        title=title,
        subtitle=subtitle,
        body="\n".join(lines),
        bark_url=bark_url,
        listing_count=len(entries),
        should_send=True,
        event="cbg_gold_alert",
    )


def format_cbg_gold_session_alert(
    error_code: str,
    message: str,
    *,
    server_label: str = "",
    dashboard_url: str = "",
    now: datetime | None = None,
) -> FormattedCbgGoldAlert:
    """Format an actionable alert when CBG login expires or triggers CAPTCHA."""
    now_str = (now or datetime.now()).strftime("%m-%d %H:%M")
    srv_tag = f"[{server_label}] " if server_label else ""

    if error_code == "CAPTCHA_AUTH":
        title = "藏宝阁金币号监控：触发验证码，需手动验证"
        action_hint = "请打开 Mac 桌面端「金币号监控」点击「登录 / 刷新藏宝阁」完成验证并同步 Cookie。"
    elif error_code == "SESSION_MISSING":
        title = "藏宝阁金币号监控：尚未同步登录态"
        action_hint = "请打开 Mac 桌面端「金币号监控」点击「登录 / 刷新藏宝阁」登录一次并同步 Cookie。"
    else:
        title = "藏宝阁金币号监控：登录态已过期，请刷新"
        action_hint = "请打开 Mac 桌面端「金币号监控」重新登录藏宝阁并同步 Cookie。"

    subtitle = f"{srv_tag}{error_code} · {now_str}"
    body = f"[{now_str}] {srv_tag}藏宝阁金币号扫描已安全中止（不尝试绕过验证）：\n原因：{error_code} - {message}\n处理：{action_hint}"
    bark_url = _build_cbg_gold_hash_url(dashboard_url)
    return FormattedCbgGoldAlert(
        title=title,
        subtitle=subtitle,
        body=body,
        bark_url=bark_url,
        listing_count=0,
        should_send=True,
        event="cbg_gold_session_alert",
    )


def dispatch_cbg_gold_session_alert(
    notifier: MultiChannelNotifier,
    error_code: str,
    message: str,
    *,
    cooldown_minutes: int = 360,
    server_label: str = "",
    dashboard_url: str = "",
    now: float | None = None,
) -> tuple[bool, list[ChannelDeliveryResult]]:
    """Dispatch CBG session-expired / CAPTCHA alert with independent cooldown deduplication."""
    cooldown_key = f"cbg_gold_session:{error_code}"
    if notifier.alert_store is not None:
        if not notifier.alert_store.should_send(
            cooldown_key,
            cooldown_minutes=cooldown_minutes,
            now=now,
        ):
            return False, []

    dt = datetime.fromtimestamp(now) if now is not None else datetime.now()
    formatted = format_cbg_gold_session_alert(
        error_code,
        message,
        server_label=server_label,
        dashboard_url=dashboard_url,
        now=dt,
    )
    results = notifier.send(
        formatted.title,
        formatted.body,
        subtitle=formatted.subtitle,
        event=formatted.event,
        extra_data={"error_code": error_code, "message": message, "server": server_label},
        bark_url=formatted.bark_url or None,
    )
    if notifier.alert_store is not None and (not results or any(r.ok for r in results)):
        notifier.alert_store.record_sent(cooldown_key, message, now=now)
    return True, results
