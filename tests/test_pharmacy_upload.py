import http.client
import json
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from openpyxl import Workbook

from pharmacy import server as pharmacy_server


class PharmacyUploadTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.database_path_patch = patch.object(
            pharmacy_server, "DB_PATH", Path(self.temp_dir.name) / "pharmacy.db"
        )
        self.database_path_patch.start()
        pharmacy_server.init_db()
        self.httpd = ThreadingHTTPServer(
            ("127.0.0.1", 0), pharmacy_server.Handler
        )
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)
        self.database_path_patch.stop()
        self.temp_dir.cleanup()

    def test_legacy_nimms_haldoni_uploads_are_renamed(self):
        with pharmacy_server.connect() as connection:
            connection.executemany(
                """
                INSERT INTO uploads (
                    hospital, pharmacy, report_type, filename, sha256, row_count
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        pharmacy_server.LEGACY_NIMMS_HOSPITAL,
                        "Pharmacy", "sales", "legacy.csv",
                        "legacy-nimms-haldoni", 1,
                    ),
                    (
                        pharmacy_server.PREVIOUS_NIMMS_HOSPITAL,
                        "Pharmacy", "sales", "previous.csv",
                        "previous-nimms-haldoni", 1,
                    ),
                ],
            )

        pharmacy_server.init_db()

        with pharmacy_server.connect() as connection:
            hospitals = {
                row["hospital"] for row in connection.execute(
                    "SELECT hospital FROM uploads WHERE sha256 IN (?, ?)",
                    ("legacy-nimms-haldoni", "previous-nimms-haldoni"),
                )
            }
        self.assertEqual(hospitals, {pharmacy_server.HOSPITALS[1]})

    def _workbook(self, row_count):
        workbook = Workbook(write_only=True)
        sheet = workbook.create_sheet()
        sheet.append(["Bill Date", "Amount", "Product"])
        for index in range(row_count):
            sheet.append(["01/10/2026", index + 1, f"Product {index}"])
        output = BytesIO()
        workbook.save(output)
        return output.getvalue()

    def _post_batch(self, filename, content, pharmacy="IPD", hospital="Surya Hospital"):
        boundary = "pharmacy-upload-test-boundary"
        fields = [
            ("hospital", hospital),
            (
                "reports",
                json.dumps([{
                    "pharmacy": pharmacy,
                    "report_type": "sales",
                    "mapping": {
                        "date": "Bill Date",
                        "amount": "Amount",
                        "product": "Product",
                    },
                }]),
            ),
        ]
        body = bytearray()
        for name, value in fields:
            body.extend(
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
                f"{value}\r\n".encode("utf-8")
            )
        body.extend(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            "Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n".encode(
                "utf-8"
            )
        )
        body.extend(content)
        body.extend(f"\r\n--{boundary}--\r\n".encode("ascii"))

        connection = http.client.HTTPConnection(
            "127.0.0.1", self.httpd.server_port, timeout=60
        )
        connection.request(
            "POST",
            "/api/batch-import",
            body=bytes(body),
            headers={
                "Content-Type": f"multipart/form-data; boundary={boundary}",
                "Content-Length": str(len(body)),
            },
        )
        response = connection.getresponse()
        result = json.loads(response.read().decode("utf-8"))
        connection.close()
        return response.status, result

    def test_hospital_monthly_chart_includes_all_hospitals_and_pharmacies(self):
        opd_status, opd_result = self._post_batch(
            "sales-opd.xlsx", self._workbook(3), pharmacy="OPD"
        )
        ipd_status, ipd_result = self._post_batch(
            "sales-ipd.xlsx", self._workbook(2), pharmacy="IPD"
        )
        nimms_status, nimms_result = self._post_batch(
            "sales-nimms.xlsx", self._workbook(4),
            pharmacy="Pharmacy", hospital="NIMMS Multi Super Speciality Hospital (Haldoni)"
        )
        vedansh_status, vedansh_result = self._post_batch(
            "sales-vedansh.xlsx", self._workbook(1),
            pharmacy="Pharmacy", hospital="Vedansh Hospital (Dadri)"
        )
        dadri_status, dadri_result = self._post_batch(
            "sales-dadri.xlsx", self._workbook(2),
            pharmacy="Pharmacy", hospital="NIMMS Dadri"
        )
        self.assertEqual(opd_status, 201, opd_result)
        self.assertEqual(ipd_status, 201, ipd_result)
        self.assertEqual(nimms_status, 201, nimms_result)
        self.assertEqual(vedansh_status, 201, vedansh_result)
        self.assertEqual(dadri_status, 201, dadri_result)

        with pharmacy_server.connect() as connection:
            cursor = connection.execute(
                """INSERT INTO uploads
                   (hospital, pharmacy, report_type, filename, sha256, row_count)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (
                    "Surya Hospital",
                    "OPD",
                    "purchase",
                    "supplier-purchases.xlsx",
                    "supplier-purchases-test-hash",
                    1,
                ),
            )
            connection.execute(
                """INSERT INTO transactions
                   (upload_id, row_number, txn_date, amount, supplier)
                   VALUES (?, ?, ?, ?, ?)""",
                (cursor.lastrowid, 2, "2026-10-01", 25, "Test Supplier"),
            )

        connection = http.client.HTTPConnection(
            "127.0.0.1", self.httpd.server_port, timeout=10
        )
        connection.request(
            "GET",
            "/api/summary?start=2026-10-01&end=2026-10-31"
            "&compare_start=2025-10-01&compare_end=2025-10-31"
            "&hospital=Surya%20Hospital&pharmacy=OPD",
        )
        response = connection.getresponse()
        result = json.loads(response.read().decode("utf-8"))
        connection.close()

        self.assertEqual(response.status, 200, result)
        self.assertEqual(result["current"]["totals"]["sales"]["amount"], 6)
        self.assertEqual(
            result["current"],
            pharmacy_server.aggregate(
                "2026-10-01", "2026-10-31", "Surya Hospital", "OPD"
            ),
        )
        self.assertEqual(
            result["comparison"],
            pharmacy_server.aggregate(
                "2025-10-01", "2025-10-31", "Surya Hospital", "OPD"
            ),
        )
        self.assertEqual(
            result["trend"],
            pharmacy_server.trend(
                "2026-10-01", "2026-10-31", "Surya Hospital", "OPD"
            ),
        )
        self.assertEqual(result["earliest_date"], "2026-10-01")
        self.assertEqual(result["latest_date"], "2026-10-01")
        self.assertEqual(
            result["hospital_monthly"],
            pharmacy_server.hospital_monthly_trend(
                "2026-10-01", "2026-10-31", "all", "all"
            ),
        )
        monthly_sales = {
            point["hospital"]: point["sales"]
            for point in result["hospital_monthly"]
        }
        self.assertEqual(monthly_sales, {
            "Surya Hospital": 9,
            "NIMMS Multi Super Speciality Hospital (Haldoni)": 10,
            "Vedansh Hospital (Dadri)": 1,
            "NIMMS Dadri": 3,
        })

    def test_dashboard_export_data_endpoint_returns_required_payload(self):
        connection = http.client.HTTPConnection(
            "127.0.0.1", self.httpd.server_port, timeout=10
        )
        connection.request("GET", "/api/export-data")
        response = connection.getresponse()
        result = json.loads(response.read().decode("utf-8"))
        connection.close()

        self.assertEqual(response.status, 200, result)
        self.assertIn("hospitals", result)
        self.assertIn("NIMMS Dadri", result["hospitals"])
        self.assertEqual(result["pharmacies"]["NIMMS Dadri"], ["Pharmacy"])
        self.assertIn("earliest_date", result)
        self.assertIsNone(result["earliest_date"])
        self.assertIn("monthly", result)
        self.assertIn("daily", result)
        self.assertIn("suppliers", result)

    def test_large_xlsx_batch_import_streams_and_saves_every_row(self):
        row_count = 10_000
        status, result = self._post_batch(
            "sales-report.xlsx", self._workbook(row_count)
        )

        self.assertEqual(status, 201, result)
        self.assertEqual(result["row_count"], row_count)
        self.assertEqual(result["skipped_count"], 0)
        self.assertEqual(
            pharmacy_server.aggregate(
                "2026-10-01", "2026-10-31", "Surya Hospital", "IPD"
            )["totals"]["sales"]["rows"],
            row_count,
        )

    def test_repeated_date_parsing_uses_cached_result(self):
        pharmacy_server._parse_date_text.cache_clear()

        self.assertEqual(
            pharmacy_server.parse_date("01/10/2026"), "2026-10-01"
        )
        self.assertEqual(
            pharmacy_server.parse_date("01/10/2026"), "2026-10-01"
        )
        self.assertEqual(
            pharmacy_server._parse_date_text.cache_info().hits, 1
        )

    def test_preview_reads_only_headers_from_large_workbook(self):
        content = self._workbook(10_000)
        with patch.object(
            pharmacy_server,
            "_rows_as_records",
            side_effect=AssertionError("Preview must not scan transaction rows."),
        ):
            headers = pharmacy_server.inspect_report_headers(
                "sales-report.xlsx", content
            )

        self.assertEqual(headers, ["Bill Date", "Amount", "Product"])
