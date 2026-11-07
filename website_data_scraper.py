"""
NuvertOS Admission, Discharge & Service Report Automation (Selenium)
------------------------------------------------------------------------
Logs into NuvertOS, opens the Admission, Discharge, and Service reports in
that order, sets a date range + visit type for each (IPD for
Admission/Discharge, OPD for Service), clicks Search then Export, and saves
the downloaded .xlsx files into a hospital-specific folder with timestamped names.

SETUP (run once in Command Prompt):
    pip install selenium python-dotenv webdriver-manager

Create a file named ".env" in this same folder containing:
    SITE_USERNAME=your_email_here
    SITE_PASSWORD=your_password_here
    SURYA_SITE_USERNAME=your_surya_email_here
    SURYA_SITE_PASSWORD=your_surya_password_here

By default, each scheduled run scrapes both hospitals in sequence. Set
SCRAPER_HOSPITAL to a hospital name in the Windows environment to run only
that hospital. Exports and dashboard imports remain hospital-specific.
"""

import os
import sys
import time
import glob
import logging
from datetime import datetime, timedelta
from pathlib import Path

from dotenv import load_dotenv
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.chrome.service import Service
from webdriver_manager.chrome import ChromeDriverManager

# Capture an explicitly configured Windows/Task Scheduler override before
# loading .env, so an old single-hospital .env setting cannot limit scheduled
# runs to just one hospital.
HOSPITAL_OVERRIDE = os.environ.get("SCRAPER_HOSPITAL")
load_dotenv(Path(__file__).with_name(".env"))

# ---------------------- CONFIG ----------------------
LOGIN_URL = "https://nuvertos.com/home/"
ADMISSION_URL = "https://nuvertos.com/his/reports/admission"
DISCHARGE_URL = "https://nuvertos.com/his/reports/discharge"      # <-- confirm this is correct
SERVICE_URL = "https://nuvertos.com/his/reports/service"

HOSPITAL_CONFIGS = {
    "NIMMS Hospital": {
        "username_env": "SITE_USERNAME",
        "password_env": "SITE_PASSWORD",
        "folder_env": "DASHBOARD_SCRAPER_FOLDER",
        "default_folder": r"C:\Users\ASUS\Desktop\nvos_to_db",
    },
    "Surya Hospital": {
        "username_env": "SURYA_SITE_USERNAME",
        "password_env": "SURYA_SITE_PASSWORD",
        "folder_env": "SURYA_SCRAPER_FOLDER",
        "default_folder": r"C:\Users\ASUS\Desktop\ns to sdb",
    },
}
if HOSPITAL_OVERRIDE:
    requested_hospital = HOSPITAL_OVERRIDE.strip().casefold()
    HOSPITALS_TO_RUN = [
        hospital
        for hospital in HOSPITAL_CONFIGS
        if hospital.casefold() == requested_hospital
    ]
    if not HOSPITALS_TO_RUN:
        raise ValueError(
            "SCRAPER_HOSPITAL must be either NIMMS Hospital or Surya Hospital."
        )
else:
    HOSPITALS_TO_RUN = list(HOSPITAL_CONFIGS)

DASHBOARD_APP_DIR = os.getenv(
    "DASHBOARD_APP_DIR",
    r"C:\Users\ASUS\Downloads\rishu (2)\rishu",
)
HEADLESS = os.getenv("SCRAPER_HEADLESS", "1") == "1"

# How far back each scheduled run should pull data. Adjust as needed.
DAYS_BACK = 31  # TEMPORARY: widened for testing. Change back to 10 once confirmed working.
IPD_VISIT_TYPES = ("IPD",)     # used for the Admission and Discharge reports
SERVICE_VISIT_TYPES = ("OPD",)  # used for the Service report

# Waiting behaviour for large date ranges
SEARCH_TIMEOUT = 600      # max seconds to wait for a search to finish (10 min)
EXPORT_ATTEMPT_TIMEOUT = 120  # seconds to wait for the file after ONE Export click
EXPORT_RETRIES = 3            # if no file appears, re-search + re-click Export this many times
NO_DATA_CONFIRM_SECS = 5  # "No Data." must persist this long to be believed

# These are set for each hospital immediately before that hospital's run.
HOSPITAL_NAME = None
hospital_config = None
SAVE_FOLDER = None
USERNAME = None
PASSWORD = None


def configure_hospital(hospital_name):
    global HOSPITAL_NAME, hospital_config, SAVE_FOLDER, USERNAME, PASSWORD

    HOSPITAL_NAME = hospital_name
    hospital_config = HOSPITAL_CONFIGS[hospital_name]
    SAVE_FOLDER = os.getenv(
        hospital_config["folder_env"],
        hospital_config["default_folder"],
    )
    USERNAME = os.getenv(hospital_config["username_env"])
    PASSWORD = os.getenv(hospital_config["password_env"])
    os.makedirs(SAVE_FOLDER, exist_ok=True)

    for handler in logging.root.handlers[:]:
        logging.root.removeHandler(handler)
        handler.close()
    logging.basicConfig(
        filename=os.path.join(SAVE_FOLDER, "automation_log.txt"),
        level=logging.INFO,
        format="%(asctime)s - %(levelname)s - %(message)s",
    )


