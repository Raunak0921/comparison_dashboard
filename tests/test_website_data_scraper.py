import unittest
from datetime import datetime
from unittest.mock import Mock, patch

from comparison import report_combiner
import website_data_scraper
from website_data_scraper import (
    _empty_report_workbook,
    _validate_visit_type_selection,
    _verify_visit_type_checkboxes,
    select_visit_type,
)


class WebsiteDataScraperTests(unittest.TestCase):
    def test_existing_hospitals_keep_their_four_report_plans(self):
        expected = ("Admission", "Discharge", "Service", "Bill")
        self.assertEqual(
            website_data_scraper.HOSPITAL_CONFIGS[
                "NIMMS Multi Super Speciality Hospital"
            ]["reports"],
            expected,
        )
        self.assertEqual(
            website_data_scraper.HOSPITAL_CONFIGS["Surya Hospital"]["reports"],
            expected,
        )

    def test_hospital_report_plans_and_output_folders(self):
        self.assertEqual(
            website_data_scraper.HOSPITAL_CONFIGS["NIMMS Dadri"]["reports"],
            ("Admission", "Discharge", "Service", "Bill"),
        )
        self.assertEqual(
            website_data_scraper.HOSPITAL_CONFIGS["NIMMS Dadri"]["default_folder"],
            r"C:\Users\ASUS\Desktop\novs_to_ndb",
        )
        self.assertEqual(
            website_data_scraper.HOSPITAL_CONFIGS["Vedansh Hospital"]["reports"],
            ("Admission", "Discharge", "Service"),
        )
        self.assertEqual(
            website_data_scraper.HOSPITAL_CONFIGS["Vedansh Hospital"]["default_folder"],
            r"C:\Users\ASUS\Desktop\nvos_to_vdb",
        )

    def test_login_retries_once_then_succeeds(self):
        driver = Mock()
        wait = Mock()
        with (
            patch.object(
                website_data_scraper,
                "_login_once",
                side_effect=[RuntimeError("transient login error"), None],
            ) as login_once,
            patch.object(website_data_scraper.time, "sleep"),
        ):
            website_data_scraper.login(driver, wait)

        self.assertEqual(login_once.call_count, 2)

    def test_login_reports_failure_after_retry(self):
        with (
            patch.object(
                website_data_scraper,
                "_login_once",
                side_effect=RuntimeError("login rejected"),
            ) as login_once,
            patch.object(website_data_scraper.time, "sleep"),
        ):
            with self.assertLogs(level="ERROR"):
                with self.assertRaisesRegex(
                    RuntimeError, "failed after two attempts"
                ):
                    website_data_scraper.login(Mock(), Mock())

        self.assertEqual(login_once.call_count, 2)

    def test_run_report_verifies_checkbox_state_before_export(self):
        driver = Mock()
        wait = Mock()
        with (
            patch.object(website_data_scraper, "set_flatpickr_date"),
            patch.object(website_data_scraper, "select_visit_type") as select_types,
            patch.object(website_data_scraper, "click_search", return_value=True),
            patch.object(website_data_scraper, "_verify_visit_type_checkboxes") as verify,
            patch.object(
                website_data_scraper, "export_with_retries",
                return_value="download.xlsx",
            ),
            patch.object(
                website_data_scraper, "rename_download",
                return_value="Admission_2026-12-23.xlsx",
            ),
            patch.object(website_data_scraper.time, "sleep"),
        ):
            result = website_data_scraper.run_report(
                driver,
                wait,
                website_data_scraper.ADMISSION_URL,
                "Admission",
                "2026-11-23 00:00",
                "2026-12-23 23:59:59",
                ("IPD",),
            )

        select_types.assert_called_once_with(
            driver, ("IPD",), clear_select_all=False,
        )
        verify.assert_called_once_with(driver, ("IPD",))
        self.assertEqual(result, "Admission_2026-12-23.xlsx")

    def test_scrape_date_range_includes_31_calendar_days(self):
        date_from, date_to = website_data_scraper._scrape_date_range(
            datetime(2026, 12, 7, 11, 0),
            30,
        )

        self.assertEqual(date_from, "2026-11-07 00:00")
        self.assertEqual(date_to, "2026-12-07 23:59:59")

    def test_visit_type_selection_accepts_only_requested_types(self):
        _validate_visit_type_selection([" IPD "], ("ipd",))

    def test_visit_type_selection_rejects_extra_report_types(self):
        with self.assertRaisesRegex(RuntimeError, "refusing to export"):
            _validate_visit_type_selection(["IPD", "OPD"], ("IPD",))

    def test_service_report_selects_opd_daycare_and_emergency(self):
        desired = ("OPD", "Daycare", "Emergency")
        self.assertEqual(website_data_scraper.SERVICE_VISIT_TYPES, desired)
        _validate_visit_type_selection(
            [" OPD ", "Daycare", "Emergency"],
            website_data_scraper.SERVICE_VISIT_TYPES,
        )

    def test_bill_report_selects_ipd_daycare_and_emergency(self):
        desired = ("IPD", "Daycare", "Emergency")
        self.assertEqual(website_data_scraper.BILL_VISIT_TYPES, desired)
        _validate_visit_type_selection(
            ["IPD", "Daycare", "Emergency"],
            website_data_scraper.BILL_VISIT_TYPES,
        )

    def test_visit_type_selection_clears_select_all_before_selecting_ipd(self):
        class FakeCheckbox:
            def __init__(self, option):
                self.option = option

            def is_selected(self):
                return self.option.selected

        class FakeLabel:
            def __init__(self, text):
                self.text = text

        class FakeOption:
            def __init__(self, label, selected=False):
                self.label = label
                self.selected = selected
                self.checkbox = FakeCheckbox(self)

            def find_element(self, *_):
                return FakeLabel(self.label)

            def find_elements(self, *_):
                return [self.checkbox]

        class FakeButton:
            def click(self):
                pass

        class FakeContainer:
            def __init__(self):
                self.select_all = FakeOption("Select All", selected=True)
                self.types = [
                    FakeOption("IPD", selected=True),
                    FakeOption("OPD", selected=True),
                ]

            def find_element(self, *_):
                return FakeButton()

            def find_elements(self, by, selector):
                if ".item1" in selector:
                    return [self.select_all]
                return self.types

        class FakeDriver:
            def __init__(self):
                self.container = FakeContainer()

            def find_element(self, *_):
                return self.container

            def execute_script(self, _script, option):
                if option is self.container.select_all:
                    option.selected = not option.selected
                    for item in self.container.types:
                        item.selected = option.selected
                else:
                    option.selected = not option.selected

        driver = FakeDriver()
        with patch.object(website_data_scraper.time, "sleep"):
            select_visit_type(driver, ("IPD",), clear_select_all=True)

        self.assertFalse(driver.container.select_all.selected)
        self.assertEqual(
            [item.label for item in driver.container.types if item.selected],
            ["IPD"],
        )

    def test_post_search_checkbox_verification_rejects_stale_ipd_chip(self):
        class FakeCheckbox:
            def __init__(self, selected):
                self.selected = selected

            def is_selected(self):
                return self.selected

        class FakeLabel:
            def __init__(self, text):
                self.text = text

        class FakeOption:
            def __init__(self, label, selected):
                self.label = label
                self.checkbox = FakeCheckbox(selected)

            def find_element(self, *_):
                return FakeLabel(self.label)

            def find_elements(self, *_):
                return [self.checkbox]

        class FakeButton:
            def click(self):
                pass

        class FakeContainer:
            def find_element(self, *_):
                return FakeButton()

            def find_elements(self, _, selector):
                if ".item1" in selector:
                    return [FakeOption("Select All", True)]
                return [
                    FakeOption("IPD", True),
                    FakeOption("OPD", True),
                ]

        class FakeDriver:
            def find_element(self, *_):
                return FakeContainer()

        with patch.object(website_data_scraper.time, "sleep"):
            with self.assertRaisesRegex(RuntimeError, "refusing to export"):
                _verify_visit_type_checkboxes(FakeDriver(), ("IPD",))

    def test_empty_discharge_report_is_recognized_without_creating_rows(self):
        merged, report = report_combiner.combine_reports([
            (
                "Discharge_2026-12-02_12-00-00.xlsx",
                _empty_report_workbook("Discharge"),
            ),
        ])

        self.assertEqual(report[0]["detected_kind"], "Discharge")
        self.assertEqual(report[0]["rows_read"], 0)
        self.assertTrue(merged.empty)


if __name__ == "__main__":
    unittest.main()
