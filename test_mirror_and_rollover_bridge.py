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

    def test_is_name_match_does_not_collide_repeated_arabic_tokens(self):
        discharged_name = "احمد محمد احمد محمد"
        innocent_patients = [
            "احمد محمد محمد ضيف",
            "محمد علي محمد احمد",
            "محمود محمد احمد عبدالرحيم",
            "محمد احمد محمد عبداللطيف",
            "حسن احمد عبدالمنعم محمد",
            "عزيزه احمد حسين محمد",
        ]
        for innocent in innocent_patients:
            self.assertFalse(
                bridge.is_name_match(innocent, discharged_name),
                f"Expected NO match between {innocent!r} and {discharged_name!r}",
            )
            self.assertFalse(
                bridge.is_name_match(discharged_name, innocent),
                f"Expected NO reverse match between {discharged_name!r} and {innocent!r}",
            )

        # Exact & 3-word prefix truncation of the same person MUST still match
        self.assertTrue(bridge.is_name_match(discharged_name, discharged_name))
        self.assertTrue(bridge.is_name_match("احمد محمد احمد محمد", "احمد محمد احمد"))
        self.assertTrue(bridge.is_name_match("سهير ابراهيم مصطفى صيام", "سهير ابراهيم مصطفى"))

    def test_is_patient_manually_discharged_respects_conflicting_mrns(self):
        manual_names = ["احمد محمد احمد محمد"]
        manual_mrns = {"257306"}
        manual_discharges = [
            {"name": "احمد محمد احمد محمد", "mrn": "257306", "discharge_date": "28-11-2026 15:49", "room": "Bed 405 B"}
        ]

        # Actual discharged patient (matching MRN) MUST be excluded
        self.assertTrue(
            bridge.is_patient_manually_discharged(
                "احمد محمد احمد محمد", "257306", manual_names, manual_mrns,
                admission_date="28-11-2026 10:00", manual_discharges=manual_discharges,
            )
        )

        # Different MRN even with IDENTICAL name must NEVER be excluded
        self.assertFalse(
            bridge.is_patient_manually_discharged(
                "احمد محمد احمد محمد", "999999", manual_names, manual_mrns,
                admission_date="28-11-2026 10:00", manual_discharges=manual_discharges,
            )
        )

        # All 6 innocent patients with different MRNs must NEVER be excluded
        for p_name, p_mrn in [
            ("احمد محمد محمد ضيف", "273310"),
            ("محمد علي محمد احمد", "54665"),
            ("محمود محمد احمد عبدالرحيم", "275733"),
            ("محمد احمد محمد عبداللطيف", "215383"),
            ("حسن احمد عبدالمنعم محمد", "274246"),
            ("عزيزه احمد حسين محمد", "261292"),
        ]:
            self.assertFalse(
                bridge.is_patient_manually_discharged(
                    p_name, p_mrn, manual_names, manual_mrns,
                    admission_date="20-11-2026 10:00", manual_discharges=manual_discharges,
                ),
                f"Innocent patient {p_name} (MRN {p_mrn}) was falsely excluded!",
            )

    def test_fetch_existing_supabase_state_fails_closed_on_network_or_http_error(self):
        class _FailingSession:
            def __init__(self):
                self.calls = 0

            def get(self, url, timeout=30, verify=True):
                self.calls += 1
                raise ConnectionError("mobile Wi-Fi timeout")

        sess = _FailingSession()
        res = bridge.fetch_existing_supabase_state(
            "2026-12-01", session_override=sess, max_retries=2, retry_delay_sec=0
        )
        self.assertFalse(res["fetch_ok"])
        self.assertIn("ConnectionError", res["fetch_error"])
        self.assertFalse(res["is_system_reset"])
        self.assertEqual(sess.calls, 2)

    def test_fetch_existing_supabase_state_retries_and_preserves_daily_records(self):
        class _FlakySession:
            def __init__(self):
                self.calls = 0

            def get(self, url, timeout=30, verify=True):
                self.calls += 1
                if self.calls == 1:
                    return _FakeResp(504, text="gateway timeout")
                if "state/metadata" in url:
                    return _FakeResp(
                        200,
                        [
                            {"path": "state/metadata", "data": {"lastActiveDate": "2026-12-01"}, "updated_at": "2026-12-01T12:00:00Z"},
                            {"path": "state/discharged", "data": {"patients": [{"name": "Patient A", "mrn": "101", "date": "01-12-2026 10:00"}]}, "updated_at": "2026-12-01T12:00:00Z"},
                            {"path": "state/dialysis", "data": {"items": [{"name": "Dialysis A", "room": "Dialysis 1", "date": "01-12-2026 09:00"}]}, "updated_at": "2026-12-01T12:00:00Z"},
                        ],
                    )
                return _FakeResp(
                    200,
                    [
                        {"path": "state/occupancy", "data": {"current": [["hdr"], ["row1"], ["row2"]], "previous": []}, "updated_at": "2026-12-01T12:00:00Z"},
                        {"path": "state/registry", "data": {"patientRoomRegistry": {}}, "updated_at": "2026-12-01T12:00:00Z"},
                    ],
                )

        sess = _FlakySession()
        res = bridge.fetch_existing_supabase_state(
            "2026-12-01", session_override=sess, max_retries=3, retry_delay_sec=0
        )
        self.assertTrue(res["fetch_ok"])
        self.assertEqual(len(res["discharged"]), 1)
        self.assertEqual(len(res["dialysis"]), 1)
        self.assertEqual(sess.calls, 3)


if __name__ == "__main__":
    unittest.main()
