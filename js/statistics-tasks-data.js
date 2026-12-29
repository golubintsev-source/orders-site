import { displayNameByEmail } from "./user-names.js";

const normalizedEmail = (email) => String(email || "").trim().toLowerCase();

/** A task with several executors counts once for each executor. */
export function buildTaskUserSummary(tasks, users = []) {
  const summary = new Map();
  const ensure = (email) => {
    const key = normalizedEmail(email);
    if (!key) return null;
    if (!summary.has(key)) summary.set(key, { email: key, name: displayNameByEmail(key) || key, authored: 0, authoredCompleted: 0, assigned: 0, assignedCompleted: 0 });
    return summary.get(key);
  };

  for (const user of users) ensure(user.email);
  for (const task of tasks) {
    const completed = task.is_completed === true;
    const author = ensure(task.author_login);
    if (author) {
      author.authored++;
      if (completed) author.authoredCompleted++;
    }
    const executors = new Set((Array.isArray(task.executor_emails) ? task.executor_emails : []).map(normalizedEmail).filter(Boolean));
    for (const email of executors) {
      const executor = ensure(email);
      executor.assigned++;
      if (completed) executor.assignedCompleted++;
    }
  }
  return [...summary.values()].sort((a, b) => a.name.localeCompare(b.name, "ru") || a.email.localeCompare(b.email));
}
