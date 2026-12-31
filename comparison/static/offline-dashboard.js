"use strict";

const OFFLINE_FIELDS = {
  dataset: 0,
  doa: 1,
  dod: 2,
  type: 3,
  month: 4,
  department: 5,
  doctor: 6,
  panel: 7,
  roomCategory: 8,
  serviceType: 10,
  service: 11,
  amount: 12,
  cash: 13,
  credit: 14,
  bedDays: 15,
  serviceAmount: 16,
  settlementReceived: 17,
  serviceDate: 18,
  settlementReceivedAvailable: 19,
  fileId: 20,
  sourcePanel: 21,
  patientKey: 22,
};
const OFFLINE_PERIODS = ["1-10 Days", "11-20 Days", "21-31 Days"];
const OFFLINE_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const OFFLINE_HOSPITAL_BED_CAPACITIES = {
  suryahospital: {
    total: 100,
    categories: {
      generalward: 42, private: 10, semiprivate: 6, icu: 25,
      picu: 4, nicu: 7, prepostward: 5, daylasisroom: 1,
    },
  },
  nimmshospital: {
    total: 61,
    categories: {
      generalward: 18, private: 8, semiprivate: 8, labourroom: 2,
      picu: 1, icu: 17, nicu: 7,
    },
  },
  nimmsdadri: {
    total: 50,
    categories: {
      generalward: 9, emergency: 5, private: 5, semiprivate: 6,
      hdu: 4, picu: 5, nicu: 16,
    },
  },
  vedanshhospital: {
    total: 90,
    categories: {
      physioroom: 5, emergency: 5, icu: 18, nicu: 5, hdu: 5,
      private: 14, ldrroom: 3, generalward: 20, semiprivate: 10,
      multibed: 5,
    },
  },
};
const OFFLINE_ROOM_CATEGORY_ALIASES = {
  general: "generalward",
  generalward: "generalward",
  private: "private",
  privateroom: "private",
  privateward: "private",
  icu: "icu",
  icuward: "icu",
  hdu: "hdu",
  hduward: "hdu",
  nicu: "nicu",
  nicuward: "nicu",
  ldr: "ldrroom",
  ldrroom: "ldrroom",
  picu: "picu",
  dialysis: "daylasisroom",
  dialysisroom: "daylasisroom",
  daylasis: "daylasisroom",
  daylasisroom: "daylasisroom",
  semiprivate: "semiprivate",
  semiprivateward: "semiprivate",
  semiprivateroom: "semiprivate",
  emergency: "emergency",
  emergencyward: "emergency",
  motherside: "motherside",
  prepost: "prepostward",
  prepostward: "prepostward",
  labourroom: "labourroom",
  laborroom: "labourroom",
  physioroom: "physioroom",
  multibed: "multibed",
};

