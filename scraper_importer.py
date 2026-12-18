from __future__ import annotations

import hashlib
import itertools
import os
import re
import threading
import tempfile
from datetime import date, datetime, timedelta
from pathlib import Path

import pandas as pd
from openpyxl import Workbook, load_workbook

try:
    from comparison import backend, database, dashboard_service, report_combiner
except ImportError:  # compatibility for older single-folder layouts
    import backend
    import database
    import dashboard_service
    import report_combiner

HOSPITAL_NAME = "NIMMS Multi Super Speciality Hospital"
_LEGACY_NIMMS_HOSPITAL_NAME = "NIMMS Hospital"
_PREVIOUS_NIMMS_HOSPITAL_NAME = "NIMMS Multi super speciality hospital"
SUPPORTED_HOSPITALS = ("NIMMS Multi Super Speciality Hospital", "Surya Hospital")
PROJECT_ROOT = Path(__file__).resolve().parent
DEFAULT_SCRAPER_FOLDER = Path.home() / "Desktop" / "nvos_to_db"
DEFAULT_SURYA_SCRAPER_FOLDER = Path.home() / "Desktop" / "ns to sdb"
DEFAULT_DAILY_ARCHIVE_FOLDER = (
    Path.home() / "Desktop" / "Hospital Daily Archives"
)
DAILY_ARCHIVE_SHEETS = {
    HOSPITAL_NAME: "NIMMS Multi Super Speciality",
    "Surya Hospital": "Surya Hospital",
}
DAILY_ARCHIVE_HOSPITALS = tuple(DAILY_ARCHIVE_SHEETS.values())
_DAILY_ARCHIVE_LOCK = threading.Lock()


def save_daily_scraper_archive(
    hospital_name,
    archive_date,
    source_reports,
    archive_folder=None,
):
    """Save one day's normalized report rows to that hospital's workbook sheet."""
    hospital_name = _normalize_hospital_name(hospital_name)
    if isinstance(archive_date, str):
        archive_date = date.fromisoformat(archive_date)
    if not isinstance(archive_date, date):
        raise ValueError("archive_date must be a date or ISO date string.")

    source_reports = list(source_reports)
    if len(source_reports) != len(REPORT_KINDS):
        raise ValueError("A daily archive requires all three scraper reports.")
    rows, report = report_combiner.combine_reports(source_reports)
    kinds = [item["detected_kind"] for item in report]
    if sorted(kinds) != sorted(REPORT_KINDS):
        raise ValueError(
            "Daily archive reports were not recognized as one each of "
            "Admission, Discharge, and Service."
        )

    event_dates = backend.comparison_event_dates(rows)
    archive_timestamp = pd.Timestamp(archive_date)
    daily_rows = rows.loc[event_dates.dt.normalize().eq(archive_timestamp)].copy()
    daily_rows.insert(0, "Archive Date", archive_date.isoformat())
    daily_rows.insert(
        1,
        "Report Type",
        daily_rows["Type"].replace({"OPD": "Service"}),
    )
    columns = ["Archive Date", "Report Type", *report_combiner.OUTPUT_COLUMNS]
    daily_rows = daily_rows.reindex(columns=columns)

    output_folder = Path(
        archive_folder
        or os.environ.get("SCRAPER_DAILY_ARCHIVE_DIR")
        or DEFAULT_DAILY_ARCHIVE_FOLDER
    ).expanduser().resolve()
    output_folder.mkdir(parents=True, exist_ok=True)
    archive_path = output_folder / f"{archive_date.isoformat()}.xlsx"

    with _DAILY_ARCHIVE_LOCK:
        if archive_path.exists():
            workbook = load_workbook(archive_path)
            for previous_name in (
                _LEGACY_NIMMS_HOSPITAL_NAME,
                _PREVIOUS_NIMMS_HOSPITAL_NAME,
            ):
                if workbook.sheetnames == [previous_name, "Surya Hospital"]:
                    workbook[previous_name].title = DAILY_ARCHIVE_SHEETS[HOSPITAL_NAME]
            if workbook.sheetnames != list(DAILY_ARCHIVE_HOSPITALS):
                workbook.close()
                raise ValueError(
                    f"Existing daily archive has unexpected sheets: "
                    f"{archive_path}."
                )
        else:
            workbook = Workbook()
            workbook.remove(workbook.active)
            for name in DAILY_ARCHIVE_HOSPITALS:
                workbook.create_sheet(name)

        worksheet = workbook[DAILY_ARCHIVE_SHEETS[hospital_name]]
        if worksheet.max_row:
            worksheet.delete_rows(1, worksheet.max_row)
        worksheet.append(columns)
        for values in daily_rows.itertuples(index=False, name=None):
            worksheet.append([
                _excel_cell_value(value)
                for value in values
            ])

        temporary_path = None
        try:
            with tempfile.NamedTemporaryFile(
                prefix=f".{archive_date.isoformat()}-",
                suffix=".tmp.xlsx",
                dir=output_folder,
                delete=False,
            ) as temporary_file:
                temporary_path = Path(temporary_file.name)
            try:
                workbook.save(temporary_path)
            finally:
                workbook.close()
            os.replace(temporary_path, archive_path)
        finally:
            if temporary_path is not None and temporary_path.exists():
                temporary_path.unlink()

    row_counts = {
        report_type: int(daily_rows["Report Type"].eq(report_type).sum())
        for report_type in ("Admission", "Discharge", "Service")
    }
    return {
        "hospital": hospital_name,
        "archive_date": archive_date.isoformat(),
        "archive_path": str(archive_path),
        "row_count": len(daily_rows),
        "row_counts": row_counts,
    }


