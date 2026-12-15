import copy
import unittest
from unittest.mock import patch

import sync_powerbi_relational as bridge


class FakeResp:
    def __init__(self, status_code: int, payload):
        self.status_code = status_code
        self._payload = payload
        self.text = str(payload)

    def json(self):
        return copy.deepcopy(self._payload)


class FakeSupabaseSession:
    def __init__(self, rows_by_path: dict, fail_urls: set[str] | None = None):
        self.rows_by_path = copy.deepcopy(rows_by_path)
        self.fail_urls = fail_urls or set()
        self.calls: list[str] = []
        self.post_calls: list[dict] = []

    def post(self, url: str, json=None, timeout=30, verify=True):
        self.calls.append(f"POST {url}")
        items = json if isinstance(json, list) else ([json] if json else [])
        for item in items:
            if isinstance(item, dict) and item.get("path"):
                self.post_calls.append(copy.deepcopy(item))
                self.rows_by_path[item["path"]] = {
                    "data": copy.deepcopy(item.get("data")),
                    "updated_at": item.get("updated_at") or "2026-12-15T10:00:00Z",
                }
        return FakeResp(201, [])

    def get(self, url: str, timeout=30, verify=True):
        self.calls.append(url)
        for pat in self.fail_urls:
            if pat in url:
                return FakeResp(500, {"error": "simulated failure"})

        if "path=eq.settings/sync_control" in url:
            row = self.rows_by_path.get("settings/sync_control")
            if not row:
                return FakeResp(200, [])
            if "select=updated_at" in url:
                return FakeResp(200, [{"updated_at": row["updated_at"]}])
            return FakeResp(200, [{"data": row["data"], "updated_at": row["updated_at"]}])

        if "path=eq.settings/sync_runners" in url:
            row = self.rows_by_path.get("settings/sync_runners")
            if not row:
                return FakeResp(200, [])
            if "select=updated_at" in url:
                return FakeResp(200, [{"updated_at": row["updated_at"]}])
            return FakeResp(200, [{"data": row["data"], "updated_at": row["updated_at"]}])

        part = url.split("path=in.(", 1)[1].split(")", 1)[0]
        wanted = [p.strip() for p in part.split(",") if p.strip()]
        out = []
        meta_only = url.endswith("select=path,updated_at")
        for p in wanted:
            row = self.rows_by_path.get(p)
            if not row:
                continue
            if meta_only:
                out.append({"path": p, "updated_at": row["updated_at"]})
            else:
                out.append({"path": p, "data": row["data"], "updated_at": row["updated_at"]})
        return FakeResp(200, out)


def _sample_rows():
    return {
        "state/metadata": {"updated_at": "2026-12-15T08:00:00Z", "data": {"lastActiveDate": "2026-12-15"}},
        "state/discharged": {"updated_at": "2026-12-15T08:00:00Z", "data": {"patients": [{"name": "Ali", "dischargeDate": "2026-12-15"}]}},
        "state/dialysis": {"updated_at": "2026-12-15T08:00:00Z", "data": {"patients": []}},
        "state/transfers": {"updated_at": "2026-12-15T08:00:00Z", "data": {"items": []}},
        "state/entries": {"updated_at": "2026-12-15T08:00:00Z", "data": {"items": []}},
        "history/occupancy_index": {"updated_at": "2026-12-15T08:00:00Z", "data": {"dates": ["2026-12-15"]}},
        "state/occupancy": {"updated_at": "2026-12-15T08:00:00Z", "data": {"current": [{"room": "301", "name": "Omar"}, {"room": "302", "name": "Sara"}]}},
        "state/registry": {"updated_at": "2026-12-15T08:00:00Z", "data": {"map": {"1001": "301"}}},
    }


