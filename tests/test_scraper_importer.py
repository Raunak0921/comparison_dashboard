from __future__ import annotations

import http.client
import json
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import pandas as pd

import backend
import dashboard_service
import database
import scraper_importer
from server import DashboardHandler


def make_workbook(columns, rows):
    output = BytesIO()
    pd.DataFrame(rows, columns=columns).to_excel(output, index=False)
    return output.getvalue()


class ScraperImporterTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_database_path = database.DATABASE_PATH
        self.original_uploads_dir = database.UPLOADS_DIR
        self.original_scraper_folder = scraper_importer.SCRAPER_FOLDER
        database.DATABASE_PATH = Path(self.temp_dir.name) / "hospital_data.db"
        database.UPLOADS_DIR = Path(self.temp_dir.name) / "uploads"
        scraper_importer.SCRAPER_FOLDER = Path(self.temp_dir.name) / "inbox"
        scraper_importer.SCRAPER_FOLDER.mkdir()
        database.init_database()
        dashboard_service._invalidate_data_caches()

    def tearDown(self):
        dashboard_service._invalidate_data_caches()
        database.DATABASE_PATH = self.original_database_path
        database.UPLOADS_DIR = self.original_uploads_dir
        scraper_importer.SCRAPER_FOLDER = self.original_scraper_folder
        self.temp_dir.cleanup()

    def _write_batch(
        self,
        run_date,
        *,
        folder=None,
        include_incremental_old=False,
        old_date="2026-08-01",
        new_date="2026-10-05",
    ):
        admissions = [
            ["OLD-1", "U-OLD", old_date, 100],
            ["NEW-1", "U-NEW", new_date, 200],
        ]
        if include_incremental_old:
            admissions.append(["OLD-2", "U-OLD-2", old_date, 150])
        discharge = [
            ["OLD-1", "U-OLD", old_date, old_date, 100],
            ["NEW-1", "U-NEW", new_date, new_date, 200],
        ]
        service = [
            ["U-OLD", "Consultation", old_date, 50],
            ["U-NEW", "Consultation", new_date, 75],
        ]
        reports = {
            "Admission": make_workbook(
                ["File Id", "UHID", "Doa", "Service Final Amt"], admissions
            ),
            "Discharge": make_workbook(
                ["File Id", "UHID", "Doa", "Dod", "Service Final Amt"],
                discharge,
            ),
            "Service": make_workbook(
                ["UHID", "Service Name", "Service Date", "Service Final Amt"],
                service,
            ),
        }
        folder = Path(folder) if folder is not None else scraper_importer.SCRAPER_FOLDER
        folder.mkdir(parents=True, exist_ok=True)
        for index, (kind, content) in enumerate(reports.items()):
            file_path = folder / f"{kind}_{run_date}_10-3{index}-00.xlsx"
            file_path.write_bytes(content)

    def test_import_replaces_old_scraper_data_with_latest_complete_batch(self):
        manual_report = make_workbook(
            ["File Id", "UHID", "Doa", "Service Final Amt"],
            [["MANUAL-1", "U-MANUAL", "2026-10-24", 30]],
        )
        dashboard_service.upload_files(
            [("manual-admissions.xlsx", manual_report)],
            hospital_name="NIMMS Multi Super Speciality Hospital",
        )
        self._write_batch("2026-10-22", include_incremental_old=True)
        scraper_importer.import_scraper_folder()

        previous_archive = pd.DataFrame([{
            "Type": "Admission",
            "DOA": "2025-12-01",
            "UHID": "ARCHIVED-OLD",
            "Service Final Amount": 500,
        }])
        database.commit_scraper_archive_snapshot(
            "NIMMS Multi Super Speciality Hospital",
            pd.DataFrame(),
            "previous-scraper-hash",
            {"2025-12-01": previous_archive},
            as_of_date="2026-10-20",
            cutoff_date="2026-09-19",
            source_files=["previous.xlsx"],
        )
        previous_archive_path = next(
            (database.UPLOADS_DIR / "scraper_archive").rglob("*.parquet")
        )
        self._write_batch("2026-10-23", include_incremental_old=True)
        self._write_batch("2026-10-24")
        latest_files = {
            item["file_name"]: item["path"].read_bytes()
            for item in scraper_importer._latest_complete_batch(
                scraper_importer._report_files(scraper_importer.SCRAPER_FOLDER)
            )
        }
        status = scraper_importer.get_scraper_status()

        self.assertTrue(status["ready"])
        self.assertEqual(status["candidateDate"], "2026-10-24")
        self.assertEqual(len(status["candidateFiles"]), 3)

        imported = scraper_importer.import_scraper_folder()
        dataset_id = database.raw_dataset_id("NIMMS Multi Super Speciality Hospital")
        active = database.load_hospital_data(
            dataset_id=dataset_id,
            source_file="Combined raw reports",
            include_archives=False,
        )
        complete = database.load_hospital_data(
            dataset_id=dataset_id,
            source_file="Combined raw reports",
        )
        all_hospitals = database.load_all_hospital_data()
        comparison_dates = database.load_comparison_date_data()

        self.assertEqual(imported["sourceFilesProcessed"], 3)
        self.assertEqual(imported["sourceFilesRemoved"], 6)
        self.assertEqual(imported["archived_rows"], 1)
        self.assertEqual(imported["rawReportsPruned"], 3)
        self.assertEqual(len(complete), 8)
        self.assertEqual(len(active), 7)
        self.assertNotIn("U-OLD-2", set(complete["UHID"]))
        self.assertIn("U-MANUAL", set(complete["UHID"]))
        self.assertIn("ARCHIVED-OLD", set(all_hospitals["UHID"]))
        self.assertTrue(
            complete["DOA"].fillna("").astype(str).str.contains("2026-08-01").any()
        )
        self.assertIn("NIMMS Multi Super Speciality Hospital", set(all_hospitals["hospital_name"]))
        self.assertIn(
            "2026-08-01",
            set(backend.comparison_event_dates(comparison_dates).dt.strftime("%Y-%m-%d")),
        )
        self.assertIn(
            "2025-12-01",
            set(backend.comparison_event_dates(comparison_dates).dt.strftime("%Y-%m-%d")),
        )
        saved = next(
            item for item in database.list_saved_datasets()
            if item["dataset_id"] == dataset_id
        )
        self.assertEqual(saved["record_count"], len(complete))
        self.assertEqual(len(database.list_report_uploads("NIMMS Multi Super Speciality Hospital")), 4)
        self.assertEqual(list(scraper_importer.SCRAPER_FOLDER.glob("*.xlsx")), [])
        self.assertEqual(
            [item["event_date"] for item in database.list_scraper_archive_days(
                "NIMMS Multi Super Speciality Hospital"
            )],
            ["2025-12-01"],
        )
        self.assertTrue(previous_archive_path.exists())

        for file_name, content in latest_files.items():
            (scraper_importer.SCRAPER_FOLDER / file_name).write_bytes(content)
        repeated_import = scraper_importer.import_scraper_folder()
        repeated_data = database.load_hospital_data(
            dataset_id=dataset_id,
            source_file="Combined raw reports",
        )

        self.assertEqual(repeated_import["active_rows"], 7)
        self.assertEqual(len(repeated_data), 8)
        self.assertEqual(len(database.list_report_uploads("NIMMS Multi Super Speciality Hospital")), 4)
        self.assertEqual(list(scraper_importer.SCRAPER_FOLDER.glob("*.xlsx")), [])

    def test_expired_scrape_days_are_archived_and_remain_in_dashboard(self):
        self._write_batch("2026-10-22", old_date="2026-09-01")
        scraper_importer.import_scraper_folder()

        self._write_batch(
            "2026-10-23",
            old_date="2026-10-01",
            new_date="2026-10-23",
        )
        imported = scraper_importer.import_scraper_folder()

        archived_days = database.list_scraper_archive_days("NIMMS Multi Super Speciality Hospital")
        combined = database.load_hospital_data(
            hospital_name="NIMMS Multi Super Speciality Hospital",
            source_file="Combined raw reports",
        )
        dashboard = dashboard_service.get_dashboard({
            "hospital": "NIMMS Multi Super Speciality Hospital",
        })

        self.assertGreater(imported["archived_rows"], 0)
        self.assertEqual(
            [item["event_date"] for item in archived_days],
            ["2026-09-01"],
        )
        self.assertIn("U-OLD", set(combined["UHID"]))
        self.assertTrue(
            backend.comparison_event_dates(combined)
            .dt.strftime("%Y-%m-%d")
            .eq("2026-09-01")
            .any()
        )
        self.assertTrue(dashboard["hasData"])
        self.assertEqual(dashboard["recordCount"], len(combined))
        self.assertGreater(dashboard["kpis"]["revenue"], 0)

    def test_incomplete_batch_is_rejected_without_deleting_source_files(self):
        self._write_batch("2026-10-24")
        service_path = next(scraper_importer.SCRAPER_FOLDER.glob("Service_*.xlsx"))
        service_path.unlink()
        remaining_files = list(scraper_importer.SCRAPER_FOLDER.glob("*.xlsx"))

        with self.assertRaisesRegex(ValueError, "complete Admission"):
            scraper_importer.import_scraper_folder()

        self.assertEqual(
            set(scraper_importer.SCRAPER_FOLDER.glob("*.xlsx")),
            set(remaining_files),
        )

    def test_complete_batch_includes_bill_report_for_panel_totals(self):
        self._write_batch("2026-10-24")
        bill_path = scraper_importer.SCRAPER_FOLDER / (
            "Bill_2026-10-24_10-34-00.xlsx"
        )
        bill_path.write_bytes(make_workbook(
            ["UHID", "File Id", "Panel Name", "Cash Due", "Credit Due",
             "Settlement Amount Received"],
            [["U-NEW", "NEW-1", "TPA", 0, 125, 75]],
        ))

        batch = scraper_importer._latest_complete_batch(
            scraper_importer._report_files(scraper_importer.SCRAPER_FOLDER)
        )

        self.assertEqual(
            {item["kind"] for item in batch},
            {"Admission", "Discharge", "Service", "Bill"},
        )

    def test_dadri_requires_and_imports_all_four_reports(self):
        dadri_folder = Path(self.temp_dir.name) / "dadri-inbox"
        self._write_batch("2026-10-24", folder=dadri_folder)

        self.assertEqual(
            scraper_importer._latest_complete_batch(
                scraper_importer._report_files(dadri_folder),
                "NIMMS Dadri",
            ),
            [],
        )
        (dadri_folder / "Bill_2026-10-24_10-34-00.xlsx").write_bytes(
            make_workbook(
                ["UHID", "File Id", "Panel Name", "Cash Due", "Credit Due",
                 "Settlement Amount Received"],
                [["U-NEW", "NEW-1", "TPA", 0, 125, 75]],
            )
        )

        imported = scraper_importer.import_scraper_folder(
            dadri_folder,
            hospital_name="NIMMS Dadri",
        )
        combined = database.load_hospital_data(
            hospital_name="NIMMS Dadri",
            source_file="Combined raw reports",
        )
        self.assertEqual(imported["sourceFilesProcessed"], 4)
        self.assertTrue(combined["Type"].eq("Bill").any())

    def test_vedansh_imports_three_reports_and_ignores_bill(self):
        vedansh_folder = Path(self.temp_dir.name) / "vedansh-inbox"
        self._write_batch("2026-10-24", folder=vedansh_folder)
        (vedansh_folder / "Bill_2026-10-24_10-34-00.xlsx").write_bytes(
            make_workbook(
                ["UHID", "File Id", "Panel Name", "Cash Due", "Credit Due",
                 "Settlement Amount Received"],
                [["U-NEW", "NEW-1", "TPA", 0, 125, 75]],
            )
        )

        imported = scraper_importer.import_scraper_folder(
            vedansh_folder,
            hospital_name="Vedansh Hospital",
        )
        combined = database.load_hospital_data(
            hospital_name="Vedansh Hospital",
            source_file="Combined raw reports",
        )
        self.assertEqual(imported["sourceFilesProcessed"], 3)
        self.assertFalse(combined["Type"].eq("Bill").any())

    def test_import_keeps_newer_incomplete_scrape_files_for_retry(self):
        self._write_batch("2026-10-24")
        admission_path = next(scraper_importer.SCRAPER_FOLDER.glob("Admission_*.xlsx"))
        future_path = scraper_importer.SCRAPER_FOLDER / (
            "Admission_2026-10-25_10-30-00.xlsx"
        )
        future_path.write_bytes(admission_path.read_bytes())

        scraper_importer.import_scraper_folder()

        self.assertEqual(
            list(scraper_importer.SCRAPER_FOLDER.glob("*.xlsx")),
            [future_path],
        )

    def test_archive_snapshot_merges_new_rows_for_an_existing_day(self):
        first_day = pd.DataFrame([{
            "Type": "Admission",
            "DOA": "2026-08-01",
            "UHID": "U-OLD-1",
            "Service Final Amount": 100,
        }])
        database.commit_scraper_archive_snapshot(
            "NIMMS Multi Super Speciality Hospital",
            pd.DataFrame(),
            "first-hash",
            {"2026-08-01": first_day},
            as_of_date="2026-10-24",
            cutoff_date="2026-09-23",
            source_files=["first.xlsx"],
        )
        added_day = pd.DataFrame([{
            "Type": "Admission",
            "DOA": "2026-08-01",
            "UHID": "U-OLD-2",
            "Service Final Amount": 150,
        }])
        database.commit_scraper_archive_snapshot(
            "NIMMS Multi Super Speciality Hospital",
            pd.DataFrame(),
            "second-hash",
            {"2026-08-01": added_day},
            as_of_date="2026-10-25",
            cutoff_date="2026-09-24",
            source_files=["second.xlsx"],
        )

        archived = database.load_hospital_data(
            hospital_name="NIMMS Multi Super Speciality Hospital",
            source_file="Combined raw reports",
        )
        self.assertEqual(set(archived["UHID"]), {"U-OLD-1", "U-OLD-2"})

    def test_surya_scraper_import_is_isolated_from_nimms(self):
        surya_folder = Path(self.temp_dir.name) / "surya-inbox"
        self._write_batch("2026-10-22")
        scraper_importer.import_scraper_folder()
        self._write_batch("2026-10-23", folder=surya_folder)

        imported = scraper_importer.import_scraper_folder(
            surya_folder,
            hospital_name="Surya Hospital",
        )

        self.assertEqual(imported["hospital"], "Surya Hospital")
        self.assertEqual(imported["sourceFilesProcessed"], 3)
        nimms_rows = database.load_hospital_data(
            hospital_name="NIMMS Multi Super Speciality Hospital",
            source_file="Combined raw reports",
        )
        surya_rows = database.load_hospital_data(
            hospital_name="Surya Hospital",
            source_file="Combined raw reports",
        )
        self.assertEqual(set(nimms_rows["UHID"]), {"U-OLD", "U-NEW"})
        self.assertEqual(set(surya_rows["UHID"]), {"U-OLD", "U-NEW"})
        self.assertEqual(len(database.list_report_uploads("NIMMS Multi Super Speciality Hospital")), 3)
        self.assertEqual(len(database.list_report_uploads("Surya Hospital")), 3)
        self.assertEqual(list(surya_folder.glob("*.xlsx")), [])

    def test_scraper_import_rejects_unsupported_hospitals(self):
        with self.assertRaisesRegex(ValueError, "available for NIMMS Multi Super Speciality Hospital"):
            scraper_importer.get_scraper_status(hospital_name="Unknown Hospital")

    def test_deleting_archive_dataset_removes_archive_files_and_state(self):
        old_row = pd.DataFrame([{
            "Type": "Admission",
            "DOA": "2026-08-01",
            "UHID": "U-OLD",
            "Service Final Amount": 100,
        }])
        result = database.commit_scraper_archive_snapshot(
            "NIMMS Multi Super Speciality Hospital",
            pd.DataFrame(),
            "archive-hash",
            {"2026-08-01": old_row},
            as_of_date="2026-10-24",
            cutoff_date="2026-09-23",
            source_files=["report.xlsx"],
        )
        archive_path = next(
            (database.UPLOADS_DIR / "scraper_archive").rglob("*.parquet")
        )

        self.assertEqual(database.delete_dataset(result["dataset_id"]), 1)

        self.assertFalse(archive_path.exists())
        self.assertIsNone(database.get_scraper_import_state("NIMMS Multi Super Speciality Hospital"))
        self.assertEqual(database.list_scraper_archive_days("NIMMS Multi Super Speciality Hospital"), [])

    def test_scraper_endpoints_are_available_for_manage_data(self):
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), DashboardHandler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            connection = http.client.HTTPConnection(
                "127.0.0.1", httpd.server_port, timeout=10
            )
            connection.request("GET", "/api/scraper/status")
            response = connection.getresponse()
            payload = json.loads(response.read().decode("utf-8"))
            self.assertEqual(response.status, 200)
            self.assertEqual(payload["hospital"], "NIMMS Multi Super Speciality Hospital")
            self.assertTrue(payload["folderExists"])
            self.assertFalse(payload["ready"])
            self._write_batch("2026-10-24")
            connection.request("POST", "/api/scraper/import")
            import_response = connection.getresponse()
            import_payload = json.loads(
                import_response.read().decode("utf-8")
            )
            self.assertEqual(import_response.status, 200)
            self.assertTrue(import_payload["success"])
            self.assertEqual(
                list(scraper_importer.SCRAPER_FOLDER.glob("*.xlsx")), []
            )
            surya_folder = Path(self.temp_dir.name) / "surya-inbox"
            self._write_batch("2026-10-25", folder=surya_folder)
            with patch.dict(
                "os.environ",
                {"SURYA_SCRAPER_FOLDER": str(surya_folder)},
            ):
                connection.request(
                    "GET",
                    "/api/scraper/status?hospitalName=Surya%20Hospital",
                )
                surya_status_response = connection.getresponse()
                surya_status = json.loads(
                    surya_status_response.read().decode("utf-8")
                )
                self.assertEqual(surya_status_response.status, 200)
                self.assertEqual(surya_status["hospital"], "Surya Hospital")

                connection.request(
                    "POST",
                    "/api/scraper/import",
                    body=json.dumps({"hospitalName": "Surya Hospital"}),
                    headers={"Content-Type": "application/json"},
                )
                surya_import_response = connection.getresponse()
                surya_import = json.loads(
                    surya_import_response.read().decode("utf-8")
                )
                self.assertEqual(surya_import_response.status, 200)
                self.assertEqual(
                    surya_import["result"]["hospital"],
                    "Surya Hospital",
                )
            connection.close()
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()
