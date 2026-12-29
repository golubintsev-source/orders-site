import test from "node:test";
import assert from "node:assert/strict";
import { buildTaskUserSummary } from "../js/statistics-tasks-data.js";

test("author and each distinct executor receive completed and total counts", () => {
  const rows = buildTaskUserSummary([
    { author_login: "GOLUBINTSEV@GMAIL.COM", executor_emails: ["golubintsev26@gmail.com", "GOLUBINTSEV26@GMAIL.COM", "golubintsev@gmail.com"], is_completed: true },
    { author_login: "golubintsev@gmail.com", executor_emails: ["golubintsev26@gmail.com"], is_completed: false },
  ], [{ email: "animashka89@gmail.com" }]);
  const alexey = rows.find((row) => row.name === "Алексей");
  const dima = rows.find((row) => row.name === "Дима");
  const masha = rows.find((row) => row.name === "Маша");
  assert.deepEqual([alexey.authored, alexey.authoredCompleted, alexey.assigned, alexey.assignedCompleted], [2, 1, 1, 1]);
  assert.deepEqual([dima.authored, dima.authoredCompleted, dima.assigned, dima.assignedCompleted], [0, 0, 2, 1]);
  assert.deepEqual([masha.authored, masha.authoredCompleted, masha.assigned, masha.assignedCompleted], [0, 0, 0, 0]);
});
