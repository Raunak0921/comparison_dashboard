"use strict";

const COLORS = {
  navy: "#102f49",
  teal: "#168f88",
  green: "#277a59",
  red: "#c94f4b",
  blue: "#4b86c5",
  orange: "#e4953f",
  grid: "#e9eff3",
  muted: "#4a5d6e",
};
const PERIODS = ["1-10 Days", "11-20 Days", "21-31 Days"];
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DASHBOARD_HOSPITALS = [
  "Surya Hospital",
  "NIMMS Multi Super Speciality Hospital",
  "NIMMS Dadri",
  "Vedansh Hospital",
];
const COMPARISON_SERIES_KEYS = ["first", "second", "third"];
const comparisonSeriesKey = (index) =>
  COMPARISON_SERIES_KEYS[index] || `period${index + 1}`;
const comparisonSeriesColor = (index) => {
  const colors = ["#315a78", "#b17a3e", "#168f88", "#3b2f5b"];
  return colors[index] || `hsl(${(index * 137.508 + 24) % 360} 54% 34%)`;
};
function comparisonChangeColor(firstValue, lastValue, firstIndex, lastIndex) {
  if (lastValue > firstValue) return comparisonSeriesColor(lastIndex);
  if (lastValue < firstValue) return comparisonSeriesColor(firstIndex);
  return COLORS.muted;
}
const DASHBOARD_CATEGORY_MAX_ROWS = 15;
const DASHBOARD_CATEGORY_ROW_HEIGHT = 28;
const COMPARISON_COMPACT_CATEGORY_LIMIT = 8;
const COMPARISON_HORIZONTAL_COMPACT_CATEGORY_LIMIT = 5;
const $ = (selector) => document.querySelector(selector);
const chartFullViewConfigs = new WeakMap();
const comparisonFullViewConfigs = new WeakMap();
let multiSelectOutsideClickBound = false;
const state = {
  options: null,
  dashboard: null,
  toastTimer: null,
  chartFrame: 0,
  charts: [],
  dashboardRequestId: 0,
  dashboardDataCache: new Map(),
  comparisonMoverMetric: "ipdRevenue",
  comparisonMoverDimension: "departments",
  comparisonExpandedPanelCategories: new Set(),
  roomCategoryRequestId: 0,
  roomCategoryRequestKey: null,
  sectionRefreshNeeded: {
    overview: true,
    "room-category": true,
    comparison: true,
  },
  comparisonView: "numbers",
  comparisonLoading: false,
  comparisonOptionsRequestId: 0,
  appliedRange: null,
  rangeHospital: null,
  activeRangeView: "overview",
  rangeStates: {
    overview: null,
    "room-category": null,
  },
};

function dashboardHospitalNames(options = state.options) {
  const hospitalOrder = new Map(
    DASHBOARD_HOSPITALS.map((hospital, index) => [hospital.toLowerCase(), index]),
  );
  return [...new Set((options?.datasets || [])
    .map((dataset) => String(dataset.hospital_name || "").trim())
    .filter((hospital) => hospital && hospital !== "Default Hospital"))]
    .sort((first, second) => {
      const firstOrder = hospitalOrder.get(first.toLowerCase());
      const secondOrder = hospitalOrder.get(second.toLowerCase());
      if (firstOrder !== undefined || secondOrder !== undefined) {
        return (firstOrder ?? Number.MAX_SAFE_INTEGER)
          - (secondOrder ?? Number.MAX_SAFE_INTEGER);
      }
      return first.localeCompare(second);
    });
}

function setOverviewChartsVisible(visible) {
  const overview = $("#overview-view");
  overview.classList.toggle("kpis-only", !visible);
  overview.querySelectorAll(".chart-grid, .dashboard-lower-grid").forEach((chartSection) => {
    chartSection.style.display = visible ? "" : "none";
  });
}

const rupeeFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const croreFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const comparisonLakhFormatter = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const comparisonExactCurrencyFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const comparisonExactNumberFormatter = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 2,
});

function actualRupeeMoney(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? rupeeFormatter.format(amount) : "—";
}

function rupeeMoney(value) {
  const amount = Number(value || 0);
  if (Math.abs(amount) >= 100000) {
    return `${croreFormatter.format(amount / 10000000)} Cr`;
  }
  return rupeeFormatter.format(amount);
}

function comparisonDisplayMoney(value) {
  const amount = Number(value || 0);
  return `₹${comparisonLakhFormatter.format(amount / 100000)} L`;
}

function compactMoney(value) {
  return comparisonDisplayMoney(value);
}

function moneyAxis(value) {
  return rupeeMoney(value);
}

function targetMoney(value) {
  return rupeeMoney(value);
}

function number(value) {
  return Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

function comparisonExactValue(value, kind) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  if (kind === "currency" || kind === "fullCrores") {
    return comparisonExactCurrencyFormatter.format(amount);
  }
  const exactNumber = comparisonExactNumberFormatter.format(amount);
  if (kind === "percent") return `${exactNumber}%`;
  if (kind === "days") return `${exactNumber} days`;
  return exactNumber;
}

function comparisonExactChange(value, kind) {
  const amount = Number(value) || 0;
  const sign = amount > 0 ? "+" : amount < 0 ? "−" : "";
  return `${sign}${comparisonExactValue(Math.abs(amount), kind)}`;
}

function attachComparisonValueTip(element, label, value, kind, formatter = comparisonExactValue) {
  const exactValue = formatter(value, kind);
  element.classList.add("comparison-exact-value");
  element.dataset.comparisonTip = JSON.stringify({
    title: label,
    lines: [{ label: "Exact value", value: exactValue }],
  });
  element.tabIndex = 0;
  element.setAttribute("aria-label", `${label}: ${exactValue}`);
}

function attachComparisonDetailsTip(element, title, lines) {
  element.classList.add("comparison-exact-value");
  element.dataset.comparisonTip = JSON.stringify({ title, lines });
  element.tabIndex = 0;
  element.setAttribute(
    "aria-label",
    `${title}: ${lines.map((line) => `${line.label}, ${line.value}`).join("; ")}`,
  );
}

function dateText(value) {
  if (!value) return "Not available";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return parsed.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function toast(message, isError = false) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.toggle("is-error", isError);
  element.classList.add("is-visible");
  window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => element.classList.remove("is-visible"), 3600);
}

async function request(url, options = {}) {
  const response = await fetch(url, options);
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("application/json")
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    throw new Error(body && body.error ? body.error : `Request failed (${response.status}).`);
  }
  return body;
}

function addOptions(select, values, { placeholder = null, selected = null } = {}) {
  select.replaceChildren();
  if (placeholder !== null) {
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = placeholder;
    select.append(empty);
  }
  const selectedValue = selected == null ? null : String(selected);
  values.forEach((entry) => {
    const option = document.createElement("option");
    const optionValue = String(typeof entry === "object" ? entry.value : entry);
    option.value = optionValue;
    option.textContent = String(typeof entry === "object" ? entry.label : entry);
    option.selected = Array.isArray(selected)
      ? selected.map(String).includes(optionValue)
      : selectedValue !== null && selectedValue === optionValue;
    select.append(option);
  });
  if (select.multiple && multiSelectWidget(select)) {
    renderMultiSelect(select);
  }
}

function multiSelectWidget(select) {
  return $(`#${select.id.replace("-select", "-filter-widget")}`);
}

function renderMultiSelect(select) {
  const widget = multiSelectWidget(select);
  const optionsContainer = widget.querySelector(".multi-select-options");
  optionsContainer.replaceChildren();
  [...select.options].filter((option) => option.value).forEach((option, index) => {
    const label = document.createElement("label");
    label.className = "multi-select-option";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = option.value;
    checkbox.checked = option.selected;
    checkbox.id = `${select.id}-option-${index}`;
    const text = document.createElement("span");
    text.textContent = option.textContent;
    label.append(checkbox, text);
    optionsContainer.append(label);
  });
  updateMultiSelect(select);
}

function updateMultiSelect(select) {
  const widget = multiSelectWidget(select);
  const selected = new Set(selectedValues(select));
  widget.querySelectorAll(".multi-select-option input").forEach((checkbox) => {
    checkbox.checked = selected.has(checkbox.value);
    checkbox.disabled = false;
  });
  const count = selected.size;
  const label = widget.querySelector(".multi-select-trigger > span:first-child");
  label.textContent = count === 0
    ? (select.dataset.selectionLabel || "Select months")
    : count === select.options.length
      ? (select.dataset.allLabel || "All selected")
      : [...select.selectedOptions].map((option) => option.textContent).join(", ");
  widget.querySelector(`#${select.id.replace("-select", "")}-filter-count`).textContent =
    `${count} selected`;
  const selectAllButton = widget.querySelector('[data-multiselect-action="toggle-all"]');
  selectAllButton.textContent = count === select.options.length && count > 0
    ? "Unselect all"
    : "Select all";
}

function bindMultiSelect(selectId) {
  const select = $(`#${selectId}`);
  const widget = multiSelectWidget(select);
  const trigger = widget.querySelector(".multi-select-trigger");
  const menu = widget.querySelector(".multi-select-menu");

  if (!multiSelectOutsideClickBound) {
    document.addEventListener("click", (event) => {
      const clickedWidget = event.target instanceof Element
        ? event.target.closest(".multi-select-widget")
        : null;
      document.querySelectorAll(".multi-select-menu:not([hidden])").forEach((openMenu) => {
        if (openMenu.closest(".multi-select-widget") === clickedWidget) return;
        openMenu.hidden = true;
        openMenu.previousElementSibling.setAttribute("aria-expanded", "false");
      });
    });
    multiSelectOutsideClickBound = true;
  }

  trigger.addEventListener("click", () => {
    const opening = menu.hidden;
    document.querySelectorAll(".multi-select-menu").forEach((otherMenu) => {
      otherMenu.hidden = true;
      otherMenu.previousElementSibling.setAttribute("aria-expanded", "false");
    });
    menu.hidden = !opening;
    trigger.setAttribute("aria-expanded", String(opening));
  });

  widget.addEventListener("change", (event) => {
    const checkbox = event.target.closest(".multi-select-option input");
    if (!checkbox) return;
    const option = [...select.options].find((item) => item.value === checkbox.value);
    if (option) option.selected = checkbox.checked;
    updateMultiSelect(select);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

  widget.querySelector('[data-multiselect-action="toggle-all"]').addEventListener("click", () => {
    const selectedCount = selectedValues(select).length;
    const selectAll = selectedCount !== select.options.length;
    [...select.options].forEach((option) => {
      option.selected = selectAll && Boolean(option.value);
    });
    updateMultiSelect(select);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

  widget.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus();
  });
}

function selectedValues(select) {
  return [...select.selectedOptions].map((option) => option.value).filter(Boolean);
}

function selectedFilters() {
  return {
    hospital: $("#hospital-select").value,
    month: [],
    period: [],
    range: state.appliedRange,
  };
}

function saveRangeState(view = state.activeRangeView) {
  state.rangeStates[view] = {
    appliedRange: state.appliedRange ? { ...state.appliedRange } : null,
    rangeHospital: state.rangeHospital,
    controls: {
      type: $("#range-type").value,
      year: $("#range-year-select").value,
      monthYear: $("#range-month-year-select").value,
      month: $("#range-month-select").value,
      periodYear: $("#range-period-year-select").value,
      periodMonth: $("#range-period-month-select").value,
      period: $("#range-period-select").value,
      anchor: $("#range-anchor").value,
      from: $("#range-from").value,
      to: $("#range-to").value,
    },
  };
}

function restoreRangeState(view) {
  const saved = state.rangeStates[view];
  const controls = saved?.controls;
  state.appliedRange = saved?.appliedRange ? { ...saved.appliedRange } : null;
  state.rangeHospital = saved?.rangeHospital || null;
  if (state.dashboard?.dateOptions) {
    updateRangeDateOptions(state.dashboard.dateOptions, controls);
  }
  $("#range-type").value = controls?.type || "Full Range";
  $("#range-anchor").value = controls?.anchor || state.dashboard?.dateRange?.end || "";
  $("#range-from").value = controls?.from || state.dashboard?.dateRange?.start || "";
  $("#range-to").value = controls?.to || state.dashboard?.dateRange?.end || "";
  updateRangeControlVisibility();
}

function resetRangeStates() {
  state.rangeStates = { overview: null, "room-category": null };
  state.appliedRange = null;
  state.rangeHospital = null;
}

function configureRoomCategoryHospitalFilter(isRoomCategory) {
  const hospitalSelect = $("#hospital-select");
  const allHospitalsOption = [...hospitalSelect.options].find(
    (option) => option.value === "All Hospitals",
  );
  if (allHospitalsOption) {
    allHospitalsOption.hidden = isRoomCategory;
    allHospitalsOption.disabled = isRoomCategory;
  }
  if (isRoomCategory && hospitalSelect.value === "All Hospitals") {
    const firstHospital = [...hospitalSelect.options].find(
      (option) => option.value && option.value !== "All Hospitals",
    );
    if (firstHospital) {
      hospitalSelect.value = firstHospital.value;
      hospitalSelect.dispatchEvent(new Event("change"));
    }
  }
}

function setView(name) {
  const nextRangeView = ["overview", "room-category"].includes(name) ? name : null;
  if (nextRangeView && nextRangeView !== state.activeRangeView) {
    saveRangeState();
    state.activeRangeView = nextRangeView;
    restoreRangeState(nextRangeView);
  } else if (!nextRangeView) {
    saveRangeState();
  }

  document.querySelectorAll(".view-tab").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === name);
    button.setAttribute("aria-pressed", String(button.dataset.view === name));
  });
  $("#dashboard-toolbar").classList.toggle("is-hidden", name === "comparison");
  $("#upload-management").classList.toggle("is-hidden", name === "room-category");
  configureRoomCategoryHospitalFilter(name === "room-category");
  $("#overview-view").classList.toggle("is-hidden", name !== "overview");
  $("#room-category-view").classList.toggle("is-hidden", name !== "room-category");
  $("#comparison-view").classList.toggle("is-hidden", name !== "comparison");
  updateHeaderDateRange();
  if (name === "overview" && state.sectionRefreshNeeded.overview) {
    void loadDashboard();
  } else if (name === "overview" && $("#hospital-select").value !== "All Hospitals") {
    scheduleCharts();
  }
  if (name === "room-category" && state.sectionRefreshNeeded["room-category"]) {
    void loadRoomCategoryDashboard();
  }
  if (name === "comparison" && state.comparisonData
    && !state.comparisonData.isZeroState
    && !state.sectionRefreshNeeded.comparison) {
    scheduleComparisonChart();
  }
  if (name === "comparison" && !state.comparisonOptionsLoaded) {
    void loadComparisonOptions().then(() => {
      if (state.comparisonOptionsLoaded
        && state.sectionRefreshNeeded.comparison
        && !state.comparisonLoading) {
        return loadComparison();
      }
      return undefined;
    });
  } else if (name === "comparison" && state.sectionRefreshNeeded.comparison
    && !state.comparisonLoading) {
    void loadComparison();
  }
}

function updatePrintContext() {
  const context = $("#print-context");
  if (!context) return;
  const activeView = document.querySelector(".view-tab.is-active")?.dataset.view || "overview";
  const lines = [];
  const addLine = (label, value) => {
    if (value) lines.push(`${label}: ${value}`);
  };
  if (activeView === "overview") {
    addLine("Dashboard", "Overview");
    const dashboard = state.dashboard;
    addLine("Hospital", dashboard?.dataset?.hospital_name || $("#hospital-select")?.value);
    if (dashboard?.selectedRange) {
      addLine(
        "Date range",
        `${dateText(dashboard.selectedRange.start)} – ${dateText(dashboard.selectedRange.end)}`,
      );
    }
    addLine("Month filter", dashboard?.filters?.month?.join(", ") || "All months");
    addLine("Period filter", dashboard?.filters?.period?.join(", ") || "All periods");
  } else {
    const mode = $("#comparison-view-mode")?.value;
    if (mode === "prediction") {
      const prediction = window.__PREDICTION_REPORT_DATA__;
      addLine("Dashboard", "Prediction");
      addLine("Hospital", prediction?.hospital || $("#prediction-hospital")?.value);
      addLine("Prediction", prediction?.description
        || $("#prediction-mode")?.selectedOptions[0]?.textContent);
      addLine("Forecast horizon", prediction
        ? `${prediction.horizon} ${prediction.unit}`
        : $("#prediction-horizon")?.selectedOptions[0]?.textContent);
    } else {
      const comparison = state.comparisonData;
      addLine("Dashboard", "Comparison");
      addLine("Hospital", $("#comparison-hospital")?.value);
      addLine("Compared periods", comparison?.labels?.join(" vs ")
        || [...document.querySelectorAll("#comparison-dynamic-fields [name]")]
          .map((input) => input.selectedOptions?.[0]?.textContent || input.value)
          .join(" vs "));
      addLine("Display", mode === "charts" ? "Charts" : "Numbers");
    }
  }
  context.textContent = lines.join(" · ");
}

async function downloadInteractiveHtml() {
  const button = $("#download-interactive");
  const status = $("#download-interactive-status");
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "Preparing HTML…";
  status.textContent = "Preparing the offline dashboard. This may take a few minutes.";
  try {
    const response = await fetch("/api/export/interactive.html");
    if (!response.ok) {
      const contentType = response.headers.get("content-type") || "";
      const error = contentType.includes("application/json")
        ? await response.json()
        : { error: await response.text() };
      throw new Error(error.error || `Download failed (${response.status}).`);
    }
    const blob = await response.blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "Vedansh_Medicare_Interactive_Dashboard.html";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    status.textContent = "Interactive HTML downloaded.";
  } catch (error) {
    status.textContent = "";
    toast(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = "Download";
  }
}

async function initialize() {
  try {
    const [options, initialDashboard] = await Promise.all([
      request("/api/options?includeComparison=false"),
      request("/api/dashboard?hospital=All%20Hospitals"),
    ]);
    state.options = options;
    if (window.__OFFLINE_REPORT__ !== true) startDevelopmentReload();
    $("#upload-management").open = false;
    addOptions($("#hospital-select"), ["All Hospitals", ...dashboardHospitalNames(options)], {
      selected: "All Hospitals",
    });
    addOptions($("#upload-hospital-select"), DASHBOARD_HOSPITALS, {
      selected: "NIMMS Multi Super Speciality Hospital",
    });
    addOptions($("#scraper-hospital-select"), [
      "NIMMS Multi Super Speciality Hospital",
      "Surya Hospital",
      "NIMMS Dadri",
      "Vedansh Hospital",
    ], {
      selected: "NIMMS Multi Super Speciality Hospital",
    });
    addOptions($("#comparison-hospital"), ["All Hospitals", ...DASHBOARD_HOSPITALS], {
      selected: "All Hospitals",
    });
    $("#date-range").textContent = options.dateRange
      ? `${dateText(options.dateRange.start)} – ${dateText(options.dateRange.end)}`
      : "No reporting data";
    state.comparisonOptionsLoaded = Array.isArray(options.comparison?.years);
    createComparisonFields();
    bindEvents();
    if (options.datasets.length) await loadDashboard(initialDashboard);
    if (!options.datasets.length) renderNoData();
  } catch (error) {
    toast(error.message, true);
  }
}

function bindEvents() {
  $("#hospital-select").addEventListener("change", async () => {
    state.sectionRefreshNeeded.overview = true;
    state.sectionRefreshNeeded["room-category"] = true;
    setOverviewChartsVisible(
      $("#hospital-select").value !== "All Hospitals"
      || window.__OFFLINE_REPORT__ === true,
    );
    resetRangeStates();
    $("#range-type").value = "Full Range";
    updateRangeControlVisibility();
    if ($("#hospital-select").value !== "All Hospitals") {
      $("#upload-hospital-select").value = $("#hospital-select").value;
    }
    if ($("#upload-management").open) await loadUploads();
    const activeView = document.querySelector(".view-tab.is-active")?.dataset.view;
    if (activeView === "room-category" || activeView === "overview") {
      await loadDashboard();
    }
  });
  $("#upload-hospital-select").addEventListener("change", loadUploads);
  $("#scraper-hospital-select").addEventListener("change", loadScraperStatus);
  $("#upload-management").addEventListener("toggle", () => {
    if ($("#upload-management").open) {
      void Promise.all([loadUploads(), loadScraperStatus()]);
    }
  });
  document.addEventListener("click", (event) => {
    const managementPanel = $("#upload-management");
    if (managementPanel.open && !managementPanel.contains(event.target)) {
      managementPanel.open = false;
    }
  });
  $("#scraper-import").addEventListener("click", importScraperReports);
  $("#range-type").addEventListener("change", updateRangeControlVisibility);
  $("#range-month-year-select").addEventListener("change", () => {
    updateMonthSelect(
      $("#range-month-year-select"),
      $("#range-month-select"),
      state.dashboard?.dateOptions?.monthsByYear || [],
    );
  });
  $("#range-period-year-select").addEventListener("change", () => {
    updateMonthSelect(
      $("#range-period-year-select"),
      $("#range-period-month-select"),
      state.dashboard?.dateOptions?.monthsByYear || [],
    );
  });
  $("#apply-range").addEventListener("click", applyDateRange);
  $("#clear-filters").addEventListener("click", clearDashboardFilters);
  $("#refresh-data").addEventListener("click", () => refreshOptions(
    $("#hospital-select").value,
  ));
  $("#export-button").addEventListener("click", exportCsv);
  $("#print-button").addEventListener("click", () => {
    updatePrintContext();
    window.print();
  });
  window.addEventListener("beforeprint", updatePrintContext);
  $("#download-interactive").addEventListener("click", downloadInteractiveHtml);
  $("#upload-files").addEventListener("change", uploadReports);
  $("#upload-list").addEventListener("click", manageReportUpload);
  document.querySelectorAll(".view-tab").forEach((button) => {
    button.addEventListener("click", () => setView(button.dataset.view));
  });
  $("#comparison-mode").addEventListener("change", () => {
    state.sectionRefreshNeeded.comparison = true;
    createComparisonFields();
    renderComparison(zeroComparisonData());
  });
  $("#comparison-hospital").addEventListener("change", async () => {
    state.sectionRefreshNeeded.comparison = true;
    syncComparisonModeChoices();
    renderComparison(zeroComparisonData());
    await loadComparisonOptions(true, $("#comparison-hospital").value);
  });
  $("#comparison-dynamic-fields").addEventListener("change", () => {
    state.sectionRefreshNeeded.comparison = true;
  });
  $("#apply-comparison").addEventListener("click", loadComparison);
  $("#comparison-view-mode").addEventListener("change", (event) => {
    setComparisonView(event.target.value);
  });
  $("#reset-comparison").addEventListener("click", resetComparison);
  $("#comparison-content").addEventListener("click", (event) => {
    const moverTab = event.target.closest("[data-mover-dimension]");
    if (moverTab) {
      state.comparisonMoverDimension = moverTab.dataset.moverDimension;
      $("#comparison-content").querySelectorAll("[data-mover-dimension]").forEach((tab) => {
        tab.setAttribute("aria-selected", String(tab === moverTab));
      });
      if (state.comparisonData) renderComparisonMovers(state.comparisonData);
      return;
    }
  });
  $("#comparison-content").addEventListener("change", (event) => {
    if (!event.target.matches('input[name="comparison-mover-metric"]')) return;
    state.comparisonMoverMetric = event.target.value;
    if (state.comparisonData) renderComparisonMovers(state.comparisonData);
  });
  const comparisonTipSelector = "[data-comparison-tip]";
  const comparisonTipTarget = (event) => event.target.closest?.(comparisonTipSelector);
  const comparisonContent = $("#comparison-content");
  comparisonContent.addEventListener("mouseover", (event) => {
    const target = comparisonTipTarget(event);
    if (target) showComparisonTipFor(target, event);
  });
  comparisonContent.addEventListener("mousemove", (event) => {
    if (comparisonTipTarget(event)) positionComparisonTip(event);
  });
  comparisonContent.addEventListener("mouseout", (event) => {
    const target = comparisonTipTarget(event);
    if (target && !target.contains(event.relatedTarget)) hideComparisonTip();
  });
  comparisonContent.addEventListener("click", (event) => {
    const target = comparisonTipTarget(event);
    if (target) showComparisonTipFor(target, event);
  });
  comparisonContent.addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && event.target.matches(comparisonTipSelector)) {
      event.preventDefault();
      const box = event.target.getBoundingClientRect();
      showComparisonTipFor(event.target, { clientX: box.left + box.width / 2, clientY: box.bottom });
    }
  });
  const fullViewDialog = $("#chart-full-view-dialog");
  fullViewDialog.addEventListener("mouseover", (event) => {
    const target = comparisonTipTarget(event);
    if (target) showComparisonTipFor(target, event);
  });
  fullViewDialog.addEventListener("mousemove", (event) => {
    if (comparisonTipTarget(event)) positionComparisonTip(event);
  });
  fullViewDialog.addEventListener("mouseout", (event) => {
    const target = comparisonTipTarget(event);
    if (target && !target.contains(event.relatedTarget)) hideComparisonTip();
  });
  fullViewDialog.addEventListener("click", (event) => {
    const target = comparisonTipTarget(event);
    if (target) showComparisonTipFor(target, event);
  });
  fullViewDialog.addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && event.target.matches(comparisonTipSelector)) {
      event.preventDefault();
      const box = event.target.getBoundingClientRect();
      showComparisonTipFor(event.target, { clientX: box.left + box.width / 2, clientY: box.bottom });
    }
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest?.(comparisonTipSelector)) hideComparisonTip();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideComparisonTip();
  });
  if ("ResizeObserver" in window) {
    const chartResizeObserver = new ResizeObserver(() => {
      scheduleCharts();
      scheduleComparisonChart();
      window.dispatchEvent(new Event("dashboard-chart-resize"));
    });
    document.querySelectorAll(".chart-wrap").forEach((chart) => {
      chartResizeObserver.observe(chart);
    });
  }
  window.addEventListener("resize", scheduleCharts);
}

