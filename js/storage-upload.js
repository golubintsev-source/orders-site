const NETWORK_ERROR_PATTERN = /(?:load failed|failed to fetch|network(?:error| request failed)|internet connection appears to be offline)/i;
const ALREADY_EXISTS_PATTERN = /(?:resource|key).*already exists|duplicate/i;

function errorStatus(error) {
  const raw = error?.statusCode ?? error?.status;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isRetryableStorageNetworkError(error) {
  if (!error) return false;
  const status = errorStatus(error);
  if (status === 408 || status === 429 || (status != null && status >= 500)) return true;
  return NETWORK_ERROR_PATTERN.test(String(error?.message || error));
}

export function isStorageObjectAlreadyExistsError(error) {
  if (!error) return false;
  if (errorStatus(error) === 409) return true;
  const code = String(error?.code || error?.error || "");
  if (/^(?:ResourceAlreadyExists|KeyAlreadyExists)$/i.test(code)) return true;
  return ALREADY_EXISTS_PATTERN.test(String(error?.message || error));
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runUpload(upload) {
  try {
    return (await upload()) || { data: null, error: new Error("Пустой ответ при загрузке") };
  } catch (error) {
    return { data: null, error };
  }
}

/**
 * iOS/WebKit иногда завершает fetch с `Load failed`, хотя Storage уже сохранил файл.
 * Повторяем запрос с тем же уникальным путём. Если Storage отвечает 409, первый запрос
 * всё-таки успел сохраниться — считаем загрузку успешной и не создаём второй объект.
 */
export async function uploadStorageObjectWithRecovery(upload, { retryDelayMs = 400 } = {}) {
  const first = await runUpload(upload);
  if (!first.error || !isRetryableStorageNetworkError(first.error)) return first;

  if (retryDelayMs > 0) await wait(retryDelayMs);
  const retried = await runUpload(upload);
  if (!retried.error) return { ...retried, recovered: true };
  if (isStorageObjectAlreadyExistsError(retried.error)) {
    return { data: retried.data || null, error: null, recovered: true, alreadyExisted: true };
  }
  return retried;
}
