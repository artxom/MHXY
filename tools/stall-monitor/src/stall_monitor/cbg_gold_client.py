"""Polite, read-only CBG search and public role-description client (pure stdlib).

Security & compliance invariants:
- NEVER attempts to solve, retry around, or bypass CAPTCHA/anti-bot checks.
- On `SESSION_TIMEOUT` (status=2 / HTTP 401/403) or `CAPTCHA_AUTH` (status=3 /
  `cbg-robot-block: 1`), immediately aborts the scan, persists a redacted session
  status file (zero cookie values), and returns a structured status for user re-auth.
- Public `get_equip_desc` calls NEVER send cookies and cache payloads on disk.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
import json
import logging
import os
from pathlib import Path
import random
import re
import ssl
import time
from typing import Any, Callable, Mapping, Sequence
import urllib.error
import urllib.parse
import urllib.request

from .cbg_gold_config import CbgGoldConfig, CbgGoldPaths

logger = logging.getLogger(__name__)

CBG_RECOMMEND_URL = "https://my.cbg.163.com/cgi-bin/recommend.py"
CBG_QUERY_URL = "https://my.cbg.163.com/cgi/api/query"
CBG_EQUIP_DESC_URL = "https://my.cbg.163.com/cgi/api/get_equip_desc"
CBG_REFERER_PL = "https://my.cbg.163.com/cgi/mweb/pl"
DEFAULT_MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"
)
DESC_CACHE_MAX_AGE_DAYS = 14
DEFAULT_HTTP_TIMEOUT = 15

# Built-in official MHXY手游 school ID map (verified against game_auto_config.js `info_school`)
SCHOOL_ID_MAP: dict[int, str] = {
    1: "大唐官府",
    2: "方寸山",
    3: "龙宫",
    4: "普陀山",
    5: "阴曹地府",
    6: "狮驼岭",
    7: "魔王寨",
    8: "化生寺",
    9: "月宫",
    11: "女儿村",
    12: "小雷音",
    13: "花果山",
    14: "须弥海",
    15: "盘丝洞",
}

CHANNEL_ORDER: tuple[str, ...] = ("shendoudou", "baoshichui", "gold")

_SAFE_CACHE_NAME_RE = re.compile(r"[^A-Za-z0-9_-]+")
_FALLBACK_CA_FILES: tuple[str, ...] = (
    "/etc/ssl/cert.pem",
    "/opt/homebrew/etc/ca-certificates/cert.pem",
    "/usr/local/etc/ca-certificates/cert.pem",
)

# Signature: (method, url, headers, body_bytes, timeout) -> (http_status, headers_lower, body_bytes)
HttpFetcher = Callable[
    [str, str, Mapping[str, str], bytes | None, int],
    tuple[int, Mapping[str, str], bytes],
]


def _now_iso(now: datetime | None = None) -> str:
    dt = now if now is not None else datetime.now().astimezone()
    return dt.isoformat(timespec="seconds")


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def resolve_school_name(school_id: Any, fallback: str = "") -> str:
    """Resolve MHXY手游 school ID to official Chinese school name."""
    sid = _safe_int(school_id, 0)
    if sid in SCHOOL_ID_MAP:
        return SCHOOL_ID_MAP[sid]
    if fallback:
        return str(fallback).strip()
    return f"门派#{sid}" if sid > 0 else "未知门派"


def _build_ssl_context() -> ssl.SSLContext | None:
    paths = ssl.get_default_verify_paths()
    if (paths.cafile and os.path.isfile(paths.cafile)) or (
        paths.openssl_cafile and os.path.isfile(paths.openssl_cafile)
    ):
        return ssl.create_default_context()
    for candidate in _FALLBACK_CA_FILES:
        if os.path.isfile(candidate):
            return ssl.create_default_context(cafile=candidate)
    return None


def default_http_fetch(
    method: str,
    url: str,
    headers: Mapping[str, str],
    body: bytes | None,
    timeout: int,
) -> tuple[int, dict[str, str], bytes]:
    """Stdlib HTTPS fetcher with verified TLS (macOS CA fallback) and clean HTTPError handling."""
    req = urllib.request.Request(
        url,
        data=body,
        headers={str(k): str(v) for k, v in headers.items()},
        method=method.upper(),
    )
    open_kwargs: dict[str, Any] = {"timeout": timeout}
    if url.lower().startswith("https://"):
        ctx = _build_ssl_context()
        if ctx is not None:
            open_kwargs["context"] = ctx
    try:
        with urllib.request.urlopen(req, **open_kwargs) as resp:
            status = int(getattr(resp, "status", None) or resp.getcode() or 200)
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            data = resp.read()
            return status, resp_headers, data
    except urllib.error.HTTPError as exc:
        resp_headers = {k.lower(): v for k, v in exc.headers.items()} if exc.headers else {}
        try:
            data = exc.read()
        except Exception:
            data = b""
        return int(exc.code), resp_headers, data


class CbgSessionError(RuntimeError):
    """Raised when CBG reports missing/expired login session or CAPTCHA/anti-bot block."""

    def __init__(self, status: str, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status  # "session_missing" | "session_expired" | "captcha_required"
        self.code = code
        self.message = message


class CbgClientError(RuntimeError):
    """Raised on network/transport or unexpected CBG API errors."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class LoadedCbgSession:
    present: bool
    cookie_header: str
    cookie_count: int
    user_agent: str
    updated_at: str | None
    raw_status: str = "missing"


