import tempfile
import unittest
import warnings
import base64
import json
import re
import zlib
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import pandas as pd

from comparison import backend, dashboard_service, database, hospital_preferences


class WebDashboardServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_database_path = database.DATABASE_PATH
        database.DATABASE_PATH = Path(self.temp_dir.name) / "dashboard-test.db"
        database.init_database()
        self.rows_2025 = pd.DataFrame([
            {
                "DOA": "05/01/2025", "DOD": "08/01/2025", "Month": "January",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A", "Panel Name": "Panel A",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 1000,
                "Cash Due": 200, "Credit Due": 100, "Bed Days": 3, "UHID": "U1",
            },
            {
                "DOA": "09/01/2025", "DOD": None, "Month": "January",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A", "Panel Name": "Panel A",
                "Type": "OPD", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 250,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 0, "UHID": "U2",
            },
        ])
        self.rows_2026 = pd.DataFrame([
            {
                "DOA": "05/01/2026", "DOD": "08/01/2026", "Month": "January",
                "Dept. Name": "Surgery", "Doctor Name": "Dr B", "Panel Name": "Panel B",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 2000,
                "Cash Due": 100, "Credit Due": 50, "Bed Days": 2, "UHID": "U3",
            },
            {
                "DOA": "09/01/2026", "DOD": None, "Month": "January",
                "Dept. Name": "Surgery", "Doctor Name": "Dr B", "Panel Name": "Panel B",
                "Type": "OPD", "Service Type": "Lab",
                "Service Name": "Blood Test", "Service Final Amount": 500,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 0, "UHID": "U4",
            },
        ])
        database.save_hospital_data(self.rows_2025, "Surya Hospital", "surya-2025.xlsx", b"2025")
        database.save_hospital_data(self.rows_2026, "Surya Hospital", "surya-2026.xlsx", b"2026")

    def tearDown(self):
        database.DATABASE_PATH = self.original_database_path
        self.temp_dir.cleanup()

    def test_opd_consultation_filter_normalizes_type_and_service_values(self):
        frame = pd.DataFrame([
            {"Type": " opd ", "Service Type": " Consultation ", "UHID": "U1"},
            {"Type": "OPD", "Service Type": "Laboratory", "UHID": "U2"},
            {"Type": "Discharge", "Service Type": "Consultation", "UHID": "U3"},
            {"Type": None, "Service Type": None, "UHID": "U4"},
        ])

        consultations = backend.opd_consultation_records(frame)
        self.assertEqual(consultations["UHID"].tolist(), ["U1"])

    def test_admissions_include_unmatched_discharge_doa_without_double_counting(self):
        frame = pd.DataFrame([
            {
                "Type": "Admission", "UHID": "U1", "DOA": "2024-01-02",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
            },
            {
                "Type": "Discharge", "UHID": "U1", "DOA": "2024-01-02",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
            },
            {
                "Type": "Discharge", "UHID": "U2", "DOA": "2023-01-02",
                "Dept. Name": "Surgery", "Doctor Name": "Dr B",
            },
            {
                "Type": "Discharge", "UHID": "U2", "DOA": "2023-01-02",
                "Dept. Name": "Surgery", "Doctor Name": "Dr B",
            },
        ])

        admissions = backend.admission_event_records(frame)
        flow = backend.admission_discharge(frame)
        breakdown = backend.admission_uhid_breakdown(frame)

        self.assertEqual(len(admissions), 2)
        self.assertEqual(
            flow.loc[flow["Type"].eq("Admissions"), ["Date", "UHID Count"]]
            .set_index("Date")["UHID Count"].to_dict(),
            {
                pd.Timestamp("2023-01-02"): 1,
                pd.Timestamp("2024-01-02"): 1,
            },
        )
        self.assertEqual(
            breakdown["Dept. Name"].set_index("Dept. Name")["UHID Count"].to_dict(),
            {"Medicine": 1, "Surgery": 1},
        )

    def test_dashboard_filters_inferred_admissions_by_doa_not_discharge_date(self):
        report = pd.DataFrame([
            {
                "Type": "Admission",
                "UHID": "U-2023-EARLY",
                "DOA": "2023-01-01",
                "DOD": None,
                "Month": "January",
            },
            {
                "Type": "Discharge",
                "UHID": "U-2023",
                "DOA": "2023-02-10",
                "DOD": "2023-03-05",
                "Month": "February",
                "Dept. Name": "Medicine",
                "Doctor Name": "Dr A",
                "Service Final Amount": 1000,
                "Cash Due": 0,
                "Credit Due": 0,
                "Bed Days": 23,
            },
        ])
        database.save_hospital_data(
            report, "Surya Hospital", "surya-2023.xlsx", b"surya-2023"
        )

        result = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2023-02-01",
            "endDate": "2023-02-28",
        })

        self.assertEqual(result["kpis"]["admissions"], 1)
        self.assertEqual(result["kpis"]["discharges"], 0)
        self.assertEqual(result["kpis"]["revenue"], 0)
        self.assertEqual(
            result["charts"]["totals"]["patientFlow"]["Admissions"], 1
        )

    def test_all_hospitals_dashboard_includes_matching_hospital_kpis(self):
        all_hospitals = dashboard_service.get_dashboard({
            "hospital": "All Hospitals",
        })
        self.assertTrue(all_hospitals["hasData"])
        hospital_summaries = dashboard_service.get_dashboard_hospital_kpis({
            "hospital": "All Hospitals",
        })
        surya = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
        })
        surya_summary = next(
            item for item in hospital_summaries["hospitalKpis"]
            if item["dataset"]["hospital_name"] == "Surya Hospital"
        )
        self.assertEqual(surya_summary["kpis"], surya["kpis"])

        ranged_all = dashboard_service.get_dashboard({
            "hospital": "All Hospitals",
            "startDate": "2025-01-08",
            "endDate": "2025-01-10",
        })
        self.assertTrue(ranged_all["hasData"])
        ranged_surya = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-01-08",
            "endDate": "2025-01-10",
        })
        ranged_summaries = dashboard_service.get_dashboard_hospital_kpis({
            "hospital": "All Hospitals",
            "startDate": "2025-01-08",
            "endDate": "2025-01-10",
        })
        ranged_summary = next(
            item for item in ranged_summaries["hospitalKpis"]
            if item["dataset"]["hospital_name"] == "Surya Hospital"
        )
        self.assertEqual(ranged_summary["kpis"], ranged_surya["kpis"])

    def test_dashboard_handles_reports_without_optional_financial_columns(self):
        incomplete_report = pd.DataFrame([{
            "DOA": "05/01/2025",
            "DOD": "08/01/2025",
            "Type": "Discharge",
            "Service Final Amount": 1000,
            "UHID": "U5",
        }])
        database.save_hospital_data(
            incomplete_report,
            "NIMMS Multi Super Speciality Hospital",
            "nimms-incomplete.xlsx",
            b"nimms-incomplete",
        )

        dashboard = dashboard_service.get_dashboard(
            {"hospital": "NIMMS Multi Super Speciality Hospital"}
        )

        self.assertTrue(dashboard["hasData"])
        self.assertEqual(dashboard["kpis"]["cash_due"], 0)
        self.assertEqual(dashboard["kpis"]["credit_due"], 0)
        self.assertEqual(dashboard["kpis"]["bed_days"], 0)

    def test_panel_collection_uses_settlement_amount_received(self):
        frame = pd.DataFrame([
            {
                "Type": "Discharge", "DOD": "2025-05-04",
                "UHID": "SETTLE-1",
                "Panel Name": "Settlement Test Panel",
                "Service Final Amount": 1000, "Credit Due": 250,
                "Settlement Amount Approved": 900,
                "Settlement Amount Received": "725.50",
            },
            {
                "Type": "Discharge", "DOD": "2025-05-05",
                "UHID": "SETTLE-2",
                "Panel Name": "Settlement Test Panel",
                "Service Final Amount": 500, "Credit Due": 0,
                "Settlement Amount Approved": 700,
                "Settlement Amount Received": "400",
            },
            {
                "Type": "OPD", "DOD": "2025-05-05",
                "UHID": "SETTLE-OPD",
                "Panel Name": "Settlement Test Panel",
                "Service Final Amount": 2000, "Credit Due": 0,
                "Settlement Amount Approved": 2000,
                "Settlement Amount Received": 2000,
            },
        ])

        panels = backend.panel_performance_outstanding(backend.clean_data(frame))
        panel = panels.loc[
            panels["Panel"] == "Settlement Test Panel"
        ].iloc[0]

        self.assertEqual(panel["IPD Revenue"], 1500)
        self.assertEqual(panel["Credit Due"], 250)
        self.assertEqual(panel["Settlement Amount Received"], 1125.5)
        self.assertEqual(panel["Collection"], 1125.5)
        self.assertEqual(panel["Pending"], 0)

    def test_cash_panel_collection_uses_settlement_amount_received(self):
        frame = pd.DataFrame([
            {
                "Type": "Discharge", "DOD": "2025-05-04",
                "UHID": "CASH-1", "Panel Name": " Cash ",
                "Service Final Amount": 1000, "Cash Due": 200,
                "Credit Due": 75, "Settlement Amount Received": None,
            },
            {
                "Type": "Discharge", "DOD": "2025-05-05",
                "UHID": "CASH-2", "Panel Name": "Cash",
                "Service Final Amount": 500, "Cash Due": 100,
                "Credit Due": 30, "Settlement Amount Received": 250,
            },
            {
                "Type": "Discharge", "DOD": "2025-05-06",
                "UHID": "PANEL-1", "Panel Name": "Insurance",
                "Service Final Amount": 800, "Cash Due": 20,
                "Credit Due": 300, "Settlement Amount Received": 600,
            },
        ])

        panels = backend.panel_performance_outstanding(backend.clean_data(frame))
        cash = panels.loc[panels["Panel"] == "Cash"].iloc[0]
        insurance = panels.loc[panels["Panel"] == "Insurance"].iloc[0]

        self.assertEqual(cash["Collection"], 250)
        self.assertEqual(cash["Pending"], 200)
        self.assertEqual(insurance["Collection"], 600)
        self.assertEqual(insurance["Pending"], 0)

    def test_panel_pending_is_remaining_due_and_never_negative(self):
        frame = pd.DataFrame([
            {
                "Type": "Discharge", "DOD": "2025-05-04", "UHID": "ECHS-1",
                "Panel Name": "ECHS", "Cash Due": 0, "Credit Due": 100,
                "Settlement Amount Received": 40,
            },
            {
                "Type": "Discharge", "DOD": "2025-05-04", "UHID": "CGHS-1",
                "Panel Name": "CGHS", "Cash Due": 0, "Credit Due": -100,
                "Settlement Amount Received": 40,
            },
        ])

        panels = backend.panel_performance_outstanding(backend.clean_data(frame))
        pending = panels.set_index("Panel")["Pending"]

        self.assertEqual(pending["ECHS"], 60)
        self.assertEqual(pending["CGHS"], 60)

    def test_bill_snapshot_overrides_cash_due_for_matched_visit_only(self):
        discharges = backend.clean_data(pd.DataFrame([
            {
                "Type": "Discharge", "File Id": "F-CASH-BILL",
                "DOD": "2025-05-04", "UHID": "CASH-BILL",
                "Panel Name": "Cash", "Service Final Amount": 1000,
                "Cash Due": 200, "Credit Due": 70,
                "Settlement Amount Received": None,
            },
            {
                "Type": "Discharge", "File Id": "F-CASH-OLD",
                "DOD": "2025-05-05", "UHID": "CASH-OLD",
                "Panel Name": "Cash", "Service Final Amount": 500,
                "Cash Due": 100, "Credit Due": 20,
                "Settlement Amount Received": None,
            },
        ]))
        bills = backend.clean_data(pd.DataFrame([{
            "Type": "Bill", "File Id": "F-CASH-BILL", "UHID": "CASH-BILL",
            "Panel Name": "Cash", "Service Final Amount": 0,
            "Settlement Amount Received": 150, "Cash Due": 50,
            "Credit Due": 30,
        }]))

        panel = backend.panel_performance_outstanding(
            discharges, bill_rows=bills,
        ).iloc[0]

        self.assertEqual(panel["IPD Revenue"], 1500)
        self.assertEqual(panel["Settlement Amount Received"], 150)
        self.assertEqual(panel["Collection"], 150)
        self.assertEqual(panel["Cash Due"], 150)
        self.assertEqual(panel["Credit Due"], 50)
        self.assertEqual(panel["Pending"], 100)

    def test_cash_panel_collection_does_not_require_received_column(self):
        frame = pd.DataFrame([{
            "Type": "Discharge", "DOD": "2025-05-04", "UHID": "OLD-1",
            "Panel Name": "Cash", "Service Final Amount": 1000,
            "Cash Due": 200, "Credit Due": 0,
            "Settlement Amount Approved": 800,
        }])

        dataset_id = database.save_hospital_data(
            frame, "Vedansh Hospital", "vedansh-old-report.xlsx", b"old-received"
        )["dataset_id"]
        panel = backend.panel_performance_outstanding(
            backend.clean_data(database.load_hospital_data(dataset_id=dataset_id))
        ).iloc[0]

        self.assertEqual(panel["Collection"], 0)
        self.assertEqual(panel["Pending"], 200)

    def test_vedansh_panel_chart_uses_received_amount_for_cash_and_other_panels(self):
        rows = pd.DataFrame([
            {
                "DOA": "2025-05-01", "DOD": "2025-05-04",
                "Type": "Discharge", "UHID": "VED-CASH",
                "Panel Name": "Cash", "Service Final Amount": 1000,
                "Cash Due": 200, "Credit Due": 50,
                "Settlement Amount Received": None,
            },
            {
                "DOA": "2025-05-02", "DOD": "2025-05-05",
                "Type": "Discharge", "UHID": "VED-TPA",
                "Panel Name": "Vedansh TPA", "Service Final Amount": 800,
                "Cash Due": 100, "Credit Due": 400,
                "Settlement Amount Received": 600,
            },
        ])
        database.save_hospital_data(
            rows, "Vedansh Hospital", "vedansh-panel.xlsx", b"vedansh-panel"
        )

        result = dashboard_service.get_dashboard({
            "hospital": "Vedansh Hospital",
        })

        panels = {
            row["Panel"]: row for row in result["charts"]["panels"]
        }
        self.assertEqual(panels["Cash"]["Collection"], 0)
        self.assertEqual(panels["Cash"]["Pending"], 200)
        self.assertEqual(panels["Vedansh TPA"]["Collection"], 600)
        self.assertEqual(panels["Vedansh TPA"]["Pending"], 0)

    def test_dashboard_tpa_chart_includes_filtered_source_panel_totals(self):
        rows = pd.DataFrame([
            {
                "DOA": "2025-05-01", "DOD": "2025-05-03",
                "Type": "Discharge", "Panel Name": "TPA",
                "Source Panel Name": "Alpha TPA", "Service Final Amount": 1000,
                "Settlement Amount Received": 700, "Cash Due": 100,
                "Credit Due": 200, "UHID": "TPA-ALPHA",
            },
            {
                "DOA": "2025-05-02", "DOD": "2025-05-04",
                "Type": "Discharge", "Panel Name": "TPA",
                "Source Panel Name": "Beta TPA", "Service Final Amount": 500,
                "Settlement Amount Received": 300, "Cash Due": 50,
                "Credit Due": 150, "UHID": "TPA-BETA",
            },
            {
                "DOA": "2025-06-01", "DOD": "2025-06-02",
                "Type": "Discharge", "Panel Name": "TPA",
                "Source Panel Name": "Outside selected range",
                "Service Final Amount": 900, "Settlement Amount Received": 800,
                "Cash Due": 50, "Credit Due": 100, "UHID": "TPA-OUTSIDE",
            },
        ])
        database.save_hospital_data(
            rows, "Surya Hospital", "tpa-dashboard-details.xlsx",
            b"tpa-dashboard-details",
        )

        result = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-05-01",
            "endDate": "2025-05-31",
        })

        tpa = next(
            row for row in result["charts"]["panels"] if row["Panel"] == "TPA"
        )
        self.assertEqual(tpa["IPD Revenue"], 1500)
        self.assertEqual(
            [
                (
                    row["Panel"], row["IPD Revenue"],
                    row["Collection"], row["Pending"],
                )
                for row in tpa["sourcePanels"]
            ],
            [
                ("Alpha TPA", 1000, 700, 0),
                ("Beta TPA", 500, 300, 0),
            ],
        )

    def test_bill_snapshot_overrides_panel_totals_outside_selected_date_range(self):
        rows = pd.DataFrame([
            {
                "DOA": "2025-05-01", "DOD": "2025-05-03",
                "Type": "Discharge", "File Id": "F-BILL-ALPHA",
                "Panel Name": "TPA",
                "Source Panel Name": "Alpha TPA", "Service Final Amount": 1000,
                "Settlement Amount Received": 600, "Cash Due": 100,
                "Credit Due": 200, "UHID": "BILL-ALPHA",
            },
            {
                "DOA": "2025-06-01", "DOD": "2025-06-03",
                "Type": "Discharge", "File Id": "F-BILL-BETA",
                "Panel Name": "TPA",
                "Source Panel Name": "Beta TPA", "Service Final Amount": 2000,
                "Settlement Amount Received": 1000, "Cash Due": 50,
                "Credit Due": 400, "UHID": "BILL-BETA",
            },
            {
                "DOA": "2025-05-05", "DOD": "2025-05-06",
                "Type": "Discharge", "File Id": "F-DISCHARGE-ONLY",
                "Panel Name": "TPA", "Source Panel Name": "Gamma TPA",
                "Service Final Amount": 700, "Settlement Amount Received": 50,
                "Cash Due": 20, "Credit Due": 300, "UHID": "DISCHARGE-ONLY",
            },
            {
                "Type": "Bill", "File Id": "F-BILL-ALPHA", "Panel Name": "TPA",
                "Source Panel Name": "Alpha TPA", "UHID": "BILL-ALPHA",
                "Settlement Amount Received": 0, "Cash Due": 11,
                "Credit Due": 50,
            },
            {
                "Type": "Bill", "File Id": "F-BILL-BETA", "Panel Name": "TPA",
                "Source Panel Name": "Beta TPA", "UHID": "BILL-BETA",
                "Settlement Amount Received": 100, "Cash Due": 22,
                "Credit Due": 70,
            },
        ])
        database.save_hospital_data(
            rows, "Surya Hospital", "bill-snapshot-dashboard.xlsx",
            b"bill-snapshot-dashboard",
        )

        result = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-05-01",
            "endDate": "2025-05-31",
        })

        tpa = next(
            row for row in result["charts"]["panels"] if row["Panel"] == "TPA"
        )
        self.assertEqual(result["recordCount"], 2)
        self.assertEqual(tpa["IPD Revenue"], 1700)
        self.assertEqual(tpa["Collection"], 150)
        self.assertEqual(tpa["Pending"], 300)
        self.assertEqual(
            [
                (row["Panel"], row["IPD Revenue"], row["Collection"], row["Pending"])
                for row in tpa["sourcePanels"]
            ],
            [
                ("Alpha TPA", 1000, 0, 50),
                ("Gamma TPA", 700, 50, 250),
                ("Beta TPA", 0, 100, 0),
            ],
        )

    def test_room_category_dashboard_aggregates_discharge_kpis_and_charts(self):
        categorized_discharges = pd.DataFrame([
            {
                "DOA": "2025-05-02", "DOD": "2025-05-05",
                "Type": "Discharge", "UHID": "R-1",
                "Room Category": "General Ward", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Bed Days": 3,
                "Service Final Amount": 1000,
            },
            {
                "DOA": "2025-05-04", "DOD": "2025-05-06",
                "Type": "Discharge", "UHID": "R-2",
                "Room Category": "General Ward", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Bed Days": 2,
                "Service Final Amount": 500,
            },
            {
                "DOA": "2025-05-05", "DOD": "2025-05-10",
                "Type": "Discharge", "UHID": "R-3",
                "Room Category": "Private Ward", "Dept. Name": "Surgery",
                "Doctor Name": "Dr B", "Bed Days": 5,
                "Service Final Amount": 3000,
            },
            {
                "DOA": "2025-05-06", "DOD": "2025-05-07",
                "Type": "Discharge", "UHID": "R-1",
                "Room Category": "General Ward", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Bed Days": 2,
                "Service Final Amount": 300,
            },
            {
                "DOA": "2025-05-05", "DOD": "2025-05-10",
                "Type": "Discharge", "UHID": "R-4",
                "Room Category": "", "Dept. Name": "Surgery",
                "Doctor Name": "Dr B", "Bed Days": 5,
                "Service Final Amount": 3000,
            },
        ])
        database.save_hospital_data(
            categorized_discharges,
            "Surya Hospital",
            "surya-room-categories.xlsx",
            b"surya-room-categories",
        )

        result = dashboard_service.get_room_category_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-05-01",
            "endDate": "2025-05-31",
        })

        self.assertTrue(result["hasData"])
        self.assertEqual(result["roomCategories"], ["General Ward", "Private Ward"])
        self.assertEqual(result["kpis"]["discharges"], 4)
        self.assertEqual(result["kpis"]["patients"], 4)
        self.assertEqual(result["kpis"]["bedDays"], 12)
        self.assertEqual(result["kpis"]["revenue"], 4800)
        self.assertEqual(result["kpis"]["averageRevenuePerPatient"], 1200)
        self.assertEqual(result["kpis"]["averageLengthOfStay"], 3)
        self.assertEqual(result["kpis"]["revenuePerBedDay"], 400)
        self.assertAlmostEqual(result["kpis"]["occupancy"], 12 / (100 * 31) * 100)
        self.assertTrue(result["capacityAvailable"])
        self.assertEqual(result["bedCapacity"], 100)
        category_kpis = {
            item["roomCategory"]: item for item in result["categoryKpis"]
        }
        self.assertEqual(set(category_kpis), {"General Ward", "Private Ward"})
        general_ward = category_kpis["General Ward"]
        self.assertEqual(general_ward["bedCapacity"], 42)
        self.assertAlmostEqual(
            general_ward["bedAllocationPercentage"], 42 / 100 * 100
        )
        self.assertAlmostEqual(general_ward["occupancy"], 7 / (42 * 31) * 100)
        self.assertAlmostEqual(
            general_ward["occupancyContribution"], 7 / (100 * 31) * 100
        )
        self.assertEqual(general_ward["bedDays"], 7)
        self.assertEqual(general_ward["patients"], 3)
        self.assertAlmostEqual(general_ward["averageRevenuePerPatient"], 600)
        self.assertAlmostEqual(general_ward["averageLengthOfStay"], 7 / 3)
        self.assertEqual(general_ward["totalRevenue"], 1800)
        self.assertAlmostEqual(general_ward["perDayPatientCharge"], 1800 / 7)
        private_ward = category_kpis["Private Ward"]
        self.assertEqual(private_ward["bedCapacity"], 10)
        self.assertAlmostEqual(
            private_ward["bedAllocationPercentage"], 10 / 100 * 100
        )
        self.assertAlmostEqual(private_ward["occupancy"], 5 / (10 * 31) * 100)
        self.assertAlmostEqual(
            private_ward["occupancyContribution"], 5 / (100 * 31) * 100
        )
        self.assertAlmostEqual(
            sum(item["occupancyContribution"] for item in category_kpis.values()),
            result["kpis"]["occupancy"],
        )
        self.assertEqual(private_ward["patients"], 1)
        self.assertEqual(private_ward["bedDays"], 5)
        self.assertEqual(private_ward["averageRevenuePerPatient"], 3000)
        self.assertEqual(private_ward["averageLengthOfStay"], 5)
        self.assertEqual(private_ward["totalRevenue"], 3000)
        self.assertEqual(private_ward["perDayPatientCharge"], 600)
        self.assertEqual(result["charts"]["dischargesByRoomCategory"], [
            {"label": "General Ward", "value": 3},
            {"label": "Private Ward", "value": 1},
        ])
        self.assertEqual(
            [item["roomCategory"] for item in result["categoryKpis"]],
            ["General Ward", "Private Ward"],
        )
        self.assertEqual(
            result["charts"]["departmentPatientsByRoomCategory"],
            [
                {
                    "roomCategory": "General Ward",
                    "rows": [{"label": "Medicine", "value": 3}],
                },
                {
                    "roomCategory": "Private Ward",
                    "rows": [{"label": "Surgery", "value": 1}],
                },
            ],
        )
        self.assertEqual(
            result["charts"]["departmentDischargesByRoomCategory"],
            [
                {
                    "roomCategory": "General Ward",
                    "rows": [{"label": "Medicine", "value": 3}],
                },
                {
                    "roomCategory": "Private Ward",
                    "rows": [{"label": "Surgery", "value": 1}],
                },
            ],
        )
        self.assertIn(
            {"label": "Medicine · General Ward", "value": 3},
            result["charts"]["patientsByDepartmentRoomCategory"],
        )
        self.assertIn(
            {"label": "Dr A · General Ward", "value": 3},
            result["charts"]["patientsByDoctorRoomCategory"],
        )

    def test_room_category_patient_counts_use_discharge_rows(self):
        rows = pd.DataFrame([
            {
                "DOA": "2025-05-01", "DOD": "2025-05-02",
                "Type": "Discharge", "UHID": "STAY-1",
                "Room Category": "General Ward", "Bed Days": 1,
                "Service Final Amount": 100,
            },
            {
                "DOA": "2025-05-02", "DOD": "2025-05-03",
                "Type": "Discharge", "UHID": "STAY-1",
                "Room Category": "General Ward", "Bed Days": 1,
                "Service Final Amount": 100,
            },
            {
                "DOA": "2025-05-01", "DOD": "2025-05-02",
                "Type": "Discharge", "UHID": "STAY-2",
                "Room Category": "General Ward", "Bed Days": 1,
                "Service Final Amount": 100,
            },
            {
                "DOA": "2025-05-01", "DOD": "2025-05-02",
                "Type": "Discharge", "UHID": "STAY-2",
                "Room Category": "General Ward", "Bed Days": 1,
                "Service Final Amount": 50,
            },
        ])
        database.save_hospital_data(
            rows, "Surya Hospital", "surya-repeat-stays.xlsx",
            b"surya-repeat-stays",
        )

        result = dashboard_service.get_room_category_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-05-01",
            "endDate": "2025-05-03",
        })

        self.assertEqual(result["kpis"]["patients"], 4)
        self.assertEqual(result["categoryKpis"][0]["patients"], 4)

    def test_surya_mother_side_rows_are_reclassified_as_general_ward(self):
        surya_rows = pd.DataFrame([
            {
                "DOA": "2025-05-01", "DOD": "2025-05-01",
                "Type": "Discharge", "UHID": "SURYA-GENERAL",
                "Room Category": "General Ward", "Bed Days": 1,
                "Service Final Amount": 100,
            },
            {
                "DOA": "2025-05-01", "DOD": "2025-05-01",
                "Type": "Discharge", "UHID": "SURYA-MOTHER",
                "Room Category": "Mother Side", "Bed Days": 2,
                "Service Final Amount": 200,
            },
            {
                "DOA": "2025-05-01", "DOD": "2025-05-01",
                "Type": "Discharge", "UHID": "SURYA-HDU",
                "Room Category": "HDU", "Bed Days": 5,
                "Service Final Amount": 300,
            },
        ])
        nimms_rows = pd.DataFrame([
            {
                "DOA": "2025-05-01", "DOD": "2025-05-01",
                "Type": "Discharge", "UHID": "NIMMS-MOTHER",
                "Room Category": "Mother Side", "Bed Days": 1,
                "Service Final Amount": 100,
            },
        ])
        database.save_hospital_data(
            surya_rows, "Surya Hospital", "surya-mother-side.xlsx",
            b"surya-mother-side",
        )
        database.save_hospital_data(
            nimms_rows, "NIMMS Multi Super Speciality Hospital", "nimms-mother-side.xlsx",
            b"nimms-mother-side",
        )

        surya = dashboard_service.get_room_category_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-05-01",
            "endDate": "2025-05-01",
        })
        nimms = dashboard_service.get_room_category_dashboard({
            "hospital": "NIMMS Multi Super Speciality Hospital",
            "startDate": "2025-05-01",
            "endDate": "2025-05-01",
        })
        all_hospitals = dashboard_service.get_room_category_dashboard({
            "hospital": "All Hospitals",
            "startDate": "2025-05-01",
            "endDate": "2025-05-01",
        })

        self.assertEqual(surya["roomCategories"], ["General Ward"])
        self.assertEqual(surya["categoryKpis"][0]["patients"], 3)
        self.assertEqual(surya["categoryKpis"][0]["bedDays"], 8)
        self.assertEqual(nimms["roomCategories"], ["Mother Side"])
        all_categories = {
            item["roomCategory"]: item["patients"]
            for item in all_hospitals["categoryKpis"]
        }
        self.assertEqual(all_categories, {
            "General Ward": 3, "Mother Side": 1,
        })

    def test_room_category_occupancy_uses_configured_surya_beds(self):
        capacities = {
            "General Ward": 42,
            "Private": 10,
            "Semi Private": 6,
            "ICU": 25,
            "PICU": 4,
            "NICU": 7,
            "Pre-Post Ward": 5,
            "Dialysis": 1,
        }
        rows = pd.DataFrame([
            {
                "DOA": "2025-05-01",
                "DOD": "2025-05-01",
                "Type": "Discharge",
                "UHID": f"PATIENT-{index}",
                "Room Category": category,
                "Bed Days": 1,
                "Service Final Amount": 100,
            }
            for index, category in enumerate(capacities)
        ])
        database.save_hospital_data(
            rows, "Surya Hospital", "surya-room-capacities.xlsx",
            b"surya-room-capacities",
        )

        result = dashboard_service.get_room_category_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-05-01",
            "endDate": "2025-05-01",
        })

        actual = {
            item["roomCategory"]: item["bedCapacity"]
            for item in result["categoryKpis"]
        }
        self.assertEqual(actual, capacities)
        self.assertEqual(sum(actual.values()), 100)
        self.assertAlmostEqual(
            sum(item["bedAllocationPercentage"] for item in result["categoryKpis"]),
            100,
        )
        self.assertTrue(result["capacityAvailable"])
        self.assertEqual(result["selectedRange"], {
            "start": "2025-05-01",
            "end": "2025-05-01",
        })
        for item in result["categoryKpis"]:
            self.assertAlmostEqual(
                item["occupancy"],
                100 / capacities[item["roomCategory"]],
            )
        all_hospitals = dashboard_service.get_room_category_dashboard({
            "hospital": "All Hospitals",
            "startDate": "2025-05-01",
            "endDate": "2025-05-01",
        })
        self.assertTrue(all_hospitals["capacityAvailable"])
        self.assertEqual(
            dashboard_service._room_category_bed_capacity(
                "All Hospitals", "General Ward"
            ),
            89,
        )
        self.assertEqual(
            dashboard_service._room_category_bed_capacity(
                "All Hospitals", "Private Ward"
            ),
            37,
        )
        self.assertAlmostEqual(
            all_hospitals["kpis"]["occupancy"],
            len(capacities) / 301 * 100,
        )
        for item in all_hospitals["categoryKpis"]:
            self.assertIsNotNone(item["occupancy"])

    def test_room_category_occupancy_uses_nimms_and_vedansh_beds(self):
        hospital_capacities = {
            "NIMMS Multi Super Speciality Hospital": {
                "General Ward": 18,
                "Private Room": 8,
                "Semi Private": 8,
                "Labour Room": 2,
                "PICU": 1,
                "ICU": 17,
                "NICU": 7,
            },
            "Vedansh Hospital": {
                "Physio Room": 5,
                "Emergency": 5,
                "ICU": 18,
                "NICU": 5,
                "HDU": 5,
                "Private": 14,
                "LDR Room": 3,
                "General Ward": 20,
                "Semi Private": 10,
                "Multi Bed": 5,
            },
        }
        for index, (hospital, capacities) in enumerate(hospital_capacities.items()):
            rows = pd.DataFrame([
                {
                    "DOA": "2025-05-01",
                    "DOD": "2025-05-01",
                    "Type": "Discharge",
                    "UHID": f"{hospital}-{category}",
                    "Room Category": category,
                    "Bed Days": capacity,
                    "Service Final Amount": 100,
                }
                for category, capacity in capacities.items()
            ])
            database.save_hospital_data(
                rows,
                hospital,
                f"{hospital}-room-capacities.xlsx",
                f"{hospital}-room-capacities-{index}".encode(),
            )

            result = dashboard_service.get_room_category_dashboard({
                "hospital": hospital,
                "startDate": "2025-05-01",
                "endDate": "2025-05-01",
            })

            actual = {
                item["roomCategory"]: item["bedCapacity"]
                for item in result["categoryKpis"]
            }
            self.assertEqual(actual, capacities)
            self.assertEqual(result["kpis"]["occupancy"], 100)
            self.assertTrue(result["capacityAvailable"])
            self.assertTrue(all(
                item["occupancy"] == 100
                for item in result["categoryKpis"]
            ))

    def test_room_category_dashboard_explains_when_categories_are_missing(self):
        result = dashboard_service.get_room_category_dashboard({
            "hospital": "Surya Hospital",
        })

        self.assertFalse(result["hasData"])
        self.assertIn("Room Category", result["message"])
        self.assertFalse(result["capacityAvailable"])

    def test_opd_consultation_filter_falls_back_to_service_name_without_service_type(self):
        frame = pd.DataFrame([
            {"Type": "OPD", "Service Name": "Gastro Consultation", "UHID": "U1"},
            {"Type": "OPD", "Service Name": "CBC", "UHID": "U2"},
            {"Type": "Discharge", "Service Name": "Consultation", "UHID": "U3"},
        ])

        consultations = backend.opd_consultation_records(frame)

        self.assertEqual(consultations["UHID"].tolist(), ["U1"])

    def test_opd_consultation_filter_uses_service_type_when_available(self):
        frame = pd.DataFrame([
            {
                "Type": "OPD", "Service Type": "Laboratory",
                "Service Name": "Consultation", "UHID": "U1",
            },
            {
                "Type": "Service", "Service Type": "Consultation",
                "Service Name": "CBC", "UHID": "U2",
            },
        ])

        consultations = backend.opd_consultation_records(frame)

        self.assertEqual(consultations["UHID"].tolist(), ["U2"])

    def test_opd_consultation_filter_falls_back_when_service_type_is_empty(self):
        frame = pd.DataFrame([
            {
                "Type": "OPD", "Service Type": "",
                "Service Name": "Gastro Consultation", "UHID": "U1",
            },
            {
                "Type": "OPD", "Service Type": "",
                "Service Name": "CBC", "UHID": "U2",
            },
        ])

        consultations = backend.opd_consultation_records(frame)

        self.assertEqual(consultations["UHID"].tolist(), ["U1"])

    def test_revenue_totals_keep_fractional_amounts_until_display(self):
        frame = pd.DataFrame([
            {"Type": "Discharge", "Service Final Amount": 0.1},
            {"Type": "Discharge", "Service Final Amount": 0.2},
            {"Type": "OPD", "Service Final Amount": 0.05},
        ])

        totals = backend.revenue_totals(frame)

        self.assertEqual(totals["discharge"], 0.3)
        self.assertEqual(totals["opd"], 0.05)
        self.assertEqual(totals["total"], 0.35)

    def test_dashboard_occupancy_uses_inclusive_selected_date_range(self):
        result = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-01-08",
            "endDate": "2025-01-09",
        })

        self.assertEqual(result["kpis"]["revenue"], 1250)
        self.assertIn("occupancy", result["kpis"])
        self.assertGreaterEqual(result["kpis"]["occupancy"], 0)

    def test_dashboard_occupancy_uses_100_surya_beds(self):
        metrics = backend.calculate_dashboard_metrics(
            pd.DataFrame([{
                "Type": "Discharge",
                "Service Final Amount": 0,
                "Cash Due": 0,
                "Credit Due": 0,
                "Bed Days": 100,
            }]),
            "Surya Hospital",
            "2025-01-01",
            "2025-01-01",
        )

        self.assertEqual(metrics["occupancy"], 100)

    def test_dashboard_occupancy_uses_each_hospitals_configured_total_beds(self):
        for hospital, bed_count in (
            ("NIMMS Multi Super Speciality Hospital", 61),
            ("NIMMS Multi Super Speciality Hospital Haldoni", 61),
            ("NIMMS Multi Super Speciality Hospital (Haldoni)", 61),
            ("NIMMS Dadri", 50),
            ("Vedansh Hospital", 90),
            ("Vedansh Hospital (Dadri)", 90),
            ("All Hospitals", 301),
        ):
            with self.subTest(hospital=hospital):
                metrics = backend.calculate_dashboard_metrics(
                    pd.DataFrame([{
                        "Type": "Discharge",
                        "Service Final Amount": 0,
                        "Cash Due": 0,
                        "Credit Due": 0,
                        "Bed Days": bed_count,
                    }]),
                    hospital,
                    "2025-01-01",
                    "2025-01-01",
                )
                self.assertEqual(metrics["occupancy"], 100)

    def test_dashboard_selected_days_can_use_full_doa_span_without_selected_range(self):
        frame = pd.DataFrame([
            {"Type": "Admission", "DOA": "01/01/2025"},
            {"Type": "OPD", "DOA": "10/01/2025"},
            {"Type": "Discharge", "DOA": "01/01/2025", "DOD": "01/01/2025"},
        ])

        self.assertEqual(
            dashboard_service._dashboard_selected_days(frame),
            10,
        )

    def test_opd_service_records_use_type_and_service_name_only(self):
        frame = pd.DataFrame([
            {
                "Type": " opd ", "Service Name": " CBC ",
                "Service Type": "Laboratory", "UHID": "OPD-SERVICE",
            },
            {
                "Type": "OPD", "Service Name": " Consultation ",
                "Service Type": "Laboratory", "UHID": "OPD-CONSULTATION",
            },
            {
                "Type": "OPD", "Service Name": "Ultrasound",
                "Service Type": "Consultation", "UHID": "OPD-NONCONSULT-TYPE",
            },
            {
                "Type": "Discharge", "Service Name": "CBC",
                "Service Type": "Laboratory", "UHID": "IPD-SERVICE",
            },
            {
                "Type": "OPD", "Service Name": "",
                "Service Type": "Laboratory", "UHID": "OPD-NO-NAME",
            },
        ])

        services = backend.opd_service_records(frame)

        self.assertEqual(
            services["UHID"].tolist(),
            ["OPD-SERVICE", "OPD-NONCONSULT-TYPE"],
        )

    def test_dashboard_uses_existing_kpi_and_filter_calculations(self):
        datasets = database.list_saved_datasets()
        result = dashboard_service.get_dashboard({
            "datasetId": datasets[-1]["dataset_id"],
            "month": ["January"],
            "period": ["1-10 Days"],
        })
        self.assertTrue(result["hasData"])
        self.assertEqual(result["kpis"]["revenue"], 1250)
        self.assertEqual(result["kpis"]["ipd_revenue"], 1000)
        self.assertEqual(result["kpis"]["opd_revenue"], 250)
        filtered_target = backend.DEFAULT_TARGET * 10 / 31
        self.assertAlmostEqual(result["kpis"]["target"], filtered_target)
        self.assertAlmostEqual(result["kpis"]["achievement"], 1250 / filtered_target * 100)
        self.assertEqual(result["kpis"]["cash_due"], 200)
        self.assertEqual(result["kpis"]["credit_due"], 100)
        self.assertEqual(result["kpis"]["discharges"], 1)
        self.assertEqual(result["kpis"]["bed_days"], 3)
        self.assertEqual(result["kpis"]["arpp"], 1000)
        self.assertAlmostEqual(result["kpis"]["per_day_patient_charge"], 1250 / 3)
        self.assertIn("occupancy", result["kpis"])
        self.assertEqual(result["kpis"]["admissions"], 1)
        self.assertEqual(result["kpis"]["opd_consultation"], 1)
        self.assertEqual(result["recordCount"], 2)
        self.assertAlmostEqual(
            sum(row["target"] for row in result["charts"]["targetProgress"]),
            result["kpis"]["target"],
        )
        self.assertAlmostEqual(
            result["charts"]["totals"]["targetProgress"]["target"],
            result["kpis"]["target"],
        )
        self.assertAlmostEqual(
            sum(row["actual"] for row in result["charts"]["targetProgress"]),
            result["kpis"]["revenue"],
        )
        self.assertEqual(
            [row["actual"] for row in result["charts"]["targetProgress"]],
            [1250, 0, 0],
        )
        self.assertEqual(
            [row["target"] for row in result["charts"]["targetProgress"]][1:],
            [0, 0],
        )
        self.assertIn("revenueTrend", result["charts"])
        self.assertEqual(result["charts"]["totals"]["revenueTrend"]["value"], 1000)
        self.assertEqual(
            result["charts"]["totals"]["patientFlow"],
            {"Admissions": 1, "Discharges": 1},
        )
        self.assertEqual(result["charts"]["totals"]["opdDoctors"]["value"], 1)
        self.assertEqual(
            result["charts"]["opdDepartments"],
            [{"label": "Medicine", "value": 1}],
        )
        self.assertEqual(
            result["charts"]["totals"]["opdDepartments"]["value"],
            1,
        )
        self.assertEqual(result["charts"]["insights"]["department"], "Medicine")
        self.assertEqual(
            [item["label"] for item in result["charts"]["insights"]["items"]],
            [
                "Days daily target was met",
                "Best earning day",
                "Revenue from IPD vs OPD",
                "Top earning department",
                "Top earning doctor",
                "Top paying panel",
                "Credit due pending",
                "OPD, emergency & daycare gross amount",
                "OPD, emergency & daycare final amount",
                "OPD, emergency & daycare discount / concession",
            ],
        )

    def test_emergency_and_daycare_revenue_is_in_opd_revenue_not_consultation_count(self):
        rows = pd.DataFrame([
            {
                "DOA": "05/01/2025", "Type": "Service",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Gross Amt": 300, "Service Final Amount": 250,
            },
            {
                "DOA": "06/01/2025", "Type": "Emergency",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Gross Amt": 350, "Service Final Amount": 300,
            },
            {
                "DOA": "07/01/2025", "Type": "Daycare",
                "Service Type": "Laboratory", "Service Name": "Blood Test",
                "Service Gross Amt": 500, "Service Final Amount": 400,
            },
        ])
        dataset_id = database.save_hospital_data(
            rows, "Surya Hospital", "opd-revenue-types.xlsx", b"opd-revenue-types"
        )["dataset_id"]

        result = dashboard_service.get_dashboard({
            "datasetId": dataset_id,
            "month": ["January"],
            "period": ["1-10 Days"],
        })

        self.assertEqual(result["kpis"]["opd_revenue"], 950)
        self.assertEqual(result["kpis"]["revenue"], 950)
        self.assertEqual(result["kpis"]["opd_gross_amount"], 1150)
        self.assertEqual(result["kpis"]["opd_discount"], 200)
        self.assertEqual(result["kpis"]["opd_consultation"], 1)
        self.assertEqual(
            sum(row["actual"] for row in result["charts"]["targetProgress"]),
            950,
        )

        comparison = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year",
                "year1": "2024",
                "year2": "2025",
                "month": "All Months",
            },
        })
        revenue = next(
            metric for metric in comparison["metrics"]
            if metric["label"] == "Revenue"
        )
        opd_revenue = next(
            metric for metric in comparison["metrics"]
            if metric["label"] == "OPD revenue"
        )
        self.assertEqual((revenue["first"], revenue["second"]), (2200, 2500))
        self.assertEqual((opd_revenue["first"], opd_revenue["second"]), (1200, 500))
        self.assertEqual(comparison["revenueTrend"]["totals"], [2200, 2500])

    def test_prediction_includes_emergency_daycare_revenue_not_consultations(self):
        from comparison import prediction_service

        rows = pd.DataFrame([
            {
                "DOA": "05/01/2025", "Type": "OPD",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Final Amount": 250,
            },
            {
                "DOA": "06/01/2025", "Type": "Emergency",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Final Amount": 300,
            },
            {
                "DOA": "07/01/2025", "Type": "Daycare",
                "Service Type": "Laboratory", "Service Name": "Blood Test",
                "Service Final Amount": 400,
            },
        ])

        events = prediction_service._events(rows)

        self.assertEqual(events["revenue"].sum(), 950)
        self.assertEqual(events["opd_revenue"].sum(), 950)
        self.assertEqual(events["opd"].sum(), 1)
        self.assertEqual(events["services"].sum(), 1)

    def test_dashboard_opd_departments_include_consultations_only(self):
        result = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
        })

        self.assertEqual(
            result["charts"]["opdDepartments"],
            [{"label": "Medicine", "value": 1}],
        )
        self.assertEqual(
            result["charts"]["totals"]["opdDepartments"]["value"],
            1,
        )

    def test_dashboard_date_options_include_april_to_march_years(self):
        result = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
        })

        self.assertEqual(
            result["dateOptions"]["financialYears"],
            [
                {"value": 2024, "label": "2024-25"},
                {"value": 2025, "label": "2025-26"},
            ],
        )

    def test_date_options_ignore_isolated_event_dates(self):
        frame = pd.DataFrame({
            "__comparison_event_date": pd.to_datetime([
                "2022-07-24",
                "2024-01-01",
                "2024-01-02",
                "2024-04-01",
            ]),
        })

        options = dashboard_service._date_picker_options(frame, today="2024-04-01")

        self.assertEqual(
            options["financialYears"],
            [
                {"value": 2023, "label": "2023-24"},
                {"value": 2024, "label": "2024-25"},
            ],
        )
        self.assertEqual(options["dateRange"]["start"], "2024-01-01")

    def test_comparison_year_ranges_use_april_to_march_and_month_scope(self):
        filters = {
            "compareBy": "Year",
            "year1": "2024",
            "year2": "2025",
            "month": "All Months",
        }

        self.assertEqual(
            dashboard_service._comparison_target_range(filters, "1"),
            (pd.Timestamp("2024-04-01"), pd.Timestamp("2025-03-31")),
        )
        self.assertEqual(
            dashboard_service._comparison_target_range(filters, "2"),
            (pd.Timestamp("2025-04-01"), pd.Timestamp("2026-03-31")),
        )
        filters["month"] = "January"
        self.assertEqual(
            dashboard_service._comparison_target_range(filters, "1"),
            (pd.Timestamp("2025-01-01"), pd.Timestamp("2025-01-31")),
        )
        self.assertEqual(
            dashboard_service._comparison_target_range(filters, "2"),
            (pd.Timestamp("2026-01-01"), pd.Timestamp("2026-01-31")),
        )

    def test_full_range_dashboard_trends_are_grouped_by_year(self):
        full_range = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
        })
        charts = full_range["charts"]

        self.assertEqual(charts["granularity"], "yearly")
        self.assertEqual(
            [(row["label"], row["value"]) for row in charts["revenueTrend"]],
            [("2025", 1000), ("2026", 2000)],
        )
        self.assertEqual(
            [
                (
                    row["label"],
                    row.get("Admissions", 0),
                    row.get("Discharges", 0),
                )
                for row in charts["patientFlow"]
            ],
            [("2025", 1, 1), ("2026", 1, 1)],
        )
        self.assertEqual(
            [(row["label"], row["value"]) for row in charts["opdDaily"]],
            [("2025", 1)],
        )

    def test_patient_flow_excludes_admission_dates_before_selected_data_range(self):
        rows = pd.DataFrame([
            {
                "Type": "Admission",
                "DOA": "2022-04-02",
                "UHID": "CURRENT-1",
            },
            {
                "Type": "Discharge",
                "DOA": "2021-06-14",
                "DOD": "2022-06-16",
                "UHID": "OLD-1",
                "Bed Days": 367,
            },
            {
                "Type": "Discharge",
                "DOA": "2021-06-14",
                "DOD": "2022-06-17",
                "UHID": "OLD-2",
                "Bed Days": 368,
            },
        ])
        database.save_hospital_data(
            rows,
            "Patient Flow Boundary Hospital",
            "discharges.xlsx",
            b"patient-flow-boundary",
        )
        dashboard_service._invalidate_data_caches()

        result = dashboard_service.get_dashboard({
            "hospital": "Patient Flow Boundary Hospital",
        })

        self.assertEqual(result["recordCount"], 3)
        self.assertEqual(result["kpis"]["admissions"], 3)
        self.assertEqual(
            result["charts"]["patientFlow"],
            [{"label": "2022", "Admissions": 1, "Discharges": 2}],
        )

        selected_range = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-01-08",
            "endDate": "2026-01-08",
        })
        self.assertEqual(selected_range["charts"]["granularity"], "monthly")
        self.assertEqual(
            [row["label"] for row in selected_range["charts"]["revenueTrend"]],
            ["Jan 2025", "Jan 2026"],
        )

    def test_financial_year_trends_are_grouped_monthly(self):
        report = pd.DataFrame([
            {
                "Type": "Discharge", "UHID": "FY-APR",
                "DOA": "2025-04-01", "DOD": "2025-04-10",
                "Month": "April", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Service Final Amount": 300,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 9,
            },
            {
                "Type": "OPD", "UHID": "FY-APR-OPD",
                "DOA": "2025-04-04", "DOD": None, "Month": "April",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Final Amount": 100,
            },
            {
                "Type": "Discharge", "UHID": "FY-NOV",
                "DOA": "2025-11-01", "DOD": "2025-11-12",
                "Month": "November", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Service Final Amount": 500,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 11,
            },
            {
                "Type": "OPD", "UHID": "FY-NOV-OPD",
                "DOA": "2025-11-20", "DOD": None, "Month": "November",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Final Amount": 100,
            },
            {
                "Type": "Discharge", "UHID": "FY-MAR",
                "DOA": "2026-03-29", "DOD": "2026-03-31",
                "Month": "March", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Service Final Amount": 750,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 2,
            },
            {
                "Type": "OPD", "UHID": "FY-MAR-OPD",
                "DOA": "2026-03-30", "DOD": None, "Month": "March",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Final Amount": 100,
            },
        ])
        database.save_hospital_data(
            report, "Surya Hospital", "financial-year-trends.xlsx", b"fy-trends"
        )

        result = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-04-01",
            "endDate": "2026-03-31",
        })
        charts = result["charts"]

        self.assertEqual(charts["granularity"], "monthly")
        expected_months = {"Apr 2025", "Nov 2025", "Jan 2026", "Mar 2026"}
        self.assertEqual(
            {row["label"] for row in charts["patientFlow"]}, expected_months
        )
        self.assertEqual(
            {row["label"] for row in charts["opdDaily"]},
            {"Apr 2025", "Nov 2025", "Mar 2026"},
        )
        self.assertEqual(
            {row["label"] for row in charts["revenueTrend"]},
            {"Apr 2025", "Nov 2025", "Jan 2026", "Mar 2026"},
        )
        self.assertEqual(
            sum(row["value"] for row in charts["revenueTrend"]),
            result["kpis"]["ipd_revenue"],
        )

    def test_custom_month_range_trends_include_all_filtered_chart_values(self):
        result = dashboard_service.get_dashboard({
            "hospital": "Surya Hospital",
            "startDate": "2025-01-08",
            "endDate": "2025-01-09",
        })
        charts = result["charts"]

        self.assertEqual(charts["granularity"], "daily")
        self.assertEqual(
            sum(row["value"] for row in charts["revenueTrend"]),
            result["kpis"]["ipd_revenue"],
        )
        self.assertEqual(
            sum(row.get("Discharges", 0) for row in charts["patientFlow"]),
            result["kpis"]["discharges"],
        )
        self.assertEqual(
            sum(row.get("Admissions", 0) for row in charts["patientFlow"]),
            result["kpis"]["admissions"],
        )
        self.assertEqual(
            sum(row["value"] for row in charts["opdDaily"]),
            result["kpis"]["opd_consultation"],
        )
        self.assertEqual(
            [row["label"] for row in charts["revenueTrend"]],
            ["08 Jan"],
        )
        self.assertEqual(
            [row["label"] for row in charts["opdDaily"]],
            ["09 Jan"],
        )

    def test_dashboard_selected_days_respect_month_period_and_calendar_boundaries(self):
        frame = pd.DataFrame([
            {
                "Type": "Discharge",
                "DOA": "2024-01-08",
                "DOD": "2024-01-08",
            },
            {"Type": "OPD", "DOA": "2024-02-25"},
            {
                "Type": "Discharge",
                "DOA": "2024-03-05",
                "DOD": "2024-03-05",
            },
        ])

        self.assertEqual(dashboard_service._dashboard_selected_days(frame), 58)
        self.assertEqual(
            dashboard_service._dashboard_selected_days(
                frame, ["January", "March"], ["1-10 Days"]
            ),
            8,
        )

    def test_dashboard_chart_groups_keep_all_categories_and_full_names(self):
        frame = pd.DataFrame([
            {"Department": f"Department {index:02d} with a full name", "Revenue": index}
            for index in range(1, 13)
        ])

        groups = dashboard_service._group_top(frame, "Department", "Revenue")

        self.assertEqual(len(groups), 12)
        self.assertEqual(groups[0]["label"], "Department 12 with a full name")
        self.assertEqual(
            sum(row["value"] for row in groups),
            frame["Revenue"].sum(),
        )

    def test_global_department_aliases_merge_in_dashboard_and_comparison(self):
        additions = pd.DataFrame([
            {
                "DOA": "12/01/2025", "DOD": "12/01/2025", "Month": "January",
                "Dept. Name": "Medicine (Unit-1)", "Doctor Name": "Dr A",
                "Panel Name": "Panel A", "Type": "Discharge",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Final Amount": 200, "Cash Due": 0, "Credit Due": 0,
                "Bed Days": 1, "UHID": "Unit-1",
            },
            {
                "DOA": "13/01/2025", "DOD": "13/01/2025", "Month": "January",
                "Dept. Name": "Medicine (Unit-2)", "Doctor Name": "Dr A",
                "Panel Name": "Panel A", "Type": "Discharge",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Final Amount": 300, "Cash Due": 0, "Credit Due": 0,
                "Bed Days": 1, "UHID": "Unit-2",
            },
            {
                "DOA": "14/01/2025", "DOD": None, "Month": "January",
                "Dept. Name": "Medicine (Unit 2)", "Doctor Name": "Dr A",
                "Panel Name": "Panel A", "Type": "OPD",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Final Amount": 50, "Cash Due": 0, "Credit Due": 0,
                "Bed Days": 0, "UHID": "Unit-2-OPD",
            },
        ])
        database.save_hospital_data(
            additions, "Surya Hospital", "surya-medicine-units.xlsx",
            b"surya-medicine-units",
        )

        comparison = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year", "year1": "2024", "year2": "2025",
                "month": "All Months",
            },
        })
        medicine = next(
            row for row in comparison["departments"]
            if row["Department"] == "Medicine"
        )
        self.assertEqual(
            [medicine[label] for label in comparison["labels"]],
            [1500, 0],
        )
        total_revenue = next(
            row for row in comparison["moverData"]["totalRevenue"]["departments"]
            if row["name"] == "Medicine"
        )
        self.assertEqual(total_revenue["values"], [1800, 0])
        self.assertFalse(any(
            row["Department"] in {
                "Medicine Team", "Medicine (Unit-1)", "Medicine (Unit-2)",
                "Medicine (Unit 2)",
            }
            for row in comparison["departments"]
        ))

        dashboard = dashboard_service.get_dashboard({"hospital": "Surya Hospital"})
        dashboard_medicine = next(
            row for row in dashboard["charts"]["ipdRevenueDepartments"]
            if row["label"] == "Medicine"
        )
        self.assertEqual(dashboard_medicine["value"], 1500)

        preference_frame = pd.DataFrame([
            {"hospital_name": "Surya Hospital", "Dept. Name": "Medicine (Unit 1)"},
            {"hospital_name": "NIMMS Multi Super Speciality Hospital", "Dept. Name": "Medicine (Unit 1)"},
            {"hospital_name": "NIMMS Multi Super Speciality Hospital", "Dept. Name": "Medicine"},
            {"hospital_name": None, "Dept. Name": "medicine ( Unit_1 )"},
            {"hospital_name": "Vedansh Hospital", "Dept. Name": "Gyaencologist"},
            {"hospital_name": "Surya Hospital", "Dept. Name": "Obs & Gyne Team"},
            {"hospital_name": "NIMMS Dadri", "Dept. Name": "Neuro"},
            {"hospital_name": "Vedansh Hospital", "Dept. Name": "Neurosurgeon"},
            {"hospital_name": "Vedansh Hospital", "Dept. Name": "No Department"},
            {"hospital_name": "Surya Hospital", "Dept. Name": None},
            {"hospital_name": "Vedansh Hospital", "Dept. Name": "General Surgeon"},
            {"hospital_name": "NIMMS Multi Super Speciality Hospital", "Dept. Name": "Surgeon"},
            {"hospital_name": "Surya Hospital", "Dept. Name": "Urologist"},
            {"hospital_name": "NIMMS Dadri", "Dept. Name": "Pediatric"},
            {"hospital_name": "Surya Hospital", "Dept. Name": "Ortho"},
            {"hospital_name": "Vedansh Hospital", "Dept. Name": "Orthopedic Team"},
            {"hospital_name": "Surya Hospital", "Dept. Name": "Neurosurgery"},
            {"hospital_name": "NIMMS Dadri", "Dept. Name": "Emergancy"},
        ])
        normalized = hospital_preferences.apply_hospital_preferences(
            preference_frame, "Surya Hospital"
        )
        normalized_departments = normalized["Dept. Name"].tolist()
        self.assertEqual(
            normalized_departments[:9],
            [
                "Medicine", "Medicine", "Medicine", "Medicine",
                "Obstetrics and Gynaecology", "Obstetrics and Gynaecology",
                "Neurology", "Neuro Surgery", "Emergency",
            ],
        )
        self.assertTrue(pd.isna(normalized_departments[9]))
        self.assertEqual(
            normalized_departments[10:],
            [
                "General Surgery", "General Surgery", "Urology", "Pediatrics",
                "Orthopedics", "Orthopedics", "Neuro Surgery", "Emergency",
            ],
        )

        nimms_rows = pd.DataFrame([
            {
                "DOA": f"{day:02d}/01/{year}", "DOD": f"{day:02d}/01/{year}",
                "Month": "January", "Dept. Name": department,
                "Doctor Name": "Dr N", "Panel Name": "Panel N",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": amount,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 1,
                "UHID": f"NIMMS-{year}-{day}",
            }
            for year, values in (
                (2025, [("Medicine", 100, 1), ("Medicine Team", 200, 2)]),
                (2026, [("Medicine", 300, 3), ("Medicine Team", 400, 4)]),
            )
            for department, amount, day in values
        ])
        database.save_hospital_data(
            nimms_rows, "NIMMS Multi Super Speciality Hospital", "nimms-medicine-units.xlsx",
            b"nimms-medicine-units",
        )
        nimms_comparison = dashboard_service.get_comparison({
            "hospital": "NIMMS Multi Super Speciality Hospital",
            "filters": {
                "compareBy": "Year", "year1": "2024", "year2": "2025",
                "month": "All Months",
            },
        })
        nimms_medicine = next(
            row for row in nimms_comparison["departments"]
            if row["Department"] == "Medicine"
        )
        self.assertEqual(
            [nimms_medicine[label] for label in nimms_comparison["labels"]],
            [300, 700],
        )
        self.assertEqual(
            len(nimms_comparison["departments"]),
            1,
        )

        nimms_dashboard = dashboard_service.get_dashboard({
            "hospital": "NIMMS Multi Super Speciality Hospital",
        })
        self.assertEqual(
            nimms_dashboard["charts"]["ipdRevenueDepartments"],
            [{"label": "Medicine", "value": 1000}],
        )

    def test_case_and_spelling_variants_merge_in_comparison(self):
        department_rows = pd.DataFrame([
            {
                "DOA": "10/01/2025", "DOD": "10/01/2025", "Month": "January",
                "Dept. Name": department, "Doctor Name": "Dr A",
                "Panel Name": "Panel A", "Type": "Discharge",
                "Service Type": "Consultation", "Service Name": "Consultation",
                "Service Final Amount": amount, "Cash Due": 0, "Credit Due": 0,
                "Bed Days": 1, "UHID": f"Department-{index}",
            }
            for index, (department, amount) in enumerate([
                ("Cardiology", 100),
                ("CARDIOLOGY", 200),
                ("Cardiologist", 300),
                ("Cardiology Non -Invasive", 40),
                ("Cardiology Non Invasive Cardiology", 60),
                ("Gastroenterology", 70),
                ("gastroenterology", 80),
            ])
        ])
        database.save_hospital_data(
            department_rows, "Surya Hospital", "department-variants.xlsx",
            b"department-variants",
        )

        comparison = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year", "year1": "2024", "year2": "2025",
                "month": "All Months",
            },
        })

        for department, expected in (
            ("Cardiology", [600, 0]),
            ("Non-Invasive Cardiology", [100, 0]),
            ("Gastroenterology", [150, 0]),
        ):
            with self.subTest(department=department):
                matches = [
                    row for row in comparison["departments"]
                    if row["Department"] == department
                ]
                self.assertEqual(len(matches), 1)
                self.assertEqual(
                    [matches[0][label] for label in comparison["labels"]],
                    expected,
                )

    def test_other_existing_department_variants_use_common_names(self):
        departments = [
            "Causality",
            "dentel",
            "Dentist",
            "MEDICAL ONCOLOGY",
            "Medicine Oncology",
            "OPTHALMOLOGY",
            "Ophthalmologist",
            "Paediatric Cardiology",
            "Pediatric Cardiology (Non-invasive)",
            "Paediatric Surgery",
            "Pediatrics Surgery",
            "Pediatrics ortho",
            "Surgical Gastrology",
            "SURGICAL ONCOLOGY",
            "Pulmonary",
            "Respiratory medicine",
            "Psychiatrist",
            "Oral Surgeon",
            "E.N.T.",
            "PICU",
        ]
        normalized = hospital_preferences.apply_hospital_preferences(
            pd.DataFrame({"Dept. Name": departments})
        )

        self.assertEqual(
            normalized["Dept. Name"].tolist(),
            [
                "Emergency",
                "Dentistry",
                "Dentistry",
                "Medical Oncology",
                "Medical Oncology",
                "Ophthalmology",
                "Ophthalmology",
                "Pediatric Cardiology",
                "Pediatric Cardiology",
                "Pediatric Surgery",
                "Pediatric Surgery",
                "Pediatric Orthopedics",
                "Surgical Gastroenterology",
                "Surgical Oncology",
                "Pulmonology",
                "Pulmonology",
                "Psychiatry",
                "Oral and Maxillofacial Surgery",
                "ENT",
                "PICU",
            ],
        )

    def test_dashboard_opd_gross_and_discount_kpis_use_filtered_opd_rows(self):
        rows = pd.DataFrame([
            {
                "Type": "Discharge", "DOA": "01/01/2025", "DOD": "02/01/2025",
                "Service Gross Amt": 99999, "Service Final Amount": 90000,
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                "Panel Name": "Panel A", "Credit Due": 0,
            },
            {
                "Type": "OPD", "DOA": "03/01/2025",
                "Service Gross Amt": 500, "Service Final Amount": 400,
            },
            {
                "Type": "OPD", "DOA": "04/01/2025",
                "Service Gross Amt": 300, "Service Final Amount": 200,
            },
        ])
        dataset_id = database.save_hospital_data(
            rows, "Surya Hospital", "opd-kpi-test.xlsx", b"opd-kpi-test"
        )["dataset_id"]

        result = dashboard_service.get_dashboard({
            "datasetId": dataset_id,
            "month": ["January"],
            "period": ["1-10 Days"],
        })

        self.assertEqual(result["kpis"]["opd_gross_amount"], 800)
        self.assertEqual(result["kpis"]["opd_discount"], 200)

    def test_opd_services_aggregates_hospitals_services_and_dimension_charts(self):
        nimms_rows = pd.DataFrame([
            {
                "DOA": "10/01/2025", "Type": "OPD", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 300,
                "Cash Due": 0, "Credit Due": 20, "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "UHID": "U2",
            },
            {
                "DOA": "10/01/2025", "Type": "OPD", "Service Type": "Lab",
                "Service Name": "Blood Test", "Service Final Amount": 100,
                "Cash Due": 0, "Credit Due": 0, "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "UHID": "U2",
            },
        ])
        database.save_hospital_data(
            nimms_rows, "NIMMS Multi Super Speciality Hospital", "nimms-opd-services.xlsx",
            b"nimms-opd-services",
        )

        result = dashboard_service.get_opd_services({
            "hospital": "All Hospitals",
            "startDate": "2025-01-09",
            "endDate": "2025-01-10",
        })

        self.assertEqual(result["kpis"]["opdRevenue"], 650)
        self.assertEqual(result["kpis"]["revenuePerDay"], 325)
        self.assertEqual(result["kpis"]["servicesPerDay"], 1.5)
        self.assertEqual(result["kpis"]["uniquePatients"], 2)
        self.assertEqual(result["kpis"]["serviceCount"], 3)
        self.assertEqual(result["kpis"]["averageRevenuePerPatient"], 325)
        self.assertAlmostEqual(result["kpis"]["averageRevenuePerService"], 650 / 3)
        self.assertEqual(result["dateRange"], {
            "start": "2025-01-09",
            "end": "2026-01-09",
        })
        self.assertNotIn("records", result)
        self.assertNotIn("offlineRecords", result)
        self.assertEqual(result["charts"], {})
        self.assertEqual(
            {
                row["dataset"]["hospital_name"]: row["kpis"]["opdRevenue"]
                for row in result["hospitalKpis"]
            },
            {
                "NIMMS Multi Super Speciality Hospital": 400,
                "Surya Hospital": 250,
            },
        )
        self.assertEqual(
            sum(row["kpis"]["opdRevenue"] for row in result["hospitalKpis"]),
            result["kpis"]["opdRevenue"],
        )
        surya = dashboard_service.get_opd_services({
            "hospital": "Surya Hospital",
            "startDate": "2025-01-09",
            "endDate": "2025-01-10",
        })
        self.assertTrue(surya["charts"]["monthlyRevenue"])
        self.assertEqual(surya["hospitalKpis"], [])

        offline = dashboard_service.get_opd_services({
            "hospital": "All Hospitals",
            "includeRecords": "true",
        })
        offline_records = offline["offlineRecords"]
        self.assertEqual(len(offline_records), 4)
        self.assertEqual(
            len({row["patientId"] for row in offline_records if row["patientId"]}),
            3,
        )
        self.assertTrue(all("UHID" not in row for row in offline_records))

    def test_opd_revenue_uses_service_date_and_includes_all_service_categories(self):
        rows = pd.DataFrame([
            {
                "DOA": "2025-01-30", "Service Date": "2025-02-02",
                "Type": "Service", "Service Type": "Consultation",
                "Service Final Amount": 100, "UHID": "OPD-1",
            },
            {
                "DOA": "2025-02-15", "Service Date": "2025-01-10",
                "Type": "Emergency", "Service Final Amount": 200,
                "UHID": "EMERGENCY-1",
            },
            {
                "DOA": "2025-01-10", "Service Date": "2025-02-12",
                "Type": "Daycare", "Service Final Amount": 300,
                "UHID": "DAYCARE-1",
            },
        ])
        dataset = database.save_hospital_data(
            rows, "Service Date Hospital", "service-date-categories.xlsx",
            b"service-date-categories",
        )

        dashboard = dashboard_service.get_dashboard({
            "datasetId": dataset["dataset_id"],
            "startDate": "2025-02-01",
            "endDate": "2025-02-12",
        })
        self.assertEqual(dashboard["kpis"]["opd_revenue"], 400)
        self.assertEqual(dashboard["recordCount"], 2)
        self.assertEqual(
            dashboard["charts"]["opdDaily"],
            [{"label": "02 Feb", "value": 1}],
        )
        self.assertEqual(
            [row["actual"] for row in dashboard["charts"]["targetProgress"]],
            [100, 400, 400],
        )

        opd_services = dashboard_service.get_opd_services({
            "hospital": "Service Date Hospital",
            "startDate": "2025-02-01",
            "endDate": "2025-02-12",
        })
        self.assertEqual(opd_services["kpis"]["opdRevenue"], 400)
        self.assertEqual(opd_services["recordCount"], 2)
        self.assertEqual(
            {row["label"]: row["value"] for row in opd_services["charts"]["reportTypes"]},
            {"Service": 100, "Daycare": 300},
        )
        january_services = dashboard_service.get_opd_services({
            "hospital": "Service Date Hospital",
            "startDate": "2025-01-10",
            "endDate": "2025-01-10",
        })
        self.assertEqual(january_services["kpis"]["opdRevenue"], 200)
        self.assertEqual(january_services["recordCount"], 1)

        all_services = dashboard_service.get_opd_services({
            "hospital": "All Hospitals",
            "includeRecords": "true",
        })
        category_records = [
            row for row in all_services["offlineRecords"]
            if row["hospital"] == "Service Date Hospital"
        ]
        self.assertEqual(
            {row["type"] for row in category_records},
            {"Service", "Emergency", "Daycare"},
        )
        self.assertEqual(
            {row["date"] for row in category_records},
            {"2025-01-10", "2025-02-02", "2025-02-12"},
        )

        date_options = database.load_comparison_date_data()
        available_dates = set(
            backend.comparison_event_dates(date_options).dt.strftime("%Y-%m-%d")
        )
        self.assertTrue({"2025-01-10", "2025-02-02", "2025-02-12"} <= available_dates)

    def test_opd_services_offline_records_require_all_hospitals_and_dates(self):
        with self.assertRaisesRegex(ValueError, "must include all hospitals and dates"):
            dashboard_service.get_opd_services({
                "hospital": "Surya Hospital",
                "includeRecords": "true",
            })

    def test_opd_services_rejects_incomplete_date_range(self):
        with self.assertRaisesRegex(ValueError, "Both range start and end dates"):
            dashboard_service.get_opd_services({
                "hospital": "All Hospitals",
                "startDate": "2025-01-01",
            })

    def test_opd_services_rejects_dates_outside_available_data(self):
        with self.assertRaisesRegex(ValueError, "within the available OPD data range"):
            dashboard_service.get_opd_services({
                "hospital": "All Hospitals",
                "startDate": "2024-12-31",
                "endDate": "2025-01-31",
            })

    def test_opd_services_keeps_all_rows_but_limits_picker_dates(self):
        today = pd.Timestamp.today().normalize()
        valid_date = (today - pd.Timedelta(days=10)).strftime("%Y-%m-%d")
        old_date = "1900-03-23"
        future_date = (today + pd.Timedelta(days=800)).strftime("%Y-%m-%d")
        database.save_hospital_data(
            pd.DataFrame([
                {
                    "DOA": old_date, "Type": "OPD",
                    "Service Final Amount": 1000, "UHID": "OLD",
                },
                {
                    "DOA": valid_date, "Type": "OPD",
                    "Service Final Amount": 100, "UHID": "VALID",
                },
                {
                    "DOA": future_date, "Type": "OPD",
                    "Service Final Amount": 999999, "UHID": "FUTURE",
                },
                {
                    "Type": "OPD",
                    "Service Final Amount": 50, "UHID": "UNDATED",
                },
            ]),
            "NIMMS Multi Super Speciality Hospital",
            "nimms-opd-invalid-dates.xlsx",
            b"nimms-opd-invalid-dates",
        )

        result = dashboard_service.get_opd_services({
            "hospital": "NIMMS Multi Super Speciality Hospital",
        })

        self.assertEqual(result["dateRange"], {
            "start": valid_date,
            "end": valid_date,
        })
        self.assertEqual(result["recordCount"], 4)
        self.assertEqual(result["kpis"]["opdRevenue"], 1001149)

        filtered = dashboard_service.get_opd_services({
            "hospital": "NIMMS Multi Super Speciality Hospital",
            "startDate": valid_date,
            "endDate": valid_date,
        })
        self.assertEqual(filtered["recordCount"], 1)
        self.assertEqual(filtered["kpis"]["opdRevenue"], 100)

        offline = dashboard_service.get_opd_services({
            "hospital": "All Hospitals",
            "includeRecords": "true",
        })
        records_by_amount = {
            row["amount"]: row["date"]
            for row in offline["offlineRecords"]
            if row["hospital"] == "NIMMS Multi Super Speciality Hospital"
        }
        self.assertEqual(len(records_by_amount), 4)
        self.assertEqual(records_by_amount[1000], old_date)
        self.assertEqual(records_by_amount[100], valid_date)
        self.assertEqual(records_by_amount[999999], future_date)
        self.assertEqual(records_by_amount[50], "")

    def test_overview_target_chart_scales_with_year_month_and_period_filters(self):
        monthly_target = backend.monthly_revenue_target("Surya Hospital")
        annual = dashboard_service._dashboard_target_by_period(
            monthly_target,
            pd.Timestamp("2025-01-01"),
            pd.Timestamp("2025-12-31"),
            [],
            [],
        )
        self.assertAlmostEqual(
            sum(annual.values()), monthly_target * 12, places=5
        )
        partial_year = dashboard_service._dashboard_target_by_period(
            monthly_target,
            pd.Timestamp("2025-01-01"),
            pd.Timestamp("2025-08-31"),
            [],
            [],
        )
        self.assertAlmostEqual(
            sum(partial_year.values()), monthly_target * 12, places=5
        )

        monthly = dashboard_service._dashboard_target_by_period(
            monthly_target,
            pd.Timestamp("2025-01-01"),
            pd.Timestamp("2025-12-31"),
            ["January"],
            [],
        )
        self.assertAlmostEqual(sum(monthly.values()), monthly_target, places=5)

        period = dashboard_service._dashboard_target_by_period(
            monthly_target,
            pd.Timestamp("2025-01-01"),
            pd.Timestamp("2025-12-31"),
            ["January"],
            ["1-10 Days"],
        )
        self.assertAlmostEqual(
            sum(period.values()), monthly_target * 10 / 31, places=5
        )
        self.assertAlmostEqual(
            period["1-10 Days"], monthly_target * 10 / 31, places=5
        )
        self.assertEqual(period["11-20 Days"], 0)
        self.assertEqual(period["21-31 Days"], 0)

    def test_full_range_target_uses_hospital_monthly_target_and_plausible_dates(self):
        old_rows = self.rows_2025.iloc[[0]].copy()
        old_rows["DOA"] = "1900-01-01"
        old_rows["DOD"] = "1900-01-01"
        old_rows["UHID"] = "LEGACY-OUTLIER"

        for hospital, monthly_target in (
            ("Surya Hospital", 50_000_000),
            ("NIMMS Multi Super Speciality Hospital", 25_500_000),
            ("Vedansh Hospital", 5_000_000),
        ):
            if hospital != "Surya Hospital":
                database.save_hospital_data(
                    self.rows_2025, hospital, "nimms-2025-target.xlsx",
                    b"nimms-2025-target",
                )
                database.save_hospital_data(
                    self.rows_2026, hospital, "nimms-2026-target.xlsx",
                    b"nimms-2026-target",
                )
            database.save_hospital_data(
                old_rows, hospital, f"{hospital}-legacy-target.xlsx",
                f"{hospital}-legacy-target".encode(),
            )

            with self.subTest(hospital=hospital):
                result = dashboard_service.get_dashboard({"hospital": hospital})
                self.assertAlmostEqual(
                    result["charts"]["totals"]["targetProgress"]["target"],
                    monthly_target * 24,
                    delta=0.01,
                )
                self.assertEqual(
                    result["charts"]["totals"]["targetProgress"]["monthlyTarget"],
                    monthly_target,
                )
                self.assertEqual(
                    result["dateRange"]["start"],
                    "2025-01-08",
                )
                self.assertEqual(
                    result["dateRange"]["end"],
                    "2026-01-09",
                )

        all_hospitals = dashboard_service.get_dashboard({
            "hospital": "All Hospitals",
        })
        self.assertEqual(
            all_hospitals["charts"]["totals"]["targetProgress"]["monthlyTarget"],
            85_500_000,
        )

    def test_monthly_revenue_targets_are_fixed_per_hospital(self):
        self.assertEqual(
            backend.monthly_revenue_target("NIMMS Multi Super Speciality Hospital"), 25_500_000
        )
        self.assertEqual(
            backend.monthly_revenue_target("Surya Hospital"), 50_000_000
        )
        self.assertEqual(
            backend.monthly_revenue_target("Vedansh Hospital"), 5_000_000
        )
        self.assertEqual(
            backend.monthly_revenue_target("NIMMS Dadri"), 5_000_000
        )
        self.assertEqual(
            backend.monthly_revenue_target("All Hospitals"), 85_500_000
        )

    def test_nimms_dadri_dashboard_uses_fifty_lakh_monthly_target(self):
        database.save_hospital_data(pd.DataFrame([
            {
                "DOA": "2026-04-01", "DOD": None, "Type": "Admission",
                "UHID": "DADRI-1",
            },
            {
                "DOA": "2026-04-01", "DOD": "2026-04-30", "Type": "Discharge",
                "UHID": "DADRI-1", "Service Final Amount": 1000, "Bed Days": 29,
            },
        ]), "NIMMS Dadri", "dadri-april.xlsx", b"dadri-april")

        result = dashboard_service.get_dashboard({
            "hospital": "NIMMS Dadri",
            "startDate": "2026-04-01",
            "endDate": "2026-04-30",
        })

        self.assertEqual(result["kpis"]["target"], 5_000_000)
        self.assertEqual(
            result["charts"]["totals"]["targetProgress"]["monthlyTarget"],
            5_000_000,
        )
        self.assertAlmostEqual(
            result["charts"]["totals"]["targetProgress"]["target"],
            5_000_000,
        )

    def test_three_year_nimms_full_range_target_uses_three_calendar_years(self):
        for year in (2024, 2025, 2026):
            rows = self.rows_2025.copy()
            rows["DOA"] = rows["DOA"].str.replace("2025", str(year))
            rows["DOD"] = rows["DOD"].fillna("").str.replace("2025", str(year))
            database.save_hospital_data(
                rows,
                "NIMMS Multi Super Speciality Hospital",
                f"nimms-{year}.xlsx",
                f"nimms-{year}".encode(),
            )

        result = dashboard_service.get_dashboard({
            "hospital": "NIMMS Multi Super Speciality Hospital",
        })
        target = result["charts"]["totals"]["targetProgress"]

        self.assertEqual(result["dateRange"]["start"], "2024-01-08")
        self.assertEqual(result["dateRange"]["end"], "2026-01-09")
        self.assertEqual(target["monthlyTarget"], 25_500_000)
        self.assertAlmostEqual(target["target"], 25_500_000 * 36, delta=0.01)

    @patch("comparison.prediction_service.get_prediction", return_value={"hasData": False, "message": "No data"})
    def test_interactive_export_is_self_contained_and_omits_patient_ids(self, get_prediction):
        html = dashboard_service.export_interactive_html()
        text = html.decode("utf-8")
        self.assertIn("Self-contained interactive report", text)
        self.assertIn("function offlineComparison", text)
        self.assertIn("function offlineComparisonCountTrend", text)
        self.assertIn("function offlineAdmissionEvents(rows)", text)
        self.assertIn("offlineFilteredAdmissionEvents(", text)
        self.assertIn("const firstAdmissions = offlineAdmissionEvents(first)", text)
        self.assertIn("const secondAdmissions = offlineAdmissionEvents(second)", text)
        self.assertIn("function offlineRoomCategoryDashboard", text)
        self.assertIn("function offlineDashboardHospitalKpis(query)", text)
        self.assertIn('pathname === "/api/room-category-dashboard"', text)
        self.assertIn('pathname === "/api/dashboard/hospital-kpis"', text)
        self.assertIn("window.__OFFLINE_REPORT__ === true", text)
        self.assertIn('"Last Months": "Total revenue trend by month"', text)
        self.assertIn('pathname === "/api/prediction"', text)
        self.assertIn("function loadPrediction()", text)
        self.assertIn(".comparison-prediction-only", text)
        self.assertIn("window.__PREDICTION_REPORT_DATA__ = data", text)
        self.assertIn('url.pathname.replace(/^\\/[A-Za-z]:/, "")', text)
        self.assertIn('id="print-context"', text)
        self.assertIn('src="data:image/png;base64,', text)
        self.assertIn('window.addEventListener("beforeprint", updatePrintContext)', text)
        self.assertIn(".comparison-controls .comparison-filter-grid", text)
        print_styles = text.split("@media print {", 1)[1].split("\n}", 1)[0]
        self.assertIn("grid-template-columns: repeat(2, minmax(0, 1fr));", print_styles)
        self.assertIn("break-inside: avoid", print_styles)
        self.assertNotIn("break-after: page", print_styles)
        self.assertIn(
            ".comparison-compact-chart .comparison-chart-amount { display: none; }",
            text,
        )
        self.assertNotIn("Total revenue: ", text)
        self.assertNotIn('label: "Monthly target"', text)
        self.assertNotIn('label: "Target for this range"', text)
        self.assertIn("<style>", text)
        self.assertNotIn('/assets/dashboard.js', text)
        self.assertNotIn('/assets/dashboard.css', text)
        self.assertNotIn('/assets/prediction.js', text)
        self.assertNotIn('/assets/prediction.css', text)
        match = re.search(r'window\.__OFFLINE_BUNDLE__="([A-Za-z0-9+/=]+)"', text)
        self.assertIsNotNone(match)
        bundle = json.loads(zlib.decompress(base64.b64decode(match.group(1))))
        self.assertEqual(len(bundle["datasets"]), 2)
        self.assertEqual(len(bundle["rows"]), 4)
        self.assertEqual(len(bundle["rows"][0]), 23)
        self.assertIsNone(bundle["rows"][0][17])
        self.assertIsNone(bundle["rows"][0][18])
        self.assertEqual(bundle["rows"][0][19], "False")
        self.assertEqual(bundle["rows"][0][20], "")
        self.assertEqual(bundle["rows"][0][21], "")
        self.assertRegex(bundle["rows"][0][22], r"^[0-9a-f]{32}$")
        self.assertNotIn("U1", json.dumps(bundle))
        self.assertEqual(len(bundle["predictions"]), 6)
        self.assertIn('["Surya Hospital","12"]', bundle["predictions"])
        self.assertEqual(get_prediction.call_count, 1)

    def test_offline_prediction_horizon_variants_match_live_predictions(self):
        from comparison import prediction_service

        for mode, month, period, full_horizon, shorter_horizon in (
            ("Year", None, None, 12, 3),
            ("Month", "January", None, 3, 1),
            ("Period", None, "1-10 Days", 12, 6),
        ):
            with self.subTest(mode=mode):
                full_filters = {
                    "predictBy": mode,
                    "horizon": str(full_horizon),
                }
                short_filters = {
                    "predictBy": mode,
                    "horizon": str(shorter_horizon),
                }
                if month:
                    full_filters["month"] = short_filters["month"] = month
                if period:
                    full_filters["period"] = short_filters["period"] = period
                full = prediction_service.get_prediction({
                    "hospital": "Surya Hospital",
                    "filters": full_filters,
                })
                actual_short = prediction_service.get_prediction({
                    "hospital": "Surya Hospital",
                    "filters": short_filters,
                })
                self.assertEqual(
                    dashboard_service._prediction_horizon_variant(full, shorter_horizon),
                    actual_short,
                )

    def test_prediction_uses_selected_hospital_and_supports_one_year_horizon(self):
        from comparison import prediction_service

        other_hospital = pd.DataFrame([{
            "DOA": "05/01/2024", "DOD": "08/01/2024", "Month": "January",
            "Dept. Name": "Other Hospital", "Doctor Name": "Dr Other",
            "Panel Name": "Other Panel", "Type": "Discharge",
            "Service Type": "Consultation", "Service Name": "Consultation",
            "Service Final Amount": 999999, "Cash Due": 0, "Credit Due": 0,
            "Bed Days": 1, "UHID": "OTHER",
        }])
        database.save_hospital_data(
            other_hospital, "NIMMS Multi Super Speciality Hospital", "nimms-2024.xlsx", b"nimms-2024"
        )

        result = prediction_service.get_prediction({
            "hospital": "Surya Hospital",
            "filters": {"horizon": "12"},
        })

        self.assertTrue(result["hasData"])
        self.assertEqual(result["hospital"], "Surya Hospital")
        self.assertEqual(result["horizon"], 12)
        self.assertEqual(result["unit"], "months")
        self.assertEqual(result["dataRange"], ["2025-01-08", "2026-01-09"])
        revenue = next(metric for metric in result["metrics"] if metric["key"] == "revenue")
        self.assertEqual(sum(row["forecast"] is not None for row in revenue["rows"]), 12)
        for dimension, expected_name in (
            ("departments", "Surgery"),
            ("doctors", "Dr B"),
            ("panels", "Panel B"),
        ):
            services = result["breakdown"][dimension]["services"]
            self.assertEqual([row["name"] for row in services], [expected_name])
            self.assertEqual(services[0]["previous"], 1)
            self.assertEqual(
                sum(row["previous"] for row in services),
                len(backend.opd_service_records(self.rows_2026)),
            )
        with self.assertRaisesRegex(ValueError, "between 1 and 12"):
            prediction_service.get_prediction({
                "hospital": "Surya Hospital",
                "filters": {"horizon": "24"},
            })
        self.assertNotIn(999999, [row["actual"] for row in revenue["rows"]])

    def test_prediction_ignores_future_dated_records_when_finding_running_month(self):
        from comparison import prediction_service

        dates = list(pd.date_range("2025-01-01", "2026-10-01", freq="MS"))
        dates.extend([pd.Timestamp("2026-11-13"), pd.Timestamp("2029-12-29")])
        rows = [{
            "DOA": date, "DOD": date, "Month": date.strftime("%B"),
            "Dept. Name": "Medicine", "Doctor Name": "Dr A",
            "Panel Name": "Panel A", "Type": "Discharge",
            "Service Type": "Consultation", "Service Name": "Consultation",
            "Service Final Amount": 999999 if date.year == 2029 else 1000,
            "Cash Due": 0, "Credit Due": 100, "Bed Days": 1,
            "UHID": f"U{index}",
        } for index, date in enumerate(dates)]
        database.save_hospital_data(
            pd.DataFrame(rows), "NIMMS Multi Super Speciality Hospital", "nimms-future-date.xlsx", b"future-date"
        )

        with patch(
            "comparison.prediction_service._today",
            return_value=pd.Timestamp("2026-11-13"),
        ):
            result = prediction_service.get_prediction({
                "hospital": "NIMMS Multi Super Speciality Hospital",
                "filters": {"horizon": "6"},
            })

        revenue = next(metric for metric in result["metrics"] if metric["key"] == "revenue")
        november = next(row for row in revenue["rows"] if row["label"] == "Nov 2026")
        self.assertEqual(result["dataRange"], ["2025-01-01", "2026-11-13"])
        self.assertEqual(revenue["summary"]["nextLabel"], "Nov 2026")
        self.assertTrue(november["partial"])
        self.assertIsNotNone(november["forecast"])
        self.assertNotIn("Dec 2029", [row["label"] for row in revenue["rows"]])

    def test_revenue_insights_match_dashboard_summary_fields(self):
        rows = pd.DataFrame([
            {
                "Type": "Discharge", "DOA": "01/01/2025", "DOD": "02/01/2025",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A", "Panel Name": "Panel A",
                "Service Amount": 1200, "Service Final Amount": 1000,
                "Credit Due": 200,
            },
            {
                "Type": "OPD", "DOA": "03/01/2025", "DOD": None,
                "Dept. Name": "Medicine", "Doctor Name": "Dr A", "Panel Name": "Panel A",
                "Service Amount": 500, "Service Final Amount": 400,
                "Credit Due": 0,
            },
        ])
        result = backend.insights(
            rows, monthly_target=3100, currency_unit="rupees",
        )
        insights_by_label = {item["label"]: item["value"] for item in result["items"]}

        self.assertEqual(len(result["items"]), 10)
        self.assertEqual(insights_by_label["Days daily target was met"], "2 of 2 days")
        self.assertEqual(insights_by_label["Revenue from IPD vs OPD"], "IPD 71% · OPD 29%")
        self.assertEqual(
            insights_by_label["Top earning department"],
            "Medicine · ₹1,000 (100% of IPD revenue)",
        )
        self.assertEqual(
            insights_by_label["Credit due pending"],
            "₹200 (17% of IPD billing)",
        )
        self.assertEqual(
            insights_by_label["OPD, emergency & daycare gross amount"],
            "₹500",
        )
        self.assertEqual(
            insights_by_label["OPD, emergency & daycare final amount"],
            "₹400 (80% of gross)",
        )
        self.assertEqual(
            insights_by_label["OPD, emergency & daycare discount / concession"],
            "₹100 (20% of gross)",
        )

    def test_revenue_insights_read_gross_amount_aliases(self):
        for gross_column in ("Service Gross Amt", "Service Gross Amount"):
            with self.subTest(gross_column=gross_column):
                rows = pd.DataFrame([
                    {
                        "Type": "Discharge", "DOA": "01/01/2025",
                        "DOD": "02/01/2025", "Doctor Name": "Dr A",
                        "Dept. Name": "Medicine", "Panel Name": "Panel A",
                        gross_column: 1200, "Service Final Amount": 1000,
                        "Credit Due": 200,
                    },
                    {
                        "Type": "OPD", "DOA": "03/01/2025",
                        gross_column: 500, "Service Final Amount": 400,
                    },
                    {
                        "Type": "OPD", "DOA": "04/01/2025",
                        gross_column: 300, "Service Final Amount": 200,
                    },
                ])
                insights_by_label = {
                    item["label"]: item["value"]
                    for item in backend.insights(rows, currency_unit="rupees")["items"]
                }

                self.assertEqual(
                    insights_by_label["Credit due pending"],
                    "₹200 (17% of IPD billing)",
                )
                self.assertEqual(
                    insights_by_label["OPD, emergency & daycare gross amount"],
                    "₹800",
                )
                self.assertEqual(
                    insights_by_label["OPD, emergency & daycare final amount"],
                    "₹600 (75% of gross)",
                )
                self.assertEqual(
                    insights_by_label["OPD, emergency & daycare discount / concession"],
                    "₹200 (25% of gross)",
                )

    def test_comparison_returns_period_kpis_and_department_rows(self):
        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year",
                "year1": "2024",
                "year2": "2025",
                "month": "All Months",
            },
        })
        self.assertEqual(result["labels"], ["2024-25", "2025-26"])
        self.assertEqual(result["recordCounts"], [2, 2])
        revenue = next(metric for metric in result["metrics"] if metric["label"] == "Revenue")
        self.assertEqual((revenue["first"], revenue["second"]), (1250, 2500))
        self.assertEqual(len(result["metrics"]), 13)
        ipd_revenue = next(metric for metric in result["metrics"] if metric["label"] == "IPD revenue")
        opd_revenue = next(metric for metric in result["metrics"] if metric["label"] == "OPD revenue")
        target = next(metric for metric in result["metrics"] if metric["label"] == "Revenue target")
        achievement = next(metric for metric in result["metrics"] if metric["label"] == "Target achievement")
        self.assertEqual((ipd_revenue["first"], ipd_revenue["second"]), (1000, 2000))
        self.assertEqual((opd_revenue["first"], opd_revenue["second"]), (250, 500))
        self.assertEqual((revenue["first"], revenue["second"]), (
            ipd_revenue["first"] + opd_revenue["first"],
            ipd_revenue["second"] + opd_revenue["second"],
        ))
        annual_target = backend.DEFAULT_TARGET * 12
        self.assertEqual(target["first"], annual_target)
        self.assertEqual(target["second"], annual_target)
        self.assertAlmostEqual(achievement["first"], 1250 / annual_target * 100)
        self.assertAlmostEqual(achievement["second"], 2500 / annual_target * 100)
        self.assertEqual(result["summary"]["periodDays"], [365, 365])
        self.assertEqual(result["summary"]["totalRevenue"], [1250, 2500])
        self.assertEqual(result["summary"]["ipdRevenue"], [1000, 2000])

    def test_tpa_panel_comparison_includes_original_panel_details(self):
        source_rows = pd.DataFrame([
            {
                "DOA": "05/01/2025", "DOD": "08/01/2025", "Month": "January",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                "Panel Name": "TPA", "Source Panel Name": "Bajaj Allianz",
                "Type": "Discharge", "Service Final Amount": 1200,
                "Settlement Amount Received": 900, "Cash Due": 50,
                "Credit Due": 250, "Bed Days": 3, "UHID": "TPA-2025",
            },
            {
                "DOA": "05/01/2026", "DOD": "08/01/2026", "Month": "January",
                "Dept. Name": "Surgery", "Doctor Name": "Dr B",
                "Panel Name": "TPA", "Source Panel Name": "United India",
                "Type": "Discharge", "Service Final Amount": 2400,
                "Settlement Amount Received": 1800, "Cash Due": 100,
                "Credit Due": 500, "Bed Days": 3, "UHID": "TPA-2026",
            },
            {
                "DOA": "05/01/2025", "DOD": "08/01/2025", "Month": "January",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                "Panel Name": "Ayushman", "Source Panel Name": "Ayushman Bharat",
                "Type": "Discharge", "Service Final Amount": 600,
                "Settlement Amount Received": 500, "Cash Due": 0,
                "Credit Due": 100, "Bed Days": 3, "UHID": "AYUSH-2025",
            },
            {
                "DOA": "05/01/2025", "DOD": "08/01/2025", "Month": "January",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                "Panel Name": "Ayushman", "Source Panel Name": "Ayushman State Scheme",
                "Type": "Discharge", "Service Final Amount": 400,
                "Settlement Amount Received": 350, "Cash Due": 0,
                "Credit Due": 50, "Bed Days": 3, "UHID": "AYUSH-2025-2",
            },
            {
                "DOA": "06/01/2025", "DOD": None, "Month": "January",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                "Panel Name": "TPA", "Source Panel Name": "Bajaj Allianz",
                "Type": "Admission", "Service Final Amount": 0,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 0,
                "UHID": "TPA-ADMISSION-2025",
            },
            {
                "DOA": "07/01/2025", "DOD": "07/01/2025", "Month": "January",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                "Panel Name": "TPA", "Source Panel Name": "Bajaj Allianz",
                "Type": "OPD", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 300,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 0,
                "UHID": "TPA-CONSULTATION-2025",
            },
            {
                "DOA": "07/01/2026", "DOD": "07/01/2026", "Month": "January",
                "Dept. Name": "Surgery", "Doctor Name": "Dr B",
                "Panel Name": "TPA", "Source Panel Name": "United India",
                "Type": "OPD", "Service Type": "Laboratory",
                "Service Name": "Blood Test", "Service Final Amount": 400,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 0,
                "UHID": "TPA-SERVICE-2026",
            },
        ])
        database.save_hospital_data(
            source_rows, "Surya Hospital", "tpa-panel-details.xlsx",
            b"tpa-panel-details",
        )

        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year", "year1": "2024", "year2": "2025",
                "month": "All Months",
            },
        })

        tpa = next(
            row for row in result["moverData"]["ipdRevenue"]["panels"]
            if row["name"] == "TPA"
        )
        self.assertEqual(
            [detail["name"] for detail in tpa["details"]],
            ["Bajaj Allianz", "United India"],
        )
        self.assertEqual(
            [detail["values"][0]["IPD revenue"] for detail in tpa["details"]],
            [1200, 0],
        )
        self.assertEqual(
            [detail["values"][1]["IPD revenue"] for detail in tpa["details"]],
            [0, 2400],
        )
        bajaj = next(
            detail for detail in tpa["details"]
            if detail["name"] == "Bajaj Allianz"
        )
        united = next(
            detail for detail in tpa["details"]
            if detail["name"] == "United India"
        )
        self.assertEqual(bajaj["values"][0]["IPD admissions"], 1)
        self.assertEqual(bajaj["values"][0]["IPD discharges"], 1)
        self.assertEqual(bajaj["values"][0]["OPD consultations"], 1)
        self.assertEqual(bajaj["values"][0]["Total revenue"], 1500)
        self.assertEqual(united["values"][1]["OPD services"], 1)
        self.assertEqual(united["values"][1]["Total revenue"], 2800)
        for metric in (
            "ipdAdmissions", "ipdDischarges", "opdConsultations",
            "opdServices", "totalRevenue",
        ):
            with self.subTest(metric=metric):
                category = next(
                    row for row in result["moverData"][metric]["panels"]
                    if row["name"] == "TPA"
                )
                self.assertEqual(
                    [detail["name"] for detail in category["details"]],
                    ["Bajaj Allianz", "United India"],
                )
        ayushman = next(
            row for row in result["moverData"]["ipdRevenue"]["panels"]
            if row["name"] == "Ayushman"
        )
        self.assertEqual(
            [detail["name"] for detail in ayushman["details"]],
            ["Ayushman Bharat", "Ayushman State Scheme"],
        )
        database.save_hospital_data(
            pd.DataFrame([{
                "DOA": "05/01/2025", "DOD": "08/01/2025",
                "Panel Name": "TPA", "Source Panel Name": "NIMMS Insurance",
                "Type": "Discharge", "Service Final Amount": 3000,
                "Cash Due": 0, "Credit Due": 100, "Bed Days": 3,
                "UHID": "NIMMS-TPA-2025",
            }]),
            "NIMMS Multi Super Speciality Hospital",
            "nimms-tpa-panel-details.xlsx",
            b"nimms-tpa-panel-details",
        )
        database.save_hospital_data(
            pd.DataFrame([{
                "DOA": "05/01/2025", "DOD": "08/01/2025",
                "Panel Name": "CGHS", "Source Panel Name": "CGHS Wellness Centre",
                "Type": "Discharge", "Service Final Amount": 700,
                "Cash Due": 0, "Credit Due": 25, "Bed Days": 3,
                "UHID": "NIMMS-CGHS-2025",
            }]),
            "NIMMS Multi Super Speciality Hospital",
            "nimms-cghs-panel-details.xlsx",
            b"nimms-cghs-panel-details",
        )

        all_hospitals = dashboard_service.get_comparison({
            "hospital": "All Hospitals",
            "filters": {
                "compareBy": "Year", "year1": "2024",
                "month": "All Months",
            },
        })
        all_hospitals_tpa = next(
            row for row in all_hospitals["moverData"]["ipdRevenue"]["panels"]
            if row["name"] == "TPA"
        )
        self.assertEqual(
            [detail["name"] for detail in all_hospitals_tpa["details"]],
            ["Bajaj Allianz", "NIMMS Insurance"],
        )
        self.assertEqual(
            all_hospitals_tpa["details"][0]["values"][1]["IPD revenue"],
            1200,
        )
        self.assertEqual(
            all_hospitals_tpa["details"][1]["values"][0]["IPD revenue"],
            3000,
        )
        for metric in (
            "ipdAdmissions", "ipdDischarges", "opdConsultations",
            "opdServices", "totalRevenue",
        ):
            with self.subTest(all_hospitals_metric=metric):
                category = next(
                    row for row in all_hospitals["moverData"][metric]["panels"]
                    if row["name"] == "TPA"
                )
                self.assertEqual(
                    [detail["name"] for detail in category["details"]],
                    ["Bajaj Allianz", "NIMMS Insurance"],
                )
        all_hospitals_ayushman = next(
            row for row in all_hospitals["moverData"]["ipdRevenue"]["panels"]
            if row["name"] == "Ayushman"
        )
        self.assertEqual(
            [detail["name"] for detail in all_hospitals_ayushman["details"]],
            ["Ayushman Bharat", "Ayushman State Scheme"],
        )
        all_hospitals_cghs = next(
            row for row in all_hospitals["moverData"]["ipdRevenue"]["panels"]
            if row["name"] == "CGHS"
        )
        self.assertEqual(
            [detail["name"] for detail in all_hospitals_cghs["details"]],
            ["CGHS Wellness Centre"],
        )

    def test_tpa_comparison_recovers_source_panels_from_saved_raw_reports(self):
        legacy_rows = pd.DataFrame([
            {
                "DOA": "05/01/2025", "DOD": "08/01/2025",
                "Panel Name": "TPA", "Type": "Discharge",
                "Service Final Amount": 1000, "Cash Due": 50,
                "Credit Due": 250, "UHID": "LEGACY-2025",
            },
            {
                "DOA": "05/01/2026", "DOD": "08/01/2026",
                "Panel Name": "TPA", "Type": "Discharge",
                "Service Final Amount": 2000, "Cash Due": 100,
                "Credit Due": 500, "UHID": "LEGACY-2026",
            },
        ])
        database.save_hospital_data(
            legacy_rows, "Surya Hospital", "legacy-tpa-data.xlsx",
            b"legacy-tpa-data",
        )
        raw_report = (
            b"File Id,UHID,Patient Name,Doctor Name,Dept. Name,Panel Name,"
            b"DOA,DOD,Service Gross Amt,Service Final Amt,Cash Due,Credit Due\n"
            b"R1,U1,Patient One,Dr A,Medicine,Bajaj Allianz,"
            b"2025-01-05,2025-01-08,1200,1000,50,250\n"
            b"R2,U2,Patient Two,Dr B,Surgery,United India,"
            b"2026-01-05,2026-01-08,2400,2000,100,500\n"
        )

        with patch.object(
            database,
            "load_report_uploads",
            return_value=[{
                "file_name": "Discharge_legacy.csv",
                "file_bytes": raw_report,
            }],
        ):
            result = dashboard_service.get_comparison({
                "hospital": "Surya Hospital",
                "filters": {
                    "compareBy": "Year", "year1": "2024", "year2": "2025",
                    "month": "All Months",
                },
            })

        tpa = next(
            row for row in result["moverData"]["ipdRevenue"]["panels"]
            if row["name"] == "TPA"
        )
        self.assertEqual(
            [detail["name"] for detail in tpa["details"]],
            ["Bajaj Allianz", "United India"],
        )

    def test_month_comparison_accepts_multiple_selected_months(self):
        extra_rows = pd.DataFrame([
            {
                "DOA": "15/03/2025", "DOD": "15/03/2025",
                "Month": "March", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Panel Name": "Panel A",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 500,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 1, "UHID": "U5",
            },
            {
                "DOA": "15/02/2026", "DOD": "15/02/2026",
                "Month": "February", "Dept. Name": "Surgery",
                "Doctor Name": "Dr B", "Panel Name": "Panel B",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 700,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 1, "UHID": "U6",
            },
        ])
        database.save_hospital_data(
            extra_rows, "Surya Hospital", "multi-month-comparison.xlsx",
            b"multi-month-comparison",
        )
        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Month",
                "year1": "2024",
                "months1": "January,March",
                "year2": "2025",
                "months2": "January,February",
            },
        })
        self.assertTrue(result["hasData"])
        self.assertEqual(result["labels"], [
            "January, March · 2024-25",
            "January, February · 2025-26",
        ])
        revenue = next(metric for metric in result["metrics"] if metric["label"] == "Revenue")
        self.assertEqual((revenue["first"], revenue["second"]), (1750, 3200))

    def test_month_comparison_compares_months_within_one_financial_year(self):
        extra_rows = pd.DataFrame([{
            "DOA": "15/03/2025", "DOD": "15/03/2025",
            "Month": "March", "Dept. Name": "Medicine",
            "Doctor Name": "Dr A", "Panel Name": "Panel A",
            "Type": "Discharge", "Service Type": "Consultation",
            "Service Name": "Consultation", "Service Final Amount": 500,
            "Cash Due": 0, "Credit Due": 0, "Bed Days": 1, "UHID": "U11",
        }])
        database.save_hospital_data(
            extra_rows, "Surya Hospital", "same-year-month-comparison.xlsx",
            b"same-year-month-comparison",
        )

        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Month",
                "years": "2024",
                "months": "January,March",
            },
        })

        self.assertTrue(result["hasData"])
        self.assertEqual(result["labels"], [
            "January · 2024-25",
            "March · 2024-25",
        ])
        self.assertEqual(result["recordCounts"], [2, 1])
        revenue = next(
            metric for metric in result["metrics"]
            if metric["label"] == "Revenue"
        )
        self.assertEqual(revenue["values"], [1250, 500])

    def test_single_financial_year_month_comparison_allows_more_than_four_months(self):
        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Month",
                "years": "2024",
                "months": "January,February,March,April,May",
            },
        })

        self.assertTrue(result["hasData"])
        self.assertEqual(len(result["labels"]), 5)
        revenue = next(
            metric for metric in result["metrics"]
            if metric["label"] == "Revenue"
        )
        self.assertEqual(revenue["values"], [0, 0, 1250, 0, 0])

    def test_single_hospital_all_years_month_comparison_returns_data(self):
        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Month",
                "years": "2022,2023,2024,2025,2026",
                "months": (
                    "January,February,March,April,May,June,"
                    "July,August,September,October,November,December"
                ),
            },
        })

        self.assertTrue(result["hasData"])
        self.assertEqual(result["labels"], [
            "2022-23", "2023-24", "2024-25", "2025-26", "2026-27",
        ])
        revenue = next(
            metric for metric in result["metrics"]
            if metric["label"] == "Revenue"
        )
        self.assertEqual(revenue["values"], [0, 0, 1250, 2500, 0])

    def test_month_comparison_compares_shared_months_across_all_selected_years(self):
        extra_rows = pd.DataFrame([
            {
                "DOA": "15/01/2023", "DOD": "15/01/2023",
                "Month": "January", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Panel Name": "Panel A",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 400,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 1, "UHID": "U10",
            },
            {
                "DOA": "15/01/2024", "DOD": "15/01/2024",
                "Month": "January", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Panel Name": "Panel A",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 800,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 1, "UHID": "U7",
            },
            {
                "DOA": "15/03/2025", "DOD": "15/03/2025",
                "Month": "March", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Panel Name": "Panel A",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 500,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 1, "UHID": "U8",
            },
            {
                "DOA": "15/01/2025", "DOD": "15/01/2025",
                "Month": "January", "Dept. Name": "Medicine",
                "Doctor Name": "Dr A", "Panel Name": "Panel A",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 600,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 1, "UHID": "U12",
            },
            {
                "DOA": "15/03/2026", "DOD": "15/03/2026",
                "Month": "March", "Dept. Name": "Surgery",
                "Doctor Name": "Dr B", "Panel Name": "Panel B",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 700,
                "Cash Due": 0, "Credit Due": 0, "Bed Days": 1, "UHID": "U9",
            },
        ])
        database.save_hospital_data(
            extra_rows, "Surya Hospital", "three-year-month-comparison.xlsx",
            b"three-year-month-comparison",
        )
        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Month",
                "years": "2022,2023,2024,2025",
                "months": "January,March",
            },
        })

        self.assertTrue(result["hasData"])
        self.assertEqual(result["labels"], [
            "2022-23", "2023-24", "2024-25", "2025-26",
        ])
        revenue = next(metric for metric in result["metrics"] if metric["label"] == "Revenue")
        self.assertEqual(revenue["values"], [400, 800, 2350, 3200])
        discharge_day_15 = next(
            row for row in result["trends"]["discharges"]["rows"]
            if row["label"] == "15"
        )
        self.assertEqual(
            [discharge_day_15[key] for key in ("first", "second", "third", "period4")],
            [1, 1, 2, 1],
        )
        revenue_day_15 = next(
            row for row in result["trends"]["revenue"]["rows"]
            if row["label"] == "15"
        )
        self.assertEqual(
            [revenue_day_15[key] for key in ("first", "second", "third", "period4")],
            [400, 800, 1100, 700],
        )
        self.assertEqual(len(result["trends"]["discharges"]["rows"]), 31)

    def test_comparison_summary_uses_selected_date_ranges(self):
        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "From-To",
                "start1": "2025-01-05",
                "end1": "2025-01-08",
                "start2": "2026-01-05",
                "end2": "2026-01-08",
            },
        })

        revenue = next(
            metric for metric in result["metrics"]
            if metric["label"] == "Revenue"
        )
        self.assertEqual([revenue["first"], revenue["second"]], [1000, 2000])
        self.assertEqual(result["summary"]["totalRevenue"], [1000, 2000])
        self.assertEqual(result["summary"]["periodDays"], [4, 4])
        self.assertEqual(
            [value / days for value, days in zip(
                result["summary"]["totalRevenue"],
                result["summary"]["periodDays"],
            )],
            [250, 500],
        )

    def test_all_hospitals_summary_uses_values_for_selected_hospitals(self):
        nimms_rows = self.rows_2025.copy()
        nimms_rows["Service Final Amount"] *= 2
        nimms_rows["Credit Due"] *= 2
        database.save_hospital_data(
            nimms_rows, "NIMMS Multi Super Speciality Hospital", "nimms-2025.xlsx", b"nimms-2025"
        )

        result = dashboard_service.get_comparison({
            "hospital": "All Hospitals",
            "filters": {
                "compareBy": "Year",
                "year1": "2024",
                "month": "All Months",
            },
        })

        self.assertEqual(result["labels"], ["NIMMS Multi Super Speciality Hospital", "Surya Hospital"])
        self.assertEqual(result["summary"]["totalRevenue"], [2500, 1250])
        self.assertEqual(result["summary"]["ipdRevenue"], [2000, 1000])
        self.assertEqual(result["summary"]["opdRevenue"], [500, 250])

    def test_all_hospitals_month_comparison_keeps_partial_hospital_data(self):
        database.save_hospital_data(
            self.rows_2026,
            "Vedansh Hospital",
            "vedansh-2026.xlsx",
            b"vedansh-2026-month",
        )
        filters = {
            "compareBy": "Month",
            "year": "2026",
            "month1": "January",
            "month2": "January",
        }

        result = dashboard_service.get_comparison({
            "hospital": "All Hospitals",
            "filters": filters,
        })

        self.assertIn("Vedansh Hospital", result["labels"])
        revenue = next(
            metric for metric in result["metrics"]
            if metric["label"] == "Revenue"
        )
        vedansh_index = result["labels"].index("Vedansh Hospital")
        self.assertEqual(revenue["values"][vedansh_index], 2500)

    def test_all_hospitals_charts_include_series_for_every_hospital(self):
        for hospital, amount in (
            ("Alpha Hospital", 500),
            ("Beta Hospital", 750),
            ("Gamma Hospital", 1000),
        ):
            rows = self.rows_2025.copy()
            rows["Service Final Amount"] = amount
            database.save_hospital_data(
                rows,
                hospital,
                f"{hospital.lower().replace(' ', '-')}.xlsx",
                hospital.encode(),
            )

        result = dashboard_service.get_comparison({
            "hospital": "All Hospitals",
            "filters": {
                "compareBy": "Year",
                "year1": "2024",
                "month": "All Months",
            },
        })

        self.assertTrue(result["hasData"])
        self.assertEqual(len(result["labels"]), 4)
        expected_series = ["first", "second", "third", "period4"]
        for chart_name, rows in result["charts"].items():
            with self.subTest(chart=chart_name):
                self.assertTrue(
                    all(all(key in row for key in expected_series) for row in rows)
                )
        self.assertTrue(
            any(
                row["period4"] > 0
                for row in result["charts"]["dischargeDepartments"]
            )
        )
        self.assertTrue(
            all(
                all(key in row for key in expected_series)
                for rows in result["fullCharts"].values()
                for row in rows
            )
        )
        self.assertTrue(
            all(
                all(key in row for key in expected_series)
                for trend in result["trends"].values()
                for row in trend["rows"]
            )
        )
        self.assertEqual(result["trends"]["admissions"]["granularity"], "month")

    def test_comparison_includes_populated_trend_series(self):
        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year",
                "year1": "2024",
                "year2": "2025",
                "month": "All Months",
            },
        })
        self.assertTrue(result["hasData"])
        self.assertEqual(
            set(result["trends"]),
            {"admissions", "discharges", "opdConsultations", "revenue"},
        )
        for trend in result["trends"].values():
            self.assertTrue(trend["rows"])
            self.assertEqual(len(trend["rows"]), 12)
            self.assertEqual(
                [row["label"] for row in trend["rows"]],
                ["Apr", "May", "Jun", "Jul", "Aug", "Sep",
                 "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"],
            )
        january_revenue = next(
            row for row in result["trends"]["revenue"]["rows"]
            if row["label"] == "Jan"
        )
        self.assertEqual((january_revenue["first"], january_revenue["second"]), (1250, 2500))
        self.assertEqual(result["summary"]["opdRevenue"], [250, 500])
        self.assertEqual(result["summary"]["ipdDischargeEffect"], 0)
        self.assertEqual(result["summary"]["ipdBillPerDischargeEffect"], 1000)
        self.assertEqual(result["summary"]["creditDue"], [100, 50])
        self.assertEqual(result["summary"]["cashDue"], [200, 100])
        self.assertEqual(result["summary"]["collected"], [700, 1850])
        self.assertEqual(result["summary"]["collectionRate"], [70, 92.5])
        self.assertEqual(result["departments"][0]["Department"], "Medicine")
        self.assertEqual(result["chartTotals"]["ipdRevenueDepartments"], [1000, 2000])
        self.assertEqual(result["chartTotals"]["dischargeDepartments"], [1, 1])
        self.assertEqual(result["chartTotals"]["opdDoctors"], [1, 0])
        medicine_mover = next(
            row for row in result["moverData"]["ipdRevenue"]["departments"]
            if row["name"] == "Medicine"
        )
        self.assertEqual(medicine_mover["values"], [1000, 0])
        for dimension, name, expected in (
            ("departments", "Medicine", [1250, 0]),
            ("departments", "Surgery", [0, 2500]),
            ("doctors", "Dr A", [1250, 0]),
            ("doctors", "Dr B", [0, 2500]),
            ("panels", "Panel A", [1250, 0]),
            ("panels", "Panel B", [0, 2500]),
        ):
            with self.subTest(dimension=dimension, name=name):
                mover = next(
                    row for row in result["moverData"]["totalRevenue"][dimension]
                    if row["name"] == name
                )
                self.assertEqual(mover["values"], expected)
        medicine_discharge_mover = next(
            row for row in result["moverData"]["ipdDischarges"]["departments"]
            if row["name"] == "Medicine"
        )
        self.assertEqual(medicine_discharge_mover["values"], [1, 0])
        medicine_consultation_mover = next(
            row for row in result["moverData"]["opdConsultations"]["departments"]
            if row["name"] == "Medicine"
        )
        self.assertEqual(medicine_consultation_mover["values"], [1, 0])
        medicine_consultation_doctor = next(
            row for row in result["moverData"]["opdConsultations"]["doctors"]
            if row["name"] == "Dr A"
        )
        self.assertEqual(medicine_consultation_doctor["values"], [1, 0])
        self.assertEqual(
            set(result["chartTotals"]),
            {
                "dischargeDepartments", "dischargeDoctors",
                "admissionDepartments", "admissionDoctors",
                "ipdRevenueDepartments", "ipdRevenueDoctors",
                "opdDoctors", "opdServices", "panels",
            },
        )
        self.assertEqual(result["revenueTrend"]["totals"], [1250, 2500])

    def test_opd_services_comparison_counts_service_records_by_panel(self):
        service_rows = pd.DataFrame([
            {
                "DOA": f"10/01/{year}", "DOD": None, "Month": "January",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                "Panel Name": "OPD Service Panel", "Type": report_type,
                "Service Type": service_type, "Service Name": service_name,
                "Service Final Amount": 100, "Cash Due": 0, "Credit Due": 0,
                "Bed Days": 0, "UHID": uhid,
            }
            for year, report_type, service_type, service_name, uhid in [
                (2025, "Service", "Laboratory", "CBC", "LAB-2025"),
                (2025, "Service", "Consultation", "Consultation", "CONSULT-2025"),
                (2025, "Admission", "Procedure", "IPD Procedure", "IPD-2025"),
                (2026, "Emergency", "Emergency", "Emergency Fee", "ER-2026"),
                (2026, "Service", "Radiology", "X-Ray", "XRAY-2026"),
            ]
        ])
        database.save_hospital_data(
            service_rows, "Surya Hospital", "opd-service-panel-counts.xlsx",
            b"opd-service-panel-counts",
        )

        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year", "year1": "2024", "year2": "2025",
                "month": "All Months",
            },
        })

        service_panel = next(
            row for row in result["moverData"]["opdServices"]["panels"]
            if row["name"] == "OPD Service Panel"
        )
        self.assertEqual(service_panel["values"], [1, 2])
        self.assertEqual(result["chartTotals"]["opdServices"], [1, 3])

        all_hospitals = dashboard_service.get_comparison({
            "hospital": "All Hospitals",
            "filters": {
                "compareBy": "Year", "year1": "2024",
                "month": "All Months",
            },
        })
        hospital_service_panel = next(
            row for row in all_hospitals["moverData"]["opdServices"]["panels"]
            if row["name"] == "OPD Service Panel"
        )
        self.assertEqual(hospital_service_panel["values"], [1])

    def test_comparison_restores_revenue_and_operational_breakdowns(self):
        for year, department, doctor, panel in [
            (2025, "Medicine", "Dr A", "Panel A"),
            (2026, "Surgery", "Dr B", "Panel B"),
        ]:
            additions = pd.DataFrame([
                {
                    "DOA": f"10/01/{year}", "DOD": None, "Month": "January",
                    "Dept. Name": department, "Doctor Name": doctor,
                    "Panel Name": panel, "Type": "Admission",
                    "Service Type": "", "Service Name": "",
                    "Service Final Amount": 0, "Cash Due": 0, "Credit Due": 0,
                    "Bed Days": 0, "UHID": f"Admission-{year}",
                },
                {
                    "DOA": f"11/01/{year}", "DOD": None, "Month": "January",
                    "Dept. Name": department, "Doctor Name": doctor,
                    "Panel Name": panel, "Type": "OPD",
                    "Service Type": "Lab", "Service Name": "Blood Test",
                    "Service Final Amount": 300, "Cash Due": 0, "Credit Due": 0,
                    "Bed Days": 0, "UHID": f"Service-{year}",
                },
            ])
            database.save_hospital_data(
                additions, "Surya Hospital", f"additional-{year}.xlsx",
                f"additional-{year}".encode(),
            )

        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year", "year1": "2024", "year2": "2025",
                "month": "All Months",
            },
        })

        for metric in ("ipdDischarges", "ipdAdmissions", "opdConsultations"):
            with self.subTest(metric=metric):
                panel_row = next(
                    row for row in result["moverData"][metric]["panels"]
                    if row["name"] == "Panel A"
                )
                self.assertEqual(panel_row["values"], [1, 0])

        self.assertEqual(result["recordCounts"], [4, 4])
        self.assertEqual(
            set(result["charts"]),
            {
                "dischargeDepartments", "dischargeDoctors", "admissionDepartments",
                "admissionDoctors", "ipdRevenueDepartments", "ipdRevenueDoctors",
                "opdDoctors", "panels", "services",
            },
        )
        self.assertEqual(result["revenueTrend"]["totals"], [1550, 2800])
        self.assertEqual(
            result["revenueTrend"]["rows"],
            [
                {
                    "label": month,
                    "first": 1550.0 if month == "Jan" else 0,
                    "second": 2800.0 if month == "Jan" else 0,
                }
                for month in (
                    "Apr", "May", "Jun", "Jul", "Aug", "Sep",
                    "Oct", "Nov", "Dec", "Jan", "Feb", "Mar",
                )
            ],
        )
        medicine_admissions = next(
            row for row in result["admissionDepartments"]
            if row["Dept. Name"] == "Medicine"
        )
        self.assertEqual(medicine_admissions[result["labels"][0]], 1)
        medicine_discharges = next(
            row for row in result["dischargeDepartments"]
            if row["Dept. Name"] == "Medicine"
        )
        self.assertEqual(medicine_discharges[result["labels"][0]], 1)
        chart_medicine_discharges = next(
            row for row in result["charts"]["dischargeDepartments"]
            if row["label"] == "Medicine"
        )
        self.assertEqual(
            (chart_medicine_discharges["first"], chart_medicine_discharges["second"]),
            (1, 0),
        )
        chart_dr_a_discharges = next(
            row for row in result["charts"]["dischargeDoctors"]
            if row["label"] == "Dr A"
        )
        self.assertEqual(
            (chart_dr_a_discharges["first"], chart_dr_a_discharges["second"]),
            (1, 0),
        )
        chart_medicine_admissions = next(
            row for row in result["charts"]["admissionDepartments"]
            if row["label"] == "Medicine"
        )
        self.assertEqual(
            (chart_medicine_admissions["first"], chart_medicine_admissions["second"]),
            (2, 0),
        )
        chart_dr_a_consultations = next(
            row for row in result["charts"]["opdDoctors"]
            if row["label"] == "Dr A"
        )
        self.assertEqual(
            (chart_dr_a_consultations["first"], chart_dr_a_consultations["second"]),
            (1, 0),
        )
        chart_surgery_revenue = next(
            row for row in result["charts"]["ipdRevenueDepartments"]
            if row["label"] == "Surgery"
        )
        self.assertEqual(
            (chart_surgery_revenue["first"], chart_surgery_revenue["second"]),
            (0, 2000),
        )
        chart_surgery_services = next(
            row for row in result["charts"]["services"]
            if row["label"] == "Blood Test"
        )
        self.assertEqual(
            (chart_surgery_services["first"], chart_surgery_services["second"]),
            (0, 2),
        )
        chart_panel_a = next(
            row for row in result["charts"]["panels"]
            if row["label"] == "Panel A"
        )
        self.assertEqual((chart_panel_a["first"], chart_panel_a["second"]), (1000, 0))
        panel_a_mover = next(
            row for row in result["moverData"]["ipdRevenue"]["panels"]
            if row["name"] == "Panel A"
        )
        self.assertEqual(panel_a_mover["values"], [1000, 0])
        self.assertEqual(
            result["summary"]["biggestIpdRevenueMovers"]["panels"]["name"],
            "Panel B",
        )
        self.assertEqual(
            result["summary"]["biggestIpdRevenueMovers"]["panels"]["change"],
            2000,
        )
        self.assertEqual(result["opdDoctors"][0]["Doctor Name"], "Dr A")
        self.assertIn("Panel A", [row["Panel"] for row in result["panels"]])
        self.assertTrue(result["services"])
        self.assertIn("Blood Test", [row["Service"] for row in result["services"]])
        first_period_insights = result["managementInsights"][result["labels"][0]]
        self.assertEqual(first_period_insights["department"], "Medicine")
        self.assertEqual(first_period_insights["doctor"], "Dr A")
        self.assertEqual(first_period_insights["panel"], "Panel A")
        self.assertEqual(first_period_insights["day"], "08-Jan-2025")
        exported = dashboard_service.export_comparison_csv({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year", "year1": "2024", "year2": "2025",
                "month": "All Months",
            },
        }).decode("utf-8-sig")
        self.assertIn("Total revenue trend", exported)
        self.assertIn("Panel IPD revenue", exported)
        self.assertIn("Admissions by department", exported)
        self.assertIn("OPD services", exported)
        self.assertIn("Management insight", exported)

    def test_comparison_full_charts_include_categories_beyond_overview_and_others(self):
        for year in (2025, 2026):
            additions = []
            for index in range(12):
                discharge = self.rows_2025.iloc[0].to_dict()
                discharge.update({
                    "DOA": f"05/01/{year}",
                    "DOD": f"08/01/{year}",
                    "Dept. Name": f"Expanded department {index}",
                    "Doctor Name": f"Expanded doctor {index}",
                    "UHID": f"Expanded-discharge-{year}-{index}",
                })
                service = self.rows_2026.iloc[1].to_dict()
                service.update({
                    "DOA": f"09/01/{year}",
                    "Dept. Name": "Expanded service department",
                    "Doctor Name": "Expanded service doctor",
                    "Service Name": f"Expanded service {index}",
                    "UHID": f"Expanded-service-{year}-{index}",
                })
                additions.extend((discharge, service))
            database.save_hospital_data(
                pd.DataFrame(additions),
                "Surya Hospital",
                f"expanded-chart-data-{year}.xlsx",
                f"expanded-chart-data-{year}".encode(),
            )

        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year", "year1": "2024", "year2": "2025",
                "month": "All Months",
            },
        })

        full_departments = result["fullCharts"]["dischargeDepartments"]
        self.assertEqual(len(full_departments), 14)
        self.assertIn(
            "Expanded Department 11",
            [row["label"] for row in full_departments],
        )
        self.assertNotIn(
            "Expanded Department 9",
            [row["label"] for row in result["charts"]["dischargeDepartments"]],
        )

        full_services = result["fullCharts"]["services"]
        self.assertEqual(len(full_services), 13)
        self.assertNotIn("Others", [row["label"] for row in full_services])
        self.assertIn(
            "Expanded service 11",
            [row["label"] for row in full_services],
        )
        self.assertIn(
            "Others",
            [row["label"] for row in result["charts"]["services"]],
        )

        all_periods = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Period", "year": "2025", "month": "January",
                "period": "All Periods",
            },
        })
        self.assertIn(
            "Expanded Department 11",
            [
                row["label"]
                for row in all_periods["fullCharts"]["dischargeDepartments"]
            ],
        )

    def test_comparison_supports_every_period_selection_mode(self):
        selections = [
            {
                "compareBy": "Year", "year1": "2024", "year2": "2025",
                "month": "All Months",
            },
            {
                "compareBy": "Month", "year": "2026",
                "month1": "January", "month2": "January",
            },
            {
                "compareBy": "Week", "year": "2026", "month": "January",
                "week1": "2", "week2": "2",
            },
            {
                "compareBy": "Period", "year": "2026", "month": "January",
                "period1": "1-10 Days", "period2": "1-10 Days",
            },
            {
                "compareBy": "Date", "date1": "2026-01-08", "date2": "2026-01-08",
            },
            {
                "compareBy": "From-To",
                "start1": "2026-01-01", "end1": "2026-01-31",
                "start2": "2026-01-01", "end2": "2026-01-31",
            },
        ]
        expected_targets = [
            backend.DEFAULT_TARGET * 12,
            backend.DEFAULT_TARGET,
            backend.DEFAULT_TARGET * 7 / 31,
            backend.DEFAULT_TARGET * 10 / 31,
            backend.DEFAULT_TARGET / 31,
            backend.DEFAULT_TARGET,
        ]
        for filters, expected_target in zip(selections, expected_targets):
            with self.subTest(mode=filters["compareBy"]):
                with warnings.catch_warnings(record=True) as caught:
                    warnings.simplefilter("always")
                    result = dashboard_service.get_comparison({
                        "hospital": "Surya Hospital",
                        "filters": filters,
                    })
                self.assertTrue(result["hasData"])
                self.assertEqual(len(result["metrics"]), 13)
                target = next(
                    metric for metric in result["metrics"]
                    if metric["label"] == "Revenue target"
                )
                self.assertAlmostEqual(target["first"], expected_target)
                self.assertAlmostEqual(target["second"], expected_target)
                self.assertNotEqual(result["labels"][0], result["labels"][1])
                if filters["compareBy"] == "From-To":
                    self.assertEqual(
                        result["labels"],
                        ["Jan 2026 – Jan 2026 · Period 1",
                         "Jan 2026 – Jan 2026 · Period 2"],
                    )
                elif filters["compareBy"] != "Year":
                    self.assertIn("Period 1", result["labels"][0])
                    self.assertIn("Period 2", result["labels"][1])
                self.assertFalse(any(
                    "DataFrame columns are not unique" in str(item.message)
                    for item in caught
                ))

    def test_from_to_trend_tables_show_both_calendar_month_names(self):
        rows = []
        for month_offset in range(5):
            first_date = pd.Timestamp("2025-01-01") + pd.DateOffset(
                months=month_offset
            )
            second_date = pd.Timestamp("2026-06-01") + pd.DateOffset(
                months=month_offset
            )
            for event_date, amount in ((first_date, 100), (second_date, 200)):
                date_text = event_date.strftime("%Y-%m-%d")
                rows.extend([
                    {
                        "Type": "Admission",
                        "DOA": date_text,
                        "DOD": None,
                        "Service Final Amount": 0,
                    },
                    {
                        "Type": "Discharge",
                        "DOA": date_text,
                        "DOD": date_text,
                        "Service Final Amount": amount,
                    },
                    {
                        "Type": "OPD",
                        "DOA": date_text,
                        "DOD": date_text,
                        "Service Type": "Consultation",
                        "Service Final Amount": amount,
                    },
                ])
        database.save_hospital_data(
            pd.DataFrame(rows),
            "Surya Hospital",
            "from-to-month-trends.xlsx",
            b"from-to-month-trends",
        )
        dashboard_service._invalidate_data_caches()

        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "From-To",
                "start1": "2025-01-01",
                "end1": "2025-05-31",
                "start2": "2026-06-01",
                "end2": "2026-10-31",
            },
        })

        self.assertEqual(
            result["labels"],
            ["Jan 2025 – May 2025", "Jun 2026 – Oct 2026"],
        )
        for name in ("admissions", "discharges", "opdConsultations", "revenue"):
            with self.subTest(trend=name):
                trend = result["trends"][name]
                self.assertEqual(
                    [row["label"] for row in trend["rows"]],
                    [
                        "Jan 2025 vs Jun 2026",
                        "Feb 2025 vs Jul 2026",
                        "Mar 2025 vs Aug 2026",
                        "Apr 2025 vs Sep 2026",
                        "May 2025 vs Oct 2026",
                    ],
                )

    def test_last_months_comparison_compares_consecutive_month_windows(self):
        additions = []
        for year, months, amount in (
            (2025, (10, 11, 12), 1000),
            (2026, (1, 2, 3), 2000),
        ):
            for month in months:
                date_value = f"15/{month:02d}/{year}"
                additions.append({
                    "DOA": date_value, "DOD": date_value,
                    "Month": pd.Timestamp(year, month, 1).strftime("%B"),
                    "Dept. Name": "Medicine", "Doctor Name": "Dr A",
                    "Panel Name": "Panel A", "Type": "Discharge",
                    "Service Type": "Consultation", "Service Name": "Consultation",
                    "Service Final Amount": amount, "Cash Due": 0, "Credit Due": 0,
                    "Bed Days": 1, "UHID": f"U-{year}-{month}",
                })
        database.save_hospital_data(
            pd.DataFrame(additions), "Surya Hospital", "monthly-comparison.xlsx",
            b"monthly-comparison",
        )

        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Last Months", "endYear": "2026",
                "endMonth": "March", "monthsCount": "3",
            },
        })

        self.assertTrue(result["hasData"])
        self.assertEqual(result["labels"], ["Oct 2025 – Dec 2025", "Jan 2026 – Mar 2026"])
        self.assertEqual(result["periodRanges"], [
            ["2025-10-01", "2025-12-31"], ["2026-01-01", "2026-03-31"],
        ])
        ipd_revenue = next(
            metric for metric in result["metrics"] if metric["label"] == "IPD revenue"
        )
        self.assertEqual([ipd_revenue["first"], ipd_revenue["second"]], [3000, 8000])
        self.assertEqual(
            [row["label"] for row in result["revenueTrend"]["rows"]],
            ["Jan 2026", "Feb 2026", "Mar 2026"],
        )
        self.assertEqual(
            [row["first"] for row in result["revenueTrend"]["rows"]],
            [1000, 1000, 1000],
        )
        self.assertEqual(
            [row["second"] for row in result["revenueTrend"]["rows"]],
            [4500, 2000, 2000],
        )
        self.assertEqual(dashboard_service.comparison_options()["latestDate"], "2026-03-15")
        expected_ranges = {
            3: [["2025-10-01", "2025-12-31"], ["2026-01-01", "2026-03-31"]],
            4: [["2025-09-01", "2025-12-31"], ["2026-01-01", "2026-04-30"]],
            6: [["2025-07-01", "2025-12-31"], ["2026-01-01", "2026-06-30"]],
        }
        for count, expected in expected_ranges.items():
            with self.subTest(months=count):
                filters = {
                    "compareBy": "Last Months", "endYear": "2026",
                    "endMonth": {3: "March", 4: "April", 6: "June"}[count],
                    "monthsCount": str(count),
                }
                self.assertEqual(
                    [
                        [
                            start.strftime("%Y-%m-%d"),
                            end.strftime("%Y-%m-%d"),
                        ]
                        for start, end in (
                            dashboard_service._comparison_target_range(filters, "1"),
                            dashboard_service._comparison_target_range(filters, "2"),
                        )
                    ],
                    expected,
                )
                comparison = dashboard_service.get_comparison({
                    "hospital": "Surya Hospital",
                    "filters": filters,
                })
                self.assertTrue(comparison["hasData"])
                self.assertEqual(len(comparison["revenueTrend"]["rows"]), count)
        with self.assertRaisesRegex(ValueError, "3-, 4-, or 6-month"):
            dashboard_service.get_comparison({
                "hospital": "Surya Hospital",
                "filters": {
                    "compareBy": "Last Months", "endYear": "2026",
                    "endMonth": "March", "monthsCount": "2",
                },
            })

    def test_period_comparison_shows_selected_billing_ranges_together(self):
        existing_periods = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Period",
                "year": "2026",
                "month": "January",
                "period": "All Periods",
            },
        })
        self.assertEqual(existing_periods["labels"], backend.PERIOD_OPTIONS)
        self.assertEqual(existing_periods["summary"]["periodDays"], [10, 11])
        self.assertEqual(
            existing_periods["summary"]["ipdRevenue"], [2000, 0]
        )
        self.assertEqual(
            next(
                metric for metric in existing_periods["metrics"]
                if metric["label"] == "IPD revenue"
            )["values"],
            [2000, 0, 0],
        )
        self.assertEqual(existing_periods["recordCounts"], [2, 0, 0])
        existing_revenue_trend = existing_periods["trends"]["revenue"]
        self.assertEqual(
            [row["label"] for row in existing_revenue_trend["rows"]],
            [str(day) for day in range(1, 32)],
        )
        self.assertEqual(
            next(
                row for row in existing_revenue_trend["rows"]
                if row["label"] == "8"
            )["first"],
            2000,
        )
        self.assertEqual(
            existing_periods["revenueTrend"]["rows"][0]["first"], 2500
        )
        self.assertEqual(
            existing_periods["revenueTrend"]["rows"][0]["second"], 0
        )
        first_period_mover = next(
            row for row in existing_periods["moverData"]["ipdRevenue"]["departments"]
            if row["name"] == "Surgery"
        )
        self.assertEqual(first_period_mover["values"], [2000, 0, 0])

        extra_rows = pd.DataFrame([
            {
                "DOA": "14/01/2026", "DOD": "15/01/2026", "Month": "January",
                "Dept. Name": "Medicine", "Doctor Name": "Dr A", "Panel Name": "Panel A",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 1500,
                "Cash Due": 100, "Credit Due": 0, "Bed Days": 1, "UHID": "U5",
            },
            {
                "DOA": "24/01/2026", "DOD": "25/01/2026", "Month": "January",
                "Dept. Name": "Surgery", "Doctor Name": "Dr B", "Panel Name": "Panel B",
                "Type": "Discharge", "Service Type": "Consultation",
                "Service Name": "Consultation", "Service Final Amount": 2500,
                "Cash Due": 200, "Credit Due": 0, "Bed Days": 1, "UHID": "U6",
            },
            {
                "DOA": "05/01/2026", "DOD": None, "Month": "January",
                "Dept. Name": "Lab Department", "Doctor Name": "Dr Lab",
                "Panel Name": "Panel Lab", "Type": "OPD",
                "Service Type": "Laboratory", "Service Name": "CBC",
                "Service Final Amount": 100, "Cash Due": 0, "Credit Due": 0,
                "Bed Days": 0, "UHID": "U7",
            },
            {
                "DOA": "15/01/2026", "DOD": None, "Month": "January",
                "Dept. Name": "Lab Department", "Doctor Name": "Dr Lab",
                "Panel Name": "Panel Lab", "Type": "OPD",
                "Service Type": "Laboratory", "Service Name": "CBC",
                "Service Final Amount": 100, "Cash Due": 0, "Credit Due": 0,
                "Bed Days": 0, "UHID": "U8",
            },
            {
                "DOA": "25/01/2026", "DOD": None, "Month": "January",
                "Dept. Name": "Lab Department", "Doctor Name": "Dr Lab",
                "Panel Name": "Panel Lab", "Type": "OPD",
                "Service Type": "Laboratory", "Service Name": "CBC",
                "Service Final Amount": 100, "Cash Due": 0, "Credit Due": 0,
                "Bed Days": 0, "UHID": "U9",
            },
        ])
        database.save_hospital_data(
            extra_rows, "Surya Hospital", "surya-january-periods.xlsx", b"periods"
        )

        result = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Period",
                "year": "2026",
                "month": "January",
                "period": "All Periods",
            },
        })

        self.assertTrue(result["hasData"])
        self.assertEqual(result["labels"], backend.PERIOD_OPTIONS)
        revenue = next(metric for metric in result["metrics"] if metric["label"] == "IPD revenue")
        self.assertEqual(revenue["values"], [2000, 1500, 2500])
        total_revenue = next(
            metric for metric in result["metrics"]
            if metric["label"] == "Revenue"
        )
        self.assertEqual(
            result["summary"]["totalRevenue"],
            [total_revenue["values"][0], total_revenue["values"][-1]],
        )
        self.assertEqual(
            result["summary"]["periodDays"],
            [10, 11],
        )
        occupancy = next(
            metric for metric in result["metrics"]
            if metric["label"] == "Occupancy"
        )
        self.assertEqual(len(occupancy["values"]), 3)
        medicine_mover = next(
            row for row in result["moverData"]["ipdRevenue"]["departments"]
            if row["name"] == "Medicine"
        )
        self.assertEqual(medicine_mover["values"], [0, 1500, 0])
        lab_service_mover = next(
            row for row in result["moverData"]["opdServices"]["departments"]
            if row["name"] == "Lab Department"
        )
        self.assertEqual(lab_service_mover["values"], [1, 1, 1])
        self.assertEqual(len(result["chartTotals"]["dischargeDepartments"]), 3)
        self.assertEqual(len(result["revenueTrend"]["totals"]), 3)
        revenue_trend = result["trends"]["revenue"]["rows"]
        self.assertEqual(
            [row["label"] for row in revenue_trend],
            [str(day) for day in range(1, 32)],
        )
        self.assertEqual(
            {
                row["label"]: (
                    row.get("first", 0),
                    row.get("second", 0),
                    row.get("third", 0),
                )
                for row in revenue_trend
                if any(row.get(key, 0) for key in ("first", "second", "third"))
            },
            {
                "5": (100, 0, 0),
                "8": (2000, 0, 0),
                "9": (500, 0, 0),
                "15": (0, 1600, 0),
                "25": (0, 0, 2600),
            },
        )
        discharge_rows = result["charts"]["dischargeDepartments"]
        self.assertTrue(all(
            any(key in row for row in discharge_rows)
            for key in ("first", "second", "third")
        ))
        exported = pd.read_csv(BytesIO(dashboard_service.export_comparison_csv({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Period",
                "year": "2026",
                "month": "January",
                "period": "All Periods",
            },
        })))
        revenue_export = exported.loc[
            exported["Label"] == "IPD revenue"
        ].iloc[0]
        self.assertEqual(
            [float(revenue_export[period]) for period in backend.PERIOD_OPTIONS],
            [2000, 1500, 2500],
        )

        one_period = dashboard_service.get_comparison({
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Period",
                "year": "2026",
                "month": "January",
                "period": "11-20 Days",
            },
        })
        self.assertTrue(one_period["hasData"])
        self.assertEqual(one_period["labels"], ["11-20 Days"])
        self.assertEqual(
            next(metric for metric in one_period["metrics"] if metric["label"] == "IPD revenue")["values"],
            [1500],
        )
        one_period_revenue_trend = one_period["trends"]["revenue"]["rows"]
        self.assertEqual(
            next(
                row for row in one_period_revenue_trend
                if row["label"] == "15"
            )["first"],
            1600,
        )

    def test_comparison_uses_hospital_specific_monthly_revenue_targets(self):
        database.save_hospital_data(
            self.rows_2025, "NIMMS Multi Super Speciality Hospital", "nimms-2025.xlsx", b"nimms-2025"
        )
        database.save_hospital_data(
            self.rows_2026, "NIMMS Multi Super Speciality Hospital", "nimms-2026.xlsx", b"nimms-2026"
        )
        result = dashboard_service.get_comparison({
            "hospital": "NIMMS Multi Super Speciality Hospital",
            "filters": {
                "compareBy": "Year", "year1": "2024", "year2": "2025",
                "month": "All Months",
            },
        })
        target = next(
            metric for metric in result["metrics"]
            if metric["label"] == "Revenue target"
        )
        self.assertEqual(target["first"], 25_500_000 * 12)
        self.assertEqual(target["second"], 25_500_000 * 12)
        self.assertEqual(backend.monthly_revenue_target("Surya Hospital"), 50_000_000)
        self.assertEqual(backend.monthly_revenue_target("All Hospitals"), 85_500_000)

    def test_nimms_dadri_room_capacities_and_category_merges(self):
        source_categories = [
            "NICU", "PICU", "HDU", "Semi Private", "Private",
            "General Ward", "Emergency", "Daycare", "General Ward 1st",
            "General Ward 2nd", "Economy@12hr",
        ]
        rows = pd.DataFrame([
            {
                "DOA": "2025-05-01",
                "DOD": "2025-05-01",
                "Month": "May",
                "Dept. Name": "Medicine",
                "Doctor Name": "Dr Dadri",
                "Panel Name": "Cash",
                "Type": "Discharge",
                "Service Name": "",
                "Service Final Amount": 100,
                "Cash Due": 0,
                "Credit Due": 0,
                "Bed Days": 1,
                "Room Category": category,
                "UHID": f"DADRI-{index}",
            }
            for index, category in enumerate(source_categories)
        ])
        database.save_hospital_data(
            rows,
            "NIMMS Dadri",
            "nimms-dadri-room-capacity.xlsx",
            b"nimms-dadri-room-capacity",
        )

        selected = dashboard_service.get_room_category_dashboard({
            "hospital": "NIMMS Dadri",
            "startDate": "2025-05-01",
            "endDate": "2025-05-01",
        })
        all_hospitals = dashboard_service.get_room_category_dashboard({
            "hospital": "All Hospitals",
            "startDate": "2025-05-01",
            "endDate": "2025-05-01",
        })

        capacities = {
            item["roomCategory"]: item["bedCapacity"]
            for item in selected["categoryKpis"]
        }
        self.assertEqual(capacities, {
            "General Ward": 9,
            "Emergency": 5,
            "NICU": 16,
            "PICU": 5,
            "HDU": 4,
            "Semi Private": 6,
            "Private": 5,
        })
        self.assertEqual(sum(capacities.values()), 50)
        self.assertEqual(selected["bedCapacity"], 50)
        self.assertTrue(selected["capacityAvailable"])
        category_patients = {
            item["roomCategory"]: item["patients"]
            for item in selected["categoryKpis"]
        }
        self.assertEqual(category_patients["General Ward"], 4)
        self.assertEqual(category_patients["Emergency"], 2)
        self.assertEqual(all_hospitals["bedCapacity"], 301)
        self.assertTrue(all_hospitals["capacityAvailable"])
        self.assertEqual(
            dashboard_service._room_category_bed_capacity(
                "All Hospitals", "General Ward"
            ),
            89,
        )
        self.assertEqual(
            dashboard_service._room_category_bed_capacity(
                "All Hospitals", "Emergency"
            ),
            10,
        )

    def test_nimms_dadri_unconfigured_room_category_keeps_its_name(self):
        database.save_hospital_data(
            pd.DataFrame([{
                "DOA": "2025-05-01",
                "DOD": "2025-05-01",
                "Type": "Discharge",
                "Bed Days": 1,
                "Room Category": "Recovery Bay",
                "UHID": "DADRI-OTHER-1",
            }]),
            "NIMMS Dadri",
            "nimms-dadri-other-room.xlsx",
            b"nimms-dadri-other-room",
        )

        result = dashboard_service.get_room_category_dashboard({
            "hospital": "NIMMS Dadri",
            "startDate": "2025-05-01",
            "endDate": "2025-05-01",
        })

        self.assertEqual(result["roomCategories"], ["Recovery Bay"])
        self.assertIsNone(result["categoryKpis"][0]["bedCapacity"])
        self.assertFalse(result["capacityAvailable"])

    def test_upload_excel_validates_and_saves_workbook(self):
        workbook = BytesIO()
        self.rows_2025.to_excel(workbook, index=False)
        result = dashboard_service.upload_excel("NIMMS-upload.xlsx", workbook.getvalue())
        self.assertEqual(result["hospital_name"], "NIMMS Multi Super Speciality Hospital")
        self.assertEqual(result["inserted"], 2)
        self.assertTrue(any(item["dataset_id"] == result["dataset_id"] for item in database.list_saved_datasets()))

    def test_upload_rejects_non_excel_files(self):
        with self.assertRaisesRegex(ValueError, "Excel workbook"):
            dashboard_service.upload_excel("records.csv", b"record")

    def test_comparison_uses_cached_hospital_projection(self):
        dashboard_service._cached_master_frame.cache_clear()
        dashboard_service._cached_comparison_frame.cache_clear()
        dashboard_service._cached_comparison_options.cache_clear()
        years = [2024, 2025]
        comparison_query = {
            "hospital": "Surya Hospital",
            "filters": {
                "compareBy": "Year",
                "year1": str(years[0]),
                "year2": str(years[1]),
                "month": "All Months",
            },
        }
        with patch.object(
            database, "load_hospital_data", wraps=database.load_hospital_data
        ) as load_hospital:
            options = dashboard_service.dashboard_options()
            self.assertEqual(options["comparison"]["years"], [2025, 2026])
            self.assertEqual(
                options["comparison"]["financialYears"],
                [
                    {"value": 2024, "label": "2024-25"},
                    {"value": 2025, "label": "2025-26"},
                ],
            )
            dashboard_service.comparison_options()
            dashboard_service.get_comparison(comparison_query)
            self.assertEqual(load_hospital.call_count, 1)

    def test_initial_dashboard_options_include_comparison_years(self):
        dashboard_service._cached_comparison_options.cache_clear()
        options = dashboard_service.dashboard_options()
        self.assertEqual(options["comparison"]["years"], [2025, 2026])
        self.assertEqual(
            options["comparison"]["financialYears"],
            [
                {"value": 2024, "label": "2024-25"},
                {"value": 2025, "label": "2025-26"},
            ],
        )
        self.assertIn("January", options["comparison"]["months"])

    def test_dashboard_options_can_skip_comparison_filter_calculation(self):
        with patch.object(
            dashboard_service,
            "_comparison_options_for_datasets",
            side_effect=AssertionError("comparison options should load lazily"),
        ):
            options = dashboard_service.dashboard_options(include_comparison=False)
        self.assertNotIn("comparison", options)

    def test_comparison_year_options_are_scoped_to_selected_hospital(self):
        vedansh_rows = pd.DataFrame([
            {
                "Type": "Discharge",
                "DOA": "2025-06-01",
                "DOD": "2025-06-03",
                "Bed Days": 2,
            },
            {
                "Type": "OPD",
                "DOA": "2025-06-04",
                "Service Date": "2025-06-04",
            },
        ])
        database.save_hospital_data(
            vedansh_rows,
            "Vedansh Hospital",
            "vedansh-2025.xlsx",
            b"vedansh-years-2025",
        )
        dashboard_service._cached_comparison_options.cache_clear()

        vedansh_options = dashboard_service.comparison_options("Vedansh Hospital")
        all_options = dashboard_service.comparison_options("All Hospitals")

        self.assertEqual(vedansh_options["years"], [2025])
        self.assertEqual(
            vedansh_options["financialYears"],
            [{"value": 2025, "label": "2025-26"}],
        )
        self.assertEqual(vedansh_options["latestDate"], "2025-06-04")
        self.assertIn(2026, all_options["years"])


if __name__ == "__main__":
    unittest.main()
