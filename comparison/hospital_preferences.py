import re

import pandas as pd


_DEPARTMENT_ALIASES = {
    "cardiology": "Cardiology",
    "cardiologist": "Cardiology",
    "cardiology non-invasive": "Non-Invasive Cardiology",
    "cardiology non invasive": "Non-Invasive Cardiology",
    "cardiology non invasive cardiology": "Non-Invasive Cardiology",
    "non-invasive cardiology": "Non-Invasive Cardiology",
    "non invasive cardiology": "Non-Invasive Cardiology",
    "gastroenterology": "Gastroenterology",
    "pulmonary": "Pulmonology",
    "pulmonology": "Pulmonology",
    "respiratory medicine": "Pulmonology",
    "psychiatrist": "Psychiatry",
    "psychiatry": "Psychiatry",
    "oral surgeon": "Oral and Maxillofacial Surgery",
    "oral and maxillofacial surgery": "Oral and Maxillofacial Surgery",
    "anesthesia": "Anaesthesia",
    "anaesthesia": "Anaesthesia",
    "medicine": "Medicine",
    "medicine team": "Medicine",
    "medicine unit 1": "Medicine",
    "medicine unit 2": "Medicine",
    "medicine oncology": "Medical Oncology",
    "medical oncology": "Medical Oncology",
    "gynaecologist": "Obstetrics and Gynaecology",
    "gynecologist": "Obstetrics and Gynaecology",
    "gyaencologist": "Obstetrics and Gynaecology",
    "obs and gyne team": "Obstetrics and Gynaecology",
    "obstetrics and gynaecology": "Obstetrics and Gynaecology",
    "obstetrics and gynecology": "Obstetrics and Gynaecology",
    "general surgeon": "General Surgery",
    "surgeon": "General Surgery",
    "general surgery": "General Surgery",
    "neuro": "Neurology",
    "nuero": "Neurology",
    "nuerology": "Neurology",
    "neurology": "Neurology",
    "urologist": "Urology",
    "urology": "Urology",
    "pediatric": "Pediatrics",
    "paediatric": "Pediatrics",
    "pediatrics": "Pediatrics",
    "paediatrics": "Pediatrics",
    "ortho": "Orthopedics",
    "ortho team": "Orthopedics",
    "orthopedic": "Orthopedics",
    "orthopedic team": "Orthopedics",
    "orthopedics": "Orthopedics",
    "orthopaedic": "Orthopedics",
    "orthopaedic team": "Orthopedics",
    "orthopaedics": "Orthopedics",
    "no department": "Emergency",
    "emergancy": "Emergency",
    "causality": "Emergency",
    "casuality": "Emergency",
    "neurosurgeon": "Neuro Surgery",
    "neurosurgery": "Neuro Surgery",
    "neuro surgery": "Neuro Surgery",
    "ophthalmologist": "Ophthalmology",
    "opthalmology": "Ophthalmology",
    "ophthalmology": "Ophthalmology",
    "dentist": "Dentistry",
    "dentel": "Dentistry",
    "dentistry": "Dentistry",
    "paediatric cardiology": "Pediatric Cardiology",
    "pediatric cardiology": "Pediatric Cardiology",
    "pediatric cardiology non-invasive": "Pediatric Cardiology",
    "paediatric surgery": "Pediatric Surgery",
    "pediatrics surgery": "Pediatric Surgery",
    "pediatric surgery": "Pediatric Surgery",
    "pediatrics ortho": "Pediatric Orthopedics",
    "pediatric orthopedics": "Pediatric Orthopedics",
    "surgical gastrology": "Surgical Gastroenterology",
}

_DEPARTMENT_ACRONYMS = {
    "ent": "ENT",
    "e.n.t.": "ENT",
    "o.t": "O.T",
    "picu": "PICU",
    "rmo": "RMO",
    "icu": "ICU",
}


def _key(value):
    if value is None or pd.isna(value):
        return ""
    text = re.sub(r"\s+", " ", str(value).strip().casefold())
    text = re.sub(r"\bunit[-_ ]*(\d+)\b", r"unit \1", text)
    text = re.sub(r"\s*([()])\s*", r"\1", text)
    text = re.sub(r"\s*&\s*", " and ", text)
    text = re.sub(r"\s*-\s*", "-", text)
    text = re.sub(r"[()]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def normalize_department_name(hospital_name, department_name):
    key = _key(department_name)
    if not key:
        return department_name
    if key in _DEPARTMENT_ALIASES:
        return _DEPARTMENT_ALIASES[key]
    if key in _DEPARTMENT_ACRONYMS:
        return _DEPARTMENT_ACRONYMS[key]
    return re.sub(r"\s+", " ", str(department_name).strip()).title()


def _key_series(values):
    return (
        values.fillna("")
        .astype(str)
        .str.strip()
        .str.casefold()
        .str.replace(r"\s+", " ", regex=True)
        .str.replace(r"\bunit[-_ ]*(\d+)\b", r"unit \1", regex=True)
        .str.replace(r"\s*([()])\s*", r"\1", regex=True)
        .str.replace(r"\s*&\s*", " and ", regex=True)
        .str.replace(r"\s*-\s*", "-", regex=True)
        .str.replace(r"[()]", " ", regex=True)
        .str.replace(r"\s+", " ", regex=True)
        .str.strip()
    )


def apply_hospital_preferences(frame, hospital_name=None):
    if frame is None or frame.empty or "Dept. Name" not in frame.columns:
        return frame

    result = frame.copy()
    department_keys = _key_series(result["Dept. Name"])
    normalized = (
        result["Dept. Name"]
        .astype("string")
        .str.strip()
        .str.replace(r"\s+", " ", regex=True)
        .str.title()
    )
    alias_names = department_keys.map(_DEPARTMENT_ALIASES)
    normalized = normalized.mask(alias_names.notna(), alias_names)
    acronym_names = department_keys.map(_DEPARTMENT_ACRONYMS)
    normalized = normalized.mask(acronym_names.notna(), acronym_names)
    normalized = normalized.mask(department_keys.eq(""), result["Dept. Name"])
    result["Dept. Name"] = normalized
    return result