function updateRangeControlVisibility() {
  const type = $("#range-type").value;
  $("#range-controls").dataset.rangeType = type;
  const custom = type === "Custom From-To";
  $("#range-year-field").hidden = type !== "Year";
  $("#range-month-year-field").hidden = type !== "Month";
  $("#range-month-field").hidden = type !== "Month";
  $("#range-period-year-field").hidden = type !== "Period";
  $("#range-period-month-field").hidden = type !== "Period";
  $("#range-period-field").hidden = type !== "Period";
  $("#range-anchor-field").hidden = !["Week", "Day"].includes(type);
  $("#range-from-field").hidden = !custom;
  $("#range-to-field").hidden = !custom;
  const hasData = state.dashboard?.hasData;
  const hasBounds = Boolean(
    state.dashboard?.dateRange?.start && state.dashboard?.dateRange?.end,
  );
  $("#apply-range").disabled = !hasData || (type !== "Full Range" && !hasBounds);
}

function updateMonthSelect(yearSelect, monthSelect, monthsByYear, selectedMonth) {
  const year = Number(yearSelect.value);
  const available = monthsByYear.find((entry) => entry.year === year)?.months || [];
  addOptions(monthSelect, available, {
    selected: available.some((entry) => String(entry.value) === String(selectedMonth))
      ? String(selectedMonth)
      : available[0]?.value,
  });
}

function updateRangeDateOptions(dateOptions, saved = null) {
  const options = dateOptions || { years: [], monthsByYear: [] };
  const years = (options.years || []).map((year) => Number(year)).filter(Number.isFinite);
  const financialYears = options.financialYears || years.map((year) => ({
    value: year,
    label: `${year}-${String((year + 1) % 100).padStart(2, "0")}`,
  }));
  [
    { selector: "#range-year-select", years: financialYears },
    { selector: "#range-month-year-select", years },
    { selector: "#range-period-year-select", years },
  ].forEach(({ selector, years: availableYears }) => {
    const select = $(selector);
    const requestedYear = selector === "#range-year-select"
      ? saved?.year
      : selector === "#range-month-year-select"
        ? saved?.monthYear
        : saved?.periodYear;
    const yearValues = availableYears.map((entry) =>
      Number(typeof entry === "object" ? entry.value : entry));
    const selected = yearValues.includes(Number(requestedYear))
      ? Number(requestedYear)
      : availableYears.length
        ? Number(typeof availableYears[availableYears.length - 1] === "object"
          ? availableYears[availableYears.length - 1].value
          : availableYears[availableYears.length - 1])
        : null;
    addOptions(select, availableYears, { selected });
    select.disabled = availableYears.length === 0;
  });
  updateMonthSelect(
    $("#range-month-year-select"),
    $("#range-month-select"),
    options.monthsByYear || [],
    saved?.month,
  );
  updateMonthSelect(
    $("#range-period-year-select"),
    $("#range-period-month-select"),
    options.monthsByYear || [],
    saved?.periodMonth,
  );
  $("#range-period-select").disabled = years.length === 0;
  addOptions($("#range-period-select"), PERIODS, {
    selected: PERIODS.includes(saved?.period) ? saved.period : PERIODS[0],
  });
}

function setRangeInputBounds(dateRange) {
  const minDate = dateRange?.start || "";
  const maxDate = dateRange?.end || "";
  const disabled = !minDate || !maxDate;
  ["#range-anchor", "#range-from", "#range-to"].forEach((selector) => {
    const input = $(selector);
    input.min = minDate;
    input.max = maxDate;
    input.disabled = disabled;
  });
}

function initializeRangeControls(data) {
  const hospital = data.dataset?.hospital_name;
  if (!hospital) return false;
  setRangeInputBounds(data.dateRange);
  if (state.rangeHospital === hospital) {
    updateRangeDateOptions(data.dateOptions, {
      year: $("#range-year-select").value,
      monthYear: $("#range-month-year-select").value,
      month: $("#range-month-select").value,
      periodYear: $("#range-period-year-select").value,
      periodMonth: $("#range-period-month-select").value,
      period: $("#range-period-select").value,
    });
    return false;
  }
  state.rangeHospital = hospital;
  const minDate = data.dateRange?.start;
  const maxDate = data.dateRange?.end;
  state.appliedRange = null;
  $("#range-type").value = "Full Range";
  updateRangeDateOptions(data.dateOptions);
  $("#range-anchor").value = maxDate || "";
  $("#range-from").value = minDate || "";
  $("#range-to").value = maxDate || "";
  updateRangeControlVisibility();
  return false;
}

function clampDate(value, minDate, maxDate) {
  return value < minDate ? minDate : value > maxDate ? maxDate : value;
}

function addDays(dateValue, days) {
  const date = new Date(`${dateValue}T00:00:00`);
  date.setDate(date.getDate() + days);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function calculateDateRange(type, bounds) {
  const { start: minDate, end: maxDate } = bounds;
  if (type === "Custom From-To") {
    const start = $("#range-from").value;
    const end = $("#range-to").value;
    if (!start || !end || start < minDate || end > maxDate || start > end) {
      throw new Error("Choose a valid custom range within the available dates.");
    }
    return { start, end };
  }
  if (type === "Year") {
    const year = $("#range-year-select").value;
    if (!year) throw new Error("Choose a year with available data.");
    return {
      start: clampDate(`${year}-04-01`, minDate, maxDate),
      end: clampDate(`${Number(year) + 1}-03-31`, minDate, maxDate),
    };
  }
  if (type === "Month") {
    const year = $("#range-month-year-select").value;
    const month = $("#range-month-select").value;
    if (!year || !month) throw new Error("Choose a month with available data.");
    const monthText = String(month).padStart(2, "0");
    const monthStart = `${year}-${monthText}-01`;
    const lastDay = new Date(
      Number(year), Number(month), 0,
    ).getDate();
    const monthEnd = `${year}-${monthText}-${String(lastDay).padStart(2, "0")}`;
    return {
      start: clampDate(monthStart, minDate, maxDate),
      end: clampDate(monthEnd, minDate, maxDate),
    };
  }
  if (type === "Period") {
    const year = $("#range-period-year-select").value;
    const month = $("#range-period-month-select").value;
    const period = $("#range-period-select").value;
    if (!year || !month || !period) {
      throw new Error("Choose a month and period with available data.");
    }
    const monthText = String(month).padStart(2, "0");
    const lastDay = new Date(Number(year), Number(month), 0).getDate();
    const firstDay = period === PERIODS[0] ? 1 : period === PERIODS[1] ? 11 : 21;
    const finalDay = period === PERIODS[0] ? 10 : period === PERIODS[1] ? 20 : lastDay;
    return {
      start: clampDate(`${year}-${monthText}-${String(firstDay).padStart(2, "0")}`, minDate, maxDate),
      end: clampDate(`${year}-${monthText}-${String(finalDay).padStart(2, "0")}`, minDate, maxDate),
    };
  }
  const anchor = $("#range-anchor").value;
  if (!anchor || anchor < minDate || anchor > maxDate) {
    throw new Error("Choose a date within the available data range.");
  }
  if (type === "Week") {
    const weekday = new Date(`${anchor}T00:00:00`).getDay();
    const mondayOffset = (weekday + 6) % 7;
    return {
      start: clampDate(addDays(anchor, -mondayOffset), minDate, maxDate),
      end: clampDate(addDays(anchor, 6 - mondayOffset), minDate, maxDate),
    };
  }
  return { start: anchor, end: anchor };
}

async function applyDateRange() {
  const hospital = $("#hospital-select").value;
  const bounds = state.dashboard?.dateRange;
  const type = $("#range-type").value;
  if (!hospital || (type !== "Full Range" && (!bounds?.start || !bounds?.end))) {
    toast("There are no hospital dates available to select.", true);
    return;
  }
  try {
    const range = type === "Full Range" ? null : calculateDateRange(type, bounds);
    state.appliedRange = range;
    saveRangeState();
    updateHeaderDateRange();
    if (state.activeRangeView === "room-category") {
      await loadRoomCategoryDashboard();
    } else {
      await loadDashboard();
    }
  } catch (error) {
    toast(error.message, true);
  }
}

async function clearDashboardFilters() {
  $("#range-type").value = "Full Range";
  state.appliedRange = null;
  const bounds = state.dashboard?.dateRange;
  $("#range-from").value = bounds?.start || "";
  $("#range-to").value = bounds?.end || "";
  $("#range-anchor").value = bounds?.end || "";
  updateRangeControlVisibility();
  saveRangeState();
  updateHeaderDateRange();
  if (state.activeRangeView === "room-category") {
    await loadRoomCategoryDashboard();
  } else {
    await loadDashboard();
  }
}

function renderUploadList(uploads) {
  const list = $("#upload-list");
  list.replaceChildren();
  if (!uploads.length) {
    const empty = document.createElement("p");
    empty.className = "upload-list-empty";
    empty.textContent = "No raw reports uploaded for this hospital.";
    list.append(empty);
    return;
  }
  uploads.forEach((upload) => {
    const row = document.createElement("div");
    row.className = "upload-list-row";
    const description = document.createElement("span");
    description.className = "upload-list-description";
    description.textContent = `${upload.file_name} · ${upload.kind} · ${number(upload.rows_used)} rows used · ${upload.included ? "included" : "excluded"}`;
    const actions = document.createElement("span");
    actions.className = "upload-list-actions";
    const toggle = document.createElement("button");
    toggle.className = "button button-secondary";
    toggle.type = "button";
    toggle.dataset.action = "toggle";
    toggle.dataset.uploadId = upload.upload_id;
    toggle.dataset.included = String(upload.included);
    toggle.textContent = upload.included ? "Exclude" : "Include";
    const remove = document.createElement("button");
    remove.className = "button button-secondary";
    remove.type = "button";
    remove.dataset.action = "delete";
    remove.dataset.uploadId = upload.upload_id;
    remove.textContent = "Delete";
    actions.append(toggle, remove);
    row.append(description, actions);
    list.append(row);
  });
}

async function loadUploads() {
  const hospital = $("#upload-hospital-select").value;
  if (!hospital) {
    renderUploadList([]);
    $("#upload-summary-count").textContent = "0 reports";
    return;
  }
  try {
    const result = await request(`/api/uploads?hospitalName=${encodeURIComponent(hospital)}`);
    renderUploadList(result.uploads || []);
    $("#upload-summary-count").textContent =
      `${number((result.uploads || []).length)} reports`;
  } catch (error) {
    toast(error.message, true);
  }
}

function renderScraperStatus(status) {
  const message = $("#scraper-status");
  const list = $("#scraper-report-list");
  const importButton = $("#scraper-import");
  list.replaceChildren();
  if (!status.folderExists) {
    message.textContent = `Scraper folder not found: ${status.folder}`;
  } else if (!status.ready) {
    const lastImport = status.lastImport?.imported_at
      ? ` Last successful import: ${dateText(status.lastImport.imported_at)}.`
      : "";
    message.textContent = status.reportFileCount
      ? `${number(status.reportFileCount)} report file(s) found, but a complete Admission, Discharge, and Service batch is not ready.`
      : `No unprocessed scraper reports found.${lastImport}`;
  } else {
    message.textContent = `${number(status.reportFileCount)} report file(s) found. Latest complete batch: ${dateText(status.candidateDate)}. ${number(status.pendingFileCount)} report(s) are new.`;
    status.candidateFiles.forEach((file) => {
      const row = document.createElement("p");
      row.className = "scraper-report-row";
      row.textContent = `${file.fileName} · ${file.imported ? "already imported" : "pending"}`;
      list.append(row);
    });
  }
  const archive = status.archive || {};
  $("#scraper-archive-status").textContent = archive.days
    ? `${number(archive.rows)} older rows archived across ${number(archive.days)} day(s)${archive.from && archive.to ? ` · ${dateText(archive.from)} to ${dateText(archive.to)}` : ""}.`
    : "No expired scraper dates have been archived yet.";
  importButton.disabled = !status.ready || !status.needsImport;
  importButton.textContent = status.ready && !status.needsImport
    ? "Up to date"
    : "Import reports";
}

async function loadScraperStatus() {
  try {
    const hospital = $("#scraper-hospital-select").value;
    const status = await request(
      `/api/scraper/status?hospitalName=${encodeURIComponent(hospital)}`,
    );
    renderScraperStatus(status);
  } catch (error) {
    $("#scraper-status").textContent = `Could not check scraper reports: ${error.message}`;
    $("#scraper-import").disabled = true;
    toast(error.message, true);
  }
}

async function importScraperReports() {
  const button = $("#scraper-import");
  if (button.disabled) return;
  const hospital = $("#scraper-hospital-select").value;
  button.disabled = true;
  button.textContent = "Importing…";
  $("#scraper-status").textContent = `Importing ${hospital} reports and preparing the archive…`;
  let importComplete = false;
  try {
    const response = await request("/api/scraper/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hospitalName: hospital }),
    });
    const result = response.result;
    importComplete = true;
    toast(
      `Imported ${number(result.active_rows)} latest-batch rows, archived ${number(result.archived_rows)} older rows, and removed ${number(result.rawReportsPruned)} previous scraper report(s).`,
    );
    await refreshOptions(hospital);
    await loadScraperStatus();
  } catch (error) {
    $("#scraper-status").textContent = importComplete
      ? `Reports imported, but dashboard refresh failed: ${error.message}`
      : `Import failed: ${error.message}`;
    toast(error.message, true);
    button.disabled = importComplete;
    button.textContent = importComplete ? "Imported" : "Import reports";
  }
}

async function manageReportUpload(event) {
  const button = event.target.closest("button[data-upload-id]");
  if (!button || button.disabled) return;
  const uploadId = button.dataset.uploadId;
  const row = button.closest(".upload-list-row");
  const rowButtons = [...row.querySelectorAll("button")];
  const status = $("#upload-status");
  const originalText = button.textContent;
  rowButtons.forEach((actionButton) => { actionButton.disabled = true; });
  if (button.dataset.action === "delete") {
    button.textContent = "Deleting…";
    status.textContent = "Deleting report and updating dashboard…";
  } else {
    status.textContent = "Updating report and dashboard…";
  }
  try {
    if (button.dataset.action === "delete") {
      if (!window.confirm("Permanently delete this uploaded report?")) return;
      await request("/api/uploads/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadId }),
      });
      row.remove();
      const remaining = document.querySelectorAll("#upload-list .upload-list-row").length;
      if (!remaining) renderUploadList([]);
      $("#upload-summary-count").textContent = `${number(remaining)} reports`;
      toast("Report deleted and hospital data rebuilt.");
    } else {
      await request("/api/uploads/include", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          uploadId,
          included: button.dataset.included !== "true",
        }),
      });
      toast("Report inclusion updated and hospital data rebuilt.");
    }
    await refreshOptions($("#hospital-select").value);
  } catch (error) {
    toast(error.message, true);
  } finally {
    if (button.isConnected) {
      rowButtons.forEach((actionButton) => { actionButton.disabled = false; });
      button.textContent = originalText;
    }
    status.textContent = "";
  }
}

async function uploadReports() {
  const input = $("#upload-files");
  if (input.disabled) return;
  const files = [...input.files];
  if (!files.length) return;
  if (files.some((file) => file.size > 25 * 1024 * 1024)) {
    toast("Each selected file must be no larger than 25 MB.", true);
    input.value = "";
    return;
  }
  if (files.reduce((total, file) => total + file.size, 0) > 79 * 1024 * 1024) {
    toast("The selected files exceed the 80 MB total request limit.", true);
    input.value = "";
    return;
  }
  const hospitalName = $("#upload-hospital-select").value;
  if (!hospitalName) {
    toast("Choose a hospital before uploading.", true);
    return;
  }
  const form = new FormData();
  files.forEach((file) => form.append("file", file));
  form.append("hospitalName", hospitalName);
  const hospitalSelect = $("#upload-hospital-select");
  const status = $("#upload-status");
  input.disabled = true;
  hospitalSelect.disabled = true;
  status.textContent = `Uploading ${files.length} file${files.length === 1 ? "" : "s"}…`;
  try {
    const response = await request("/api/upload", { method: "POST", body: form });
    toast(response.upload.inserted
      ? `Saved ${number(response.upload.inserted)} records for ${hospitalName}.`
      : "The selected reports were already saved.");
    status.textContent = "Updating dashboard data…";
    await refreshOptions(hospitalName);
  } catch (error) {
    toast(error.message, true);
  } finally {
    input.disabled = false;
    hospitalSelect.disabled = false;
    input.value = "";
    status.textContent = "";
  }
}

async function loadDashboard(preloadedData = null) {
  const filters = selectedFilters();
  const rangeView = state.activeRangeView;
  const requestId = state.dashboardRequestId + 1;
  state.dashboardRequestId = requestId;
  if (!filters.hospital) {
    renderNoData();
    return;
  }
  $("#apply-range").disabled = true;
  try {
    let data = preloadedData;
    if (!data) {
      const query = new URLSearchParams({ hospital: filters.hospital });
      if (filters.range?.start && filters.range?.end) {
        query.set("startDate", filters.range.start);
        query.set("endDate", filters.range.end);
      }
      filters.month.forEach((month) => query.append("month", month));
      filters.period.forEach((period) => query.append("period", period));
      const cacheKey = `/api/dashboard?${query.toString()}`;
      const cached = state.dashboardDataCache.get(cacheKey);
      if (cached) {
        data = structuredClone(cached);
      } else {
        data = await request(cacheKey);
        state.dashboardDataCache.set(cacheKey, structuredClone(data));
        if (state.dashboardDataCache.size > 40) {
          state.dashboardDataCache.delete(state.dashboardDataCache.keys().next().value);
        }
      }
    }
    if (requestId !== state.dashboardRequestId) return;
    const restoreRange = rangeView === state.activeRangeView
      ? initializeRangeControls(data)
      : false;
    state.dashboard = data;
    await renderDashboard(data, requestId, filters);
    if (requestId !== state.dashboardRequestId) return;
    if (restoreRange) await loadDashboard();
    else {
      state.sectionRefreshNeeded.overview = false;
      if (document.querySelector(".view-tab.is-active")?.dataset.view === "room-category") {
        await loadRoomCategoryDashboard();
      }
    }
  } catch (error) {
    toast(error.message, true);
  } finally {
    updateRangeControlVisibility();
  }
}

async function loadRoomCategoryDashboard() {
  const filters = selectedFilters();
  const query = new URLSearchParams({ hospital: filters.hospital });
  if (filters.range?.start && filters.range?.end) {
    query.set("startDate", filters.range.start);
    query.set("endDate", filters.range.end);
  }
  const requestKey = query.toString();
  if (state.roomCategoryRequestKey === requestKey) return;
  const requestId = state.roomCategoryRequestId + 1;
  state.roomCategoryRequestId = requestId;
  state.roomCategoryRequestKey = requestKey;
  const message = $("#room-category-message");
  message.hidden = true;
  try {
    const data = await request(`/api/room-category-dashboard?${query.toString()}`);
    if (requestId !== state.roomCategoryRequestId) return;
    if (data.kpis && data.bedCapacity == null) {
      const occupancy = Number(data.kpis.occupancy);
      const bedDays = Number(data.kpis.bedDays);
      const start = Date.parse(`${data.selectedRange?.start}T00:00:00Z`);
      const end = Date.parse(`${data.selectedRange?.end}T00:00:00Z`);
      const selectedDays = Number.isFinite(start) && Number.isFinite(end)
        ? Math.floor((end - start) / 86400000) + 1
        : 0;
      data.bedCapacity = occupancy > 0 && bedDays >= 0 && selectedDays > 0
        ? Math.round(bedDays / (occupancy / 100 * selectedDays))
        : null;
    }
    renderRoomCategoryDashboard(data);
    state.sectionRefreshNeeded["room-category"] = false;
  } catch (error) {
    if (requestId !== state.roomCategoryRequestId) return;
    message.textContent = error.message;
    message.hidden = false;
    $("#room-category-hospital-summary").replaceChildren();
    $("#room-category-kpis").replaceChildren();
    toast(error.message, true);
  } finally {
    if (requestId === state.roomCategoryRequestId) {
      state.roomCategoryRequestKey = null;
    }
  }
}

function renderRoomCategoryDashboard(data) {
  const message = $("#room-category-message");
  const summary = $("#room-category-hospital-summary");
  const grid = $("#room-category-kpis");
  summary.replaceChildren();
  grid.replaceChildren();
  if (data.kpis) {
    const heading = document.createElement("h2");
    heading.className = "hospital-kpi-heading";
    heading.textContent = "Room Category Overview";
    const cards = document.createElement("div");
    cards.className = "kpi-grid room-category-hospital-kpi-grid";
    const occupancy = data.kpis.occupancy;
    const occupancyText = typeof occupancy === "number" && Number.isFinite(occupancy)
      ? occupancy > 0 && occupancy < 0.01
        ? "<0.01%"
        : `${occupancy.toFixed(occupancy < 1 ? 2 : 1)}%`
      : "Unavailable";
    const averageLengthOfStay = Number(data.kpis.averageLengthOfStay || 0);
    const patients = Number(data.kpis.patients || 0);
    const revenue = Number(data.kpis.revenue || 0);
    const summaryItems = [
      ["Total patients", number(patients)],
      ["Total revenue", rupeeMoney(revenue)],
      ["Average revenue per patient", rupeeMoney(patients > 0 ? revenue / patients : 0)],
      ["Per-day patient charge", rupeeMoney(data.kpis.revenuePerBedDay)],
      [
        "Average length of stay",
        `${averageLengthOfStay.toLocaleString("en-IN", {
          minimumFractionDigits: 1, maximumFractionDigits: 1,
        })} days`,
      ],
      [
        "Occupancy",
        occupancyText,
        data.bedCapacity == null
          ? "Total beds: not configured"
          : `Total beds: ${number(data.bedCapacity)}`,
      ],
    ];
    const summaryColors = [
      COLORS.blue, COLORS.green, "#7656a5", COLORS.orange, COLORS.teal, COLORS.red,
    ];
    const summaryMoneyValues = {
      "Total revenue": revenue,
      "Average revenue per patient": patients > 0 ? revenue / patients : 0,
      "Per-day patient charge": data.kpis.revenuePerBedDay,
    };
    summaryItems.forEach(([label, value, supportingText], index) => {
      const card = document.createElement("article");
      card.className = "kpi-card room-category-summary-kpi";
      card.style.setProperty("--accent", summaryColors[index % summaryColors.length]);
      if (Object.prototype.hasOwnProperty.call(summaryMoneyValues, label)) {
        card.title = `${label}: ${actualRupeeMoney(summaryMoneyValues[label])}`;
      }
      const title = document.createElement("span");
      title.className = "kpi-label";
      title.textContent = label;
      const valueElement = document.createElement("div");
      valueElement.className = "kpi-value";
      valueElement.textContent = value;
      card.append(title, valueElement);
      if (supportingText) {
        const supportingElement = document.createElement("div");
        supportingElement.className = "kpi-sub";
        supportingElement.textContent = supportingText;
        card.append(supportingElement);
      }
      cards.append(card);
    });
    summary.append(heading, cards);
  }

  if (!data.hasData) {
    message.textContent = data.message || "No room-category data is available for this selection.";
    message.hidden = false;
    return;
  }

  if (!Array.isArray(data.categoryKpis)) {
    message.textContent = (
      "Per-category KPIs are not available from the dashboard server. "
      + "Restart the server to load the latest room-category dashboard."
    );
    message.hidden = false;
    return;
  }
  if (!data.categoryKpis.length) {
    message.textContent = "No room-category KPI data is available for this selection.";
    message.hidden = false;
    return;
  }

  const roomCategoryColors = [
    COLORS.teal, COLORS.blue, COLORS.orange, COLORS.green, COLORS.red,
    "#7656a5", "#b25278",
  ];
  const categoriesByPatientCount = [...data.categoryKpis].sort(
    (first, second) => Number(second.patients || 0) - Number(first.patients || 0),
  );
  categoriesByPatientCount.forEach((category, index) => {
    const categoryColor = roomCategoryColors[index]
      || `hsl(${(index * 137.508 + 24) % 360} 54% 40%)`;
    const section = document.createElement("section");
    section.className = "room-category-kpi-section";
    section.style.setProperty("--room-category-color", categoryColor);
    const heading = document.createElement("h3");
    heading.className = "room-category-kpi-heading";
    heading.textContent = category.roomCategory;
    const cards = document.createElement("div");
    cards.className = "kpi-grid room-category-kpi-grid";
    const averageLengthOfStay = Number(category.averageLengthOfStay || 0);
    const allocationPercentage = typeof category.bedAllocationPercentage === "number"
      ? category.bedAllocationPercentage
      : category.bedCapacity != null && Number(data.bedCapacity) > 0
        ? Number(category.bedCapacity) / Number(data.bedCapacity) * 100
        : null;
    const occupancyContribution = typeof category.occupancyContribution === "number"
      ? category.occupancyContribution
      : typeof category.occupancy === "number"
        && Number.isFinite(category.occupancy)
        && typeof allocationPercentage === "number"
        ? category.occupancy * allocationPercentage / 100
        : null;
    const occupancyText = typeof occupancyContribution === "number"
      && Number.isFinite(occupancyContribution)
      ? occupancyContribution > 0 && occupancyContribution < 0.01
        ? "<0.01%"
        : `${occupancyContribution.toFixed(occupancyContribution < 1 ? 2 : 1)}%`
      : "Unavailable";
    const bedAllocationText = category.bedCapacity == null
      ? "Total beds: not configured"
      : typeof allocationPercentage === "number" && Number.isFinite(allocationPercentage)
        ? `${number(category.bedCapacity)} of ${number(data.bedCapacity)} beds · ${allocationPercentage.toFixed(1)}% allocated`
        : `Total beds: ${number(category.bedCapacity)}`;
    const items = [
      ["Total patients", number(category.patients)],
      ["Total revenue", rupeeMoney(category.totalRevenue)],
      ["Average revenue per patient", rupeeMoney(category.averageRevenuePerPatient)],
      ["Per-day patient charge", rupeeMoney(category.perDayPatientCharge)],
      ["Average length of stay", `${averageLengthOfStay.toLocaleString("en-IN", {
        minimumFractionDigits: 1, maximumFractionDigits: 1,
      })} days`],
      [
        "Occupancy",
        occupancyText,
        occupancyContribution == null ? data.capacityMessage : null,
        bedAllocationText,
      ],
    ];
    const categoryMoneyValues = {
      "Total revenue": category.totalRevenue,
      "Average revenue per patient": category.averageRevenuePerPatient,
      "Per-day patient charge": category.perDayPatientCharge,
    };
    items.forEach(([label, value, description, supportingText]) => {
      const card = document.createElement("article");
      card.className = "kpi-card";
      card.style.setProperty("--accent", categoryColor);
      if (description) card.title = description;
      if (Object.prototype.hasOwnProperty.call(categoryMoneyValues, label)) {
        card.title = `${label}: ${actualRupeeMoney(categoryMoneyValues[label])}`;
      }
      const title = document.createElement("span");
      title.className = "kpi-label";
      title.textContent = label;
      const valueElement = document.createElement("div");
      valueElement.className = "kpi-value";
      valueElement.textContent = value;
      card.append(title, valueElement);
      if (supportingText) {
        const supportingElement = document.createElement("div");
        supportingElement.className = "kpi-sub";
        supportingElement.textContent = supportingText;
        card.append(supportingElement);
      }
      cards.append(card);
    });

    section.append(heading, cards);
    grid.append(section);
  });
  message.textContent = "";
  message.hidden = true;
}