def _excel_cell_value(value):
    if pd.isna(value):
        return None
    if isinstance(value, pd.Timestamp):
        return value.to_pydatetime()
    if hasattr(value, "item"):
        return value.item()
    return value


def _normalize_hospital_name(hospital_name):
    normalized = str(hospital_name or HOSPITAL_NAME).strip().casefold()
    if normalized == _LEGACY_NIMMS_HOSPITAL_NAME.casefold():
        return HOSPITAL_NAME
    for supported_hospital in SUPPORTED_HOSPITALS:
        if normalized == supported_hospital.casefold():
            return supported_hospital
    raise ValueError(
        "Scraper imports are available for NIMMS Multi Super Speciality Hospital and Surya Hospital."
    )


def _default_scraper_folder_candidates(hospital_name):
    env_name = (
        "DASHBOARD_SCRAPER_FOLDER"
        if hospital_name == "NIMMS Multi Super Speciality Hospital"
        else "SURYA_SCRAPER_FOLDER"
    )
    env_value = os.environ.get(env_name)
    if env_value:
        yield Path(env_value).expanduser()

    if hospital_name == "Surya Hospital":
        yield DEFAULT_SURYA_SCRAPER_FOLDER
        return

    yield Path.home() / "Desktop" / "nvos_to_db"
    yield Path.home() / "Downloads" / "nvos_to_db"
    yield PROJECT_ROOT / "nvos_to_db"
    yield PROJECT_ROOT / "scraper_uploads"
    yield PROJECT_ROOT / "downloads" / "nvos_to_db"
    yield DEFAULT_SCRAPER_FOLDER


def _resolve_scraper_folder(hospital_name):
    if hospital_name == "Surya Hospital":
        env_value = os.environ.get("SURYA_SCRAPER_FOLDER")
        if env_value:
            return Path(env_value).expanduser().resolve()
        return DEFAULT_SURYA_SCRAPER_FOLDER.expanduser().resolve()

    seen = set()
    for candidate in _default_scraper_folder_candidates(hospital_name):
        if not candidate:
            continue
        resolved = candidate.expanduser().resolve()
        key = str(resolved)
        if key in seen:
            continue
        seen.add(key)
        if resolved.exists() and resolved.is_dir():
            return resolved
    return DEFAULT_SCRAPER_FOLDER.expanduser().resolve()


