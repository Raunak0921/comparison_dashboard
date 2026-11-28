import re

import pandas as pd

HOSPITAL_PREFERENCES = {
    "surya hospital": {
        "department_aliases": {
            "medicine": "Medicine Team",
            "medicine team": "Medicine Team",
            "medicine(unit 1)": "Medicine Team",
            "medicine(unit 2)": "Medicine Team",
        },
    },
    "nimms hospital": {
        "department_aliases": {
            "medicine": "Medicine Team",
            "medicine team": "Medicine Team",
        },
    },
}


def _key(value):
    if value is None or pd.isna(value):
        return ""
    text = re.sub(r"\s+", " ", str(value).strip().casefold())
    text = re.sub(r"\bunit[-_ ]*(\d+)\b", r"unit \1", text)
    return re.sub(r"\s*([()])\s*", r"\1", text)


def normalize_department_name(hospital_name, department_name):
    hospital_preferences = HOSPITAL_PREFERENCES.get(_key(hospital_name), {})
    department_key = _key(department_name)
    hospital_aliases = hospital_preferences.get("department_aliases", {})
    return hospital_aliases.get(department_key, department_name)


def apply_hospital_preferences(frame, hospital_name=None):
    if frame is None or frame.empty or "Dept. Name" not in frame.columns:
        return frame

    result = frame.copy()
    if "hospital_name" in result.columns:
        result["Dept. Name"] = [
            normalize_department_name(
                row_hospital if _key(row_hospital) else hospital_name,
                department,
            )
            for row_hospital, department in zip(
                result["hospital_name"], result["Dept. Name"]
            )
        ]
    elif hospital_name:
        result["Dept. Name"] = result["Dept. Name"].map(
            lambda department: normalize_department_name(
                hospital_name, department
            )
        )
    return result
