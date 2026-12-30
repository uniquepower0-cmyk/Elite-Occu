import time
import unittest
from unittest.mock import MagicMock, patch

import sync_powerbi_relational as bridge


class TestEliteComplyExportFallback(unittest.TestCase):
    def setUp(self):
        bridge._ec_preferred_export_mode = None
        bridge._ec_preferred_export_mode_ts = 0.0

    def test_ordered_powerbi_columns_unchanged(self):
        """Ensure Hospital-Occupancy-Manager-REV primary 40-column contract is untouched."""
        self.assertEqual(len(bridge.ORDERED_POWERBI_COLUMNS), 40)
        self.assertIn("MRN", bridge.ORDERED_POWERBI_COLUMNS)
        self.assertIn("Patient Name", bridge.ORDERED_POWERBI_COLUMNS)
        self.assertIn("Floor Name", bridge.ORDERED_POWERBI_COLUMNS)
        self.assertIn("FloorStructureName_EN", bridge.ORDERED_POWERBI_COLUMNS)
        self.assertIn("PrograssNotes", bridge.ORDERED_POWERBI_COLUMNS)
        self.assertIn("Intial Assessment", bridge.ORDERED_POWERBI_COLUMNS)
        self.assertIn("VTE Summary", bridge.ORDERED_POWERBI_COLUMNS)

    @patch.object(bridge, "_count_xlsx_rows", return_value=85)
    @patch.object(bridge, "_get_elite_comply_model_info", return_value=("1874049876", None))
    @patch.object(bridge.requests, "post")
    def test_partial_fallback_preserves_vte_data_and_nutration(self, mock_post, _mock_model, _mock_rows):
        """When full elite_comply fails (e.g. PatientAdmissionGUID 500), fall back to VTE DATA + Nutration before standard_40."""
        seen_column_sets = []

        def fake_post(_url, json=None, **_kwargs):
            cols = [
                c["Name"]
                for c in json["executeSemanticQueryRequest"]["queries"][0]["Query"]["Commands"][1]["ExportDataCommand"]["Columns"]
            ]
            seen_column_sets.append(cols)
            resp = MagicMock()
            if "PatientAdmissionGUID" in cols:
                resp.raise_for_status.side_effect = RuntimeError("500 Server Error")
                return resp
            resp.raise_for_status.return_value = None
            resp.content = b"PK\x03\x04" + b"0" * 1024
            return resp

        mock_post.side_effect = fake_post

        content, mode, row_count = bridge.fetch_elite_comply_occupancy_xlsx(auth=None)
        self.assertEqual(mode, "elite_comply_vte_nutr")
        self.assertEqual(row_count, 85)
        self.assertGreaterEqual(len(content), 512)
        self.assertEqual(len(seen_column_sets), 2)
        self.assertIn("VTE DATA", seen_column_sets[1])
        self.assertIn("Nutration", seen_column_sets[1])

    @patch.object(bridge, "_count_xlsx_rows", return_value=85)
    @patch.object(bridge, "_get_elite_comply_model_info", return_value=("1874049876", None))
    @patch.object(bridge.requests, "post")
    def test_degraded_cache_expires_after_one_hour(self, mock_post, _mock_model, _mock_rows):
        """Degraded standard_40 cache must expire after 1h (3600s), not 24h, so elite_comply is retried."""
        bridge._ec_preferred_export_mode = "standard_40"
        bridge._ec_preferred_export_mode_ts = time.time() - 3700.0

        resp = MagicMock()
        resp.raise_for_status.return_value = None
        resp.content = b"PK\x03\x04" + b"0" * 1024
        mock_post.return_value = resp

        _content, mode, _rows = bridge.fetch_elite_comply_occupancy_xlsx(auth=None)
        self.assertEqual(mode, "elite_comply")


class TestComplyForceFetchControl(unittest.TestCase):
    def setUp(self):
        bridge._last_seen_run_now_id = 0
        bridge._last_seen_restart_id = 0
        bridge._last_seen_comply_force_fetch_id = 0
        bridge._is_paused = True
        bridge._last_control_updated_at = ""

    def _mock_session_with_control(self, ctrl_data, updated_at="2026-12-29T17:00:00Z"):
        session = MagicMock()
        resp = MagicMock()
        resp.status_code = 200
        resp.json.return_value = [{"data": ctrl_data, "updated_at": updated_at}]
        session.get.return_value = resp
        return session

    @patch.object(bridge, "publish_standalone_heartbeat")
    @patch.object(bridge, "check_and_apply_env_request")
    @patch.object(bridge, "check_and_apply_bridge_ota")
    @patch.object(bridge, "run_sync_job")
    @patch.object(bridge, "run_elite_comply_sync_job", return_value=True)
    @patch.object(bridge, "is_elite_comply_configured", return_value=True)
    @patch.object(bridge, "get_supabase_session")
    def test_comply_force_fetch_runs_only_comply_and_dedupes(
        self,
        mock_get_session,
        _mock_configured,
        mock_run_comply,
        mock_run_sync,
        _mock_ota,
        _mock_env,
        mock_hb,
    ):
        with patch.object(bridge, "SUPABASE_KEY", "test-key"):
            # 1. init_only records existing ID without triggering
            mock_get_session.return_value = self._mock_session_with_control(
                {"paused": True, "complyForceFetchRequestId": 1000},
                updated_at="2026-12-29T17:00:00Z",
            )
            bridge.poll_standalone_control(init_only=True)
            self.assertEqual(bridge._last_seen_comply_force_fetch_id, 1000)
            mock_run_comply.assert_not_called()
            mock_run_sync.assert_not_called()

            # 2. Newer complyForceFetchRequestId triggers ONLY run_elite_comply_sync_job(force=True)
            mock_get_session.return_value = self._mock_session_with_control(
                {"paused": True, "complyForceFetchRequestId": 2000},
                updated_at="2026-12-29T17:01:00Z",
            )
            bridge.poll_standalone_control(init_only=False)
            self.assertEqual(bridge._last_seen_comply_force_fetch_id, 2000)
            self.assertTrue(bridge._is_paused)
            mock_run_comply.assert_called_once()
            self.assertTrue(mock_run_comply.call_args.kwargs.get("force"))
            mock_run_sync.assert_not_called()
            mock_hb.assert_called_once()

            # 3. Repeating the same ID does not re-trigger
            mock_get_session.return_value = self._mock_session_with_control(
                {"paused": True, "complyForceFetchRequestId": 2000},
                updated_at="2026-12-29T17:02:00Z",
            )
            bridge.poll_standalone_control(init_only=False)
            mock_run_comply.assert_called_once()

    def test_db_column_mode_normalization_avoids_check_violation(self):
        self.assertEqual(bridge._normalize_elite_comply_db_column_mode("elite_comply"), "elite_comply")
        self.assertEqual(bridge._normalize_elite_comply_db_column_mode("elite_comply_vte_nutr"), "elite_comply")
        self.assertEqual(bridge._normalize_elite_comply_db_column_mode("elite_comply_vte_only"), "elite_comply")
        self.assertEqual(bridge._normalize_elite_comply_db_column_mode("elite_comply_nutr_only"), "elite_comply")
        self.assertEqual(bridge._normalize_elite_comply_db_column_mode("standard_40"), "standard_40")
        self.assertEqual(bridge._normalize_elite_comply_db_column_mode("fallback_visual"), "fallback_visual")


if __name__ == "__main__":
    unittest.main()