SCRAPER_FOLDER = _resolve_scraper_folder(HOSPITAL_NAME)
REPORT_PATTERN = re.compile(
    r"^(Admission|Discharge|Service)_(\d{4}-\d{2}-\d{2})_"
    r"(\d{2}-\d{2}-\d{2})\.xlsx$",
    re.IGNORECASE,
)
REPORT_KINDS = ("Admission", "Discharge", "Service")
MAX_BATCH_SPAN = timedelta(hours=2)
_IMPORT_LOCK = threading.Lock()


def _report_files(folder):
    if not folder.is_dir():
        return []
    files = []
    for path in folder.iterdir():
        match = REPORT_PATTERN.fullmatch(path.name)
        if not match or not path.is_file():
            continue
        timestamp = datetime.strptime(
            f"{match.group(2)}_{match.group(3)}", "%Y-%m-%d_%H-%M-%S"
        )
        files.append({
            "path": path,
            "file_name": path.name,
            "kind": match.group(1).title(),
            "run_date": match.group(2),
            "timestamp": timestamp,
            "size": path.stat().st_size,
        })
    return sorted(files, key=lambda item: (item["timestamp"], item["file_name"]))


def _latest_complete_batch(files):
    grouped = {}
    for item in files:
        grouped.setdefault(item["run_date"], {}).setdefault(
            item["kind"], []
        ).append(item)

    for run_date in sorted(grouped, reverse=True):
        kinds = grouped[run_date]
        if not all(kind in kinds for kind in REPORT_KINDS):
            continue
        best = None
        for choices in itertools.product(
            *(kinds[kind] for kind in REPORT_KINDS)
        ):
            timestamps = [item["timestamp"] for item in choices]
            span = max(timestamps) - min(timestamps)
            if span > MAX_BATCH_SPAN:
                continue
            candidate = (max(timestamps), -span.total_seconds(), choices)
            if best is None or candidate[:2] > best[:2]:
                best = candidate
        if best is not None:
            return list(best[2])
    return []


def _uploaded_hashes(hospital_name):
    return {
        item["content_hash"]
        for item in database.list_report_uploads(hospital_name)
    }


def _folder_for_hospital(hospital_name):
    if hospital_name == HOSPITAL_NAME:
        return SCRAPER_FOLDER
    return _resolve_scraper_folder(hospital_name)


def get_scraper_status(folder=None, hospital_name=HOSPITAL_NAME):
    hospital_name = _normalize_hospital_name(hospital_name)
    folder = Path(folder) if folder is not None else _folder_for_hospital(hospital_name)
    files = _report_files(folder)
    batch = _latest_complete_batch(files)
    known_hashes = _uploaded_hashes(hospital_name)
    batch_hashes = [
        hashlib.sha256(item["path"].read_bytes()).hexdigest()
        for item in batch
    ]
    pending_count = sum(
        content_hash not in known_hashes for content_hash in batch_hashes
    )
    state = database.get_scraper_import_state(hospital_name)
    archive_days = database.list_scraper_archive_days(hospital_name)
    candidate_date = batch[0]["run_date"] if batch else None
    needs_import = bool(batch) and (
        bool(pending_count)
        or state is None
        or candidate_date > state["as_of_date"]
        or bool(files)
    )
    return {
        "hospital": hospital_name,
        "folder": str(folder),
        "folderExists": folder.is_dir(),
        "reportFileCount": len(files),
        "pendingFileCount": pending_count,
        "ready": bool(batch),
        "needsImport": needs_import,
        "candidateDate": candidate_date,
        "candidateFiles": [
            {
                "fileName": item["file_name"],
                "kind": item["kind"],
                "size": item["size"],
                "imported": hashlib.sha256(
                    item["path"].read_bytes()
                ).hexdigest() in known_hashes,
            }
            for item in batch
        ],
        "lastImport": state,
        "archive": {
            "days": len(archive_days),
            "rows": sum(int(item["row_count"]) for item in archive_days),
            "from": archive_days[0]["event_date"] if archive_days else None,
            "to": archive_days[-1]["event_date"] if archive_days else None,
        },
    }


