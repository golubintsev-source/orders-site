import { supabaseClient } from "./config.js";
import { cropImageAttachment } from "./files.js";

let originalFile = null;
let originalUrl = null;
let resultUrl = null;
let running = false;
let historyTimer = null;
const HISTORY_BUCKET = "photo-edit-attempts";

const byId = (id) => document.getElementById(id);

function clearResult() {
  if (resultUrl?.startsWith("blob:")) URL.revokeObjectURL(resultUrl);
  resultUrl = null;
  byId("editPhotoResult").hidden = true;
  byId("editPhotoGenerated").removeAttribute("src");
  byId("editPhotoCost").textContent = "";
  byId("editPhotoDownload").removeAttribute("href");
}

function setError(message = "") {
  const el = byId("editPhotoError");
  el.textContent = message;
  el.hidden = !message;
}

function setPhoto(file) {
  if (originalUrl) URL.revokeObjectURL(originalUrl);
  originalFile = file;
  originalUrl = file ? URL.createObjectURL(file) : null;
  byId("editPhotoOriginal").hidden = !file;
  byId("editPhotoUpload").hidden = !!file;
  if (file) byId("editPhotoPreview").src = originalUrl;
  else {
    byId("editPhotoPreview").removeAttribute("src");
    byId("editPhotoPrompt").value = "";
  }
  clearResult();
  setError();
}