function renderNoData() {
  setOverviewChartsVisible(false);
  $("#hospital-kpi-sections").replaceChildren();
  $("#date-range").textContent = "No saved hospital data";
  $("#no-data-in-range").hidden = !state.appliedRange;
  setRangeInputBounds(null);
}

async function renderDashboard(data, requestId, filters = selectedFilters()) {
  if (!data.hasData) {
    renderNoData();
    return;
  }
  updateRangeControlVisibility();
  $("#no-data-in-range").hidden = data.recordCount !== 0 || !state.appliedRange;
  updateHeaderDateRange();
  const selectedHospital = $("#hospital-select").value;
  const isAllHospitals = selectedHospital === "All Hospitals";
  const showOverviewCharts = !isAllHospitals || window.__OFFLINE_REPORT__ === true;
  setOverviewChartsVisible(showOverviewCharts);
  const sections = $("#hospital-kpi-sections");
  sections.replaceChildren();
  const appendKpiSection = (name, kpis) => {
    const section = document.createElement("section");
    section.className = "hospital-kpi-section";
    const heading = document.createElement("h2");
    heading.className = "hospital-kpi-heading";
    heading.textContent = name;
    const grid = document.createElement("div");
    grid.className = "kpi-grid";
    renderKpis(kpis, grid);
    section.append(heading, grid);
    sections.append(section);
  };
  if (isAllHospitals) {
    appendKpiSection("All Hospitals Combined", data.kpis);
    const loading = document.createElement("p");
    loading.className = "hospital-kpi-loading";
    loading.textContent = "Loading individual hospital summaries…";
    sections.append(loading);
    const query = new URLSearchParams({ hospital: selectedHospital });
    if (filters.range?.start && filters.range?.end) {
      query.set("startDate", filters.range.start);
      query.set("endDate", filters.range.end);
    }
    filters.month.forEach((month) => query.append("month", month));
    filters.period.forEach((period) => query.append("period", period));
    void request(`/api/dashboard/hospital-kpis?${query.toString()}`)
      .then((response) => {
        if (requestId !== state.dashboardRequestId) return;
        loading.remove();
        (response.hospitalKpis || [])
          .filter((hospital) => hospital.hasData)
          .forEach((hospital) => {
            appendKpiSection(
              hospital.dataset?.hospital_name || selectedHospital,
              hospital.kpis,
            );
          });
      })
      .catch((error) => {
        if (requestId !== state.dashboardRequestId) return;
        loading.textContent = `Hospital summaries unavailable: ${error.message}`;
        toast(error.message, true);
      });
  } else {
    appendKpiSection(
      data.dataset?.hospital_name || selectedHospital,
      data.kpis,
    );
  }

  if (showOverviewCharts) {
    const yearly = data.charts.granularity === "yearly";
    [
      ["#revenue-chart", yearly ? "IPD revenue by year" : "IPD revenue trend"],
      ["#flow-chart", yearly ? "Patient flow by year" : "Patient flow"],
      ["#opd-trend-chart", yearly ? "OPD consultation trend by year" : "OPD consultation trend"],
    ].forEach(([selector, title]) => {
      $(selector).closest(".chart-card").querySelector(".chart-heading h3").textContent = title;
    });
    renderInsights(data.charts.insights, data.charts, data.kpis);
    drawDashboardCharts(data.charts);
  }
}

function renderKpis(kpis = {}, grid = $("#hospital-kpi-sections")) {
  const showNumber = (value, options) =>
    typeof value === "number" && Number.isFinite(value)
      ? value.toLocaleString("en-IN", options)
      : "—";
  const showMoney = (value) =>
    typeof value === "number" && Number.isFinite(value) ? rupeeMoney(value) : "—";
  const exactNumber = (value) =>
    typeof value === "number" && Number.isFinite(value)
      ? value.toLocaleString("en-IN", { maximumFractionDigits: 2 })
      : "—";
  const exactMoney = (value) =>
    typeof value === "number" && Number.isFinite(value)
      ? actualRupeeMoney(value)
      : "—";
  const descriptors = [
    ["Admissions", showNumber(kpis.admissions, { maximumFractionDigits: 0 }), COLORS.teal, kpis.admissions],
    ["Discharges", showNumber(kpis.discharges, { maximumFractionDigits: 0 }), COLORS.teal, kpis.discharges],
    ["OPD consultations", showNumber(kpis.opd_consultation, { maximumFractionDigits: 0 }), COLORS.teal, kpis.opd_consultation],
    ["Total revenue", showMoney(kpis.revenue), COLORS.teal, kpis.revenue, "currency"],
    ["IPD revenue", showMoney(kpis.ipd_revenue), COLORS.teal, kpis.ipd_revenue, "currency"],
    ["OPD revenue", showMoney(kpis.opd_revenue), COLORS.teal, kpis.opd_revenue, "currency"],
    ["Cash due", showMoney(kpis.cash_due), COLORS.teal, kpis.cash_due, "currency"],
    ["Credit due", showMoney(kpis.credit_due), COLORS.teal, kpis.credit_due, "currency"],
    ["Average length of stay", `${showNumber(kpis.alos, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${typeof kpis.alos === "number" && Number.isFinite(kpis.alos) ? " days" : ""}`, COLORS.teal, kpis.alos],
    ["ARPP", showMoney(kpis.arpp), COLORS.teal, kpis.arpp, "currency"],
    ["Per day per patient charge", showMoney(kpis.per_day_patient_charge), COLORS.teal, kpis.per_day_patient_charge, "currency"],
    ["Occupancy", `${showNumber(kpis.occupancy, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}${typeof kpis.occupancy === "number" && Number.isFinite(kpis.occupancy) ? "%" : ""}`, COLORS.teal, kpis.occupancy, "percent"],
  ];
  grid.replaceChildren();
  descriptors.forEach(([label, value, accent, actual, kind]) => {
    const card = document.createElement("article");
    card.className = "kpi-card";
    card.style.setProperty("--accent", accent);
    card.title = `Actual value: ${
      kind === "currency" ? exactMoney(actual) : exactNumber(actual)
    }`;
    const title = document.createElement("span");
    title.className = "kpi-label";
    title.textContent = label;
    const valueElement = document.createElement("div");
    valueElement.className = "kpi-value";
    valueElement.textContent = value;
    card.append(title, valueElement);
    grid.append(card);
  });
}

function insightShare(value, total) {
  return total > 0 ? `${(value / total * 100).toFixed(0)}%` : "—";
}

function insightLeader(rows, labelKey, valueKey, total) {
  const leader = (rows || [])
    .filter((row) => Number(row[valueKey]) > 0)
    .sort((left, right) => Number(right[valueKey]) - Number(left[valueKey]))[0];
  if (!leader) return "—";
  const value = Number(leader[valueKey]);
  return `${leader[labelKey] || leader.label || "Unknown"} · ${rupeeMoney(value)}`
    + ` (${insightShare(value, total)} of IPD revenue)`;
}

function legacyInsightItems(insights, charts, kpis) {
  const ipdRevenue = Number(kpis.ipd_revenue) || 0;
  const opdRevenue = Number(kpis.opd_revenue) || 0;
  const totalRevenue = ipdRevenue + opdRevenue;
  const trend = [...(charts.revenueTrend || [])]
    .sort((left, right) => Number(right.value) - Number(left.value))[0];
  const panels = charts.panels || [];
  const pending = Number(kpis.credit_due) || 0;
  const panelBilling = panels.reduce(
    (total, row) => total + Number(row["IPD Revenue"] || 0), 0,
  );
  const topPanel = [...panels].sort(
    (left, right) => Number(right["IPD Revenue"] || 0) - Number(left["IPD Revenue"] || 0),
  )[0];
  return [
    { icon: "🎯", label: "Days daily target was met", value: "Unavailable — refresh dashboard data" },
    {
      icon: "🏠",
      label: "Best earning day",
      value: trend ? `${trend.label} · ${rupeeMoney(trend.value)}` : "—",
    },
    {
      icon: "📀",
      label: "Revenue from IPD vs OPD",
      value: totalRevenue
        ? `IPD ${insightShare(ipdRevenue, totalRevenue)} · OPD ${insightShare(opdRevenue, totalRevenue)}`
        : "—",
    },
    {
      icon: "🏥",
      label: "Top earning department",
      value: insightLeader(charts.ipdRevenueDepartments, "label", "value", ipdRevenue),
    },
    {
      icon: "🩺",
      label: "Top earning doctor",
      value: insightLeader(charts.ipdRevenueDoctors, "label", "value", ipdRevenue),
    },
    {
      icon: "🏷️",
      label: "Top paying panel",
      value: topPanel
        ? `${topPanel.Panel || "Unknown"} · ${rupeeMoney(topPanel["IPD Revenue"])}`
          + ` (${insightShare(Number(topPanel["IPD Revenue"]), ipdRevenue)} of IPD revenue)`
        : insights.panel || "—",
    },
    {
      icon: "💳",
      label: "Credit due pending",
      value: `${rupeeMoney(pending)}${panelBilling ? ` (${insightShare(pending, panelBilling)} of IPD billing)` : ""}`,
    },
    { icon: "🧾", label: "OPD, emergency & daycare gross amount", value: rupeeMoney(kpis.opd_gross_amount) },
    { icon: "✅", label: "OPD, emergency & daycare final amount", value: rupeeMoney(opdRevenue) },
    { icon: "🏷️", label: "OPD, emergency & daycare discount / concession", value: rupeeMoney(kpis.opd_discount) },
  ];
}

function renderInsights(insights = {}, charts = {}, kpis = {}) {
  const grid = $("#insights-grid");
  grid.replaceChildren();
  const items = Array.isArray(insights.items) && insights.items.length
    ? insights.items
    : legacyInsightItems(insights, charts, kpis);
  items.forEach((item) => {
    const row = document.createElement("article");
    row.className = "insight-row";
    const icon = document.createElement("span");
    icon.className = "insight-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = item.icon || "";
    const label = document.createElement("span");
    label.className = "insight-label";
    label.textContent = item.label;
    const value = document.createElement("strong");
    value.className = "insight-value";
    value.textContent = item.value || "—";
    row.append(icon, label, value);
    grid.append(row);
  });
}

function emptyRow(text, columns) {
  const row = document.createElement("tr");
  const cell = document.createElement("td");
  cell.className = "empty-row";
  cell.colSpan = columns;
  cell.textContent = text;
  row.append(cell);
  return row;
}

function appendCell(row, text, className = "") {
  const cell = document.createElement("td");
  cell.textContent = String(text ?? "—");
  if (className) cell.className = className;
  row.append(cell);
  return cell;
}

function drawDashboardCharts(charts) {
  const totals = charts.totals || {};
  const horizontalCharts = [
    {
      canvas: $("#department-chart"),
      rows: charts.dischargeDepartments || [],
      options: { color: COLORS.teal, horizontal: true, total: totals.dischargeDepartments },
    },
    {
      canvas: $("#discharge-doctor-chart"),
      rows: charts.dischargeDoctors || [],
      options: { color: COLORS.teal, horizontal: true, total: totals.dischargeDoctors },
    },
    {
      canvas: $("#ipd-department-chart"),
      rows: charts.ipdRevenueDepartments || [],
      options: {
        color: COLORS.teal, horizontal: true, formatter: rupeeMoney,
        actualFormatter: actualRupeeMoney,
        total: totals.ipdRevenueDepartments,
      },
    },
    {
      canvas: $("#ipd-doctor-chart"),
      rows: charts.ipdRevenueDoctors || [],
      options: {
        color: COLORS.teal, horizontal: true, formatter: rupeeMoney,
        actualFormatter: actualRupeeMoney,
        total: totals.ipdRevenueDoctors,
      },
    },
    {
      canvas: $("#admission-department-chart"),
      rows: charts.admissionDepartments || [],
      options: { color: COLORS.teal, horizontal: true, total: totals.admissionDepartments },
    },
    {
      canvas: $("#admission-doctor-chart"),
      rows: charts.admissionDoctors || [],
      options: { color: COLORS.teal, horizontal: true, total: totals.admissionDoctors },
    },
    {
      canvas: $("#opd-doctor-chart"),
      rows: charts.opdDoctors || [],
      options: { color: COLORS.teal, horizontal: true, total: totals.opdDoctors },
    },
    {
      canvas: $("#opd-department-chart"),
      rows: charts.opdDepartments || [],
      options: { color: COLORS.teal, horizontal: true, total: totals.opdDepartments },
    },
  ];
  horizontalCharts.forEach(({ rows, options }) => {
    options.fullViewRows = rows;
  });
  const displayedHorizontalCharts = horizontalCharts.map(({ canvas, rows, options }) => ({
    canvas,
    rows: compactDashboardChartRows(rows),
    options,
  }));
  const sharedChartHeight = Math.max(
    18 + DASHBOARD_CATEGORY_MAX_ROWS * DASHBOARD_CATEGORY_ROW_HEIGHT,
    ...displayedHorizontalCharts.map(({ canvas, rows, options }) =>
      horizontalBarLayout(canvas, rows, options).height),
  );
  displayedHorizontalCharts.forEach(({ canvas, rows, options }) => {
    drawBars(canvas, rows, { ...options, layoutHeight: sharedChartHeight });
  });
  ["#revenue-chart", "#flow-chart", "#opd-trend-chart"].forEach((selector) => {
    $(selector).style.width = "";
    $(selector).style.height = "";
  });
  drawBars($("#revenue-chart"), charts.revenueTrend, {
    color: COLORS.teal, formatter: rupeeMoney, actualFormatter: actualRupeeMoney,
    mode: "line",
    axisFormatter: moneyAxis,
    showValueLabels: false,
    showValueLabelsInFullView: true,
    showPercentLabels: false,
    showAverage: true,
    total: totals.revenueTrend,
  });
  drawGroupedBars($("#flow-chart"), charts.patientFlow, [
    { key: "Admissions", label: "Admissions", color: COLORS.teal },
    { key: "Discharges", label: "Discharges", color: COLORS.blue },
  ], totals.patientFlow, {
    showValueLabels: false,
    showValueLabelsInFullView: true,
    showPercent: false,
    showAverage: true,
    averageTogether: true,
    pieDescription: "Each slice combines that year's admissions and discharges; click a year to see both.",
    piePercentageBasis: "of combined total",
  });
  drawBars($("#opd-trend-chart"), charts.opdDaily, {
    color: COLORS.teal, mode: "line",
    showValueLabels: false,
    showValueLabelsInFullView: true,
    showPercentLabels: false,
    showAverage: true,
    total: totals.opdDaily,
  });
  drawTargetProgress(totals.targetProgress);
  drawPanelPerformanceChart(charts.panels);
}

function compactDashboardChartRows(rows, maxRows = DASHBOARD_CATEGORY_MAX_ROWS) {
  const categories = Array.isArray(rows) ? rows : [];
  if (categories.length <= maxRows) return categories;

  const visible = categories.slice(0, maxRows - 1);
  const hidden = categories.slice(maxRows - 1);
  visible.push({
    label: "Others",
    value: hidden.reduce((total, row) => total + Number(row.value || 0), 0),
    details: hidden,
  });
  return visible;
}

function chartCategoryColor(index) {
  const colors = [
    "#168f88", "#4b86c5", "#e4953f", "#8056a8", "#cf5b61",
    "#4f9c5d", "#d06b34", "#397b8e", "#b2538d", "#8a8738",
    "#5365ae", "#a26442",
  ];
  if (index < colors.length) return colors[index];
  return `hsl(${(index * 137.508 + 19) % 360} 62% 46%)`;
}

function pieRowValue(row) {
  const amount = Number(row?.value || 0);
  return Math.max(0, Number(row?.pieValue ?? Math.abs(amount)) || 0);
}

function pieRowsTotal(rows) {
  return (rows || []).reduce((total, row) => total + pieRowValue(row), 0);
}

function pieFullViewDescription(rows, selectedRow, formatter, description = "") {
  const total = pieRowsTotal(rows);
  const selectedValue = pieRowValue(selectedRow || {});
  const percentageBasis = rows.some((row) => Number(row.value) < 0)
    ? "absolute displayed values; negative values retain their sign"
    : "displayed values";
  const descriptionText = description ? ` ${description}` : "";
  if (!selectedRow) {
    return `Showing ${rows.length} doughnut slices. Percentages use ${percentageBasis}.`
      + `${descriptionText} Click a slice to view its value and details.`;
  }
  const share = total > 0 ? selectedValue / total : 0;
  const detailsCount = selectedRow.details?.length;
  const categoryText = detailsCount
    ? `, combining ${detailsCount} categories`
    : "";
  return `Selected: ${selectedRow.label}${categoryText} · `
    + `${formatter(selectedRow.value)} · ${percentLabel(share * 100)} of ${percentageBasis}.`
    + descriptionText;
}

function renderPieFullViewDetails(
  container, rows, selectedRow, formatter, description = "", actualFormatter,
) {
  container.replaceChildren();
  if (!selectedRow) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  const total = pieRowsTotal(rows);
  const summary = document.createElement("p");
  summary.className = "pie-chart-full-view-summary";
  summary.textContent = pieFullViewDescription(
    rows, selectedRow, formatter, description,
  );
  if (actualFormatter) {
    summary.title = `${selectedRow.label}: ${actualFormatter(selectedRow.value)}`;
  }
  container.append(summary);

  const breakdown = selectedRow.breakdown?.length
    ? selectedRow.breakdown
    : selectedRow.details;
  if (!breakdown?.length) return;
  const list = document.createElement("div");
  list.className = "pie-chart-category-list";
  breakdown.forEach((row) => {
    const entry = document.createElement("div");
    entry.className = "pie-chart-category-row";
    const label = document.createElement("span");
    label.className = "pie-chart-category-label";
    const labelText = document.createElement("span");
    labelText.textContent = row.label || "Unknown";
    label.append(labelText);
    const value = document.createElement("span");
    value.className = "pie-chart-category-value";
    value.textContent = (row.formatter || formatter)(row.value);
    if (row.actualFormatter || actualFormatter) {
      value.title = (row.actualFormatter || actualFormatter)(row.value);
    }
    entry.append(label, value);
    if (!selectedRow.breakdown?.length) {
      const share = document.createElement("span");
      share.className = "pie-chart-category-share";
      share.textContent = percentLabel(
        total > 0 ? pieRowValue(row) / total * 100 : 0,
      );
      entry.append(share);
    }
    list.append(entry);
  });
  container.append(list);

}

function renderTpaSourcePanelFooter(footer, selectedPanel) {
  if (selectedPanel?.label?.trim().toLowerCase() !== "tpa") return false;

  footer.classList.add("panel-source-details-footer");
  footer.replaceChildren();
  const table = document.createElement("table");
  table.className = "panel-source-details-table";
  const caption = document.createElement("caption");
  caption.textContent = "Panels under TPA";
  table.append(caption);

  const headers = ["Panel", "Revenue", "Settled", "Pending"];
  const head = document.createElement("thead");
  const headerRow = document.createElement("tr");
  headers.forEach((text) => {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = text;
    headerRow.append(cell);
  });
  head.append(headerRow);
  table.append(head);

  const body = document.createElement("tbody");
  const sourcePanels = Array.isArray(selectedPanel.sourcePanels)
    ? selectedPanel.sourcePanels
    : [];
  sourcePanels.forEach((panel) => {
    const row = document.createElement("tr");
    const values = [
      panel.Panel || "Unknown / Not Assigned",
      rupeeMoney(Number(panel["IPD Revenue"] || 0)),
      rupeeMoney(Number(panel.Collection || 0)),
      rupeeMoney(Number(panel.Pending || 0)),
    ];
    values.forEach((text, index) => {
      const cell = document.createElement(index ? "td" : "th");
      if (!index) cell.scope = "row";
      cell.textContent = text;
      row.append(cell);
    });
    body.append(row);
  });
  table.append(body);

  const totals = new Map(
    (selectedPanel.breakdown || []).map((item) => [item.label, item.value]),
  );
  const footerRow = document.createElement("tfoot");
  const totalRow = document.createElement("tr");
  ["TPA total", "Revenue", "Settled", "Pending"].forEach((label, index) => {
    const cell = document.createElement(index ? "td" : "th");
    if (!index) cell.scope = "row";
    cell.textContent = index
      ? rupeeMoney(Number(totals.get(label) || 0))
      : label;
    totalRow.append(cell);
  });
  footerRow.append(totalRow);
  table.append(footerRow);
  footer.append(table);
  return true;
}

function pieFullViewRowColor(row, index, rows) {
  return chartCategoryColor(row.details?.length ? rows.length : index);
}

function renderPieFullViewLegend(
  container, rows, selectedRow, formatter, onSelect, actualFormatter,
) {
  container.replaceChildren();
  rows.forEach((row, index) => {
    if (pieRowValue(row) <= 0) return;
    const item = document.createElement("button");
    item.type = "button";
    item.className = "pie-chart-full-view-legend-item";
    item.setAttribute("aria-pressed", String(row === selectedRow));
    item.onclick = () => onSelect(row);
    const swatch = document.createElement("span");
    swatch.className = "pie-chart-full-view-legend-swatch";
    swatch.style.backgroundColor = pieFullViewRowColor(row, index, rows);
    const label = document.createElement("span");
    label.className = "pie-chart-full-view-legend-label";
    label.textContent = row.label || "Unknown";
    const value = document.createElement("span");
    value.className = "pie-chart-full-view-legend-value";
    value.textContent = formatter(row.value);
    if (actualFormatter) value.title = actualFormatter(row.value);
    item.append(swatch, label, value);
    container.append(item);
  });
}

function drawPieChart(canvas, rows, options = {}) {
  const fullRows = Array.isArray(options.fullViewRows)
    ? options.fullViewRows
    : Array.isArray(rows) ? rows : [];
  const formatter = options.formatter || number;
  const actualFormatter = options.actualFormatter;
  const inFullView = Boolean(canvas.closest("#chart-full-view-dialog"));
  const indexByRow = new Map(fullRows.map((row, index) => [row, index]));
  const percentageBasis = options.percentageBasis || (
    fullRows.some((row) => Number(row.value) < 0)
      ? "of absolute total"
      : "of displayed total"
  );
  const colorForRow = (row, index) => pieFullViewRowColor(
    row, indexByRow.get(row) ?? index, fullRows,
  );
  if (!inFullView) {
    registerChartFullView(canvas, {
      type: "pie",
      rows: fullRows,
      formatter,
      actualFormatter,
      description: options.description || "",
      totalItems: options.totalItems || [],
      draw(target, allRows, selectedRow, onSliceSelect) {
        drawPieChart(target, allRows, {
          ...options,
          fullViewRows: allRows,
          actualFormatter,
          selectedRow,
          onSliceSelect,
        });
      },
    });
  }

  const { context: ctx, width, height } = setupCanvas(canvas);
  ctx.clearRect(0, 0, width, height);
  const sourceRows = Array.isArray(rows) ? rows : [];
  const total = pieRowsTotal(sourceRows);
  if (!sourceRows.length || total <= 0 || width < 40 || height < 40) {
    drawEmpty(ctx, width, height);
    attachChartTooltip(canvas, []);
    canvas.onclick = null;
    canvas.onkeydown = null;
    canvas.style.cursor = "";
    canvas.setAttribute(
      "aria-label",
      `${inFullView ? "Doughnut" : "Pie"} chart has no data to display.`,
    );
    if (!inFullView) {
      renderChartTotal(
        canvas.parentElement,
        options.totalItems || chartTotalItems(
          sourceRows, options.total, formatter, options.showAverage,
          actualFormatter,
        ),
      );
    }
    return;
  }

  const centerX = width / 2;
  const centerY = height / 2;
  const radius = Math.max(10, Math.min(width, height) * (inFullView ? 0.44 : 0.46));
  const innerRadius = inFullView ? radius * 0.58 : 0;
  const hitboxes = [];
  let startAngle = -Math.PI / 2;
  sourceRows.forEach((row, index) => {
    const value = pieRowValue(row);
    if (value <= 0) return;
    const sliceStartAngle = startAngle;
    const sweep = Math.PI * 2 * value / total;
    const endAngle = startAngle + sweep;
    const selected = row === options.selectedRow;
    ctx.beginPath();
    if (inFullView) {
      ctx.arc(centerX, centerY, radius, startAngle, endAngle);
      ctx.arc(centerX, centerY, innerRadius, endAngle, startAngle, true);
    } else {
      ctx.moveTo(centerX, centerY);
      ctx.arc(centerX, centerY, radius, startAngle, endAngle);
    }
    ctx.closePath();
    ctx.fillStyle = colorForRow(row, index);
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = selected ? 3.5 : 1.5;
    ctx.stroke();
    hitboxes.push({
      x: 0,
      y: 0,
      width,
      height,
      label: row.label || "Unknown",
      value: Number(row.value || 0),
      formatter,
      actualFormatter,
      percentage: value / total * 100,
      percentageBasis,
      row,
      contains(x, y) {
        const dx = x - centerX;
        const dy = y - centerY;
        const distanceSquared = dx * dx + dy * dy;
        if (distanceSquared > radius * radius ||
          (innerRadius > 0 && distanceSquared < innerRadius * innerRadius)) return false;
        const angle = (Math.atan2(dy, dx) + Math.PI * 2) % (Math.PI * 2);
        const normalizedStart = (sliceStartAngle + Math.PI * 2) % (Math.PI * 2);
        return (angle - normalizedStart + Math.PI * 2) % (Math.PI * 2)
          <= sweep + 0.000001;
      },
    });
    startAngle = endAngle;
  });
  if (inFullView) {
    const innerDiameter = innerRadius * 2;
    const labelSize = Math.max(11, Math.min(14, innerRadius * 0.22));
    const valueSize = Math.max(12, Math.min(18, innerRadius * 0.31));
    ctx.beginPath();
    ctx.arc(centerX, centerY, innerRadius, 0, Math.PI * 2);
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = COLORS.muted;
    ctx.font = `600 ${labelSize}px Segoe UI, Arial`;
    ctx.fillText("Total", centerX, centerY - labelSize * 0.72, innerDiameter * 0.88);
    ctx.fillStyle = COLORS.navy;
    ctx.font = `bold ${valueSize}px Segoe UI, Arial`;
    ctx.fillText(formatter(total), centerX, centerY + labelSize * 0.68, innerDiameter * 0.88);
  }
  attachChartTooltip(canvas, hitboxes);
  canvas.tabIndex = 0;
  canvas.style.cursor = "pointer";
  canvas.setAttribute(
    "aria-label",
    `${inFullView ? "Doughnut" : "Pie"} chart with ${sourceRows.length} categories. Click a slice for full details.`,
  );
  canvas.onclick = (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const slice = hitboxes.find((item) => item.contains(x, y));
    if (!slice) return;
    if (options.onSliceSelect) {
      options.onSliceSelect(slice.row);
    } else {
      openChartFullView(canvas, canvas, slice.row);
    }
  };
  canvas.onkeydown = (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    const selected = options.selectedRow || sourceRows.find((row) => pieRowValue(row) > 0);
    if (selected && options.onSliceSelect) options.onSliceSelect(selected);
    else if (selected) openChartFullView(canvas, canvas, selected);
  };

  if (!inFullView) {
    renderChartTotal(
      canvas.parentElement,
      options.totalItems || chartTotalItems(
        sourceRows, options.total, formatter, options.showAverage,
        actualFormatter,
      ),
    );
  }
}

