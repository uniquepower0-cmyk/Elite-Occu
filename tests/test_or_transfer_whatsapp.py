import filecmp
import json
import os
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
import sync_powerbi_relational as bridge


def make_rec(name: str, bed: str, mrn: str = "", physician: str = "Dr. Ahmed", contractor: str = "Misr Insurance"):
    clean_m = bridge.clean_mrn_str(mrn)
    return SimpleNamespace(
        name=name,
        bed=bed,
        mrn=mrn or f"UNKNOWN-{name}",
        clean_mrn=clean_m,
        floor="",
        physician=physician,
        contractor=contractor,
        financial_status="",
    )


class TestOrTransferAndRolloverDedup(unittest.TestCase):
    def test_rolling_24h_dedup_map_preserves_recent_and_expires_old(self):
        now_ms = 1_765_670_400_000
        one_hour_ago = now_ms - (60 * 60 * 1000)
        expired = now_ms - (25 * 60 * 60 * 1000)

        pruned = bridge.prune_rolling_dedup_map(
            {"mrn:1001": one_hour_ago, "mrn:old": expired},
            legacy_keys=["mrn:legacy"],
            now_ms=now_ms,
        )
        self.assertIn("mrn:1001", pruned)
        self.assertIn("mrn:legacy", pruned)
        self.assertNotIn("mrn:old", pruned)

    def test_fetch_existing_state_preserves_vip_dedup_across_new_day(self):
        now_ms = int(bridge.time.time() * 1000)
        recent_ts = now_ms - (30 * 60 * 1000)

        class FakeResp:
            status_code = 200

            def __init__(self, payload):
                self._payload = payload

            def json(self):
                return self._payload

        class FakeSession:
            def get(self, url, timeout=30, verify=True):
                if "state/metadata" in url:
                    return FakeResp([
                        {
                            "path": "state/metadata",
                            "data": {
                                "lastActiveDate": "2026-12-12",  # triggers is_new_day for 2026-12-13
                                "vipDischargeNotified": ["mrn:1001"],
                                "vipAdmissionNotified": ["mrn:2002"],
                                "vipDischargeNotifiedAt": {"mrn:1001": recent_ts},
                                "vipAdmissionNotifiedAt": {"mrn:2002": recent_ts},
                            },
                            "updated_at": "2026-12-12T23:59:00Z",
                        }
                    ])
                return FakeResp([
                    {
                        "path": "state/occupancy",
                        "data": {"current": [{"Unnamed: 1": "305"}, {"Unnamed: 1": "306"}]},
                        "updated_at": "2026-12-12T23:59:00Z",
                    }
                ])

        state = bridge.fetch_existing_supabase_state(
            cairo_date_str="2026-12-13",
            session_override=FakeSession(),
            max_retries=1,
            retry_delay_sec=0,
        )
        self.assertTrue(state["fetch_ok"])
        self.assertTrue(state["is_new_day"])
        self.assertIn("mrn:1001", state["vip_discharge_notified"])
        self.assertIn("mrn:2002", state["vip_admission_notified"])

    def test_detect_or_to_ordinary_room_and_or_recovery_to_icu(self):
        t0 = 1_765_670_000_000
        # Cycle 1: Patient A in OR-1, Patient B in OR-2
        c1_transfers, sightings = bridge.detect_or_to_room_transfers(
            records=[
                make_rec("Ahmed Ali", "OR-1", "1001"),
                make_rec("Mona Hassan", "OR-2", "2002"),
            ],
            prev_sightings={},
            now_ms=t0,
        )
        self.assertEqual(c1_transfers, [])
        self.assertIn("mrn:1001", sightings)
        self.assertIn("mrn:2002", sightings)

        # Cycle 2: Patient A moves to Room 305 (Ordinary), Patient B moves to Recovery (still in OR zone)
        c2_transfers, sightings = bridge.detect_or_to_room_transfers(
            records=[
                make_rec("Ahmed Ali", "305", "1001"),
                make_rec("Mona Hassan", "Recovery", "2002"),
            ],
            prev_sightings=sightings,
            now_ms=t0 + 60_000,
        )
        self.assertEqual(len(c2_transfers), 1)
        self.assertEqual(c2_transfers[0]["name"], "Ahmed Ali")
        self.assertEqual(c2_transfers[0]["fromRoom"], "OR-1")
        self.assertEqual(c2_transfers[0]["toRoom"], "305")
        self.assertEqual(c2_transfers[0]["roomType"], "Ordinary Room")
        self.assertNotIn("mrn:1001", sightings)
        self.assertEqual(sightings["mrn:2002"]["orRoom"], "OR-2")  # preserved original OR room

        # Cycle 3: Patient B moves from Recovery to ICU 4
        c3_transfers, sightings = bridge.detect_or_to_room_transfers(
            records=[
                make_rec("Ahmed Ali", "305", "1001"),
                make_rec("Mona Hassan", "ICU 4", "2002"),
            ],
            prev_sightings=sightings,
            now_ms=t0 + 120_000,
        )
        self.assertEqual(len(c3_transfers), 1)
        self.assertEqual(c3_transfers[0]["name"], "Mona Hassan")
        self.assertEqual(c3_transfers[0]["fromRoom"], "OR-2")
        self.assertEqual(c3_transfers[0]["toRoom"], "ICU 4")
        self.assertEqual(c3_transfers[0]["roomType"], "ICU")
        self.assertNotIn("mrn:2002", sightings)

    def test_simultaneous_or_and_reserved_room_waits_until_or_clears(self):
        t0 = 1_765_670_000_000
        # Patient has BOTH an OR row and a reserved inpatient room row
        c1, sightings = bridge.detect_or_to_room_transfers(
            records=[
                make_rec("Sami Youssef", "OR-3", "3003"),
                make_rec("Sami Youssef", "401", "3003"),
            ],
            prev_sightings={},
            now_ms=t0,
        )
        self.assertEqual(c1, [])
        self.assertIn("mrn:3003", sightings)

        # Brief 1-min bounce-back to same room is suppressed (prevents HMIS pre-assignment noise)
        c_brief, _ = bridge.detect_or_to_room_transfers(
            records=[make_rec("Sami Youssef", "401", "3003")],
            prev_sightings=sightings,
            now_ms=t0 + 60_000,
        )
        self.assertEqual(c_brief, [])

        # Once OR row disappears after >= 10 min surgery and patient remains in 401 -> triggers once
        c2, sightings = bridge.detect_or_to_room_transfers(
            records=[make_rec("Sami Youssef", "401", "3003")],
            prev_sightings=sightings,
            now_ms=t0 + 15 * 60_000,
        )
        self.assertEqual(len(c2), 1)
        self.assertEqual(c2[0]["fromRoom"], "OR-3")
        self.assertEqual(c2[0]["toRoom"], "401")

    def test_or_to_any_non_or_room_including_sicu_daycase_323_and_er(self):
        t0 = 1_765_670_000_000
        _, sightings = bridge.detect_or_to_room_transfers(
            records=[
                make_rec("Patient DayCase", "OR-1", "4001"),
                make_rec("Patient 323", "OR-2", "4002"),
                make_rec("Patient SICU", "OR-3", "4003"),
                make_rec("Patient ER", "OR-4", "4004"),
                make_rec("Patient StillOR", "OR-5", "4005"),
            ],
            prev_sightings={},
            now_ms=t0,
        )
        transfers, _ = bridge.detect_or_to_room_transfers(
            records=[
                make_rec("Patient DayCase", "Day Case 1", "4001"),
                make_rec("Patient 323", "323", "4002"),
                make_rec("Patient SICU", "SICU 2", "4003"),
                make_rec("Patient ER", "ER 2", "4004"),
                make_rec("Patient StillOR", "OR-6", "4005"),
            ],
            prev_sightings=sightings,
            now_ms=t0 + 60_000,
        )
        by_mrn = {t["mrn"]: t for t in transfers}
        self.assertEqual(set(by_mrn.keys()), {"4001", "4002", "4003", "4004"})
        self.assertEqual(by_mrn["4001"]["toRoom"], "Day Case 1")
        self.assertEqual(by_mrn["4002"]["toRoom"], "323")
        self.assertEqual(by_mrn["4003"]["toRoom"], "SICU 2")
        self.assertEqual(by_mrn["4003"]["roomType"], "ICU")
        self.assertEqual(by_mrn["4004"]["toRoom"], "ER 2")

    def test_dispatch_or_transfer_events_hmac_and_non_fatal(self):
        captured = {}

        class FakeResp:
            status_code = 200

            def json(self):
                return {"success": True, "sentTransfers": 1, "suppressedTransfers": 0}

        def fake_post(url, data=None, headers=None, timeout=15):
            captured["url"] = url
            captured["data"] = data.decode("utf-8") if isinstance(data, bytes) else data
            captured["headers"] = headers
            return FakeResp()

        old_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        old_url = os.environ.get("OR_TRANSFER_EVENTS_URL")
        try:
            os.environ["SUPABASE_SERVICE_ROLE_KEY"] = "test-secret-key"
            os.environ["OR_TRANSFER_EVENTS_URL"] = "https://elite-occu.vercel.app/api/whatsapp/or-transfer-events"
            ok = bridge.dispatch_or_transfer_events_to_vercel(
                transfers=[{
                    "name": "Ahmed Ali",
                    "mrn": "1001",
                    "fromRoom": "OR-1",
                    "toRoom": "ICU 4",
                    "roomType": "ICU",
                    "physician": "Dr. Khaled",
                    "contractor": "Misr Insurance",
                }],
                post_fn=fake_post,
            )
            self.assertTrue(ok)
            self.assertEqual(captured["url"], "https://elite-occu.vercel.app/api/whatsapp/or-transfer-events")
            self.assertIn("X-VIP-Alert-Signature", captured["headers"])
            body = json.loads(captured["data"])
            self.assertEqual(len(body["transfers"]), 1)
            self.assertEqual(body["transfers"][0]["toRoom"], "ICU 4")
        finally:
            if old_key is None:
                os.environ.pop("SUPABASE_SERVICE_ROLE_KEY", None)
            else:
                os.environ["SUPABASE_SERVICE_ROLE_KEY"] = old_key
            if old_url is None:
                os.environ.pop("OR_TRANSFER_EVENTS_URL", None)
            else:
                os.environ["OR_TRANSFER_EVENTS_URL"] = old_url

    def test_detect_room_to_or_and_fast_watcher_zero_idle_dispatch(self):
        import tempfile
        import pandas as pd

        t0 = 1_765_670_000_000
        # 1. Pure detector: Room 305 -> OR-2
        r2o_1, inpatients = bridge.detect_room_to_or_transfers(
            records=[make_rec("VIP Ahmed", "305", "5001")],
            prev_inpatient_rooms={},
            prev_sightings={},
            now_ms=t0,
        )
        self.assertEqual(r2o_1, [])
        self.assertIn("mrn:5001", inpatients)

        r2o_2, inpatients = bridge.detect_room_to_or_transfers(
            records=[make_rec("VIP Ahmed", "OR-2", "5001")],
            prev_inpatient_rooms=inpatients,
            prev_sightings={},
            now_ms=t0 + 180_000,
        )
        self.assertEqual(len(r2o_2), 1)
        self.assertEqual(r2o_2[0]["fromRoom"], "305")
        self.assertEqual(r2o_2[0]["toRoom"], "OR-2")
        self.assertEqual(r2o_2[0]["direction"], "room_to_or")

        # 2. Fast local watcher: 0 dispatches when idle, 1 dispatch on Room->OR, 1 on OR->Room, 0 duplicates
        dispatched = []

        def fake_dispatch(transfers):
            dispatched.append(list(transfers))
            return True

        def make_df(rows):
            return pd.DataFrame(
                [["Bed#", "MRN", "Patient Name", "Treating Physician", "Contractor"]] + rows,
                columns=["Unnamed: 1", "Unnamed: 2", "Unnamed: 3", "Unnamed: 22", "Unnamed: 12"],
            )

        with tempfile.TemporaryDirectory() as tmpdir:
            state_path = os.path.join(tmpdir, "watcher_state.json")
            old_or = dict(bridge._in_memory_or_sightings)
            old_inp = dict(bridge._in_memory_inpatient_rooms)
            old_sent = dict(bridge._in_memory_or_watcher_sent_at)
            old_loaded = bridge._or_watcher_state_loaded
            try:
                bridge._in_memory_or_sightings.clear()
                bridge._in_memory_inpatient_rooms.clear()
                bridge._in_memory_or_watcher_sent_at.clear()
                bridge._or_watcher_state_loaded = False

                # Tick 1: Patient in Room 305 -> idle, 0 cloud calls
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df([["305", "5001", "VIP Ahmed", "Dr. Khaled", "Bupa"]]),
                    dispatch_fn=fake_dispatch,
                    now_ms=t0,
                    state_file=state_path,
                )
                self.assertEqual(len(dispatched), 0)

                # Tick 2: Still in Room 305 -> idle, 0 cloud calls
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df([["305", "5001", "VIP Ahmed", "Dr. Khaled", "Bupa"]]),
                    dispatch_fn=fake_dispatch,
                    now_ms=t0 + 180_000,
                    state_file=state_path,
                )
                self.assertEqual(len(dispatched), 0)

                # Tick 3: Moved to OR-2 -> 1 dispatch (room_to_or)
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df([["OR-2", "5001", "VIP Ahmed", "Dr. Khaled", "Bupa"]]),
                    dispatch_fn=fake_dispatch,
                    now_ms=t0 + 360_000,
                    state_file=state_path,
                )
                self.assertEqual(len(dispatched), 1)
                self.assertEqual(dispatched[0][0]["direction"], "room_to_or")
                self.assertEqual(dispatched[0][0]["fromRoom"], "305")
                self.assertEqual(dispatched[0][0]["toRoom"], "OR-2")

                # Tick 4: Still in OR-2 -> 0 dispatches
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df([["OR-2", "5001", "VIP Ahmed", "Dr. Khaled", "Bupa"]]),
                    dispatch_fn=fake_dispatch,
                    now_ms=t0 + 540_000,
                    state_file=state_path,
                )
                self.assertEqual(len(dispatched), 1)

                # Tick 5: Returned to Room 305 (1st poll absent from OR -> waits for 2nd consecutive poll confirmation)
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df([["305", "5001", "VIP Ahmed", "Dr. Khaled", "Bupa"]]),
                    dispatch_fn=fake_dispatch,
                    now_ms=t0 + 720_000,
                    state_file=state_path,
                )
                self.assertEqual(len(dispatched), 1)

                # Tick 6: Confirmed still in Room 305 (2nd consecutive poll) -> 1 dispatch (or_to_room)
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df([["305", "5001", "VIP Ahmed", "Dr. Khaled", "Bupa"]]),
                    dispatch_fn=fake_dispatch,
                    now_ms=t0 + 900_000,
                    state_file=state_path,
                )
                self.assertEqual(len(dispatched), 2)
                self.assertEqual(dispatched[1][0]["direction"], "or_to_room")
                self.assertEqual(dispatched[1][0]["fromRoom"], "OR-2")
                self.assertEqual(dispatched[1][0]["toRoom"], "305")
            finally:
                bridge._in_memory_or_sightings.clear()
                bridge._in_memory_or_sightings.update(old_or)
                bridge._in_memory_inpatient_rooms.clear()
                bridge._in_memory_inpatient_rooms.update(old_inp)
                bridge._in_memory_or_watcher_sent_at.clear()
                bridge._in_memory_or_watcher_sent_at.update(old_sent)
                bridge._or_watcher_state_loaded = old_loaded

    def test_fast_watcher_vip_admissions_and_discharges_powerbi_and_hmis(self):
        import tempfile
        import pandas as pd

        t0 = 1_765_670_000_000
        vip_text = "وصول حالة : أحمد محمد علي .. غرفة 305\n2- منى حسن إبراهيم"
        self.assertTrue(bridge.is_local_vip_candidate("أحمد محمد علي", vip_text))
        self.assertTrue(bridge.is_local_vip_candidate("منى حسن إبراهيم", vip_text))
        self.assertFalse(bridge.is_local_vip_candidate("مريض عادي جدا", vip_text))

        or_dispatched = []
        vip_dispatched = []

        def fake_or_dispatch(transfers):
            or_dispatched.append(list(transfers))
            return True

        def fake_vip_dispatch(discharges=None, admissions=None):
            vip_dispatched.append({"discharges": list(discharges or []), "admissions": list(admissions or [])})
            return True

        def make_df(rows):
            return pd.DataFrame(
                [["Bed#", "MRN", "Patient Name", "Treating Physician", "Contractor"]] + rows,
                columns=["Unnamed: 1", "Unnamed: 2", "Unnamed: 3", "Unnamed: 22", "Unnamed: 12"],
            )

        with tempfile.TemporaryDirectory() as tmpdir:
            state_path = os.path.join(tmpdir, "watcher_vip_state.json")
            old_or = dict(bridge._in_memory_or_sightings)
            old_inp = dict(bridge._in_memory_inpatient_rooms)
            old_sent = dict(bridge._in_memory_or_watcher_sent_at)
            old_vip = bridge._in_memory_vip_cases_text
            old_loaded = bridge._or_watcher_state_loaded
            try:
                bridge._in_memory_or_sightings.clear()
                bridge._in_memory_inpatient_rooms.clear()
                bridge._in_memory_or_watcher_sent_at.clear()
                bridge._in_memory_vip_cases_text = vip_text
                bridge._or_watcher_state_loaded = False

                # Tick 1 (seed baseline): 5 patients including VIP Ahmed -> 0 dispatches on startup
                base_rows = [
                    ["301", "1001", "مريض عادي واحد", "Dr. A", "Cash"],
                    ["302", "1002", "مريض عادي اتنين", "Dr. A", "Cash"],
                    ["303", "1003", "مريض عادي تلاته", "Dr. A", "Cash"],
                    ["304", "1004", "مريض عادي اربعه", "Dr. A", "Cash"],
                    ["305", "5001", "أحمد محمد علي", "Dr. Khaled", "Bupa"],
                ]
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df(base_rows),
                    dispatch_fn=fake_or_dispatch,
                    fetch_hmis_pending_fn=lambda: [],
                    dispatch_vip_fn=fake_vip_dispatch,
                    now_ms=t0,
                    state_file=state_path,
                )
                self.assertEqual(len(vip_dispatched), 0)
                self.assertEqual(len(or_dispatched), 0)

                # Tick 2: Ordinary patient admitted + VIP Mona admitted -> ONLY VIP Mona dispatched!
                tick2_rows = base_rows + [
                    ["306", "1006", "مريض عادي جديد", "Dr. B", "Cash"],
                    ["307", "5002", "منى حسن إبراهيم", "Dr. Tarek", "AXA"],
                ]
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df(tick2_rows),
                    dispatch_fn=fake_or_dispatch,
                    fetch_hmis_pending_fn=lambda: [],
                    dispatch_vip_fn=fake_vip_dispatch,
                    now_ms=t0 + 180_000,
                    state_file=state_path,
                )
                self.assertEqual(len(vip_dispatched), 1)
                self.assertEqual(len(vip_dispatched[0]["admissions"]), 1)
                self.assertEqual(vip_dispatched[0]["admissions"][0]["name"], "منى حسن إبراهيم")
                self.assertEqual(vip_dispatched[0]["discharges"], [])

                # Tick 3: VIP Ahmed moves Room 305 -> OR-2 -> OR dispatch ONLY, NOT a VIP discharge!
                tick3_rows = [r for r in tick2_rows if r[1] != "5001"] + [
                    ["OR-2", "5001", "أحمد محمد علي", "Dr. Khaled", "Bupa"],
                ]
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df(tick3_rows),
                    dispatch_fn=fake_or_dispatch,
                    fetch_hmis_pending_fn=lambda: [],
                    dispatch_vip_fn=fake_vip_dispatch,
                    now_ms=t0 + 360_000,
                    state_file=state_path,
                )
                self.assertEqual(len(or_dispatched), 1)
                self.assertEqual(or_dispatched[0][0]["direction"], "room_to_or")
                self.assertEqual(len(vip_dispatched), 1)  # no false discharge!

                # Tick 4: Partial/glitched Power BI snapshot (only 1 row out of 6) -> sanity guard blocks false discharge!
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df([["301", "1001", "مريض عادي واحد", "Dr. A", "Cash"]]),
                    dispatch_fn=fake_or_dispatch,
                    fetch_hmis_pending_fn=lambda: [],
                    dispatch_vip_fn=fake_vip_dispatch,
                    now_ms=t0 + 540_000,
                    state_file=state_path,
                )
                self.assertEqual(len(vip_dispatched), 1)  # still 1, no false discharge!

                # Tick 5: HMIS marks FinancialDischarge for VIP Mona while still in Power BI -> immediate VIP discharge!
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df(tick2_rows),
                    dispatch_fn=fake_or_dispatch,
                    fetch_hmis_pending_fn=lambda: [{"mrn": "5002", "name": "منى حسن إبراهيم", "room": "307"}],
                    dispatch_vip_fn=fake_vip_dispatch,
                    now_ms=t0 + 720_000,
                    state_file=state_path,
                )
                self.assertEqual(len(vip_dispatched), 2)
                self.assertEqual(len(vip_dispatched[1]["discharges"]), 1)
                self.assertEqual(vip_dispatched[1]["discharges"][0]["name"], "منى حسن إبراهيم")
                self.assertEqual(vip_dispatched[1]["discharges"][0]["source"], "hmis_pending_discharge")

                # Tick 6: Power BI later drops VIP Mona -> deduplicated, 0 duplicate dispatches!
                tick6_rows = [r for r in tick2_rows if r[1] != "5002"]
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df(tick6_rows),
                    dispatch_fn=fake_or_dispatch,
                    fetch_hmis_pending_fn=lambda: [],
                    dispatch_vip_fn=fake_vip_dispatch,
                    now_ms=t0 + 900_000,
                    state_file=state_path,
                )
                self.assertEqual(len(vip_dispatched), 2)  # deduplicated!
            finally:
                bridge._in_memory_or_sightings.clear()
                bridge._in_memory_or_sightings.update(old_or)
                bridge._in_memory_inpatient_rooms.clear()
                bridge._in_memory_inpatient_rooms.update(old_inp)
                bridge._in_memory_or_watcher_sent_at.clear()
                bridge._in_memory_or_watcher_sent_at.update(old_sent)
                bridge._in_memory_vip_cases_text = old_vip
                bridge._or_watcher_state_loaded = old_loaded

    def test_fast_vip_watcher_rejects_old_admission_dates_hmis_discharged_and_homecare(self):
        t0 = 1_766_656_800_000  # 2026-12-25 12:00 Cairo
        vip_text = "فارس ابراهيم عبدالمنعم\nمحمد عبدالوهاب محمد\nجومانه اسلام عبدالفتاح\nمريض جديد اليوم"

        old_rec = make_rec("فارس ابراهيم عبدالمنعم", "Bed 331", "280547")
        old_rec.admission_date = "24-12-2026 10:06"

        discharging_rec = make_rec("محمد عبدالوهاب محمد", "Bed 324", "280520")
        discharging_rec.admission_date = "25-12-2026 08:43"

        homecare_rec = make_rec("جومانه اسلام عبدالفتاح", "HomeCare 3", "75389")
        homecare_rec.admission_date = "25-12-2026 09:00"

        today_rec = make_rec("مريض جديد اليوم", "Bed 401", "280999")
        today_rec.admission_date = "25-12-2026 11:55"

        prev_inp = {
            "mrn:1001": {"name": "Baseline Patient", "mrn": "1001", "room": "301", "seenAt": t0 - 180_000},
        }
        adms, discs = bridge.detect_fast_vip_admissions_and_discharges(
            records=[old_rec, discharging_rec, homecare_rec, today_rec],
            prev_inpatient_rooms=prev_inp,
            prev_sightings={},
            vip_cases_text=vip_text,
            hmis_pending_cases=[
                {"mrn": "280520", "name": "محمد عبدالوهاب محمد", "room": "Bed 324"},
                {"mrn": "75389", "name": "جومانه اسلام عبدالفتاح", "room": "HomeCare 3"},
            ],
            now_ms=t0,
            cairo_date_str="2026-12-25",
        )
        self.assertEqual([a["mrn"] for a in adms], ["280999"])
        self.assertEqual([d["mrn"] for d in discs], ["280520"])

    def test_vip_date_scoped_local_keys_and_6h_or_cooldown(self):
        # VIP keys are date-scoped so a readmission on a later day gets a fresh key
        k_day1 = bridge._build_local_vip_dedup_key("adm", "280547", "فارس ابراهيم", "25-12-2026 09:00")
        k_day3 = bridge._build_local_vip_dedup_key("adm", "280547", "فارس ابراهيم", "27-12-2026 11:00")
        self.assertEqual(k_day1, "vip_adm:mrn:280547@2026-12-25")
        self.assertEqual(k_day3, "vip_adm:mrn:280547@2026-12-27")
        self.assertNotEqual(k_day1, k_day3)

        # _prune_watcher_sent_map keeps VIP keys for 7 days and expires OR keys after 6 hours
        t0 = 1_766_656_800_000
        raw = {
            k_day1: t0 - (2 * 24 * 60 * 60 * 1000),          # 2 days old VIP -> KEPT
            "vip_adm:mrn:old@2026-12-10": t0 - (8 * 24 * 60 * 60 * 1000),  # 8 days old VIP -> EXPIRED
            "mrn:275802->room:310": t0 - (2 * 60 * 60 * 1000),             # 2h old OR -> KEPT
            "to_or:mrn:275802->or:or - 5": t0 - (7 * 60 * 60 * 1000),      # 7h old OR -> EXPIRED (allows next-day OR)
        }
        pruned = bridge._prune_watcher_sent_map(raw, now_ms=t0)
        self.assertIn(k_day1, pruned)
        self.assertNotIn("vip_adm:mrn:old@2026-12-10", pruned)
        self.assertIn("mrn:275802->room:310", pruned)
        self.assertNotIn("to_or:mrn:275802->or:or - 5", pruned)

    def test_fast_watcher_evicts_discharged_vip_and_blocks_midnight_replay(self):
        import datetime
        import tempfile
        import pandas as pd

        # 2026-12-25 11:40 Cairo (09:40 UTC), 11:44 Cairo (09:44 UTC), 2026-12-26 00:01 Cairo (22:01 UTC)
        t_present = int(datetime.datetime(2026, 12, 25, 9, 40, tzinfo=datetime.timezone.utc).timestamp() * 1000)
        t_discharged = int(datetime.datetime(2026, 12, 25, 9, 44, tzinfo=datetime.timezone.utc).timestamp() * 1000)
        t_midnight = int(datetime.datetime(2026, 12, 25, 22, 1, tzinfo=datetime.timezone.utc).timestamp() * 1000)

        def make_df(rows):
            return pd.DataFrame(
                [["Bed#", "MRN", "Patient Name", "Treating Physician", "Contractor", "Admission Date"]] + rows,
                columns=["Unnamed: 1", "Unnamed: 2", "Unnamed: 3", "Unnamed: 22", "Unnamed: 12", "Unnamed: 0"],
            )

        baseline_rows = [
            ["Bed 324", "280520", "محمد عبدالوهاب محمد احمد", "Dr. A", "Cash", "24-12-2026 10:00"],
            ["Bed 330", "280527", "سما احمد سمير السيد", "Dr. B", "Cash", "24-12-2026 12:00"],
            ["Bed 301", "10001", "Patient One", "Dr. C", "Cash", "24-12-2026 08:00"],
            ["Bed 302", "10002", "Patient Two", "Dr. C", "Cash", "24-12-2026 08:00"],
            ["Bed 303", "10003", "Patient Three", "Dr. C", "Cash", "24-12-2026 08:00"],
            ["Bed 304", "10004", "Patient Four", "Dr. C", "Cash", "24-12-2026 08:00"],
            ["Bed 305", "10005", "Patient Five", "Dr. C", "Cash", "24-12-2026 08:00"],
        ]
        after_discharge_rows = baseline_rows[2:]  # Both VIPs discharged; 5/7 >= 60% healthy snapshot

        vip_dispatches = []

        def fake_vip_dispatch(discharges=None, admissions=None):
            vip_dispatches.append({"discharges": list(discharges or []), "admissions": list(admissions or [])})
            return True

        with tempfile.TemporaryDirectory() as tmpdir:
            state_path = os.path.join(tmpdir, "watcher_midnight_state.json")
            old_or = dict(bridge._in_memory_or_sightings)
            old_inp = dict(bridge._in_memory_inpatient_rooms)
            old_sent = dict(bridge._in_memory_or_watcher_sent_at)
            old_vip = bridge._in_memory_vip_cases_text
            old_loaded = bridge._or_watcher_state_loaded
            try:
                bridge._in_memory_or_sightings.clear()
                bridge._in_memory_inpatient_rooms.clear()
                bridge._in_memory_or_watcher_sent_at.clear()
                bridge._in_memory_vip_cases_text = "محمد عبدالوهاب محمد احمد\nسما احمد سمير السيد\n"
                bridge._or_watcher_state_loaded = False

                # Tick 1 (11:40): Both VIPs present -> baseline seeded, 0 dispatches
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df(baseline_rows),
                    dispatch_fn=lambda transfers: True,
                    fetch_hmis_pending_fn=lambda: [],
                    dispatch_vip_fn=fake_vip_dispatch,
                    now_ms=t_present,
                    state_file=state_path,
                )
                self.assertEqual(len(vip_dispatches), 0)

                # Tick 2 (11:44): Both VIPs disappear -> 1 dispatch with dischargeDate='2026-12-25', evicted from baseline
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df(after_discharge_rows),
                    dispatch_fn=lambda transfers: True,
                    fetch_hmis_pending_fn=lambda: [],
                    dispatch_vip_fn=fake_vip_dispatch,
                    now_ms=t_discharged,
                    state_file=state_path,
                )
                self.assertEqual(len(vip_dispatches), 1)
                self.assertEqual({d["mrn"] for d in vip_dispatches[0]["discharges"]}, {"280520", "280527"})
                self.assertTrue(all(d.get("dischargeDate") == "2026-12-25" for d in vip_dispatches[0]["discharges"]))
                self.assertNotIn("mrn:280520", bridge._in_memory_inpatient_rooms)
                self.assertNotIn("mrn:280527", bridge._in_memory_inpatient_rooms)

                # Tick 3 (00:01 AM next day): Even if HMIS still lists one as FinancialDischarge across midnight -> 0 duplicates!
                bridge.run_fast_or_transfer_watcher(
                    fetch_df_fn=lambda: make_df(after_discharge_rows),
                    dispatch_fn=lambda transfers: True,
                    fetch_hmis_pending_fn=lambda: [
                        {"mrn": "280520", "name": "محمد عبدالوهاب محمد احمد", "room": "Bed 324", "admission_date": "24-12-2026"},
                    ],
                    dispatch_vip_fn=fake_vip_dispatch,
                    now_ms=t_midnight,
                    state_file=state_path,
                )
                self.assertEqual(len(vip_dispatches), 1)
            finally:
                bridge._in_memory_or_sightings.clear()
                bridge._in_memory_or_sightings.update(old_or)
                bridge._in_memory_inpatient_rooms.clear()
                bridge._in_memory_inpatient_rooms.update(old_inp)
                bridge._in_memory_or_watcher_sent_at.clear()
                bridge._in_memory_or_watcher_sent_at.update(old_sent)
                bridge._in_memory_vip_cases_text = old_vip
                bridge._or_watcher_state_loaded = old_loaded

    def test_all_three_bridge_copies_are_in_sync(self):
        root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
        main_script = os.path.join(root, "sync_powerbi_relational.py")
        android_script = os.path.join(root, "android-bridge-package", "sync_powerbi_relational.py")
        bridge_script = os.path.join(root, "Bridge", "sync_powerbi_relational.py")
        self.assertTrue(filecmp.cmp(main_script, android_script, shallow=False))
        self.assertTrue(filecmp.cmp(main_script, bridge_script, shallow=False))

    def test_apply_remote_bridge_update_verifies_sha_syntax_and_creates_backup(self):
        import hashlib
        import tempfile

        with tempfile.TemporaryDirectory() as tmpdir:
            target = os.path.join(tmpdir, "sync_powerbi_relational.py")
            original = "# original\n" + ("x = 1\n" * 200)
            with open(target, "w", encoding="utf-8") as f:
                f.write(original)

            valid_new = "# updated\n" + ("def fetch_powerbi_and_sync():\n    return True\n" * 40)
            valid_sha = hashlib.sha256(valid_new.encode("utf-8")).hexdigest()

            # 1. Wrong SHA-256 rejected
            ok, msg = bridge.apply_remote_bridge_update(valid_new, "0" * 64, target_path=target)
            self.assertFalse(ok)
            self.assertIn("sha256_mismatch", msg)

            # 2. Invalid Python syntax rejected
            bad_py = "def broken(:\n" + ("pass\n" * 300)
            bad_sha = hashlib.sha256(bad_py.encode("utf-8")).hexdigest()
            ok, msg = bridge.apply_remote_bridge_update(bad_py, bad_sha, target_path=target)
            self.assertFalse(ok)
            self.assertIn("syntax_error", msg)

            # 3. Valid update swaps atomically and saves .bak
            ok, sha = bridge.apply_remote_bridge_update(valid_new, valid_sha, target_path=target)
            self.assertTrue(ok)
            self.assertEqual(sha, valid_sha)
            with open(target, "r", encoding="utf-8") as f:
                self.assertEqual(f.read(), valid_new)
            with open(target + ".bak", "r", encoding="utf-8") as f:
                self.assertEqual(f.read(), original)


if __name__ == "__main__":
    unittest.main()
