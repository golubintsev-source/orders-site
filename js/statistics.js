import { supabaseClient } from "./config.js";
import { formatTaskDateRu } from "./format.js";
import { isAdmin } from "./roles.js";
import { fetchAllSupabaseRows } from "./supabase-fetch.js";
import { BALANCE_SNAPSHOT_PATH } from "./app-routes.js";
import { buildStatisticsMatrix, STATISTICS_MATRIX_USERS } from "./statistics-matrix.js";
import { displayNameByEmail } from "./user-names.js";

let statisticsRows = [];
let statisticsViewMode = "all";

function pad2(n) {
  return String(n).padStart(2, "0");
}

function toDatetimeLocalValue(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function defaultStatisticsDatetimeFrom() {
  // Последние 3 календарных дня, чтобы визиты не «пропадали» при просмотре логов.
  const d = new Date();
  d.setDate(d.getDate() - 2);
  d.setHours(0, 0, 0, 0);
  return toDatetimeLocalValue(d);
}

function defaultStatisticsDatetimeTo() {
  return toDatetimeLocalValue(new Date());
}

/** Обновить период «последние 3 дня» перед загрузкой (поле «по» = сейчас). */
export function refreshStatisticsDefaultRange() {
  const fromEl = document.getElementById("statisticsDatetimeFrom");
  const toEl = document.getElementById("statisticsDatetimeTo");
  if (fromEl) fromEl.value = defaultStatisticsDatetimeFrom();
  if (toEl) toEl.value = defaultStatisticsDatetimeTo();
}

function datetimeLocalToIso(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function readStatisticsRangeFromInputs() {
  const fromEl = document.getElementById("statisticsDatetimeFrom");
  const toEl = document.getElementById("statisticsDatetimeTo");
  let fromLocal = (fromEl?.value || "").trim();
  let toLocal = (toEl?.value || "").trim();
  if (!fromLocal) fromLocal = defaultStatisticsDatetimeFrom();
  if (!toLocal) toLocal = defaultStatisticsDatetimeTo();
  if (fromEl && !fromEl.value) fromEl.value = fromLocal;
  if (toEl && !toEl.value) toEl.value = toLocal;

  const fromMs = new Date(fromLocal).getTime();
  const toMs = new Date(toLocal).getTime();
  if (!Number.isNaN(fromMs) && !Number.isNaN(toMs) && fromMs > toMs) {
    const s = fromLocal;
    fromLocal = toLocal;
    toLocal = s;
    if (fromEl) fromEl.value = fromLocal;
    if (toEl) toEl.value = toLocal;
  }

  return {
    fromIso: datetimeLocalToIso(fromLocal),
    toIso: datetimeLocalToIso(toLocal),
  };
}

function escapeHtml(s) {
  if (s == null) return "";
  const div = document.createElement("div");
  div.textContent = String(s);
  return div.innerHTML;
}

function formatVpn(v) {
  if (v === true) return "Да";
  if (v === false) return "Нет";
  return "—";
}

function formatWorkMode(mode) {
  if (mode === "offline") return "offline";
  if (mode === "online") return "online";
  return "—";
}

function formatDevice(row) {
  const parts = [];
  if (row.device_type) parts.push(row.device_type);
  if (row.device_name) parts.push(row.device_name);
  return parts.join(", ") || "—";
}

function formatOs(row) {
  const parts = [];
  if (row.os_name) parts.push(row.os_name);
  if (row.os_version) parts.push(row.os_version);
  return parts.join(" ") || "—";
}

function applyStatisticsFilter() {
  const input = document.getElementById("statisticsSearchInput");
  const tbody = document.querySelector("#statisticsTable tbody");
  if (!tbody) return;
  const q = (input?.value ?? "").trim().toLowerCase();
  const rows = tbody.querySelectorAll("tr.statistics-row");
  for (const tr of rows) {
    if (!q) {
      tr.hidden = false;
      continue;
    }
    const haystack = (tr.textContent ?? "").toLowerCase();
    tr.hidden = !haystack.includes(q);
  }
}

function paintStatisticsTable(rows) {
  const tbody = document.querySelector("#statisticsTable tbody");
  const msg = document.getElementById("statisticsMessage");
  if (!tbody) return;

  tbody.innerHTML = "";
  if (!rows.length) {
    if (msg) msg.textContent = "";
    return;
  }

  for (const row of rows) {
    const tr = document.createElement("tr");
    tr.className = "statistics-row";
    const displayPath = row.page_path === "/" || row.page_path === "/all" ? "/orders" : row.page_path;
    const pageLabel = row.page_title ? `${displayPath} (${row.page_title})` : displayPath;
    const userName = displayNameByEmail(row.user_email) || "—";
    tr.innerHTML = `
      <td>${escapeHtml(formatTaskDateRu(row.created_at))}</td>
      <td title="${escapeHtml(userName)}">${escapeHtml(userName)}</td>
      <td class="statistics-page-cell" title="${escapeHtml(pageLabel || "")}">${escapeHtml(displayPath || "—")}</td>
      <td>${escapeHtml(formatDevice(row))}</td>
      <td>${escapeHtml(formatOs(row))}</td>
      <td>${escapeHtml(row.city || "—")}</td>
      <td>${escapeHtml(row.country || "—")}</td>
      <td>${escapeHtml(formatVpn(row.vpn_detected))}</td>
      <td>${escapeHtml(formatWorkMode(row.work_mode))}</td>
      <td>${row.response_time_ms != null ? escapeHtml(String(row.response_time_ms)) : "—"}</td>
    `;
    tbody.appendChild(tr);
  }

  if (msg) msg.textContent = `Зафиксированных посещений: ${rows.length} · повторные открытия раздела в течение 5 минут не записываются`;
  applyStatisticsFilter();
}

function paintStatisticsMatrix(rows) {
  const tbody = document.querySelector("#statisticsMatrixTable tbody");
  if (!tbody) return;

  const headerRow = document.querySelector("#statisticsMatrixTable thead tr");
  if (headerRow && ![...headerRow.children].some((cell) => cell.textContent.trim() === "Анатолий")) {
    const th = document.createElement("th");
    th.textContent = "Анатолий";
    const vovaHeader = [...headerRow.children].find((cell) => cell.textContent.trim() === "Вова");
    headerRow.insertBefore(th, vovaHeader || null);
  }

  const matrixRows = buildStatisticsMatrix(rows);
  tbody.innerHTML = "";
  for (const matrixRow of matrixRows) {
    const tr = document.createElement("tr");
    const pageCell = document.createElement("td");
    pageCell.className = "statistics-matrix-page-cell";
    pageCell.textContent = matrixRow.page;
    tr.appendChild(pageCell);

    for (const user of STATISTICS_MATRIX_USERS) {
      const td = document.createElement("td");
      td.className = "statistics-matrix-count-cell";
      td.textContent = String(matrixRow.counts[user] || 0);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }

  return matrixRows.length;
}

function renderStatisticsView() {
  const allView = document.getElementById("statisticsAllView");
  const groupedView = document.getElementById("statisticsGroupedView");
  const searchToolbar = document.getElementById("statisticsSearchToolbar");
  const msg = document.getElementById("statisticsMessage");
  const grouped = statisticsViewMode === "grouped";

  if (allView) allView.hidden = grouped;
  if (groupedView) groupedView.hidden = !grouped;
  if (searchToolbar) searchToolbar.hidden = grouped;

  if (grouped) {
    const pageCount = paintStatisticsMatrix(statisticsRows) || 0;
    if (msg) msg.textContent = statisticsRows.length ? `Зафиксированных посещений: ${statisticsRows.length} · страниц: ${pageCount} · повторные открытия раздела в течение 5 минут не записываются` : "";
  } else {
    paintStatisticsTable(statisticsRows);
  }
}

function setStatisticsView(mode) {
  statisticsViewMode = mode === "grouped" ? "grouped" : "all";
  for (const button of document.querySelectorAll("[data-statistics-view]")) {
    const active = button.dataset.statisticsView === statisticsViewMode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  renderStatisticsView();
}

import { beginReadScope } from "./read-requests.js";
export async function loadStatistics(opts = {}) {
  const scope = beginReadScope("statistics");
  if (!isAdmin()) return;

  const tbody = document.querySelector("#statisticsTable tbody");
  const matrixBody = document.querySelector("#statisticsMatrixTable tbody");
  const msg = document.getElementById("statisticsMessage");
  if (!tbody) return;

  if (opts.refreshDefaultRange) {
    refreshStatisticsDefaultRange();
  }

  const { fromIso, toIso } = readStatisticsRangeFromInputs();
  if (!fromIso || !toIso) {
    if (msg) msg.textContent = "Укажите корректный период.";
    return;
  }

  tbody.innerHTML = `<tr><td colspan="10" class="statistics-loading-cell">Загрузка…</td></tr>`;
  if (matrixBody) matrixBody.innerHTML = `<tr><td colspan="8" class="statistics-loading-cell">Загрузка…</td></tr>`;
  if (msg) msg.textContent = "";

  const { data, error } = await fetchAllSupabaseRows(() =>
    supabaseClient
      .from("site_access_logs")
      .select(
        "id, created_at, user_email, page_path, page_title, device_type, device_name, os_name, os_version, city, country, vpn_detected, work_mode, response_time_ms",
      )
      .not("page_path", "like", `${BALANCE_SNAPSHOT_PATH}%`)
      .gte("created_at", fromIso)
      .lte("created_at", toIso)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false }),
    { signal: scope.signal },
  );

  if (!scope.current()) return;
  if (error) {
    console.error("Ошибка загрузки статистики:", error);
    tbody.innerHTML = "";
    if (matrixBody) matrixBody.innerHTML = "";
    const hint = error?.message ? ` ${error.message}` : "";
    if (msg) {
      msg.textContent = `Не удалось загрузить данные.${hint} Проверьте, что выполнен SQL из supabase_site_access_logs.sql (таблица, GRANT, RLS).`;
    }
    return;
  }

  statisticsRows = data || [];
  renderStatisticsView();
  if (!data?.length && msg) {
    msg.textContent =
      "За выбранный период записей нет. Переходы по разделам записываются не чаще раза в 5 минут на страницу; просмотры заказов, входы и звонки записываются отдельно. Обновите период или нажмите «Показать».";
  }
}

export function initStatisticsSection() {
  if (!isAdmin()) return;

  const fromEl = document.getElementById("statisticsDatetimeFrom");
  const toEl = document.getElementById("statisticsDatetimeTo");
  if (fromEl && !fromEl.value) fromEl.value = defaultStatisticsDatetimeFrom();
  if (toEl && !toEl.value) toEl.value = defaultStatisticsDatetimeTo();

  const btn = document.getElementById("statisticsLoadBtn");
  const searchInput = document.getElementById("statisticsSearchInput");
  const viewButtons = document.querySelectorAll("[data-statistics-view]");
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      void loadStatistics();
    });
  }
  if (searchInput && !searchInput.dataset.bound) {
    searchInput.dataset.bound = "1";
    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyStatisticsFilter();
      }
    });
  }
  for (const viewButton of viewButtons) {
    if (viewButton.dataset.bound) continue;
    viewButton.dataset.bound = "1";
    viewButton.addEventListener("click", () => setStatisticsView(viewButton.dataset.statisticsView));
  }
  setStatisticsView(statisticsViewMode);
}