function registerPieChartFullView(canvas, rows, options = {}) {
  const formatter = options.formatter || number;
  const totalItems = options.totalItems || [];
  const actualFormatter = options.actualFormatter;
  registerChartFullView(canvas, {
    type: "pie",
    rows,
    formatter,
    actualFormatter,
    totalItems,
    description: options.description || "",
    selectionFooter: options.selectionFooter,
    draw(target, fullRows, selectedRow, onSliceSelect) {
      drawPieChart(target, fullRows, {
        fullViewRows: fullRows,
        formatter,
        actualFormatter,
        totalItems,
        description: options.description || "",
        percentageBasis: options.percentageBasis,
        selectedRow,
        onSliceSelect,
      });
    },
  });
}

function drawTargetProgress(totals = {}) {
  const actual = Number(totals.actual || 0);
  const target = Number(totals.target || 0);
  const monthlyTarget = Number(totals.monthlyTarget || 0);
  const overachieved = target > 0 && actual > target;
  const balance = overachieved ? actual - target : Math.max(0, target - actual);
  const achievement = target > 0 ? actual / target * 100 : 0;
  const progress = Math.min(100, Math.max(0, achievement));
  const ring = $("#target-progress-ring");
  const balanceStat = $(".target-progress-remaining");
  const circumference = 2 * Math.PI * 86;
  const targetArcLength = circumference * (overachieved ? 1 : progress / 100);
  const extraArcLength = overachieved
    ? circumference * Math.min((actual - target) / target, 1)
    : 0;

  $("#target-progress-target").textContent = targetMoney(target);
  $("#target-progress-target").title = `Actual target: ${actualRupeeMoney(target)}`;
  $("#target-progress-monthly").textContent =
    `Monthly target: ${targetMoney(monthlyTarget)}`;
  $("#target-progress-monthly").title =
    `Actual monthly target: ${actualRupeeMoney(monthlyTarget)}`;
  $("#target-progress-actual").textContent = rupeeMoney(actual);
  $("#target-progress-actual").title = `Actual value: ${actualRupeeMoney(actual)}`;
  $("#target-progress-balance-label").textContent =
    overachieved ? "Extra achieved" : "Remaining target";
  $("#target-progress-remaining").textContent = rupeeMoney(balance);
  $("#target-progress-remaining").title =
    `Actual value: ${actualRupeeMoney(balance)}`;
  ring.classList.toggle("is-overachieved", overachieved);
  balanceStat.classList.toggle("is-overachieved", overachieved);
  $("#target-progress-value").textContent = `${achievement.toFixed(1)}%`;
  $("#target-progress-arc").setAttribute(
    "stroke-dasharray", `${targetArcLength} ${circumference}`,
  );
  $("#target-progress-extra-arc").setAttribute(
    "stroke-dasharray", `${extraArcLength} ${circumference}`,
  );
  $("#target-progress-extra-arc").setAttribute(
    "stroke-dashoffset", "0",
  );
  ring.setAttribute("aria-valuenow", String(progress));
  ring.setAttribute("aria-valuetext", `${achievement.toFixed(1)}% of target`);
}

function drawPanelPerformanceChart(panels) {
  const rows = (panels || []).map((panel) => {
    const revenue = Number(panel["IPD Revenue"] || 0);
    return {
      label: panel.Panel || "Unknown",
      revenue,
      collection: Number(panel.Collection || 0),
      pending: Math.abs(Number(panel.Pending || 0)),
      sourcePanels: Array.isArray(panel.sourcePanels) ? panel.sourcePanels : [],
    };
  });
  const totals = rows.reduce((result, row) => ({
    revenue: result.revenue + row.revenue,
    collection: result.collection + row.collection,
    pending: result.pending + row.pending,
  }), { revenue: 0, collection: 0, pending: 0 });
  drawGroupedBars($("#panel-performance-chart"), rows, [
    {
      key: "revenue", label: "Revenue", color: COLORS.teal, formatter: rupeeMoney,
      actualFormatter: actualRupeeMoney,
    },
    {
      key: "collection", label: "Settled", color: COLORS.blue, formatter: rupeeMoney,
      actualFormatter: actualRupeeMoney,
    },
    {
      key: "pending", label: "Pending", color: COLORS.orange, formatter: rupeeMoney,
      actualFormatter: actualRupeeMoney,
    },
  ], totals, {
    showPercent: false,
    showValueLabels: false,
    showValueLabelsInFullView: true,
    axisFormatter: moneyAxis,
    totalLabel: "Total",
    pieValueKey: "revenue",
    piePercentageBasis: "of total revenue",
    selectionFooter: renderTpaSourcePanelFooter,
    actualFormatter: actualRupeeMoney,
  });
}

function renderChartTotal(element, items) {
  const chartCard = element.closest(".chart-card");
  if (!chartCard) return;
  let footer = chartCard.querySelector(":scope > .chart-total");
  if (!footer) {
    footer = document.createElement("div");
    footer.className = "chart-total";
    const anchor = chartCard.classList.contains("chart-full-view-card")
      ? element.parentElement
      : element;
    anchor.after(footer);
  }
  renderTotalItems(footer, items);
}

function renderTotalItems(footer, items) {
  footer.replaceChildren();
  items.forEach((item) => {
    const total = document.createElement("span");
    total.className = `chart-total-item${item.compact ? " is-compact-average" : ""}`;
    if (item.title) total.title = item.title;
    else if (item.actualFormatter && item.value != null) {
      total.title = `${item.label}: ${item.actualFormatter(item.value)}`;
    }
    const label = document.createElement("span");
    label.textContent = item.label;
    total.append(label);
    if (item.values) {
      const values = document.createElement("span");
      values.className = "chart-total-series-values";
      item.values.forEach((entry) => {
        const seriesValue = document.createElement("span");
        seriesValue.className = "chart-total-series-value";
        seriesValue.style.color = entry.color;
        seriesValue.title = entry.actualFormatter && entry.value != null
          ? `${entry.label}: ${entry.actualFormatter(entry.value)}`
          : entry.label;
        if (!item.hideSeriesLabels) {
          const seriesLabel = document.createElement("span");
          seriesLabel.textContent = entry.label;
          seriesValue.append(seriesLabel);
        }
        const value = document.createElement("strong");
        value.textContent = entry.formatter(entry.value);
        value.style.color = entry.color;
        if (entry.actualFormatter && entry.value != null) {
          value.title = entry.actualFormatter(entry.value);
        }
        seriesValue.append(value);
        values.append(seriesValue);
      });
      total.append(values);
      footer.append(total);
      return;
    }
    const value = document.createElement("strong");
    value.textContent = item.formatter(item.value);
    if (item.actualFormatter && item.value != null) {
      value.title = item.actualFormatter(item.value);
    }
    total.append(value);
    footer.append(total);
  });
}

function chartTotalItems(rows, total, formatter, showAverage = false, actualFormatter) {
  const format = formatter || number;
  const value = total?.value ?? (rows || []).reduce(
    (sum, row) => sum + Number(row.value || 0), 0,
  );
  const items = [{
    label: "Grand total",
    value,
    formatter: format,
    actualFormatter,
  }];
  if (showAverage) {
    items.push({
      label: "Average per displayed period",
      value: rows?.length ? value / rows.length : null,
      formatter: (average) => Number.isFinite(average) ? format(average) : "—",
      actualFormatter,
    });
  }
  return items;
}

function setupCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(rect.width * ratio));
  canvas.height = Math.max(1, Math.round(rect.height * ratio));
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { context, width: rect.width, height: rect.height };
}

function drawValueLabel(ctx, text, x, y, color = COLORS.navy, align = "center") {
  ctx.font = "bold 10px Segoe UI, Arial";
  ctx.textAlign = align;
  ctx.textBaseline = "bottom";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#fff";
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function changeColor(current, previous) {
  if (current > previous) return COLORS.green;
  if (current < previous) return COLORS.red;
  return COLORS.navy;
}

function drawValueAndPercent(ctx, value, percentage, x, y, percentageColor = COLORS.navy) {
  ctx.font = "bold 10px Segoe UI, Arial";
  const gap = 4;
  const valueWidth = ctx.measureText(value).width;
  const percentageWidth = ctx.measureText(percentage).width;
  const left = x - (valueWidth + gap + percentageWidth) / 2;
  const shareColor = percentageColor === COLORS.navy ? COLORS.teal : percentageColor;
  drawValueLabel(ctx, value, left, y, COLORS.navy, "left");
  drawValueLabel(
    ctx, percentage, left + valueWidth + gap, y, shareColor, "left",
  );
}

function percent(value, total) {
  return total > 0 ? Number(value || 0) / total * 100 : 0;
}

function percentLabel(value) {
  return `${(Number(value) || 0).toFixed(1)}%`;
}

function chartLabelPlan(rows, chartWidth) {
  const maxLabels = Math.max(1, Math.floor(chartWidth / 58));
  const interval = Math.max(1, Math.ceil(rows.length / maxLabels));
  const slotWidth = chartWidth / rows.length;
  const labelIndices = rows
    .map((_, index) => index)
    .filter((index) => index % interval === 0);
  const lastIndex = rows.length - 1;
  if (labelIndices[labelIndices.length - 1] !== lastIndex) {
    if ((lastIndex - labelIndices[labelIndices.length - 1]) * slotWidth < 58) {
      labelIndices.pop();
    }
    labelIndices.push(lastIndex);
  }
  const visibleLabels = new Set(labelIndices);
  const dailyLabels = rows.map((row) => String(row.label || "").match(/^(\d{2}) ([A-Za-z]{3})$/));
  const month = dailyLabels[0] && dailyLabels[0][2];
  const singleMonth = Boolean(month)
    && dailyLabels.every((match) => match && match[2] === month);
  return {
    valueInterval: Math.max(1, Math.ceil(46 / slotWidth)),
    showAxisLabel(index) {
      return visibleLabels.has(index);
    },
    label(index) {
      const text = String(rows[index].label || "");
      if (singleMonth) return dailyLabels[index][1];
      if (PERIODS.includes(text)) return text;
      return text.length > 9 ? text.slice(0, 8) : text;
    },
  };
}

function drawBars(canvas, rows, options = {}) {
  const fullRows = options.fullViewRows || rows || [];
  registerPieChartFullView(canvas, rows || [], {
    formatter: options.formatter,
    actualFormatter: options.actualFormatter,
    totalItems: chartTotalItems(
      fullRows, options.total, options.formatter, options.showAverage,
      options.actualFormatter,
    ),
  });
  const horizontalLayout = options.horizontal
    ? horizontalBarLayout(canvas, rows || [], options)
    : null;
  if (horizontalLayout) {
    canvas.parentElement.style.height = `${horizontalLayout.height}px`;
    canvas.parentElement.getBoundingClientRect();
  }
  const { context: ctx, width, height } = setupCanvas(canvas);
  ctx.clearRect(0, 0, width, height);
  if (!rows || !rows.length || width < 30 || height < 40) {
    drawEmpty(ctx, width, height);
    attachChartTooltip(canvas, []);
    renderChartTotal(
      canvas.parentElement,
      chartTotalItems(rows, options.total, options.formatter, options.showAverage, options.actualFormatter),
    );
    return;
  }
  if (options.horizontal) {
    drawHorizontalBars(canvas, ctx, width, height, rows, options, horizontalLayout);
    renderChartTotal(
      canvas.parentElement,
      chartTotalItems(rows, options.total, options.formatter, options.showAverage, options.actualFormatter),
    );
    return;
  }
  const values = rows.map((row) => Number(row.value || 0));
  const max = Math.max(...values, 1);
  const axisFormatter = options.axisFormatter || options.formatter || number;
  ctx.font = "11px Segoe UI, Arial";
  const axisLabelWidth = Math.max(...[0, 1, 2, 3].map((tick) =>
    ctx.measureText(axisFormatter(max * tick / 3)).width,
  ));
  const margin = {
    top: options.showAllValueLabels ? 62 : 34,
    right: 15,
    bottom: 38,
    left: Math.max(50, Math.ceil(axisLabelWidth) + 8),
  };
  const chartWidth = width - margin.left - margin.right;
  const chartHeight = height - margin.top - margin.bottom;
  const chartTotal = Number(options.total?.value)
    || values.reduce((sum, value) => sum + value, 0);
  const step = chartWidth / rows.length;
  const labelPlan = chartLabelPlan(rows, chartWidth);
  const formatter = options.formatter || number;
  const valueLabelWidth = Math.max(
    ...values.map((value) => ctx.measureText(formatter(value)).width),
  );
  const valueInterval = Math.max(
    options.showAllValueLabels ? 1 : labelPlan.valueInterval,
    Math.ceil((valueLabelWidth + 8) / step),
  );
  const barWidth = Math.min(34, step * .62);
  const hitboxes = [];
  ctx.textBaseline = "middle";
  for (let tick = 0; tick <= 3; tick += 1) {
    const y = margin.top + chartHeight - (chartHeight * tick / 3);
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(margin.left, y); ctx.lineTo(width - margin.right, y); ctx.stroke();
    ctx.fillStyle = COLORS.muted;
    ctx.textAlign = "right";
    ctx.fillText(axisFormatter(max * tick / 3), margin.left - 7, y);
  }
  rows.forEach((row, index) => {
    const value = Number(row.value || 0);
    const barHeight = Math.max(1, chartHeight * value / max);
    const x = margin.left + step * index + (step - barWidth) / 2;
    const y = margin.top + chartHeight - barHeight;
    const color = options.color || COLORS.teal;
    if (options.mode === "line") {
      const centerX = x + barWidth / 2;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      if (index > 0) {
        const priorValue = Number(rows[index - 1].value || 0);
        const priorX = margin.left + step * (index - 1) + step / 2;
        const priorY = margin.top + chartHeight - chartHeight * priorValue / max;
        ctx.beginPath(); ctx.moveTo(priorX, priorY); ctx.lineTo(centerX, y); ctx.stroke();
      }
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(centerX, y, 3.2, 0, Math.PI * 2); ctx.fill();
      if (options.showValueLabels !== false && index % valueInterval === 0) {
        const previousValue = index > 0 ? Number(rows[index - 1].value || 0) : value;
        if (options.showPercentLabels === false) {
          drawValueLabel(
            ctx,
            (options.formatter || number)(value),
            centerX,
            y - 7 - (index % 3) * 12,
            changeColor(value, previousValue),
          );
        } else {
          drawValueAndPercent(
            ctx,
            (options.formatter || number)(value),
            percentLabel(percent(value, chartTotal)),
            centerX,
            y - 9,
            changeColor(value, previousValue),
          );
        }
      }
      hitboxes.push({
        x: centerX - 9, y: y - 9, width: 18, height: 18,
        label: row.label, value, formatter: options.formatter || number,
        actualFormatter: options.actualFormatter,
        percentage: percent(value, chartTotal),
      });
    } else {
      ctx.fillStyle = color;
      roundedRect(ctx, x, y, barWidth, barHeight, 4);
      if (options.showValueLabels !== false && index % valueInterval === 0) {
        drawValueAndPercent(
          ctx,
          (options.formatter || number)(value),
          percentLabel(percent(value, chartTotal)),
          x + barWidth / 2,
          y - 9,
        );
      }
      hitboxes.push({
        x, y, width: barWidth, height: barHeight,
        label: row.label, value, formatter: options.formatter || number,
        actualFormatter: options.actualFormatter,
        percentage: percent(value, chartTotal),
      });
    }
    ctx.fillStyle = COLORS.muted;
    ctx.textAlign = "center";
    if (options.showAllAxisLabels || labelPlan.showAxisLabel(index)) {
      ctx.font = PERIODS.includes(String(row.label || ""))
        ? "bold 10px Segoe UI, Arial"
        : "10px Segoe UI, Arial";
      if (PERIODS.includes(String(row.label || ""))) ctx.fillStyle = "#2c4458";
      ctx.fillText(labelPlan.label(index), x + barWidth / 2, height - 17);
    }
  });
  attachChartTooltip(canvas, hitboxes);
  renderChartTotal(
    canvas.parentElement,
    chartTotalItems(rows, options.total, options.formatter, options.showAverage, options.actualFormatter),
  );
}

function wrapHorizontalLabel(ctx, text, maxWidth) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const lines = [];
  let line = "";
  words.forEach((word) => {
    let remaining = word;
    while (remaining) {
      const candidate = line ? `${line} ${remaining}` : remaining;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
        remaining = "";
      } else if (line) {
        lines.push(line);
        line = "";
      } else {
        let splitAt = remaining.length;
        while (splitAt > 1 && ctx.measureText(remaining.slice(0, splitAt)).width > maxWidth) {
          splitAt -= 1;
        }
        lines.push(remaining.slice(0, splitAt));
        remaining = remaining.slice(splitAt);
      }
    }
  });
  if (line) lines.push(line);
  return lines;
}

function horizontalBarLayout(canvas, rows, options) {
  const width = canvas.parentElement.clientWidth;
  const ctx = canvas.getContext("2d");
  const formatter = options.formatter || number;
  ctx.font = "bold 11px Segoe UI, Arial";
  const valueWidth = Math.max(
    0,
    ...rows.map((row) => ctx.measureText(formatter(row.value)).width),
  );
  const percentageWidth = options.showPercent === false
    ? 0
    : ctx.measureText("100.0%").width;
  const labelWidth = options.showPercent === false
    ? valueWidth
    : valueWidth + percentageWidth + 4;
  const margin = {
    top: 8,
    right: Math.max(68, Math.ceil(labelWidth) + 16),
    bottom: 10,
    left: Math.min(190, Math.max(90, width * .34)),
  };
  ctx.font = "11px Segoe UI, Arial";
  const labels = rows.map((row) =>
    wrapHorizontalLabel(ctx, row.label, Math.max(34, margin.left - 14)),
  );
  const rowHeights = labels.map((lines) => Math.max(28, lines.length * 13 + 8));
  const naturalHeight = Math.max(158, Math.ceil(
    margin.top + margin.bottom + rowHeights.reduce((sum, item) => sum + item, 0),
  ));
  const height = Math.max(naturalHeight, Number(options.layoutHeight) || 0);
  const extraRowHeight = rowHeights.length
    ? Math.max(0, height - margin.top - margin.bottom
      - rowHeights.reduce((sum, item) => sum + item, 0)) / rowHeights.length
    : 0;
  return {
    margin,
    labels,
    rowHeights: rowHeights.map((rowHeight) => rowHeight + extraRowHeight),
    height,
  };
}

function drawHorizontalBars(canvas, ctx, width, height, rows, options, layout) {
  const list = rows;
  const { margin, labels, rowHeights } = layout;
  const available = Math.max(16, width - margin.left - margin.right);
  const max = Math.max(...list.map((row) => Number(row.value || 0)), 1);
  const chartTotal = Number(options.total?.value)
    || rows.reduce((sum, row) => sum + Number(row.value || 0), 0);
  const hitboxes = [];
  let rowTop = margin.top;
  list.forEach((row, index) => {
    const rowHeight = rowHeights[index];
    const barHeight = Math.min(17, rowHeight * .54);
    const y = rowTop + (rowHeight - barHeight) / 2;
    const barWidth = Math.max(2, available * Number(row.value || 0) / max);
    ctx.fillStyle = "#4a5d6e";
    ctx.font = "11px Segoe UI, Arial";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const labelCenter = rowTop + rowHeight / 2;
    labels[index].forEach((line, lineIndex) => {
      const lineOffset = (lineIndex - (labels[index].length - 1) / 2) * 13;
      ctx.fillText(line, 8, labelCenter + lineOffset);
    });
    ctx.fillStyle = "#f0f4f6";
    roundedRect(ctx, margin.left, y, available, barHeight, 4);
    ctx.fillStyle = options.color || COLORS.teal;
    roundedRect(ctx, margin.left, y, Math.min(available, barWidth), barHeight, 4);
    ctx.fillStyle = COLORS.navy;
    ctx.font = "bold 11px Segoe UI, Arial";
    const labelX = margin.left + available + 8;
    if (options.showPercent === false) {
      drawValueLabel(
        ctx, (options.formatter || number)(row.value), labelX,
        labelCenter + 4, COLORS.navy, "left",
      );
    } else {
      const formattedValue = (options.formatter || number)(row.value);
      const valueWidth = ctx.measureText(formattedValue).width;
      drawValueLabel(
        ctx, formattedValue, labelX, labelCenter + 4, COLORS.navy, "left",
      );
      drawValueLabel(
        ctx, percentLabel(percent(row.value, chartTotal)), labelX + valueWidth + 4,
        labelCenter + 4, COLORS.teal, "left",
      );
    }
    hitboxes.push({
      x: margin.left - 3, y: y - 2, width: available + 8, height: barHeight + 4,
      label: row.label, value: row.value, formatter: options.formatter || number,
      actualFormatter: options.actualFormatter,
      ...(options.showPercent === false
        ? {}
        : { percentage: percent(row.value, chartTotal) }),
    });
    rowTop += rowHeight;
  });
  attachChartTooltip(canvas, hitboxes);
}

function drawGroupedBars(canvas, rows, series, totals = {}, options = {}) {
  const pieRows = (rows || []).map((row) => {
    const breakdown = series.map((item) => ({
      label: item.label || item.key,
      value: Number(row[item.key] || 0),
      formatter: item.formatter || series[0]?.formatter || number,
      actualFormatter: item.actualFormatter || series[0]?.actualFormatter,
    }));
    return {
      label: row.label || "Unknown",
      value: options.pieValueKey
        ? Number(row[options.pieValueKey] || 0)
        : breakdown.reduce((sum, item) => sum + item.value, 0),
      breakdown,
      sourcePanels: Array.isArray(row.sourcePanels) ? row.sourcePanels : [],
    };
  });
  registerPieChartFullView(canvas, pieRows, {
    formatter: series[0]?.formatter || number,
    actualFormatter: series[0]?.actualFormatter,
    totalItems: groupedChartTotalItems(series, totals, rows || [], options),
    description: options.pieDescription || "",
    percentageBasis: options.piePercentageBasis || "of combined total",
    selectionFooter: options.selectionFooter,
  });
  const { context: ctx, width, height } = setupCanvas(canvas);
  ctx.clearRect(0, 0, width, height);
  if (!rows || !rows.length || width < 30 || height < 40) {
    drawEmpty(ctx, width, height);
    attachChartTooltip(canvas, []);
    renderChartTotal(
      canvas.parentElement,
      groupedChartTotalItems(series, totals, [], options),
    );
    return;
  }
  const max = Math.max(
    ...rows.flatMap((row) => series.map((item) => Number(row[item.key] || 0))),
    1,
  );
  const axisFormatter = options.axisFormatter
    || series[0].axisFormatter
    || series[0].formatter
    || number;
  ctx.font = "10px Segoe UI, Arial";
  const axisLabelWidth = Math.max(...[0, 1, 2, 3].map((tick) =>
    ctx.measureText(axisFormatter(max * tick / 3)).width,
  ));
  const margin = {
    top: Math.max(options.topMargin || 0, 34 + (series.length - 1) * 22),
    right: 12,
    bottom: 37,
    left: Math.max(43, Math.ceil(axisLabelWidth) + 8),
  };
  const chartWidth = width - margin.left - margin.right;
  const chartHeight = height - margin.top - margin.bottom;
  const seriesTotals = Object.fromEntries(series.map((item) => [
    item.key,
    Number(totals[item.key]) || rows.reduce(
      (sum, row) => sum + Number(row[item.key] || 0), 0,
    ),
  ]));
  const step = chartWidth / rows.length;
  const labelPlan = chartLabelPlan(rows, chartWidth);
  const valueLabelWidth = Math.max(
    ...rows.flatMap((row) => series.map((item) =>
      ctx.measureText((item.formatter || number)(Number(row[item.key]) || 0)).width,
    )),
  );
  const valueInterval = Math.max(
    options.showAllValueLabels ? 1 : labelPlan.valueInterval,
    Math.ceil((valueLabelWidth + 8) / step),
  );
  const widthEach = Math.min(19, step * .29);
  const hitboxes = [];
  ctx.font = "10px Segoe UI, Arial";
  ctx.textBaseline = "middle";
  const tickFormatter = axisFormatter;
  for (let tick = 0; tick <= 3; tick += 1) {
    const y = margin.top + chartHeight - chartHeight * tick / 3;
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath(); ctx.moveTo(margin.left, y); ctx.lineTo(width - margin.right, y); ctx.stroke();
    ctx.fillStyle = COLORS.muted;
    ctx.textAlign = "right";
    ctx.fillText(tickFormatter(max * tick / 3), margin.left - 5, y);
  }
  rows.forEach((row, index) => {
    const groupStart = margin.left + index * step + step / 2 - (series.length * widthEach + (series.length - 1) * 3) / 2;
    series.forEach((item, seriesIndex) => {
      const value = Number(row[item.key] || 0);
      const barHeight = chartHeight * value / max;
      const x = groupStart + seriesIndex * (widthEach + 3);
      const y = margin.top + chartHeight - barHeight;
      ctx.fillStyle = item.color;
      roundedRect(ctx, x, y, widthEach, Math.max(1, barHeight), 3);
      const percentage = options.showPercent === false
        ? null
        : item.percentage
          ? item.percentage(row, value)
          : percent(value, seriesTotals[item.key]);
      if (options.showValueLabels !== false && index % valueInterval === 0) {
        if (percentage === null) {
          drawValueLabel(
            ctx,
            (item.formatter || number)(value),
            x + widthEach / 2,
            options.showAllValueLabels
              ? margin.top - 8 - (series.length - seriesIndex - 1) * 16
              : y - 4,
            item.color || COLORS.navy,
          );
        } else {
          drawValueAndPercent(
            ctx,
            (item.formatter || number)(value),
            percentLabel(percentage),
            x + widthEach / 2,
            y - 10 - seriesIndex * 22,
          );
        }
      }
      hitboxes.push({
        x, y, width: widthEach, height: Math.max(1, barHeight),
        label: `${row.label} · ${item.label || item.key}`,
        value,
        formatter: item.formatter || number,
        actualFormatter: item.actualFormatter,
        ...(percentage === null ? {} : { percentage }),
      });
    });
    ctx.fillStyle = COLORS.muted;
    ctx.textAlign = "center";
    if (options.showAllAxisLabels || labelPlan.showAxisLabel(index)) {
      ctx.font = PERIODS.includes(String(row.label || ""))
        ? "bold 10px Segoe UI, Arial"
        : "10px Segoe UI, Arial";
      if (PERIODS.includes(String(row.label || ""))) ctx.fillStyle = "#2c4458";
      ctx.fillText(labelPlan.label(index), margin.left + step * index + step / 2, height - 15);
    }
  });
  attachChartTooltip(canvas, hitboxes);
  renderChartTotal(
    canvas.parentElement,
    groupedChartTotalItems(series, totals, rows, options),
  );
}

