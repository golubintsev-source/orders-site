import { supabaseClient } from "./config.js";
import { state } from "./state.js";
let badgeRequest = null;

export async function refreshMyTasksNavBadge() {
  const badge = document.getElementById("myTasksPendingBadge");
  const btn = document.getElementById("myTasksNavBtn");
  if (!badge || !btn) return;

  if (!state.currentUser) {
    badge.hidden = true;
    btn.classList.remove("my-tasks-nav-btn--has-pending");
    return;
  }

  const email = String(state.currentUser.email || "").trim().toLowerCase();
  if (!email) return;
  // All task executors are stored as normalized email addresses. Count only
  // this user's active tasks in Postgres; do not download every task row.
  if (!badgeRequest || badgeRequest.email !== email) {
    const request = supabaseClient.from("order_tasks")
      .select("id", { count: "exact", head: true })
      .eq("is_completed", false)
      .is("deleted_at", null)
      .contains("executor_emails", [email]);
    const pending = Promise.resolve(request).finally(() => {
      if (badgeRequest?.promise === pending) badgeRequest = null;
    });
    badgeRequest = { email, promise: pending };
  }
  const { count, error } = await badgeRequest.promise;
  if (String(state.currentUser?.email || "").trim().toLowerCase() !== email) return;

  if (error) {
    console.warn("Не удалось получить число невыполненных задач:", error);
    badge.hidden = true;
    btn.classList.remove("my-tasks-nav-btn--has-pending");
    return;
  }

  const n = count || 0;
  if (n > 0) {
    badge.textContent = n > 99 ? "99+" : String(n);
    badge.hidden = false;
    btn.classList.add("my-tasks-nav-btn--has-pending");
  } else {
    badge.hidden = true;
    btn.classList.remove("my-tasks-nav-btn--has-pending");
  }
}