function offlineHospitalCapacityKey(hospital) {
  const key = String(hospital || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (key.startsWith("nimmsdadri")) return "nimmsdadri";
  if (key.startsWith("nimmshospital")
    || key.startsWith("nimmsmultisuperspecialityhospital")) return "nimmshospital";
  if (key.startsWith("vedanshhospital")) return "vedanshhospital";
  return key;
}

function offlineTotalBedCapacity(hospital) {
  const key = offlineHospitalCapacityKey(hospital);
  if (key === "allhospitals") {
    return Object.values(OFFLINE_HOSPITAL_BED_CAPACITIES)
      .reduce((total, capacity) => total + capacity.total, 0);
  }
  return OFFLINE_HOSPITAL_BED_CAPACITIES[key]?.total
    ?? OFFLINE_HOSPITAL_BED_CAPACITIES.suryahospital.total;
}

function offlineRoomCategoryBedCapacity(hospital, category) {
  const hospitalKey = offlineHospitalCapacityKey(hospital);
  const rawCategoryKey = String(category || "").toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const categoryKey = OFFLINE_ROOM_CATEGORY_ALIASES[rawCategoryKey]
    || rawCategoryKey;
  if (hospitalKey === "allhospitals") {
    const capacity = Object.values(OFFLINE_HOSPITAL_BED_CAPACITIES)
      .reduce(
        (total, hospitalCapacity) => total + (hospitalCapacity.categories[categoryKey] || 0),
        0,
      );
    return capacity || null;
  }
  return OFFLINE_HOSPITAL_BED_CAPACITIES[hospitalKey]
    ?.categories[categoryKey] ?? null;
}

function offlineHasHospitalBedCapacity(hospital) {
  const key = offlineHospitalCapacityKey(hospital);
  return key === "allhospitals"
    || Object.prototype.hasOwnProperty.call(OFFLINE_HOSPITAL_BED_CAPACITIES, key);
}
const offlineReady = (async () => {
  const binary = Uint8Array.from(atob(window.__OFFLINE_BUNDLE__), (char) => char.charCodeAt(0));
  const stream = new Blob([binary]).stream().pipeThrough(new DecompressionStream("deflate"));
  const bundle = JSON.parse(await new Response(stream).text());
  window.__OFFLINE_DATA__ = bundle;
  document.documentElement.classList.add("offline-report");
  const footer = document.querySelector(".page-footer span:last-child");
  if (footer) footer.textContent = "Self-contained interactive report";
  const style = document.createElement("style");
  style.textContent = [
    ".offline-report #download-interactive, .offline-report #refresh-data,",
    ".offline-report .button-upload, .offline-report #upload-file,",
    ".offline-report #upload-management { display: none !important; }",
  ].join(" ");
  document.head.append(style);
})();
window.__OFFLINE_READY__ = offlineReady;
window.__OFFLINE_REPORT__ = true;

function offlineField(row, name) {
  return row[OFFLINE_FIELDS[name]];
}

function offlineIsOpdRevenue(row) {
  return ["opd", "service", "emergency", "daycare"].includes(
    String(offlineField(row, "type") || "").trim().toLowerCase(),
  );
}

function offlineIsOpd(row) {
  return ["opd", "service"].includes(
    String(offlineField(row, "type") || "").trim().toLowerCase(),
  );
}

function offlineHasReceivedAmount(row) {
  const value = offlineField(row, "settlementReceivedAvailable");
  return value === true || ["true", "1", "yes", "y"].includes(
    String(value || "").trim().toLowerCase(),
  );
}

function offlineEventDate(row) {
  const type = offlineField(row, "type");
  if (type === "Discharge") return offlineField(row, "dod");
  if (type === "Admission") return offlineField(row, "doa");
  if (offlineIsOpdRevenue(row)) {
    return offlineField(row, "serviceDate") || offlineField(row, "doa");
  }
  return null;
}

function offlinePlausibleEventDates(rows) {
  const latestAllowed = new Date();
  latestAllowed.setHours(0, 0, 0, 0);
  latestAllowed.setDate(latestAllowed.getDate() + 366);
  const latestAllowedText = [
    latestAllowed.getFullYear(),
    String(latestAllowed.getMonth() + 1).padStart(2, "0"),
    String(latestAllowed.getDate()).padStart(2, "0"),
  ].join("-");
  const plausibleDates = rows.map(offlineEventDate).filter((date) =>
    typeof date === "string"
      && /^\d{4}-\d{2}-\d{2}$/.test(date)
      && Number(date.slice(0, 4)) >= 2000
      && date <= latestAllowedText);
  const distinctDates = [...new Set(plausibleDates)].sort();
  const supportedDates = new Set();
  for (let index = 1; index < distinctDates.length; index += 1) {
    const previous = Date.parse(`${distinctDates[index - 1]}T00:00:00Z`);
    const current = Date.parse(`${distinctDates[index]}T00:00:00Z`);
    if (current - previous <= 366 * 24 * 60 * 60 * 1000) {
      supportedDates.add(distinctDates[index - 1]);
      supportedDates.add(distinctDates[index]);
    }
  }
  return supportedDates.size
    ? plausibleDates.filter((date) => supportedDates.has(date))
    : plausibleDates;
}

function offlineFinancialYears(dates) {
  const startYears = [...new Set(dates.map((date) => {
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    return year - (month < 4 ? 1 : 0);
  }))].sort((left, right) => left - right);
  return startYears.map((year) => ({
    value: year,
    label: `${year}-${String((year + 1) % 100).padStart(2, "0")}`,
  }));
}

function offlinePeriod(date) {
  if (!date) return null;
  const day = Number(date.slice(8, 10));
  return day <= 10 ? OFFLINE_PERIODS[0] : day <= 20 ? OFFLINE_PERIODS[1] : OFFLINE_PERIODS[2];
}

function offlineDatasetRows(datasetId) {
  const index = window.__OFFLINE_DATA__.datasets.findIndex((item) => item.dataset_id === datasetId);
  return window.__OFFLINE_DATA__.rows.filter((row) => row[0] === index);
}

function offlineHospitalRows(hospital) {
  const indexes = new Set(window.__OFFLINE_DATA__.datasets
    .map((item, index) => item.hospital_name === hospital ? index : -1)
    .filter((index) => index >= 0));
  return window.__OFFLINE_DATA__.rows.filter((row) => indexes.has(row[0]));
}

function offlineFilterRange(rows, start, end) {
  if (!start || !end) return [];
  return rows.filter((row) => {
    const date = offlineEventDate(row);
    return date && date >= start && date <= end;
  });
}

function offlineMonths(rows) {
  const months = new Set();
  offlinePlausibleEventDates(rows).forEach((date) => {
    if (date) months.add(Number(date.slice(5, 7)));
  });
  return OFFLINE_MONTHS.filter((_, index) => months.has(index + 1));
}

function offlineRange(rows) {
  const dates = rows.map(offlineEventDate).filter(Boolean).sort();
  return dates.length ? [dates[0], dates[dates.length - 1]] : [null, null];
}

function offlineDoaRange(rows) {
  const dates = rows.map((row) => offlineField(row, "doa")).filter(Boolean).sort();
  return dates.length ? [dates[0], dates[dates.length - 1]] : [null, null];
}

function offlineDatePickerOptions(rows) {
  const dates = offlinePlausibleEventDates(rows);
  const monthMap = new Map();
  dates.forEach((date) => {
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    if (!monthMap.has(year)) monthMap.set(year, new Set());
    monthMap.get(year).add(month);
  });
  const monthsByYear = [...monthMap.entries()]
    .sort(([left], [right]) => left - right)
    .map(([year, months]) => ({
      year,
      months: [...months].sort((left, right) => left - right).map((month) => ({
        value: month,
        label: OFFLINE_MONTHS[month - 1],
      })),
    }));
  const sortedDates = [...dates].sort();
  return {
    years: monthsByYear.map((entry) => entry.year),
    financialYears: offlineFinancialYears(sortedDates),
    monthsByYear,
    dateRange: {
      start: sortedDates[0] || null,
      end: sortedDates[sortedDates.length - 1] || null,
    },
  };
}

function offlineSelectedDays(rows, months = [], periods = [], selectedRange = null) {
  const [doaStart, doaEnd] = offlineDoaRange(rows);
  const start = selectedRange?.start || doaStart;
  const end = selectedRange?.end || doaEnd;
  if (!start || !end) return 0;

  const selectedMonths = new Set(months.map((month) => OFFLINE_MONTHS.indexOf(month) + 1));
  const selectedPeriods = new Set(periods);
  const bounds = selectedPeriods.size
    ? [...selectedPeriods]
    : OFFLINE_PERIODS;
  const startDate = new Date(`${start}T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  let month = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1));
  let days = 0;
  while (month <= endDate) {
    const year = month.getUTCFullYear();
    const monthIndex = month.getUTCMonth();
    const monthNumber = monthIndex + 1;
    const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    if (!selectedMonths.size || selectedMonths.has(monthNumber)) {
      bounds.forEach((period) => {
        const firstDay = period === OFFLINE_PERIODS[0] ? 1
          : period === OFFLINE_PERIODS[1] ? 11 : 21;
        const finalDay = period === OFFLINE_PERIODS[0] ? 10
          : period === OFFLINE_PERIODS[1] ? 20 : lastDay;
        const periodStart = Math.max(
          startDate.getTime(), Date.UTC(year, monthIndex, firstDay),
        );
        const periodEnd = Math.min(
          endDate.getTime(), Date.UTC(year, monthIndex, Math.min(finalDay, lastDay)),
        );
        if (periodEnd >= periodStart) {
          days += (periodEnd - periodStart) / 86400000 + 1;
        }
      });
    }
    month = new Date(Date.UTC(year, monthIndex + 1, 1));
  }
  return days;
}

function offlineFilter(rows, months = [], periods = []) {
  const monthSet = new Set(months.map((name) => OFFLINE_MONTHS.indexOf(name) + 1));
  const periodSet = new Set(periods);
  return rows.filter((row) => {
    const date = offlineEventDate(row);
    const type = offlineField(row, "type");
    if (monthSet.size) {
      const monthMatches = ["Admission", "Discharge"].includes(type)
        || offlineIsOpdRevenue(row)
        ? date && monthSet.has(Number(date.slice(5, 7)))
        : monthSet.has(OFFLINE_MONTHS.indexOf(offlineField(row, "month")) + 1);
      if (!monthMatches) return false;
    }
    const periodEligible = ["Admission", "Discharge"].includes(type)
      || offlineIsOpdRevenue(row);
    return !periodSet.size || (periodEligible && periodSet.has(offlinePeriod(date)));
  });
}

function offlineAdmissionEvents(rows) {
  const admissions = rows.filter(
    (row) => offlineField(row, "type") === "Admission",
  );
  const admissionKeys = new Set();
  const hospitalName = (row) => (
    window.__OFFLINE_DATA__.datasets[offlineField(row, "dataset")]?.hospital_name || ""
  );
  const patientKey = (row) => String(offlineField(row, "patientKey") || "").trim();
  const eventKey = (row, date) => JSON.stringify([
    hospitalName(row), patientKey(row), date,
  ]);

  admissions.forEach((row) => {
    const date = offlineField(row, "doa");
    const patient = patientKey(row);
    if (date && patient) admissionKeys.add(eventKey(row, date));
  });

  const fallbackKeys = new Set();
  const fallbackAdmissions = [];
  rows.forEach((row) => {
    if (offlineField(row, "type") !== "Discharge") return;
    const date = offlineField(row, "doa");
    if (!date) return;
    const patient = patientKey(row);
    const key = eventKey(row, date);
    if (patient && admissionKeys.has(key)) return;
    if (patient && fallbackKeys.has(key)) return;
    if (patient) fallbackKeys.add(key);
    const admission = row.slice();
    admission[OFFLINE_FIELDS.type] = "Admission";
    fallbackAdmissions.push(admission);
  });

  return admissions.concat(fallbackAdmissions);
}

function offlineFilteredAdmissionEvents(rows, start, end, months, periods, hasRange) {
  const admissions = offlineAdmissionEvents(rows);
  const ranged = hasRange ? offlineFilterRange(admissions, start, end) : admissions;
  return offlineFilter(ranged, months, periods);
}

function offlineSum(rows, predicate, field) {
  return rows.reduce((total, row) => total + (predicate(row) ? Number(offlineField(row, field) || 0) : 0), 0);
}

function offlineConsultationMatcher() {
  const datasets = window.__OFFLINE_DATA__.datasets;
  return (row) => {
    const type = String(offlineField(row, "type") || "").trim().toLowerCase();
    if (!["opd", "service"].includes(type)) return false;
    const dataset = datasets[offlineField(row, "dataset")];
    if (dataset?.service_type_available) {
      return String(offlineField(row, "serviceType") || "").trim().toLowerCase()
        === "consultation";
    }
    if (dataset?.service_name_available) {
      return String(offlineField(row, "service") || "")
        .toLowerCase().includes("consultation");
    }
    return true;
  };
}

function offlineConsultationCount(rows) {
  const isConsultation = offlineConsultationMatcher();
  return rows.filter(isConsultation).length;
}

function offlineGroup(rows, predicate, dimension, value = null, missingName = "Unknown") {
  const result = new Map();
  rows.forEach((row) => {
    if (!predicate(row)) return;
    const rawName = String(offlineField(row, dimension) || "").trim();
    if (!rawName && missingName === null) return;
    const name = rawName || missingName;
    result.set(name, (result.get(name) || 0) + (value ? Number(offlineField(row, value) || 0) : 1));
  });
  return result;
}

function offlineRanked(map, limit = 10) {
  return [...map.entries()].sort((left, right) => right[1] - left[1])
    .slice(0, limit).map(([label, value]) => ({ label, value }));
}

function offlineMonthlyTarget(hospital) {
  if (offlineHospitalCapacityKey(hospital) === "nimmsdadri") return 5000000;
  if (offlineHospitalCapacityKey(hospital) === "nimmshospital") return 25500000;
  if (offlineHospitalCapacityKey(hospital) === "vedanshhospital") return 5000000;
  if (hospital === "All Hospitals") return 85500000;
  return 50000000;
}

function offlineTargetForRanges(monthlyTarget, ranges) {
  let target = 0;
  ranges.forEach(([start, end]) => {
    if (!start || !end || end < start) return;
    let cursor = new Date(`${start}T00:00:00`);
    const final = new Date(`${end}T00:00:00`);
    cursor.setDate(1);
    while (cursor <= final) {
      const year = cursor.getFullYear();
      const month = cursor.getMonth();
      const monthDays = new Date(year, month + 1, 0).getDate();
      const monthStart = new Date(year, month, 1);
      const monthEnd = new Date(year, month, monthDays);
      const rangeStart = new Date(`${start}T00:00:00`);
      const rangeEnd = new Date(`${end}T00:00:00`);
      const overlapStart = rangeStart > monthStart ? rangeStart : monthStart;
      const overlapEnd = rangeEnd < monthEnd ? rangeEnd : monthEnd;
      if (overlapEnd >= overlapStart) {
        target += monthlyTarget * (Math.floor((overlapEnd - overlapStart) / 86400000) + 1) / monthDays;
      }
      cursor = new Date(year, month + 1, 1);
    }
  });
  return target;
}

function offlineDashboardTarget(monthlyTarget, start, end, months, periods) {
  if (!start || !end) return 0;
  const selectedMonths = new Set(months.map((month) => OFFLINE_MONTHS.indexOf(month) + 1));
  const ranges = [];
  const cursor = new Date(`${start}T00:00:00`);
  const final = new Date(`${end}T00:00:00`);
  cursor.setDate(1);
  while (cursor <= final) {
    const year = cursor.getFullYear();
    const month = cursor.getMonth() + 1;
    const days = new Date(year, month, 0).getDate();
    if (!selectedMonths.size || selectedMonths.has(month)) {
      const selectedPeriods = periods.length ? periods : OFFLINE_PERIODS;
      selectedPeriods.forEach((period) => {
        const first = period === OFFLINE_PERIODS[0] ? 1 : period === OFFLINE_PERIODS[1] ? 11 : 21;
        const last = period === OFFLINE_PERIODS[0] ? 10 : period === OFFLINE_PERIODS[1] ? 20 : days;
        const rangeStart = new Date(`${start}T00:00:00`);
        const rangeEnd = new Date(`${end}T00:00:00`);
        const periodStart = new Date(year, month - 1, first);
        const periodEnd = new Date(year, month - 1, Math.min(last, days));
        const overlapStart = rangeStart > periodStart ? rangeStart : periodStart;
        const overlapEnd = rangeEnd < periodEnd ? rangeEnd : periodEnd;
        if (overlapEnd < overlapStart) return;
        const iso = (date) => [
          date.getFullYear(),
          String(date.getMonth() + 1).padStart(2, "0"),
          String(date.getDate()).padStart(2, "0"),
        ].join("-");
        ranges.push([iso(overlapStart), iso(overlapEnd)]);
      });
    }
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return offlineTargetForRanges(monthlyTarget, ranges);
}

function offlineKpis(
  rows, hospital, target, selectedDays = offlineSelectedDays(rows),
  admissionRows = rows.filter((row) => offlineField(row, "type") === "Admission"),
) {
  const discharge = (row) => offlineField(row, "type") === "Discharge";
  const opd = offlineIsOpdRevenue;
  const admissions = admissionRows.length;
  const discharges = rows.filter(discharge);
  const bedDays = offlineSum(rows, discharge, "bedDays");
  const beds = offlineTotalBedCapacity(hospital);
  const ipdRevenue = offlineSum(rows, discharge, "amount");
  const opdRevenue = offlineSum(rows, opd, "amount");
  return {
    revenue: ipdRevenue + opdRevenue,
    ipd_revenue: ipdRevenue,
    opd_revenue: opdRevenue,
    cash_due: offlineSum(rows, discharge, "cash"),
    credit_due: offlineSum(rows, discharge, "credit"),
    arpp: discharges.length ? ipdRevenue / discharges.length : 0,
    per_day_patient_charge: bedDays ? (ipdRevenue + opdRevenue) / bedDays : 0,
    opd_consultation: offlineConsultationCount(rows),
    admissions,
    discharges: discharges.length,
    bed_days: bedDays,
    alos: discharges.length ? bedDays / discharges.length : 0,
    occupancy: selectedDays && beds ? bedDays / (beds * selectedDays) * 100 : 0,
    achievement: target ? (ipdRevenue + opdRevenue) / target * 100 : 0,
    target,
  };
}

function offlineInsightMoney(value) {
  const amountInCrores = Number(value || 0) / 10000000;
  return `₹${amountInCrores.toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })} Cr`;
}

function offlineInsights(rows, monthlyTarget, selectedDays = null) {
  const revenueRows = rows.filter((row) =>
    offlineField(row, "type") === "Discharge" || offlineIsOpdRevenue(row));
  const ipdRows = revenueRows.filter((row) => offlineField(row, "type") === "Discharge");
  const opdRows = revenueRows.filter(offlineIsOpdRevenue);
  const sum = (list, field) => list.reduce(
    (total, row) => total + Number(offlineField(row, field) || 0), 0,
  );
  const ipdRevenue = sum(ipdRows, "amount");
  const opdRevenue = sum(opdRows, "amount");
  const totalRevenue = ipdRevenue + opdRevenue;
  const share = (amount, total) => total > 0 ? amount / total * 100 : 0;
  const leader = (list, dimension) => {
    const groups = offlineGroup(list, () => true, dimension, "amount", "Unknown / Not Assigned");
    return [...groups.entries()].sort((left, right) => right[1] - left[1])[0] || ["—", 0];
  };
  const [department, departmentRevenue] = leader(ipdRows, "department");
  const [doctor, doctorRevenue] = leader(ipdRows, "doctor");
  const [panel, panelRevenue] = leader(ipdRows, "panel");
  const dateRevenue = new Map();
  revenueRows.forEach((row) => {
    const type = offlineField(row, "type");
    const date = type === "Discharge" ? offlineField(row, "dod")
      : offlineIsOpdRevenue(row)
        ? offlineField(row, "serviceDate") || offlineField(row, "doa")
        : offlineField(row, "doa");
    if (date) dateRevenue.set(date, (dateRevenue.get(date) || 0) + Number(offlineField(row, "amount") || 0));
  });
  const bestDay = [...dateRevenue.entries()].sort((left, right) => right[1] - left[1])[0];
  const achievedDays = [...dateRevenue.entries()].filter(([date, amount]) => {
    const parts = date.split("-").map(Number);
    const days = new Date(parts[0], parts[1], 0).getDate();
    return amount >= monthlyTarget / days;
  }).length;
  const grossAvailable = opdRows.some((row) => Number(offlineField(row, "serviceAmount")) > 0);
  const opdGross = grossAvailable ? sum(opdRows, "serviceAmount") : null;
  const ipdBilling = ipdRows.some((row) => Number(offlineField(row, "serviceAmount")) > 0)
    ? sum(ipdRows, "serviceAmount") : ipdRevenue;
  const pending = sum(ipdRows, "credit");
  const leaderValue = (name, amount) => name === "—" ? "—"
    : `${name} · ${offlineInsightMoney(amount)} (${share(amount, ipdRevenue).toFixed(0)}% of IPD revenue)`;
  const bestDayLabel = bestDay ? new Date(`${bestDay[0]}T00:00:00`).toLocaleDateString(
    "en-GB", { day: "numeric", month: "short" },
  ) : "—";
  const dayCount = selectedDays ?? dateRevenue.size;
  const opdDiscount = opdGross === null ? null : opdGross - opdRevenue;
  const items = [
    ["🎯", "Days daily target was met", dayCount ? `${achievedDays} of ${dayCount} days` : "—"],
    ["🏆", "Best earning day", bestDay ? `${bestDayLabel} · ${offlineInsightMoney(bestDay[1])}` : "—"],
    ["🔀", "Revenue from IPD vs OPD", totalRevenue ? `IPD ${share(ipdRevenue, totalRevenue).toFixed(0)}% · OPD ${share(opdRevenue, totalRevenue).toFixed(0)}%` : "—"],
    ["🏥", "Top earning department", leaderValue(department, departmentRevenue)],
    ["🩺", "Top earning doctor", leaderValue(doctor, doctorRevenue)],
    ["🏷️", "Top paying panel", leaderValue(panel, panelRevenue)],
    ["💳", "Credit due pending", `${offlineInsightMoney(pending)} (${share(pending, ipdBilling).toFixed(0)}% of IPD billing)`],
    ["🧾", "OPD, emergency & daycare gross amount", opdGross !== null ? offlineInsightMoney(opdGross) : "—"],
    ["✅", "OPD, emergency & daycare final amount", opdGross > 0 ? `${offlineInsightMoney(opdRevenue)} (${share(opdRevenue, opdGross).toFixed(0)}% of gross)` : offlineInsightMoney(opdRevenue)],
    ["🏷️", "OPD, emergency & daycare discount / concession", opdDiscount === null ? "—"
      : opdDiscount > 0 && opdGross
        ? `${offlineInsightMoney(opdDiscount)} (${share(opdDiscount, opdGross).toFixed(0)}% of gross)`
        : offlineInsightMoney(opdDiscount)],
  ].map(([icon, label, value]) => ({ icon, label, value }));
  return {
    department, doctor, panel,
    day: bestDay ? bestDay[0] : "—",
    items,
  };
}

function offlineBucket(rows, predicate, dateField, granularity, valueField = null) {
  const grouped = new Map();
  rows.forEach((row) => {
    if (!predicate(row)) return;
    const date = dateField === "event" ? offlineEventDate(row) : offlineField(row, dateField);
    if (!date) return;
    const label = granularity === "yearly" ? date.slice(0, 4)
      : granularity === "monthly" ? `${OFFLINE_MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3)} ${date.slice(0, 4)}`
      : date.slice(8, 10) + " " + OFFLINE_MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3);
    grouped.set(label, (grouped.get(label) || 0) + (valueField ? Number(offlineField(row, valueField) || 0) : 1));
  });
  return [...grouped.entries()].map(([label, value]) => ({ label, value }));
}

function offlineServices(rows) {
  const groups = offlineGroup(rows, (row) => offlineIsOpd(row)
    && offlineField(row, "service")
    && String(offlineField(row, "service")).toLowerCase() !== "consultation", "service");
  const services = [...groups.entries()].filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
  const singletons = [...groups.values()].filter((count) => count === 1).length;
  if (singletons) services.push({ label: "Others", value: singletons });
  return services;
}

function offlineCharts(
  rows, kpis, months, monthlyTarget, selectedRange, periods,
  yearlyTrends = false, selectedDays = null, panelBillRows = [],
  admissionRows = rows.filter((row) => offlineField(row, "type") === "Admission"),
) {
  const discharge = (row) => offlineField(row, "type") === "Discharge";
  const admission = () => true;
  const opd = offlineIsOpdRevenue;
  const isConsultation = offlineConsultationMatcher();
  const datedDischarges = rows.filter((row) => discharge(row) && offlineField(row, "dod"));
  const granularity = yearlyTrends ? "yearly"
    : new Set(datedDischarges.map((row) => offlineField(row, "dod"))).size > 45 ? "monthly" : "daily";
  const patientFlow = new Map();
  const addPatientFlow = (type, date) => {
    if (!date) return;
    if (yearlyTrends && (
      (selectedRange?.start && date.slice(0, 4) < selectedRange.start.slice(0, 4))
      || (selectedRange?.end && date.slice(0, 4) > selectedRange.end.slice(0, 4))
    )) return;
    const label = granularity === "yearly" ? date.slice(0, 4)
      : granularity === "monthly" ? `${OFFLINE_MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3)} ${date.slice(0, 4)}`
      : date.slice(8, 10) + " " + OFFLINE_MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3);
    if (!patientFlow.has(label)) patientFlow.set(label, { label });
    const rowData = patientFlow.get(label);
    const key = type === "Admission" ? "Admissions" : "Discharges";
    rowData[key] = (rowData[key] || 0) + 1;
  };
  rows.filter(discharge).forEach((row) => {
    addPatientFlow("Discharge", offlineField(row, "dod"));
  });
  admissionRows.forEach((row) => {
    addPatientFlow("Admission", offlineField(row, "doa"));
  });
  const periodRevenue = new Map(OFFLINE_PERIODS.map((period) => [period, 0]));
  const periodDischarges = new Map(OFFLINE_PERIODS.map((period) => [period, 0]));
  const targetActual = new Map(OFFLINE_PERIODS.map((period) => [period, 0]));
  const monthNumbers = new Set((months || []).map((month) => OFFLINE_MONTHS.indexOf(month) + 1));
  rows.forEach((row) => {
    if (discharge(row)) {
      const date = offlineField(row, "dod");
      const period = offlinePeriod(date);
      if (period) {
        periodDischarges.set(period, periodDischarges.get(period) + 1);
        if (!monthNumbers.size || monthNumbers.has(Number(date.slice(5, 7)))) {
          periodRevenue.set(period, periodRevenue.get(period) + Number(offlineField(row, "amount") || 0));
        }
      }
    }
    if (discharge(row) || opd(row)) {
      const date = offlineEventDate(row);
      const period = offlinePeriod(date);
      if (period) targetActual.set(period, targetActual.get(period) + Number(offlineField(row, "amount") || 0));
    }
  });
  let cumulative = 0;
  let cumulativeTarget = 0;
  const targetProgress = OFFLINE_PERIODS.map((label) => {
    cumulative += targetActual.get(label);
    if (!(periods || []).length || periods.includes(label)) {
      cumulativeTarget += offlineDashboardTarget(
        monthlyTarget, selectedRange.start, selectedRange.end, months, [label],
      );
    }
    return { label, actual: cumulative, target: cumulativeTarget };
  });
  const sumValues = (values) => [...values].reduce((total, value) => total + Number(value || 0), 0);
  const totalFor = (predicate, dimension, value = null) =>
    sumValues(offlineGroup(rows, predicate, dimension, value).values());
  const trendTotal = (series) => series.reduce((total, row) => total + Number(row.value || 0), 0);
  const revenueTrend = offlineBucket(rows, discharge, "dod", granularity, "amount");
  const patientFlowRows = [...patientFlow.values()];
  const opdTrend = offlineBucket(
    rows, isConsultation, "event", granularity,
  );
  const periodRevenueRows = [...periodRevenue.entries()].map(([label, value]) => ({ label, value }));
  const periodDischargeRows = [...periodDischarges.entries()].map(([label, value]) => ({ label, value }));
  const services = offlineServices(rows);
  const panelTotals = new Map();
  const tpaSourceTotals = new Map();
  const rowIdentity = (row) => (
    `${offlineField(row, "dataset")}|${String(offlineField(row, "fileId") || "").trim()}`
  );
  const billFileIds = new Set(panelBillRows
    .map(rowIdentity)
    .filter((identity) => !identity.endsWith("|"))
  );
  const billUhidCounts = new Map();
  panelBillRows.forEach((row) => {
    const uhid = String(offlineField(row, "patientKey") || "").trim();
    if (uhid) billUhidCounts.set(uhid, (billUhidCounts.get(uhid) || 0) + 1);
  });
  const billUhidKeys = new Set(panelBillRows
    .filter((row) => {
      const uhid = String(offlineField(row, "patientKey") || "").trim();
      return uhid && billUhidCounts.get(uhid) === 1;
    })
    .map((row) => (
      `${offlineField(row, "dataset")}|${String(offlineField(row, "patientKey") || "").trim()}`
    )));
  const dischargeUhidCounts = new Map();
  rows.filter(discharge).forEach((row) => {
    const uhid = String(offlineField(row, "patientKey") || "").trim();
    if (uhid) {
      const key = `${offlineField(row, "dataset")}|${uhid}`;
      dischargeUhidCounts.set(key, (dischargeUhidCounts.get(key) || 0) + 1);
    }
  });
  const isBillMatched = (row) => {
    const fileId = String(offlineField(row, "fileId") || "").trim();
    if (fileId && billFileIds.has(rowIdentity(row))) return true;
    const uhid = String(offlineField(row, "patientKey") || "").trim();
    const key = `${offlineField(row, "dataset")}|${uhid}`;
    return uhid && billUhidKeys.has(key) && dischargeUhidCounts.get(key) === 1;
  };
  const makePanel = (Panel) => ({
    Panel,
    "IPD Revenue": 0,
    "Settlement Amount Received": 0,
    "Cash Due": 0,
    "Credit Due": 0,
    Collection: 0,
    Pending: 0,
  });
  const addToPanel = (totals, Panel) => {
    if (!totals.has(Panel)) totals.set(Panel, makePanel(Panel));
    return totals.get(Panel);
  };
  rows.forEach((row) => {
    if (!discharge(row)) return;
    const Panel = String(offlineField(row, "panel") || "").trim() || "Unknown";
    const sourcePanel = String(offlineField(row, "sourcePanel") || "").trim()
      || "Unknown / Not Assigned";
    const isCash = Panel.toLowerCase() === "cash";
    const revenue = Number(offlineField(row, "amount") || 0);
    const cashDue = Number(offlineField(row, "cash") || 0);
    const creditDue = Number(offlineField(row, "credit") || 0);
    const received = offlineField(row, "settlementReceived");
    const collection = offlineHasReceivedAmount(row)
      && received !== null && received !== undefined && received !== ""
      ? Number(received) || 0 : 0;
    const panel = addToPanel(panelTotals, Panel);
    panel["IPD Revenue"] += revenue;
    const matchedBill = isBillMatched(row);
    if (!matchedBill) {
      panel["Settlement Amount Received"] += Number(received) || 0;
      panel["Cash Due"] += cashDue;
      panel["Credit Due"] += creditDue;
      panel.Collection += collection;
      panel.Pending += Math.max(
        0, Math.abs(isCash ? cashDue : creditDue) - collection,
      );
    }
    if (Panel.toLowerCase() === "tpa") {
      const source = addToPanel(tpaSourceTotals, sourcePanel);
      source["IPD Revenue"] += revenue;
      if (!matchedBill) {
        source["Settlement Amount Received"] += Number(received) || 0;
        source["Cash Due"] += cashDue;
        source["Credit Due"] += creditDue;
        source.Collection += collection;
        source.Pending += Math.max(0, Math.abs(creditDue) - collection);
      }
    }
  });
  const billTotals = new Map();
  panelBillRows.forEach((row) => {
    const Panel = String(offlineField(row, "panel") || "").trim() || "Unknown";
    const sourcePanel = String(offlineField(row, "sourcePanel") || "").trim()
      || "Unknown / Not Assigned";
    const bill = billTotals.get(Panel) || {
      received: 0, cashDue: 0, creditDue: 0, pending: 0, sourcePanels: new Map(),
    };
    const received = Number(offlineField(row, "settlementReceived")) || 0;
    const cashDue = Number(offlineField(row, "cash")) || 0;
    const creditDue = Number(offlineField(row, "credit")) || 0;
    bill.received += received;
    bill.cashDue += cashDue;
    bill.creditDue += creditDue;
    bill.pending += Math.max(
      0, Math.abs(Panel.toLowerCase() === "cash" ? cashDue : creditDue) - received,
    );
    if (Panel.toLowerCase() === "tpa") {
      const sourceBill = bill.sourcePanels.get(sourcePanel) || {
        received: 0, cashDue: 0, creditDue: 0, pending: 0,
      };
      sourceBill.received += received;
      sourceBill.cashDue += cashDue;
      sourceBill.creditDue += creditDue;
      sourceBill.pending += Math.max(0, Math.abs(creditDue) - received);
      bill.sourcePanels.set(sourcePanel, sourceBill);
    }
    billTotals.set(Panel, bill);
  });
  billTotals.forEach((bill, Panel) => {
    const panel = addToPanel(panelTotals, Panel);
    panel["Settlement Amount Received"] += bill.received;
    panel["Cash Due"] += bill.cashDue;
    panel["Credit Due"] += bill.creditDue;
    panel.Collection += bill.received;
    panel.Pending += bill.pending;
    bill.sourcePanels.forEach((sourceBill, sourcePanel) => {
      const source = addToPanel(tpaSourceTotals, sourcePanel);
      source["Settlement Amount Received"] += sourceBill.received;
      source["Cash Due"] += sourceBill.cashDue;
      source["Credit Due"] += sourceBill.creditDue;
      source.Collection += sourceBill.received;
      source.Pending += sourceBill.pending;
    });
  });
  const panels = [...panelTotals.values()].map((panel) => (
    panel.Panel.toLowerCase() === "tpa"
      ? {
        ...panel,
        sourcePanels: [...tpaSourceTotals.values()]
          .sort((a, b) => b["IPD Revenue"] - a["IPD Revenue"]),
      }
      : panel
  ))
    .sort((a, b) => b["IPD Revenue"] - a["IPD Revenue"]);
  return {
    revenueTrend,
    patientFlow: patientFlowRows,
    opdDaily: opdTrend,
    dischargeDepartments: offlineRanked(offlineGroup(rows, discharge, "department")),
    dischargeDoctors: offlineRanked(offlineGroup(rows, discharge, "doctor")),
    admissionDepartments: offlineRanked(offlineGroup(admissionRows, admission, "department")),
    admissionDoctors: offlineRanked(offlineGroup(admissionRows, admission, "doctor")),
    ipdRevenueDepartments: offlineRanked(offlineGroup(rows, discharge, "department", "amount", null)),
    ipdRevenueDoctors: offlineRanked(offlineGroup(rows, discharge, "doctor", "amount", null)),
    opdDoctors: offlineRanked(offlineGroup(
      rows, isConsultation, "doctor",
    )),
    opdDepartments: offlineRanked(offlineGroup(
      rows, isConsultation, "department",
    )),
    opdServices: services,
    panels,
    periodRevenue: periodRevenueRows,
    periodDischarges: periodDischargeRows,
    targetProgress,
    totals: {
      revenueTrend: { value: trendTotal(revenueTrend) },
      patientFlow: {
        Admissions: patientFlowRows.reduce((total, row) => total + Number(row.Admissions || 0), 0),
        Discharges: patientFlowRows.reduce((total, row) => total + Number(row.Discharges || 0), 0),
      },
      opdDaily: { value: trendTotal(opdTrend) },
      dischargeDepartments: { value: totalFor(discharge, "department") },
      dischargeDoctors: { value: totalFor(discharge, "doctor") },
      admissionDepartments: {
        value: [...offlineGroup(admissionRows, admission, "department").values()]
          .reduce((total, value) => total + value, 0),
      },
      admissionDoctors: {
        value: [...offlineGroup(admissionRows, admission, "doctor").values()]
          .reduce((total, value) => total + value, 0),
      },
      ipdRevenueDepartments: { value: totalFor(discharge, "department", "amount") },
      ipdRevenueDoctors: { value: totalFor(discharge, "doctor", "amount") },
      opdDoctors: {
        value: totalFor(
          isConsultation, "doctor",
        ),
      },
      opdDepartments: {
        value: totalFor(isConsultation, "department"),
      },
      opdServices: { value: trendTotal(services) },
      periodRevenue: { value: trendTotal(periodRevenueRows) },
      periodDischarges: { value: trendTotal(periodDischargeRows) },
      targetProgress: {
        actual: targetProgress.length ? targetProgress[targetProgress.length - 1].actual : 0,
        target: targetProgress.length ? targetProgress[targetProgress.length - 1].target : 0,
        monthlyTarget,
      },
    },
    insights: offlineInsights(rows, monthlyTarget, selectedDays),
    granularity,
    dischargeCount: rows.filter(discharge).length,
    admissionCount: admissionRows.length,
  };
}

function offlineDashboard(query) {
  const hospitals = [...new Set(window.__OFFLINE_DATA__.datasets.map((item) => item.hospital_name))];
  const hospital = query.searchParams.get("hospital")
    || window.__OFFLINE_DATA__.datasets[0]?.hospital_name;
  if (hospital !== "All Hospitals" && !hospitals.includes(hospital)) {
    throw new Error("The selected hospital is not available.");
  }
  const dataset = {
    hospital_name: hospital,
    source_file: "All saved data",
    dataset_id: window.__OFFLINE_DATA__.datasets.find(
      (item) => item.hospital_name === hospital,
    )?.dataset_id,
  };
  const sourceRows = hospital === "All Hospitals"
    ? window.__OFFLINE_DATA__.rows
    : offlineHospitalRows(hospital);
  const panelBillRows = sourceRows.filter((row) =>
    String(offlineField(row, "type") || "").trim().toLowerCase() === "bill");
  const allRows = sourceRows.filter((row) =>
    String(offlineField(row, "type") || "").trim().toLowerCase() !== "bill");
  const months = query.searchParams.getAll("month");
  const periods = query.searchParams.getAll("period");
  const dateOptions = offlineDatePickerOptions(allRows);
  const fullMinDate = dateOptions.dateRange.start;
  const fullMaxDate = dateOptions.dateRange.end;
  const hasSelectedRange = query.searchParams.has("startDate")
    && query.searchParams.has("endDate");
  const start = query.searchParams.get("startDate") || fullMinDate;
  const end = query.searchParams.get("endDate") || fullMaxDate;
  const selectedRange = { start, end };
  const inRange = hasSelectedRange
    ? offlineFilterRange(allRows, start, end)
    : allRows;
  const rows = offlineFilter(inRange, months, periods);
  const admissionRows = offlineFilteredAdmissionEvents(
    allRows, start, end, months, periods, hasSelectedRange,
  );
  const monthlyTarget = offlineMonthlyTarget(hospital);
  const target = offlineDashboardTarget(monthlyTarget, start, end, months, periods);
  const selectedDays = offlineSelectedDays(allRows, months, periods, { start, end });
  const kpis = offlineKpis(
    rows, hospital, target, selectedDays, admissionRows,
  );
  return {
    hasData: true,
    dataset,
    dateRange: dateOptions.dateRange,
    dateOptions,
    selectedRange,
    recordCount: rows.length,
    filters: { month: months, period: periods },
    options: { months: offlineMonths(allRows), periods: OFFLINE_PERIODS },
    kpis,
    charts: offlineCharts(
      rows, kpis, months, monthlyTarget, selectedRange, periods,
      !hasSelectedRange && !months.length && !periods.length,
      selectedDays,
      panelBillRows,
      admissionRows,
    ),
  };
}

function offlineDashboardHospitalKpis(query) {
  const hospitals = [...new Set(
    window.__OFFLINE_DATA__.datasets.map((item) => item.hospital_name),
  )].sort();
  const months = query.searchParams.getAll("month");
  const periods = query.searchParams.getAll("period");
  const requestedStart = query.searchParams.get("startDate");
  const requestedEnd = query.searchParams.get("endDate");
  const hasSelectedRange = Boolean(requestedStart && requestedEnd);

  return {
    hospitalKpis: hospitals.map((hospital) => {
      const allRows = offlineHospitalRows(hospital).filter((row) =>
        String(offlineField(row, "type") || "").trim().toLowerCase() !== "bill");
      const dateRange = offlineDatePickerOptions(allRows).dateRange;
      let start = dateRange.start;
      let end = dateRange.end;
      if (hasSelectedRange) {
        if (!start || !end || requestedEnd < start || requestedStart > end) {
          return {
            hasData: true,
            dataset: { hospital_name: hospital },
            recordCount: 0,
            kpis: offlineKpis([], hospital, 0, 0),
          };
        }
        start = requestedStart > start ? requestedStart : start;
        end = requestedEnd < end ? requestedEnd : end;
      }

      const inRange = hasSelectedRange
        ? offlineFilterRange(allRows, start, end)
        : allRows;
      const filtered = offlineFilter(inRange, months, periods);
      const admissionRows = offlineFilteredAdmissionEvents(
        allRows, start, end, months, periods, hasSelectedRange,
      );
      const selectedDays = offlineSelectedDays(
        allRows, months, periods, { start, end },
      );
      const target = offlineDashboardTarget(
        offlineMonthlyTarget(hospital), start, end, months, periods,
      );
      return {
        hasData: true,
        dataset: { hospital_name: hospital },
        recordCount: filtered.length,
        kpis: offlineKpis(filtered, hospital, target, selectedDays, admissionRows),
      };
    }),
  };
}

function offlineRoomCategoryDashboard(query) {
  const hospitals = [...new Set(
    window.__OFFLINE_DATA__.datasets.map((item) => item.hospital_name),
  )];
  const hospital = query.searchParams.get("hospital")
    || window.__OFFLINE_DATA__.datasets[0]?.hospital_name;
  if (hospital !== "All Hospitals" && !hospitals.includes(hospital)) {
    throw new Error("The selected hospital is not available.");
  }

  const allRows = hospital === "All Hospitals"
    ? window.__OFFLINE_DATA__.rows
    : offlineHospitalRows(hospital);
  const dischargeDates = allRows
    .filter((row) => String(offlineField(row, "type") || "").trim().toLowerCase() === "discharge")
    .map((row) => offlineField(row, "dod"))
    .filter((date) => (
      typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ))
    .sort();
  const start = query.searchParams.get("startDate") || dischargeDates[0] || null;
  const end = query.searchParams.get("endDate") || dischargeDates.at(-1) || null;
  if (start && end && end < start) {
    throw new Error("The selected date range is invalid.");
  }

  const discharges = allRows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => {
      if (String(offlineField(row, "type") || "").trim().toLowerCase() !== "discharge") {
        return false;
      }
      const date = offlineField(row, "dod");
      const roomCategory = String(offlineField(row, "roomCategory") || "").trim();
      return date && roomCategory
        && (!start || date >= start)
        && (!end || date <= end);
    })
    .map(({ row, index }) => {
      const roomCategory = String(
        offlineField(row, "roomCategory") || "",
      ).trim();
      const dataset = window.__OFFLINE_DATA__.datasets[
        offlineField(row, "dataset")
      ];
      const isSurya = offlineHospitalCapacityKey(dataset?.hospital_name)
        === "suryahospital";
      const isDadri = offlineHospitalCapacityKey(dataset?.hospital_name)
        === "nimmsdadri";
      const categoryKey = roomCategory.toLowerCase().replace(/[^a-z0-9]/g, "");
      let normalizedRoomCategory = roomCategory;
      if (isSurya && ["motherside", "hdu", "hduward"].includes(categoryKey)) {
        normalizedRoomCategory = "General Ward";
      } else if (isDadri && [
        "daycare", "generalward1st", "generalward2nd",
      ].includes(categoryKey)) {
        normalizedRoomCategory = "General Ward";
      } else if (isDadri && categoryKey === "economy12hr") {
        normalizedRoomCategory = "Emergency";
      }
      return {
        row,
        roomCategory: normalizedRoomCategory,
        department: String(offlineField(row, "department") || "").trim()
          || "Unknown / Not Assigned",
        patientKey: String(offlineField(row, "patientKey") || `row:${index}`),
      };
    });

  if (!discharges.length) {
    return {
      hasData: false,
      message: (
        "No room-category data is available in this date range. "
        + "Upload a discharge report that includes a Room Category column."
      ),
      capacityAvailable: false,
    };
  }

  const roomCategories = [...new Set(
    discharges.map((record) => record.roomCategory),
  )].sort((left, right) => {
    const leftGeneral = left.toLowerCase() === "general ward";
    const rightGeneral = right.toLowerCase() === "general ward";
    if (leftGeneral !== rightGeneral) return leftGeneral ? -1 : 1;
    return left.toLowerCase().localeCompare(right.toLowerCase());
  });
  const rankedCounts = (counts) => [...counts.entries()]
    .map(([label, value]) => ({ label, value }))
    .sort((left, right) => right.value - left.value);
  const categoryKpis = [];
  const departmentPatientsByRoomCategory = [];
  const departmentDischargesByRoomCategory = [];
  const dischargeCounts = new Map();
  const totalPatients = discharges.length;
  const hasHospitalCapacity = offlineHasHospitalBedCapacity(hospital);
  const selectedDays = start && end
    ? Math.floor((Date.parse(end) - Date.parse(start)) / 86400000) + 1
    : 0;
  let totalBedDays = 0;
  let totalRevenue = 0;

  roomCategories.forEach((roomCategory) => {
    const categoryRows = discharges.filter(
      (record) => record.roomCategory === roomCategory,
    );
    const patients = categoryRows.length;
    const patientsByDepartment = new Map();
    const dischargesByDepartment = new Map();
    let categoryBedDays = 0;
    let categoryRevenue = 0;

    categoryRows.forEach((record) => {
      patientsByDepartment.set(
        record.department,
        (patientsByDepartment.get(record.department) || 0) + 1,
      );
      dischargesByDepartment.set(
        record.department,
        (dischargesByDepartment.get(record.department) || 0) + 1,
      );
      categoryBedDays += Number(offlineField(record.row, "bedDays") || 0);
      categoryRevenue += Number(offlineField(record.row, "amount") || 0);
    });

    const patientRows = rankedCounts(patientsByDepartment);
    const departmentDischargeRows = rankedCounts(dischargesByDepartment);
    departmentPatientsByRoomCategory.push({ roomCategory, rows: patientRows });
    departmentDischargesByRoomCategory.push({
      roomCategory,
      rows: departmentDischargeRows,
    });
    dischargeCounts.set(roomCategory, categoryRows.length);
    totalBedDays += categoryBedDays;
    totalRevenue += categoryRevenue;
    let categoryBedCapacity = offlineRoomCategoryBedCapacity(
      hospital, roomCategory,
    );
    categoryKpis.push({
      roomCategory,
      occupancy: categoryBedCapacity && selectedDays > 0
        ? categoryBedDays / (categoryBedCapacity * selectedDays) * 100
        : null,
      bedCapacity: categoryBedCapacity,
      averageRevenuePerPatient: patients ? categoryRevenue / patients : 0,
      averageLengthOfStay: categoryRows.length
        ? categoryBedDays / categoryRows.length : 0,
      totalRevenue: categoryRevenue,
      perDayPatientCharge: categoryBedDays ? categoryRevenue / categoryBedDays : 0,
      bedDays: categoryBedDays,
      patients,
      discharges: categoryRows.length,
    });
  });

  const capacityAvailable = hasHospitalCapacity
    && selectedDays > 0
    && categoryKpis.every((category) => category.bedCapacity !== null);
  const capacityMessage = !hasHospitalCapacity
    ? "Room-category bed capacities are not configured for this hospital."
    : capacityAvailable
      ? "Occupancy is calculated from reported bed days, room-category bed capacity, and the selected date range."
      : "Bed capacity is not configured for every room category in this selection.";
  return {
    hasData: true,
    hospital,
    selectedRange: { start, end },
    roomCategories,
    categoryKpis,
    capacityAvailable,
    capacityMessage,
    kpis: {
      discharges: discharges.length,
      patients: totalPatients,
      bedDays: totalBedDays,
      revenue: totalRevenue,
      averageLengthOfStay: discharges.length ? totalBedDays / discharges.length : 0,
      revenuePerBedDay: totalBedDays ? totalRevenue / totalBedDays : 0,
      occupancy: hasHospitalCapacity && selectedDays > 0
        ? totalBedDays / (offlineTotalBedCapacity(hospital) * selectedDays) * 100
        : null,
    },
    charts: {
      dischargesByRoomCategory: rankedCounts(dischargeCounts),
      departmentPatientsByRoomCategory,
      departmentDischargesByRoomCategory,
    },
  };
}

function offlineComparisonOptions() {
  const dates = window.__OFFLINE_DATA__.comparison;
  if (dates) {
    return {
      ...dates,
      financialYears: dates.financialYears || offlineFinancialYears(
        offlinePlausibleEventDates(window.__OFFLINE_DATA__.rows),
      ),
    };
  }

  const plausibleDates = offlinePlausibleEventDates(window.__OFFLINE_DATA__.rows).sort();
  const latestDate = plausibleDates.at(-1) || null;
  return {
    years: [...new Set(plausibleDates.map((date) => Number(date.slice(0, 4))))].sort((a, b) => a - b),
    financialYears: offlineFinancialYears(plausibleDates),
    months: [...new Set(plausibleDates.map((date) => Number(date.slice(5, 7))))]
      .sort((a, b) => a - b)
      .map((month) => OFFLINE_MONTHS[month - 1]),
    latestDate,
  };
}

function offlineComparisonMonthRanges(filters, side) {
  const selectedMonths = filters[`months${side}`] ?? filters.months
    ?? filters[`month${side}`] ?? filters.month1;
  const months = (Array.isArray(selectedMonths)
    ? selectedMonths : String(selectedMonths || "").split(","))
    .map((month) => String(month).trim())
    .filter(Boolean);
  const sideYear = filters[`year${side}`];
  const year = Number(sideYear ?? (Number(filters.year) - (side === "2" ? 1 : 0)));
  const monthDays = (calendarYear, month) => new Date(calendarYear, month, 0).getDate();
  return months.map((month) => {
    const monthNumber = OFFLINE_MONTHS.indexOf(month) + 1;
    if (!monthNumber || !Number.isFinite(year)) return null;
    const calendarYear = sideYear && monthNumber < 4 ? year + 1 : year;
    const padded = (number) => String(number).padStart(2, "0");
    return [
      `${calendarYear}-${padded(monthNumber)}-01`,
      `${calendarYear}-${padded(monthNumber)}-${padded(monthDays(calendarYear, monthNumber))}`,
    ];
  }).filter(Boolean).sort((left, right) => left[0].localeCompare(right[0]));
}

function offlineComparisonRange(filters, side) {
  const monthDays = (year, month) => new Date(year, month, 0).getDate();
  const padded = (number) => String(number).padStart(2, "0");
  const makeDate = (year, month, day) => `${year}-${padded(month)}-${padded(day)}`;
  const mode = filters.compareBy;
  if (mode === "Year") {
    const year = Number(filters[`year${side}`]);
    if (filters.month && filters.month !== "All Months") {
      const month = OFFLINE_MONTHS.indexOf(filters.month) + 1;
      const calendarYear = year + (month < 4 ? 1 : 0);
      return [makeDate(calendarYear, month, 1), makeDate(calendarYear, month, monthDays(calendarYear, month))];
    }
    return [makeDate(year, 4, 1), makeDate(year + 1, 3, 31)];
  }
  if (mode === "Month") {
    const ranges = offlineComparisonMonthRanges(filters, side);
    if (!ranges.length) return ["", ""];
    return [ranges[0][0], ranges[ranges.length - 1][1]];
  }
  if (mode === "Last Months") {
    const count = Number(filters.monthsCount);
    const endYear = Number(filters.endYear);
    const endMonth = OFFLINE_MONTHS.indexOf(filters.endMonth) + 1;
    const endMonthIndex = endYear * 12 + endMonth - 1;
    const periodEndMonthIndex = side === "2" ? endMonthIndex : endMonthIndex - count;
    const periodStartMonthIndex = periodEndMonthIndex - count + 1;
    const startYear = Math.floor(periodStartMonthIndex / 12);
    const startMonth = periodStartMonthIndex % 12 + 1;
    const finishYear = Math.floor(periodEndMonthIndex / 12);
    const finishMonth = periodEndMonthIndex % 12 + 1;
    return [makeDate(startYear, startMonth, 1),
      makeDate(finishYear, finishMonth, monthDays(finishYear, finishMonth))];
  }
  if (mode === "Week") {
    const year = Number(filters.year);
    const month = OFFLINE_MONTHS.indexOf(filters.month) + 1;
    const week = Number(filters[`week${side}`]);
    return [makeDate(year, month, (week - 1) * 7 + 1),
      makeDate(year, month, Math.min(week * 7, monthDays(year, month)))];
  }
  if (mode === "Period") {
    const year = Number(filters.year);
    const month = OFFLINE_MONTHS.indexOf(filters.month) + 1;
    const start = filters[`period${side}`] === OFFLINE_PERIODS[0] ? 1
      : filters[`period${side}`] === OFFLINE_PERIODS[1] ? 11 : 21;
    const end = filters[`period${side}`] === OFFLINE_PERIODS[0] ? 10
      : filters[`period${side}`] === OFFLINE_PERIODS[1] ? 20 : monthDays(year, month);
    return [makeDate(year, month, start), makeDate(year, month, end)];
  }
  if (mode === "Date") return [filters[`date${side}`], filters[`date${side}`]];
  return [filters[`start${side}`], filters[`end${side}`]];
}

function offlinePeriodRows(rows, filters, side) {
  const mode = filters.compareBy;
  if (mode === "Year") {
    const [start, end] = offlineComparisonRange(filters, side);
    return rows.filter((row) => {
      const date = offlineEventDate(row);
      return date && date >= start && date <= end;
    });
  }
  if (mode === "Month") {
    const ranges = offlineComparisonMonthRanges(filters, side);
    return rows.filter((row) => {
      const date = offlineEventDate(row);
      return date && ranges.some(([start, end]) => date >= start && date <= end);
    });
  }
  if (mode === "Week" || mode === "Period") {
    const year = Number(filters.year);
    const month = mode === "Month"
      ? filters[`month${side}`] : filters.month;
    const week = mode === "Week" ? Number(filters[`week${side}`]) : null;
    const period = mode === "Period" ? filters[`period${side}`] : null;
    return rows.filter((row) => {
      const date = offlineEventDate(row);
      if (!date || Number(date.slice(0, 4)) !== year) return false;
      const monthNumber = Number(date.slice(5, 7));
      if (month && month !== "All Months" && monthNumber !== OFFLINE_MONTHS.indexOf(month) + 1) return false;
      if (week && Math.floor((Number(date.slice(8, 10)) - 1) / 7) + 1 !== week) return false;
      if (period && offlinePeriod(date) !== period) return false;
      return true;
    });
  }
  const [start, end] = offlineComparisonRange(filters, side);
  return rows.filter((row) => {
    const date = offlineEventDate(row);
    return date && date >= start && date <= end;
  });
}

function offlineChange(current, previous) {
  if (previous === 0) return current === 0 ? 0 : current > 0 ? "New" : null;
  return (current - previous) / previous * 100;
}

function offlineChangeLabel(value) {
  if (value === null || value === undefined) return "N/A";
  if (value === "New") return "New";
  return value === 0 ? "0.0%" : `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function offlineComparisonSummary(metrics, moverData, filters, periodDaysOverride = null) {
  const metricValues = (label) => {
    const metric = metrics.find((item) => item.label === label);
    return metric
      ? metric.values || [metric.first || 0, metric.second || 0]
      : [0, 0];
  };
  const sides = filters.compareBy === "Period" && filters.period === "All Periods"
    ? OFFLINE_PERIODS.map((period) => ({
      period1: period,
      period2: period,
    }))
    : ["1", "2"].map((side) => ({ side }));
  const periodDays = periodDaysOverride || sides.map(({ side, period1, period2 }) => {
    const periodFilters = period1 ? { ...filters, period1, period2 } : filters;
    const [start, end] = offlineComparisonRange(
      periodFilters, period1 ? "1" : side,
    );
    return Math.floor((new Date(`${end}T00:00:00`) - new Date(`${start}T00:00:00`))
      / 86400000) + 1;
  });
  const ipdRevenue = metricValues("IPD revenue");
  const discharges = metricValues("Discharges");
  const averageIpdRevenuePerDischarge = ipdRevenue.map(
    (value, index) => discharges[index] ? value / discharges[index] : 0,
  );
  const lastIndex = ipdRevenue.length - 1;
  const ipdDischargeEffect = discharges[0]
    ? (discharges[lastIndex] - discharges[0]) * averageIpdRevenuePerDischarge[0]
    : ipdRevenue[lastIndex] - ipdRevenue[0];
  const ipdBillPerDischargeEffect = discharges[0]
    ? discharges[lastIndex] * (
      averageIpdRevenuePerDischarge[lastIndex] - averageIpdRevenuePerDischarge[0]
    )
    : 0;
  const creditDue = metricValues("Credit due");
  const cashDue = metricValues("Cash due");
  const collected = ipdRevenue.map((revenue, index) =>
    Math.max(0, revenue - cashDue[index] - creditDue[index]),
  );
  const netIpdChange = ipdRevenue[lastIndex] - ipdRevenue[0];
  const biggestIpdRevenueMovers = {};
  ["departments", "doctors", "panels"].forEach((dimension) => {
    const candidates = (moverData.ipdRevenue[dimension] || [])
      .map((row) => ({
        name: row.name,
        change: Number(row.values[lastIndex] || 0) - Number(row.values[0] || 0),
      }))
      .filter((row) => row.change)
      .sort((left, right) => Math.abs(right.change) - Math.abs(left.change));
    const mover = candidates[0];
    biggestIpdRevenueMovers[dimension] = mover ? {
      ...mover,
      netChangePercent: netIpdChange ? mover.change / netIpdChange * 100 : null,
    } : null;
  });
  return {
    periodDays,
    totalRevenue: metricValues("Revenue"),
    ipdRevenue,
    opdRevenue: metricValues("OPD revenue"),
    discharges,
    averageIpdRevenuePerDischarge,
    ipdDischargeEffect,
    ipdBillPerDischargeEffect,
    creditDue,
    collected,
    collectionRate: ipdRevenue.map(
      (revenue, index) => revenue ? collected[index] / revenue * 100 : 0,
    ),
    biggestIpdRevenueMovers,
  };
}

