import os
import sys
import tempfile
import unittest
from types import SimpleNamespace

import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import sync_powerbi_relational as bridge


class TestCathLabAndEndoscopyTransfers(unittest.TestCase):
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

    def test_bed_classification_separates_cath_lab_endoscopy_and_or(self):
        self.assertEqual(bridge.classify_procedure_unit("Cath Lab Operation Theatre"), "CATH_LAB")
        self.assertEqual(bridge.classify_procedure_unit("Cath Lab Operation Theatre 2"), "CATH_LAB")
        self.assertEqual(bridge.classify_procedure_unit("Endoscopy Operation Theatre"), "ENDOSCOPY")
        self.assertEqual(bridge.classify_procedure_unit("OR-2"), "OR")
        self.assertEqual(bridge.classify_procedure_unit("Recovery 1"), "OR")
        self.assertEqual(bridge.classify_procedure_unit("CCU Bed 2"), "")
        self.assertFalse(bridge.is_or_or_recovery_bed("Cath Lab Operation Theatre"))
        self.assertFalse(bridge.is_or_or_recovery_bed("Endoscopy Operation Theatre"))

    def test_3min_watcher_detects_cath_lab_and_endoscopy_to_room_with_2_poll_confirm(self):
        def make_df(rows):
            return pd.DataFrame(
                [["Bed#", "MRN", "Patient Name", "Treating Physician", "Contractor"]] + rows
            )

        dispatched = []

        def fake_dispatch(transfers):
            dispatched.append(transfers)
            return True

        t0 = 1_798_450_000_000
        with tempfile.TemporaryDirectory() as tmp:
            state_path = os.path.join(tmp, "watcher_state.json")

            # Poll 1: Patients in Cath Lab & Endoscopy (no room_to_or fired)
            bridge.run_fast_or_transfer_watcher(
                fetch_df_fn=lambda: make_df([
                    ["Cath Lab Operation Theatre", "281096", "محمد أحمد علي", "Dr. Sherif", "Allianz"],
                    ["Endoscopy Operation Theatre", "281104", "فاطمة محمود", "Dr. Khaled", "Cash"],
                ]),
                dispatch_fn=fake_dispatch,
                now_ms=t0,
                state_file=state_path,
            )
            self.assertEqual(len(dispatched), 0)

            # Poll 2: Both move to inpatient beds (missing_polls=1 -> waits for 2-poll confirmation)
            bridge.run_fast_or_transfer_watcher(
                fetch_df_fn=lambda: make_df([
                    ["CCU Bed 2", "281096", "محمد أحمد علي", "Dr. Sherif", "Allianz"],
                    ["414", "281104", "فاطمة محمود", "Dr. Khaled", "Cash"],
                ]),
                dispatch_fn=fake_dispatch,
                now_ms=t0 + 180_000,
                state_file=state_path,
            )
            self.assertEqual(len(dispatched), 0)

            # Poll 3: Still in inpatient beds (missing_polls=2 -> fires both transfers!)
            bridge.run_fast_or_transfer_watcher(
                fetch_df_fn=lambda: make_df([
                    ["CCU Bed 2", "281096", "محمد أحمد علي", "Dr. Sherif", "Allianz"],
                    ["414", "281104", "فاطمة محمود", "Dr. Khaled", "Cash"],
                ]),
                dispatch_fn=fake_dispatch,
                now_ms=t0 + 360_000,
                state_file=state_path,
            )
            self.assertEqual(len(dispatched), 1)
            self.assertEqual(len(dispatched[0]), 2)
            by_mrn = {t["mrn"]: t for t in dispatched[0]}
            self.assertEqual(by_mrn["281096"]["procedureUnit"], "CATH_LAB")
            self.assertEqual(by_mrn["281096"]["fromRoom"], "Cath Lab Operation Theatre")
            self.assertEqual(by_mrn["281096"]["toRoom"], "CCU Bed 2")
            self.assertEqual(by_mrn["281096"]["roomType"], "ICU")

            self.assertEqual(by_mrn["281104"]["procedureUnit"], "ENDOSCOPY")
            self.assertEqual(by_mrn["281104"]["fromRoom"], "Endoscopy Operation Theatre")
            self.assertEqual(by_mrn["281104"]["toRoom"], "414")
            self.assertEqual(by_mrn["281104"]["roomType"], "Ordinary Room")

            # Poll 4: Still in inpatient beds -> 0 duplicate dispatches
            bridge.run_fast_or_transfer_watcher(
                fetch_df_fn=lambda: make_df([
                    ["CCU Bed 2", "281096", "محمد أحمد علي", "Dr. Sherif", "Allianz"],
                    ["414", "281104", "فاطمة محمود", "Dr. Khaled", "Cash"],
                ]),
                dispatch_fn=fake_dispatch,
                now_ms=t0 + 540_000,
                state_file=state_path,
            )
            self.assertEqual(len(dispatched), 1)

    def test_unit_scoped_local_dedup_keys_do_not_collide_between_or_cath_and_endo(self):
        k_or = bridge._build_local_or_transfer_dedup_key(
            {"mrn": "281096", "name": "محمد", "fromRoom": "OR-1", "toRoom": "CCU Bed 2", "direction": "or_to_room"}
        )
        k_cath = bridge._build_local_or_transfer_dedup_key(
            {"mrn": "281096", "name": "محمد", "fromRoom": "Cath Lab Operation Theatre", "toRoom": "CCU Bed 2", "procedureUnit": "CATH_LAB", "direction": "or_to_room"}
        )
        k_endo = bridge._build_local_or_transfer_dedup_key(
            {"mrn": "281096", "name": "محمد", "fromRoom": "Endoscopy Operation Theatre", "toRoom": "CCU Bed 2", "procedureUnit": "ENDOSCOPY", "direction": "or_to_room"}
        )
        self.assertEqual(k_or, "mrn:281096->room:ccu 2")
        self.assertEqual(k_cath, "cath_lab:mrn:281096->room:ccu 2")
        self.assertEqual(k_endo, "endoscopy:mrn:281096->room:ccu 2")
        self.assertEqual(len({k_or, k_cath, k_endo}), 3)

    def test_day_case_discharged_directly_from_cath_lab_never_fires_to_room(self):
        t0 = 1_798_450_000_000
        _, s1 = bridge.detect_or_to_room_transfers(
            records=[SimpleNamespace(name="حالة يوم واحد", bed="Cath Lab Operation Theatre", mrn="3001", clean_mrn="3001", physician="Dr. X", contractor="Cash")],
            prev_sightings={},
            now_ms=t0,
            min_missing_polls=1,
        )
        # Patient disappears completely (went home) -> 0 transfers
        transfers, _ = bridge.detect_or_to_room_transfers(
            records=[],
            prev_sightings=s1,
            now_ms=t0 + 180_000,
            min_missing_polls=1,
        )
        self.assertEqual(transfers, [])


if __name__ == "__main__":
    unittest.main()
