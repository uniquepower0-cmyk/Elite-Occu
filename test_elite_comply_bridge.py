import datetime
import hashlib
import unittest
from unittest.mock import MagicMock, patch

import sync_powerbi_relational as bridge


class TestEliteComplyBridge(unittest.TestCase):
    def setUp(self) -> None:
        bridge._ec_session = None
        bridge._ec_enabled = True
        bridge._ec_schedule_hours = [0, 6, 12, 18]
        bridge._ec_retention_days = 45
        bridge._ec_last_seen_run_now_id = 0
        bridge._ec_last_config_updated_at = ""
        bridge._ec_last_completed_slot_key = ""
        bridge._ec_last_uploaded_sha256 = ""
        bridge._ec_retry_after_ts = 0.0

    def test_noop_when_unconfigured(self) -> None:
        with (
            patch.object(bridge, "ELITE_COMPLY_SUPABASE_URL", ""),
            patch.object(bridge, "ELITE_COMPLY_SUPABASE_KEY", ""),
            patch.object(bridge, "ELITE_COMPLY_ENABLED_ENV", True),
            patch.object(bridge, "fortinet_reconnect") as mock_forti,
            patch.object(bridge, "fetch_elite_comply_occupancy_xlsx") as mock_fetch,
            patch.object(bridge, "get_elite_comply_supabase_session") as mock_sess,
        ):
            self.assertFalse(bridge.is_elite_comply_configured())
            bridge.poll_elite_comply_control(init_only=True)
            bridge.poll_elite_comply_control(init_only=False)
            self.assertFalse(
                bridge.maybe_run_scheduled_elite_comply_slot(
                    datetime.datetime(2026, 12, 17, 6, 0, tzinfo=bridge.CAIRO_TZ)
                )
            )
            self.assertFalse(bridge.run_elite_comply_sync_job(force=True, dry_run=False))
            mock_forti.assert_not_called()
            mock_fetch.assert_not_called()
            mock_sess.assert_not_called()

    def test_parse_schedule_hours(self) -> None:
        self.assertEqual(bridge.parse_elite_comply_schedule_hours("18, 0, 12, 6, 6"), [0, 6, 12, 18])
        self.assertEqual(bridge.parse_elite_comply_schedule_hours([0, 4, 8, 25, -1, "12"]), [0, 4, 8, 12])
        self.assertEqual(bridge.parse_elite_comply_schedule_hours("invalid"), [0, 6, 12, 18])
        self.assertEqual(bridge.parse_elite_comply_schedule_hours([]), [0, 6, 12, 18])

    def test_due_slot_matching(self) -> None:
        dt_06 = datetime.datetime(2026, 12, 17, 6, 12, tzinfo=bridge.CAIRO_TZ)
        dt_07 = datetime.datetime(2026, 12, 17, 7, 0, tzinfo=bridge.CAIRO_TZ)
        self.assertEqual(
            bridge.get_elite_comply_due_slot(dt_06, [0, 6, 12, 18], ""),
            ("2026-12-17T06", "06:00"),
        )
        self.assertIsNone(bridge.get_elite_comply_due_slot(dt_06, [0, 6, 12, 18], "2026-12-17T06"))
        self.assertIsNone(bridge.get_elite_comply_due_slot(dt_07, [0, 6, 12, 18], ""))

    def test_startup_catchup_due(self) -> None:
        now_utc = datetime.datetime(2026, 12, 20, 12, 0, tzinfo=datetime.timezone.utc)
        self.assertTrue(bridge.is_elite_comply_catchup_due("", now_utc=now_utc))
        self.assertTrue(bridge.is_elite_comply_catchup_due("not-a-date", now_utc=now_utc))
        self.assertTrue(bridge.is_elite_comply_catchup_due("2026-12-20T05:59:00Z", now_utc=now_utc))
        self.assertFalse(bridge.is_elite_comply_catchup_due("2026-12-20T09:00:00Z", now_utc=now_utc))

    def test_sync_upload_dedup_and_prune(self) -> None:
        sample_xlsx = b"PK\x03\x04" + b"x" * 1024
        expected_sha = hashlib.sha256(sample_xlsx).hexdigest()
        fake_now = datetime.datetime(2026, 12, 17, 6, 5, tzinfo=bridge.CAIRO_TZ)

        mock_session = MagicMock()
        post_ok = MagicMock(status_code=200, text="ok")
        prune_get = MagicMock(
            status_code=200,
            json=lambda: [
                {"id": "old-1", "storage_bucket": "occupancy-exports", "storage_path": "2026-10-01/06-00.xlsx"}
            ],
        )
        del_ok = MagicMock(status_code=204, text="")
        patch_ok = MagicMock(status_code=204, text="")

        mock_session.post.return_value = post_ok
        mock_session.get.return_value = prune_get
        mock_session.delete.return_value = del_ok
        mock_session.patch.return_value = patch_ok

        with (
            patch.object(bridge, "ELITE_COMPLY_SUPABASE_URL", "https://ec.supabase.co"),
            patch.object(bridge, "ELITE_COMPLY_SUPABASE_KEY", "service-key"),
            patch.object(bridge, "ELITE_COMPLY_ENABLED_ENV", True),
            patch.object(bridge, "get_cairo_now", return_value=fake_now),
            patch.object(bridge, "fortinet_reconnect"),
            patch.object(
                bridge,
                "fetch_elite_comply_occupancy_xlsx",
                return_value=(sample_xlsx, "elite_comply", 84),
            ),
            patch.object(bridge, "get_elite_comply_supabase_session", return_value=mock_session),
        ):
            # First run uploads + writes metadata + prunes expired files
            ok1 = bridge.run_elite_comply_sync_job(force=False, slot_label="06:00")
            self.assertTrue(ok1)
            self.assertEqual(bridge._ec_last_uploaded_sha256, expected_sha)
            self.assertEqual(mock_session.post.call_count, 2)
            storage_url = mock_session.post.call_args_list[0].args[0]
            self.assertTrue(storage_url.endswith("/storage/v1/object/occupancy-exports/2026-12-17/06-00.xlsx"))
            self.assertEqual(mock_session.delete.call_count, 2)

            # Second run with identical bytes skips Storage upload & metadata insert
            mock_session.post.reset_mock()
            ok2 = bridge.run_elite_comply_sync_job(force=False, slot_label="12:00")
            self.assertTrue(ok2)
            mock_session.post.assert_not_called()

            # Forced run uploads even when SHA-256 matches
            ok3 = bridge.run_elite_comply_sync_job(force=True, slot_label="manual-12-10")
            self.assertTrue(ok3)
            self.assertEqual(mock_session.post.call_count, 2)

    def test_failure_is_isolated_with_backoff(self) -> None:
        fake_now = datetime.datetime(2026, 12, 17, 12, 0, tzinfo=bridge.CAIRO_TZ)
        with (
            patch.object(bridge, "ELITE_COMPLY_SUPABASE_URL", "https://ec.supabase.co"),
            patch.object(bridge, "ELITE_COMPLY_SUPABASE_KEY", "service-key"),
            patch.object(bridge, "ELITE_COMPLY_ENABLED_ENV", True),
            patch.object(bridge, "fortinet_reconnect"),
            patch.object(bridge, "fetch_elite_comply_occupancy_xlsx", side_effect=RuntimeError("Power BI timeout")),
            patch.object(bridge, "_update_elite_comply_config_status") as mock_status,
        ):
            ok = bridge.maybe_run_scheduled_elite_comply_slot(fake_now)
            self.assertFalse(ok)
            self.assertEqual(bridge._ec_last_completed_slot_key, "")
            self.assertGreater(bridge._ec_retry_after_ts, 0.0)
            mock_status.assert_called_once()

    def test_remote_control_updates_schedule_and_triggers_run_now(self) -> None:
        mock_session = MagicMock()
        mock_session.get.return_value = MagicMock(
            status_code=200,
            json=lambda: [
                {
                    "enabled": True,
                    "schedule_hours": [0, 4, 8, 12, 16, 20],
                    "retention_days": 30,
                    "run_now_request_id": 5,
                    "updated_at": "2026-12-17T10:00:00Z",
                }
            ],
        )

        with (
            patch.object(bridge, "ELITE_COMPLY_SUPABASE_URL", "https://ec.supabase.co"),
            patch.object(bridge, "ELITE_COMPLY_SUPABASE_KEY", "service-key"),
            patch.object(bridge, "ELITE_COMPLY_ENABLED_ENV", True),
            patch.object(bridge, "get_elite_comply_supabase_session", return_value=mock_session),
            patch.object(bridge, "run_elite_comply_sync_job", return_value=True) as mock_run,
        ):
            bridge._ec_last_seen_run_now_id = 4
            bridge.poll_elite_comply_control(init_only=False)
            self.assertEqual(bridge._ec_schedule_hours, [0, 4, 8, 12, 16, 20])
            self.assertEqual(bridge._ec_retention_days, 30)
            self.assertEqual(bridge._ec_last_seen_run_now_id, 5)
            mock_run.assert_called_once()