function groupedChartTotalItems(series, totals, rows, options) {
  const seriesTotals = series.map((item) => {
    const formatter = item.formatter || number;
    const value = totals[item.key] ?? rows.reduce(
      (sum, row) => sum + Number(row[item.key] || 0), 0,
    );
    return {
      key: item.key,
      label: item.label || item.key,
      color: item.color,
      value,
      formatter,
      actualFormatter: item.actualFormatter,
    };
  });
  const items = seriesTotals.map((item) => ({
    label: `${options.totalLabel || "Grand total"} · ${item.label}`,
    value: item.value,
    formatter: item.formatter,
    actualFormatter: item.actualFormatter,
  }));
  if (options.averageTogether) {
    items.push({
      label: options.averageTogether ? "Avg / period" : "Average per displayed period",
      compact: Boolean(options.averageTogether),
      hideSeriesLabels: Boolean(options.averageTogether),
      title: options.averageTogether
        ? "Average per displayed period · Admissions, then Discharges"
        : undefined,
      values: seriesTotals.map((item) => ({
        label: item.label,
        color: item.color,
        value: rows.length ? item.value / rows.length : null,
        formatter: (value) => Number.isFinite(value) ? item.formatter(value) : "—",
        actualFormatter: item.actualFormatter,
      })),
    });
  } else if (options.showAverage) {
    seriesTotals.forEach((item) => {
      items.push({
        label: `Average per displayed period · ${item.label}`,
        value: rows.length ? item.value / rows.length : null,
        formatter: (value) => Number.isFinite(value) ? item.formatter(value) : "—",
        actualFormatter: item.actualFormatter,
      });
    });
  }
  return items;
}

function attachChartTooltip(canvas, hitboxes) {
  const wrapper = canvas.parentElement;
  let tooltip = wrapper.querySelector(".chart-tooltip");
  if (!tooltip) {
    tooltip = document.createElement("div");
    tooltip.className = "chart-tooltip";
    wrapper.append(tooltip);
  }
  canvas.onpointermove = (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const point = hitboxes.find((item) => item.contains
      ? item.contains(x, y)
      : x >= item.x - 4 && x <= item.x + item.width + 4
        && y >= item.y - 4 && y <= item.y + item.height + 4);
    if (!point) {
      tooltip.classList.remove("is-visible");
      return;
    }
    tooltip.textContent = `${point.label}: ${
      point.actualFormatter
        ? point.actualFormatter(point.value)
        : point.formatter(point.value)
    }`
      + (Number.isFinite(point.percentage)
        ? ` · ${percentLabel(point.percentage)} ${point.percentageBasis || "of total"}`
        : "");
    tooltip.classList.add("is-visible");
    const maxLeft = Math.max(4, wrapper.clientWidth - tooltip.offsetWidth - 5);
    tooltip.style.left = `${Math.max(4, Math.min(maxLeft, x + 11))}px`;
    tooltip.style.top = `${Math.max(4, y - tooltip.offsetHeight - 9)}px`;
  };
  canvas.onpointerleave = () => tooltip.classList.remove("is-visible");
}

function registerChartFullView(canvas, config) {
  if (canvas.closest(".chart-full-view-dialog")) return;
  chartFullViewConfigs.set(canvas, config);
  const card = canvas.closest(".chart-card");
  const heading = card?.querySelector(".chart-heading");
  if (!heading || heading.querySelector(".chart-full-view-button")) return;
  const button = createChartFullViewButton(card, () => openChartFullView(canvas, button));
  heading.append(button);
}

function createChartFullViewButton(card, onClick) {
  const button = document.createElement("button");
  button.className = "button button-secondary chart-full-view-button";
  button.type = "button";
  button.textContent = "Full view";
  button.setAttribute("aria-label", `Open ${card.querySelector("h3")?.textContent || "chart"} in full view`);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    hideComparisonTip();
    onClick();
  });
  return button;
}

function registerComparisonChartFullView(container, config) {
  if (container.closest(".chart-full-view-dialog")) return;
  comparisonFullViewConfigs.set(container, config);
  const card = container.closest(".chart-card");
  const heading = card?.querySelector(".chart-heading");
  if (!heading || heading.querySelector(".chart-full-view-button")) return;
  const button = createChartFullViewButton(
    card, () => openComparisonChartFullView(container, button),
  );
  heading.append(button);
}

function registerComparisonDonutFullView(card, description) {
  const heading = card.querySelector(".comparison-donut-heading");
  const button = createChartFullViewButton(
    card, () => openComparisonChartFullView(card, button),
  );
  comparisonFullViewConfigs.set(card, {
    type: "donut",
    description,
    element: card,
  });
  heading.append(button);
}

function prepareChartFullView(title, description, returnFocus) {
  const dialog = $("#chart-full-view-dialog");
  const canvas = $("#chart-full-view-canvas");
  const chartWrap = canvas.parentElement;
  const seriesLegend = $("#chart-full-view-series-legend");
  const pieLayout = $("#chart-full-view-pie-layout");
  const pieLegend = $("#chart-full-view-pie-legend");
  const pieDetails = $("#chart-full-view-details");
  const comparisonChart = $("#comparison-chart-full-view");
  const comparisonLegend = $("#comparison-chart-full-view-legend");
  const total = $("#chart-full-view-total");
  $("#chart-full-view-title").textContent = title;
  $("#chart-full-view-description").textContent = description;
  $("#chart-full-view-close").onclick = () => dialog.close();
  dialog.onclose = () => {
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    chartWrap.hidden = false;
    chartWrap.style.height = "";
    chartWrap.style.flex = "";
    pieLayout.hidden = true;
    pieLegend.replaceChildren();
    comparisonChart.hidden = true;
    comparisonChart.replaceChildren();
    comparisonChart.removeAttribute("style");
    comparisonChart.className = "";
    seriesLegend.hidden = true;
    seriesLegend.replaceChildren();
    comparisonLegend.hidden = true;
    comparisonLegend.replaceChildren();
    pieDetails.hidden = true;
    pieDetails.replaceChildren();
    total.replaceChildren();
    total.hidden = true;
    total.classList.remove("panel-source-details-footer");
    hideComparisonTip();
    returnFocus?.focus();
  };
  if (dialog.open) dialog.close();
  return dialog;
}

function openChartFullView(sourceCanvas, returnFocus, selectedPieSlice = null) {
  const config = chartFullViewConfigs.get(sourceCanvas);
  if (!config) return;
  const dialog = $("#chart-full-view-dialog");
  const title = sourceCanvas.closest(".chart-card")?.querySelector("h3")?.textContent || "Chart";
  const rows = config.rows;
  const isCategoryChart = config.horizontal;
  const description = config.type === "pie"
    ? pieFullViewDescription(
      rows, selectedPieSlice, config.formatter, config.description,
    )
    : `Showing all ${rows.length} ${isCategoryChart ? "categories" : "data points"}`
      + (isCategoryChart ? ", including categories grouped under “Others” in the dashboard view." : ".");
  const canvas = $("#chart-full-view-canvas");
  const chartWrap = canvas.parentElement;
  const seriesLegend = $("#chart-full-view-series-legend");
  const pieLayout = $("#chart-full-view-pie-layout");
  const pieLegend = $("#chart-full-view-pie-legend");
  const pieDetails = $("#chart-full-view-details");
  const comparisonChart = $("#comparison-chart-full-view");
  const comparisonLegend = $("#comparison-chart-full-view-legend");
  const total = $("#chart-full-view-total");
  prepareChartFullView(title, description, returnFocus);
  comparisonChart.hidden = true;
  comparisonChart.replaceChildren();
  seriesLegend.replaceChildren();
  (config.series || []).forEach((item) => {
    const entry = document.createElement("span");
    entry.className = "chart-full-view-series-item";
    const swatch = document.createElement("i");
    swatch.className = "chart-full-view-series-swatch";
    swatch.style.backgroundColor = item.color || COLORS.navy;
    const label = document.createElement("span");
    label.textContent = item.label || item.key;
    entry.append(swatch, label);
    seriesLegend.append(entry);
  });
  seriesLegend.hidden = !config.series?.length;
  pieDetails.hidden = true;
  pieDetails.replaceChildren();
  pieLayout.hidden = config.type !== "pie";
  pieLegend.replaceChildren();
  comparisonLegend.hidden = true;
  comparisonLegend.replaceChildren();
  chartWrap.hidden = false;
  chartWrap.style.height = "";
  chartWrap.style.flex = "";
  canvas.style.width = "";
  canvas.setAttribute("aria-label", `${title} full view`);
  total.hidden = false;
  total.replaceChildren();
  dialog.showModal();
  requestAnimationFrame(() => {
    if (!dialog.open) return;
    if (config.type === "pie") {
      chartWrap.style.height = "min(42vh, 360px)";
      chartWrap.style.flex = "0 0 auto";
      total.hidden = false;
      let activeSlice = selectedPieSlice;
      const renderSelectionFooter = (row) => {
        if (config.selectionFooter?.(total, row)) return;
        total.classList.remove("panel-source-details-footer");
        renderTotalItems(total, config.totalItems || []);
      };
      const selectSlice = (row) => {
        activeSlice = row;
        renderPieFullViewLegend(
          pieLegend, rows, activeSlice, config.formatter, selectSlice,
          config.actualFormatter,
        );
        $("#chart-full-view-description").textContent =
          pieFullViewDescription(
            rows, activeSlice, config.formatter, config.description,
          );
        renderPieFullViewDetails(
          pieDetails, rows, activeSlice, config.formatter, config.description,
          config.actualFormatter,
        );
        renderSelectionFooter(activeSlice);
        config.draw(canvas, rows, activeSlice, selectSlice);
      };
      renderPieFullViewLegend(
        pieLegend, rows, activeSlice, config.formatter, selectSlice,
        config.actualFormatter,
      );
      renderPieFullViewDetails(
        pieDetails, rows, activeSlice, config.formatter, config.description,
        config.actualFormatter,
      );
      renderSelectionFooter(activeSlice);
      config.draw(canvas, rows, activeSlice, selectSlice);
      requestAnimationFrame(() => {
        if (!dialog.open) return;
        renderPieFullViewDetails(
          pieDetails, rows, activeSlice, config.formatter, config.description,
          config.actualFormatter,
        );
        config.draw(canvas, rows, activeSlice, selectSlice);
      });
      return;
    }
    if (!isCategoryChart && rows.length > 40) {
      canvas.style.width = `${Math.max(chartWrap.clientWidth, rows.length * 48)}px`;
    }
    config.draw(canvas, rows);
    requestAnimationFrame(() => {
      if (dialog.open) config.draw(canvas, rows);
    });
  });
}

function openComparisonChartFullView(source, returnFocus) {
  const config = comparisonFullViewConfigs.get(source);
  if (!config) return;
  const card = source.closest?.(".chart-card") || source;
  const title = card.querySelector("h3")?.textContent || "Comparison chart";
  const rows = config.rows || [];
  const description = config.type === "donut"
    ? config.description
    : `Showing all ${rows.length} categories across the comparison periods.`;
  const dialog = prepareChartFullView(title, description, returnFocus);
  const chartWrap = $("#chart-full-view-canvas").parentElement;
  const seriesLegend = $("#chart-full-view-series-legend");
  const chart = $("#comparison-chart-full-view");
  const legend = $("#comparison-chart-full-view-legend");
  const scroll = $(".full-view-chart-scroll");
  const total = $("#chart-full-view-total");
  chartWrap.hidden = true;
  chart.hidden = false;
  chart.replaceChildren();
  chart.removeAttribute("style");
  seriesLegend.hidden = true;
  seriesLegend.replaceChildren();
  chart.className = config.type === "donut"
    ? "comparison-full-view-donut"
    : config.type === "horizontal"
      ? "comparison-column-chart comparison-horizontal-chart comparison-full-view-chart"
      : "comparison-column-chart comparison-full-view-chart";
  legend.hidden = config.type === "donut";
  legend.replaceChildren();
  total.hidden = config.type === "donut";
  total.replaceChildren();
  dialog.showModal();
  requestAnimationFrame(() => {
    if (!dialog.open) return;
    if (config.type === "donut") {
      const clone = config.element.cloneNode(true);
      clone.querySelector(".chart-full-view-button")?.remove();
      chart.append(clone);
      return;
    }
    const sourceLegend = $("#comparison-chart-legend");
    legend.replaceChildren(
      ...[...sourceLegend.children].map((item) => item.cloneNode(true)),
    );
    if (config.type === "horizontal") {
      chart.style.width = `${scroll.clientWidth}px`;
      chart.style.height = `${Math.max(
        scroll.clientHeight,
        rows.length * (config.series.length * 17 + 12),
      )}px`;
      renderComparisonHorizontalChart(
        chart, rows, config.series, config.formatter, total, config.totals,
        config.valueKind, rows,
      );
    } else {
      chart.style.width = `${Math.max(scroll.clientWidth, rows.length * 130)}px`;
      chart.style.height = `${scroll.clientHeight}px`;
      renderComparisonColumnChart(
        chart, rows, config.series, config.formatter, total, config.totals,
        config.valueKind, rows,
      );
    }
  });
}

function roundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
  ctx.fill();
}

function drawEmpty(ctx, width, height) {
  ctx.fillStyle = COLORS.muted;
  ctx.font = "12px Segoe UI, Arial";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("No chart data for these filters", width / 2, height / 2);
}

function scheduleCharts() {
  const selectedHospital = $("#hospital-select").value;
  if (
    !state.dashboard
    || !state.dashboard.charts
    || selectedHospital === "All Hospitals"
    || state.dashboard.dataset?.hospital_name !== selectedHospital
    || state.chartFrame
  ) return;
  state.chartFrame = window.requestAnimationFrame(() => {
    state.chartFrame = 0;
    drawDashboardCharts(state.dashboard.charts);
  });
}

function comparisonMonthSelectionsValid() {
  if ($("#comparison-mode").value !== "Month") return true;
  if (($("#comparison-hospital").value || "All Hospitals") === "All Hospitals") return true;
  const years = document.getElementById("comparison-years-select");
  const months = document.getElementById("comparison-months-select");
  const selectedYears = years ? selectedValues(years) : [];
  if (!selectedYears.length) {
    toast("Select at least one financial year.", true);
    return false;
  }
  const selectedMonths = months ? selectedValues(months) : [];
  if (!selectedMonths.length) {
    toast("Select at least one month.", true);
    return false;
  }
  if (selectedYears.length === 1 && selectedMonths.length < 2) {
    toast("Select at least two months to compare within one financial year.", true);
    return false;
  }
  return true;
}

function comparisonFiltersFromForm() {
  const mode = $("#comparison-mode").value;
  const filters = { compareBy: mode };
  document.querySelectorAll("#comparison-dynamic-fields [name]").forEach((input) => {
    if (input instanceof HTMLSelectElement && input.multiple) {
      filters[input.name] = selectedValues(input).join(",");
    } else {
      filters[input.name] = input.value;
    }
  });
  if (($("#comparison-hospital").value || "All Hospitals") === "All Hospitals") {
    for (const name of [
      "year2", "month", "month2", "start2", "end2",
      "endYear", "endMonth", "monthsCount", "week1", "week2",
      "period1", "period2", "date1", "date2",
    ]) {
      delete filters[name];
    }
  }
  if (mode === "Period") filters.period = "All Periods";
  return filters;
}

function comparisonDateRangeFilters(filters) {
  const monthCount = Number(filters.monthsCount);
  const endYear = Number(filters.endYear);
  const endMonth = MONTH_NAMES.indexOf(filters.endMonth) + 1;
  const toIso = (date) => date.toISOString().slice(0, 10);
  const recentStart = new Date(Date.UTC(endYear, endMonth - monthCount, 1));
  const recentEnd = new Date(Date.UTC(endYear, endMonth, 0));
  const previousEnd = new Date(recentStart.getTime() - 86400000);
  const previousStart = new Date(Date.UTC(
    previousEnd.getUTCFullYear(),
    previousEnd.getUTCMonth() - monthCount + 1,
    1,
  ));
  const label = (date) => `${MONTH_NAMES[date.getUTCMonth()].slice(0, 3)} ${date.getUTCFullYear()}`;
  return {
    filters: {
      compareBy: "From-To",
      start1: toIso(previousStart),
      end1: toIso(previousEnd),
      start2: toIso(recentStart),
      end2: toIso(recentEnd),
    },
    labels: [
      `${label(previousStart)} – ${label(previousEnd)}`,
      `${label(recentStart)} – ${label(recentEnd)}`,
    ],
  };
}

function relabelComparisonPeriods(value, previousLabels, labels) {
  const replaceLabels = (text) => previousLabels.reduce(
    (result, previous, index) => result.replaceAll(previous, labels[index]),
    text,
  );
  if (Array.isArray(value)) {
    return value.map((item) => relabelComparisonPeriods(item, previousLabels, labels));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      replaceLabels(key),
      relabelComparisonPeriods(item, previousLabels, labels),
    ]));
  }
  if (typeof value === "string") return replaceLabels(value);
  return value;
}

async function exportCsv() {
  const activeView = document.querySelector(".view-tab.is-active")?.dataset.view || "overview";
  if (activeView === "comparison") {
    if (!comparisonMonthSelectionsValid()) {
      toast("Select both month periods before exporting.", true);
      return;
    }
    const filters = comparisonFiltersFromForm();
    if (Object.values(filters).some((value) => value === "")) {
      toast("Choose a value for each comparison filter before exporting.", true);
      return;
    }
    const query = new URLSearchParams({
      hospital: $("#comparison-hospital").value || "All Hospitals",
      filters: JSON.stringify(filters),
    });
    window.location.assign(`/api/comparison/export.csv?${query.toString()}`);
    return;
  }

  const filters = selectedFilters();
  if (!filters.hospital) {
    toast("Choose a hospital before exporting.", true);
    return;
  }
  const query = new URLSearchParams({ hospital: filters.hospital });
  const displayedRange = state.dashboard?.selectedRange;
  const exportRange = filters.range
    && displayedRange?.start
    && displayedRange?.end
    ? displayedRange
    : filters.range;
  if (exportRange?.start && exportRange?.end) {
    query.set("startDate", exportRange.start);
    query.set("endDate", exportRange.end);
  }
  if (filters.month.length) query.set("month", filters.month.join(","));
  if (filters.period.length) query.set("period", filters.period.join(","));
  window.location.assign(`/api/export.csv?${query.toString()}`);
}

async function refreshOptions(selectedHospital = null) {
  state.dashboardDataCache.clear();
  resetRangeStates();
  $("#range-type").value = "Full Range";
  updateRangeControlVisibility();
  const options = await request("/api/options?includeComparison=false");
  state.options = options;
  const previousHospital = $("#hospital-select").value;
  const hospitalChoices = ["All Hospitals", ...dashboardHospitalNames(options)];
  const hospital = selectedHospital && hospitalChoices.includes(selectedHospital)
    ? selectedHospital
    : hospitalChoices.includes(previousHospital)
      ? previousHospital
      : "All Hospitals";
  addOptions($("#hospital-select"), hospitalChoices, { selected: hospital });
  configureRoomCategoryHospitalFilter(
    document.querySelector(".view-tab.is-active")?.dataset.view === "room-category",
  );
  if (hospital !== previousHospital) {
    resetRangeStates();
  }
  const currentUploadHospital = $("#upload-hospital-select").value;
  const uploadHospital = hospital !== "All Hospitals"
    ? hospital
    : DASHBOARD_HOSPITALS.includes(currentUploadHospital)
      ? currentUploadHospital
      : "NIMMS Multi Super Speciality Hospital";
  addOptions($("#upload-hospital-select"), DASHBOARD_HOSPITALS, {
    selected: uploadHospital,
  });
  addOptions($("#comparison-hospital"), ["All Hospitals", ...DASHBOARD_HOSPITALS], {
    selected: $("#comparison-hospital").value || "All Hospitals",
  });
  syncComparisonModeChoices();
  state.comparisonOptionsLoaded = false;
  state.sectionRefreshNeeded.overview = true;
  state.sectionRefreshNeeded["room-category"] = true;
  state.sectionRefreshNeeded.comparison = true;
  state.roomCategoryRequestId += 1;
  state.roomCategoryRequestKey = null;
  const activeView = document.querySelector(".view-tab.is-active")?.dataset.view;
  const refreshTasks = [];
  if ($("#upload-management").open) refreshTasks.push(loadUploads());
  if (activeView === "overview") refreshTasks.push(loadDashboard());
  if (activeView === "room-category") refreshTasks.push(loadRoomCategoryDashboard());
  if (activeView === "comparison") {
    await loadComparisonOptions(true, $("#comparison-hospital").value || "All Hospitals");
    createComparisonFields();
    refreshTasks.push(loadComparison());
  }
  await Promise.all(refreshTasks);
}

function syncComparisonModeChoices() {
  const select = $("#comparison-mode");
  const currentMode = select.value;
  const hospital = $("#comparison-hospital").value || "All Hospitals";
  const choices = hospital === "All Hospitals"
    ? [
        { value: "Year", label: "Financial year" },
        { value: "Month", label: "Month" },
        { value: "From-To", label: "From-To" },
      ]
    : [
        { value: "Year", label: "Financial year" },
        { value: "Month", label: "Month" },
        { value: "Period", label: "Period" },
        { value: "From-To", label: "From-To" },
      ];
  addOptions(select, choices, {
    selected: choices.some((choice) => choice.value === currentMode)
      ? currentMode
      : "Year",
  });
}

