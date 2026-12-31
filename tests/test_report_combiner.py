import csv
import hashlib
from io import BytesIO, StringIO
import unittest
from unittest.mock import patch

import pandas as pd
from openpyxl import Workbook

from comparison import backend
from comparison.report_combiner import (
    OUTPUT_COLUMNS,
    _parse_date_column,
    combine_reports,
    inspect_reports,
    read_raw_file,
)


def csv_report(headers, rows, title_rows=()):
    buffer = StringIO(newline="")
    writer = csv.writer(buffer)
    for title in title_rows:
        writer.writerow(title)
    writer.writerow(headers)
    writer.writerows(rows)
    return buffer.getvalue().encode("utf-8")


def admission_headers():
    return [
        "File Id",
        "UHID",
        "Patient Name",
        "Doctor Name",
        "Dept. Name",
        "Panel Name",
        "Doa",
        "Service Gross Amt",
        "Service Final Amt",
        "Cash Due",
        "Credit Due",
    ]


def bill_headers():
    return [
        "UHID", "File Id", "Panel Name", "Cash Due", "Credit Due",
        "Settlement Amount Received",
    ]


class TestReportCombiner(unittest.TestCase):
    def test_datetime_coercion_preserves_already_normalized_series(self):
        dates = pd.Series(
            [pd.Timestamp("2026-07-13"), pd.NaT],
            index=[2, 5],
            dtype="datetime64[ns]",
        )

        with patch("comparison.backend.pd.to_datetime") as parse_dates:
            parsed = backend._coerce_datetime(dates)

        parse_dates.assert_not_called()
        self.assertTrue(parsed.equals(dates))
        self.assertEqual(parsed.index.tolist(), [2, 5])
        self.assertTrue(pd.isna(parsed.iloc[1]))
    def test_inspects_incoming_reports_without_combining_rows(self):
        admission = csv_report(
            admission_headers(),
            [["A1", "00123", "A Patient", "Dr A", "Medicine", "Cash", "2026-08-01", "10", "9", "1", "0"]],
        )

        report = inspect_reports([("admissions.csv", admission)])

        self.assertEqual(report[0]["detected_kind"], "Admission")
        self.assertEqual(report[0]["rows_read"], 1)
        self.assertEqual(report[0]["rows_used"], 0)
        self.assertEqual(report[0]["columns"], admission_headers())

    def test_raw_file_cache_reuses_parsed_frame_without_sharing_mutations(self):
        content = csv_report(
            admission_headers(),
            [["CACHE-UNIQUE-1", "00123", "A Patient", "Dr A", "Medicine", "Cash", "2026-08-01", "10", "9", "1", "0"]],
        )
        first = read_raw_file("cached-admissions.csv", content)
        first.iloc[0, 0] = "mutated"

        with patch("comparison.report_combiner._read_raw_file", side_effect=AssertionError):
            cached = read_raw_file("cached-admissions.csv", content)

        self.assertEqual(cached.iloc[0, 0], "CACHE-UNIQUE-1")

    def test_combining_reuses_preparsed_upload_frames(self):
        content = csv_report(
            admission_headers(),
            [["A1", "00123", "A Patient", "Dr A", "Medicine", "Cash", "2026-08-01", "10", "9", "1", "0"]],
        )
        frame = read_raw_file("admissions.csv", content)

        with patch("comparison.report_combiner.read_raw_file", side_effect=AssertionError):
            merged, report = combine_reports(
                [("admissions.csv", content)],
                parsed_frames={hashlib.sha256(content).hexdigest(): frame},
            )

        self.assertEqual(len(merged), 1)
        self.assertEqual(report[0]["detected_kind"], "Admission")

    def test_detects_report_kinds_and_lower_header_rows(self):
        admission = csv_report(
            admission_headers(),
            [["A1", "00123", "A Patient", "Dr A", "Medicine", "Cash", "2026-08-01", "10", "9", "1", "0"]],
            title_rows=(("Hospital monthly report",), ("August export",)),
        )
        discharge_with_both_dates = csv_report(
            ["File Id", "DOA", "DOD"],
            [["D1", "2026-07-30", "2026-08-02"]],
        )
        service = csv_report(
            ["UHID", "Patient Name", "Service Name", "Service Date"],
            [["U1", "A Patient", "Consultation", "2026-08-01"]],
        )

        merged, report = combine_reports([
            ("admissions.csv", admission),
            ("discharge-export.csv", discharge_with_both_dates),
            ("services.csv", service),
        ])

        self.assertEqual(
            [item["detected_kind"] for item in report],
            ["Admission", "Discharge", "Service"],
        )
        self.assertEqual(report[0]["rows_read"], 1)
        self.assertEqual(report[0]["rows_used"], 1)
        self.assertEqual(len(merged), 3)
        self.assertEqual(merged.loc[merged["Type"] == "Admission", "DOA"].iloc[0], "2026-08-01")
        discharge_row = merged.loc[merged["Type"] == "Discharge"].iloc[0]
        self.assertEqual(discharge_row["DOA"], "2026-07-30")
        self.assertEqual(discharge_row["Bed Days"], 3)
        opd_row = merged.loc[merged["Type"] == "Service"].iloc[0]
        self.assertEqual(opd_row["DOA"], "2026-08-01")
        self.assertEqual(opd_row["DOD"], "2026-08-01")
        self.assertEqual(opd_row["Service Date"], "2026-08-01")
        self.assertEqual(opd_row["Bed Days"], 0)
        self.assertEqual(opd_row["Cash Due"], 0)

    def test_bill_report_matches_by_file_id_then_unique_uhid(self):
        admission = csv_report(
            admission_headers(),
            [
                ["F1", "U1", "Cash Patient", "Dr A", "Medicine", "Cash", "2026-08-01", "100", "90", "5", "10"],
                ["F2", "U2", "TPA Patient", "Dr B", "Surgery", "TPA", "2026-08-02", "100", "90", "5", "10"],
                ["F3", "U3", "Duplicate One", "Dr C", "Medicine", "TPA", "2026-08-03", "100", "90", "5", "10"],
                ["F4", "U3", "Duplicate Two", "Dr D", "Medicine", "TPA", "2026-08-04", "100", "90", "5", "10"],
            ],
        )
        bill = csv_report(
            bill_headers(),
            [
                ["U1", "F1", "Cash", "25", "0", "75"],
                ["U2", "", "TPA", "0", "150", "50"],
                ["U3", "", "TPA", "0", "300", "100"],
            ],
        )

        merged, report = combine_reports([
            ("admissions.csv", admission),
            ("Bill Report.csv", bill),
        ])

        bill_rows = merged.loc[merged["Type"] == "Bill"]
        self.assertEqual(report[1]["detected_kind"], "Bill")
        self.assertEqual(report[1]["rows_used"], 2)
        self.assertEqual(len(bill_rows), 2)
        self.assertEqual(
            bill_rows.set_index("UHID")["Settlement Amount Received"].to_dict(),
            {"U1": 75.0, "U2": 50.0},
        )
        self.assertEqual(
            bill_rows.set_index("UHID")["Credit Due"].to_dict(),
            {"U1": 0.0, "U2": 150.0},
        )
        self.assertEqual(
            bill_rows.set_index("UHID")["File Id"].to_dict(),
            {"U1": "F1", "U2": "F2"},
        )

    def test_bill_report_rejects_ambiguous_uhid_fallback(self):
        admission = csv_report(
            admission_headers(),
            [
                ["F1", "U1", "Patient One", "Dr A", "Medicine", "TPA", "2026-08-01", "100", "90", "5", "10"],
                ["F2", "U1", "Patient Two", "Dr B", "Surgery", "TPA", "2026-08-02", "100", "90", "5", "10"],
            ],
        )
        bill = csv_report(
            bill_headers(),
            [["U1", "", "TPA", "0", "300", "100"]],
        )

        merged, report = combine_reports([
            ("admissions.csv", admission),
            ("Bill Report.csv", bill),
        ])

        self.assertFalse(merged["Type"].eq("Bill").any())
        self.assertEqual(report[1]["detected_kind"], "Bill")
        self.assertEqual(report[1]["rows_used"], 0)

    def test_bill_report_matches_unique_dod_fallback(self):
        admission = csv_report(
            admission_headers(),
            [
                ["F1", "U1", "Patient One", "Dr A", "Medicine", "TPA", "2026-08-01", "100", "90", "5", "10"],
            ],
        )
        bill = csv_report(
            [
                "DOD", "UHID", "File Id", "Panel Name", "Cash Due",
                "Credit Due", "Settlement Amount Received",
            ],
            [
                ["2026-08-03", "", "", "TPA", "0", "200", "50"],
            ],
        )
        discharge = csv_report(
            [
                "File Id", "UHID", "Doa", "Dod", "Service Final Amt",
            ],
            [
                ["F1", "U1", "2026-08-01", "2026-08-03", "100"],
            ],
        )

        merged, report = combine_reports([
            ("Admission.csv", admission),
            ("Discharge.csv", discharge),
            ("Bill Report.csv", bill),
        ])

        bill_rows = merged.loc[merged["Type"] == "Bill"]
        self.assertEqual(report[2]["detected_kind"], "Bill")
        self.assertEqual(report[2]["rows_used"], 1)
        self.assertEqual(len(bill_rows), 1)
        self.assertEqual(bill_rows.iloc[0]["Credit Due"], 200)

    def test_discharge_room_category_is_preserved_in_combined_rows(self):
        discharge = csv_report(
            [
                "File Id", "UHID", "Doa", "Dod", "Room Category",
                "Doctor Name", "Dept. Name", "Service Final Amt",
            ],
            [[
                "D-ROOM-1", "U-ROOM-1", "2026-11-01", "2026-11-03",
                "Private Ward", "Dr A", "Medicine", "15000",
            ]],
        )

        merged, report = combine_reports([
            ("Discharge_2026-11-03.csv", discharge),
        ])

        self.assertEqual(report[0]["detected_kind"], "Discharge")
        self.assertEqual(merged.loc[0, "Room Category"], "Private Ward")
        self.assertEqual(merged.loc[0, "Bed Days"], 2)

    def test_discharge_settlement_amount_approved_is_preserved(self):
        discharge = csv_report(
            [
                "File Id", "UHID", "DOA", "DOD", "Panel Name",
                "Settlement Amount Approved",
            ],
            [[
                "D-SETTLE-1", "U-SETTLE-1", "2026-11-01", "2026-11-03",
                "Private Ward", "125000.50",
            ]],
        )

        merged, report = combine_reports([
            ("Discharge_2026-11-03.csv", discharge),
        ])

        self.assertEqual(report[0]["detected_kind"], "Discharge")
        self.assertEqual(merged.loc[0, "Settlement Amount Approved"], 125000.5)
        self.assertTrue(pd.isna(merged.loc[0, "Settlement Amount Received"]))
        self.assertFalse(
            merged.loc[0, "__settlement_amount_received_available"]
        )

    def test_discharge_settlement_amount_received_is_preserved(self):
        discharge = csv_report(
            [
                "File Id", "UHID", "DOA", "DOD", "Panel Name",
                "Settlement Amount Received",
            ],
            [[
                "D-RECEIVED-1", "U-RECEIVED-1", "2026-11-01", "2026-11-03",
                "Vedansh", "125000.50",
            ]],
        )

        merged, report = combine_reports([
            ("Discharge_2026-11-03.csv", discharge),
        ])

        self.assertEqual(report[0]["detected_kind"], "Discharge")
        self.assertEqual(merged.loc[0, "Settlement Amount Received"], 125000.5)
        self.assertTrue(
            merged.loc[0, "__settlement_amount_received_available"]
        )

    def test_service_report_with_file_id_and_doa_is_not_misclassified_as_admission(self):
        service = csv_report(
            [
                "File Id",
                "UHID",
                "DOA",
                "Service Date",
                "Service Name",
                "Service Type",
                "Service Final Amt",
            ],
            [["F1", "U1", "2026-11-15", "2026-12-03 09:00:00",
              "Consultation", "Consultation", "500"]],
        )

        merged, report = combine_reports([("Service_2026-12-03.csv", service)])

        self.assertEqual(report[0]["detected_kind"], "Service")
        self.assertEqual(report[0]["rows_used"], 1)
        self.assertEqual(merged.loc[0, "Type"], "Service")
        self.assertEqual(merged.loc[0, "Service Type"], "Consultation")
        self.assertEqual(merged.loc[0, "DOA"], "2026-12-03")

    def test_both_date_columns_use_filename_then_discharge_fill_ratio(self):
        named_admission = csv_report(
            ["File Id", "DOA", "DOD"],
            [["A1", "2026-08-01", "2026-08-04"]],
        )
        discharge_by_fill_ratio = csv_report(
            ["File Id", "DOA", "DOD"],
            [
                ["D1", "2026-07-01", "2026-07-05"],
                ["D2", "2026-07-02", "2026-07-06"],
                ["A2", "2026-07-03", ""],
            ],
        )
        discharge_by_name = csv_report(
            ["File Id", "DOA", "DOD"],
            [["D3", "2026-07-01", ""]],
        )

        _, report = combine_reports([
            ("admission-summary.csv", named_admission),
            ("overlap-window.csv", discharge_by_fill_ratio),
            ("discharge-window.csv", discharge_by_name),
        ])

        self.assertEqual(
            [item["detected_kind"] for item in report],
            ["Admission", "Discharge", "Discharge"],
        )

    def test_joins_visits_sums_bill_parts_and_groups_panels(self):
        admission = csv_report(
            admission_headers(),
            [
                ["F1", "123.0", "Patient One", "Dr A", "Medicine", "Bajaj Allianz General Insurance", "2026-08-01", "100", "90", "5", "10"],
                ["F1", "", "", "", "", "", "", "50", "45", "2", "3"],
                ["F2", "456", "Patient Two", "Dr B", "Surgery", "Cash", "2026-08-02", "20", "18", "4", "0"],
                ["F3", "789", "Patient Three", "Dr C", "Medicine", "Ayushman Bharat", "2026-08-03", "30", "28", "0", "0"],
                ["F4", "101", "Patient Four", "Dr D", "Medicine", "ECHS", "2026-08-04", "40", "38", "0", "0"],
                ["F5", "102", "Patient Five", "Dr E", "Medicine", "CAPF Card", "2026-08-05", "50", "48", "0", "0"],
                ["F6", "103", "Patient Six", "Dr F", "Medicine", "CGHS", "2026-08-06", "60", "58", "0", "0"],
                ["F7", "104", "Patient Seven", "Dr G", "Medicine", "", "2026-08-07", "70", "68", "0", "0"],
                ["", "", "Total", "", "", "", "", "420", "395", "11", "13"],
            ],
        )
        discharge = csv_report(
            ["File Id", "UHID", "Patient Name", "Doctor Name", "Dept. Name", "Panel Name", "DOA", "DOD", "Service Gross Amt", "Service Final Amt", "Cash Due", "Credit Due"],
            [["F1", "123", "Patient One", "Dr A", "Medicine", "Cash", "", "2026-08-05", "200", "180", "15", "20"]],
        )

        merged, report = combine_reports([
            ("admission.csv", admission),
            ("discharge.csv", discharge),
        ])

        admission_row = merged.loc[merged["Type"] == "Admission"].iloc[0]
        discharge_row = merged.loc[merged["Type"] == "Discharge"].iloc[0]
        unpaired_admission = merged.loc[
            (merged["Type"] == "Admission") & (merged["UHID"] == "456")
        ].iloc[0]
        self.assertEqual(admission_row["UHID"], "123")
        self.assertEqual(admission_row["Service Amount"], 150)
        self.assertEqual(admission_row["Service Final Amount"], 135)
        self.assertEqual(admission_row["Cash Due"], 7)
        self.assertEqual(admission_row["Credit Due"], 13)
        self.assertEqual(admission_row["DOD"], "2026-08-05")
        self.assertEqual(admission_row["Bed Days"], 4)
        self.assertEqual(discharge_row["DOA"], "2026-08-01")
        self.assertEqual(discharge_row["Bed Days"], 4)
        self.assertEqual(unpaired_admission["DOD"], "")
        self.assertEqual(unpaired_admission["Bed Days"], "")
        self.assertEqual(admission_row["Panel Name"], "TPA")
        self.assertEqual(
            admission_row["Source Panel Name"],
            "Bajaj Allianz General Insurance",
        )
        self.assertEqual(unpaired_admission["Source Panel Name"], "Cash")
        self.assertEqual(
            merged.loc[merged["Type"] == "Admission", "Panel Name"].tolist(),
            ["TPA", "Cash", "Ayushman", "ECHS", "CAPF", "CGHS", "TPA"],
        )
        self.assertEqual(report[0]["rows_read"], 9)
        self.assertEqual(report[0]["rows_used"], 7)
        self.assertEqual(merged.columns.tolist(), OUTPUT_COLUMNS)
        self.assertEqual(merged["S No."].tolist(), list(range(1, len(merged) + 1)))

        self.assertEqual(backend.validate_columns(merged), [])
        cleaned = backend.clean_data(merged)
        self.assertTrue(pd.api.types.is_datetime64_any_dtype(cleaned["DOA"]))
        self.assertTrue(pd.api.types.is_datetime64_any_dtype(cleaned["DOD"]))

    def test_newest_overlapping_visit_wins_after_in_file_sums(self):
        older = csv_report(
            admission_headers(),
            [
                ["F1", "U1", "Patient", "Dr A", "Medicine", "Cash", "2026-07-01", "100", "90", "10", "20"],
                ["F1", "", "", "", "", "", "", "25", "20", "2", "3"],
                ["F2", "U2", "Older Patient", "Dr B", "Surgery", "Cash", "2026-07-02", "50", "45", "5", "5"],
            ],
        )
        newer = csv_report(
            admission_headers(),
            [
                ["F1", "U1", "Patient", "Dr A", "Medicine", "Cash", "2026-08-01", "300", "275", "30", "40"],
                ["F3", "U3", "New Patient", "Dr C", "Pediatrics", "Cash", "2026-08-02", "75", "70", "5", "5"],
            ],
        )

        merged, report = combine_reports([
            ("older.csv", older),
            ("newer.csv", newer),
        ])

        self.assertEqual(len(merged), 3)
        newest = merged.loc[merged["UHID"] == "U1"].iloc[0]
        self.assertEqual(newest["DOA"], "2026-08-01")
        self.assertEqual(newest["Service Amount"], 300)
        self.assertEqual(newest["Service Final Amount"], 275)
        self.assertEqual(
            set(merged["UHID"]),
            {"U1", "U2", "U3"},
        )
        self.assertEqual([item["rows_used"] for item in report], [1, 2])

    def test_distinct_visits_on_same_date_remain_and_newest_visit_id_wins(self):
        older = csv_report(
            admission_headers(),
            [
                ["F1", "U1", "Older Unique", "Dr A", "Medicine", "Cash", "2026-11-01", "100", "90", "10", "20"],
                ["F2", "U2", "Older Visit 1", "Dr B", "Surgery", "Cash", "2026-11-03", "50", "45", "5", "5"],
                ["F3", "U3", "Older Visit 2", "Dr C", "Pediatrics", "Cash", "2026-11-03", "75", "70", "5", "5"],
            ],
        )
        newer = csv_report(
            admission_headers(),
            [
                ["F2", "U2", "Latest Visit 1", "Dr D", "Surgery", "Cash", "2026-11-03", "300", "275", "30", "40"],
                ["F4", "U4", "Latest Visit 2", "Dr E", "Medicine", "Cash", "2026-11-03", "80", "70", "10", "10"],
                ["F5", "U5", "Latest Extra", "Dr F", "Pediatrics", "Cash", "2026-11-04", "40", "35", "5", "5"],
            ],
        )

        merged, report = combine_reports([
            ("manual-month.csv", older),
            ("scraper-window.csv", newer),
        ])

        self.assertEqual(set(merged["UHID"]), {"U1", "U2", "U3", "U4", "U5"})
        self.assertEqual(
            merged.loc[merged["UHID"] == "U1", "DOA"].iloc[0],
            "2026-11-01",
        )
        self.assertEqual(
            merged.loc[merged["UHID"] == "U2", "Service Amount"].iloc[0],
            300,
        )
        self.assertEqual([item["rows_used"] for item in report], [2, 3])

    def test_distinct_discharges_on_same_date_remain_included(self):
        headers = ["File Id", "UHID", "DOA", "DOD"]
        older = csv_report(
            headers,
            [
                ["D1", "U1", "2026-10-25", "2026-11-03"],
            ],
        )
        newer = csv_report(
            headers,
            [
                ["D2", "U2", "2026-10-26", "2026-11-03"],
                ["D3", "U3", "2026-11-02", "2026-11-03"],
            ],
        )

        merged, report = combine_reports([
            ("discharge-old.csv", older),
            ("discharge-new.csv", newer),
        ])

        discharges = merged.loc[merged["Type"] == "Discharge"]
        self.assertEqual(set(discharges["UHID"]), {"U1", "U2", "U3"})
        self.assertEqual([item["rows_used"] for item in report], [1, 2])

    def test_latest_uploaded_visit_wins_even_when_its_event_date_is_older(self):
        older = csv_report(
            admission_headers(),
            [
                ["F1", "U1", "Patient", "Dr A", "Medicine", "Cash", "2026-12-03", "100", "90", "10", "20"],
            ],
        )
        newer = csv_report(
            admission_headers(),
            [
                ["F1", "U1", "Patient", "Dr A", "Medicine", "Cash", "2026-11-30", "300", "275", "30", "40"],
            ],
        )

        merged, _ = combine_reports([
            ("scraper.csv", older),
            ("manual-latest.csv", newer),
        ])

        self.assertEqual(len(merged), 1)
        self.assertEqual(merged.iloc[0]["DOA"], "2026-11-30")
        self.assertEqual(merged.iloc[0]["Service Amount"], 300)

    def test_full_year_discharge_report_supersedes_overlapping_partial_report(self):
        headers = ["File Id", "UHID", "DOD", "Service Final Amt"]
        full_year = csv_report(
            headers,
            [
                ["F1", "U1", "2023-04-15", "100"],
                ["F2", "U2", "2023-12-15", "200"],
                ["F3", "U3", "2024-03-15", "300"],
            ],
        )
        partial_year = csv_report(
            headers,
            [
                ["F1", "U1", "2023-04-15", "10"],
                ["F2", "U2", "2023-12-15", "20"],
            ],
        )

        merged, report = combine_reports([
            ("full-year.csv", full_year),
            ("partial-year.csv", partial_year),
        ])

        discharge = merged.loc[merged["Type"] == "Discharge"]
        amounts = discharge.set_index("UHID")["Service Final Amount"].to_dict()
        self.assertEqual(amounts, {"U1": 100, "U2": 200, "U3": 300})
        self.assertEqual([item["rows_used"] for item in report], [3, 0])

    def test_same_file_id_with_different_uhid_is_not_deduplicated(self):
        first = csv_report(
            admission_headers(),
            [
                ["F1", "U1", "Patient One", "Dr A", "Medicine", "Cash", "2026-11-30", "100", "90", "10", "20"],
            ],
        )
        second = csv_report(
            admission_headers(),
            [
                ["F1", "U2", "Patient Two", "Dr B", "Surgery", "Cash", "2026-11-30", "200", "180", "20", "30"],
            ],
        )

        merged, _ = combine_reports([
            ("first.csv", first),
            ("second.csv", second),
        ])

        self.assertEqual(len(merged), 2)
        self.assertEqual(set(merged["UHID"]), {"U1", "U2"})

    def test_service_duplicates_use_slots_and_ninety_second_window(self):
        headers = [
            "UHID",
            "Patient Name",
            "Doctor Name",
            "Dept. Name",
            "Panel Name",
            "Service Name",
            "Service Type",
            "Service Date",
            "Service Gross Amt",
            "Service Final Amt",
            "DOA",
        ]
        older = csv_report(
            headers,
            [
                ["U1", "Patient", "Dr A", "Medicine", "Cash", "Consultation", "Consultation", "2026-08-01 09:00:00", "100", "90", "2010-01-01"],
                ["U1", "Patient", "Dr A", "Medicine", "Cash", "Consultation", "Consultation", "2026-08-01 09:00:10", "100", "90", "2010-01-01"],
                ["U1", "Patient", "Dr A", "Medicine", "Cash", "Consultation", "Consultation", "2026-08-01 09:00:20", "100", "90", "2010-01-01"],
            ],
        )
        newer = csv_report(
            headers,
            [
                ["U1", "Patient", "Dr A", "Medicine", "Cash", "Consultation", "Consultation", "2026-08-01 09:01:30", "100", "90", "2010-01-01"],
                ["U1", "Patient", "Dr A", "Medicine", "Cash", "Consultation", "Consultation", "2026-08-01 09:01:40", "100", "90", "2010-01-01"],
            ],
        )

        merged, report = combine_reports([
            ("older-services.csv", older),
            ("newer-services.csv", newer),
        ])

        self.assertEqual(merged["Type"].tolist(), ["Service", "Service", "Service"])
        self.assertEqual(merged["DOA"].tolist(), ["2026-08-01"] * 3)
        self.assertEqual(merged["DOD"].tolist(), ["2026-08-01"] * 3)
        self.assertEqual([item["rows_used"] for item in report], [1, 2])
        self.assertEqual(merged["Service Name"].tolist(), ["Consultation"] * 3)

    def test_newer_same_name_service_report_replaces_rows_in_covered_date_range(self):
        headers = [
            "File Id", "UHID", "Patient Name", "Service Name", "Service Type",
            "Service Date", "Service Final Amt",
        ]
        older = csv_report(
            headers,
            [
                ["F1", "U1", "Patient One", "Consultation", "Consultation", "2023-04-01 09:00:00", "10"],
                ["F2", "U2", "Patient Two", "Consultation", "Consultation", "2023-04-05 09:00:00", "20"],
            ],
        )
        newer = csv_report(
            headers,
            [
                ["F1", "U1", "Patient One", "Consultation", "Consultation", "2023-04-01 09:00:00", "15"],
                ["F3", "U3", "Patient Three", "Consultation", "Consultation", "2023-04-03 09:00:00", "30"],
            ],
        )

        merged, report = combine_reports([
            ("Service Report.csv", older),
            ("Service Report.csv", newer),
        ])

        amounts = merged.set_index("UHID")["Service Final Amount"].to_dict()
        self.assertEqual(amounts, {"U1": 15, "U2": 20, "U3": 30})
        self.assertEqual([item["rows_used"] for item in report], [1, 2])

    def test_service_deduplication_slots_are_scoped_to_service_day(self):
        headers = [
            "UHID",
            "Patient Name",
            "Doctor Name",
            "Dept. Name",
            "Panel Name",
            "Service Name",
            "Service Type",
            "Service Date",
            "Service Gross Amt",
            "Service Final Amt",
        ]
        older = csv_report(
            headers,
            [
                ["U1", "Patient", "Dr A", "Medicine", "Cash", "Consultation", "Consultation", "2026-08-01 09:00:00", "100", "90"],
                ["U1", "Patient", "Dr A", "Medicine", "Cash", "Consultation", "Consultation", "2026-08-02 09:00:00", "100", "90"],
            ],
        )
        newer = csv_report(
            headers,
            [
                ["U1", "Patient", "Dr A", "Medicine", "Cash", "Consultation", "Consultation", "2026-08-02 09:00:00", "100", "90"],
                ["U1", "Patient", "Dr A", "Medicine", "Cash", "Consultation", "Consultation", "2026-08-01 09:00:00", "100", "90"],
            ],
        )

        merged, report = combine_reports([
            ("older-services.csv", older),
            ("newer-services.csv", newer),
        ])

        self.assertEqual(len(merged), 2)
        self.assertEqual(
            set(merged["DOA"]),
            {"2026-08-01", "2026-08-02"},
        )
        self.assertEqual([item["rows_used"] for item in report], [0, 2])

    def test_service_lines_more_than_ninety_seconds_apart_are_not_collapsed(self):
        headers = [
            "UHID",
            "Patient Name",
            "Service Name",
            "Service Type",
            "Service Date",
            "Service Gross Amt",
            "Service Final Amt",
        ]
        services = csv_report(
            headers,
            [
                ["U1", "Patient", "Consultation", "Consultation", "2026-08-01 09:00:00", "100", "90"],
                ["U1", "Patient", "Consultation", "Consultation", "2026-08-01 09:01:31", "100", "90"],
            ],
        )

        merged, _ = combine_reports([("services.csv", services)])

        self.assertEqual(len(merged), 2)

    def test_service_gross_a_headers_and_case_sensitive_signatures(self):
        headers = [
            "UHID",
            "Service Name",
            "Service Type",
            "Service Date",
            "Service Gross A",
            "Service Final A",
        ]
        services = csv_report(
            headers,
            [
                ["U1", "Consultation", "Consultation", "2026-08-01 09:00:00", "100", "90"],
                ["U1", "consultation", "Consultation", "2026-08-01 09:00:10", "100", "90"],
            ],
        )

        merged, _ = combine_reports([("services.csv", services)])

        self.assertEqual(len(merged), 2)
        self.assertCountEqual(
            merged["Service Name"].tolist(), ["Consultation", "consultation"]
        )
        self.assertEqual(merged["Service Amount"].tolist(), [100, 100])

    def test_service_amounts_parse_currency_commas_and_parentheses(self):
        data = csv_report(
            [
                "UHID", "Service Name", "Service Date",
                "Service Gross Amt", "Service Final Amt",
            ],
            [["U1", "Consultation", "2026-08-01", "₹1,234.50", "(900.25)"]],
        )

        merged, _ = combine_reports([("services.csv", data)])

        self.assertEqual(merged.loc[0, "Service Amount"], 1234.5)
        self.assertEqual(merged.loc[0, "Service Final Amount"], -900.25)

    def test_service_uhid_falls_back_to_patient_name(self):
        data = csv_report(
            ["Patient Name", "Service Type", "Service Date"],
            [["A Patient", "Consultation", "2026-08-01"]],
        )

        merged, _ = combine_reports([("services.csv", data)])

        self.assertEqual(merged.iloc[0]["UHID"], "A Patient")

    def test_unrecognized_file_reports_columns_and_merged_files_are_not_combined(self):
        merged_workbook = csv_report(
            ["Type", "DOA", "DOD", "Dept. Name", "Doctor Name", "Panel Name"],
            [["Admission", "2026-08-01", "", "Medicine", "Dr A", "Cash"]],
        )
        unknown = csv_report(["Facility", "Amount"], [["Ward A", "20"]])

        combined, report = combine_reports([
            ("already-merged.csv", merged_workbook),
            ("unknown.csv", unknown),
        ])

        self.assertTrue(combined.empty)
        self.assertIsNone(report[0]["detected_kind"])
        self.assertIn("already-merged workbooks", report[0]["message"])
        self.assertIn("Type", report[0]["message"])
        self.assertIn("Facility", report[1]["message"])
        self.assertEqual(report[1]["rows_used"], 0)

    def test_date_parsing_day_first_iso_serial_and_future_repair(self):
        parsed = _parse_date_column(
            ["13/07/2026", "01/08/2026", "2026-08-02 12:30:00"],
            today="2026-10-20",
        )
        self.assertEqual(
            [value.strftime("%Y-%m-%d") for value in parsed],
            ["2026-07-13", "2026-08-01", "2026-08-02"],
        )

        default_month_first = _parse_date_column(
            ["01-07-2026"], today="2026-10-20"
        )
        self.assertEqual(default_month_first[0].strftime("%Y-%m-%d"), "2026-01-07")

        serial = (pd.Timestamp("2026-08-01") - pd.Timestamp("1899-12-30")).days
        excel_date = _parse_date_column([serial], today="2026-10-20")
        self.assertEqual(excel_date[0].strftime("%Y-%m-%d"), "2026-08-01")

        repaired = _parse_date_column(
            ["12/01/2026"], today="2026-10-20"
        )
        self.assertEqual(repaired[0].strftime("%Y-%m-%d"), "2026-01-12")
        iso_future = _parse_date_column(
            ["2026-12-01"], today="2026-10-20"
        )
        self.assertEqual(iso_future[0].strftime("%Y-%m-%d"), "2026-12-01")

    def test_future_date_is_repaired_during_report_merge(self):
        admission = csv_report(
            admission_headers(),
            [["A1", "00123", "A Patient", "Dr A", "Medicine", "Cash",
              "12/01/2026", "10", "9", "1", "0"]],
        )

        with patch(
            "comparison.report_combiner.pd.Timestamp.today",
            return_value=pd.Timestamp("2026-10-20"),
        ):
            merged, _ = combine_reports([("admissions.csv", admission)])

        self.assertEqual(merged.iloc[0]["DOA"], "2026-01-12")

    def test_lower_header_detection_requires_at_least_three_known_words(self):
        content = csv_report(
            ["File Id", "UHID", "Patient Name", "Doa", "Dept. Name"],
            [["A1", "U1", "Patient", "2026-08-01", "Medicine"]],
            title_rows=(("Report title",), ("Range: August",)),
        )

        frame = read_raw_file("admission.csv", content)

        self.assertEqual(
            frame.columns.tolist(),
            ["File Id", "UHID", "Patient Name", "Doa", "Dept. Name"],
        )
        self.assertEqual(frame.iloc[0]["File Id"], "A1")

    def test_reads_xlsx_files_with_a_lower_header_row(self):
        headers = admission_headers()
        rows = [
            ["Monthly report"] + [None] * (len(headers) - 1),
            headers,
            ["A1", "U1", "Patient", "Dr A", "Medicine", "Cash", "2026-08-01", "10", "9", "1", "0"],
        ]
        workbook = BytesIO()
        pd.DataFrame(rows).to_excel(
            workbook,
            index=False,
            header=False,
        )

        with patch(
            "comparison.report_combiner.load_workbook",
            side_effect=AssertionError("String identifiers need no style lookup."),
        ):
            frame = read_raw_file("admissions.xlsx", workbook.getvalue())

        self.assertEqual(frame.columns.tolist(), headers)
        self.assertEqual(frame.iloc[0]["File Id"], "A1")

    def test_reads_empty_xlsx_with_pyarrow_string_storage(self):
        headers = admission_headers()
        workbook = BytesIO()
        pd.DataFrame([headers]).to_excel(
            workbook,
            index=False,
            header=False,
        )

        with pd.option_context("mode.string_storage", "pyarrow"):
            frame = read_raw_file("empty-admissions.xlsx", workbook.getvalue())

        self.assertTrue(frame.empty)
        self.assertEqual(frame.columns.tolist(), headers)

    def test_xlsx_preserves_zero_padded_numeric_visit_identifiers(self):
        def workbook_bytes(headers, row):
            workbook = Workbook()
            sheet = workbook.active
            sheet.append(headers)
            sheet.append(row)
            sheet["A2"].number_format = "000000"
            sheet["B2"].number_format = "000000"
            output = BytesIO()
            workbook.save(output)
            return output.getvalue()

        admission = workbook_bytes(
            ["File Id", "UHID", "Patient Name", "Doa", "Service Final Amt"],
            [12, 123, "Patient", "2026-08-01", 100],
        )
        discharge = workbook_bytes(
            ["File Id", "UHID", "Patient Name", "Dod", "Service Final Amt"],
            [12, 123, "Patient", "2026-08-03", 100],
        )

        merged, report = combine_reports([
            ("admission.xlsx", admission),
            ("discharge.xlsx", discharge),
        ])

        self.assertEqual(
            [item["detected_kind"] for item in report],
            ["Admission", "Discharge"],
        )
        self.assertEqual(merged["UHID"].tolist(), ["000123", "000123"])
        self.assertEqual(merged["DOD"].tolist(), ["2026-08-03", "2026-08-03"])
if __name__ == "__main__":
    unittest.main()
