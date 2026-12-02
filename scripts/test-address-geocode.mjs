import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const handler = require("../api/address-geocode.js");
assert.deepEqual(handler.exactCoordinates({ data: { geo_lat: "48.70", geo_lon: "44.50", qc_geo: 0 } }),
  { lat: 48.7, lon: 44.5, quality: 0 });
for (const row of [
  { data: { geo_lat: "48.70", geo_lon: "44.50", qc_geo: 1 } },
  { data: { geo_lat: null, geo_lon: "44.50", qc_geo: 0 } },
  { data: { geo_lat: "48.70", geo_lon: "44.50", qc_geo: null } },
  { geo_lat: "91", geo_lon: "44.50", qc_geo: 0 },
]) assert.equal(handler.exactCoordinates(row), null);

const oldKey = process.env.DADATA_API_KEY;
const oldSecret = process.env.DADATA_SECRET_KEY;
process.env.DADATA_API_KEY = "test-key";
process.env.DADATA_SECRET_KEY = "test-secret";
// Authentication is verified by the handler; use a local session endpoint stub.
process.env.SUPABASE_URL = "https://example.test";
process.env.SUPABASE_ANON_KEY = "test-anon";
const oldFetch = global.fetch;
let upstream;
global.fetch = async (url, options) => {
  if (url.endsWith("/auth/v1/user")) return { ok: true };
  upstream = { url, options };
  return { ok: true, json: async () => url.includes("clean/address")
    ? [{ geo_lat: "48.7", geo_lon: "44.5", qc_geo: 2 }]
    : { suggestions: [{ data: { geo_lat: "48.7", geo_lon: "44.5", qc_geo: 0 } }] } };
};
async function invoke(body) {
  const output = {};
  const res = { setHeader() {}, status(code) { output.status = code; return this; }, json(data) { output.body = data; return this; } };
  await handler({ method: "POST", headers: { authorization: "Bearer session-test" }, body }, res);
  return output;
}
try {
  const selected = await invoke({ unrestrictedValue: "г Волгоград, ул Мира, д 10" });
  assert.equal(selected.status, 200);
  assert.deepEqual(selected.body.coordinates, { lat: 48.7, lon: 44.5, quality: 0 });
  assert.equal(JSON.parse(upstream.options.body).count, 1);
  const legacy = await invoke({ address: "г Волгоград, ул Мира, д 10" });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.coordinates, null);
  assert.deepEqual(JSON.parse(upstream.options.body), ["г Волгоград, ул Мира, д 10"]);
} finally {
  global.fetch = oldFetch;
  if (oldKey == null) delete process.env.DADATA_API_KEY; else process.env.DADATA_API_KEY = oldKey;
  if (oldSecret == null) delete process.env.DADATA_SECRET_KEY; else process.env.DADATA_SECRET_KEY = oldSecret;
}
console.log("address geocode tests: ok");