def load_cbg_session(session_path: str | Path) -> LoadedCbgSession:
    """Load private local CBG cookies from `state/cbg_session.json` without logging secrets."""
    path = Path(session_path)
    if not path.exists():
        return LoadedCbgSession(
            present=False,
            cookie_header="",
            cookie_count=0,
            user_agent=DEFAULT_MOBILE_UA,
            updated_at=None,
            raw_status="missing",
        )
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return LoadedCbgSession(
            present=False,
            cookie_header="",
            cookie_count=0,
            user_agent=DEFAULT_MOBILE_UA,
            updated_at=None,
            raw_status="missing",
        )
    if not isinstance(data, Mapping):
        return LoadedCbgSession(
            present=False,
            cookie_header="",
            cookie_count=0,
            user_agent=DEFAULT_MOBILE_UA,
            updated_at=None,
            raw_status="missing",
        )

    cookies_list = data.get("cookies") if isinstance(data.get("cookies"), list) else []
    cookie_header = str(data.get("cookie_header") or "").strip()
    if not cookie_header and cookies_list:
        parts: list[str] = []
        for entry in cookies_list:
            if not isinstance(entry, Mapping):
                continue
            name = str(entry.get("name") or "").strip()
            val = entry.get("value")
            if name and val is not None:
                parts.append(f"{name}={val}")
        cookie_header = "; ".join(parts)

    if cookies_list:
        cookie_count = sum(1 for c in cookies_list if isinstance(c, Mapping) and str(c.get("name") or "").strip())
    elif cookie_header:
        cookie_count = sum(1 for seg in cookie_header.split(";") if "=" in seg and seg.split("=", 1)[0].strip())
    else:
        cookie_count = 0

    user_agent = str(data.get("user_agent") or "").strip() or DEFAULT_MOBILE_UA
    updated_at = str(data.get("updated_at") or "").strip() or None
    raw_status = str(data.get("status") or ("unknown" if cookie_header else "missing")).strip()

    return LoadedCbgSession(
        present=bool(cookie_header and cookie_count > 0),
        cookie_header=cookie_header,
        cookie_count=cookie_count,
        user_agent=user_agent,
        updated_at=updated_at,
        raw_status=raw_status,
    )


def write_session_status(
    status_path: str | Path,
    *,
    status: str,
    checked_at: str | None,
    session_updated_at: str | None,
    cookie_count: int,
    last_error_code: str = "",
    last_error_msg: str = "",
) -> dict[str, Any]:
    """Atomically write redacted `state/cbg_session_status.json` (strictly zero cookie values)."""
    normalized_status = status
    if normalized_status == "session_missing":
        normalized_status = "missing"
    elif normalized_status == "session_expired":
        normalized_status = "expired"
    if normalized_status not in ("valid", "missing", "expired", "captcha_required", "unknown"):
        normalized_status = "unknown"

    payload: dict[str, Any] = {
        "status": normalized_status,
        "checked_at": checked_at,
        "session_updated_at": session_updated_at,
        "cookie_count": max(0, int(cookie_count)),
        "last_error_code": str(last_error_code or ""),
        "last_error_msg": str(last_error_msg or ""),
    }
    target = Path(status_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, target)
    return payload