def start_driver():
    options = webdriver.ChromeOptions()
    if HEADLESS:
        options.add_argument("--headless=new")
    options.add_argument("--window-size=1920,1080")

    prefs = {
        "download.default_directory": SAVE_FOLDER,
        "download.prompt_for_download": False,
        "download.directory_upgrade": True,
        "safebrowsing.enabled": True,
    }
    options.add_experimental_option("prefs", prefs)

    service = Service(ChromeDriverManager().install())
    driver = webdriver.Chrome(service=service, options=options)

    # Headless Chrome blocks downloads unless explicitly allowed like this:
    driver.execute_cdp_cmd(
        "Page.setDownloadBehavior",
        {"behavior": "allow", "downloadPath": SAVE_FOLDER},
    )
    return driver


def login(driver, wait):
    driver.get(LOGIN_URL)
    time.sleep(2)  # give the page time to finish rendering

    # The "Welcome Back" login form may be a popup triggered by clicking the
    # "Login" button in the top-right nav, rather than showing automatically.
    try:
        wait.until(EC.visibility_of_element_located((By.ID, "email")))
    except Exception:
        login_nav_button = wait.until(
            EC.element_to_be_clickable((By.XPATH, "//*[normalize-space()='Login']"))
        )
        login_nav_button.click()
        time.sleep(1)

    email_field = wait.until(EC.visibility_of_element_located((By.ID, "email")))
    password_field = wait.until(EC.visibility_of_element_located((By.ID, "password")))

    email_field.send_keys(USERNAME)
    password_field.send_keys(PASSWORD)

    login_button = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "button.login-but")))
    login_button.click()

    # The site redirects straight to the dashboard after login, so waiting
    # for the URL to change away from the login page is the login signal.
    wait.until(EC.url_changes(LOGIN_URL))
    time.sleep(1)  # let the dashboard finish loading
    logging.info("Login successful")


def set_flatpickr_date(driver, field_name, date_str, date_format):
    """
    NuvertOS uses the flatpickr JS library for date fields. The real input is
    hidden, so we call flatpickr's own setDate() via JavaScript instead of
    send_keys — this also properly notifies Angular of the change.
    date_str must match date_format, e.g. "2026-09-01 00:00".
    """
    date_was_set = driver.execute_script(
        """
        var el = document.querySelector('input[name="' + arguments[0] + '"]');
        if (!el || !el._flatpickr) {
            return false;
        }
        el._flatpickr.setDate(arguments[1], true, arguments[2]);
        return true;
        """,
        field_name, date_str, date_format,
    )
    if not date_was_set:
        raise RuntimeError(f"Could not set the {field_name} report date.")
    time.sleep(0.3)


def select_visit_type(driver, desired_types=("IPD",)):
    """Clears whatever is selected in the 'visit type' multiselect, then checks
    only the box(es) you want."""
    container = driver.find_element(By.CSS_SELECTOR, 'ng-multiselect-dropdown[name="visit_type"]')

    while True:
        removes = container.find_elements(By.CSS_SELECTOR, ".selected-item a")
        if not removes:
            break
        driver.execute_script("arguments[0].click();", removes[0])
        time.sleep(0.2)

    container.find_element(By.CSS_SELECTOR, ".dropdown-btn").click()
    time.sleep(0.3)

    for visit_type in desired_types:
        items = container.find_elements(By.CSS_SELECTOR, ".dropdown-list .item2 li.multiselect-item-checkbox")
        for li in items:
            label = li.find_element(By.TAG_NAME, "div").text.strip()
            if label == visit_type:
                driver.execute_script("arguments[0].click();", li)
                time.sleep(0.2)
                break

    container.find_element(By.CSS_SELECTOR, ".dropdown-btn").click()


def count_data_rows(driver):
    """Counts real result rows (ignores empty rows and a 'No Data.' placeholder row)."""
    count = 0
    for row in driver.find_elements(By.CSS_SELECTOR, "table tbody tr"):
        try:
            text = "".join(row.text.lower().split())
        except Exception:
            continue
        if text and "nodata" not in text:
            count += 1
    return count


