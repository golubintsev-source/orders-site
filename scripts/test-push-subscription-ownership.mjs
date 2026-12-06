import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const client = await readFile(new URL("../js/push-notifications.js", import.meta.url), "utf8");
const migration = await readFile(
  new URL("../supabase_push_subscription_ownership.sql", import.meta.url),
  "utf8",
);

assert.match(client, /\.rpc\("claim_push_subscription"/);
assert.doesNotMatch(client, /upsert\(row, \{ onConflict: "user_id,endpoint" \}\)/);
assert.match(migration, /having count\(distinct user_id\) > 1/i);
assert.match(migration, /unique index[\s\S]*push_subscriptions \(endpoint\)/i);
assert.match(migration, /current_user_id uuid := \(select auth\.uid\(\)\)/i);
assert.match(migration, /security definer[\s\S]*set search_path = ''/i);
assert.match(migration, /revoke all[\s\S]*from public, anon/i);
assert.match(migration, /grant execute[\s\S]*to authenticated/i);

console.log("push subscription ownership tests: ok");
