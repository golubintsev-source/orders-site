const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const SUPABASE_URL = (process.env.SUPABASE_URL || "https://yizwpogwabosuguakyzt.supabase.co").replace(/\/$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "sb_publishable_e1pJB18UsEV-o_M43ROi9w_4mS--LrF";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BUCKET = "photo-edit-attempts";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SOURCE_BYTES = 2_100_000;
const MAX_RESULT_BYTES = 8 * 1024 * 1024;
const { calculateImageCostRub, getUsdRubRate } = require("./image-cost.js");

async function request(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) throw new Error(`Service HTTP ${response.status}`);
    return response;
  } finally { clearTimeout(timer); }
}

function objectUrl(path, authenticated = false) {
  return `${SUPABASE_URL}/storage/v1/object/${authenticated ? "authenticated/" : ""}${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

async function patchAttempt(id, patch) {
  await request(`${SUPABASE_URL}/rest/v1/photo_edit_attempts?id=eq.${id}`, {
    method: "PATCH",
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  if (!OPENAI_API_KEY || !SERVICE_KEY) return res.status(503).json({ error: "not_configured" });
  const token = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return res.status(401).json({ error: "unauthorized" });
  const attemptId = String(req.body?.attemptId || "");
  if (!UUID.test(attemptId)) return res.status(400).json({ error: "invalid_input" });

  const serviceHeaders = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` };
  let claimed = false;
  try {
    const auth = await request(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    });
    const user = await auth.json();
    const profiles = await (await request(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role`, {
      headers: serviceHeaders,
    })).json();
    if (!["admin", "user"].includes(profiles?.[0]?.role)) return res.status(403).json({ error: "forbidden" });

    const rows = await (await request(`${SUPABASE_URL}/rest/v1/photo_edit_attempts?id=eq.${attemptId}&created_by=eq.${encodeURIComponent(user.id)}&status=eq.pending&select=id,source_path,prompt`, {
      method: "PATCH",
      headers: { ...serviceHeaders, "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify({ status: "working" }),
    })).json();
    if (!rows.length) return res.status(409).json({ error: "already_started_or_missing" });
    claimed = true;
    const { source_path: sourcePath, prompt } = rows[0];
    if (sourcePath !== `${attemptId}/source.jpg` || typeof prompt !== "string" || !prompt.trim()) {
      throw new Error("invalid_attempt");
    }
    const sourceResponse = await request(objectUrl(sourcePath, true), { headers: serviceHeaders });
    if (Number(sourceResponse.headers.get("content-length")) > MAX_SOURCE_BYTES) throw new Error("image_too_large");
    const source = Buffer.from(await sourceResponse.arrayBuffer());
    if (!source.length || source.length > MAX_SOURCE_BYTES || source[0] !== 0xff || source[1] !== 0xd8) {
      throw new Error("invalid_source_image");
    }
    const image = `data:image/jpeg;base64,${source.toString("base64")}`;
    const model = process.env.OPENAI_IMAGE_EDIT_MODEL || "gpt-image-2.5-sunburst";
    const response = await fetch("https://api.openai.com/v1/images/edits", {
      method: "POST",
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        images: [{ image_url: image }],
        prompt: `Отредактируй загруженное фото по запросу пользователя. Сохрани содержимое и композицию исходного фото там, где изменения не запрошены. Запрос пользователя: ${prompt.trim()}`,
        n: 1, quality: "high", output_format: "jpeg", output_compression: 85,
      }),
      signal: AbortSignal.timeout(95_000),
    });
    if (!response.ok) {
      console.error("OpenAI image edit:", response.status, (await response.text()).slice(0, 500));
      throw new Error("generation_failed");
    }
    const result = await response.json();
    const base64 = result?.data?.[0]?.b64_json;
    if (typeof base64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error("empty_image_response");
    const output = Buffer.from(base64, "base64");
    if (!output.length || output.length > MAX_RESULT_BYTES || output[0] !== 0xff || output[1] !== 0xd8) {
      throw new Error("invalid_result_image");
    }
    const resultPath = `${attemptId}/result.jpg`;
    await request(objectUrl(resultPath), {
      method: "POST", headers: { ...serviceHeaders, "Content-Type": "image/jpeg", "x-upsert": "false" }, body: output,
    }, 20000);
    let costRub = null;
    try { costRub = calculateImageCostRub(result.usage, await getUsdRubRate(), model); }
    catch (error) { console.warn("Image edit exchange rate unavailable:", error); }
    await patchAttempt(attemptId, {
      status: "success", result_path: resultPath, cost_rub: costRub, completed_at: new Date().toISOString(), error_message: null,
    });
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ resultPath, costRub });
  } catch (error) {
    console.error("Image edit failed:", error?.message);
    if (claimed) {
      try {
        await patchAttempt(attemptId, {
          status: "error", error_message: "Не удалось изменить фото", completed_at: new Date().toISOString(),
        });
      } catch (saveError) { console.error("Image edit status save failed:", saveError?.message); }
    }
    return res.status(502).json({ error: "generation_failed" });
  }
};
