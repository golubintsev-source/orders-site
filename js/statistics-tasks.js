import { supabaseClient } from "./config.js";
import { isAdmin } from "./roles.js";
import { fetchAllSupabaseRows } from "./supabase-fetch.js";
import { displayNameByEmail } from "./user-names.js";
import { loadUsersDirectory } from "./users-directory.js";
import { buildTaskUserSummary } from "./statistics-tasks-data.js";

let tasks = [];
let users = [];
let view = "all";
let requestNumber = 0;

function localDate(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function resetRange() {
  const from = new Date();
  from.setDate(from.getDate() - 2);
  document.getElementById("statisticsTasksDateFrom").value = localDate(from);
  document.getElementById("statisticsTasksDateTo").value = localDate(new Date());
}

function readRange() {
  const from = document.getElementById("statisticsTasksDateFrom").value;
  const to = document.getElementById("statisticsTasksDateTo").value;
  if (!from || !to) throw new Error("Укажите обе даты периода.");
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) throw new Error("Проверьте даты периода.");
  end.setDate(end.getDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

function escapeHtml(value) {
  const el = document.createElement("div");
  el.textContent = String(value ?? "");
  return el.innerHTML;
}

function name(email) {
  return displayNameByEmail(email) || "—";
}

function render() {
  const allView = document.getElementById("statisticsTasksAllView");
  const groupedView = document.getElementById("statisticsTasksGroupedView");
  allView.hidden = view !== "all";
  groupedView.hidden = view !== "grouped";
  document.querySelectorAll("[data-task-statistics-view]").forEach((button) => {
    const active = button.dataset.taskStatisticsView === view;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });

  document.querySelector("#statisticsTasksTable tbody").innerHTML = tasks.map((task) => {
    const created = new Date(task.created_at);
    const timestamp = Number.isNaN(created.getTime()) ? "—" : created.toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
    const executors = [...new Set((Array.isArray(task.executor_emails) ? task.executor_emails : []).map((email) => String(email || "").trim().toLowerCase()).filter(Boolean))];
    return `<tr><td>${escapeHtml(timestamp)}</td><td class="statistics-tasks-body">${escapeHtml(task.body || "—")}</td><td>${escapeHtml(name(task.author_login))}</td><td>${escapeHtml(executors.map(name).join(", ") || "—")}</td><td>${task.is_completed === true ? "Выполнена" : "Не выполнена"}</td></tr>`;
  }).join("");

  document.querySelector("#statisticsTasksGroupedTable tbody").innerHTML = buildTaskUserSummary(tasks, users).map((row) =>
    `<tr><td title="${escapeHtml(row.email)}">${escapeHtml(row.name)}</td><td>${row.authored}</td><td>${row.authoredCompleted}</td><td>${row.assigned}</td><td>${row.assignedCompleted}</td></tr>`
  ).join("");
}

export async function loadStatisticsTasks({ refreshDefaultRange = false } = {}) {
  const message = document.getElementById("statisticsTasksMessage");
  if (!isAdmin()) return;
  if (refreshDefaultRange) resetRange();
  let range;
  try {
    range = readRange();
  } catch (error) {
    message.textContent = error.message;
    return;
  }
  const request = ++requestNumber;
  message.textContent = "Загрузка задач…";
  try {
    const [result, directory] = await Promise.all([
      fetchAllSupabaseRows(() => supabaseClient.from("order_tasks")
        .select("id, created_at, body, author_login, executor_emails, is_completed")
        .is("deleted_at", null)
        .gte("created_at", range.start)
        .lt("created_at", range.end)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })),
      loadUsersDirectory(),
    ]);
    if (request !== requestNumber) return;
    if (result.error) throw result.error;
    tasks = result.data || [];
    users = directory;
    render();
    message.textContent = tasks.length ? `Задач за период: ${tasks.length}` : "За выбранный период задач нет.";
  } catch (error) {
    if (request !== requestNumber) return;
    console.error("Не удалось загрузить статистику задач:", error);
    message.textContent = "Не удалось загрузить статистику задач. Проверьте соединение и доступ к данным.";
  }
}

export function initStatisticsTasksSection() {
  document.getElementById("statisticsTasksLoadBtn")?.addEventListener("click", () => { void loadStatisticsTasks(); });
  document.querySelectorAll("[data-task-statistics-view]").forEach((button) => {
    button.addEventListener("click", () => { view = button.dataset.taskStatisticsView; render(); });
  });
}
