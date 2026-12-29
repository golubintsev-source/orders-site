import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildStatisticsMatrix, statisticsPageLabel, STATISTICS_MATRIX_USERS } from "../js/statistics-matrix.js";

const css = await readFile(new URL("../style.css", import.meta.url), "utf8");

assert.deepEqual(STATISTICS_MATRIX_USERS, ["Дима", "Лена", "Кристина", "Андрей", "Анатолий", "Вова", "Алексей", "Маша"]);
assert.equal(statisticsPageLabel("/messages?chat=abc"), "Чаты");
assert.equal(statisticsPageLabel("/new?order_id=123"), "Новый заказ");
assert.equal(statisticsPageLabel("/#statistics"), "Статистика входов");

const matrix = buildStatisticsMatrix([
  { user_email: "golubintsev26@gmail.com", page_path: "/messages?chat=one" },
  { user_email: "golubintsev26@gmail.com", page_path: "/messages?chat=two" },
  { user_email: "alenushka191179@gmail.com", page_path: "/messages" },
  { user_email: "golubintsev@gmail.com", page_path: "/new?order_id=1" },
  { user_email: "lexa@mail.ru", page_path: "/new?order_id=2" },
  { user_email: "animashka89@gmail.com", page_path: "/new" },
  { user_email: "telegin78@yandex.ru", page_path: "/orders" },
]);

assert.deepEqual(matrix, [
  {
    page: "Заказы",
    counts: { Дима: 0, Лена: 0, Кристина: 0, Андрей: 0, Анатолий: 1, Вова: 0, Алексей: 0, Маша: 0 },
  },
  {
    page: "Новый заказ",
    counts: { Дима: 0, Лена: 0, Кристина: 0, Андрей: 0, Анатолий: 0, Вова: 0, Алексей: 2, Маша: 1 },
  },
  {
    page: "Чаты",
    counts: { Дима: 2, Лена: 1, Кристина: 0, Андрей: 0, Анатолий: 0, Вова: 0, Алексей: 0, Маша: 0 },
  },
]);

assert.match(css, /#statisticsMatrixTable tbody td:first-child\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?left:\s*0;/);
assert.match(css, /#statisticsMatrixTable thead th:first-child,[\s\S]*?width:\s*150px;[\s\S]*?max-width:\s*150px;/);
assert.match(css, /#statisticsMatrixTable tbody td:nth-child\(2\)\s*\{[\s\S]*?padding-left:\s*4px;/);

console.log("statistics matrix tests: ok");