def read_session_status(
    status_path: str | Path,
    session_path: str | Path | None = None,
) -> dict[str, Any]:
    """Read redacted session status, synthesizing safe defaults if status file is absent."""
    path = Path(status_path)
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, Mapping):
                return {
                    "status": str(data.get("status") or "unknown"),
                    "checked_at": data.get("checked_at"),
                    "session_updated_at": data.get("session_updated_at"),
                    "cookie_count": _safe_int(data.get("cookie_count"), 0),
                    "last_error_code": str(data.get("last_error_code") or ""),
                    "last_error_msg": str(data.get("last_error_msg") or ""),
                }
        except (OSError, json.JSONDecodeError):
            pass

    if session_path is not None:
        loaded = load_cbg_session(session_path)
        return {
            "status": "unknown" if loaded.present else "missing",
            "checked_at": None,
            "session_updated_at": loaded.updated_at,
            "cookie_count": loaded.cookie_count,
            "last_error_code": "",
            "last_error_msg": "",
        }

    return {
        "status": "missing",
        "checked_at": None,
        "session_updated_at": None,
        "cookie_count": 0,
        "last_error_code": "",
        "last_error_msg": "",
    }


def _safe_cache_key(ordersn: str) -> str:
    cleaned = _SAFE_CACHE_NAME_RE.sub("_", str(ordersn or "").strip()).strip("_")
    if not cleaned:
        raise ValueError(f"Invalid ordersn for cache key: {ordersn!r}")
    return cleaned


def prune_desc_cache(
    cache_dir: str | Path,
    *,
    max_age_days: int = DESC_CACHE_MAX_AGE_DAYS,
    now: float | None = None,
) -> int:
    """Remove cached `equip_desc` JSON files older than `max_age_days`."""
    root = Path(cache_dir)
    if not root.exists():
        return 0
    cutoff = (time.time() if now is None else float(now)) - max(1, int(max_age_days)) * 86400.0
    removed = 0
    for entry in root.iterdir():
        if not entry.is_file() or entry.suffix != ".json":
            continue
        try:
            if entry.stat().st_mtime < cutoff:
                entry.unlink()
                removed += 1
        except OSError:
            continue
    return removed


def build_channel_plan(config: CbgGoldConfig) -> list[tuple[str, dict[str, str]]]:
    """Build the ordered list of CBG search channels and their query parameters."""
    base: dict[str, str] = {
        "search_type": "role",
        "serverid": str(config.server.server_id),
    }
    if not config.filters.include_fair_show:
        base["pass_fair_show"] = "1"

    plan: list[tuple[str, dict[str, str]]] = []
    if config.filters.min_shendoudou > 0:
        plan.append(("shendoudou", {**base, "property_item__shendoudou": str(config.filters.min_shendoudou)}))
    if config.filters.min_baoshichui > 0:
        plan.append(("baoshichui", {**base, "property_item__baoshichui": str(config.filters.min_baoshichui)}))
    if config.filters.min_gold_wan > 0:
        plan.append(("gold", {**base, "gold": str(config.filters.min_gold_wan)}))
    return plan


@dataclass
class RawCbgCandidate:
    game_ordersn: str
    raw_item: dict[str, Any]
    matched_channels: list[str] = field(default_factory=list)


@dataclass
class CbgSearchBatchResult:
    status: str  # "ok" | "session_missing" | "session_expired" | "captcha_required" | "error"
    session_status: str  # "valid" | "missing" | "expired" | "captcha_required" | "unknown"
    error_code: str = ""
    error_message: str = ""
    channel_counts: dict[str, int] = field(
        default_factory=lambda: {"shendoudou": 0, "baoshichui": 0, "gold": 0}
    )
    candidates: list[RawCbgCandidate] = field(default_factory=list)
    requests_made: int = 0


def _extract_ordersn(raw_item: Mapping[str, Any]) -> str:
    for key in ("game_ordersn", "ordersn", "eid"):
        val = str(raw_item.get(key) or "").strip()
        if val:
            return val
    return ""


