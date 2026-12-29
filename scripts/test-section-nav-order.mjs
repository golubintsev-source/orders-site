import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("section dropdown follows the requested order and labels", async () => {
  const [html, historyHtml, nav, boot, style] = await Promise.all([
    readFile(new URL("../index.html", import.meta.url), "utf8"),
    readFile(new URL("../history.html", import.meta.url), "utf8"),
    readFile(new URL("../js/section-nav.js", import.meta.url), "utf8"),
    readFile(new URL("../js/boot-route.js", import.meta.url), "utf8"),
    readFile(new URL("../style.css", import.meta.url), "utf8"),
  ]);
  const panel = html.match(/<div class="section-nav-dropdown-panel" id="sectionNavDropdownPanel"[\s\S]*?<div class="section-nav-dropdown-footer">/)?.[0] || "";
  const actual = [...panel.matchAll(/data-section="([^"]+)"/g)].map((match) => match[1]);
  const expected = [
    "all", "new", "calculations", "all-salaries", "excess", "debts", "manager-salary", "route-sheet", "contractor-checks", "contract-analysis", "edit-photo", "balance",
    "changes-all", "statistics-balance", "statistics", "statistics-tasks", "speed-test", "voice", "settings",
  ];

  assert.deepEqual(actual, expected);
  assert.match(panel, /id="aiServicesNavToggle"[\s\S]*?>ИИ сервисы<\/span>[\s\S]*?id="aiServicesNavItems"[\s\S]*?data-section="contractor-checks"[\s\S]*?data-section="contract-analysis"[\s\S]*?data-section="edit-photo"/);
  assert.match(panel, /data-section="all-salaries"[\s\S]*?>Зарплаты<\/span>/);
  assert.match(nav, /"all-salaries": "Зарплаты"/);
  assert.match(boot, /"all-salaries": "Зарплаты"/);
  assert.match(panel, /data-section="new"[\s\S]*?>Новый заказ<\/span>/);
  assert.match(panel, /data-section="statistics"[\s\S]*?>Статистика входов<\/span>/);
  assert.match(panel, /id="statisticsNavToggle"[\s\S]*?>Статистика<\/span>[\s\S]*?id="statisticsNavItems"[\s\S]*?data-section="statistics-balance"[\s\S]*?data-section="statistics"[\s\S]*?data-section="statistics-tasks"/);
  assert.match(nav, /statistics: "Статистика входов"/);
  assert.match(boot, /statistics: "Статистика входов"/);
  assert.ok(html.indexOf('id="sectionNavCurrentBtn"') < html.indexOf('class="topbar-orders-type-tools"'));
  assert.match(style, /\.topbar-orders-type-tools\s*\{[\s\S]*?margin-left: auto;/);
  assert.match(style, /#sectionNavDropdownPanel:not\(\[hidden\]\)\s*\{[\s\S]*?display: block;[\s\S]*?max-height: none;[\s\S]*?overflow: visible;/);
  assert.match(style, /\.section-nav-dropdown-item\s*\{[\s\S]*?gap: 10px;[\s\S]*?padding: 10px 14px;[\s\S]*?font-size: 14px;/);
  assert.match(style, /\.section-nav-dropdown-item-icon\s*\{[\s\S]*?width: 20px;[\s\S]*?height: 20px;/);
  assert.doesNotMatch(panel, /data-section="tasks-all"|>Мои задачи<\/span>/);
  assert.doesNotMatch(historyHtml, /data-section="tasks-all"/);
  assert.match(html, /id="myTasksNavBtn"/);
  assert.equal((html.match(/<!DOCTYPE html>/gi) || []).length, 1);
  assert.equal((html.match(/<body(?:\s|>)/gi) || []).length, 1);
  assert.equal((html.match(/id="startupScreen"/g) || []).length, 1);
  assert.equal((html.match(/id="appContainer"/g) || []).length, 1);
});

test("AI service pages have independent sections, routes and loaders", async () => {
  const [html, routes, loader, vercel] = await Promise.all([
    readFile(new URL("../index.html", import.meta.url), "utf8"),
    readFile(new URL("../js/app-routes.js", import.meta.url), "utf8"),
    readFile(new URL("../js/section-loader.js", import.meta.url), "utf8"),
    readFile(new URL("../vercel.json", import.meta.url), "utf8"),
  ]);
  const checks = html.split('id="section-contractor-checks"')[1].split('id="section-contract-analysis"')[0];
  const contracts = html.split('id="section-contract-analysis"')[1].split('id="section-edit-photo"')[0];
  assert.match(checks, /id="contractorChecksTbody"/);
  assert.doesNotMatch(checks, /id="contractHistoryBody"/);
  assert.match(contracts, /id="contractHistoryBody"/);
  assert.doesNotMatch(contracts, /id="contractorChecksTbody"/);
  assert.match(routes, /\["\/contract-analysis", "contract-analysis"\]/);
  assert.match(loader, /"contract-analysis": async/);
  assert.match(vercel, /"source": "\/contract-analysis"/);
});
