(() => {
  const state = {
    requestId: 0,
    dateFilterApplied: false,
    data: null,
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
    maximumFractionDigits: 0,
  });
  const formatMoney = (value) => moneyFormat.format(Number(value) || 0);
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

  async function loadData() {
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
    $("#kpiRevenuePerDay").textContent = formatMoney(
      periodDays ? revenue / periodDays : 0,
    );
    $("#kpiServicesPerDay").textContent = averageNumberFormat.format(
      periodDays ? services / periodDays : 0,
    );
    $("#kpiAverage").textContent = formatMoney(kpis.averageRevenuePerPatient);
    $("#kpiAverageService").textContent = formatMoney(kpis.averageRevenuePerService);

    $("#dataRange").textContent = selectedStart && selectedEnd
      ? `${formatDate(selectedStart)} – ${formatDate(selectedEnd)}`
      : "No OPD date range available";
    renderVisibleCharts();
    setStatus(`${formatNumber(data.recordCount)} OPD services in the selected range.`);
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
      item.title = `${label.textContent}: ${formattedValue} (${formattedShare})`;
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
      item.title = `${row.label}: ${formatMoney(value)}`;
      item.setAttribute("aria-label", `${row.label}: ${formatMoney(value)}`);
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

  $("#applyFilters").addEventListener("click", () => {
    state.dateFilterApplied = Boolean($("#startDate").value || $("#endDate").value);
    loadData();
  });
  $("#refreshButton").addEventListener("click", loadData);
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
