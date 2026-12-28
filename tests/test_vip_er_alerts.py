import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import sync_powerbi_relational as bridge


class TestVipErAlerts(unittest.TestCase):
    def setUp(self):
        bridge._in_memory_or_sightings.clear()
        bridge._in_memory_inpatient_rooms.clear()
        bridge._in_memory_er_beds.clear()
        bridge._in_memory_or_watcher_sent_at.clear()
        bridge._or_watcher_state_loaded = False
        self._prev_vip_text = bridge._in_memory_vip_cases_text
        bridge._in_memory_vip_cases_text = "ساره طه السيد عبداللطيف"

    def tearDown(self):
        bridge._in_memory_or_sightings.clear()
        bridge._in_memory_inpatient_rooms.clear()
        bridge._in_memory_er_beds.clear()
        bridge._in_memory_or_watcher_sent_at.clear()
        bridge._or_watcher_state_loaded = False
        bridge._in_memory_vip_cases_text = self._prev_vip_text

    def test_inpatient_detector_excludes_hmis_er_financial_discharge(self):
        """Regression test for MRN 279015: ER FinancialDischarge must never fire an inpatient VIP discharge."""
        hmis_pending = [
            {
                "mrn": "279015",
                "name": "ساره طه السيد عبداللطيف",
                "bed": "Observation 1",
                "structure": "Emergency (ER)",
                "admission_date": "2026-12-27",
            }
        ]
        records = [
            SimpleNamespace(
                name="ساره طه السيد عبداللطيف",
                bed="405 A",
                mrn="279015",
                clean_mrn="279015",
                physician="Dr. Ali",
                contractor="Allianz",
                admission_date="2026-12-28",
            )
        ]
        prev_inpatient = {
            "mrn:999999": {
                "name": "مريض عادي",
                "mrn": "999999",
                "room": "301 A",
                "seenAt": 1_798_414_000_000,
                "contractor": "Cash",
                "admissionDate": "2026-12-27",
            }
        }
        adms, discs = bridge.detect_fast_vip_admissions_and_discharges(
            records=records,
            prev_inpatient_rooms=prev_inpatient,
            prev_sightings={},
            vip_cases_text="ساره طه السيد عبداللطيف",
            hmis_pending_cases=hmis_pending,
            now_ms=1_798_414_391_000,
            cairo_date_str="2026-12-28",
        )
        self.assertEqual(discs, [])
        # Because ER pending was excluded from hmis_pending_keys, the inpatient admission MUST still fire normally!
        self.assertEqual(len(adms), 1)
        self.assertEqual(adms[0]["room"], "405 A")

    def test_er_admission_and_discharge_lifecycle_with_dedup(self):
        t0 = 1_798_410_000_000
        # 1. Cold start baseline: empty prev_er_beds -> seeds without firing retroactive admission
        adms0, discs0, state0 = bridge.detect_fast_vip_er_admissions_and_discharges(
            er_beds=[
                {
                    "episodeGuid": "ep-existing",
                    "mrn": "111",
                    "name": "مريض غير VIP",
                    "bed": "ER Bed 1",
                    "structure": "ER",
                    "admissionStatus": "Admitted",
                    "physician": "Dr. X",
                }
            ],
            prev_er_beds={},
            vip_cases_text="ساره طه السيد عبداللطيف",
            now_ms=t0,
            cairo_date_str="2026-12-27",
            hmis_snapshot_healthy=True,
        )
        self.assertEqual(adms0, [])
        self.assertEqual(discs0, [])
        self.assertIn("ep:ep-existing", state0)

        # 2. VIP arrives in ER -> fires ER admission
        vip_er = {
            "episodeGuid": "ep-sara-1",
            "mrn": "279015",
            "name": "ساره طه السيد عبداللطيف",
            "bed": "Observation 1",
            "structure": "ER",
            "admissionStatus": "Admitted",
            "physician": "Ahmed Hassan",
            "admission_date": "2026-12-27",
        }
        adms1, discs1, state1 = bridge.detect_fast_vip_er_admissions_and_discharges(
            er_beds=[vip_er],
            prev_er_beds=state0,
            vip_cases_text="ساره طه السيد عبداللطيف",
            now_ms=t0 + 180_000,
            cairo_date_str="2026-12-27",
            hmis_snapshot_healthy=True,
        )
        self.assertEqual(len(adms1), 1)
        self.assertEqual(adms1[0]["room"], "ER")
        self.assertEqual(adms1[0]["episodeGuid"], "ep-sara-1")
        self.assertEqual(discs1, [])

        # 3. MedicalDischarge alone -> must NOT fire ER discharge
        vip_er_med = dict(vip_er, admissionStatus="MedicalDischarge")
        adms2, discs2, state2 = bridge.detect_fast_vip_er_admissions_and_discharges(
            er_beds=[vip_er_med],
            prev_er_beds=state1,
            vip_cases_text="ساره طه السيد عبداللطيف",
            now_ms=t0 + 360_000,
            cairo_date_str="2026-12-27",
            hmis_snapshot_healthy=True,
        )
        self.assertEqual(adms2, [])
        self.assertEqual(discs2, [])
        self.assertIn("ep:ep-sara-1", state2)

        # 4. FinancialDischarge -> fires ER discharge immediately and evicts from tracked map
        vip_er_fin = dict(vip_er, admissionStatus="FinancialDischarge")
        adms3, discs3, state3 = bridge.detect_fast_vip_er_admissions_and_discharges(
            er_beds=[vip_er_fin],
            prev_er_beds=state2,
            vip_cases_text="ساره طه السيد عبداللطيف",
            now_ms=t0 + 540_000,
            cairo_date_str="2026-12-28",
            hmis_snapshot_healthy=True,
        )
        self.assertEqual(adms3, [])
        self.assertEqual(len(discs3), 1)
        self.assertEqual(discs3[0]["source"], "hmis_er_financial_discharge")
        self.assertEqual(discs3[0]["room"], "ER")
        self.assertNotIn("ep:ep-sara-1", state3)

        # 5. Bed vacated on next poll -> state3 no longer tracks ep-sara-1 -> 0 duplicate discharges
        adms4, discs4, _state4 = bridge.detect_fast_vip_er_admissions_and_discharges(
            er_beds=[],
            prev_er_beds=state3,
            vip_cases_text="ساره طه السيد عبداللطيف",
            now_ms=t0 + 720_000,
            cairo_date_str="2026-12-28",
            hmis_snapshot_healthy=True,
        )
        self.assertEqual(adms4, [])
        self.assertEqual(discs4, [])

    def test_er_bed_vacated_fires_only_when_snapshot_healthy(self):
        t0 = 1_798_410_000_000
        prev = {
            "ep:ep-sara-2": {
                "episodeGuid": "ep-sara-2",
                "mrn": "279015",
                "name": "ساره طه السيد عبداللطيف",
                "room": "ER",
                "seenAt": t0,
            }
        }
        # Unhealthy snapshot -> suppressed
        _a1, d1, _s1 = bridge.detect_fast_vip_er_admissions_and_discharges(
            er_beds=[],
            prev_er_beds=prev,
            vip_cases_text="ساره طه السيد عبداللطيف",
            now_ms=t0 + 180_000,
            cairo_date_str="2026-12-28",
            hmis_snapshot_healthy=False,
        )
        self.assertEqual(d1, [])

        # Healthy snapshot -> fires bed_vacated discharge
        _a2, d2, _s2 = bridge.detect_fast_vip_er_admissions_and_discharges(
            er_beds=[],
            prev_er_beds=prev,
            vip_cases_text="ساره طه السيد عبداللطيف",
            now_ms=t0 + 180_000,
            cairo_date_str="2026-12-28",
            hmis_snapshot_healthy=True,
        )
        self.assertEqual(len(d2), 1)
        self.assertEqual(d2[0]["source"], "hmis_er_bed_vacated")
        self.assertEqual(d2[0]["episodeGuid"], "ep-sara-2")

    def test_dispatch_vip_sync_events_includes_er_payload(self):
        captured = {}

        def fake_post(url, data=None, headers=None, timeout=15):
            captured["url"] = url
            captured["body"] = json.loads(data.decode("utf-8"))
            resp = MagicMock()
            resp.status_code = 200
            resp.json.return_value = {
                "success": True,
                "sentDischarges": 0,
                "sentAdmissions": 0,
                "sentErAdmissions": 1,
                "sentErDischarges": 1,
            }
            return resp

        with patch.dict(os.environ, {"SUPABASE_SERVICE_ROLE_KEY": "test-secret"}):
            ok = bridge.dispatch_vip_sync_events_to_vercel(
                discharges=[],
                admissions=[],
                er_admissions=[
                    {
                        "name": "ساره طه السيد عبداللطيف",
                        "room": "ER",
                        "mrn": "279015",
                        "episodeGuid": "ep-1",
                        "physician": "Ahmed Hassan",
                        "contractor": "",
                    }
                ],
                er_discharges=[
                    {
                        "name": "ساره طه السيد عبداللطيف",
                        "room": "ER",
                        "mrn": "279015",
                        "episodeGuid": "ep-1",
                        "contractor": "",
                        "source": "hmis_er_financial_discharge",
                    }
                ],
                post_fn=fake_post,
            )
        self.assertTrue(ok)
        self.assertEqual(len(captured["body"]["erAdmissions"]), 1)
        self.assertEqual(len(captured["body"]["erDischarges"]), 1)
        self.assertEqual(captured["body"]["erAdmissions"][0]["room"], "ER")
        self.assertEqual(captured["body"]["erDischarges"][0]["episodeGuid"], "ep-1")

    def test_watcher_persists_er_dedup_keys_across_polls(self):
        import pandas as pd

        t0 = 1_798_410_000_000
        sent_calls = []

        def fake_vip_sender(discharges=None, admissions=None, er_admissions=None, er_discharges=None):
            sent_calls.append(
                {
                    "discharges": discharges or [],
                    "admissions": admissions or [],
                    "er_admissions": er_admissions or [],
                    "er_discharges": er_discharges or [],
                }
            )
            return True

        df = pd.DataFrame(
            [
                ["Admission Date", "Bed#", "MRN", "Patient Name", "Treating Physician", "Contractor"],
                ["2026-12-27", "301 A", "999999", "مريض عادي", "Dr. Z", "Cash"],
            ]
        )
        with tempfile.TemporaryDirectory() as tmp:
            state_path = os.path.join(tmp, "watcher_state.json")
            # Seed baseline ER bed
            bridge.run_fast_or_transfer_watcher(
                fetch_df_fn=lambda: df,
                fetch_hmis_er_beds_fn=lambda: [
                    {"episodeGuid": "ep-base", "mrn": "100", "name": "مريض اخر", "bed": "ER 1", "structure": "ER", "admissionStatus": "Admitted"}
                ],
                dispatch_vip_fn=fake_vip_sender,
                now_ms=t0,
                state_file=state_path,
            )
            self.assertEqual(sent_calls, [])

            # New VIP ER FinancialDischarge -> dispatched once
            bridge.run_fast_or_transfer_watcher(
                fetch_df_fn=lambda: df,
                fetch_hmis_er_beds_fn=lambda: [
                    {"episodeGuid": "ep-base", "mrn": "100", "name": "مريض اخر", "bed": "ER 1", "structure": "ER", "admissionStatus": "Admitted"},
                    {"episodeGuid": "ep-vip-9", "mrn": "279015", "name": "ساره طه السيد عبداللطيف", "bed": "Observation 1", "structure": "ER", "admissionStatus": "FinancialDischarge"},
                ],
                dispatch_vip_fn=fake_vip_sender,
                now_ms=t0 + 180_000,
                state_file=state_path,
            )
            self.assertEqual(len(sent_calls), 1)
            self.assertEqual(len(sent_calls[0]["er_discharges"]), 1)

            # Same episode seen again as FinancialDischarge -> deduped locally!
            bridge.run_fast_or_transfer_watcher(
                fetch_df_fn=lambda: df,
                fetch_hmis_er_beds_fn=lambda: [
                    {"episodeGuid": "ep-base", "mrn": "100", "name": "مريض اخر", "bed": "ER 1", "structure": "ER", "admissionStatus": "Admitted"},
                    {"episodeGuid": "ep-vip-9", "mrn": "279015", "name": "ساره طه السيد عبداللطيف", "bed": "Observation 1", "structure": "ER", "admissionStatus": "FinancialDischarge"},
                ],
                dispatch_vip_fn=fake_vip_sender,
                now_ms=t0 + 360_000,
                state_file=state_path,
            )
            self.assertEqual(len(sent_calls), 1)


if __name__ == "__main__":
    unittest.main()
