"""Unit tests for message formatting, HTTP notification channels, and cooldown deduplication."""

from __future__ import annotations

from datetime import datetime
import json
from pathlib import Path
import ssl
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch
import urllib.error

_TOOLS_ROOT = Path(__file__).resolve().parents[1]
_SRC_DIR = str(_TOOLS_ROOT / "src")
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

from stall_monitor.config import NotificationsConfig
from stall_monitor.detector import VacancyResult
from stall_monitor.notifier import (
    AlertCooldownStore,
    MultiChannelNotifier,
    _build_ssl_context,
    _http_post_json,
    _normalize_bark_key,
    format_vacancy_report,
    load_previous_vacant_keys,
    resolve_serverchan_url,
)


def _make_vacancy(
    category: str,
    item_name: str,
    *,
    is_vacant: bool,
    occupied: int,
    prices: list[int] | None = None,
    page: tuple[int, int] = (1, 1),
) -> VacancyResult:
    p = list(prices or [])
    return VacancyResult(
        category=category,
        item_name=item_name,
        is_vacant=is_vacant,
        occupied_slots=occupied,
        empty_slots=max(0, 8 - occupied),
        page_current=page[0],
        page_total=page[1],
        pagination_text=f"{page[0]}/{page[1]}",
        prices=p,
        min_price=min(p) if p else None,
        max_price=max(p) if p else None,
    )


class _FakeHTTPResponse:
    def __init__(self, status: int, body: dict[str, object] | str) -> None:
        self.status = status
        raw = json.dumps(body, ensure_ascii=False) if isinstance(body, dict) else body
        self._raw = raw.encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def getcode(self) -> int:
        return self.status

    def __enter__(self) -> "_FakeHTTPResponse":
        return self

    def __exit__(self, exc_type: object, exc: object, tb: object) -> None:
        return None