def import_scraper_folder(folder=None, hospital_name=HOSPITAL_NAME):
    hospital_name = _normalize_hospital_name(hospital_name)
    if not _IMPORT_LOCK.acquire(blocking=False):
        raise ValueError("A scraper import is already running.")
    try:
        return _import_scraper_folder(
            Path(folder) if folder is not None else _folder_for_hospital(hospital_name),
            hospital_name,
        )
    finally:
        _IMPORT_LOCK.release()


def _import_scraper_folder(folder, hospital_name):
    files = _report_files(folder)
    if not files:
        raise ValueError(f"No scraper Excel reports were found in {folder}.")
    batch = _latest_complete_batch(files)
    if not batch:
        raise ValueError(
            "A complete Admission, Discharge, and Service report set was not "
            "found for the same scrape date."
        )
    source_files = [
        (item["file_name"], item["path"].read_bytes())
        for item in batch
    ]
    latest_reports = {
        (file_name, hashlib.sha256(file_bytes).hexdigest())
        for file_name, file_bytes in source_files
    }
    as_of_date = date.fromisoformat(batch[0]["run_date"])
    source_file_names = [item["file_name"] for item in batch]
    stale_upload_ids = [
        upload["upload_id"]
        for upload in database.list_report_uploads(hospital_name)
        if REPORT_PATTERN.fullmatch(upload["file_name"])
        and (upload["file_name"], upload["content_hash"]) not in latest_reports
    ]
    uploads_to_add = [
        {
            "file_name": item["file_name"],
            "file_bytes": file_bytes,
            "kind": item["kind"],
        }
        for item, (_, file_bytes) in zip(batch, source_files)
    ]
    rebuild_result = dashboard_service.rebuild_hospital_raw_reports(
        hospital_name,
        uploads_to_add=uploads_to_add,
        upload_ids_to_delete=stale_upload_ids,
        scraper_snapshot={
            "as_of_date": as_of_date.isoformat(),
            "cutoff_date": as_of_date.isoformat(),
            "source_files": source_file_names,
        },
    )

    cleanup_warnings = list(rebuild_result["cleanup_warnings"])
    removed_files = 0
    for item in files:
        if item["run_date"] > as_of_date.isoformat():
            continue
        try:
            item["path"].unlink()
            removed_files += 1
        except OSError as error:
            cleanup_warnings.append(
                f"Could not remove {item['file_name']}: {error}"
            )
    dashboard_service._invalidate_data_caches()
    return {
        "hospital": hospital_name,
        "dataset_id": rebuild_result["dataset_id"],
        "active_rows": rebuild_result["record_count"],
        "archived_rows": rebuild_result["archived_rows"],
        "archived_days_added": rebuild_result["archived_days_added"],
        "imported_at": rebuild_result["imported_at"],
        "sourceFiles": source_file_names,
        "sourceFilesProcessed": len(source_files),
        "sourceFilesRemoved": removed_files,
        "rawReportsPruned": rebuild_result["deleted_upload_count"],
        "cleanupWarnings": cleanup_warnings,
        "insertedRows": rebuild_result["record_count"],
        "report": rebuild_result["report"],
    }


def main():
    result = import_scraper_folder()
    print(
        "Latest scraper batch imported: "
        f"{result['sourceFilesProcessed']} source files, "
        f"{result['active_rows']} rows, "
        f"{result['rawReportsPruned']} previous reports removed."
    )
    for warning in result["cleanupWarnings"]:
        print(f"Cleanup warning: {warning}")


if __name__ == "__main__":
    main()
