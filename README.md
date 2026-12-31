# Vedansh Group of Hospitals Executive Dashboard

A local dashboard for hospital reporting, comparison, prediction, and pharmacy analytics.

## Run locally on Windows

Requires Python 3.13.

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python dev_server.py
```

The module-selection dashboard opens in your browser after the server starts
(or visit <http://127.0.0.1:8010>) to select the Hospital, Pharmacy, or OPD
Services module.
On first visit, create a dashboard username and password. All modules and their
data endpoints require login; use **Log out** in the top-right corner when
finished. The password is stored locally as a salted hash in
`dashboard_auth.db`; login sessions are stored locally, survive server
restarts, and expire after 30 days. Keep the dashboard on this computer and do
not expose it to the public internet.
The main, Room Category, Pharmacy, and OPD Services dashboards display
financial amounts in rupees (₹). The Comparison dashboard, including its
forecasts and exports, displays amounts in crores (Cr), with up to seven
decimal places to preserve the full amount. Imported and stored amounts remain
in rupees.
The application creates `hospital_data.db` locally the first time it starts.
It also creates `pharmacy.db` beside the application on first start. Set
`HOSPITAL_DB_PATH` or `PHARMACY_DB_PATH` to move either module's database;
their parent directories are created automatically. Hospital report files are
stored separately under `uploads/raw_reports/` by default; set
`HOSPITAL_UPLOADS_DIR` to move that storage. Hospital and Pharmacy must use
different database files, and startup stops with an explicit error if both
database paths resolve to the same file.
The pharmacy API is started alongside the dashboard server on
`127.0.0.1:8001`; do not start `pharmacy/server.py` separately while the
combined server is running.

`dev_server.py` watches Python and frontend files during local development.
Changes to Python code restart the server automatically; changes to frontend
files reload the open dashboard automatically. Run `python server.py` instead
if you do not want automatic reloads. To enable this after running the regular
server, stop it once and launch `python dev_server.py`; subsequent code edits
will reload automatically.

## Project layout

- `comparison/` contains the Hospital/Comparison Python services, dashboard
  assets, and the comparison update utility.
- `pharmacy/` contains the Pharmacy API server and its frontend assets.
- `opd_services/` contains the OPD Services dashboard assets.
- `server.py` and `dev_server.py` are shared entry points that start and serve
  the modules. `static/` contains the shared module selector and branding.
- Local databases and report uploads remain in their existing locations; moving
  source files does not move or delete that data.

Raw admission, discharge, and service reports are stored under the local
`uploads/raw_reports/` directory and combined into a separate dataset for the
selected hospital. The upload-management API can list reports with
`GET /api/uploads?hospitalName=...`, and include or remove reports with
`POST /api/uploads/include` and `POST /api/uploads/delete`. These files and
the database are local application data and must not be committed.
Manual historical reports can be combined with rolling scraper reports.
Matching File Id/UHID pairs prefer the report whose date coverage contains the
other matching reports, then the last-uploaded version; distinct visits on the
same date remain included. A newer service report with the same filename
replaces older rows within its covered date range. Other overlapping service
rows are deduplicated by their details and timestamps.
Numeric File Id and UHID cells formatted with leading zeroes in `.xlsx` reports
keep those displayed zeroes when imported.

Select multiple reports in the file picker to upload them together. The
dashboard's date pickers and Year/Month choices use event dates from included
data for the selected hospital. Picker dates before 2000 or more than 366 days
in the future are excluded; Discharge rows use DOD, Admission rows use DOA, and
OPD, Emergency, and Daycare rows use Service Date when available. Older rows
without Service Date fall back to DOA. These picker bounds do not remove
records: Full Range continues to include all saved rows, including rows with
outlier dates.

The Hospital dashboard's **Room Category Dashboard** uses the `Room Category`
field from uploaded discharge reports to summarize discharges, patients, bed
days, revenue, and department/doctor breakdowns. Occupancy uses reported bed
days against the configured capacities: Surya Hospital has 100 beds, NIMMS
Multi super speciality hospital has 61, NIMMS Dadri has 50, and Vedansh
Hospital has 90. The All Hospitals view uses the combined 301 beds. NIMMS
Dadri's 50 beds are allocated as NICU 16, PICU 5, HDU 4, Semi Private 6,
Private 5, General Ward 9, and Emergency 5. Dadri Daycare, General Ward 1st,
and General Ward 2nd records are grouped under General Ward; Economy@12hr is
grouped under Emergency. Other room categories retain their report names and
have no configured capacity unless explicitly allocated. Room-category
occupancy uses the supplied bed counts for configured hospitals and room
categories. NIMMS Dadri and Vedansh Hospital
each have a monthly revenue target of ₹5,000,000, included in the All Hospitals
target. The per-room
**Total Patients** KPI and its
patient breakdowns count discharge rows so they match the discharge-report
counts; repeat visits are counted once per discharge record.
The financial-position-by-panel chart's Collection series uses the
`Settlement Amount Received` field from discharge reports. For the panel named
Cash, a blank received amount falls back to Service Final Amount minus Cash Due;
Pending uses Cash Due for Cash and Credit Due for other panels. Reports without
the received-amount column show zero collection.
In Panel comparisons, select a grouped panel category (such as TPA, Ayushman,
ECHS, CAPF, or CGHS) to expand its original panel names and the currently
selected measure (admissions, discharges, OPD consultations/services, or
revenue) by hospital or period.

The OPD Services module uses all saved OPD, Emergency, and Daycare rows from
included hospital service reports. It filters by Service Date when available
(falling back to DOA for older rows) and provides revenue and service KPIs,
category/service breakdowns, and revenue/service-count breakdowns by doctor,
department, and panel. Full-range totals and downloaded HTML retain rows with
missing event dates or dates outside the date-picker bounds; explicit date
filters include only rows whose event dates fall within the selected range.
Use a chart's Full view control to see every
category. Upload or include the NIMMS Multi Super Speciality Hospital and
Surya service reports in the Hospital dashboard's Manage data panel to make
their data available here.

## NuvertOS scraper storage

The existing Windows Task Scheduler task can run `website_data_scraper.py`
once at 10:30; no second schedule is needed. By default, each run scrapes
NIMMS Multi Super Speciality Hospital, Surya Hospital, NIMMS Dadri, and Vedansh
Hospital sequentially. Each hospital is imported into its own dashboard
dataset. NIMMS Dadri downloads Admission, Discharge, Service, and Bill reports;
Vedansh downloads Admission, Discharge, and Service only. The original NIMMS
and Surya configurations continue to download all four reports.

Put each hospital's NuvertOS username and password in the `.env` file next to
`website_data_scraper.py`. Use the matching environment variable names below;
do not put real credentials in source code or commit the `.env` file:

```text
SITE_USERNAME=...
SITE_PASSWORD=...
SURYA_SITE_USERNAME=...
SURYA_SITE_PASSWORD=...
NIMMS_DADRI_SITE_USERNAME=...
NIMMS_DADRI_SITE_PASSWORD=...
VEDANSH_SITE_USERNAME=...
VEDANSH_SITE_PASSWORD=...
```

The currently registered task invokes
`C:\Users\ASUS\Downloads\website_data_scraper.py`; keep that copy in sync with
the repository version.

Set `SCRAPER_DAYS_BACK=0` to scrape only the current date; the default is 30
days back plus today, for 31 calendar days total. For NIMMS Multi super
speciality hospital Admission, the scraper clears any Select All state and
verifies the selected visit-type checkboxes both before and after Search,
refusing to export if the state changes. It also records a header-only report
when a successful search returns no data, so a complete daily batch can still
be imported without adding report rows. Set
`SCRAPER_EXPORT_ATTEMPTS=1` to avoid retrying an export during a cautious
one-pass run.

The report importer identifies Service reports by their Service Date and
service fields, even when the workbook also contains File Id and DOA columns.
It preserves Service Date and marks imported rows as `Type = Service`. This
keeps service rows out of Admission counts and makes them available to OPD
revenue and charts.

The default dashboard path is
`C:\Users\ASUS\Downloads\rishu (2)\rishu`; set `DASHBOARD_APP_DIR` if the
project is installed elsewhere. NIMMS Multi Super Speciality Hospital reports
default to `C:\Users\ASUS\Desktop\nvos_to_db`; Surya reports default to
`C:\Users\ASUS\Desktop\ns to sdb`; NIMMS Dadri reports default to
`C:\Users\ASUS\Desktop\novs_to_ndb`; Vedansh reports default to
`C:\Users\ASUS\Desktop\nvos_to_vdb`. Set the corresponding
`DASHBOARD_SCRAPER_FOLDER`, `SURYA_SCRAPER_FOLDER`,
`NIMMS_DADRI_SCRAPER_FOLDER`, or `VEDANSH_SCRAPER_FOLDER` environment variable
if a folder is moved. A `SCRAPER_HOSPITAL` value explicitly set in the
Windows/Task Scheduler environment runs only that hospital; without it, all
four are run. The scraper uses headless Chrome by default so it can run
unattended; set `SCRAPER_HEADLESS=0` only when running interactively. If a
NuvertOS login attempt fails, it retries once before reporting an error.

The importer recognizes timestamped report workbooks and selects only the
newest complete batch. Dadri requires all four reports; Vedansh requires
Admission, Discharge, and Service and ignores Bill reports. Other hospitals
keep their existing behavior, where Bill is optional. Other recognized files
in the scraper folder are never imported. That batch replaces the active
scraper window while separately uploaded reports are preserved. When the
window advances, dates that fall before the new window are saved in
`uploads/raw_reports/scraper_archive/` as per-day Parquet files and remain part
of dashboard charts and date filters. Existing archive days are retained and
merged rather than discarded on later imports. The workbooks are combined
through the same report-combining path used by manual uploads. Recognized inbox
workbooks up through the imported batch date are removed only after the
replacement and archive have been persisted successfully; newer files remain
available for a later import.

Scraper status, the latest complete batch, and the manual **Import reports**
retry action are available inside **Manage data**. If an import fails, source
workbooks remain in the scraper folder for retry. The database and downloaded
workbooks are local application data and must not be committed.

## Keep hospital data private

This application can store patient-identifying information and uploaded
hospital reports in its local database. Do not commit the database, source
spreadsheets, CSV files, generated reports, or downloaded interactive HTML
exports. The `.gitignore` excludes common local data files, but review every
file before publishing because ignore rules cannot protect files already
tracked by Git.

The dashboard is intended for local use. Do not expose it to the public
internet or use it with real patient data on a public hosting service without
appropriate authentication, access controls, and privacy review.