function createComparisonFields() {
  syncComparisonModeChoices();
  const mode = $("#comparison-mode").value;
  const grid = $(".comparison-filter-grid");
  if (grid) grid.dataset.mode = mode;
  const holder = $("#comparison-dynamic-fields");
  holder.replaceChildren();
  const options = state.options?.comparison || { years: [], months: [] };
  const years = options.years || [];
  const financialYears = options.financialYears || years.map((year) => ({
    value: year,
    label: `${year}-${String((Number(year) + 1) % 100).padStart(2, "0")}`,
  }));
  const months = MONTH_NAMES;
  const yearOne = years.length ? years[0] : new Date().getFullYear();
  const yearTwo = years.length > 1 ? years[years.length - 1] : yearOne;
  const fiscalYearOne = financialYears.length
    ? financialYears[0].value
    : yearOne;
  const fiscalYearTwo = financialYears.length > 1
    ? financialYears[financialYears.length - 1].value
    : fiscalYearOne;
  const addField = (label, name, values, selectedValue = null, type = "select") => {
    const wrapper = document.createElement("label");
    wrapper.className = "field";
    const caption = document.createElement("span");
    caption.textContent = label;
    let input;
    if (type === "date") {
      input = document.createElement("input");
      input.type = "date";
      input.value = selectedValue || "";
      const dateRange = options.dateRange || state.options?.dateRange;
      if (dateRange?.start) input.min = dateRange.start;
      if (dateRange?.end) input.max = dateRange.end;
    } else {
      input = document.createElement("select");
      addOptions(input, values, { selected: selectedValue });
    }
    input.name = name;
    wrapper.append(caption, input);
    holder.append(wrapper);
  };
  const addMultiSelectField = (id, name, label, values, {
    selectionLabel,
    allLabel,
  } = {}) => {
    const wrapper = document.createElement("div");
    wrapper.className = "field comparison-multi-select";
    const caption = document.createElement("span");
    caption.textContent = label;
    const select = document.createElement("select");
    select.id = id;
    select.name = name;
    select.multiple = true;
    select.hidden = true;
    select.dataset.selectionLabel = selectionLabel;
    select.dataset.allLabel = allLabel;
    select.setAttribute("aria-label", label);
    addOptions(select, values);

    const widget = document.createElement("div");
    widget.id = select.id.replace("-select", "-filter-widget");
    widget.className = "multi-select-widget";
    widget.innerHTML = `
      <button type="button" class="multi-select-trigger" aria-haspopup="true" aria-expanded="false">
        <span>${selectionLabel}</span><span id="${select.id.replace("-select", "-filter-count")}">0 selected</span>
      </button>
      <div class="multi-select-menu" hidden>
        <div class="multi-select-actions">
          <button type="button" class="multi-select-action" data-multiselect-action="toggle-all">Select all</button>
        </div>
        <div class="multi-select-options"></div>
      </div>`;
    wrapper.append(caption, select, widget);
    holder.append(wrapper);
    renderMultiSelect(select);
    bindMultiSelect(select.id);
  };
  const yearEntries = years.map((year) => String(year));
  const financialYearEntries = financialYears.map((year) => ({
    value: String(year.value),
    label: year.label,
  }));
  if (mode === "Year") {
    if ($("#comparison-hospital").value === "All Hospitals") {
      addField("Financial year", "year1", financialYearEntries, String(fiscalYearTwo), "select");
    } else {
      addField("First financial year", "year1", financialYearEntries, String(fiscalYearOne), "select");
      addField("Second financial year", "year2", financialYearEntries, String(fiscalYearTwo), "select");
      addField("Month scope", "month", ["All Months", ...months], "All Months", "select");
    }
  } else if (mode === "Month") {
    if ($("#comparison-hospital").value === "All Hospitals") {
      addField("Year", "year", yearEntries, String(yearTwo), "select");
      addField("Month", "month1", months, months[0], "select");
    } else {
      addMultiSelectField(
        "comparison-years-select",
        "years",
        "Financial years",
        financialYearEntries,
        {
          selectionLabel: "Select financial years",
          allLabel: "All years",
        },
      );
      addMultiSelectField(
        "comparison-months-select",
        "months",
        "Months to compare",
        months,
        {
          selectionLabel: "Select months",
          allLabel: "All months",
        },
      );
      const yearsSelect = $("#comparison-years-select");
      const monthsSelect = $("#comparison-months-select");
      const monthsCaption = monthsSelect.parentElement.querySelector(".field > span");
      const updateMonthsCaption = () => {
        monthsCaption.textContent = selectedValues(yearsSelect).length > 1
          ? "Months (shared across years)"
          : "Months to compare";
      };
      yearsSelect.addEventListener("change", updateMonthsCaption);
      updateMonthsCaption();
    }
  } else if (mode === "Last Months") {
    const latestDate = options.latestDate;
    const [latestYear, latestMonth] = latestDate
      ? latestDate.slice(0, 7).split("-")
      : [String(yearTwo), String(new Date().getMonth() + 1).padStart(2, "0")];
    addField("Ending year", "endYear", yearEntries, latestYear, "select");
    addField("Ending month", "endMonth", months, MONTH_NAMES[Number(latestMonth) - 1], "select");
    addField("Compare period length", "monthsCount", [
      { value: "3", label: "3 months" },
      { value: "4", label: "4 months" },
      { value: "6", label: "6 months" },
    ], "3", "select");
  } else if (mode === "Period") {
    addField("Year", "year", yearEntries, String(yearTwo), "select");
    addField("Month", "month", months, months[0], "select");
  } else {
    const dateRange = options.dateRange || state.options?.dateRange;
    const minDate = dateRange?.start || "";
    const maxDate = dateRange?.end || "";
    const parseDate = (value) => value ? new Date(`${value}T00:00:00`) : null;
    const toIso = (date) => [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
    ].join("-");
    const start = parseDate(minDate);
    const end = parseDate(maxDate);
    let firstStart = minDate;
    let firstEnd = maxDate;
    let secondStart = minDate;
    let secondEnd = maxDate;
    if (start && end) {
      const duration = end - start;
      if (duration > 62 * 24 * 60 * 60 * 1000) {
        const firstEndDate = new Date(start);
        firstEndDate.setMonth(firstEndDate.getMonth() + 3);
        firstEndDate.setDate(firstEndDate.getDate() - 1);
        if (firstEndDate > end) firstEndDate.setTime(end.getTime());
        firstEnd = toIso(firstEndDate);
        const secondStartDate = new Date(end);
        secondStartDate.setMonth(secondStartDate.getMonth() - 3);
        secondStartDate.setDate(secondStartDate.getDate() + 1);
        if (secondStartDate < start) secondStartDate.setTime(start.getTime());
        secondStart = toIso(secondStartDate);
      }
    }
    if ($("#comparison-hospital").value === "All Hospitals") {
      addField("From", "start1", [], firstStart, "date");
      addField("To", "end1", [], firstEnd, "date");
    } else {
      addField("First start", "start1", [], firstStart, "date");
      addField("First end", "end1", [], firstEnd, "date");
      addField("Second start", "start2", [], secondStart, "date");
      addField("Second end", "end2", [], secondEnd, "date");
    }
  }
}

async function loadComparisonOptions(refresh = false, hospital = null) {
  if (state.comparisonOptionsLoaded && !refresh) return;
  const requestId = state.comparisonOptionsRequestId + 1;
  state.comparisonOptionsRequestId = requestId;
  state.comparisonOptionsLoading = true;
  $("#apply-comparison").disabled = true;
  try {
    const selectedHospital = hospital
      || $("#comparison-hospital").value
      || "All Hospitals";
    const query = new URLSearchParams({ hospital: selectedHospital });
    const comparisonOptions = await request(
      `/api/comparison/options?${query.toString()}`,
    );
    if (requestId !== state.comparisonOptionsRequestId) return;
    state.options.comparison = comparisonOptions;
    state.comparisonOptionsLoaded = true;
    createComparisonFields();
  } catch (error) {
    if (requestId === state.comparisonOptionsRequestId) {
      toast(error.message, true);
    }
  } finally {
    if (requestId === state.comparisonOptionsRequestId) {
      state.comparisonOptionsLoading = false;
      $("#apply-comparison").disabled = false;
    }
  }
}

async function loadComparison() {
  if (state.comparisonLoading) return;
  if (!comparisonMonthSelectionsValid()) {
    toast("Select both month periods before comparing.", true);
    return;
  }
  const filters = comparisonFiltersFromForm();
  if (Object.values(filters).some((value) => value === "")) {
    toast("Choose a value for each comparison filter.", true);
    return;
  }
  state.comparisonLoading = true;
  const query = new URLSearchParams({
    hospital: $("#comparison-hospital").value || "All Hospitals",
    filters: JSON.stringify(filters),
  });
  $("#apply-comparison").disabled = true;
  try {
    let data;
    try {
      data = await request(`/api/comparison?${query.toString()}`);
    } catch (error) {
      if (filters.compareBy !== "Last Months"
        || error.message !== "Choose a supported comparison type.") throw error;
      const fallback = comparisonDateRangeFilters(filters);
      const fallbackQuery = new URLSearchParams({
        hospital: $("#comparison-hospital").value || "All Hospitals",
        filters: JSON.stringify(fallback.filters),
      });
      const fallbackData = await request(`/api/comparison?${fallbackQuery.toString()}`);
      const previousLabels = fallbackData.labels || ["First period", "Second period"];
      data = relabelComparisonPeriods(fallbackData, previousLabels, fallback.labels);
      toast("Older server detected. Compared the equivalent date ranges; restart the server to update.");
    }
    renderComparison(data);
    state.sectionRefreshNeeded.comparison = false;
  } catch (error) {
    toast(error.message, true);
  } finally {
    state.comparisonLoading = false;
    $("#apply-comparison").disabled = false;
  }
}

function resetComparison() {
  $("#comparison-hospital").value = "All Hospitals";
  $("#comparison-mode").value = "Year";
  createComparisonFields();
  renderComparison(zeroComparisonData());
}

function zeroComparisonData() {
  const mode = $("#comparison-mode").value;
  const selectedHospital = $("#comparison-hospital").value || "All Hospitals";
  const selected = Object.fromEntries(
    [...document.querySelectorAll("#comparison-dynamic-fields [name]")]
      .map((input) => [
        input.name,
        input instanceof HTMLSelectElement && input.multiple
          ? selectedValues(input).join(",")
          : input.value,
      ]),
  );
  let labels = ["First period", "Second period"];
  if (selectedHospital === "All Hospitals") {
    labels = (state.options?.hospitals || DASHBOARD_HOSPITALS)
      .filter((hospital) =>
        hospital
        && hospital !== "All Hospitals"
        && hospital !== "Default Hospital");
  } else if (mode === "Year") {
    labels = [selected.year1, selected.year2].map((value) => {
      const year = Number(value);
      if (selected.month && selected.month !== "All Months") {
        const monthNumber = MONTH_NAMES.indexOf(selected.month) + 1;
        const calendarYear = year + (monthNumber < 4 ? 1 : 0);
        return `${selected.month} ${calendarYear}`;
      }
      return `${year}-${String((year + 1) % 100).padStart(2, "0")}`;
    });
  } else if (mode === "Month") {
    if (selectedHospital === "All Hospitals") {
      labels = [selected.month1, selected.month1];
    } else {
      const monthNames = String(selected.months || "")
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
      const selectedYears = String(selected.years || "")
        .split(",")
        .filter(Boolean);
      if (selectedYears.length === 1 && monthNames.length > 1) {
        const year = Number(selectedYears[0]);
        const yearLabel = `${year}-${String((year + 1) % 100).padStart(2, "0")}`;
        const fiscalMonths = [...MONTH_NAMES.slice(3), ...MONTH_NAMES.slice(0, 3)];
        labels = fiscalMonths
          .filter((month) => monthNames.includes(month))
          .map((month) => `${month} · ${yearLabel}`);
      } else {
        labels = selectedYears.map((year) => {
          const monthText = monthNames.length === MONTH_NAMES.length
            ? "All months"
            : monthNames.join(", ");
          return `${monthText} · ${year}-${String((Number(year) + 1) % 100).padStart(2, "0")}`;
        });
      }
    }
  } else if (mode === "Last Months") {
    labels = [`Previous ${selected.monthsCount} months`, `Latest ${selected.monthsCount} months`];
  } else if (mode === "Period") {
    labels = PERIODS;
  }
  labels = labels.map((label, index) => label || `Period ${index + 1}`);
  const keys = labels.map((_, index) => comparisonSeriesKey(index));
  const metrics = [
    ["Revenue", "currency"], ["IPD revenue", "currency"], ["OPD revenue", "currency"],
    ["Revenue target", "currency"], ["Target achievement", "percent"],
    ["Admissions", "count"], ["Discharges", "count"], ["OPD consultations", "count"],
    ["Occupancy", "percent"], ["Occupied bed days", "count"], ["Average stay", "days"],
    ["Cash due", "currency"], ["Credit due", "currency"],
    ["IPD ARPP", "currency"], ["Occupancy", "percent"],
    ["Per day per patient charge", "currency"],
  ].map(([label, kind]) => ({
    label, kind, values: keys.map(() => 0), change: "0.0%", changeValue: 0,
  }));
  const chartKeys = [
    "dischargeDepartments", "dischargeDoctors", "admissionDepartments",
    "admissionDoctors", "ipdRevenueDepartments", "ipdRevenueDoctors",
    "opdDoctors", "panels", "opdServices",
  ];
  const charts = Object.fromEntries(chartKeys.map((key) => [
    key, [{ label: "No data", ...Object.fromEntries(keys.map((seriesKey) => [seriesKey, 0])) }],
  ]));
  const chartTotals = Object.fromEntries(chartKeys.map((key) => [key, keys.map(() => 0)]));
  const fiscalMonths = [...MONTH_NAMES.slice(3), ...MONTH_NAMES.slice(0, 3)];
  const yearlyTrend = mode === "Year" ? fiscalMonths.map((month) => ({
    label: month.slice(0, 3),
    ...Object.fromEntries(keys.map((seriesKey) => [seriesKey, 0])),
  })) : [{
    label: "IPD revenue",
    ...Object.fromEntries(keys.map((seriesKey) => [seriesKey, 0])),
  }];
  return {
    hasData: true,
    labels,
    metrics,
    charts,
    chartTotals,
    revenueTrend: {
      title: mode === "Year" ? "Monthly IPD revenue comparison" : "IPD revenue comparison",
      rows: yearlyTrend,
      totals: keys.map(() => 0),
    },
    departments: [], doctors: [], panels: [], services: [],
    managementInsights: {},
    insights: [],
    isZeroState: true,
  };
}

function renderComparison(data) {
  if (!data.hasData) {
    toast(data.message || "No saved hospital records are available to compare.", true);
    return;
  }
  $("#comparison-value-popup")?.classList.add("is-hidden");
  $("#comparison-content").classList.remove("is-hidden");
  state.comparisonData = data;
  updateHeaderDateRange();
  renderComparisonKpis(data);
  renderComparisonMovers(data);
  renderComparisonInsights(data);
  if (state.comparisonView === "numbers") renderComparisonTrendTables(data);
  setComparisonView(state.comparisonView);
}

function updateHeaderDateRange() {
  const header = $("#date-range");
  const activeView = document.querySelector(".view-tab.is-active")?.dataset.view || "overview";
  const isPrediction = activeView === "comparison" && state.comparisonView === "prediction";
  header.closest(".topbar-period")?.classList.toggle("is-hidden", isPrediction);
  if (isPrediction) return;

  if (activeView === "comparison") {
    const ranges = state.comparisonData?.periodRanges;
    if (Array.isArray(ranges) && ranges.length) {
      const validRanges = ranges.filter(
        (range) => Array.isArray(range) && range.length >= 2 && range[0] && range[1],
      );
      if (validRanges.length) {
        const starts = validRanges.map(([start]) => start).sort();
        const ends = validRanges.map(([, end]) => end).sort();
        header.textContent = `${dateText(starts[0])} – ${dateText(ends[ends.length - 1])}`;
      }
    }
    return;
  }

  const dateRange = state.appliedRange
    || state.dashboard?.dateRange
    || state.options?.dateRange;
  header.textContent = dateRange?.start && dateRange?.end
    ? `${dateText(dateRange.start)} – ${dateText(dateRange.end)}`
    : state.dashboard?.hasData
      ? "Data available outside the picker date window"
      : "No reporting data";
}

function setComparisonView(view) {
  state.comparisonView = ["charts", "prediction"].includes(view) ? view : "numbers";
  updateHeaderDateRange();
  const select = $("#comparison-view-mode");
  if (select) select.value = state.comparisonView;
  const content = $("#comparison-content");
  content.dataset.view = state.comparisonView;
  $("#comparison-view").classList.toggle("show-prediction-controls", state.comparisonView === "prediction");
  if (state.comparisonView === "prediction") content.classList.remove("is-hidden");
  $("#comparison-value-popup")?.classList.add("is-hidden");
  if (state.comparisonView === "charts") scheduleComparisonChart();
  if (state.comparisonView === "prediction") {
    window.dispatchEvent(new Event("comparison-prediction-selected"));
  }
}

function comparisonValue(value, kind) {
  if (kind === "fullCrores" || kind === "currency") return comparisonDisplayMoney(value);
  if (kind === "percent") return `${Number(value || 0).toFixed(1)}%`;
  if (kind === "days") return `${Number(value || 0).toFixed(2)} days`;
  return number(value);
}

function comparisonDifference(value, kind) {
  const amount = Math.abs(Number(value) || 0);
  if (kind === "fullCrores" || kind === "currency") return comparisonDisplayMoney(amount);
  if (kind === "percent") return `${amount.toFixed(1)}%`;
  if (kind === "days") return `${amount.toFixed(2)} days`;
  return number(amount);
}

function comparisonPeriodDelta(value, baseline, kind) {
  const baselineValue = Number(baseline) || 0;
  const difference = (Number(value) || 0) - baselineValue;
  const differenceSign = difference > 0 ? "+" : difference < 0 ? "−" : "";
  const percentChange = baselineValue
    ? difference / baselineValue * 100
    : null;
  const percentSign = percentChange > 0 ? "+" : percentChange < 0 ? "−" : "";
  return {
    difference: `${differenceSign}${comparisonDifference(difference, kind)}`,
    percent: percentChange === null
      ? "N/A"
      : `${percentSign}${Math.abs(percentChange).toFixed(1)}%`,
    tone: difference > 0 ? "is-positive" : difference < 0 ? "is-negative" : "is-neutral",
  };
}

const COMPARISON_KPI_ORDER = [
  ["Admissions", "IPD Admission"],
  ["Discharges", "IPD Discharge"],
  ["OPD consultations", "OPD Consultation"],
  ["Revenue", "Total Revenue"],
  ["IPD revenue", "IPD Revenue"],
  ["OPD revenue", "OPD Revenue"],
  ["IPD ARPP", "IPD ARPP"],
  ["Cash due", "Cash Due"],
  ["Credit due", "Credit Due"],
  ["Average stay", "ALOS"],
  ["Occupancy", "Occupancy"],
  ["Per day per patient charge", "Per Day Per Patient Charge"],
];

function comparisonMetricValues(data, label) {
  const metric = (data.metrics || []).find((item) => item.label === label);
  if (!metric) return [];
  return (metric.values || [metric.first, metric.second]).map((value) => Number(value) || 0);
}

function comparisonKpiMetric(data, metricLabel) {
  const found = (data.metrics || []).find((item) => item.label === metricLabel);
  if (found) {
    if (metricLabel === "Per day per patient charge") found.kind = "fullCrores";
    if (!found.change) {
      const values = found.values || [found.first, found.second];
      if (values.length >= 2) {
        if (values[0]) {
          found.changeValue = (values[values.length - 1] - values[0]) / values[0] * 100;
          found.change = `${found.changeValue >= 0 ? "+" : ""}${found.changeValue.toFixed(1)}%`;
        } else {
          found.change = "N/A";
        }
      }
    }
    return found;
  }
  // Safety net: work these out here if the server did not send them.
  const values = (label) => comparisonMetricValues(data, label);
  const divide = (top, bottom) => top.map((value, index) => (bottom[index] ? value / bottom[index] : 0));
  let derived = null;
  if (metricLabel === "IPD ARPP") derived = divide(values("IPD revenue"), values("Discharges"));
  else if (metricLabel === "Per day per patient charge") derived = divide(values("Revenue"), values("Occupied bed days"));
  if (!derived || !derived.length) return null;
  const metric = {
    label: metricLabel,
    kind: metricLabel === "Per day per patient charge" ? "fullCrores" : "currency",
    values: derived,
    first: derived[0],
    second: derived[derived.length - 1],
  };
  if (derived.length === 2) {
    if (derived[0]) {
      metric.changeValue = (derived[1] - derived[0]) / derived[0] * 100;
      metric.change = `${metric.changeValue >= 0 ? "+" : ""}${metric.changeValue.toFixed(1)}%`;
    } else {
      metric.change = "N/A";
    }
  }
  return metric;
}

function comparisonPeriodLabel(data, index) {
  const range = data.periodRanges?.[index];
  if ($("#comparison-mode")?.value !== "Last Months"
    || !Array.isArray(range) || range.length < 2) return data.labels[index];
  const [start, end] = range.map((date) => new Date(`${date}T00:00:00`));
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return data.labels[index];
  const month = (date) => date.toLocaleDateString("en-US", { month: "short" });
  const startMonth = month(start);
  const endMonth = month(end);
  if (start.getFullYear() === end.getFullYear()) {
    return start.getMonth() === end.getMonth()
      ? `${startMonth} ${start.getFullYear()}`
      : `${startMonth}–${endMonth} ${end.getFullYear()}`;
  }
  return `${startMonth} ${start.getFullYear()}–${endMonth} ${end.getFullYear()}`;
}

function renderComparisonKpis(data) {
  const grid = $("#comparison-kpis");
  grid.replaceChildren();
  COMPARISON_KPI_ORDER.forEach(([metricLabel, displayLabel]) => {
    const metric = comparisonKpiMetric(data, metricLabel);
    if (!metric) return;
    const card = document.createElement("article");
    card.className = "comparison-kpi";
    const label = document.createElement("div");
    label.className = "comparison-kpi-label";
    label.textContent = displayLabel;
    const values = document.createElement("div");
    values.className = "comparison-values";
    const metricValues = metric.values || [metric.first, metric.second];
    const hasMultipleComparisons = metricValues.length > 2;
    values.classList.toggle("is-multi-period", hasMultipleComparisons);
    values.style.setProperty("--comparison-value-count", String(metricValues.length));
    metricValues.forEach((metricValue, index) => {
      const item = document.createElement("div");
      item.className = `comparison-value ${comparisonSeriesKey(index)}`;
      const periodRow = document.createElement("div");
      periodRow.className = "comparison-period-row";
      const period = document.createElement("span");
      period.className = "comparison-period-label";
      period.textContent = comparisonPeriodLabel(data, index);
      period.title = data.labels[index];
      period.style.color = comparisonSeriesColor(index);
      periodRow.append(period);
      let change = null;
      if (hasMultipleComparisons && index === 0) {
        periodRow.classList.add("is-baseline");
        const baseline = document.createElement("span");
        baseline.className = "comparison-period-baseline";
        baseline.textContent = "Baseline";
        baseline.title = `Baseline period: ${data.labels[0]}`;
        baseline.setAttribute("aria-label", baseline.title);
        periodRow.append(baseline);
      } else if (hasMultipleComparisons) {
        change = document.createElement("div");
        change.className = "comparison-period-change";
        const delta = comparisonPeriodDelta(
          metricValue,
          metricValues[0],
          metric.kind,
        );
        change.classList.add(delta.tone);
        const changeLabel = (
          `Change vs ${data.labels[0]}: `
          + `${comparisonExactChange(metricValue - metricValues[0], metric.kind)} `
          + `(${delta.percent})`
        );
        const difference = document.createElement("span");
        difference.className = "comparison-period-difference";
        difference.textContent = delta.difference;
        const percent = document.createElement("span");
        percent.className = "comparison-period-percent";
        percent.textContent = delta.percent;
        change.append(difference, percent);
        change.setAttribute("aria-label", changeLabel);
      }
      const value = document.createElement("strong");
      const amount = document.createElement("span");
      amount.textContent = comparisonValue(metricValue, metric.kind);
      attachComparisonValueTip(
        amount,
        `${displayLabel} · ${data.labels[index]}`,
        metricValue,
        metric.kind,
      );
      value.append(amount);
      item.append(periodRow, value);
      if (change) item.append(change);
      values.append(item);
    });
    card.append(label, values);
    if (metric.change && metricValues.length === 2) {
      const changeRow = document.createElement("div");
      changeRow.className = "comparison-kpi-change-row";
      const difference = metricValues[metricValues.length - 1] - metricValues[0];
      const differenceBadge = document.createElement("span");
      differenceBadge.className = "comparison-difference";
      differenceBadge.textContent = comparisonDifference(difference, metric.kind);
      attachComparisonValueTip(
        differenceBadge,
        "Absolute difference",
        Math.abs(difference),
        metric.kind,
      );

      const change = document.createElement("span");
      change.className = "comparison-change";
      if (metric.change === "N/A") change.classList.add("neutral");
      const lastMetricIndex = metricValues.length - 1;
      change.style.color = typeof metric.changeValue === "number"
        ? comparisonChangeColor(
          metricValues[0],
          metricValues[lastMetricIndex],
          0,
          lastMetricIndex,
        )
        : COLORS.muted;
      change.textContent = metric.change.replace(/^[+\-−]\s*/, "");
      differenceBadge.style.color = change.style.color;
      changeRow.append(differenceBadge, change);
      card.append(changeRow);
    }
    grid.append(card);
  });
}

function renderComparisonPeriodLegend(data) {
  const legend = $("#comparison-chart-legend");
  if (!legend) return;
  legend.replaceChildren();
  if (hasMoreThanTwoComparisonPeriods(data)) {
    const changeNote = document.createElement("span");
    changeNote.className = "comparison-chart-change-note";
    changeNote.textContent = "Revenue net change = final period − first period";
    changeNote.title = (
      "For revenue values, compare the final selected period with the first; "
      + "intermediate periods are shown for context."
    );
    legend.append(changeNote);
  }
  (data.labels || []).forEach((_, index) => {
    const item = document.createElement("span");
    item.className = "comparison-chart-legend-item";
    const dot = document.createElement("i");
    dot.className = `comparison-chart-legend-dot ${comparisonSeriesKey(index)}`;
    dot.style.backgroundColor = comparisonSeriesColor(index);
    dot.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = comparisonPeriodLabel(data, index);
    item.append(dot, label);
    legend.append(item);
  });
}

function hasMoreThanTwoComparisonPeriods(data) {
  return data.hospital !== "All Hospitals" && (data.labels || []).length > 2;
}

