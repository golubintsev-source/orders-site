import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { displayNameByEmail } from "../js/user-names.js";

const [html, ordersSource, fieldsSource, migration] = await Promise.all([
  readFile(new URL("../index.html", import.meta.url), "utf8"),
  readFile(new URL("../js/orders.js", import.meta.url), "utf8"),
  readFile(new URL("../js/order-cell-highlights.js", import.meta.url), "utf8"),
  readFile(new URL("../supabase_orders_created_by.sql", import.meta.url), "utf8"),
]);

const ordersTable = html.match(/<table id="ordersTable">[\s\S]*?<\/table>/)?.[0] || "";
assert.match(ordersTable, /<th class="th-author">Автор<\/th>\s*<th class="th-phone">Телефон<\/th>/);
assert.match(ordersSource, /"construction_count",\s*"order_type",\s*"order_number",\s*"created_by"/);
assert.match(ordersSource, /td-author[\s\S]*order\.created_by \? shortLoginByEmail\(order\.created_by\) : "—"/);
assert.match(fieldsSource, /"construction_count", "created_by", "phone"/);
assert.match(migration, /explicit_creators/);
assert.match(migration, /first_history_authors/);
assert.equal(displayNameByEmail("telegin78@yandex.ru"), "Анатолий");

console.log("orders author column tests: ok");