async function fileToJpegDataUrl(file) {
  let bitmap;
  let objectUrl;
  if (typeof createImageBitmap === "function") {
    try { bitmap = await createImageBitmap(file); } catch { /* iOS HEIC fallback below */ }
  }
  if (!bitmap) {
    objectUrl = URL.createObjectURL(file);
    try {
      bitmap = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = objectUrl;
      });
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      throw error;
    }
  }
  try {
    let scale = Math.min(1, 1600 / Math.max(bitmap.width || bitmap.naturalWidth, bitmap.height || bitmap.naturalHeight));
    for (let attempt = 0; attempt < 5; attempt++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round((bitmap.width || bitmap.naturalWidth) * scale));
      canvas.height = Math.max(1, Math.round((bitmap.height || bitmap.naturalHeight) * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas_unavailable");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL("image/jpeg", Math.max(0.65, 0.86 - attempt * 0.05));
      if (image.length < 2_800_000) return image;
      scale *= 0.7;
    }
    throw new Error("image_too_large");
  } finally {
    bitmap.close?.();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

async function generatePhoto() {
  const prompt = byId("editPhotoPrompt").value.trim();
  if (running || !originalFile) return;
  if (!prompt) {
    setError("Опишите, что необходимо изменить на фото.");
    byId("editPhotoPrompt").focus();
    return;
  }
  running = true;
  clearResult();
  setError();
  byId("editPhotoGenerate").disabled = true;
  byId("editPhotoRemove").disabled = true;
  byId("editPhotoProgress").hidden = false;
  let attemptId = null;
  try {
    const { data, error } = await supabaseClient.auth.getSession();
    if (error || !data?.session?.access_token) throw new Error("unauthorized");
    attemptId = crypto.randomUUID();
    const sourcePath = `${attemptId}/source.jpg`;
    const { error: insertError } = await supabaseClient.from("photo_edit_attempts")
      .insert({ id: attemptId, prompt, source_path: sourcePath });
    if (insertError) throw insertError;
    const image = await fileToJpegDataUrl(originalFile);
    const source = await (await fetch(image)).blob();
    const { error: uploadError } = await supabaseClient.storage.from(HISTORY_BUCKET)
      .upload(sourcePath, source, { contentType: "image/jpeg", upsert: false });
    if (uploadError) throw uploadError;
    const response = await fetch("/api/voice-assistant?mode=image-edit", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session.access_token}` },
      body: JSON.stringify({ attemptId }),
    });
    if (!response.ok) throw new Error(`image_edit_${response.status}`);
    const payload = await response.json();
    if (payload.resultPath !== `${attemptId}/result.jpg`) throw new Error("invalid_image_response");
    const { data: generated, error: downloadError } = await supabaseClient.storage.from(HISTORY_BUCKET)
      .download(payload.resultPath);
    if (downloadError) throw downloadError;
    resultUrl = URL.createObjectURL(generated);
    byId("editPhotoGenerated").src = resultUrl;
    byId("editPhotoCost").textContent = Number.isFinite(payload.costRub)
      ? `Стоимость создания: ≈ ${new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(payload.costRub)} ₽`
      : "Стоимость создания: не удалось рассчитать";
    byId("editPhotoDownload").href = resultUrl;
    byId("editPhotoResult").hidden = false;
  } catch (error) {
    console.error("Image edit:", error);
    if (attemptId) {
      try {
        await supabaseClient.from("photo_edit_attempts").update({
          status: "error", error_message: "Не удалось загрузить или изменить фото", completed_at: new Date().toISOString(),
        }).eq("id", attemptId).eq("status", "pending");
      } catch (saveError) { console.warn("Image edit failure status:", saveError); }
    }
    setError("Сгенерировать не получилось, повторите попытку");
  } finally {
    void loadEditPhotoHistory();
    running = false;
    byId("editPhotoGenerate").disabled = false;
    byId("editPhotoRemove").disabled = false;
    byId("editPhotoProgress").hidden = true;
  }
}

function historyPhoto(cell, url, label) {
  if (!url) { cell.textContent = "—"; return; }
  const link = document.createElement("a");
  link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer";
  link.setAttribute("aria-label", label);
  const img = document.createElement("img");
  img.src = url; img.alt = label; img.loading = "lazy";
  link.append(img); cell.append(link);
}

export async function loadEditPhotoHistory() {
  const body = byId("editPhotoHistoryBody");
  if (!body) return;
  clearTimeout(historyTimer);
  historyTimer = null;
  try {
    const { data, error } = await supabaseClient.from("photo_edit_attempts")
      .select("id,created_at,prompt,source_path,result_path,status,error_message")
      .order("created_at", { ascending: false });
    if (error) throw error;
    const rows = data || [];
    const paths = rows.flatMap(row => [row.source_path, row.result_path].filter(Boolean));
    const urls = new Map();
    if (paths.length) {
      const { data: signed, error: signedError } = await supabaseClient.storage.from(HISTORY_BUCKET)
        .createSignedUrls(paths, 3600);
      if (signedError) throw signedError;
      signed?.forEach((item, index) => { if (item?.signedUrl) urls.set(paths[index], item.signedUrl); });
    }
    body.replaceChildren();
    if (!rows.length) {
      const row = document.createElement("tr"); const cell = document.createElement("td");
      cell.colSpan = 5; cell.textContent = "Попыток изменения фото пока нет"; row.append(cell); body.append(row);
    }
    const dateFormat = new Intl.DateTimeFormat("ru-RU", {
      day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
    });
    for (const item of rows) {
      const row = document.createElement("tr");
      const date = document.createElement("td"); date.textContent = dateFormat.format(new Date(item.created_at));
      const source = document.createElement("td"); historyPhoto(source, urls.get(item.source_path), "Исходное фото");
      const promptCell = document.createElement("td"); promptCell.textContent = item.prompt;
      const result = document.createElement("td"); historyPhoto(result, urls.get(item.result_path), "Результирующее фото");
      const status = document.createElement("td");
      status.textContent = ({ pending: "Ожидание", working: "В работе", success: "Успешно", error: "Неуспешно" })[item.status] || "—";
      if (item.error_message) status.title = item.error_message;
      row.append(date, source, promptCell, result, status); body.append(row);
    }
    byId("editPhotoHistoryMessage").textContent = "";
    if (byId("section-edit-photo")?.classList.contains("active") &&
        rows.some(item => item.status === "pending" || item.status === "working")) {
      historyTimer = setTimeout(loadEditPhotoHistory, 5000);
    }
  } catch (error) {
    console.error("Image edit history:", error);
    byId("editPhotoHistoryMessage").textContent = "Не удалось загрузить историю изменений фото.";
  }
}

export function leaveEditPhotoSection() {
  clearTimeout(historyTimer);
  historyTimer = null;
}

async function sharePhoto() {
  if (!resultUrl) return;
  try {
    const blob = await (await fetch(resultUrl)).blob();
    const file = new File([blob], "izmenennoe-foto.jpg", { type: "image/jpeg" });
    if (!navigator.share || (navigator.canShare && !navigator.canShare({ files: [file] }))) {
      setError("Передача фото недоступна на этом устройстве. Скачайте фото и отправьте его через мессенджер.");
      return;
    }
    await navigator.share({ files: [file] });
  } catch (error) {
    if (error?.name !== "AbortError") setError("Не удалось отправить фото. Скачайте его и отправьте через мессенджер.");
  }
}

export function initEditPhotoSection() {
  const input = byId("editPhotoInput");
  byId("editPhotoUpload").addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) {
      setError("Выберите фотографию в формате JPEG, PNG, WebP или HEIC.");
      return;
    }
    const cropped = await cropImageAttachment(file);
    if (cropped) setPhoto(cropped);
  });
  byId("editPhotoRemove").addEventListener("click", () => setPhoto(null));
  byId("editPhotoPrompt").addEventListener("input", () => { clearResult(); setError(); });
  byId("editPhotoGenerate").addEventListener("click", generatePhoto);
  byId("editPhotoShare").addEventListener("click", sharePhoto);
}