function offlineHospitalComparison(rows, query, filters) {
  const periodFilters = { ...filters };
  if (filters.compareBy === "Year") periodFilters.year2 = filters.year1;
  else if (filters.compareBy === "Month") periodFilters.month2 = filters.month1;
  else if (filters.compareBy === "From-To") {
    periodFilters.start2 = filters.start1;
    periodFilters.end2 = filters.end1;
  }
  const hospitals = [...new Set(window.__OFFLINE_DATA__.datasets
    .map((item) => item.hospital_name)
    .filter((name) => name && name !== "All Hospitals" && name !== "Default Hospital"))]
    .sort((left, right) => left.localeCompare(right));
  const parts = hospitals.map((hospital) => {
    const partUrl = new URL("/api/comparison", window.location.href);
    partUrl.search = new URLSearchParams({
      hospital,
      filters: JSON.stringify(periodFilters),
    }).toString();
    return offlineComparisonPair(rows, partUrl);
  });
  const available = parts.map((part) => part.hasData);
  const labels = hospitals.filter((_, index) => available[index]);
  const availableParts = parts.filter((part) => part.hasData);
  if (!availableParts.length) {
    return { hasData: false, message: "No records found for the selected comparison period." };
  }
  const base = availableParts[0];
  const seriesKeys = labels.map((_, index) => index < 3
    ? ["first", "second", "third"][index] : `period${index + 1}`);
  const metrics = base.metrics.map((metric, metricIndex) => {
    const values = availableParts.map((part) =>
      Number(part.metrics[metricIndex]?.first) || 0);
    const changeValue = values.length >= 2 && values[0]
      ? (values[values.length - 1] - values[0]) / values[0] * 100 : null;
    return {
      label: metric.label,
      kind: metric.kind,
      values,
      ...(changeValue === null ? { change: "N/A" } : {
        changeValue,
        change: `${changeValue > 0 ? "+" : ""}${changeValue.toFixed(1)}%`,
      }),
    };
  });
  const mergeChart = (collection, key, limit = 10) => {
    const merged = new Map();
    availableParts.forEach((part, index) => {
      (part[collection]?.[key] || []).forEach((row) => {
        if (!merged.has(row.label)) merged.set(row.label, Array(labels.length).fill(0));
        merged.get(row.label)[index] = Number(row.first) || 0;
      });
    });
    const result = [...merged].map(([label, values]) => ({
      label,
      ...Object.fromEntries(labels.map((hospital, index) => [hospital, values[index]])),
      ...Object.fromEntries(seriesKeys.map((seriesKey, index) => [seriesKey, values[index]])),
      Change: values.length >= 2
        ? offlineChangeLabel(offlineChange(values[values.length - 1], values[0])) : 0,
    })).sort((left, right) => Math.max(
      ...seriesKeys.map((keyName) => Number(right[keyName]) || 0),
    ) - Math.max(...seriesKeys.map((keyName) => Number(left[keyName]) || 0)));
    return limit === null ? result : result.slice(0, limit);
  };
  const mergeNamed = (collection, dimension) => {
    const merged = new Map();
    availableParts.forEach((part, index) => {
      (part[collection] || []).forEach((row) => {
        const name = row[dimension];
        if (!name) return;
        if (!merged.has(name)) merged.set(name, Array(labels.length).fill(0));
        merged.get(name)[index] = Number(row[base.labels[0]]) || Number(row.first) || 0;
      });
    });
    return [...merged].map(([name, values]) => ({
      [dimension]: name,
      ...Object.fromEntries(labels.map((hospital, index) => [hospital, values[index]])),
      ...Object.fromEntries(seriesKeys.map((key, index) => [key, values[index]])),
      ...(values.length >= 2 ? {
        Change: offlineChangeLabel(offlineChange(values.at(-1), values[0])),
      } : {}),
    }));
  };
  const chartTotals = Object.fromEntries(Object.keys(base.chartTotals).map((key) => [
    key,
    availableParts.map((part) => Number(part.chartTotals?.[key]?.[0]) || 0),
  ]));
  chartTotals.opdServices = labels.map((hospital, index) =>
    availableParts[index].services.reduce((total, row) => total + Number(row[base.labels[0]] || 0), 0));
  const trends = Object.fromEntries(Object.keys(base.trends).map((key) => {
    const merged = new Map();
    availableParts.forEach((part, index) => {
      (part.trends[key]?.rows || []).forEach((row) => {
        if (!merged.has(row.label)) merged.set(row.label, Array(labels.length).fill(0));
        merged.get(row.label)[index] = Number(row.first) || 0;
      });
    });
    return [key, {
      title: base.trends[key]?.title || "",
      granularity: "day",
      rows: [...merged].map(([label, values]) => ({
        label,
        ...Object.fromEntries(labels.map((hospital, index) => [hospital, values[index]])),
        ...Object.fromEntries(seriesKeys.map((seriesKey, index) => [seriesKey, values[index]])),
      })),
      totals: availableParts.map((part) => Number(part.trends[key]?.totals?.[0]) || 0),
    }];
  }));
  const moverData = {};
  for (const metricKey of Object.keys(base.moverData || {})) {
    moverData[metricKey] = {};
    for (const dimension of Object.keys(base.moverData[metricKey] || {})) {
      const merged = new Map();
      availableParts.forEach((part, index) => {
        (part.moverData?.[metricKey]?.[dimension] || []).forEach((row) => {
          if (!merged.has(row.name)) merged.set(row.name, Array(labels.length).fill(0));
          merged.get(row.name)[index] = Number(row.values?.[0] ?? row.first) || 0;
        });
      });
      moverData[metricKey][dimension] = [...merged].map(([name, values]) => ({
        name, values, first: values[0] || 0, second: values.at(-1) || 0,
      }));
    }
  }
  const revenueValues = metrics.find((metric) => metric.label === "Revenue")?.values || [];
  const chartKeys = Object.keys(base.charts || {});
  const ranges = availableParts.map((part) => part.periodRanges[0]);
  const periodDays = availableParts.map((part) => part.summary.periodDays[0]);
  return {
    ...base,
    hospital: "All Hospitals",
    labels,
    recordCounts: availableParts.map((part) => part.recordCounts[0]),
    metrics,
    periodRanges: ranges,
    summary: offlineComparisonSummary(metrics, moverData, filters, periodDays),
    monthlyTarget: availableParts.reduce((total, part) => total + Number(part.monthlyTarget || 0), 0),
    trends,
    chartTotals,
    revenueTrend: {
      title: "Total revenue comparison",
      rows: [{
        label: "Total revenue",
        ...Object.fromEntries(labels.map((hospital, index) => [hospital, revenueValues[index] || 0])),
        ...Object.fromEntries(seriesKeys.map((key, index) => [key, revenueValues[index] || 0])),
      }],
      totals: revenueValues,
    },
    charts: {
      ...Object.fromEntries(chartKeys.map((key) => [key, mergeChart("charts", key)])),
      opdServices: mergeNamed("services", "Service").map((row) => ({
        label: row.Service,
        ...Object.fromEntries(labels.map((hospital) => [hospital, row[hospital] || 0])),
        ...Object.fromEntries(seriesKeys.map((key) => [key, row[key] || 0])),
        ...(row.Change === undefined ? {} : { Change: row.Change }),
      })),
    },
    fullCharts: Object.fromEntries(Object.keys(base.fullCharts || {}).map((key) =>
      [key, mergeChart("fullCharts", key, null)])),
    departments: mergeNamed("departments", "Department"),
    doctors: mergeNamed("doctors", "Doctor"),
    services: mergeNamed("services", "Service"),
    panels: [],
    moverData,
    managementInsights: base.managementInsights || {},
    insights: [],
  };
}