function renderComparisonMovers(data) {
const metric = state.comparisonMoverMetric;
    const dimension = state.comparisonMoverDimension;
    const periodLabels = data.labels || ["A", "B"];
    const moverRows = data.moverData?.[metric]?.[dimension];
    const sourceConfig = {
      ipdRevenue: {
        departments: ["departments", "Department", (label) => label],
        doctors: ["doctors", "Doctor", (label) => label],
        panels: ["panels", "Panel", (label) => `${label} IPD revenue`],
      },
      ipdDischarges: {
        departments: ["dischargeDepartments", "Dept. Name", (label) => label],
        doctors: ["dischargeDoctors", "Doctor Name", (label) => label],
      },
      ipdAdmissions: {
        departments: ["admissionDepartments", "Dept. Name", (label) => label],
        doctors: ["admissionDoctors", "Doctor Name", (label) => label],
      },
      opdConsultations: {
        departments: ["opdDepartments", "Dept. Name", (label) => label],
        doctors: ["opdDoctors", "Doctor Name", (label) => label],
      },
    }[metric]?.[dimension];
    const comparisonRows = sourceConfig
      ? (data[sourceConfig[0]] || []).map((row) => ({
        name: row[sourceConfig[1]] || "Unknown",
        values: periodLabels.map((label) => Number(
          row[sourceConfig[2](label)] ?? row[label] ?? 0,
        )),
      }))
      : [];
    const rows = Array.isArray(moverRows) && moverRows.length
      ? moverRows
      : comparisonRows;
    const panelDetailFallback = new Map(
      (data.moverData?.ipdRevenue?.panels || [])
        .filter((row) => Array.isArray(row.details) && row.details.length)
        .map((row) => [row.name, row.details]),
    );
    const firstIndex = 0;
    const lastIndex = periodLabels.length - 1;
    const showAllPeriods = periodLabels.length > 2;
    const isAllHospitals = data.hospital === "All Hospitals";
    const isCurrency = metric === "ipdRevenue" || metric === "totalRevenue";
    const showChangeColumn = !showAllPeriods && !isAllHospitals;
    const showNetChangeColumns = isCurrency && hasMoreThanTwoComparisonPeriods(data);
    const entities = rows.map((row) => {
      const values = periodLabels.map((_, index) =>
        Number(row.values?.[index]) || 0,
      );
      return {
        name: row.name || "Unknown",
        values,
        first: values[firstIndex],
        second: values[lastIndex],
        change: values[lastIndex] - values[firstIndex],
        details: Array.isArray(row.details) && row.details.length
          ? row.details
          : dimension === "panels"
            ? panelDetailFallback.get(row.name) || []
            : [],
      };
    });
    entities.sort((left, right) =>
      left.name.localeCompare(right.name, undefined, { sensitivity: "base" }),
    );
    const totals = periodLabels.map((_, index) =>
      entities.reduce((sum, row) => sum + row.values[index], 0),
    );
    const dimensionLabel = {
      departments: "Department",
      doctors: "Doctor",
      panels: "Panel",
    }[dimension];
    $("#comparison-movers-title").textContent = isAllHospitals
      ? `${dimensionLabel} comparison by hospital`
      : showAllPeriods
        ? `${dimensionLabel} comparison (all selected periods)`
        : `${dimensionLabel} comparison (${periodLabels[firstIndex]} vs ${periodLabels[lastIndex]})`;

    const formatMetric = (value) => {
      if (!isCurrency) return number(value);
      return comparisonDisplayMoney(value);
    };
    const formatChange = (change, first) => {
      if (first === 0 && change > 0) return `+${formatMetric(change)} (new)`;
      const percentage = first !== 0 ? change / first * 100 : 0;
      const sign = change > 0 ? "+" : change < 0 ? "−" : "";
      return `${sign}${formatMetric(Math.abs(change))} (${sign}${Math.abs(percentage).toFixed(1)}%)`;
    };
    const formatNetChangeAmount = (change) => {
      const sign = change > 0 ? "+" : change < 0 ? "−" : "";
      return `${sign}${formatMetric(Math.abs(change))}`;
    };
    const formatNetChangePercent = (change, first) => {
      if (first === 0) return change > 0 ? "New" : "0.0%";
      const percentage = change / first * 100;
      const sign = percentage > 0 ? "+" : percentage < 0 ? "−" : "";
      return `${sign}${Math.abs(percentage).toFixed(1)}%`;
    };
    const detailMetricLabel = {
      ipdRevenue: "IPD revenue",
      totalRevenue: "Total revenue",
      ipdAdmissions: "IPD admissions",
      ipdDischarges: "IPD discharges",
      opdConsultations: "OPD consultations",
      opdServices: "OPD services",
    }[metric];
    const renderPanelCategoryDetails = (
      categoryName, details, aggregateValues,
    ) => {
      const detailTable = document.createElement("table");
      detailTable.className = "comparison-tpa-details-table";
      const detailHead = document.createElement("thead");
      const detailHeading = document.createElement("tr");
      const panelHeading = document.createElement("th");
      panelHeading.scope = "col";
      panelHeading.textContent = "Panel";
      detailHeading.append(panelHeading);
      const visibleIndexes = showAllPeriods
        ? periodLabels.map((_, index) => index)
        : [firstIndex, lastIndex];
      visibleIndexes.forEach((index) => {
        const periodHeading = document.createElement("th");
        periodHeading.scope = "col";
        periodHeading.textContent = periodLabels[index];
        detailHeading.append(periodHeading);
      });
      detailHead.append(detailHeading);
      detailTable.append(detailHead);
      const detailBody = document.createElement("tbody");
      const sortedDetails = [...details].sort((left, right) => {
        const total = (detail) => visibleIndexes.reduce(
          (sum, index) => sum + (Number(
            detail.values?.[index]?.[detailMetricLabel],
          ) || 0),
          0,
        );
        return total(right) - total(left);
      });
      sortedDetails.forEach((detail) => {
        const detailRow = document.createElement("tr");
        const detailName = document.createElement("th");
        detailName.scope = "row";
        detailName.textContent = detail.name || "Unknown";
        detailRow.append(detailName);
        visibleIndexes.forEach((periodIndex) => {
          const cell = document.createElement("td");
          cell.className = `period-${String.fromCharCode(97 + periodIndex)}`;
          cell.style.color = comparisonSeriesColor(periodIndex);
          const value = Number(detail.values?.[periodIndex]?.[detailMetricLabel]) || 0;
          const amount = document.createElement("span");
          amount.textContent = isCurrency
            ? comparisonDisplayMoney(value)
            : number(value);
          attachComparisonValueTip(
            amount, `${detail.name || "Unknown"} · ${periodLabels[periodIndex]} · ${detailMetricLabel}`,
            value, isCurrency ? "currency" : "count",
          );
          cell.append(amount);
          detailRow.append(cell);
        });
        detailBody.append(detailRow);
      });
      detailTable.append(detailBody);
      const totalRow = document.createElement("tr");
      const totalName = document.createElement("th");
      totalName.scope = "row";
      totalName.textContent = `${categoryName} total`;
      totalRow.append(totalName);
      visibleIndexes.forEach((periodIndex) => {
        const cell = document.createElement("td");
        cell.style.color = comparisonSeriesColor(periodIndex);
        const value = Number(aggregateValues?.[periodIndex]) || 0;
        const amount = document.createElement("strong");
        amount.textContent = isCurrency
          ? comparisonDisplayMoney(value)
          : number(value);
        attachComparisonValueTip(
          amount,
          `${categoryName} total · ${periodLabels[periodIndex]} · ${detailMetricLabel}`,
          value,
          isCurrency ? "currency" : "count",
        );
        cell.append(amount);
        totalRow.append(cell);
      });
      const detailFoot = document.createElement("tfoot");
      detailFoot.append(totalRow);
      detailTable.append(detailFoot);
      return detailTable;
    };
    const container = $("#comparison-mover-list");
    container.replaceChildren();
    if (!entities.length) {
      const empty = document.createElement("p");
      empty.className = "comparison-mover-empty";
      if (metric === "totalRevenue" && !Array.isArray(moverRows)) {
        empty.textContent =
          "Total Revenue data is missing from the server. Restart the dashboard server, then reload this comparison.";
      } else {
        empty.textContent = dimension === "panels"
          && metric !== "ipdRevenue" && metric !== "totalRevenue"
          ? "Panel comparisons are not available for this metric."
          : "No matching data in these periods.";
      }
      container.append(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "comparison-mover-table";
    table.classList.toggle("has-net-change-columns", showNetChangeColumns);
    const head = document.createElement("thead");
    const heading = document.createElement("tr");
    [
      dimensionLabel,
      ...(showAllPeriods
        ? periodLabels
        : [periodLabels[firstIndex], periodLabels[lastIndex]]),
      ...(showChangeColumn ? ["Change"] : []),
      ...(showNetChangeColumns ? ["Net change (amount)", "Net change (%)"] : []),
    ]
      .forEach((text) => {
        const cell = document.createElement("th");
        cell.textContent = text;
        if (text === "Net change (amount)") {
          cell.title = "Final selected period minus first selected period.";
        } else if (text === "Net change (%)") {
          cell.title = "Percentage change relative to the first selected period.";
        }
        heading.append(cell);
      });
    head.append(heading);
    table.append(head);
    const body = document.createElement("tbody");
    entities.forEach((row) => {
      const tr = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      let detailsRow = null;
      if (row.details.length) {
        const toggle = document.createElement("button");
        toggle.className = "comparison-tpa-toggle";
        toggle.type = "button";
        toggle.textContent = row.name;
        toggle.title = `Show the individual panels grouped under ${row.name}`;
        const isExpanded = state.comparisonExpandedPanelCategories.has(row.name);
        toggle.setAttribute("aria-expanded", String(isExpanded));
        name.append(toggle);
        detailsRow = document.createElement("tr");
        detailsRow.className = "comparison-tpa-details-row";
        detailsRow.hidden = !isExpanded;
        const detailsCell = document.createElement("td");
        detailsCell.colSpan = heading.children.length;
        detailsCell.append(
          renderPanelCategoryDetails(row.name, row.details, row.values),
        );
        detailsRow.append(detailsCell);
        toggle.addEventListener("click", () => {
          const expanded = !state.comparisonExpandedPanelCategories.has(row.name);
          if (expanded) {
            state.comparisonExpandedPanelCategories.add(row.name);
          } else {
            state.comparisonExpandedPanelCategories.delete(row.name);
          }
          detailsRow.hidden = !expanded;
          toggle.setAttribute("aria-expanded", String(expanded));
        });
      } else {
        name.textContent = row.name;
      }
      tr.append(name);
      const visibleValues = showAllPeriods
        ? row.values
        : [row.first, row.second];
      const visiblePeriodLabels = showAllPeriods
        ? periodLabels
        : [periodLabels[firstIndex], periodLabels[lastIndex]];
      visibleValues.forEach((value, index) => {
        const cell = document.createElement("td");
        cell.className = `mover-period-value period-${String.fromCharCode(97 + index)}`;
        cell.style.color = comparisonSeriesColor(index);
        const amount = document.createElement("span");
        amount.textContent = formatMetric(value);
        attachComparisonValueTip(
          amount,
          `${row.name} · ${visiblePeriodLabels[index]}`,
          value,
          isCurrency ? "currency" : "count",
        );
        cell.append(amount);
        tr.append(cell);
      });
      if (showChangeColumn) {
        const change = document.createElement("td");
        change.className = `mover-change ${
          row.change > 0 ? "increase" : row.change < 0 ? "decrease" : "neutral"
        }`;
        change.style.color = comparisonChangeColor(
          row.first,
          row.second,
          showAllPeriods ? firstIndex : 0,
          showAllPeriods ? lastIndex : 1,
        );
        const amount = document.createElement("span");
        amount.textContent = formatChange(row.change, row.first);
        attachComparisonValueTip(
          amount,
          `${row.name} · ${showAllPeriods ? "Net change" : "Change"}`,
          row.change,
          isCurrency ? "currency" : "count",
          comparisonExactChange,
        );
        change.append(amount);
        tr.append(change);
      }
      if (showNetChangeColumns) {
        const changeAmount = document.createElement("td");
        changeAmount.className = "mover-change";
        const changePercent = document.createElement("td");
        changePercent.className = "mover-change-percent";
        [changeAmount, changePercent].forEach((cell) => {
          cell.style.color = comparisonChangeColor(
            row.first,
            row.second,
            firstIndex,
            lastIndex,
          );
        });
        const amount = document.createElement("span");
        amount.textContent = formatNetChangeAmount(row.change);
        attachComparisonValueTip(
          amount,
          `${row.name} · Net change amount`,
          row.change,
          "currency",
          comparisonExactChange,
        );
        changeAmount.append(amount);
        const percentage = (row.change / row.first) * 100;
        const percent = document.createElement("span");
        percent.textContent = formatNetChangePercent(row.change, row.first);
        if (row.first !== 0) {
          attachComparisonValueTip(
            percent,
            `${row.name} · Net change percentage`,
            percentage,
            "percent",
          );
        }
        changePercent.append(percent);
        tr.append(changeAmount, changePercent);
      }
      body.append(tr);
      if (detailsRow) body.append(detailsRow);
    });
    table.append(body);
    const foot = document.createElement("tfoot");
    const totalRow = document.createElement("tr");
    const totalName = document.createElement("th");
    totalName.scope = "row";
    totalName.textContent = `Total (${entities.length})`;
    totalRow.append(totalName);
    (showAllPeriods ? totals : [totals[firstIndex], totals[lastIndex]])
      .forEach((value, index) => {
      const cell = document.createElement("td");
      cell.className = `mover-period-value period-${String.fromCharCode(97 + index)}`;
      cell.style.color = comparisonSeriesColor(index);
      const amount = document.createElement("span");
      amount.textContent = formatMetric(value);
      attachComparisonValueTip(
        amount,
        `Total · ${showAllPeriods ? periodLabels[index] : index ? periodLabels[lastIndex] : periodLabels[firstIndex]}`,
        value,
        isCurrency ? "currency" : "count",
      );
      cell.append(amount);
      totalRow.append(cell);
    });
    if (showChangeColumn) {
      const totalChange = document.createElement("td");
      const totalDiff = totals[lastIndex] - totals[firstIndex];
      totalChange.className = `mover-change ${
        totalDiff > 0 ? "increase" : totalDiff < 0 ? "decrease" : "neutral"
      }`;
      totalChange.style.color = comparisonChangeColor(
        totals[firstIndex],
        totals[lastIndex],
        showAllPeriods ? firstIndex : 0,
        showAllPeriods ? lastIndex : 1,
      );
      const amount = document.createElement("span");
      amount.textContent = formatChange(totalDiff, totals[firstIndex]);
      attachComparisonValueTip(
        amount,
        `Total · ${showAllPeriods ? "Net change" : "Change"}`,
        totalDiff,
        isCurrency ? "currency" : "count",
        comparisonExactChange,
      );
      totalChange.append(amount);
      totalRow.append(totalChange);
    }
    if (showNetChangeColumns) {
      const totalDiff = totals[lastIndex] - totals[firstIndex];
      const changeAmount = document.createElement("td");
      changeAmount.className = "mover-change";
      const changePercent = document.createElement("td");
      changePercent.className = "mover-change-percent";
      [changeAmount, changePercent].forEach((cell) => {
        cell.style.color = comparisonChangeColor(
          totals[firstIndex],
          totals[lastIndex],
          firstIndex,
          lastIndex,
        );
      });
      const amount = document.createElement("span");
      amount.textContent = formatNetChangeAmount(totalDiff);
      attachComparisonValueTip(
        amount,
        "Total · Net change amount",
        totalDiff,
        "currency",
        comparisonExactChange,
      );
      changeAmount.append(amount);
      const percentage = totals[firstIndex]
        ? totalDiff / totals[firstIndex] * 100
        : 0;
      const percent = document.createElement("span");
      percent.textContent = formatNetChangePercent(totalDiff, totals[firstIndex]);
      if (totals[firstIndex] !== 0) {
        attachComparisonValueTip(
          percent,
          "Total · Net change percentage",
          percentage,
          "percent",
        );
      }
      changePercent.append(percent);
      totalRow.append(changeAmount, changePercent);
    }
    foot.append(totalRow);
    table.append(foot);
    container.append(table);
}

function comparisonChartRows(
  data, chartKey, rowsKey, dimension, valueKeys = null, fullView = false,
) {
  const fullRows = data.fullCharts?.[chartKey];
  if (fullView && Array.isArray(fullRows)) return fullRows;
  const chartRows = data.charts && data.charts[chartKey];
  if (Array.isArray(chartRows) && chartRows.length) return chartRows;

  return (data[rowsKey] || [])
    .filter((row) => row[dimension])
    .map((row) => ({
      label: row[dimension],
      ...Object.fromEntries(data.labels.map((label, index) => [
        comparisonSeriesKey(index),
        Number(row[valueKeys ? valueKeys[index] : label] || 0),
      ])),
    }));
}

function comparisonRevenueTrend(data) {
  if (data.revenueTrend && Array.isArray(data.revenueTrend.rows)) {
    return data.revenueTrend;
  }
  const revenue = (data.metrics || []).find((metric) => metric.label === "Revenue");
  const values = revenue?.values || [revenue?.first || 0, revenue?.second || 0];
  return {
    title: "Total revenue comparison",
    rows: [{ label: "Total revenue", ...Object.fromEntries(
      values.map((value, index) => [comparisonSeriesKey(index), value]),
    ) }],
    totals: values,
  };
}

function comparisonChartTotals(data, key, labels) {
  if (Array.isArray(data.chartTotals?.[key])) return data.chartTotals[key];

  const metricByChart = {
    dischargeDepartments: "Discharges",
    dischargeDoctors: "Discharges",
    admissionDepartments: "Admissions",
    admissionDoctors: "Admissions",
    ipdRevenueDepartments: "IPD revenue",
    ipdRevenueDoctors: "IPD revenue",
    opdDoctors: "OPD consultations",
    panels: "IPD revenue",
  };
  const metricLabel = metricByChart[key];
  if (metricLabel) {
    const metric = (data.metrics || []).find((item) => item.label === metricLabel);
    if (metric) return (metric.values || [metric.first, metric.second]).map((value) => Number(value) || 0);
  }

  if (key === "opdServices") {
    const services = data.services || [];
    return labels.map((label) => services.reduce(
      (total, row) => total + (Number(row[label]) || 0),
      0,
    ));
  }

  return labels.map(() => 0);
}

function comparisonTipElement() {
  let popup = $("#comparison-value-popup");
  if (popup) return popup;
  popup = document.createElement("aside");
  popup.id = "comparison-value-popup";
  popup.className = "comparison-value-popup is-hidden";
  popup.setAttribute("role", "tooltip");
  const title = document.createElement("strong");
  title.id = "comparison-value-popup-title";
  title.className = "comparison-value-popup-heading";
  const values = document.createElement("dl");
  values.className = "comparison-value-popup-values";
  popup.append(title, values);
  document.body.append(popup);
  return popup;
}

function hideComparisonTip() {
  $("#comparison-value-popup")?.classList.add("is-hidden");
}

function positionComparisonTip(event) {
  const popup = $("#comparison-value-popup");
  if (!popup || popup.classList.contains("is-hidden")) return;
  const gap = 14;
  const box = popup.getBoundingClientRect();
  let left = event.clientX + gap;
  let top = event.clientY + gap;
  if (left + box.width > window.innerWidth - 8) left = event.clientX - box.width - gap;
  if (top + box.height > window.innerHeight - 8) top = event.clientY - box.height - gap;
  popup.style.left = `${Math.max(8, left)}px`;
  popup.style.top = `${Math.max(8, top)}px`;
}

function showComparisonTip(title, lines, event) {
  const popup = comparisonTipElement();
  popup.querySelector("#comparison-value-popup-title").textContent = title;
  const values = popup.querySelector(".comparison-value-popup-values");
  values.replaceChildren();
  lines.forEach((line) => {
    const term = document.createElement("dt");
    term.textContent = line.label;
    const detail = document.createElement("dd");
    detail.textContent = line.value;
    if (line.tone) detail.className = line.tone;
    values.append(term, detail);
  });
  popup.classList.remove("is-hidden");
  positionComparisonTip(event);
}

function showComparisonTipFor(target, event) {
  const tip = JSON.parse(target.dataset.comparisonTip);
  showComparisonTip(tip.title, tip.lines, event);
}

function comparisonPointTooltip(category, seriesLabel, value, percentage, valueKind) {
  return JSON.stringify({
    title: category,
    lines: [
      { label: seriesLabel, value: comparisonExactValue(value, valueKind) },
      { label: "Share", value: percentLabel(percentage) },
    ],
  });
}

function attachComparisonChartTotalTips(element, series, totals, valueKind) {
  element.querySelectorAll(".chart-total-item").forEach((item, index) => {
    const value = item.querySelector("strong");
    if (!value || totals?.[index] == null) return;
    attachComparisonValueTip(
      value,
      `Total · ${series[index]?.label || "Value"}`,
      totals[index],
      valueKind,
    );
  });
}

function compactComparisonChartRows(
  rows, series, limit = COMPARISON_COMPACT_CATEGORY_LIMIT,
) {
  const categories = Array.isArray(rows) ? rows : [];
  if (categories.length <= limit) return categories;

  const visible = categories.slice(0, limit - 1);
  const hidden = categories.slice(limit - 1);
  visible.push({
    label: "Others",
    ...Object.fromEntries(series.map((item) => [
      item.key,
      hidden.reduce((sum, row) => sum + (Number(row[item.key]) || 0), 0),
    ])),
  });
  return visible;
}

function renderComparisonColumnChart(
  container, rows, series, formatter = number, totalsElement = null, totals = null,
  valueKind = "count", fullRows = rows,
) {
  registerComparisonChartFullView(container, {
    type: "columns",
    rows: Array.isArray(fullRows) ? fullRows : [],
    series,
    formatter,
    totals,
    valueKind,
  });
  container.replaceChildren();
  const compact = container.classList.contains("comparison-compact-chart");
  const fullView = container.classList.contains("comparison-full-view-chart");
  const displayRows = compact
    ? compactComparisonChartRows(fullRows, series)
    : rows;
  container.style.paddingTop = compact
    ? `${20 + Math.max(0, series.length - 1) * 14}px`
    : fullView
      ? "8px"
      : `${36 + Math.max(0, series.length - 1) * 30}px`;
  const rowCount = Array.isArray(displayRows) ? displayRows.length : 0;
  container.style.gridTemplateColumns = `repeat(${Math.max(rowCount, 1)}, minmax(0, 1fr))`;
  container.dataset.seriesCount = String(series.length);
  if (totalsElement) {
    renderTotalItems(totalsElement, totals
      ? series.map((item, index) => ({
        label: `Total · ${item.label}`,
        value: totals[index] || 0,
        formatter,
      }))
      : []);
    attachComparisonChartTotalTips(totalsElement, series, totals, valueKind);
  }
  if (!Array.isArray(displayRows) || !displayRows.length) {
    const empty = document.createElement("p");
    empty.className = "comparison-bars-empty";
    empty.textContent = "No matching data in these comparison periods.";
    container.append(empty);
    return;
  }

  const seriesTotals = series.map((item, index) => Number(totals?.[index])
    || displayRows.reduce((sum, row) => sum + Number(row[item.key] || 0), 0));
  const maximum = Math.max(
    1,
    ...displayRows.flatMap((row) => series.map((item) => Number(row[item.key]) || 0)),
  );
  displayRows.forEach((row) => {
    const group = document.createElement("div");
    group.className = "comparison-column-group";
    const valueLabels = fullView ? document.createElement("div") : null;
    if (valueLabels) valueLabels.className = "comparison-full-view-values";
    const plot = document.createElement("div");
    plot.className = "comparison-column-plot";
    series.forEach((item, seriesIndex) => {
      const value = Math.max(0, Number(row[item.key]) || 0);
      const percentage = percent(value, seriesTotals[seriesIndex]);
      const bar = document.createElement("span");
      bar.className = `comparison-column-bar${item.key === "first" ? "" : ` ${item.key}`}`;
      bar.style.backgroundColor = item.color;
      bar.style.height = `${Math.sqrt(value / maximum) * 78}%`;
      bar.setAttribute(
        "aria-label",
        `${item.label}: ${comparisonExactValue(value, valueKind)}, ${percentLabel(percentage)} of total`,
      );
      bar.dataset.comparisonTip = comparisonPointTooltip(
        row.label || "Unknown", item.label || item.key, value, percentage, valueKind,
      );
      const amount = document.createElement("span");
      amount.className = fullView
        ? `comparison-full-view-value${seriesIndex === 1 ? " second" : seriesIndex === 2 ? " third" : ""}`
        : "comparison-column-value";
      const share = document.createElement("span");
      share.className = "comparison-chart-percent";
      share.style.color = comparisonSeriesColor(seriesIndex);
      share.textContent = percentLabel(percentage);
      const formattedAmount = document.createElement("span");
      formattedAmount.className = "comparison-chart-amount";
      formattedAmount.textContent = formatter(value);
      if (fullView) {
        attachComparisonValueTip(
          formattedAmount,
          `${row.label || "Unknown"} · ${item.label || item.key}`,
          value,
          valueKind,
        );
      }
      amount.append(formattedAmount, share);
      if (fullView) {
        valueLabels.append(amount);
      } else {
        amount.style.top = compact
          ? `${-18 - seriesIndex * 14}px`
          : `${-31 - seriesIndex * 30}px`;
        bar.append(amount);
      }
      plot.append(bar);
    });
    const label = document.createElement("strong");
    label.className = "comparison-column-label";
    label.textContent = row.shortLabel || row.label || "Unknown";
    label.title = row.label || "Unknown";
    if (valueLabels) group.append(valueLabels);
    group.append(plot, label);
    container.append(group);
  });
}

function renderComparisonHorizontalChart(
  container, rows, series, formatter = number, totalsElement = null, totals = null,
  valueKind = "count", fullRows = rows,
) {
  registerComparisonChartFullView(container, {
    type: "horizontal",
    rows: Array.isArray(fullRows) ? fullRows : [],
    series,
    formatter,
    totals,
    valueKind,
  });
  container.replaceChildren();
  container.classList.add("comparison-horizontal-chart");
  const compact = container.classList.contains("comparison-compact-chart");
  const displayRows = compact
    ? compactComparisonChartRows(
      fullRows, series, COMPARISON_HORIZONTAL_COMPACT_CATEGORY_LIMIT,
    )
    : rows;
  container.dataset.seriesCount = String(series.length);
  container.style.padding = compact ? "2px 0" : "8px 0";
  if (totalsElement) {
    renderTotalItems(totalsElement, totals
      ? series.map((item, index) => ({
        label: `Total · ${item.label}`,
        value: totals[index] || 0,
        formatter,
      }))
      : []);
    attachComparisonChartTotalTips(totalsElement, series, totals, valueKind);
  }
  if (!Array.isArray(displayRows) || !displayRows.length) {
    const empty = document.createElement("p");
    empty.className = "comparison-bars-empty";
    empty.textContent = "No matching data in these comparison periods.";
    container.append(empty);
    return;
  }

  const seriesTotals = series.map((item, index) => Number(totals?.[index])
    || displayRows.reduce((sum, row) => sum + Number(row[item.key] || 0), 0));
  const maximum = Math.max(
    1,
    ...displayRows.flatMap((row) => series.map((item) => Number(row[item.key]) || 0)),
  );
  displayRows.forEach((row) => {
    const group = document.createElement("div");
    group.className = "comparison-horizontal-group";
    const label = document.createElement("strong");
    label.className = "comparison-horizontal-label";
    label.textContent = row.label || "Unknown";
    label.title = row.label || "Unknown";
    const values = document.createElement("div");
    values.className = "comparison-horizontal-series";
    series.forEach((item, seriesIndex) => {
      const value = Math.max(0, Number(row[item.key]) || 0);
      const percentage = percent(value, seriesTotals[seriesIndex]);
      const line = document.createElement("div");
      line.className = "comparison-horizontal-line";
      const track = document.createElement("span");
      track.className = "comparison-horizontal-track";
      const bar = document.createElement("span");
      bar.className = `comparison-horizontal-bar${item.key === "first" ? "" : ` ${item.key}`}`;
      bar.style.backgroundColor = item.color;
      bar.style.width = `${value > 0 ? Math.sqrt(value / maximum) * 100 : 0}%`;
      bar.setAttribute(
        "aria-label",
        `${item.label}: ${comparisonExactValue(value, valueKind)}, ${percentLabel(percentage)} of total`,
      );
      bar.dataset.comparisonTip = comparisonPointTooltip(
        row.label || "Unknown", item.label || item.key, value, percentage, valueKind,
      );
      track.append(bar);
      const amount = document.createElement("strong");
      amount.className = "comparison-horizontal-value";
      const formattedAmount = document.createElement("span");
      formattedAmount.className = "comparison-chart-amount";
      formattedAmount.textContent = formatter(value);
      attachComparisonValueTip(
        formattedAmount,
        `${row.label || "Unknown"} · ${item.label || item.key}`,
        value,
        valueKind,
      );
      const share = document.createElement("span");
      share.className = "comparison-chart-percent";
      share.style.color = comparisonSeriesColor(seriesIndex);
      share.textContent = percentLabel(percentage);
      amount.append(formattedAmount, share);
      line.append(track, amount);
      values.append(line);
    });
    group.append(label, values);
    container.append(group);
  });
}

function comparisonMoverChartRows(data, metricKey, dimension, limit = 10) {
  const rows = data.moverData?.[metricKey]?.[dimension];
  if (!Array.isArray(rows)) return [];
  const peak = (row) => Math.max(
    ...(data.labels || []).map((_, index) =>
      Number(row[comparisonSeriesKey(index)]) || 0,
    ),
  );
  return rows
    .map((row) => ({
      label: row.name || "Unknown",
      ...Object.fromEntries((row.values || []).map((value, index) => [
        comparisonSeriesKey(index), Number(value) || 0,
      ])),
    }))
    .filter((row) => peak(row) > 0)
    .sort((left, right) => peak(right) - peak(left))
    .slice(0, limit);
}

function formatComparisonDate(value) {
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return String(value || "");
  return dateText(value);
}

function comparisonRangeText(data, index) {
  const range = data.periodRanges?.[index];
  if (!Array.isArray(range) || range.length < 2) return "";
  return `${formatComparisonDate(range[0])} – ${formatComparisonDate(range[1])}`;
}

function renderComparisonTrendTables(data) {
  const holder = $("#comparison-trend-tables");
  if (!holder) return;
  const periodCount = (data.labels || []).length;
  holder.classList.toggle(
    "comparison-trend-tables-full-width",
    periodCount > 2,
  );
  holder.replaceChildren();
  const labels = data.labels || [];
  const lastIndex = labels.length - 1;
  const trends = data.trends || {};
  const monthWindowComparison = $("#comparison-mode")?.value === "Last Months"
    && labels.length === 2;
  const isAllHospitals = data.hospital === "All Hospitals";
  const previousWindowStart = data.periodRanges?.[0]?.[0];
  const periodSummary = $("#comparison-mode")?.value === "Period"
    && labels.length === 3;
  const items = [
    { trend: trends.admissions, fallback: "IPD admission trend", format: number, valueKind: "count" },
    { trend: trends.discharges, fallback: "IPD discharge trend", format: number, valueKind: "count" },
    {
      trend: trends.revenue || comparisonRevenueTrend(data),
      fallback: "Total revenue trend",
      format: comparisonDisplayMoney,
      valueKind: "currency",
      revenue: true,
    },
    { trend: trends.opdConsultations, fallback: "OPD consultation trend", format: number, valueKind: "count" },
  ];

  const changeText = (first, last, format) => {
    const diff = last - first;
    const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
    if (!first) return diff ? `${sign}${format(Math.abs(diff))} (new)` : "—";
    return `${sign}${format(Math.abs(diff))} (${sign}${Math.abs(diff / first * 100).toFixed(1)}%)`;
  };
  const tone = (first, last) => (last > first ? "increase" : last < first ? "decrease" : "neutral");

  const buildTable = (firstHeading, rows, format, totals, showChange, valueKind) => {
    const table = document.createElement("table");
    const isDayTrend = firstHeading === "Day";
    table.className = monthWindowComparison
      ? "comparison-trend-table comparison-month-window-table"
      : "comparison-trend-table";
    table.classList.toggle("no-change", !showChange);
    if (isDayTrend) {
      table.classList.add("comparison-trend-day-table");
      table.style.minWidth = `${56 + labels.length * 120 + (showChange ? 230 : 0)}px`;
      const columns = document.createElement("colgroup");
      const dayColumn = document.createElement("col");
      dayColumn.style.width = "56px";
      columns.append(dayColumn);
      labels.forEach(() => {
        const periodColumn = document.createElement("col");
        periodColumn.style.width = "120px";
        columns.append(periodColumn);
      });
      if (showChange) {
        const changeColumn = document.createElement("col");
        changeColumn.style.width = "230px";
        columns.append(changeColumn);
      }
      table.append(columns);
    }
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    const columnLabels = monthWindowComparison
      ? ["Month", "Previous", "Selected", "Change"]
      : [firstHeading, ...labels, ...(showChange ? ["Change"] : [])];
    columnLabels.forEach((text) => {
      const th = document.createElement("th");
      th.textContent = text;
      headRow.append(th);
    });
    head.append(headRow);
    const body = document.createElement("tbody");
    const addRow = (parent, name, values) => {
      const tr = document.createElement("tr");
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = name;
      tr.append(th);
      values.forEach((value, index) => {
        const td = document.createElement("td");
        td.className = `period-${Math.min(index, 2)}`;
        td.style.color = comparisonSeriesColor(index);
        const amount = document.createElement("span");
        amount.textContent = format(value);
        attachComparisonValueTip(
          amount,
          `${name} · ${labels[index]}`,
          value,
          valueKind,
        );
        td.append(amount);
        tr.append(td);
      });
      if (showChange) {
        const diff = values[lastIndex] - values[0];
        const td = document.createElement("td");
        td.className = `change ${tone(values[0], values[lastIndex])}`;
        td.style.color = comparisonChangeColor(
          values[0],
          values[lastIndex],
          0,
          lastIndex,
        );
        const amount = document.createElement("span");
        amount.textContent = changeText(values[0], values[lastIndex], format);
        attachComparisonValueTip(
          amount,
          `${name} · ${periodCount > 2 ? "Net change" : "Change"}`,
          diff,
          valueKind,
          comparisonExactChange,
        );
        td.append(amount);
        tr.append(td);
      }
      parent.append(tr);
    };
    rows.forEach((row, rowIndex) => {
      let rowLabel = row.label;
      if (monthWindowComparison && previousWindowStart) {
        const previousMonth = new Date(`${previousWindowStart}T00:00:00`);
        if (!Number.isNaN(previousMonth.getTime())) {
          previousMonth.setMonth(previousMonth.getMonth() + rowIndex);
          const previousLabel = new Intl.DateTimeFormat("en-US", {
            month: "short",
            year: "numeric",
          }).format(previousMonth).toUpperCase();
          rowLabel = `${previousLabel} VS ${row.label.toUpperCase()}`;
        }
      }
      addRow(body, rowLabel, labels.map((_, index) =>
        Number(row[comparisonSeriesKey(index)]) || 0,
      ));
    });
    table.append(head, body);
    if (totals) {
      const foot = document.createElement("tfoot");
      addRow(foot, "Total", labels.map((_, index) => Number(totals[index]) || 0));
      table.append(foot);
    }
    return table;
  };

  items.forEach(({ trend, fallback, format, valueKind, revenue }) => {
    const card = document.createElement("article");
    card.className = "panel comparison-trend-table-card";
    const isDayTrend = trend?.granularity === "day";
    const heading = document.createElement("div");
    heading.className = "comparison-trend-table-heading";
    const title = document.createElement("h3");
    title.textContent = periodSummary
      ? (trend?.title || fallback).replace(/ trend by (day|month|period)$/i, " totals by billing period")
      : trend?.title || fallback;
    heading.append(title);
    if (revenue && hasMoreThanTwoComparisonPeriods(data)) {
      const changeNote = document.createElement("span");
      changeNote.className = "comparison-trend-change-note";
      changeNote.textContent = "Revenue net change: final − first";
      changeNote.title = (
        "Revenue net change compares the final selected period with the first selected period."
      );
      heading.append(changeNote);
    }
    card.append(heading);
    if (monthWindowComparison) {
      const periodNote = document.createElement("p");
      periodNote.className = "comparison-trend-period-note";
      periodNote.textContent =
        `Previous period: ${labels[0]}  ·  Selected period: ${labels[1]}`;
      card.append(periodNote);
    }
    const rows = trend?.rows || [];
    if (!trend || !rows.length) {
      const note = document.createElement("p");
      note.className = "comparison-trend-note";
      note.textContent = trend
        ? "No matching data in these comparison periods."
        : "Trend numbers were not sent by the server. Replace dashboard_service.py with the new version and restart the server.";
      card.append(note);
    } else if (periodSummary) {
      const table = document.createElement("table");
      table.className = "comparison-trend-table";
      const head = document.createElement("thead");
      const headRow = document.createElement("tr");
      ["Billing period", "Total"].forEach((text) => {
        const th = document.createElement("th");
        th.textContent = text;
        headRow.append(th);
      });
      head.append(headRow);
      const body = document.createElement("tbody");
      const totals = trend.totals || labels.map((_, index) =>
        rows.reduce(
          (sum, row) => sum + (Number(row[comparisonSeriesKey(index)]) || 0),
          0,
        ),
      );
      labels.forEach((label, index) => {
        const row = document.createElement("tr");
        const period = document.createElement("th");
        period.scope = "row";
        period.textContent = label;
        const total = document.createElement("td");
        total.className = `period-${Math.min(index, 2)}`;
        total.style.color = comparisonSeriesColor(index);
        const amount = document.createElement("span");
        amount.textContent = data.recordCounts?.[index] === 0
          ? "No data"
          : format(Number(totals[index]) || 0);
        if (data.recordCounts?.[index] !== 0) {
          attachComparisonValueTip(
            amount,
            `${label} total`,
            Number(totals[index]) || 0,
            valueKind,
          );
        }
        total.append(amount);
        row.append(period, total);
        body.append(row);
      });
      table.append(head, body);
      const tableWrap = document.createElement("div");
      tableWrap.className = isDayTrend
        ? "comparison-trend-table-wrap comparison-trend-day-wrap"
        : "comparison-trend-table-wrap";
      tableWrap.append(table);
      card.append(tableWrap);
    } else {
      const heading = trend.granularity === "day" ? "Day" : trend.granularity === "month" ? "Month" : "Period";
      const tableWrap = document.createElement("div");
      tableWrap.className = "comparison-trend-table-wrap";
      tableWrap.append(buildTable(
        heading,
        rows,
        format,
        trend.totals && trend.totals.length ? trend.totals : null,
        !isAllHospitals && (
          periodCount <= 2
          || Boolean(revenue && hasMoreThanTwoComparisonPeriods(data))
        ),
        valueKind,
      ));
      card.append(tableWrap);
    }
    holder.append(card);
  });
}

function renderComparisonTargetDonuts(data) {
  const holder = $("#comparison-target-donuts");
  if (!holder) return;
  holder.replaceChildren();
  holder.style.setProperty("--donut-columns", String(Math.max(1, (data.labels || []).length)));
  const labels = data.labels || [];
  const revenue = comparisonMetricValues(data, "Revenue");
  const targets = comparisonMetricValues(data, "Revenue target");
  const colors = ["#168f88", "#168f88", "#168f88"];
  const extraColor = "#f59e0b";
  const svgNS = "http://www.w3.org/2000/svg";
  const radius = 70;
  const circumference = 2 * Math.PI * radius;
  labels.forEach((label, index) => {
    const actual = revenue[index] || 0;
    const target = targets[index] || 0;
    const achieved = target ? actual / target * 100 : 0;
    const reached = Math.min(achieved, 100);
    const exceeded = achieved > 100;
    const color = colors[index % colors.length];
    const targetArcLength = circumference * (exceeded ? 1 : reached / 100);
    const extraArcLength = exceeded && target > 0
      ? circumference * Math.min((actual - target) / target, 1)
      : 0;
    const range = comparisonRangeText(data, index);

    const card = document.createElement("article");
    card.className = "panel comparison-donut-card";
    card.tabIndex = 0;

    const heading = document.createElement("h3");
    heading.textContent = label;
    const headingRow = document.createElement("div");
    headingRow.className = "comparison-donut-heading";
    headingRow.append(heading);
    const rangeLine = document.createElement("p");
    rangeLine.className = "comparison-donut-range";
    rangeLine.textContent = range || " ";

    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 180 180");
    svg.setAttribute("class", "comparison-donut-svg");
    svg.setAttribute("role", "img");
    svg.setAttribute(
      "aria-label",
      `${label}: ${achieved.toFixed(1)}% achieved; revenue ${comparisonExactValue(actual, "currency")}; target ${comparisonExactValue(target, "currency")}`,
    );
    const details = [
      { label: "Revenue", value: comparisonExactValue(actual, "currency") },
      { label: "Target", value: comparisonExactValue(target, "currency") },
      {
        label: "Achievement",
        value: target > 0 ? `${achieved.toFixed(1)}%` : "No target set",
      },
    ];
    if (target > 0) {
      details.push(exceeded
        ? {
          label: "Above target",
          value: comparisonExactValue(actual - target, "currency"),
        }
        : {
          label: "Remaining",
          value: comparisonExactValue(Math.max(0, target - actual), "currency"),
        });
    }
    attachComparisonDetailsTip(svg, `${label} target achievement`, details);
    const title = document.createElementNS(svgNS, "title");
    title.textContent = details.map((detail) => `${detail.label}: ${detail.value}`).join(" · ");
    const ring = (className) => {
      const circle = document.createElementNS(svgNS, "circle");
      circle.setAttribute("class", className);
      [["cx", 90], ["cy", 90], ["r", radius], ["stroke-width", 26]].forEach(([name, value]) => circle.setAttribute(name, value));
      return circle;
    };
    const track = ring("comparison-donut-track");
    const arc = ring("comparison-donut-value");
    arc.setAttribute("stroke", color);
    arc.setAttribute("stroke-dasharray", `${targetArcLength} ${circumference}`);
    arc.setAttribute("transform", "rotate(-90 90 90)");
    const extraArc = ring("comparison-donut-value");
    extraArc.setAttribute("stroke", extraColor);
    extraArc.setAttribute("stroke-dasharray", `${extraArcLength} ${circumference}`);
    extraArc.setAttribute("stroke-dashoffset", "0");
    extraArc.setAttribute("transform", "rotate(-90 90 90)");
    const percentText = document.createElementNS(svgNS, "text");
    percentText.setAttribute("class", "comparison-donut-percent");
    percentText.setAttribute("x", 90);
    percentText.setAttribute("y", 94);
    percentText.setAttribute("text-anchor", "middle");
    percentText.textContent = `${achieved.toFixed(1)}%`;
    const caption = document.createElementNS(svgNS, "text");
    caption.setAttribute("class", "comparison-donut-caption");
    caption.setAttribute("x", 90);
    caption.setAttribute("y", 112);
    caption.setAttribute("text-anchor", "middle");
    caption.textContent = "of target";
    svg.append(title, track, arc, extraArc, percentText, caption);

    const key = document.createElement("div");
    key.className = "comparison-donut-key";
    const keyItem = (dotColor, text, exactLabel = "", exactValue = null) => {
      const item = document.createElement("span");
      const dot = document.createElement("i");
      dot.style.background = dotColor;
      const value = document.createElement("span");
      value.textContent = text;
      if (exactLabel && exactValue !== null) {
        attachComparisonValueTip(value, exactLabel, exactValue, "currency");
      }
      item.append(dot, value);
      return item;
    };
    key.append(
      keyItem(
        color,
        exceeded ? `Target met ${comparisonDisplayMoney(target)}` : `Achieved ${achieved.toFixed(1)}%`,
        exceeded ? "Revenue target" : "",
        exceeded ? target : null,
      ),
      exceeded
        ? keyItem(
          extraColor,
          `Extra achieved ${comparisonDisplayMoney(actual - target)}`,
          "Extra revenue achieved",
          actual - target,
        )
        : keyItem(
          "#dbe5eb",
          `Left ${Math.max(0, 100 - achieved).toFixed(1)}%`,
        ),
    );
    card.append(headingRow, rangeLine, svg, key);
    registerComparisonDonutFullView(
      card, range ? `Showing ${range}.` : "Revenue target achievement.",
    );
    holder.append(card);
  });
}

function scheduleComparisonChart() {
  if (state.comparisonView === "numbers") {
    const data = state.comparisonData;
    if (!data || $("#comparison-view").classList.contains("is-hidden")) return;
    const labels = data.labels || ["Period 1", "Period 2"];
    renderComparisonTrendTables(data);
    return;
  }
  if (state.comparisonView === "prediction") return;

  window.requestAnimationFrame(() => {
    const data = state.comparisonData;
    if (!data || $("#comparison-view").classList.contains("is-hidden")) return;
    const labels = data.labels || ["Period 1", "Period 2"];
    renderComparisonPeriodLegend(data);
    const series = labels.map((label, index) => ({
      key: comparisonSeriesKey(index),
      color: comparisonSeriesColor(index),
      label,
    }));
    const draw = (selector, key, rows, currency = false, fullRows = rows) => {
      const container = $(selector);
      const renderChart = key === "opdServices"
        ? renderComparisonColumnChart
        : renderComparisonHorizontalChart;
      renderChart(
        container, rows, series, currency ? compactMoney : number,
        $(`${selector}-total`), comparisonChartTotals(data, key, labels),
        currency ? "currency" : "count",
        fullRows,
      );
    };
    draw(
      "#comparison-admission-departments-chart", "admissionDepartments",
      comparisonChartRows(data, "admissionDepartments", "admissionDepartments", "Dept. Name"),
      false,
      comparisonChartRows(data, "admissionDepartments", "admissionDepartments", "Dept. Name", null, true),
    );
    draw(
      "#comparison-admission-doctors-chart", "admissionDoctors",
      comparisonChartRows(data, "admissionDoctors", "admissionDoctors", "Doctor Name"),
      false,
      comparisonChartRows(data, "admissionDoctors", "admissionDoctors", "Doctor Name", null, true),
    );
    draw(
      "#comparison-discharge-departments-chart", "dischargeDepartments",
      comparisonChartRows(data, "dischargeDepartments", "dischargeDepartments", "Dept. Name"),
      false,
      comparisonChartRows(data, "dischargeDepartments", "dischargeDepartments", "Dept. Name", null, true),
    );
    draw(
      "#comparison-discharge-doctors-chart", "dischargeDoctors",
      comparisonChartRows(data, "dischargeDoctors", "dischargeDoctors", "Doctor Name"),
      false,
      comparisonChartRows(data, "dischargeDoctors", "dischargeDoctors", "Doctor Name", null, true),
    );
    draw(
      "#comparison-opd-departments-chart", "opdDoctors",
      comparisonMoverChartRows(data, "opdConsultations", "departments"),
      false,
      comparisonMoverChartRows(data, "opdConsultations", "departments", Infinity),
    );
    draw(
      "#comparison-opd-doctors-chart", "opdDoctors",
      comparisonChartRows(data, "opdDoctors", "opdDoctors", "Doctor Name"),
      false,
      comparisonChartRows(data, "opdDoctors", "opdDoctors", "Doctor Name", null, true),
    );
    draw(
      "#comparison-services-chart", "opdServices",
      comparisonChartRows(data, "services", "services", "Service"),
      false,
      comparisonChartRows(data, "services", "services", "Service", null, true),
    );
    draw(
      "#comparison-ipd-departments-chart", "ipdRevenueDepartments",
      comparisonChartRows(data, "ipdRevenueDepartments", "departments", "Department"),
      true,
      comparisonChartRows(data, "ipdRevenueDepartments", "departments", "Department", null, true),
    );
    draw(
      "#comparison-ipd-doctors-chart", "ipdRevenueDoctors",
      comparisonChartRows(data, "ipdRevenueDoctors", "doctors", "Doctor"),
      true,
      comparisonChartRows(data, "ipdRevenueDoctors", "doctors", "Doctor", null, true),
    );
    renderComparisonTargetDonuts(data);
  });
}

function renderComparisonInsights(data) {
  const labels = data.labels || [];
  const summary = data.summary;
  const list = $("#comparison-insights");
  list.replaceChildren();
  $("#comparison-summary-title").textContent = labels.length > 1
    ? `Summary — what changed (${labels[0]} compared with ${labels[labels.length - 1]})`
    : "Summary — what changed";
  if (!summary) {
    const item = document.createElement("li");
    item.textContent = data.isZeroState
      ? "Run Compare to see a summary."
      : "Summary data is not available for this comparison.";
    list.append(item);
    return;
  }

  const firstSummaryIndex = 0;
  const lastSummaryIndex = 1;
  const firstPeriodIndex = 0;
  const lastPeriodIndex = Math.max(labels.length - 1, 0);
  const pair = (key) => summary[key] || [];
  const first = (key) => Number(pair(key)[firstSummaryIndex] || 0);
  const last = (key) => Number(pair(key)[lastSummaryIndex] || 0);
  const amountChange = (before, after) => {
    const difference = after - before;
    return `${difference > 0 ? "+" : difference < 0 ? "−" : ""}${compactMoney(Math.abs(difference))}`;
  };
  const percentChange = (before, after) => {
    if (!before) return after ? "new" : "0.0%";
    const difference = (after - before) / before * 100;
    return `${difference > 0 ? "+" : ""}${difference.toFixed(1)}%`;
  };
  const comparisonText = (key) =>
    `${compactMoney(first(key))} in ${labels[firstPeriodIndex]} vs ${compactMoney(last(key))} in ${labels[lastPeriodIndex]}`;
  const add = (text, tone = "") => {
    const item = document.createElement("li");
    item.textContent = text;
    if (tone) item.className = tone;
    list.append(item);
  };

  const revenuePerDay = pair("totalRevenue").map((value, index) =>
    Number(value || 0) / Math.max(1, Number(pair("periodDays")[index] || 0)),
  );
  const firstDaily = revenuePerDay[firstSummaryIndex] || 0;
  const lastDaily = revenuePerDay[lastSummaryIndex] || 0;
  add(
    `Total revenue was ${comparisonText("totalRevenue")} `
      + `(${percentChange(first("totalRevenue"), last("totalRevenue"))}). `
      + `Per day that is ${compactMoney(firstDaily)} vs ${compactMoney(lastDaily)} `
      + `(${percentChange(firstDaily, lastDaily)}); the ranges are `
      + `${number(pair("periodDays")[firstSummaryIndex])} and ${number(pair("periodDays")[lastSummaryIndex])} days long.`,
  );

  const dischargeChange = Number(summary.ipdDischargeEffect || 0);
  const billChange = Number(summary.ipdBillPerDischargeEffect || 0);
  const dischargeEffectText = `${dischargeChange > 0 ? "+" : dischargeChange < 0 ? "−" : ""}${compactMoney(Math.abs(dischargeChange))}`;
  const billEffectText = `${billChange > 0 ? "+" : billChange < 0 ? "−" : ""}${compactMoney(Math.abs(billChange))}`;
  add(
    `IPD revenue changed by ${amountChange(first("ipdRevenue"), last("ipdRevenue"))}: `
      + `${dischargeEffectText} from discharge volume (${number(first("discharges"))} vs ${number(last("discharges"))}) `
      + `and ${billEffectText} from average revenue per discharge `
      + `(${compactMoney(first("averageIpdRevenuePerDischarge"))} vs ${compactMoney(last("averageIpdRevenuePerDischarge"))}).`,
  );

  const opdDifference = last("opdRevenue") - first("opdRevenue");
  add(
    `OPD revenue ${opdDifference >= 0 ? "rose" : "fell"} by `
      + `${comparisonDisplayMoney(Math.abs(opdDifference))} (${comparisonText("opdRevenue")}).`,
    opdDifference >= 0 ? "positive" : "negative",
  );

  const moverNames = [
    ["departments", "department"],
    ["doctors", "doctor"],
    ["panels", "panel"],
  ];
  moverNames.forEach(([key, label]) => {
    const mover = summary.biggestIpdRevenueMovers?.[key];
    if (!mover) {
      add(`No IPD revenue change was identified for a ${label} in these periods.`);
      return;
    }
    const change = Number(mover.change || 0);
    const netChange = mover.netChangePercent;
    const netShare = netChange === null || netChange === undefined
      ? "net IPD revenue change was zero"
      : `${netChange > 0 ? "+" : netChange < 0 ? "−" : ""}${Math.abs(netChange).toFixed(0)}% of the net IPD change`;
    add(
      `Biggest ${label} mover in IPD revenue: ${mover.name} `
        + `(${change >= 0 ? "+" : "−"}${compactMoney(Math.abs(change))}, ${netShare}).`,
    );
  });

  add(
    `Cash due is ${comparisonText("cashDue")}; credit due is `
      + `${comparisonText("creditDue")} `
      + `(${percentChange(first("creditDue"), last("creditDue"))}); `
      + `the estimated collected share of IPD billing after recorded dues was `
      + `${first("collectionRate").toFixed(1)}% vs ${last("collectionRate").toFixed(1)}%.`,
  );
}

function startDevelopmentReload() {
  let currentVersion = null;
  let initialized = false;
  let checking = false;
  let pollTimer = null;

  const checkForChanges = async () => {
    if (checking) return;
    checking = true;
    try {
      const response = await fetch("/api/dev/version", { cache: "no-store" });
      if (response.status === 404) {
        if (pollTimer !== null) window.clearInterval(pollTimer);
        return;
      }
      if (!response.ok) {
        throw new Error(`Development reload check failed (${response.status}).`);
      }
      const payload = await response.json();
      if (!payload.enabled) return;
      if (!initialized) {
        currentVersion = payload.version;
        initialized = true;
      } else if (payload.version !== currentVersion) {
        window.location.reload();
      }
    } catch (error) {
      console.warn("Could not check for local dashboard changes; retrying.", error);
    } finally {
      checking = false;
    }
  };

  void checkForChanges();
  pollTimer = window.setInterval(checkForChanges, 1000);
}

initialize();