def _inspect_search_response(
    http_status: int,
    headers: Mapping[str, str],
    body: bytes,
) -> dict[str, Any]:
    """Check headers and JSON body for CAPTCHA/anti-bot or session expiry BEFORE returning data."""
    headers_lower = {str(k).lower(): str(v) for k, v in headers.items()}

    if headers_lower.get("cbg-robot-block", "").strip() == "1":
        msg = "触发藏宝阁人机验证，已立即中止扫描，请打开桌面客户端重新验证。"
        try:
            parsed_err = json.loads(body.decode("utf-8", errors="replace"))
            if isinstance(parsed_err, Mapping) and parsed_err.get("msg"):
                msg = str(parsed_err["msg"])
        except json.JSONDecodeError:
            pass
        raise CbgSessionError("captcha_required", "CAPTCHA_AUTH", msg)

    if http_status in (401, 403):
        raise CbgSessionError(
            "session_expired",
            f"HTTP_{http_status}",
            f"藏宝阁接口返回 HTTP {http_status}，登录态可能已失效，请重新登录。",
        )

    if not (200 <= http_status < 300):
        raise CbgClientError(f"HTTP_{http_status}", f"藏宝阁搜索接口异常 (HTTP {http_status})")

    text = body.decode("utf-8", errors="replace")
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise CbgClientError("INVALID_JSON", f"藏宝阁搜索返回非 JSON 响应: {exc}") from exc

    if not isinstance(payload, dict):
        raise CbgClientError("INVALID_PAYLOAD", "藏宝阁搜索响应根节点不是 JSON 对象")

    status_num = payload.get("status")
    status_code = str(payload.get("status_code") or "").strip().upper()
    msg = str(payload.get("msg") or "").strip()

    if status_num == 3 or status_code == "CAPTCHA_AUTH":
        raise CbgSessionError(
            "captcha_required",
            "CAPTCHA_AUTH",
            msg or "请输入验证码！已立即中止扫描。",
        )
    if status_num == 2 or status_code == "SESSION_TIMEOUT":
        raise CbgSessionError(
            "session_expired",
            "SESSION_TIMEOUT",
            msg or "登录超时，请打开桌面客户端重新登录藏宝阁。",
        )
    if status_num is not None and _safe_int(status_num, 1) != 1:
        raise CbgClientError(
            status_code or f"CBG_STATUS_{status_num}",
            msg or f"藏宝阁接口返回异常状态 status={status_num}",
        )

    return payload