class TestBridgeEgressCache(unittest.TestCase):
    def setUp(self):
        bridge.invalidate_supabase_state_cache()

    def test_fetch_existing_supabase_state_uses_2stage_cache_and_fetches_only_changed_nodes(self):
        sess = FakeSupabaseSession(_sample_rows())

        # 1. Cold boot: fetches 2 full batches
        res1 = bridge.fetch_existing_supabase_state(
            cairo_date_str="2026-12-15",
            session_override=sess,
            max_retries=1,
            retry_delay_sec=0,
        )
        self.assertTrue(res1["fetch_ok"])
        self.assertEqual(len(res1["discharged"]), 1)
        self.assertEqual(len(sess.calls), 2)

        # 2. Warm cycle with unchanged updated_at: ONLY 1 lightweight metadata call, ZERO data downloads
        sess.calls.clear()
        res2 = bridge.fetch_existing_supabase_state(
            cairo_date_str="2026-12-15",
            session_override=sess,
            max_retries=1,
            retry_delay_sec=0,
        )
        self.assertTrue(res2["fetch_ok"])
        self.assertEqual(len(res2["discharged"]), 1)
        self.assertEqual(len(sess.calls), 1)
        self.assertTrue(sess.calls[0].endswith("select=path,updated_at"))
        self.assertNotIn("select=path,data", sess.calls[0])

        # 3. Only state/discharged changes: Stage 2 downloads ONLY state/discharged (NOT state/occupancy!)
        sess.calls.clear()
        sess.rows_by_path["state/discharged"] = {
            "updated_at": "2026-12-15T08:30:00Z",
            "data": {"patients": [{"name": "Ali", "dischargeDate": "2026-12-15"}, {"name": "Mona", "dischargeDate": "2026-12-15"}]},
        }
        res3 = bridge.fetch_existing_supabase_state(
            cairo_date_str="2026-12-15",
            session_override=sess,
            max_retries=1,
            retry_delay_sec=0,
        )
        self.assertTrue(res3["fetch_ok"])
        self.assertEqual(len(res3["discharged"]), 2)
        self.assertEqual(len(sess.calls), 2)
        self.assertIn("state/discharged", sess.calls[1])
        self.assertNotIn("state/occupancy", sess.calls[1])

        # 4. Cairo day rollover bypasses previous day's cache and performs full fresh fetch
        sess.calls.clear()
        res4 = bridge.fetch_existing_supabase_state(
            cairo_date_str="2026-12-16",
            session_override=sess,
            max_retries=1,
            retry_delay_sec=0,
        )
        self.assertTrue(res4["fetch_ok"])
        self.assertEqual(len(sess.calls), 2)
        self.assertTrue(all("select=path,data,updated_at" in c for c in sess.calls))

    def test_fetch_existing_supabase_state_fails_closed_when_metadata_stage_errors(self):
        sess = FakeSupabaseSession(_sample_rows())
        ok_res = bridge.fetch_existing_supabase_state(
            cairo_date_str="2026-12-15",
            session_override=sess,
            max_retries=1,
            retry_delay_sec=0,
        )
        self.assertTrue(ok_res["fetch_ok"])

        # Fail metadata stage: MUST return fetch_ok=False (never silently reuse stale cache!)
        sess.fail_urls.add("select=path,updated_at")
        fail_res = bridge.fetch_existing_supabase_state(
            cairo_date_str="2026-12-15",
            session_override=sess,
            max_retries=1,
            retry_delay_sec=0,
        )
        self.assertFalse(fail_res["fetch_ok"])
        self.assertIn("metadata stage failed", fail_res["fetch_error"])

    def test_poll_standalone_control_skips_data_when_updated_at_unchanged(self):
        rows = {
            "settings/sync_control": {
                "updated_at": "2026-12-15T10:00:00Z",
                "data": {"paused": False, "runNowRequestId": 1, "restartRequestId": 0},
            }
        }
        sess = FakeSupabaseSession(rows)
        with (
            patch.object(bridge, "SUPABASE_KEY", "test-key"),
            patch.object(bridge, "_last_control_updated_at", ""),
            patch.object(bridge, "_is_paused", False),
            patch.object(bridge, "get_supabase_session", return_value=sess),
            patch.object(bridge, "publish_standalone_heartbeat", lambda: None),
        ):
            bridge.poll_standalone_control(init_only=True)
            self.assertEqual(len(sess.calls), 1)
            self.assertIn("select=data,updated_at", sess.calls[0])

            sess.calls.clear()
            bridge.poll_standalone_control(init_only=False)
            self.assertEqual(len(sess.calls), 1)
            self.assertIn("select=updated_at", sess.calls[0])

            sess.calls.clear()
            sess.rows_by_path["settings/sync_control"] = {
                "updated_at": "2026-12-15T10:05:00Z",
                "data": {"paused": True, "runNowRequestId": 1, "restartRequestId": 0},
            }
            bridge.poll_standalone_control(init_only=False)
            self.assertEqual(len(sess.calls), 2)
            self.assertIn("select=data,updated_at", sess.calls[1])
            self.assertTrue(bridge._is_paused)

    def test_heartbeat_constants_use_4min_interval_and_10min_stale_threshold(self):
        self.assertEqual(bridge.HEARTBEAT_INTERVAL_SEC, 240.0)
        self.assertEqual(bridge.STALE_RUNNER_SEC, 600.0)
        self.assertEqual(bridge.RUNNERS_REFRESH_INTERVAL_SEC, 600.0)

    def test_publish_standalone_heartbeat_throttles_unchanged_and_uses_2stage_readback(self):
        rows = {
            "settings/sync_runners": {
                "updated_at": "2026-12-15T10:00:00+00:00",
                "data": {"runners": [], "logs": []},
            }
        }
        sess = FakeSupabaseSession(rows)
        with (
            patch.object(bridge, "SUPABASE_KEY", "test-key"),
            patch.object(bridge, "get_supabase_session", return_value=sess),
            patch.object(bridge, "_check_on_prem_socket", return_value=True),
            patch.object(bridge, "_is_paused", False),
            patch.object(bridge, "_last_runners_fetch_ts", 0.0),
            patch.object(bridge, "_last_runners_updated_at", ""),
            patch.object(bridge, "_last_heartbeat_pub_ts", 0.0),
            patch.object(bridge, "_last_heartbeat_fingerprint", ""),
            patch.object(bridge, "_last_published_log_seq", 0),
            patch.object(bridge, "_runner_log_seq", 0),
            patch.object(bridge, "_cached_other_runners", []),
            patch.object(bridge, "_cached_other_logs", []),
        ):
            # 1. Initial publish writes once
            bridge.publish_standalone_heartbeat()
            self.assertEqual(len(sess.post_calls), 1)

            # 2. Immediate repeat with unchanged state & no new logs skips POST and GET
            sess.calls.clear()
            sess.post_calls.clear()
            bridge.publish_standalone_heartbeat()
            self.assertEqual(len(sess.post_calls), 0)
            self.assertEqual(len(sess.calls), 0)

            # 3. Refresh window elapsed + force=True, but remote updated_at still matches ours:
            #    MUST check select=updated_at and SKIP full select=data download!
            bridge._last_runners_fetch_ts = 0.0
            sess.calls.clear()
            sess.post_calls.clear()
            bridge.publish_standalone_heartbeat(force=True)
            self.assertEqual(len(sess.post_calls), 1)
            self.assertTrue(any("select=updated_at" in c for c in sess.calls))
            self.assertFalse(any("select=data" in c for c in sess.calls))

            # 4. When another runner writes (updated_at advances), refresh MUST fetch full data
            sess.rows_by_path["settings/sync_runners"] = {
                "updated_at": "2099-01-01T00:00:00+00:00",
                "data": {
                    "runners": [
                        {
                            "runnerId": "other-runner-1",
                            "platform": "windows",
                            "lastHeartbeatAt": "2099-01-01T00:00:00+00:00",
                        }
                    ],
                    "logs": [],
                },
            }
            bridge._last_runners_fetch_ts = 0.0
            sess.calls.clear()
            sess.post_calls.clear()
            bridge.publish_standalone_heartbeat(force=True)
            self.assertEqual(len(sess.post_calls), 1)
            self.assertTrue(any("select=updated_at" in c for c in sess.calls))
            self.assertTrue(any("select=data" in c for c in sess.calls))


if __name__ == "__main__":
    unittest.main()