function offlineComparison(rows, query) {
  const filters = JSON.parse(query.searchParams.get("filters") || "{}");
  if ((query.searchParams.get("hospital") || "All Hospitals") === "All Hospitals"
    && filters.compareBy !== "Period"
    && !(filters.compareBy === "Month" && Object.hasOwn(filters, "years"))) {
    return offlineHospitalComparison(rows, query, filters);
  }
  const monthYearComparison = filters.compareBy === "Month"
    && Object.hasOwn(filters, "years");
  if ((query.searchParams.get("hospital") || "All Hospitals") === "All Hospitals"
    && monthYearComparison) {
    return {
      hasData: false,
      message: "Select an individual hospital for multi-year month comparisons.",
    };
  }
  if ((filters.compareBy !== "Period" || filters.period !== "All Periods")
    && !monthYearComparison) {
    return offlineComparisonPair(rows, query);
  }

  let definitions;
  if (monthYearComparison) {
    const parseList = (value) => (Array.isArray(value)
      ? value : String(value || "").split(","))
      .map((item) => String(item).trim()).filter(Boolean);
    const years = parseList(filters.years);
    const months = parseList(filters.months);
    if (!years.length || !months.length || months.some((month) => !OFFLINE_MONTHS.includes(month))) {
      return { hasData: false, message: "Select valid financial years and months." };
    }
    if (new Set(years).size !== years.length) {
      return { hasData: false, message: "Select each financial year only once." };
    }
    if (years.length === 1 && months.length < 2) {
      return {
        hasData: false,
        message: "Select at least two months to compare within one financial year.",
      };
    }
    const monthOrder = [...OFFLINE_MONTHS.slice(3), ...OFFLINE_MONTHS.slice(0, 3)];
    definitions = years.length === 1
      ? months.sort((left, right) => monthOrder.indexOf(left) - monthOrder.indexOf(right))
        .map((month) => ({
          label: `${month} · ${years[0]}-${String((Number(years[0]) + 1) % 100).padStart(2, "0")}`,
          filters: {
            compareBy: "Month", year1: years[0], months1: [month],
            year2: years[0], months2: [month],
          },
        }))
      : years.map((year) => ({
        label: `${year}-${String((Number(year) + 1) % 100).padStart(2, "0")}`,
        filters: {
          compareBy: "Month", year1: year, months1: months,
          year2: year, months2: months,
        },
      }));
  } else {
    definitions = OFFLINE_PERIODS.map((period) => ({
      label: period,
      filters: { ...filters, period, period1: period, period2: period },
    }));
  }
  const labels = definitions.map((item) => item.label);
  const parts = definitions.map(({ filters: periodFilters }) => {
    const partUrl = new URL("/api/comparison", window.location.href);
    partUrl.search = new URLSearchParams({
      hospital: query.searchParams.get("hospital") || "All Hospitals",
      filters: JSON.stringify(periodFilters),
    }).toString();
    return offlineComparisonPair(rows, partUrl);
  });
  const available = parts.map((part) => part.hasData);
  if (!available.some(Boolean)) {
    return {
      hasData: false,
      message: "No records found for the selected billing periods.",
    };
  }
  const base = parts[available.indexOf(true)];
  const seriesKeys = labels.map((_, index) => index < 3
    ? ["first", "second", "third"][index] : `period${index + 1}`);
  const metrics = base.metrics.map((metric, metricIndex) => ({
    label: metric.label,
    kind: metric.kind,
    values: parts.map((part, index) => available[index]
      ? Number(part.metrics[metricIndex].first) || 0
      : 0),
  }));
  const mergeBreakdownChart = (key, collection, limit) => {
    const rowsByLabel = new Map();
    parts.forEach((part, index) => {
      if (!available[index]) return;
      (part[collection]?.[key] || []).forEach((row) => {
        if (!rowsByLabel.has(row.label)) rowsByLabel.set(row.label, {});
        rowsByLabel.get(row.label)[seriesKeys[index]] = Number(row.first) || 0;
      });
    });
    const rowsForChart = [...rowsByLabel].map(([label, values]) => ({
      label,
      ...Object.fromEntries(seriesKeys.map((seriesKey) => [
        seriesKey, Number(values[seriesKey]) || 0,
      ])),
    })).sort((left, right) => Math.max(
      ...seriesKeys.map((seriesKey) => right[seriesKey]),
    ) - Math.max(...seriesKeys.map((seriesKey) => left[seriesKey])));
    return limit === null ? rowsForChart : rowsForChart.slice(0, limit);
  };
  const charts = Object.fromEntries(Object.keys(base.charts).map((key) =>
    [key, mergeBreakdownChart(key, "charts", 10)]));
  const fullCharts = Object.fromEntries(Object.keys(base.fullCharts || {}).map((key) =>
    [key, mergeBreakdownChart(key, "fullCharts", null)]));
  const chartTotals = Object.fromEntries(Object.keys(base.chartTotals).map((key) => [
    key,
    parts.map((part, index) => available[index]
      ? Number(part.chartTotals[key]?.[0]) || 0
      : 0),
  ]));
  const trends = Object.fromEntries(Object.keys(base.trends).map((key) => {
    const rowsByLabel = new Map();
    parts.forEach((part, index) => {
      if (!available[index]) return;
      const startDay = Number(part.periodRanges?.[0]?.[0]?.slice(8, 10)) || 1;
      const trend = part.trends[key] || {};
      (trend.rows || []).forEach((row) => {
        const label = String(startDay + Number(row.label) - 1);
        if (!rowsByLabel.has(label)) rowsByLabel.set(label, {});
        rowsByLabel.get(label)[seriesKeys[index]] = Number(row.first) || 0;
      });
    });
    const labels = [...rowsByLabel.keys()].sort((left, right) => Number(left) - Number(right));
    return [key, {
      title: base.trends[key]?.title || "",
      granularity: "day",
      rows: labels.map((label) => ({
        label,
        ...Object.fromEntries(seriesKeys.map((seriesKey) => [
          seriesKey, rowsByLabel.get(label)[seriesKey] || 0,
        ])),
      })),
      totals: parts.map((part, index) => available[index]
        ? Number(part.trends[key]?.totals?.[0]) || 0
        : 0),
    }];
  }));
  const moverData = Object.fromEntries(Object.entries(base.moverData || {}).map(
    ([metricKey, dimensions]) => [metricKey, Object.fromEntries(
      Object.keys(dimensions).map((dimension) => {
        const valuesByName = new Map();
        parts.forEach((part, index) => {
          if (!available[index]) return;
          (part.moverData?.[metricKey]?.[dimension] || []).forEach((row) => {
            if (!valuesByName.has(row.name)) valuesByName.set(row.name, Array(labels.length).fill(0));
            valuesByName.get(row.name)[index] = Number(row.values?.[0]) || 0;
          });
        });
        return [dimension, [...valuesByName].map(([name, values]) => ({ name, values }))];
      }),
    )],
  ));
  const ranges = definitions.map(({ filters: periodFilters }) =>
    offlineComparisonRange(periodFilters, "1"));
  const rangeDayCount = (rangeList) => rangeList.reduce((total, [start, end]) =>
    total + Math.max(0,
      Math.floor((new Date(`${end}T00:00:00`) - new Date(`${start}T00:00:00`))
        / 86400000) + 1), 0);
  const summaryPeriodDays = parts.map((part, index) => available[index]
    ? Number(part.summary?.periodDays?.[0]) || 0
    : rangeDayCount(monthYearComparison
      ? offlineComparisonMonthRanges(definitions[index].filters, "1")
      : [ranges[index]]));
  const summary = offlineComparisonSummary(metrics, moverData, filters, summaryPeriodDays);
  const revenueValues = metrics.find((metric) => metric.label === "Revenue")?.values || [];
  return {
    ...base,
    labels,
    recordCounts: parts.map((part, index) => available[index] ? part.recordCounts[0] : 0),
    metrics,
    periodRanges: ranges,
    summary,
    moverData,
    chartTotals,
    charts,
    fullCharts,
    trends,
    revenueTrend: {
      title: "Total revenue by billing period",
      rows: [{
        label: "Total revenue",
        ...Object.fromEntries(seriesKeys.map((key, index) => [key, revenueValues[index] || 0])),
      }],
      totals: revenueValues,
    },
    insights: metrics.slice(0, 4).map((metric) => {
      const first = metric.values[0] || 0;
      const last = metric.values[metric.values.length - 1] || 0;
      const change = offlineChangeLabel(offlineChange(last, first));
      return {
        label: metric.label,
        message: change !== "0.0%" && change !== "N/A"
          ? `${labels[labels.length - 1]} is ${change} versus ${labels[0]}.`
          : `${metric.label} is broadly unchanged across billing periods.`,
        positive: last > first
          && !["Occupancy", "Average stay"].includes(metric.label),
      };
    }),
  };
}

