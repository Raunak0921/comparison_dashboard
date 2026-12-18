(() => {
  const state = {
    requestId: 0,
    dateFilterApplied: false,
    data: null,
    offlineInitialized: false,
    dimensions: {revenue: "department", services: "doctor"},
  };
  const $ = (selector) => document.querySelector(selector);
  const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
  const averageNumberFormat = new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 1,
  });
  const moneyFormat = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
  const croreMoneyFormat = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  const formatActualMoney = (value) => moneyFormat.format(Number(value) || 0);
  const formatMoney = (value) => {
    const amount = Number(value) || 0;
    if (Math.abs(amount) >= 100000) {
      return `${croreMoneyFormat.format(amount / 10000000)} Cr`;
    }
    return moneyFormat.format(amount);
  };
  const formatNumber = (value) => numberFormat.format(Number(value) || 0);
  const inclusiveDays = (start, end) => {
    if (!start || !end) return 0;
    const startTime = Date.parse(`${start}T00:00:00Z`);
    const endTime = Date.parse(`${end}T00:00:00Z`);
    return Number.isNaN(startTime) || Number.isNaN(endTime) || endTime < startTime
      ? 0
      : Math.floor((endTime - startTime) / 86400000) + 1;
  };
  const formatDate = (value) => {
    const date = new Date(`${value}T00:00:00`);
    return Number.isNaN(date.getTime())
      ? value
      : date.toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });
  };

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (quoted) {
        if (character === '"' && text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else if (character === '"') {
          quoted = false;
        } else {
          field += character;
        }
      } else if (character === '"' && field.length === 0) {
        quoted = true;
      } else if (character === ",") {
        row.push(field);
        field = "";
      } else if (character === "\n" || character === "\r") {
        row.push(field);
        field = "";
        if (row.some((cell) => cell !== "")) rows.push(row);
        row = [];
        if (character === "\r" && text[index + 1] === "\n") index += 1;
      } else {
        field += character;
      }
    }
    row.push(field);
    if (row.some((cell) => cell !== "")) rows.push(row);
    if (!rows.length) return [];

    const headers = rows[0].map((header) => header.replace(/^\uFEFF/, "").trim());
    return rows.slice(1).map((cells) => Object.fromEntries(
      headers.map((header, index) => [header, cells[index] || ""]),
    ));
  }

  function csvDate(value) {
    const text = String(value || "").trim();
    const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (iso) return validatedCsvDate(iso[1], iso[2], iso[3]);
    const dayFirst = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (!dayFirst) return "";
    return validatedCsvDate(dayFirst[3], dayFirst[2], dayFirst[1]);
  }

  function validatedCsvDate(yearText, monthText, dayText) {
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    if (!year || month < 1 || month > 12 || day < 1 || day > 31) return "";
    const parsed = new Date(0);
    parsed.setUTCHours(0, 0, 0, 0);
    parsed.setUTCFullYear(year, month - 1, day);
    if (
      parsed.getUTCFullYear() !== year
      || parsed.getUTCMonth() !== month - 1
      || parsed.getUTCDate() !== day
    ) return "";
    return [
      String(year).padStart(4, "0"),
      String(month).padStart(2, "0"),
      String(day).padStart(2, "0"),
    ].join("-");
  }

  function csvNumber(value) {
    const number = Number(String(value || "").replace(/,/g, "").trim());
    return Number.isFinite(number) ? number : 0;
  }

  async function fetchOfflineRecords(hospitals) {
    const exports = await Promise.all(hospitals.map(async (hospital) => {
      const query = new URLSearchParams({hospital});
      const response = await fetch(`/api/export.csv?${query.toString()}`, {
        cache: "no-store",
      });
      if (
        !response.ok
        || !(response.headers.get("content-type") || "").includes("text/csv")
      ) {
        throw new Error(
          `Could not load OPD filter data for ${hospital}. Check your login and restart the dashboard app.`,
        );
      }
      return [hospital, parseCsv(await response.text())];
    }));

    const patientTokens = new Map();
    const records = [];
    exports.forEach(([hospital, rows]) => {
      rows.forEach((row) => {
        const type = String(row.Type || "").trim().toLowerCase();
        if (!["opd", "service", "emergency", "daycare"].includes(type)) return;
        const date = csvDate(row["Service Date"]) || csvDate(row.DOA);
        const typeLabel = type === "opd"
          ? "OPD" : `${type[0].toUpperCase()}${type.slice(1)}`;
        const uhid = String(row.UHID || "").trim();
        const patientKey = `${hospital}\u0000${uhid}`;
        if (uhid && !patientTokens.has(patientKey)) {
          patientTokens.set(
            patientKey,
            globalThis.crypto?.randomUUID?.()
              || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
          );
        }
        records.push({
          date,
          hospital,
          amount: csvNumber(row["Service Final Amount"]),
          type: typeLabel,
          serviceType: String(row["Service Type"] || "").trim(),
          serviceName: String(row["Service Name"] || "").trim(),
          doctor: String(row["Doctor Name"] || "").trim(),
          department: String(row["Dept. Name"] || "").trim(),
          panel: String(row["Panel Name"] || "").trim(),
          patientId: uhid ? patientTokens.get(patientKey) : null,
        });
      });
    });
    return records;
  }

  async function loadData() {
    const offlineSnapshot = window.__OPD_SERVICES_OFFLINE__;
    if (offlineSnapshot) {
      const offlineRecords = Array.isArray(offlineSnapshot.offlineRecords)
        ? offlineSnapshot.offlineRecords
        : offlineSnapshot.data.offlineRecords;
      const hasOfflineRecords = Array.isArray(offlineRecords)
        && (offlineRecords.length > 0 || !offlineSnapshot.data.hasData);
      if (!hasOfflineRecords) {
        if (!state.offlineInitialized) {
          populateHospitals(
            offlineSnapshot.data.hospitals || [],
            offlineSnapshot.hospital || offlineSnapshot.data.hospital,
          );
          $("#hospitalFilter").value = offlineSnapshot.hospital
            || offlineSnapshot.data.hospital
            || "All Hospitals";
          $("#startDate").value = offlineSnapshot.startDate
            || offlineSnapshot.data.dateRange?.start
            || "";
          $("#endDate").value = offlineSnapshot.endDate
            || offlineSnapshot.data.dateRange?.end
            || "";
          state.dateFilterApplied = Boolean(
            offlineSnapshot.startDate && offlineSnapshot.endDate,
          );
          [
            "#hospitalFilter",
            "#startDate",
            "#endDate",
            "#applyFilters",
            "#refreshButton",
            "#downloadDashboardButton",
          ].forEach((selector) => {
            const control = $(selector);
            if (control) control.disabled = true;
          });
          state.offlineInitialized = true;
        }
        state.data = offlineSnapshot.data;
        updateDateControls(state.data.dateRange);
        renderDashboard(state.data);
        setStatus(state.data.hasData
          ? "This offline copy is missing filter data. Restart the dashboard app and download a fresh copy to use filters."
          : "No saved OPD service data was included in this download.");
        return;
      }

      if (!state.offlineInitialized) {
        populateHospitals(
          offlineSnapshot.data.hospitals || [],
          offlineSnapshot.hospital || "All Hospitals",
        );
        $("#hospitalFilter").value = offlineSnapshot.hospital || "All Hospitals";
        $("#startDate").value = offlineSnapshot.startDate || "";
        $("#endDate").value = offlineSnapshot.endDate || "";
        state.dateFilterApplied = Boolean(
          offlineSnapshot.startDate && offlineSnapshot.endDate,
        );
        $("#refreshButton").disabled = true;
        $("#downloadDashboardButton").disabled = true;
        state.offlineInitialized = true;
      }

      const hospital = $("#hospitalFilter").value || "All Hospitals";
      const range = offlineDateRange(offlineRecords || [], hospital);
      updateDateControls(range);
      if (state.dateFilterApplied) {
        const startDate = $("#startDate").value;
        const endDate = $("#endDate").value;
        if (!startDate || !endDate) {
          setStatus("Choose both a start and end date.", true);
          return;
        }
        if (endDate < startDate) {
          setStatus("The end date must be on or after the start date.", true);
          return;
        }
        if (!range.start || startDate < range.start || endDate > range.end) {
          setStatus(
            `Choose dates within the available OPD data range (${range.start || "unavailable"} to ${range.end || "unavailable"}).`,
            true,
          );
          return;
        }
      }

      state.data = buildOfflineData(
        offlineRecords || [],
        offlineSnapshot.data.hospitals || [],
        hospital,
        state.dateFilterApplied ? $("#startDate").value : null,
        state.dateFilterApplied ? $("#endDate").value : null,
        range,
      );
      renderDashboard(state.data);
      setStatus(
        `Offline dashboard snapshot. ${formatNumber(state.data.recordCount)} OPD, emergency and daycare services in the selected range.`,
      );
      return;
    }

    const requestId = ++state.requestId;
    const query = new URLSearchParams({
      hospital: $("#hospitalFilter").value || "All Hospitals",
    });
    const startDate = $("#startDate").value;
    const endDate = $("#endDate").value;
    if (state.dateFilterApplied) {
      if (!startDate || !endDate) {
        setStatus("Choose both a start and end date.", true);
        return;
      }
      query.set("startDate", startDate);
      query.set("endDate", endDate);
    }

    $("#applyFilters").disabled = true;
    $("#refreshButton").disabled = true;
    setStatus("Loading OPD data…");
    try {
      const response = await fetch(`/api/opd-services?${query.toString()}`, {
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load OPD data.");
      if (requestId !== state.requestId) return;
      state.data = data;
      populateHospitals(data.hospitals || [], data.hospital);
      updateDateControls(data.dateRange);
      renderDashboard(data);
    } catch (error) {
      if (requestId === state.requestId) {
        setStatus(error.message, true);
      }
    } finally {
      if (requestId === state.requestId) {
        $("#applyFilters").disabled = false;
        $("#refreshButton").disabled = false;
      }
    }
  }

  function populateHospitals(hospitals, selected) {
    const select = $("#hospitalFilter");
    const current = selected || select.value || "All Hospitals";
    select.replaceChildren(new Option("All Hospitals", "All Hospitals"));
    hospitals.forEach((hospital) => select.add(new Option(hospital, hospital)));
    select.value = [...select.options].some((option) => option.value === current)
      ? current
      : "All Hospitals";
  }

  function updateDateControls(dataRange) {
    if (!dataRange) return;
    const start = $("#startDate");
    const end = $("#endDate");
    start.min = dataRange.start || "";
    start.max = dataRange.end || "";
    end.min = dataRange.start || "";
    end.max = dataRange.end || "";
    if (!state.dateFilterApplied) {
      start.value = dataRange.start || "";
      end.value = dataRange.end || "";
    } else {
      if (start.value && (start.value < start.min || start.value > start.max)) {
        start.value = dataRange.start || "";
      }
      if (end.value && (end.value < end.min || end.value > end.max)) {
        end.value = dataRange.end || "";
      }
    }
  }

  function offlineDateRange(records, hospital) {
    const latestAllowedDate = new Date();
    latestAllowedDate.setHours(0, 0, 0, 0);
    latestAllowedDate.setDate(latestAllowedDate.getDate() + 366);
    const latestAllowed = [
      latestAllowedDate.getFullYear(),
      String(latestAllowedDate.getMonth() + 1).padStart(2, "0"),
      String(latestAllowedDate.getDate()).padStart(2, "0"),
    ].join("-");
    const dates = records
      .filter((record) => hospital === "All Hospitals" || record.hospital === hospital)
      .map((record) => record.date)
      .filter((date) => date && date.slice(0, 4) >= "2000" && date <= latestAllowed)
      .sort();
    return {
      start: dates[0] || null,
      end: dates[dates.length - 1] || null,
    };
  }

  function buildOfflineData(records, hospitals, hospital, startDate, endDate, dateRange) {
    const hospitalRecords = records.filter(
      (record) => hospital === "All Hospitals" || record.hospital === hospital,
    );
    const filtered = hospitalRecords.filter(
      (record) => (!startDate || record.date >= startDate)
        && (!endDate || record.date <= endDate),
    );
    const periodDays = inclusiveDays(startDate, endDate)
      || inclusiveDays(dateRange.start, dateRange.end);
    const revenue = filtered.reduce(
      (sum, record) => sum + (Number(record.amount) || 0),
      0,
    );
    const patients = new Set(
      filtered.map((record) => record.patientId).filter(Boolean),
    );

    function grouped(field, withServiceCount = false) {
      const groups = new Map();
      filtered.forEach((record) => {
        const label = record[field] || "Unknown / Not Assigned";
        const group = groups.get(label) || {label, revenue: 0, services: 0};
        group.revenue += Number(record.amount) || 0;
        group.services += 1;
        groups.set(label, group);
      });
      return [...groups.values()]
        .sort((left, right) => right.revenue - left.revenue)
        .map((row) => withServiceCount
          ? row
          : {label: row.label, value: row.revenue});
    }

    const monthly = new Map();
    filtered.forEach((record) => {
      if (!record.date) return;
      const month = record.date.slice(0, 7);
      monthly.set(month, (monthly.get(month) || 0) + (Number(record.amount) || 0));
    });

    return {
      hasData: hospitalRecords.length > 0,
      hospital,
      hospitals,
      dateRange,
      recordCount: filtered.length,
      kpis: {
        opdRevenue: revenue,
        revenuePerDay: periodDays ? revenue / periodDays : 0,
        servicesPerDay: periodDays ? filtered.length / periodDays : 0,
        uniquePatients: patients.size,
        serviceCount: filtered.length,
        averageRevenuePerPatient: patients.size ? revenue / patients.size : 0,
        averageRevenuePerService: filtered.length ? revenue / filtered.length : 0,
      },
      charts: {
        monthlyRevenue: [...monthly.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([label, value]) => ({label, value})),
        reportTypes: grouped("type"),
        serviceTypes: grouped("serviceType"),
        services: grouped("serviceName"),
        byDoctor: grouped("doctor", true),
        byDepartment: grouped("department", true),
        byPanel: grouped("panel", true),
      },
    };
  }

  function renderDashboard(data) {
    $("#emptyState").hidden = data.hasData;
    document.querySelectorAll(".kpi-grid, .chart-grid")
      .forEach((section) => { section.hidden = !data.hasData; });
    if (!data.hasData) {
      setStatus("No OPD service records were found for this hospital.");
      $("#dataRange").textContent = "No OPD date range available";
      return;
    }

    const range = data.dateRange || {};
    const selectedStart = $("#startDate").value || range.start;
    const selectedEnd = $("#endDate").value || range.end;
    const periodDays = inclusiveDays(selectedStart, selectedEnd);
    const kpis = data.kpis || {};
    const revenue = Number(kpis.opdRevenue) || 0;
    const services = Number(kpis.serviceCount) || Number(data.recordCount) || 0;
    $("#kpiRevenue").textContent = formatMoney(revenue);
    $("#kpiRevenue").title = `Actual value: ${formatActualMoney(revenue)}`;
    $("#kpiRevenuePerDay").textContent = formatMoney(
      periodDays ? revenue / periodDays : 0,
    );
    $("#kpiRevenuePerDay").title = `Actual value: ${
      formatActualMoney(periodDays ? revenue / periodDays : 0)
    }`;
    $("#kpiServicesPerDay").textContent = averageNumberFormat.format(
      periodDays ? services / periodDays : 0,
    );
    $("#kpiAverage").textContent = formatMoney(kpis.averageRevenuePerPatient);
    $("#kpiAverage").title = `Actual value: ${
      formatActualMoney(kpis.averageRevenuePerPatient)
    }`;
    $("#kpiAverageService").textContent = formatMoney(kpis.averageRevenuePerService);
    $("#kpiAverageService").title = `Actual value: ${
      formatActualMoney(kpis.averageRevenuePerService)
    }`;

    $("#dataRange").textContent = selectedStart && selectedEnd
      ? `${formatDate(selectedStart)} – ${formatDate(selectedEnd)}`
      : "No OPD date range available";
    renderVisibleCharts();
    setStatus(`${formatNumber(data.recordCount)} OPD, emergency and daycare services in the selected range.`);
  }

  function chartConfiguration(chartId) {
    const charts = state.data?.charts || {};
    if (chartId === "groupRevenue" || chartId === "groupServices") {
      const dimensionSet = chartId === "groupRevenue" ? "revenue" : "services";
      const dimension = state.dimensions[dimensionSet];
      const chartKey = {
        doctor: "byDoctor",
        department: "byDepartment",
        panel: "byPanel",
      }[dimension];
      const dimensionLabel = {
        doctor: "doctor",
        department: "department",
        panel: "panel",
      }[dimension];
      const measure = dimensionSet === "revenue" ? "revenue" : "services";
      return {
        title: `${dimensionSet === "revenue" ? "Revenue" : "Number of services"} by ${dimensionLabel}`,
        rows: charts[chartKey] || [],
        valueKey: measure,
        kind: dimensionSet === "revenue" ? "money" : "number",
      };
    }

    const definitions = {
      serviceTypes: {
        title: "Revenue by service type",
        rows: charts.serviceTypes || [],
        valueKey: "value",
        kind: "money",
      },
      services: {
        title: "Revenue by service",
        rows: charts.services || [],
        valueKey: "value",
        kind: "money",
      },
    };
    return definitions[chartId];
  }

  function renderVisibleCharts() {
    [
      ["serviceTypes", "#serviceTypesChart"],
      ["services", "#servicesChart"],
      ["groupRevenue", "#groupRevenueChart"],
      ["groupServices", "#groupServicesChart"],
    ].forEach(([chartId, selector]) => renderChart($(selector), chartId, false));

    $("#revenueChartTitle").textContent = chartConfiguration("groupRevenue").title;
    $("#serviceCountChartTitle").textContent = chartConfiguration("groupServices").title;
  }

  function renderChart(container, chartId, fullView) {
    const chart = chartConfiguration(chartId);
    if (!chart) return;
    container.replaceChildren();
    if (!chart.rows.length) {
      const empty = document.createElement("p");
      empty.className = "chart-empty";
      empty.textContent = "No data available for this range.";
      container.append(empty);
      renderChartTotal(container, 0, chart.kind);
      return;
    }

    if (chart.type === "monthly") {
      renderMonthlyChart(container, chart.rows, fullView);
      return;
    }
    renderBars(container, chart.rows, chart.valueKey, chart.kind, fullView);
  }

  function renderBars(container, rows, valueKey, kind, fullView) {
    const sortedRows = rows.slice().sort(
      (left, right) => (Number(right[valueKey]) || 0) - (Number(left[valueKey]) || 0),
    );
    const visibleRows = fullView ? sortedRows : sortedRows.slice(0, 7);
    const maximum = Math.max(
      ...visibleRows.map((row) => Number(row[valueKey]) || 0),
      0,
    );
    const total = rows.reduce(
      (sum, row) => sum + (Number(row[valueKey]) || 0),
      0,
    );
    const list = document.createElement("ol");
    list.className = "bar-list";
    visibleRows.forEach((row) => {
      const value = Number(row[valueKey]) || 0;
      const share = total > 0 ? value / total * 100 : 0;
      const item = document.createElement("li");
      item.className = "bar-row";
      const label = document.createElement("span");
      label.className = "bar-label";
      label.textContent = row.label || "Unknown";
      const track = document.createElement("div");
      track.className = "bar-track";
      const formattedValue = kind === "money" ? formatMoney(value) : formatNumber(value);
      const formattedShare = `${share.toFixed(1)}%`;
      const actualValue = kind === "money" ? formatActualMoney(value) : formattedValue;
      item.title = `${label.textContent}: ${actualValue} (${formattedShare})`;
      track.setAttribute("role", "img");
      track.setAttribute("aria-label", item.title);
      const fill = document.createElement("span");
      fill.className = "bar-fill";
      fill.style.width = `${maximum > 0 ? Math.max(2, value / maximum * 100) : 0}%`;
      track.append(fill);
      const data = document.createElement("span");
      data.className = "bar-data";
      const amount = document.createElement("strong");
      amount.className = "bar-value";
      amount.textContent = formattedValue;
      const percentage = document.createElement("strong");
      percentage.className = "bar-share";
      percentage.textContent = formattedShare;
      data.append(amount, percentage);
      item.append(label, track, data);
      list.append(item);
    });
    container.append(list);
    const visibleTotal = visibleRows.reduce(
      (sum, row) => sum + (Number(row[valueKey]) || 0),
      0,
    );
    renderChartTotal(container, visibleTotal, kind);
  }

  function renderChartTotal(container, value, kind) {
    const total = document.createElement("p");
    total.className = "chart-total";
    total.textContent = kind === "money"
      ? `Total: ${formatMoney(value)}`
      : `Total: ${formatNumber(value)} services`;
    if (kind === "money") {
      total.title = `Actual total: ${formatActualMoney(value)}`;
    }
    container.append(total);
  }

  function renderMonthlyChart(container, rows, fullView) {
    container.classList.add("monthly-chart");
    container.classList.toggle("monthly-chart-full", fullView);
    const maximum = Math.max(...rows.map((row) => Number(row.value) || 0), 0);
    const chart = document.createElement("div");
    chart.className = "monthly-bars";
    rows.forEach((row) => {
      const value = Number(row.value) || 0;
      const [year, month] = row.label.split("-").map(Number);
      const item = document.createElement("div");
      item.className = "monthly-bar-item";
      const actualValue = formatActualMoney(value);
      item.title = `${row.label}: ${actualValue}`;
      item.setAttribute("aria-label", `${row.label}: ${actualValue}`);
      if (fullView) {
        const amount = document.createElement("strong");
        amount.className = "monthly-bar-value";
        amount.textContent = formatMoney(value);
        item.append(amount);
      }
      const track = document.createElement("span");
      track.className = "monthly-bar-track";
      const fill = document.createElement("span");
      fill.className = "monthly-bar-fill";
      fill.style.height = `${maximum > 0 ? Math.max(2, value / maximum * 100) : 0}%`;
      track.append(fill);
      const label = document.createElement("strong");
      label.textContent = new Intl.DateTimeFormat("en", {month: "short"})
        .format(new Date(year, month - 1, 1));
      item.append(track, label);
      chart.append(item);
    });
    container.append(chart);
  }

  function setStatus(message, isError = false) {
    const status = $("#statusMessage");
    status.textContent = message;
    status.classList.toggle("is-error", isError);
  }

  async function downloadDashboard() {
    const button = $("#downloadDashboardButton");
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "Preparing…";
    setStatus("Preparing the offline dashboard…");
    try {
      const selectedHospital = $("#hospitalFilter").value || "All Hospitals";
      let selectedStartDate = null;
      let selectedEndDate = null;
      if (state.dateFilterApplied) {
        selectedStartDate = $("#startDate").value;
        selectedEndDate = $("#endDate").value;
        if (!selectedStartDate || !selectedEndDate) {
          throw new Error("Choose both a start and end date before downloading.");
        }
      }
      const query = new URLSearchParams({
        hospital: "All Hospitals",
      });

      const [dataResponse, pageResponse, styleResponse, appResponse, logoResponse] =
        await Promise.all([
          fetch(`/api/opd-services?${query.toString()}`, {cache: "no-store"}),
          fetch("/opd-services/", {cache: "no-store"}),
          fetch("/opd-services/styles.css", {cache: "no-store"}),
          fetch("/opd-services/app.js", {cache: "no-store"}),
          fetch("/assets/vedansh-logo.png", {cache: "no-store"}),
        ]);
      if (!dataResponse.ok) {
        const error = await dataResponse.json();
        throw new Error(error.error || `Download failed (${dataResponse.status}).`);
      }
      for (const [response, label] of [
        [pageResponse, "dashboard page"],
        [styleResponse, "dashboard styles"],
        [appResponse, "dashboard scripts"],
        [logoResponse, "dashboard logo"],
      ]) {
        if (!response.ok) {
          throw new Error(`Could not load the ${label} for download.`);
        }
      }
      const [data, pageTemplate, stylesheet, appScript, logoBlob] =
        await Promise.all([
          dataResponse.json(),
          pageResponse.text(),
          styleResponse.text(),
          appResponse.text(),
          logoResponse.blob(),
        ]);
      if (data.hasData) {
        data.offlineRecords = await fetchOfflineRecords(data.hospitals || []);
        if (!data.offlineRecords.length) {
          throw new Error(
            "No OPD rows were available to build offline hospital and date filters.",
          );
        }
      }
      if (
        !pageTemplate.includes('href="/opd-services/styles.css"')
        || !pageTemplate.includes('src="/opd-services/app.js')
        || !pageTemplate.includes('src="/assets/vedansh-logo.png"')
      ) {
        throw new Error("The OPD dashboard template is incomplete.");
      }
      const logoDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => resolve(reader.result));
        reader.addEventListener("error", () => reject(
          reader.error || new Error("The dashboard logo could not be prepared."),
        ));
        reader.readAsDataURL(logoBlob);
      });
      const snapshotJson = JSON.stringify({
        data,
        hospital: selectedHospital,
        startDate: selectedStartDate,
        endDate: selectedEndDate,
      }).replace(/</g, "\\u003c");
      const standaloneScript = appScript.replace(/<\/script/gi, "<\\/script");
      const standaloneHtml = pageTemplate
        .replace(
          '<link rel="stylesheet" href="/opd-services/styles.css">',
          `<style>\n${stylesheet}\n</style>`,
        )
        .replace(
          /<script src="\/opd-services\/app\.js(?:\?[^"]*)?" defer><\/script>/,
          "",
        )
        .replace(
          'src="/assets/vedansh-logo.png"',
          `src="${logoDataUrl}"`,
        )
        .replace(
          "</body>",
          `<script>window.__OPD_SERVICES_OFFLINE__=${snapshotJson};</script>\n`
            + `<script>\n${standaloneScript}\n</script>\n</body>`,
        );
      const blob = new Blob([standaloneHtml], {type: "text/html"});
      const link = document.createElement("a");
      const objectUrl = URL.createObjectURL(blob);
      link.href = objectUrl;
      link.download = "Vedansh_Medicare_OPD_Services_Dashboard.html";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      setStatus("Offline dashboard downloaded.");
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = "Download";
    }
  }

  $("#applyFilters").addEventListener("click", () => {
    state.dateFilterApplied = Boolean($("#startDate").value || $("#endDate").value);
    loadData();
  });
  $("#refreshButton").addEventListener("click", loadData);
  $("#downloadDashboardButton").addEventListener("click", downloadDashboard);
  ["#startDate", "#endDate"].forEach((selector) => {
    $(selector).addEventListener("change", () => {
      state.dateFilterApplied = Boolean($("#startDate").value || $("#endDate").value);
    });
  });
  $("#hospitalFilter").addEventListener("change", () => {
    $("#startDate").value = "";
    $("#endDate").value = "";
    state.dateFilterApplied = false;
    loadData();
  });
  document.querySelectorAll("[data-dimension-set]").forEach((button) => {
    button.addEventListener("click", () => {
      const dimensionSet = button.dataset.dimensionSet;
      state.dimensions[dimensionSet] = button.dataset.dimension;
      document.querySelectorAll(
        `[data-dimension-set="${dimensionSet}"]`,
      ).forEach((tab) => {
        tab.setAttribute(
          "aria-pressed",
          String(tab.dataset.dimension === button.dataset.dimension),
        );
      });
      renderVisibleCharts();
    });
  });
  document.querySelectorAll("[data-full-chart]").forEach((button) => {
    button.addEventListener("click", () => {
      const chartId = button.dataset.fullChart;
      const chart = chartConfiguration(chartId);
      $("#fullChartTitle").textContent = chart.title;
      renderChart($("#fullChart"), chartId, true);
      $("#chartDialog").showModal();
    });
  });
  $("#closeChartDialog").addEventListener("click", () => $("#chartDialog").close());
  loadData();
})();