def wait_for_overlay_gone(driver, timeout=25, appear_grace=0):
    """
    Waits for the loading overlay to go away.
    appear_grace: first wait up to this many seconds for the overlay to
    APPEAR (right after clicking Search/Export it takes a moment to show up;
    without this, we'd see 'no overlay' and move on too early).
    """
    if appear_grace:
        appear_end = time.time() + appear_grace
        while time.time() < appear_end:
            if driver.find_elements(By.CSS_SELECTOR, ".black-overlay"):
                break
            time.sleep(0.2)

    end_time = time.time() + timeout
    while time.time() < end_time:
        if not driver.find_elements(By.CSS_SELECTOR, ".black-overlay"):
            return True
        time.sleep(0.5)
    return False


def safe_click(driver, wait, locator, retries=5, retry_delay=1.0):
    """Clicks an element, retrying if NuvertOS's loading overlay happens to
    still be up at the exact moment of the click (element_to_be_clickable
    can say yes a split second before a new overlay appears, or a split
    second before the previous one has actually finished fading)."""
    last_exception = None
    for _ in range(retries):
        wait_for_overlay_gone(driver, timeout=10)
        try:
            el = wait.until(EC.element_to_be_clickable(locator))
            el.click()
            return el
        except Exception as e:
            last_exception = e
            time.sleep(retry_delay)
    raise last_exception


def wait_for_search_to_finish(driver, timeout=SEARCH_TIMEOUT):
    """
    Returns True if real data rows loaded, False if the search genuinely
    returned nothing. Only waits as long as needed.
    """
    # 1) wait for the overlay to show up, then disappear (search running)
    wait_for_overlay_gone(driver, timeout=timeout, appear_grace=5)

    # 2) wait for real rows; accept "No Data." only if it stays stable
    end_time = time.time() + timeout
    no_data_since = None
    while time.time() < end_time:
        if count_data_rows(driver) > 0:
            time.sleep(1)  # let the table finish rendering
            return True

        # a new overlay may have appeared (slow/paged loading) -> keep waiting
        if driver.find_elements(By.CSS_SELECTOR, ".black-overlay"):
            no_data_since = None
        elif has_no_data(driver):
            if no_data_since is None:
                no_data_since = time.time()
            elif time.time() - no_data_since >= NO_DATA_CONFIRM_SECS:
                return False
        else:
            no_data_since = None
        time.sleep(0.5)

    raise TimeoutError("Report search did not complete before the timeout.")


def click_search(driver, wait):
    safe_click(driver, wait, (By.XPATH, "//button[normalize-space()='search']"))
    return wait_for_search_to_finish(driver)


def has_no_data(driver) -> bool:
    """NuvertOS shows 'No Data.' somewhere on the page when a search matches
    zero rows. Stripping ALL whitespace before comparing (rather than
    matching against a literal 'no data' with a normal space) guards
    against invisible-character gotchas like a non-breaking space where a
    normal space appears to be — a plain substring match on the raw text
    can silently fail against that even though it looks identical on
    screen."""
    try:
        body_text = driver.find_element(By.TAG_NAME, "body").text
        collapsed = "".join(body_text.lower().split())
        return "nodata" in collapsed
    except Exception:
        return False


def click_export(driver, wait):
    """One Export attempt: click Export and wait for the file to land.
    Polls the download folder directly (instead of waiting on the overlay),
    so a stuck overlay or a swallowed click can't make this hang forever."""
    before_files = set(glob.glob(os.path.join(SAVE_FOLDER, "*.xlsx")))
    safe_click(driver, wait, (By.XPATH, "//button[normalize-space()='Export']"))
    return wait_for_new_download(before_files, timeout=EXPORT_ATTEMPT_TIMEOUT)


def export_with_retries(driver, wait, report_name):
    """On big reports the first Export click sometimes does nothing until the
    search has been run again. If no file shows up, re-run Search and click
    Export again, instead of waiting forever."""
    for attempt in range(1, EXPORT_RETRIES + 1):
        try:
            if attempt > 1:
                msg = f"{report_name}: export attempt {attempt}/{EXPORT_RETRIES} - searching again first."
                logging.info(msg)
                print(msg)
                if not click_search(driver, wait):
                    logging.warning(f"{report_name}: re-search returned no data on attempt {attempt}.")
                    continue
            return click_export(driver, wait)
        except Exception as e:
            logging.warning(f"{report_name}: export attempt {attempt} failed: {e}")
            print(f"{report_name}: export attempt {attempt} failed, retrying...")
    raise RuntimeError(f"{report_name}: export failed after {EXPORT_RETRIES} attempts")


def wait_for_new_download(before_files, timeout=45):
    """Waits until a new .xlsx file appears in SAVE_FOLDER and finishes downloading."""
    end_time = time.time() + timeout
    new_file = None
    while time.time() < end_time:
        current_files = set(glob.glob(os.path.join(SAVE_FOLDER, "*.xlsx")))
        diff = current_files - before_files
        if diff:
            new_file = diff.pop()
            # make sure it's finished downloading (no .crdownload partner, stable size)
            if not os.path.exists(new_file + ".crdownload"):
                size1 = os.path.getsize(new_file)
                time.sleep(1)
                size2 = os.path.getsize(new_file)
                if size1 == size2:
                    return new_file
        time.sleep(0.5)
    raise TimeoutError("Export download did not complete in time")


