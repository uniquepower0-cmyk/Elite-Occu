import os
import sys
import tempfile
import unittest
from types import SimpleNamespace

import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import sync_powerbi_relational as bridge


class TestRoomToIcuTransfers(unittest.TestCase):
    def setUp(self):
        bridge._in_memory_or_sightings.clear()
        bridge._in_memory_inpatient_rooms.clear()
        bridge._in_memory_er_beds.clear()
        bridge._in_memory_or_watcher_sent_at.clear()
        bridge._or_watcher_state_loaded = False
        self._prev_vip_text = bridge._in_memory_vip_cases_text
        bridge._in_memory_vip_cases_text = ""

    def tearDown(self):
        bridge._in_memory_or_sightings.clear()
        bridge._in_memory_inpatient_rooms.clear()
        bridge._in_memory_er_beds.clear()
        bridge._in_memory_or_watcher_sent_at.clear()
        bridge._or_watcher_state_loaded = False
        bridge._in_memory_vip_cases_text = self._prev_vip_text

    def test_first_3min_poll_fires_room_and_sicu_to_icu_ccu_nicu_picu_and_skips_direct_er_sicu_dest(self):
        def make_df(rows):
            return pd.DataFrame(
                [["Bed#", "MRN", "Patient Name", "Treating Physician", "Contractor"]] + rows
            )

        dispatched = []

        def fake_dispatch(transfers):
            dispatched.append(transfers)
            return True

        t0 = 1_798_460_000_000
        with tempfile.TemporaryDirectory() as tmp:
            state_path = os.path.join(tmp, "watcher_state.json")

            # Poll 1 (baseline): Patients in ward rooms, SICU, ER, and GICU
            bridge.run_fast_or_transfer_watcher(
                fetch_df_fn=lambda: make_df([
                    ["414", "1001", "مريض غرفة للرعاية", "Dr. A", "Allianz"],
                    ["SICU Bed 2", "1002", "مريض سيكيو للقلب", "Dr. B", "Cash"],
                    ["305", "1003", "طفل للحضانة", "Dr. C", "AXA"],
                    ["308", "1004", "مريض لسيكيو", "Dr. D", "Cash"],
                    ["ER Bed 1", "1005", "مريض طوارئ للرعاية", "Dr. E", "Cash"],
                    ["ICU Bed 3", "1006", "مريض رعاية لفي اي بي", "Dr. F", "Cash"],
                ]),
                dispatch_fn=fake_dispatch,
                now_ms=t0,
                state_file=state_path,
            )
            self.assertEqual(len(dispatched), 0)

            # Poll 2 (FIRST 3-minute poll after transfer):
            # - 1001: 414 -> ICU VIP 2 (FIRES!)
            # - 1002: SICU Bed 2 -> CCU Bed 2 (FIRES!)
            # - 1003: 305 -> NICU Bed 1 (FIRES!)
            # - 1004: 308 -> SICU Bed 1 (EXCLUDED - destination is SICU)
            # - 1005: ER Bed 1 -> ICU Bed 5 (EXCLUDED - post-ER)
            # - 1006: ICU Bed 3 -> ICU VIP 1 (EXCLUDED - lateral non-SICU ICU move)
            # - 1007: Direct admission to VIP CCU (EXCLUDED - no prior room baseline)
            bridge.run_fast_or_transfer_watcher(
                fetch_df_fn=lambda: make_df([
                    ["ICU VIP 2", "1001", "مريض غرفة للرعاية", "Dr. A", "Allianz"],
                    ["CCU Bed 2", "1002", "مريض سيكيو للقلب", "Dr. B", "Cash"],
                    ["NICU Bed 1", "1003", "طفل للحضانة", "Dr. C", "AXA"],
                    ["SICU Bed 1", "1004", "مريض لسيكيو", "Dr. D", "Cash"],
                    ["ICU Bed 5", "1005", "مريض طوارئ للرعاية", "Dr. E", "Cash"],
                    ["ICU VIP 1", "1006", "مريض رعاية لفي اي بي", "Dr. F", "Cash"],
                    ["VIP CCU", "1007", "دخول مباشر", "Dr. G", "Cash"],
                ]),
                dispatch_fn=fake_dispatch,
                now_ms=t0 + 180_000,
                state_file=state_path,
            )
            self.assertEqual(len(dispatched), 1)
            by_mrn = {t["mrn"]: t for t in dispatched[0]}
            self.assertEqual(set(by_mrn.keys()), {"1001", "1002", "1003"})
            self.assertEqual(by_mrn["1001"]["direction"], "room_to_icu")
            self.assertEqual(by_mrn["1001"]["fromRoom"], "414")
            self.assertEqual(by_mrn["1001"]["toRoom"], "ICU VIP 2")
            self.assertEqual(by_mrn["1002"]["fromRoom"], "SICU Bed 2")
            self.assertEqual(by_mrn["1002"]["toRoom"], "CCU Bed 2")
            self.assertEqual(by_mrn["1003"]["toRoom"], "NICU Bed 1")

            # Poll 3: Same beds -> 0 duplicate dispatches
            bridge.run_fast_or_transfer_watcher(
                fetch_df_fn=lambda: make_df([
                    ["ICU VIP 2", "1001", "مريض غرفة للرعاية", "Dr. A", "Allianz"],
                    ["CCU Bed 2", "1002", "مريض سيكيو للقلب", "Dr. B", "Cash"],
                    ["NICU Bed 1", "1003", "طفل للحضانة", "Dr. C", "AXA"],
                ]),
                dispatch_fn=fake_dispatch,
                now_ms=t0 + 360_000,
                state_file=state_path,
            )
            self.assertEqual(len(dispatched), 1)

    def test_or_to_icu_does_not_double_fire_as_room_to_icu(self):
        t0 = 1_798_460_000_000
        prev_inpatient = {
            "mrn:2001": {"name": "مريض عمليات", "mrn": "2001", "room": "410", "seenAt": t0}
        }
        prev_or = {
            "mrn:2001": {"name": "مريض عمليات", "mrn": "2001", "orRoom": "OR-2", "seenAt": t0}
        }
        transfers = bridge.detect_room_to_icu_transfers(
            records=[SimpleNamespace(name="مريض عمليات", bed="ICU Bed 4", mrn="2001", clean_mrn="2001", physician="Dr. X", contractor="Cash")],
            prev_inpatient_rooms=prev_inpatient,
            prev_sightings=prev_or,
            now_ms=t0 + 180_000,
        )
        self.assertEqual(transfers, [])


if __name__ == "__main__":
    unittest.main()
