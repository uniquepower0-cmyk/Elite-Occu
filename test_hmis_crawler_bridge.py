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

    def test_medical_report_and_discharge_summary_templates(self) -> None:
        pinfo = {
            "ArabicFullName": "أحمد علي",
            "PatientBarcode": "0000031550",
            "PatientAgeDBComputed": "45 Y",
            "GenderGUID": "Male",
            "FinancialStatusGUID": "Credit",
            "ContractorName": "AXA Egypt",
            "AdmissionDate": "2026-12-18T10:00:00",
            "DischargeDate": "2026-12-21T14:00:00",
        }
        med_html = bridge._hmis_build_med_report_section(
            "",
            pinfo,
            {"ID": "sh1", "Title": "MedicalReport", "CreationDate": "2026-12-21T12:00:00", "EnglishFullName": "Dr. Samir"},
            {
                "SeqID": 101,
                "SheetJson": json.dumps({
                    "DiagnosisNotes": "Acute appendicitis",
                    "ReasonForAdmission": "RLQ pain",
                    "SignificantLabResults": [{"TestName": "WBC", "Result": "15.2", "Date": "2026-12-18"}],
                    "SignificantProcedures": [{"Procedure": "Appendectomy", "Findings": "Inflamed appendix", "Date": "2026-12-19"}],
                }),
            },
        )
        self.assertIn("Medical Report (تقرير طبي)", med_html)
        self.assertIn("Patient Name (اسم المريض)", med_html)
        self.assertIn("Male (ذكر)", med_html)
        self.assertIn("Treating Physician (الطبيب المعالج)", med_html)
        self.assertIn("Medical Director (المدير الطبي)", med_html)
        self.assertIn("Significant Lab Investigations", med_html)
        self.assertIn("Appendectomy", med_html)

        ds_html = bridge._hmis_build_med_report_section(
            "",
            pinfo,
            {"ID": "sh2", "Title": "DischargeSummary", "CreationDate": "2026-12-21T13:00:00"},
            {
                "SeqID": 102,
                "SheetJson": json.dumps({
                    "Diagnosis": "Post-op appendectomy",
                    "DischargeInstructions": "Keep wound dry",
                    "DischargeMedications": [{"DrugName": "Augmentin 1g", "RouteName": "Oral", "Dose": "1 tab", "Frequency": "BID", "Duration": "7 days"}],
                }),
            },
        )
        self.assertIn("Discharge Summary / ملخص الخروج", ds_html)
        self.assertIn("Discharge Medications / أدوية الخروج", ds_html)
        self.assertIn("Augmentin 1g", ds_html)

    def test_invoice_detailed_date_and_summarized_templates(self) -> None:
        pinfo = {"ArabicFullName": "أحمد علي", "PatientBarcode": "0000031550", "ContractorName": "Bupa"}
        inv_hdr = {
            "PatientInvoiceCode": "INV-9001",
            "DateFrom": "2026-12-18",
            "CloseDate": "2026-12-21",
            "PatientShareServiceFees": 20.0,
            "CompanyShareServiceFees": 80.0,
            "PatientShareMedicalStamp": 5.0,
            "CompanyShareMedicalStamp": 15.0,
        }
        lines = [
            {"GroupName": "Laboratory", "GroupLineName": "Laboratory", "GroupLineNameAR": "معمل", "LineDate": "2026-12-18", "LineName": "CBC", "Qty": 1, "LinePrice": 200, "OriginalAmount": 200, "ContractDiscount": 20, "LinePriceAfterContractDiscount": 180, "SubPatientShare": 18, "SubCompanyShare": 162},
            {"GroupName": "Laboratory", "GroupLineName": "Laboratory", "GroupLineNameAR": "معمل", "LineDate": "2026-12-19", "LineName": "CRP", "Qty": 1, "LinePrice": 150, "OriginalAmount": 150, "ContractDiscount": 15, "LinePriceAfterContractDiscount": 135, "SubPatientShare": 13.5, "SubCompanyShare": 121.5},
        ]
        det_html = bridge._hmis_build_invoice_section("", pinfo, "inpatient", inv_hdr, lines)
        self.assertIn("Invoice Detailed Statement &amp; Date (Company)", det_html)
        self.assertIn("2026-12-18", det_html)
        self.assertIn("CBC", det_html)
        self.assertIn("Service Fees", det_html)
        self.assertIn("Medical Stamp", det_html)

        sum_html = bridge._hmis_build_invoice_summarized_section("", pinfo, "inpatient", inv_hdr, lines)
        self.assertIn("Invoice Summary For Company", sum_html)
        self.assertIn("Laboratory", sum_html)
        self.assertIn("معمل", sum_html)
        self.assertIn("350.00", sum_html)
        self.assertIn("35.00", sum_html)

    def test_lab_report_print_group_page_breaks_and_micro(self) -> None:
        pinfo = {"ArabicFullName": "أحمد علي", "PatientID": "31550", "GenderGUID": "Male", "PatientAgeDBComputed": "45 Y"}
        master = {"ReceivedDate": "2026-12-20T08:00:00", "CollectedDate": "2026-12-20T08:15:00", "ConfirmedDate": "2026-12-20T10:00:00", "EpisodeType": "Inpatient", "EmployeeName": "Dr. Mona"}
        details = [
            {"PrintGroupName": "Hematology", "InvestigationName": "CBC", "ComponentName": "Hemoglobin", "Value": "9.5", "Unit": "g/dL", "NormalRange": "13-17", "IsUpNormal": True, "PanicType": "Low"},
            {"PrintGroupName": "Chemistry", "InvestigationName": "LFT", "ComponentName": "ALT", "Value": "28", "Unit": "U/L", "NormalRange": "7-55", "PanicType": "Acceptable"},
        ]
        lab_html = bridge._hmis_build_lab_section("", pinfo, "lab-guid-1234", master, details)
        self.assertIn("Hematology", lab_html)
        self.assertIn("Chemistry", lab_html)
        self.assertIn('class="doc-page-break"', lab_html)
        self.assertIn("Verified By / Pathologist", lab_html)
        self.assertIn("Laboratory Director", lab_html)
        self.assertIn('class="abnormal"', lab_html)


if __name__ == "__main__":
    unittest.main()