function offlineComparisonPair(rows, query) {
  const hospital = query.searchParams.get("hospital") || "All Hospitals";
  const filters = JSON.parse(query.searchParams.get("filters") || "{}");
  const scoped = hospital === "All Hospitals" ? rows
    : rows.filter((row) => window.__OFFLINE_DATA__.datasets[row[0]].hospital_name === hospital);
  const first = offlinePeriodRows(scoped, filters, "1");
  const second = offlinePeriodRows(scoped, filters, "2");
  const firstAdmissions = offlineAdmissionEvents(first);
  const secondAdmissions = offlineAdmissionEvents(second);
  if (!first.length || !second.length) {
    return { hasData: false, message: `No records found for the ${!first.length ? "first" : "second"} comparison period.` };
  }
  const [range1, range2] = [offlineComparisonRange(filters, "1"), offlineComparisonRange(filters, "2")];
  let labels;
  if (filters.compareBy === "Year") {
    labels = ["1", "2"].map((side) => {
      const year = Number(filters[`year${side}`]);
      if (filters.month && filters.month !== "All Months") {
        const month = OFFLINE_MONTHS.indexOf(filters.month) + 1;
        return `${filters.month} ${year + (month < 4 ? 1 : 0)}`;
      }
      return `${year}-${String((year + 1) % 100).padStart(2, "0")}`;
    });
  } else if (filters.compareBy === "Month") {
    const monthLabel = (side) => {
      const monthValue = filters[`months${side}`] ?? filters[`month${side}`]
        ?? filters.months ?? filters.month1;
      const monthNames = (Array.isArray(monthValue)
        ? monthValue : String(monthValue || "").split(","))
        .map((month) => String(month).trim()).filter(Boolean);
      return monthNames.join(", ") || "Month";
    };
    labels = [monthLabel("1"), monthLabel("2")];
  }
  else if (filters.compareBy === "Last Months") {
    labels = [range1, range2].map(([start, end]) => {
      const format = (date) => `${OFFLINE_MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3)} ${date.slice(0, 4)}`;
      return `${format(start)} – ${format(end)}`;
    });
  } else if (filters.compareBy === "Week") labels = [`Week ${filters.week1}`, `Week ${filters.week2}`];
  else if (filters.compareBy === "Period") labels = [filters.period1, filters.period2];
  else if (filters.compareBy === "Date") labels = [filters.date1, filters.date2];
  else labels = [`${filters.start1} – ${filters.end1}`, `${filters.start2} – ${filters.end2}`];
  if (labels[0] === labels[1]) labels = [`${labels[0]} · Period 1`, `${labels[1]} · Period 2`];
  const monthlyTarget = offlineMonthlyTarget(hospital);
  const targetRanges = filters.compareBy === "Month"
    ? ["1", "2"].map((side) => offlineComparisonMonthRanges(filters, side))
    : [[range1], [range2]];
  const targets = targetRanges.map((ranges) => offlineTargetForRanges(monthlyTarget, ranges));
  const selectedDays = [range1, range2].map(([start, end]) =>
    Math.floor((new Date(`${end}T00:00:00`) - new Date(`${start}T00:00:00`))
      / 86400000) + 1);
  const periodDays = ["1", "2"].map((side, index) => {
    const ranges = filters.compareBy === "Month"
      ? offlineComparisonMonthRanges(filters, side) : [index === 0 ? range1 : range2];
    const dates = (index === 0 ? first : second)
      .map(offlineEventDate).filter(Boolean).sort();
    const latest = dates[dates.length - 1];
    return ranges.reduce((total, [start, end]) => {
      if (latest && start > latest) return total;
      const cappedEnd = latest && latest < end ? latest : end;
      return total + Math.max(0,
        Math.floor((new Date(`${cappedEnd}T00:00:00`) - new Date(`${start}T00:00:00`))
          / 86400000) + 1);
    }, 0);
  });
  const kpis = [
    offlineKpis(first, hospital, targets[0], selectedDays[0], firstAdmissions),
    offlineKpis(second, hospital, targets[1], selectedDays[1], secondAdmissions),
  ];
  const metricDefs = [
    ["Revenue", "revenue", "currency"], ["IPD revenue", "ipd_revenue", "currency"],
    ["OPD revenue", "opd_revenue", "currency"], ["Revenue target", "target", "currency"],
    ["Target achievement", "achievement", "percent"], ["Admissions", "admissions", "count"],
    ["Discharges", "discharges", "count"], ["OPD consultations", "opd_consultation", "count"],
    ["Occupancy", "occupancy", "percent"], ["Occupied bed days", "bed_days", "count"],
    ["Average stay", "alos", "days"], ["Cash due", "cash_due", "currency"],
    ["Credit due", "credit_due", "currency"],
  ];
  const metrics = metricDefs.map(([label, key, kind]) => {
    const changeValue = offlineChange(kpis[1][key], kpis[0][key]);
    return { label, first: kpis[0][key], second: kpis[1][key],
      change: offlineChangeLabel(changeValue), changeValue, kind };
  });
  const countBy = (periodRows, predicate, dimension, value = null, missingName = "Unknown") =>
    offlineGroup(periodRows, predicate, dimension, value, missingName);
  const pairChart = (left, right, limit = 10) => {
    const names = new Set([...left.keys(), ...right.keys()]);
    const rows = [...names].map((label) => ({ label, first: left.get(label) || 0, second: right.get(label) || 0 }))
      .sort((a, b) => Math.max(b.first, b.second) - Math.max(a.first, a.second));
    return limit === null ? rows : rows.slice(0, limit);
  };
  const pairMoverRows = (left, right) => {
    const names = new Set([...left.keys(), ...right.keys()]);
    return [...names].map((name) => ({
      name,
      values: [left.get(name) || 0, right.get(name) || 0],
    }));
  };
  const pairNamedRows = (left, right, nameKey) => {
    const names = new Set([...left.keys(), ...right.keys()]);
    return [...names].map((name) => ({
      [nameKey]: name,
      [labels[0]]: left.get(name) || 0,
      [labels[1]]: right.get(name) || 0,
    }));
  };
  const consultation = offlineConsultationMatcher();
  const dischargeDepartments = [
    countBy(first, (row) => offlineField(row, "type") === "Discharge", "department"),
    countBy(second, (row) => offlineField(row, "type") === "Discharge", "department"),
  ];
  const dischargeDoctors = [
    countBy(first, (row) => offlineField(row, "type") === "Discharge", "doctor"),
    countBy(second, (row) => offlineField(row, "type") === "Discharge", "doctor"),
  ];
  const admissionDepartments = [
    countBy(firstAdmissions, () => true, "department"),
    countBy(secondAdmissions, () => true, "department"),
  ];
  const admissionDoctors = [
    countBy(firstAdmissions, () => true, "doctor"),
    countBy(secondAdmissions, () => true, "doctor"),
  ];
  const ipdRevenueDepartments = [
    countBy(first, (row) => offlineField(row, "type") === "Discharge", "department", "amount", null),
    countBy(second, (row) => offlineField(row, "type") === "Discharge", "department", "amount", null),
  ];
  const ipdRevenueDoctors = [
    countBy(first, (row) => offlineField(row, "type") === "Discharge", "doctor", "amount", null),
    countBy(second, (row) => offlineField(row, "type") === "Discharge", "doctor", "amount", null),
  ];
  const opdDoctors = [
    countBy(first, consultation, "doctor"),
    countBy(second, consultation, "doctor"),
  ];
  const opdDepartments = [
    countBy(first, consultation, "department"),
    countBy(second, consultation, "department"),
  ];
  const panels = [
    countBy(first, (row) => offlineField(row, "type") === "Discharge", "panel", "amount"),
    countBy(second, (row) => offlineField(row, "type") === "Discharge", "panel", "amount"),
  ];
  const serviceFilter = (row) => offlineIsOpd(row)
    && offlineField(row, "service")
    && String(offlineField(row, "service")).toLowerCase() !== "consultation";
  const services = [
    countBy(first, serviceFilter, "service"),
    countBy(second, serviceFilter, "service"),
  ];
  const chartGroups = {
    dischargeDepartments, dischargeDoctors, admissionDepartments, admissionDoctors,
    ipdRevenueDepartments, ipdRevenueDoctors, opdDoctors, opdServices: services, panels,
  };
  const charts = Object.fromEntries(Object.entries(chartGroups).map(([key, [left, right]]) => [
    key === "opdServices" ? "services" : key,
    pairChart(left, right),
  ]));
  const fullCharts = Object.fromEntries(Object.entries(chartGroups)
    .filter(([key]) => key !== "panels")
    .map(([key, [left, right]]) => [
      key === "opdServices" ? "services" : key,
      pairChart(left, right, null),
    ]));
  const chartTotals = Object.fromEntries(Object.entries(chartGroups).map(([key, [left, right]]) => [
    key,
    [left, right].map((group) => [...group.values()].reduce((total, value) => total + value, 0)),
  ]));
  const comparisonTrends = {
    admissions: offlineComparisonCountTrend(
      first, second, filters, "Admission", "IPD admission",
    ),
    discharges: offlineComparisonCountTrend(first, second, filters, "Discharge", "IPD discharge"),
    opdConsultations: offlineComparisonCountTrend(first, second, filters, "opd", "OPD consultation"),
    revenue: offlineComparisonCountTrend(first, second, filters, "revenue", "Total revenue"),
  };
  const moverData = {
    ipdRevenue: {
      departments: pairMoverRows(
        countBy(first, (row) => offlineField(row, "type") === "Discharge", "department", "amount", null),
        countBy(second, (row) => offlineField(row, "type") === "Discharge", "department", "amount", null),
      ),
      doctors: pairMoverRows(
        countBy(first, (row) => offlineField(row, "type") === "Discharge", "doctor", "amount", null),
        countBy(second, (row) => offlineField(row, "type") === "Discharge", "doctor", "amount", null),
      ),
      panels: pairMoverRows(
        countBy(first, (row) => offlineField(row, "type") === "Discharge", "panel", "amount"),
        countBy(second, (row) => offlineField(row, "type") === "Discharge", "panel", "amount"),
      ),
    },
    ipdDischarges: {
      departments: pairMoverRows(
        countBy(first, (row) => offlineField(row, "type") === "Discharge", "department"),
        countBy(second, (row) => offlineField(row, "type") === "Discharge", "department"),
      ),
      doctors: pairMoverRows(
        countBy(first, (row) => offlineField(row, "type") === "Discharge", "doctor"),
        countBy(second, (row) => offlineField(row, "type") === "Discharge", "doctor"),
      ),
      panels: pairMoverRows(
        countBy(first, (row) => offlineField(row, "type") === "Discharge", "panel"),
        countBy(second, (row) => offlineField(row, "type") === "Discharge", "panel"),
      ),
    },
    ipdAdmissions: {
      departments: pairMoverRows(
        countBy(firstAdmissions, () => true, "department"),
        countBy(secondAdmissions, () => true, "department"),
      ),
      doctors: pairMoverRows(
        countBy(firstAdmissions, () => true, "doctor"),
        countBy(secondAdmissions, () => true, "doctor"),
      ),
      panels: pairMoverRows(
        countBy(firstAdmissions, () => true, "panel"),
        countBy(secondAdmissions, () => true, "panel"),
      ),
    },
    opdConsultations: {
      departments: pairMoverRows(
        countBy(first, consultation, "department"),
        countBy(second, consultation, "department"),
      ),
      doctors: pairMoverRows(
        countBy(first, consultation, "doctor"),
        countBy(second, consultation, "doctor"),
      ),
      panels: pairMoverRows(
        countBy(first, consultation, "panel"),
        countBy(second, consultation, "panel"),
      ),
    },
  };
  const revenueTrend = offlineComparisonTrend(first, second, filters, labels);
  const insights = [
    offlineInsights(first, monthlyTarget, periodDays[0]),
    offlineInsights(second, monthlyTarget, periodDays[1]),
  ];
  const namedRows = (left, right, nameKey) => pairNamedRows(left, right, nameKey);
  const serviceRows = pairNamedRows(services[0], services[1], "Service");
  return {
    hasData: true, hospital, labels, recordCounts: [first.length, second.length], metrics,
    periodRanges: [range1, range2],
    monthlyTarget,
    trends: comparisonTrends,
    summary: offlineComparisonSummary(metrics, moverData, filters, periodDays), moverData,
    chartTotals,
    charts,
    fullCharts,
    departments: namedRows(ipdRevenueDepartments[0], ipdRevenueDepartments[1], "Department"),
    doctors: namedRows(ipdRevenueDoctors[0], ipdRevenueDoctors[1], "Doctor"),
    dischargeDepartments: namedRows(dischargeDepartments[0], dischargeDepartments[1], "Dept. Name"),
    dischargeDoctors: namedRows(dischargeDoctors[0], dischargeDoctors[1], "Doctor Name"),
    admissionDepartments: namedRows(admissionDepartments[0], admissionDepartments[1], "Dept. Name"),
    admissionDoctors: namedRows(admissionDoctors[0], admissionDoctors[1], "Doctor Name"),
    opdDepartments: namedRows(opdDepartments[0], opdDepartments[1], "Dept. Name"),
    opdDoctors: namedRows(opdDoctors[0], opdDoctors[1], "Doctor Name"),
    panels: pairNamedRows(panels[0], panels[1], "Panel"),
    services: serviceRows,
    revenueTrend,
    managementInsights: { [labels[0]]: insights[0], [labels[1]]: insights[1] },
    insights: metrics.slice(0, 4).map((metric) => ({
      label: metric.label,
      message: metric.change !== "0.0%" && metric.change !== "N/A"
        ? `${labels[1]} is ${metric.change} versus ${labels[0]}.`
        : `${metric.label} is broadly unchanged between periods.`,
      positive: typeof metric.changeValue === "number" && metric.changeValue > 0
        && !["Occupancy", "Average stay"].includes(metric.label),
    })),
  };
}

