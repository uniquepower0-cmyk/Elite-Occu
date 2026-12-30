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
                    {"ID": "sh4", "Title": "ERMedicalReport", "CreationDate": "2026-12-21T09:30:00", "IsRemoved": False},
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
        # DischargeSummary is excluded from medical_reports; only MedicalReport & ERMedicalReport match
        self.assertFalse(bridge._hmis_is_medical_report_sheet({"Title": "DischargeSummary"}))
        self.assertFalse(bridge._hmis_is_medical_report_sheet({"Title": "DischargeCard"}))
        self.assertTrue(bridge._hmis_is_medical_report_sheet({"Title": "MedicalReport"}))
        self.assertTrue(bridge._hmis_is_medical_report_sheet({"Title": "ERMedicalReport"}))
        self.assertTrue(bridge._hmis_is_medical_report_sheet({"Title": "MedicalReportHandover"}))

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
        pinfo = {"ArabicFullName": "أحمد علي", "PatientBarcode": "0000031550", "ContractorName": "Bupa", "FinancialStatusGUID": "Credit"}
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
            # Deliberately unsorted order & distinct GroupName vs GroupLineName to verify HMIS grouping & OrderID sorting
            {"OrderID": 5, "GroupName": "Pharmacy", "GroupLineName": "Medications", "GroupLineNameAR": "الأدوية", "LineDate": "2026-12-19", "LineName": "Ceftriaxone 1g", "Unit": "Vial", "Qty": 2, "LinePrice": 100, "OriginalAmount": 200, "ContractDiscount": 20, "LinePriceAfterContractDiscount": 180, "PatientShare": 15, "PatientMedicalStamp": 1, "PatientServiceFees": 2, "CompanyShare": 150, "CompanyMedicalStamp": 4, "CompanyServiceFees": 8},
            {"OrderID": 2, "GroupName": "Theatre", "GroupLineName": "Operations", "GroupLineNameAR": "العمليات", "LineDate": "2026-12-18", "LineName": "Appendectomy", "Unit": "Each", "Qty": 1, "LinePrice": 5000, "OriginalAmount": 5000, "ContractDiscount": 500, "LinePriceAfterContractDiscount": 4500, "SubPatientShare": 450, "SubCompanyShare": 4050},
            {"OrderID": 3, "GroupName": "OR Supplies", "GroupLineName": "Operations Consumables", "GroupLineNameAR": "مستلزمات العمليات", "LineDate": "2026-12-18", "LineName": "Vicryl Suture", "Unit": "Pack", "Qty": 3, "LinePrice": 150, "OriginalAmount": 450, "ContractDiscount": 45, "LinePriceAfterContractDiscount": 405, "SubPatientShare": 40.5, "SubCompanyShare": 364.5},
            {"OrderID": 6, "GroupName": "Lab Dept", "GroupLineName": "Laboratory", "GroupLineNameAR": "معمل", "LineDate": "2026-12-18", "LineName": "CBC", "Qty": 1, "LinePrice": 200, "OriginalAmount": 200, "ContractDiscount": 20, "LinePriceAfterContractDiscount": 180, "SubPatientShare": 18, "SubCompanyShare": 162},
            # Zero-price line should be excluded (matches HMIS Price > 0 filter)
            {"OrderID": 9, "GroupLineName": "Excluded", "LineName": "Zero Item", "Qty": 1, "LinePrice": 0, "OriginalAmount": 0, "NetAmount": 0},
        ]
        det_html = bridge._hmis_build_invoice_section("", pinfo, "inpatient", inv_hdr, lines)
        self.assertIn("Invoice Detailed Statement &amp; Date (Company)", det_html)
        # Bilingual per-category headers rendered in OrderID order (Operations < Operations Consumables < Medications < Laboratory)
        pos_ops = det_html.find("Operations (1)")
        pos_cons = det_html.find("Operations Consumables (1)")
        pos_meds = det_html.find("Medications (1)")
        pos_lab = det_html.find("Laboratory (1)")
        self.assertTrue(0 < pos_ops < pos_cons < pos_meds < pos_lab)
        self.assertIn('class="inv-cat-header"', det_html)
        self.assertIn("العمليات", det_html)
        self.assertIn("مستلزمات العمليات", det_html)
        self.assertIn("الأدوية", det_html)
        self.assertIn("Subtotal — Operations Consumables", det_html)
        # Unit suffix shown for Vial/Pack, omitted for Each
        self.assertIn("Ceftriaxone 1g (Vial)", det_html)
        self.assertIn("Vicryl Suture (Pack)", det_html)
        self.assertNotIn("Appendectomy (Each)", det_html)
        # Inpatient SubPatientShare (15 + 1 + 2 = 18.00) & SubCompanyShare (150 + 4 + 8 = 162.00)
        self.assertIn("18.00", det_html)
        self.assertIn("162.00", det_html)
        # Zero-price line excluded
        self.assertNotIn("Zero Item", det_html)
        # Separate bordered table per category (4 category tables + 1 totals table)
        self.assertEqual(det_html.count('class="data-table"'), 5)

        # Cash invoice hides Insured columns (Discount / Patient Share / Company Share)
        cash_pinfo = dict(pinfo, FinancialStatusGUID="Cash")
        cash_html = bridge._hmis_build_invoice_section("", cash_pinfo, "inpatient", inv_hdr, lines)
        self.assertIn("Total Amount", cash_html)
        self.assertNotIn("Company Share</th>", cash_html)

        # Summarized invoice reuses OrderID ordering & GroupLineName/GroupLineNameAR
        sum_html = bridge._hmis_build_invoice_summarized_section("", pinfo, "inpatient", inv_hdr, lines)
        self.assertIn("Invoice Summary For Company", sum_html)
        self.assertTrue(0 < sum_html.find("Operations") < sum_html.find("Operations Consumables") < sum_html.find("Medications") < sum_html.find("Laboratory"))
        self.assertIn("معمل", sum_html)
        self.assertNotIn("Zero Item", sum_html)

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

    def test_preview_to_fetch_cache_and_adaptive_polling(self) -> None:
        bridge._hmis_episode_cache.clear()
        calls = []

        def fake_get(rel_path: str, params=None, timeout=30):
            calls.append(rel_path)
            if "GetClinicalSheets" in rel_path:
                return []
            if "GetMedicalOrdersMaster" in rel_path:
                return {"RadOrders": [], "LabOrders": []}
            if "GetPatientInvoiceHeaderIfExists" in rel_path:
                return {
                    "PatientInvoiceGUID": "inv1",
                    "PatientInvoiceCode": "INV-1",
                    "DateFrom": "2026-12-20",
                    "InvoiceDetails": [
                        {"OrderID": 1, "GroupLineName": "Medications", "LineName": "Panadol", "Qty": 1, "LinePrice": 50, "OriginalAmount": 50, "SubPatientShare": 5, "SubCompanyShare": 45}
                    ],
                }
            if "GetPatientInfoBy" in rel_path:
                return {"ArabicFullName": "مريض", "PatientBarcode": "31550"}
            return []

        episodes = [{"visitGuid": "v-cache-1", "conditionGuid": "c-cache-1", "type": "Inpatient", "date": "2026-12-20"}]
        events = []

        def fake_cb(payload, post_fn=None):
            events.append(payload["event"])
            return True, ""

        with (
            patch.object(bridge, "_hmis_get_json", side_effect=fake_get),
            patch.object(bridge, "_hmis_fetch_logo_data_uri", return_value=""),
            patch.object(bridge, "_hmis_post_callback", side_effect=fake_cb),
        ):
            bridge.hmis_scan_patient_inventory("p-cache-1", episodes, "all", None)
            after_scan_calls = len(calls)
            bridge._hmis_execute_fetch(
                session_id="s1",
                chat_id="1",
                patient={"patientGuid": "p-cache-1", "name": "Ahmed", "mrn": "31550"},
                episodes=episodes,
                selected={"invoice_inpatient", "radiology"},
                date_mode="all",
                target_date=None,
                invoice_mode="detailed_date",
                status_msg_id=99,
            )
        # Only GetPatientInfoBy is newly fetched; invoice & orders came straight from RAM cache!
        self.assertEqual(calls[after_scan_calls:], ["MedicalModuleFinal/api/PhysicianPortal/GetPatientInfoBy"])
        # Streaming delivery with zero redundant per-file progress callbacks
        self.assertEqual(events, ["document", "complete"])

        # Adaptive burst polling intervals
        bridge._hmis_burst_until = 200.0
        self.assertEqual(bridge._hmis_get_poll_interval(now_ts=150.0), bridge.HMIS_CRAWLER_BURST_POLL_SEC)
        self.assertEqual(bridge._hmis_get_poll_interval(now_ts=250.0), bridge.HMIS_CRAWLER_IDLE_POLL_SEC)

    def test_search_auto_previews_latest_episode(self) -> None:
        bridge._hmis_episode_cache.clear()
        posted = []
        with (
            patch.object(bridge, "hmis_search_patients", return_value=[{"PatientGUID": "p1", "PatientBarcode": "31550", "ArabicFullName": "Ahmed"}]),
            patch.object(bridge, "hmis_get_patient_episodes", return_value=[
                {"VisitGUID": "v-new", "ConditionGUID": "c-new", "CreatedAtDate": "2026-12-20", "AdmissionTypeGUID": "Inpatient"},
                {"VisitGUID": "v-old", "ConditionGUID": "c-old", "CreatedAtDate": "2025-01-01", "AdmissionTypeGUID": "Inpatient"},
            ]),
            patch.object(bridge, "hmis_scan_patient_inventory", return_value=({"radiology": 0, "lab": 1, "medical_reports": 0, "invoice_inpatient": 1, "invoice_er": 0}, {"from": "2026-12-20", "to": "2026-12-20"})) as mock_scan,
            patch.object(bridge, "_hmis_post_callback", side_effect=lambda p, post_fn=None: (posted.append(p) or True, "")),
        ):
            bridge._hmis_process_job({"action": "search", "sessionId": "s1", "chatId": "1", "payload": {"query": "31550"}})
        self.assertEqual(len(posted), 1)
        self.assertEqual(posted[0]["selectedEpisodeIdx"], 0)
        self.assertIn("inventoryCounts", posted[0])
        # Only the latest episode was scanned
        self.assertEqual(len(mock_scan.call_args.args[1]), 1)
        self.assertEqual(mock_scan.call_args.args[1][0]["visitGuid"], "v-new")

    def test_unit_name_fetch_errors_and_job_expiry(self) -> None:
        # 1. UnitName (real HMIS field) supported and Each omitted
        self.assertIn("Ampoule", bridge._hmis_format_invoice_item_name({"LineName": "Voltaren", "UnitName": "Ampoule"}))
        self.assertNotIn("Each", bridge._hmis_format_invoice_item_name({"LineName": "Appendectomy", "UnitName": "Each"}))

        # 2. Invoice timeout surfaces in fetchErrors instead of being silently swallowed
        bridge._hmis_episode_cache.clear()
        posted = []

        def failing_get(rel_path: str, params=None, timeout=30):
            if "GetPatientInvoiceHeaderIfExists" in rel_path:
                raise RuntimeError("Read timed out after 90s")
            return {"ArabicFullName": "مريض", "PatientBarcode": "0000027204"}

        with (
            patch.object(bridge, "_hmis_get_json", side_effect=failing_get),
            patch.object(bridge, "_hmis_fetch_logo_data_uri", return_value=""),
            patch.object(bridge, "_hmis_post_callback", side_effect=lambda p, post_fn=None: (posted.append(p) or True, "")),
        ):
            bridge._hmis_execute_fetch(
                session_id="s-err",
                chat_id="1",
                patient={"patientGuid": "p-err", "name": "Anaas", "mrn": "0000027204"},
                episodes=[{"visitGuid": "146bc3c5-err", "conditionGuid": "c1", "type": "Inpatient", "date": "2026-12-05"}],
                selected={"invoice_inpatient"},
                date_mode="all",
                target_date=None,
                invoice_mode="detailed_date",
            )
        self.assertEqual(len(posted), 1)
        self.assertEqual(posted[0]["filesSent"], 0)
        self.assertEqual(len(posted[0]["fetchErrors"]), 1)
        self.assertIn("Read timed out after 90s", posted[0]["fetchErrors"][0])

        # 3. Job expiry guard skips jobs older than 10 minutes
        now = 1_700_000_000.0
        old_iso = datetime.datetime.fromtimestamp(now - 900, tz=datetime.timezone.utc).isoformat()
        fresh_iso = datetime.datetime.fromtimestamp(now - 30, tz=datetime.timezone.utc).isoformat()
        self.assertTrue(bridge._hmis_is_job_expired({"createdAt": old_iso}, max_age_sec=600.0, now_ts=now))
        self.assertFalse(bridge._hmis_is_job_expired({"createdAt": fresh_iso}, max_age_sec=600.0, now_ts=now))

    def test_nurse_discharge_list_and_actions(self) -> None:
        raw_beds = [
            {"AdmissionStatus": "Admitted", "BedName_EN": "Bed 400", "PatientBarcode": "1"},
            {"AdmissionStatus": "MedicalDischarge", "BedName_EN": "Bed 401", "PatientBarcode": "0000010001", "EnglishFullName": "مريض 1", "EpisodeGUID": "ep-1", "BedGUID": "b-1", "PatientGUID": "p-1"},
            {"AdmissionStatus": "FinancialDischarge", "BedName_EN": "Bed 402", "PatientBarcode": "0000010002", "EnglishFullName": "مريض 2", "EpisodeGUID": "ep-2", "BedGUID": "b-2", "PatientGUID": "p-2", "HasDischargeRequest": "TRUE"},
            {"AdmissionStatus": "FinancialDischarge", "BedName_EN": "Bed 405 C", "PatientBarcode": "0000010003", "EnglishFullName": "مرافق", "EpisodeGUID": "ep-3", "BedGUID": "b-3", "PatientGUID": "p-3", "IsForCompanion": True},
        ]
        with (
            patch.object(bridge, "_hmis_get_token_info", return_value=("tok", "uid-1")),
            patch.object(bridge, "_hmis_get_json", return_value=raw_beds),
        ):
            cases = bridge.hmis_list_nurse_discharge_cases()
            self.assertEqual(len(cases), 2)
            # FinancialDischarge sorted first, companion excluded
            self.assertEqual(cases[0]["admissionStatus"], "FinancialDischarge")
            self.assertTrue(cases[0]["hasDischargeRequest"])
            self.assertEqual(cases[1]["admissionStatus"], "MedicalDischarge")

            filtered = bridge.hmis_list_nurse_discharge_cases(search="401")
            self.assertEqual(len(filtered), 1)
            self.assertEqual(filtered[0]["bed"], "Bed 401")

        # Execute all 3 actions (mocked, no live HMIS mutation)
        with (
            patch.object(bridge, "HMIS_DISCHARGE_ACTIONS_DRY_RUN", False),
            patch.object(bridge, "_hmis_get_token_info", return_value=("tok", "uid-1")),
            patch.object(bridge, "_hmis_get_json", return_value=True) as mock_get,
            patch.object(bridge, "_hmis_post_json", return_value={}) as mock_post,
        ):
            r_med = bridge.hmis_execute_nurse_discharge_action(cases[1], "cancel_medical", requested_by="42")
            self.assertTrue(r_med["ok"])
            self.assertEqual(mock_get.call_args.args[0], "NursingModule/api/Inpatient/CancelMedicalOrders")

            r_fin = bridge.hmis_execute_nurse_discharge_action(cases[0], "cancel_financial", requested_by="42")
            self.assertTrue(r_fin["ok"])
            self.assertIn("Canceled Successfully", r_fin["message"])
            self.assertEqual(mock_get.call_args.args[0], "NursingModule/api/Inpatient/CancelFinancialOrders")

            r_phy = bridge.hmis_execute_nurse_discharge_action(cases[0], "physical_discharge", requested_by="42")
            self.assertTrue(r_phy["ok"])
            self.assertEqual(mock_post.call_args.args[0], "NursingModule/api/Inpatient/ApplyStatusWithPatient_NursePortal")
            self.assertEqual(mock_post.call_args.args[1]["Code"], "VacantDirty")
            self.assertEqual(mock_post.call_args.args[1]["ValueString4"], "PhysicalDischarge")
            self.assertEqual(mock_post.call_args.args[1]["ValueString5"], "CloseEpisode")

        # Dry-run kill-switch never calls HMIS write endpoints
        with (
            patch.object(bridge, "HMIS_DISCHARGE_ACTIONS_DRY_RUN", True),
            patch.object(bridge, "_hmis_post_json") as mock_post_dry,
        ):
            r_dry = bridge.hmis_execute_nurse_discharge_action(cases[0], "physical_discharge", requested_by="42")
            self.assertTrue(r_dry["ok"])
            self.assertTrue(r_dry["dryRun"])
            mock_post_dry.assert_not_called()

    def test_direct_telegram_delivery_env_allowlist_and_batched_poll(self) -> None:
        # 1. Env push allowlist accepts TELEGRAM_BOT_TOKEN while rejecting arbitrary keys
        self.assertTrue(bridge.is_allowed_env_key("TELEGRAM_BOT_TOKEN"))
        self.assertTrue(bridge.is_allowed_env_key("ELITE_COMPLY_ENABLED"))
        self.assertFalse(bridge.is_allowed_env_key("FORTINET_PASS"))
        self.assertFalse(bridge.is_allowed_env_key("RANDOM_SECRET"))

        # 2. Direct Bridge -> Telegram delivery skips Vercel callbacks when token is present
        bridge._hmis_episode_cache.clear()
        tg_posts = []

        def fake_tg_post(url: str, data=None, files=None, json=None, timeout=45):
            tg_posts.append((url, data, files, json))
            return MagicMock(status_code=200, json=lambda: {"ok": True}, text='{"ok":true}')

        with (
            patch.dict("os.environ", {"TELEGRAM_BOT_TOKEN": "123:DIRECT"}),
            patch.object(bridge, "_hmis_get_json", return_value={
                "PatientInvoiceGUID": "inv1",
                "PatientInvoiceCode": "INV-1",
                "DateFrom": "2026-12-20",
                "InvoiceDetails": [
                    {"OrderID": 1, "GroupLineName": "Medications", "LineName": "Panadol", "LineQuantity": 1, "LinePrice": 50, "NetAmount": 50, "PatientShare": 5, "CompanyShare": 45}
                ],
            }),
            patch.object(bridge, "_hmis_fetch_logo_data_uri", return_value=""),
            patch.object(bridge, "_hmis_get_callback_session", return_value=MagicMock(post=fake_tg_post)),
            patch.object(bridge, "_hmis_post_callback") as mock_vercel_cb,
        ):
            bridge._hmis_execute_fetch(
                session_id="s-dir",
                chat_id="42",
                patient={"patientGuid": "p1", "name": "Ahmed", "mrn": "31550"},
                episodes=[{"visitGuid": "v-dir-1", "conditionGuid": "c1", "type": "Inpatient", "date": "2026-12-20"}],
                selected={"invoice_inpatient"},
                date_mode="all",
                target_date=None,
                invoice_mode="detailed_date",
                status_msg_id=77,
            )
        mock_vercel_cb.assert_not_called()
        self.assertEqual(len(tg_posts), 2)
        self.assertIn("/sendDocument", tg_posts[0][0])
        self.assertIn("cc:hmis_pdf", tg_posts[0][1]["reply_markup"])
        self.assertIn("/editMessageText", tg_posts[1][0])

        # 3. Batched poll runs queue directly and signals main thread via Events (never calling sys.exit-prone handlers in worker)
        bridge._hmis_node_updated_at.clear()
        bridge._hmis_sync_control_dirty.clear()
        bridge._hmis_ec_control_dirty.clear()
        fake_session = MagicMock()
        fake_session.get.return_value = MagicMock(
            status_code=200,
            json=lambda: [
                {"path": "settings/hmis_crawler_queue", "updated_at": "t1"},
                {"path": "settings/sync_control", "updated_at": "s1"},
                {"path": "settings/elite_comply_control", "updated_at": "e1"},
            ],
        )
        with (
            patch.object(bridge, "SUPABASE_KEY", "test"),
            patch.object(bridge, "HMIS_USER", "u"),
            patch.object(bridge, "HMIS_PASS", "p"),
            patch.object(bridge, "get_supabase_session", return_value=fake_session),
            patch.object(bridge, "_hmis_poll_queue_once") as m_q,
            patch.object(bridge, "poll_standalone_control") as m_sc,
            patch.object(bridge, "poll_elite_comply_control") as m_ec,
        ):
            bridge._hmis_poll_all_control_nodes_once()
            self.assertEqual(fake_session.get.call_count, 1)
            m_q.assert_called_once()
            m_sc.assert_not_called()
            m_ec.assert_not_called()
            self.assertTrue(bridge._hmis_sync_control_dirty.is_set())
            self.assertTrue(bridge._hmis_ec_control_dirty.is_set())

            # Second poll with identical timestamps triggers zero handlers
            bridge._hmis_sync_control_dirty.clear()
            bridge._hmis_ec_control_dirty.clear()
            bridge._hmis_poll_all_control_nodes_once()
            self.assertEqual(fake_session.get.call_count, 2)
            m_q.assert_called_once()
            self.assertFalse(bridge._hmis_sync_control_dirty.is_set())
            self.assertFalse(bridge._hmis_ec_control_dirty.is_set())

    def test_hmis_callback_402_cooldown_skips_disabled_primary(self):
        bridge._APP_NODE_HEALTH_CACHE.clear()
        bridge._APP_NODE_DISABLED_UNTIL.clear()

        called_urls: list[str] = []

        def fake_post(url, data=None, headers=None, timeout=None):
            called_urls.append(url)
            if "elite-occu.vercel.app" in url:
                return MagicMock(status_code=402, text="Payment required\nDEPLOYMENT_DISABLED")
            return MagicMock(status_code=200, text="ok")

        with (
            patch.object(bridge, "SUPABASE_KEY", "test-secret"),
            patch.object(
                bridge,
                "get_app_base_urls",
                return_value=[
                    "https://elite-occu.vercel.app",
                    "https://elite-occu-mirror.vercel.app",
                ],
            ),
        ):
            # First call hits primary -> 402 -> fails over to mirror -> 200
            ok1, err1 = bridge._hmis_post_callback({"type": "search_result"}, post_fn=fake_post)
            self.assertTrue(ok1)
            self.assertEqual(err1, "")
            self.assertEqual(
                called_urls,
                [
                    "https://elite-occu.vercel.app/api/internal/hmis-crawler-callback",
                    "https://elite-occu-mirror.vercel.app/api/internal/hmis-crawler-callback",
                ],
            )

            # Second call goes directly to healthy mirror (0 calls to 402-disabled primary)
            called_urls.clear()
            ok2, err2 = bridge._hmis_post_callback({"type": "preview_result"}, post_fn=fake_post)
            self.assertTrue(ok2)
            self.assertEqual(err2, "")
            self.assertEqual(
                called_urls,
                ["https://elite-occu-mirror.vercel.app/api/internal/hmis-crawler-callback"],
            )

    def test_pp_orders_extracts_lab_rad_surgery_and_clickable_buttons(self) -> None:
        patient = {"patientGuid": "p1", "episodeGuid": "e1", "conditionGuid": "c1", "name": "Test Patient", "mrn": "0000280728"}
        master_payload = {
            "LabOrders": [
                {"PatientLabOrderGUID": "lab-1", "CreationDatetime": "2026-12-27T08:00:00", "StatusGUID": "12345678-1234-1234-1234-1234567890ab"},
                {"PatientLabOrderGUID": "lab-2", "LabInvestigationName": "CRP Quantitative", "CreationDatetime": "2026-12-28T09:15:00", "StatusName": "Completed"},
            ],
            "RadOrders": [
                {"PatientMIOrderDetailGUID": "rad-1", "MIInvestigationName": "CT Chest Without Contrast", "CreationDatetime": "2026-12-27T14:20:00", "ReportHTML": "<p>Clear lungs</p>"},
                {"PatientMIOrderDetailGUID": "rad-2", "MIInvestigationName": "Chest X-Ray PA", "CreationDatetime": "2026-12-25T16:00:00", "ReportHTML": ""},
            ],
            "SurgeryOrders": [
                {"FLOperationName": "Laparoscopic Cholecystectomy", "CreationDatetime": "2026-12-26T10:00:00", "Status": "Scheduled"},
            ],
        }

        def fake_get_cached(rel_path: str, params=None, timeout=30):
            if "GetMedicalOrdersMaster" in rel_path:
                return master_payload
            if "GetLabResultPrintDetails" in rel_path and (params or {}).get("LabOrderGUID") == "lab-1":
                return [{"InvestigationName": "Complete Blood Count (CBC)", "Value": "12.5"}]
            return []

        with patch.object(bridge, "_hmis_get_json_cached", side_effect=fake_get_cached):
            text, buttons = bridge.hmis_pp_get_orders_section(patient)

        self.assertIn("🧪 Lab Orders (2):", text)
        self.assertIn("CRP Quantitative", text)
        self.assertIn("Complete Blood Count (CBC)", text)
        self.assertNotIn("12345678-1234", text)
        self.assertIn("🩻 Radiology Orders (2):", text)
        self.assertIn("CT Chest Without Contrast", text)
        self.assertIn("Chest X-Ray PA", text)
        self.assertIn("🔪 Surgery Orders (1):", text)
        self.assertIn("Laparoscopic Cholecystectomy", text)
        self.assertEqual(len(buttons), 4)
        self.assertEqual([b["kind"] for b in buttons], ["lab", "lab", "rad", "rad"])
        self.assertEqual(buttons[0]["orderGuid"], "lab-2")  # newest-first
        self.assertEqual(buttons[2]["orderGuid"], "rad-1")

    def test_pp_financial_overview_and_pi_summary_include_applied_discounts(self) -> None:
        patient_cash = {"patientGuid": "p1", "episodeGuid": "e-cash", "name": "Cash Patient", "mrn": "1001", "bed": "Bed 316"}
        patient_cash_ins = {"patientGuid": "p3", "episodeGuid": "e-cash-ins", "name": "Smouha Patient", "mrn": "0000027204", "bed": "ICU VIP 5"}
        patient_ins = {"patientGuid": "p2", "episodeGuid": "e-ins", "name": "Insured Patient", "mrn": "1002", "bed": "Bed 204"}

        def fake_get_cached(rel_path: str, params=None, timeout=30):
            params = params or {}
            if "GetPatientInfoBy" in rel_path:
                return {"FinancialStatusGUID": "Cash" if params.get("episodeGUID") == "e-cash" else "Insured"}
            if "GetPatientInvoiceHeaderIfExists" in rel_path:
                if params.get("admissionGUID") == "e-cash":
                    return {
                        "PatientInvoiceGUID": "inv-cash",
                        "FinancialStatusGUID": "Cash",
                        "InvoiceTotal": 52000,
                        "InvoiceNetAmount": 48500,
                        "TotalPayments": 30000,
                        "CurrentRemaining": 18500,
                        "TotalContractDiscount": 0,
                        "InvoiceDetails": [],
                    }
                if params.get("admissionGUID") == "e-cash-ins":
                    return {
                        "PatientInvoiceGUID": "inv-cash-ins",
                        "ContractorType": "Cash Insured",
                        "ContractorName": "( Smouha Club 106 ) خصم نادي سموحة كاش",
                        "InvoiceTotal": 949741.02,
                        "InvoiceNetAmount": 816395.15,
                        "CompanyShare": 0.0,
                        "PatientShare": 816395.15,
                        "TotalPayments": 837525.0,
                        "CurrentRemaining": -21129.85,
                        "InvoiceDetails": [{"ContractDiscount": 222139.80}],
                    }
                return {
                    "PatientInvoiceGUID": "inv-ins",
                    "ContractorType": "Insurance",
                    "FinancialStatusGUID": "Credit",
                    "ContractorName": "Misr Insurance",
                    "InvoiceTotal": 40000,
                    "InvoiceNetAmount": 0.0,
                    "CompanyShare": 34800.0,
                    "TotalContractDiscount": 4200,
                    "InvoiceDetails": [],
                }
            if "GetInvoiceDiscountList" in rel_path:
                if params.get("PatientInvoiceGUID") == "inv-cash":
                    return [{"DiscountName": "Director Approval", "DiscountPercentage": 10, "Amount": 3500}]
                if params.get("PatientInvoiceGUID") == "inv-ins":
                    return [{"DiscountName": "Special Patient Share Discount", "Amount": 1000}]
            return []

        with patch.object(bridge, "_hmis_get_json_cached", side_effect=fake_get_cached):
            cash_txt = bridge.hmis_pp_get_section(patient_cash, "financial")
            cash_ins_txt = bridge.hmis_pp_get_section(patient_cash_ins, "financial")
            ins_txt = bridge.hmis_pp_get_section(patient_ins, "financial")

        self.assertIn("Payment Type: Cash", cash_txt)
        self.assertIn("Total Invoice: 48,500.00 EGP", cash_txt)
        self.assertIn("Total Discount: 3,500.00 EGP", cash_txt)
        self.assertIn("Director Approval (10%): 3,500.00 EGP", cash_txt)
        self.assertIn("Paid: 30,000.00 EGP", cash_txt)
        self.assertIn("Remaining: 18,500.00 EGP", cash_txt)

        self.assertIn("Payment Type: Cash (Cash Insured)", cash_ins_txt)
        self.assertIn("Contractor: ( Smouha Club 106 ) خصم نادي سموحة كاش", cash_ins_txt)
        self.assertIn("Total Invoice: 816,395.15 EGP", cash_ins_txt)
        self.assertIn("Total Discount: 222,139.80 EGP", cash_ins_txt)
        self.assertIn("Contract Discount: 222,139.80 EGP", cash_ins_txt)
        self.assertIn("Paid: 837,525.00 EGP", cash_ins_txt)
        self.assertIn("Remaining: -21,129.85 EGP (Credit)", cash_ins_txt)

        self.assertIn("Payment Type: Contractor (Insurance)", ins_txt)
        self.assertIn("Contractor: Misr Insurance", ins_txt)
        self.assertIn("Total Discount: 5,200.00 EGP", ins_txt)
        self.assertIn("Contract Discount: 4,200.00 EGP", ins_txt)
        self.assertIn("Special Patient Share Discount: 1,000.00 EGP", ins_txt)
        self.assertNotIn("Remaining:", ins_txt)

    def test_pp_latest_note_and_all_notes_fetch_doctors_only_no_nursing(self) -> None:
        import json as _json
        patient = {"patientGuid": "p1", "episodeGuid": "e1", "conditionGuid": "c1", "name": "Note Patient", "mrn": "2001"}
        sheets_payload = [
            {"ID": "sh-old", "Title": "Final_ProgressNotes", "CreationDate": "2026-12-26T08:00:00", "EnglishFullName": "Dr. Old", "PositionCategoryGUID": "Physician", "IsRemoved": False},
            {"ID": "sh-icu-dup", "Title": "ICU_ProgressNotes", "CreationDate": "2026-12-28T01:40:00", "EnglishFullName": "Dr. Mohamed Ali", "PositionCategoryGUID": "Physician", "IsRemoved": False},
            {"ID": "sh-new", "Title": "Final_ProgressNotes", "CreationDate": "2026-12-28T01:41:00", "EnglishFullName": "Dr. Mohamed Ali", "PositionCategoryGUID": "Physician", "IsRemoved": False},
            {"ID": "sh-nurse", "Title": "NursingProgressNotes", "CreationDate": "2026-12-28T09:00:00", "EnglishFullName": "Nurse One", "PositionCategoryGUID": "Nurse", "IsRemoved": False},
        ]
        sheet_bodies = {
            "sh-old": {"SheetJson": _json.dumps({"NewEvents": "Older doctor note"})},
            "sh-icu-dup": {"SheetJson": _json.dumps({"NewEvents": "Latest morning round stable"})},
            "sh-new": {"SheetJson": _json.dumps({"NewEvents": "Latest morning round stable", "FinalDiagnosisName": "Pneumonia"})},
        }
        master_payload = {
            "ProgressNotes": [],
            "NursingProgressNotes": [
                {"ProgressNotesDate": "2026-12-28T11:00:00", "Assesment": "Vital signs checked by nurse", "IsByNurse": True},
            ],
        }

        def fake_get_cached(rel_path: str, params=None, timeout=30):
            params = params or {}
            if "GetClinicalSheets" in rel_path:
                return sheets_payload
            if "GetSheetByID" in rel_path:
                return sheet_bodies.get(params.get("sheetid"), {})
            if "GetMedicalOrdersMaster" in rel_path:
                return master_payload
            return []

        with patch.object(bridge, "_hmis_get_json_cached", side_effect=fake_get_cached):
            latest = bridge.hmis_pp_get_section(patient, "latest_note")
            all_notes = bridge.hmis_pp_get_section(patient, "notes")

        self.assertIn("Doctor Progress Note (Final_ProgressNotes)", latest)
        self.assertIn("Dr. Mohamed Ali", latest)
        self.assertIn("Pneumonia", latest)
        self.assertIn("Latest morning round stable", latest)
        self.assertNotIn("Older doctor note", latest)
        self.assertNotIn("Vital signs checked by nurse", latest)

        self.assertIn("Doctors Progress Notes (2 unique):", all_notes)
        self.assertIn("Latest morning round stable", all_notes)
        self.assertIn("Older doctor note", all_notes)
        self.assertNotIn("Vital signs checked by nurse", all_notes)

    def test_pp_send_order_html_rad_and_pending_notice(self) -> None:
        patient = {"patientGuid": "p1", "episodeGuid": "e1", "conditionGuid": "c1", "name": "Rad Patient", "mrn": "3001"}
        master_payload = {
            "RadOrders": [
                {"PatientMIOrderDetailGUID": "rad-1", "MIInvestigationName": "CT Chest", "CreationDatetime": "2026-12-27T14:20:00", "ReportHTML": "<p>Normal CT</p>"},
                {"PatientMIOrderDetailGUID": "rad-2", "MIInvestigationName": "Chest X-Ray", "CreationDatetime": "2026-12-28T10:00:00", "ReportHTML": ""},
            ]
        }
        sent_docs: list[dict] = []
        sent_texts: list[str] = []

        def fake_get_cached(rel_path: str, params=None, timeout=30):
            if "GetMedicalOrdersMaster" in rel_path:
                return master_payload
            if "GetPatientInfoBy" in rel_path:
                return {"FullName": "Rad Patient", "MRN": "3001"}
            return {}

        with (
            patch.object(bridge, "_hmis_get_json_cached", side_effect=fake_get_cached),
            patch.object(bridge, "_hmis_fetch_logo_data_uri", return_value=""),
            patch.object(bridge, "_hmis_get_tg_token", return_value="tok"),
            patch.object(bridge, "_hmis_send_telegram_document_direct", side_effect=lambda **kw: (sent_docs.append(kw) or (True, ""))),
            patch.object(bridge, "_hmis_edit_or_send_telegram_text_direct", side_effect=lambda **kw: (sent_texts.append(kw["text"]) or (True, ""))),
        ):
            bridge.hmis_pp_send_order_html(patient, {"kind": "rad", "orderGuid": "rad-1", "label": "1. CT Chest", "date": "2026-12-27"}, "s1", "c1")
            bridge.hmis_pp_send_order_html(patient, {"kind": "rad", "orderGuid": "rad-2", "label": "2. Chest X-Ray", "date": "2026-12-28"}, "s1", "c1")

        self.assertEqual(len(sent_docs), 1)
        self.assertIn("Normal CT", sent_docs[0]["html_content"])
        self.assertEqual(len(sent_texts), 1)
        self.assertIn("No finalized radiology report yet", sent_texts[0])

    def test_pi_execute_action_batch_handles_success_and_partial_failure(self) -> None:
        invs = [
            {"invoiceGuid": "i1", "episodeGuid": "e1", "patientName": "Patient A", "mrn": "1001", "bed": "Bed 316"},
            {"invoiceGuid": "i2", "episodeGuid": "e2", "patientName": "Patient B", "mrn": "1002", "bed": "Bed 204"},
            {"invoiceGuid": "i3", "episodeGuid": "e3", "patientName": "Patient C", "mrn": "1003", "bed": ""},
        ]

        def fake_exec(inv, act, requested_by=""):
            if inv["invoiceGuid"] == "i2":
                return {
                    "ok": False,
                    "dryRun": False,
                    "actionLabel": "🔒 Close Invoice",
                    "patientName": inv["patientName"],
                    "mrn": inv["mrn"],
                    "invoiceNo": "PI-2",
                    "message": "Unreviewed items block close",
                }
            return {
                "ok": True,
                "dryRun": False,
                "actionLabel": "🔒 Close Invoice",
                "patientName": inv["patientName"],
                "mrn": inv["mrn"],
                "invoiceNo": inv["invoiceGuid"].upper(),
                "message": "Invoice closed successfully.",
            }

        with patch.object(bridge, "hmis_pi_execute_action", side_effect=fake_exec):
            res = bridge.hmis_pi_execute_action_batch(invs, "close", requested_by="chat-1")

        self.assertEqual(res["total"], 3)
        self.assertEqual(res["okCount"], 2)
        self.assertEqual(res["failCount"], 1)
        self.assertEqual(res["actionLabel"], "🔒 Close Invoice")
        self.assertEqual([r["mrn"] for r in res["results"]], ["1001", "1002", "1003"])
        self.assertEqual(res["results"][0]["bed"], "Bed 316")
        self.assertFalse(res["results"][1]["ok"])

    def test_close_invoice_hydrates_full_value_object_and_handles_empty_200(self) -> None:
        bridge._hmis_employee_safe_cache.clear()
        inv = {
            "invoiceGuid": "inv-111",
            "episodeGuid": "ep-222",
            "patientName": "Test Patient",
            "mrn": "0000040932",
            "invoiceNo": "1440029",
            "status": "Opened",
            "visitTypeGuid": "Inpatient",
        }
        header_resp = {
            "PatientInvoiceGUID": "inv-111",
            "PatientAdmissionGUID": "ep-222",
            "DateFrom": "2026-10-27T11:24:19.527",
            "CloseDate": None,
            "SeqID": 1440029,
            "PatientInvoiceCode": "PI.27102026_112419",
            "PatientInvoiceDescription": "Inpatient stay",
            "InvoiceTotal": 14978.6,
            "InvoiceStatus": "Opened",
            "DoesNeedRecalculation": False,
            "AdmittingPhysicianGUID": "doc-1",
            "CompanyShare": 8632.695,
            "PatientShare": 1200.0,
            "TotalItems": 500.0,
            "TotalServices": 14478.6,
            "TotalPackages": 0.0,
            "MedicalStamp": 20.0,
            "ServiceFees": 1123.395,
            "DiscountServiceFeesGUID": None,
            "ServiceFeesAfterDiscount": 1123.395,
            "DiscountServiceFeesValue": 0.0,
            "PatientShareServiceFees": 0.0,
            "CompanyShareServiceFees": 1123.395,
            "PatientShareMedicalStamp": 0.0,
            "CompanyShareMedicalStamp": 20.0,
            "InvoiceNetAmount": 9832.695,
            "TotalNetAmount": 9832.695,
            "EpisodeTypeGUID": None,
            "PaymentBy": None,
            "Notes": "Ready to close",
        }
        captured_post: list[tuple[str, dict]] = []

        def fake_get(path, params=None, timeout=45):
            if "GetPatientInvoiceHeaderIfExists" in path:
                return header_resp
            if "GetSafeForEmployee" in path:
                return [{"SafeGUID": "safe-999"}]
            raise AssertionError(f"Unexpected GET: {path}")

        def fake_post(path, payload, timeout=30):
            captured_post.append((path, payload))
            return None  # simulates HTTP 204 / empty 200 body

        with (
            patch.object(bridge, "HMIS_INVOICE_ACTIONS_DRY_RUN", False),
            patch.object(bridge, "_hmis_get_token_info", return_value=("tok-1", "uid-1")),
            patch.object(bridge, "_hmis_get_json", side_effect=fake_get),
            patch.object(bridge, "_hmis_post_json", side_effect=fake_post),
        ):
            res = bridge.hmis_pi_execute_action(inv, "close", requested_by="chat-1")

        self.assertTrue(res["ok"])
        self.assertIn("Invoice closed successfully", res["message"])
        self.assertEqual(len(captured_post), 1)
        path, body = captured_post[0]
        self.assertEqual(path, "BillingModuleRecalcNew2/api/PatientInvoice/CloseInvoice")
        self.assertEqual(body["ID"], "ep-222")
        self.assertEqual(body["Code"], "uid-1")
        self.assertEqual(body["Name"], "safe-999")
        self.assertIsNone(body["ValueObject2"])
        vo = body["ValueObject"]
        self.assertEqual(vo["PatientInvoiceGUID"], "inv-111")
        self.assertEqual(vo["PatientAdmissionGUID"], "ep-222")
        self.assertEqual(vo["DateFrom"], "2026-10-27T11:24:19.527")
        self.assertEqual(vo["PatientInvoiceCode"], 1440029)
        self.assertEqual(vo["InvoiceTotal"], 14978.6)
        self.assertEqual(vo["InvoiceNetAmount"], 9832.695)
        self.assertEqual(vo["EpisodeTypeGUID"], "Inpatient")
        self.assertEqual(vo["PaymentBy"], "Patient")
        self.assertEqual(vo["Notes"], "Ready to close")

    def test_close_invoice_pending_resolves_missing_episode_guid(self) -> None:
        bridge._hmis_employee_safe_cache.clear()
        pending_inv = {
            "invoiceGuid": "inv-pending-1",
            "episodeGuid": "",
            "patientName": "Pending Patient",
            "mrn": "0000272427",
            "invoiceNo": "PI.29122026_210850",
            "status": "Opened",
        }
        captured_post: list[dict] = []

        def fake_get(path, params=None, timeout=45):
            if "GetInvoiceById" in path:
                return {
                    "PatientInvoiceGUID": "inv-pending-1",
                    "PatientAdmissionGUID": "ep-resolved-9",
                    "DateFrom": "2026-12-29T21:08:49.88",
                    "InvoiceStatus": "Opened",
                }
            if "GetPatientInvoiceHeaderIfExists" in path:
                return {
                    "PatientInvoiceGUID": "inv-pending-1",
                    "PatientAdmissionGUID": "ep-resolved-9",
                    "DateFrom": "2026-12-29T21:08:49.88",
                    "InvoiceStatus": "Opened",
                    "InvoiceNetAmount": 3559.64,
                    "TotalNetAmount": 3559.64,
                }
            if "GetSafeForEmployee" in path:
                return []
            raise AssertionError(f"Unexpected GET: {path}")

        def fake_post(path, payload, timeout=30):
            captured_post.append(payload)
            return None

        with (
            patch.object(bridge, "HMIS_INVOICE_ACTIONS_DRY_RUN", False),
            patch.object(bridge, "_hmis_get_token_info", return_value=("tok-1", "uid-1")),
            patch.object(bridge, "_hmis_get_json", side_effect=fake_get),
            patch.object(bridge, "_hmis_post_json", side_effect=fake_post),
        ):
            res = bridge.hmis_pi_execute_action(pending_inv, "close", requested_by="chat-1")

        self.assertTrue(res["ok"])
        self.assertEqual(len(captured_post), 1)
        self.assertEqual(captured_post[0]["ID"], "ep-resolved-9")
        self.assertEqual(captured_post[0]["ValueObject"]["PatientAdmissionGUID"], "ep-resolved-9")
        self.assertIsNone(captured_post[0]["Name"])

    def test_hmis_post_json_extracts_inner_exception_and_handles_204_and_uid_header(self) -> None:
        class FakeResp:
            def __init__(self, status_code: int, text: str = "", json_body=None, reason: str = ""):
                self.status_code = status_code
                self.text = text
                self._json_body = json_body
                self.reason = reason

            def json(self):
                if isinstance(self._json_body, Exception):
                    raise self._json_body
                return self._json_body

        sent_headers: list[dict] = []

        class FakeSession:
            def __init__(self, resp):
                self._resp = resp

            def post(self, url, json=None, headers=None, timeout=30):
                sent_headers.append(dict(headers or {}))
                return self._resp

        # 1. HTTP 500 with nested InnerException + SQL trigger suffix
        err_resp = FakeResp(
            500,
            text='{"Message":"An error has occurred."}',
            json_body={
                "Message": "An error has occurred.",
                "ExceptionMessage": "An error occurred while updating the entries.",
                "InnerException": {
                    "ExceptionMessage": "Episode Is Opened, لا يوجد خروج طبي\r\nThe transaction ended in the trigger. The batch has been aborted."
                },
            },
        )
        with (
            patch.object(bridge, "_hmis_get_token_info", return_value=("tok-abc", "uid-xyz")),
            patch.object(bridge, "_hmis_get_http_session", return_value=FakeSession(err_resp)),
        ):
            with self.assertRaises(RuntimeError) as ctx:
                bridge._hmis_post_json("BillingModuleRecalcNew2/api/PatientInvoice/CloseInvoice", {"ID": "1"})
        self.assertEqual(str(ctx.exception), "Episode Is Opened, لا يوجد خروج طبي")
        self.assertEqual(sent_headers[-1]["Authorization"], "Bearer tok-abc")
        self.assertEqual(sent_headers[-1]["UID"], "uid-xyz")

        # 2. HTTP 204 No Content with empty body must not raise JSONDecodeError
        ok_204 = FakeResp(204, text="", json_body=ValueError("No JSON"))
        with (
            patch.object(bridge, "_hmis_get_token_info", return_value=("tok-abc", "uid-xyz")),
            patch.object(bridge, "_hmis_get_http_session", return_value=FakeSession(ok_204)),
        ):
            out = bridge._hmis_post_json("BillingModuleRecalcNew2/api/PatientInvoice/CloseInvoice", {"ID": "1"})
        self.assertIsNone(out)


if __name__ == "__main__":
    unittest.main()
