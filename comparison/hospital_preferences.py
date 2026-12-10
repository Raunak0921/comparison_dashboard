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


def _key_series(values):
    return (
        values.fillna("")
        .astype(str)
        .str.strip()
        .str.casefold()
        .str.replace(r"\s+", " ", regex=True)
        .str.replace(r"\bunit[-_ ]*(\d+)\b", r"unit \1", regex=True)
        .str.replace(r"\s*([()])\s*", r"\1", regex=True)
    )


def apply_hospital_preferences(frame, hospital_name=None):
    if frame is None or frame.empty or "Dept. Name" not in frame.columns:
        return frame

    result = frame.copy()
    if "hospital_name" in result.columns:
        hospital_keys = _key_series(result["hospital_name"])
        if hospital_name:
            hospital_keys = hospital_keys.mask(
                hospital_keys.eq(""), _key(hospital_name)
            )
    elif hospital_name:
        hospital_keys = pd.Series(
            _key(hospital_name), index=result.index, dtype="object"
        )
    else:
        return result

    department_keys = _key_series(result["Dept. Name"])
    for hospital_key, preferences in HOSPITAL_PREFERENCES.items():
        aliases = preferences.get("department_aliases", {})
        for alias, canonical in aliases.items():
            matches = hospital_keys.eq(hospital_key) & department_keys.eq(alias)
            if matches.any():
                result.loc[matches, "Dept. Name"] = canonical
    return result