function offlineComparisonCountTrend(first, second, filters, kind, titleName) {
  const mode = filters.compareBy;
  const ranges = [offlineComparisonRange(filters, "1"), offlineComparisonRange(filters, "2")];
  const dateNumber = (value) => {
    const [year, month, day] = value.split("-").map(Number);
    return Date.UTC(year, month - 1, day) / 86400000;
  };
  const monthNumber = (value) => {
    const [year, month] = value.split("-").map(Number);
    return year * 12 + month;
  };
  const rangeDays = ranges.map(([start, end]) => dateNumber(end) - dateNumber(start) + 1);
  const isConsultation = offlineConsultationMatcher();
  const monthly = mode === "Year" && (!filters.month || filters.month === "All Months");
  const longRange = mode === "Last Months" || (mode === "From-To" && Math.max(...rangeDays) > 62);
  const groupedFor = (rows, range) => {
    const grouped = new Map();
    rows.forEach((row) => {
      const type = offlineField(row, "type");
      if (kind === "opd") {
        if (!isConsultation(row)) return;
      } else if (kind === "revenue"
        ? type !== "Discharge" && !offlineIsOpdRevenue(row) : type !== kind) return;
      const date = offlineEventDate(row);
      if (!date) return;
      let key;
      if (monthly) {
        key = ((Number(date.slice(5, 7)) - 4 + 12) % 12) + 1;
      } else if (longRange) {
        key = monthNumber(date) - monthNumber(range[0]) + 1;
      } else if (mode === "Month") {
        key = Number(date.slice(8, 10));
      } else {
        key = dateNumber(date) - dateNumber(range[0]) + 1;
      }
      const value = kind === "revenue" ? Number(offlineField(row, "amount") || 0) : 1;
      grouped.set(key, (grouped.get(key) || 0) + value);
    });
    return grouped;
  };
  const groups = [groupedFor(first, ranges[0]), groupedFor(second, ranges[1])];
  const granularity = monthly || longRange ? "month" : "day";
  const length = monthly ? 12 : longRange
    ? Math.max(...ranges.map(([start, end]) => monthNumber(end) - monthNumber(start) + 1))
    : mode === "Month" ? Math.max(...ranges.map(([, end]) => Number(end.slice(8, 10))))
    : Math.max(...rangeDays);
  const labels = Array.from({ length }, (_, index) => {
    const number = index + 1;
    if (mode === "Last Months") {
      const [year, month] = ranges[1][0].split("-").map(Number);
      const absoluteMonth = year * 12 + month - 1 + index;
      return `${OFFLINE_MONTHS[absoluteMonth % 12].slice(0, 3)} ${Math.floor(absoluteMonth / 12)}`;
    }
    return monthly
      ? OFFLINE_MONTHS[(index + 3) % 12].slice(0, 3)
      : longRange ? `Month ${number}` : String(number);
  });
  return {
    title: `${titleName} trend by ${granularity}`,
    granularity,
    rows: labels.map((label, index) => ({
      label,
      first: groups[0].get(index + 1) || 0,
      second: groups[1].get(index + 1) || 0,
    })),
    totals: groups.map((group) => [...group.values()].reduce((total, value) => total + value, 0)),
  };
}

