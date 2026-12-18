import json
import os
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

import auth
import pandas as pd
import server
from comparison import database
from pharmacy import server as pharmacy_server


class NoRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        return None


class ModuleSelectionRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp_directory = tempfile.TemporaryDirectory()
        self.auth_db_path_patch = patch.object(
            auth, "AUTH_DB_PATH", Path(self.temp_directory.name) / "dashboard_auth.db"
        )
        self.auth_db_path_patch.start()
        auth.reset_sessions()
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.DashboardHandler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = "http://127.0.0.1:{}".format(self.httpd.server_address[1])

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)
        auth.reset_sessions()
        self.auth_db_path_patch.stop()
        self.temp_directory.cleanup()

    def request(self, path, method="GET", payload=None, cookie=None, follow_redirects=True):
        headers = {}
        data = None
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if cookie:
            headers["Cookie"] = cookie
        request = Request(self.base_url + path, data=data, headers=headers, method=method)
        opener = None if follow_redirects else build_opener(NoRedirectHandler())
        try:
            response = opener.open(request, timeout=5) if opener else urlopen(request, timeout=5)
        except HTTPError as error:
            response = error
        return response.status, response.headers, response.read().decode("utf-8")

    def test_home_page_selects_hospital_or_pharmacy_and_has_login_controls(self):
        status, _, page = self.request("/")

        self.assertEqual(status, 200)
        self.assertIn('href="/dashboard"', page)
        self.assertIn('href="/pharmacy/"', page)
        self.assertIn('href="/opd-services/"', page)
        self.assertIn("Hospital performance", page)
        self.assertIn("Pharmacy performance", page)
        self.assertIn("OPD Services", page)
        self.assertIn("Open hospital", page)
        self.assertIn("Open pharmacy", page)
        self.assertIn("Open OPD services", page)
        self.assertIn('<article class="module-card hospital-card">', page)
        self.assertIn('<article class="module-card pharmacy-card">', page)
        self.assertIn('<article class="module-card opd-services-card">', page)
        self.assertIn(
            'class="module-link" href="/dashboard" aria-label="Open hospital dashboard"',
            page,
        )
        self.assertIn(
            'class="module-link" href="/pharmacy/" aria-label="Open pharmacy dashboard"',
            page,
        )
        self.assertIn(
            'class="module-link" href="/opd-services/" aria-label="Open OPD services dashboard"',
            page,
        )
        self.assertNotIn('target="_blank"', page)
        self.assertNotIn('<a class="module-card', page)
        self.assertNotIn("HOSPITAL MODULE", page)
        self.assertNotIn("PHARMACY MODULE", page)
        self.assertNotIn("For hospital operations teams", page)
        self.assertNotIn("For pharmacy &amp; supply teams", page)
        self.assertNotIn("What would you like to explore?", page)
        self.assertNotIn("CHOOSE A WORKSPACE", page)
        self.assertIn(
            '<h1 class="page-tagline">One dashboard for <span>everyday decisions.</span></h1>',
            page,
        )
        self.assertIn("VEDANSH GROUP OF HOSPITALS", page)
        self.assertLess(page.index("</header>"), page.index('class="page-tagline"'))
        self.assertLess(page.index('class="page-tagline"'), page.index('class="module-grid"'))
        self.assertNotIn(
            "Explore hospital operations and pharmacy performance",
            page,
        )
        for removed_text in (
            "VEDANSH MEDICARE · EXECUTIVE WORKSPACE",
            "Select a dashboard to get started.",
            "Select a module to get started",
            "Signed in as Dashboard",
            "VEDANSH MEDICARE PVT. LTD.",
        ):
            self.assertNotIn(removed_text, page)
        self.assertNotIn('id="signedInAs"', page)
        self.assertNotIn("YOUR WORKSPACE", page)
        self.assertNotIn("Two focused dashboards", page)
        self.assertIn('id="authToggle"', page)
        self.assertIn('id="authDialog"', page)
        self.assertNotIn("LOCAL DASHBOARD", page)

    def test_landing_page_styles_and_script_are_available(self):
        status, _, styles = self.request("/assets/module-selector.css")
        self.assertEqual(status, 200)
        self.assertIn("overflow-x: hidden", styles)
        self.assertIn("100svh", styles)
        self.assertIn("repeat(2, minmax(0, 1fr))", styles)
        self.assertIn("min-height: calc(100svh - 68px)", styles)
        self.assertIn(".page-tagline", styles)
        self.assertIn("grid-template-rows: auto auto", styles)
        self.assertNotIn(".brand-tagline", styles)
        self.assertIn("grid-template-columns: minmax(0, 1fr)", styles)
        self.assertIn(".module-link:focus-visible", styles)
        self.assertIn(".module-card:hover .module-link", styles)
        self.assertIn("margin: 17px 0 24px", styles)
        self.assertIn("prefers-reduced-motion: reduce", styles)

        status, _, script = self.request("/assets/module-selector.js")
        self.assertEqual(status, 200)
        self.assertIn("/api/auth/status", script)
        self.assertIn("/api/dev/version", script)
        self.assertNotIn("Signed in as", script)
        self.assertNotIn("signedInAs", script)

    def test_module_assets_are_served_from_their_module_folders(self):
        status, _, body = self.request("/assets/dashboard.js")
        self.assertEqual(status, 200)
        self.assertTrue(body)

        status, headers, _ = self.request(
            "/api/auth/setup",
            method="POST",
            payload={"username": "manager", "password": "private-pass-123"},
        )
        self.assertEqual(status, 201)
        cookie = headers.get("Set-Cookie").split(";", 1)[0]

        for path in (
            "/assets/dashboard.js",
            "/assets/dashboard.css",
            "/pharmacy/app.js",
            "/pharmacy/styles.css",
            "/opd-services/app.js",
            "/opd-services/styles.css",
        ):
            with self.subTest(path=path):
                status, _, body = self.request(path, cookie=cookie)
                self.assertEqual(status, 200)
                self.assertTrue(body)
                if path == "/pharmacy/app.js":
                    self.assertIn('["/pharmacy/styles.css", "/styles.css"]', body)
                    self.assertIn('["/pharmacy-api/export-data", "/api/export-data"]', body)
                    self.assertIn('fetchFirstAvailable(["/assets/vedansh-logo.png"])', body)
                    self.assertNotIn("daily: monthly.map", body)
                if path == "/opd-services/app.js":
                    self.assertIn("/api/opd-services", body)
                    self.assertIn("buildOfflineData", body)
                    self.assertIn("missing filter data", body)
                    self.assertIn("/api/export.csv?", body)
                    self.assertIn("fetchOfflineRecords", body)
                    self.assertIn("data.offlineRecords = await fetchOfflineRecords", body)
                    self.assertIn(
                        "offlineSnapshot.data.offlineRecords",
                        body,
                    )
                    self.assertIn("parseCsv", body)
                    self.assertIn(
                        '["opd", "service", "emergency", "daycare"].includes(type)',
                        body,
                    )

    def test_pharmacy_server_serves_its_assets_from_its_package(self):
        httpd = ThreadingHTTPServer(
            ("127.0.0.1", 0), pharmacy_server.Handler
        )
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            base_url = "http://127.0.0.1:{}".format(httpd.server_address[1])
            for path in ("/", "/app.js", "/styles.css"):
                with self.subTest(path=path):
                    with urlopen(base_url + path, timeout=5) as response:
                        self.assertEqual(response.status, 200)
                        content = response.read()
                        self.assertTrue(content)
                        if path in ("/", "/app.js"):
                            self.assertIn(b"NIMMS Dadri", content)
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)

    def test_pharmacy_database_initialization_creates_parent_directory(self):
        database_path = Path(self.temp_directory.name) / "nested" / "pharmacy.db"
        with patch.object(pharmacy_server, "DB_PATH", database_path):
            pharmacy_server.init_db()
            self.assertTrue(database_path.is_file())

    def test_comparison_data_paths_remain_at_project_root(self):
        project_root = Path(server.ROOT)
        self.assertEqual(database.DATABASE_PATH, project_root / "hospital_data.db")
        self.assertEqual(
            database.UPLOADS_DIR,
            project_root / "uploads" / "raw_reports",
        )

    def test_module_databases_keep_records_and_tables_separate(self):
        hospital_database = Path(self.temp_directory.name) / "hospital.db"
        pharmacy_database = Path(self.temp_directory.name) / "pharmacy.db"
        hospital_uploads = Path(self.temp_directory.name) / "hospital-uploads"
        with (
            patch.object(database, "DATABASE_PATH", hospital_database),
            patch.object(database, "UPLOADS_DIR", hospital_uploads),
            patch.object(pharmacy_server, "DB_PATH", pharmacy_database),
        ):
            server.validate_module_storage_isolation()
            database.init_database()
            pharmacy_server.init_db()
            database.save_hospital_data(
                pd.DataFrame([{"UHID": "HOSPITAL-ONLY"}]),
                "Isolation Test Hospital",
                "hospital.xlsx",
                b"hospital-only-report",
            )
            with pharmacy_server.connect() as connection:
                connection.execute(
                    """
                    INSERT INTO uploads (
                        hospital, pharmacy, report_type, filename, sha256, row_count
                    ) VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        "Surya Hospital",
                        "IPD",
                        "sales",
                        "pharmacy.xlsx",
                        "pharmacy-only-hash",
                        1,
                    ),
                )

            hospital_rows = database.load_all_hospital_data()
            self.assertEqual(set(hospital_rows["UHID"]), {"HOSPITAL-ONLY"})
            with pharmacy_server.connect() as connection:
                pharmacy_uploads = connection.execute(
                    "SELECT filename FROM uploads"
                ).fetchall()
                pharmacy_tables = {
                    row["name"] for row in connection.execute(
                        "SELECT name FROM sqlite_master WHERE type = 'table'"
                    )
                }
            self.assertEqual(
                [row["filename"] for row in pharmacy_uploads],
                ["pharmacy.xlsx"],
            )
            self.assertNotIn("hospital_data", pharmacy_tables)

            with database._connect() as connection:
                hospital_tables = {
                    row["name"] for row in connection.execute(
                        "SELECT name FROM sqlite_master WHERE type = 'table'"
                    )
                }
            self.assertIn("hospital_data", hospital_tables)
            self.assertNotIn("uploads", hospital_tables)

    def test_startup_rejects_shared_module_database_path(self):
        shared_database = Path(self.temp_directory.name) / "shared.db"
        with (
            patch.object(database, "DATABASE_PATH", shared_database),
            patch.object(pharmacy_server, "DB_PATH", shared_database),
        ):
            with self.assertRaisesRegex(RuntimeError, "separate database files"):
                server.validate_module_storage_isolation()

    def test_development_reload_status_is_quiet_when_disabled(self):
        with patch.dict(os.environ, {"DASHBOARD_DEV_RELOAD": ""}):
            status, _, body = self.request("/api/dev/version")
        self.assertEqual(status, 200)
        self.assertFalse(json.loads(body)["enabled"])

    def test_authentication_protects_both_modules_and_data_apis(self):
        for path in ("/dashboard", "/pharmacy/", "/opd-services/"):
            with self.subTest(path=path):
                status, headers, _ = self.request(path, follow_redirects=False)
                self.assertEqual(status, 303)
                self.assertEqual(headers.get("Location"), "/?login=required")

        for path in (
            "/api/dashboard",
            "/api/dashboard/hospital-kpis",
            "/pharmacy-api/summary",
            "/api/opd-services",
        ):
            with self.subTest(path=path):
                status, _, body = self.request(path)
                self.assertEqual(status, 401)
                self.assertIn("log in", body)

        status, headers, body = self.request(
            "/api/auth/setup",
            method="POST",
            payload={"username": "manager", "password": "private-pass-123"},
        )
        self.assertEqual(status, 201)
        cookie = headers.get("Set-Cookie").split(";", 1)[0]
        self.assertIn("HttpOnly", headers.get("Set-Cookie"))
        self.assertIn("SameSite=Strict", headers.get("Set-Cookie"))
        self.assertEqual(json.loads(body)["username"], "manager")

        with patch.object(
            server.dashboard_service,
            "get_opd_services",
            return_value={"hasData": False},
        ):
            status, _, body = self.request("/api/opd-services", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertFalse(json.loads(body)["hasData"])

        for path in ("/dashboard", "/pharmacy/", "/opd-services/"):
            with self.subTest(authenticated_path=path):
                status, _, page = self.request(path, cookie=cookie)
                self.assertEqual(status, 200)
                if path == "/dashboard":
                    self.assertNotIn('href="/opd-services/"', page)
                    for removed_text in (
                        "HOSPITAL PERFORMANCE",
                        "Hospital operations",
                        "A clear view of revenue, patient activity, services, and performance trends.",
                        "EXECUTIVE VIEW",
                    ):
                        self.assertNotIn(removed_text, page)
                elif path == "/opd-services/":
                    self.assertIn("OPD Services", page)
                    self.assertIn("/opd-services/app.js", page)
                    self.assertIn(
                        'src="/opd-services/app.js?v=service-date-6" defer',
                        page,
                    )
                    self.assertIn('id="downloadDashboardButton"', page)
                else:
                    for removed_text in (
                        "PHARMACY PERFORMANCE",
                        "Pharmacy overview",
                        "Explore sales, collections, purchasing activity, and supplier trends across facilities.",
                        "EXECUTIVE VIEW",
                    ):
                        self.assertNotIn(removed_text, page)

    def test_first_run_setup_login_and_logout(self):
        status, _, body = self.request("/api/auth/status")
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["setup_required"])

        status, _, _ = self.request(
            "/api/auth/setup",
            method="POST",
            payload={"username": "manager", "password": "short"},
        )
        self.assertEqual(status, 400)

        status, headers, _ = self.request(
            "/api/auth/setup",
            method="POST",
            payload={"username": "manager", "password": "private-pass-123"},
        )
        self.assertEqual(status, 201)
        setup_cookie = headers.get("Set-Cookie").split(";", 1)[0]

        status, _, _ = self.request(
            "/api/auth/setup",
            method="POST",
            payload={"username": "second", "password": "another-pass-456"},
        )
        self.assertEqual(status, 409)

        status, _, _ = self.request(
            "/api/auth/login",
            method="POST",
            payload={"username": "manager", "password": "wrong-password"},
        )
        self.assertEqual(status, 401)

        status, headers, _ = self.request(
            "/api/auth/login",
            method="POST",
            payload={"username": "manager", "password": "private-pass-123"},
        )
        self.assertEqual(status, 200)
        login_cookie = headers.get("Set-Cookie").split(";", 1)[0]
        self.assertNotEqual(setup_cookie, login_cookie)
        self.assertIn(
            f"Max-Age={auth.SESSION_LIFETIME_SECONDS}",
            headers.get("Set-Cookie"),
        )

        status, _, body = self.request("/api/auth/status", cookie=login_cookie)
        self.assertTrue(json.loads(body)["authenticated"])
        with auth._sessions_lock:
            auth._sessions.clear()
        status, _, body = self.request("/api/auth/status", cookie=login_cookie)
        self.assertTrue(json.loads(body)["authenticated"])

        status, headers, _ = self.request(
            "/api/auth/logout", method="POST", cookie=login_cookie
        )
        self.assertEqual(status, 200)
        self.assertIn("Max-Age=0", headers.get("Set-Cookie"))
        status, _, body = self.request("/api/auth/status", cookie=login_cookie)
        self.assertFalse(json.loads(body)["authenticated"])
        status, _, body = self.request("/api/auth/status", cookie=setup_cookie)
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["authenticated"])


if __name__ == "__main__":
    unittest.main()
