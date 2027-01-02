import datetime
import io
import os
import sys
from unittest.mock import patch

import openpyxl

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "Bridge"))
import sync_powerbi_relational as br


def _build_sample_early_discharge_xlsx(rows: list[tuple]) -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append([None] * 8)
    ws.append([None] * 8)
    ws.append([
        "Bed Name",
        "PatientID",
        "Patient Name",
        "Discharge Date",
        "Discharge Time",
        "Admitting Physiciain",
        "Parent Speciality",
        "Created By",
    ])
    for r in rows:
        ws.append(list(r))
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_parse_filters_strictly_to_target_date_and_deduplicates():
    xlsx = _build_sample_early_discharge_xlsx([
        ("Bed 327", "1001", "Old Case", "2026-12-13", "01:00", "Dr A", "ICU", "User 1"),
        ("Bed 404 B", "1002", "Today Case", "2026-12-27", "08:45", "Dr B", "OBGYN", "User 2"),
        ("Bed 406", "1003", "Tomorrow 1", "2026-12-28", "10:00", "Dr C", "Pediatrics", "User 3"),
        ("NICU Bed 1", "1004", "Tomorrow 2", "2026-12-28", "12:00", "Dr D", "Pediatrics", "User 3"),
        ("Well Baby Bed 7", "1005", "Tomorrow 3", datetime.date(2026, 12, 28), "14:00", "Dr D", "Pediatrics", "User 3"),
        ("  bed   406  ", "1006", "Duplicate Bed", "2026-12-28", "15:00", "Dr E", "Pediatrics", "User 3"),
    ])

    beds = br.parse_powerbi_early_discharge_excel(xlsx, "2026-12-28")
    assert beds == ["Bed 406", "NICU Bed 1", "Well Baby Bed 7"]


def test_parse_returns_empty_when_no_tomorrow_cases():
    xlsx = _build_sample_early_discharge_xlsx([
        ("Bed 327", "1001", "Old Case", "2026-12-13", "01:00", "Dr A", "ICU", "User 1"),
        ("Bed 404 B", "1002", "Today Case", "2026-12-27", "08:45", "Dr B", "OBGYN", "User 2"),
    ])
    assert br.parse_powerbi_early_discharge_excel(xlsx, "2026-12-28") == []


def test_scheduled_early_discharge_runs_once_at_02_00_to_02_12_cairo():
    br._early_discharge_last_synced_cairo_date = None
    br._early_discharge_retry_after_ts = 0.0

    with patch.object(br, "fetch_powerbi_early_discharge_and_sync", return_value={"ok": True, "beds": ["Bed 406"]}) as mock_sync:
        # Too early (01:59)
        assert br.maybe_run_scheduled_early_discharge_sync(datetime.datetime(2026, 12, 28, 1, 59)) is False
        assert mock_sync.call_count == 0

        # Too late (02:13 — past autofill window before 02:15 cron)
        assert br.maybe_run_scheduled_early_discharge_sync(datetime.datetime(2026, 12, 28, 2, 13)) is False
        assert mock_sync.call_count == 0

        # Exact scheduled window (02:00) -> triggers for same day 2026-12-28
        assert br.maybe_run_scheduled_early_discharge_sync(datetime.datetime(2026, 12, 28, 2, 0)) is True
        mock_sync.assert_called_once_with(target_date_str="2026-12-28", force=True, dry_run=False)

        # Second call same morning (02:02) -> already synced, skips
        assert br.maybe_run_scheduled_early_discharge_sync(datetime.datetime(2026, 12, 28, 2, 2)) is False
        assert mock_sync.call_count == 1

        # Next morning (2026-12-29 02:00) -> triggers for same day 2026-12-29
        assert br.maybe_run_scheduled_early_discharge_sync(datetime.datetime(2026, 12, 29, 2, 0)) is True
        assert mock_sync.call_count == 2
        assert mock_sync.call_args.kwargs["target_date_str"] == "2026-12-29"


def test_parse_handles_en_us_mdy_and_summarizes_dates():
    xlsx = _build_sample_early_discharge_xlsx([
        ("Bed 301", "1001", "Case 1", "1/2/2027", "09:00", "Dr A", "OBGYN", "User 1"),
        ("Bed 403 A", "1002", "Case 2", "2027-01-02", "10:00", "Dr B", "OBGYN", "User 1"),
        ("Bed 405 A", "1003", "Case 3", "2027-01-03", "11:00", "Dr C", "OBGYN", "User 1"),
        ("ICU Bed 13", "1004", "Old Case", "2026-12-13", "01:00", "Dr D", "ICU", "User 2"),
    ])

    assert br.parse_powerbi_early_discharge_excel(xlsx, "2027-01-02") == ["Bed 301", "Bed 403 A"]
    summary = br.summarize_powerbi_early_discharge_excel(xlsx)
    assert summary == {
        "total_rows": 4,
        "date_counts": {"2027-01-02": 2, "2027-01-03": 1, "2026-12-13": 1},
    }