def rename_download(filepath, report_name):
    timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    new_name = f"{report_name}_{timestamp}.xlsx"
    new_path = os.path.join(SAVE_FOLDER, new_name)
    # os.replace (unlike os.rename) overwrites the destination if it already
    # exists instead of raising FileExistsError — important on Windows,
    # where os.rename refuses to overwrite at all.
    os.replace(filepath, new_path)
    logging.info(f"Saved: {new_path}")
    print(f"Saved: {new_path}")
    return new_path


def run_report(driver, wait, report_url, report_name, date_from, date_to, visit_types):
    driver.get(report_url)
    time.sleep(1.5)  # let the Angular page finish rendering

    set_flatpickr_date(driver, "start_date", date_from, "Y-m-d H:i")
    set_flatpickr_date(driver, "end_date", date_to, "Y-m-d H:i:S")
    select_visit_type(driver, visit_types)

    has_data = click_search(driver, wait)
    print(f"{report_name}: has_data -> {has_data}")

    if not has_data:
        msg = f"{report_name}: no data found for {date_from} to {date_to} — skipping export."
        logging.info(msg)
        print(msg)
        return

    downloaded_file = export_with_retries(driver, wait, report_name)
    rename_download(downloaded_file, report_name)


def run_hospital(hospital_name):
    configure_hospital(hospital_name)
    driver = None
    try:
        logging.info(
            "Starting NuvertOS scraper for %s (headless=%s, output=%s).",
            HOSPITAL_NAME,
            HEADLESS,
            SAVE_FOLDER,
        )
        if not USERNAME or not PASSWORD:
            raise RuntimeError(
                f"{hospital_config['username_env']} and "
                f"{hospital_config['password_env']} must be configured "
                f"for {HOSPITAL_NAME}."
            )
        end = datetime.now()
        start = end - timedelta(days=DAYS_BACK)
        date_from = start.strftime("%Y-%m-%d 00:00")
        date_to = end.strftime("%Y-%m-%d 23:59:59")

        driver = start_driver()
        wait = WebDriverWait(driver, 15)
        login(driver, wait)
        run_report(driver, wait, ADMISSION_URL, "Admission", date_from, date_to, IPD_VISIT_TYPES)
        run_report(driver, wait, DISCHARGE_URL, "Discharge", date_from, date_to, IPD_VISIT_TYPES)
        run_report(driver, wait, SERVICE_URL, "Service", date_from, date_to, SERVICE_VISIT_TYPES)
    except Exception:
        logging.exception("Scraper automation failed; downloaded reports were retained.")
        if driver is not None:
            try:
                screenshot_path = os.path.join(SAVE_FOLDER, "error_screenshot.png")
                driver.save_screenshot(screenshot_path)
                print(
                    "Saved a screenshot of the browser state to: "
                    f"{screenshot_path}"
                )
            except Exception:
                logging.exception("Could not save an error screenshot.")
            try:
                debug_path = os.path.join(SAVE_FOLDER, "error_page_text.txt")
                with open(debug_path, "w", encoding="utf-8") as f:
                    f.write(driver.find_element(By.TAG_NAME, "body").text)
                print(f"Saved the page's raw text to: {debug_path}")
            except Exception:
                logging.exception("Could not save the browser page text.")
        raise
    finally:
        if driver is not None:
            try:
                driver.quit()
            except Exception:
                logging.exception("Could not close the scraper browser.")

    try:
        sys.path.insert(0, DASHBOARD_APP_DIR)
        import scraper_importer

        result = scraper_importer.import_scraper_folder(
            SAVE_FOLDER,
            hospital_name=HOSPITAL_NAME,
        )
    except Exception:
        logging.exception("Dashboard import failed; scraper reports were retained.")
        raise
    logging.info(
        "Dashboard import complete: %s source files and %s rows.",
        result["sourceFilesProcessed"],
        result["active_rows"],
    )
    print(
        "Dashboard import complete: "
        f"{result['active_rows']} recent rows and "
        f"{result['archived_rows']} archived rows."
    )
    for warning in result["cleanupWarnings"]:
        logging.warning(warning)


def main():
    failures = []
    for hospital_name in HOSPITALS_TO_RUN:
        try:
            run_hospital(hospital_name)
        except Exception as error:
            failures.append((hospital_name, error))
            print(f"{hospital_name} scrape/import failed: {error}")

    if failures:
        failed_hospitals = ", ".join(name for name, _ in failures)
        raise RuntimeError(
            f"Scrape/import failed for: {failed_hospitals}."
        ) from failures[0][1]


if __name__ == "__main__":
    main()