import datetime
import gzip
import json
import unittest
from unittest.mock import MagicMock, patch

import sync_powerbi_relational as bridge


class TestHmisCrawlerBridge(unittest.TestCase):
    def test_mrn_and_digit_normalization(self) -> None:
        self.assertEqual(bridge.hmis_normalize_digits("٣١٥٥٠"), "31550")
        self.assertEqual(bridge.hmis_normalize_mrn_core("0000031550"), "31550")
        self.assertEqual(bridge.hmis_normalize_mrn_core("٣١٥٥٠"), "31550")
        self.assertEqual(bridge.hmis_normalize_mrn_core("0000"), "0")
        self.assertEqual(bridge.hmis_normalize_mrn_core("ABC-12"), "abc-12")

    def test_date_bounds_and_filter(self) -> None:
        today = datetime.date(2026, 12, 21)
        self.assertEqual(bridge.hmis_resolve_date_bounds("today", today_date=today), ("2026-12-21", "2026-12-21"))
        self.assertEqual(bridge.hmis_resolve_date_bounds("last_7d", today_date=today), ("2026-12-15", "2026-12-21"))
        self.assertEqual(bridge.hmis_resolve_date_bounds("specific", "2026-01-24", today_date=today), ("2026-01-24", "2026-01-24"))
        self.assertTrue(bridge.hmis_matches_date_filter("2026-12-15T08:00:00", "last_7d", today_date=today))
        self.assertFalse(bridge.hmis_matches_date_filter("2026-12-14T23:59:59", "last_7d", today_date=today))
        self.assertTrue(bridge.hmis_matches_date_filter("2020-05-01T10:00:00", "all", today_date=today))

    def test_search_patients_exact_mrn_and_dedup(self) -> None:
        sample_rows = [
            {"PatientGUID": "p1", "PatientBarcode": "0000031550", "ArabicFullName": "مريض تجريبي"},
            {"PatientGUID": "p1", "PatientBarcode": "0000031550", "ArabicFullName": "مريض تجريبي"},
            {"PatientGUID": "p2", "PatientBarcode": "0000099999", "ArabicFullName": "آخر"},
        ]
        with patch.object(bridge, "_hmis_post_json", return_value=sample_rows) as mock_post:
            found = bridge.hmis_search_patients("٣١٥٥٠")
            self.assertEqual(len(found), 1)
            self.assertEqual(found[0]["PatientGUID"], "p1")
            # Should search with 10-digit zero-padded MRN first
            self.assertEqual(mock_post.call_args.args[1]["Search"], "0000031550")

    def test_scan_patient_inventory_counts(self) -> None:
        def fake_get(rel_path: str, params=None, timeout=30):
            if "GetClinicalSheets" in rel_path:
                return [
                    {"ID": "sh1", "Title": "MedicalReport", "CreationDate": "2026-12-20T10:00:00"},
                    {"ID": "sh2", "Title": "NursingNote", "CreationDate": "2026-12-20T11:00:00"},
                    {"ID": "sh3", "Title": "DischargeSummary", "CreationDate": "2026-12-21T09:00:00", "IsRemoved": False},
                ]
            if "GetMedicalOrdersMaster" in rel_path:
                return {
                    "RadOrders": [
                        {"PatientMIOrderDetailGUID": "r1", "CreationDatetime": "2026-12-20T12:00:00", "ReportHTML": "<p>Normal</p>"},
                        {"PatientMIOrderDetailGUID": "r2", "CreationDatetime": "2026-12-20T13:00:00", "ReportHTML": ""},
                    ],
                    "LabOrders": [
                        {"PatientLabOrderGUID": "l1", "CreationDatetime": "2026-12-20T08:00:00"},
                        {"PatientLabOrderGUID": "l1", "CreationDatetime": "2026-12-20T08:00:00"},
                        {"PatientLabOrderGUID": "l2", "CreationDatetime": "2026-12-21T08:00:00"},
                    ],
                }
            if "GetPatientInvoiceHeaderIfExists" in rel_path:
                return {"PatientInvoiceGUID": "inv1", "DateFrom": "2026-12-20", "InvoiceDetails": [{"LineDate": "2026-12-20"}]}
            return []

        episodes = [{"visitGuid": "v1", "conditionGuid": "c1", "type": "Inpatient", "date": "2026-12-20"}]
        with patch.object(bridge, "_hmis_get_json", side_effect=fake_get):
            counts, date_range = bridge.hmis_scan_patient_inventory("p1", episodes, "all", None)

        self.assertEqual(counts, {
            "radiology": 1,
            "lab": 2,
            "medical_reports": 2,
            "invoice_inpatient": 1,
            "invoice_er": 0,
        })
        self.assertEqual(date_range, {"from": "2026-12-20", "to": "2026-12-21"})

    def test_combine_category_html_adds_toc_and_page_breaks(self) -> None:
        html_single = bridge.hmis_combine_category_html("T", "Lab Reports", "Ahmed", "31550", [("2026-12-20 — CBC", "<p>One</p>")])
        self.assertNotIn('class="cover-box"', html_single)
        self.assertIn("<p>One</p>", html_single)

        html_multi = bridge.hmis_combine_category_html(
            "T",
            "Lab Reports",
            "Ahmed",
            "31550",
            [("2026-12-20 — CBC", "<p>One</p>"), ("2026-12-21 — Chemistry", "<p>Two</p>")],
        )
        self.assertIn('class="cover-box"', html_multi)
        self.assertIn('class="doc-page-break"', html_multi)
        self.assertIn("2026-12-20 — CBC", html_multi)
        self.assertIn("2026-12-21 — Chemistry", html_multi)

    def test_callback_signs_hmac_and_gzips_large_payload(self) -> None:
        import base64
        captured = {}

        def fake_post(url: str, data=None, headers=None, timeout=45):
            captured["url"] = url
            captured["data"] = data
            captured["headers"] = headers
            return MagicMock(status_code=200, text="ok")

        big_html = "<div>" + ("A" * 300_000) + "</div>"
        with (
            patch.dict("os.environ", {"SUPABASE_KEY": "test-secret"}),
            patch.object(bridge, "get_app_base_urls", return_value=["https://elite-occu.vercel.app"]),
        ):
            ok, err = bridge._hmis_post_callback({"event": "document", "htmlContent": big_html}, post_fn=fake_post)

        self.assertTrue(ok)
        self.assertEqual(err, "")
        self.assertEqual(captured["url"], "https://elite-occu.vercel.app/api/internal/hmis-crawler-callback")
        self.assertNotIn("Content-Encoding", captured["headers"])
        self.assertIn("X-VIP-Alert-Signature", captured["headers"])
        body_json = json.loads(captured["data"].decode("utf-8"))
        self.assertIn("htmlGzipBase64", body_json)
        self.assertNotIn("htmlContent", body_json)
        decompressed = gzip.decompress(base64.b64decode(body_json["htmlGzipBase64"])).decode("utf-8")
        self.assertEqual(len(decompressed), len(big_html))


if __name__ == "__main__":
    unittest.main()