function offlineComparisonTrend(first, second, filters, labels) {
  const mode = filters.compareBy;
  const trendFor = (rows, side) => {
    const eligible = rows.filter((row) => {
      const type = offlineField(row, "type");
      return (type === "Discharge" && offlineField(row, "dod"))
        || (offlineIsOpdRevenue(row) && offlineField(row, "doa"));
    });
    const grouped = new Map();
    eligible.forEach((row) => {
      const date = offlineField(row, "type") === "Discharge"
        ? offlineField(row, "dod")
        : offlineField(row, "doa");
      let key;
      if (mode === "Year" || mode === "From-To") {
        key = mode === "Year"
          ? OFFLINE_MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3)
          : `${OFFLINE_MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3)} ${date.slice(0, 4)}`;
      } else if (mode === "Last Months") {
        const range = offlineComparisonRange(filters, side);
        const offset = (Number(date.slice(0, 4)) - Number(range[0].slice(0, 4))) * 12
          + Number(date.slice(5, 7)) - Number(range[0].slice(5, 7));
        const currentRange = offlineComparisonRange(filters, "2");
        const currentYear = Number(currentRange[0].slice(0, 4));
        const currentMonth = Number(currentRange[0].slice(5, 7));
        const absoluteMonth = currentYear * 12 + currentMonth - 1 + offset;
        key = `${OFFLINE_MONTHS[absoluteMonth % 12].slice(0, 3)} ${Math.floor(absoluteMonth / 12)}`;
      } else if (mode === "Month" || mode === "Period") key = offlinePeriod(date);
      else if (mode === "Week") key = `Week ${Math.floor((Number(date.slice(8, 10)) - 1) / 7) + 1}`;
      else key = filters[`date${side}`];
      grouped.set(key, (grouped.get(key) || 0) + Number(offlineField(row, "amount") || 0));
    });
    if (mode === "Year") {
      const fiscalMonths = [...OFFLINE_MONTHS.slice(3), ...OFFLINE_MONTHS.slice(0, 3)];
      return new Map(fiscalMonths.map((month) => [
        month.slice(0, 3), grouped.get(month.slice(0, 3)) || 0,
      ]));
    }
    if (mode === "Last Months") {
      const currentRange = offlineComparisonRange(filters, "2");
      const [year, month] = currentRange[0].split("-").map(Number);
      const count = Number(filters.monthsCount);
      const labels = Array.from({ length: count }, (_, index) => {
        const absoluteMonth = year * 12 + month - 1 + index;
        return `${OFFLINE_MONTHS[absoluteMonth % 12].slice(0, 3)} ${Math.floor(absoluteMonth / 12)}`;
      });
      return new Map(labels.map((label) => [label, grouped.get(label) || 0]));
    }
    if (mode === "Month" || mode === "Period") return new Map(OFFLINE_PERIODS.map((period) => [period, grouped.get(period) || 0]));
    if (mode === "Week") return new Map([1, 2, 3, 4, 5].map((week) => [`Week ${week}`, grouped.get(`Week ${week}`) || 0]));
    if (mode === "From-To") return new Map([...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0])));
    return grouped;
  };
  const left = trendFor(first, "1");
  const right = trendFor(second, "2");
  const order = mode === "Year"
    ? [...OFFLINE_MONTHS.slice(3), ...OFFLINE_MONTHS.slice(0, 3)].map((month) => month.slice(0, 3))
    : mode === "Last Months" ? [...right.keys()]
    : mode === "Month" || mode === "Period" ? OFFLINE_PERIODS
      : mode === "Week" ? [1, 2, 3, 4, 5].map((week) => `Week ${week}`)
        : [...new Set([...left.keys(), ...right.keys()])];
  const title = {
    Year: "Total revenue trend by month", Month: "Total revenue trend by billing period",
    "Last Months": "Total revenue trend by month",
    Week: "Total revenue by week", Period: "Total revenue by billing period",
    Date: "Total revenue on selected dates", "From-To": "Total revenue trend by month",
  }[mode] || "Total revenue trend";
  return {
    title,
    rows: order.map((label) => ({ label, first: left.get(label) || 0, second: right.get(label) || 0 })),
    totals: [first, second].map((rows) => offlineSum(rows,
      (row) => offlineField(row, "type") === "Discharge" || offlineIsOpdRevenue(row),
      "amount")),
  };
}