class TestForcedRunIncludesEliteComply(unittest.TestCase):
    def _run(self, force: bool, configured: bool, enabled: bool = True) -> MagicMock:
        bridge._ec_enabled = enabled
        with (
            patch.object(bridge, "ELITE_COMPLY_SUPABASE_URL", "https://ec.supabase.co" if configured else ""),
            patch.object(bridge, "ELITE_COMPLY_SUPABASE_KEY", "k" if configured else ""),
            patch.object(bridge, "ELITE_COMPLY_ENABLED_ENV", True),
            patch.object(bridge, "_is_paused", False),
            patch.object(bridge, "is_recent_sync_fresh", return_value=False),
            patch.object(bridge, "publish_standalone_heartbeat"),
            patch.object(bridge, "fortinet_reconnect"),
            patch.object(bridge, "fetch_powerbi_and_sync"),
            patch.object(bridge, "fetch_powerbi_approvals_and_sync"),
            patch.object(bridge, "fetch_powerbi_opd_live_and_sync"),
            patch.object(bridge, "run_or_full_cycle"),
            patch.object(bridge, "fetch_powerbi_opd_and_sync"),
            patch.object(bridge, "run_elite_comply_sync_job", return_value=True) as ec,
        ):
            bridge.run_sync_job(force=force)
            return ec

    def test_forced_run_triggers_elite_comply(self) -> None:
        ec = self._run(force=True, configured=True)
        ec.assert_called_once()
        self.assertTrue(ec.call_args.kwargs["force"])

    def test_scheduled_run_does_not(self) -> None:
        self._run(force=False, configured=True).assert_not_called()

    def test_forced_run_noop_when_unconfigured_or_disabled(self) -> None:
        self._run(force=True, configured=False).assert_not_called()
        self._run(force=True, configured=True, enabled=False).assert_not_called()
        bridge._ec_enabled = True


