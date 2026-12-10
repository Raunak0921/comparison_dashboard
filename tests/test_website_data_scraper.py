import unittest
from datetime import datetime
from unittest.mock import patch

from comparison import report_combiner
import website_data_scraper
from website_data_scraper import (
    _empty_report_workbook,
    _validate_visit_type_selection,
    _verify_visit_type_checkboxes,
    select_visit_type,
)


class WebsiteDataScraperTests(unittest.TestCase):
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