window.fetch = async (input, options = {}) => {
  await offlineReady;
  const url = new URL(typeof input === "string" ? input : input.url, window.location.href);
  const pathname = url.protocol === "file:"
    ? url.pathname.replace(/^\/[A-Za-z]:/, "")
    : url.pathname;
  if (options.method && options.method !== "GET") {
    return new Response(JSON.stringify({ error: "This action is not available in an offline report." }), {
      status: 400, headers: { "Content-Type": "application/json" },
    });
  }
  try {
    let payload;
    if (pathname === "/api/options") {
      const datasets = window.__OFFLINE_DATA__.datasets;
      const defaultHospital = datasets[0]?.hospital_name || null;
      const defaultRows = defaultHospital ? offlineHospitalRows(defaultHospital) : [];
      const dateOptions = offlineDatePickerOptions(defaultRows);
      payload = {
        datasets, hospitals: [...new Set(datasets.map((item) => item.hospital_name))].sort(),
        periods: OFFLINE_PERIODS, defaultDatasetId: datasets[0]?.dataset_id || null,
        defaultHospital,
        months: offlineMonths(defaultRows), dateRange: dateOptions.dateRange,
        dateOptions,
        comparison: offlineComparisonOptions(),
      };

      function downloadOfflineCsv() {
        const activeView = document.querySelector(".view-tab.is-active")?.dataset.view || "overview";
        let rows;
        if (activeView === "comparison") {
          const result = window.__OFFLINE_COMPARISON_RESULT__;
          if (!result) {
            toast("Compare two periods before exporting.", true);
            return;
          }
          rows = result.metrics.map((metric) => ({
            Section: "Metric", Label: metric.label,
            [result.labels[0]]: metric.first, [result.labels[1]]: metric.second,
            Change: metric.change,
          }));
        } else {
          const filters = selectedFilters();
          const [minDate, maxDate] = offlineRange(offlineHospitalRows(filters.hospital));
          const range = filters.range || { start: minDate, end: maxDate };
          const filtered = offlineFilter(
            offlineFilterRange(
              offlineHospitalRows(filters.hospital), range.start, range.end,
            ),
            filters.month,
            filters.period,
          );
          const headers = ["DOA", "DOD", "Type", "Month", "Dept. Name", "Doctor Name",
            "Panel Name", "Room Category", "Settlement Amount Approved", "Service Type",
            "Service Name", "Service Final Amount", "Cash Due", "Credit Due", "Bed Days",
            "Service Amount", "Settlement Amount Received", "Service Date", "File Id",
            "Source Panel Name"];
          rows = filtered.map((row) => Object.fromEntries(headers.map((header, index) =>
            [header, row[index + 1] ?? ""])));
        }
        const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
        const csv = [headers, ...rows.map((row) => headers.map((header) => row[header] ?? ""))]
          .map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(","))
          .join("\r\n");
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
        link.download = activeView === "comparison"
          ? "Vedansh_Medicare_Comparison.csv" : "Vedansh_Medicare_Dashboard_Data.csv";
        link.click();
        URL.revokeObjectURL(link.href);
      }

      document.addEventListener("DOMContentLoaded", () => {
        if (!window.__OFFLINE_REPORT__) return;
        document.querySelector("#export-button")?.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopImmediatePropagation();
          downloadOfflineCsv();
        }, true);
      });
    } else if (pathname === "/api/uploads") {
      payload = { uploads: [] };
    } else if (pathname === "/api/room-category-dashboard") {
      payload = offlineRoomCategoryDashboard(url);
    } else if (pathname === "/api/dashboard") {
      payload = offlineDashboard(url);
    } else if (pathname === "/api/dashboard/hospital-kpis") {
      payload = offlineDashboardHospitalKpis(url);
    } else if (pathname === "/api/comparison/options") {
      payload = offlineComparisonOptions();
    } else if (pathname === "/api/comparison") {
      payload = offlineComparison(window.__OFFLINE_DATA__.rows, url);
      window.__OFFLINE_COMPARISON_RESULT__ = payload;
    } else if (pathname === "/api/prediction") {
      const hospital = url.searchParams.get("hospital") || "All Hospitals";
      const filters = JSON.parse(url.searchParams.get("filters") || "{}");
      const horizon = String(filters.horizon || 12);
      if (hospital === "All Hospitals") {
        return new Response(JSON.stringify({
          error: "Choose a specific hospital before predicting.",
        }), {
          status: 400, headers: { "Content-Type": "application/json" },
        });
      }
      const key = JSON.stringify([hospital, horizon]);
      payload = window.__OFFLINE_DATA__.predictions?.[key];
      if (!payload) {
        return new Response(JSON.stringify({
          error: "This prediction setting is not included in the offline report.",
        }), {
          status: 400, headers: { "Content-Type": "application/json" },
        });
      }
    } else {
      payload = { error: "This action is not available in an offline report." };
      return new Response(JSON.stringify(payload), {
        status: 400, headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify(payload), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 400, headers: { "Content-Type": "application/json" },
    });
  }
};