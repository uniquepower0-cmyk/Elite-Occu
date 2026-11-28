import datetime
import os
import unittest
from unittest.mock import patch

import sync_powerbi_relational as bridge


class _FakeResp:
    def __init__(self, status_code: int, json_body=None, text: str = ""):
        self.status_code = status_code
        self._json = json_body if json_body is not None else {}
        self.text = text

    def json(self):
        return self._json


class TestMirrorAndRolloverBridge(unittest.TestCase):
    def setUp(self):
        bridge._APP_NODE_HEALTH_CACHE.clear()

    def test_get_app_base_urls_combines_primary_mirror_and_deduplicates(self):
        env = {
            "APP_URL": "https://elite-occu.vercel.app/",
            "MIRROR_APP_URL": "https://elite-occu-mirror.vercel.app/",
            "APP_URLS": "https://elite-occu.vercel.app, https://elite-occu-gateway.pages.dev/, https://elite-backup.vercel.app/",
        }
        with patch.dict(os.environ, env, clear=False):
            urls = bridge.get_app_base_urls()
        self.assertEqual(
            urls,
            [
                "https://elite-occu.vercel.app",
                "https://elite-occu-mirror.vercel.app",
                "https://elite-backup.vercel.app",
            ],
        )

    def test_get_app_base_urls_defaults_to_permanent_mirror_and_supports_opt_out(self):
        with patch.dict(os.environ, {"APP_URL": "", "MIRROR_APP_URL": "", "APP_URLS": ""}, clear=False):
            self.assertEqual(
                bridge.get_app_base_urls(),
                [
                    "https://elite-occu.vercel.app",
                    "https://elite-occu-mirror.vercel.app",
                ],
            )
        with patch.dict(os.environ, {"APP_URL": "", "MIRROR_APP_URL": "none", "APP_URLS": ""}, clear=False):
            self.assertEqual(bridge.get_app_base_urls(), ["https://elite-occu.vercel.app"])

    def test_dispatch_vip_sync_events_fails_over_from_primary_to_mirror_once(self):
        env = {
            "APP_URL": "https://primary.vercel.app",
            "MIRROR_APP_URL": "https://mirror.vercel.app",
            "APP_URLS": "",
            "VIP_SYNC_EVENTS_URL": "",
            "SUPABASE_SERVICE_ROLE_KEY": "test-secret-key",
        }

        def fake_get(url, timeout=3):
            if "primary.vercel.app" in url:
                return _FakeResp(503, text="quota exceeded")
            return _FakeResp(200, {"ok": True, "node": "mirror", "ts": 123})

        posted_urls: list[str] = []

        def fake_post(url, data=None, headers=None, timeout=15):
            posted_urls.append(url)
            return _FakeResp(200, {"sentDischarges": 1, "sentAdmissions": 0, "paused": False})

        with patch.dict(os.environ, env, clear=False):
            ok = bridge.dispatch_vip_sync_events_to_vercel(
                discharges=[{"name": "VIP Patient", "room": "405", "mrn": "1001", "contractor": "AXA"}],
                admissions=[],
                post_fn=fake_post,
                get_fn=fake_get,
            )

        self.assertTrue(ok)
        # Must send to mirror ONLY (never both primary and mirror)
        self.assertEqual(posted_urls, ["https://mirror.vercel.app/api/whatsapp/vip-sync-events"])

    def test_dispatch_vip_sync_events_falls_back_when_primary_post_fails(self):
        env = {
            "APP_URL": "https://primary.vercel.app",
            "MIRROR_APP_URL": "https://mirror.vercel.app",
            "APP_URLS": "",
            "VIP_SYNC_EVENTS_URL": "",
            "SUPABASE_SERVICE_ROLE_KEY": "test-secret-key",
        }

        def fake_get(url, timeout=3):
            node = "primary" if "primary.vercel.app" in url else "mirror"
            return _FakeResp(200, {"ok": True, "node": node, "ts": 123})

        posted_urls: list[str] = []

        def fake_post(url, data=None, headers=None, timeout=15):
            posted_urls.append(url)
            if "primary.vercel.app" in url:
                return _FakeResp(502, text="bad gateway")
            return _FakeResp(200, {"sentDischarges": 0, "sentAdmissions": 1, "paused": False})

        with patch.dict(os.environ, env, clear=False):
            ok = bridge.dispatch_vip_sync_events_to_vercel(
                discharges=[],
                admissions=[{"name": "VIP New", "room": "401", "mrn": "2002", "physician": "Dr. X"}],
                post_fn=fake_post,
                get_fn=fake_get,
            )

        self.assertTrue(ok)
        self.assertEqual(
            posted_urls,
            [
                "https://primary.vercel.app/api/whatsapp/vip-sync-events",
                "https://mirror.vercel.app/api/whatsapp/vip-sync-events",
            ],
        )

    def test_should_skip_redundant_opd_purge_preserves_app_purge_and_manual_uploads(self):
        self.assertTrue(
            bridge.should_skip_redundant_opd_purge(
                {"opdDate": "2026-11-29", "items": [], "source": "app_auto_purge"},
                "2026-11-29",
            )
        )
        self.assertTrue(
            bridge.should_skip_redundant_opd_purge(
                {"opdDate": "2026-11-29", "items": [{"doctor": "Dr. A"}], "source": "manual"},
                "2026-11-29",
            )
        )
        self.assertFalse(
            bridge.should_skip_redundant_opd_purge(
                {"opdDate": "2026-11-28", "items": [{"doctor": "Dr. Old"}], "source": "powerbi"},
                "2026-11-29",
            )
        )

    def test_get_active_procedure_target_date_advances_at_2359(self):
        dt_before = datetime.datetime(2026, 11, 28, 23, 58, 0)
        dt_at = datetime.datetime(2026, 11, 28, 23, 59, 0)
        dt_after = datetime.datetime(2026, 11, 29, 0, 5, 0)

        self.assertEqual(bridge.get_active_procedure_target_date(dt_before), datetime.date(2026, 11, 28))
        self.assertEqual(bridge.get_active_procedure_target_date(dt_at), datetime.date(2026, 11, 29))
        self.assertEqual(bridge.get_active_procedure_target_date(dt_after), datetime.date(2026, 11, 29))


if __name__ == "__main__":
    unittest.main()
