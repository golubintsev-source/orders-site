/** Resolve a selected DaData suggestion or geocode a legacy address. */
const { hasValidSession } = require("./address-suggest.js");

function exactCoordinates(row) {
  const data = row?.data || row;
  if (data?.geo_lat == null || data?.geo_lon == null || data?.qc_geo == null) return null;
  const lat = Number(data?.geo_lat);
  const lon = Number(data?.geo_lon);
  const quality = Number(data?.qc_geo);
  if (quality !== 0 || !Number.isFinite(lat) || !Number.isFinite(lon) ||
      lat < -90 || lat > 90 || lon < -180 || lon > 180 || (!lat && !lon)) return null;
  return { lat, lon, quality };
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ message: "Method not allowed" });
  }
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await hasValidSession(req))) return res.status(401).json({ message: "Unauthorized" });
  const token = String(process.env.DADATA_API_KEY || "").trim();
  if (!token) return res.status(503).json({ code: "not_configured" });
  const selected = req.body?.unrestrictedValue;
  const legacy = req.body?.address;
  if ((selected == null) === (legacy == null)) return res.status(400).json({ code: "invalid_request" });
  const value = String(selected ?? legacy).trim();
  if (!value || value.length > 500) return res.status(400).json({ code: "invalid_address" });

  const secret = String(process.env.DADATA_SECRET_KEY || "").trim();
  if (legacy != null && !secret) return res.status(503).json({ code: "secret_not_configured" });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch(selected != null
      ? "https://suggestions.dadata.ru/suggestions/api/4_1/rs/suggest/address"
      : "https://cleaner.dadata.ru/api/v1/clean/address", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Token ${token}`,
        ...(selected == null ? { "X-Secret": secret } : {}),
      },
      body: JSON.stringify(selected != null ? { query: value, count: 1 } : [value]),
      signal: controller.signal,
    });
    if (!response.ok) return res.status(response.status === 429 ? 429 : 502).json({ code: "upstream_error" });
    const payload = await response.json();
    const row = selected != null ? payload?.suggestions?.[0] : payload?.[0];
    // A nearby house or street centre must never be treated as a delivery address.
    return res.status(200).json({ coordinates: exactCoordinates(row), quality: row?.data?.qc_geo ?? row?.qc_geo ?? null });
  } catch (error) {
    return res.status(502).json({ code: error?.name === "AbortError" ? "timeout" : "network_error" });
  } finally {
    clearTimeout(timeout);
  }
};

module.exports.exactCoordinates = exactCoordinates;