class CbgGoldClient:
    """Polite CBG search + public `equip_desc` client with disk caching."""

    def __init__(
        self,
        paths: CbgGoldPaths,
        *,
        timeout_seconds: int = DEFAULT_HTTP_TIMEOUT,
        http_fetch: HttpFetcher | None = None,
        sleep_fn: Callable[[float], None] | None = None,
        rng: random.Random | None = None,
        prefer_query_fallback_on_5xx: bool = True,
    ) -> None:
        self.paths = paths
        self.timeout_seconds = max(5, int(timeout_seconds))
        self.http_fetch = http_fetch or default_http_fetch
        self.sleep_fn = sleep_fn or time.sleep
        self.rng = rng or random.Random()
        self.prefer_query_fallback_on_5xx = prefer_query_fallback_on_5xx

    def _polite_sleep(self, min_sec: float, max_sec: float) -> None:
        lo = max(0.0, float(min_sec))
        hi = max(lo, float(max_sec))
        if hi <= 0.0:
            return
        delay = lo if hi == lo else self.rng.uniform(lo, hi)
        if delay > 0.0:
            self.sleep_fn(delay)

    def _search_page_recommend(
        self,
        session: LoadedCbgSession,
        channel_params: Mapping[str, str],
        page: int,
    ) -> dict[str, Any]:
        form_params: dict[str, str] = {
            "act": "recommd_by_role",
            "search_type": "role",
            "count": "15",
            "client_type": "h5",
            "page": str(page),
            **channel_params,
        }
        body = urllib.parse.urlencode(form_params).encode("utf-8")
        headers = {
            "User-Agent": session.user_agent,
            "Accept": "application/json, text/javascript, */*; q=0.01",
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
            "Origin": "https://my.cbg.163.com",
            "Referer": CBG_REFERER_PL,
            "Cookie": session.cookie_header,
        }
        status, resp_headers, resp_body = self.http_fetch(
            "POST",
            CBG_RECOMMEND_URL,
            headers,
            body,
            self.timeout_seconds,
        )
        return _inspect_search_response(status, resp_headers, resp_body)

    def _search_page_query(
        self,
        session: LoadedCbgSession,
        channel_params: Mapping[str, str],
        page: int,
    ) -> dict[str, Any]:
        query_params: dict[str, str] = {
            "search_type": "role",
            "client_type": "h5",
            "page": str(page),
            **channel_params,
        }
        url = f"{CBG_QUERY_URL}?{urllib.parse.urlencode(query_params)}"
        headers = {
            "User-Agent": session.user_agent,
            "Accept": "application/json, text/javascript, */*; q=0.01",
            "X-Requested-With": "XMLHttpRequest",
            "Referer": CBG_REFERER_PL,
            "Cookie": session.cookie_header,
        }
        status, resp_headers, resp_body = self.http_fetch(
            "GET",
            url,
            headers,
            None,
            self.timeout_seconds,
        )
        return _inspect_search_response(status, resp_headers, resp_body)

    def _search_page(
        self,
        session: LoadedCbgSession,
        channel_params: Mapping[str, str],
        page: int,
    ) -> dict[str, Any]:
        """Primary `POST /cgi-bin/recommend.py` with non-auth fallback to `GET /cgi/api/query`.

        Auth/CAPTCHA errors (`CbgSessionError`) ALWAYS propagate immediately without fallback.
        """
        try:
            return self._search_page_recommend(session, channel_params, page)
        except CbgSessionError:
            raise
        except CbgClientError as exc:
            if self.prefer_query_fallback_on_5xx and exc.code in ("HTTP_404", "HTTP_500", "HTTP_502", "HTTP_503", "HTTP_504"):
                logger.warning("recommend.py returned %s; falling back once to /cgi/api/query", exc.code)
                return self._search_page_query(session, channel_params, page)
            raise

    def search_all_channels(
        self,
        config: CbgGoldConfig,
        *,
        now: datetime | None = None,
    ) -> CbgSearchBatchResult:
        """Run the 3 serialized search channels, deduplicate by `game_ordersn`, and record session status."""
        checked_at = _now_iso(now)
        session = load_cbg_session(self.paths.session_path)
        if not session.present:
            write_session_status(
                self.paths.session_status_path,
                status="missing",
                checked_at=checked_at,
                session_updated_at=session.updated_at,
                cookie_count=session.cookie_count,
                last_error_code="SESSION_MISSING",
                last_error_msg="尚未同步藏宝阁登录态，请先在桌面客户端登录并同步 Cookie。",
            )
            return CbgSearchBatchResult(
                status="session_missing",
                session_status="missing",
                error_code="SESSION_MISSING",
                error_message="尚未同步藏宝阁登录态，请先在桌面客户端登录并同步 Cookie。",
            )

        plan = build_channel_plan(config)
        channel_counts: dict[str, int] = {"shendoudou": 0, "baoshichui": 0, "gold": 0}
        by_ordersn: dict[str, RawCbgCandidate] = {}
        requests_made = 0

        try:
            for ch_name, ch_params in plan:
                for page in range(1, config.filters.max_pages_per_channel + 1):
                    if requests_made > 0:
                        self._polite_sleep(
                            config.schedule.request_delay_min_sec,
                            config.schedule.request_delay_max_sec,
                        )
                    requests_made += 1
                    payload = self._search_page(session, ch_params, page)

                    items_raw = payload.get("equip_list")
                    if not isinstance(items_raw, list):
                        items_raw = payload.get("result")
                    items = items_raw if isinstance(items_raw, list) else []

                    for item in items:
                        if not isinstance(item, Mapping):
                            continue
                        if not config.filters.include_fair_show and _safe_int(item.get("pass_fair_show"), 1) == 0:
                            continue
                        is_draw = bool(item.get("is_random_draw_period")) or (
                            _safe_int(item.get("random_draw_status"), 0) == 1
                        )
                        if not config.filters.include_draw_period and is_draw:
                            continue

                        ordersn = _extract_ordersn(item)
                        if not ordersn:
                            continue
                        channel_counts[ch_name] += 1
                        existing = by_ordersn.get(ordersn)
                        if existing is None:
                            by_ordersn[ordersn] = RawCbgCandidate(
                                game_ordersn=ordersn,
                                raw_item=dict(item),
                                matched_channels=[ch_name],
                            )
                        else:
                            if ch_name not in existing.matched_channels:
                                existing.matched_channels.append(ch_name)

                    paging = payload.get("paging") if isinstance(payload.get("paging"), Mapping) else {}
                    pager = payload.get("pager") if isinstance(payload.get("pager"), Mapping) else {}
                    total_pages = _safe_int(paging.get("total_pages") or pager.get("total_pages"), 0)
                    is_last = bool(payload.get("is_last_page") or paging.get("is_last_page") or not items)
                    if is_last or (total_pages > 0 and page >= total_pages):
                        break
        except CbgSessionError as exc:
            redacted = write_session_status(
                self.paths.session_status_path,
                status=exc.status,
                checked_at=checked_at,
                session_updated_at=session.updated_at,
                cookie_count=session.cookie_count,
                last_error_code=exc.code,
                last_error_msg=exc.message,
            )
            return CbgSearchBatchResult(
                status=exc.status,
                session_status=redacted["status"],
                error_code=exc.code,
                error_message=exc.message,
                channel_counts=channel_counts,
                candidates=[],
                requests_made=requests_made,
            )
        except (CbgClientError, urllib.error.URLError, OSError, TimeoutError) as exc:
            code = exc.code if isinstance(exc, CbgClientError) else "NETWORK_ERROR"
            msg = exc.message if isinstance(exc, CbgClientError) else str(exc)
            return CbgSearchBatchResult(
                status="error",
                session_status="unknown",
                error_code=code,
                error_message=msg,
                channel_counts=channel_counts,
                candidates=[],
                requests_made=requests_made,
            )

        write_session_status(
            self.paths.session_status_path,
            status="valid",
            checked_at=checked_at,
            session_updated_at=session.updated_at,
            cookie_count=session.cookie_count,
            last_error_code="",
            last_error_msg="",
        )

        # Normalize matched_channels ordering deterministically
        candidates: list[RawCbgCandidate] = []
        for cand in by_ordersn.values():
            cand.matched_channels = [c for c in CHANNEL_ORDER if c in cand.matched_channels]
            candidates.append(cand)

        return CbgSearchBatchResult(
            status="ok",
            session_status="valid",
            channel_counts=channel_counts,
            candidates=candidates,
            requests_made=requests_made,
        )

    def fetch_equip_desc(
        self,
        server_id: int | str,
        ordersn: str,
        *,
        use_cache: bool = True,
    ) -> tuple[dict[str, Any], bool]:
        """Fetch public role `equip_desc` (no cookies) with on-disk caching.

        Returns `(raw_desc_dict, from_cache)`.
        """
        cache_dir = self.paths.desc_cache_dir
        cache_file = cache_dir / f"{_safe_cache_key(ordersn)}.json"

        if use_cache and cache_file.exists():
            try:
                cached = json.loads(cache_file.read_text(encoding="utf-8"))
                if isinstance(cached, dict) and ("equip_desc" in cached or "basic" in cached):
                    return cached, True
            except (OSError, json.JSONDecodeError):
                pass

        qs = urllib.parse.urlencode({"serverid": str(server_id), "ordersn": str(ordersn)})
        url = f"{CBG_EQUIP_DESC_URL}?{qs}"
        headers = {
            "User-Agent": DEFAULT_MOBILE_UA,
            "Accept": "application/json, text/plain, */*",
            "Referer": f"https://my.cbg.163.com/cgi/mweb/equip/{server_id}/{ordersn}",
        }
        status, _resp_headers, body = self.http_fetch("GET", url, headers, None, self.timeout_seconds)
        if not (200 <= status < 300):
            raise CbgClientError(f"DESC_HTTP_{status}", f"拉取角色详情失败 (HTTP {status}): {ordersn}")

        try:
            parsed = json.loads(body.decode("utf-8", errors="replace"))
        except json.JSONDecodeError as exc:
            raise CbgClientError("DESC_INVALID_JSON", f"角色详情返回非 JSON ({ordersn}): {exc}") from exc

        if not isinstance(parsed, dict) or ("equip_desc" not in parsed and "basic" not in parsed):
            raise CbgClientError("DESC_MISSING_FIELD", f"角色详情缺少 equip_desc ({ordersn})")

        if use_cache:
            cache_dir.mkdir(parents=True, exist_ok=True)
            tmp = cache_file.with_suffix(".tmp")
            tmp.write_text(json.dumps(parsed, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, cache_file)

        return parsed, False