class TestVacancyReportFormatting(unittest.TestCase):
    """Tests grouping by 3 categories, slot/price formatting, [新增]/[持续] diffing, and silence."""

    def test_silent_when_zero_vacancies_by_default(self) -> None:
        full_only = [
            _make_vacancy("低级兽诀", "魔之心", is_vacant=False, occupied=8, prices=[4200], page=(1, 4)),
            _make_vacancy("低级内丹", "护佑", is_vacant=False, occupied=8, prices=[4315], page=(1, 3)),
        ]
        alert = format_vacancy_report(full_only, notify_on_empty=False)
        self.assertFalse(alert.should_send)
        self.assertEqual(alert.vacant_count, 0)
        self.assertEqual(alert.new_count, 0)
        self.assertEqual(alert.continued_count, 0)

        alert_notify_empty = format_vacancy_report(full_only, notify_on_empty=True)
        self.assertTrue(alert_notify_empty.should_send)
        self.assertEqual(alert_notify_empty.vacant_count, 0)

    def test_grouped_three_categories_with_diffing_and_price_ranges(self) -> None:
        results = [
            _make_vacancy("低级兽诀", "迟钝", is_vacant=True, occupied=4, prices=[4365, 5100, 6060]),
            _make_vacancy("低级兽诀", "魔之心", is_vacant=False, occupied=8, prices=[4200], page=(1, 4)),
            _make_vacancy("低级内丹", "愤恨", is_vacant=True, occupied=7, prices=[4341, 4678]),
            _make_vacancy("法宝", "清心咒·精华", is_vacant=True, occupied=7, prices=[11519, 15274]),
            _make_vacancy("法宝", "苍白纸人·精华", is_vacant=True, occupied=0, prices=[], page=(0, 0)),
        ]
        prev_keys = {("低级内丹", "愤恨")}
        fixed_time = datetime(2026, 12, 28, 19, 0)
        alert = format_vacancy_report(
            results,
            previous_vacant_keys=prev_keys,
            scanned_at=fixed_time,
        )

        self.assertTrue(alert.should_send)
        self.assertEqual(alert.vacant_count, 4)
        self.assertEqual(alert.new_count, 3)
        self.assertEqual(alert.continued_count, 1)
        self.assertIn("4个空位", alert.title)
        self.assertIn("新增3", alert.title)

        # Grouped headings in canonical order
        idx_sj = alert.body.index("【低级兽诀】")
        idx_nd = alert.body.index("【低级内丹】")
        idx_fb = alert.body.index("【法宝精华】")
        self.assertTrue(idx_sj < idx_nd < idx_fb)

        # Exact formatting & diff tags
        self.assertIn("[新增] 迟钝 | 4/8 (空4位) | 4,365~6,060", alert.body)
        self.assertIn("[持续] 愤恨 | 7/8 (空1位) | 4,341~4,678", alert.body)
        self.assertIn("[新增] 清心咒·精华 | 7/8 (空1位) | 单价 11,519~15,274", alert.body)
        self.assertIn("[新增] 苍白纸人·精华 | 0/8 (空8位) | 暂无上架", alert.body)
        self.assertNotIn("魔之心", alert.body)

    def test_load_previous_vacant_keys_from_state_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            state_path = Path(tmpdir) / "latest.json"
            state_path.write_text(
                json.dumps(
                    {
                        "vacancies": [
                            {"category": "低级兽决", "item_name": "迟钝"},
                            {"category": "法宝精华", "item_name": "清心咒·精华"},
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            keys = load_previous_vacant_keys(state_path)
            self.assertEqual(keys, {("低级兽诀", "迟钝"), ("法宝", "清心咒·精华")})


class TestHTTPNotificationPayloads(unittest.TestCase):
    """Mocks urllib.request.urlopen to verify all 6 HTTP channels' URLs, payloads, headers, and errors."""

    def _capture_requests(self, fake_responses: dict[str, _FakeHTTPResponse]):
        captured: list[dict[str, object]] = []

        def _fake_urlopen(req, timeout=12, context=None):
            url = req.full_url
            raw_data = req.data.decode("utf-8") if req.data else ""
            payload = json.loads(raw_data) if raw_data else {}
            headers = {k.lower(): v for k, v in req.header_items()}
            captured.append(
                {
                    "url": url,
                    "method": req.get_method(),
                    "headers": headers,
                    "payload": payload,
                    "timeout": timeout,
                    "context": context,
                }
            )
            for pattern, resp in fake_responses.items():
                if pattern in url:
                    return resp
            return _FakeHTTPResponse(200, {"code": 200})

        return captured, _fake_urlopen

    def test_all_six_http_channels_payloads_and_isolation(self) -> None:
        cfg = NotificationsConfig(
            timeout_seconds=9,
            macos={"enabled": False, "sound": "Glass"},
            bark={
                "enabled": True,
                "server_url": "https://api.day.app",
                "device_key": "KEY_BARK_123",
                "push_url": "",
                "sound": "bell",
                "group": "梦幻摆摊",
                "level": "timeSensitive",
            },
            pushplus={
                "enabled": True,
                "token": "TOKEN_PP_456",
                "template": "txt",
                "topic": "team_a",
                "channel": "wechat",
            },
            serverchan={
                "enabled": True,
                "sendkey": "SCT999888ABC",
                "url": "",
            },
            wxpusher={
                "enabled": True,
                "app_token": "AT_WXP_777",
                "uids": ["UID_001", "UID_002"],
            },
            wecom_webhook={
                "enabled": True,
                "webhook_url": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=WECOM_KEY",
                "msgtype": "text",
            },
            custom_webhook={
                "enabled": True,
                "url": "https://hooks.example.test/mhxy",
                "headers": {"Authorization": "Bearer SECRET_TOK", "X-Custom": "yes"},
            },
        )

        responses = {
            "api.day.app": _FakeHTTPResponse(200, {"code": 200, "message": "success"}),
            "pushplus.plus": _FakeHTTPResponse(200, {"code": 200, "msg": "请求成功"}),
            "sctapi.ftqq.com": _FakeHTTPResponse(200, {"code": 0, "message": ""}),
            "wxpusher.zjiecode.com": _FakeHTTPResponse(200, {"code": 1000, "msg": "处理成功"}),
            "qyapi.weixin.qq.com": _FakeHTTPResponse(200, {"errcode": 0, "errmsg": "ok"}),
            "hooks.example.test": _FakeHTTPResponse(200, {"ok": True}),
        }
        captured, fake_open = self._capture_requests(responses)

        notifier = MultiChannelNotifier(cfg)
        with patch("urllib.request.urlopen", side_effect=fake_open):
            results = notifier.send(
                "梦幻摆摊空位提醒：1个空位",
                "[新增] 迟钝 | 4/8 (空4位) | 4,365~6,060",
                subtitle="本服摆摊",
                event="vacancy_alert",
                extra_data={"vacant_count": 1},
            )

        self.assertEqual(len(results), 6)
        self.assertTrue(all(r.ok for r in results), f"Unexpected failure: {results}")

        by_host = {str(item["url"]): item for item in captured}

        # 1. Bark
        bark_req = next(v for u, v in by_host.items() if "api.day.app/KEY_BARK_123" in u)
        self.assertEqual(bark_req["payload"]["title"], "梦幻摆摊空位提醒：1个空位")
        self.assertEqual(bark_req["payload"]["subtitle"], "本服摆摊")
        self.assertEqual(bark_req["payload"]["sound"], "bell")
        self.assertEqual(bark_req["payload"]["group"], "梦幻摆摊")
        self.assertEqual(bark_req["payload"]["level"], "timeSensitive")

        # 2. PushPlus
        pp_req = next(v for u, v in by_host.items() if "pushplus.plus/send" in u)
        self.assertEqual(pp_req["payload"]["token"], "TOKEN_PP_456")
        self.assertEqual(pp_req["payload"]["template"], "txt")
        self.assertEqual(pp_req["payload"]["topic"], "team_a")
        self.assertEqual(pp_req["payload"]["channel"], "wechat")
        self.assertIn("迟钝", pp_req["payload"]["content"])

        # 3. Server酱 (Turbo)
        sc_req = next(v for u, v in by_host.items() if "sctapi.ftqq.com/SCT999888ABC.send" in u)
        self.assertEqual(sc_req["payload"]["title"], "梦幻摆摊空位提醒：1个空位")
        self.assertIn("迟钝", sc_req["payload"]["desp"])

        # 4. WxPusher
        wxp_req = next(v for u, v in by_host.items() if "wxpusher.zjiecode.com/api/send/message" in u)
        self.assertEqual(wxp_req["payload"]["appToken"], "AT_WXP_777")
        self.assertEqual(wxp_req["payload"]["uids"], ["UID_001", "UID_002"])
        self.assertEqual(wxp_req["payload"]["contentType"], 1)
        self.assertEqual(wxp_req["payload"]["summary"], "梦幻摆摊空位提醒：1个空位")

        # 5. WeCom Webhook
        wecom_req = next(v for u, v in by_host.items() if "qyapi.weixin.qq.com" in u)
        self.assertEqual(wecom_req["payload"]["msgtype"], "text")
        self.assertIn("梦幻摆摊空位提醒：1个空位", wecom_req["payload"]["text"]["content"])
        self.assertIn("迟钝", wecom_req["payload"]["text"]["content"])

        # 6. Custom Webhook
        custom_req = next(v for u, v in by_host.items() if "hooks.example.test/mhxy" in u)
        self.assertEqual(custom_req["headers"]["authorization"], "Bearer SECRET_TOK")
        self.assertEqual(custom_req["headers"]["x-custom"], "yes")
        self.assertEqual(custom_req["payload"]["event"], "vacancy_alert")
        self.assertEqual(custom_req["payload"]["data"]["vacant_count"], 1)

    def test_serverchan_v3_url_and_channel_error_isolation(self) -> None:
        self.assertEqual(
            resolve_serverchan_url("sctp12345tabcdef"),
            "https://12345.push.ft07.com/send/sctp12345tabcdef.send",
        )
        self.assertEqual(
            resolve_serverchan_url("SCT123"),
            "https://sctapi.ftqq.com/SCT123.send",
        )
        self.assertEqual(
            resolve_serverchan_url("SCT123", "https://custom.sc.test/push"),
            "https://custom.sc.test/push",
        )

        # One failing channel must NOT block another enabled channel
        cfg = NotificationsConfig(
            macos={"enabled": False},
            bark={"enabled": True, "server_url": "https://api.day.app", "device_key": "OK_KEY"},
            wecom_webhook={
                "enabled": True,
                "webhook_url": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=BAD",
                "msgtype": "markdown",
            },
        )

        def _mixed_open(req, timeout=12, context=None):
            if "qyapi.weixin.qq.com" in req.full_url:
                raise urllib.error.URLError("simulated network timeout")
            return _FakeHTTPResponse(200, {"code": 200, "message": "success"})

        notifier = MultiChannelNotifier(cfg)
        with patch("urllib.request.urlopen", side_effect=_mixed_open):
            results = notifier.send("Title", "Body")

        by_ch = {r.channel: r for r in results}
        self.assertTrue(by_ch["bark"].ok)
        self.assertFalse(by_ch["wecom_webhook"].ok)
        self.assertIn("simulated network timeout", by_ch["wecom_webhook"].error)


class TestExceptionAlertCooldown(unittest.TestCase):
    """Tests per-error-type cooldown deduplication backed by state/alert_state.json."""

    def test_cooldown_deduplication_and_expiry(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            state_file = Path(tmpdir) / "alert_state.json"
            store = AlertCooldownStore(state_file)

            fake_helper = MagicMock()
            fake_helper.notify_macos.return_value = {"ok": True}

            cfg = NotificationsConfig(macos={"enabled": True, "sound": "Glass"})
            notifier = MultiChannelNotifier(cfg, helper=fake_helper, alert_store=store)

            t0 = 1_700_000_000.0
            # 1st error -> sends alert
            sent1, res1 = notifier.send_exception_alert(
                "client_not_running", "未检测到客户端", cooldown_minutes=120, now=t0
            )
            self.assertTrue(sent1)
            self.assertEqual(len(res1), 1)
            self.assertTrue(res1[0].ok)
            self.assertEqual(fake_helper.notify_macos.call_count, 1)

            # Same error 30 min later -> suppressed by 120-min cooldown!
            sent2, res2 = notifier.send_exception_alert(
                "client_not_running", "未检测到客户端", cooldown_minutes=120, now=t0 + 30 * 60
            )
            self.assertFalse(sent2)
            self.assertEqual(res2, [])
            self.assertEqual(fake_helper.notify_macos.call_count, 1)

            # Different error code immediately -> NOT suppressed!
            sent3, res3 = notifier.send_exception_alert(
                "unrecognized_screen", "断线弹窗", cooldown_minutes=120, now=t0 + 31 * 60
            )
            self.assertTrue(sent3)
            self.assertEqual(len(res3), 1)
            self.assertEqual(fake_helper.notify_macos.call_count, 2)

            # Original error after cooldown expires (120 min + 1 sec) -> sends again!
            sent4, res4 = notifier.send_exception_alert(
                "client_not_running", "仍未检测到客户端", cooldown_minutes=120, now=t0 + 120 * 60 + 1
            )
            self.assertTrue(sent4)
            self.assertEqual(len(res4), 1)
            self.assertEqual(fake_helper.notify_macos.call_count, 3)

            # Verify persisted alert_state.json count
            persisted = json.loads(state_file.read_text(encoding="utf-8"))
            self.assertEqual(persisted["client_not_running"]["count"], 2)
            self.assertEqual(persisted["unrecognized_screen"]["count"], 1)


class TestSSLContextResolution(unittest.TestCase):
    """Tests macOS / Homebrew CA bundle resolution and HTTPS context forwarding."""

    def test_falls_back_to_macos_etc_ssl_cert_pem_when_default_cafile_missing(self) -> None:
        missing_paths = ssl.DefaultVerifyPaths(
            cafile=None,
            capath=None,
            openssl_cafile_env="SSL_CERT_FILE",
            openssl_cafile="/nonexistent/python/etc/openssl/cert.pem",
            openssl_capath_env="SSL_CERT_DIR",
            openssl_capath="/nonexistent/python/etc/openssl/certs",
        )
        sentinel_ctx = object()

        def _fake_isfile(path: str) -> bool:
            return path == "/etc/ssl/cert.pem"

        with patch("ssl.get_default_verify_paths", return_value=missing_paths), \
                patch("os.path.isfile", side_effect=_fake_isfile), \
                patch("ssl.create_default_context", return_value=sentinel_ctx) as mock_create:
            ctx = _build_ssl_context()

        self.assertIs(ctx, sentinel_ctx)
        mock_create.assert_called_once_with(cafile="/etc/ssl/cert.pem")

    def test_falls_back_to_homebrew_cert_when_etc_ssl_missing(self) -> None:
        missing_paths = ssl.DefaultVerifyPaths(
            cafile=None,
            capath=None,
            openssl_cafile_env="SSL_CERT_FILE",
            openssl_cafile="/nonexistent/cert.pem",
            openssl_capath_env="SSL_CERT_DIR",
            openssl_capath="/nonexistent/certs",
        )
        sentinel_ctx = object()

        def _fake_isfile(path: str) -> bool:
            return path == "/opt/homebrew/etc/ca-certificates/cert.pem"

        with patch("ssl.get_default_verify_paths", return_value=missing_paths), \
                patch("os.path.isfile", side_effect=_fake_isfile), \
                patch("ssl.create_default_context", return_value=sentinel_ctx) as mock_create:
            ctx = _build_ssl_context()

        self.assertIs(ctx, sentinel_ctx)
        mock_create.assert_called_once_with(cafile="/opt/homebrew/etc/ca-certificates/cert.pem")

    def test_uses_default_context_when_default_cafile_exists(self) -> None:
        present_paths = ssl.DefaultVerifyPaths(
            cafile="/private/etc/ssl/cert.pem",
            capath=None,
            openssl_cafile_env="SSL_CERT_FILE",
            openssl_cafile="/private/etc/ssl/cert.pem",
            openssl_capath_env="SSL_CERT_DIR",
            openssl_capath="/private/etc/ssl/certs",
        )
        sentinel_ctx = object()

        with patch("ssl.get_default_verify_paths", return_value=present_paths), \
                patch("os.path.isfile", return_value=True), \
                patch("ssl.create_default_context", return_value=sentinel_ctx) as mock_create:
            ctx = _build_ssl_context()

        self.assertIs(ctx, sentinel_ctx)
        mock_create.assert_called_once_with()

    def test_real_context_keeps_tls_verification_enabled(self) -> None:
        ctx = _build_ssl_context()
        if ctx is not None:
            self.assertEqual(ctx.verify_mode, ssl.CERT_REQUIRED)
            self.assertTrue(ctx.check_hostname)

    def test_http_post_json_passes_context_only_for_https(self) -> None:
        seen_calls: list[dict[str, object]] = []
        sentinel_ctx = object()

        def _recording_urlopen(req, **kwargs):
            seen_calls.append({"url": req.full_url, "kwargs": dict(kwargs)})
            return _FakeHTTPResponse(200, {"ok": True})

        with patch("stall_monitor.notifier._build_ssl_context", return_value=sentinel_ctx), \
                patch("urllib.request.urlopen", side_effect=_recording_urlopen):
            _http_post_json("https://api.day.app/KEY", {"title": "t"}, timeout=5)
            _http_post_json("http://127.0.0.1:8080/hook", {"title": "t"}, timeout=5)

        self.assertEqual(len(seen_calls), 2)
        self.assertIs(seen_calls[0]["kwargs"].get("context"), sentinel_ctx)
        self.assertNotIn("context", seen_calls[1]["kwargs"])


class TestBarkMultiRecipientAndKeyParsing(unittest.TestCase):
    """Tests Bark key normalization, multi-friend deduplication, and per-key error isolation."""

    def test_normalize_bark_key_handles_bare_urls_and_curl(self) -> None:
        self.assertEqual(_normalize_bark_key("AbCd1234"), "AbCd1234")
        self.assertEqual(_normalize_bark_key("  /AbCd1234/  "), "AbCd1234")
        self.assertEqual(_normalize_bark_key("https://api.day.app/AbCd1234/"), "AbCd1234")
        self.assertEqual(
            _normalize_bark_key("https://api.day.app/AbCd1234/title/body?sound=bell&group=test"),
            "AbCd1234",
        )
        self.assertEqual(
            _normalize_bark_key("http://bark.example.com:8080/Key_99-aa/hello"),
            "Key_99-aa",
        )
        self.assertEqual(
            _normalize_bark_key("curl -X GET 'https://api.day.app/AbCd1234/测试标题/测试正文?level=active'"),
            "AbCd1234",
        )
        self.assertEqual(
            _normalize_bark_key(
                'curl -X "POST" "https://api.day.app/AbCd1234/" -H \'Content-Type: application/json\''
            ),
            "AbCd1234",
        )
        self.assertEqual(
            _normalize_bark_key(
                'curl -X POST "https://api.day.app/push" -d \'{"device_key": "JsonKey888", "body": "hi"}\''
            ),
            "JsonKey888",
        )
        self.assertEqual(_normalize_bark_key("api.day.app/HostKey77/title"), "HostKey77")
        self.assertEqual(_normalize_bark_key(""), "")
        self.assertEqual(_normalize_bark_key("   "), "")
        self.assertEqual(_normalize_bark_key("https://api.day.app/"), "")

    def test_bark_default_config_has_device_keys_list(self) -> None:
        cfg = NotificationsConfig()
        self.assertEqual(cfg.bark.get("device_keys"), [])

    def test_bark_multi_recipient_dedup_and_all_ok(self) -> None:
        cfg = NotificationsConfig(
            macos={"enabled": False},
            bark={
                "enabled": True,
                "server_url": "https://api.day.app",
                "device_key": "https://api.day.app/MySelfKey01/title/body?sound=bell",
                "device_keys": [
                    "MySelfKey01",
                    "FriendKey02",
                    "curl -X GET 'https://api.day.app/FriendKey03/hi'",
                    "FriendKey02",
                    "",
                ],
                "sound": "bell",
                "group": "梦幻摆摊",
                "level": "active",
            },
        )
        seen_urls: list[str] = []

        def _ok_open(req, timeout=12, context=None):
            seen_urls.append(req.full_url)
            return _FakeHTTPResponse(200, {"code": 200, "message": "success"})

        notifier = MultiChannelNotifier(cfg)
        with patch("urllib.request.urlopen", side_effect=_ok_open):
            results = notifier.send("Title", "Body", subtitle="Sub")

        self.assertEqual(len(results), 1)
        res = results[0]
        self.assertTrue(res.ok)
        self.assertEqual(res.detail, "ok (3/3)")
        self.assertEqual(
            seen_urls,
            [
                "https://api.day.app/MySelfKey01",
                "https://api.day.app/FriendKey02",
                "https://api.day.app/FriendKey03",
            ],
        )

    def test_bark_multi_recipient_partial_failure_isolation(self) -> None:
        cfg = NotificationsConfig(
            macos={"enabled": False},
            bark={
                "enabled": True,
                "server_url": "https://api.day.app",
                "device_key": "",
                "device_keys": [
                    "BadFriendKey1111",
                    "GoodFriendKey2222",
                    "ApiErrFriendKey3333",
                ],
            },
        )
        seen_urls: list[str] = []

        def _mixed_bark_open(req, timeout=12, context=None):
            seen_urls.append(req.full_url)
            if "BadFriendKey1111" in req.full_url:
                raise urllib.error.URLError("simulated timeout")
            if "ApiErrFriendKey3333" in req.full_url:
                return _FakeHTTPResponse(200, {"code": 400, "message": "failed to get device token"})
            return _FakeHTTPResponse(200, {"code": 200, "message": "success"})

        notifier = MultiChannelNotifier(cfg)
        with patch("urllib.request.urlopen", side_effect=_mixed_bark_open):
            results = notifier.send("Title", "Body")

        # All 3 recipients were attempted even though #1 failed!
        self.assertEqual(
            seen_urls,
            [
                "https://api.day.app/BadFriendKey1111",
                "https://api.day.app/GoodFriendKey2222",
                "https://api.day.app/ApiErrFriendKey3333",
            ],
        )
        self.assertEqual(len(results), 1)
        res = results[0]
        self.assertFalse(res.ok)
        self.assertEqual(res.detail, "")
        self.assertIn("1/3 ok", res.error)
        self.assertIn("simulated timeout", res.error)
        self.assertIn("failed to get device token", res.error)
        # Ensure full keys are masked in error output
        self.assertNotIn("BadFriendKey1111", res.error)
        self.assertNotIn("ApiErrFriendKey3333", res.error)


if __name__ == "__main__":
    unittest.main()