class TestEnvPush(unittest.TestCase):
    def setUp(self) -> None:
        import tempfile, os
        self.dir = tempfile.mkdtemp()
        self.env = os.path.join(self.dir, ".env")
        with open(self.env, "w") as f:
            f.write("# header\nSUPABASE_URL=https://main\nPOWERBI_PASS=secret\nELITE_COMPLY_ENABLED=1\n")

    def _read(self) -> str:
        return open(self.env).read()

    def test_push_merges_and_preserves_other_lines(self) -> None:
        ok, detail, keys = bridge.apply_env_action(
            self.env, "push",
            {"ELITE_COMPLY_SUPABASE_URL": "https://ec", "ELITE_COMPLY_ENABLED": "1"},
        )
        self.assertTrue(ok)
        text = self._read()
        self.assertIn("SUPABASE_URL=https://main", text)
        self.assertIn("POWERBI_PASS=secret", text)
        self.assertIn("# header", text)
        self.assertIn("ELITE_COMPLY_SUPABASE_URL=https://ec", text)
        self.assertEqual(text.count("ELITE_COMPLY_ENABLED="), 1)

    def test_rejects_non_allowlisted_keys(self) -> None:
        ok, detail, keys = bridge.apply_env_action(
            self.env, "push", {"POWERBI_PASS": "hacked", "SUPABASE_URL": "x"}
        )
        self.assertFalse(ok)
        self.assertIn("POWERBI_PASS=secret", self._read())
        accepted, rejected = bridge.sanitize_env_updates(
            {"ELITE_COMPLY_X": "a\nINJECT=1", "ELITE_COMPLY_Y": "ok"}
        )
        self.assertEqual(accepted, {"ELITE_COMPLY_Y": "ok"})
        self.assertEqual(rejected, ["ELITE_COMPLY_X"])

    def test_empty_value_removes_key(self) -> None:
        bridge.apply_env_action(self.env, "push", {"ELITE_COMPLY_ENABLED": ""})
        self.assertNotIn("ELITE_COMPLY_ENABLED", self._read())

    def test_disable_and_revert(self) -> None:
        bridge.apply_env_action(self.env, "push", {"ELITE_COMPLY_SUPABASE_URL": "https://ec"})
        bridge.apply_env_action(self.env, "disable")
        self.assertIn("ELITE_COMPLY_ENABLED=0", self._read())
        ok, detail, _ = bridge.apply_env_action(self.env, "revert")
        self.assertTrue(ok)
        text = self._read()
        self.assertIn("ELITE_COMPLY_ENABLED=1", text)
        self.assertIn("ELITE_COMPLY_SUPABASE_URL=https://ec", text)
        self.assertIn("POWERBI_PASS=secret", text)

    def test_revert_without_backup_fails_and_backups_rotate(self) -> None:
        import os
        ok, detail, _ = bridge.apply_env_action(self.env, "revert")
        self.assertFalse(ok)
        for i in range(5):
            bridge.apply_env_action(self.env, "push", {"ELITE_COMPLY_HOURS_TEST": str(i)})
        self.assertTrue(os.path.exists(self.env + ".bak.3"))
        self.assertFalse(os.path.exists(self.env + ".bak.4"))


if __name__ == "__main__":
    unittest.main()
